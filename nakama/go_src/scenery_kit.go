package main

import (
	"math"
	"slices"
	"strings"
)

// ローポリモデルの見本市。使えるモデルを全種類、名前つきで並べる。どれを使うかを選ぶための物なので、テスト用のサーバーだけに出す。
// モデルを景色に使うときは、sceneryItem{Kind: "kit", Model: "tent_smallOpen", ...} を scenery.go の props に足す。

const (
	fairScale = 2.0  // 最初の部屋のほかの飾りと、だいたい同じ縮尺
	fairStart = 58.0 // 手前の端の Z。パームツリーの並木道の先
	fairWidth = 44.0
	fairEnd   = 222.0 // 奥の端の Z。モデルを足して列が増えたら、テストが失敗するので延ばす
	fairRoom  = 4.0   // 見本市のまわりに空ける幅
	fairGap   = 0.8   // となりとのすき間
	fairAisle = 1.8   // 列と列の間の、歩く幅
	townGap   = 3.0   // 町の建物は大きいので、間を広く取る
	townAisle = 7.0
)

var (
	// natureKitServers は、見本市を出すサーバー (docker compose のプロジェクト名。開発環境は dev)
	natureKitServers = []string{"dev", "mmo-test-tommie-jp"}

	// manyModelKinds は、1 つの GLB に何種類ものモデルが入っていて、Model で選ぶ種類
	manyModelKinds = []string{"kit", "item", "tile", "town"}

	// fairOrder は、Nature Kit を並べる順。手前の物が奥の物を隠さないよう、低い物から高い物へ並べる。
	// ここにない ground は並べない。部屋の地面とほぼ同じ高さに重なって、ちらつくため
	fairOrder = []string{
		"flower", "mushroom", "grass", "lily", "plant", "crop", "crops", "hanging", "pot", "sign", "campfire", "log", "stump", "canoe", "bed",
		"path", "platform", "fence", "bridge", "rock", "stone", "tent", "statue", "cactus", "cliff", "tree",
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

// makeKitFair は、手前にこのゲームで使っているモデル、その奥に Nature Kit、いちばん奥に背の高い町の建物を並べる
func makeKitFair() []sceneryItem {
	game, back := fairSection("gameModels", gameModels(), fairStart, fairGap, fairAisle)
	kit, back := fairSection("natureKit", natureKitModels(), back+fairAisle*2, fairGap, fairAisle)
	town, _ := fairSection("townModels", townFairModels(), back+townAisle, townGap, townAisle)
	return slices.Concat(game, kit, town)
}

// fairSection は、看板を立て、その奥に models を名前つきで、左右の中央にそろえた列にして並べる。gap はとなりとのすき間、aisle は列の間の幅、back は奥の端の Z
func fairSection(sign string, models []fairModel, start, gap, aisle float64) (items []sceneryItem, back float64) {
	items = []sceneryItem{{Kind: "sign", X: 0, Z: round2(start - 2), Scale: 2.6, Color: noTint, Text: sign}}
	z := start
	for _, row := range fairRows(models, gap) {
		width, minZ, maxZ := -gap, 0.0, 0.0
		for _, model := range row {
			left, right := cellOf(model)
			width += right - left + gap
			minZ, maxZ = math.Min(minZ, model.minZ*model.scale), math.Max(maxZ, model.maxZ*model.scale)
		}
		at := -width / 2
		for _, model := range row {
			left, right := cellOf(model)
			item := sceneryItem{Kind: model.kind, Text: model.name, Scale: model.scale, Color: model.color, X: round2(at - left), Z: round2(z - minZ)}
			if slices.Contains(manyModelKinds, model.kind) {
				item.Model = model.name
			}
			items = append(items, item)
			at += right - left + gap
		}
		back = z + maxZ - minZ
		z = back + aisle
	}
	return items, back
}

// fairRows は、models を順番のまま、fairWidth に収まる列に分ける。種類が変わる所でも列を分ける
func fairRows(models []fairModel, gap float64) [][]fairModel {
	rows := [][]fairModel{}
	x := 0.0
	for i, model := range models {
		left, right := cellOf(model)
		if i == 0 || x+right-left > fairWidth || isNewShelf(models[i-1], model) {
			rows, x = append(rows, nil), 0
		}
		rows[len(rows)-1] = append(rows[len(rows)-1], model)
		x += right - left + gap
	}
	return rows
}

// isNewShelf は、タイル・アイテム・そのほかの境目か
func isNewShelf(before, after fairModel) bool {
	return before.kind != after.kind && (slices.Contains(manyModelKinds, before.kind) || slices.Contains(manyModelKinds, after.kind))
}

// cellOf は、見本市での左右の幅。名前は置いた点の近くで出るので、形が端に寄ったモデルでも、置いた点を含める
func cellOf(model fairModel) (left, right float64) {
	return math.Min(model.minX, 0) * model.scale, math.Max(model.maxX, 0) * model.scale
}

// sortedForFair は、fairOrder にある Nature Kit のモデルを、その順に並べる
func sortedForFair() []kitModel {
	group := func(model kitModel) int {
		prefix, _, _ := strings.Cut(model.name, "_")
		return slices.Index(fairOrder, prefix)
	}
	shown := slices.DeleteFunc(slices.Clone(kitModels), func(model kitModel) bool { return strings.HasPrefix(model.name, "ground_") })
	return slices.SortedStableFunc(slices.Values(shown), func(a, b kitModel) int { return group(a) - group(b) })
}
