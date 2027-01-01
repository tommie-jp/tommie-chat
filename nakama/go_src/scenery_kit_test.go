package main

import (
	"context"
	"encoding/json"
	"math"
	"testing"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 見本市には、使えるモデルが 1 つずつ、重ならずに並ぶ
func TestKitFair_ShowsEveryModelOnce(t *testing.T) {
	type box struct {
		name                   string
		minX, maxX, minZ, maxZ float64
	}
	models := map[string]kitModel{}
	for _, model := range kitModels {
		models[model.name] = model
	}
	if len(models) != 329 {
		t.Fatalf("モデルの数 = %d", len(models))
	}
	boxes, seen := []box{}, map[string]bool{}
	for _, item := range kitFair {
		if item.Kind != "kit" {
			continue
		}
		model, ok := models[item.Model]
		if !ok || seen[item.Model] || item.Text != item.Model {
			t.Errorf("知らないか、2 回目か、名前が出ないモデル: %+v", item)
		}
		seen[item.Model] = true
		b := box{item.Model, item.X + model.minX*item.Scale, item.X + model.maxX*item.Scale, item.Z + model.minZ*item.Scale, item.Z + model.maxZ*item.Scale}
		for _, other := range boxes {
			if b.minX < other.maxX+0.3 && other.minX < b.maxX+0.3 && b.minZ < other.maxZ+0.3 && other.minZ < b.maxZ+0.3 {
				t.Errorf("%s と %s が近すぎる", b.name, other.name)
			}
		}
		boxes = append(boxes, b)
		if b.minZ < treeFar+2 || math.Abs(item.X) > 30 || b.maxZ > 130 {
			t.Errorf("%s が見本市の外にある: %+v", b.name, b)
		}
	}
	if len(seen) != len(models) {
		t.Errorf("並んだモデル = %d 個", len(seen))
	}
}

// 見本市は、テスト用のサーバーだけに出す
func TestKitFair_OnlyOnTestServers(t *testing.T) {
	count := func(server string, worldID string) int {
		t.Helper()
		ctx := context.WithValue(treasureCtx("u1"), runtime.RUNTIME_CTX_ENV, map[string]string{"SERVER_NAME": server})
		out, err := rpcGetScenery(ctx, nil, nil, nil, `{"worldId":`+worldID+`}`)
		if err != nil {
			t.Fatal(err)
		}
		var res struct {
			Items []sceneryItem `json:"items"`
		}
		if err := json.Unmarshal([]byte(out), &res); err != nil {
			t.Fatal(err)
		}
		return len(res.Items)
	}
	for _, server := range []string{"dev", "mmo-test-tommie-jp"} {
		if got := count(server, "0"); got != len(scenery)+len(kitFair) {
			t.Errorf("%s の景色 = %d 個", server, got)
		}
	}
	for _, server := range []string{"", "mmo-tommie-jp", "tommchat-prod"} {
		if got := count(server, "0"); got != len(scenery) {
			t.Errorf("%q に見本市が出る: %d 個", server, got)
		}
	}
	if got := count("mmo-test-tommie-jp", "5"); got != 0 {
		t.Errorf("ほかの部屋にも出る: %d 個", got)
	}
}
