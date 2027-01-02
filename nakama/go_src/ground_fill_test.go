package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"sync"
	"testing"

	"github.com/heroiclabs/nakama-common/runtime"
)

// fillGround は、uid の人として、from と to を角にした四角を kind にする
func fillGround(nk runtime.NakamaModule, uid string, worldID int, from, to [2]int, kind int) (string, error) {
	payload, err := json.Marshal(map[string]any{"worldId": worldID, "from": from, "to": to, "kind": kind})
	if err != nil {
		panic(err)
	}
	return rpcFillGroundTiles(treasureCtx(uid), nil, nil, nk, string(payload))
}

// resetGroundFillLimit は、四角の回数の制限を、まだ 1 回も呼んでいない状態に戻す (テストどうしで持ち越さない)
func resetGroundFillLimit(t *testing.T) {
	t.Helper()
	reset := func() {
		groundFillLimiter.mu.Lock()
		groundFillLimiter.buckets = map[string]*rpcBucket{}
		groundFillLimiter.mu.Unlock()
	}
	reset()
	t.Cleanup(reset)
}

// 向かい合う角を 2 つ渡すと、その四角の全部が敷かれ、知らせは 1 回で届く
func TestGroundFill_FillsRectangle(t *testing.T) {
	resetGroundFillLimit(t)
	w, nk := newGroundRoom(t, 9020, 4), newGroundFake() // 16 枚四方。位置は -8〜7

	// 角は、どの向きに渡してもよい
	out, err := fillGround(nk, groundOwner, w.ID, [2]int{2, 1}, [2]int{-1, -1}, groundKindRiver)
	if err != nil {
		t.Fatalf("fillGroundTiles: %v", err)
	}
	var res struct {
		Rev     int64 `json:"rev"`
		Changed int   `json:"changed"`
	}
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		t.Fatal(err)
	}
	cells := map[[2]int]bool{}
	for x := -1; x <= 2; x++ {
		for z := -1; z <= 1; z++ {
			cells[[2]int{x, z}] = true
		}
	}
	want := make([][4]int, 0, len(cells))
	for _, tile := range layLaidTiles("river", cells) {
		want = append(want, [4]int{tile.X, tile.Z, tile.Model, tile.Rot})
	}
	if got := getGround(t, nk, groundOwner, w.ID); !reflect.DeepEqual(got.Tiles, want) || got.Rev != res.Rev {
		t.Errorf("地面 = %v (版 %d)\nwant %v (版 %d)", got.Tiles, got.Rev, want, res.Rev)
	}
	if len(nk.signals) != 1 {
		t.Fatalf("知らせ = %d 回, want 1 回", len(nk.signals))
	}
	if patch := lastGroundPatch(t, nk); !reflect.DeepEqual(patch.Tiles, want) || res.Changed != len(want) {
		t.Errorf("知らせ = %v, changed = %d\nwant %v", patch.Tiles, res.Changed, want)
	}

	// 同じ四角をもう一度敷いても、何も変わらず、知らせも送らない
	if out, err := fillGround(nk, groundOwner, w.ID, [2]int{-1, -1}, [2]int{2, 1}, groundKindRiver); err != nil || out != `{"changed":0,"undo":1}` {
		t.Errorf("同じ四角 = %s, %v, want changed 0", out, err)
	}
	if len(nk.signals) != 1 {
		t.Errorf("変わらないのに知らせた: %d 回", len(nk.signals))
	}

	// 「消す」の四角は、かかっている所だけを消す。1 枚だけの四角も使える
	if _, err := fillGround(nk, groundOwner, w.ID, [2]int{1, -8}, [2]int{7, 7}, groundKindNone); err != nil {
		t.Fatalf("消す: %v", err)
	}
	if _, err := fillGround(nk, groundOwner, w.ID, [2]int{5, 5}, [2]int{5, 5}, groundKindPath); err != nil {
		t.Fatalf("1 枚: %v", err)
	}
	left := map[[2]int]bool{}
	for _, tile := range getGround(t, nk, groundOwner, w.ID).Tiles {
		left[[2]int{tile[0], tile[1]}] = true
	}
	wantLeft := map[[2]int]bool{{-1, -1}: true, {0, -1}: true, {-1, 0}: true, {0, 0}: true, {-1, 1}: true, {0, 1}: true, {5, 5}: true}
	if !reflect.DeepEqual(left, wantLeft) {
		t.Errorf("消した後 = %v, want %v", left, wantLeft)
	}
}

func TestGroundFill_RejectsWithoutChanging(t *testing.T) {
	resetGroundFillLimit(t)
	w, nk := newGroundRoom(t, 9021, 16), newGroundFake() // 64 枚四方。位置は -32〜31
	createWorld(defaultWorldID, 64, 64)
	adminUIDs["admin-uid"] = true
	t.Cleanup(func() { delete(adminUIDs, "admin-uid") })

	cases := []struct {
		name     string
		uid      string
		worldID  int
		from, to [2]int
		kind     int
		code     int
	}{
		{"作成者でも管理者でもない人", "someone", w.ID, [2]int{0, 0}, [2]int{1, 1}, groundKindPath, 7},
		{"最初の部屋 (管理者でも)", "admin-uid", defaultWorldID, [2]int{0, 0}, [2]int{1, 1}, groundKindPath, 7},
		{"ない部屋", groundOwner, 9999, [2]int{0, 0}, [2]int{1, 1}, groundKindPath, 5},
		{"角が部屋の外 (x)", groundOwner, w.ID, [2]int{0, 0}, [2]int{32, 0}, groundKindPath, 3},
		{"角が部屋の外 (z)", groundOwner, w.ID, [2]int{0, -33}, [2]int{1, 1}, groundKindPath, 3},
		{"とても遠い角", groundOwner, w.ID, [2]int{0, 0}, [2]int{1 << 40, 1 << 40}, groundKindPath, 3},
		{"広すぎる (33×32 枚)", groundOwner, w.ID, [2]int{-16, -16}, [2]int{16, 15}, groundKindPath, 3},
		{"広すぎる「消す」", groundOwner, w.ID, [2]int{-32, -32}, [2]int{31, 31}, groundKindNone, 3},
		{"知らない種類", groundOwner, w.ID, [2]int{0, 0}, [2]int{1, 1}, 3, 3},
		{"負の種類", groundOwner, w.ID, [2]int{0, 0}, [2]int{1, 1}, -1, 3},
	}
	for _, c := range cases {
		_, err := fillGround(nk, c.uid, c.worldID, c.from, c.to, c.kind)
		var rtErr *runtime.Error
		if !errors.As(err, &rtErr) || int(rtErr.Code) != c.code {
			t.Errorf("%s: err = %v, want code %d", c.name, err, c.code)
		}
	}
	// 角は、ちょうど 2 つの整数。足りない所を 0 と読まない
	for _, body := range []string{
		`"from":[0],"to":[1,1],"kind":1`, `"from":[0,0],"to":[1,1,1],"kind":1`, `"to":[1,1],"kind":1`, `"from":[0,0],"kind":1`,
		`"from":null,"to":[1,1],"kind":1`, `"from":[0,0],"to":[1,1]`, `"from":[0.5,0],"to":[1,1],"kind":1`, `"from":[0,0],"to":[1,1],"kind":null`,
		`"from":[null,null],"to":[1,1],"kind":1`, `"from":[0,0],"to":[1,null],"kind":1`, // null を 0 と読まない
	} {
		_, err := rpcFillGroundTiles(treasureCtx(groundOwner), nil, nil, nk, fmt.Sprintf(`{"worldId":%d,%s}`, w.ID, body))
		var rtErr *runtime.Error
		if !errors.As(err, &rtErr) || rtErr.Code != 3 {
			t.Errorf("%s: err = %v, want code 3", body, err)
		}
	}
	if _, err := rpcFillGroundTiles(treasureCtx(groundOwner), nil, nil, nk, "{"); err == nil {
		t.Error("壊れた payload を拒否するはず")
	}
	if got := getGround(t, nk, groundOwner, w.ID); len(got.Tiles) != 0 || len(nk.signals) != 0 {
		t.Errorf("断ったのに地面が変わった: %d 枚, 知らせ %d 回", len(got.Tiles), len(nk.signals))
	}

	// 上限ちょうどの 32×32 枚は敷ける。管理者は、ほかの人の部屋も編集できる
	if _, err := fillGround(nk, "admin-uid", w.ID, [2]int{-32, -32}, [2]int{-1, -1}, groundKindPath); err != nil {
		t.Errorf("32×32 枚を敷けない: %v", err)
	}
	if got := len(getGround(t, nk, groundOwner, w.ID).Tiles); got != groundFillMaxCells {
		t.Errorf("敷いた枚数 = %d, want %d", got, groundFillMaxCells)
	}
}

// 1 部屋に敷ける枚数を超える四角は、途中まで敷かずに、全部を断る
func TestGroundFill_RoomLimit(t *testing.T) {
	resetGroundFillLimit(t)
	w, nk := newGroundRoom(t, 9022, 16), newGroundFake()
	for i := range 3 { // 32×32 枚を 3 つで 3,072 枚
		if _, err := fillGround(nk, groundOwner, w.ID, [2]int{-32 + 32*(i%2), -32 + 32*(i/2)}, [2]int{-1 + 32*(i%2), -1 + 32*(i/2)}, groundKindPath); err != nil {
			t.Fatalf("%d つ目: %v", i+1, err)
		}
	}
	signals := len(nk.signals)
	_, err := fillGround(nk, groundOwner, w.ID, [2]int{0, 0}, [2]int{31, 31}, groundKindRiver) // あと 928 枚しか敷けない
	var rtErr *runtime.Error
	if !errors.As(err, &rtErr) || rtErr.Code != 8 {
		t.Errorf("上限を超える四角: err = %v, want code 8", err)
	}
	if got := len(getGround(t, nk, groundOwner, w.ID).Tiles); got != 3*groundFillMaxCells || len(nk.signals) != signals {
		t.Errorf("断ったのに変わった: %d 枚, 知らせ %d 回", got, len(nk.signals)-signals)
	}
	// 敷いてある所を別の種類に変える四角は、枚数が増えないのでできる
	if _, err := fillGround(nk, groundOwner, w.ID, [2]int{-32, -32}, [2]int{-1, -1}, groundKindRiver); err != nil {
		t.Errorf("上限に近い部屋で、道を川に変えられない: %v", err)
	}
}

// 四角は 1 回で多くのタイルを変え、その知らせが部屋の全員に届く。続けて呼べる回数を、ほかの RPC より少なくする
func TestGroundFill_RateLimit(t *testing.T) {
	resetGroundFillLimit(t)
	w, nk := newGroundRoom(t, 9023, 4), newGroundFake()
	allowed := 0
	for i := range groundFillBurst + 5 {
		_, err := fillGround(nk, groundOwner, w.ID, [2]int{-8, -8}, [2]int{7, 7}, 1+i%2) // 道と川を交互に
		if err == nil {
			allowed++
			continue
		}
		var rtErr *runtime.Error
		if !errors.As(err, &rtErr) || rtErr.Code != 8 {
			t.Fatalf("%d 回目: err = %v, want code 8", i+1, err)
		}
	}
	if allowed != groundFillBurst {
		t.Errorf("続けて通った回数 = %d, want %d", allowed, groundFillBurst)
	}
	if len(nk.signals) != groundFillBurst {
		t.Errorf("知らせ = %d 回, want %d 回 (断った分は送らない)", len(nk.signals), groundFillBurst)
	}
	// 制限は人ごと。決まりに外れた呼び出しは、回数に数えない
	adminUIDs["admin-uid"] = true
	t.Cleanup(func() { delete(adminUIDs, "admin-uid") })
	for range groundFillBurst + 5 {
		if _, err := fillGround(nk, "admin-uid", w.ID, [2]int{0, 0}, [2]int{99, 0}, groundKindPath); err == nil {
			t.Fatal("部屋の外の角が通った")
		}
	}
	if _, err := fillGround(nk, "admin-uid", w.ID, [2]int{0, 0}, [2]int{1, 1}, groundKindNone); err != nil {
		t.Errorf("ほかの人の四角が、制限に巻き込まれた: %v", err)
	}
	// 1 枚ずつ敷く RPC は、この制限にかからない
	if _, err := setGround(nk, groundOwner, w.ID, [3]int{0, 0, groundKindNone}); err != nil {
		t.Errorf("setGroundTiles: %v", err)
	}
}

// 同時に変えても、知らせは版の順に部屋へ届く (順が入れ替わると、部屋の全員が地面を取り直すことになる)
func TestGroundEdit_SignalsInRevOrder(t *testing.T) {
	w, nk := newGroundRoom(t, 9024, 8), newGroundFake()
	var wg sync.WaitGroup
	for worker := range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range 300 {
				// 大きさの違う変更を混ぜる (大きい知らせは、作るのに時間がかかる)
				cells := [][3]int{{worker, 0, 1 + i%2}}
				if i%3 == 0 {
					for z := 1; z < 16; z++ {
						cells = append(cells, [3]int{worker, z, 1 + i%2})
					}
				}
				if _, err := setGround(nk, groundOwner, w.ID, cells...); err != nil {
					t.Errorf("setGroundTiles: %v", err)
				}
			}
		}()
	}
	wg.Wait()
	var last int64
	for i, data := range nk.signals {
		var sig struct {
			Payload groundPatch `json:"payload"`
		}
		if err := json.Unmarshal([]byte(data), &sig); err != nil {
			t.Fatal(err)
		}
		if i > 0 && sig.Payload.Rev != last+1 {
			t.Fatalf("%d 番目の知らせの版 = %d, 前は %d。版の順に届くはず", i+1, sig.Payload.Rev, last)
		}
		last = sig.Payload.Rev
	}
}
