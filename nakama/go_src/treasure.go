package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 宝物。決まった場所に、全員で共通の 1 個だけがある。先に開けた 1 人が取り、30 秒たつとまた誰でも取れる。
//
// 近づいたかの判定は画面側だけで行い、サーバーは確かめない (RPC からは移動中の位置が見えないため)。
// 離れた所から取る改造クライアントは防げない。宝に価値を持たせるなら、その前にここで位置を確かめること。

const treasureCollection = "treasures"

// treasureRefill は、取ってから次に取れるようになるまでの時間 (全員で共通)
const treasureRefill = 30 * time.Second

// treasureNow はテストで差し替える
var treasureNow = time.Now

type treasureDef struct {
	ID      string  `json:"id"`
	X       float64 `json:"x"`
	Z       float64 `json:"z"`
	worldID int
}

// treasureRecord は storage に置く、最後に誰かが取った時刻 (Unix ミリ秒)
type treasureRecord struct {
	ClaimedAt int64 `json:"claimedAt"`
}

// firstTreasure は、画面の座標表示では (530, 490)。入室地点から歩いて約 15 秒の所
var firstTreasure = treasureDef{ID: "first", X: 17.5, Z: -22.5, worldID: 0}

// treasureTaken は、宝が取られたことを部屋の全員へ知らせる内容
type treasureTaken struct {
	ID     string `json:"id"`
	WaitMs int64  `json:"waitMs"`
}

// treasureWait は、次に取れるまでの時間と、記録の版を返す。記録がなければ版は "*" (まだないときだけ書く)
func treasureWait(ctx context.Context, nk runtime.NakamaModule) (time.Duration, string, error) {
	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: treasureCollection, Key: firstTreasure.ID, // 全員で共通なので、持ち主はなし
	}})
	if err != nil {
		return 0, "", fmt.Errorf("read treasure: %w", err)
	}
	if len(objs) == 0 {
		return 0, "*", nil
	}
	var rec treasureRecord
	if err := json.Unmarshal([]byte(objs[0].Value), &rec); err != nil {
		return 0, "", fmt.Errorf("unmarshal treasure: %w", err)
	}
	wait := time.UnixMilli(rec.ClaimedAt).Add(treasureRefill).Sub(treasureNow())
	// サーバーの時計が戻っても、30 秒より長くは待たせない
	return min(max(wait, 0), treasureRefill), objs[0].Version, nil
}

// rpcGetTreasure は、部屋にある宝と、次に取れるまでの時間 (ミリ秒) を返す。payload: {"worldId": N}
func rpcGetTreasure(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetTreasure")()
	var req struct {
		WorldID int `json:"worldId"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	if req.WorldID != firstTreasure.worldID {
		return `{"treasure":null}`, nil
	}
	wait, _, err := treasureWait(ctx, nk)
	if err != nil {
		logf("treasure: 取得の記録を読めません: %v\n", err)
		return "", runtime.NewError("storage error", 13)
	}
	type shownTreasure struct {
		treasureDef
		WaitMs int64 `json:"waitMs"`
	}
	out, err := json.Marshal(map[string]shownTreasure{"treasure": {firstTreasure, wait.Milliseconds()}})
	if err != nil {
		return "", fmt.Errorf("marshal treasure: %w", err)
	}
	return string(out), nil
}

// rpcClaimTreasure は宝を取る。payload: {"id": "first"}
// 取れたら claimed が true。空の間なら false。waitMs は次に取れるまでの時間 (ミリ秒)
func rpcClaimTreasure(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcClaimTreasure")()
	var req struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	if req.ID != firstTreasure.ID {
		return "", runtime.NewError("treasure not found", 5)
	}
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	wait, version, err := treasureWait(ctx, nk)
	if err != nil {
		logf("treasure: 取得の記録を読めません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("storage error", 13)
	}
	if wait > 0 {
		return claimResult(false, wait), nil
	}
	value, err := json.Marshal(treasureRecord{ClaimedAt: treasureNow().UnixMilli()})
	if err != nil {
		return "", fmt.Errorf("marshal treasure record: %w", err)
	}
	_, err = nk.StorageWrite(ctx, []*runtime.StorageWrite{{
		Collection:      treasureCollection,
		Key:             firstTreasure.ID,
		Value:           string(value),
		Version:         version, // 読んだ後に変わっていたら書かない。同時に何人が開けても、取れるのは 1 人だけ
		PermissionRead:  0,
		PermissionWrite: 0,
	}})
	if errors.Is(err, runtime.ErrStorageRejectedVersion) {
		return claimResult(false, treasureRefill), nil
	}
	if err != nil {
		logf("treasure: 取得を保存できません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("storage error", 13)
	}
	logf("treasure: 取得 id=%s uid=%s%s\n", firstTreasure.ID, uid, dn(uid))
	tellTreasureTaken(ctx, nk, treasureTaken{firstTreasure.ID, treasureRefill.Milliseconds()})
	return claimResult(true, treasureRefill), nil
}

// tellTreasureTaken は、宝のある部屋の全員の画面で箱が開くように知らせる。
// 失敗しても取得は取り消さない (知らせが届かない人の画面では、近づいたときに空だと分かる)
func tellTreasureTaken(ctx context.Context, nk runtime.NakamaModule, taken treasureTaken) {
	worldMatchMu.Lock()
	matchID := worldMatchIDs[firstTreasure.worldID]
	worldMatchMu.Unlock()
	if matchID == "" {
		return
	}
	data, err := json.Marshal(struct {
		Type    string        `json:"type"`
		Payload treasureTaken `json:"payload"`
	}{"treasureTaken", taken})
	if err != nil {
		logf("treasure: 知らせを JSON にできません: %v\n", err)
		return
	}
	if _, err := nk.MatchSignal(ctx, matchID, string(data)); err != nil {
		logf("treasure: 部屋に知らせられません: %v\n", err)
	}
}

func claimResult(claimed bool, wait time.Duration) string {
	return fmt.Sprintf(`{"claimed":%t,"waitMs":%d}`, claimed, wait.Milliseconds())
}
