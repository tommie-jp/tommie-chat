package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// barsRoom は、s1 と s2 の 2 人が互いに見えている部屋
func barsRoom(t *testing.T, uid1, uid2 string) (*matchState, *zombieDispatcher) {
	t.Helper()
	ms, _, d := zombieRoom(t, uid1, 0, 0)
	freshVitals(t, uid2)
	ms.Zombies = nil
	ms.Positions["s1"].CX, ms.Positions["s1"].CZ = 32, 32
	ms.Presences["s2"] = goldPresence{sid: "s2", uid: uid2}
	ms.Positions["s2"] = &playerPos{CX: 32, CZ: 32}
	ms.AOIs["s2"] = &playerAOI{0, 0, 63, 63}
	ms.addChunkViewer("s2", ms.AOIs["s2"])
	return ms, d
}

// bars は、送った棒の知らせを "宛先 中身" にして返し、記録を空にする
func (d *zombieDispatcher) bars() string {
	var lines []string
	for _, s := range d.sent {
		if s.op == opVitalsBars {
			lines = append(lines, strings.Join(s.to, ",")+" "+s.data)
		}
	}
	d.sent = nil
	return strings.Join(lines, "\n")
}

func barJSON(sid string, hp, mp int) string {
	return fmt.Sprintf(`[{"sid":"%s","hp":%d,"mp":%d}]`, sid, hp, mp)
}

func TestRoundForBar(t *testing.T) {
	for in, want := range map[vitalsView]vitalsView{
		{100, 100}: {100, 100}, {99, 91}: {90, 90}, {10, 9}: {10, 0}, {3, 0}: {10, 0}, {0, 100}: {0, 100},
	} {
		if got := roundForBar(in); got != want {
			t.Errorf("%v → %v want %v", in, got, want)
		}
	}
}

func TestBars_TellOnlyChangesToOthers(t *testing.T) {
	ms, d := barsRoom(t, "bars-a", "bars-b")
	now := time.Now()
	ms.tellBars(d, now)
	if got := d.bars(); got != "" {
		t.Fatalf("満タンなら何も送らないはず: %s", got)
	}
	hurt("bars-a", 10, now)
	ms.tellBars(d, now)
	if got := d.bars(); got != "s2 "+barJSON("s1", 90, 100) {
		t.Fatalf("減った値を、本人以外に送るはず: %s", got)
	}
	ms.tellBars(d, now.Add(hpRegenDelay+5*time.Second))
	if got := d.bars(); got != "" {
		t.Errorf("10 刻みの途中の回復は送らないはず: %s", got)
	}
	later := now.Add(time.Minute)
	ms.tellBars(d, later)
	if got := d.bars(); got != "s2 "+barJSON("s1", 100, 100) {
		t.Errorf("満タンに戻ったことを送るはず: %s", got)
	}
	ms.tellBars(d, later)
	if got := d.bars(); got != "" || len(ms.BarsSent["s2"]) != 0 {
		t.Errorf("満タンの人の記録が残っている: %s %v", got, ms.BarsSent)
	}
}

func TestBars_OutOfSight(t *testing.T) {
	ms, d := barsRoom(t, "bars-far", "bars-viewer")
	now := time.Now()
	spendMagic("bars-far", now)
	ms.AOIs["s2"] = &playerAOI{0, 0, 3, 3}
	ms.tellBars(d, now)
	if got := d.bars(); got != "" {
		t.Fatalf("見えない人の分は送らないはず: %s", got)
	}
	ms.AOIs["s2"] = &playerAOI{0, 0, 63, 63}
	ms.tellBars(d, now)
	if got := d.bars(); got != "s2 "+barJSON("s1", 100, 90) {
		t.Fatalf("見えるようになったら送るはず: %s", got)
	}
	// 見えない間に満タンに戻ったら、また見えたときに知らせる
	later := now.Add(time.Minute)
	ms.AOIs["s2"] = &playerAOI{0, 0, 3, 3}
	ms.tellBars(d, later)
	if got := d.bars(); got != "" {
		t.Fatalf("見えない間は送らないはず: %s", got)
	}
	ms.AOIs["s2"] = &playerAOI{0, 0, 63, 63}
	ms.tellBars(d, later)
	if got := d.bars(); got != "s2 "+barJSON("s1", 100, 100) {
		t.Errorf("また見えたときに直すはず: %s", got)
	}
}

func TestBars_ForgetsThoseWhoLeft(t *testing.T) {
	ms, d := barsRoom(t, "bars-gone", "bars-stay")
	now := time.Now()
	hurt("bars-gone", 10, now)
	hurt("bars-stay", 10, now)
	ms.tellBars(d, now)
	d.bars()
	delete(ms.Presences, "s1")
	ms.tellBars(d, now)
	if got := d.bars(); got != "" {
		t.Errorf("いない人の分は送らないはず: %s", got)
	}
	if _, ok := ms.BarsSent["s1"]; ok || len(ms.BarsSent["s2"]) != 0 {
		t.Errorf("いない人の記録が残っている: %v", ms.BarsSent)
	}
}

func TestBars_DeathIsToldOnceAsEmpty(t *testing.T) {
	ms, d := barsRoom(t, "bars-dead", "bars-witness")
	now := time.Now()
	hurt("bars-dead", 90, now)
	ms.tellBars(d, now)
	d.bars()
	now = now.Add(hurtSafeTime)
	if _, died := hurt("bars-dead", 10, now); !died {
		t.Fatal("倒れるはず")
	}
	ms.tellDeath(d, "bars-dead")
	if got := d.bars(); got != "s2 "+barJSON("s1", 0, 100) {
		t.Fatalf("空の棒を送るはず: %s", got)
	}
	ms.tellBars(d, now)
	if got := d.bars(); got != "" {
		t.Errorf("満タンには画面側で戻すので、続けて送らないはず: %s", got)
	}
}

// 大勢が一度に減っても、1 通が大きくなりすぎない
func TestBars_SplitsLargeMessages(t *testing.T) {
	ms, d := barsRoom(t, "bars-many", "bars-crowd")
	now := time.Now()
	for i := range 200 {
		sid, uid := fmt.Sprintf("crowd-session-%032d", i), fmt.Sprintf("bars-crowd-%d", i)
		freshVitals(t, uid)
		hurt(uid, 10, now)
		ms.Presences[sid] = goldPresence{sid: sid, uid: uid}
		ms.Positions[sid] = &playerPos{CX: 32, CZ: 32}
	}
	ms.tellBars(d, now)
	total := 0
	for _, s := range d.sent {
		if len(s.to) != 1 || len(s.data) > safeMessageSize*11/10 {
			t.Fatalf("to=%v size=%d", s.to, len(s.data))
		}
		if s.to[0] == "s2" {
			total += strings.Count(s.data, `"sid"`)
		}
	}
	if total != 200 {
		t.Errorf("s2 に届いた棒は %d 本", total)
	}
}

func TestZombieBite_TellsDeathToOthers(t *testing.T) {
	ms, r, d := zombieRoom(t, "bite-dead", 0, 0)
	ms.Positions["s1"].CX, ms.Positions["s1"].CZ = 32, 32
	freshVitals(t, "bite-viewer")
	ms.Presences["s2"] = goldPresence{sid: "s2", uid: "bite-viewer"}
	ms.AOIs["s2"] = &playerAOI{0, 0, 63, 63}
	now := time.Now()
	hurt("bite-dead", 90, now)
	ms.bite(&goldLossStore{}, d, r, now.Add(hurtSafeTime))
	if got := d.bars(); got != "s2 "+barJSON("s1", 0, 100) {
		t.Errorf("%q", got)
	}
}

// 部屋を出てすぐ戻ると、同じ sessionID のまま画面側の値だけが消えるので、サーバーも忘れる
func TestBars_ForgetsOnLeave(t *testing.T) {
	ms, d := barsRoom(t, "bars-back-a", "bars-back-b")
	now := time.Now()
	hurt("bars-back-a", 10, now)
	hurt("bars-back-b", 10, now)
	ms.tellBars(d, now)
	d.bars()
	ms.forgetBars("s1")
	ms.tellBars(d, now)
	if got := d.bars(); !strings.Contains(got, "s2 "+barJSON("s1", 90, 100)) || !strings.Contains(got, "s1 "+barJSON("s2", 90, 100)) {
		t.Errorf("戻った人にも、その人を見ている人にも、送り直すはず: %s", got)
	}
}
