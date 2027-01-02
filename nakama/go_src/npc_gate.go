package main

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

// npcDecision は「返事をしたい」に対する判定
type npcDecision int

const (
	npcDrop   npcDecision = iota // 黙って見送る (間隔が短い・返事の途中)
	npcCanned                    // 1 日の上限。定型文だけを返す (1 人 1 日 1 回)
	npcCall                      // API を呼ぶ。終わったら必ず end を呼ぶこと
)

const (
	npcUsageCollection = "npc_ai"
	npcUsageKey        = "usage"
)

// npcUsage は DB に残す、その日の費用
type npcUsage struct {
	Day          string `json:"day"`
	SpentNanoUSD int64  `json:"spentNanoUsd"`
}

// npcRefusal は、呼び出しを数に入れなかった理由
type npcRefusal int

const (
	npcAdmitted  npcRefusal = iota // 数に入れた。終わったら必ず end を呼ぶこと
	npcBusy                        // 間隔が短い・部屋で呼び出し中・同時の数や 1 分の回数が上限
	npcUserLimit                   // その人の 1 日の回数が上限
	npcBudget                      // サーバー全体の 1 日の費用が上限
)

// npcGate は API を呼ぶ回数と費用を制限する。
// 複数の部屋 (match loop) と goroutine から同時に使うため、値は mu で守る。
// AI の NPC と、地面の案 (ground_plan.go) が、それぞれ 1 つずつ持つ (費用の枠は別)
type npcGate struct {
	cfg       npcConfig
	usageKey  string // その日の費用を残す、保存のキー
	worstCase int64  // 1 回の費用の上限の見積もり (ナノドル)。呼び出し中の分に使う

	mu           sync.Mutex
	day          string // JST の日付
	loaded       bool   // DB の費用を読み込んだか
	spentNanoUSD int64
	active       int // 呼び出し中の数
	userLast     map[string]time.Time
	userCount    map[string]int
	userTold     map[string]bool // 上限の定型文を返した人
	roomCalls    map[int][]time.Time
	roomBusy     map[int]bool

	ioMu sync.Mutex // DB の読み書きを 1 件ずつにする (古い値での上書きを防ぐ)
}

func newNpcGate(cfg npcConfig) *npcGate {
	return newUsageGate(cfg, npcUsageKey, npcWorstCaseNanoUSD)
}

// newUsageGate は、費用を usageKey に残し、呼び出し中の 1 回を worstCase ナノドルと見積もる門を作る
func newUsageGate(cfg npcConfig, usageKey string, worstCase int64) *npcGate {
	return &npcGate{
		cfg:       cfg,
		usageKey:  usageKey,
		worstCase: worstCase,
		userLast:  map[string]time.Time{},
		userCount: map[string]int{},
		userTold:  map[string]bool{},
		roomCalls: map[int][]time.Time{},
		roomBusy:  map[int]bool{},
	}
}

func npcDay(now time.Time) string { return now.In(jst).Format("2006-01-02") }

// rollover は日付が変わっていたら 1 日の集計を戻す。mu を持って呼ぶ
func (g *npcGate) rollover(now time.Time) {
	day := npcDay(now)
	if day == g.day {
		return
	}
	g.day = day
	g.spentNanoUSD = 0
	g.userLast = map[string]time.Time{}
	g.userCount = map[string]int{}
	g.userTold = map[string]bool{}
}

// fits は、呼び出し中の active 件がすべて最大の費用になっても上限に収まるか。mu を持って呼ぶ
func (g *npcGate) fits(active int) bool {
	return g.spentNanoUSD+int64(active)*g.worstCase <= g.cfg.dailyNanoUSD
}

// admit は、呼んでよければ数に入れて npcAdmitted を返し、だめなら理由を返す
func (g *npcGate) admit(worldID int, uid string, now time.Time) npcRefusal {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.admitLocked(worldID, uid, now)
}

// userLeft は、uid の人が、今日あと何回呼べるか
func (g *npcGate) userLeft(uid string, now time.Time) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.rollover(now)
	return max(g.cfg.userDaily-g.userCount[uid], 0)
}

func (g *npcGate) begin(worldID int, uid string, now time.Time) npcDecision {
	g.mu.Lock()
	defer g.mu.Unlock()
	switch g.admitLocked(worldID, uid, now) {
	case npcAdmitted:
		return npcCall
	case npcBusy:
		return npcDrop
	}
	// 上限に達した人が、定型文で部屋の回数枠を使い切ったり流し続けたりできないようにする
	if g.userTold[uid] {
		return npcDrop
	}
	g.userTold[uid] = true
	return npcCanned
}

// admitLocked は admit の中身。mu を持って呼ぶ
func (g *npcGate) admitLocked(worldID int, uid string, now time.Time) npcRefusal {
	g.rollover(now)

	recent := make([]time.Time, 0, g.cfg.roomPerMin)
	for _, at := range g.roomCalls[worldID] {
		if now.Sub(at) < time.Minute {
			recent = append(recent, at)
		}
	}
	g.roomCalls[worldID] = recent

	last, talked := g.userLast[uid]
	if g.roomBusy[worldID] || g.active >= g.cfg.concurrency ||
		len(recent) >= g.cfg.roomPerMin || (talked && now.Sub(last) < g.cfg.userInterval) {
		return npcBusy
	}
	if g.userCount[uid] >= g.cfg.userDaily {
		return npcUserLimit
	}
	if !g.fits(g.active + 1) {
		return npcBudget
	}
	g.userLast[uid] = now
	g.roomCalls[worldID] = append(recent, now)
	g.userCount[uid]++
	g.active++
	g.roomBusy[worldID] = true
	return npcAdmitted
}

// end は、数に入れた呼び出し (begin の npcCall、admit の npcAdmitted) を終え、かかった費用を足す
func (g *npcGate) end(worldID int, costNanoUSD int64, now time.Time) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.rollover(now)
	g.active--
	delete(g.roomBusy, worldID)
	g.spentNanoUSD += costNanoUSD
}

func (g *npcGate) overBudget() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return !g.fits(g.active)
}

func (g *npcGate) isLoaded() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.loaded
}

// load は再起動前に使った費用を DB から引き継ぐ。成功した後は何もしない
func (g *npcGate) load(ctx context.Context, nk runtime.NakamaModule, now time.Time) error {
	// 読み込み済みなら ioMu を待たない (DB への保存が遅くても、API の待ち時間を減らさないため)
	if g.isLoaded() {
		return nil
	}
	g.ioMu.Lock()
	defer g.ioMu.Unlock()
	if g.isLoaded() {
		return nil
	}

	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: npcUsageCollection, Key: g.usageKey, UserID: systemUserID,
	}})
	if err != nil {
		return fmt.Errorf("read npc usage: %w", err)
	}
	var stored npcUsage
	if len(objs) > 0 {
		if err := json.Unmarshal([]byte(objs[0].Value), &stored); err != nil {
			return fmt.Errorf("parse npc usage: %w", err)
		}
	}

	g.mu.Lock()
	defer g.mu.Unlock()
	g.rollover(now)
	if stored.Day == g.day {
		g.spentNanoUSD += stored.SpentNanoUSD
	}
	g.loaded = true
	return nil
}

func (g *npcGate) save(ctx context.Context, nk runtime.NakamaModule) error {
	g.ioMu.Lock()
	defer g.ioMu.Unlock()
	g.mu.Lock()
	usage := npcUsage{Day: g.day, SpentNanoUSD: g.spentNanoUSD}
	g.mu.Unlock()

	data, err := json.Marshal(usage)
	if err != nil {
		return fmt.Errorf("marshal npc usage: %w", err)
	}
	if _, err := nk.StorageWrite(ctx, []*runtime.StorageWrite{{
		Collection: npcUsageCollection, Key: g.usageKey, UserID: systemUserID,
		Value: string(data), PermissionRead: 0, PermissionWrite: 0,
	}}); err != nil {
		return fmt.Errorf("write npc usage: %w", err)
	}
	return nil
}
