package main

import (
	"encoding/json"
	"math"
	"reflect"
	"regexp"
	"slices"
	"testing"
)

func TestScenery_SameEveryTime(t *testing.T) {
	if !reflect.DeepEqual(makeScenery(), makeScenery()) {
		t.Error("作るたびに景色が変わる")
	}
}

func sceneryOf(kind string) []sceneryItem {
	found := []sceneryItem{}
	for _, item := range makeScenery() {
		if item.Kind == kind {
			found = append(found, item)
		}
	}
	return found
}

// isGridTree は、全面に格子で立てた木か。開始地点のまわりの木は、ちょうど格子の上には立たない
func isGridTree(tree sceneryItem) bool {
	return math.Mod(tree.X, gridTreeStep) == 0 && math.Mod(tree.Z, gridTreeStep) == 0
}

// 部屋の全面に 50 マスおきに立つ。開始地点と、見本市の場所だけを空ける
func TestScenery_GridTreesCoverTheRoom(t *testing.T) {
	at := map[[2]float64]bool{}
	for _, tree := range sceneryOf("tree") {
		if isGridTree(tree) {
			at[[2]float64{tree.X, tree.Z}] = true
		}
	}
	empty := [][2]float64{}
	for x := -500.0; x <= 500; x += 50 {
		for z := -500.0; z <= 500; z += 50 {
			if !at[[2]float64{x, z}] {
				empty = append(empty, [2]float64{x, z})
			}
		}
	}
	if want := [][2]float64{{0, 0}, {0, 50}, {0, 100}, {0, 150}, {0, 200}}; !reflect.DeepEqual(empty, want) {
		t.Errorf("木のない所 = %v, want %v", empty, want)
	}
	if want := 21*21 - 5; len(at) != want {
		t.Errorf("格子の木 = %d 本, want %d", len(at), want)
	}
}

func TestScenery_FairGroundHoldsTheFair(t *testing.T) {
	for _, item := range kitFair {
		if !isFairGround(item.X, item.Z) {
			t.Errorf("見本の %s (%.1f, %.1f) が、空けてある場所の外にある", item.Model, item.X, item.Z)
		}
	}
}

// 開始地点を中心にした 20 マス四方には、何も置かない。幅のある物は、端もはみ出さない
func TestScenery_StartIsClear(t *testing.T) {
	half := map[string]float64{"campfire": campfireRadius, "well": 0.38, "barrel": 1.75, "rock": 0.51, "fence": 0.5, "sign": 0.15, "lantern": 0.32, "stump": 0.2}
	for _, item := range slices.Concat(makeScenery(), kitFair) {
		reach := half[item.Kind]
		if i := slices.IndexFunc(kitModels, func(m kitModel) bool { return m.name == item.Model }); i >= 0 {
			m := kitModels[i]
			reach = max(-m.minX, m.maxX, -m.minZ, m.maxZ)
		}
		if d := max(math.Abs(item.X), math.Abs(item.Z)) - reach*item.Scale; d < 10 {
			t.Errorf("%s%s (%.1f, %.1f) が開始地点に近すぎる: 端まで %.1f マス", item.Kind, item.Model, item.X, item.Z, d)
		}
	}
}

func TestScenery_TreesAreInRange(t *testing.T) {
	trees := slices.DeleteFunc(sceneryOf("tree"), isGridTree)
	if len(trees) != treeCount {
		t.Fatalf("木の数 = %d, want %d", len(trees), treeCount)
	}
	color := regexp.MustCompile(`^#[0-9a-f]{6}$`)
	blossoms := 0
	for i, tree := range trees {
		if !color.MatchString(tree.Color) {
			t.Errorf("木 %d の色がおかしい: %+v", i, tree)
		}
		if tree.Color == blossomColor {
			blossoms++
		}
		if d := math.Hypot(tree.X, tree.Z); d < 8 || d > 40 {
			t.Errorf("木 %d が範囲の外: 開始地点から %.1f マス", i, d)
		}
		for _, other := range trees[:i] {
			if d := math.Hypot(tree.X-other.X, tree.Z-other.Z); d < 3.4 {
				t.Errorf("木どうしが近すぎる: %.1f マス", d)
			}
		}
	}
	if blossoms != blossomCount {
		t.Errorf("桜色の木 = %d, want %d", blossoms, blossomCount)
	}
}

// ログインした直後の画面に、桜色の木と焚き火が入る。画面は z の小さいほうを向いている
func TestScenery_BlossomAndCampfireAreSeenFromStart(t *testing.T) {
	isSeen := func(item sceneryItem) bool {
		return item.Z < -4 && item.Z > -20 && math.Abs(item.X) < -item.Z*0.6
	}
	seen := 0
	for _, tree := range sceneryOf("tree") {
		if tree.Color == blossomColor && isSeen(tree) {
			seen++
		}
	}
	if seen == 0 {
		t.Error("最初の画面に桜色の木がない")
	}
	fires := sceneryOf("campfire")
	if len(fires) == 0 || !isSeen(fires[0]) {
		t.Errorf("最初の画面に焚き火がない: %+v", fires)
	}
}

func TestScenery_FlowersGrowInClumps(t *testing.T) {
	flowers, fire := sceneryOf("flower"), sceneryOf("campfire")[0]
	if want := flowerCount + gardenRows*gardenColumns; len(flowers) != want {
		t.Fatalf("花の数 = %d, want %d", len(flowers), want)
	}
	colors, byFire := map[string]int{}, 0
	for i, flower := range flowers {
		if isInGarden(flower) {
			continue
		}
		colors[flower.Color]++
		nearest := math.Inf(1)
		for _, tree := range sceneryOf("tree") {
			nearest = math.Min(nearest, math.Hypot(flower.X-tree.X, flower.Z-tree.Z))
		}
		toFire := math.Hypot(flower.X-fire.X, flower.Z-fire.Z)
		if toFire < 1.5 {
			t.Errorf("花 %d が焚き火に近すぎる: %.1f マス", i, toFire)
		}
		if toFire < 4 {
			byFire++
		} else if nearest > 2.5 {
			t.Errorf("花 %d が木からも焚き火からも離れている: %+v", i, flower)
		}
		if nearest < 0.5 {
			t.Errorf("花 %d が幹に埋まっている: %.2f マス", i, nearest)
		}
	}
	if len(colors) != 3 || byFire == 0 {
		t.Errorf("色 = %v, 焚き火のそば = %d 本", colors, byFire)
	}
}

func isInGarden(item sceneryItem) bool {
	return math.Abs(item.X-gardenX) < fenceLength && math.Abs(item.Z-gardenZ) < fenceLength
}

// 花畑は四角い柵で囲み、開始地点の側の 1 枚分を入り口として空ける
func TestScenery_GardenIsFenced(t *testing.T) {
	fences, inside := sceneryOf("fence"), 0
	if len(fences) != 7 {
		t.Errorf("柵の数 = %d", len(fences))
	}
	for i, fence := range fences {
		if d := math.Max(math.Abs(fence.X-gardenX), math.Abs(fence.Z-gardenZ)); math.Abs(d-fenceLength) > 0.01 {
			t.Errorf("柵 %d が花畑のふちにない: %+v", i, fence)
		}
	}
	for _, flower := range sceneryOf("flower") {
		if isInGarden(flower) {
			inside++
		}
	}
	if inside != gardenRows*gardenColumns {
		t.Errorf("花畑の花 = %d 本", inside)
	}
}

func TestScenery_MushroomsGrowByTrees(t *testing.T) {
	mushrooms := sceneryOf("mushroom")
	if len(mushrooms) != mushroomCount {
		t.Fatalf("きのこの数 = %d, want %d", len(mushrooms), mushroomCount)
	}
	for i, mushroom := range mushrooms {
		nearest := math.Inf(1)
		for _, tree := range sceneryOf("tree") {
			nearest = math.Min(nearest, math.Hypot(mushroom.X-tree.X, mushroom.Z-tree.Z))
		}
		if nearest < 0.7 || nearest > 1.5 {
			t.Errorf("きのこ %d と木の距離 = %.2f マス", i, nearest)
		}
	}
}

func TestScenery_EveryKindIsPlaced(t *testing.T) {
	for kind, want := range map[string]int{"rock": rockCount, "well": 1, "lantern": 6, "barrel": 2, "sign": 3} {
		if got := len(sceneryOf(kind)); got != want {
			t.Errorf("%s の数 = %d, want %d", kind, got, want)
		}
	}
	for _, sign := range sceneryOf("sign") {
		if sign.Text == "" {
			t.Errorf("文字のない看板がある: %+v", sign)
		}
	}
}

// アイテムは 10 種類 (ポーションは赤と青)。どれも、開始地点から歩いてすぐの所に 1 つはある
func TestScenery_ItemsAreNearStart(t *testing.T) {
	near := map[string]bool{}
	for _, item := range sceneryOf("item") {
		if item.Model == "" || item.Color != noTint {
			t.Errorf("名前がないか、色が付いている: %+v", item)
		}
		if math.Hypot(item.X, item.Z) < 18 {
			near[item.Model] = true
		}
	}
	if len(near) != 11 {
		t.Errorf("近くにあるアイテム = %v", near)
	}
}

// 巨大なオベリスクは、開始地点から北へまっすぐ見た先に立つ。開始地点と宝箱への道をふさがず、ほかの物とも重ならない
func TestScenery_ObeliskTowersInTheNorth(t *testing.T) {
	found := slices.DeleteFunc(sceneryOf("kit"), func(item sceneryItem) bool { return item.Model != "statue_obelisk" })
	if len(found) != 1 {
		t.Fatalf("オベリスクは 1 本だけのはず: %+v", found)
	}
	obelisk := found[0]
	model := kitModels[slices.IndexFunc(kitModels, func(m kitModel) bool { return m.name == obelisk.Model })]
	if height := model.height * obelisk.Scale; height < 10 {
		t.Errorf("巨大ではない: 高さ %.1f マス", height)
	}
	radius := math.Hypot(model.maxX, model.maxZ) * obelisk.Scale // 角までの距離
	if obelisk.Z > -30 || obelisk.Z < -50 || math.Abs(obelisk.X) > 6 {
		t.Errorf("開始地点から北へまっすぐ見た先にない: (%.1f, %.1f)", obelisk.X, obelisk.Z)
	}
	for _, chest := range treasures {
		if d := distToPath(obelisk.X, obelisk.Z, chest.X, chest.Z); d < radius+1 {
			t.Errorf("%s への道に近すぎる: %.1f マス", chest.ID, d-radius)
		}
	}
	for _, item := range makeScenery() {
		if d := math.Hypot(item.X-obelisk.X, item.Z-obelisk.Z); item != obelisk && d < radius+1 {
			t.Errorf("%s (%.1f, %.1f) がオベリスクに近すぎる", item.Kind, item.X, item.Z)
		}
	}
}

// 大きさのある物どうしが、重なったり埋まったりしない
func TestScenery_NothingOverlaps(t *testing.T) {
	radius := map[string]float64{
		"tree": 0.5, "campfire": 1.0, "well": 1.1, "lantern": 0.3, "barrel": 1.0, "sign": 0.4, "rock": 1.1, "stump": 0.4,
		"mushroom": 0.15, "flower": 0.1, "item": 0.3,
	}
	items := makeScenery()
	for i, a := range items {
		for _, b := range items[:i] {
			if radius[a.Kind] == 0 || radius[b.Kind] == 0 || a.Kind == "flower" && b.Kind == "flower" {
				continue // 柵はつながっていて、花は群れで咲く
			}
			if d := math.Hypot(a.X-b.X, a.Z-b.Z); d < radius[a.Kind]+radius[b.Kind] {
				t.Errorf("%s (%.1f, %.1f) と %s (%.1f, %.1f) が重なる", a.Kind, a.X, a.Z, b.Kind, b.X, b.Z)
			}
		}
	}
}

// 倍率 1 のときの、石の輪の半径 (マス)
const campfireRadius = 0.29

// 小・中・大・特大の順に大きくなり、炎の色はどれも違う
func TestScenery_CampfiresGrowInSize(t *testing.T) {
	fires := sceneryOf("campfire")
	if len(fires) != 4 {
		t.Fatalf("焚き火の数 = %d", len(fires))
	}
	if !reflect.DeepEqual(fires[0], campfire) {
		t.Errorf("小の焚き火が変わった: %+v", fires[0])
	}
	colors := map[string]bool{}
	for i, fire := range fires {
		colors[fire.Color] = true
		if i > 0 && fire.Scale < fires[i-1].Scale*1.3 {
			t.Errorf("焚き火 %d が前の物より十分に大きくない: %.1f 倍", i, fire.Scale)
		}
		if i == 0 {
			continue // 小の周りは、ほかのテストで見ている
		}
		for _, item := range makeScenery() {
			if d := math.Hypot(item.X-fire.X, item.Z-fire.Z); item != fire && d < campfireRadius*fire.Scale+1.5 {
				t.Errorf("焚き火 %d のすぐそばに %s がある: %.1f マス", i, item.Kind, d)
			}
		}
		if d := math.Hypot(fire.X, fire.Z); d < campfireRadius*fire.Scale+5 {
			t.Errorf("焚き火 %d が開始地点に近すぎる: %.1f マス", i, d)
		}
	}
	if len(colors) != len(fires) {
		t.Errorf("炎の色が重なっている: %v", colors)
	}
}

func TestScenery_CampfireHasRoom(t *testing.T) {
	fire := sceneryOf("campfire")[0]
	for _, tree := range sceneryOf("tree") {
		if d := math.Hypot(tree.X-fire.X, tree.Z-fire.Z); d < 4 {
			t.Errorf("木が焚き火に近すぎる: %.1f マス", d)
		}
	}
}

// 切り株は焚き火を囲む。開始地点から歩いてくる側は空けておく
func TestScenery_StumpsSurroundCampfire(t *testing.T) {
	stumps, fire := sceneryOf("stump"), sceneryOf("campfire")[0]
	if len(stumps) < 3 {
		t.Fatalf("切り株の数 = %d", len(stumps))
	}
	entrance := math.Atan2(-fire.Z, -fire.X)
	for i, stump := range stumps {
		dx, dz := stump.X-fire.X, stump.Z-fire.Z
		if d := math.Hypot(dx, dz); d < 1.5 || d > 2.2 {
			t.Errorf("切り株 %d と焚き火の距離 = %.2f マス", i, d)
		}
		if turn := math.Abs(math.Remainder(math.Atan2(dz, dx)-entrance, 2*math.Pi)); turn < 0.9 {
			t.Errorf("切り株 %d が入り口をふさぐ: %.2f ラジアン", i, turn)
		}
		for _, other := range stumps[:i] {
			if d := math.Hypot(stump.X-other.X, stump.Z-other.Z); d < 1.2 {
				t.Errorf("切り株どうしが近すぎる: %.2f マス", d)
			}
		}
		for _, flower := range sceneryOf("flower") {
			if d := math.Hypot(stump.X-flower.X, stump.Z-flower.Z); d < 0.55 {
				t.Errorf("花が切り株 %d に埋まっている: %.2f マス", i, d)
			}
		}
	}
}

// 開始地点から箱までの道と、箱とゾンビの周りには木を置かない
func TestScenery_KeepsTreasuresAndPathsClear(t *testing.T) {
	for _, tree := range append(sceneryOf("tree"), sceneryOf("campfire")...) {
		for _, chest := range treasures {
			room := 4.0
			if chest.Zombie {
				room = zombieLeash + 1
			}
			if d := math.Hypot(tree.X-chest.X, tree.Z-chest.Z); d < room {
				t.Errorf("木が %s に近すぎる: %.1f マス", chest.ID, d)
			}
			for step := 0.0; step <= 1; step += 0.02 {
				if d := math.Hypot(tree.X-chest.X*step, tree.Z-chest.Z*step); d < 2.9 {
					t.Errorf("木が %s への道をふさぐ: %.1f マス", chest.ID, d)
					break
				}
			}
		}
	}
}

// 背の低い物や細い物も、道のまん中には置かない
func TestScenery_PropsStandBesideThePaths(t *testing.T) {
	for _, item := range makeScenery() {
		for _, chest := range treasures {
			if d := distToPath(item.X, item.Z, chest.X, chest.Z); d < 1.5 {
				t.Errorf("%s (%.1f, %.1f) が %s への道の上にある: %.1f マス", item.Kind, item.X, item.Z, chest.ID, d)
			}
		}
	}
}

func TestScenery_RPC(t *testing.T) {
	get := func(payload string) []sceneryItem {
		t.Helper()
		out, err := rpcGetScenery(treasureCtx("u1"), nil, nil, nil, payload)
		if err != nil {
			t.Fatalf("getScenery(%s): %v", payload, err)
		}
		var res struct {
			Items []sceneryItem `json:"items"`
		}
		if err := json.Unmarshal([]byte(out), &res); err != nil {
			t.Fatal(err)
		}
		if res.Items == nil {
			t.Errorf("getScenery(%s) は、ないときも null でなく [] を返すはず: %s", payload, out)
		}
		return res.Items
	}
	if got := get(`{"worldId":0}`); len(got) != len(makeScenery()) {
		t.Errorf("最初の部屋の景色 = %d 個", len(got))
	}
	if got := get(`{"worldId":5}`); len(got) != 0 {
		t.Errorf("ほかの部屋にも景色がある: %d 個", len(got))
	}
	if _, err := rpcGetScenery(treasureCtx("u1"), nil, nil, nil, "{"); err == nil {
		t.Error("壊れた payload を拒否するはず")
	}
}
