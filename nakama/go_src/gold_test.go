package main

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

type goldFakeAccounts struct {
	runtime.NakamaModule
	wallets map[string]string
}

func (f *goldFakeAccounts) AccountGetId(_ context.Context, uid string) (*api.Account, error) {
	wallet, ok := f.wallets[uid]
	if !ok {
		return nil, errors.New("account not found")
	}
	return &api.Account{Wallet: wallet}, nil
}

func TestGetGold(t *testing.T) {
	nk := &goldFakeAccounts{wallets: map[string]string{"new": "{}", "rich": `{"gold":1234}`, "broken": "x"}}
	for uid, want := range map[string]string{"new": `{"gold":0}`, "rich": `{"gold":1234}`} {
		if got, err := rpcGetGold(treasureCtx(uid), nil, nil, nk, ""); err != nil || got != want {
			t.Errorf("%s: %s %v", uid, got, err)
		}
	}
	for _, uid := range []string{"unknown", "broken"} {
		if got, err := rpcGetGold(treasureCtx(uid), nil, nil, nk, ""); err == nil {
			t.Errorf("%s: 読めないときは 0 と偽らず、エラーを返すはず: %s", uid, got)
		}
	}
}

func TestGoldCache(t *testing.T) {
	uid := "gold-cache-user"
	t.Cleanup(func() { goldCache.Delete(uid); authFlagsCache.Delete(uid) })
	if got := cachedGold(uid); got != nil {
		t.Fatalf("まだ読んでいない人は、0 と偽らず nil のはず: %d", *got)
	}
	accounts := &goldFakeAccounts{wallets: map[string]string{uid: `{"gold":70}`}}
	computeAuthFlags(context.Background(), accounts, uid)
	if got := cachedGold(uid); got == nil || *got != 70 {
		t.Errorf("入室のときにアカウントから覚えるはず: %v", got)
	}

	nk := newTreasureStore(t)
	nk.gold[uid] = 70
	mustClaimTreasure(t, nk, uid)
	if got := cachedGold(uid); got == nil || *got != 170 {
		t.Errorf("宝を取ったら増えるはず: %v", got)
	}

	// 入室の読み取りが遅れて終わっても、新しい値を古い値で消さない
	authFlagsCache.Delete(uid)
	computeAuthFlags(context.Background(), accounts, uid)
	if got := cachedGold(uid); got == nil || *got != 170 {
		t.Errorf("古い値で上書きしないはず: %v", got)
	}
}

type goldMessage struct{ earlyMessage }

func (m goldMessage) GetData() []byte { return []byte(m.body) }

type goldPresence struct {
	runtime.Presence
	sid, uid string
}

func (p goldPresence) GetSessionId() string { return p.sid }
func (p goldPresence) GetUserId() string    { return p.uid }

type goldDispatcher struct {
	runtime.MatchDispatcher
	sent map[int64]string
}

func (d *goldDispatcher) BroadcastMessage(op int64, data []byte, _ []runtime.Presence, _ runtime.Presence, _ bool) error {
	d.sent[op] = string(data)
	return nil
}

// 入室の知らせに載る所持数は、画面側の申告ではなくサーバーの値
func TestInitPos_CarriesServerGold(t *testing.T) {
	createWorld(0, 64, 64)
	uid := "gold-init-user"
	goldCache.Store(uid, int64(70))
	t.Cleanup(func() { goldCache.Delete(uid) })
	ms := &matchState{
		Presences:       map[string]runtime.Presence{"s1": goldPresence{sid: "s1", uid: uid}, "s2": goldPresence{sid: "s2", uid: "viewer"}},
		Positions:       map[string]*playerPos{"s1": {}},
		AOIs:            map[string]*playerAOI{"s2": {0, 0, 63, 63}},
		PendingAOIEnter: map[string][]map[string]interface{}{},
		ChunkViewers:    map[[2]int]map[string]bool{},
	}
	ms.addChunkViewer("s2", ms.AOIs["s2"])
	d := &goldDispatcher{sent: map[int64]string{}}
	msg := goldMessage{earlyMessage{sid: "s1", op: opInitPos, body: `{"x":1,"z":1,"gold":999999}`}}
	(&worldMatch{}).MatchLoop(context.Background(), npcNopLogger{}, nil, nil, d, 1, ms, []runtime.MatchData{msg})
	if got := d.sent[opInitPos]; !strings.Contains(got, `"gold":70`) {
		t.Errorf("サーバーの所持数が載るはず: %q", got)
	}
}
