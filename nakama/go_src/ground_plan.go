package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/heroiclabs/nakama-common/runtime"
	"github.com/tommie/nakama-tommie-chat/groundplan"
)

// 地面の編集の「文章で敷く」。指示の文を Claude Haiku に渡し、敷く案 (タイルの並び) を、頼んだ本人にだけ返す。
// 頼めるのは、地面を編集できる人 (部屋の作成者と管理者) のうち、管理者と、Google 連携済みの人だけ。
//
//	planGround RPC → 検査と回数の判定 → すぐ応答 → goroutine で Haiku → MatchSignal("groundPlan") → 本人へ opGroundPlan
//
// ここでは地面を変えない。画面が案を下見で見せ、「敷く」を押したら、setGroundTiles に同じ cells を送る。
// AI がおかしな案を返しても、押すまでは何も変わらず、押した後も setGroundTiles の検査を通る。
// RPC の中で Haiku を待たないのは、Nakama が 1 つの WebSocket のメッセージを順番に処理するため (待つ間、その人の移動とチャットが止まる)。
// 指示文と案の読み取りは groundplan パッケージ。回数と費用の上限は NPC と同じ作り (npcGate) で、枠は別。
// 設計は docs/design/60-設計-地面の編集.md

const (
	groundPlanSignal = "groundPlan"
	// 保存のコレクションは NPC と同じ (npcUsageCollection)。キーを分けて、費用の枠を別にする
	groundPlanUsageKey = "ground_usage"

	groundPlanMaxTextRunes    = 200 // 指示の文の長さ
	groundPlanMaxMessageRunes = 200 // 画面に出す、AI の一言の長さ
	// 線 20 本でも切れない大きさ。思考も出力に数えられる (例文で測った最大は 932)
	groundPlanMaxTokens = 2048
	// 1 回の入力の上限の見積もり。例文で測ると約 2,400 で、指示文が最も長く、地面が入り組んでいても、これは超えない
	groundPlanMaxInputTokens = 8000
	// 1 回の費用の上限の見積もり。使用量が分からないときと、呼び出し中の分に使う
	groundPlanWorstCaseNanoUSD int64 = groundPlanMaxInputTokens*npcInputNanoUSD + groundPlanMaxTokens*npcOutputNanoUSD

	// 設定で変えない回数の決まり。頼めるのは、管理者と、Google 連携済みの部屋の作成者だけなので、小さくてよい
	groundPlanUserInterval = time.Second      // 1 人が次に頼めるまで
	groundPlanRoomPerMin   = 20               // 部屋の 1 分の回数
	groundPlanConcurrency  = 2                // サーバー全体の同時呼び出し数
	groundPlanTimeout      = 10 * time.Second // API を待つ時間 (NPC と同じ)
	// 返事の後の、費用の保存と、部屋への知らせを、それぞれ待つ時間
	groundPlanAfterTimeout = 5 * time.Second
)

// 案を作れなかった理由。画面が、利用者に見せる文に直す
const (
	groundPlanFailed   = "failed"   // API の失敗、時間切れ、費用の上限
	groundPlanRefused  = "refused"  // 安全上の理由で断られた
	groundPlanInvalid  = "invalid"  // 案が決まり (本数・範囲・種類) に合わない
	groundPlanTooLarge = "toolarge" // 案のタイルが 128 枚を超える (頼んだ範囲が広すぎる)
)

var errGroundPlanStopped = errors.New("ground plan: 答えが途中で終わった")

// groundPlanAsker は、今の地面と指示をまとめた文から、案を作る。エラーでも、分かる範囲の費用は返す
type groundPlanAsker func(ctx context.Context, userMessage string) (groundplan.Plan, int64, error)

type groundPlanConfig struct {
	enabled bool      // GROUND_AI_ENABLED が 1 か true
	gate    npcConfig // 回数と費用の決まり (GROUND_AI_USER_DAILY、GROUND_AI_DAILY_USD。ほかは定数)
}

func parseGroundPlanConfig(env map[string]string) groundPlanConfig {
	enabled := strings.ToLower(strings.TrimSpace(env["GROUND_AI_ENABLED"]))
	return groundPlanConfig{
		enabled: enabled == "1" || enabled == "true",
		gate: npcConfig{
			userInterval: groundPlanUserInterval,
			userDaily:    int(math.Ceil(envPositive(env, "GROUND_AI_USER_DAILY", 30))),
			roomPerMin:   groundPlanRoomPerMin,
			concurrency:  groundPlanConcurrency,
			dailyNanoUSD: int64(envPositive(env, "GROUND_AI_DAILY_USD", 0.2) * 1e9),
			timeout:      groundPlanTimeout,
		},
	}
}

type groundPlanService struct {
	gate    *npcGate
	timeout time.Duration
	ask     groundPlanAsker
	nextID  atomic.Int64
	// spawn は、Haiku を待つ仕事を始める。ふだんは goroutine。テストでは、その場で動かす
	spawn func(func())
}

func newGroundPlanService(cfg npcConfig, ask groundPlanAsker) *groundPlanService {
	s := &groundPlanService{
		gate:    newUsageGate(cfg, groundPlanUsageKey, groundPlanWorstCaseNanoUSD),
		timeout: cfg.timeout,
		ask:     ask,
		spawn:   func(f func()) { go f() },
	}
	// 案の番号は、起動した時刻から数え始める。再起動の後も、前の番号と重ならない (地面の版と同じ考え方)
	s.nextID.Store(time.Now().UnixMilli())
	return s
}

// groundPlanSvc は InitModule で 1 度だけ設定する。nil なら機能は無効
var groundPlanSvc *groundPlanService

func initGroundPlan(ctx context.Context, nk runtime.NakamaModule) {
	env, _ := ctx.Value(runtime.RUNTIME_CTX_ENV).(map[string]string)
	cfg := parseGroundPlanConfig(env)
	if !cfg.enabled {
		logf("groundPlan: 無効 (GROUND_AI_ENABLED が 1 でない)\n")
		return
	}
	// API キーは argv に出さないため env_file → os.Getenv 経由で取得
	key := os.Getenv("ANTHROPIC_API_KEY")
	if key == "" {
		logf("groundPlan: 無効 (ANTHROPIC_API_KEY が未設定)\n")
		return
	}
	// ANTHROPIC_BASE_URL は偽の API で確かめるときに使う。ふだんは空 (公式の接続先)
	s := newGroundPlanService(cfg.gate, newGroundPlanAsker(key, os.Getenv("ANTHROPIC_BASE_URL")))
	if err := s.gate.load(ctx, nk, time.Now()); err != nil {
		logf("groundPlan: 費用の記録を読めません (次の呼び出しで再試行): %v\n", err)
	}
	groundPlanSvc = s
	logf("groundPlan: 有効 userDaily=%d dailyUSD=%.2f timeout=%v\n", cfg.gate.userDaily, float64(cfg.gate.dailyNanoUSD)/1e9, cfg.gate.timeout)
}

// ── Claude API ──

// groundPlanRequest は Messages API (POST /v1/messages) のうち、使う項目だけの形
type groundPlanRequest struct {
	Model        string                 `json:"model"`
	MaxTokens    int                    `json:"max_tokens"`
	System       string                 `json:"system"`
	OutputConfig groundPlanOutputConfig `json:"output_config"`
	Messages     []npcMessage           `json:"messages"`
}

type groundPlanOutputConfig struct {
	Effort string           `json:"effort"`
	Format groundPlanFormat `json:"format"`
}

type groundPlanFormat struct {
	Type   string          `json:"type"`
	Schema json.RawMessage `json:"schema"`
}

// newGroundPlanAsker は Claude API で案を作る関数を返す。baseURL が空なら公式の接続先を使う
func newGroundPlanAsker(apiKey, baseURL string) groundPlanAsker {
	client := newNpcClient(apiKey, baseURL, groundPlanWorstCaseNanoUSD)
	return func(ctx context.Context, userMessage string) (groundplan.Plan, int64, error) {
		body, err := json.Marshal(groundPlanRequest{
			Model:     npcModel,
			MaxTokens: groundPlanMaxTokens,
			System:    groundplan.SystemPrompt,
			// 例文で確かめた設定 (effort は low)。答えの形は schema.json で決める
			OutputConfig: groundPlanOutputConfig{Effort: "low", Format: groundPlanFormat{Type: "json_schema", Schema: groundplan.Schema}},
			Messages:     []npcMessage{{Role: "user", Content: userMessage}},
		})
		if err != nil {
			return groundplan.Plan{}, 0, err
		}
		reply, lostCost, err := client.sendWithRetry(ctx, body)
		if reply.status != 0 && reply.status != http.StatusOK {
			err = errors.Join(newNpcAPIError(reply.status, reply.body), err)
		}
		if err != nil {
			return groundplan.Plan{}, lostCost, err
		}
		plan, cost, err := groundPlanParse(reply.body)
		return plan, cost + lostCost, err
	}
}

// groundPlanParse は 200 の応答から、案と費用を取り出す。
// 200 なら課金されているので、使用量が読めないときは多めに数える
func groundPlanParse(body []byte) (groundplan.Plan, int64, error) {
	var resp npcResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		return groundplan.Plan{}, groundPlanWorstCaseNanoUSD, fmt.Errorf("ground plan: 応答が JSON ではありません: %w", err)
	}
	cost := resp.Usage.InputTokens*npcInputNanoUSD + resp.Usage.OutputTokens*npcOutputNanoUSD
	if resp.Usage.InputTokens <= 0 {
		cost = groundPlanWorstCaseNanoUSD
	}
	logf("groundPlan: usage in=%d out=%d stop=%s\n", resp.Usage.InputTokens, resp.Usage.OutputTokens, resp.StopReason)
	// 形が保証されるのは、最後まで書き終えたときだけ。断られた答えと、途中で切れた答えは使わない
	switch resp.StopReason {
	case "end_turn":
	case "refusal":
		return groundplan.Plan{}, cost, errNpcRefused
	default:
		return groundplan.Plan{}, cost, fmt.Errorf("%w: stop_reason=%q", errGroundPlanStopped, resp.StopReason)
	}
	// 前に thinking ブロックが付くことがあるので、最後の text ブロックを読む
	for i := len(resp.Content) - 1; i >= 0; i-- {
		if resp.Content[i].Type == "text" {
			plan, err := groundplan.ParsePlan(resp.Content[i].Text)
			return plan, cost, err
		}
	}
	return groundplan.Plan{}, cost, errNpcEmpty
}

// ── RPC ──

type groundPlanJob struct {
	id      int64
	worldID int
	uid     string
	frame   groundplan.Frame
	kinds   map[[2]int]uint8 // 頼んだときの、まわりの地面 (部屋の位置 → 種類)
	message string           // Haiku に渡す文
}

// groundPlanResult は、案 1 つ。部屋への知らせ (MatchSignal) と、画面へ送る中身 (opGroundPlan) を兼ねる
type groundPlanResult struct {
	UID     string   `json:"uid,omitempty"`     // 届け先。画面へは送らない
	ID      int64    `json:"id"`                // planGround の応答の id
	Cells   [][3]int `json:"cells"`             // [x, z, 種類]。setGroundTiles にそのまま送れる
	Message string   `json:"message"`           // AI の一言 (HTML ではない。画面でエスケープして出す)
	Error   string   `json:"error,omitempty"`   // 案を作れなかった理由 (groundPlanFailed など)
	Clipped bool     `json:"clipped,omitempty"` // 部屋の外に出る分を省いた
}

// rpcPlanGround は、指示の文から、地面に敷く案を作り始める。
// payload: {"worldId": N, "text": "指示", "tile": [x, z], "dir": [fx, fz]}
// tile は頼んだ人のいるタイル、dir は「前」の向き (カメラの向きを 4 方向に丸めたもの。[0,-1] [0,1] [1,0] [-1,0] のどれか)。
// 応答: {"id": 案の番号, "left": 今日あと何回頼めるか}。案は後から、同じ id の opGroundPlan で、本人にだけ届く。地面は変えない
func rpcPlanGround(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcPlanGround")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	var req struct {
		WorldID int    `json:"worldId"`
		Text    string `json:"text"`
		Tile    []*int `json:"tile"` // [2]int で受けると、要素の足りない所と null が 0 になるので、ここで確かめる
		Dir     []*int `json:"dir"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	svc := groundPlanSvc
	if svc == nil {
		return "", runtime.NewError("ground ai disabled", 12)
	}
	w := getWorld(req.WorldID)
	if w == nil {
		return "", runtime.NewError("world not found", 5)
	}
	if !canEditGround(ctx, nk, w, uid) {
		return "", runtime.NewError("permission denied", 7)
	}
	if !canUseGroundPlan(ctx, nk, uid) {
		return "", runtime.NewError("ground ai needs google", 7)
	}
	// 切り詰めずに、制御文字と前後の空白を除いてから数える (長すぎる文を、黙って切り詰めて送らない)。
	// len はバイト数で、文字数より小さくならない。要求の大きさは、WebSocket の 1 通の上限で縛られている
	text := strings.TrimSpace(cleanChatText(req.Text, len(req.Text)))
	if text == "" || utf8.RuneCountInString(text) > groundPlanMaxTextRunes {
		return "", runtime.NewError("text must be 1-200 characters", 3)
	}
	tile, isTile := groundInts(req.Tile, 2)
	if !isTile || !isGroundCellInRoom(w, [2]int{tile[0], tile[1]}) {
		return "", runtime.NewError("invalid tile", 3)
	}
	dir, isDir := groundInts(req.Dir, 2)
	if !isDir {
		return "", runtime.NewError("invalid dir", 3)
	}
	frame, ok := groundplan.NewFrame(tile[0], tile[1], dir[0], dir[1])
	if !ok {
		return "", runtime.NewError("invalid dir", 3)
	}

	kinds, err := w.ground.kindsNear(ctx, nk, w, [2]int{tile[0], tile[1]}, groundplan.CoordLimit)
	switch {
	case errors.Is(err, errGroundDeleted):
		return "", runtime.NewError("world not found", 5)
	case err != nil:
		logf("groundPlan: 地面を読めません world=%d: %v\n", w.ID, err)
		return "", runtime.NewError("ground tiles unavailable", 13)
	}
	message, err := groundplan.UserMessage(groundPlanView(frame, kinds), text)
	if err != nil {
		logf("groundPlan: 渡す文を作れません: %v\n", err)
		return "", runtime.NewError("ground ai unavailable", 13)
	}

	// 部屋が動いていなければ、案を届けられない。費用と回数を使う前に断る
	worldMatchMu.Lock()
	isRunning := worldMatchIDs[w.ID] != ""
	worldMatchMu.Unlock()
	if !isRunning {
		return "", runtime.NewError("room not running", 9)
	}

	// 決まりに合う呼び出しだけを、回数に数える
	now := time.Now()
	switch svc.gate.admit(w.ID, uid, now) {
	case npcBusy:
		return "", runtime.NewError("ground ai busy", 8)
	case npcUserLimit:
		return "", runtime.NewError("ground ai daily limit", 8)
	case npcBudget:
		return "", runtime.NewError("ground ai budget", 8)
	}
	job := groundPlanJob{id: svc.nextID.Add(1), worldID: w.ID, uid: uid, frame: frame, kinds: kinds, message: message}
	left := svc.gate.userLeft(uid, now)
	svc.spawn(func() { svc.run(nk, w, job) })
	return fmt.Sprintf(`{"id":%d,"left":%d}`, job.id, left), nil
}

// canUseGroundPlan は、uid の人が、文章で敷く案を頼めるか (地面を編集できる人のうち)。
// 管理者と、Google 連携済みの人だけにする。端末認証だけの人も部屋を 1 つ持てるので、
// 許すと、アカウントを作り直すだけで、サーバー全体の 1 日の費用の枠を使い切れる
func canUseGroundPlan(ctx context.Context, nk runtime.NakamaModule, uid string) bool {
	return isAdmin(ctx, nk, uid) || isGoogleLinked(ctx, nk, uid)
}

// groundPlanView は、頼んだ人から見た、まわりの地面 (Haiku に見せる範囲)
func groundPlanView(frame groundplan.Frame, kinds map[[2]int]uint8) groundplan.Ground {
	view := groundplan.Ground{}
	for f := -groundplan.ViewRadius; f <= groundplan.ViewRadius; f++ {
		for r := -groundplan.ViewRadius; r <= groundplan.ViewRadius; r++ {
			p := groundplan.Pos{F: f, R: r}
			x, z := frame.ToRoom(p)
			// 道と川だけを見せる。後から種類が増えても、groundplan が知らない種類は草として扱う (絵の列がずれない)
			if kind := kinds[[2]int{x, z}]; kind == groundKindPath || kind == groundKindRiver {
				view[p] = groundplan.Kind(kind)
			}
		}
	}
	return view
}

// run は案を作って、部屋に戻す。goroutine で動き、失敗しても、理由を付けて必ず戻す (画面が待ち続けないように)
func (s *groundPlanService) run(nk runtime.NakamaModule, w *World, job groundPlanJob) {
	// goroutine の panic はサーバー全体を落とすため、ここでも止める (think の中は、think が止める)
	defer func() {
		if r := recover(); r != nil {
			logf("groundPlan: panic (run): %v\n", r)
		}
	}()
	started := time.Now()
	res, cost := s.think(nk, w, job)
	s.gate.end(job.worldID, cost, time.Now())

	// 費用の保存と知らせは、API の待ち時間を使い切った後でも行う。
	// 保存を先にし (知らせが詰まっても、使った費用は残す)、待ち時間は別々に取る (保存が遅くても、案は届ける)
	if cost > 0 {
		saveCtx, cancelSave := context.WithTimeout(context.Background(), groundPlanAfterTimeout)
		if err := s.gate.save(saveCtx, nk); err != nil {
			logf("groundPlan: 費用の記録を保存できません: %v\n", err)
		}
		cancelSave()
	}
	signalCtx, cancelSignal := context.WithTimeout(context.Background(), groundPlanAfterTimeout)
	defer cancelSignal()
	if _, err := signalRoom(signalCtx, nk, job.worldID, groundPlanSignal, res); err != nil {
		logf("groundPlan: 案を部屋 %d に送れません: %v\n", job.worldID, err)
	}
	logf("groundPlan: id=%d world=%d uid=%s%s ms=%d cells=%d error=%q costUSD=%.6f\n",
		job.id, job.worldID, job.uid, dn(job.uid), time.Since(started).Milliseconds(), len(res.Cells), res.Error, float64(cost)/1e9)
}

// think は、案と、かかった費用を返す
func (s *groundPlanService) think(nk runtime.NakamaModule, w *World, job groundPlanJob) (res groundPlanResult, cost int64) {
	res = groundPlanResult{UID: job.uid, ID: job.id, Cells: [][3]int{}, Error: groundPlanFailed}
	// goroutine の panic はサーバー全体を落とすため、ここで止める
	defer func() {
		if r := recover(); r != nil {
			logf("groundPlan: panic: %v\n", r)
			res.Cells, res.Message, res.Error = [][3]int{}, "", groundPlanFailed
			// API を呼んだ後かもしれず、使用量が分からないので、多めに数える
			cost = max(cost, groundPlanWorstCaseNanoUSD)
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), s.timeout)
	defer cancel()

	// その日の費用が分からないまま呼ぶと上限が効かないので、読めなければ呼ばない
	if err := s.gate.load(ctx, nk, time.Now()); err != nil {
		logf("groundPlan: 費用の記録を読めません: %v\n", err)
		return res, 0
	}
	if s.gate.overBudget() {
		logf("groundPlan: 1 日の費用の上限に達しています\n")
		return res, 0
	}
	plan, cost, err := s.ask(ctx, job.message)
	switch {
	case err == nil:
	case errors.Is(err, errNpcRefused):
		logf("groundPlan: 安全上の理由で断られました\n")
		res.Error = groundPlanRefused
		return res, cost
	case errors.Is(err, groundplan.ErrInvalidPlan):
		logf("groundPlan: 案を読めません: %v\n", err)
		res.Error = groundPlanInvalid
		return res, cost
	case ctx.Err() != nil:
		// 途中で切ると使用量が分からないため、多めに数える
		logf("groundPlan: 時間切れ (%v): %v\n", s.timeout, err)
		return res, max(cost, groundPlanWorstCaseNanoUSD)
	default:
		logf("groundPlan: API エラー: %v\n", err)
		return res, cost
	}
	cells, err := plan.Cells()
	if err != nil {
		logf("groundPlan: 案が決まりに合いません: %v\n", err)
		res.Error = groundPlanInvalid
		if errors.Is(err, groundplan.ErrTooLarge) {
			res.Error = groundPlanTooLarge
		}
		return res, cost
	}
	res.Cells, res.Clipped = groundPlanRoomCells(w, job.frame, job.kinds, cells)
	res.Message = strings.TrimSpace(cleanChatText(plan.Message, groundPlanMaxMessageRunes))
	res.Error = ""
	return res, cost
}

// groundPlanRoomCells は、案のタイルを、部屋の位置 ([x, z, 種類]) に直す。
// 部屋の外に出る分は省き (clipped)、頼んだときと同じ種類の所は、変わらないので入れない
func groundPlanRoomCells(w *World, frame groundplan.Frame, kinds map[[2]int]uint8, cells []groundplan.Cell) (out [][3]int, clipped bool) {
	out = make([][3]int, 0, len(cells))
	for _, c := range cells {
		x, z := frame.ToRoom(c.Pos)
		at := [2]int{x, z}
		if !isGroundCellInRoom(w, at) {
			clipped = true
			continue
		}
		if kinds[at] == uint8(c.Kind) {
			continue
		}
		out = append(out, [3]int{x, z, int(c.Kind)})
	}
	return out, clipped
}

// groundPlanDeliver は、案を、頼んだ本人の画面にだけ送る (match loop 内)。
// 同じ人が複数のタブで入っていれば、その全部に届く (画面は、自分の頼んだ id だけを使う)
func groundPlanDeliver(ms *matchState, dispatcher runtime.MatchDispatcher, payload json.RawMessage) {
	var res groundPlanResult
	if err := json.Unmarshal(payload, &res); err != nil || res.UID == "" {
		logf("groundPlan: 知らせを読めません: %v\n", err)
		return
	}
	var targets []runtime.Presence
	for _, p := range ms.Presences {
		if p.GetUserId() == res.UID {
			targets = append(targets, p)
		}
	}
	if len(targets) == 0 { // 返事を待つ間に、部屋を出た。targets が空だと全員に届くので、送らない
		return
	}
	res.UID = ""
	sendJSON(dispatcher, opGroundPlan, res, targets)
}
