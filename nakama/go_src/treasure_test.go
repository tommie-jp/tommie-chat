package main

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

// treasureFakeStore は、Version の扱い ("*" はまだないときだけ、ほかは一致したときだけ書く) を本物に合わせた保存先
type treasureFakeStore struct {
	runtime.NakamaModule
	objects map[string]*runtime.StorageWrite
	err     error
	// beforeWrite は、読んでから書くまでの間に別の取得が割り込む場面を作る
	beforeWrite func()
	signals     []string
	signalErr   error
}

func (f *treasureFakeStore) MatchSignal(_ context.Context, _ string, data string) (string, error) {
	f.signals = append(f.signals, data)
	return "", f.signalErr
}

func (f *treasureFakeStore) StorageRead(_ context.Context, reads []*runtime.StorageRead) ([]*api.StorageObject, error) {
	if f.err != nil {
		return nil, f.err
	}
	var out []*api.StorageObject
	for _, r := range reads {
		if w, ok := f.objects[r.Collection+"/"+r.Key+"/"+r.UserID]; ok {
			out = append(out, &api.StorageObject{Value: w.Value, Version: "v" + w.Value})
		}
	}
	return out, nil
}

func (f *treasureFakeStore) StorageWrite(_ context.Context, writes []*runtime.StorageWrite) ([]*api.StorageObjectAck, error) {
	if f.err != nil {
		return nil, f.err
	}
	for _, w := range writes {
		key := w.Collection + "/" + w.Key + "/" + w.UserID
		if f.beforeWrite != nil {
			f.beforeWrite()
		}
		old, ok := f.objects[key]
		if (w.Version == "*" && ok) || (w.Version != "*" && (!ok || w.Version != "v"+old.Value)) {
			return nil, runtime.ErrStorageRejectedVersion
		}
		f.objects[key] = w
	}
	return nil, nil
}

func newTreasureStore() *treasureFakeStore {
	return &treasureFakeStore{objects: map[string]*runtime.StorageWrite{}}
}

func treasureCtx(uid string) context.Context {
	return context.WithValue(context.Background(), runtime.RUNTIME_CTX_USER_ID, uid)
}

const (
	treasureShown  = `{"treasure":{"id":"first","x":17.5,"z":-22.5,"waitMs":0}}`
	treasureHidden = `{"treasure":null}`
)

func mustGetTreasure(t *testing.T, nk runtime.NakamaModule, uid, payload string) string {
	t.Helper()
	out, err := rpcGetTreasure(treasureCtx(uid), nil, nil, nk, payload)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func mustClaimTreasure(t *testing.T, nk runtime.NakamaModule, uid string) string {
	t.Helper()
	out, err := rpcClaimTreasure(treasureCtx(uid), nil, nil, nk, `{"id":"first"}`)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestGetTreasure_OnlyInItsRoom(t *testing.T) {
	nk := newTreasureStore()
	if got := mustGetTreasure(t, nk, "u1", `{"worldId":0}`); got != treasureShown {
		t.Errorf("宝のある部屋: %s", got)
	}
	if got := mustGetTreasure(t, nk, "u1", `{"worldId":1}`); got != treasureHidden {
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
	nk := newTreasureStore()
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":true,"waitMs":30000}` {
		t.Errorf("1 回目: %s", got)
	}
	advance(29 * time.Second)
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":false,"waitMs":1000}` {
		t.Errorf("29 秒後: %s", got)
	}
	if got := mustGetTreasure(t, nk, "u1", `{"worldId":0}`); got != `{"treasure":{"id":"first","x":17.5,"z":-22.5,"waitMs":1000}}` {
		t.Errorf("空の間も、箱は残り時間つきで返すはず: %s", got)
	}
	if got := mustGetTreasure(t, nk, "u2", `{"worldId":0}`); got != `{"treasure":{"id":"first","x":17.5,"z":-22.5,"waitMs":1000}}` {
		t.Errorf("箱は共通なので、ほかの人にも空で返すはず: %s", got)
	}
	if got := mustClaimTreasure(t, nk, "u2"); got != `{"claimed":false,"waitMs":1000}` {
		t.Errorf("空の間は、ほかの人も取れないはず: %s", got)
	}
	advance(time.Second)
	if got := mustGetTreasure(t, nk, "u1", `{"worldId":0}`); got != treasureShown {
		t.Errorf("30 秒後は取れる状態で返すはず: %s", got)
	}
	if got := mustClaimTreasure(t, nk, "u2"); got != `{"claimed":true,"waitMs":30000}` {
		t.Errorf("30 秒後は、ほかの人も取れるはず: %s", got)
	}
}

func TestClaimTreasure_OnlyOneOfSimultaneousClaims(t *testing.T) {
	advance := setTreasureClock(t)
	nk := newTreasureStore()
	mustClaimTreasure(t, nk, "u1")
	advance(treasureRefill)
	inner := ""
	nk.beforeWrite = func() {
		nk.beforeWrite = nil
		inner = mustClaimTreasure(t, nk, "u2")
		advance(time.Millisecond)
	}
	outer := mustClaimTreasure(t, nk, "u1")
	if inner != `{"claimed":true,"waitMs":30000}` || outer != `{"claimed":false,"waitMs":30000}` {
		t.Errorf("成功は 1 回だけのはず: 先 %s 後 %s", inner, outer)
	}
}

func TestClaimTreasure_OldRecordAndClockGoingBack(t *testing.T) {
	advance := setTreasureClock(t)
	nk := newTreasureStore()
	nk.objects["treasures/first/"] = &runtime.StorageWrite{Value: "{}"}
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":true,"waitMs":30000}` {
		t.Errorf("時刻のない記録は、取れる状態とみなすはず: %s", got)
	}
	advance(-time.Hour)
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":false,"waitMs":30000}` {
		t.Errorf("時計が戻っても、待つのは 30 秒までのはず: %s", got)
	}
}

func TestClaimTreasure_ClientCannotWriteRecord(t *testing.T) {
	nk := newTreasureStore()
	mustClaimTreasure(t, nk, "u1")
	if len(nk.objects) != 1 {
		t.Fatalf("記録の数: %d", len(nk.objects))
	}
	for _, w := range nk.objects {
		if w.PermissionWrite != 0 || w.PermissionRead != 0 || w.UserID != "" {
			t.Errorf("権限: read=%d write=%d uid=%s", w.PermissionRead, w.PermissionWrite, w.UserID)
		}
	}
}

func TestTreasure_RejectsBadRequest(t *testing.T) {
	nk := newTreasureStore()
	for _, payload := range []string{"", "{", `{"id":"unknown"}`} {
		if _, err := rpcClaimTreasure(treasureCtx("u1"), nil, nil, nk, payload); err == nil {
			t.Errorf("claimTreasure は %q を拒否するはず", payload)
		}
	}
	if _, err := rpcGetTreasure(treasureCtx("u1"), nil, nil, nk, "{"); err == nil {
		t.Error("getTreasure は壊れた payload を拒否するはず")
	}
	if len(nk.objects) != 0 {
		t.Error("拒否したのに記録が残っている")
	}
}

func TestTreasure_StorageErrorIsNotClaimed(t *testing.T) {
	nk := newTreasureStore()
	nk.err = errors.New("db down")
	if out, err := rpcClaimTreasure(treasureCtx("u1"), nil, nil, nk, `{"id":"first"}`); err == nil {
		t.Errorf("保存できないときはエラーを返すはず: %s", out)
	}
	if out, err := rpcGetTreasure(treasureCtx("u1"), nil, nil, nk, `{"worldId":0}`); err == nil {
		t.Errorf("読めないときはエラーを返すはず: %s", out)
	}
}

// setTreasureMatch は、宝のある部屋の試合があることにする
func setTreasureMatch(t *testing.T) {
	t.Helper()
	worldMatchMu.Lock()
	old, had := worldMatchIDs[firstTreasure.worldID]
	worldMatchIDs[firstTreasure.worldID] = "match-0"
	worldMatchMu.Unlock()
	t.Cleanup(func() {
		worldMatchMu.Lock()
		defer worldMatchMu.Unlock()
		if had {
			worldMatchIDs[firstTreasure.worldID] = old
		} else {
			delete(worldMatchIDs, firstTreasure.worldID)
		}
	})
}

func TestClaimTreasure_TellsTheRoomOnlyWhenTaken(t *testing.T) {
	setTreasureClock(t)
	setTreasureMatch(t)
	nk := newTreasureStore()
	mustClaimTreasure(t, nk, "u1")
	mustClaimTreasure(t, nk, "u2") // 空なので取れない
	want := `{"type":"treasureTaken","payload":{"id":"first","waitMs":30000}}`
	if len(nk.signals) != 1 || nk.signals[0] != want {
		t.Errorf("取れたときだけ 1 回知らせるはず: %v", nk.signals)
	}
}

func TestClaimTreasure_SignalErrorKeepsClaim(t *testing.T) {
	setTreasureMatch(t)
	nk := newTreasureStore()
	nk.signalErr = errors.New("match not found")
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":true,"waitMs":30000}` {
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
		`{"type":"treasureTaken","payload":{"id":"first","waitMs":30000}}`)
	if d.op != opTreasureTaken || d.data != `{"id":"first","waitMs":30000}` || !d.toAll {
		t.Errorf("部屋の全員へ送るはず: op=%d data=%s toAll=%t", d.op, d.data, d.toAll)
	}
}
