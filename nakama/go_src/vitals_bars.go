package main

import (
	"encoding/json"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 頭の上の棒に出す、ほかの人の HP と MP。
//
// 満タンは既定の値なので送らない。減っている人の分だけを、見えている人に 1 秒ごとにまとめて送る。
// 1 ずつの回復を毎秒送らないよう、barStep 刻みに丸め、変わったときだけ送る。

const barStep = 10

var barFull = vitalsView{vitalsMax, vitalsMax}

// vitalsBar は 1 人分の棒。hp が 0 なら、今倒れて満タンに戻ったところ
type vitalsBar struct {
	SID string `json:"sid"`
	vitalsView
}

// roundForBar は棒に出す値に丸める。hp の 0 は倒れた知らせなので、少しでも残っていれば 0 にしない
func roundForBar(v vitalsView) vitalsView {
	rounded := vitalsView{v.HP / barStep * barStep, v.MP / barStep * barStep}
	if v.HP > 0 {
		rounded.HP = max(rounded.HP, barStep)
	}
	return rounded
}

// tellBars は、見えている人の棒のうち、前に送った値から変わった分を送る
func (ms *matchState) tellBars(dispatcher runtime.MatchDispatcher, now time.Time) {
	worn := map[string]vitalsView{} // 減っている人
	for sid, p := range ms.Presences {
		if view := roundForBar(readVitals(p.GetUserId(), now)); view != barFull {
			worn[sid] = view
		}
	}
	for viewer := range ms.BarsSent {
		if _, ok := ms.Presences[viewer]; !ok {
			delete(ms.BarsSent, viewer)
		}
	}
	for viewer, p := range ms.Presences {
		sendBars(dispatcher, ms.changedBars(viewer, worn), []runtime.Presence{p})
	}
}

// changedBars は viewer に送る棒を選び、送ったものとして記録する。
// 見えなくなった人の記録は残す。画面側も値を残しているので、また見えたときに違っていれば送る
func (ms *matchState) changedBars(viewer string, worn map[string]vitalsView) []vitalsBar {
	var bars []vitalsBar
	sent := ms.BarsSent[viewer]
	for sid, view := range worn {
		if sent[sid] == view || !ms.canSee(viewer, sid) {
			continue
		}
		if sent == nil {
			sent = map[string]vitalsView{}
			if ms.BarsSent == nil {
				ms.BarsSent = map[string]map[string]vitalsView{}
			}
			ms.BarsSent[viewer] = sent
		}
		sent[sid] = view
		bars = append(bars, vitalsBar{sid, view})
	}
	for sid := range sent {
		if _, ok := ms.Presences[sid]; !ok {
			delete(sent, sid)
			continue
		}
		if _, ok := worn[sid]; !ok && ms.canSee(viewer, sid) {
			delete(sent, sid)
			bars = append(bars, vitalsBar{sid, barFull})
		}
	}
	return bars
}

// forgetBars は、出ていく人の記録を消す。その人の画面からも、見ていた人の画面からも、値が消えるため
func (ms *matchState) forgetBars(sid string) {
	delete(ms.BarsSent, sid)
	for _, sent := range ms.BarsSent {
		delete(sent, sid)
	}
}

// canSee は、viewer の画面に、ほかの人 sid のアバターがいるか
func (ms *matchState) canSee(viewer, sid string) bool {
	aoi, pos := ms.AOIs[viewer], ms.Positions[sid]
	return viewer != sid && aoi != nil && pos != nil && pos.CX >= 0 && aoi.containsChunk(pos.CX, pos.CZ)
}

// tellDeath は、uid の人が倒れたことを、見えている人に知らせる。画面側は棒を空にしてから満タンに戻す
func (ms *matchState) tellDeath(dispatcher runtime.MatchDispatcher, uid string) {
	for _, p := range ms.sessionsOf(uid) {
		sid := p.GetSessionId()
		var targets []runtime.Presence
		for viewer, q := range ms.Presences {
			if ms.canSee(viewer, sid) {
				targets = append(targets, q)
				delete(ms.BarsSent[viewer], sid)
			}
		}
		sendBars(dispatcher, []vitalsBar{{sid, vitalsView{0, vitalsMax}}}, targets)
	}
}

func sendBars(dispatcher runtime.MatchDispatcher, bars []vitalsBar, targets []runtime.Presence) {
	if len(bars) == 0 || len(targets) == 0 {
		return
	}
	data, err := json.Marshal(bars)
	if err != nil {
		logf("sendBars json.Marshal error: %v\n", err)
		return
	}
	if err := broadcastSafe(dispatcher, opVitalsBars, data, targets, nil, safeMessageSize); err != nil {
		logf("sendBars を配信できません: %v\n", err)
	}
}
