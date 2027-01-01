package main

import (
	"fmt"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 部屋の数の上限。部屋は、消すか再起動するまでメモリに残り、作るたびに全部屋の一覧 (worlds_meta) を書き直す。
// 一覧は、画面が 1 秒ほどおきに取り直す。上限がないと、1 人が作り続けるだけで、全員の通信とメモリが増える。
// 管理者は、どの上限にもかからない

var (
	maxRoomsPerUser = 3   // 1 人が持てる部屋の数 (MAX_ROOMS_PER_USER)
	maxRooms        = 300 // サーバー全体の、作成者のいる部屋の数 (MAX_ROOMS)。端末認証のアカウントは増やせるので、全体にも上限を置く
)

// 1 人が続けて部屋を作れる回数。作っては消すのを繰り返して、一覧を書き直させ続けるのを止める
const (
	roomCreateBurst     = 3 // 続けて作れる回数
	roomCreatePerMinute = 2 // その後に作れる回数 (毎分)
)

var roomCreateLimiter = &rpcRateLimiter{buckets: map[string]*rpcBucket{}, rate: roomCreatePerMinute / 60.0, burst: roomCreateBurst}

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

// addRoom は、uid の人の部屋を 1 つ足す。上限に達していれば、何も変えずにエラー (RESOURCE_EXHAUSTED) を返す。
// 数えるのと足すのを worldsMu の中で続けて行うので、同時に呼ばれても上限を超えない。isUnlimited は管理者
func addRoom(uid, name string, chunkCountX, chunkCountZ int, isUnlimited bool) (*World, error) {
	worldsMu.Lock()
	defer worldsMu.Unlock()
	if !isUnlimited {
		owned, total := 0, 0
		for _, w := range worlds {
			if w.OwnerUID == uid {
				owned++
			}
			if w.OwnerUID != "" { // 作成者のいない部屋 (最初の部屋など) は数えない
				total++
			}
		}
		// エラーの文は、画面 (src/RoomLimits.ts) が理由を見分けるのに使う
		if owned >= maxRoomsPerUser {
			return nil, runtime.NewError(fmt.Sprintf("room limit per user: %d", maxRoomsPerUser), 8)
		}
		if total >= maxRooms {
			return nil, runtime.NewError(fmt.Sprintf("room limit: %d", maxRooms), 8)
		}
		// 上限で断った分は、回数に数えない
		if !roomCreateLimiter.allow(uid) {
			return nil, runtime.NewError("rate limit exceeded", 8)
		}
	}
	w := newWorld(nextWorldID, chunkCountX, chunkCountZ)
	w.Name = name
	w.OwnerUID = uid
	nextWorldID++
	worlds[w.ID] = w
	return w, nil
}
