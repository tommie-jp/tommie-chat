package main

import (
	"context"
	"errors"
	"testing"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

// treasureFakeStore は、Version "*" (まだないときだけ書く) を本物と同じように扱う保存先
type treasureFakeStore struct {
	runtime.NakamaModule
	objects map[string]*runtime.StorageWrite
	err     error
}

func (f *treasureFakeStore) StorageRead(_ context.Context, reads []*runtime.StorageRead) ([]*api.StorageObject, error) {
	if f.err != nil {
		return nil, f.err
	}
	var out []*api.StorageObject
	for _, r := range reads {
		if w, ok := f.objects[r.Collection+"/"+r.Key+"/"+r.UserID]; ok {
			out = append(out, &api.StorageObject{Value: w.Value})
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
		if _, ok := f.objects[key]; ok && w.Version == "*" {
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
	treasureShown  = `{"treasure":{"id":"first","x":17.5,"z":-22.5}}`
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

func TestClaimTreasure_OncePerUser(t *testing.T) {
	nk := newTreasureStore()
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":true}` {
		t.Errorf("1 回目: %s", got)
	}
	if got := mustClaimTreasure(t, nk, "u1"); got != `{"claimed":false}` {
		t.Errorf("2 回目: %s", got)
	}
	if got := mustGetTreasure(t, nk, "u1", `{"worldId":0}`); got != treasureHidden {
		t.Errorf("取った人には出さないはず: %s", got)
	}
	if got := mustGetTreasure(t, nk, "u2", `{"worldId":0}`); got != treasureShown {
		t.Errorf("ほかの人には出すはず: %s", got)
	}
}

func TestClaimTreasure_ClientCannotWriteRecord(t *testing.T) {
	nk := newTreasureStore()
	mustClaimTreasure(t, nk, "u1")
	if len(nk.objects) != 1 {
		t.Fatalf("記録の数: %d", len(nk.objects))
	}
	for _, w := range nk.objects {
		if w.PermissionWrite != 0 || w.PermissionRead != 1 || w.UserID != "u1" {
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
