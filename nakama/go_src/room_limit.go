package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 部屋の数と大きさの上限。部屋は、消すか再起動するまでメモリに残り、作るたびに全部屋の一覧 (worlds_meta) を書き直す。
// 一覧は、画面が 1 秒ほどおきに取り直す。読んだチャンクは、空でもメモリに残る (1 つ 1,568 バイト)。
// 上限がないと、1 人が作り続けるだけで、全員の通信とメモリが増える。
//
// 上限は、人の区分で変える。判定はサーバーが行い、画面の申告は使わない。
//
//	一般     端末認証だけの人。アカウントをいくつでも作れるので、小さくする
//	認証済み Google と連携済みの人
//	管理者   どの上限にもかからない (大きさだけ、部屋そのものの上限がある)
//
// 設計は docs/design/50-設計-部屋システム.md の「部屋の数と大きさの上限」

var (
	maxRoomsPerUser  = 3   // 認証済みの人が持てる部屋の数 (MAX_ROOMS_PER_USER)
	maxRoomsPerGuest = 1   // 一般の人が持てる部屋の数 (MAX_ROOMS_PER_GUEST)
	maxRooms         = 300 // サーバー全体の、作成者のいる部屋の数 (MAX_ROOMS)
	maxRoomsGuest    = 200 // 全体がこの数に達したら、一般の人は作れない (MAX_ROOMS_GUEST)。一般のアカウントだけで、全部の枠を埋められないようにする
	maxRoomSize      = 32  // 認証済みの人が作れる部屋の一辺 [チャンク] (MAX_ROOM_SIZE)
	maxRoomSizeGuest = 8   // 一般の人が作れる部屋の一辺 [チャンク] (MAX_ROOM_SIZE_GUEST)
)

const (
	// roomSizeMin と roomSizeMax は、部屋そのものの一辺の範囲 [チャンク]。管理者は roomSizeMax まで作れる
	roomSizeMin = 2
	roomSizeMax = 64
	// 1 人が続けて部屋を作れる回数。作っては消すのを繰り返して、一覧を書き直させ続けるのを止める
	roomCreateBurst     = 3 // 続けて作れる回数
	roomCreatePerMinute = 2 // その後に作れる回数 (毎分)
)

var roomCreateLimiter = &rpcRateLimiter{buckets: map[string]*rpcBucket{}, rate: roomCreatePerMinute / 60.0, burst: roomCreateBurst}

// roomLimits は、ある人が部屋を作るときの上限
type roomLimits struct {
	isUnlimited bool // 管理者。数と回数の上限にかからない
	isGuest     bool // 一般の人。Google で認証すると、上限が上がる
	perUser     int  // 持てる部屋の数
	total       int  // 作成者のいる部屋が、全体でこの数に達していたら作れない
	size        int  // 作れる部屋の一辺 [チャンク]
	// googleKey は、認証済みの人の Google のアカウントを表す文字列 (roomGoogleKey)。作った部屋に覚えさせ、持てる数を
	// Google のアカウントごとに数える。連携を解いて別のアカウントに付け直しても、枠が増えないようにするため
	googleKey string
}

// roomGoogleKey は、Google の ID を、部屋に覚えさせる文字列に直す。部屋の一覧 (worlds_meta) は利用者にも読めるので、
// ID そのものは保存しない
func roomGoogleKey(googleID string) string {
	if googleID == "" {
		return ""
	}
	sum := sha256.Sum256([]byte("tommiechat-room-owner:" + googleID))
	return hex.EncodeToString(sum[:16])
}

// normalizeRoomLimits は、設定の大小が逆になっていても、一般の人の上限が認証済みの人を超えないようにする。
// 大きさは、部屋そのものの範囲に収める
func normalizeRoomLimits() {
	maxRoomSize = min(max(maxRoomSize, roomSizeMin), roomSizeMax)
	maxRoomSizeGuest = min(max(maxRoomSizeGuest, roomSizeMin), maxRoomSize)
	maxRoomsGuest = min(maxRoomsGuest, maxRooms)
	maxRoomsPerGuest = min(maxRoomsPerGuest, maxRoomsPerUser)
}

// linkedGoogleID は、uid のアカウントに連携している Google の ID。連携は、Google の署名を Nakama が確かめて行う。
// 連携していないときと、アカウントを読めないときは空 (上限の小さいほうに倒す)
func linkedGoogleID(ctx context.Context, nk runtime.NakamaModule, uid string) string {
	acc, err := nk.AccountGetId(ctx, uid)
	if err != nil {
		return ""
	}
	return acc.GetUser().GetGoogleId()
}

// isGoogleLinked は、uid のアカウントが Google と連携済みか
func isGoogleLinked(ctx context.Context, nk runtime.NakamaModule, uid string) bool {
	return linkedGoogleID(ctx, nk, uid) != ""
}

// roomLimitsFor は、uid の人の上限を決める
func roomLimitsFor(ctx context.Context, nk runtime.NakamaModule, uid string) roomLimits {
	if isAdmin(ctx, nk, uid) {
		return roomLimits{isUnlimited: true, size: roomSizeMax}
	}
	if googleID := linkedGoogleID(ctx, nk, uid); googleID != "" {
		return roomLimits{perUser: maxRoomsPerUser, total: maxRooms, size: maxRoomSize, googleKey: roomGoogleKey(googleID)}
	}
	return roomLimits{isGuest: true, perUser: maxRoomsPerGuest, total: maxRoomsGuest, size: maxRoomSizeGuest}
}

// rpcGetRoomLimits は、呼んだ人が部屋を作るときの上限を返す。画面は、作る前にこれを聞いて、選べる大きさを決める。
// 応答: {"maxRooms": 持てる部屋の数 (0 は上限なし), "maxSize": 一辺の上限 [チャンク], "isGuest": 一般の人か}
func rpcGetRoomLimits(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, _ string) (string, error) {
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	limits := roomLimitsFor(ctx, nk, uid)
	out, err := json.Marshal(map[string]any{"maxRooms": limits.perUser, "maxSize": limits.size, "isGuest": limits.isGuest})
	if err != nil {
		return "", runtime.NewError("internal error", 13)
	}
	return string(out), nil
}

// newWorld は、まだどこにも登録していない部屋を作る
func newWorld(id, chunkCountX, chunkCountZ int) *World {
	return &World{
		ID:          id,
		ChunkCountX: chunkCountX,
		ChunkCountZ: chunkCountZ,
		Chunks:      make(map[[2]int]*chunk),
		loaded:      make(map[[2]int]bool),
	}
}

// addRoom は、uid の人の部屋を 1 つ足す。大きさは、呼ぶ側が確かめておく。
// 数の上限に達していれば、何も変えずにエラー (RESOURCE_EXHAUSTED) を返す。
// 数えるのと足すのを worldsMu の中で続けて行うので、同時に呼ばれても上限を超えない
func addRoom(uid, name string, chunkCountX, chunkCountZ int, limits roomLimits) (*World, error) {
	worldsMu.Lock()
	defer worldsMu.Unlock()
	if !limits.isUnlimited {
		owned, total := 0, 0
		for _, w := range worlds {
			// 認証済みの人は、同じ Google のアカウントで作った部屋も数える (前のアカウントで作った分)
			if w.OwnerUID == uid || (limits.googleKey != "" && w.OwnerGoogle == limits.googleKey) {
				owned++
			}
			if w.OwnerUID != "" { // 作成者のいない部屋 (最初の部屋など) は数えない
				total++
			}
		}
		// エラーの文は、画面 (src/RoomLimits.ts) が理由を見分けるのに使う
		if owned >= limits.perUser {
			return nil, runtime.NewError(fmt.Sprintf("room limit per user: %d", limits.perUser), 8)
		}
		if total >= limits.total {
			return nil, runtime.NewError(fmt.Sprintf("room limit: %d", limits.total), 8)
		}
		// 上限で断った分は、回数に数えない
		if !roomCreateLimiter.allow(uid) {
			return nil, runtime.NewError("rate limit exceeded", 8)
		}
	}
	w := newWorld(nextWorldID, chunkCountX, chunkCountZ)
	w.Name = name
	w.OwnerUID = uid
	w.OwnerGoogle = limits.googleKey
	nextWorldID++
	worlds[w.ID] = w
	return w, nil
}
