package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 地面の編集。部屋の作成者と管理者が、道と川を 1 枚ずつ敷く。
//
//	setGroundTiles RPC → 検査 → メモリを変更 (版を進める) → MatchSignal("groundPatch") → 部屋の全員へ opGroundPatch
//
// 保存するのは「道」「川」の種類だけで、形と向きは、まわりのタイルから毎回決める (ground_area.go の shapeLaidTile)。
// 2×2 枚より広くまとまった所は、広場や池の形になる。部屋の全員へ送るのは、変わったタイルだけ。保存は ground_store.go、設計は docs/design/60-設計-地面の編集.md

// 地面の種類。保存に使うので、並べ替えも削除もせず、後ろへ足すだけにする
const (
	groundKindNone  = 0 // 何も敷いていない (デフォルトの草)。保存はしない
	groundKindPath  = 1
	groundKindRiver = 2
)

// groundKindNames は、種類の番号と、タイルの名前 (tile_<名前><形>) の対応
var groundKindNames = []string{groundKindNone: "", groundKindPath: "path", groundKindRiver: "river"}

const (
	// groundEditMaxCells は、1 回に変えられる枚数。本番は、画面から WebSocket で送れるのが 1 通 4,096 バイトまで
	// (socket.max_message_size_bytes の初期値) なので、余裕を持って収まる数にする
	groundEditMaxCells = 128
	// groundRoomMaxTiles は、1 部屋に敷ける枚数。入室のときに全部を 1 回で返すので、その応答の大きさを抑える
	groundRoomMaxTiles = 4000
)

var (
	errGroundTooMany = errors.New("ground: 1 部屋に敷ける枚数を超える")
	errGroundDeleted = errors.New("ground: 部屋が消された")
)

// roomGround は、部屋に利用者が敷いた地面。World に 1 つずつ持ち、ゼロ値のまま使える
type roomGround struct {
	mu      sync.Mutex
	loaded  bool             // 保存した地面を読み込んだか
	deleted bool             // 部屋が消された (この後は保存しない)
	rev     int64            // 版。変えるたびに 1 つ進む
	cells   map[[2]int]uint8 // タイルの位置 → 種類。敷いた所だけ
	dirty   map[[2]int]bool  // まだ保存していない区画
}

// load は、初めて使うときに、保存した地面を読み込む。mu を持って呼ぶ。
// 読めなかったときは loaded にしない (空の地面で上書き保存しないため)
func (g *roomGround) load(ctx context.Context, nk runtime.NakamaModule, w *World) error {
	if g.deleted {
		return errGroundDeleted
	}
	if g.loaded {
		return nil
	}
	cells, err := readGroundCells(ctx, nk, w)
	if err != nil {
		return err
	}
	g.cells = cells
	g.dirty = map[[2]int]bool{}
	// 版は保存せず、読み込んだ時刻から数え始める。再起動の後は必ず前より大きくなるので、
	// 古い版を持ったままの画面は、次の知らせで全部を取り直す
	g.rev = time.Now().UnixMilli()
	g.loaded = true
	return nil
}

// tileAt は、cell に今あるタイル。何も敷いていなければ Model が 0。mu を持って呼ぶ
func (g *roomGround) tileAt(cell [2]int) groundTile {
	kind := g.cells[cell]
	if kind == groundKindNone {
		return groundTile{X: cell[0], Z: cell[1]}
	}
	return shapeLaidTile(groundKindNames[kind], func(c [2]int) bool { return g.cells[c] == kind }, cell)
}

// snapshot は、今の地面の全部のタイルと版を返す
func (g *roomGround) snapshot(ctx context.Context, nk runtime.NakamaModule, w *World) ([]groundTile, int64, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := g.load(ctx, nk, w); err != nil {
		return nil, 0, err
	}
	tiles := make([]groundTile, 0, len(g.cells))
	for cell := range g.cells {
		tiles = append(tiles, g.tileAt(cell))
	}
	sortGroundTiles(tiles)
	return tiles, g.rev, nil
}

// groundPatch は、部屋の全員へ送る、変わったタイル。Tiles は [x, z, 番号, 向き] で、番号 0 は「何も敷いていない」
type groundPatch struct {
	WorldID int      `json:"worldId"`
	Rev     int64    `json:"rev"`
	Tiles   [][4]int `json:"tiles"`
}

// apply は、edits ([x, z, 種類]。検査の済んだもの) のとおりに地面を変える。
// 返すのは、変えた所と、それで形の変わった、まわりのタイル。何も変わらなければ、版を進めずに nil を返す
func (g *roomGround) apply(ctx context.Context, nk runtime.NakamaModule, w *World, edits [][3]int) (*groundPatch, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := g.load(ctx, nk, w); err != nil {
		return nil, err
	}

	// 同じ所が 2 回あれば後のものを使い、今と同じ種類のものは除く
	changes := map[[2]int]uint8{}
	for _, edit := range edits {
		changes[[2]int{edit[0], edit[1]}] = uint8(edit[2])
	}
	count := len(g.cells)
	for cell, kind := range changes {
		old := g.cells[cell]
		switch {
		case old == kind:
			delete(changes, cell)
		case old == groundKindNone:
			count++
		case kind == groundKindNone:
			count--
		}
	}
	if len(changes) == 0 {
		return nil, nil
	}
	if count > groundRoomMaxTiles {
		return nil, errGroundTooMany
	}

	// 形の変わりうる所の、変える前のタイルを控える
	before := map[[2]int]groundTile{}
	for cell := range changes {
		for dx := -groundAreaReach; dx <= groundAreaReach; dx++ {
			for dz := -groundAreaReach; dz <= groundAreaReach; dz++ {
				near := [2]int{cell[0] + dx, cell[1] + dz}
				if _, ok := before[near]; !ok {
					before[near] = g.tileAt(near)
				}
			}
		}
	}
	for cell, kind := range changes {
		if kind == groundKindNone {
			delete(g.cells, cell)
		} else {
			g.cells[cell] = kind
		}
		g.dirty[groundRegionOf(w, cell)] = true
	}
	g.rev++

	// 知らせるのは、変えた所と、それで形や向きの変わった、まわりのタイルだけ
	tiles := make([]groundTile, 0, len(changes))
	for cell, old := range before {
		if now := g.tileAt(cell); now != old {
			tiles = append(tiles, now)
		}
	}
	sortGroundTiles(tiles)
	patch := &groundPatch{WorldID: w.ID, Rev: g.rev, Tiles: make([][4]int, len(tiles))}
	for i, tile := range tiles {
		patch.Tiles[i] = [4]int{tile.X, tile.Z, tile.Model, tile.Rot}
	}
	return patch, nil
}

// takeDirty は、まだ保存していない区画と、その今の中身を取り出し、印を消す
func (g *roomGround) takeDirty(w *World) (map[[2]int]bool, []groundRegionChange) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.deleted || len(g.dirty) == 0 {
		return nil, nil
	}
	regions := g.dirty
	g.dirty = map[[2]int]bool{}
	return regions, groundRegionChanges(w, g.cells, regions)
}

// markDirty は、保存に失敗した区画の印を戻す
func (g *roomGround) markDirty(regions map[[2]int]bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.deleted {
		return
	}
	for region := range regions {
		g.dirty[region] = true
	}
}

// drop は、部屋を消すときに呼ぶ。この後は、読み込みも保存もしない
func (g *roomGround) drop() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.deleted = true
	g.cells = nil
	g.dirty = nil
}

func isGroundCellInRoom(w *World, cell [2]int) bool {
	halfX, halfZ := groundHalfTiles(w)
	return cell[0] >= -halfX && cell[0] < halfX && cell[1] >= -halfZ && cell[1] < halfZ
}

// canEditGround は、uid の人が部屋の地面を編集できるか。
// 最初の部屋は、固定の地図・橋・木との重なりの決まりがないので、管理者にも編集させない
func canEditGround(ctx context.Context, nk runtime.NakamaModule, w *World, uid string) bool {
	if w == nil || w.ID == defaultWorldID || uid == "" {
		return false
	}
	return w.OwnerUID == uid || isAdmin(ctx, nk, uid)
}

// rpcSetGroundTiles は、部屋の地面を変える。payload: {"worldId": N, "cells": [[x, z, 種類], ...]}
// 種類は 0 が「消す」、1 が道、2 が川。1 つでも決まりに外れたら、何も変えない。
// 応答: {"rev": 変えた後の版, "changed": 変わったタイルの枚数 (形の変わった隣も数える)}
func rpcSetGroundTiles(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcSetGroundTiles")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	var req struct {
		WorldID int     `json:"worldId"`
		Cells   [][]int `json:"cells"` // [3]int で受けると、要素の足りない所が 0 (消す) になるので、数もここで確かめる
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	w := getWorld(req.WorldID)
	if w == nil {
		return "", runtime.NewError("world not found", 5)
	}
	if !canEditGround(ctx, nk, w, uid) {
		return "", runtime.NewError("permission denied", 7)
	}
	if len(req.Cells) == 0 || len(req.Cells) > groundEditMaxCells {
		return "", runtime.NewError("cells must be 1-128", 3)
	}
	edits := make([][3]int, len(req.Cells))
	for i, c := range req.Cells {
		if len(c) != 3 || !isGroundCellInRoom(w, [2]int{c[0], c[1]}) || c[2] < groundKindNone || c[2] >= len(groundKindNames) {
			return "", runtime.NewError("invalid cell", 3)
		}
		edits[i] = [3]int{c[0], c[1], c[2]}
	}

	patch, err := w.ground.apply(ctx, nk, w, edits)
	if errors.Is(err, errGroundTooMany) {
		return "", runtime.NewError("too many ground tiles in this room", 8)
	}
	if errors.Is(err, errGroundDeleted) {
		return "", runtime.NewError("world not found", 5)
	}
	if err != nil {
		logf("ground: 変更できません world=%d: %v\n", w.ID, err)
		return "", runtime.NewError("ground tiles unavailable", 13)
	}
	if patch == nil { // 今と同じだった
		return `{"changed":0}`, nil
	}
	logf("ground: set world=%d uid=%s%s cells=%d changed=%d rev=%d\n", w.ID, uid, dn(uid), len(req.Cells), len(patch.Tiles), patch.Rev)
	// 知らせを送れなくても、変更は取り消さない。届かなかった画面は、次の知らせで版が飛ぶので、そこで全部を取り直す
	if _, err := signalRoom(ctx, nk, w.ID, "groundPatch", patch); err != nil {
		logf("ground: 部屋に知らせられません: %v\n", err)
	}
	out, err := json.Marshal(map[string]any{"rev": patch.Rev, "changed": len(patch.Tiles)})
	if err != nil {
		return "", runtime.NewError("internal error", 13)
	}
	return string(out), nil
}
