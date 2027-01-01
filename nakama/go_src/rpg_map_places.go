package main

import (
	"fmt"
	"math"
	"math/rand/v2"
	"slices"
)

// RPG の形の地図 (rpg_map.go) の飾り。場所ごとの関数に分けてある。
// 町・橋・遺跡の物は土や川の上に置き、ほかの物は道と水を避ける (rpg_map_test.go が確かめる)

const (
	rpgTownClear = 8.0  // 広場のまん中。人が集まる所なので、X も Z もこれより内側には置かない
	rpgTownOuter = 14.0 // ここまでが町。草原の木を生やさない
	rpgLawnRoom  = 1.0  // 草原と森の物が、道や水から空ける幅

	rpgKitScale   = 2.0
	rpgPlankScale = 2.3 // 板 1 枚が 2.3 × 1.2 マスで、厚みは 0.14 マス。歩く人の足が隠れない高さ
	rpgCliffScale = 6.0
)

// 木の葉の色は、落ち着いて見えるよう、この 3 色だけにする。明るい所ほど安全で、暗い所ほど危険
const (
	rpgLeafBright = "#6fbf4a"
	rpgLeafGreen  = "#4fa347"
	rpgLeafDark   = "#2f7a45"
)

var (
	// 木は本数が多いので、描く手間がかからないよう、面の少ない (200 面までの) 種類から選ぶ
	// rpgFieldTrees は草原の木。丸い葉の、どこにでもありそうな形だけにする
	rpgFieldTrees = []string{"tree_default", "tree_oak", "tree_fat", "tree_simple", "tree_small"}
	// rpgForestTrees は森の木。背の高い針葉樹
	rpgForestTrees = []string{"tree_pineTallA", "tree_pineTallB", "tree_pineTallA_detailed", "tree_pineTallB_detailed"}
)

func makeRpgScenery() []sceneryItem {
	rng := rand.New(rand.NewPCG(scenerySeed, 4))
	// 場所を決めた物を先に並べ、木や草は空いた所へ散らす
	items := slices.Concat(
		rpgTown(), rpgTownCamp(), rpgRoadside(), rpgMeadow(), rpgBridge(), rpgForest(), rpgRuins(), rpgFarm(), rpgLakeside(), rpgSouth(),
	)
	items = rpgPlantWild(rng, items)
	return slices.Concat(items, rpgGridTrees(rng, items))
}

func kitAt(model string, x, z, rot, scale float64) sceneryItem {
	return sceneryItem{Kind: "kit", Model: model, X: x, Z: z, Rot: rot, Scale: scale, Color: noTint}
}

func itemAt(model string, x, z, rot, scale float64) sceneryItem {
	return sceneryItem{Kind: "item", Model: model, X: x, Z: z, Rot: rot, Scale: scale, Color: noTint}
}

func propAt(kind string, x, z, rot, scale float64) sceneryItem {
	return sceneryItem{Kind: kind, X: x, Z: z, Rot: rot, Scale: scale, Color: noTint}
}

func townAt(model string, x, z, rot float64) sceneryItem {
	return sceneryItem{Kind: "town", Model: model, X: x, Z: z, Rot: rot, Scale: townScale, Color: noTint}
}

func signAt(text string, x, z, rot float64) sceneryItem {
	return sceneryItem{Kind: "sign", X: x, Z: z, Rot: rot, Scale: 2.6, Color: noTint, Text: text}
}

// boardAt は、大きな掲示板。文はいつも板に書いてあり、画面側の BoardView が描く。
// 更新の前から開いている古い画面は、新しい name を知らず text をそのまま板に書く。name ではなく、読める文を渡す
func boardAt(name, text string, x, z, rot float64) sceneryItem {
	return sceneryItem{Kind: "board", X: x, Z: z, Rot: round2(rot), Scale: 1, Color: noTint, Text: text, Name: name}
}

// boardHalfWidth は、掲示板の中心から端まで。画面側の BoardView の幅と合わせる
const boardHalfWidth = 4.0

// 町から出ていく人に、文の側を向ける向き。rot 0 のモデルは北を向く
const (
	rpgSignNorth = math.Pi      // 北の出口。南を向く
	rpgSignWest  = math.Pi / 2  // 西の出口。東を向く
	rpgSignSouth = 0            // 南の出口
	rpgSignEast  = -math.Pi / 2 // 東の出口
)

// rpgTown は、広場の四隅に、操作の掲示板と井戸・酒場・道具屋・武器屋を置く。まん中と 4 つの出口を空ける。
// 建物は、広場へ正面を向ける (向き 0 で北を向く)。商品は、扉の前をふさがないよう、正面の左右に並べる
func rpgTown() []sceneryItem {
	return []sceneryItem{
		// 北西: 操作の掲示板と井戸。掲示板は、ログインした直後の画面で文が読めるよう、開始地点へ正面を向ける
		boardAt("controls", "あそびかた\n地面をクリック: 歩く\n左ドラッグ: 見まわす\nまずは北の宝箱へ！", 8.8, -11.6, math.Pi-0.3),
		propAt("well", 14.9, -9.4, 0.5, 2.6),
		propAt("barrel", 12, -7.3, 0.3, 0.5),
		kitAt("pot_large", 16.9, -7.6, 0.4, rpgKitScale),
		// 北東: 酒場。ログインした直後の画面に、正面が入る
		townAt("tavern", -12.6, -10.3, round2(math.Pi)),
		kitAt("log_stack", -7.3, -10.8, 0.2, rpgKitScale),
		itemAt("mug", -8.6, -8.4, 0.6, 0.7),
		// 南西: 道具屋
		townAt("market", 13.6, 13.4, 0),
		itemAt("potion_red", 9.6, 8.6, 0, 0.6),
		itemAt("potion_blue", 10.6, 8.4, 0.9, 0.6),
		itemAt("spellbook", 11.8, 8.4, 0.7, 0.8),
		itemAt("key", 15.4, 8.4, 0.5, 0.8),
		itemAt("bomb", 16.6, 8.5, 0, 1),
		itemAt("coin", 17.7, 8.3, 0, 0.9),
		itemAt("coin", 18.3, 8.6, 1, 0.9),
		// 南東: 武器屋
		townAt("blacksmith", -12.4, 12.6, 0),
		itemAt("sword", -10.2, 7.4, 0.3, 0.8),
		itemAt("shield", -9, 7.5, 0.2, 0.8),
		itemAt("staff", -7.8, 8, 0.4, 0.8),
		propAt("barrel", -7.3, 11.4, 1.2, 0.5),
		// 4 つの出口に、行き先の看板
		signAt("rpgNorth", -5.2, -10.8, rpgSignNorth), // 西側は掲示板に隠れる
		signAt("rpgWest", 10.8, -5.2, rpgSignWest),
		signAt("rpgSouth", 5.2, 10.8, rpgSignSouth),
		signAt("rpgEast", -10.8, 5.2, rpgSignEast),
	}
}

// rpgTownCamp は、広場のすぐ北東の焚き火と花畑。ログインした直後の画面に入る
func rpgTownCamp() []sceneryItem {
	const shiftX = -5.0 // 今までの花畑を、焚き火の分だけ東へずらす
	fire := campfire
	fire.X, fire.Z = -8.8, -16.4
	items := []sceneryItem{fire, signAt("campfire", -6, -14.4, rpgSignNorth)}
	for _, item := range slices.Concat(makeFences(), makeGarden(rand.New(rand.NewPCG(scenerySeed, 5)))) {
		item.X = round2(item.X + shiftX)
		items = append(items, item)
	}
	for _, angle := range []float64{2.4, 3.5, -1.6, -0.5} { // 広場から歩いてくる南西の側を空ける
		items = append(items, propAt("stump", round2(fire.X+stumpDist*math.Cos(angle)), round2(fire.Z+stumpDist*math.Sin(angle)), round2(angle), stumpScale))
	}
	blossom := firstBlossom
	blossom.Model = blossomTrees[0]
	blossom.X, blossom.Z = 14.8, -14.6
	opposite := blossom
	opposite.X, opposite.Z, opposite.Model = -9, 18.8, blossomTrees[1]
	return append(items, blossom, opposite)
}

// rpgRoadside は、安全な道の街灯。北の橋から先には置かず、暗くする
func rpgRoadside() []sceneryItem {
	const side = 5.6                                                        // 大通りのまん中から
	toWest, toEast, toNorth, toSouth := math.Pi/2, -math.Pi/2, math.Pi, 0.0 // 灯りを道の側へ伸ばす
	lamps := []sceneryItem{}
	for _, at := range []struct{ x, z, rot float64 }{
		{-side, -13.2, toWest}, {side, -13.2, toEast}, // 町の出口
		{-side, 13.2, toWest}, {side, 13.2, toEast},
		{13.2, -side, toSouth}, {19.8, side, toNorth}, // 井戸のほかは、建物の正面を空けて、その脇に立てる
		{-17.4, -side, toSouth}, {-17.4, side, toNorth},
		{12.5, -15, toNorth}, {22.5, -15, toNorth}, // 草原
		{32, side, toNorth}, {48, -side, toSouth}, // 西
		{-35, -side, toSouth}, {-52, side, toNorth}, // 東
		{side, 26, toEast}, {-side, 38, toWest}, // 南
	} {
		lamps = append(lamps, propAt("lantern", at.x, at.z, round2(at.rot), 0.7))
	}
	return lamps
}

func rpgMeadow() []sceneryItem {
	return []sceneryItem{
		// クエストの掲示板。橋の手前の東側で、町から北へ歩いてくる人に正面を向ける。text は、どの版の画面も知っている名前
		boardAt("plaza", "plaza", -10, -21.8, round2(math.Pi+0.5)),
		signAt("treasure", 5.2, -15.4, rpgSignNorth),
		itemAt("coin", 9.6, -21.3, 0, 0.9),
		itemAt("coin", 10.3, -21.8, 2, 0.9),
		propAt("barrel", 30.5, -18, 2.6, 0.5),
	}
}

// rpgBridge は、北の大通りが川を渡る所。Nature Kit の橋は高さが 1.4 マスになって人が隠れるので、板を並べて平らな橋にする
func rpgBridge() []sceneryItem {
	const middle = (rpgRiverRow + 0.5) * groundTileSize
	items := []sceneryItem{}
	for _, dz := range []float64{-2.4, -1.2, 0, 1.2, 2.4} { // 岸の草の上まで掛ける
		for _, x := range []float64{-2.3, 0, 2.3} {
			items = append(items, kitAt("path_wood", x, round2(middle+dz), 0, rpgPlankScale))
		}
	}
	for _, x := range []float64{-3.4, 3.4} {
		for _, dz := range []float64{-fenceLength, 0, fenceLength} {
			items = append(items, propAt("fence", x, round2(middle+dz), round2(math.Pi/2), fenceLength))
		}
	}
	for _, x := range []float64{-4.8, 4.8} {
		for _, z := range []float64{-23, -29} {
			items = append(items, itemAt("torch", x, z, 0, 1.6))
		}
	}
	return append(items, signAt("rpgDanger", -5, -21.3, rpgSignNorth))
}

// rpgForest は、ゾンビの森の目印。木は rpgPlantWild が生やす
func rpgForest() []sceneryItem {
	return []sceneryItem{
		signAt("zombie", 5.2, -31, rpgSignNorth),
		itemAt("bomb", 30, -33.5, 1, 1),
		kitAt("statue_columnDamaged", -5.8, -46, 0.3, 3),
		kitAt("statue_columnDamaged", 5.8, -52, 0.8, 3),
		kitAt("statue_column", -5.8, -58, 0.1, 3),
		kitAt("log_large", -8, -36, 0.5, rpgKitScale),
		kitAt("stump_old", -7, -40.5, 0.2, rpgKitScale),
		kitAt("stump_old", 7.5, -55.5, 2.2, rpgKitScale),
	}
}

// rpgRuins は、北の大通りの突き当たり。町からも見える高いオベリスクと、その奥の洞窟
func rpgRuins() []sceneryItem {
	tower := obelisk
	tower.X, tower.Z = 0, -74
	items := []sceneryItem{tower, signAt("rpgRuins", 5.4, -61.6, rpgSignNorth)}
	for i, z := range []float64{-66.5, -71, -79, -83.5} {
		for side, x := range []float64{-9, 9} {
			model := "statue_column"
			if (i+side)%2 == 1 {
				model = "statue_columnDamaged"
			}
			items = append(items, kitAt(model, x, z, 0, 4))
		}
	}
	for _, x := range []float64{-6, 6} {
		items = append(items, kitAt("statue_head", x, -84.2, 0, 3))
	}
	// 奥の岩山。まん中が洞窟の入り口で、左右へ行くほど低くする
	items = append(items, kitAt("cliff_blockCave_stone", 0, -91, round2(math.Pi), rpgCliffScale)) // 口は、向き 0 で北を向く
	dark := kitAt("cliff_block_stone", 0.3, -90.2, 0, 3.1)                                        // 口の中を暗くして、入り口だと分かるようにする
	dark.Color = "#1c1c26"
	items = append(items, dark)
	for _, side := range []float64{-1, 1} {
		items = append(items,
			kitAt("cliff_block_stone", side*6.8, -92.5, 0, 7.5), kitAt("cliff_block_stone", side*12.4, -91, 0, 5),
			kitAt("cliff_block_stone", side*16.6, -89.5, 0, 3.4), kitAt("rock_tallA", side*19.8, -88, side*0.6, 3),
		)
	}
	items = append(items, kitAt("cliff_block_stone", 0, -97, 0, 10))
	return append(items, itemAt("torch", -3.4, -86.6, 0, 1.6), itemAt("torch", 3.4, -86.6, 0, 1.6))
}

// rpgFarm は、東の大通りの両側の畑。大通りに面した側に、柵の切れ目 (入り口) を作る
func rpgFarm() []sceneryItem {
	const halfX, halfZ, step = 6.0, 4.0, 2.7
	items := []sceneryItem{}
	for _, field := range []struct {
		x, z  float64
		crop  string
		scale float64
	}{
		{-27, -12, "crops_wheatStageB", 2.6},
		{-43, -12, "crop_pumpkin", 2.8},
		{-27, 12, "crops_cornStageD", 1.7},
		{-43, 12, "crop_carrot", 2.4},
	} {
		for column := -1.5; column <= 1.5; column++ {
			for row := -0.5; row <= 0.5; row++ {
				items = append(items, kitAt(field.crop, round2(field.x+column*step), round2(field.z+row*step), 0, field.scale))
			}
		}
		for x := -halfX + 1; x < halfX; x += fenceLength {
			for _, side := range []float64{-1, 1} {
				isGate := x == 1 && side*field.z < 0
				if !isGate {
					items = append(items, propAt("fence", field.x+x, field.z+side*halfZ, 0, fenceLength))
				}
			}
		}
		for z := -halfZ + 1; z < halfZ; z += fenceLength {
			for _, side := range []float64{-1, 1} {
				items = append(items, propAt("fence", field.x+side*halfX, field.z+z, round2(math.Pi/2), fenceLength))
			}
		}
	}
	return append(items,
		kitAt("tent_detailedClosed", -35, -12.5, 0, 4),
		kitAt("log_stackLarge", -35, 10.5, 0, rpgKitScale),
		propAt("barrel", -35, 13.5, 0.4, 0.5),
		propAt("well", -56.5, 0, 0.5, 2.6),
	)
}

// rpgLakeside は、湖の南の岸。桟橋と、カヌーと、水に浮かぶ睡蓮
func rpgLakeside() []sceneryItem {
	items := []sceneryItem{signAt("rpgLake", 64, -5.2, rpgSignWest)}
	for z := -7.0; z > -15; z -= 1.2 {
		items = append(items, kitAt("path_wood", 84, round2(z), 0, rpgPlankScale))
	}
	for i, at := range [][2]float64{{71, -19}, {73.5, -25}, {80, -17.5}, {88, -21}, {86, -31}, {75, -34}, {81, -38.5}, {70, -29}} {
		model := "lily_large"
		if i%2 == 1 {
			model = "lily_small"
		}
		items = append(items, kitAt(model, at[0], at[1], float64(i), 5))
	}
	return append(items,
		kitAt("canoe", 87, -13.5, 0.2, 3),
		kitAt("canoe", 76, -15, 1.9, 3),
		kitAt("log_large", 72, -5.6, 0, rpgKitScale),
		kitAt("campfire_stones", 75.5, -5.8, 0, rpgKitScale),
	)
}

// rpgSouth は、ヤシの並木道と、大中小のかがり火。大通りと交わる所の木は植えない
func rpgSouth() []sceneryItem {
	palms := slices.DeleteFunc(makePalms(), func(palm sceneryItem) bool { return math.Abs(palm.X) < 2*groundTileSize-1 })
	fires := slices.Clone(bigCampfires)
	for i, at := range [][2]float64{{9, 22}, {-10, 28}, {13, 36}} {
		fires[i].X, fires[i].Z = at[0], at[1]
	}
	return slices.Concat(palms, fires)
}

// rpgPlantWild は、草原と森に、木・花・草・岩・きのこを生やす
func rpgPlantWild(rng *rand.Rand, items []sceneryItem) []sceneryItem {
	tree := func(models []string, colors ...string) func() sceneryItem {
		return func() sceneryItem {
			return sceneryItem{Kind: "tree", Model: models[rng.IntN(len(models))], Color: colors[rng.IntN(len(colors))], Scale: between(rng, 2.6, 3.8)}
		}
	}
	kit := func(low, high float64, models ...string) func() sceneryItem {
		return func() sceneryItem {
			return sceneryItem{Kind: "kit", Model: models[rng.IntN(len(models))], Color: noTint, Scale: between(rng, low, high)}
		}
	}
	rock := func() sceneryItem {
		return sceneryItem{Kind: "rock", Color: rockGrays[rng.IntN(len(rockGrays))], Scale: between(rng, rockMinScale, rockMaxScale)}
	}
	flower := func() sceneryItem {
		return sceneryItem{Kind: "flower", Color: flowerColors[rng.IntN(len(flowerColors))], Scale: between(rng, flowerMinScale, flowerMaxScale)}
	}
	meadow, forest, ruins := rpgRect{-60, -23, 60, 46}, rpgRect{-44, -62, 44, -29}, rpgRect{-30, -96, 30, -62}
	for _, plan := range []struct {
		count int
		in    rpgRect
		gap   float64 // ほかの物の端との間
		make  func() sceneryItem
	}{
		{36, meadow, 2.5, tree(rpgFieldTrees, rpgLeafBright, rpgLeafGreen)},
		{70, forest, 0.6, tree(rpgForestTrees, rpgLeafDark)},
		{14, ruins, 1, tree(rpgForestTrees, rpgLeafDark)},
		{24, meadow, 0.5, kit(2, 2.8, "plant_bush", "plant_bushLarge", "plant_bushDetailed")},
		{30, meadow, 0.3, kit(1.8, 2.6, "grass", "grass_leafs")},
		{70, meadow, 0.3, flower},
		{16, forest, 0.4, rock},
		{16, forest, 0.2, kit(2, 3, "mushroom_tanGroup", "mushroom_redGroup", "mushroom_tanTall")},
		{16, ruins, 0.4, rock},
	} {
		items = rpgScatter(rng, items, plan.count, plan.in, plan.gap, plan.make)
	}
	return items
}

// rpgRect は、散らす範囲
type rpgRect struct{ minX, minZ, maxX, maxZ float64 }

// rpgScatter は、items に count 個を足した並びを返す。道・水・町・宝箱・ほかの物を避ける
func rpgScatter(rng *rand.Rand, items []sceneryItem, count int, in rpgRect, gap float64, make func() sceneryItem) []sceneryItem {
	const maxTries = 200000
	placed := slices.Clone(items)
	for try := 0; len(placed) < len(items)+count; try++ {
		if try == maxTries {
			panic(fmt.Sprintf("rpg map: %+v に %d 個を置く所がない", in, count)) // 起動時に 1 回だけ作るので、テストで分かる
		}
		item := make()
		item.X, item.Z = round2(between(rng, in.minX, in.maxX)), round2(between(rng, in.minZ, in.maxZ))
		item.Rot, item.Scale = round2(between(rng, 0, 2*math.Pi)), round2(item.Scale)
		if isRpgFree(placed, item, gap) {
			placed = append(placed, item)
		}
	}
	return placed
}

func isRpgFree(placed []sceneryItem, item sceneryItem, gap float64) bool {
	reach := reachOf(item)
	if math.Max(math.Abs(item.X), math.Abs(item.Z)) < rpgTownOuter+reach || isOnRpgTiles(item.X, item.Z, reach+rpgLawnRoom) {
		return false
	}
	if isInRpgField(item.X, item.Z, reach) {
		return false
	}
	for _, chest := range treasures {
		room := sceneryChestRoom
		if chest.Zombie {
			room = zombieLeash + 1
		}
		if math.Hypot(item.X-chest.X, item.Z-chest.Z) < room {
			return false
		}
	}
	return !slices.ContainsFunc(placed, func(other sceneryItem) bool {
		return math.Hypot(item.X-other.X, item.Z-other.Z) < reach+reachOf(other)+gap
	})
}

// isInRpgField は、農村の畑の並ぶ所か。柵の中の空いた所に、木や草を生やさない
func isInRpgField(x, z, room float64) bool {
	return x > -50-room && x < -20+room && math.Abs(z) < 17+room
}

// rpgReaches は、倍率 1 のときの、置いた点からいちばん遠い端までの距離。見本市の大きさの表から作る
var rpgReaches = makeRpgReaches()

func makeRpgReaches() map[string]float64 {
	reaches := map[string]float64{"board": boardHalfWidth}
	add := func(key string, m kitModel) { reaches[key] = max(-m.minX, m.maxX, -m.minZ, m.maxZ) }
	for _, model := range slices.Concat(kitModels, townBuildings, townProps) {
		add(model.name, model)
	}
	for _, model := range gameModels() {
		if model.kind == "item" {
			add(model.name, model.kitModel)
		} else if model.kind != "tile" {
			add(model.kind, model.kitModel)
		}
	}
	return reaches
}

// reachOf は、置いた点から、その物の端までの距離 (マス)
func reachOf(item sceneryItem) float64 {
	key := item.Kind
	if item.Model != "" {
		key = item.Model
	}
	return rpgReaches[key] * item.Scale
}

// rpgGridTrees は、地図の外まで続く 50 マスおきの木。全種類の木が、どこかに 1 本はある
func rpgGridTrees(rng *rand.Rand, items []sceneryItem) []sceneryItem {
	greens := []string{rpgLeafBright, rpgLeafGreen, rpgLeafDark}
	trees := slices.DeleteFunc(dealTreeModels(nil, makeGridTrees()), func(tree sceneryItem) bool { return !isRpgFree(items, tree, 0) })
	for i := range trees {
		trees[i].Color = greens[rng.IntN(len(greens))]
	}
	return trees
}
