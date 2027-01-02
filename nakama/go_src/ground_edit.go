package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 地面の編集。部屋の作成者と管理者が、道と川を 1 枚ずつ (setGroundTiles)、または四角でまとめて (fillGroundTiles) 敷く。
// 敷いた分は、元に戻せる (undoGroundTiles。ground_undo.go)。
//
//	setGroundTiles / fillGroundTiles / undoGroundTiles RPC → 検査 → メモリを変更 (版を進める) → MatchSignal("groundPatch") → 部屋の全員へ opGroundPatch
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
	// groundFillMaxCells は、四角でまとめて変えられる枚数 (32×32 枚)。角を 2 つ送るだけなので、1 通の大きさには縛られない。
	// 画面側 (src/GroundTiles.ts の GROUND_FILL_MAX_TILES) と同じ数にする
	groundFillMaxCells = 1024
	// groundRoomMaxTiles は、1 部屋に敷ける枚数。入室のときに全部を 1 回で返すので、その応答の大きさを抑える
	groundRoomMaxTiles = 4000
)

// groundFillRate と groundFillBurst は、1 人が四角を敷ける回数 (毎秒の補充と、続けて呼べる回数)。
// 四角は 1 回で 1,000 枚を超えるタイルを変え、その知らせ (20 キロバイトほど) が部屋の全員に届くので、
// RPC 共通の制限 (毎秒 10 回) より少なくする。手で角を 2 回タップする分には、届かない
const (
	groundFillRate  = 2
	groundFillBurst = 5
)

var groundFillLimiter = &rpcRateLimiter{buckets: map[string]*rpcBucket{}, rate: groundFillRate, burst: groundFillBurst}

var (
	errGroundTooMany = errors.New("ground: 1 部屋に敷ける枚数を超える")
	errGroundDeleted = errors.New("ground: 部屋が消された")
	errGroundBusy    = errors.New("ground: 広い変更を続けて戻しすぎ")
)

// roomGround は、部屋に利用者が敷いた地面。World に 1 つずつ持ち、ゼロ値のまま使える
type roomGround struct {
	sendMu  sync.Mutex // 変更と、その知らせを、版の順に部屋へ送る (sendGroundChange)。mu より先に取る
	mu      sync.Mutex
	loaded  bool                        // 保存した地面を読み込んだか
	deleted bool                        // 部屋が消された (この後は保存しない)
	rev     int64                       // 版。変えるたびに 1 つ進む
	cells   map[[2]int]uint8            // タイルの位置 → 種類。敷いた所だけ
	dirty   map[[2]int]bool             // まだ保存していない区画
	history map[string][]groundUndoStep // 変えた人 → 戻せる変更 (古い順)。保存しない (ground_undo.go)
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

// kindsNear は、center から前後左右に reach 枚までの四角にある、敷いたタイルの種類を返す (位置 → 種類)
func (g *roomGround) kindsNear(ctx context.Context, nk runtime.NakamaModule, w *World, center [2]int, reach int) (map[[2]int]uint8, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := g.load(ctx, nk, w); err != nil {
		return nil, err
	}
	near := map[[2]int]uint8{}
	for cell, kind := range g.cells {
		if max(cell[0]-center[0], center[0]-cell[0]) <= reach && max(cell[1]-center[1], center[1]-cell[1]) <= reach {
			near[cell] = kind
		}
	}
	return near, nil
}

// groundPatch は、部屋の全員へ送る、変わったタイル。Tiles は [x, z, 番号, 向き] で、番号 0 は「何も敷いていない」
type groundPatch struct {
	WorldID int      `json:"worldId"`
	Rev     int64    `json:"rev"`
	Tiles   [][4]int `json:"tiles"`
}

// apply は、uid の人が、edits ([x, z, 種類]。検査の済んだもの) のとおりに地面を変える。変えた分は、後で元に戻せる (undo)。
// 返すのは、変えた所と、それで形の変わった、まわりのタイル。何も変わらなければ、版を進めずに nil を返す
func (g *roomGround) apply(ctx context.Context, nk runtime.NakamaModule, w *World, uid string, edits [][3]int) (*groundPatch, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := g.load(ctx, nk, w); err != nil {
		return nil, err
	}
	patch, step, err := g.change(w, edits)
	if err != nil {
		return nil, err
	}
	g.forgetOthers(uid, step)
	g.remember(uid, step)
	return patch, nil
}

// change は、読み込みの済んだ地面を、edits のとおりに変える。mu を持って呼ぶ。
// 返すのは、部屋へ送る差分と、変わった所の「変える前」と「変えた後」。何も変わらなければ、どちらも nil
func (g *roomGround) change(w *World, edits [][3]int) (*groundPatch, groundUndoStep, error) {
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
		return nil, nil, nil
	}
	if count > groundRoomMaxTiles {
		return nil, nil, errGroundTooMany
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
	step := make(groundUndoStep, 0, len(changes))
	for cell, kind := range changes {
		step = append(step, groundUndoCell{x: int16(cell[0]), z: int16(cell[1]), before: g.cells[cell], after: kind})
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
	return patch, step, nil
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
	g.history = nil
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

// groundInts は、JSON の配列が、ちょうど n 個の整数 (null でない) なら、その値を返す
func groundInts(raw []*int, n int) ([]int, bool) {
	if len(raw) != n {
		return nil, false
	}
	vals := make([]int, n)
	for i, v := range raw {
		if v == nil {
			return nil, false
		}
		vals[i] = *v
	}
	return vals, true
}

// rpcSetGroundTiles は、部屋の地面を変える。payload: {"worldId": N, "cells": [[x, z, 種類], ...]}
// 種類は 0 が「消す」、1 が道、2 が川。1 つでも決まりに外れたら、何も変えない。
// 応答: {"rev": 変えた後の版, "changed": 変わったタイルの枚数 (形の変わった隣も数える), "undo": 呼んだ人が元に戻せる回数}
func rpcSetGroundTiles(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcSetGroundTiles")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	var req struct {
		WorldID int      `json:"worldId"`
		Cells   [][]*int `json:"cells"` // [3]int で受けると、要素の足りない所と null が 0 (消す) になるので、ここで確かめる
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
	for i, raw := range req.Cells {
		c, ok := groundInts(raw, 3)
		if !ok || !isGroundCellInRoom(w, [2]int{c[0], c[1]}) || c[2] < groundKindNone || c[2] >= len(groundKindNames) {
			return "", runtime.NewError("invalid cell", 3)
		}
		edits[i] = [3]int{c[0], c[1], c[2]}
	}

	return changeGround(ctx, nk, w, uid, "set", edits)
}

// rpcFillGroundTiles は、向かい合う角を 2 つ受け取り、その四角の全部を 1 つの種類にする。
// payload: {"worldId": N, "from": [x, z], "to": [x, z], "kind": 種類}。角はどの向きに渡してもよく、両方とも四角に入る。
// 種類は setGroundTiles と同じ (0 は「消す」)。四角は groundFillMaxCells 枚まで。決まりに外れたら、何も変えない。
// 応答は setGroundTiles と同じで、変わったタイルは 1 回の知らせで届く
func rpcFillGroundTiles(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcFillGroundTiles")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	var req struct {
		WorldID int    `json:"worldId"`
		From    []*int `json:"from"` // [2]int で受けると、要素の足りない所と null が 0 になるので、ここで確かめる
		To      []*int `json:"to"`
		Kind    *int   `json:"kind"` // 書き忘れを 0 (消す) と読まない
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
	from, isFrom := groundInts(req.From, 2)
	to, isTo := groundInts(req.To, 2)
	if !isFrom || !isTo || !isGroundCellInRoom(w, [2]int{from[0], from[1]}) || !isGroundCellInRoom(w, [2]int{to[0], to[1]}) {
		return "", runtime.NewError("invalid corner", 3)
	}
	if req.Kind == nil || *req.Kind < groundKindNone || *req.Kind >= len(groundKindNames) {
		return "", runtime.NewError("invalid kind", 3)
	}
	// 角は部屋の中なので、掛け算はあふれない
	minX, maxX := min(from[0], to[0]), max(from[0], to[0])
	minZ, maxZ := min(from[1], to[1]), max(from[1], to[1])
	if (maxX-minX+1)*(maxZ-minZ+1) > groundFillMaxCells {
		return "", runtime.NewError("area must be 1-1024 tiles", 3)
	}
	// 決まりに合う呼び出しだけを数える (外れたものは、何も変えないので軽い)
	if !groundFillLimiter.allow(uid) {
		return "", runtime.NewError("rate limit exceeded", 8)
	}
	edits := make([][3]int, 0, (maxX-minX+1)*(maxZ-minZ+1))
	for x := minX; x <= maxX; x++ {
		for z := minZ; z <= maxZ; z++ {
			edits = append(edits, [3]int{x, z, *req.Kind})
		}
	}
	return changeGround(ctx, nk, w, uid, "fill", edits)
}

// changeGround は、uid の人が、検査の済んだ edits ([x, z, 種類]) のとおりに地面を変え、変わったタイルを部屋の全員に知らせる。
// what は、ログに残す呼び出しの種類
func changeGround(ctx context.Context, nk runtime.NakamaModule, w *World, uid, what string, edits [][3]int) (string, error) {
	return sendGroundChange(ctx, nk, w, uid, fmt.Sprintf("%s cells=%d", what, len(edits)), func() (*groundPatch, error) {
		return w.ground.apply(ctx, nk, w, uid, edits)
	})
}

// sendGroundChange は、change で地面を変え、変わったタイルを部屋の全員に知らせて、RPC の応答を作る。
// what は、ログに残す呼び出しの種類
func sendGroundChange(ctx context.Context, nk runtime.NakamaModule, w *World, uid, what string, change func() (*groundPatch, error)) (string, error) {
	// 変えてから知らせるまでを 1 つずつにする。同時に呼ばれて知らせの順が入れ替わると、版が飛んで、部屋の全員が地面を取り直す。
	// mu を持ったまま知らせると、保存 (flushDirtyGround) を待たせるので、別の鍵にする
	w.ground.sendMu.Lock()
	defer w.ground.sendMu.Unlock()
	patch, err := change()
	switch {
	case errors.Is(err, errGroundTooMany):
		return "", runtime.NewError("too many ground tiles in this room", 8)
	case errors.Is(err, errGroundBusy):
		return "", runtime.NewError("rate limit exceeded", 8)
	case errors.Is(err, errGroundDeleted):
		return "", runtime.NewError("world not found", 5)
	case err != nil:
		logf("ground: 変更できません world=%d: %v\n", w.ID, err)
		return "", runtime.NewError("ground tiles unavailable", 13)
	}
	undo := w.ground.undoSteps(uid)
	if patch == nil { // 今と同じだった (元に戻すときは、戻す変更がなかった)
		return fmt.Sprintf(`{"changed":0,"undo":%d}`, undo), nil
	}
	logf("ground: %s world=%d uid=%s%s changed=%d rev=%d undo=%d\n", what, w.ID, uid, dn(uid), len(patch.Tiles), patch.Rev, undo)
	// 知らせを送れなくても、変更は取り消さない。届かなかった画面は、次の知らせで版が飛ぶので、そこで全部を取り直す
	if _, err := signalRoom(ctx, nk, w.ID, "groundPatch", patch); err != nil {
		logf("ground: 部屋に知らせられません: %v\n", err)
	}
	return fmt.Sprintf(`{"rev":%d,"changed":%d,"undo":%d}`, patch.Rev, len(patch.Tiles), undo), nil
}
