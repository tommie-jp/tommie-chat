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

// AI の NPC。近くの人の発言に、Claude API を使って返事をする。どんな NPC がいるかは npc_defs.go。
//
//	opChat → npcOnChat (match loop 内で判定) → goroutine で API → MatchSignal("npcChat") → npcDeliver
//
// match loop は 10 Hz で回るので、API の待ちは必ず goroutine 側で行う。
// 回数と費用の制限は npc_gate.go、API 呼び出しは npc_claude.go。

const (
	npcReplyWindow = 30 * time.Second // 直前に返事した相手には、名前なしでも続けて返す
	npcMemoryMax   = 20               // 覚えている発言の数
	npcMemoryTTL   = 30 * time.Minute // 覚えている時間
)

// ── NPC ごとの状態 (match loop からだけ触る) ──

type npcUtterance struct {
	Name string
	Text string // エスケープ前の本文
	Self bool   // NPC 自身の発言 (同じ名前を名乗る人と区別する)
	At   time.Time
}

// npcActor は部屋にいる NPC 1 匹の状態。会話の記憶、返事の相手、動きは NPC ごとに別々に持つ
type npcActor struct {
	def *npcDef

	// 近くで聞いた会話。離れた場所の発言まで外部の API に送らないため、部屋の履歴は使わない
	heard   []npcUtterance
	lastUID string // 最後に返事をした相手
	lastAt  time.Time

	// 発言が外部に送られるという案内を見たセッション。NPC は自分から近づくので、
	// 案内を見る前の発言を API に送らないようにする
	noticed map[string]bool
	walk    npcWalk // 移動の状態 (npc_move.go)
}

// isNear は発言が NPC に届く距離かを返す
func (r *npcActor) isNear(p *playerPos) bool {
	// CX が負の間は位置が届いていない (X,Z は仮の 0)
	return p != nil && p.CX >= 0 && r.distTo(p) <= r.def.Radius
}

func (r *npcActor) distTo(p *playerPos) float64 { return math.Hypot(p.X-r.walk.x, p.Z-r.walk.z) }

// isPartner は uid の人と話している途中かを返す
func (r *npcActor) isPartner(uid string, now time.Time) bool {
	return uid != "" && uid == r.lastUID && now.Sub(r.lastAt) <= npcReplyWindow
}

// npcNotice は、クライアントが NPC の案内を表示したことを記録する。payload: {"id": "npc:..."}
func npcNotice(ms *matchState, sid string, data []byte) {
	var notice struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(data, &notice); err != nil {
		logf("npcAI: 案内の通知を読めません: %v\n", err)
		return
	}
	if npc := npcByID(ms, notice.ID); npc != nil {
		npc.noticed[sid] = true
	}
}

// npcLeave は退出した人の記録を消す
func npcLeave(ms *matchState, sid string) {
	for _, npc := range ms.Npcs {
		delete(npc.noticed, sid)
	}
}

func npcByID(ms *matchState, id string) *npcActor {
	for _, npc := range ms.Npcs {
		if npc.def.ID == id {
			return npc
		}
	}
	return nil
}

func (r *npcActor) hear(u npcUtterance) {
	next := append(r.heard, u)
	if len(next) > npcMemoryMax {
		next = next[len(next)-npcMemoryMax:]
	}
	r.heard = next
}

// recent は期限内の発言の写しを返す (goroutine に渡すため)
func (r *npcActor) recent(now time.Time) []npcUtterance {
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
func (r *npcActor) shouldReply(text, uid string, nearUsers int, now time.Time) bool {
	if strings.TrimSpace(text) == "" {
		return false
	}
	if nearUsers <= 1 || r.def.isCalled(text) {
		return true
	}
	return r.isPartner(uid, now)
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

// envPositive は、設定 key の正の数を返す。空か、使えない値なら def
func envPositive(env map[string]string, key string, def float64) float64 {
	raw := strings.TrimSpace(env[key])
	if raw == "" {
		return def
	}
	v, err := strconv.ParseFloat(raw, 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 {
		logf("設定: %s の値 %q は使えないため、初期値 %v にします\n", key, raw, def)
		return def
	}
	return v
}

func parseNpcConfig(env map[string]string) npcConfig {
	positive := func(key string, def float64) float64 { return envPositive(env, key, def) }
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

// newNpcActors は NPC のいる部屋なら NPC を作り、いなければ nil を返す
func newNpcActors(worldID int) []*npcActor {
	if npcSvc == nil || !npcSvc.cfg.worlds[worldID] {
		return nil
	}
	actors := make([]*npcActor, 0, len(npcDefs))
	for _, def := range npcDefs {
		npcPositions.Delete(npcPosKey{worldID, def.ID})
		actors = append(actors, newNpcActor(def))
	}
	return actors
}

func newNpcActor(def *npcDef) *npcActor {
	return &npcActor{def: def, noticed: map[string]bool{}, walk: newNpcWalk(def)}
}

// npcOnChat はプレイヤーの発言 1 件を近くの NPC に聞かせ、必要なら 1 匹が返事を始める (match loop 内)
func npcOnChat(nk runtime.NakamaModule, dispatcher runtime.MatchDispatcher, ms *matchState, sid, text string, now time.Time) {
	speaker, ok := ms.Presences[sid]
	if npcSvc == nil || !ok || strings.TrimSpace(text) == "" {
		return
	}
	listeners := npcListeners(ms, sid)
	if len(listeners) == 0 {
		return
	}
	uid := speaker.GetUserId()
	name := html.UnescapeString(ms.Positions[sid].DisplayName) // 保存時にエスケープされている
	if name == "" {
		name = speaker.GetUsername()
	}
	for _, npc := range listeners {
		npc.hear(npcUtterance{Name: name, Text: text, At: now})
	}

	npc := npcPick(ms, listeners, sid, text, now)
	if npc == nil {
		return
	}
	switch npcSvc.gate.begin(ms.WorldID, uid, now) {
	case npcCanned:
		npcDeliver(ms, dispatcher, npc.def.ID, uid, npc.def.canned.limit, now)
	case npcCall:
		worldMatchMu.Lock()
		matchID := worldMatchIDs[ms.WorldID]
		worldMatchMu.Unlock()
		go npcSvc.reply(nk, matchID, npcJob{def: npc.def, worldID: ms.WorldID, uid: uid, heard: npc.recent(now)})
	}
}

// npcListeners は sid の人の発言が届く NPC を返す。案内をまだ見せていない NPC には聞かせない
func npcListeners(ms *matchState, sid string) []*npcActor {
	var out []*npcActor
	for _, npc := range ms.Npcs {
		if npc.noticed[sid] && npc.isNear(ms.Positions[sid]) {
			out = append(out, npc)
		}
	}
	return out
}

// npcPick は発言が届いた NPC から、返事をする 1 匹を選ぶ。誰も返さないなら nil。
// 優先する順は、先に名前を呼ばれた、最後に話した、近くにいる
func npcPick(ms *matchState, listeners []*npcActor, sid, text string, now time.Time) *npcActor {
	uid, pos := ms.Presences[sid].GetUserId(), ms.Positions[sid]
	var called, partner, nearest *npcActor
	for _, npc := range listeners {
		if !npc.shouldReply(text, uid, npc.nearUsers(ms), now) {
			continue
		}
		if npc.def.isCalled(text) && (called == nil || npc.def.calledAt(text) < called.def.calledAt(text)) {
			called = npc
		}
		if npc.isPartner(uid, now) && (partner == nil || npc.lastAt.After(partner.lastAt)) {
			partner = npc
		}
		if nearest == nil || npc.distTo(pos) < nearest.distTo(pos) {
			nearest = npc
		}
	}
	switch {
	case called != nil:
		return called
	case partner != nil:
		return partner
	default:
		return nearest
	}
}

// nearUsers は NPC の近くにいる人数。同じ人が複数のタブで入っていても 1 人と数える
func (r *npcActor) nearUsers(ms *matchState) int {
	near := map[string]struct{}{}
	for sid, pos := range ms.Positions {
		if !r.isNear(pos) {
			continue
		}
		if p, ok := ms.Presences[sid]; ok {
			near[p.GetUserId()] = struct{}{}
		}
	}
	return len(near)
}

type npcJob struct {
	def     *npcDef
	worldID int
	uid     string // 返事の相手
	heard   []npcUtterance
}

type npcChatPayload struct {
	NpcID string `json:"npcId"`
	UID   string `json:"uid"`
	Text  string `json:"text"`
}

// reply は返事を作って部屋に戻す。goroutine で動き、失敗しても定型文を返す
func (s *npcService) reply(nk runtime.NakamaModule, matchID string, job npcJob) {
	started := time.Now()
	text, cost := s.think(nk, job)
	s.gate.end(job.worldID, cost, time.Now())

	// 費用の保存と配信は、API の待ち時間を使い切った後でも行う
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	data, err := json.Marshal(map[string]any{"type": "npcChat", "payload": npcChatPayload{NpcID: job.def.ID, UID: job.uid, Text: text}})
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
	logf("npcAI: reply npc=%s world=%d uid=%s ms=%d costUSD=%.6f\n", job.def.ID, job.worldID, shortSID(job.uid), time.Since(started).Milliseconds(), float64(cost)/1e9)
}

// think は返事の本文と、かかった費用を返す
func (s *npcService) think(nk runtime.NakamaModule, job npcJob) (text string, cost int64) {
	// goroutine の panic はサーバー全体を落とすため、ここで止める
	defer func() {
		if r := recover(); r != nil {
			logf("npcAI: panic: %v\n", r)
			text = job.def.canned.failed
		}
	}()
	if s.respond == nil {
		return job.def.canned.failed, 0
	}
	ctx, cancel := context.WithTimeout(context.Background(), s.cfg.timeout)
	defer cancel()

	// その日の費用が分からないまま呼ぶと上限が効かないので、読めなければ呼ばない
	if err := s.gate.load(ctx, nk, time.Now()); err != nil {
		logf("npcAI: 費用の記録を読めません: %v\n", err)
		return job.def.canned.failed, 0
	}
	if s.gate.overBudget() {
		return job.def.canned.limit, 0
	}
	ans, err := s.respond(ctx, job.def, job.heard)
	switch {
	case err == nil:
		return ans.text, ans.costNanoUSD
	case errors.Is(err, errNpcRefused):
		logf("npcAI: 安全上の理由で返事が断られました\n")
		return job.def.canned.refused, ans.costNanoUSD
	case ctx.Err() != nil:
		// 途中で切ると使用量が分からないため、多めに数える
		logf("npcAI: 時間切れ (%v): %v\n", s.cfg.timeout, err)
		return job.def.canned.failed, max(ans.costNanoUSD, npcWorstCaseNanoUSD)
	default:
		logf("npcAI: API エラー: %v\n", err)
		return job.def.canned.failed, ans.costNanoUSD
	}
}

// npcDeliver は NPC の発言を部屋の全員に配り、履歴に足す (match loop 内)
func npcDeliver(ms *matchState, dispatcher runtime.MatchDispatcher, npcID, uid, text string, now time.Time) {
	cleaned := strings.TrimSpace(cleanChatText(text, maxChatLen))
	npc := npcByID(ms, npcID)
	if npc == nil || cleaned == "" {
		logf("npcAI: 発言を配信しません: npc=%q len=%d\n", npcID, len(cleaned))
		return
	}
	data, err := json.Marshal(chatMessage{
		Text:      html.EscapeString(cleaned),
		Username:  npc.def.Name,
		UserID:    npc.def.ID,
		SessionID: npc.def.ID,
		Ts:        now.UnixMilli(),
		DN:        npc.def.Name,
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
	npc.hear(npcUtterance{Name: npc.def.selfName, Text: cleaned, Self: true, At: now})
	npc.lastUID, npc.lastAt = uid, now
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
		for _, def := range npcDefs {
			npc := *def
			if at, ok := npcPositions.Load(npcPosKey{req.WorldID, def.ID}); ok {
				pos := at.([2]float64)
				npc.X, npc.Z = pos[0], pos[1]
			}
			npcs = append(npcs, npc)
		}
	}
	out, err := json.Marshal(map[string]any{"npcs": npcs})
	if err != nil {
		return "", fmt.Errorf("marshal npcs: %w", err)
	}
	return string(out), nil
}
