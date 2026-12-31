package main

import (
	"encoding/json"
	"math"
	"math/rand/v2"
	"sync"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

// AI の NPC の移動。行き先は規則だけで決め、API は呼ばない (match loop からだけ触る)。
//
//	1. 話し相手 (最後の返事から 30 秒以内) について行く
//	2. 縄張りに来た人に、1 度だけ自分から近づく
//	3. 誰もいなければ、元の場所の周りを散歩する (離れていれば戻る)

const (
	npcMoveTicks = 3 // 何 tick ごとに動かすか (10 Hz なので 0.3 秒)
	npcMoveStep  = npcMoveTicks * 0.1

	npcFollowSpeed = 1.8 // マス/秒。プレイヤー (2.0) より少し遅い
	npcWalkSpeed   = 1.5

	npcStopDist  = 2.0  // 相手との間隔
	npcStopSlack = 1.0  // 止まった後は、これだけ余計に離れるまで動かない (小刻みに動かないように)
	npcArriveEps = 0.01 // 着いたとみなす誤差

	npcFollowRange = 15.0             // 話し相手について行く範囲 (元の場所からの距離)
	npcSideAngle   = math.Pi / 3      // 立つ所の、相手の視線からの角度 (左右の斜め前と斜め後ろ)
	npcSideMin     = 1.0              // 相手の画面で、これより横にずれていれば姿が重ならない
	npcGap         = 1.8              // NPC どうしが空ける間隔 (姿と名前が重ならない距離)
	npcGreetRange  = 8.0              // 自分から近づく範囲 (元の場所からの距離)
	npcGreetTime   = 30 * time.Second // 1 人のそばにいる時間
	npcGreetAgain  = 10 * time.Minute // 同じ人にまた近づくまで
	npcStrollRange = 3.0
	npcRestMin     = 4 * time.Second
	npcRestMax     = 10 * time.Second
)

// npcWalk は移動の状態
type npcWalk struct {
	x, z   float64
	moving bool
	aimX   float64 // moving の間の行き先
	aimZ   float64

	greetUID   string // 近づいている相手
	greetUntil time.Time
	greeted    map[string]time.Time // userID -> 最後に近づいた時刻

	strolling bool
	strollX   float64
	strollZ   float64
	restUntil time.Time

	roll func() float64 // 0 以上 1 未満の乱数
}

func newNpcWalk(def *npcDef) npcWalk {
	return npcWalk{x: def.X, z: def.Z, greeted: map[string]time.Time{}, roll: rand.Float64}
}

type npcGoal struct {
	x, z, speed float64
}

// place は落ち着く場所 (歩いていれば行き先) を返す
func (w *npcWalk) place() (x, z float64) {
	if w.moving {
		return w.aimX, w.aimZ
	}
	return w.x, w.z
}

type npcPosKey struct {
	worldID int
	npcID   string
}

// npcPositions は NPC の今の位置 (npcPosKey -> [2]float64)。match loop の外の getNpcs が読む
var npcPositions sync.Map

// homeDist は NPC の元の場所からの距離
func (r *npcActor) homeDist(p *playerPos) float64 { return math.Hypot(p.X-r.def.X, p.Z-r.def.Z) }

// findUser は userID の人の位置を返す。複数のタブで入っていれば NPC に最も近いものを選ぶ
func (r *npcActor) findUser(ms *matchState, uid string, maxHomeDist float64) *playerPos {
	var best *playerPos
	bestDist := math.Inf(1)
	for sid, pos := range ms.Positions {
		p, ok := ms.Presences[sid]
		if !ok || p.GetUserId() != uid || pos.CX < 0 || !(r.homeDist(pos) <= maxHomeDist) {
			continue
		}
		if d := math.Hypot(pos.X-r.walk.x, pos.Z-r.walk.z); d < bestDist {
			best, bestDist = pos, d
		}
	}
	return best
}

// pickGreet は、まだ近づいていない人のうち最も近い人を選ぶ
func (r *npcActor) pickGreet(ms *matchState, now time.Time) string {
	for uid, at := range r.walk.greeted {
		if now.Sub(at) >= npcGreetAgain {
			delete(r.walk.greeted, uid)
		}
	}
	best, bestDist := "", math.Inf(1)
	for sid, pos := range ms.Positions {
		p, ok := ms.Presences[sid]
		if !ok || pos.CX < 0 || !(r.homeDist(pos) <= npcGreetRange) {
			continue
		}
		if _, done := r.walk.greeted[p.GetUserId()]; done {
			continue
		}
		if d := math.Hypot(pos.X-r.walk.x, pos.Z-r.walk.z); d < bestDist {
			best, bestDist = p.GetUserId(), d
		}
	}
	return best
}

// isFree は、その場所がほかの NPC と重ならないかを返す。
// 互いに避け合うと動き続けるので、一覧で後ろの NPC だけが前の NPC を避ける
func (r *npcActor) isFree(ms *matchState, x, z float64) bool {
	for _, other := range ms.Npcs {
		if other == r {
			return true
		}
		if ox, oz := other.walk.place(); math.Hypot(x-ox, z-oz) < npcGap {
			return false
		}
	}
	return true
}

// viewSide は、p の画面で (x, z) が p からどれだけ横にずれて見えるかを返す (左右で符号が変わる)
func viewSide(p *playerPos, x, z float64) float64 {
	return (x-p.X)*math.Cos(p.CamTurn) + (z-p.Z)*math.Sin(p.CamTurn)
}

// isClear は、p の画面で (x, z) に立つ姿が、p とも、先に p のそばにいる NPC とも重ならないかを返す
func (r *npcActor) isClear(ms *matchState, p *playerPos, x, z float64) bool {
	side := viewSide(p, x, z)
	if math.Abs(side) < npcSideMin || !r.isFree(ms, x, z) {
		return false
	}
	for _, other := range ms.Npcs {
		if other == r {
			break
		}
		ox, oz := other.walk.place()
		if math.Hypot(ox-p.X, oz-p.Z) <= npcStopDist+npcStopSlack && math.Abs(side-viewSide(p, ox, oz)) < npcSideMin {
			return false
		}
	}
	return true
}

// beside は p のそばの行き先を決める。カメラは p の真後ろにあるので、正面と真後ろを避け、
// 左右の斜め前か斜め後ろのうち、空いていて最も近い所に立つ
func (r *npcActor) beside(ms *matchState, p *playerPos, speed float64) npcGoal {
	w := &r.walk
	if !w.moving && r.distTo(p) <= npcStopDist+npcStopSlack && r.isClear(ms, p, w.x, w.z) {
		return npcGoal{w.x, w.z, speed}
	}
	best, bestDist := npcGoal{w.x, w.z, speed}, math.Inf(1)
	toCamera := p.CamTurn + math.Pi/2
	for _, turn := range []float64{npcSideAngle, -npcSideAngle, math.Pi - npcSideAngle, npcSideAngle - math.Pi} {
		x, z := p.X+math.Cos(toCamera+turn)*npcStopDist, p.Z+math.Sin(toCamera+turn)*npcStopDist
		if d := math.Hypot(x-w.x, z-w.z); d < bestDist && r.isClear(ms, p, x, z) {
			best, bestDist = npcGoal{x, z, speed}, d
		}
	}
	return best
}

// goal は今の行き先を決める。動く必要がなければ false
func (r *npcActor) goal(ms *matchState, now time.Time) (npcGoal, bool) {
	w := &r.walk
	if r.lastUID != "" && now.Sub(r.lastAt) <= npcReplyWindow {
		if p := r.findUser(ms, r.lastUID, npcFollowRange); p != nil {
			w.greeted[r.lastUID] = now
			w.greetUID, w.strolling, w.restUntil = "", false, now.Add(npcRestMin)
			return r.beside(ms, p, npcFollowSpeed), true
		}
	}
	if w.greetUID == "" {
		if uid := r.pickGreet(ms, now); uid != "" {
			w.greetUID, w.greetUntil = uid, now.Add(npcGreetTime)
			w.greeted[uid] = now
		}
	}
	if w.greetUID != "" {
		if p := r.findUser(ms, w.greetUID, npcGreetRange); p != nil && now.Before(w.greetUntil) {
			w.strolling, w.restUntil = false, now.Add(npcRestMin)
			return r.beside(ms, p, npcWalkSpeed), true
		}
		w.greetUID = ""
	}
	if !w.strolling {
		if now.Before(w.restUntil) && r.isFree(ms, w.x, w.z) {
			return npcGoal{}, false
		}
		angle, dist := w.roll()*2*math.Pi, w.roll()*npcStrollRange
		x, z := r.def.X+math.Cos(angle)*dist, r.def.Z+math.Sin(angle)*dist
		if !r.isFree(ms, x, z) {
			return npcGoal{}, false // 次の回に選び直す
		}
		w.strolling, w.strollX, w.strollZ = true, x, z
	}
	return npcGoal{w.strollX, w.strollZ, npcWalkSpeed}, true
}

// advance は行き先へ 1 歩進む。進んだら true
func (w *npcWalk) advance(g npcGoal, now time.Time) bool {
	dx, dz := g.x-w.x, g.z-w.z
	dist := math.Hypot(dx, dz)
	if !(dist > npcArriveEps) {
		if w.strolling {
			w.strolling = false
			w.restUntil = now.Add(npcRestMin + time.Duration(w.roll()*float64(npcRestMax-npcRestMin)))
		}
		return false
	}
	step := math.Min(g.speed*npcMoveStep, dist)
	w.aimX, w.aimZ = g.x, g.z
	w.x += dx / dist * step
	w.z += dz / dist * step
	return true
}

// npcTick は部屋の NPC を動かす (match loop 内、毎 tick 呼ぶ)
func npcTick(ms *matchState, dispatcher runtime.MatchDispatcher, tick int64, now time.Time) {
	if tick%npcMoveTicks != 0 || len(ms.Presences) == 0 {
		return
	}
	for _, npc := range ms.Npcs {
		npc.move(ms, dispatcher, now)
	}
}

// move は 1 歩動かし、位置が変われば配信する
func (r *npcActor) move(ms *matchState, dispatcher runtime.MatchDispatcher, now time.Time) {
	w := &r.walk
	g, ok := r.goal(ms, now)
	moved := ok && w.advance(g, now)
	stopped := w.moving && !moved
	w.moving = moved
	if !moved && !stopped {
		return
	}
	npcPositions.Store(npcPosKey{ms.WorldID, r.def.ID}, [2]float64{w.x, w.z})
	// 歩いている間は見えている人にだけ送る。止まったときは、後から近くに来る人のために全員へ送る
	var targets []runtime.Presence
	if moved {
		world := getWorld(ms.WorldID)
		if world == nil {
			return
		}
		half := float64(world.worldSize()) / 2
		if targets = ms.collectAOITargets(r.def.ID, int((w.x+half)/chunkSize), int((w.z+half)/chunkSize)); len(targets) == 0 {
			return
		}
	}
	data, err := json.Marshal(struct {
		ID string  `json:"id"`
		X  float64 `json:"x"`
		Z  float64 `json:"z"`
	}{r.def.ID, math.Round(w.x*100) / 100, math.Round(w.z*100) / 100})
	if err != nil {
		logf("npcAI: 位置を JSON にできません: %v\n", err)
		return
	}
	if err := dispatcher.BroadcastMessage(opNpcMove, data, targets, nil, true); err != nil {
		logf("npcAI: 位置を配信できません: %v\n", err)
	}
}
