package main

import (
	"fmt"
	"math/rand"
	"reflect"
	"strings"
	"testing"
)

// laidShapes は、絵 (# が敷いた所。書き方は lakeCells と同じ) のとおりに kind を敷いたときの、位置 → 「形 向き」
func laidShapes(kind string, rows []string) map[[2]int]string {
	cells := lakeCells(0, 0, rows)
	got := map[[2]int]string{}
	for _, tile := range layLaidTiles(kind, cells) {
		got[[2]int{tile.X, tile.Z}] = fmt.Sprintf("%s %d", strings.TrimPrefix(groundTileModels[tile.Model], "tile_"+kind), tile.Rot)
	}
	return got
}

// 利用者が敷いた道と川は、1 枚の幅なら細い形、2×2 枚より広くまとまると面の形になる
func TestGroundArea_Shapes(t *testing.T) {
	type shapes = map[[2]int]string
	cases := []struct {
		name string
		kind string
		rows []string
		want shapes
	}{
		{"1 枚は、まわりに何もない道", "path", []string{"#"}, shapes{{0, 0}: "Tile 0"}},
		{"1 列は細い道", "path", []string{"###"}, shapes{{0, 0}: "End 1", {1, 0}: "Straight 1", {2, 0}: "End 3"}},
		{"2×2 枚は、角 4 つの丸い面", "river", []string{"##", "##"}, shapes{
			{0, 0}: "Corner 1", {1, 0}: "Corner 0",
			{0, 1}: "Corner 2", {1, 1}: "Corner 3",
		}},
		{"広い面は、縁と全面", "path", []string{"###", "###", "###"}, shapes{
			{0, 0}: "Corner 1", {1, 0}: "Side 0", {2, 0}: "Corner 0",
			{0, 1}: "Side 1", {1, 1}: "Open 0", {2, 1}: "Side 3",
			{0, 2}: "Corner 2", {1, 2}: "Side 2", {2, 2}: "Corner 3",
		}},
		{"へこんだ角は CornerSmall。まっすぐな岸から出る 1 枚は、出入り口でつながる", "river", []string{" ### ", "#####", "#### "}, shapes{
			{1, 0}: "Corner 1", {2, 0}: "Side 0", {3, 0}: "Corner 0",
			{0, 1}: "Corner 1", {1, 1}: "CornerSmall 2", {2, 1}: "Open 0", {3, 1}: "SideOpen 1", {4, 1}: "EndClosed 3",
			{0, 2}: "Corner 2", {1, 2}: "Side 2", {2, 2}: "Side 2", {3, 2}: "Corner 3",
		}},
		{"面の角に当たる細い川は、出入り口がないので、つながらない", "river", []string{"####", " ###"}, shapes{
			{0, 0}: "Tile 0", {1, 0}: "Corner 1", {2, 0}: "Side 0", {3, 0}: "Corner 0",
			{1, 1}: "Corner 2", {2, 1}: "Side 2", {3, 1}: "Corner 3",
		}},
		{"まっすぐな岸から出る細い道は、その先へ続く", "path", []string{"## ", "###", "## ", "## "}, shapes{
			{0, 0}: "Corner 1", {1, 0}: "Corner 0",
			{0, 1}: "Side 1", {1, 1}: "SideOpen 1", {2, 1}: "End 3",
			{0, 2}: "Side 1", {1, 2}: "Side 3",
			{0, 3}: "Corner 2", {1, 3}: "Corner 3",
		}},
		{"くびれは、2 つの面に分かれる", "river", []string{"##  ", "####", "  ##"}, shapes{
			{0, 0}: "Corner 1", {1, 0}: "Corner 0",
			{0, 1}: "Corner 2", {1, 1}: "Corner 3", {2, 1}: "Corner 1", {3, 1}: "Corner 0",
			{2, 2}: "Corner 2", {3, 2}: "Corner 3",
		}},
		{"2 つの面が 1 枚で斜めに重なる所は、合う形がないので全面にする", "river", []string{"## ", "###", " ##"}, shapes{
			{0, 0}: "Corner 1", {1, 0}: "Corner 0",
			{0, 1}: "Corner 2", {1, 1}: "Open 0", {2, 1}: "Corner 0",
			{1, 2}: "Corner 2", {2, 2}: "Corner 3",
		}},
	}
	for _, c := range cases {
		if got := laidShapes(c.kind, c.rows); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s:\n got %v\nwant %v", c.name, got, c.want)
		}
	}
}

// 最初の部屋の川と湖 (手で決めた並び) も、同じ決まりで同じ形になる
func TestGroundArea_MatchesFirstRoomRiverAndLake(t *testing.T) {
	river := groundLineCells(firstRoomRivers)
	all := map[[2]int]bool{}
	for cell := range river {
		all[cell] = true
	}
	for cell := range firstRoomLake {
		all[cell] = true
	}
	want := append(layGroundTiles("river", river, firstRoomLake), layLake(firstRoomLake, river)...)
	sortGroundTiles(want)
	if got := layLaidTiles("river", all); !reflect.DeepEqual(got, want) {
		t.Errorf("川と湖 = %+v\nwant %+v", got, want)
	}
}

// isDiagonalArea は、向かい合う 2 つの角だけが面の所 (合う形がなく、全面で代える)
func isDiagonalArea(cells map[[2]int]bool, cell [2]int) bool {
	corners := groundAreaCorners(func(c [2]int) bool { return cells[c] }, cell)
	return corners == 0b0101 || corners == 0b1010
}

// どんな並びでも形が決まり (panic しない)、隣り合うタイルの辺が合う
func TestGroundArea_AnyLayoutJoins(t *testing.T) {
	rng := rand.New(rand.NewSource(3))
	const size, rounds = 8, 20000
	wide, diagonal := 0, 0
	for round := range rounds {
		kind := []string{"path", "river"}[round%2]
		cells := map[[2]int]bool{}
		fill := 0.2 + 0.6*rng.Float64() // まばらな並びから、ほぼ埋まった並びまで
		for x := range size {
			for z := range size {
				if rng.Float64() < fill {
					cells[[2]int{x, z}] = true
				}
			}
		}
		tiles := layLaidTiles(kind, cells)
		if len(tiles) != len(cells) {
			t.Fatalf("round %d: %d 枚, want %d 枚", round, len(tiles), len(cells))
		}
		at := map[[2]int]groundTile{}
		isThinOnly := true
		for _, tile := range tiles {
			at[[2]int{tile.X, tile.Z}] = tile
			if _, isArea := lakeCorners(tile); isArea {
				isThinOnly = false
				wide++
			}
		}
		if isThinOnly && !reflect.DeepEqual(tiles, layGroundTiles(kind, cells, nil)) {
			t.Fatalf("round %d: 面のない並びは、細い道だけの決まりと同じ形になるはず", round)
		}
		for _, tile := range tiles {
			cell := [2]int{tile.X, tile.Z}
			if isDiagonalArea(cells, cell) {
				diagonal++
				if groundTileModels[tile.Model] != "tile_"+kind+"Open" {
					t.Fatalf("round %d: %v = %s, want 全面", round, cell, groundTileModels[tile.Model])
				}
				continue
			}
			for i, dir := range groundDirs {
				beside := [2]int{cell[0] + dir[0], cell[1] + dir[1]}
				edge, other := groundEdge(t, tile, i), "草"
				if next, ok := at[beside]; ok {
					if isDiagonalArea(cells, beside) {
						continue
					}
					other = groundEdge(t, next, (i+2)%4)
				}
				if edge != other {
					t.Fatalf("round %d: %v の %s の %d 番目の辺が隣と合わない: %s と %s\n%v", round, cell, groundTileModels[tile.Model], i, edge, other, cells)
				}
			}
		}
	}
	if wide == 0 || diagonal == 0 {
		t.Errorf("面 = %d 枚、斜めに重なる所 = %d 枚。どちらも試せているはず", wide, diagonal)
	}
}

// 面になるかどうかは斜めの隣でも変わり、細い道の口は、2 枚先の変更でも変わる。知らせには、形の変わった所だけが入る
func TestGroundEdit_PatchReachesAreaNeighbors(t *testing.T) {
	w, nk := newGroundRoom(t, 9016, 8), newGroundFake()
	tile := func(x, z int, name string, rot int) [4]int {
		return [4]int{x, z, groundModel("tile_river" + name), rot}
	}

	// 鉤の形の 3 枚と、そこから 1 枚離れた先へ続く川
	mustSetGround(t, nk, w.ID, [3]int{0, 0, groundKindRiver}, [3]int{1, 0, groundKindRiver}, [3]int{0, 1, groundKindRiver},
		[3]int{2, 1, groundKindRiver}, [3]int{3, 1, groundKindRiver})

	// 4 枚目を足すと 2×2 枚の面になり、斜めの (0, 0) も形が変わる。角に当たる (2, 1) は、つながらないまま変わらない
	mustSetGround(t, nk, w.ID, [3]int{1, 1, groundKindRiver})
	want := [][4]int{
		tile(0, 0, "Corner", 1), tile(1, 0, "Corner", 0),
		tile(0, 1, "Corner", 2), tile(1, 1, "Corner", 3),
	}
	if got := lastGroundPatch(t, nk).Tiles; !reflect.DeepEqual(got, want) {
		t.Errorf("面になったときの知らせ = %v\nwant %v", got, want)
	}

	// 面を縦に伸ばすと、(1, 1) がまっすぐな岸になり、2 枚先の (2, 1) がつながる
	mustSetGround(t, nk, w.ID, [3]int{0, 2, groundKindRiver}, [3]int{1, 2, groundKindRiver})
	want = [][4]int{
		tile(0, 1, "Side", 1), tile(1, 1, "SideOpen", 1), tile(2, 1, "Straight", 1),
		tile(0, 2, "Corner", 2), tile(1, 2, "Corner", 3),
	}
	if got := lastGroundPatch(t, nk).Tiles; !reflect.DeepEqual(got, want) {
		t.Errorf("岸がまっすぐになったときの知らせ = %v\nwant %v", got, want)
	}
}
