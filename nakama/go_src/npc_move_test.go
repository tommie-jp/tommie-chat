package main

import (
	"context"
	"encoding/json"
	"math"
	"strings"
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
		Npc:       &npcRoom{noticed: map[string]bool{}, walk: newNpcWalk()},
		Presences: map[string]runtime.Presence{},
		Positions: map[string]*playerPos{},
	}
	ms.Npc.walk.roll = func() float64 { return 0.5 }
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
	return math.Hypot(p.X-ms.Npc.walk.x, p.Z-ms.Npc.walk.z)
}

func npcFromHome(ms *matchState) float64 {
	return math.Hypot(ms.Npc.walk.x-npcKita.X, ms.Npc.walk.z-npcKita.Z)
}

func TestNpcMove_ApproachesVisitorAndStopsShort(t *testing.T) {
	p := npcPlayer(npcKita.X+7, npcKita.Z)
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": p})
	npcRun(ms, &npcFakeDispatcher{}, npcT0, 6*time.Second)
	if d := npcDistTo(ms, p); math.Abs(d-npcStopDist) > 0.05 {
		t.Errorf("相手との距離: %.2f", d)
	}
}

func TestNpcMove_DoesNotKeepChasingStranger(t *testing.T) {
	p := npcPlayer(npcKita.X+7, npcKita.Z)
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": p})
	npcRun(ms, &npcFakeDispatcher{}, npcT0, npcGreetTime+30*time.Second)
	if d := npcFromHome(ms); d > npcStrollRange+0.05 {
		t.Errorf("そばを離れず元の場所に戻らない: %.2f", d)
	}
}

// 初期位置に入室しただけの人は、発言の届く範囲に入らない
func TestNpcMove_StaysAwayFromSpawn(t *testing.T) {
	spawn := npcPlayer(0, 0)
	near := npcPlayer(npcKita.X-npcGreetRange/math.Sqrt2, npcKita.Z-npcGreetRange/math.Sqrt2)
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": spawn, "u2": near})
	now := npcT0
	for i := 0; i < 600; i++ {
		now = npcRun(ms, &npcFakeDispatcher{}, now, 300*time.Millisecond)
		if ms.Npc.isNear(spawn) {
			t.Fatalf("初期位置の人に届く所まで来た: (%.1f, %.1f)", ms.Npc.walk.x, ms.Npc.walk.z)
		}
	}
}

func TestNpcMove_FollowsPartnerThenGoesHome(t *testing.T) {
	p := npcPlayer(npcKita.X+12, npcKita.Z)
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": p})
	ms.Npc.lastUID, ms.Npc.lastAt = "u1", npcT0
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
	p := npcPlayer(npcKita.X+npcFollowRange+1, npcKita.Z)
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": p})
	ms.Npc.lastUID, ms.Npc.lastAt = "u1", npcT0
	npcRun(ms, &npcFakeDispatcher{}, npcT0, 20*time.Second)
	if d := npcFromHome(ms); d > npcStrollRange+0.05 {
		t.Errorf("範囲の外の相手を追っている: %.2f", d)
	}
}

func TestNpcMove_StandsStillForSmallShift(t *testing.T) {
	p := npcPlayer(npcKita.X+5, npcKita.Z)
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": p})
	ms.Npc.lastUID, ms.Npc.lastAt = "u1", npcT0
	now := npcRun(ms, &npcFakeDispatcher{}, npcT0, 6*time.Second)
	before := ms.Npc.walk.x
	p.X += npcStopSlack / 2
	npcRun(ms, &npcFakeDispatcher{}, now, 3*time.Second)
	if ms.Npc.walk.x != before {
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
	ms := npcMoveRoom(t, map[string]*playerPos{"u1": npcPlayer(npcKita.X+7, npcKita.Z)})
	d := &npcMoveDispatcher{}
	npcRun(ms, d, npcT0, 6*time.Second)
	if len(d.toAll) != 1 {
		t.Fatalf("全員への配信: %d 回", len(d.toAll))
	}
	var got npcDef
	if err := json.Unmarshal(d.toAll[0], &got); err != nil || got.ID != npcKita.ID || math.Abs(got.X-ms.Npc.walk.x) > 0.01 {
		t.Errorf("配信: %s (%v)", d.toAll[0], err)
	}
	out, err := rpcGetNpcs(context.Background(), nil, nil, nil, `{"worldId":987655}`)
	var list struct{ Npcs []npcDef }
	if err != nil || json.Unmarshal([]byte(out), &list) != nil || len(list.Npcs) != 1 || list.Npcs[0].X != ms.Npc.walk.x {
		t.Errorf("getNpcs の位置: %s (%v)", out, err)
	}
	if strings.Contains(out, `"x":8,`) {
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
