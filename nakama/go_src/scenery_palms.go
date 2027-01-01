package main

import "math"

// パームツリーの並木道。原点から南へ 50 マスの東西の道 (firstRoomPaths) の両側に、全種類を順番に並べる

const (
	palmRoadZ    = 50.0 // 道のまん中
	palmRoadHalf = 40.0 // 道の長さの半分。(±50, 50) の木の手前まで
	palmSide     = 2.9  // 道のまん中から木まで。土手は 1.52 マスまで
	palmStep     = 5.0
	palmScale    = 2.5 // 高さ 2.7〜3.8 マス
)

// palmModels は、Nature Kit のパームツリーの全種類。高い木と低い木が交互になるように並べる
var palmModels = []string{"tree_palm", "tree_palmShort", "tree_palmDetailedTall", "tree_palmBend", "tree_palmTall", "tree_palmDetailedShort"}

// makePalms は、道の両側に木を向かい合わせに並べる。向かいには違う種類を植える
func makePalms() []sceneryItem {
	palms := []sceneryItem{}
	for x := palmStep/2 - palmRoadHalf; x < palmRoadHalf; x += palmStep {
		for _, side := range []float64{-1, 1} {
			n := len(palms)
			kind := n / 2
			if side > 0 {
				kind += len(palmModels) / 2
			}
			palms = append(palms, sceneryItem{
				Kind: "kit", Model: palmModels[kind%len(palmModels)], X: x, Z: round2(palmRoadZ + side*palmSide),
				Rot: round2(math.Mod(float64(n)*2.4, 2*math.Pi)), Scale: palmScale, Color: noTint,
			})
		}
	}
	return palms
}

// isPalmRoad は、並木道の上か
func isPalmRoad(x, z float64) bool {
	return math.Abs(x) < palmRoadHalf && math.Abs(z-palmRoadZ) < palmSide
}
