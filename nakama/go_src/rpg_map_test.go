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

// 画面の上 (-Z) が北なので、東は -X、西は +X。町の出口の看板は、その方位の側に立つ
func TestRpgMap_SignsMatchTheCompass(t *testing.T) {
	ahead := map[string][2]float64{"rpgNorth": {0, -1}, "rpgEast": {-1, 0}, "rpgSouth": {0, 1}, "rpgWest": {1, 0}}
	found := 0
	for _, item := range makeRpgScenery() {
		dir, ok := ahead[item.Text]
		if !ok {
			continue
		}
		found++
		if along := item.X*dir[0] + item.Z*dir[1]; along < 10 {
			t.Errorf("%s の看板が、その方位の出口にない: (%.1f, %.1f)", item.Text, item.X, item.Z)
		}
	}
	if found != len(ahead) {
		t.Errorf("出口の看板 = %d 枚, want %d", found, len(ahead))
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

// 町の三隅に、酒場・道具屋・武器屋が、広場へ正面を向けて建つ。正面に、店を隠す物がない
func TestRpgMap_TownHasShops(t *testing.T) {
	shops := map[string]sceneryItem{}
	for _, item := range rpgScenery {
		if item.Kind == "town" && slices.ContainsFunc(townBuildings, func(m kitModel) bool { return m.name == item.Model }) {
			shops[item.Model] = item
		}
		if strings.HasPrefix(item.Model, "tent_") && math.Max(math.Abs(item.X), math.Abs(item.Z)) < 20 {
			t.Errorf("町にテントが残っている: %+v", item)
		}
	}
	for _, name := range []string{"tavern", "market", "blacksmith"} {
		shop, ok := shops[name]
		if !ok {
			t.Errorf("%s がない", name)
			continue
		}
		frontX, frontZ := -math.Sin(shop.Rot), -math.Cos(shop.Rot) // 向き 0 で、正面は北 (Z の小さいほう)
		if frontX*shop.X+frontZ*shop.Z >= 0 {
			t.Errorf("%s の正面が、広場を向いていない", name)
		}
		_, edge := footprintOf(t, shop)
		for _, item := range rpgScenery {
			ahead := (item.X-shop.X)*frontX + (item.Z-shop.Z)*frontZ - edge
			aside := math.Abs((item.X-shop.X)*frontZ - (item.Z-shop.Z)*frontX)
			if item.Kind != "sign" && item != shop && ahead > -0.5 && ahead < 5 && aside < 0.8+reachOf(item)*0.5 {
				t.Errorf("%s%s (%.1f, %.1f) が %s の正面をふさぐ", item.Kind, item.Model, item.X, item.Z, name)
			}
		}
	}
}

// assertBoardReadable は、掲示板の文の側が (fromX, fromZ) から読める近さと向きで見え、間に文を隠す物がないことを確かめる
func assertBoardReadable(t *testing.T, board sceneryItem, fromX, fromZ float64) {
	t.Helper()
	toX, toZ := board.X-fromX, board.Z-fromZ
	distance := math.Hypot(toX, toZ)
	if distance > 15 {
		t.Errorf("掲示板 %s が遠く、文が読めない: %.1f マス", board.Name, distance)
	}
	frontX, frontZ := -math.Sin(board.Rot), -math.Cos(board.Rot) // 向き 0 で、正面は北 (Z の小さいほう)
	if cos := -(frontX*toX + frontZ*toZ) / distance; cos < 0.9 {
		t.Errorf("掲示板 %s が読む人を向いていない: cos = %.2f", board.Name, cos)
	}
	for _, item := range rpgScenery {
		x, z := item.X-fromX, item.Z-fromZ
		along := (x*toX + z*toZ) / distance
		aside := math.Abs(x*toZ-z*toX) / distance
		isBefore := (item.X-board.X)*frontX+(item.Z-board.Z)*frontZ > 0
		isLow := item.Kind == "campfire" || item.Kind == "stump" // 文より低く、隠さない
		if item != board && !isLow && isBefore && along > 0 && aside < boardHalfWidth*along/distance {
			t.Errorf("%s%s (%.1f, %.1f) が掲示板 %s の文を隠す", item.Kind, item.Model, item.X, item.Z, board.Name)
		}
	}
}

// 操作の掲示板は開始地点から、クエストの掲示板は北の橋へ向かう大通りから読める。
// 画面は、並びの先頭から、ログインのたびに 1 枚ずつ大きく出すので、操作の掲示板を先に並べる
func TestRpgMap_BoardsFaceTheReaders(t *testing.T) {
	boards := slices.DeleteFunc(slices.Clone(rpgScenery), func(item sceneryItem) bool { return item.Kind != "board" })
	if len(boards) != 2 || boards[0].Name != "controls" || boards[1].Name != "plaza" {
		t.Fatalf("掲示板 = %+v, want 操作、クエストの順に 2 枚", boards)
	}
	assertBoardReadable(t, boards[0], 0, 0)
	assertBoardReadable(t, boards[1], 0, -12)
	if south := float64((rpgRiverRow + 1) * groundTileSize); boards[1].Z < south || boards[1].Z > -rpgTownOuter {
		t.Errorf("クエストの掲示板が、町と橋の間にない: z = %.1f", boards[1].Z)
	}
}

// footprintOf は、町の建物の、表にある大きさと、置いた点から正面の端までの距離
func footprintOf(t *testing.T, item sceneryItem) (model kitModel, front float64) {
	t.Helper()
	for _, model := range slices.Concat(townBuildings, townProps) {
		if model.name == item.Model {
			return model, -model.minZ * item.Scale
		}
	}
	t.Fatalf("%s は表にない", item.Model)
	return
}

// 建物は四角く大きいので、丸い広がり (reachOf) ではなく、建っている四角で調べる。ほかの物・大通り・NPC の散歩する所にかからない
func TestRpgMap_BuildingsStandClear(t *testing.T) {
	for _, building := range rpgScenery {
		if building.Kind != "town" {
			continue
		}
		model, _ := footprintOf(t, building)
		sin, cos := math.Sin(building.Rot), math.Cos(building.Rot)
		// 点 (x, z) から、建っている四角までの距離
		distance := func(x, z float64) float64 {
			dx, dz := x-building.X, z-building.Z
			localX, localZ := (dx*cos-dz*sin)/building.Scale, (dx*sin+dz*cos)/building.Scale
			outX := math.Max(0, math.Max(model.minX-localX, localX-model.maxX))
			outZ := math.Max(0, math.Max(model.minZ-localZ, localZ-model.maxZ))
			return math.Hypot(outX, outZ) * building.Scale
		}
		for _, item := range rpgScenery {
			if item != building && distance(item.X, item.Z) < 0.6*reachOf(item) {
				t.Errorf("%s%s (%.1f, %.1f) が %s に重なる", item.Kind, item.Model, item.X, item.Z, building.Model)
			}
		}
		for along := -40.0; along <= 40; along++ { // 大通りのまん中から、土の見える幅まで
			if distance(along, 0) < groundTileSize || distance(0, along) < groundTileSize {
				t.Errorf("%s が大通りにかかる", building.Model)
				break
			}
		}
		for _, npc := range npcDefs {
			if distance(npc.X, npc.Z) < npcStrollRange {
				t.Errorf("%s が %s の散歩する所にかかる", building.Model, npc.Name)
			}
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

// 地図は、本番とテスト版と開発環境に出す。一覧にないサーバーは、前の景色と地面のまま
func TestRpgMap_OnlyOnListedServers(t *testing.T) {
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
	for _, server := range []string{"dev", "mmo-test-tommie-jp", "mmo-tommie-jp"} {
		if items, tiles := get(server); len(items) < len(rpgScenery) || !reflect.DeepEqual(items[:len(rpgScenery)], rpgScenery) || len(tiles) != len(rpgTiles) {
			t.Errorf("%s に RPG の地図が出ない", server)
		}
	}
	for _, server := range []string{"", "unknown"} {
		if items, tiles := get(server); !reflect.DeepEqual(items, scenery) || len(tiles) != len(firstRoomTiles) {
			t.Errorf("%q の景色が変わった", server)
		}
	}
}
