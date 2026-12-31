package main

import (
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 入室の処理 (MatchJoin) より先に届いたメッセージの扱い。
//
// 大勢が同時に出入りすると MatchJoin が遅れ、入室直後に送られた初期位置や見える範囲のほうが先に届く。
// そのまま処理すると、あとから来た MatchJoin が名前・位置・見える範囲を空の値で上書きする。
// そこで、入室が済むまで取っておき、届いた順に処理する。

const (
	joinMaxWait               = 60 * time.Second // 入室を許可してから、これを過ぎたら来ないとみなす
	earlyMessageMaxPerSession = 100
)

// expectJoin は入室を許可したことを記録する。MatchJoin か MatchLeave で消す。
func (ms *matchState) expectJoin(sid string, now time.Time) {
	if ms.Joining == nil {
		ms.Joining = map[string]time.Time{}
	}
	ms.Joining[sid] = now
}

// messagesFromJoined は今処理してよいメッセージを返し、入室待ちの人の分は次回まで取っておく。
// 退室した人が直前に置いたブロックは残す。それ以外を処理すると、いない人の位置などが作り直されるので捨てる。
func (ms *matchState) messagesFromJoined(messages []runtime.MatchData, now time.Time) []runtime.MatchData {
	for sid, allowed := range ms.Joining {
		if now.Sub(allowed) > joinMaxWait {
			delete(ms.Joining, sid)
		}
	}
	ready := make([]runtime.MatchData, 0, len(ms.EarlyMessages)+len(messages))
	var early []runtime.MatchData
	held := map[string]int{}
	lastMove := map[string]int{} // sid -> early の中の移動の位置
	dropped := 0
	for _, batch := range [][]runtime.MatchData{ms.EarlyMessages, messages} {
		for _, msg := range batch {
			sid, isMove := msg.GetSessionId(), msg.GetOpCode() == opMoveTarget
			_, joined := ms.Presences[sid]
			_, joining := ms.Joining[sid]
			if joined || (!joining && msg.GetOpCode() == opBlockUpdate) {
				ready = append(ready, msg)
				continue
			}
			if !joining {
				continue
			}
			// 移動は最後の 1 件だけ残す。まとめて流すと回数制限に当たり、最後の位置が捨てられる
			if i, ok := lastMove[sid]; ok && isMove {
				early[i] = nil
				held[sid]--
			}
			if held[sid] >= earlyMessageMaxPerSession {
				dropped++
				continue
			}
			if isMove {
				lastMove[sid] = len(early)
			}
			held[sid]++
			early = append(early, msg)
		}
	}
	if dropped > 0 {
		logf("WARN dropped %d messages waiting for join\n", dropped)
	}
	ms.EarlyMessages = ms.EarlyMessages[:0:0]
	for _, msg := range early {
		if msg != nil {
			ms.EarlyMessages = append(ms.EarlyMessages, msg)
		}
	}
	return ready
}
