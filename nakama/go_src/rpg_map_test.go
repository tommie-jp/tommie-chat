package main

import (
	"context"
	"encoding/json"
	"math"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/heroiclabs/nakama-common/runtime"
)

func TestRpgMap_SameEveryTime(t *testing.T) {
	if !reflect.DeepEqual(makeRpgScenery(), makeRpgScenery()) {
		t.Error("作るたびに景色が変わる")
	}
	if !reflect.DeepEqual(makeRpgTiles(), makeRpgTiles()) {
		t.Error("作るたびに地面が変わる")
	}
}

// 隣り合うタイルの道と川がつながる。大通りと川が接するのは、橋で隠れる所だけ
func TestRpgMap_TilesJoin(t *testing.T) {
	at := map[[2]int]groundTile{}
	for _, tile := range rpgTiles {
		if _, dup := at[[2]int{tile.X, tile.Z}]; dup {
			t.Errorf("(%d, %d) に 2 枚ある", tile.X, tile.Z)
		}
		at[[2]int{tile.X, tile.Z}] = tile
	}
	crossings := 0
	for _, tile := range rpgTiles {
		for i, dir := range groundDirs {
			edge, beside := groundEdge(t, tile, i), "草"
			next, ok := at[[2]int{tile.X + dir[0], tile.Z + dir[1]}]
			if ok {
				beside = groundEdge(t, next, (i+2)%4)
			}
			if edge == beside {
				continue
			}
			if ok && groundKind(tile) != groundKind(next) && (tile.X == -1 || tile.X == 0) && (tile.Z == rpgRiverRow || next.Z == rpgRiverRow) {
				crossings++
				continue
			}
			t.Errorf("(%d, %d) の %s の %d 番目の辺が隣と合わない: %s と %s", tile.X, tile.Z, groundTileModels[tile.Model], i, edge, beside)
		}
	}
	if crossings != 8 { // 2 枚幅の両岸を、道の側と川の側から 1 回ずつ
		t.Errorf("大通りと川の接する辺 = %d, want 8", crossings)
	}
}

// 町から、どの場所へも道の上だけを歩いて行ける (川は橋で渡る)
func TestRpgMap_PathsAreConnected(t *testing.T) {
	cells := rpgAreaCells()
	for cell := range groundLineCells(rpgPaths) {
		cells[cell] = true
	}
	reached, next := map[[2]int]bool{{0, 0}: true}, [][2]int{{0, 0}}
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

// 人が集まる広場のまん中 16 マス四方と、4 つの出口には、何も置かない
func TestRpgMap_TownIsOpen(t *testing.T) {
	for _, item := range slices.Concat(rpgScenery, kitFair) {
		reach := reachOf(item)
		if math.Max(math.Abs(item.X), math.Abs(item.Z))-reach < rpgTownClear-0.8 { // 店先の小物は、端が少しだけ入ってよい
			t.Errorf("%s%s (%.1f, %.1f) が広場のまん中にかかる", item.Kind, item.Model, item.X, item.Z)
		}
		isExit := math.Min(math.Abs(item.X), math.Abs(item.Z)) < groundTileSize && math.Max(math.Abs(item.X), math.Abs(item.Z)) < 20
		if isExit {
			t.Errorf("%s%s (%.1f, %.1f) が町の出口をふさぐ", item.Kind, item.Model, item.X, item.Z)
		}
	}
}

// 大きさのある物どうしが重ならない
func TestRpgMap_NothingOverlaps(t *testing.T) {
	// つながっている物と、群れで咲く花と、広場の隅に寄せて置く物は、形の端ではなく中心の近さだけを見る
	joined := func(item sceneryItem) bool {
		return item.Kind == "fence" || item.Kind == "flower" || item.Model == "path_wood" || strings.HasPrefix(item.Model, "cliff_") || item.Model == "rock_tallA"
	}
	for i, a := range rpgScenery {
		if reachOf(a) == 0 {
			t.Errorf("大きさの分からない物: %+v", a)
		}
		for _, b := range rpgScenery[:i] {
			if joined(a) && joined(b) {
				continue
			}
			near := 0.7 * (reachOf(a) + reachOf(b)) // reachOf は角までの距離で、細い物には大きすぎる
			if joined(a) || joined(b) {
				near = 0.6
			}
			if d := math.Hypot(a.X-b.X, a.Z-b.Z); d < near {
				t.Errorf("%s%s (%.1f, %.1f) と %s%s (%.1f, %.1f) が重なる: %.2f < %.2f", a.Kind, a.Model, a.X, a.Z, b.Kind, b.Model, b.X, b.Z, d, near)
			}
		}
	}
}

// 道と水の上にあるのは、町・橋・遺跡・湖に置いた物だけ
func TestRpgMap_RoadsAreOpen(t *testing.T) {
	onPurpose := slices.Concat(rpgTown(), rpgBridge(), rpgRuins(), rpgLakeside())
	for _, item := range rpgScenery {
		if !slices.Contains(onPurpose, item) && isOnRpgTiles(item.X, item.Z, 0.2) {
			t.Errorf("%s%s (%.1f, %.1f) が道か水の上にある", item.Kind, item.Model, item.X, item.Z)
		}
		// 大通りのまん中 (土の見える幅) は、橋の板のほかに何も置かない。遺跡の塔は突き当たり
		if math.Abs(item.X) < 2 && item.Z < 0 && item.Z > -64 && item.Model != "path_wood" {
			t.Errorf("%s%s (%.1f, %.1f) が北の大通りをふさぐ", item.Kind, item.Model, item.X, item.Z)
		}
	}
	for _, chest := range treasures {
		if isOnRpgTiles(chest.X, chest.Z, 0.8) {
			t.Errorf("%s が道か川にかかる", chest.ID)
		}
		if !isOnRpgTiles(chest.X, chest.Z, 3) {
			t.Errorf("%s のそばに道がない", chest.ID)
		}
	}
}

// ゾンビのいる所は、全部、橋の向こう。手前は安全
func TestRpgMap_RiverSeparatesDanger(t *testing.T) {
	north, south := float64(rpgRiverRow*groundTileSize), float64((rpgRiverRow+1)*groundTileSize)
	for _, chest := range treasures {
		if chest.Zombie && chest.Z+zombieRoam > north {
			t.Errorf("%s のゾンビが、川まで来る", chest.ID)
		}
		if !chest.Zombie && chest.Z < south {
			t.Errorf("%s が川の向こうにある", chest.ID)
		}
	}
}

// 木の色は、緑 3 色と、目印の桜だけ。種類は全部がどこかにある
func TestRpgMap_TreeColorsAreCalm(t *testing.T) {
	blossoms, models := 0, map[string]bool{}
	for _, item := range rpgScenery {
		if item.Kind != "tree" {
			models[item.Model] = true // ヤシは kit
			continue
		}
		models[item.Model] = true
		if item.Color == blossomColor {
			blossoms++
		} else if !slices.Contains([]string{rpgLeafBright, rpgLeafGreen, rpgLeafDark}, item.Color) {
			t.Errorf("木の色 %s は、決めた色にない", item.Color)
		}
		if item.Z < float64(rpgRiverRow*groundTileSize) && item.Z > -62 && math.Abs(item.X) < 44 && item.Color != rpgLeafDark {
			t.Errorf("森の木 (%.1f, %.1f) が暗い緑でない: %s", item.X, item.Z, item.Color)
		}
	}
	if blossoms != 2 {
		t.Errorf("桜 = %d 本, want 2", blossoms)
	}
	for _, model := range slices.Concat(rpgFieldTrees, rpgForestTrees, palmModels, blossomTrees, lowLeafTrees) {
		if !models[model] {
			t.Errorf("%s が 1 本もない", model)
		}
	}
}

// 地図はテスト用のサーバーだけに出す。本番は今までの景色と地面のまま
func TestRpgMap_OnlyOnTestServers(t *testing.T) {
	get := func(server string) (items []sceneryItem, tiles [][4]int) {
		t.Helper()
		ctx := context.WithValue(treasureCtx("u1"), runtime.RUNTIME_CTX_ENV, map[string]string{"SERVER_NAME": server})
		var res struct {
			Items []sceneryItem `json:"items"`
			Tiles [][4]int      `json:"tiles"`
		}
		for _, rpc := range []func() (string, error){
			func() (string, error) { return rpcGetScenery(ctx, nil, nil, nil, `{"worldId":0}`) },
			func() (string, error) { return rpcGetGroundTiles(ctx, nil, nil, nil, `{"worldId":0}`) },
		} {
			out, err := rpc()
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal([]byte(out), &res); err != nil {
				t.Fatal(err)
			}
		}
		return res.Items, res.Tiles
	}
	for _, server := range []string{"dev", "mmo-test-tommie-jp"} {
		if items, tiles := get(server); !reflect.DeepEqual(items[:len(rpgScenery)], rpgScenery) || len(tiles) != len(rpgTiles) {
			t.Errorf("%s に RPG の地図が出ない", server)
		}
	}
	for _, server := range []string{"", "mmo-tommie-jp"} {
		if items, tiles := get(server); !reflect.DeepEqual(items, scenery) || len(tiles) != len(firstRoomTiles) {
			t.Errorf("%q の景色が変わった", server)
		}
	}
}
