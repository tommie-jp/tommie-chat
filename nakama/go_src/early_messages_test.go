package main

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

type earlyMessage struct {
	runtime.MatchData
	sid, body string
	op        int64
}

func (m earlyMessage) GetSessionId() string { return m.sid }
func (m earlyMessage) GetOpCode() int64     { return m.op }

func earlyBodies(messages []runtime.MatchData) string {
	var out []string
	for _, m := range messages {
		out = append(out, m.(earlyMessage).body)
	}
	return strings.Join(out, ",")
}

func earlyRoom(joined ...string) *matchState {
	ms := &matchState{Presences: map[string]runtime.Presence{}}
	for _, sid := range joined {
		ms.Presences[sid] = farMovePresence{sid: sid}
	}
	return ms
}

func (ms *matchState) finishJoin(sid string) {
	delete(ms.Joining, sid)
	ms.Presences[sid] = farMovePresence{sid: sid}
}

func initPosFrom(sid, body string) runtime.MatchData {
	return earlyMessage{sid: sid, body: body, op: opInitPos}
}

// 入室の処理より先に届いた初期位置などは、入室が済んでから、届いた順に処理する
func TestEarlyMessages_WaitForJoin(t *testing.T) {
	now, ms := time.Now(), earlyRoom("a")
	ms.expectJoin("b", now)
	if got := earlyBodies(ms.messagesFromJoined([]runtime.MatchData{initPosFrom("b", "b1"), initPosFrom("a", "a1"), initPosFrom("b", "b2")}, now)); got != "a1" {
		t.Fatalf("入室前の人の分は待つはず: %q", got)
	}
	ms.finishJoin("b")
	if got := earlyBodies(ms.messagesFromJoined([]runtime.MatchData{initPosFrom("b", "b3"), initPosFrom("a", "a2")}, now)); got != "b1,b2,b3,a2" {
		t.Fatalf("入室後に届いた順で渡すはず: %q", got)
	}
	if got := ms.messagesFromJoined(nil, now); len(got) != 0 || len(ms.EarlyMessages) != 0 {
		t.Fatalf("同じ分を 2 回渡した: %q", earlyBodies(got))
	}
}

// 待つ間に長く歩いても、最後の位置が残る
func TestEarlyMessages_KeepLastMove(t *testing.T) {
	now, ms := time.Now(), earlyRoom()
	ms.expectJoin("b", now)
	ms.messagesFromJoined([]runtime.MatchData{initPosFrom("b", "init")}, now)
	for i := 0; i < earlyMessageMaxPerSession*2; i++ {
		ms.messagesFromJoined([]runtime.MatchData{earlyMessage{sid: "b", body: fmt.Sprint("move", i), op: opMoveTarget}}, now)
	}
	ms.finishJoin("b")
	want := fmt.Sprint("init,move", earlyMessageMaxPerSession*2-1)
	if got := earlyBodies(ms.messagesFromJoined(nil, now)); got != want {
		t.Errorf("got %q want %q", got, want)
	}
}

// 退室した人の分は、直前に置いたブロックだけを処理する。取っておくと、戻ったときに古い操作が流れる
func TestEarlyMessages_AfterLeave(t *testing.T) {
	now, ms := time.Now(), earlyRoom()
	got := earlyBodies(ms.messagesFromJoined([]runtime.MatchData{
		earlyMessage{sid: "gone", body: "move", op: opMoveTarget},
		earlyMessage{sid: "gone", body: "block", op: opBlockUpdate},
	}, now))
	if got != "block" || len(ms.EarlyMessages) != 0 {
		t.Errorf("got %q, 残り %d 件", got, len(ms.EarlyMessages))
	}
}

func TestEarlyMessages_AreBounded(t *testing.T) {
	now, ms := time.Now(), earlyRoom()
	ms.expectJoin("b", now)
	flood := make([]runtime.MatchData, earlyMessageMaxPerSession+50)
	for i := range flood {
		flood[i] = initPosFrom("b", fmt.Sprint(i))
	}
	ms.messagesFromJoined(flood, now)
	if len(ms.EarlyMessages) != earlyMessageMaxPerSession {
		t.Errorf("1 人分の上限と違う: %d", len(ms.EarlyMessages))
	}
	ms.messagesFromJoined(nil, now.Add(joinMaxWait+time.Second))
	if len(ms.EarlyMessages) != 0 || len(ms.Joining) != 0 {
		t.Error("入室が来ないのに残っている")
	}
}

func TestMatchJoinAttempt_MarksJoining(t *testing.T) {
	ms := earlyRoom()
	p := npcFakeJoiner{npcFakePresence{uid: "u1"}}
	if _, ok, reason := (&worldMatch{}).MatchJoinAttempt(context.Background(), npcNopLogger{}, nil, nil, nil, 0, ms, p, nil); !ok {
		t.Fatal(reason)
	}
	if _, ok := ms.Joining[p.GetSessionId()]; !ok {
		t.Error("入室待ちとして記録していない")
	}
}
