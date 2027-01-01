package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

// roomFakeNakama は、保存とアカウントの代わり。google は、uid → 連携している Google の ID。入っている人は、認証済みとして答える
type roomFakeNakama struct {
	*groundFakeNakama
	google     map[string]string
	accountErr error
}

func newRoomFake(google ...string) *roomFakeNakama {
	f := &roomFakeNakama{groundFakeNakama: newGroundFake(), google: map[string]string{}}
	for _, uid := range google {
		f.google[uid] = "google-id-of-" + uid
	}
	return f
}

func (f *roomFakeNakama) AccountGetId(_ context.Context, uid string) (*api.Account, error) {
	if f.accountErr != nil {
		return nil, f.accountErr
	}
	return &api.Account{User: &api.User{Id: uid, GoogleId: f.google[uid]}}, nil
}

// emptyRooms は、部屋が 1 つもない状態でテストを始め、終わったら元に戻す。部屋を作る回数の制限も、持ち越さない
func emptyRooms(t *testing.T) {
	t.Helper()
	worldsMu.Lock()
	savedWorlds, savedNext := worlds, nextWorldID
	worlds, nextWorldID = map[int]*World{}, defaultWorldID+1
	worldsMu.Unlock()
	savedLimits := [6]int{maxRoomsPerUser, maxRoomsPerGuest, maxRooms, maxRoomsGuest, maxRoomSize, maxRoomSizeGuest}
	savedBurst := roomCreateLimiter.burst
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
		maxRoomsPerUser, maxRoomsPerGuest, maxRooms, maxRoomsGuest, maxRoomSize, maxRoomSizeGuest =
			savedLimits[0], savedLimits[1], savedLimits[2], savedLimits[3], savedLimits[4], savedLimits[5]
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
	return createRoomSized(nk, uid, name, 2, 2)
}

func createRoomSized(nk runtime.NakamaModule, uid, name string, chunkCountX, chunkCountZ int) (int, error) {
	payload, err := json.Marshal(map[string]any{"name": name, "chunkCountX": chunkCountX, "chunkCountZ": chunkCountZ})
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

// 上限は、一般 (端末認証だけ)・認証済み (Google と連携済み)・管理者で違う。アカウントを読めなければ、一般として扱う
func TestRoomLimits_ByTier(t *testing.T) {
	emptyRooms(t)
	nk := newRoomFake("vera")
	adminUIDs["admin-uid"] = true
	t.Cleanup(func() { delete(adminUIDs, "admin-uid") })

	if got, want := roomLimitsFor(treasureCtx("gil"), nk, "gil"), (roomLimits{isGuest: true, perUser: 1, total: 200, size: 8}); got != want {
		t.Errorf("一般 = %+v, want %+v", got, want)
	}
	if got, want := roomLimitsFor(treasureCtx("vera"), nk, "vera"), (roomLimits{perUser: 3, total: 300, size: 32, googleKey: roomGoogleKey("google-id-of-vera")}); got != want {
		t.Errorf("認証済み = %+v, want %+v", got, want)
	}
	if got, want := roomLimitsFor(treasureCtx("admin-uid"), nk, "admin-uid"), (roomLimits{isUnlimited: true, size: 64}); got != want {
		t.Errorf("管理者 = %+v, want %+v", got, want)
	}
	nk.accountErr = errors.New("db down")
	if got := roomLimitsFor(treasureCtx("vera"), nk, "vera"); !got.isGuest {
		t.Errorf("アカウントを読めないとき = %+v, want 一般", got)
	}

	// 画面は、作る前にこの RPC で自分の上限を聞く
	nk.accountErr = nil
	for uid, want := range map[string]string{
		"gil":       `{"isGuest":true,"maxRooms":1,"maxSize":8}`,
		"vera":      `{"isGuest":false,"maxRooms":3,"maxSize":32}`,
		"admin-uid": `{"isGuest":false,"maxRooms":0,"maxSize":64}`, // 0 は上限なし
	} {
		if got, err := rpcGetRoomLimits(treasureCtx(uid), groundNopLogger{}, nil, nk, ""); err != nil || got != want {
			t.Errorf("getRoomLimits(%s) = %s, %v, want %s", uid, got, err, want)
		}
	}
}

// 1 人が持てる部屋は、認証済みが 3 個、一般が 1 個まで。消せば、また作れる。ほかの人と管理者は巻き込まれない
func TestCreateRoom_LimitPerUser(t *testing.T) {
	emptyRooms(t)
	allowManyRoomCreates()
	nk := newRoomFake("alice")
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
	wantRoomError(t, "認証済みの 4 個目", err, "room limit per user: 3")
	if roomCount() != maxRoomsPerUser || nextWorldID != nextBefore {
		t.Errorf("断ったのに変わった: 部屋 %d 個, 次の番号 %d (前は %d)", roomCount(), nextWorldID, nextBefore)
	}
	if !strings.Contains(nk.objects[worldsMetaKey], "room 2") || strings.Contains(nk.objects[worldsMetaKey], "one too many") {
		t.Errorf("保存した一覧がおかしい: %s", nk.objects[worldsMetaKey])
	}

	// 一般の人は 1 個まで
	if _, err := createRoom(nk, "gil", "gil's"); err != nil {
		t.Errorf("一般の人が 1 個目を作れない: %v", err)
	}
	_, err = createRoom(nk, "gil", "gil's 2")
	wantRoomError(t, "一般の 2 個目", err, "room limit per user: 1")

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

// 認証済みの枠は、Google のアカウントごとに数える。連携を解いて別のアカウントに付け直しても、
// 前のアカウントを消しても、同じ Google のアカウントで作った部屋は、数に入ったまま (再起動の後も)
func TestCreateRoom_VerifiedQuotaFollowsGoogleAccount(t *testing.T) {
	emptyRooms(t)
	allowManyRoomCreates()
	nk := newRoomFake()
	const googleID = "108000000000000000001"
	nk.google["first"] = googleID

	var ids []int
	for i := range maxRoomsPerUser {
		id, err := createRoomSized(nk, "first", fmt.Sprintf("big %d", i), maxRoomSize, maxRoomSize)
		if err != nil {
			t.Fatalf("%d 個目: %v", i+1, err)
		}
		ids = append(ids, id)
	}
	if strings.Contains(nk.objects[worldsMetaKey], googleID) {
		t.Errorf("保存した一覧に、Google の ID がそのまま入っている: %s", nk.objects[worldsMetaKey])
	}

	// 連携を解いて、新しいアカウントに付け直す
	delete(nk.google, "first")
	nk.google["second"] = googleID
	_, err := createRoom(nk, "second", "again")
	wantRoomError(t, "付け直したアカウント", err, "room limit per user: 3")
	// 解いたほうは一般に戻り、部屋は残る。新しくは作れない
	_, err = createRoom(nk, "first", "more")
	wantRoomError(t, "連携を解いたアカウント", err, "room limit per user: 1")

	// 再起動しても、覚えている
	worldsMu.Lock()
	worlds = map[int]*World{}
	worldsMu.Unlock()
	loadWorldsMeta(context.Background(), nk, groundNopLogger{})
	if roomCount() != maxRoomsPerUser {
		t.Fatalf("読み直した部屋 = %d 個, want %d 個", roomCount(), maxRoomsPerUser)
	}
	_, err = createRoom(nk, "second", "after restart")
	wantRoomError(t, "再起動の後", err, "room limit per user: 3")

	// 別の Google のアカウントの人は、巻き込まれない
	nk.google["other"] = "108000000000000000002"
	if _, err := createRoom(nk, "other", "other's"); err != nil {
		t.Errorf("別の Google のアカウントの人が作れない: %v", err)
	}

	// 前のアカウントの部屋を 1 つ消せば、付け直したアカウントで 1 つ作れる
	if _, err := rpcDeleteRoom(treasureCtx("first"), groundNopLogger{}, nil, nk, fmt.Sprintf(`{"worldId":%d}`, ids[0])); err != nil {
		t.Fatalf("deleteRoom: %v", err)
	}
	if _, err := createRoom(nk, "second", "one free"); err != nil {
		t.Errorf("1 つ空いたのに作れない: %v", err)
	}
	_, err = createRoom(nk, "second", "full again")
	wantRoomError(t, "また上限", err, "room limit per user: 3")
}

// 作れる大きさは、一般が 8×8、認証済みが 32×32、管理者が 64×64 チャンクまで。超える大きさは、丸めずに断る
func TestCreateRoom_SizeLimit(t *testing.T) {
	emptyRooms(t)
	nk := newRoomFake("vera")
	adminUIDs["admin-uid"] = true
	t.Cleanup(func() { delete(adminUIDs, "admin-uid") })
	maxRoomsPerUser, maxRoomsPerGuest = 100, 100

	cases := []struct {
		uid  string
		x, z int
		want string // 空なら作れる
	}{
		{"gil", 8, 8, ""}, {"gil", 9, 8, "room size limit: 8"}, {"gil", 2, 9, "room size limit: 8"}, {"gil", 64, 64, "room size limit: 8"},
		{"vera", 32, 32, ""}, {"vera", 33, 2, "room size limit: 32"}, {"vera", 2, 64, "room size limit: 32"},
		{"admin-uid", 64, 64, ""}, {"admin-uid", 65, 64, "room size limit: 64"}, {"admin-uid", 2, 1 << 30, "room size limit: 64"},
	}
	for _, c := range cases {
		allowManyRoomCreates()
		before := roomCount()
		_, err := createRoomSized(nk, c.uid, "room", c.x, c.z)
		if c.want == "" {
			if err != nil || roomCount() != before+1 {
				t.Errorf("%s の %d×%d: err = %v, want 作れる", c.uid, c.x, c.z, err)
			}
			continue
		}
		var rtErr *runtime.Error
		if !errors.As(err, &rtErr) || rtErr.Code != 3 || rtErr.Message != c.want || roomCount() != before {
			t.Errorf("%s の %d×%d: err = %v (部屋 %d → %d 個), want code 3 %q", c.uid, c.x, c.z, err, before, roomCount(), c.want)
		}
	}

	// 小さすぎる大きさは、今までどおり 2 に直す
	id, err := createRoomSized(nk, "gil", "tiny", 0, -5)
	if err != nil {
		t.Fatalf("小さすぎる大きさ: %v", err)
	}
	if w := getWorld(id); w.ChunkCountX != 2 || w.ChunkCountZ != 2 {
		t.Errorf("大きさ = %d×%d, want 2×2", w.ChunkCountX, w.ChunkCountZ)
	}

	// 大きさで断った分は、続けて作れる回数に数えない
	roomCreateLimiter.mu.Lock()
	roomCreateLimiter.buckets = map[string]*rpcBucket{}
	roomCreateLimiter.burst = roomCreateBurst
	roomCreateLimiter.mu.Unlock()
	for range roomCreateBurst + 5 {
		if _, err := createRoomSized(nk, "gil", "too big", 64, 64); err == nil {
			t.Fatal("大きすぎる部屋を作れた")
		}
	}
	if _, err := createRoom(nk, "gil", "ok"); err != nil {
		t.Errorf("大きさで断られた後に作れない: %v", err)
	}
}

// 作成者のいる部屋は、全体で maxRooms 個まで。一般の人は、その手前の maxRoomsGuest 個に達したら作れない
// (一般のアカウントは増やせるので、全部の枠を埋められないようにする)。管理者は、上限に達しても作れる
func TestCreateRoom_TotalLimit(t *testing.T) {
	emptyRooms(t)
	allowManyRoomCreates()
	verified := []string{"v0", "v1", "v2", "v3", "v4", "v5"}
	nk := newRoomFake(verified...)
	adminUIDs["admin-uid"] = true
	t.Cleanup(func() { delete(adminUIDs, "admin-uid") })
	maxRooms, maxRoomsGuest = 5, 3
	createWorld(defaultWorldID, 64, 64) // 作成者のいない部屋は数えない

	for i := range maxRoomsGuest {
		if _, err := createRoom(nk, fmt.Sprintf("guest-%d", i), "room"); err != nil {
			t.Fatalf("一般の %d 個目: %v", i+1, err)
		}
	}
	_, err := createRoom(nk, "guest-late", "room")
	wantRoomError(t, "一般の枠の次", err, "room limit: 3")

	// 認証済みの人は、残りの枠で作れる
	for i := range maxRooms - maxRoomsGuest {
		if _, err := createRoom(nk, verified[i], "room"); err != nil {
			t.Fatalf("認証済みの %d 個目: %v", i+1, err)
		}
	}
	_, err = createRoom(nk, verified[5], "room")
	wantRoomError(t, "全体の上限の次", err, "room limit: 5")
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
	nk := newRoomFake("alice", "bob")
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
	nk := newRoomFake("alice")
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
	nk := newRoomFake()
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

// 設定の大小が逆でも、一般の人の上限が、認証済みの人を超えない
func TestRoomLimits_NormalizesSettings(t *testing.T) {
	emptyRooms(t)
	maxRoomsPerUser, maxRoomsPerGuest, maxRooms, maxRoomsGuest, maxRoomSize, maxRoomSizeGuest = 2, 5, 100, 200, 16, 64
	normalizeRoomLimits()
	if got, want := [6]int{maxRoomsPerUser, maxRoomsPerGuest, maxRooms, maxRoomsGuest, maxRoomSize, maxRoomSizeGuest}, [6]int{2, 2, 100, 100, 16, 16}; got != want {
		t.Errorf("逆の設定 = %v, want %v", got, want)
	}
	maxRoomSize, maxRoomSizeGuest = 1000, 1
	normalizeRoomLimits()
	if maxRoomSize != roomSizeMax || maxRoomSizeGuest != roomSizeMin {
		t.Errorf("範囲の外の大きさ = %d, %d, want %d, %d", maxRoomSize, maxRoomSizeGuest, roomSizeMax, roomSizeMin)
	}
}
