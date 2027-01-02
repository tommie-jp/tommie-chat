package main

import (
	"encoding/json"
	"sync"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

// HP と MP。ユーザーごとに持ち、同じ人の別画面でも共通。
// サーバーのメモリだけに置くので、再読み込みしても残り、サーバーを再起動すると満タンに戻る。

const (
	vitalsMax = 100

	mpRegenEvery = time.Second      // MP が 1 戻るまで
	hpRegenEvery = time.Second      // HP が 1 戻るまで
	hpRegenDelay = 10 * time.Second // 攻撃を受けてから、HP が戻り始めるまで

	hurtSafeTime  = 2 * time.Second // 攻撃を受けた後の無敵時間
	deathSafeTime = 3 * time.Second // 死んで初期位置へ戻るまでの無敵時間

	magicCost     = 10
	magicInterval = 900 * time.Millisecond // 画面側は 1 秒おき。通信の揺れで弾かないように短くする

	vitalsTicks = 10 // 何 tick ごとに回復を知らせるか (1 秒)
)

type vitals struct {
	hp, mp     int
	hpAt, mpAt time.Time // 回復を数え始める時刻
	safeUntil  time.Time // 無敵が終わる時刻
	castAt     time.Time // 次に魔法を使える時刻
}

// vitalsView は画面に出す値
type vitalsView struct {
	HP int `json:"hp"`
	MP int `json:"mp"`
}

var (
	vitalsMu sync.Mutex
	// 満タンの人は置かない
	vitalsByUID = map[string]*vitals{}
)

// regen は、at から now までの回復を足した値と、次に数え始める時刻を返す
func regen(value int, at, now time.Time, every time.Duration) (int, time.Time) {
	if gain := int(now.Sub(at) / every); gain > 0 {
		value = min(vitalsMax, value+gain)
		at = at.Add(time.Duration(gain) * every)
	}
	if value == vitalsMax && at.Before(now) {
		at = now
	}
	return value, at
}

// vitalsNow は、回復を済ませた今の値を返す。vitalsMu を取ってから呼ぶ
func vitalsNow(uid string, now time.Time) vitals {
	v, ok := vitalsByUID[uid]
	if !ok {
		return vitals{hp: vitalsMax, mp: vitalsMax, hpAt: now, mpAt: now}
	}
	next := *v
	next.hp, next.hpAt = regen(v.hp, v.hpAt, now, hpRegenEvery)
	next.mp, next.mpAt = regen(v.mp, v.mpAt, now, mpRegenEvery)
	return next
}

func readVitals(uid string, now time.Time) vitalsView {
	vitalsMu.Lock()
	defer vitalsMu.Unlock()
	v := vitalsNow(uid, now)
	if v.hp == vitalsMax && v.mp == vitalsMax && now.After(v.safeUntil) && now.After(v.castAt) {
		delete(vitalsByUID, uid)
	}
	return vitalsView{v.hp, v.mp}
}

// hurt は damage を与える。無敵の間は hit が false。HP が尽きたら died が true で、満タンに戻す
func hurt(uid string, damage int, now time.Time) (hit, died bool) {
	vitalsMu.Lock()
	defer vitalsMu.Unlock()
	v := vitalsNow(uid, now)
	if now.Before(v.safeUntil) {
		return false, false
	}
	v.hp -= damage
	v.hpAt, v.safeUntil = now.Add(hpRegenDelay), now.Add(hurtSafeTime)
	if v.hp <= 0 {
		v, died = vitals{hp: vitalsMax, mp: vitalsMax, hpAt: now, mpAt: now, safeUntil: now.Add(deathSafeTime)}, true
	}
	vitalsByUID[uid] = &v
	return true, died
}

// spendMagic は魔法 1 回分の MP を使う。足りないか、続けざまなら false
func spendMagic(uid string, now time.Time) bool {
	vitalsMu.Lock()
	defer vitalsMu.Unlock()
	v := vitalsNow(uid, now)
	if v.mp < magicCost || now.Before(v.castAt) {
		return false
	}
	v.mp -= magicCost
	v.castAt = now.Add(magicInterval)
	vitalsByUID[uid] = &v
	return true
}

// vitalsTick は、値が変わった人と入ってきた人に、1 秒ごとに知らせる
func vitalsTick(ms *matchState, dispatcher runtime.MatchDispatcher, tick int64, now time.Time) {
	if tick%vitalsTicks != 0 {
		return
	}
	for sid, p := range ms.Presences {
		ms.syncVitals(dispatcher, sid, p, now)
	}
	ms.tellBars(dispatcher, now)
}

// syncVitals は、最後に知らせた値と違うときだけ知らせる。初めての人には、部屋のゾンビも知らせる
func (ms *matchState) syncVitals(dispatcher runtime.MatchDispatcher, sid string, p runtime.Presence, now time.Time) {
	view := readVitals(p.GetUserId(), now)
	sent, known := ms.VitalsSent[sid]
	if known && sent == view {
		return
	}
	if ms.VitalsSent == nil {
		ms.VitalsSent = map[string]vitalsView{}
	}
	ms.VitalsSent[sid] = view
	sendJSON(dispatcher, opVitals, view, []runtime.Presence{p})
	if !known && len(ms.Zombies) > 0 {
		ms.tellZombies(dispatcher, ms.Zombies, []runtime.Presence{p})
	}
}

// sessionsOf は、この部屋にいる uid の人の全画面
func (ms *matchState) sessionsOf(uid string) []runtime.Presence {
	var found []runtime.Presence
	for _, p := range ms.Presences {
		if p.GetUserId() == uid {
			found = append(found, p)
		}
	}
	return found
}

// sendJSON は payload を配信する。targets が nil なら部屋の全員へ
func sendJSON(dispatcher runtime.MatchDispatcher, op int64, payload any, targets []runtime.Presence) {
	data, err := json.Marshal(payload)
	if err != nil {
		logf("op=%d を JSON にできません: %v\n", op, err)
		return
	}
	if err := dispatcher.BroadcastMessage(op, data, targets, nil, true); err != nil {
		logf("op=%d を配信できません: %v\n", op, err)
	}
}
