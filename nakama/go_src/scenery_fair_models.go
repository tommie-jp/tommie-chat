package main

// Nature Kit のほかに、このゲームで使っているモデルの一覧。見本市に並べるための物なので、新しいモデルを足したら、ここにも足す
// (忘れると TestKitFair_ShowsEveryModelFile が失敗する)。

// fairModel は、見本市に並べるモデル 1 つ。実際に使うときと同じ倍率と色で見せる
type fairModel struct {
	kind  string
	scale float64
	color string
	kitModel
}

const (
	fairTileScale = 3.0 // 敷くときは 4 マス四方。見本市は地面のタイルの上に重ねるので、面がちらつかない高さになる倍率にする
	fairItemScale = 0.8
)

// itemModels は、public/models/items/items.glb の中のモデル
var itemModels = []kitModel{
	{"potion_red", -0.37, 0.37, -0.37, 0.37, 0.92},
	{"potion_blue", -0.37, 0.37, -0.37, 0.37, 0.92},
	{"sword", -0.41, 0.41, -0.12, 0.12, 1.89},
	{"shield", -0.46, 0.46, -0.25, 0.25, 0.88},
	{"staff", -0.33, 0.33, -0.15, 0.15, 1.9},
	{"spellbook", -0.29, 0.29, -0.21, 0.21, 0.31},
	{"key", -0.45, 0.45, -0.2, 0.2, 0.16},
	{"coin", -0.18, 0.18, -0.18, 0.18, 0.14},
	{"torch", -0.27, 0.27, -0.28, 0.28, 0.87},
	{"bomb", -0.19, 0.19, -0.18, 0.18, 0.44},
	{"mug", -0.27, 0.27, -0.2, 0.2, 0.56},
}

// sceneryModels は、1 つの GLB に 1 つずつ入っているモデル。名前はファイル名。低い物から高い物へ並べる
var sceneryModels = []fairModel{
	{"mushroom", 2.2, mushroomCaps[0], kitModel{"mushroom", -0.13, 0.14, -0.11, 0.14, 0.25}},
	{"rock", 1.7, rockGrays[0], kitModel{"rock", -0.39, 0.39, -0.51, 0.51, 0.26}},
	{"stump", stumpScale, noTint, kitModel{"stump", -0.2, 0.16, -0.19, 0.19, 0.21}},
	{"campfire", 2.4, campfire.Color, kitModel{"campfire", -0.29, 0.25, -0.26, 0.26, 0.03}},
	{"chest", 0.5, noTint, kitModel{"treasure_chest", -0.85, 0.85, -0.7, 0.75, 1.3}},
	{"flower", 2.1, flowerColors[0], kitModel{"flower", -0.05, 0.1, -0.09, 0.09, 0.24}},
	{"fence", 2, noTint, kitModel{"fence", -0.5, 0.5, -0.03, 0.03, 0.35}},
	{"barrel", 0.5, noTint, kitModel{"barrel", -1.7, 1.75, -0.9, 0.95, 2}},
	{"sign", 2.6, noTint, kitModel{"sign", -0.15, 0.15, -0.05, 0.02, 0.41}},
	{"well", 2.6, noTint, kitModel{"well", -0.34, 0.31, -0.38, 0.38, 0.83}},
	{"lantern", 0.7, noTint, kitModel{"lantern", -0.32, 0.32, -0.22, 1.35, 3.3}},
	{"tree", 3, treeGreens[0], kitModel{"tree_oak", -0.32, 0.32, -0.37, 0.37, 1.18}},
}

// gameModels は、Nature Kit のほかのモデルの全部。見本市に並べる順
func gameModels() []fairModel {
	models := []fairModel{}
	for _, name := range groundTileModels[1:] { // 0 番は、何も敷いていない印
		models = append(models, fairModel{"tile", fairTileScale, noTint, kitModel{name, -0.5, 0.5, -0.5, 0.5, 0.03}})
	}
	for _, model := range itemModels {
		models = append(models, fairModel{"item", fairItemScale, noTint, model})
	}
	return append(models, sceneryModels...)
}

func natureKitModels() []fairModel {
	models := []fairModel{}
	for _, model := range sortedForFair() {
		models = append(models, fairModel{"kit", fairScale, noTint, model})
	}
	return models
}
