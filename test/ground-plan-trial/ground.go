package main

import (
	"fmt"
	"sort"
	"strings"
)

// 位置は、頼んだ人のいるタイルを原点に、前へ何枚 (F)・右へ何枚 (R) で持つ。
// サーバーの x と z には直さない (Haiku が向きを正しく使えるかだけを見るため)。
type pos struct{ F, R int }

type tileKind int

const (
	kindGrass tileKind = iota
	kindPath
	kindRiver
)

var (
	kindNames  = map[tileKind]string{kindPath: "path", kindRiver: "river"}
	kindLabels = map[tileKind]string{kindGrass: "草", kindPath: "道", kindRiver: "川"}
	kindMarks  = map[tileKind]string{kindGrass: ".", kindPath: "P", kindRiver: "R"}
)

const (
	viewRadius = 10  // Haiku に見せる範囲 (21×21 枚)
	coordLimit = 30  // forward と right の範囲
	maxLines   = 20  // 線の本数
	maxCells   = 128 // 変えるタイルの枚数 (setGroundTiles の上限と同じ)
)

// ground は草以外のタイルだけを持つ
type ground map[pos]tileKind

func (g ground) with(p pos, k tileKind) ground {
	out := make(ground, len(g)+1)
	for q, v := range g {
		out[q] = v
	}
	if k == kindGrass {
		delete(out, p)
	} else {
		out[p] = k
	}
	return out
}

func (g ground) equal(o ground) bool {
	if len(g) != len(o) {
		return false
	}
	for p, k := range g {
		if o[p] != k {
			return false
		}
	}
	return true
}

// merge は左から順に重ねる。後の地面が勝つ
func merge(parts ...ground) ground {
	out := ground{}
	for _, part := range parts {
		for p, k := range part {
			out[p] = k
		}
	}
	return out
}

// block は forward が f0〜f1、right が r0〜r1 の四角 (両端を含む)
func block(k tileKind, f0, f1, r0, r1 int) ground {
	out := ground{}
	for f := min(f0, f1); f <= max(f0, f1); f++ {
		for r := min(r0, r1); r <= max(r0, r1); r++ {
			out[pos{f, r}] = k
		}
	}
	return out
}

// without は cells の所を草に戻す
func without(g ground, cells ground) ground {
	out := ground{}
	for p, k := range g {
		if _, gone := cells[p]; !gone {
			out[p] = k
		}
	}
	return out
}

type tileRun struct{ fixed, lo, hi int }

// runsOf は種類 k のタイルを、行ごと (byRow) か列ごとの、続いた区間にまとめる
func runsOf(g ground, k tileKind, byRow bool) []tileRun {
	lines := map[int][]int{}
	for p, v := range g {
		if v != k || abs(p.F) > viewRadius || abs(p.R) > viewRadius {
			continue
		}
		if byRow {
			lines[p.F] = append(lines[p.F], p.R)
		} else {
			lines[p.R] = append(lines[p.R], p.F)
		}
	}
	fixed := make([]int, 0, len(lines))
	for f := range lines {
		fixed = append(fixed, f)
	}
	sort.Ints(fixed)
	var runs []tileRun
	for _, f := range fixed {
		vals := lines[f]
		sort.Ints(vals)
		start := vals[0]
		for i := 1; i <= len(vals); i++ {
			if i < len(vals) && vals[i] == vals[i-1]+1 {
				continue
			}
			runs = append(runs, tileRun{f, start, vals[i-1]})
			if i < len(vals) {
				start = vals[i]
			}
		}
	}
	return runs
}

func span(lo, hi int) string {
	if lo == hi {
		return fmt.Sprint(lo)
	}
	return fmt.Sprintf("%d..%d", lo, hi)
}

// describeGround は、Haiku に渡す「今の地面」の文を作る。
// 絵だけだと列を数え間違えるので、草以外のタイルを数字でも書く。
func describeGround(g ground) string {
	var b strings.Builder
	fmt.Fprintf(&b, "足元のタイル (forward=0, right=0): %s\n", kindLabels[g[pos{0, 0}]])
	b.WriteString("草以外のタイル (ここにない所は草):\n")
	count := 0
	for _, k := range []tileKind{kindPath, kindRiver} {
		rows, cols := runsOf(g, k, true), runsOf(g, k, false)
		if len(rows) <= len(cols) {
			for _, r := range rows {
				fmt.Fprintf(&b, "- %s (%s): forward=%d, right=%s\n", kindNames[k], kindLabels[k], r.fixed, span(r.lo, r.hi))
			}
			count += len(rows)
		} else {
			for _, r := range cols {
				fmt.Fprintf(&b, "- %s (%s): right=%d, forward=%s\n", kindNames[k], kindLabels[k], r.fixed, span(r.lo, r.hi))
			}
			count += len(cols)
		}
	}
	if count == 0 {
		b.WriteString("- なし (全部が草)\n")
	}
	fmt.Fprintf(&b, "絵 (上が前、右が右。左端が right=-%d、右端が right=%d。「.」草 「P」道 「R」川 「@」あなた):\n", viewRadius, viewRadius)
	for f := viewRadius; f >= -viewRadius; f-- {
		fmt.Fprintf(&b, "forward=%+3d |", f)
		for r := -viewRadius; r <= viewRadius; r++ {
			mark := kindMarks[g[pos{f, r}]]
			if f == 0 && r == 0 {
				mark = "@"
			}
			b.WriteString(" " + mark)
		}
		b.WriteByte('\n')
	}
	return b.String()
}

// plan は Haiku の答え (schema.json の形)
type plan struct {
	Lines   []planLine `json:"lines"`
	Message string     `json:"message"`
}

type planLine struct {
	Kind string  `json:"kind"`
	From planPos `json:"from"`
	To   planPos `json:"to"`
}

type planPos struct {
	Forward int `json:"forward"`
	Right   int `json:"right"`
}

func (l planLine) String() string {
	return fmt.Sprintf("%s (%d,%d)→(%d,%d)", l.Kind, l.From.Forward, l.From.Right, l.To.Forward, l.To.Right)
}

// lineCells は a から b までのタイル。斜めの線は、辺でつながる階段にする
func lineCells(a, b pos) []pos {
	nf, nr := abs(b.F-a.F), abs(b.R-a.R)
	sf, sr := sign(b.F-a.F), sign(b.R-a.R)
	cells := []pos{a}
	for f, r := 0, 0; f < nf || r < nr; {
		if f < nf && (r >= nr || f*nr <= r*nf) {
			f++
		} else {
			r++
		}
		cells = append(cells, pos{a.F + sf*f, a.R + sr*r})
	}
	return cells
}

type applied struct {
	after    ground
	touched  int      // 線が通ったタイルの枚数 (重なりは 1 枚に数える)
	changed  int      // 種類が変わった枚数
	problems []string // 決まり (本数・枚数・範囲・種類) に合わない所
}

// applyPlan は、サーバーがするはずの検査と同じ決まりで、案を地面に当てはめる
func applyPlan(before ground, p plan) applied {
	res := applied{after: merge(before)}
	if len(p.Lines) > maxLines {
		res.problems = append(res.problems, fmt.Sprintf("線が %d 本 (上限 %d)", len(p.Lines), maxLines))
	}
	touched := map[pos]bool{}
	for i, l := range p.Lines {
		var k tileKind
		switch l.Kind {
		case "path":
			k = kindPath
		case "river":
			k = kindRiver
		case "erase":
			k = kindGrass
		default:
			res.problems = append(res.problems, fmt.Sprintf("線 %d の kind %q が不明", i, l.Kind))
			continue
		}
		from, to := pos{l.From.Forward, l.From.Right}, pos{l.To.Forward, l.To.Right}
		if outOfRange(from) || outOfRange(to) {
			res.problems = append(res.problems, fmt.Sprintf("線 %d が範囲の外: %s", i, l))
			continue
		}
		for _, c := range lineCells(from, to) {
			touched[c] = true
			res.after = res.after.with(c, k)
		}
	}
	res.touched = len(touched)
	if res.touched > maxCells {
		res.problems = append(res.problems, fmt.Sprintf("タイルが %d 枚 (上限 %d)", res.touched, maxCells))
	}
	for c := range touched {
		if before[c] != res.after[c] {
			res.changed++
		}
	}
	return res
}

func outOfRange(p pos) bool { return abs(p.F) > coordLimit || abs(p.R) > coordLimit }

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func sign(v int) int {
	switch {
	case v > 0:
		return 1
	case v < 0:
		return -1
	}
	return 0
}
