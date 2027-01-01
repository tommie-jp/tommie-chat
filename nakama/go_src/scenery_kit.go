package main

import (
	"math"
	"slices"
	"strings"
)

// Nature Kit の見本市。使えるモデルを全種類、名前つきで並べる。どれを使うかを選ぶための物なので、テスト用のサーバーだけに出す。
// モデルを景色に使うときは、sceneryItem{Kind: "kit", Model: "tent_smallOpen", ...} を scenery.go の props に足す。

const (
	fairScale = 2.0  // 最初の部屋のほかの飾りと、だいたい同じ縮尺
	fairStart = 46.0 // 手前の端の Z。木のある範囲の外
	fairWidth = 44.0
	fairEnd   = 108.0 // 奥の端の Z。モデルを足して列が増えたら、テストが失敗するので延ばす
	fairRoom  = 4.0   // 見本市のまわりに空ける幅
	fairGap   = 0.8   // となりとのすき間
	fairAisle = 1.8   // 列と列の間の、歩く幅
)

var (
	// natureKitServers は、見本市を出すサーバー (docker compose のプロジェクト名。開発環境は dev)
	natureKitServers = []string{"dev", "mmo-test-tommie-jp"}

	// fairOrder は並べる順。手前の物が奥の物を隠さないよう、低い物から高い物へ並べる
	fairOrder = []string{
		"flower", "mushroom", "grass", "lily", "plant", "crop", "crops", "hanging", "pot", "sign", "campfire", "log", "stump", "canoe", "bed",
		"path", "ground", "platform", "fence", "bridge", "rock", "stone", "tent", "statue", "cactus", "cliff", "tree",
	}

	kitFair = makeKitFair()
)

func hasKitFair(env map[string]string) bool {
	return slices.Contains(natureKitServers, env["SERVER_NAME"])
}

// isFairGround は、見本市を並べる場所か。見本市を出さないサーバーでも景色を同じにするため、いつも空けておく
func isFairGround(x, z float64) bool {
	return math.Abs(x) < fairWidth/2+fairRoom && z > fairStart-fairRoom && z < fairEnd+fairRoom
}

func makeKitFair() []sceneryItem {
	items := []sceneryItem{{Kind: "sign", X: 0, Z: fairStart - 2, Scale: 2.6, Color: noTint, Text: "natureKit"}}
	x, z := 0.0, fairStart
	row := []kitModel{}
	// closeRow は、たまった 1 列を左右の中央にそろえて置き、次の列へ進む
	closeRow := func() {
		front, back := 0.0, 0.0
		for _, model := range row {
			front, back = math.Min(front, model.minZ), math.Max(back, model.maxZ)
		}
		at := -(x - fairGap) / 2
		for _, model := range row {
			left, right := cellOf(model)
			items = append(items, sceneryItem{
				Kind: "kit", Model: model.name, Text: model.name, Scale: fairScale, Color: noTint,
				X: round2(at - left), Z: round2(z - front*fairScale),
			})
			at += right - left + fairGap
		}
		x, z, row = 0, z+(back-front)*fairScale+fairAisle, row[:0]
	}
	for _, model := range sortedForFair() {
		left, right := cellOf(model)
		if x+right-left > fairWidth {
			closeRow()
		}
		row = append(row, model)
		x += right - left + fairGap
	}
	closeRow()
	return items
}

// cellOf は、見本市での左右の幅。名前は置いた点の近くで出るので、形が端に寄ったモデルでも、置いた点を含める
func cellOf(model kitModel) (left, right float64) {
	return math.Min(model.minX, 0) * fairScale, math.Max(model.maxX, 0) * fairScale
}

func sortedForFair() []kitModel {
	group := func(model kitModel) int {
		prefix, _, _ := strings.Cut(model.name, "_")
		return slices.Index(fairOrder, prefix)
	}
	return slices.SortedStableFunc(slices.Values(kitModels), func(a, b kitModel) int { return group(a) - group(b) })
}
