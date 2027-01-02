package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

// groundFakeNakama は、保存先と、部屋への知らせの受け口
type groundFakeNakama struct {
	runtime.NakamaModule
	mu        sync.Mutex
	objects   map[string]string // キー → 値 (world_data の中だけ)
	reads     int               // StorageRead を呼んだ回数
	writes    []string          // 書いたキー (呼んだ順)
	deletes   []string          // 消したキー
	signals   []string
	readErr   error
	writeErr  error
	signalErr error
	guests    map[string]bool // Google と連携していない人 (ここにない人は、連携済みとして返す)
	// beforeWrite は、StorageWrite の初めに呼ぶ (書き込みを途中で止めて、重なりを確かめるため)
	beforeWrite func()
}

func newGroundFake() *groundFakeNakama { return &groundFakeNakama{objects: map[string]string{}} }

// AccountGetId は、guests にない人を、Google 連携済みのアカウントとして返す
func (f *groundFakeNakama) AccountGetId(_ context.Context, uid string) (*api.Account, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.guests[uid] {
		return &api.Account{User: &api.User{Id: uid}}, nil
	}
	return &api.Account{User: &api.User{Id: uid, GoogleId: "google-" + uid}}, nil
}

func (f *groundFakeNakama) StorageRead(_ context.Context, reads []*runtime.StorageRead) ([]*api.StorageObject, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	if f.readErr != nil {
		return nil, f.readErr
	}
	var out []*api.StorageObject
	for _, r := range reads {
		if value, ok := f.objects[r.Key]; ok && r.Collection == groundCollection && r.UserID == systemUserID {
			out = append(out, &api.StorageObject{Key: r.Key, Value: value})
		}
	}
	return out, nil
}

func (f *groundFakeNakama) StorageWrite(_ context.Context, writes []*runtime.StorageWrite) ([]*api.StorageObjectAck, error) {
	if f.beforeWrite != nil {
		f.beforeWrite()
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.writeErr != nil {
		return nil, f.writeErr
	}
	for _, w := range writes {
		f.objects[w.Key] = w.Value
		f.writes = append(f.writes, w.Key)
	}
	return nil, nil
}

func (f *groundFakeNakama) StorageDelete(_ context.Context, deletes []*runtime.StorageDelete) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.writeErr != nil {
		return f.writeErr
	}
	for _, d := range deletes {
		delete(f.objects, d.Key)
		f.deletes = append(f.deletes, d.Key)
	}
	return nil
}

func (f *groundFakeNakama) MatchSignal(_ context.Context, _ string, data string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.signals = append(f.signals, data)
	return "", f.signalErr
}

// tileKeys は、保存してある地面の区画のキー
func (f *groundFakeNakama) tileKeys() []string {
	var keys []string
	for key := range f.objects {
		if strings.Contains(key, "_tiles_") {
			keys = append(keys, key)
		}
	}
	slices.Sort(keys)
	return keys
}

type groundNopLogger struct{ runtime.Logger }

func (groundNopLogger) Info(string, ...interface{}) {}
func (groundNopLogger) Warn(string, ...interface{}) {}

const groundOwner = "owner-uid"

// newGroundRoom は、owner が作った、一辺が chunks チャンクの部屋を用意する
func newGroundRoom(t *testing.T, id, chunks int) *World {
	t.Helper()
	w := createWorld(id, chunks, chunks)
	w.OwnerUID = groundOwner
	worldMatchMu.Lock()
	worldMatchIDs[id] = fmt.Sprintf("match-%d", id)
	worldMatchMu.Unlock()
	t.Cleanup(func() {
		worldsMu.Lock()
		delete(worlds, id)
		worldsMu.Unlock()
		worldMatchMu.Lock()
		delete(worldMatchIDs, id)
		worldMatchMu.Unlock()
	})
	return w
}

// restartGround は、サーバーの再起動のように、メモリの地面を捨てる
func restartGround(w *World) { w.ground = roomGround{} }

func setGround(nk runtime.NakamaModule, uid string, worldID int, cells ...[3]int) (string, error) {
	payload, err := json.Marshal(map[string]any{"worldId": worldID, "cells": cells})
	if err != nil {
		panic(err)
	}
	return rpcSetGroundTiles(treasureCtx(uid), nil, nil, nk, string(payload))
}

func mustSetGround(t *testing.T, nk runtime.NakamaModule, worldID int, cells ...[3]int) {
	t.Helper()
	if _, err := setGround(nk, groundOwner, worldID, cells...); err != nil {
		t.Fatalf("setGroundTiles(%v): %v", cells, err)
	}
}

type groundTilesResponse struct {
	Tiles   [][4]int `json:"tiles"`
	Rev     int64    `json:"rev"`
	CanEdit bool     `json:"canEdit"`
}

func getGround(t *testing.T, nk runtime.NakamaModule, uid string, worldID int) groundTilesResponse {
	t.Helper()
	out, err := rpcGetGroundTiles(treasureCtx(uid), nil, nil, nk, fmt.Sprintf(`{"worldId":%d}`, worldID))
	if err != nil {
		t.Fatalf("getGroundTiles(%d): %v", worldID, err)
	}
	var res groundTilesResponse
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		t.Fatal(err)
	}
	return res
}

// lastGroundPatch は、最後に部屋へ送った知らせの中身
func lastGroundPatch(t *testing.T, f *groundFakeNakama) groundPatch {
	t.Helper()
	if len(f.signals) == 0 {
		t.Fatal("部屋への知らせがない")
	}
	var sig struct {
		Type    string      `json:"type"`
		Payload groundPatch `json:"payload"`
	}
	if err := json.Unmarshal([]byte(f.signals[len(f.signals)-1]), &sig); err != nil {
		t.Fatal(err)
	}
	if sig.Type != "groundPatch" {
		t.Fatalf("知らせの種類 = %q, want groundPatch", sig.Type)
	}
	return sig.Payload
}

func groundModel(name string) int { return slices.Index(groundTileModels, name) }

func TestGroundEdit_PatchIncludesNeighbors(t *testing.T) {
	w, nk := newGroundRoom(t, 9001, 8), newGroundFake()

	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath})
	first := lastGroundPatch(t, nk)
	if want := [][4]int{{0, 0, groundModel("tile_pathTile"), 0}}; !reflect.DeepEqual(first.Tiles, want) {
		t.Errorf("1 枚目の知らせ = %v, want %v (まわりに何もない道)", first.Tiles, want)
	}

	// 西 (x が増えるほう) の隣に足すと、2 枚とも「端」になり、互いのほうを向く
	mustSetGround(t, nk, w.ID, [3]int{1, 0, groundKindPath})
	second := lastGroundPatch(t, nk)
	if second.WorldID != w.ID {
		t.Errorf("知らせの部屋 = %d, want %d", second.WorldID, w.ID)
	}
	if second.Rev != first.Rev+1 {
		t.Errorf("版 = %d, want %d (1 つ進む)", second.Rev, first.Rev+1)
	}
	end := groundModel("tile_pathEnd")
	if len(second.Tiles) != 2 || second.Tiles[0][2] != end || second.Tiles[1][2] != end || second.Tiles[0][3] == second.Tiles[1][3] {
		t.Errorf("2 枚目の知らせ = %v, want 端のタイル 2 枚が逆向き", second.Tiles)
	}

	// 川は道とつながらない。隣の道は形が変わらないので、知らせに入らない
	mustSetGround(t, nk, w.ID, [3]int{0, 1, groundKindRiver})
	third := lastGroundPatch(t, nk)
	if want := [][4]int{{0, 1, groundModel("tile_riverTile"), 0}}; !reflect.DeepEqual(third.Tiles, want) {
		t.Errorf("川の知らせ = %v, want %v", third.Tiles, want)
	}

	// 消すと、番号 0 (何も敷いていない) で知らせ、残った道は「まわりに何もない道」に戻る
	mustSetGround(t, nk, w.ID, [3]int{1, 0, groundKindNone})
	fourth := lastGroundPatch(t, nk)
	if want := [][4]int{{0, 0, groundModel("tile_pathTile"), 0}, {1, 0, 0, 0}}; !reflect.DeepEqual(fourth.Tiles, want) {
		t.Errorf("消した知らせ = %v, want %v", fourth.Tiles, want)
	}
}

func TestGroundEdit_NoChangeNoPatch(t *testing.T) {
	w, nk := newGroundRoom(t, 9002, 8), newGroundFake()
	mustSetGround(t, nk, w.ID, [3]int{2, 2, groundKindPath})
	rev, signals := getGround(t, nk, groundOwner, w.ID).Rev, len(nk.signals)

	for _, cell := range [][3]int{{2, 2, groundKindPath}, {5, 5, groundKindNone}} {
		out, err := setGround(nk, groundOwner, w.ID, cell)
		if err != nil || out != `{"changed":0,"undo":1}` {
			t.Errorf("setGroundTiles(%v) = %s, %v, want changed 0", cell, out, err)
		}
	}
	if got := getGround(t, nk, groundOwner, w.ID).Rev; got != rev || len(nk.signals) != signals {
		t.Errorf("版 = %d (前は %d), 知らせ = %d 回 (前は %d 回): 変わらないはず", got, rev, len(nk.signals), signals)
	}
}

func TestGroundEdit_RejectsWithoutChanging(t *testing.T) {
	w, nk := newGroundRoom(t, 9003, 2), newGroundFake() // 2 チャンク = 8 枚四方。位置は -4〜3
	createWorld(defaultWorldID, 64, 64)
	adminUIDs["admin-uid"] = true
	t.Cleanup(func() { delete(adminUIDs, "admin-uid") })

	tooMany := make([][3]int, groundEditMaxCells+1)
	for i := range tooMany {
		tooMany[i] = [3]int{i%8 - 4, i/8%8 - 4, groundKindPath}
	}
	cases := []struct {
		name    string
		uid     string
		worldID int
		cells   [][3]int
		code    int
	}{
		{"作成者でも管理者でもない人", "someone", w.ID, [][3]int{{0, 0, groundKindPath}}, 7},
		{"最初の部屋 (管理者でも)", "admin-uid", defaultWorldID, [][3]int{{0, 0, groundKindPath}}, 7},
		{"ない部屋", groundOwner, 9999, [][3]int{{0, 0, groundKindPath}}, 5},
		{"空の一覧", groundOwner, w.ID, [][3]int{}, 3},
		{"129 枚", groundOwner, w.ID, tooMany, 3},
		{"部屋の外 (x)", groundOwner, w.ID, [][3]int{{4, 0, groundKindPath}}, 3},
		{"部屋の外 (z)", groundOwner, w.ID, [][3]int{{0, -5, groundKindPath}}, 3},
		{"知らない種類", groundOwner, w.ID, [][3]int{{0, 0, 3}}, 3},
		{"負の種類", groundOwner, w.ID, [][3]int{{0, 0, -1}}, 3},
		{"良い物と悪い物が混ざる", groundOwner, w.ID, [][3]int{{0, 0, groundKindPath}, {9, 9, groundKindPath}}, 3},
	}
	for _, c := range cases {
		_, err := setGround(nk, c.uid, c.worldID, c.cells...)
		var rtErr *runtime.Error
		if !errors.As(err, &rtErr) || int(rtErr.Code) != c.code {
			t.Errorf("%s: err = %v, want code %d", c.name, err, c.code)
		}
	}
	if _, err := rpcSetGroundTiles(treasureCtx(groundOwner), nil, nil, nk, "{"); err == nil {
		t.Error("壊れた payload を拒否するはず")
	}
	// 要素の数が 3 つでないものは、足りない所を 0 (消す) と読まずに断る
	for _, cells := range []string{`[[1]]`, `[[0,0]]`, `[[0,0,1,2]]`, `[[]]`, `[null]`, `[[0,0,1],[1]]`, `[[null,null,null]]`, `[[0,0,null]]`, `[[null,0,1]]`} {
		_, err := rpcSetGroundTiles(treasureCtx(groundOwner), nil, nil, nk, fmt.Sprintf(`{"worldId":%d,"cells":%s}`, w.ID, cells))
		var rtErr *runtime.Error
		if !errors.As(err, &rtErr) || rtErr.Code != 3 {
			t.Errorf("cells %s: err = %v, want code 3", cells, err)
		}
	}
	if got := getGround(t, nk, groundOwner, w.ID); len(got.Tiles) != 0 || len(nk.signals) != 0 {
		t.Errorf("断ったのに地面が変わった: %v, 知らせ %d 回", got.Tiles, len(nk.signals))
	}

	// 端の位置は敷ける。管理者は、ほかの人の部屋も編集できる
	if _, err := setGround(nk, "admin-uid", w.ID, [3]int{-4, -4, groundKindPath}, [3]int{3, 3, groundKindRiver}); err != nil {
		t.Errorf("管理者が部屋の端に敷けない: %v", err)
	}
}

func TestGroundEdit_CanEdit(t *testing.T) {
	w, nk := newGroundRoom(t, 9004, 8), newGroundFake()
	createWorld(defaultWorldID, 64, 64)
	adminUIDs["admin-uid"] = true
	t.Cleanup(func() { delete(adminUIDs, "admin-uid") })

	for _, c := range []struct {
		uid     string
		worldID int
		want    bool
	}{
		{groundOwner, w.ID, true}, {"admin-uid", w.ID, true}, {"someone", w.ID, false},
		{groundOwner, defaultWorldID, false}, {"admin-uid", defaultWorldID, false}, {groundOwner, 9999, false},
	} {
		if got := getGround(t, nk, c.uid, c.worldID).CanEdit; got != c.want {
			t.Errorf("canEdit(uid=%s, 部屋 %d) = %v, want %v", c.uid, c.worldID, got, c.want)
		}
	}
	if rev := getGround(t, nk, groundOwner, defaultWorldID).Rev; rev != 0 {
		t.Errorf("最初の部屋の版 = %d, want 0 (変わらない)", rev)
	}
}

// 差分を順に当てた画面と、入り直して全部を取った画面が、同じ地面になる。
// 全部を取った結果は、道と川を別々に layGroundTiles で敷いた物と同じ
func TestGroundEdit_PatchesMatchSnapshot(t *testing.T) {
	w, nk := newGroundRoom(t, 9005, 4), newGroundFake() // 16 枚四方
	rng := rand.New(rand.NewSource(1))
	screen := map[[2]int][2]int{} // 画面が持つ、位置 → (番号, 向き)
	rev := getGround(t, nk, groundOwner, w.ID).Rev

	for step := range 400 {
		cells := make([][3]int, 1+rng.Intn(6))
		for i := range cells {
			// まん中の 6 枚四方に集めて、つながりを多く作る
			cells[i] = [3]int{rng.Intn(6) - 3, rng.Intn(6) - 3, rng.Intn(3)}
		}
		signals := len(nk.signals)
		mustSetGround(t, nk, w.ID, cells...)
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
		if full.Rev != rev {
			t.Fatalf("step %d: 全部を取ったときの版 = %d, want %d", step, full.Rev, rev)
		}
		got := map[[2]int][2]int{}
		kinds := map[string]map[[2]int]bool{"path": {}, "river": {}}
		for _, tile := range full.Tiles {
			got[[2]int{tile[0], tile[1]}] = [2]int{tile[2], tile[3]}
			kind := "path"
			if strings.HasPrefix(groundTileModels[tile[2]], "tile_river") {
				kind = "river"
			}
			kinds[kind][[2]int{tile[0], tile[1]}] = true
		}
		if !reflect.DeepEqual(screen, got) {
			t.Fatalf("step %d: 差分を当てた地面が、全部を取った地面と違う\n差分: %v\n全部: %v", step, screen, got)
		}
		want := slices.Concat(layLaidTiles("path", kinds["path"]), layLaidTiles("river", kinds["river"]))
		sortGroundTiles(want)
		for i, tile := range want {
			if full.Tiles[i] != [4]int{tile.X, tile.Z, tile.Model, tile.Rot} {
				t.Fatalf("step %d: %d 枚目 = %v, want %+v (layLaidTiles と同じ形)", step, i, full.Tiles[i], tile)
			}
		}
	}
}

func TestGroundEdit_RoomLimit(t *testing.T) {
	w, nk := newGroundRoom(t, 9006, 32), newGroundFake() // 128 枚四方
	laid := 0
	for laid < groundRoomMaxTiles {
		batch := make([][3]int, 0, groundEditMaxCells)
		for len(batch) < groundEditMaxCells && laid < groundRoomMaxTiles {
			batch = append(batch, [3]int{laid%100 - 50, laid/100 - 50, groundKindPath})
			laid++
		}
		mustSetGround(t, nk, w.ID, batch...)
	}
	if got := len(getGround(t, nk, groundOwner, w.ID).Tiles); got != groundRoomMaxTiles {
		t.Fatalf("敷いた枚数 = %d, want %d", got, groundRoomMaxTiles)
	}

	_, err := setGround(nk, groundOwner, w.ID, [3]int{60, 60, groundKindPath})
	var rtErr *runtime.Error
	if !errors.As(err, &rtErr) || rtErr.Code != 8 {
		t.Errorf("4,001 枚目: err = %v, want code 8", err)
	}
	// 種類を変えるだけ、消して別の所に敷く、は枚数が増えないのでできる
	if _, err := setGround(nk, groundOwner, w.ID, [3]int{-50, -50, groundKindRiver}); err != nil {
		t.Errorf("上限の部屋で、道を川に変えられない: %v", err)
	}
	if _, err := setGround(nk, groundOwner, w.ID, [3]int{-49, -50, groundKindNone}, [3]int{60, 60, groundKindPath}); err != nil {
		t.Errorf("上限の部屋で、1 枚消して 1 枚敷けない: %v", err)
	}
	if got := len(getGround(t, nk, groundOwner, w.ID).Tiles); got != groundRoomMaxTiles {
		t.Errorf("敷いた枚数 = %d, want %d", got, groundRoomMaxTiles)
	}
}

func TestGroundStore_RegionsAndKeys(t *testing.T) {
	for _, c := range []struct{ chunks, want int }{{2, 1}, {8, 1}, {9, 4}, {16, 4}, {64, 64}} {
		w := &World{ID: 7, ChunkCountX: c.chunks, ChunkCountZ: c.chunks}
		if got := len(groundRegionKeys(w)); got != c.want {
			t.Errorf("%d チャンク四方の部屋の区画 = %d 件, want %d", c.chunks, got, c.want)
		}
	}
	big := &World{ID: 7, ChunkCountX: 64, ChunkCountZ: 64} // 256 枚四方。位置は -128〜127
	for _, c := range []struct {
		cell [2]int
		want [2]int
	}{{[2]int{-128, -128}, [2]int{0, 0}}, {[2]int{-97, -1}, [2]int{0, 3}}, {[2]int{-96, 0}, [2]int{1, 4}}, {[2]int{127, 127}, [2]int{7, 7}}} {
		if got := groundRegionOf(big, c.cell); got != c.want {
			t.Errorf("タイル %v の区画 = %v, want %v", c.cell, got, c.want)
		}
	}
	if got := groundRegionKey(7, 1, 4); got != "w7_tiles_1_4" {
		t.Errorf("キー = %q", got)
	}
	// 正方形でない部屋は、x と z を別々に数える
	wide := &World{ID: 7, ChunkCountX: 16, ChunkCountZ: 2}
	if countX, countZ := groundRegionCount(wide); countX != 2 || countZ != 1 {
		t.Errorf("16×2 チャンクの部屋の区画 = %d×%d, want 2×1", countX, countZ)
	}
	if !isGroundCellInRoom(wide, [2]int{31, 3}) || isGroundCellInRoom(wide, [2]int{31, 4}) || isGroundCellInRoom(wide, [2]int{32, 0}) {
		t.Error("16×2 チャンクの部屋の端の判定が違う")
	}
}

func TestGroundStore_WritesOnlyDirtyRegions(t *testing.T) {
	w, nk := newGroundRoom(t, 9007, 16), newGroundFake() // 64 枚四方。区画は 2×2 で、境目は 0
	ctx := context.Background()

	// 境目をまたぐ道 (x が -1 と 0)
	mustSetGround(t, nk, w.ID, [3]int{-2, 5, groundKindPath}, [3]int{-1, 5, groundKindPath}, [3]int{0, 5, groundKindPath})
	if len(nk.writes) != 0 {
		t.Fatalf("敷いただけで保存した: %v (保存は、まとめて行う)", nk.writes)
	}
	flushDirtyGround(ctx, nk)
	slices.Sort(nk.writes)
	if want := []string{"w9007_tiles_0_1", "w9007_tiles_1_1"}; !reflect.DeepEqual(nk.writes, want) {
		t.Fatalf("書いたキー = %v, want %v", nk.writes, want)
	}
	if got, want := nk.objects["w9007_tiles_0_1"], `{"v":1,"cells":[[-2,5,1],[-1,5,1]]}`; got != want {
		t.Errorf("区画の値 = %s, want %s", got, want)
	}

	// 変更がなければ書かない
	nk.writes = nil
	flushDirtyGround(ctx, nk)
	if len(nk.writes) != 0 {
		t.Errorf("変更がないのに書いた: %v", nk.writes)
	}

	// 1 枚敷くと、その区画の 1 件だけを書く
	mustSetGround(t, nk, w.ID, [3]int{10, -20, groundKindRiver})
	flushDirtyGround(ctx, nk)
	if want := []string{"w9007_tiles_1_0"}; !reflect.DeepEqual(nk.writes, want) {
		t.Errorf("書いたキー = %v, want %v", nk.writes, want)
	}

	// 再起動の後も、境目をまたぐ道がつながっている
	before := getGround(t, nk, groundOwner, w.ID)
	restartGround(w)
	reads := nk.reads
	after := getGround(t, nk, groundOwner, w.ID)
	if !reflect.DeepEqual(after.Tiles, before.Tiles) || len(after.Tiles) != 4 {
		t.Errorf("再起動の後の地面 = %v, want %v", after.Tiles, before.Tiles)
	}
	if straight := groundModel("tile_pathStraight"); after.Tiles[2][2] != straight {
		t.Errorf("境目の手前の道 (-1, 5) = %v, want まっすぐ (%d 番)", after.Tiles[2], straight)
	}
	getGround(t, nk, groundOwner, w.ID)
	if nk.reads != reads+1 {
		t.Errorf("読み込みは %d 回, want 1 回 (全部の区画をまとめて読み、2 度目からはメモリを使う)", nk.reads-reads)
	}

	// 区画のタイルを全部消すと、その記録が消える
	nk.writes = nil
	mustSetGround(t, nk, w.ID, [3]int{10, -20, groundKindNone})
	flushDirtyGround(ctx, nk)
	if want := []string{"w9007_tiles_1_0"}; !reflect.DeepEqual(nk.deletes, want) || len(nk.writes) != 0 {
		t.Errorf("消したキー = %v, 書いたキー = %v, want 消したキー %v だけ", nk.deletes, nk.writes, want)
	}
	if want := []string{"w9007_tiles_0_1", "w9007_tiles_1_1"}; !reflect.DeepEqual(nk.tileKeys(), want) {
		t.Errorf("残った記録 = %v, want %v", nk.tileKeys(), want)
	}
}

func TestGroundStore_RetriesFailedWrite(t *testing.T) {
	w, nk := newGroundRoom(t, 9008, 8), newGroundFake()
	ctx := context.Background()
	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath})

	nk.writeErr = errors.New("db down")
	flushDirtyGround(ctx, nk)
	if len(nk.tileKeys()) != 0 {
		t.Fatal("失敗したのに記録がある")
	}
	nk.writeErr = nil
	flushDirtyGround(ctx, nk)
	if want := []string{"w9008_tiles_0_0"}; !reflect.DeepEqual(nk.tileKeys(), want) {
		t.Errorf("やり直した後の記録 = %v, want %v", nk.tileKeys(), want)
	}
}

// 読めなかった地面を「何もない」として扱うと、次の保存で、敷いてあった地面を消してしまう
func TestGroundStore_ReadErrorIsNotEmptyGround(t *testing.T) {
	w, nk := newGroundRoom(t, 9009, 8), newGroundFake()
	ctx := context.Background()
	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath}, [3]int{1, 0, groundKindPath})
	flushDirtyGround(ctx, nk)
	restartGround(w)

	nk.readErr = errors.New("db down")
	if _, err := rpcGetGroundTiles(treasureCtx(groundOwner), nil, nil, nk, `{"worldId":9009}`); err == nil {
		t.Error("読めないときは、getGroundTiles がエラーを返すはず (空の地面を返さない)")
	}
	if _, err := setGround(nk, groundOwner, w.ID, [3]int{5, 5, groundKindPath}); err == nil {
		t.Error("読めないときは、setGroundTiles がエラーを返すはず")
	}
	flushDirtyGround(ctx, nk)

	nk.readErr = nil
	if got := getGround(t, nk, groundOwner, w.ID); len(got.Tiles) != 2 {
		t.Errorf("読めるようになった後の地面 = %v, want 前に敷いた 2 枚", got.Tiles)
	}
}

func TestGroundStore_SkipsBadCells(t *testing.T) {
	w, nk := newGroundRoom(t, 9010, 2), newGroundFake() // 位置は -4〜3
	nk.objects["w9010_tiles_0_0"] = `{"v":1,"cells":[[0,0,1],[9,9,1],[1,0,7],[2,0,0],[1,1,2]]}`
	got := getGround(t, nk, groundOwner, w.ID)
	if want := [][4]int{{0, 0, groundModel("tile_pathTile"), 0}, {1, 1, groundModel("tile_riverTile"), 0}}; !reflect.DeepEqual(got.Tiles, want) {
		t.Errorf("地面 = %v, want %v (部屋の外と、知らない種類は除く)", got.Tiles, want)
	}
}

func TestGroundEdit_KeepsChangeWhenSignalFails(t *testing.T) {
	w, nk := newGroundRoom(t, 9011, 8), newGroundFake()
	nk.signalErr = errors.New("match is gone")
	if _, err := setGround(nk, groundOwner, w.ID, [3]int{0, 0, groundKindPath}); err != nil {
		t.Fatalf("知らせを送れないだけで、変更が失敗した: %v", err)
	}
	if got := getGround(t, nk, groundOwner, w.ID); len(got.Tiles) != 1 {
		t.Errorf("地面 = %v, want 1 枚", got.Tiles)
	}
}

func TestGroundEdit_DeleteRoomDeletesRecords(t *testing.T) {
	w, nk := newGroundRoom(t, 9012, 16), newGroundFake()
	ctx := context.Background()
	mustSetGround(t, nk, w.ID, [3]int{-5, -5, groundKindPath}, [3]int{5, 5, groundKindRiver})
	flushDirtyGround(ctx, nk)
	if len(nk.tileKeys()) != 2 {
		t.Fatalf("記録 = %v, want 2 件", nk.tileKeys())
	}
	mustSetGround(t, nk, w.ID, [3]int{6, 5, groundKindRiver}) // まだ保存していない変更

	if _, err := rpcDeleteRoom(treasureCtx(groundOwner), groundNopLogger{}, nil, nk, `{"worldId":9012}`); err != nil {
		t.Fatalf("deleteRoom: %v", err)
	}
	if len(nk.tileKeys()) != 0 {
		t.Errorf("部屋を消した後の記録 = %v, want なし", nk.tileKeys())
	}
	// 消した後に保存が動いても、書き戻さない
	nk.writes = nil
	flushDirtyGround(ctx, nk)
	w.ground.markDirty(map[[2]int]bool{{0, 0}: true})
	if regions, changes := w.ground.takeDirty(w); regions != nil || changes != nil || len(nk.writes) != 0 {
		t.Errorf("消した部屋の地面を保存しようとした: %v %v %v", regions, changes, nk.writes)
	}
	if _, _, err := w.ground.snapshot(ctx, nk, w); !errors.Is(err, errGroundDeleted) {
		t.Errorf("消した部屋の地面を読めた: %v", err)
	}
}

// holdFirstWrite は、最初の StorageWrite を、書く直前で止める。entered は止まったときに閉じ、release を閉じると進む
func holdFirstWrite(nk *groundFakeNakama) (entered, release chan struct{}) {
	entered, release = make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	nk.beforeWrite = func() {
		if calls.Add(1) == 1 {
			close(entered)
			<-release
		}
	}
	return entered, release
}

// groundOverlapWait は、重なった 2 つめの処理が、待たされなければ終わるだけの時間
const groundOverlapWait = 50 * time.Millisecond

// 部屋ごとの MatchLoop が、それぞれ全部の部屋を保存しにくるので、保存は重なることがある。
// 重なっても、古い中身が新しい中身の後に書かれない
func TestGroundStore_OverlappingFlushesKeepNewest(t *testing.T) {
	w, nk := newGroundRoom(t, 9014, 2), newGroundFake()
	ctx := context.Background()
	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath})

	entered, release := holdFirstWrite(nk)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		flushDirtyGround(ctx, nk)
	}()
	<-entered

	// 1 つめが書き終える前に地面が変わり、2 つめの保存が来る
	mustSetGround(t, nk, w.ID, [3]int{1, 0, groundKindPath})
	wg.Add(1)
	go func() {
		defer wg.Done()
		flushDirtyGround(ctx, nk)
	}()
	time.Sleep(groundOverlapWait)
	close(release)
	wg.Wait()

	if got, want := nk.objects["w9014_tiles_0_0"], `{"v":1,"cells":[[0,0,1],[1,0,1]]}`; got != want {
		t.Errorf("保存した値 = %s, want %s (古い中身が、後から書かれた)", got, want)
	}
}

// 保存の途中で部屋を消しても、消した後に記録が書き戻されない
func TestGroundEdit_DeleteRoomDuringFlushLeavesNoRecords(t *testing.T) {
	w, nk := newGroundRoom(t, 9015, 2), newGroundFake()
	ctx := context.Background()
	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindPath})

	entered, release := holdFirstWrite(nk)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		flushDirtyGround(ctx, nk)
	}()
	<-entered

	wg.Add(1)
	go func() {
		defer wg.Done()
		if _, err := rpcDeleteRoom(treasureCtx(groundOwner), groundNopLogger{}, nil, nk, `{"worldId":9015}`); err != nil {
			t.Errorf("deleteRoom: %v", err)
		}
	}()
	time.Sleep(groundOverlapWait)
	close(release)
	wg.Wait()

	if len(nk.tileKeys()) != 0 {
		t.Errorf("部屋を消した後の記録 = %v, want なし", nk.tileKeys())
	}
}

// go test -race で、同時の編集・読み取り・保存が競合しないことを確かめる
func TestGroundEdit_Concurrent(t *testing.T) {
	w, nk := newGroundRoom(t, 9013, 8), newGroundFake()
	var wg sync.WaitGroup
	for worker := range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range 50 {
				if _, err := setGround(nk, groundOwner, w.ID, [3]int{worker, i%16 - 8, 1 + i%2}); err != nil {
					t.Errorf("setGroundTiles: %v", err)
				}
				getGround(t, nk, groundOwner, w.ID)
				flushDirtyGround(context.Background(), nk)
			}
		}()
	}
	wg.Wait()
	flushDirtyGround(context.Background(), nk)
	before := getGround(t, nk, groundOwner, w.ID)
	restartGround(w)
	if after := getGround(t, nk, groundOwner, w.ID); !reflect.DeepEqual(after.Tiles, before.Tiles) || len(after.Tiles) != 4*16 {
		t.Errorf("保存した地面が、メモリの地面と違う: %d 枚と %d 枚", len(after.Tiles), len(before.Tiles))
	}
}
