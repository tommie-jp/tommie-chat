package main

import (
	"testing"

	"github.com/tommie/nakama-tommie-chat/groundplan"
)

func line(kind string, f0, r0, f1, r1 int) groundplan.Line {
	return groundplan.Line{Kind: kind, From: groundplan.Point{Forward: f0, Right: r0}, To: groundplan.Point{Forward: f1, Right: r1}}
}

func findCase(t *testing.T, id string) trialCase {
	t.Helper()
	for _, c := range trialCases() {
		if c.ID == id {
			return c
		}
	}
	t.Fatalf("例文 %q がない", id)
	return trialCase{}
}

func TestCases_HaveUniqueIDsAndAnExpectation(t *testing.T) {
	seen := map[string]bool{}
	for _, c := range trialCases() {
		if seen[c.ID] {
			t.Errorf("ID %q が重なっている", c.ID)
		}
		seen[c.ID] = true
		if c.Check == nil && len(c.Want) == 0 {
			t.Errorf("%s: 期待する結果がない", c.ID)
		}
	}
}

func TestApplyPlan_LaterLineWinsAndCountsChanges(t *testing.T) {
	before := block(kindRiver, 3, 3, -1, 1)
	res, err := applyPlan(before, plan{Lines: []groundplan.Line{line("path", 0, 0, 4, 0), line("erase", 3, -1, 3, -1)}})
	if err != nil {
		t.Fatal(err)
	}
	want := merge(block(kindPath, 0, 4, 0, 0), ground{pos{F: 3, R: 1}: kindRiver})
	if !equalGround(res.after, want) {
		t.Errorf("after = %v, want %v", res.after, want)
	}
	if res.touched != 6 || res.changed != 6 {
		t.Errorf("touched=%d changed=%d", res.touched, res.changed)
	}
	if len(before) != 3 {
		t.Errorf("元の地面を書き換えた: %v", before)
	}
}

func TestJudge_TellsPassAltAndFail(t *testing.T) {
	c := findCase(t, "前6")
	for _, tc := range []struct {
		l    groundplan.Line
		want verdict
	}{
		{line("path", 0, 0, 6, 0), verdictPass},
		{line("path", 1, 0, 6, 0), verdictAlt},
		{line("path", 0, 0, 0, 6), verdictFail},
		{line("river", 0, 0, 6, 0), verdictFail},
		{line("path", 0, 0, 31, 0), verdictFail}, // 範囲の外
	} {
		if got, _, _ := judge(c, plan{Lines: []groundplan.Line{tc.l}}, false); got != tc.want {
			t.Errorf("%s: got %s, want %s", tc.l, got, tc.want)
		}
	}
}

func TestJudge_FailsWhenTheMessageShowsInternalCoordinates(t *testing.T) {
	c := findCase(t, "前6")
	lines := []groundplan.Line{line("path", 0, 0, 6, 0)}
	if got, _, _ := judge(c, plan{Lines: lines, Message: "前へ 6 枚の道です (forward=0〜6)。"}, false); got != verdictFail {
		t.Errorf("座標の出た一言: got %s", got)
	}
	// 英語の指示では、forward と right はふつうの言葉として出る
	if got, _, _ := judge(c, plan{Lines: lines, Message: "A road 6 tiles forward, to your right side."}, false); got != verdictPass {
		t.Errorf("英語の一言: got %s", got)
	}
}

func TestJudge_FromNextSwapsWhichCountingPasses(t *testing.T) {
	c := findCase(t, "前6")
	if got, _, _ := judge(c, plan{Lines: []groundplan.Line{line("path", 1, 0, 6, 0)}}, true); got != verdictPass {
		t.Errorf("隣から数えた案: got %s", got)
	}
	if got, detail, _ := judge(c, plan{Lines: []groundplan.Line{line("path", 0, 0, 6, 0)}}, true); got != verdictAlt || detail != "足元から数えた" {
		t.Errorf("足元から数えた案: got %s %q", got, detail)
	}
	// 数え方で結果の変わらない例文は、どちらでも同じ期待と比べる
	same := findCase(t, "横切る川")
	if got, _, _ := judge(same, plan{Lines: []groundplan.Line{line("river", 3, -3, 3, 3)}}, true); got != verdictPass {
		t.Errorf("横切る川: got %s", got)
	}
}

func TestJudge_ComparesWithGroundAlreadyLaid(t *testing.T) {
	c := findCase(t, "池を消す")
	onlyPond := plan{Lines: []groundplan.Line{line("erase", 3, -1, 3, 1), line("erase", 4, -1, 4, 1), line("erase", 5, -1, 5, 1)}}
	if got, _, _ := judge(c, onlyPond, false); got != verdictPass {
		t.Errorf("池だけを消す案: got %s", got)
	}
	pathToo := plan{Lines: append([]groundplan.Line{line("erase", 3, -5, 5, -5)}, onlyPond.Lines...)}
	if got, _, _ := judge(c, pathToo, false); got != verdictFail {
		t.Errorf("道まで消す案: got %s", got)
	}
}
