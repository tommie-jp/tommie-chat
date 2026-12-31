package main

import (
	"context"
	"errors"
	"testing"
	"time"
)

func resetCcu(t *testing.T) {
	t.Helper()
	reset := func() {
		ccuMu.Lock()
		defer ccuMu.Unlock()
		ccuHistory1s, ccuHistory1m, ccuHistory1mTs, ccu1sAccum, ccuRooms = nil, nil, nil, nil, map[int]ccuRoomCount{}
	}
	reset()
	t.Cleanup(reset)
}

// 部屋が 1 つもなくても記録が続き、5 分ごとに保存する
func TestRecordCcu_SavesWithoutRooms(t *testing.T) {
	resetCcu(t)
	saved, now := 0, time.Now()
	for sec := 1; sec <= 2*ccuSaveSec; sec++ {
		recordCcu(sec, now.Add(time.Duration(sec)*time.Second), func() { saved++ })
	}
	if saved != 2 || len(ccuHistory1m) != 2*ccuSaveSec/ccuMinuteSec {
		t.Errorf("保存 %d 回, 1 分の履歴 %d 件", saved, len(ccuHistory1m))
	}
}

func TestTotalCcu_SumsLiveRooms(t *testing.T) {
	resetCcu(t)
	now := time.Now()
	reportRoomCcu(0, 3, now)
	reportRoomCcu(5, 4, now)
	if n := totalCcu(now); n != 7 {
		t.Errorf("2 つの部屋の合計: %d", n)
	}
	later := now.Add(ccuRoomStale + time.Second)
	reportRoomCcu(0, 2, later)
	if n := totalCcu(later); n != 2 {
		t.Errorf("閉じた部屋の人数が残っている: %d", n)
	}
}

func TestCcuHistory_SaveAndLoad(t *testing.T) {
	resetCcu(t)
	nk := &npcFakeNakama{}
	appendCcu1sSample(6)
	flushCcu1mSample()
	saveCcuHistory1m(context.Background(), nk, npcNopLogger{})
	ccuHistory1m, ccuHistory1mTs = nil, nil
	if err := loadCcuHistory1m(context.Background(), nk, npcNopLogger{}); err != nil || len(ccuHistory1m) != 1 || ccuHistory1m[0] != 6 {
		t.Errorf("復元した履歴: %v (%v)", ccuHistory1m, err)
	}
	nk.readErr = errors.New("db down")
	if err := loadCcuHistory1m(context.Background(), nk, npcNopLogger{}); err == nil {
		t.Error("読めないときはエラーを返すはず (返さないと、短い履歴で上書きする)")
	}
}
