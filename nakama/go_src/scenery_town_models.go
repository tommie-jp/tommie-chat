package main

// 町の建物と小物。public/models/town/town.glb に 20 個をまとめてある。向き 0 で、扉のある正面が北 (Z の小さいほう) を向く。
// 景色に使うときは、sceneryItem{Kind: "town", Model: "tavern", Scale: townScale, Color: noTint, ...} のように書く。

const (
	townScale     = 6.0 // 建物と城壁。家の高さが 5.6 マス、城が 24 マスになる
	townPropScale = 5.0 // 武器立てや手押し車などの小物
)

// townBuildings は建物と城壁。見本市で手前の物が奥の物を隠さないよう、低い物から高い物へ並べる。
// 城壁は幅が 2 マスで、中心が原点にある。同じ倍率で、倍率の 2 倍おきに並べるとつながる
var townBuildings = []kitModel{
	{"wall_straight", -1.00, 1.00, -0.40, 0.40, 1.10},
	{"wall_straight_gate", -1.00, 1.00, -0.50, 0.40, 1.42},
	{"home_A", -0.40, 0.40, -0.38, 0.47, 0.93},
	{"blacksmith", -0.63, 0.66, -0.69, 0.56, 0.99},
	{"market", -0.90, 0.90, -0.60, 0.71, 0.98},
	{"home_B", -0.44, 0.44, -0.56, 0.54, 1.28},
	{"tavern", -0.59, 0.58, -0.63, 0.70, 1.40},
	{"windmill", -0.56, 0.57, -0.44, 0.38, 1.46},
	{"church", -0.51, 0.51, -0.60, 0.56, 1.65},
	{"barracks", -0.72, 0.72, -0.85, 0.72, 1.64},
	{"tower_base", -0.46, 0.46, -0.58, 0.53, 1.50},
	{"tower_A", -0.50, 0.50, -0.58, 0.57, 2.19},
	{"castle", -0.99, 0.99, -1.13, 1.13, 3.98},
}

// townProps は、店先や広場に置く小物
var townProps = []kitModel{
	{"sack", -0.05, 0.05, -0.07, 0.09, 0.07},
	{"bucket_water", -0.07, 0.07, -0.07, 0.07, 0.11},
	{"wheelbarrow", -0.12, 0.12, -0.29, 0.21, 0.19},
	{"crate_open", -0.10, 0.23, -0.10, 0.10, 0.21},
	{"weaponrack", -0.10, 0.10, -0.06, 0.07, 0.24},
	{"flag_red", -0.03, 0.03, -0.02, 0.24, 0.28},
	{"target", -0.12, 0.12, -0.04, 0.10, 0.30},
}

// townFairModels は、見本市に並べる町のモデルの全部
func townFairModels() []fairModel {
	models := []fairModel{}
	for _, model := range townProps {
		models = append(models, fairModel{"town", townPropScale, noTint, model})
	}
	for _, model := range townBuildings {
		models = append(models, fairModel{"town", townScale, noTint, model})
	}
	return models
}
