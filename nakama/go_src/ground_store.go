package main

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"sync"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 利用者が敷いた地面の保存。部屋を 32×32 枚の区画に分け、区画ごとに 1 件で持つ。
// 変わった区画だけを書くので、1 枚敷いても部屋の全部を書き直さない。一番大きい部屋でも 8×8 = 64 件で、編集を続けても増えない。
// 区画の大きさと区切りは、画面がデフォルトの草をまとめる区画 (DefaultGroundLayer.ts の REGION_TILES) と同じ。
// 設計は docs/design/60-設計-地面の編集.md

// groundRegionTiles は、保存の区画の一辺の枚数
const groundRegionTiles = 32

// groundRegionVersion は、保存する値の形の版
const groundRegionVersion = 1

// groundRegionRecord は、区画 1 つの保存の形。cells は [x, z, 種類] で、位置は部屋の中心から数える
type groundRegionRecord struct {
	V     int      `json:"v"`
	Cells [][3]int `json:"cells"`
}

// groundRegionKey は、区画の保存のキー。rx と rz は、ブロックのチャンクと同じく、部屋の角から数える
func groundRegionKey(worldID, rx, rz int) string {
	return fmt.Sprintf("w%d_tiles_%d_%d", worldID, rx, rz)
}

// groundHalfTiles は、部屋の中心から端までの枚数 (x と z)。タイルの位置は -half 以上 half 未満
func groundHalfTiles(w *World) (halfX, halfZ int) {
	return w.ChunkCountX * chunkSize / groundTileSize / 2, w.ChunkCountZ * chunkSize / groundTileSize / 2
}

// groundRegionCount は、部屋の区画の数 (x と z)
func groundRegionCount(w *World) (countX, countZ int) {
	halfX, halfZ := groundHalfTiles(w)
	return (halfX*2 + groundRegionTiles - 1) / groundRegionTiles, (halfZ*2 + groundRegionTiles - 1) / groundRegionTiles
}

// groundRegionOf は、タイルのある区画
func groundRegionOf(w *World, cell [2]int) [2]int {
	halfX, halfZ := groundHalfTiles(w)
	return [2]int{(cell[0] + halfX) / groundRegionTiles, (cell[1] + halfZ) / groundRegionTiles}
}

// groundRegionKeys は、部屋の全部の区画のキー。部屋の大きさだけで決まるので、どの区画に記録があるかの一覧は持たない
func groundRegionKeys(w *World) []string {
	countX, countZ := groundRegionCount(w)
	keys := make([]string, 0, countX*countZ)
	for rx := range countX {
		for rz := range countZ {
			keys = append(keys, groundRegionKey(w.ID, rx, rz))
		}
	}
	return keys
}

// readGroundCells は、部屋に敷いてある地面を、全部の区画から 1 回で読む。記録のない区画は、何も敷いていない
func readGroundCells(ctx context.Context, nk runtime.NakamaModule, w *World) (map[[2]int]uint8, error) {
	keys := groundRegionKeys(w)
	reads := make([]*runtime.StorageRead, len(keys))
	for i, key := range keys {
		reads[i] = &runtime.StorageRead{Collection: groundCollection, Key: key, UserID: systemUserID}
	}
	objs, err := nk.StorageRead(ctx, reads)
	if err != nil {
		return nil, fmt.Errorf("read ground tiles world=%d: %w", w.ID, err)
	}
	cells := map[[2]int]uint8{}
	for _, obj := range objs {
		var rec groundRegionRecord
		if err := json.Unmarshal([]byte(obj.Value), &rec); err != nil {
			return nil, fmt.Errorf("parse ground tiles %s: %w", obj.Key, err)
		}
		for _, c := range rec.Cells {
			cell := [2]int{c[0], c[1]}
			// 部屋の外や知らない種類は、読み捨てる (形を決めるときに panic しないように)
			if !isGroundCellInRoom(w, cell) || c[2] <= groundKindNone || c[2] >= len(groundKindNames) {
				logf("ground: %s の [%d, %d, %d] は使えないため無視します\n", obj.Key, c[0], c[1], c[2])
				continue
			}
			cells[cell] = uint8(c[2])
		}
	}
	return cells, nil
}

// groundRegionChange は、保存する区画 1 つ分。cells が空なら、記録を消す
type groundRegionChange struct {
	region [2]int
	cells  [][3]int
}

// groundRegionChanges は、regions の区画の今の中身を集める
func groundRegionChanges(w *World, cells map[[2]int]uint8, regions map[[2]int]bool) []groundRegionChange {
	byRegion := make(map[[2]int][][3]int, len(regions))
	for cell, kind := range cells {
		if region := groundRegionOf(w, cell); regions[region] {
			byRegion[region] = append(byRegion[region], [3]int{cell[0], cell[1], int(kind)})
		}
	}
	changes := make([]groundRegionChange, 0, len(regions))
	for region := range regions {
		list := byRegion[region]
		slices.SortFunc(list, func(a, b [3]int) int { return cmp.Or(cmp.Compare(a[1], b[1]), cmp.Compare(a[0], b[0])) })
		changes = append(changes, groundRegionChange{region, list})
	}
	return changes
}

// writeGroundRegions は、区画の中身を書く。空になった区画は記録を消す
func writeGroundRegions(ctx context.Context, nk runtime.NakamaModule, worldID int, changes []groundRegionChange) error {
	var writes []*runtime.StorageWrite
	var deletes []*runtime.StorageDelete
	for _, change := range changes {
		key := groundRegionKey(worldID, change.region[0], change.region[1])
		if len(change.cells) == 0 {
			deletes = append(deletes, &runtime.StorageDelete{Collection: groundCollection, Key: key, UserID: systemUserID})
			continue
		}
		data, err := json.Marshal(groundRegionRecord{V: groundRegionVersion, Cells: change.cells})
		if err != nil {
			return fmt.Errorf("marshal ground tiles %s: %w", key, err)
		}
		writes = append(writes, &runtime.StorageWrite{
			Collection: groundCollection, Key: key, UserID: systemUserID,
			Value: string(data), PermissionRead: 0, PermissionWrite: 0,
		})
	}
	if len(writes) > 0 {
		if _, err := nk.StorageWrite(ctx, writes); err != nil {
			return fmt.Errorf("write ground tiles world=%d: %w", worldID, err)
		}
	}
	if len(deletes) > 0 {
		if err := nk.StorageDelete(ctx, deletes); err != nil {
			return fmt.Errorf("delete ground tiles world=%d: %w", worldID, err)
		}
	}
	return nil
}

// groundRegionDeletes は、部屋を消すときに消す、全部の区画の記録
func groundRegionDeletes(w *World) []*runtime.StorageDelete {
	keys := groundRegionKeys(w)
	deletes := make([]*runtime.StorageDelete, len(keys))
	for i, key := range keys {
		deletes[i] = &runtime.StorageDelete{Collection: groundCollection, Key: key, UserID: systemUserID}
	}
	return deletes
}

// groundFlushMu は、地面の保存と、部屋を消すときの記録の削除を、1 つずつにする。
// 部屋ごとの MatchLoop が、それぞれ全部の部屋を保存しにくるので、保存は重なる。重なったままにすると、
// 先に取り出した古い中身が新しい中身の後に書かれたり、消した部屋の記録が書き戻されたりする
var groundFlushMu sync.Mutex

// flushDirtyGround は、地面が変わった区画だけを保存する。ブロックの flushDirtyChunks と同じときに呼ぶ。
// 書けなかった区画は印を戻し、次のときにやり直す
func flushDirtyGround(ctx context.Context, nk runtime.NakamaModule) {
	groundFlushMu.Lock()
	defer groundFlushMu.Unlock()

	worldsMu.RLock()
	rooms := make([]*World, 0, len(worlds))
	for _, w := range worlds {
		rooms = append(rooms, w)
	}
	worldsMu.RUnlock()

	for _, w := range rooms {
		regions, changes := w.ground.takeDirty(w)
		if len(changes) == 0 {
			continue
		}
		if err := writeGroundRegions(ctx, nk, w.ID, changes); err != nil {
			logf("ground: 保存できません: %v\n", err)
			w.ground.markDirty(regions)
			continue
		}
		logf("ground: saved world=%d regions=%d\n", w.ID, len(changes))
	}
}
