package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
	"github.com/tommie/nakama-tommie-chat/groundplan"
)

// ── 道具 ──

type groundPlanCall struct {
	message string
}

// groundPlanFakeAsker は、渡された文を控えて、決めた案を返す
func groundPlanFakeAsker(calls *[]groundPlanCall, plan groundplan.Plan, cost int64, err error) groundPlanAsker {
	return func(_ context.Context, message string) (groundplan.Plan, int64, error) {
		*calls = append(*calls, groundPlanCall{message})
		return plan, cost, err
	}
}

func groundPlanTestConfig() npcConfig {
	return parseGroundPlanConfig(map[string]string{"GROUND_AI_ENABLED": "1"}).gate
}

// useGroundPlan は、ask で案を作るサービスを、その場で動く形で用意する (終わったら元に戻す)
func useGroundPlan(t *testing.T, cfg npcConfig, ask groundPlanAsker) *groundPlanService {
	t.Helper()
	s := newGroundPlanService(cfg, ask)
	s.spawn = func(f func()) { f() }
	prev := groundPlanSvc
	groundPlanSvc = s
	t.Cleanup(func() { groundPlanSvc = prev })
	return s
}

func planGround(nk runtime.NakamaModule, uid string, worldID int, text string, tile, dir [2]int) (string, error) {
	payload, err := json.Marshal(map[string]any{"worldId": worldID, "text": text, "tile": tile, "dir": dir})
	if err != nil {
		panic(err)
	}
	return rpcPlanGround(treasureCtx(uid), nil, nil, nk, string(payload))
}

// groundPlanNakama は、地面の保存先に、費用の記録 (npc_ai コレクション) の読み書きを足したもの
type groundPlanNakama struct {
	*groundFakeNakama
	usage     map[string]string
	usageKeys []string // 書いたキー (呼んだ順)
}

func newGroundPlanNakama() *groundPlanNakama {
	return &groundPlanNakama{groundFakeNakama: newGroundFake(), usage: map[string]string{}}
}

func (f *groundPlanNakama) StorageRead(ctx context.Context, reads []*runtime.StorageRead) ([]*api.StorageObject, error) {
	if len(reads) != 1 || reads[0].Collection != npcUsageCollection {
		return f.groundFakeNakama.StorageRead(ctx, reads)
	}
	if value, ok := f.usage[reads[0].Key]; ok {
		return []*api.StorageObject{{Key: reads[0].Key, Value: value}}, nil
	}
	return nil, nil
}

func (f *groundPlanNakama) StorageWrite(ctx context.Context, writes []*runtime.StorageWrite) ([]*api.StorageObjectAck, error) {
	if len(writes) != 1 || writes[0].Collection != npcUsageCollection {
		return f.groundFakeNakama.StorageWrite(ctx, writes)
	}
	f.usage[writes[0].Key] = writes[0].Value
	f.usageKeys = append(f.usageKeys, writes[0].Key)
	return nil, nil
}

// groundPlans は、部屋へ送った案の知らせ (古い順)
func groundPlans(t *testing.T, f *groundFakeNakama) []groundPlanResult {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []groundPlanResult
	for _, raw := range f.signals {
		var sig struct {
			Type    string           `json:"type"`
			Payload groundPlanResult `json:"payload"`
		}
		if err := json.Unmarshal([]byte(raw), &sig); err != nil {
			t.Fatal(err)
		}
		if sig.Type == groundPlanSignal {
			out = append(out, sig.Payload)
		}
	}
	return out
}

func onlyGroundPlan(t *testing.T, f *groundFakeNakama) groundPlanResult {
	t.Helper()
	plans := groundPlans(t, f)
	if len(plans) != 1 {
		t.Fatalf("案の知らせが %d 件", len(plans))
	}
	return plans[0]
}

func planLine(kind string, f0, r0, f1, r1 int) groundplan.Line {
	return groundplan.Line{Kind: kind, From: groundplan.Point{Forward: f0, Right: r0}, To: groundplan.Point{Forward: f1, Right: r1}}
}

func rpcErrorMessage(err error) string {
	var rerr *runtime.Error
	if errors.As(err, &rerr) {
		return fmt.Sprintf("%d %s", rerr.Code, rerr.Message)
	}
	return fmt.Sprint(err)
}

var groundPlanNorth = [2]int{0, -1} // 入室したときの前

// ── RPC ──

func TestPlanGround_ReturnsCellsInRoomCoordinatesWithoutChangingGround(t *testing.T) {
	w := newGroundRoom(t, 9301, 8)
	nk := newGroundFake()
	var calls []groundPlanCall
	plan := groundplan.Plan{Lines: []groundplan.Line{planLine("path", 0, 0, 2, 0), planLine("river", 2, 1, 2, 1)}, Message: "道と川です"}
	useGroundPlan(t, groundPlanTestConfig(), groundPlanFakeAsker(&calls, plan, 1000, nil))

	out, err := planGround(nk, groundOwner, w.ID, " 前へ道を 2 枚 ", [2]int{2, 5}, groundPlanNorth)
	if err != nil {
		t.Fatal(err)
	}
	var ack struct {
		ID   int64 `json:"id"`
		Left int   `json:"left"`
	}
	if err := json.Unmarshal([]byte(out), &ack); err != nil || ack.ID == 0 || ack.Left != 29 {
		t.Errorf("応答: %s (%v)", out, err)
	}
	got := onlyGroundPlan(t, nk)
	// 北を向いていると、前は z が減るほう、右は x が減るほう (東)
	want := [][3]int{{2, 5, groundKindPath}, {2, 4, groundKindPath}, {2, 3, groundKindPath}, {1, 3, groundKindRiver}}
	if !reflect.DeepEqual(got.Cells, want) {
		t.Errorf("cells = %v, want %v", got.Cells, want)
	}
	if got.ID != ack.ID || got.UID != groundOwner || got.Message != "道と川です" || got.Error != "" || got.Clipped {
		t.Errorf("案: %+v", got)
	}
	if !strings.HasSuffix(calls[0].message, `"前へ道を 2 枚"`) {
		t.Errorf("指示の文: %q", calls[0].message)
	}
	if tiles := getGround(t, nk, groundOwner, w.ID).Tiles; len(tiles) != 0 {
		t.Errorf("案を作っただけで地面が変わった: %v", tiles)
	}
}

func TestPlanGround_ShowsGroundRelativeToTheCamera(t *testing.T) {
	w := newGroundRoom(t, 9302, 8)
	nk := newGroundFake()
	mustSetGround(t, nk, w.ID, [3]int{5, 5, groundKindPath}, [3]int{2, 5, groundKindRiver})
	var calls []groundPlanCall
	useGroundPlan(t, groundPlanTestConfig(), groundPlanFakeAsker(&calls, groundplan.Plan{}, 0, nil))

	// (2,5) に立って西 (x が増えるほう) を向くと、(5,5) の道は、まっすぐ 3 枚先
	if _, err := planGround(nk, groundOwner, w.ID, "道を伸ばして", [2]int{2, 5}, [2]int{1, 0}); err != nil {
		t.Fatal(err)
	}
	msg := calls[0].message
	for _, want := range []string{"足元のタイル (forward=0, right=0): 川", "- path (道): forward=3, right=0\n"} {
		if !strings.Contains(msg, want) {
			t.Errorf("%q がない:\n%s", want, msg)
		}
	}
}

func TestPlanGround_DropsUnchangedCellsAndClipsAtTheRoomEdge(t *testing.T) {
	w := newGroundRoom(t, 9303, 2) // 一辺 8 枚。位置は -4〜3
	nk := newGroundFake()
	mustSetGround(t, nk, w.ID, [3]int{0, 1, groundKindPath})
	var calls []groundPlanCall
	// (0,2) から北へ 8 枚。(0,1) はもう道で、(0,-5) から先は部屋の外
	plan := groundplan.Plan{Lines: []groundplan.Line{planLine("path", 0, 0, 8, 0)}}
	useGroundPlan(t, groundPlanTestConfig(), groundPlanFakeAsker(&calls, plan, 0, nil))

	if _, err := planGround(nk, groundOwner, w.ID, "前へ", [2]int{0, 2}, groundPlanNorth); err != nil {
		t.Fatal(err)
	}
	got := onlyGroundPlan(t, nk)
	want := [][3]int{{0, 2, groundKindPath}, {0, 0, groundKindPath}, {0, -1, groundKindPath}, {0, -2, groundKindPath}, {0, -3, groundKindPath}, {0, -4, groundKindPath}}
	if !reflect.DeepEqual(got.Cells, want) || !got.Clipped {
		t.Errorf("cells = %v clipped=%v, want %v", got.Cells, got.Clipped, want)
	}
}

func TestPlanGround_CellsCanBeLaidAsTheyAre(t *testing.T) {
	w := newGroundRoom(t, 9304, 8)
	nk := newGroundFake()
	var calls []groundPlanCall
	plan := groundplan.Plan{Lines: []groundplan.Line{planLine("path", 0, 0, 3, 3)}}
	useGroundPlan(t, groundPlanTestConfig(), groundPlanFakeAsker(&calls, plan, 0, nil))
	if _, err := planGround(nk, groundOwner, w.ID, "斜めに", [2]int{0, 0}, groundPlanNorth); err != nil {
		t.Fatal(err)
	}
	cells := onlyGroundPlan(t, nk).Cells
	if _, err := setGround(nk, groundOwner, w.ID, cells...); err != nil {
		t.Fatalf("案をそのまま敷けない: %v", err)
	}
	if tiles := getGround(t, nk, groundOwner, w.ID).Tiles; len(tiles) != len(cells) || len(cells) != 7 {
		t.Errorf("敷いた枚数 %d、案 %d 枚", len(tiles), len(cells))
	}
}

func TestPlanGround_RejectsBeforeCallingTheAPI(t *testing.T) {
	w := newGroundRoom(t, 9305, 8)
	nk := newGroundFake()
	var calls []groundPlanCall
	useGroundPlan(t, groundPlanTestConfig(), groundPlanFakeAsker(&calls, groundplan.Plan{}, 0, nil))
	long := strings.Repeat("あ", groundPlanMaxTextRunes+1)
	for _, tc := range []struct {
		name  string
		uid   string
		world int
		text  string
		tile  [2]int
		dir   [2]int
		want  string
	}{
		{"部屋がない", groundOwner, 9399, "道", [2]int{0, 0}, groundPlanNorth, "5 world not found"},
		{"持ち主でない", "someone-else", w.ID, "道", [2]int{0, 0}, groundPlanNorth, "7 permission denied"},
		{"文が空", groundOwner, w.ID, " \n ", [2]int{0, 0}, groundPlanNorth, "3 text must be 1-200 characters"},
		{"文が長い", groundOwner, w.ID, long, [2]int{0, 0}, groundPlanNorth, "3 text must be 1-200 characters"},
		{"制御文字と空白を挟んだ長い文", groundOwner, w.ID, " \r\t" + long + strings.Repeat("い", 50), [2]int{0, 0}, groundPlanNorth, "3 text must be 1-200 characters"},
		{"部屋の外のタイル", groundOwner, w.ID, "道", [2]int{16, 0}, groundPlanNorth, "3 invalid tile"},
		{"斜めの向き", groundOwner, w.ID, "道", [2]int{0, 0}, [2]int{1, 1}, "3 invalid dir"},
		{"向きがない", groundOwner, w.ID, "道", [2]int{0, 0}, [2]int{0, 0}, "3 invalid dir"},
	} {
		_, err := planGround(nk, tc.uid, tc.world, tc.text, tc.tile, tc.dir)
		if got := rpcErrorMessage(err); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
	if _, err := rpcPlanGround(treasureCtx(groundOwner), nil, nil, nk, fmt.Sprintf(`{"worldId":%d,"text":"道","tile":[0],"dir":[0,-1]}`, w.ID)); rpcErrorMessage(err) != "3 invalid tile" {
		t.Errorf("要素の足りないタイル: %v", err)
	}
	if len(calls) != 0 || len(groundPlans(t, nk)) != 0 {
		t.Errorf("断ったのに API を呼んだ: %d 回", len(calls))
	}
	if left := groundPlanSvc.gate.userLeft(groundOwner, time.Now()); left != 30 {
		t.Errorf("断った分を回数に数えた: 残り %d", left)
	}
}

func TestPlanGround_OnlyAdminsAndGoogleLinkedOwners(t *testing.T) {
	const admin = "ground-plan-admin"
	adminUIDs[admin] = true
	t.Cleanup(func() { delete(adminUIDs, admin) })
	w := newGroundRoom(t, 9307, 8)
	nk := newGroundFake()
	nk.guests = map[string]bool{groundOwner: true, admin: true} // どちらも Google と連携していない
	var calls []groundPlanCall
	cfg := groundPlanTestConfig()
	cfg.userInterval = 0
	useGroundPlan(t, cfg, groundPlanFakeAsker(&calls, groundplan.Plan{}, 0, nil))
	ai := func(uid string) bool {
		out, err := rpcGetGroundTiles(treasureCtx(uid), nil, nil, nk, fmt.Sprintf(`{"worldId":%d}`, w.ID))
		if err != nil {
			t.Fatal(err)
		}
		return strings.Contains(out, `"ai":true`)
	}

	// 端末認証だけの作成者: タップでは敷けるが、文章では頼めない
	_, err := planGround(nk, groundOwner, w.ID, "道", [2]int{0, 0}, groundPlanNorth)
	if got := rpcErrorMessage(err); got != "7 ground ai needs google" || len(calls) != 0 || ai(groundOwner) {
		t.Errorf("端末認証だけの作成者: %q、API %d 回、ai=%v", got, len(calls), ai(groundOwner))
	}
	if _, err := setGround(nk, groundOwner, w.ID, [3]int{0, 0, groundKindPath}); err != nil {
		t.Errorf("タップで敷けなくなった: %v", err)
	}
	// 管理者は、Google と連携していなくても頼める
	if _, err := planGround(nk, admin, w.ID, "道", [2]int{0, 0}, groundPlanNorth); err != nil || !ai(admin) {
		t.Errorf("管理者: %v、ai=%v", err, ai(admin))
	}
	// Google と連携すると、作成者も頼める
	nk.mu.Lock()
	nk.guests = nil
	nk.mu.Unlock()
	if _, err := planGround(nk, groundOwner, w.ID, "道", [2]int{0, 0}, groundPlanNorth); err != nil || !ai(groundOwner) {
		t.Errorf("連携済みの作成者: %v、ai=%v", err, ai(groundOwner))
	}
}

func TestPlanGround_DisabledWithoutService(t *testing.T) {
	w := newGroundRoom(t, 9306, 8)
	prev := groundPlanSvc
	groundPlanSvc = nil
	t.Cleanup(func() { groundPlanSvc = prev })
	_, err := planGround(newGroundFake(), groundOwner, w.ID, "道", [2]int{0, 0}, groundPlanNorth)
	if got := rpcErrorMessage(err); got != "12 ground ai disabled" {
		t.Errorf("got %q", got)
	}
}

func TestPlanGround_ReportsWhyThereIsNoPlan(t *testing.T) {
	tooFar := groundplan.Plan{Lines: []groundplan.Line{planLine("path", 0, 0, groundplan.CoordLimit+1, 0)}}
	tooWide := groundplan.Plan{}
	for f := 0; f < 7; f++ { // 7 × 21 = 147 枚
		tooWide.Lines = append(tooWide.Lines, planLine("river", f, -10, f, 10))
	}
	for i, tc := range []struct {
		name string
		plan groundplan.Plan
		err  error
		want string
	}{
		{"API の失敗", groundplan.Plan{}, errors.New("boom"), groundPlanFailed},
		{"断られた", groundplan.Plan{}, errNpcRefused, groundPlanRefused},
		{"JSON でない", groundplan.Plan{}, fmt.Errorf("%w: JSON でない", groundplan.ErrInvalidPlan), groundPlanInvalid},
		{"範囲の外", tooFar, nil, groundPlanInvalid},
		{"広すぎる", tooWide, nil, groundPlanTooLarge},
	} {
		w := newGroundRoom(t, 9310+i, 8)
		nk := newGroundFake()
		var calls []groundPlanCall
		useGroundPlan(t, groundPlanTestConfig(), groundPlanFakeAsker(&calls, tc.plan, 500, tc.err))
		if _, err := planGround(nk, groundOwner, w.ID, "道", [2]int{0, 0}, groundPlanNorth); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		got := onlyGroundPlan(t, nk)
		if got.Error != tc.want || len(got.Cells) != 0 || got.Cells == nil {
			t.Errorf("%s: %+v", tc.name, got)
		}
	}
}

func TestPlanGround_CleansTheMessage(t *testing.T) {
	w := newGroundRoom(t, 9320, 8)
	nk := newGroundFake()
	var calls []groundPlanCall
	plan := groundplan.Plan{Message: " 道\x00です" + strings.Repeat("あ", 300)}
	useGroundPlan(t, groundPlanTestConfig(), groundPlanFakeAsker(&calls, plan, 0, nil))
	if _, err := planGround(nk, groundOwner, w.ID, "こんにちは", [2]int{0, 0}, groundPlanNorth); err != nil {
		t.Fatal(err)
	}
	got := onlyGroundPlan(t, nk)
	if !strings.HasPrefix(got.Message, "道です") || len([]rune(got.Message)) > groundPlanMaxMessageRunes || got.Error != "" {
		t.Errorf("message = %q (%d 文字) error=%q", got.Message, len([]rune(got.Message)), got.Error)
	}
}

func TestPlanGround_AcceptsExactly200Characters(t *testing.T) {
	w := newGroundRoom(t, 9321, 8)
	nk := newGroundFake()
	var calls []groundPlanCall
	useGroundPlan(t, groundPlanTestConfig(), groundPlanFakeAsker(&calls, groundplan.Plan{}, 0, nil))
	text := strings.Repeat("あ", groundPlanMaxTextRunes)
	if _, err := planGround(nk, groundOwner, w.ID, "\n"+text+" ", [2]int{0, 0}, groundPlanNorth); err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(calls[0].message, `"`+text+`"`) {
		t.Errorf("文が切られた: %d バイト", len(calls[0].message))
	}
}

func TestPlanGround_RejectsWhenTheRoomIsNotRunning(t *testing.T) {
	w := newGroundRoom(t, 9322, 8)
	worldMatchMu.Lock()
	delete(worldMatchIDs, w.ID)
	worldMatchMu.Unlock()
	var calls []groundPlanCall
	useGroundPlan(t, groundPlanTestConfig(), groundPlanFakeAsker(&calls, groundplan.Plan{}, 0, nil))
	_, err := planGround(newGroundFake(), groundOwner, w.ID, "道", [2]int{0, 0}, groundPlanNorth)
	if got := rpcErrorMessage(err); got != "9 room not running" || len(calls) != 0 {
		t.Errorf("got %q、API %d 回", got, len(calls))
	}
	if left := groundPlanSvc.gate.userLeft(groundOwner, time.Now()); left != 30 {
		t.Errorf("届けられない分を回数に数えた: 残り %d", left)
	}
}

func TestPlanGround_KindNumbersMatchThePackage(t *testing.T) {
	// 部屋の種類の番号を、そのまま groundplan.Kind として使っている
	if groundKindNone != int(groundplan.Grass) || groundKindPath != int(groundplan.Path) || groundKindRiver != int(groundplan.River) {
		t.Error("ground_edit.go の種類の番号が、groundplan と合わない")
	}
	frame, _ := groundplan.NewFrame(0, 0, 0, -1)
	view := groundPlanView(frame, map[[2]int]uint8{{0, -1}: groundKindPath, {0, -2}: 9})
	if len(view) != 1 || view[groundplan.Pos{F: 1, R: 0}] != groundplan.Path {
		t.Errorf("知らない種類を見せた: %v", view)
	}
}

// ── 返事が来ないとき ──

func TestPlanGround_CountsWorstCaseWhenTheAnswerIsLost(t *testing.T) {
	slow := func(ctx context.Context, _ string) (groundplan.Plan, int64, error) {
		<-ctx.Done()
		return groundplan.Plan{}, 0, ctx.Err()
	}
	panics := func(context.Context, string) (groundplan.Plan, int64, error) { panic("boom") }
	for i, tc := range []struct {
		name string
		ask  groundPlanAsker
	}{{"時間切れ", slow}, {"panic", panics}} {
		w := newGroundRoom(t, 9350+i, 8)
		nk := newGroundFake()
		cfg := groundPlanTestConfig()
		cfg.timeout = 20 * time.Millisecond
		s := useGroundPlan(t, cfg, tc.ask)
		if _, err := planGround(nk, groundOwner, w.ID, "道", [2]int{0, 0}, groundPlanNorth); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		got := onlyGroundPlan(t, nk)
		if got.Error != groundPlanFailed || len(got.Cells) != 0 {
			t.Errorf("%s: %+v", tc.name, got)
		}
		// 課金されたか分からないので、多めに数える。実行枠は空ける
		if s.gate.spentNanoUSD != groundPlanWorstCaseNanoUSD || s.gate.active != 0 || s.gate.roomBusy[w.ID] {
			t.Errorf("%s: spent=%d active=%d busy=%v", tc.name, s.gate.spentNanoUSD, s.gate.active, s.gate.roomBusy[w.ID])
		}
	}
}

func TestPlanGround_DoesNotCallTheAPIWhenUsageIsUnreadable(t *testing.T) {
	w := newGroundRoom(t, 9352, 8)
	nk := newGroundFake()
	getGround(t, nk, groundOwner, w.ID) // 地面は先に読んでおく
	nk.readErr = errors.New("db down")  // この後、費用の記録は読めない
	var calls []groundPlanCall
	s := useGroundPlan(t, groundPlanTestConfig(), groundPlanFakeAsker(&calls, groundplan.Plan{}, 0, nil))
	if _, err := planGround(nk, groundOwner, w.ID, "道", [2]int{0, 0}, groundPlanNorth); err != nil {
		t.Fatal(err)
	}
	if got := onlyGroundPlan(t, nk); got.Error != groundPlanFailed || len(calls) != 0 {
		t.Errorf("費用が分からないのに API を呼んだ: %+v、%d 回", got, len(calls))
	}
	if s.gate.active != 0 {
		t.Error("実行枠が空いていない")
	}
}

// ── 回数と費用 ──

func TestPlanGround_DailyLimitPerUser(t *testing.T) {
	w := newGroundRoom(t, 9330, 8)
	nk := newGroundFake()
	cfg := groundPlanTestConfig()
	cfg.userDaily, cfg.userInterval = 2, 0
	var calls []groundPlanCall
	useGroundPlan(t, cfg, groundPlanFakeAsker(&calls, groundplan.Plan{}, 0, nil))
	for i := 0; i < 2; i++ {
		if _, err := planGround(nk, groundOwner, w.ID, "道", [2]int{0, 0}, groundPlanNorth); err != nil {
			t.Fatalf("%d 回目: %v", i+1, err)
		}
	}
	_, err := planGround(nk, groundOwner, w.ID, "道", [2]int{0, 0}, groundPlanNorth)
	if got := rpcErrorMessage(err); got != "8 ground ai daily limit" {
		t.Errorf("got %q", got)
	}
	if len(calls) != 2 {
		t.Errorf("API を %d 回呼んだ", len(calls))
	}
}

func TestPlanGround_OneAtATimeAndFreesTheSlot(t *testing.T) {
	w := newGroundRoom(t, 9331, 8)
	nk := newGroundFake()
	cfg := groundPlanTestConfig()
	cfg.userInterval = 0
	var calls []groundPlanCall
	s := useGroundPlan(t, cfg, groundPlanFakeAsker(&calls, groundplan.Plan{}, 0, nil))
	var pending []func()
	s.spawn = func(f func()) { pending = append(pending, f) } // 返事が来るまで止めておく

	if _, err := planGround(nk, groundOwner, w.ID, "道", [2]int{0, 0}, groundPlanNorth); err != nil {
		t.Fatal(err)
	}
	_, err := planGround(nk, groundOwner, w.ID, "川", [2]int{0, 0}, groundPlanNorth)
	if got := rpcErrorMessage(err); got != "8 ground ai busy" {
		t.Errorf("返事を待つ間の 2 回目: %q", got)
	}
	pending[0]()
	if _, err := planGround(nk, groundOwner, w.ID, "川", [2]int{0, 0}, groundPlanNorth); err != nil {
		t.Errorf("返事が来た後: %v", err)
	}
}

func TestPlanGround_BudgetIsSeparateFromNpcAndSurvivesRestart(t *testing.T) {
	w := newGroundRoom(t, 9332, 8)
	nk := newGroundPlanNakama()
	cfg := groundPlanTestConfig()
	cfg.userInterval = 0
	var calls []groundPlanCall
	useGroundPlan(t, cfg, groundPlanFakeAsker(&calls, groundplan.Plan{}, cfg.dailyNanoUSD, nil))
	if _, err := planGround(nk, groundOwner, w.ID, "道", [2]int{0, 0}, groundPlanNorth); err != nil {
		t.Fatal(err)
	}
	if len(nk.usageKeys) != 1 || nk.usageKeys[0] != groundPlanUsageKey || groundPlanUsageKey == npcUsageKey {
		t.Errorf("費用を書いたキー: %v", nk.usageKeys)
	}

	// 再起動の後も、使い切った分は残っている
	useGroundPlan(t, cfg, groundPlanFakeAsker(&calls, groundplan.Plan{}, 0, nil))
	if err := groundPlanSvc.gate.load(context.Background(), nk, time.Now()); err != nil {
		t.Fatal(err)
	}
	_, err := planGround(nk, groundOwner, w.ID, "道", [2]int{0, 0}, groundPlanNorth)
	if got := rpcErrorMessage(err); got != "8 ground ai budget" {
		t.Errorf("got %q", got)
	}
	if len(calls) != 1 {
		t.Errorf("上限の後に API を呼んだ: %d 回", len(calls))
	}
}

func TestParseGroundPlanConfig(t *testing.T) {
	if parseGroundPlanConfig(map[string]string{}).enabled || parseGroundPlanConfig(map[string]string{"GROUND_AI_ENABLED": "0"}).enabled {
		t.Error("指定がないのに有効")
	}
	cfg := parseGroundPlanConfig(map[string]string{"GROUND_AI_ENABLED": "true", "GROUND_AI_USER_DAILY": "5", "GROUND_AI_DAILY_USD": "0.05"})
	if !cfg.enabled || cfg.gate.userDaily != 5 || cfg.gate.dailyNanoUSD != 50_000_000 {
		t.Errorf("%+v", cfg)
	}
	def := parseGroundPlanConfig(map[string]string{"GROUND_AI_ENABLED": "1", "GROUND_AI_USER_DAILY": "-1"}).gate
	if def.userDaily != 30 || def.dailyNanoUSD != 200_000_000 || def.timeout != 10*time.Second {
		t.Errorf("初期値: %+v", def)
	}
}

func TestNpcGate_AdmitTellsTheReason(t *testing.T) {
	cfg := npcTestConfig()
	cfg.userDaily, cfg.userInterval = 1, 0
	g := newUsageGate(cfg, "k", 1)
	if got := g.admit(0, "u1", npcT0); got != npcAdmitted {
		t.Fatalf("1 回目: %v", got)
	}
	if got := g.admit(0, "u2", npcT0); got != npcBusy {
		t.Errorf("部屋で呼び出し中: %v", got)
	}
	g.end(0, 0, npcT0)
	if got := g.admit(0, "u1", npcT0); got != npcUserLimit {
		t.Errorf("1 日の回数: %v", got)
	}
	spent := newUsageGate(cfg, "k", 1)
	spent.spentNanoUSD = cfg.dailyNanoUSD
	spent.day = npcDay(npcT0)
	if got := spent.admit(0, "u3", npcT0); got != npcBudget {
		t.Errorf("1 日の費用: %v", got)
	}
	if left := g.userLeft("u1", npcT0); left != 0 {
		t.Errorf("残り: %d", left)
	}
}

// ── 部屋への配信 ──

type groundPlanDispatcher struct {
	runtime.MatchDispatcher
	op   int64
	data string
	to   []runtime.Presence
	sent int
}

func (d *groundPlanDispatcher) BroadcastMessage(op int64, data []byte, to []runtime.Presence, _ runtime.Presence, _ bool) error {
	d.op, d.data, d.to = op, string(data), to
	d.sent++
	return nil
}

func TestMatchSignal_SendsGroundPlanOnlyToTheRequester(t *testing.T) {
	ms := &matchState{Presences: map[string]runtime.Presence{
		"s1": npcFakePresence{uid: "u1"},
		"s2": npcFakePresence{uid: "u2"},
		"s3": npcFakePresence{uid: "u1"}, // 同じ人の別のタブ
	}}
	d := &groundPlanDispatcher{}
	sig := `{"type":"groundPlan","payload":{"uid":"u1","id":7,"cells":[[1,2,1]],"message":"道です"}}`
	(&worldMatch{}).MatchSignal(context.Background(), nil, nil, nil, d, 0, ms, sig)
	if d.op != opGroundPlan || len(d.to) != 2 {
		t.Fatalf("op=%d 届け先=%d 人", d.op, len(d.to))
	}
	for _, p := range d.to {
		if p.GetUserId() != "u1" {
			t.Errorf("頼んでいない人に届いた: %s", p.GetUserId())
		}
	}
	if d.data != `{"id":7,"cells":[[1,2,1]],"message":"道です"}` {
		t.Errorf("画面へ送った中身: %s", d.data)
	}

	gone := &groundPlanDispatcher{}
	(&worldMatch{}).MatchSignal(context.Background(), nil, nil, nil, gone, 0, ms, `{"type":"groundPlan","payload":{"uid":"u9","id":8,"cells":[]}}`)
	if gone.sent != 0 {
		t.Error("部屋にいない人の案を、全員に送った")
	}
}

// ── API 呼び出し (偽のサーバーで確認) ──

func groundPlanFakeAPI(t *testing.T, status int, body string) (groundPlanAsker, *map[string]any) {
	t.Helper()
	got := &map[string]any{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, got)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return newGroundPlanAsker("test-key", srv.URL), got
}

func groundPlanAPIBody(stop, text string) string {
	quoted, _ := json.Marshal(text)
	return `{"id":"m","type":"message","role":"assistant","model":"claude-haiku-5-5",
"content":[{"type":"thinking","thinking":"","signature":"s"},{"type":"text","text":` + string(quoted) + `}],
"stop_reason":"` + stop + `","usage":{"input_tokens":2400,"output_tokens":200}}`
}

func TestGroundPlanAsker_SendsSchemaAndReadsThePlan(t *testing.T) {
	answer := `{"lines":[{"kind":"path","from":{"forward":0,"right":0},"to":{"forward":6,"right":0}}],"message":"道です"}`
	ask, req := groundPlanFakeAPI(t, 200, groundPlanAPIBody("end_turn", answer))
	plan, cost, err := ask(context.Background(), "<ground>…")
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Lines) != 1 || plan.Lines[0] != planLine("path", 0, 0, 6, 0) || plan.Message != "道です" {
		t.Errorf("案: %+v", plan)
	}
	if cost != 2400*npcInputNanoUSD+200*npcOutputNanoUSD {
		t.Errorf("費用: %d", cost)
	}
	out, _ := (*req)["output_config"].(map[string]any)
	format, _ := out["format"].(map[string]any)
	schema, _ := format["schema"].(map[string]any)
	if (*req)["model"] != npcModel || (*req)["system"] != groundplan.SystemPrompt || (*req)["max_tokens"] != float64(groundPlanMaxTokens) ||
		out["effort"] != "low" || format["type"] != "json_schema" || schema["type"] != "object" {
		t.Errorf("要求: model=%v max_tokens=%v output_config=%v", (*req)["model"], (*req)["max_tokens"], out)
	}
	if _, ok := (*req)["temperature"]; ok {
		t.Error("temperature は送らない (この API の版では 400 になる)")
	}
}

func TestGroundPlanAsker_DoesNotUseIncompleteAnswers(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
		is     error
	}{
		{"断られた", 200, groundPlanAPIBody("refusal", ""), errNpcRefused},
		{"途中で切れた", 200, groundPlanAPIBody("max_tokens", `{"lines":[`), errGroundPlanStopped},
		{"JSON でない", 200, groundPlanAPIBody("end_turn", "道を敷きます"), groundplan.ErrInvalidPlan},
	} {
		ask, _ := groundPlanFakeAPI(t, tc.status, tc.body)
		_, cost, err := ask(context.Background(), "x")
		if !errors.Is(err, tc.is) {
			t.Errorf("%s: got %v", tc.name, err)
		}
		if cost <= 0 {
			t.Errorf("%s: 200 の応答は課金されているのに、費用が %d", tc.name, cost)
		}
	}
	ask, _ := groundPlanFakeAPI(t, 400, `{"type":"error","error":{"type":"invalid_request_error","message":"bad"}}`)
	var apiErr *npcAPIError
	if _, cost, err := ask(context.Background(), "x"); !errors.As(err, &apiErr) || apiErr.status != 400 || cost != 0 {
		t.Errorf("400: err=%v cost=%d", err, cost)
	}
}

func TestGetGroundTiles_TellsWhetherPlansAreAvailable(t *testing.T) {
	w := newGroundRoom(t, 9340, 8)
	nk := newGroundFake()
	ai := func(uid string) bool {
		out, err := rpcGetGroundTiles(treasureCtx(uid), nil, nil, nk, fmt.Sprintf(`{"worldId":%d}`, w.ID))
		if err != nil {
			t.Fatal(err)
		}
		var res struct {
			AI bool `json:"ai"`
		}
		if err := json.Unmarshal([]byte(out), &res); err != nil {
			t.Fatal(err)
		}
		return res.AI
	}
	if ai(groundOwner) {
		t.Error("サービスがないのに ai が true")
	}
	var calls []groundPlanCall
	useGroundPlan(t, groundPlanTestConfig(), groundPlanFakeAsker(&calls, groundplan.Plan{}, 0, nil))
	if !ai(groundOwner) || ai("someone-else") {
		t.Errorf("持ち主 %v、ほかの人 %v", ai(groundOwner), ai("someone-else"))
	}
}
