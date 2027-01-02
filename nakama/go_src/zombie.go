package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

// ゾンビ。Zombie が true の宝箱に 1 匹ずついて、そばをうろつき、近づいた人を追う。
// 触れた人の HP を減らす。プレイヤーは魔法で倒せる。状態は match loop からだけ触る。

const (
	zombieHP     = 30
	zombieDamage = 10
	magicDamage  = 10

	zombieRoam        = 3.0  // うろつく範囲 (箱からの距離、マス)
	zombieLeash       = 6.0  // 追っても、これより箱から離れない
	zombieNotice      = 5.0  // 人に気づく距離
	zombieAngryNotice = 12.0 // 魔法を受けた後に、人に気づく距離
	zombieAngryTime   = 10 * time.Second
	zombieTouch       = 1.0 // 触れたとみなす距離
	zombieCloseUp     = 0.6 // 追うときは、ここまで寄る
	zombieRoamSpeed   = 0.7 // マス/秒
	zombieChaseSpeed  = 1.5 // プレイヤー (2.0) より遅い
	zombieRespawn     = 30 * time.Second
	zombieRestMin     = 2 * time.Second
	zombieRestMax     = 6 * time.Second

	magicReach = 9.0 // 魔法の届く距離。画面側は 8 マスで、位置の遅れの分だけ余裕を持たせる

	goldLossTimeout = 10 * time.Second
)

type zombie struct {
	id           string
	homeX, homeZ float64
	x, z         float64
	hp           int
	isMoving     bool
	isRoaming    bool // roamX, roamZ へ向かっている
	roamX, roamZ float64
	restUntil    time.Time
	angryUntil   time.Time
	respawnAt    time.Time
	roll         func() float64 // 0 以上 1 未満の乱数
}

// zombieView は画面に送る状態。hp が 0 なら倒れている
type zombieView struct {
	ID string  `json:"id"`
	X  float64 `json:"x"`
	Z  float64 `json:"z"`
	HP int     `json:"hp"`
}

// newZombies は、その部屋の、ゾンビのいる宝箱に 1 匹ずつ置く
func newZombies(worldID int) []*zombie {
	var list []*zombie
	for _, def := range treasures {
		if def.worldID == worldID && def.Zombie {
			list = append(list, newZombie("zombie:"+def.ID, def.X, def.Z))
		}
	}
	return list
}

func newZombie(id string, x, z float64) *zombie {
	return &zombie{id: id, homeX: x, homeZ: z, x: x, z: z - zombieRoam/2, hp: zombieHP, roll: rand.Float64}
}

func (r *zombie) view() zombieView {
	return zombieView{r.id, math.Round(r.x*100) / 100, math.Round(r.z*100) / 100, r.hp}
}

// tellZombies はゾンビの状態を送る。部屋を移った直後の人が前の部屋の分を使わないよう、部屋の番号を付ける
func (ms *matchState) tellZombies(dispatcher runtime.MatchDispatcher, list []*zombie, targets []runtime.Presence) {
	views := make([]zombieView, 0, len(list))
	for _, r := range list {
		views = append(views, r.view())
	}
	sendJSON(dispatcher, opZombies, map[string]any{"worldId": ms.WorldID, "zombies": views}, targets)
}

// isInRoom は、入室が済んで位置が分かっている人か
func (ms *matchState) isInRoom(sid string, pos *playerPos) bool {
	_, ok := ms.Presences[sid]
	return ok && pos.CX >= 0
}

// zombieTick はゾンビを動かし、触れた人の HP を減らす (match loop 内、毎 tick 呼ぶ)
func zombieTick(nk runtime.NakamaModule, ms *matchState, dispatcher runtime.MatchDispatcher, tick int64, now time.Time) {
	if len(ms.Presences) == 0 {
		return
	}
	for _, r := range ms.Zombies {
		if r.hp <= 0 {
			if now.Before(r.respawnAt) {
				continue
			}
			*r = *newZombie(r.id, r.homeX, r.homeZ)
			ms.tellZombies(dispatcher, []*zombie{r}, nil)
		}
		if tick%npcMoveTicks == 0 {
			ms.moveZombie(dispatcher, r, now)
		}
		ms.bite(nk, dispatcher, r, now)
	}
}

// moveZombie は 1 歩動かす。歩いている間は見えている人に、止まったときは後から来る人のために全員に知らせる
func (ms *matchState) moveZombie(dispatcher runtime.MatchDispatcher, r *zombie, now time.Time) {
	moved := r.step(ms, now)
	stopped := r.isMoving && !moved
	r.isMoving = moved
	if stopped {
		ms.tellZombies(dispatcher, []*zombie{r}, nil)
	}
	if !moved {
		return
	}
	if targets := ms.viewersAt(r.x, r.z); len(targets) > 0 {
		ms.tellZombies(dispatcher, []*zombie{r}, targets)
	}
}

// viewersAt は (x, z) が見えている人
func (ms *matchState) viewersAt(x, z float64) []runtime.Presence {
	world := getWorld(ms.WorldID)
	if world == nil {
		return nil
	}
	half := float64(world.worldSize()) / 2
	return ms.collectAOITargets("", int((x+half)/chunkSize), int((z+half)/chunkSize))
}

// prey は、気づいている人のうち最も近い人
func (r *zombie) prey(ms *matchState, now time.Time) *playerPos {
	notice := zombieNotice
	if now.Before(r.angryUntil) {
		notice = zombieAngryNotice
	}
	var nearest *playerPos
	for sid, pos := range ms.Positions {
		if d := math.Hypot(pos.X-r.x, pos.Z-r.z); d <= notice && ms.isInRoom(sid, pos) {
			nearest, notice = pos, d
		}
	}
	return nearest
}

func (r *zombie) step(ms *matchState, now time.Time) bool {
	if p := r.prey(ms, now); p != nil {
		r.isRoaming, r.restUntil = false, now.Add(zombieRestMin)
		x, z := r.withinLeash(p.X, p.Z)
		return r.walk(x, z, zombieChaseSpeed, zombieCloseUp)
	}
	if !r.isRoaming {
		if now.Before(r.restUntil) {
			return false
		}
		angle, dist := r.roll()*2*math.Pi, r.roll()*zombieRoam
		r.isRoaming, r.roamX, r.roamZ = true, r.homeX+math.Cos(angle)*dist, r.homeZ+math.Sin(angle)*dist
	}
	if r.walk(r.roamX, r.roamZ, zombieRoamSpeed, npcArriveEps) {
		return true
	}
	r.isRoaming = false
	r.restUntil = now.Add(zombieRestMin + time.Duration(r.roll()*float64(zombieRestMax-zombieRestMin)))
	return false
}

// withinLeash は (x, z) を、箱から離れてよい範囲に収める
func (r *zombie) withinLeash(x, z float64) (float64, float64) {
	dx, dz := x-r.homeX, z-r.homeZ
	if d := math.Hypot(dx, dz); d > zombieLeash {
		return r.homeX + dx/d*zombieLeash, r.homeZ + dz/d*zombieLeash
	}
	return x, z
}

// walk は (x, z) へ、手前 stop マスまで 1 歩進む。もう着いていれば false
func (r *zombie) walk(x, z, speed, stop float64) bool {
	dx, dz := x-r.x, z-r.z
	dist := math.Hypot(dx, dz)
	if !(dist > stop+npcArriveEps) {
		return false
	}
	step := math.Min(speed*npcMoveStep, dist-stop)
	r.x += dx / dist * step
	r.z += dz / dist * step
	return true
}

// bite は、触れている人の HP を減らす
func (ms *matchState) bite(nk runtime.NakamaModule, dispatcher runtime.MatchDispatcher, r *zombie, now time.Time) {
	for sid, pos := range ms.Positions {
		if math.Hypot(pos.X-r.x, pos.Z-r.z) > zombieTouch || !ms.isInRoom(sid, pos) {
			continue
		}
		p := ms.Presences[sid]
		uid := p.GetUserId()
		hit, died := hurt(uid, zombieDamage, now)
		if !hit {
			continue
		}
		mine := ms.sessionsOf(uid)
		if died {
			logf("zombie: 倒された uid=%s%s\n", uid, dn(uid))
			sendJSON(dispatcher, opDied, struct{}{}, mine)
			ms.tellDeath(dispatcher, uid)
			go loseGoldAndTell(nk, ms.WorldID, uid)
		}
		for _, q := range mine {
			ms.syncVitals(dispatcher, q.GetSessionId(), q, now)
		}
	}
}

// castMagic は、sid の人がゾンビに魔法を撃ったときの処理
func castMagic(ms *matchState, dispatcher runtime.MatchDispatcher, sid string, data []byte, now time.Time) {
	var req struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(data, &req); err != nil {
		logf("castMagic json.Unmarshal error: %v\n", err)
		return
	}
	pos, ok := ms.Positions[sid]
	if !ok || !ms.isInRoom(sid, pos) {
		return
	}
	for _, r := range ms.Zombies {
		if r.id != req.ID || r.hp <= 0 || math.Hypot(pos.X-r.x, pos.Z-r.z) > magicReach {
			continue
		}
		uid := ms.Presences[sid].GetUserId()
		if !spendMagic(uid, now) {
			return
		}
		r.hp -= magicDamage
		r.angryUntil = now.Add(zombieAngryTime)
		sendJSON(dispatcher, opMagic, map[string]string{"id": r.id, "sid": sid}, ms.viewersAt(r.x, r.z))
		if r.hp <= 0 {
			r.hp, r.isMoving, r.respawnAt = 0, false, now.Add(zombieRespawn)
			ms.tellZombies(dispatcher, []*zombie{r}, nil)
		} else if targets := ms.viewersAt(r.x, r.z); len(targets) > 0 {
			ms.tellZombies(dispatcher, []*zombie{r}, targets)
		}
		for _, q := range ms.sessionsOf(uid) {
			ms.syncVitals(dispatcher, q.GetSessionId(), q, now)
		}
		return
	}
}

// goldLost は、死んだ人が失ったゴールド。ほかの人の名札にも出すので、部屋の全員へ知らせる
type goldLost struct {
	UID  string `json:"uid"`
	Gold int64  `json:"gold"` // 失った後の所持数
	Lost int64  `json:"lost"`
}

// loseHalfGold は所持ゴールドの半分を減らす。端数は手元に残す
func loseHalfGold(ctx context.Context, nk runtime.NakamaModule, uid string) (goldLost, error) {
	account, err := nk.AccountGetId(ctx, uid)
	if err != nil {
		return goldLost{}, fmt.Errorf("read account: %w", err)
	}
	gold, err := walletGold(account)
	if err != nil {
		return goldLost{}, err
	}
	lost := goldLost{UID: uid, Gold: gold, Lost: gold / 2}
	if lost.Lost > 0 {
		updated, _, err := nk.WalletUpdate(ctx, uid, map[string]int64{goldKey: -lost.Lost}, nil, false)
		if err != nil {
			return goldLost{}, fmt.Errorf("update wallet: %w", err)
		}
		lost.Gold = updated[goldKey]
	}
	goldCache.Store(uid, lost.Gold)
	return lost, nil
}

// loseGoldAndTell は DB を待つので、match loop を止めないよう goroutine で呼ぶ
func loseGoldAndTell(nk runtime.NakamaModule, worldID int, uid string) {
	ctx, cancel := context.WithTimeout(context.Background(), goldLossTimeout)
	defer cancel()
	lost, err := loseHalfGold(ctx, nk, uid)
	if err != nil {
		logf("zombie: ゴールドを減らせません uid=%s: %v\n", uid, err)
		return
	}
	logf("zombie: ゴールドを失った lost=%d gold=%d uid=%s%s\n", lost.Lost, lost.Gold, uid, dn(uid))
	tellGold(ctx, nk, uid, lost.Gold)
	if _, err := signalRoom(ctx, nk, worldID, "goldLost", lost); err != nil {
		logf("zombie: 部屋に知らせられません: %v\n", err)
	}
}
