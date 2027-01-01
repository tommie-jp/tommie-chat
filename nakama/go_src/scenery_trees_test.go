package main

import (
	"math"
	"slices"
	"strings"
	"testing"
)

// 開始地点に近いほうから 61 本で、Nature Kit の木の全種類がそろう。部屋全体では、どの種類も同じくらいの本数になる
func TestTrees_EveryKindIsNearStart(t *testing.T) {
	trees := sceneryOf("tree")
	slices.SortStableFunc(trees, func(a, b sceneryItem) int {
		return int(math.Hypot(a.X, a.Z)) - int(math.Hypot(b.X, b.Z))
	})
	all, near, count := 0, map[string]bool{}, map[string]int{}
	for _, tree := range trees {
		count[tree.Model]++
		if math.Hypot(tree.X, tree.Z) < 150 {
			near[tree.Model] = true
		}
	}
	for _, model := range kitModels {
		if !strings.HasPrefix(model.name, "tree_") {
			continue
		}
		all++
		if !near[model.name] {
			t.Errorf("%s が開始地点から 150 マス以内にない", model.name)
		}
		if n := count[model.name]; n < len(trees)/61 || n > len(trees)/61+1 {
			t.Errorf("%s = %d 本", model.name, n)
		}
	}
	if all != 61 || len(count) != all {
		t.Errorf("木の種類 = %d, 置いた種類 = %d", all, len(count))
	}
}

// 大きさも色も 1 本ずつ違う。大きさは treeMinScale から treeMaxScale まで、まんべんなくある
func TestTrees_SizesAndColorsVary(t *testing.T) {
	colors, small, large := map[string]bool{}, 0, 0
	trees := sceneryOf("tree")
	for _, tree := range trees {
		colors[tree.Color] = true
		if tree.Scale < treeMinScale || tree.Scale > treeMaxScale {
			t.Errorf("(%.0f, %.0f) の木の倍率 = %.2f", tree.X, tree.Z, tree.Scale)
		}
		if tree.Scale < 2.4 {
			small++
		} else if tree.Scale > 3.4 {
			large++
		}
	}
	if len(colors) < len(trees)/2 || small < len(trees)/6 || large < len(trees)/6 {
		t.Errorf("%d 本のうち、色 = %d 通り, 小さい木 = %d 本, 大きい木 = %d 本", len(trees), len(colors), small, large)
	}
}

// 葉が地面まである木の中に、花やきのこが埋まらない
func TestTrees_LowLeavesDoNotHideFlowers(t *testing.T) {
	low := 0
	for _, tree := range sceneryOf("tree") {
		if !slices.Contains(lowLeafTrees, tree.Model) {
			continue
		}
		low++
		for _, item := range append(sceneryOf("flower"), sceneryOf("mushroom")...) {
			if d := math.Hypot(item.X-tree.X, item.Z-tree.Z); d < 2 {
				t.Errorf("%s が %s に埋まる: %.1f マス", item.Kind, tree.Model, d)
			}
		}
	}
	if low == 0 {
		t.Error("葉が地面まである木がない")
	}
}

func TestLeafColor(t *testing.T) {
	first, last := leafColors[0], leafColors[len(leafColors)-1]
	if got := leafColor(0); got != first {
		t.Errorf("leafColor(0) = %s, want %s", got, first)
	}
	if got := leafColor(1); got != last {
		t.Errorf("leafColor(1) = %s, want %s", got, last)
	}
	if got := leafColor(0.5 / float64(len(leafColors)-1)); got == first || got == leafColors[1] {
		t.Errorf("間の色にならない: %s", got)
	}
}
