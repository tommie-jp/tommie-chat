package main

import (
	"context"
	"database/sql"
	"sync/atomic"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 同接数の記録と保存。
//
// 部屋 (match) は無人になると閉じるので、部屋の中で記録や保存をすると、無人のまま再起動したときに
// 履歴が消える。そこで、部屋は今の人数を知らせるだけにし、記録と保存はサーバー全体で 1 つにする。

const (
	ccuMinuteSec = 60
	ccuSaveSec   = 5 * 60           // 異常終了で失う履歴は最大でこの長さ
	ccuRoomStale = 10 * time.Second // 閉じた部屋の人数を数えないため、これより古い知らせは使わない
)

type ccuRoomCount struct {
	n  int
	at time.Time
}

var ccuRooms = map[int]ccuRoomCount{} // worldID -> 今の人数。ccuMu で守る

// reportRoomCcu は部屋の今の人数を知らせる。
func reportRoomCcu(worldID, n int, now time.Time) {
	ccuMu.Lock()
	ccuRooms[worldID] = ccuRoomCount{n: n, at: now}
	ccuMu.Unlock()
}

// totalCcu は全部の部屋の人数の合計を返す。
func totalCcu(now time.Time) int {
	ccuMu.Lock()
	defer ccuMu.Unlock()
	total := 0
	for id, r := range ccuRooms {
		if now.Sub(r.at) > ccuRoomStale {
			delete(ccuRooms, id)
			continue
		}
		total += r.n
	}
	return total
}

// recordCcu は 1 秒ごとの処理。sec は起動からの秒数。save は履歴を DB に書く。
func recordCcu(sec int, now time.Time, save func()) {
	n := totalCcu(now)
	atomic.StoreInt64(&ccuLiveCount, int64(n))
	appendCcu1sSample(n)
	if sec%ccuMinuteSec == 0 {
		flushCcu1mSample()
	}
	if sec%ccuSaveSec == 0 {
		save()
	}
}

// startCcuRecorder は履歴を復元し、記録と定期的な保存を始める。停止時にも保存する。
func startCcuRecorder(ctx context.Context, nk runtime.NakamaModule, logger runtime.Logger, initializer runtime.Initializer) error {
	save := func(ctx context.Context) { saveCcuHistory1m(ctx, nk, logger) }
	if err := loadCcuHistory1m(ctx, nk, logger); err != nil {
		// 読めなかっただけで DB には残っている。短い履歴で上書きしない
		logger.Error("同接履歴を読めないため、次の起動まで保存しません: %v", err)
		save = func(context.Context) {}
	}
	if err := initializer.RegisterShutdown(func(ctx context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule) {
		flushCcu1mSample()
		save(ctx)
	}); err != nil {
		return err
	}
	go func() {
		sec := 0
		for now := range time.Tick(time.Second) {
			sec++
			recordCcu(sec, now, func() { save(context.Background()) })
		}
	}()
	return nil
}
