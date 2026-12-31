package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

// treasureFakeStore は、Version の扱い ("*" はまだないときだけ、空は必ず、ほかは一致したときだけ書く) を本物に合わせた保存先
type treasureFakeStore struct {
	runtime.NakamaModule
	objects map[string]*runtime.StorageWrite
	gold    map[string]int64 // ユーザーごとの所持数
	err     error
	// beforeWrite は、読んでから書くまでの間に別の取得が割り込む場面を作る
	beforeWrite func()
	signals     []string // 部屋の全員への知らせ
	signalErr   error
	notices     []string // 本人の全画面への、所持数の知らせ
	noticeErr   error
	far         bool // 箱から離れている
}

func (f *treasureFakeStore) MatchSignal(_ context.Context, _ string, data string) (string, error) {
	if strings.Contains(data, `"treasureNear"`) {
		return strconv.FormatBool(!f.far), nil
	}
	f.signals = append(f.signals, data)
	return "", f.signalErr
}

func (f *treasureFakeStore) NotificationSend(_ context.Context, uid, _ string, content map[string]any, code int, _ string, persistent bool) error {
	f.notices = append(f.notices, fmt.Sprintf("%s %d %v %t", uid, code, content, persistent))
	return f.noticeErr
}

func (f *treasureFakeStore) StorageRead(_ context.Context, reads []*runtime.StorageRead) ([]*api.StorageObject, error) {
	if f.err != nil {
		return nil, f.err
	}
	var out []*api.StorageObject
	for _, r := range reads {
		if w, ok := f.objects[r.Collection+"/"+r.Key+"/"+r.UserID]; ok {
			out = append(out, &api.StorageObject{Key: r.Key, UserId: r.UserID, Value: w.Value, Version: "v" + w.Value})
		}
	}
	return out, nil
}

// MultiUpdate は、記録とゴールドを、全部書くか、全部書かないかのどちらかにする (本物は 1 つのトランザクション)
func (f *treasureFakeStore) MultiUpdate(_ context.Context, _ []*runtime.AccountUpdate, writes []*runtime.StorageWrite, _ []*runtime.StorageDelete, wallets []*runtime.WalletUpdate, _ bool) ([]*api.StorageObjectAck, []*runtime.WalletUpdateResult, error) {
	if f.err != nil {
		return nil, nil, f.err
	}
	if f.beforeWrite != nil {
		f.beforeWrite()
	}
	storageKey := func(w *runtime.StorageWrite) string { return w.Collection + "/" + w.Key + "/" + w.UserID }
	for _, w := range writes {
		old, ok := f.objects[storageKey(w)]
		if (w.Version == "*" && ok) || (w.Version != "*" && w.Version != "" && (!ok || w.Version != "v"+old.Value)) {
			return nil, nil, runtime.ErrStorageRejectedVersion
		}
	}
	for _, w := range writes {
		f.objects[storageKey(w)] = w
	}
	var results []*runtime.WalletUpdateResult
	for _, w := range wallets {
		f.gold[w.UserID] += w.Changeset["gold"]
		results = append(results, &runtime.WalletUpdateResult{UserID: w.UserID, Updated: map[string]int64{"amount": 100, "gold": f.gold[w.UserID]}})
	}
	return nil, results, nil
}

func newTreasureStore(t *testing.T) *treasureFakeStore {
	t.Helper()
	setTreasureMatch(t)
	// 額が決まっているほうが確かめやすいので、くじを 100 だけにする。本物のくじは TestGoldBag で確かめる
	shuffleGoldBag = func() []int64 { return []int64{100, 100, 100, 100} }
	t.Cleanup(func() { shuffleGoldBag = newGoldBag })
	return &treasureFakeStore{objects: map[string]*runtime.StorageWrite{}, gold: map[string]int64{}}
}

func treasureCtx(uid string) context.Context {
	ctx := context.WithValue(context.Background(), runtime.RUNTIME_CTX_USER_ID, uid)
	return context.WithValue(ctx, runtime.RUNTIME_CTX_SESSION_ID, "sid-"+uid)
}

const treasureHidden = `{"treasures":[]}`

// treasureList は、部屋にある 6 つの宝の返事。waitMs は chest002 の残り時間
func treasureList(waitMs int) string {
	return fmt.Sprintf(`{"treasures":[{"id":"chest001","x":7.5,"z":-22.5,"waitMs":0},`+
		`{"id":"chest002","x":17.5,"z":-22.5,"waitMs":%d},{"id":"chest003","x":27.5,"z":-22.5,"waitMs":0},`+
		`{"id":"chest004","x":7.5,"z":-37.5,"zombie":true,"waitMs":0},{"id":"chest005","x":17.5,"z":-37.5,"zombie":true,"waitMs":0},`+
		`{"id":"chest006","x":27.5,"z":-37.5,"zombie":true,"waitMs":0}]}`, waitMs)
}

func mustGetTreasures(t *testing.T, nk runtime.NakamaModule, uid, payload string) string {
	t.Helper()
	out, err := rpcGetTreasures(treasureCtx(uid), nil, nil, nk, payload)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func mustClaimTreasure(t *testing.T, nk runtime.NakamaModule, uid string) string {
	t.Helper()
	return mustClaimTreasureOf(t, nk, uid, "chest002")
}

func mustClaimTreasureOf(t *testing.T, nk runtime.NakamaModule, uid, id string) string {
	t.Helper()
	out, err := rpcClaimTreasure(treasureCtx(uid), nil, nil, nk, `{"id":"`+id+`"}`)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestGetTreasures_OnlyInItsRoom(t *testing.T) {
	nk := newTreasureStore(t)
	if got := mustGetTreasures(t, nk, "u1", `{"worldId":0}`); got != treasureList(0) {
		t.Errorf("宝のある部屋: %s", got)
	}
	if got := mustGetTreasures(t, nk, "u1", `{"worldId":1}`); got != treasureHidden {
		t.Errorf("宝のない部屋: %s", got)
	}
}

// setTreasureClock は時計を止め、進めるための関数を返す
func setTreasureClock(t *testing.T) func(time.Duration) {
	t.Helper()
	now := time.UnixMilli(1_800_000_000_000)
	treasureNow = func() time.Time { return now }
	t.Cleanup(func() { treasureNow = time.Now })
	return func(d time.Duration) { now = now.Add(d) }
}

func TestClaimTreasure_RefillsAfter30Seconds(t *testing.T) {
	advance := setTreasureClock(t)
	nk := newTreasureStore(t)
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":true,"waitMs":30000,"restMs":0,"amount":100,"gold":100}` {
		t.Errorf("1 回目: %s", got)
	}
	advance(29 * time.Second)
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":false,"waitMs":1000,"restMs":0}` {
		t.Errorf("29 秒後: %s", got)
	}
	if got := mustGetTreasures(t, nk, "u1", `{"worldId":0}`); got != treasureList(1000) {
		t.Errorf("空の間も、箱は残り時間つきで返すはず: %s", got)
	}
	if got := mustGetTreasures(t, nk, "u2", `{"worldId":0}`); got != treasureList(1000) {
		t.Errorf("箱は共通なので、ほかの人にも空で返すはず: %s", got)
	}
	if got := mustClaimTreasure(t, nk, "u2"); got != `{"claimed":false,"waitMs":1000,"restMs":0}` {
		t.Errorf("空の間は、ほかの人も取れないはず: %s", got)
	}
	advance(time.Second)
	if got := mustGetTreasures(t, nk, "u1", `{"worldId":0}`); got != treasureList(0) {
		t.Errorf("30 秒後は取れる状態で返すはず: %s", got)
	}
	if got := mustClaimTreasure(t, nk, "u2"); got != `{"claimed":true,"waitMs":30000,"restMs":0,"amount":100,"gold":100}` {
		t.Errorf("30 秒後は、ほかの人も取れるはず: %s", got)
	}
}

func TestClaimTreasure_OnlyOneOfSimultaneousClaims(t *testing.T) {
	advance := setTreasureClock(t)
	nk := newTreasureStore(t)
	mustClaimTreasure(t, nk, "u1")
	advance(treasureRest)
	inner := ""
	nk.beforeWrite = func() {
		nk.beforeWrite = nil
		inner = mustClaimTreasure(t, nk, "u2")
		advance(time.Millisecond)
	}
	outer := mustClaimTreasure(t, nk, "u3")
	if inner != `{"claimed":true,"waitMs":30000,"restMs":0,"amount":100,"gold":100}` || outer != `{"claimed":false,"waitMs":29999,"restMs":0}` {
		t.Errorf("成功は 1 回だけのはず: 先 %s 後 %s", inner, outer)
	}
	if nk.gold["u2"] != 100 || nk.gold["u3"] != 0 {
		t.Errorf("ゴールドは取れた人だけに増えるはず: %v", nk.gold)
	}
}

func TestClaimTreasure_OldRecordAndClockGoingBack(t *testing.T) {
	advance := setTreasureClock(t)
	nk := newTreasureStore(t)
	nk.objects["treasures/chest002/"] = &runtime.StorageWrite{Value: "{}"}
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":true,"waitMs":30000,"restMs":0,"amount":100,"gold":100}` {
		t.Errorf("時刻のない記録は、取れる状態とみなすはず: %s", got)
	}
	advance(-time.Hour)
	if got := mustClaimTreasure(t, nk, "u2"); got != `{"claimed":false,"waitMs":30000,"restMs":0}` {
		t.Errorf("時計が戻っても、待つのは 30 秒までのはず: %s", got)
	}
}

func TestClaimTreasure_ClientCannotWriteRecord(t *testing.T) {
	nk := newTreasureStore(t)
	mustClaimTreasure(t, nk, "u1")
	if len(nk.objects) != 3 || nk.objects["treasures/goldBag/u1"] == nil || nk.objects["treasures/chest002/"] == nil || nk.objects["treasures/chest002/u1"] == nil {
		t.Fatalf("共通と本人の記録と、本人のくじが 1 つずつのはず: %v", nk.objects)
	}
	for _, w := range nk.objects {
		if w.PermissionWrite != 0 || w.PermissionRead != 0 {
			t.Errorf("権限: read=%d write=%d uid=%s", w.PermissionRead, w.PermissionWrite, w.UserID)
		}
	}
}

func TestTreasure_RejectsBadRequest(t *testing.T) {
	nk := newTreasureStore(t)
	for _, payload := range []string{"", "{", `{"id":"unknown"}`} {
		if _, err := rpcClaimTreasure(treasureCtx("u1"), nil, nil, nk, payload); err == nil {
			t.Errorf("claimTreasure は %q を拒否するはず", payload)
		}
	}
	if _, err := rpcGetTreasures(treasureCtx("u1"), nil, nil, nk, "{"); err == nil {
		t.Error("getTreasures は壊れた payload を拒否するはず")
	}
	if len(nk.objects) != 0 {
		t.Error("拒否したのに記録が残っている")
	}
}

func TestTreasure_StorageErrorIsNotClaimed(t *testing.T) {
	nk := newTreasureStore(t)
	nk.err = errors.New("db down")
	if out, err := rpcClaimTreasure(treasureCtx("u1"), nil, nil, nk, `{"id":"chest002"}`); err == nil {
		t.Errorf("保存できないときはエラーを返すはず: %s", out)
	}
	if out, err := rpcGetTreasures(treasureCtx("u1"), nil, nil, nk, `{"worldId":0}`); err == nil {
		t.Errorf("読めないときはエラーを返すはず: %s", out)
	}
}

// setTreasureMatch は、宝のある部屋の試合があることにする
func setTreasureMatch(t *testing.T) {
	t.Helper()
	worldMatchMu.Lock()
	old, had := worldMatchIDs[0]
	worldMatchIDs[0] = "match-0"
	worldMatchMu.Unlock()
	t.Cleanup(func() {
		worldMatchMu.Lock()
		defer worldMatchMu.Unlock()
		if had {
			worldMatchIDs[0] = old
		} else {
			delete(worldMatchIDs, 0)
		}
	})
}

func TestClaimTreasure_TellsTheRoomOnlyWhenTaken(t *testing.T) {
	setTreasureClock(t)
	nk := newTreasureStore(t)
	mustClaimTreasure(t, nk, "u1")
	mustClaimTreasure(t, nk, "u2") // 空なので取れない
	want := `{"type":"treasureTaken","payload":{"id":"chest002","waitMs":30000,"amount":100,"uid":"u1","gold":100}}`
	if len(nk.signals) != 1 || nk.signals[0] != want {
		t.Errorf("取れたときだけ 1 回知らせるはず: %v", nk.signals)
	}
}

func TestClaimTreasure_SignalErrorKeepsClaim(t *testing.T) {
	nk := newTreasureStore(t)
	nk.signalErr = errors.New("match not found")
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":true,"waitMs":30000,"restMs":0,"amount":100,"gold":100}` {
		t.Errorf("知らせられなくても、取得は成功のはず: %s", got)
	}
}

type treasureDispatcher struct {
	runtime.MatchDispatcher
	op    int64
	data  string
	toAll bool
}

func (d *treasureDispatcher) BroadcastMessage(op int64, data []byte, to []runtime.Presence, _ runtime.Presence, _ bool) error {
	d.op, d.data, d.toAll = op, string(data), to == nil
	return nil
}

func TestMatchSignal_BroadcastsTreasureTakenToAll(t *testing.T) {
	d := &treasureDispatcher{}
	(&worldMatch{}).MatchSignal(context.Background(), nil, nil, nil, d, 0, &matchState{},
		`{"type":"treasureTaken","payload":{"id":"chest002","waitMs":30000}}`)
	if d.op != opTreasureTaken || d.data != `{"id":"chest002","waitMs":30000}` || !d.toAll {
		t.Errorf("部屋の全員へ送るはず: op=%d data=%s toAll=%t", d.op, d.data, d.toAll)
	}
}

func TestClaimTreasure_SameUserRestsTwoMinutes(t *testing.T) {
	advance := setTreasureClock(t)
	nk := newTreasureStore(t)
	mustClaimTreasure(t, nk, "u1")
	advance(treasureRefill)
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":false,"waitMs":0,"restMs":90000}` {
		t.Errorf("金貨が戻っても、同じ人は取れないはず: %s", got)
	}
	if len(nk.signals) != 1 {
		t.Errorf("取れなかったのに知らせている: %v", nk.signals)
	}
	if got := mustClaimTreasure(t, nk, "u2"); got != `{"claimed":true,"waitMs":30000,"restMs":0,"amount":100,"gold":100}` {
		t.Errorf("ほかの人は取れるはず: %s", got)
	}
	advance(treasureRest - treasureRefill)
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":true,"waitMs":30000,"restMs":0,"amount":100,"gold":200}` {
		t.Errorf("2 分たてば取れるはず: %s", got)
	}
}

func TestClaimTreasure_RejectsFarPlayer(t *testing.T) {
	nk := newTreasureStore(t)
	nk.far = true
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":false,"waitMs":0,"restMs":0}` {
		t.Errorf("離れていれば取れないはず: %s", got)
	}
	if len(nk.objects) != 0 || len(nk.signals) != 0 || nk.gold["u1"] != 0 {
		t.Error("取れなかったのに、記録か知らせかゴールドが残っている")
	}
}

func TestMatchSignal_TreasureNear(t *testing.T) {
	ms := &matchState{WorldID: 0, Positions: map[string]*playerPos{
		"near": {X: 17.5, Z: -20.5}, "far": {X: 17.5, Z: -19},
	}}
	ask := func(sid, id string) string {
		_, out := (&worldMatch{}).MatchSignal(context.Background(), nil, nil, nil, nil, 0, ms,
			`{"type":"treasureNear","payload":{"sid":"`+sid+`","id":"`+id+`"}}`)
		return out
	}
	for _, c := range []struct{ sid, id, want string }{
		{"near", "chest002", "true"}, {"far", "chest002", "false"}, {"unknown", "chest002", "false"}, {"", "chest002", "false"},
		{"near", "chest001", "false"}, {"near", "chest003", "false"}, {"near", "unknown", "false"},
	} {
		if got := ask(c.sid, c.id); got != c.want {
			t.Errorf("%q が %q のそばにいるか: %s", c.sid, c.id, got)
		}
	}
}

func TestClaimTreasure_EachBoxIsSeparate(t *testing.T) {
	advance := setTreasureClock(t)
	nk := newTreasureStore(t)
	for i, id := range []string{"chest002", "chest001", "chest003"} {
		want := fmt.Sprintf(`{"claimed":true,"waitMs":30000,"restMs":0,"amount":100,"gold":%d}`, (i+1)*100)
		if got := mustClaimTreasureOf(t, nk, "u1", id); got != want {
			t.Errorf("%s: ほかの箱を取った直後でも取れるはず: %s", id, got)
		}
		if !strings.Contains(nk.signals[i], `"id":"`+id+`"`) {
			t.Errorf("取った箱だけを知らせるはず: %s", nk.signals[i])
		}
	}
	advance(treasureRefill)
	if got := mustClaimTreasureOf(t, nk, "u1", "chest001"); got != `{"claimed":false,"waitMs":0,"restMs":90000}` {
		t.Errorf("同じ箱は 2 分取れないはず: %s", got)
	}
}

func TestTreasures_TenApart(t *testing.T) {
	for i, a := range treasures {
		nearest := math.Inf(1)
		for j, b := range treasures {
			if i != j {
				nearest = min(nearest, math.Hypot(a.X-b.X, a.Z-b.Z))
			}
		}
		if nearest != 10 {
			t.Errorf("%s: 隣の箱まで %v", a.ID, nearest)
		}
	}
}

func TestClaimTreasure_TellsGoldToAllScreensOfTheUser(t *testing.T) {
	setTreasureClock(t)
	nk := newTreasureStore(t)
	mustClaimTreasure(t, nk, "u1")
	mustClaimTreasure(t, nk, "u2") // 空なので取れない
	if len(nk.notices) != 1 || nk.notices[0] != "u1 1007 map[gold:100] false" {
		t.Errorf("取れた本人にだけ、保存しない通知を 1 回送るはず: %v", nk.notices)
	}
}

func TestClaimTreasure_NoticeErrorKeepsClaim(t *testing.T) {
	nk := newTreasureStore(t)
	nk.noticeErr = errors.New("router down")
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":true,"waitMs":30000,"restMs":0,"amount":100,"gold":100}` {
		t.Errorf("知らせられなくても、取得は成功のはず: %s", got)
	}
}

func TestGoldBag_EachAmountOncePerTenClaims(t *testing.T) {
	advance := setTreasureClock(t)
	nk := newTreasureStore(t)
	shuffleGoldBag = newGoldBag
	total := int64(0)
	for round := range 3 {
		seen := map[int64]bool{}
		for range 10 {
			before := nk.gold["u1"]
			var got struct{ Amount, Gold int64 }
			if err := json.Unmarshal([]byte(mustClaimTreasure(t, nk, "u1")), &got); err != nil {
				t.Fatal(err)
			}
			if got.Amount < 10 || got.Amount > 100 || got.Amount%10 != 0 || seen[got.Amount] {
				t.Errorf("%d 巡目: 10〜100 の 10 単位が 1 回ずつのはず: %d", round+1, got.Amount)
			}
			if nk.gold["u1"]-before != got.Amount || got.Gold != nk.gold["u1"] {
				t.Errorf("返事の額と、増えた額が違う: %+v", got)
			}
			seen[got.Amount] = true
			advance(treasureRest)
		}
		total += 550
		if nk.gold["u1"] != total {
			t.Errorf("%d 巡目の合計: %d", round+1, nk.gold["u1"])
		}
	}
}

func TestGoldBag_ReshufflesEveryRound(t *testing.T) {
	orders := map[string]bool{}
	for range 20 {
		orders[fmt.Sprint(newGoldBag())] = true
	}
	if len(orders) < 2 {
		t.Error("毎回同じ順になっている")
	}
}

func TestGoldBag_IsPerUser(t *testing.T) {
	nk := newTreasureStore(t)
	mustClaimTreasureOf(t, nk, "u1", "chest001")
	mustClaimTreasureOf(t, nk, "u2", "chest002")
	for _, uid := range []string{"u1", "u2"} {
		if w := nk.objects["treasures/goldBag/"+uid]; w == nil || w.Value != `{"bag":[100,100,100]}` || w.PermissionRead != 0 {
			t.Errorf("%s: 自分が引いた 1 枚だけ減り、中身は本人にも読めないはず: %+v", uid, w)
		}
	}
}

// 同じ人が 2 つの画面で、別々の箱を同時に取る
func TestGoldBag_SameUserTwoScreensNeverDrawSameTicket(t *testing.T) {
	setTreasureClock(t)
	nk := newTreasureStore(t)
	shuffleGoldBag = func() []int64 { return []int64{10, 20, 30} }
	mustClaimTreasureOf(t, nk, "u1", "chest001")
	nk.beforeWrite = func() {
		nk.beforeWrite = nil
		mustClaimTreasureOf(t, nk, "u1", "chest002")
	}
	if got := mustClaimTreasureOf(t, nk, "u1", "chest003"); got != `{"claimed":false,"waitMs":0,"restMs":0}` {
		t.Errorf("箱は空でないので、やり直せる返事のはず: %s", got)
	}
	if got := mustClaimTreasureOf(t, nk, "u1", "chest003"); got != `{"claimed":true,"waitMs":30000,"restMs":0,"amount":30,"gold":60}` {
		t.Errorf("やり直すと次のくじを引くはず: %s", got)
	}
}
