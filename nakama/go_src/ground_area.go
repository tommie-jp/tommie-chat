package main

import "slices"

// 利用者が敷いた道と川の形。1 枚の幅なら細い道 (ground_tiles.go の groundShapes) で、
// 2×2 枚より広くまとまった所は、広場や池の形 (ground_lake.go の groundLakeShapes) になる。
// 保存するのは「道」「川」の種類だけで、面かどうかは、読むたびにまわりから決める。
// どんな並びでも形が決まり、panic しない。設計は docs/design/60-設計-地面の編集.md の「段階 3」

// groundAreaReach は、1 枚を変えたときに、形の変わりうるタイルまでの距離 (枚)。
// 角が面になるかどうかは斜めの隣でも変わり、細い道の口は、隣のタイルの角で変わる
const groundAreaReach = 2

// groundAreaCorners は、cell の 4 つの角のうち、面になる角 (ビット 0 から 北西・南西・南東・北東)。
// 角が面になるのは、その角を囲む 4 枚のすべてに、同じ種類が敷いてあるとき。has は、その位置に同じ種類があるか
func groundAreaCorners(has func([2]int) bool, cell [2]int) int {
	if !has(cell) {
		return 0
	}
	corners := 0
	for i := range groundDirs {
		a, b := groundDirs[i], groundDirs[(i+1)%4]
		if has([2]int{cell[0] + a[0], cell[1] + a[1]}) && has([2]int{cell[0] + b[0], cell[1] + b[1]}) &&
			has([2]int{cell[0] + a[0] + b[0], cell[1] + a[1] + b[1]}) {
			corners |= 1 << i
		}
	}
	return corners
}

// groundAreaBank は、面の縁のタイル (面になる角が corners) が、まっすぐな岸を向けている辺 (groundDirs の順)。なければ -1。
// 細い道がつながれるのは、この辺だけ (出入り口のあるタイルが SideOpen しかないため)
func groundAreaBank(corners int) int {
	for side := range groundDirs {
		if corners == 1<<((side+1)%4)|1<<((side+2)%4) {
			return side
		}
	}
	return -1
}

// shapeLaidTile は、利用者が敷いた cell のタイルの形と向きを決める。kind は path か river、has は、その位置に同じ種類があるか
func shapeLaidTile(kind string, has func([2]int) bool, cell [2]int) groundTile {
	near := func(i int) [2]int { return [2]int{cell[0] + groundDirs[i][0], cell[1] + groundDirs[i][1]} }
	corners := groundAreaCorners(has, cell)
	if corners == 0 {
		// 細い道。隣も細い道か、面のまっすぐな岸がこちらを向いていれば、つながる
		open := 0
		for i := range groundDirs {
			next := near(i)
			if !has(next) {
				continue
			}
			if c := groundAreaCorners(has, next); c == 0 || groundAreaBank(c) == (i+2)%4 {
				open |= 1 << i
			}
		}
		return shapeGroundTile(kind, cell, open)
	}
	hasGate := false // まっすぐな岸の先が細い道なら、出入り口を開ける
	if bank := groundAreaBank(corners); bank >= 0 {
		hasGate = has(near(bank)) && groundAreaCorners(has, near(bank)) == 0
	}
	for _, shape := range groundLakeShapes {
		for rot := range 4 {
			if turnGroundSides(shape.wet, rot) == corners && (shape.name == "SideOpen") == hasGate {
				return groundTile{X: cell[0], Z: cell[1], Model: slices.Index(groundTileModels, "tile_"+kind+shape.name), Rot: rot}
			}
		}
	}
	// 向かい合う 2 つの角だけが面 (2 つの面が、この 1 枚で斜めに重なる)。合う形がないので、全面にする
	return groundTile{X: cell[0], Z: cell[1], Model: slices.Index(groundTileModels, "tile_"+kind+"Open")}
}

// layLaidTiles は、cells の全部に kind を敷いたときのタイル
func layLaidTiles(kind string, cells map[[2]int]bool) []groundTile {
	tiles := make([]groundTile, 0, len(cells))
	for cell := range cells {
		tiles = append(tiles, shapeLaidTile(kind, func(c [2]int) bool { return cells[c] }, cell))
	}
	sortGroundTiles(tiles)
	return tiles
}
