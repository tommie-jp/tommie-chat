package main

import (
	"cmp"
	"fmt"
	"math"
	"math/rand/v2"
	"slices"
	"strings"
)

// 木の種類と葉の色。種類は Nature Kit の木の全部で、幹の色は種類ごとに決まっている

var (
	// leafColors は、葉の色の並び。この間の色を 1 本ずつ選ぶ
	leafColors = []string{"#2a7a45", "#3f9d48", "#6fbf4a", "#a9cc4a", "#f0c83c", "#ee8c35", "#d84a35"}

	// blossomTrees は、桜色にする木の種類。いちばん手前の桜 (firstBlossom) から順に使う
	blossomTrees = []string{"tree_detailed", "tree_default", "tree_fat", "tree_plateau"}

	// lowLeafTrees は、葉が地面の近くまである種類。根元の花やきのこを隠すので、花のない、遠くの木に使う
	lowLeafTrees = []string{
		"tree_pineGroundA", "tree_pineGroundB", "tree_pineRoundA", "tree_pineRoundB", "tree_pineRoundC", "tree_pineRoundD",
		"tree_pineSmallA", "tree_pineSmallB", "tree_pineSmallC", "tree_pineSmallD",
	}
)

// dealTreeModels は、木の種類を 1 本ずつ決める。開始地点の近くで全種類を見られるよう、near のあとに far を近い順に並べ、
// 全種類を 1 本ずつ配り終えてから次の回に移る
func dealTreeModels(near, far []sceneryItem) []sceneryItem {
	rng := rand.New(rand.NewPCG(scenerySeed, 2))
	trees := slices.Concat(near, slices.SortedStableFunc(slices.Values(far), func(a, b sceneryItem) int {
		return cmp.Compare(math.Hypot(a.X, a.Z), math.Hypot(b.X, b.Z))
	}))
	others := []string{}
	for _, model := range kitModels {
		if strings.HasPrefix(model.name, "tree_") && !slices.Contains(blossomTrees, model.name) && !slices.Contains(lowLeafTrees, model.name) {
			others = append(others, model.name)
		}
	}
	shuffle := func(models []string) {
		rng.Shuffle(len(models), func(i, j int) { models[i], models[j] = models[j], models[i] })
	}
	shuffle(others)
	deck := slices.Concat(blossomTrees, others, lowLeafTrees)
	for i := range trees {
		if i > 0 && i%len(deck) == 0 {
			shuffle(deck)
		}
		trees[i].Model = deck[i%len(deck)]
	}
	return trees
}

// leafColor は、leafColors の並びの at (0〜1) の所の色
func leafColor(at float64) string {
	pos := at * float64(len(leafColors)-1)
	i := min(int(pos), len(leafColors)-2)
	a, b := rgbOf(leafColors[i]), rgbOf(leafColors[i+1])
	mixed := [3]int{}
	for k := range mixed {
		mixed[k] = int(math.Round(float64(a[k]) + float64(b[k]-a[k])*(pos-float64(i))))
	}
	return fmt.Sprintf("#%02x%02x%02x", mixed[0], mixed[1], mixed[2])
}

func rgbOf(color string) (rgb [3]int) {
	if _, err := fmt.Sscanf(color, "#%02x%02x%02x", &rgb[0], &rgb[1], &rgb[2]); err != nil {
		panic(fmt.Sprintf("scenery: 色 %q を読めない: %v", color, err)) // leafColors は上に書いた物だけ
	}
	return rgb
}
