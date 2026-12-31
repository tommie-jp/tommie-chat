package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"sync"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

// ゴールド。ユーザーごとの所持数は、Nakama の財布 (users.wallet) に置く。
// 財布はサーバーからしか書き換えられないので、クライアントは増やせない

// goldKey は財布の中での名前
const goldKey = "gold"

// goldCache は uid → 所持数 (int64)。ほかの人の名札に出すために覚えておき、そのたびに DB を読まない
var goldCache sync.Map

// cachedGold は覚えている所持数を返す。まだ読んでいなければ nil
func cachedGold(uid string) *int64 {
	v, ok := goldCache.Load(uid)
	if !ok {
		return nil
	}
	gold := v.(int64)
	return &gold
}

func walletGold(account *api.Account) (int64, error) {
	var wallet map[string]int64
	if err := json.Unmarshal([]byte(account.GetWallet()), &wallet); err != nil {
		return 0, fmt.Errorf("unmarshal wallet: %w", err)
	}
	return wallet[goldKey], nil
}

// rememberGoldOnJoin は、入室のときに読んだアカウントから所持数を覚える。
// 読んでいる間に増えていたら、そちらが新しいので上書きしない
func rememberGoldOnJoin(uid string, account *api.Account) {
	gold, err := walletGold(account)
	if err != nil {
		logf("gold: 財布を読めません uid=%s: %v\n", uid, err)
		return
	}
	goldCache.LoadOrStore(uid, gold)
}

// rpcGetGold は本人の所持数を返す。まだ 1 度も手に入れていなければ 0
func rpcGetGold(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, _ string) (string, error) {
	defer prof("rpcGetGold")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	account, err := nk.AccountGetId(ctx, uid)
	if err != nil {
		logf("gold: アカウントを読めません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("account fetch failed", 13)
	}
	gold, err := walletGold(account)
	if err != nil {
		logf("gold: 財布を読めません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("wallet error", 13)
	}
	goldCache.Store(uid, gold)
	return fmt.Sprintf(`{"gold":%d}`, gold), nil
}

// tellGold は、増えた後の所持数を本人の全画面に知らせる (同じ人が複数の画面を開いていることがある)。
// 所持数はログイン時に読むので、届かなくても残さない
func tellGold(ctx context.Context, nk runtime.NakamaModule, uid string, gold int64) {
	if err := nk.NotificationSend(ctx, uid, "ゴールドの所持数", map[string]any{goldKey: gold}, CodeGoldChanged, "", false); err != nil {
		logf("gold: 所持数を知らせられません uid=%s: %v\n", uid, err)
	}
}
