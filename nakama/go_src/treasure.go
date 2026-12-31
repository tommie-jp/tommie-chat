package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 宝物。決まった場所に 1 個だけあり、1 人 1 回、全員が取れる。
//
// 近づいたかの判定は画面側だけで行い、サーバーは確かめない (RPC からは移動中の位置が見えないため)。
// 宝に価値を持たせるなら、その前にここで位置を確かめること。

const treasureCollection = "treasures"

type treasureDef struct {
	ID      string  `json:"id"`
	X       float64 `json:"x"`
	Z       float64 `json:"z"`
	worldID int
}

// firstTreasure は、画面の座標表示では (530, 490)。入室地点から歩いて約 15 秒の所
var firstTreasure = treasureDef{ID: "first", X: 17.5, Z: -22.5, worldID: 0}

// rpcGetTreasure は、部屋にある、まだ取っていない宝を返す。payload: {"worldId": N}
func rpcGetTreasure(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetTreasure")()
	var req struct {
		WorldID int `json:"worldId"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	var found *treasureDef
	if req.WorldID == firstTreasure.worldID {
		uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
		objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
			Collection: treasureCollection, Key: firstTreasure.ID, UserID: uid,
		}})
		if err != nil {
			logf("treasure: 取得の記録を読めません uid=%s: %v\n", uid, err)
			return "", runtime.NewError("storage error", 13)
		}
		if len(objs) == 0 {
			found = &firstTreasure
		}
	}
	out, err := json.Marshal(map[string]*treasureDef{"treasure": found})
	if err != nil {
		return "", fmt.Errorf("marshal treasure: %w", err)
	}
	return string(out), nil
}

// rpcClaimTreasure は宝を取得済みにする。payload: {"id": "first"}
// 初めて取ったときだけ {"claimed":true} を返す。取得済みなら false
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
	_, err := nk.StorageWrite(ctx, []*runtime.StorageWrite{{
		Collection:      treasureCollection,
		Key:             firstTreasure.ID,
		UserID:          uid,
		Value:           "{}", // 取得した時刻は、Nakama が付ける create_time で分かる
		Version:         "*",  // まだ記録がないときだけ書く。同時に 2 回届いても、成功するのは 1 回だけ
		PermissionRead:  1,
		PermissionWrite: 0, // 本人にも書かせない (取得の記録を自分で作れないように)
	}})
	if errors.Is(err, runtime.ErrStorageRejectedVersion) {
		return `{"claimed":false}`, nil
	}
	if err != nil {
		logf("treasure: 取得を保存できません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("storage error", 13)
	}
	logf("treasure: 取得 id=%s uid=%s%s\n", firstTreasure.ID, uid, dn(uid))
	return `{"claimed":true}`, nil
}
