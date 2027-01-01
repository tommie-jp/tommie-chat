package main

import (
	"math"
	"slices"
	"strings"
	"testing"
)

// 使えるパームツリーの全種類が、原点から南へ 50 マスの道の両側に、向かい合って並ぶ
func TestPalms_LineBothSidesOfTheRoad(t *testing.T) {
	sides := map[float64]map[string]int{-1: {}, 1: {}}
	for _, palm := range makePalms() {
		if palm.Kind != "kit" || palm.Text != "" {
			t.Errorf("景色として置くはず: %+v", palm)
		}
		if d := math.Abs(palm.Z - 50); d < 2.5 || d > 3.5 || math.Abs(palm.X) > 40 {
			t.Errorf("%s (%.1f, %.1f) が道の脇にない", palm.Model, palm.X, palm.Z)
		}
		sides[math.Copysign(1, palm.Z-50)][palm.Model]++
	}
	for _, model := range kitModels {
		if !strings.HasPrefix(model.name, "tree_palm") {
			continue
		}
		for side, kinds := range sides {
			if kinds[model.name] < 2 {
				t.Errorf("%s が、道の片側 (%+.0f) に %d 本しかない", model.name, side, kinds[model.name])
			}
		}
	}
	if len(sides[-1]) != 6 || len(sides[1]) != 6 {
		t.Errorf("種類 = %d と %d, want 6", len(sides[-1]), len(sides[1]))
	}
}

// 木の間は道の端から端まで続き、開始地点からまっすぐ南へ歩くと、木に当たらずに道へ入れる
func TestPalms_RoadRunsBetweenThem(t *testing.T) {
	cells := groundLineCells(firstRoomPaths)
	for x := -10; x < 10; x++ {
		if !cells[[2]int{x, 12}] {
			t.Errorf("(%d, 12) に道がない", x)
		}
	}
	for _, palm := range makePalms() {
		if math.Abs(palm.X) < 2 {
			t.Errorf("%s (%.1f, %.1f) が、南へ歩く筋をふさぐ", palm.Model, palm.X, palm.Z)
		}
	}
}

func TestPalms_KeepClearOfOtherThings(t *testing.T) {
	palms := makePalms()
	for _, palm := range palms {
		if !slices.Contains(scenery, palm) {
			t.Errorf("景色に入っていない: %+v", palm)
		}
		for _, other := range slices.Concat(scenery, kitFair) {
			if d := math.Hypot(other.X-palm.X, other.Z-palm.Z); other != palm && d < 3 {
				t.Errorf("%s (%.1f, %.1f) が %s に近すぎる: %.1f マス", palm.Model, palm.X, palm.Z, other.Kind, d)
			}
		}
	}
}
