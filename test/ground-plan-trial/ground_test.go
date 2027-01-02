package main

import (
	"reflect"
	"strings"
	"testing"
)

func line(kind string, f0, r0, f1, r1 int) planLine {
	return planLine{Kind: kind, From: planPos{f0, r0}, To: planPos{f1, r1}}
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

func TestLineCellsTurnsDiagonalIntoStairs(t *testing.T) {
	got := lineCells(pos{0, 0}, pos{2, -2})
	want := []pos{{0, 0}, {1, 0}, {1, -1}, {2, -1}, {2, -2}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestApplyPlanLaterLineWinsAndCountsChanges(t *testing.T) {
	before := block(kindRiver, 3, 3, -1, 1)
	res := applyPlan(before, plan{Lines: []planLine{line("path", 0, 0, 4, 0), line("erase", 3, -1, 3, -1)}})
	want := merge(block(kindPath, 0, 4, 0, 0), ground{pos{3, 1}: kindRiver})
	if !res.after.equal(want) {
		t.Errorf("after = %v, want %v", res.after, want)
	}
	if res.touched != 6 || res.changed != 6 || len(res.problems) != 0 {
		t.Errorf("touched=%d changed=%d problems=%v", res.touched, res.changed, res.problems)
	}
}

func TestApplyPlanReportsLimits(t *testing.T) {
	res := applyPlan(ground{}, plan{Lines: []planLine{line("path", 0, 0, 31, 0), line("lake", 0, 0, 1, 0)}})
	if len(res.problems) != 2 {
		t.Errorf("problems = %v", res.problems)
	}
}

func TestJudgeTellsPassAltAndFail(t *testing.T) {
	c := findCase(t, "前6")
	for _, tc := range []struct {
		l    planLine
		want verdict
	}{
		{line("path", 0, 0, 6, 0), verdictPass},
		{line("path", 1, 0, 6, 0), verdictAlt},
		{line("path", 0, 0, 0, 6), verdictFail},
		{line("river", 0, 0, 6, 0), verdictFail},
	} {
		if got, _, _ := judge(c, plan{Lines: []planLine{tc.l}}, false); got != tc.want {
			t.Errorf("%s: got %s, want %s", tc.l, got, tc.want)
		}
	}
}

func TestJudgeFromNextSwapsWhichCountingPasses(t *testing.T) {
	c := findCase(t, "前6")
	if got, _, _ := judge(c, plan{Lines: []planLine{line("path", 1, 0, 6, 0)}}, true); got != verdictPass {
		t.Errorf("隣から数えた案: got %s", got)
	}
	if got, detail, _ := judge(c, plan{Lines: []planLine{line("path", 0, 0, 6, 0)}}, true); got != verdictAlt || detail != "足元から数えた" {
		t.Errorf("足元から数えた案: got %s %q", got, detail)
	}
	// 数え方で結果の変わらない例文は、どちらでも同じ期待と比べる
	same := findCase(t, "横切る川")
	if got, _, _ := judge(same, plan{Lines: []planLine{line("river", 3, -3, 3, 3)}}, true); got != verdictPass {
		t.Errorf("横切る川: got %s", got)
	}
}

func TestJudgeComparesWithGroundAlreadyLaid(t *testing.T) {
	c := findCase(t, "池を消す")
	full := plan{Lines: []planLine{line("erase", 3, -1, 3, 1), line("erase", 4, -1, 4, 1), line("erase", 5, -1, 5, 1)}}
	if got, _, _ := judge(c, full, false); got != verdictPass {
		t.Errorf("池だけを消す案: got %s", got)
	}
	tooWide := plan{Lines: []planLine{line("erase", 3, -5, 5, -5), line("erase", 3, -1, 5, 1)}}
	if got, _, _ := judge(c, tooWide, false); got != verdictFail {
		t.Errorf("道まで消す案: got %s", got)
	}
}

func TestDescribeGroundListsRunsByTheShorterDirection(t *testing.T) {
	got := describeGround(block(kindPath, -10, 10, 4, 4))
	if want := "- path (道): right=4, forward=-10..10\n"; !strings.Contains(got, want) {
		t.Errorf("%q がない:\n%s", want, got)
	}
}
