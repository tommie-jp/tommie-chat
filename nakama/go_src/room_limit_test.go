package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/heroiclabs/nakama-common/runtime"
)

// emptyRooms は、部屋が 1 つもない状態でテストを始め、終わったら元に戻す。部屋を作る回数の制限も、持ち越さない
func emptyRooms(t *testing.T) {
	t.Helper()
	worldsMu.Lock()
	savedWorlds, savedNext := worlds, nextWorldID
	worlds, nextWorldID = map[int]*World{}, defaultWorldID+1
	worldsMu.Unlock()
	savedPerUser, savedTotal, savedBurst := maxRoomsPerUser, maxRooms, roomCreateLimiter.burst
	resetLimiter := func() {
		roomCreateLimiter.mu.Lock()
		roomCreateLimiter.buckets = map[string]*rpcBucket{}
		roomCreateLimiter.burst = savedBurst
		roomCreateLimiter.mu.Unlock()
	}
	resetLimiter()
	t.Cleanup(func() {
		worldsMu.Lock()
		worlds, nextWorldID = savedWorlds, savedNext
		worldsMu.Unlock()
		maxRoomsPerUser, maxRooms = savedPerUser, savedTotal
		resetLimiter()
	})
}

// allowManyRoomCreates は、回数の制限にかからないようにする (部屋の数の上限だけを調べるテスト用)
func allowManyRoomCreates() {
	roomCreateLimiter.mu.Lock()
	roomCreateLimiter.burst = 100000
	roomCreateLimiter.buckets = map[string]*rpcBucket{}
	roomCreateLimiter.mu.Unlock()
}

func createRoom(nk runtime.NakamaModule, uid, name string) (int, error) {
	payload, err := json.Marshal(map[string]any{"name": name, "chunkCountX": 2, "chunkCountZ": 2})
	if err != nil {
		panic(err)
	}
	out, err := rpcCreateRoom(treasureCtx(uid), groundNopLogger{}, nil, nk, string(payload))
	if err != nil {
		return 0, err
	}
	var res struct {
		WorldID int `json:"worldId"`
	}
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return 0, err
	}
	return res.WorldID, nil
}

// wantRoomError は、err が、コード 8 (RESOURCE_EXHAUSTED) で、文に message を含むことを確かめる
func wantRoomError(t *testing.T, what string, err error, message string) {
	t.Helper()
	var rtErr *runtime.Error
	if !errors.As(err, &rtErr) || rtErr.Code != 8 || !strings.Contains(rtErr.Message, message) {
		t.Errorf("%s: err = %v, want code 8 %q", what, err, message)
	}
}

func roomCount() int {
	worldsMu.RLock()
	defer worldsMu.RUnlock()
	return len(worlds)
}

// 1 人が持てる部屋は maxRoomsPerUser 個まで。消せば、また作れる。ほかの人と管理者は巻き込まれない
func TestCreateRoom_LimitPerUser(t *testing.T) {
	emptyRooms(t)
	allowManyRoomCreates()
	nk := newGroundFake()
	adminUIDs["admin-uid"] = true
	t.Cleanup(func() { delete(adminUIDs, "admin-uid") })

	var first int
	for i := range maxRoomsPerUser {
		id, err := createRoom(nk, "alice", fmt.Sprintf("room %d", i))
		if err != nil {
			t.Fatalf("%d 個目: %v", i+1, err)
		}
		if i == 0 {
			first = id
		}
	}
	nextBefore := nextWorldID
	_, err := createRoom(nk, "alice", "one too many")
	wantRoomError(t, "4 個目", err, "room limit per user: 3")
	if roomCount() != maxRoomsPerUser || nextWorldID != nextBefore {
		t.Errorf("断ったのに変わった: 部屋 %d 個, 次の番号 %d (前は %d)", roomCount(), nextWorldID, nextBefore)
	}
	if !strings.Contains(nk.objects[worldsMetaKey], "room 2") || strings.Contains(nk.objects[worldsMetaKey], "one too many") {
		t.Errorf("保存した一覧がおかしい: %s", nk.objects[worldsMetaKey])
	}

	if _, err := createRoom(nk, "bob", "bob's"); err != nil {
		t.Errorf("ほかの人が作れない: %v", err)
	}
	for i := range maxRoomsPerUser + 2 {
		if _, err := createRoom(nk, "admin-uid", fmt.Sprintf("admin %d", i)); err != nil {
			t.Errorf("管理者の %d 個目: %v", i+1, err)
		}
	}

	// 1 つ消せば、また 1 つ作れる
	if _, err := rpcDeleteRoom(treasureCtx("alice"), groundNopLogger{}, nil, nk, fmt.Sprintf(`{"worldId":%d}`, first)); err != nil {
		t.Fatalf("deleteRoom: %v", err)
	}
	if _, err := createRoom(nk, "alice", "again"); err != nil {
		t.Errorf("消した後に作れない: %v", err)
	}
	_, err = createRoom(nk, "alice", "again 2")
	wantRoomError(t, "作り直した後の 4 個目", err, "room limit per user: 3")
}

// サーバー全体の部屋は maxRooms 個まで。作成者のいない部屋 (最初の部屋など) は数えず、管理者は上限に達しても作れる
func TestCreateRoom_TotalLimit(t *testing.T) {
	emptyRooms(t)
	allowManyRoomCreates()
	nk := newGroundFake()
	adminUIDs["admin-uid"] = true
	t.Cleanup(func() { delete(adminUIDs, "admin-uid") })
	maxRooms = 5
	createWorld(defaultWorldID, 64, 64) // 作成者のいない部屋

	for i := range maxRooms {
		if _, err := createRoom(nk, fmt.Sprintf("user-%d", i), "room"); err != nil {
			t.Fatalf("%d 個目: %v", i+1, err)
		}
	}
	_, err := createRoom(nk, "late", "room")
	wantRoomError(t, "上限の次", err, "room limit: 5")
	if roomCount() != maxRooms+1 {
		t.Errorf("部屋 = %d 個, want %d 個", roomCount(), maxRooms+1)
	}
	if _, err := createRoom(nk, "admin-uid", "admin"); err != nil {
		t.Errorf("管理者が作れない: %v", err)
	}
}

// 続けて作れる回数にも制限がある (作っては消すのを繰り返して、一覧を書き直させ続けない)。決まりに外れた呼び出しは数えない
func TestCreateRoom_RateLimit(t *testing.T) {
	emptyRooms(t)
	nk := newGroundFake()
	maxRoomsPerUser = 100

	for range roomCreateBurst + 5 {
		if _, err := createRoom(nk, "alice", ""); err == nil { // 名前が空
			t.Fatal("空の名前で作れた")
		}
	}
	for i := range roomCreateBurst {
		if _, err := createRoom(nk, "alice", "room"); err != nil {
			t.Fatalf("%d 個目: %v", i+1, err)
		}
	}
	_, err := createRoom(nk, "alice", "room")
	wantRoomError(t, "続けて作りすぎ", err, "rate limit exceeded")
	if roomCount() != roomCreateBurst {
		t.Errorf("部屋 = %d 個, want %d 個", roomCount(), roomCreateBurst)
	}
	if _, err := createRoom(nk, "bob", "room"); err != nil {
		t.Errorf("ほかの人が巻き込まれた: %v", err)
	}
	// 部屋の数の上限で断った分も、回数に数えない
	maxRoomsPerUser = 1
	for range roomCreateBurst + 5 {
		_, err := createRoom(nk, "bob", "room")
		wantRoomError(t, "上限", err, "room limit per user: 1")
	}
}

// 同時に呼んでも、上限を超えて作れない。番号も重ならない
func TestCreateRoom_ConcurrentStaysWithinLimit(t *testing.T) {
	emptyRooms(t)
	allowManyRoomCreates()
	nk := newGroundFake()
	var wg sync.WaitGroup
	var mu sync.Mutex
	ids := map[int]bool{}
	for range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			id, err := createRoom(nk, "alice", "room")
			if err != nil {
				return
			}
			mu.Lock()
			defer mu.Unlock()
			if ids[id] {
				t.Errorf("番号 %d が重なった", id)
			}
			ids[id] = true
		}()
	}
	wg.Wait()
	if len(ids) != maxRoomsPerUser || roomCount() != maxRoomsPerUser {
		t.Errorf("作れた部屋 = %d 個 (一覧は %d 個), want %d 個", len(ids), roomCount(), maxRoomsPerUser)
	}
}

// 別々の人が同時に作っても、最後に保存された一覧に、全部の部屋が入っている (古い一覧が、後から保存されない)
func TestCreateRoom_ConcurrentSavesAllRooms(t *testing.T) {
	emptyRooms(t)
	nk := newGroundFake()
	const users = 60
	var wg sync.WaitGroup
	for i := range users {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := createRoom(nk, fmt.Sprintf("user-%d", i), "room"); err != nil {
				t.Errorf("createRoom: %v", err)
			}
		}()
	}
	wg.Wait()
	var meta struct {
		Worlds []worldDef `json:"worlds"`
		NextID int        `json:"nextId"`
	}
	if err := json.Unmarshal([]byte(nk.objects[worldsMetaKey]), &meta); err != nil {
		t.Fatal(err)
	}
	if len(meta.Worlds) != users || meta.NextID != defaultWorldID+1+users {
		t.Errorf("保存した一覧 = %d 部屋, 次の番号 %d。want %d 部屋, 次の番号 %d", len(meta.Worlds), meta.NextID, users, defaultWorldID+1+users)
	}
}
