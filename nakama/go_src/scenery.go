package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 景色。最初の部屋に置く飾りで、当たり判定はない。全員に同じ景色を見せるため、置き場所はサーバーが決める。
// 乱数の種を固定してあるので、起動し直しても変わらない。変えたいときは scenerySeed か、下の数を変える。

const scenerySeed = 20270101

type sceneryItem struct {
	Kind  string  `json:"kind"` // 画面側の ScenerySystem が知っている種類
	X     float64 `json:"x"`
	Z     float64 `json:"z"`
	Rot   float64 `json:"rot"`   // 縦の軸まわりの向き (ラジアン)
	Scale float64 `json:"scale"` // 元のモデルに対する倍率
	Color string  `json:"color"` // 木なら葉、花なら花びら、焚き火なら炎の色
}

const (
	treeCount       = 40
	treeModelHeight = 1.176 // 倍率 1 のときの高さ (マス)
	treeMinHeight   = 2.5
	treeMaxHeight   = 4.5
	treeNear        = 8.0 // 開始地点から、これより内側には置かない
	treeFar         = 40.0
	treeGap         = 3.5 // 木どうしの間隔

	blossomColor = "#f4a6c0"
	blossomCount = 4 // 桜色の木。うち 1 本は firstBlossom

	flowerCount    = 60
	flowersByFire  = 3   // 焚き火のそばの花の株。残りは木の根元
	flowerMinScale = 1.7 // 元の高さは 0.29 マス
	flowerMaxScale = 2.5
	flowerGap      = 0.3
)

var (
	treeGreens   = []string{"#5fbf4a", "#4aa043", "#2f7d3a"}
	flowerColors = []string{"#e0443e", "#f5c93b", "#9a6bd8"}

	// campfire と firstBlossom は、ログインした直後の画面に入る所に置く (画面は z の小さいほうを向く)
	campfire     = sceneryItem{Kind: "campfire", X: -4, Z: -7, Scale: 2.4, Color: "#ff7a2a"}
	firstBlossom = sceneryItem{Kind: "tree", X: -2.5, Z: -14.5, Rot: 0.6, Scale: 3.4, Color: blossomColor}
)

// 宝箱までの道と、宝箱や焚き火の周りに空ける幅 (マス)。ゾンビのいる箱は、ゾンビが動く範囲も空ける
const (
	sceneryPathRoom     = 3.0
	sceneryChestRoom    = 4.0
	sceneryCampfireRoom = 4.5
)

var scenery = makeScenery()

func makeScenery() []sceneryItem {
	rng := rand.New(rand.NewPCG(scenerySeed, 0))
	trees := makeTrees(rng)
	return append(append([]sceneryItem{campfire}, trees...), makeFlowers(rng, trees)...)
}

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
			color = treeGreens[rng.IntN(len(treeGreens))]
		}
		trees = append(trees, sceneryItem{
			Kind: "tree", X: round2(x), Z: round2(z), Rot: round2(between(rng, 0, 2*math.Pi)),
			Scale: round2(between(rng, treeMinHeight, treeMaxHeight) / treeModelHeight), Color: color,
		})
	}
	return trees
}

// makeFlowers は、同じ色の花を 3〜7 本ずつ、焚き火のそばと木の根元にまとめて植える
func makeFlowers(rng *rand.Rand, trees []sceneryItem) []sceneryItem {
	flowers := make([]sceneryItem, 0, flowerCount)
	for clump := 0; len(flowers) < flowerCount; clump++ {
		center, near, far := trees[rng.IntN(len(trees))], 0.9, 1.7
		if clump < flowersByFire {
			center, near, far = campfire, 2.0, 2.8
		}
		color := flowerColors[clump%len(flowerColors)]
		side := between(rng, 0, 2*math.Pi)
		for range 3 + rng.IntN(5) {
			angle, dist := side+between(rng, -0.5, 0.5), between(rng, near, far)
			x, z := round2(center.X+dist*math.Cos(angle)), round2(center.Z+dist*math.Sin(angle))
			if len(flowers) == flowerCount || !isApart(flowers, x, z, flowerGap) {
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

// isTreeRoom は、ほかの木、焚き火、宝箱、宝箱までの道から離れているか
func isTreeRoom(trees []sceneryItem, x, z float64) bool {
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
func rpcGetScenery(_ context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, payload string) (string, error) {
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
	}
	out, err := json.Marshal(map[string][]sceneryItem{"items": items})
	if err != nil {
		return "", fmt.Errorf("marshal scenery: %w", err)
	}
	return string(out), nil
}
