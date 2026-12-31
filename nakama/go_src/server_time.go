package main

import (
	"fmt"
	"sync"
	"time"
)

// サーバーの時刻は UTC で扱い、現地時間への変換は画面の側で行う (docs/13-時刻の扱い.md)。
// Nakama 本体のログ ("ts":"2026-12-31T23:23:29.645Z") と同じ形にそろえる。
const utcTimestampLayout = "2006-01-02T15:04:05.000Z"

// jst は、日本の利用者に合わせた「1 日」の区切り (AI の NPC の予算と回数) にだけ使う
var jst = time.FixedZone("JST", 9*60*60)

func utcTimestamp(t time.Time) string { return t.UTC().Format(utcTimestampLayout) }

// logf は時刻プレフィックス付き（UTC）でログを出力する
func logf(format string, a ...interface{}) {
	fmt.Printf(utcTimestamp(time.Now())+" "+format, a...)
}

// sessionLoginTimes はセッションごとのログイン時刻（sessionID → UTC の文字列）。
// 端末の時計は信用できないので、クライアントが送る時刻は使わない。
var sessionLoginTimes sync.Map

// sessionLoginTime は、そのセッションが初めて部屋に入った時刻を返す。部屋を移っても変わらない
func sessionLoginTime(sid string, now time.Time) string {
	v, _ := sessionLoginTimes.LoadOrStore(sid, utcTimestamp(now))
	return v.(string)
}

func forgetSessionLoginTime(sid string) { sessionLoginTimes.Delete(sid) }
