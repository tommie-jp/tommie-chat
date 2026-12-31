package main

import (
	"context"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

type zombieSent struct {
	op   int64
	data string
	to   []string // nil なら全員
}

type zombieDispatcher struct {
	runtime.MatchDispatcher
	sent []zombieSent
}

func (d *zombieDispatcher) BroadcastMessage(op int64, data []byte, to []runtime.Presence, _ runtime.Presence, _ bool) error {
	var sids []string
	for _, p := range to {
		sids = append(sids, p.GetSessionId())
	}
	d.sent = append(d.sent, zombieSent{op, string(data), sids})
	return nil
}

func (d *zombieDispatcher) count(op int64) (n int) {
	for _, s := range d.sent {
		if s.op == op {
			n++
		}
	}
	return n
}

// zombieRoom は、箱が (0, 0) にあるゾンビ 1 匹と、(x, z) にいる 1 人の部屋
func zombieRoom(t *testing.T, uid string, x, z float64) (*matchState, *zombie, *zombieDispatcher) {
	t.Helper()
	createWorld(0, 64, 64)
	freshVitals(t, uid)
	r := newZombie("zombie:test", 0, 0)
	r.x, r.z = 0, 0
	ms := &matchState{
		Presences:    map[string]runtime.Presence{"s1": goldPresence{sid: "s1", uid: uid}},
		Positions:    map[string]*playerPos{"s1": {X: x, Z: z}},
		AOIs:         map[string]*playerAOI{"s1": {0, 0, 63, 63}},
		ChunkViewers: map[[2]int]map[string]bool{},
		Zombies:      []*zombie{r},
	}
	ms.addChunkViewer("s1", ms.AOIs["s1"])
	return ms, r, &zombieDispatcher{}
}

func runZombies(ms *matchState, d *zombieDispatcher, from time.Time, seconds int) time.Time {
	for i := 0; i < seconds*10; i++ {
		from = from.Add(100 * time.Millisecond)
		zombieTick(nil, ms, d, int64(i), from)
	}
	return from
}

func TestZombies_OnlyByTheRichChests(t *testing.T) {
	var homes []string
	for _, r := range newZombies(0) {
		homes = append(homes, r.id)
	}
	if got := strings.Join(homes, ","); got != "zombie:chest004,zombie:chest005,zombie:chest006" {
		t.Error(got)
	}
	if len(newZombies(1)) != 0 {
		t.Error("ほかの部屋にもいる")
	}
}

// 追える範囲と触れる距離を合わせても、ゾンビのいない箱を取っている人には届かない
func TestZombies_CannotReachSafeChests(t *testing.T) {
	for _, safe := range treasures {
		for _, r := range newZombies(0) {
			if d := math.Hypot(safe.X-r.homeX, safe.Z-r.homeZ); !safe.Zombie && d <= zombieLeash+zombieTouch+treasureReach {
				t.Errorf("%s と %s が近すぎる: %.1f", r.id, safe.ID, d)
			}
		}
	}
}

func TestZombie_RoamsNearItsChest(t *testing.T) {
	ms, r, d := zombieRoom(t, "z-roam", 100, 100)
	now, moved := time.Now(), false
	for i := 0; i < 120; i++ {
		now = runZombies(ms, d, now, 1)
		dist := math.Hypot(r.x, r.z)
		moved = moved || dist > 0.5
		if dist > zombieRoam+0.01 {
			t.Fatalf("うろつく範囲を出た: %.2f", dist)
		}
	}
	if !moved {
		t.Error("動いていない")
	}
}

func TestZombie_ChasesAndBites(t *testing.T) {
	ms, r, d := zombieRoom(t, "z-chase", 4, 0)
	now := runZombies(ms, d, time.Now(), 4)
	if got := math.Hypot(4-r.x, r.z); got > zombieTouch {
		t.Fatalf("寄ってこない: %.2f", got)
	}
	if got := readVitals("z-chase", now).HP; got >= 100 || got%10 != 0 {
		t.Errorf("HP=%d", got)
	}
	if d.count(opVitals) == 0 {
		t.Error("減った HP を知らせていない")
	}
}

func TestZombie_DoesNotLeaveItsChest(t *testing.T) {
	ms, r, d := zombieRoom(t, "z-leash", 4, 0)
	now := time.Now()
	for x := 4.0; x < 20; x += 0.5 { // ゆっくり逃げて、おびき出す
		ms.Positions["s1"].X = x
		now = runZombies(ms, d, now, 1)
		if dist := math.Hypot(r.x, r.z); dist > zombieLeash+0.01 {
			t.Fatalf("離れすぎた: %.2f", dist)
		}
	}
	runZombies(ms, d, now, 30)
	if dist := math.Hypot(r.x, r.z); dist > zombieRoam+0.01 {
		t.Errorf("箱のそばへ戻らない: %.2f", dist)
	}
}

func TestMagic_DefeatsInThreeShotsThenRespawns(t *testing.T) {
	uid := "z-magic"
	ms, r, d := zombieRoom(t, uid, 8, 0)
	now := time.Now()
	cast := func() { castMagic(ms, d, "s1", []byte(`{"id":"zombie:test"}`), now) }
	cast()
	cast() // 続けざまの分は効かない
	if r.hp != 20 || d.count(opMagic) != 1 {
		t.Fatalf("hp=%d magic=%d", r.hp, d.count(opMagic))
	}
	for i := 0; i < 2; i++ {
		now = now.Add(time.Second)
		cast()
	}
	if r.hp != 0 {
		t.Fatalf("3 発で倒れるはず: %d", r.hp)
	}
	if last := d.sent[len(d.sent)-2]; last.op != opZombies || last.to != nil || !strings.Contains(last.data, `"hp":0`) {
		t.Errorf("倒れたことを全員に知らせるはず: %+v", last)
	}
	now = now.Add(time.Second)
	cast()
	if got := d.count(opMagic); got != 3 {
		t.Errorf("倒れたゾンビには撃てないはず: %d", got)
	}
	ms.Positions["s1"].X = 0
	now = runZombies(ms, d, now, 20)
	if got := readVitals(uid, now).HP; r.hp != 0 || got != 100 {
		t.Errorf("倒れている間は何もしないはず: hp=%d", got)
	}
	runZombies(ms, d, now, 10)
	if r.hp != zombieHP {
		t.Errorf("30 秒後に戻るはず: %d", r.hp)
	}
}

func TestMagic_OutOfReach(t *testing.T) {
	ms, r, d := zombieRoom(t, "z-far", 9.5, 0)
	castMagic(ms, d, "s1", []byte(`{"id":"zombie:test"}`), time.Now())
	castMagic(ms, d, "unknown", []byte(`{"id":"zombie:test"}`), time.Now())
	castMagic(ms, d, "s1", []byte(`x`), time.Now())
	if r.hp != zombieHP || readVitals("z-far", time.Now()).MP != 100 {
		t.Error("届かないときは、何も起きず MP も減らないはず")
	}
}

func TestVitalsTick_NewcomerGetsVitalsAndZombiesOnce(t *testing.T) {
	ms, _, d := zombieRoom(t, "z-new", 100, 100)
	now := time.Now()
	vitalsTick(ms, d, 0, now)
	vitalsTick(ms, d, 10, now)
	if d.count(opVitals) != 1 || d.count(opZombies) != 1 || d.sent[0].data != `{"hp":100,"mp":100}` {
		t.Errorf("%+v", d.sent)
	}
}

type goldLossStore struct {
	goldFakeAccounts
	change map[string]int64
}

func (f *goldLossStore) WalletUpdate(_ context.Context, _ string, change map[string]int64, _ map[string]interface{}, _ bool) (map[string]int64, map[string]int64, error) {
	f.change = change
	return map[string]int64{goldKey: 1235 + change[goldKey]}, nil, nil
}

func TestLoseHalfGold(t *testing.T) {
	t.Cleanup(func() { goldCache.Delete("rich"); goldCache.Delete("poor") })
	nk := &goldLossStore{goldFakeAccounts: goldFakeAccounts{wallets: map[string]string{"rich": `{"gold":1235}`, "poor": `{}`}}}
	if lost, err := loseHalfGold(context.Background(), nk, "poor"); err != nil || lost.Lost != 0 || nk.change != nil {
		t.Errorf("0 なら何も書かないはず: %+v %v", lost, err)
	}
	if lost, err := loseHalfGold(context.Background(), nk, "rich"); err != nil || lost != (goldLost{"rich", 618, 617}) {
		t.Errorf("%+v %v", lost, err)
	}
	if got := cachedGold("rich"); got == nil || *got != 618 {
		t.Error("名札に出す値も減らすはず")
	}
	if _, err := loseHalfGold(context.Background(), nk, "unknown"); err == nil {
		t.Error("読めなければエラーのはず")
	}
}

func TestClaimTreasure_ZombieChestGivesTriple(t *testing.T) {
	nk := newTreasureStore(t)
	t.Cleanup(func() { goldCache.Delete("u-triple") })
	if got := mustClaimTreasureOf(t, nk, "u-triple", "chest005"); !strings.Contains(got, `"amount":300`) {
		t.Error(got)
	}
}
