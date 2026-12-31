package main

import (
	"testing"

	"github.com/heroiclabs/nakama-common/runtime"
)

type farMoveSent struct {
	data string
	to   []string
}

type farMoveDispatcher struct {
	runtime.MatchDispatcher
	sent []farMoveSent
}

func (d *farMoveDispatcher) BroadcastMessage(_ int64, data []byte, to []runtime.Presence, _ runtime.Presence, _ bool) error {
	m := farMoveSent{data: string(data)}
	for _, p := range to {
		m.to = append(m.to, p.GetSessionId())
	}
	d.sent = append(d.sent, m)
	return nil
}

type farMovePresence struct {
	runtime.Presence
	sid string
}

func (p farMovePresence) GetSessionId() string { return p.sid }

// mover は (32,32) にいて、viewer はそこを含む範囲を見ている
func farMoveRoom() (*matchState, []runtime.Presence) {
	mover, viewer := farMovePresence{sid: "mover-session"}, farMovePresence{sid: "viewer-session"}
	return &matchState{
		Presences:       map[string]runtime.Presence{mover.sid: mover, viewer.sid: viewer},
		Positions:       map[string]*playerPos{mover.sid: {CX: 32, CZ: 32}},
		AOIs:            map[string]*playerAOI{viewer.sid: {30, 30, 36, 36}},
		PendingFarMoves: map[string]farMove{},
	}, []runtime.Presence{viewer}
}

// 送らない tick に届いた最後の移動も、次の送る tick で必ず届く
func TestFarMoves_LastMoveIsDelivered(t *testing.T) {
	ms, far := farMoveRoom()
	d := &farMoveDispatcher{}
	ms.holdFarMove("mover-session", []byte("1"), far)
	ms.flushFarMoves(d, 1)
	ms.holdFarMove("mover-session", []byte("2"), far)
	ms.flushFarMoves(d, 2)
	if len(d.sent) != 0 {
		t.Fatalf("間引く tick で送った: %v", d.sent)
	}
	ms.flushFarMoves(d, 3)
	if len(d.sent) != 1 || d.sent[0].data != "2" || len(d.sent[0].to) != 1 || d.sent[0].to[0] != "viewer-session" {
		t.Fatalf("最後の移動だけを 1 回送るはず: %v", d.sent)
	}
	ms.flushFarMoves(d, 6)
	if len(d.sent) != 1 {
		t.Error("同じ移動を 2 回送った")
	}
}

func TestFarMoves_SkipsThoseWhoNoLongerSee(t *testing.T) {
	cases := map[string]func(ms *matchState){
		"見る範囲が変わった":  func(ms *matchState) { ms.AOIs["viewer-session"] = &playerAOI{0, 0, 3, 3} },
		"動いた人が範囲を出た": func(ms *matchState) { ms.Positions["mover-session"].CX = 50 },
		"見ていた人が退出した": func(ms *matchState) { delete(ms.Presences, "viewer-session") },
		"動いた人が退出した":  func(ms *matchState) { delete(ms.Presences, "mover-session") },
		"近くに来て送信済み":  func(ms *matchState) { ms.holdFarMove("mover-session", []byte("2"), nil) },
	}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			ms, far := farMoveRoom()
			d := &farMoveDispatcher{}
			ms.holdFarMove("mover-session", []byte("1"), far)
			change(ms)
			ms.flushFarMoves(d, 3)
			if len(d.sent) != 0 || len(ms.PendingFarMoves) != 0 {
				t.Errorf("送った: %v, 残り: %d", d.sent, len(ms.PendingFarMoves))
			}
		})
	}
}
