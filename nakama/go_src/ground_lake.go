package main

import (
	"fmt"
	"slices"
)

// 湖と広場。広い面を、川か道のタイルの Open (一面が水か土) と、岸の付いた 4 種類で敷く。

// groundLakeShapes は、湖のタイルの形。wet は、向き 0 のときに水のある角 (ビット 0 から 北西・南西・南東・北東)。
// 角と辺は同じ順に並ぶので、向きは turnGroundSides で回せる。モデルの形と合っているかは、画面側の test/ground-tile-view.test.ts が確かめる
var groundLakeShapes = []struct {
	wet  int
	name string
}{
	{0b1111, "Open"},
	{0b1101, "CornerSmall"}, // 角の 1 つだけが岸
	{0b0110, "Side"},        // 北が岸
	{0b1001, "SideOpen"},    // 南が岸で、そのまん中から川が出る
	{0b0100, "Corner"},      // 北と西が岸
}

// lakeCells は、絵 (# が水。右が x の増えるほうで西、下が南。画面とは左右が逆) から、湖のタイルの位置を集める。(x, z) は絵の左上の位置
func lakeCells(x, z int, rows []string) map[[2]int]bool {
	cells := map[[2]int]bool{}
	for dz, row := range rows {
		for dx, c := range row {
			if c == '#' {
				cells[[2]int{x + dx, z + dz}] = true
			}
		}
	}
	return cells
}

// layLake は、cells に湖を敷く。river は湖につながる川で、その出入り口の岸を開ける
func layLake(cells, river map[[2]int]bool) []groundTile {
	return layWideTiles("river", cells, river)
}

// layWideTiles は、cells に広い水面 (kind が river) か土の面 (path) を敷く。lanes はそこにつながる細い川か道。
// 2 枚分の幅がない所は、合うタイルがないので panic する (起動時に作るので、テストで必ず分かる)
func layWideTiles(kind string, cells, lanes map[[2]int]bool) []groundTile {
	tiles := make([]groundTile, 0, len(cells))
	for cell := range cells {
		tiles = append(tiles, shapeWideTile(kind, cells, lanes, cell))
	}
	sortGroundTiles(tiles)
	return tiles
}

func shapeWideTile(kind string, cells, lanes map[[2]int]bool, cell [2]int) groundTile {
	near := func(i int) [2]int { return [2]int{cell[0] + groundDirs[i][0], cell[1] + groundDirs[i][1]} }
	// 角に水があるのは、その角を囲む 4 枚がすべて湖のとき
	wet, sides := 0, 0
	for i := range groundDirs {
		a, b := near(i), near((i+1)%4)
		if cells[a] && cells[b] && cells[[2]int{a[0] + b[0] - cell[0], a[1] + b[1] - cell[1]}] {
			wet |= 1 << i
		}
		if cells[a] {
			sides |= 1 << i
		}
	}
	for _, shape := range groundLakeShapes {
		for rot := range 4 {
			if turnGroundSides(shape.wet, rot) != wet {
				continue
			}
			// 水のある角に触れない辺は岸。その向こうが湖だと、くびれていて、つながるタイルがない
			if sides != wet|turnGroundSides(wet, 3) {
				continue
			}
			gate := slices.IndexFunc(groundDirs[:], func(dir [2]int) bool { return lanes[[2]int{cell[0] + dir[0], cell[1] + dir[1]}] })
			if (shape.name == "SideOpen") != (gate >= 0) {
				continue
			}
			return groundTile{X: cell[0], Z: cell[1], Model: slices.Index(groundTileModels, "tile_"+kind+shape.name), Rot: rot}
		}
	}
	panic(fmt.Sprintf("ground %s: (%d, %d) に合うタイルがない", kind, cell[0], cell[1]))
}
