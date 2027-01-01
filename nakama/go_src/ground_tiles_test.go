package main

import (
	"encoding/json"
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

// 隣との並び方ごとに、形と向きが決まる。向き 1 つで、東の辺が北へ回る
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
		{"東だけ", []cell{{0, 0}, {1, 0}}, "tile_pathEnd", 1},
		{"北だけ", []cell{{0, 0}, {0, -1}}, "tile_pathEnd", 2},
		{"西だけ", []cell{{0, 0}, {-1, 0}}, "tile_pathEnd", 3},
		{"南北", []cell{{0, 0}, {0, -1}, {0, 1}}, "tile_pathStraight", 0},
		{"東西", []cell{{0, 0}, {-1, 0}, {1, 0}}, "tile_pathStraight", 1},
		{"南と西", []cell{{0, 0}, {0, 1}, {-1, 0}}, "tile_pathBend", 0},
		{"東と南", []cell{{0, 0}, {1, 0}, {0, 1}}, "tile_pathBend", 1},
		{"北と東", []cell{{0, 0}, {0, -1}, {1, 0}}, "tile_pathBend", 2},
		{"北と西", []cell{{0, 0}, {0, -1}, {-1, 0}}, "tile_pathBend", 3},
		{"北だけない", []cell{{0, 0}, {1, 0}, {0, 1}, {-1, 0}}, "tile_pathSplit", 0},
		{"西だけない", []cell{{0, 0}, {0, -1}, {1, 0}, {0, 1}}, "tile_pathSplit", 1},
		{"四方", []cell{{0, 0}, {0, -1}, {1, 0}, {0, 1}, {-1, 0}}, "tile_pathCross", 0},
		{"斜めはつながない", []cell{{0, 0}, {1, 1}, {-1, -1}}, "tile_pathTile", 0},
	}
	for _, c := range cases {
		cells := map[cell]bool{}
		for _, at := range c.cells {
			cells[at] = true
		}
		for _, tile := range layGroundTiles("path", cells) {
			if tile.X != 0 || tile.Z != 0 {
				continue
			}
			if got := groundTileModels[tile.Model]; got != c.model || tile.Rot != c.rot {
				t.Errorf("%s: %s 向き %d, want %s 向き %d", c.name, got, tile.Rot, c.model, c.rot)
			}
		}
	}
	river := layGroundTiles("river", map[cell]bool{{0, 0}: true, {0, 1}: true})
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

func TestGroundTiles_FirstRoomPathsAndRiversJoin(t *testing.T) {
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
	ends := map[string]int{}
	for _, tile := range tiles {
		sides, joined := openSides(t, tile), 0
		for i, dir := range groundDirs {
			next, ok := at[[2]int{tile.X + dir[0], tile.Z + dir[1]}]
			ok = ok && groundKind(next) == groundKind(tile) // 道と川は、隣り合ってもつながない
			if sides[i] != ok || ok && !openSides(t, next)[(i+2)%4] {
				t.Errorf("(%d, %d) の%sが、%d 番目の辺で隣とつながらない", tile.X, tile.Z, groundKind(tile), i)
			}
			if ok {
				joined++
			}
		}
		if joined == 1 {
			ends[groundKind(tile)]++
		}
	}
	if ends["path"] != 3 {
		t.Errorf("道の行き止まり = %d か所, want 3 (南の端、東の端、ゾンビの手前)", ends["path"])
	}
	if ends["river"] != 2 {
		t.Errorf("川の端 = %d か所, want 2 (東の遠くと、広場の手前)", ends["river"])
	}
	// 開始地点は道のすぐ脇
	if start, ok := at[[2]int{0, 0}]; !ok || !strings.HasSuffix(groundTileModels[start.Model], "Straight") {
		t.Errorf("開始地点の脇を道が通るはず: %+v", start)
	}
}

// distToGroundPath は、道と川のまん中の線と (x, z) との距離 (マス)
func distToGroundPath(t *testing.T, tiles []groundTile, x, z float64) float64 {
	t.Helper()
	nearest := math.Inf(1)
	for _, tile := range tiles {
		half := groundTileSize / 2.0
		cx, cz := float64(tile.X)*groundTileSize+half, float64(tile.Z)*groundTileSize+half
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
