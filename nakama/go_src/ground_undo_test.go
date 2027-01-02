package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"reflect"
	"testing"

	"github.com/heroiclabs/nakama-common/runtime"
)

const groundAdmin = "admin-uid"

// useGroundAdmin は、groundAdmin を管理者にする (テストの終わりに戻す)
func useGroundAdmin(t *testing.T) {
	t.Helper()
	adminUIDs[groundAdmin] = true
	t.Cleanup(func() { delete(adminUIDs, groundAdmin) })
}

// groundEditReply は、地面を変える RPC の応答
type groundEditReply struct {
	Rev     int64 `json:"rev"`
	Changed int   `json:"changed"`
	Undo    *int  `json:"undo"`
}

func parseGroundEditReply(t *testing.T, out string) groundEditReply {
	t.Helper()
	var res groundEditReply
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		t.Fatalf("応答 %q を読めない: %v", out, err)
	}
	return res
}

// undoGround は、uid の人として、直前の変更を元に戻す
func undoGround(nk runtime.NakamaModule, uid string, worldID int) (string, error) {
	return rpcUndoGroundTiles(treasureCtx(uid), nil, nil, nk, fmt.Sprintf(`{"worldId":%d}`, worldID))
}

// mustUndoGround は、元に戻して、応答を返す。戻せる回数 (undo) が want と違えば失敗にする
func mustUndoGround(t *testing.T, nk runtime.NakamaModule, uid string, worldID, want int) groundEditReply {
	t.Helper()
	out, err := undoGround(nk, uid, worldID)
	if err != nil {
		t.Fatalf("undoGroundTiles: %v", err)
	}
	res := parseGroundEditReply(t, out)
	if res.Undo == nil || *res.Undo != want {
		t.Fatalf("応答 %s の undo が違う, want %d", out, want)
	}
	return res
}

// groundKinds は、今の地面の、位置 → 種類 (サーバーのメモリから)
func groundKinds(w *World) map[[2]int]uint8 {
	w.ground.mu.Lock()
	defer w.ground.mu.Unlock()
	kinds := map[[2]int]uint8{}
	for cell, kind := range w.ground.cells {
		kinds[cell] = kind
	}
	return kinds
}

// groundUndoCount は、getGroundTiles が返す、uid の人が戻せる回数
func groundUndoCount(t *testing.T, nk runtime.NakamaModule, uid string, worldID int) int {
	t.Helper()
	out, err := rpcGetGroundTiles(treasureCtx(uid), nil, nil, nk, fmt.Sprintf(`{"worldId":%d}`, worldID))
	if err != nil {
		t.Fatalf("getGroundTiles(%d): %v", worldID, err)
	}
	var res struct {
		Undo *int `json:"undo"`
	}
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		t.Fatal(err)
	}
	if res.Undo == nil {
		t.Fatalf("getGroundTiles の応答に undo がない: %s", out)
	}
	return *res.Undo
}

// 新しい変更から順に、1 回ずつ戻る。戻した結果も、知らせで部屋に届く
func TestGroundUndo_RestoresInOrder(t *testing.T) {
	w, nk := newGroundRoom(t, 9040, 8), newGroundFake()

	out, err := setGround(nk, groundOwner, w.ID, [3]int{0, 0, groundKindPath}, [3]int{1, 0, groundKindPath})
	if err != nil {
		t.Fatal(err)
	}
	if res := parseGroundEditReply(t, out); res.Undo == nil || *res.Undo != 1 {
		t.Errorf("1 回敷いた後の応答 = %s, want undo 1", out)
	}
	afterFirst := getGround(t, nk, groundOwner, w.ID).Tiles
	out, err = setGround(nk, groundOwner, w.ID, [3]int{0, 0, groundKindRiver}, [3]int{0, 1, groundKindRiver})
	if err != nil {
		t.Fatal(err)
	}
	if res := parseGroundEditReply(t, out); res.Undo == nil || *res.Undo != 2 {
		t.Errorf("2 回敷いた後の応答 = %s, want undo 2", out)
	}
	if got := groundUndoCount(t, nk, groundOwner, w.ID); got != 2 {
		t.Errorf("getGroundTiles の undo = %d, want 2", got)
	}

	// 1 回戻すと、2 回目の前の地面になる (道を川に変えた所は道に戻り、川を敷いた所は草に戻る)
	signals := len(nk.signals)
	res := mustUndoGround(t, nk, groundOwner, w.ID, 1)
	full := getGround(t, nk, groundOwner, w.ID)
	if !reflect.DeepEqual(full.Tiles, afterFirst) || full.Rev != res.Rev {
		t.Errorf("1 回戻した地面 = %v (版 %d)\nwant %v (版 %d)", full.Tiles, full.Rev, afterFirst, res.Rev)
	}
	if len(nk.signals) != signals+1 {
		t.Fatalf("知らせ = %d 回, want 1 回", len(nk.signals)-signals)
	}
	if patch := lastGroundPatch(t, nk); patch.Rev != res.Rev || len(patch.Tiles) != res.Changed || res.Changed == 0 {
		t.Errorf("知らせ = %+v, 応答 = %+v", patch, res)
	}

	// もう 1 回戻すと、何も敷いていない地面になる
	mustUndoGround(t, nk, groundOwner, w.ID, 0)
	if got := getGround(t, nk, groundOwner, w.ID).Tiles; len(got) != 0 {
		t.Errorf("2 回戻した地面 = %v, want 空", got)
	}

	// 戻す変更がなければ、何も変えず、知らせも送らない
	signals = len(nk.signals)
	if out, err := undoGround(nk, groundOwner, w.ID); err != nil || out != `{"changed":0,"undo":0}` {
		t.Errorf("戻す変更がないとき = %s, %v", out, err)
	}
	if len(nk.signals) != signals {
		t.Errorf("変わらないのに知らせた: %d 回", len(nk.signals)-signals)
	}
}

// 四角で敷いた分も、「消す」の四角で消した分も、1 回で戻る
func TestGroundUndo_RestoresFill(t *testing.T) {
	resetGroundFillLimit(t)
	w, nk := newGroundRoom(t, 9041, 16), newGroundFake()

	if _, err := fillGround(nk, groundOwner, w.ID, [2]int{-5, -5}, [2]int{4, 4}, groundKindRiver); err != nil {
		t.Fatal(err)
	}
	mustSetGround(t, nk, w.ID, [3]int{10, 10, groundKindPath})
	before := getGround(t, nk, groundOwner, w.ID).Tiles

	// 間違えて、広く消す
	if _, err := fillGround(nk, groundOwner, w.ID, [2]int{-20, -20}, [2]int{11, 11}, groundKindNone); err != nil {
		t.Fatal(err)
	}
	if got := getGround(t, nk, groundOwner, w.ID).Tiles; len(got) != 0 {
		t.Fatalf("消した後 = %d 枚, want 0 枚", len(got))
	}
	signals := len(nk.signals)
	mustUndoGround(t, nk, groundOwner, w.ID, 2)
	if got := getGround(t, nk, groundOwner, w.ID).Tiles; !reflect.DeepEqual(got, before) {
		t.Errorf("消したのを戻した地面 = %d 枚, want 消す前の %d 枚と同じ", len(got), len(before))
	}
	if len(nk.signals) != signals+1 {
		t.Errorf("知らせ = %d 回, want 1 回", len(nk.signals)-signals)
	}

	// 続けて戻すと、1 枚の道、四角の池の順に消える
	mustUndoGround(t, nk, groundOwner, w.ID, 1)
	if got := len(getGround(t, nk, groundOwner, w.ID).Tiles); got != 100 {
		t.Errorf("道を戻した後 = %d 枚, want 100 枚", got)
	}
	mustUndoGround(t, nk, groundOwner, w.ID, 0)
	if got := len(getGround(t, nk, groundOwner, w.ID).Tiles); got != 0 {
		t.Errorf("池を戻した後 = %d 枚, want 0 枚", got)
	}
}

// 戻すのは自分の変更だけ。ほかの人が後から変えた所は、そのまま残す
func TestGroundUndo_KeepsOthersLaterChanges(t *testing.T) {
	useGroundAdmin(t)
	w, nk := newGroundRoom(t, 9042, 8), newGroundFake()

	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath}, [3]int{1, 0, groundKindPath}, [3]int{2, 0, groundKindPath})
	// 管理者が、その後に 1 枚を川に変え、1 枚を消す
	if _, err := setGround(nk, groundAdmin, w.ID, [3]int{1, 0, groundKindRiver}, [3]int{2, 0, groundKindNone}); err != nil {
		t.Fatal(err)
	}
	if got := groundUndoCount(t, nk, groundAdmin, w.ID); got != 1 {
		t.Errorf("管理者の戻せる回数 = %d, want 1 (人ごとに数える)", got)
	}

	mustUndoGround(t, nk, groundOwner, w.ID, 0)
	if got, want := groundKinds(w), (map[[2]int]uint8{{1, 0}: groundKindRiver}); !reflect.DeepEqual(got, want) {
		t.Errorf("作成者が戻した後 = %v, want %v (管理者の川は残り、管理者の消した所は戻らない)", got, want)
	}

	// 管理者が戻すと、管理者が変える前 (作成者の道) になる。作成者がもう消した所は、今も管理者が変えた後のままなので戻る
	mustUndoGround(t, nk, groundAdmin, w.ID, 0)
	if got, want := groundKinds(w), (map[[2]int]uint8{{1, 0}: groundKindPath, {2, 0}: groundKindPath}); !reflect.DeepEqual(got, want) {
		t.Errorf("管理者が戻した後 = %v, want %v", got, want)
	}
}

// ほかの人が、同じ種類に敷き直した所も、その人の変更なので戻さない (種類が同じかどうかでは決めない)
func TestGroundUndo_KeepsOthersRelaidTiles(t *testing.T) {
	useGroundAdmin(t)
	w, nk := newGroundRoom(t, 9052, 8), newGroundFake()

	if _, err := setGround(nk, groundAdmin, w.ID, [3]int{3, 3, groundKindPath}, [3]int{4, 3, groundKindPath}); err != nil {
		t.Fatal(err)
	}
	// 作成者が 1 枚を川にし、考え直して道に戻す
	mustSetGround(t, nk, w.ID, [3]int{3, 3, groundKindRiver})
	mustSetGround(t, nk, w.ID, [3]int{3, 3, groundKindPath})

	// 管理者が戻すと、自分だけが変えた 1 枚は消えるが、作成者が最後に置いた道は残る
	mustUndoGround(t, nk, groundAdmin, w.ID, 0)
	if got, want := groundKinds(w), (map[[2]int]uint8{{3, 3}: groundKindPath}); !reflect.DeepEqual(got, want) {
		t.Errorf("管理者が戻した後 = %v, want %v", got, want)
	}

	// 作成者の変更は、今までどおり 1 回ずつ戻る
	mustUndoGround(t, nk, groundOwner, w.ID, 1)
	mustUndoGround(t, nk, groundOwner, w.ID, 0)
	if got, want := groundKinds(w), (map[[2]int]uint8{{3, 3}: groundKindPath}); !reflect.DeepEqual(got, want) {
		t.Errorf("作成者が戻した後 = %v, want %v (管理者が敷いたときの道)", got, want)
	}
}

// ほかの人が「元に戻す」で変えた所も、後から変えた所として扱う。変える所がなくなった変更は、回数に数えない
func TestGroundUndo_OthersUndoAlsoCounts(t *testing.T) {
	useGroundAdmin(t)
	w, nk := newGroundRoom(t, 9053, 8), newGroundFake()

	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath})
	if _, err := setGround(nk, groundAdmin, w.ID, [3]int{0, 0, groundKindRiver}); err != nil {
		t.Fatal(err)
	}
	if got := groundUndoCount(t, nk, groundOwner, w.ID); got != 0 {
		t.Errorf("上から変えられた後の、作成者の戻せる回数 = %d, want 0", got)
	}
	mustUndoGround(t, nk, groundAdmin, w.ID, 0) // 作成者の道に戻る
	signals := len(nk.signals)
	if out, err := undoGround(nk, groundOwner, w.ID); err != nil || out != `{"changed":0,"undo":0}` {
		t.Errorf("作成者が戻す = %s, %v, want 何も変わらない", out, err)
	}
	if got, want := groundKinds(w), (map[[2]int]uint8{{0, 0}: groundKindPath}); !reflect.DeepEqual(got, want) || len(nk.signals) != signals {
		t.Errorf("地面 = %v, want %v", got, want)
	}
}

// 戻す所が 1 枚も残っていない変更は飛ばして、その前の変更を戻す (押したのに何も起きない、をなくす)
func TestGroundUndo_SkipsStepsWithNothingToRestore(t *testing.T) {
	useGroundAdmin(t)
	w, nk := newGroundRoom(t, 9043, 8), newGroundFake()

	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath})
	mustSetGround(t, nk, w.ID, [3]int{5, 5, groundKindPath})
	if _, err := setGround(nk, groundAdmin, w.ID, [3]int{5, 5, groundKindRiver}); err != nil {
		t.Fatal(err)
	}

	res := mustUndoGround(t, nk, groundOwner, w.ID, 0)
	if got, want := groundKinds(w), (map[[2]int]uint8{{5, 5}: groundKindRiver}); !reflect.DeepEqual(got, want) || res.Changed == 0 {
		t.Errorf("戻した後 = %v (changed %d), want %v", got, res.Changed, want)
	}
}

// 今と同じ地面を敷いた呼び出しは、変更として数えない
func TestGroundUndo_IgnoresNoChange(t *testing.T) {
	w, nk := newGroundRoom(t, 9044, 8), newGroundFake()

	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath})
	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath})
	mustSetGround(t, nk, w.ID, [3]int{3, 3, groundKindNone}) // 何もない所を消す
	if got := groundUndoCount(t, nk, groundOwner, w.ID); got != 1 {
		t.Errorf("戻せる回数 = %d, want 1", got)
	}

	// 一部だけが変わる呼び出しは、変わった所だけを戻す
	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath}, [3]int{1, 0, groundKindPath})
	mustUndoGround(t, nk, groundOwner, w.ID, 1)
	if got, want := groundKinds(w), (map[[2]int]uint8{{0, 0}: groundKindPath}); !reflect.DeepEqual(got, want) {
		t.Errorf("戻した後 = %v, want %v", got, want)
	}
}

// 持っておくのは、1 人につき直前の groundUndoMaxSteps 回分
func TestGroundUndo_KeepsLastSteps(t *testing.T) {
	w, nk := newGroundRoom(t, 9045, 16), newGroundFake()

	for i := range groundUndoMaxSteps + 3 {
		out, err := setGround(nk, groundOwner, w.ID, [3]int{i - 16, 0, groundKindPath})
		if err != nil {
			t.Fatal(err)
		}
		if res := parseGroundEditReply(t, out); res.Undo == nil || *res.Undo != min(i+1, groundUndoMaxSteps) {
			t.Fatalf("%d 回目の応答 = %s, want undo %d", i+1, out, min(i+1, groundUndoMaxSteps))
		}
	}
	for i := range groundUndoMaxSteps {
		mustUndoGround(t, nk, groundOwner, w.ID, groundUndoMaxSteps-1-i)
	}
	want := map[[2]int]uint8{{-16, 0}: groundKindPath, {-15, 0}: groundKindPath, {-14, 0}: groundKindPath}
	if got := groundKinds(w); !reflect.DeepEqual(got, want) {
		t.Errorf("全部戻した後 = %v, want 最初の 3 枚 %v", got, want)
	}
	if out, err := undoGround(nk, groundOwner, w.ID); err != nil || out != `{"changed":0,"undo":0}` {
		t.Errorf("もう戻せないとき = %s, %v", out, err)
	}
}

// 広い四角を続けて敷いても、持っておく枚数の合計は groundUndoMaxCells まで。古い変更から忘れる
func TestGroundUndo_LimitsRememberedCells(t *testing.T) {
	resetGroundFillLimit(t)
	w, nk := newGroundRoom(t, 9046, 32), newGroundFake() // 128 枚四方

	fills := groundUndoMaxCells/groundFillMaxCells + 2
	for i := range fills {
		// 敷いて消すのを繰り返す (1 部屋の枚数の上限に当たらないように)
		kind := groundKindPath
		if i%2 == 1 {
			kind = groundKindNone
		}
		resetGroundFillLimit(t)
		if _, err := fillGround(nk, groundOwner, w.ID, [2]int{0, 0}, [2]int{31, 31}, kind); err != nil {
			t.Fatalf("%d 回目: %v", i+1, err)
		}
	}
	if got, want := groundUndoCount(t, nk, groundOwner, w.ID), groundUndoMaxCells/groundFillMaxCells; got != want {
		t.Errorf("戻せる回数 = %d, want %d (%d 枚まで)", got, want, groundUndoMaxCells)
	}

	// 1 回で上限を超える変更はないので、直前の 1 回は必ず戻せる
	mustSetGround(t, nk, w.ID, [3]int{-1, -1, groundKindRiver})
	if got := groundUndoCount(t, nk, groundOwner, w.ID); got < 1 {
		t.Errorf("戻せる回数 = %d, want 1 以上", got)
	}
}

func TestGroundUndo_RejectsWithoutChanging(t *testing.T) {
	useGroundAdmin(t)
	w, nk := newGroundRoom(t, 9047, 8), newGroundFake()
	createWorld(defaultWorldID, 64, 64)
	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath})
	signals := len(nk.signals)

	cases := []struct {
		name    string
		uid     string
		worldID int
		code    int
	}{
		{"作成者でも管理者でもない人", "someone", w.ID, 7},
		{"最初の部屋 (管理者でも)", groundAdmin, defaultWorldID, 7},
		{"ない部屋", groundOwner, 9999, 5},
	}
	for _, c := range cases {
		_, err := undoGround(nk, c.uid, c.worldID)
		var rtErr *runtime.Error
		if !errors.As(err, &rtErr) || int(rtErr.Code) != c.code {
			t.Errorf("%s: err = %v, want code %d", c.name, err, c.code)
		}
	}
	if _, err := rpcUndoGroundTiles(treasureCtx(groundOwner), nil, nil, nk, "{"); err == nil {
		t.Error("壊れた payload を拒否するはず")
	}
	if got := groundKinds(w); len(got) != 1 || len(nk.signals) != signals {
		t.Errorf("断ったのに地面が変わった: %v, 知らせ %d 回", got, len(nk.signals)-signals)
	}
	if got := groundUndoCount(t, nk, groundOwner, w.ID); got != 1 {
		t.Errorf("断ったのに、戻せる回数が変わった: %d, want 1", got)
	}
	// 編集できない人には、戻せる回数を 0 と答える
	if got := groundUndoCount(t, nk, "someone", w.ID); got != 0 {
		t.Errorf("編集できない人の戻せる回数 = %d, want 0", got)
	}
	if got := groundUndoCount(t, nk, groundOwner, defaultWorldID); got != 0 {
		t.Errorf("最初の部屋の戻せる回数 = %d, want 0", got)
	}
}

// 戻すと 1 部屋の枚数の上限を超えるときは、全部を断り、後でまた戻せるように変更を持っておく
func TestGroundUndo_RoomLimit(t *testing.T) {
	useGroundAdmin(t)
	resetGroundFillLimit(t)
	w, nk := newGroundRoom(t, 9048, 32), newGroundFake() // 128 枚四方

	fill := func(uid string, i, kind int) { // 32×32 枚の四角の i 個目
		t.Helper()
		resetGroundFillLimit(t)
		if _, err := fillGround(nk, uid, w.ID, [2]int{-64 + 32*i, 0}, [2]int{-33 + 32*i, 31}, kind); err != nil {
			t.Fatalf("四角 %d (種類 %d): %v", i, kind, err)
		}
	}
	for i := range 3 {
		fill(groundAdmin, i, groundKindPath) // 3,072 枚
	}
	fill(groundOwner, 0, groundKindNone) // 作成者が 1,024 枚を消す
	fill(groundAdmin, 3, groundKindPath) // 空いた分に、管理者が別の所へ敷く
	mustSetGround(t, nk, w.ID, [3]int{0, -1, groundKindPath})

	// 作成者が戻すと、まず 1 枚の道が消える。次の「消す」を戻すと 4,096 枚になるので、断る
	mustUndoGround(t, nk, groundOwner, w.ID, 1)
	signals := len(nk.signals)
	_, err := undoGround(nk, groundOwner, w.ID)
	var rtErr *runtime.Error
	if !errors.As(err, &rtErr) || rtErr.Code != 8 {
		t.Fatalf("上限を超える戻し: err = %v, want code 8", err)
	}
	if got := len(groundKinds(w)); got != 3*groundFillMaxCells || len(nk.signals) != signals {
		t.Errorf("断ったのに変わった: %d 枚, 知らせ %d 回", got, len(nk.signals)-signals)
	}
	if got := groundUndoCount(t, nk, groundOwner, w.ID); got != 1 {
		t.Errorf("断った後の戻せる回数 = %d, want 1", got)
	}

	// 管理者が場所を空けると、戻せる
	fill(groundAdmin, 3, groundKindNone)
	resetGroundFillLimit(t)
	mustUndoGround(t, nk, groundOwner, w.ID, 0)
	if got := len(groundKinds(w)); got != 3*groundFillMaxCells {
		t.Errorf("戻した後 = %d 枚, want %d 枚", got, 3*groundFillMaxCells)
	}
}

// 広い変更を戻すのは、四角を敷くのと同じ重さなので、同じ回数の制限に数える。1 枚ずつの変更を戻すのは数えない
func TestGroundUndo_RateLimit(t *testing.T) {
	resetGroundFillLimit(t)
	w, nk := newGroundRoom(t, 9049, 16), newGroundFake()

	mustSetGround(t, nk, w.ID, [3]int{-30, -30, groundKindPath})
	// 敷く 3 回と、戻す 2 回で、続けて呼べる 5 回を使い切る
	for i := range 3 {
		if _, err := fillGround(nk, groundOwner, w.ID, [2]int{0, 0}, [2]int{20, 20}, 1+i%2); err != nil {
			t.Fatalf("四角 %d 回目: %v", i+1, err)
		}
	}
	for range groundFillBurst - 3 {
		mustUndoGround(t, nk, groundOwner, w.ID, groundUndoCount(t, nk, groundOwner, w.ID)-1)
	}
	before := groundKinds(w)
	signals := len(nk.signals)
	_, err := undoGround(nk, groundOwner, w.ID)
	var rtErr *runtime.Error
	if !errors.As(err, &rtErr) || rtErr.Code != 8 {
		t.Fatalf("回数を超えた戻し: err = %v, want code 8", err)
	}
	if got := groundKinds(w); !reflect.DeepEqual(got, before) || len(nk.signals) != signals {
		t.Errorf("断ったのに変わった: %d 枚, 知らせ %d 回", len(got), len(nk.signals)-signals)
	}
	if got := groundUndoCount(t, nk, groundOwner, w.ID); got != 2 {
		t.Errorf("断った後の戻せる回数 = %d, want 2 (四角 1 回と、最初の 1 枚)", got)
	}

	// 1 枚ずつの変更は、制限を使い切っていても戻せる
	mustSetGround(t, nk, w.ID, [3]int{-31, -31, groundKindRiver})
	mustUndoGround(t, nk, groundOwner, w.ID, 2)
}

// サーバーの再起動と部屋の削除で、持っていた変更を忘れる (地面そのものは保存してある)
func TestGroundUndo_ForgetsOnRestart(t *testing.T) {
	w, nk := newGroundRoom(t, 9050, 8), newGroundFake()
	ctx := context.Background()

	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath})
	mustSetGround(t, nk, w.ID, [3]int{1, 0, groundKindPath})
	mustUndoGround(t, nk, groundOwner, w.ID, 1)
	flushDirtyGround(ctx, nk)
	restartGround(w)

	if got := groundUndoCount(t, nk, groundOwner, w.ID); got != 0 {
		t.Errorf("再起動の後の戻せる回数 = %d, want 0", got)
	}
	// 戻した結果は保存してある
	if got, want := groundKinds(w), (map[[2]int]uint8{{0, 0}: groundKindPath}); !reflect.DeepEqual(got, want) {
		t.Errorf("再起動の後の地面 = %v, want %v", got, want)
	}
	if out, err := undoGround(nk, groundOwner, w.ID); err != nil || out != `{"changed":0,"undo":0}` {
		t.Errorf("再起動の後に戻す = %s, %v", out, err)
	}

	mustSetGround(t, nk, w.ID, [3]int{2, 0, groundKindPath})
	w.ground.drop()
	w.ground.mu.Lock()
	left := len(w.ground.history)
	w.ground.mu.Unlock()
	if left != 0 {
		t.Errorf("部屋を消した後も、変更を %d 人分持っている", left)
	}
}

// 敷く・消す・戻すを混ぜても、差分を順に当てた画面と、入り直して全部を取った画面が、同じ地面になる
func TestGroundUndo_PatchesMatchSnapshot(t *testing.T) {
	useGroundAdmin(t)
	w, nk := newGroundRoom(t, 9051, 4), newGroundFake() // 16 枚四方
	rng := rand.New(rand.NewSource(7))
	screen := map[[2]int][2]int{}
	rev := getGround(t, nk, groundOwner, w.ID).Rev
	editors := []string{groundOwner, groundAdmin}
	undone := 0

	for step := range 600 {
		uid := editors[rng.Intn(len(editors))]
		signals := len(nk.signals)
		if rng.Intn(3) == 0 {
			out, err := undoGround(nk, uid, w.ID)
			if err != nil {
				t.Fatalf("step %d: undoGroundTiles: %v", step, err)
			}
			if parseGroundEditReply(t, out).Changed > 0 {
				undone++
			}
		} else {
			cells := make([][3]int, 1+rng.Intn(6))
			for i := range cells {
				cells[i] = [3]int{rng.Intn(6) - 3, rng.Intn(6) - 3, rng.Intn(3)}
			}
			if _, err := setGround(nk, uid, w.ID, cells...); err != nil {
				t.Fatalf("step %d: setGroundTiles: %v", step, err)
			}
		}
		if len(nk.signals) > signals {
			patch := lastGroundPatch(t, nk)
			if patch.Rev != rev+1 {
				t.Fatalf("step %d: 版 = %d, want %d", step, patch.Rev, rev+1)
			}
			rev = patch.Rev
			for _, tile := range patch.Tiles {
				if tile[2] == 0 {
					delete(screen, [2]int{tile[0], tile[1]})
				} else {
					screen[[2]int{tile[0], tile[1]}] = [2]int{tile[2], tile[3]}
				}
			}
		}
		full := getGround(t, nk, groundOwner, w.ID)
		got := map[[2]int][2]int{}
		for _, tile := range full.Tiles {
			got[[2]int{tile[0], tile[1]}] = [2]int{tile[2], tile[3]}
		}
		if full.Rev != rev || !reflect.DeepEqual(screen, got) {
			t.Fatalf("step %d: 差分を当てた地面が、全部を取った地面と違う (版 %d と %d)\n差分: %v\n全部: %v", step, rev, full.Rev, screen, got)
		}
	}
	if undone < 50 {
		t.Errorf("戻せたのが %d 回だけ。テストが戻す操作を試せていない", undone)
	}
}
