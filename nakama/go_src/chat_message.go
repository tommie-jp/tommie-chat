package main

import (
	"encoding/json"
	"html"
	"strings"
	"time"
	"unicode"
)

// chatMessage は opChat で部屋に配る 1 件。チャット履歴も同じ形で持つ。
// 受信した JSON を使い回さず必ずこの型から組み立てる。使い回すと、クライアントが
// "ad" や "ai" を付けて管理者や AI の印を偽装できてしまう。
type chatMessage struct {
	Text      string `json:"text"` // HTML エスケープ済み
	Username  string `json:"username"`
	UserID    string `json:"userId"`
	SessionID string `json:"sessionId"`
	Ts        int64  `json:"ts"`
	DN        string `json:"dn,omitempty"` // 表示名
	NC        string `json:"nc,omitempty"` // 名前色
	HG        bool   `json:"hg,omitempty"` // Google 認証済み
	AD        bool   `json:"ad,omitempty"` // 管理者
	AI        bool   `json:"ai,omitempty"` // AI の NPC
}

// parseChatText は受信したチャットから本文だけを取り出す
func parseChatText(raw []byte) (string, error) {
	var in struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", err
	}
	return in.Text, nil
}

// cleanChatText は長さを制限し、改行以外の制御文字を除く (エスケープはしない)
func cleanChatText(s string, maxRunes int) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' {
			return -1
		}
		return r
	}, truncateRunes(s, maxRunes))
}

// newPlayerChatMessage はプレイヤーの発言を配信用に組み立てる。属性はサーバーが持つ値だけを使う
func newPlayerChatMessage(cleaned, username, uid, sid string, pos *playerPos, now time.Time) chatMessage {
	m := chatMessage{
		Text:      html.EscapeString(cleaned),
		Username:  username,
		UserID:    uid,
		SessionID: sid,
		Ts:        now.UnixMilli(),
	}
	if pos != nil {
		m.DN, m.NC, m.HG, m.AD = pos.DisplayName, pos.NameColor, pos.HasGoogle, pos.IsAdmin
	}
	return m
}
