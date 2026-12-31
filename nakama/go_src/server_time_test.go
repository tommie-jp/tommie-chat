package main

import (
	"testing"
	"time"
)

func TestLogTimestampIsUTC(t *testing.T) {
	// Arrange: 日本時間の 2027-01-01 08:23:28.945
	now := time.Date(2027, 1, 1, 8, 23, 28, 945_000_000, jst)

	// Act / Assert: 日付も UTC になり、末尾に Z が付く
	if got, want := utcTimestamp(now), "2026-12-31T23:23:28.945Z"; got != want {
		t.Fatalf("utcTimestamp = %q, want %q", got, want)
	}
}

func TestLogTimestampKeepsWidth(t *testing.T) {
	now := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	if got, want := utcTimestamp(now), "2027-01-01T00:00:00.000Z"; got != want {
		t.Fatalf("utcTimestamp = %q, want %q", got, want)
	}
}

func TestSessionLoginTimeKeepsFirstTime(t *testing.T) {
	sid := "login-time-first"
	t.Cleanup(func() { forgetSessionLoginTime(sid) })
	t0 := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)

	first := sessionLoginTime(sid, t0)
	moved := sessionLoginTime(sid, t0.Add(time.Hour)) // 部屋を移っても、ログイン時刻は変わらない

	if first != "2027-01-01T00:00:00.000Z" || moved != first {
		t.Fatalf("first = %q, moved = %q", first, moved)
	}
}

func TestSessionLoginTimeIsForgottenOnLogout(t *testing.T) {
	sid := "login-time-forget"
	t.Cleanup(func() { forgetSessionLoginTime(sid) })
	t0 := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)

	sessionLoginTime(sid, t0)
	forgetSessionLoginTime(sid)

	if got, want := sessionLoginTime(sid, t0.Add(time.Hour)), "2027-01-01T01:00:00.000Z"; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}
