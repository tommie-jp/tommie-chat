package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/heroiclabs/nakama-common/runtime"
)

// modelsIn は、GLB に入っているモデルの名前
func modelsIn(t *testing.T, path string) []string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Nodes []struct {
			Name string `json:"name"`
			Mesh *int   `json:"mesh"`
		} `json:"nodes"`
	}
	if err := json.Unmarshal(data[20:20+binary.LittleEndian.Uint32(data[12:])], &doc); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	names := []string{}
	for _, node := range doc.Nodes {
		if node.Mesh != nil {
			names = append(names, node.Name)
		}
	}
	return names
}

// 画面が持っているモデルのファイルを全部読み、見本市に 1 つずつあることを確かめる。
// Nature Kit の ground_ だけは、部屋の地面とほぼ同じ高さに重なってちらつくので、並べない
func TestKitFair_ShowsEveryModelFile(t *testing.T) {
	kindOf := map[string]string{"nature_kit": "kit", "items": "item", "ground_tiles": "tile", "town": "town"}
	want := []string{}
	err := filepath.WalkDir("../../public/models", func(path string, _ fs.DirEntry, err error) error {
		if err != nil || filepath.Ext(path) != ".glb" {
			return err
		}
		file := strings.TrimSuffix(filepath.Base(path), ".glb")
		kind, isMany := kindOf[file]
		if !isMany {
			want = append(want, file)
			return nil
		}
		for _, name := range modelsIn(t, path) {
			if strings.HasPrefix(name, "ground_") {
				continue
			}
			want = append(want, kind+"/"+name)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, item := range kitFair {
		switch {
		case item.Model != "":
			got = append(got, item.Kind+"/"+item.Model)
			if item.Text != item.Model {
				t.Errorf("名前が出ない: %+v", item)
			}
		case item.Kind != "sign" || !slices.Contains([]string{"gameModels", "natureKit", "townModels"}, item.Text): // 区画の看板は除く
			got = append(got, item.Text)
		}
	}
	slices.Sort(want)
	slices.Sort(got)
	if len(want) != 300+29+11+12+20 {
		t.Errorf("モデル = %d 個", len(want))
	}
	if !slices.Equal(got, want) {
		t.Errorf("見本市にない物か、余分な物がある\n並んでいる物: %v\nファイル: %v", got, want)
	}
}

// 重ならずに、空けてある場所の中に並ぶ
func TestKitFair_ModelsDoNotOverlap(t *testing.T) {
	type box struct {
		name                   string
		minX, maxX, minZ, maxZ float64
	}
	sizes := map[string]fairModel{}
	for _, model := range slices.Concat(gameModels(), natureKitModels(), townFairModels()) {
		sizes[model.kind+"/"+model.name] = model
	}
	boxes := []box{}
	for _, item := range kitFair {
		model, ok := sizes[item.Kind+"/"+item.Text]
		if !ok {
			continue // 区画の看板
		}
		b := box{item.Text, item.X + model.minX*item.Scale, item.X + model.maxX*item.Scale, item.Z + model.minZ*item.Scale, item.Z + model.maxZ*item.Scale}
		for _, other := range boxes {
			if b.minX < other.maxX+0.3 && other.minX < b.maxX+0.3 && b.minZ < other.maxZ+0.3 && other.minZ < b.maxZ+0.3 {
				t.Errorf("%s と %s が近すぎる", b.name, other.name)
			}
		}
		boxes = append(boxes, b)
		if b.minZ < treeFar+2 || !isFairGround(b.minX, b.minZ) || !isFairGround(b.maxX, b.maxZ) {
			t.Errorf("%s が見本市の外にある: %+v", b.name, b)
		}
	}
	if len(boxes) != len(sizes) {
		t.Errorf("並んだモデル = %d 個, want %d", len(boxes), len(sizes))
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
		if got := count(server, "0"); got != len(rpgScenery)+len(kitFair) {
			t.Errorf("%s の景色 = %d 個", server, got)
		}
	}
	for server, want := range map[string]int{"": len(scenery), "tommchat-prod": len(scenery), "mmo-tommie-jp": len(rpgScenery)} {
		if got := count(server, "0"); got != want {
			t.Errorf("%q の景色 = %d 個, want %d (見本市は出さない)", server, got, want)
		}
	}
	if got := count("mmo-test-tommie-jp", "5"); got != 0 {
		t.Errorf("ほかの部屋にも出る: %d 個", got)
	}
}
