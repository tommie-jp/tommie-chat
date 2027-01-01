package main

import (
	"math"
	"slices"
)

// RPG の形の地図。原点の町から 4 本の大通りが伸び、北だけが冒険の道で、遠くへ行くほど危険になる。
//
//	遺跡 (ゴール) ← ゾンビの森 ← 川と橋 ← 草原 ← 町 → 東は農村、西は湖、南はヤシの並木道
//
// rpgMapServers だけに出し、ほかのサーバーは前の景色 (scenery と firstRoomTiles) のままにする。
// 宝箱・ゾンビ・NPC の場所は全サーバーで共通なので、地図のほうを合わせてある。飾りの置き場所は rpg_map_places.go

// rpgMapServers は、この地図を出すサーバー (docker compose のプロジェクト名。開発環境は dev)
var rpgMapServers = []string{"dev", "mmo-test-tommie-jp", "mmo-tommie-jp"}

func hasRpgMap(env map[string]string) bool {
	return slices.Contains(rpgMapServers, env["SERVER_NAME"])
}

// rpgAreas は、2 枚以上の幅で土を敷く所。タイルの位置で、x と z の小さい角と大きい角 (x0, z0, x1, z1)。
// 幅が偶数なので、まん中が原点の上を通る
var rpgAreas = [][4]int{
	{-3, -3, 2, 2},    // 町の広場
	{-1, -16, 0, -4},  // 北の大通り。川の所は橋で渡る
	{3, -1, 20, 0},    // 西の大通り。湖の岸に沿って終わる
	{-1, 3, 0, 13},    // 南の大通り。並木道を横切って終わる
	{-13, -1, -4, 0},  // 東の大通り
	{-3, -21, 2, -17}, // 遺跡の広場
}

// rpgPaths は、大通りから分かれる細い道。書き方は firstRoomPaths と同じ
var rpgPaths = [][4]int{
	{1, -5, 6, -5},    // 草原の宝箱の前
	{1, -9, 6, -9},    // 森の宝箱の前
	{-10, 12, -2, 12}, // 並木道の東半分
	{1, 12, 9, 12},    // 並木道の西半分
}

// rpgRivers は、湖から東へ流れて、草原と森を分ける川。ここから北が危険な所になる
var rpgRivers = [][4]int{
	{15, rpgRiverRow, -14, rpgRiverRow},
	{-14, rpgRiverRow, -14, -18},
}

const rpgRiverRow = -7

var rpgLake = lakeCells(16, -11, []string{
	"  ####  ",
	" ###### ",
	"########",
	"########",
	"########", // この左の端 (16, -7) から川が流れ出る
	"########",
	"########",
	"########",
	" ###### ",
})

var (
	rpgTiles   = makeRpgTiles()
	rpgCells   = cellsOf(rpgTiles)
	rpgScenery = makeRpgScenery()
)

func makeRpgTiles() []groundTile {
	areas, lanes, river := rpgAreaCells(), groundLineCells(rpgPaths), groundLineCells(rpgRivers)
	// 大通りの形は、橋の下も道が続いているものとして決める。橋の両側で、道の端が丸まらない
	wide := slices.DeleteFunc(layWideTiles("path", areas, lanes), func(tile groundTile) bool { return river[[2]int{tile.X, tile.Z}] })
	return slices.Concat(wide, layGroundTiles("path", lanes, areas), layGroundTiles("river", river, rpgLake), layLake(rpgLake, river))
}

func rpgAreaCells() map[[2]int]bool {
	cells := map[[2]int]bool{}
	for _, area := range rpgAreas {
		for x := area[0]; x <= area[2]; x++ {
			for z := area[1]; z <= area[3]; z++ {
				cells[[2]int{x, z}] = true
			}
		}
	}
	return cells
}

func cellsOf(tiles []groundTile) map[[2]int]bool {
	cells := make(map[[2]int]bool, len(tiles))
	for _, tile := range tiles {
		cells[[2]int{tile.X, tile.Z}] = true
	}
	return cells
}

// isOnRpgTiles は、道・川・湖のタイルから room マスより近いか
func isOnRpgTiles(x, z, room float64) bool {
	tileAt := func(v float64) int { return int(math.Floor(v / groundTileSize)) }
	for cx := tileAt(x - room); cx <= tileAt(x+room); cx++ {
		for cz := tileAt(z - room); cz <= tileAt(z+room); cz++ {
			if rpgCells[[2]int{cx, cz}] {
				return true
			}
		}
	}
	return false
}
