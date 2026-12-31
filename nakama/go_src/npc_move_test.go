package main

import (
	"context"
	"encoding/json"
	"math"
	"testing"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

const npcMoveTestWorld = 987655

func npcPlayer(x, z float64) *playerPos { return &playerPos{X: x, Z: z} }

// npcMoveRoom は NPC と、uid ごとに 1 人ずつのいる部屋を作る
func npcMoveRoom(t *testing.T, players map[string]*playerPos) *matchState {
	t.Helper()
	t.Cleanup(func() { npcPositions.Delete(npcMoveTestWorld) })
	ms := &matchState{
		WorldID:   npcMoveTestWorld,
		Npcs:      []*npcActor{newNpcActor(&npcShiro)},
		Presences: map[string]runtime.Presence{},
		Positions: map[string]*playerPos{},
	}
	ms.Npcs[0].walk.roll = func() float64 { return 0.5 }
	for uid, pos := range players {
		ms.Presences["s-"+uid] = npcFakePresence{uid: uid}
		ms.Positions["s-"+uid] = pos
	}
	return ms
}

// npcRun は d の間 NPC を動かし、終わりの時刻を返す
func npcRun(ms *matchState, disp runtime.MatchDispatcher, from time.Time, d time.Duration) time.Time {
	ticks := int64(d / (100 * time.Millisecond))
	for i := int64(0); i < ticks; i++ {
		npcTick(ms, disp, i, from.Add(time.Duration(i)*100*time.Millisecond))
	}
	return from.Add(d)
}

func npcDistTo(ms *matchState, p *playerPos) float64 {
	return math.Hypot(p.X-ms.Npcs[0].walk.x, p.Z-ms.Npcs[0].walk.z)
}

func npcFromHome(ms *matchState) float64 {
	return math.Hypot(ms.Npcs[0].walk.x-npcShiro.X, ms.Npcs[0].walk.z-npcShiro.Z)
}

func TestNpcMove_ApproachesVisitorAndStopsShort(t *testing.T) {
	p := npcPlayer(npcShiro.X+7, npcShiro.Z)
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": p})
	npcRun(ms, &npcFakeDispatcher{}, npcT0, 6*time.Second)
	if d := npcDistTo(ms, p); math.Abs(d-npcStopDist) > 0.05 {
		t.Errorf("相手との距離: %.2f", d)
	}
}

func TestNpcMove_DoesNotKeepChasingStranger(t *testing.T) {
	p := npcPlayer(npcShiro.X+7, npcShiro.Z)
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": p})
	npcRun(ms, &npcFakeDispatcher{}, npcT0, npcGreetTime+30*time.Second)
	if d := npcFromHome(ms); d > npcStrollRange+0.05 {
		t.Errorf("そばを離れず元の場所に戻らない: %.2f", d)
	}
}

// Shiro は入室した人を迎えに行き、離れた所にいるキタちゃんは行かない
func TestNpcMove_OnlyShiroGreetsAtSpawn(t *testing.T) {
	spawn := npcPlayer(0, 0)
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": spawn})
	ms.Npcs = newNpcActorsForTest()
	shiro, kita := ms.Npcs[0], ms.Npcs[1]
	now := npcRun(ms, &npcFakeDispatcher{}, npcT0, 6*time.Second)
	if d := shiro.distTo(spawn); math.Abs(d-npcStopDist) > 0.05 {
		t.Errorf("Shiro が迎えに来ない: %.2f", d)
	}
	for i := 0; i < 600; i++ {
		now = npcRun(ms, &npcFakeDispatcher{}, now, 300*time.Millisecond)
		if kita.isNear(spawn) {
			t.Fatal("キタちゃんが初期位置の人に届く所まで来た")
		}
	}
}

// npcSide は p の画面で見た横のずれ (左右で符号が変わる)
func npcSide(npc *npcActor, p *playerPos) float64 {
	return (npc.walk.x-p.X)*math.Cos(p.CamTurn) + (npc.walk.z-p.Z)*math.Sin(p.CamTurn)
}

// どの方向から来ても、カメラがどちら向きでも、相手の正面と真後ろには立たず、2 匹は左右に分かれる
func TestNpcMove_StandsOnBothSidesOfView(t *testing.T) {
	for _, cam := range []float64{0, 0.7, math.Pi / 2, -2.5, math.Pi} {
		for _, start := range [][4]float64{
			{0, 5, 0, 5},     // 同じ場所から
			{0, 5, 0.3, 8},   // 同じ方向から
			{0, 2, 0, -9},    // 反対側から
			{-6, 1, -9, 0.5}, // 横から
			{0, 0, 0, 0},     // 相手と同じ場所から
		} {
			p := npcPlayer(-2, -13)
			p.CamTurn = cam
			ms := npcMoveRoom(t, map[string]*playerPos{"u1": p})
			ms.Npcs = newNpcActorsForTest()
			for i, npc := range ms.Npcs {
				npc.walk.x, npc.walk.z = p.X+start[2*i], p.Z+start[2*i+1]
				npc.lastUID, npc.lastAt = "u1", npcT0
			}
			check := func(when string) {
				t.Helper()
				a, b := npcSide(ms.Npcs[0], p), npcSide(ms.Npcs[1], p)
				if a*b >= 0 || math.Min(math.Abs(a), math.Abs(b)) < npcSideMin-0.05 {
					t.Errorf("カメラ %.1f 開始 %v %s: 横のずれ %.2f と %.2f", cam, start, when, a, b)
				}
				for _, npc := range ms.Npcs {
					if d := npc.distTo(p); d > npcStopDist+npcStopSlack+0.05 {
						t.Errorf("カメラ %.1f 開始 %v %s: %s が離れている %.2f", cam, start, when, npc.def.Name, d)
					}
					if npc.walk.moving {
						t.Errorf("カメラ %.1f 開始 %v %s: %s が動き続けている", cam, start, when, npc.def.Name)
					}
				}
			}
			now := npcRun(ms, &npcFakeDispatcher{}, npcT0, 9*time.Second)
			check("着いた後")
			for i := 0; i < 20; i++ { // 2 マス/秒で斜めに歩く
				p.X, p.Z = p.X+0.16, p.Z+0.12
				now = npcRun(ms, &npcFakeDispatcher{}, now, 100*time.Millisecond)
			}
			now = npcRun(ms, &npcFakeDispatcher{}, now, 7*time.Second)
			check("相手が動いた後")
			p.CamTurn += math.Pi / 3
			npcRun(ms, &npcFakeDispatcher{}, now, 7*time.Second)
			check("カメラが回った後")
		}
	}
}

// 休んでいる間は、ほかの NPC と重ならない (歩いて横を通り過ぎるのはよい)
func TestNpcMove_RestsApart(t *testing.T) {
	for try := 0; try < 50; try++ { // 行き先は乱数で決まる
		ms := npcMoveRoom(t, map[string]*playerPos{"u1": npcPlayer(200, 200)})
		ms.Npcs = newNpcActorsForTest()
		shiro, kita := ms.Npcs[0], ms.Npcs[1]
		shiro.def = &npcDef{ID: "npc:shiro", X: npcKita.X, Z: npcKita.Z}
		shiro.walk.x, shiro.walk.z = npcKita.X, npcKita.Z
		shiro.walk.restUntil = npcT0.Add(time.Hour)
		kita.walk.restUntil = npcT0.Add(time.Hour)
		now, rested := npcT0, 0
		for i := 0; i < 200; i++ {
			now = npcRun(ms, &npcFakeDispatcher{}, now, npcMoveTicks*100*time.Millisecond)
			if kita.walk.moving || (kita.walk.x == npcKita.X && kita.walk.z == npcKita.Z) {
				continue // 歩いている途中か、まだ動き出していない
			}
			rested++
			if gap := math.Hypot(shiro.walk.x-kita.walk.x, shiro.walk.z-kita.walk.z); gap < npcGap-0.05 {
				t.Fatalf("重なったまま休んでいる: %.2f", gap)
			}
		}
		if rested == 0 {
			t.Fatal("重なった場所から動かない")
		}
	}
}

func newNpcActorsForTest() []*npcActor {
	return []*npcActor{newNpcActor(&npcShiro), newNpcActor(&npcKita)}
}

// 自分から近づく範囲が重なると、2 匹が同じ人に寄ってくる
func TestNpcDefs_GreetAreasDoNotOverlap(t *testing.T) {
	for i, a := range npcDefs {
		for _, b := range npcDefs[i+1:] {
			if d := math.Hypot(a.X-b.X, a.Z-b.Z); d < 2*npcGreetRange {
				t.Errorf("%s と %s が近すぎる: %.1f", a.Name, b.Name, d)
			}
		}
	}
}

// 2 匹は別々に動き、位置も別々に届く
func TestNpcMove_EachNpcHasOwnPosition(t *testing.T) {
	withNpcService(t, nil)
	npcSvc.cfg.worlds[npcMoveTestWorld] = true
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": npcPlayer(npcKita.X-7, npcKita.Z)})
	ms.Npcs = newNpcActors(npcMoveTestWorld)
	npcRun(ms, &npcFakeDispatcher{}, npcT0, 6*time.Second)
	out, err := rpcGetNpcs(context.Background(), nil, nil, nil, `{"worldId":987655}`)
	var list struct{ Npcs []npcDef }
	if err != nil || json.Unmarshal([]byte(out), &list) != nil || len(list.Npcs) != 2 {
		t.Fatalf("getNpcs: %s (%v)", out, err)
	}
	for i, npc := range ms.Npcs {
		if got := list.Npcs[i]; got.ID != npc.def.ID || got.X != npc.walk.x || got.Z != npc.walk.z {
			t.Errorf("%s の位置: %+v", npc.def.Name, got)
		}
	}
	if d := ms.Npcs[1].distTo(ms.Positions["s-u1"]); math.Abs(d-npcStopDist) > 0.05 {
		t.Errorf("キタちゃんが近くの人に近づかない: %.2f", d)
	}
}

func TestNpcMove_FollowsPartnerThenGoesHome(t *testing.T) {
	p := npcPlayer(npcShiro.X+12, npcShiro.Z)
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": p})
	ms.Npcs[0].lastUID, ms.Npcs[0].lastAt = "u1", npcT0
	now := npcRun(ms, &npcFakeDispatcher{}, npcT0, 10*time.Second)
	if d := npcDistTo(ms, p); math.Abs(d-npcStopDist) > 0.05 {
		t.Errorf("話し相手について行かない: %.2f", d)
	}
	npcRun(ms, &npcFakeDispatcher{}, now, npcReplyWindow+30*time.Second)
	if d := npcFromHome(ms); d > npcStrollRange+0.05 {
		t.Errorf("会話が終わっても戻らない: %.2f", d)
	}
}

func TestNpcMove_DoesNotFollowTooFar(t *testing.T) {
	p := npcPlayer(npcShiro.X+npcFollowRange+1, npcShiro.Z)
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": p})
	ms.Npcs[0].lastUID, ms.Npcs[0].lastAt = "u1", npcT0
	npcRun(ms, &npcFakeDispatcher{}, npcT0, 20*time.Second)
	if d := npcFromHome(ms); d > npcStrollRange+0.05 {
		t.Errorf("範囲の外の相手を追っている: %.2f", d)
	}
}

func TestNpcMove_StandsStillForSmallShift(t *testing.T) {
	p := npcPlayer(npcShiro.X+5, npcShiro.Z)
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": p})
	ms.Npcs[0].lastUID, ms.Npcs[0].lastAt = "u1", npcT0
	now := npcRun(ms, &npcFakeDispatcher{}, npcT0, 6*time.Second)
	before := ms.Npcs[0].walk.x
	p.X += npcStopSlack / 2
	npcRun(ms, &npcFakeDispatcher{}, now, 3*time.Second)
	if ms.Npcs[0].walk.x != before {
		t.Error("相手が少し動いただけで動いた")
	}
}

type npcMoveDispatcher struct {
	runtime.MatchDispatcher
	toAll [][]byte
	some  int
}

func (d *npcMoveDispatcher) BroadcastMessage(op int64, data []byte, to []runtime.Presence, _ runtime.Presence, _ bool) error {
	if op != opNpcMove {
		return nil
	}
	if to == nil {
		d.toAll = append(d.toAll, data)
	} else {
		d.some++
	}
	return nil
}

// 止まった位置は全員に届き、後から来る人が getNpcs で得る位置とも一致する
func TestNpcMove_PublishesFinalPosition(t *testing.T) {
	withNpcService(t, nil)
	npcSvc.cfg.worlds[npcMoveTestWorld] = true
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": npcPlayer(npcShiro.X+7, npcShiro.Z)})
	d := &npcMoveDispatcher{}
	npcRun(ms, d, npcT0, 6*time.Second)
	if len(d.toAll) != 1 {
		t.Fatalf("全員への配信: %d 回", len(d.toAll))
	}
	var got npcDef
	if err := json.Unmarshal(d.toAll[0], &got); err != nil || got.ID != npcShiro.ID || math.Abs(got.X-ms.Npcs[0].walk.x) > 0.01 {
		t.Errorf("配信: %s (%v)", d.toAll[0], err)
	}
	out, err := rpcGetNpcs(context.Background(), nil, nil, nil, `{"worldId":987655}`)
	var list struct{ Npcs []npcDef }
	if err != nil || json.Unmarshal([]byte(out), &list) != nil || len(list.Npcs) != len(npcDefs) || list.Npcs[0].X != ms.Npcs[0].walk.x {
		t.Errorf("getNpcs の位置: %s (%v)", out, err)
	}
	if list.Npcs[0].X == npcShiro.X {
		t.Error("元の場所を返している")
	}
}

func TestNpcMove_IdleRoomSendsNothing(t *testing.T) {
	ms := npcMoveRoom(t, nil)
	d := &npcMoveDispatcher{}
	npcRun(ms, d, npcT0, time.Minute)
	if len(d.toAll)+d.some != 0 || npcFromHome(ms) != 0 {
		t.Error("誰もいない部屋で動いている")
	}
	npcTick(&matchState{}, d, 0, npcT0) // NPC のいない部屋でも落ちない
}
