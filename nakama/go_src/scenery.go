package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"slices"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 景色。最初の部屋に置く飾りで、当たり判定はない。全員に同じ景色を見せるため、置き場所はサーバーが決める。
// 乱数の種を固定してあるので、起動し直しても変わらない。変えたいときは scenerySeed か、下の数を変える。

const scenerySeed = 20270101

type sceneryItem struct {
	Kind  string  `json:"kind"` // 画面側の ScenerySystem が知っている種類
	X     float64 `json:"x"`
	Z     float64 `json:"z"`
	Rot   float64 `json:"rot"`             // 縦の軸まわりの向き (ラジアン)
	Scale float64 `json:"scale"`           // 元のモデルに対する倍率
	Color string  `json:"color"`           // 木なら葉、花なら花びら、焚き火なら炎の色。色を変えられない物は noTint
	Model string  `json:"model,omitempty"` // Kind が kit か tree なら kitModels の、item なら items.glb の、tile なら ground_tiles.glb の中の名前
	Text  string  `json:"text,omitempty"`  // 看板の文の名前 (文そのものは画面側が言語ごとに持つ)。見本市では、近づくと出すモデルの名前。掲示板では、Name の文を知らない画面に出す文そのもの
	Name  string  `json:"name,omitempty"`  // 掲示板の文の名前 (文そのものは画面側が言語ごとに持つ)
}

const (
	treeCount    = 40
	treeMinScale = 1.8 // 元の高さは、種類により 0.9〜2.1 マス
	treeMaxScale = 4.0
	treeNear     = 8.0 // 開始地点から、これより内側には置かない
	treeFar      = 40.0
	treeGap      = 3.5 // 木どうしの間隔

	// 部屋の全面に、格子にそろえて 1 本ずつ立てる木。開始地点のまわりの木 (treeCount) とは別に数える
	gridTreeStep = 50.0  // 木の間隔
	gridTreeFar  = 500.0 // 部屋の端 (512) の手前まで

	blossomColor = "#f4a6c0"
	blossomCount = 4 // 桜色の木。うち 1 本は firstBlossom

	flowerCount    = 60
	flowersByFire  = 3   // 焚き火のそばの花の株。残りは木の根元。花畑の花は別に数える
	flowerMinScale = 1.7 // 元の高さは 0.29 マス
	flowerMaxScale = 2.5
	flowerGap      = 0.3
	flowerRoom     = 1.3 // 切り株や看板など、ほかの物の中心から空ける幅

	stumpDist  = 1.8 // 焚き火からの距離
	stumpScale = 2.2

	// 花畑。柵 2 枚分の四角で、中に花を並べる
	gardenX       = -11.5
	gardenZ       = -17.0
	gardenRows    = 3
	gardenColumns = 5
	fenceLength   = 2.0 // 柵 1 枚の長さ。元のモデルは 1 マス

	mushroomCount    = 18
	mushroomNear     = 0.8 // 木の中心からの距離
	mushroomFar      = 1.2
	mushroomMinScale = 1.8 // 元の高さは 0.25 マス
	mushroomMaxScale = 2.6

	rockCount    = 16
	rockMinScale = 1.2 // 元の高さは 0.26 マス
	rockMaxScale = 2.2
	rockNear     = 11.0 // 開始地点から、これより内側には置かない
	rockGap      = 4.0
	rockPropRoom = 2.5
	rockFireRoom = 5.0 // 大きな焚き火の中心から

	signFacing = 3.14 // 看板の文の側を、開始地点から来る人へ向ける

	noTint = "#ffffff"
)

var (
	flowerColors = []string{"#e0443e", "#f5c93b", "#9a6bd8"}
	mushroomCaps = []string{"#d9433a", "#c98a4b"}
	rockGrays    = []string{"#9a9ca0", "#84878c", "#a9a69c"}

	// campfire と firstBlossom は、ログインした直後の画面に入る所に置く (画面は z の小さいほうを向く)
	campfire     = sceneryItem{Kind: "campfire", X: -6, Z: -17.5, Scale: 2.4, Color: "#ff7a2a"}
	firstBlossom = sceneryItem{Kind: "tree", X: -2.5, Z: -14.5, Rot: 0.6, Scale: 3.4, Color: blossomColor}

	// bigCampfires は、中・大・特大の焚き火。開始地点の後ろの広場に、見比べられるよう並べる。
	// 木や岩はここを避けて作らないので、種や個数を変えて重なったら (テストで分かる)、場所を選び直す
	bigCampfires = []sceneryItem{
		{Kind: "campfire", X: 4, Z: 13, Rot: 0.8, Scale: 3.6, Color: "#2f7bff"},
		{Kind: "campfire", X: -4.5, Z: 14, Rot: 1.9, Scale: 5.4, Color: "#a33cff"},
		{Kind: "campfire", X: 0, Z: 22, Rot: 2.7, Scale: 8, Color: "#ff2a2a"},
	}

	// stumpAngles は、焚き火から見た切り株の方角。開始地点から歩いてくる側を空けて囲む
	stumpAngles = []float64{2.2, 3.25, -1.15, -0.1}

	// props は、置く場所を 1 つずつ決めた物。焚き火の奥に井戸、宝箱への道沿いに街灯、分かれ道に看板
	props = []sceneryItem{
		{Kind: "well", X: -8, Z: -12, Rot: 0.5, Scale: 2.6, Color: noTint},
		{Kind: "barrel", X: -11, Z: -12.5, Rot: 0.3, Scale: 0.5, Color: noTint},
		{Kind: "barrel", X: 22.5, Z: -24.5, Rot: 2.6, Scale: 0.5, Color: noTint},
		{Kind: "lantern", X: -1, Z: -11, Rot: 1.2, Scale: 0.7, Color: noTint},
		{Kind: "lantern", X: -9, Z: -14.3, Rot: 2.6, Scale: 0.7, Color: noTint},
		{Kind: "lantern", X: 0, Z: -19.5, Rot: 1.2, Scale: 0.7, Color: noTint},
		{Kind: "lantern", X: 11.5, Z: -20.2, Rot: 1.2, Scale: 0.7, Color: noTint}, // 東西の道と、ゾンビへの道の角
		{Kind: "lantern", X: 22, Z: -21, Rot: 1.2, Scale: 0.7, Color: noTint},
		{Kind: "lantern", X: -7.8, Z: 13, Rot: 3.1, Scale: 0.7, Color: noTint},
		{Kind: "sign", X: -0.3, Z: -10.5, Rot: signFacing, Scale: 2.6, Color: noTint, Text: "treasure"},
		{Kind: "sign", X: -4.2, Z: -15, Rot: signFacing, Scale: 2.6, Color: noTint, Text: "campfire"},
		{Kind: "sign", X: 11.8, Z: -29.5, Rot: signFacing, Scale: 2.6, Color: noTint, Text: "zombie"},
	}

	// rpgItems は、拾えない飾りの RPG のアイテム。焚き火と井戸の周りに全種類を、遠くの宝箱の近くにも少し置く。
	// 木・花・岩はここを避けて作らないので、種や個数を変えて重なったら (テストで分かる)、場所を選び直す
	rpgItems = []sceneryItem{
		{Kind: "item", Model: "sword", X: -4.2, Z: -11.3, Rot: 0.3, Scale: 0.8, Color: noTint},
		{Kind: "item", Model: "shield", X: -5.2, Z: -11, Rot: 0.2, Scale: 0.8, Color: noTint},
		{Kind: "item", Model: "staff", X: -6.2, Z: -10.5, Rot: 0.4, Scale: 0.8, Color: noTint},
		{Kind: "item", Model: "spellbook", X: -5.2, Z: -12.2, Rot: 0.7, Scale: 0.8, Color: noTint},
		{Kind: "item", Model: "potion_red", X: -6.3, Z: -12.5, Rot: 0, Scale: 0.6, Color: noTint},
		{Kind: "item", Model: "potion_blue", X: -5.7, Z: -13, Rot: 0.9, Scale: 0.6, Color: noTint},
		{Kind: "item", Model: "key", X: -3.2, Z: -12.2, Rot: 0.5, Scale: 0.8, Color: noTint},
		{Kind: "item", Model: "coin", X: -2.9, Z: -10.6, Rot: 0, Scale: 0.9, Color: noTint},
		{Kind: "item", Model: "coin", X: -2.3, Z: -10.7, Rot: 1, Scale: 0.9, Color: noTint},
		{Kind: "item", Model: "torch", X: -9.6, Z: -10.6, Rot: 0, Scale: 1.1, Color: noTint},
		{Kind: "item", Model: "bomb", X: -12.4, Z: -11.5, Rot: 0, Scale: 1, Color: noTint},
		{Kind: "item", Model: "mug", X: -8.4, Z: -16.8, Rot: 2.4, Scale: 0.7, Color: noTint},
		{Kind: "item", Model: "mug", X: -10.1, Z: -11.4, Rot: 0.6, Scale: 0.7, Color: noTint},

		{Kind: "item", Model: "coin", X: 9.2, Z: -23.5, Rot: 0, Scale: 0.9, Color: noTint},
		{Kind: "item", Model: "coin", X: 8.8, Z: -24.1, Rot: 2, Scale: 0.9, Color: noTint},
		{Kind: "item", Model: "torch", X: 10.6, Z: -28.8, Rot: 1, Scale: 1.1, Color: noTint},
		{Kind: "item", Model: "bomb", X: 10.5, Z: -30.2, Rot: 1, Scale: 1, Color: noTint},
	}

	// obelisk は、開始地点から北へまっすぐ見た先に立つ、高さ 13 マスの目印。色は元の灰色に掛かり、藍色になる
	obelisk = sceneryItem{Kind: "kit", Model: "statue_obelisk", X: -3, Z: -43, Scale: 15, Color: "#9286e0"}
)

// 開始地点のまわり (X も Z も -startClear から startClear まで) には、何も置かない。道や川のタイルも敷かない
const (
	startClear     = 10.0
	startCrownRoom = 2.0 // 木の枝や岩の端がはみ出さないように、さらに空ける幅
)

// 宝箱までの道と、宝箱や焚き火の周りに空ける幅 (マス)。ゾンビのいる箱は、ゾンビが動く範囲も空ける
const (
	sceneryPathRoom     = 3.0
	sceneryChestRoom    = 4.0
	sceneryCampfireRoom = 4.5
	sceneryTileRoom     = 0.6  // 道や川のタイルの端から
	sceneryMoveFar      = 12.0 // 道からよける距離の上限
)

var scenery = makeScenery()

func makeScenery() []sceneryItem {
	rng := rand.New(rand.NewPCG(scenerySeed, 0))
	placed := slices.Concat(props, makeStumps(), makeFences())
	trees := besideGroundLines(makeTrees(rng), slices.Concat(placed, bigCampfires))
	flowers := makeFlowers(rng, trees, placed)
	mushrooms := makeMushrooms(rng, trees, flowers)
	rocks := besideGroundLines(makeRocks(trees, placed), slices.Concat(placed, bigCampfires, trees))
	return slices.Concat([]sceneryItem{campfire}, bigCampfires, dealTreeModels(trees, makeGridTrees()), placed, flowers, makeGarden(rng), mushrooms, rocks, rpgItems, []sceneryItem{obelisk}, makePalms())
}

func makeStumps() []sceneryItem {
	stumps := make([]sceneryItem, 0, len(stumpAngles))
	for _, angle := range stumpAngles {
		stumps = append(stumps, sceneryItem{
			Kind: "stump", X: round2(campfire.X + stumpDist*math.Cos(angle)), Z: round2(campfire.Z + stumpDist*math.Sin(angle)),
			Rot: round2(angle), Scale: stumpScale, Color: noTint,
		})
	}
	return stumps
}

// makeFences は、花畑の四方に柵を 2 枚ずつ立てる。開始地点の側の 1 枚は、入り口として省く
func makeFences() []sceneryItem {
	fences := []sceneryItem{}
	for _, side := range []float64{-1, 1} {
		for _, half := range []float64{-0.5, 0.5} {
			along, edge := half*fenceLength, side*fenceLength
			fence := sceneryItem{Kind: "fence", X: gardenX + edge, Z: gardenZ + along, Rot: round2(math.Pi / 2), Scale: fenceLength, Color: noTint}
			fences = append(fences, fence)
			if side > 0 && half > 0 {
				continue
			}
			fence.X, fence.Z, fence.Rot = gardenX+along, gardenZ+edge, 0
			fences = append(fences, fence)
		}
	}
	return fences
}

// makeGarden は、花畑の花を色ごとの列に並べる
func makeGarden(rng *rand.Rand) []sceneryItem {
	flowers := make([]sceneryItem, 0, gardenRows*gardenColumns)
	for row := range gardenRows {
		for column := range gardenColumns {
			flowers = append(flowers, sceneryItem{
				Kind: "flower", X: round2(gardenX + (float64(column)-(gardenColumns-1)/2.0)*0.65 + between(rng, -0.1, 0.1)),
				Z:   round2(gardenZ + (float64(row)-(gardenRows-1)/2.0)*1.1 + between(rng, -0.1, 0.1)),
				Rot: round2(between(rng, 0, 2*math.Pi)), Scale: round2(between(rng, flowerMinScale, flowerMaxScale)),
				Color: flowerColors[row%len(flowerColors)],
			})
		}
	}
	return flowers
}

// makeMushrooms は、木の根元に、花を避けてきのこを生やす。幹に隠れないよう、最初の画面から見て手前の側にする
func makeMushrooms(rng *rand.Rand, trees, flowers []sceneryItem) []sceneryItem {
	mushrooms := make([]sceneryItem, 0, mushroomCount)
	for len(mushrooms) < mushroomCount {
		tree, angle, dist := trees[rng.IntN(len(trees))], between(rng, 0, math.Pi), between(rng, mushroomNear, mushroomFar)
		x, z := round2(tree.X+dist*math.Cos(angle)), round2(tree.Z+dist*math.Sin(angle))
		if isOnGroundLine(x, z) || !isApart(flowers, x, z, 0.4) || !isApart(mushrooms, x, z, 0.5) {
			continue
		}
		mushrooms = append(mushrooms, sceneryItem{
			Kind: "mushroom", X: x, Z: z, Rot: round2(between(rng, 0, 2*math.Pi)),
			Scale: round2(between(rng, mushroomMinScale, mushroomMaxScale)), Color: mushroomCaps[rng.IntN(len(mushroomCaps))],
		})
	}
	return mushrooms
}

// makeRocks は、木のある範囲の空いた所に岩を散らす。乱数を別にしてあるので、花の数や場所を変えても岩は動かない
func makeRocks(trees, placed []sceneryItem) []sceneryItem {
	rng := rand.New(rand.NewPCG(scenerySeed, 3))
	rocks := make([]sceneryItem, 0, rockCount)
	for len(rocks) < rockCount {
		dist, angle := math.Sqrt(between(rng, rockNear*rockNear, treeFar*treeFar)), between(rng, 0, 2*math.Pi)
		x, z := round2(dist*math.Cos(angle)), round2(dist*math.Sin(angle))
		if !isTreeRoom(trees, x, z) || !isApart(rocks, x, z, rockGap) || !isApart(placed, x, z, rockPropRoom) || !isApart(bigCampfires, x, z, rockFireRoom) {
			continue
		}
		rocks = append(rocks, sceneryItem{
			Kind: "rock", X: x, Z: z, Rot: round2(between(rng, 0, 2*math.Pi)),
			Scale: round2(between(rng, rockMinScale, rockMaxScale)), Color: rockGrays[rng.IntN(len(rockGrays))],
		})
	}
	return rocks
}

// makeTrees は、開始地点のまわりの木の場所・大きさ・色を決める。種類は dealTreeModels が決める
func makeTrees(rng *rand.Rand) []sceneryItem {
	trees := make([]sceneryItem, 0, treeCount)
	trees = append(trees, firstBlossom)
	for len(trees) < treeCount {
		// 面積あたりの本数を、遠くでも近くでも同じにする
		dist := math.Sqrt(between(rng, treeNear*treeNear, treeFar*treeFar))
		angle := between(rng, 0, 2*math.Pi)
		x, z := dist*math.Cos(angle), dist*math.Sin(angle)
		if !isTreeRoom(trees, x, z) {
			continue
		}
		color := blossomColor
		if len(trees) >= blossomCount {
			color = leafColor(rng.Float64())
		}
		trees = append(trees, sceneryItem{
			Kind: "tree", X: round2(x), Z: round2(z), Rot: round2(between(rng, 0, 2*math.Pi)),
			Scale: round2(between(rng, treeMinScale, treeMaxScale)), Color: color,
		})
	}
	return trees
}

// makeGridTrees は、部屋の全面に gridTreeStep マスおきに木を立てる。開始地点と、並木道と、見本市の場所は空ける。
// 乱数を別にしてあるので、間隔や範囲を変えても、ほかの景色は動かない
func makeGridTrees() []sceneryItem {
	rng := rand.New(rand.NewPCG(scenerySeed, 1))
	trees := []sceneryItem{}
	for x := -gridTreeFar; x <= gridTreeFar; x += gridTreeStep {
		for z := -gridTreeFar; z <= gridTreeFar; z += gridTreeStep {
			tree := sceneryItem{
				Kind: "tree", X: x, Z: z, Rot: round2(between(rng, 0, 2*math.Pi)),
				Scale: round2(between(rng, treeMinScale, treeMaxScale)), Color: leafColor(rng.Float64()),
			}
			if x == 0 && z == 0 || isFairGround(x, z) || isPalmRoad(x, z) {
				continue
			}
			trees = append(trees, tree)
		}
	}
	return trees
}

// makeFlowers は、同じ色の花を 3〜7 本ずつ、焚き火のそばと木の根元にまとめて植える
func makeFlowers(rng *rand.Rand, trees, placed []sceneryItem) []sceneryItem {
	flowers := make([]sceneryItem, 0, flowerCount)
	for clump := 0; len(flowers) < flowerCount; clump++ {
		center, near, far := trees[rng.IntN(len(trees))], 0.9, 1.7
		if clump < flowersByFire {
			center, near, far = campfire, 2.6, 3.3
		}
		color := flowerColors[clump%len(flowerColors)]
		side := between(rng, 0, 2*math.Pi)
		for range 3 + rng.IntN(5) {
			angle, dist := side+between(rng, -0.5, 0.5), between(rng, near, far)
			x, z := round2(center.X+dist*math.Cos(angle)), round2(center.Z+dist*math.Sin(angle))
			if len(flowers) == flowerCount || isOnGroundLine(x, z) || !isApart(flowers, x, z, flowerGap) || !isApart(placed, x, z, flowerRoom) {
				continue
			}
			flowers = append(flowers, sceneryItem{
				Kind: "flower", X: x, Z: z, Rot: round2(between(rng, 0, 2*math.Pi)),
				Scale: round2(between(rng, flowerMinScale, flowerMaxScale)), Color: color,
			})
		}
	}
	return flowers
}

func between(rng *rand.Rand, low, high float64) float64 {
	return low + rng.Float64()*(high-low)
}

func isApart(items []sceneryItem, x, z, gap float64) bool {
	for _, item := range items {
		if math.Hypot(x-item.X, z-item.Z) < gap {
			return false
		}
	}
	return true
}

// besideGroundLines は、道や川の上に来た木や岩を、いちばん近い空いた所へよける。
// 場所を選び直すと後の乱数がずれて全部の木が動くので、じゃまな物だけを動かす
func besideGroundLines(items []sceneryItem, others []sceneryItem) []sceneryItem {
	moved := slices.Clone(items)
	for i, item := range moved {
		if !isOnGroundLine(item.X, item.Z) {
			continue
		}
		rest := slices.Concat(others, moved[:i], moved[i+1:])
		x, z, ok := nearestRoom(item, rest)
		if !ok {
			panic(fmt.Sprintf("scenery: %s (%.1f, %.1f) を道からよける所がない", item.Kind, item.X, item.Z)) // 起動時に 1 回だけ作るので、テストで分かる
		}
		moved[i].X, moved[i].Z = x, z
	}
	return moved
}

func nearestRoom(item sceneryItem, rest []sceneryItem) (x, z float64, ok bool) {
	const step, directions = 0.5, 16
	for dist := step; dist <= sceneryMoveFar; dist += step {
		for turn := range directions {
			angle := float64(turn) * 2 * math.Pi / directions
			x, z = round2(item.X+dist*math.Cos(angle)), round2(item.Z+dist*math.Sin(angle))
			if !isOnGroundLine(x, z) && isTreeRoom(rest, x, z) {
				return x, z, true
			}
		}
	}
	return 0, 0, false
}

// isOnGroundLine は、道か川のタイルの上か、そのすぐ脇か
func isOnGroundLine(x, z float64) bool {
	for _, lines := range [][][4]int{firstRoomPaths, firstRoomRivers} {
		for cell := range groundLineCells(lines) {
			dx, dz := x-(float64(cell[0])+0.5)*groundTileSize, z-(float64(cell[1])+0.5)*groundTileSize
			if math.Max(math.Abs(dx), math.Abs(dz)) < groundTileSize/2+sceneryTileRoom {
				return true
			}
		}
	}
	return false
}

// isTreeRoom は、開始地点のまわり、ほかの木、焚き火、宝箱、宝箱までの道から離れているか
func isTreeRoom(trees []sceneryItem, x, z float64) bool {
	if math.Max(math.Abs(x), math.Abs(z)) < startClear+startCrownRoom {
		return false
	}
	if !isApart(trees, x, z, treeGap) || math.Hypot(x-campfire.X, z-campfire.Z) < sceneryCampfireRoom {
		return false
	}
	for _, chest := range treasures {
		room := sceneryChestRoom
		if chest.Zombie {
			room = zombieLeash + 1
		}
		if math.Hypot(x-chest.X, z-chest.Z) < room || distToPath(x, z, chest.X, chest.Z) < sceneryPathRoom {
			return false
		}
	}
	return true
}

// distToPath は、開始地点 (0, 0) から (toX, toZ) までまっすぐ引いた道と、(x, z) との距離
func distToPath(x, z, toX, toZ float64) float64 {
	t := (x*toX + z*toZ) / (toX*toX + toZ*toZ)
	t = math.Max(0, math.Min(1, t))
	return math.Hypot(x-toX*t, z-toZ*t)
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

// rpcGetScenery は、部屋に置く飾りの一覧を返す。payload: {"worldId": N}
func rpcGetScenery(ctx context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetScenery")()
	var req struct {
		WorldID int `json:"worldId"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	items := []sceneryItem{} // ないときも null でなく [] にする
	if req.WorldID == 0 {
		items = scenery
		env, _ := ctx.Value(runtime.RUNTIME_CTX_ENV).(map[string]string)
		if hasRpgMap(env) {
			items = rpgScenery
		}
		if hasKitFair(env) {
			items = slices.Concat(items, kitFair)
		}
	}
	out, err := json.Marshal(map[string][]sceneryItem{"items": items})
	if err != nil {
		return "", fmt.Errorf("marshal scenery: %w", err)
	}
	return string(out), nil
}
