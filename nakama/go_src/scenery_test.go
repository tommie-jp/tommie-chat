package main

import (
	"encoding/json"
	"math"
	"reflect"
	"regexp"
	"testing"
)

func TestScenery_SameEveryTime(t *testing.T) {
	if !reflect.DeepEqual(makeScenery(), makeScenery()) {
		t.Error("作るたびに景色が変わる")
	}
}

func sceneryOf(kind string) []sceneryItem {
	found := []sceneryItem{}
	for _, item := range makeScenery() {
		if item.Kind == kind {
			found = append(found, item)
		}
	}
	return found
}

func TestScenery_TreesAreInRange(t *testing.T) {
	trees := sceneryOf("tree")
	if len(trees) != treeCount {
		t.Fatalf("木の数 = %d, want %d", len(trees), treeCount)
	}
	color := regexp.MustCompile(`^#[0-9a-f]{6}$`)
	blossoms := 0
	for i, tree := range trees {
		if !color.MatchString(tree.Color) {
			t.Errorf("木 %d の色がおかしい: %+v", i, tree)
		}
		if tree.Color == blossomColor {
			blossoms++
		}
		if d := math.Hypot(tree.X, tree.Z); d < 8 || d > 40 {
			t.Errorf("木 %d が範囲の外: 開始地点から %.1f マス", i, d)
		}
		if h := tree.Scale * treeModelHeight; h < 2.45 || h > 4.55 {
			t.Errorf("木 %d の高さ = %.2f", i, h)
		}
		for _, other := range trees[:i] {
			if d := math.Hypot(tree.X-other.X, tree.Z-other.Z); d < 3.4 {
				t.Errorf("木どうしが近すぎる: %.1f マス", d)
			}
		}
	}
	if blossoms != blossomCount {
		t.Errorf("桜色の木 = %d, want %d", blossoms, blossomCount)
	}
}

// ログインした直後の画面に、桜色の木と焚き火が入る。画面は z の小さいほうを向いている
func TestScenery_BlossomAndCampfireAreSeenFromStart(t *testing.T) {
	isSeen := func(item sceneryItem) bool {
		return item.Z < -4 && item.Z > -20 && math.Abs(item.X) < -item.Z*0.6
	}
	seen := 0
	for _, tree := range sceneryOf("tree") {
		if tree.Color == blossomColor && isSeen(tree) {
			seen++
		}
	}
	if seen == 0 {
		t.Error("最初の画面に桜色の木がない")
	}
	fires := sceneryOf("campfire")
	if len(fires) != 1 || !isSeen(fires[0]) {
		t.Errorf("最初の画面に焚き火がない: %+v", fires)
	}
}

func TestScenery_FlowersGrowInClumps(t *testing.T) {
	flowers, fire := sceneryOf("flower"), sceneryOf("campfire")[0]
	if len(flowers) != flowerCount {
		t.Fatalf("花の数 = %d, want %d", len(flowers), flowerCount)
	}
	colors, byFire := map[string]int{}, 0
	for i, flower := range flowers {
		colors[flower.Color]++
		nearest := math.Inf(1)
		for _, tree := range sceneryOf("tree") {
			nearest = math.Min(nearest, math.Hypot(flower.X-tree.X, flower.Z-tree.Z))
		}
		toFire := math.Hypot(flower.X-fire.X, flower.Z-fire.Z)
		if toFire < 1.5 {
			t.Errorf("花 %d が焚き火に近すぎる: %.1f マス", i, toFire)
		}
		if toFire < 4 {
			byFire++
		} else if nearest > 2.5 {
			t.Errorf("花 %d が木からも焚き火からも離れている: %+v", i, flower)
		}
		if nearest < 0.5 {
			t.Errorf("花 %d が幹に埋まっている: %.2f マス", i, nearest)
		}
	}
	if len(colors) != 3 || byFire == 0 {
		t.Errorf("色 = %v, 焚き火のそば = %d 本", colors, byFire)
	}
}

func TestScenery_CampfireHasRoom(t *testing.T) {
	fire := sceneryOf("campfire")[0]
	for _, tree := range sceneryOf("tree") {
		if d := math.Hypot(tree.X-fire.X, tree.Z-fire.Z); d < 4 {
			t.Errorf("木が焚き火に近すぎる: %.1f マス", d)
		}
	}
}

// 開始地点から箱までの道と、箱とゾンビの周りには木を置かない
func TestScenery_KeepsTreasuresAndPathsClear(t *testing.T) {
	for _, tree := range append(sceneryOf("tree"), sceneryOf("campfire")...) {
		for _, chest := range treasures {
			room := 4.0
			if chest.Zombie {
				room = zombieLeash + 1
			}
			if d := math.Hypot(tree.X-chest.X, tree.Z-chest.Z); d < room {
				t.Errorf("木が %s に近すぎる: %.1f マス", chest.ID, d)
			}
			for step := 0.0; step <= 1; step += 0.02 {
				if d := math.Hypot(tree.X-chest.X*step, tree.Z-chest.Z*step); d < 2.9 {
					t.Errorf("木が %s への道をふさぐ: %.1f マス", chest.ID, d)
					break
				}
			}
		}
	}
}

func TestScenery_RPC(t *testing.T) {
	get := func(payload string) []sceneryItem {
		t.Helper()
		out, err := rpcGetScenery(treasureCtx("u1"), nil, nil, nil, payload)
		if err != nil {
			t.Fatalf("getScenery(%s): %v", payload, err)
		}
		var res struct {
			Items []sceneryItem `json:"items"`
		}
		if err := json.Unmarshal([]byte(out), &res); err != nil {
			t.Fatal(err)
		}
		if res.Items == nil {
			t.Errorf("getScenery(%s) は、ないときも null でなく [] を返すはず: %s", payload, out)
		}
		return res.Items
	}
	if got := get(`{"worldId":0}`); len(got) != treeCount+flowerCount+1 {
		t.Errorf("最初の部屋の景色 = %d 個", len(got))
	}
	if got := get(`{"worldId":5}`); len(got) != 0 {
		t.Errorf("ほかの部屋にも景色がある: %d 個", len(got))
	}
	if _, err := rpcGetScenery(treasureCtx("u1"), nil, nil, nil, "{"); err == nil {
		t.Error("壊れた payload を拒否するはず")
	}
}
