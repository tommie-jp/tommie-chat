package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func chatJSON(t *testing.T, m chatMessage) map[string]any {
	t.Helper()
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]any{}
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// クライアントが付けた余分な項目 (管理者の印・AI の印・別人の名前) は配信に残らない
func TestPlayerChat_IgnoresForgedFields(t *testing.T) {
	raw := []byte(`{"text":"hi","ad":true,"hg":true,"ai":true,"dn":"偽者","nc":"#ff0000","userId":"npc:shiro","extra":1}`)
	text, err := parseChatText(raw)
	if err != nil {
		t.Fatal(err)
	}
	got := chatJSON(t, newPlayerChatMessage(text, "alice", "u1", "s1", &playerPos{}, time.UnixMilli(5)))

	for _, key := range []string{"ad", "hg", "ai", "dn", "nc", "extra"} {
		if v, ok := got[key]; ok {
			t.Errorf("偽装した項目 %q が残っている: %v", key, v)
		}
	}
	if got["userId"] != "u1" || got["username"] != "alice" || got["sessionId"] != "s1" || got["text"] != "hi" || got["ts"] != float64(5) {
		t.Errorf("サーバーが付ける項目が違う: %v", got)
	}
}

func TestPlayerChat_KeepsServerSideFlags(t *testing.T) {
	pos := &playerPos{DisplayName: "アリス", NameColor: "#112233", HasGoogle: true, IsAdmin: true}
	got := chatJSON(t, newPlayerChatMessage("x", "alice", "u1", "s1", pos, time.Now()))
	if got["dn"] != "アリス" || got["nc"] != "#112233" || got["hg"] != true || got["ad"] != true {
		t.Errorf("サーバーが持つ属性が落ちた: %v", got)
	}
}

func TestParseChatText_RejectsNonString(t *testing.T) {
	if _, err := parseChatText([]byte(`{"text":{"a":"<b>"}}`)); err == nil {
		t.Fatal("文字列でない text は拒否するはず")
	}
}

func TestCleanChatText(t *testing.T) {
	if got := cleanChatText("a\x00b\nc", 200); got != "ab\nc" {
		t.Errorf("制御文字の除去: %q", got)
	}
	if got := cleanChatText(strings.Repeat("あ", 10), 3); got != "あああ" {
		t.Errorf("長さ制限: %q", got)
	}
}

func TestPlayerChat_EscapesHTML(t *testing.T) {
	m := newPlayerChatMessage("<b>&", "a", "u", "s", nil, time.Now())
	if m.Text != "&lt;b&gt;&amp;" {
		t.Errorf("エスケープ: %q", m.Text)
	}
}
