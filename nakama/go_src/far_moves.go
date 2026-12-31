package main

import (
	"github.com/heroiclabs/nakama-common/runtime"
)

// 遠い人への移動通知の間引き。
//
// 近い人には毎回送り、遠い人には farMoveIntervalTicks ごとに 1 回だけ送る。
// 間の通知は捨てずに最後の 1 件を残す。捨てると、最後の移動が届かなかった人の画面で
// 相手が古い位置に止まったままになる。

const farMoveIntervalTicks = 3 // 10Hz の 3 tick ごと = 約 3.3Hz

// farMove は遠い人へまだ送っていない、最後の移動。
type farMove struct {
	data []byte
	far  []runtime.Presence
}

// holdFarMove は最後の移動を残す。前の分は新しい位置で置き換わる。
// 前の分の宛先のうち今回の far にいない人は、近くにいて今送ったか、見えなくなったかのどちらか。
func (ms *matchState) holdFarMove(senderSID string, data []byte, far []runtime.Presence) {
	if len(far) == 0 {
		delete(ms.PendingFarMoves, senderSID)
		return
	}
	ms.PendingFarMoves[senderSID] = farMove{data: data, far: far}
}

// flushFarMoves は残しておいた移動を送る。残した後に見えなくなった人と退出した人には送らない。
func (ms *matchState) flushFarMoves(dispatcher runtime.MatchDispatcher, tick int64) {
	if tick%farMoveIntervalTicks != 0 || len(ms.PendingFarMoves) == 0 {
		return
	}
	for sid, mv := range ms.PendingFarMoves {
		delete(ms.PendingFarMoves, sid)
		sender, okSender := ms.Presences[sid]
		pos, okPos := ms.Positions[sid]
		if !okSender || !okPos {
			continue
		}
		targets := make([]runtime.Presence, 0, len(mv.far))
		for _, p := range mv.far {
			viewerSID := p.GetSessionId()
			aoi, watching := ms.AOIs[viewerSID]
			if _, present := ms.Presences[viewerSID]; present && watching && aoi.containsChunk(pos.CX, pos.CZ) {
				targets = append(targets, p)
			}
		}
		if len(targets) == 0 {
			continue
		}
		if err := dispatcher.BroadcastMessage(opMoveTarget, mv.data, targets, sender, true); err != nil {
			logf("WARN flushFarMoves sid=%s: %v\n", shortSID(sid), err)
		}
	}
}
