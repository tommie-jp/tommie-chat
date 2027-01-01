package main

import (
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"strings"
	"testing"
)

func TestGroundTiles_ModelNumbersAreUnique(t *testing.T) {
	if groundTileModels[0] != "" {
		t.Errorf("0 番は「何も置かない」のはず: %q", groundTileModels[0])
	}
	seen := map[string]bool{}
	for i, name := range groundTileModels[1:] {
		if !strings.HasPrefix(name, "tile_") || seen[name] {
			t.Errorf("%d 番の名前がおかしいか、重なっている: %q", i+1, name)
		}
		seen[name] = true
	}
}

// 隣との並び方ごとに、形と向きが決まる。向き 1 つで、西の辺が北へ回る
func TestGroundTiles_ShapeFollowsNeighbors(t *testing.T) {
	type cell = [2]int
	cases := []struct {
		name  string
		cells []cell // 先頭のマスを調べる
		model string
		rot   int
	}{
		{"隣がない", []cell{{0, 0}}, "tile_pathTile", 0},
		{"南だけ", []cell{{0, 0}, {0, 1}}, "tile_pathEnd", 0},
		{"西だけ", []cell{{0, 0}, {1, 0}}, "tile_pathEnd", 1},
		{"北だけ", []cell{{0, 0}, {0, -1}}, "tile_pathEnd", 2},
		{"東だけ", []cell{{0, 0}, {-1, 0}}, "tile_pathEnd", 3},
		{"南北", []cell{{0, 0}, {0, -1}, {0, 1}}, "tile_pathStraight", 0},
		{"東西", []cell{{0, 0}, {-1, 0}, {1, 0}}, "tile_pathStraight", 1},
		{"南と東", []cell{{0, 0}, {0, 1}, {-1, 0}}, "tile_pathBend", 0},
		{"西と南", []cell{{0, 0}, {1, 0}, {0, 1}}, "tile_pathBend", 1},
		{"北と西", []cell{{0, 0}, {0, -1}, {1, 0}}, "tile_pathBend", 2},
		{"北と東", []cell{{0, 0}, {0, -1}, {-1, 0}}, "tile_pathBend", 3},
		{"北だけない", []cell{{0, 0}, {1, 0}, {0, 1}, {-1, 0}}, "tile_pathSplit", 0},
		{"東だけない", []cell{{0, 0}, {0, -1}, {1, 0}, {0, 1}}, "tile_pathSplit", 1},
		{"四方", []cell{{0, 0}, {0, -1}, {1, 0}, {0, 1}, {-1, 0}}, "tile_pathCross", 0},
		{"斜めはつながない", []cell{{0, 0}, {1, 1}, {-1, -1}}, "tile_pathTile", 0},
	}
	for _, c := range cases {
		cells := map[cell]bool{}
		for _, at := range c.cells {
			cells[at] = true
		}
		for _, tile := range layGroundTiles("path", cells, nil) {
			if tile.X != 0 || tile.Z != 0 {
				continue
			}
			if got := groundTileModels[tile.Model]; got != c.model || tile.Rot != c.rot {
				t.Errorf("%s: %s 向き %d, want %s 向き %d", c.name, got, tile.Rot, c.model, c.rot)
			}
		}
	}
	river := layGroundTiles("river", map[cell]bool{{0, 0}: true, {0, 1}: true}, nil)
	if len(river) != 2 || groundTileModels[river[0].Model] != "tile_riverEndClosed" {
		t.Errorf("川も同じ決まりで敷けるはず: %+v", river)
	}
}

// openSides は、タイルが隣へつながる辺。groundDirs の順
func openSides(t *testing.T, tile groundTile) [4]bool {
	t.Helper()
	name := strings.TrimSuffix(groundTileModels[tile.Model], "Closed") // EndClosed の口は End と同じ
	for _, shape := range groundShapes {
		if strings.HasSuffix(name, shape.name) {
			open := turnGroundSides(shape.open, tile.Rot)
			return [4]bool{open&1 != 0, open&2 != 0, open&4 != 0, open&8 != 0}
		}
	}
	t.Fatalf("形の分からないタイル: %s", name)
	return [4]bool{}
}

// groundKind は、タイルが道 (path) か川 (river) か
func groundKind(tile groundTile) string {
	if strings.HasPrefix(groundTileModels[tile.Model], "tile_river") {
		return "river"
	}
	return "path"
}

// lakeCorners は、湖か広場のタイルの、水か土のある角 (groundLakeShapes の順)。そのどちらでもなければ ok が false
func lakeCorners(tile groundTile) (wet int, ok bool) {
	for _, shape := range groundLakeShapes {
		if groundTileModels[tile.Model] == "tile_"+groundKind(tile)+shape.name {
			return turnGroundSides(shape.wet, tile.Rot), true
		}
	}
	return 0, false
}

// groundEdge は、タイルの i 番目の辺の形。隣のタイルの同じ辺と、同じ文字になればつながる。湖の岸は、水のある側の角の位置も入れる
func groundEdge(t *testing.T, tile groundTile, i int) string {
	t.Helper()
	wet, isLake := lakeCorners(tile)
	if !isLake {
		if openSides(t, tile)[i] {
			return groundKind(tile) + " 細い"
		}
		return "草"
	}
	corners := [4][2]int{{1, 0}, {1, 1}, {0, 1}, {0, 0}} // 北西・南西・南東・北東
	found := [][2]int{}
	for _, c := range []int{(i + 3) % 4, i} {
		if wet&(1<<c) != 0 {
			found = append(found, [2]int{tile.X + corners[c][0], tile.Z + corners[c][1]})
		}
	}
	switch {
	case len(found) == 2:
		return groundKind(tile) + " 広い"
	case len(found) == 1:
		return fmt.Sprintf("%s の岸 %v", groundKind(tile), found[0])
	case groundTileModels[tile.Model] == "tile_"+groundKind(tile)+"SideOpen":
		return groundKind(tile) + " 細い"
	}
	return "草"
}

func TestGroundTiles_FirstRoomTilesJoin(t *testing.T) {
	tiles := makeFirstRoomTiles()
	if !reflect.DeepEqual(tiles, makeFirstRoomTiles()) {
		t.Error("作るたびに並びが変わる")
	}
	at := map[[2]int]groundTile{}
	for _, tile := range tiles {
		if _, dup := at[[2]int{tile.X, tile.Z}]; dup {
			t.Errorf("(%d, %d) に 2 枚ある", tile.X, tile.Z)
		}
		at[[2]int{tile.X, tile.Z}] = tile
	}
	ends, models := map[string]int{}, map[string]int{}
	for _, tile := range tiles {
		models[groundTileModels[tile.Model]]++
		joined := 0
		for i, dir := range groundDirs {
			edge, beside := groundEdge(t, tile, i), "草"
			if next, ok := at[[2]int{tile.X + dir[0], tile.Z + dir[1]}]; ok {
				beside = groundEdge(t, next, (i+2)%4)
			}
			if edge != beside {
				t.Errorf("(%d, %d) の %s の %d 番目の辺が隣と合わない: %s と %s", tile.X, tile.Z, groundTileModels[tile.Model], i, edge, beside)
			}
			if edge != "草" {
				joined++
			}
		}
		if joined == 1 {
			ends[groundKind(tile)]++
		}
	}
	if ends["path"] != 4 {
		t.Errorf("道の行き止まり = %d か所, want 4 (西の端、ゾンビの手前、並木道の両端)", ends["path"])
	}
	if ends["river"] != 1 {
		t.Errorf("川の端 = %d か所, want 1 (開始地点の西。もう一方は湖)", ends["river"])
	}
	if models["tile_riverSideOpen"] != 1 {
		t.Errorf("湖と川のつなぎ目 = %d か所, want 1", models["tile_riverSideOpen"])
	}
	// 開始地点のまわりには敷かない。端が少しかかるのもだめ
	for _, tile := range tiles {
		x, z := float64(tile.X*groundTileSize), float64(tile.Z*groundTileSize)
		if x < startClear && x+groundTileSize > -startClear && z < startClear && z+groundTileSize > -startClear {
			t.Errorf("(%d, %d) の %s が、開始地点のまわりにかかる", tile.X, tile.Z, groundTileModels[tile.Model])
		}
	}
}

// 道は全部つながっていて、どこからでも、ほかの端まで道の上だけを歩いて行ける
func TestGroundTiles_PathsAreConnected(t *testing.T) {
	cells := groundLineCells(firstRoomPaths)
	start := [2]int{firstRoomPaths[0][0], firstRoomPaths[0][1]}
	reached, next := map[[2]int]bool{start: true}, [][2]int{start}
	for len(next) > 0 {
		cell := next[0]
		next = next[1:]
		for _, dir := range groundDirs {
			beside := [2]int{cell[0] + dir[0], cell[1] + dir[1]}
			if cells[beside] && !reached[beside] {
				reached[beside] = true
				next = append(next, beside)
			}
		}
	}
	if len(reached) != len(cells) {
		t.Errorf("つながっている道 = %d 枚, 全部で %d 枚", len(reached), len(cells))
	}
}

// 湖のタイルは、水のある角で形と向きが決まる
func TestGroundTiles_LakeShapes(t *testing.T) {
	lake := lakeCells(0, 0, []string{
		" ###",
		"####",
		"####",
	})
	got := map[[2]int]string{}
	for _, tile := range layLake(lake, map[[2]int]bool{{4, 1}: true}) {
		got[[2]int{tile.X, tile.Z}] = fmt.Sprintf("%s %d", strings.TrimPrefix(groundTileModels[tile.Model], "tile_river"), tile.Rot)
	}
	want := map[[2]int]string{
		{1, 0}: "Corner 1", {2, 0}: "Side 0", {3, 0}: "Corner 0",
		{0, 1}: "Corner 1", {1, 1}: "CornerSmall 2", {2, 1}: "Open 0", {3, 1}: "SideOpen 1",
		{0, 2}: "Corner 2", {1, 2}: "Side 2", {2, 2}: "Side 2", {3, 2}: "Corner 3",
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("湖 = %v\nwant %v", got, want)
	}
}

// 合うタイルがない形は、崩れたまま敷かずに断る
func TestGroundTiles_LakeRejectsShapesWithoutTiles(t *testing.T) {
	cases := []struct {
		name  string
		rows  []string
		river [2]int
	}{
		{"1 列だけ", []string{"###"}, [2]int{9, 9}},
		{"くびれ", []string{"##  ", "####", "  ##"}, [2]int{9, 9}},
		{"湖の角から出る川", []string{"###", "###"}, [2]int{-1, 0}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			defer func() {
				if recover() == nil {
					t.Error("断るはず")
				}
			}()
			layLake(lakeCells(0, 0, c.rows), map[[2]int]bool{c.river: true})
		})
	}
}

// distToGroundPath は、道と川のまん中の線、または湖と、(x, z) との距離 (マス)
func distToGroundPath(t *testing.T, tiles []groundTile, x, z float64) float64 {
	t.Helper()
	nearest := math.Inf(1)
	for _, tile := range tiles {
		half := groundTileSize / 2.0
		cx, cz := float64(tile.X)*groundTileSize+half, float64(tile.Z)*groundTileSize+half
		if _, isLake := lakeCorners(tile); isLake { // 湖は、タイルの全体を水と見なす
			nearest = math.Min(nearest, math.Hypot(math.Max(math.Abs(x-cx)-half, 0), math.Max(math.Abs(z-cz)-half, 0)))
			continue
		}
		nearest = math.Min(nearest, math.Hypot(x-cx, z-cz))
		for i, open := range openSides(t, tile) {
			if open {
				ex, ez := cx+float64(groundDirs[i][0])*half, cz+float64(groundDirs[i][1])*half
				nearest = math.Min(nearest, distToPath(x-cx, z-cz, ex-cx, ez-cz))
			}
		}
	}
	return nearest
}

// 道と川の溝と土手 (まん中から 1.52 マスまで) に、景色の物も宝箱も載らない
func TestGroundTiles_PathsAvoidSceneryAndTreasures(t *testing.T) {
	tiles := makeFirstRoomTiles()
	for _, item := range makeScenery() {
		room := 1.9
		if item.Kind == "tree" || item.Kind == "rock" || item.Kind == "campfire" {
			room = 2.5
		}
		if d := distToGroundPath(t, tiles, item.X, item.Z); d < room {
			t.Errorf("%s (%.1f, %.1f) が道か川に載る: まん中から %.2f マス", item.Kind, item.X, item.Z, d)
		}
	}
	for _, chest := range treasures {
		if d := distToGroundPath(t, tiles, chest.X, chest.Z); d < 2.5 {
			t.Errorf("%s が道か川に載る: まん中から %.2f マス", chest.ID, d)
		}
	}
	// 手前の 3 つの宝箱は、道のすぐ脇に並ぶ
	for _, chest := range treasures[:3] {
		if d := distToGroundPath(t, tiles, chest.X, chest.Z); d > 5 {
			t.Errorf("%s が道から遠い: %.2f マス", chest.ID, d)
		}
	}
}

func TestGroundTiles_RPC(t *testing.T) {
	type response struct {
		TileSize int      `json:"tileSize"`
		Default  int      `json:"default"`
		Models   []string `json:"models"`
		Tiles    [][4]int `json:"tiles"`
	}
	get := func(payload string) response {
		t.Helper()
		out, err := rpcGetGroundTiles(treasureCtx("u1"), nil, nil, nil, payload)
		if err != nil {
			t.Fatalf("getGroundTiles(%s): %v", payload, err)
		}
		var res response
		if err := json.Unmarshal([]byte(out), &res); err != nil {
			t.Fatal(err)
		}
		if res.Tiles == nil {
			t.Errorf("getGroundTiles(%s) は、ないときも null でなく [] を返すはず: %s", payload, out)
		}
		if res.TileSize != groundTileSize || !reflect.DeepEqual(res.Models, groundTileModels) {
			t.Errorf("getGroundTiles(%s) の大きさか名前の表が違う: %s", payload, out)
		}
		if res.Default <= 0 || res.Default >= len(res.Models) || res.Models[res.Default] != "tile_grass" {
			t.Errorf("getGroundTiles(%s) のデフォルトは、どの部屋でも草のはず: %d 番", payload, res.Default)
		}
		return res
	}
	first, tiles := get(`{"worldId":0}`), makeFirstRoomTiles()
	if len(first.Tiles) != len(tiles) || len(tiles) == 0 {
		t.Fatalf("最初の部屋のタイル = %d 枚, want %d", len(first.Tiles), len(tiles))
	}
	if want := [4]int{tiles[0].X, tiles[0].Z, tiles[0].Model, tiles[0].Rot}; first.Tiles[0] != want {
		t.Errorf("1 枚目 = %v, want %v (x, z, 番号, 向き の順)", first.Tiles[0], want)
	}
	if got := get(`{"worldId":5}`); len(got.Tiles) != 0 {
		t.Errorf("ほかの部屋にもタイルがある: %d 枚", len(got.Tiles))
	}
	if _, err := rpcGetGroundTiles(treasureCtx("u1"), nil, nil, nil, "{"); err == nil {
		t.Error("壊れた payload を拒否するはず")
	}
}
