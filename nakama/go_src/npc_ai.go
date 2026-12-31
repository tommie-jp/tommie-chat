package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"math"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

// AI の NPC「キタちゃん」。近くの人の発言に、Claude API を使って返事をする。
//
//	opChat → npcOnChat (match loop 内で判定) → goroutine で API → MatchSignal("npcChat") → npcDeliver
//
// match loop は 10 Hz で回るので、API の待ちは必ず goroutine 側で行う。
// 回数と費用の制限は npc_gate.go、API 呼び出しは npc_claude.go。

const (
	npcReplyWindow = 30 * time.Second // 直前に返事した相手には、名前なしでも続けて返す
	npcMemoryMax   = 20               // 覚えている発言の数
	npcMemoryTTL   = 30 * time.Minute // 覚えている時間

	npcCannedError   = "うにゃ〜、ちょっと考えがまとまらないにゃ。また話しかけてね！"
	npcCannedLimit   = "今日はいっぱいおしゃべりしたにゃ。また明日お話ししようね！"
	npcCannedRefused = "そのお話はキタちゃんにはむずかしいにゃ。別のお話しよ！"
)

// npcDef は NPC の見た目と元の場所。クライアントへは、X と Z を今の位置に替えて getNpcs で返す
type npcDef struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	X          float64  `json:"x"`
	Z          float64  `json:"z"`
	Radius     float64  `json:"radius"` // 発言が届く距離
	TextureURL string   `json:"textureUrl"`
	CharCol    int      `json:"charCol"`
	CharRow    int      `json:"charRow"`
	calledBy   []string // この文字列 (英字は小文字で書く) が発言にあれば、名前を呼ばれたとみなす
}

var npcKita = npcDef{
	ID: "npc:kita", Name: "キタちゃん", X: 8, Z: 8, Radius: 5,
	TextureURL: "/avatars/001-pipo-nekonin001.png",
	calledBy:   []string{"キタちゃん", "きたちゃん", "kita"},
}

func (d *npcDef) isCalled(text string) bool {
	text = strings.ToLower(text)
	for _, name := range d.calledBy {
		if strings.Contains(text, name) {
			return true
		}
	}
	return false
}

// ── 部屋ごとの状態 (match loop からだけ触る) ──

type npcUtterance struct {
	Name string
	Text string // エスケープ前の本文
	Self bool   // NPC 自身の発言 (同じ名前を名乗る人と区別する)
	At   time.Time
}

// npcRoom は NPC が近くで聞いた会話。部屋の履歴は使わない。
// 離れた場所の発言まで外部の API に送らないため。
type npcRoom struct {
	heard   []npcUtterance
	lastUID string // 最後に返事をした相手
	lastAt  time.Time

	// 発言が外部に送られるという案内を見たセッション。NPC は自分から近づくので、
	// 案内を見る前の発言を API に送らないようにする
	noticed map[string]bool
	walk    npcWalk // 移動の状態 (npc_move.go)
}

// isNear は発言が NPC に届く距離かを返す
func (r *npcRoom) isNear(p *playerPos) bool {
	// CX が負の間は位置が届いていない (X,Z は仮の 0)
	return p != nil && p.CX >= 0 && math.Hypot(p.X-r.walk.x, p.Z-r.walk.z) <= npcKita.Radius
}

// notice は、クライアントが案内を表示したことを記録する
func (r *npcRoom) notice(sid string) {
	if r != nil {
		r.noticed[sid] = true
	}
}

func (r *npcRoom) leave(sid string) {
	if r != nil {
		delete(r.noticed, sid)
	}
}

func (r *npcRoom) hear(u npcUtterance) {
	next := append(r.heard, u)
	if len(next) > npcMemoryMax {
		next = next[len(next)-npcMemoryMax:]
	}
	r.heard = next
}

// recent は期限内の発言の写しを返す (goroutine に渡すため)
func (r *npcRoom) recent(now time.Time) []npcUtterance {
	out := make([]npcUtterance, 0, len(r.heard))
	for _, u := range r.heard {
		if now.Sub(u.At) <= npcMemoryTTL {
			out = append(out, u)
		}
	}
	return out
}

// shouldReply は近くの発言に返事をするかを決める。
// 2 人以上いるときは、人どうしの会話に割り込まないよう相手を絞る。
func (r *npcRoom) shouldReply(text, uid string, nearUsers int, now time.Time) bool {
	if strings.TrimSpace(text) == "" {
		return false
	}
	if nearUsers <= 1 || npcKita.isCalled(text) {
		return true
	}
	return uid == r.lastUID && now.Sub(r.lastAt) <= npcReplyWindow
}

// ── 設定 ──

type npcConfig struct {
	worlds       map[int]bool  // NPC を置く部屋 (NPC_AI_WORLDS、カンマ区切り。空なら機能ごと無効)
	userInterval time.Duration // 1 人が次に返事をもらえるまで (NPC_AI_USER_INTERVAL_SEC)
	userDaily    int           // 1 人の 1 日の回数 (NPC_AI_USER_DAILY)
	roomPerMin   int           // 部屋の 1 分の回数 (NPC_AI_ROOM_PER_MIN)
	concurrency  int           // サーバー全体の同時呼び出し数 (NPC_AI_CONCURRENCY)
	dailyNanoUSD int64         // サーバー全体の 1 日の費用 (NPC_AI_DAILY_USD)
	timeout      time.Duration // API を待つ時間 (NPC_AI_TIMEOUT_SEC)
}

func (c npcConfig) enabled() bool { return len(c.worlds) > 0 }

func parseNpcConfig(env map[string]string) npcConfig {
	positive := func(key string, def float64) float64 {
		raw := strings.TrimSpace(env[key])
		if raw == "" {
			return def
		}
		v, err := strconv.ParseFloat(raw, 64)
		if err != nil || math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 {
			logf("npcAI: %s の値 %q は使えないため、初期値 %v にします\n", key, raw, def)
			return def
		}
		return v
	}
	worlds := map[int]bool{}
	for _, s := range strings.Split(env["NPC_AI_WORLDS"], ",") {
		if s = strings.TrimSpace(s); s == "" {
			continue
		}
		id, err := strconv.Atoi(s)
		if err != nil {
			logf("npcAI: NPC_AI_WORLDS の %q は部屋番号でないため無視します\n", s)
			continue
		}
		worlds[id] = true
	}
	seconds := func(key string, def float64) time.Duration {
		return time.Duration(positive(key, def) * float64(time.Second))
	}
	return npcConfig{
		worlds:       worlds,
		userInterval: seconds("NPC_AI_USER_INTERVAL_SEC", 5),
		userDaily:    int(math.Ceil(positive("NPC_AI_USER_DAILY", 100))),
		roomPerMin:   int(math.Ceil(positive("NPC_AI_ROOM_PER_MIN", 10))),
		concurrency:  int(math.Ceil(positive("NPC_AI_CONCURRENCY", 4))),
		dailyNanoUSD: int64(positive("NPC_AI_DAILY_USD", 0.5) * 1e9),
		timeout:      seconds("NPC_AI_TIMEOUT_SEC", 10),
	}
}

// ── サービス本体 ──

type npcService struct {
	cfg     npcConfig
	gate    *npcGate
	respond npcResponder // API キーがなければ nil (定型文だけを返す)
}

// npcSvc は InitModule で 1 度だけ設定する。nil なら機能は無効
var npcSvc *npcService

func initNpcAI(ctx context.Context, nk runtime.NakamaModule) {
	env, _ := ctx.Value(runtime.RUNTIME_CTX_ENV).(map[string]string)
	cfg := parseNpcConfig(env)
	if !cfg.enabled() {
		logf("npcAI: 無効 (NPC_AI_WORLDS が空)\n")
		return
	}
	s := &npcService{cfg: cfg, gate: newNpcGate(cfg)}
	// API キーは argv に出さないため env_file → os.Getenv 経由で取得
	if key := os.Getenv("ANTHROPIC_API_KEY"); key != "" {
		// ANTHROPIC_BASE_URL は偽の API で確かめるときに使う。ふだんは空 (公式の接続先)
		s.respond = newNpcResponder(key, os.Getenv("ANTHROPIC_BASE_URL"))
	} else {
		logf("npcAI: ANTHROPIC_API_KEY が未設定のため、定型文だけを返します\n")
	}
	if err := s.gate.load(ctx, nk, time.Now()); err != nil {
		logf("npcAI: 費用の記録を読めません (次の呼び出しで再試行): %v\n", err)
	}
	npcSvc = s
	logf("npcAI: 有効 worlds=%v userInterval=%v userDaily=%d roomPerMin=%d concurrency=%d dailyUSD=%.2f timeout=%v\n",
		cfg.worlds, cfg.userInterval, cfg.userDaily, cfg.roomPerMin, cfg.concurrency, float64(cfg.dailyNanoUSD)/1e9, cfg.timeout)
}

// newNpcRoom は NPC のいる部屋なら状態を作り、いなければ nil を返す
func newNpcRoom(worldID int) *npcRoom {
	if npcSvc == nil || !npcSvc.cfg.worlds[worldID] {
		return nil
	}
	npcPositions.Delete(worldID)
	return &npcRoom{noticed: map[string]bool{}, walk: newNpcWalk()}
}

// npcOnChat はプレイヤーの発言 1 件を NPC に聞かせ、必要なら返事を始める (match loop 内)
func npcOnChat(nk runtime.NakamaModule, dispatcher runtime.MatchDispatcher, ms *matchState, sid, text string, now time.Time) {
	speaker, ok := ms.Presences[sid]
	if npcSvc == nil || ms.Npc == nil || !ok || !ms.Npc.noticed[sid] || !ms.Npc.isNear(ms.Positions[sid]) || strings.TrimSpace(text) == "" {
		return
	}
	uid := speaker.GetUserId()
	name := html.UnescapeString(ms.Positions[sid].DisplayName) // 保存時にエスケープされている
	if name == "" {
		name = speaker.GetUsername()
	}
	ms.Npc.hear(npcUtterance{Name: name, Text: text, At: now})

	if !ms.Npc.shouldReply(text, uid, npcNearUsers(ms), now) {
		return
	}
	switch npcSvc.gate.begin(ms.WorldID, uid, now) {
	case npcCanned:
		npcDeliver(ms, dispatcher, uid, npcCannedLimit, now)
	case npcCall:
		worldMatchMu.Lock()
		matchID := worldMatchIDs[ms.WorldID]
		worldMatchMu.Unlock()
		go npcSvc.reply(nk, matchID, npcJob{worldID: ms.WorldID, uid: uid, heard: ms.Npc.recent(now)})
	}
}

// npcNearUsers は NPC の近くにいる人数。同じ人が複数のタブで入っていても 1 人と数える
func npcNearUsers(ms *matchState) int {
	near := map[string]struct{}{}
	for sid, pos := range ms.Positions {
		if !ms.Npc.isNear(pos) {
			continue
		}
		if p, ok := ms.Presences[sid]; ok {
			near[p.GetUserId()] = struct{}{}
		}
	}
	return len(near)
}

type npcJob struct {
	worldID int
	uid     string // 返事の相手
	heard   []npcUtterance
}

type npcChatPayload struct {
	UID  string `json:"uid"`
	Text string `json:"text"`
}

// reply は返事を作って部屋に戻す。goroutine で動き、失敗しても定型文を返す
func (s *npcService) reply(nk runtime.NakamaModule, matchID string, job npcJob) {
	started := time.Now()
	text, cost := s.think(nk, job)
	s.gate.end(job.worldID, cost, time.Now())

	// 費用の保存と配信は、API の待ち時間を使い切った後でも行う
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	data, err := json.Marshal(map[string]any{"type": "npcChat", "payload": npcChatPayload{UID: job.uid, Text: text}})
	if err != nil {
		logf("npcAI: 返事を JSON にできません: %v\n", err)
	} else if _, err := nk.MatchSignal(ctx, matchID, string(data)); err != nil {
		logf("npcAI: 返事を部屋 %d に送れません: %v\n", job.worldID, err)
	}
	if cost > 0 {
		if err := s.gate.save(ctx, nk); err != nil {
			logf("npcAI: 費用の記録を保存できません: %v\n", err)
		}
	}
	logf("npcAI: reply world=%d uid=%s ms=%d costUSD=%.6f\n", job.worldID, shortSID(job.uid), time.Since(started).Milliseconds(), float64(cost)/1e9)
}

// think は返事の本文と、かかった費用を返す
func (s *npcService) think(nk runtime.NakamaModule, job npcJob) (text string, cost int64) {
	// goroutine の panic はサーバー全体を落とすため、ここで止める
	defer func() {
		if r := recover(); r != nil {
			logf("npcAI: panic: %v\n", r)
			text = npcCannedError
		}
	}()
	if s.respond == nil {
		return npcCannedError, 0
	}
	ctx, cancel := context.WithTimeout(context.Background(), s.cfg.timeout)
	defer cancel()

	// その日の費用が分からないまま呼ぶと上限が効かないので、読めなければ呼ばない
	if err := s.gate.load(ctx, nk, time.Now()); err != nil {
		logf("npcAI: 費用の記録を読めません: %v\n", err)
		return npcCannedError, 0
	}
	if s.gate.overBudget() {
		return npcCannedLimit, 0
	}
	ans, err := s.respond(ctx, job.heard)
	switch {
	case err == nil:
		return ans.text, ans.costNanoUSD
	case errors.Is(err, errNpcRefused):
		logf("npcAI: 安全上の理由で返事が断られました\n")
		return npcCannedRefused, ans.costNanoUSD
	case ctx.Err() != nil:
		// 途中で切ると使用量が分からないため、多めに数える
		logf("npcAI: 時間切れ (%v): %v\n", s.cfg.timeout, err)
		return npcCannedError, max(ans.costNanoUSD, npcWorstCaseNanoUSD)
	default:
		logf("npcAI: API エラー: %v\n", err)
		return npcCannedError, ans.costNanoUSD
	}
}

// npcDeliver は NPC の発言を部屋の全員に配り、履歴に足す (match loop 内)
func npcDeliver(ms *matchState, dispatcher runtime.MatchDispatcher, uid, text string, now time.Time) {
	cleaned := strings.TrimSpace(cleanChatText(text, maxChatLen))
	if ms.Npc == nil || cleaned == "" {
		return
	}
	data, err := json.Marshal(chatMessage{
		Text:      html.EscapeString(cleaned),
		Username:  npcKita.Name,
		UserID:    npcKita.ID,
		SessionID: npcKita.ID,
		Ts:        now.UnixMilli(),
		DN:        npcKita.Name,
		AI:        true,
	})
	if err != nil {
		logf("npcAI: 発言を JSON にできません: %v\n", err)
		return
	}
	if err := dispatcher.BroadcastMessage(opChat, data, nil, nil, true); err != nil {
		logf("npcAI: 発言を配信できません: %v\n", err)
	}
	chatHistoryGet(ms.WorldID).append(data)
	ms.Npc.hear(npcUtterance{Name: npcKita.Name, Text: cleaned, Self: true, At: now})
	ms.Npc.lastUID, ms.Npc.lastAt = uid, now
}

// rpcGetNpcs は部屋にいる NPC の一覧を返す。payload: {"worldId": N}
func rpcGetNpcs(_ context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetNpcs")()
	var req struct {
		WorldID int `json:"worldId"`
	}
	if payload != "" {
		if err := json.Unmarshal([]byte(payload), &req); err != nil {
			return "", runtime.NewError("invalid payload", 3)
		}
	}
	npcs := []npcDef{}
	if npcSvc != nil && npcSvc.cfg.worlds[req.WorldID] {
		npc := npcKita
		if at, ok := npcPositions.Load(req.WorldID); ok {
			pos := at.([2]float64)
			npc.X, npc.Z = pos[0], pos[1]
		}
		npcs = append(npcs, npc)
	}
	out, err := json.Marshal(map[string]any{"npcs": npcs})
	if err != nil {
		return "", fmt.Errorf("marshal npcs: %w", err)
	}
	return string(out), nil
}
