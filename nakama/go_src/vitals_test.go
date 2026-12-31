package main

import (
	"testing"
	"time"
)

func freshVitals(t *testing.T, uid string) {
	t.Helper()
	t.Cleanup(func() {
		vitalsMu.Lock()
		defer vitalsMu.Unlock()
		delete(vitalsByUID, uid)
	})
}

func TestVitals_HurtThenSafeThenRegen(t *testing.T) {
	uid, t0 := "vitals-hurt", time.Now()
	freshVitals(t, uid)
	if hit, died := hurt(uid, 10, t0); !hit || died {
		t.Fatalf("hit=%v died=%v", hit, died)
	}
	if hit, _ := hurt(uid, 10, t0.Add(hurtSafeTime-1)); hit {
		t.Error("無敵の間は減らないはず")
	}
	for after, want := range map[time.Duration]int{0: 90, hpRegenDelay: 90, hpRegenDelay + 3*time.Second: 93, time.Hour: 100} {
		if after == time.Hour {
			continue // 満タンになると記録が消えるので、最後に確かめる
		}
		if got := readVitals(uid, t0.Add(after)).HP; got != want {
			t.Errorf("%v 後: %d want %d", after, got, want)
		}
	}
	if got := readVitals(uid, t0.Add(time.Hour)); got != (vitalsView{100, 100}) {
		t.Errorf("満タンで止まるはず: %v", got)
	}
	if _, ok := vitalsByUID[uid]; ok {
		t.Error("満タンの人の記録が残っている")
	}
}

func TestVitals_DeathRefillsAndProtects(t *testing.T) {
	uid, now := "vitals-death", time.Now()
	freshVitals(t, uid)
	for i := 1; i <= 10; i++ {
		_, died := hurt(uid, 10, now)
		if died != (i == 10) {
			t.Fatalf("%d 回目: died=%v", i, died)
		}
		if i < 10 {
			now = now.Add(hurtSafeTime)
		}
	}
	if got := readVitals(uid, now); got != (vitalsView{100, 100}) {
		t.Errorf("死んだら満タンに戻るはず: %v", got)
	}
	if hit, _ := hurt(uid, 10, now.Add(deathSafeTime-1)); hit {
		t.Error("原点へ戻るまでは減らないはず")
	}
}

func TestVitals_MagicCostAndInterval(t *testing.T) {
	uid, now := "vitals-magic", time.Now()
	freshVitals(t, uid)
	if !spendMagic(uid, now) || spendMagic(uid, now.Add(magicInterval-1)) {
		t.Fatal("続けざまには撃てないはず")
	}
	if got := readVitals(uid, now).MP; got != 90 {
		t.Errorf("MP=%d", got)
	}
	casts := 1
	for spendMagic(uid, now.Add(magicInterval*time.Duration(casts))) {
		casts++
	}
	// 撃つ間にも少し回復するので、10 回より少し多く撃てる
	if casts < 10 || casts > 12 {
		t.Errorf("MP が尽きるまでに %d 回撃てた", casts)
	}
	if got := readVitals(uid, now.Add(time.Hour)).MP; got != 100 {
		t.Errorf("回復するはず: %d", got)
	}
}
