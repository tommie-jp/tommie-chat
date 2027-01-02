package main

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 地面のタイル。草・道・川の絵柄を、格子にそろえて敷く。当たり判定はない。
// 最初の部屋の道と川は、ここで決めて置く。ほかの部屋は、作成者と管理者が敷く (ground_edit.go)。

// groundTileSize は、タイル 1 枚の辺の長さ (マス)。チャンク (16 マス) に 4×4 枚が収まる。
// 道の底の幅は 1.76 マスで、アバターの幅とほぼ同じになる
const groundTileSize = 4

// groundTileModels は、タイルの番号と、public/models/nature/ground_tiles.glb の中の名前の対応。
// 番号は地面の保存に使うので、並べ替えも削除もせず、後ろへ足すだけにする。0 は「何も敷いていない」で、デフォルトのタイルになる
var groundTileModels = []string{
	"",
	"tile_grass",
	"tile_pathTile", "tile_pathEnd", "tile_pathStraight", "tile_pathBend", "tile_pathSplit", "tile_pathCross",
	"tile_riverTile", "tile_riverEnd", "tile_riverStraight", "tile_riverBend", "tile_riverSplit", "tile_riverCross",
	"tile_pathEndClosed", "tile_pathRocks", "tile_pathBendBank",
	"tile_pathOpen", "tile_pathSide", "tile_pathSideOpen", "tile_pathCorner", "tile_pathCornerSmall",
	"tile_riverEndClosed", "tile_riverRocks", "tile_riverBendBank",
	"tile_riverOpen", "tile_riverSide", "tile_riverSideOpen", "tile_riverCorner", "tile_riverCornerSmall",
}

// groundDefaultModel は、何も敷いていない所に画面が敷き詰めるタイル。今はどの部屋でも草
const groundDefaultModel = "tile_grass"

type groundTile struct {
	X, Z  int // 部屋の中心から数えたタイルの位置。(0, 0) は、x も z も 0〜groundTileSize マスの所
	Model int // groundTileModels の番号
	Rot   int // 向き (0〜3)。1 つで、上から見て西の辺が北へ回る
}

// groundDirs は、隣のタイルの方角。北 (z が減るほう)・西 (x が増えるほう)・南・東の順で、辺を表すビットの順でもある
var groundDirs = [4][2]int{{0, -1}, {1, 0}, {0, 1}, {-1, 0}}

// groundShapes は、細い道と川のタイルの形。open は、向き 0 のときに隣へつながる辺。
// モデルの形と合っているかは、画面側の test/ground-tile-view.test.ts が確かめる
var groundShapes = []struct {
	name string
	open int
}{
	{"Tile", 0b0000}, {"End", 0b0100}, {"Straight", 0b0101}, {"Bend", 0b1100}, {"Split", 0b1110}, {"Cross", 0b1111},
}

// turnGroundSides は、辺の組を向き rot だけ回す
func turnGroundSides(open, rot int) int {
	return (open>>rot | open<<(4-rot)) & 0b1111
}

// layGroundTiles は、cells に道 (kind が path) か川 (river) を敷く。形と向きは、四方の隣にも敷くかどうかで決まる。
// lake は川が流れ込む湖で、川はそちらへもつながる
func layGroundTiles(kind string, cells, lake map[[2]int]bool) []groundTile {
	tiles := make([]groundTile, 0, len(cells))
	for cell := range cells {
		open := 0
		for i, dir := range groundDirs {
			if next := [2]int{cell[0] + dir[0], cell[1] + dir[1]}; cells[next] || lake[next] {
				open |= 1 << i
			}
		}
		tiles = append(tiles, shapeGroundTile(kind, cell, open))
	}
	sortGroundTiles(tiles)
	return tiles
}

func sortGroundTiles(tiles []groundTile) {
	slices.SortFunc(tiles, func(a, b groundTile) int { return cmp.Or(cmp.Compare(a.Z, b.Z), cmp.Compare(a.X, b.X)) })
}

func shapeGroundTile(kind string, cell [2]int, open int) groundTile {
	for _, shape := range groundShapes {
		for rot := range 4 {
			if turnGroundSides(shape.open, rot) == open {
				name := "tile_" + kind + shape.name
				if name == "tile_riverEnd" {
					name = "tile_riverEndClosed" // tile_riverEnd は端が土でまっすぐ切れるので、水が丸く終わるほうを使う
				}
				return groundTile{X: cell[0], Z: cell[1], Model: slices.Index(groundTileModels, name), Rot: rot}
			}
		}
	}
	panic(fmt.Sprintf("ground tile: 辺の組 %04b に合う形がない", open)) // groundShapes は 16 通りすべてを覆う
}

// firstRoomPaths は、最初の部屋の道。端から端までまっすぐな線 (タイルの位置で x0, z0, x1, z1) を並べる。
// 木・岩・花・きのこはここを避けて作る。場所を 1 つずつ決めた物は避けないので、重なったら (テストで分かる) 選び直す。
// 開始地点のまわり (startClear) には敷かない。川と湖も同じ
var firstRoomPaths = [][4]int{
	{0, -5, 6, -5}, // 手前の宝箱 3 つの前を西へ
	{3, -5, 3, -8}, // ゾンビのいる宝箱のほうへ。看板の先で終わる
	{0, -5, 0, -6}, // ここから東回りで、焚き火と花畑の外側を通って南へ
	{0, -6, -5, -6},
	{-5, -6, -5, 3},
	{-5, 3, -3, 3},
	{-3, 3, -3, 12},  // 南の並木道へ
	{-10, 12, 9, 12}, // 南のパームツリーの並木道 (scenery_palms.go)
}

// firstRoomRivers は、最初の部屋の川。書き方は firstRoomPaths と同じ。道とは交わらせない (橋がまだない)
var firstRoomRivers = [][4]int{
	{15, -3, 3, -3}, // 西の湖から、東へ流れてくる
	{3, -3, 3, 2},   // 開始地点の西で南へ曲がって終わる
}

// firstRoomLake は、川の西の端につながる湖。32 マス四方に収まる大きさで、50 マスおきの木の間にある
var firstRoomLake = lakeCells(16, -7, []string{
	"  ####  ",
	" ###### ",
	"########",
	"########",
	"########", // この左の端 (16, -3) から川が流れ出る
	"########",
	" ###### ",
	"   #### ",
})

var firstRoomTiles = makeFirstRoomTiles()

func makeFirstRoomTiles() []groundTile {
	river := groundLineCells(firstRoomRivers)
	return slices.Concat(
		layGroundTiles("path", groundLineCells(firstRoomPaths), nil), layGroundTiles("river", river, firstRoomLake), layLake(firstRoomLake, river),
	)
}

// groundLineCells は、まっすぐな線 (x0, z0, x1, z1) が通るタイルの位置を集める
func groundLineCells(lines [][4]int) map[[2]int]bool {
	cells := map[[2]int]bool{}
	for _, line := range lines {
		stepX, stepZ := cmp.Compare(line[2], line[0]), cmp.Compare(line[3], line[1])
		for x, z := line[0], line[1]; ; x, z = x+stepX, z+stepZ {
			cells[[2]int{x, z}] = true
			if x == line[2] && z == line[3] {
				break
			}
		}
	}
	return cells
}

// rpcGetGroundTiles は、部屋の地面に敷くタイルを返す。payload: {"worldId": N}
// 応答: {"tileSize": マス, "models": 番号 → モデルの名前, "default": 何も敷いていない所の番号, "tiles": [[x, z, 番号, 向き], ...],
// "rev": 地面の版 (この後に届く opGroundPatch と比べる), "canEdit": 呼んだ人が編集できるか,
// "undo": 呼んだ人が元に戻せる回数 (undoGroundTiles)}
func rpcGetGroundTiles(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetGroundTiles")()
	var req struct {
		WorldID int `json:"worldId"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	var laid []groundTile
	var rev int64
	w := getWorld(req.WorldID)
	switch {
	case req.WorldID == defaultWorldID:
		laid = firstRoomTiles
		if env, _ := ctx.Value(runtime.RUNTIME_CTX_ENV).(map[string]string); hasRpgMap(env) {
			laid = rpgTiles
		}
	case w != nil:
		var err error
		if laid, rev, err = w.ground.snapshot(ctx, nk, w); err != nil {
			// 空の地面を返すと、画面が「何も敷いていない」と思い込む。画面は、少し待ってやり直す
			logf("ground: 読めません world=%d: %v\n", req.WorldID, err)
			return "", runtime.NewError("ground tiles unavailable", 13)
		}
	}
	tiles := make([][4]int, len(laid)) // ないときも null でなく [] にする
	for i, tile := range laid {
		tiles[i] = [4]int{tile.X, tile.Z, tile.Model, tile.Rot}
	}
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	canEdit, undo := canEditGround(ctx, nk, w, uid), 0
	if canEdit {
		undo = w.ground.undoSteps(uid)
	}
	out, err := json.Marshal(map[string]any{
		"tileSize": groundTileSize, "models": groundTileModels, "default": slices.Index(groundTileModels, groundDefaultModel), "tiles": tiles,
		"rev": rev, "canEdit": canEdit, "undo": undo,
		// 文章で敷く案 (planGround) を頼めるか (機能が有効で、管理者か Google 連携済み)。画面は、これが true のときだけ入力欄を出す
		"ai": canEdit && groundPlanSvc != nil && canUseGroundPlan(ctx, nk, uid),
	})
	if err != nil {
		return "", fmt.Errorf("marshal ground tiles: %w", err)
	}
	return string(out), nil
}
