package main

import (
	"context"
	"errors"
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
