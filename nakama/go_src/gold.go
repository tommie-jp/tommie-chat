package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"

	"github.com/heroiclabs/nakama-common/runtime"
)

// ゴールド。ユーザーごとの所持数は、Nakama の財布 (users.wallet) に置く。
// 財布はサーバーからしか書き換えられないので、クライアントは増やせない

// goldKey は財布の中での名前
const goldKey = "gold"

// rpcGetGold は本人の所持数を返す。まだ 1 度も手に入れていなければ 0
func rpcGetGold(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, _ string) (string, error) {
	defer prof("rpcGetGold")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	account, err := nk.AccountGetId(ctx, uid)
	if err != nil {
		logf("gold: アカウントを読めません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("account fetch failed", 13)
	}
	var wallet map[string]int64
	if err := json.Unmarshal([]byte(account.GetWallet()), &wallet); err != nil {
		logf("gold: 財布を読めません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("wallet error", 13)
	}
	return fmt.Sprintf(`{"gold":%d}`, wallet[goldKey]), nil
}

// tellGold は、増えた後の所持数を本人の全画面に知らせる (同じ人が複数の画面を開いていることがある)。
// 所持数はログイン時に読むので、届かなくても残さない
func tellGold(ctx context.Context, nk runtime.NakamaModule, uid string, gold int64) {
	if err := nk.NotificationSend(ctx, uid, "ゴールドの所持数", map[string]any{goldKey: gold}, CodeGoldChanged, "", false); err != nil {
		logf("gold: 所持数を知らせられません uid=%s: %v\n", uid, err)
	}
}
