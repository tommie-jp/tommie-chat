// Package groundplan は、地面の編集の「文章で敷く」のうち、Claude に渡す文と、返ってきた案の読み取りを持つ。
//
// 位置は、頼んだ人のいるタイルを原点に、前へ何枚 (F)・右へ何枚 (R) で表す。部屋の x と z へは Frame で直す。
// Nakama には依存しない。サーバー (ground_plan.go) と、例文で確かめるプログラム (cmd/groundplantrial) が、
// 同じ指示文と同じ読み取りを使うために、ここへ分けてある。設計は docs/design/60-設計-地面の編集.md
package groundplan

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
)

// SystemPrompt は Claude に渡す指示文。変えたら、cmd/groundplantrial で例文を流して確かめる
//
//go:embed system_prompt.txt
var SystemPrompt string

// Schema は、答えの形 (output_config.format の json_schema)
//
//go:embed schema.json
var Schema []byte

// Kind はタイルの種類。番号は、サーバーの保存 (ground_edit.go の groundKind*) と同じ
type Kind uint8

const (
	Grass Kind = iota // 何も敷いていない
	Path
	River
)

const (
	ViewRadius = 10  // Claude に見せる範囲 (前後左右に 10 枚ずつ、21×21 枚)
	CoordLimit = 30  // 案の forward と right の範囲
	MaxLines   = 20  // 案の線の本数
	MaxCells   = 128 // 案で変えるタイルの枚数 (setGroundTiles の上限と同じ)
	// maxListedRuns は、数字で書くタイルの区間の数。細かく入り組んだ地面で、渡す文が長くなりすぎないようにする
	maxListedRuns = 60
)

var (
	kindNames  = map[Kind]string{Path: "path", River: "river"}
	kindLabels = map[Kind]string{Grass: "草", Path: "道", River: "川"}
	kindMarks  = map[Kind]string{Grass: ".", Path: "P", River: "R"}
	lineKinds  = map[string]Kind{"path": Path, "river": River, "erase": Grass}
)

// Pos は、頼んだ人から見た位置。F は前へ何枚 (後ろは負)、R は右へ何枚 (左は負)
type Pos struct{ F, R int }

// Ground は、草以外のタイル
type Ground map[Pos]Kind

// Frame は、頼んだ人のいるタイル (X, Z) と、前の向き (FX, FZ)。部屋の x と z で表す
type Frame struct{ X, Z, FX, FZ int }

// NewFrame は、前の向きが 4 方向のどれかなら、Frame を返す
func NewFrame(x, z, fx, fz int) (Frame, bool) {
	// 二乗の和で調べると、大きな値が桁あふれして 1 になることがあるので、4 つの向きと直接比べる
	switch [2]int{fx, fz} {
	case [2]int{0, -1}, [2]int{0, 1}, [2]int{1, 0}, [2]int{-1, 0}:
		return Frame{X: x, Z: z, FX: fx, FZ: fz}, true
	}
	return Frame{}, false
}

// ToRoom は、頼んだ人から見た位置を、部屋のタイルの位置に直す。
// 前が (fx, fz) なら、右は (fz, -fx)。この部屋は x が増えるほうが西なので、入室したときの前 (0, -1) で、右は (-1, 0) になる
func (f Frame) ToRoom(p Pos) (x, z int) {
	return f.X + p.F*f.FX + p.R*f.FZ, f.Z + p.F*f.FZ - p.R*f.FX
}

type tileRun struct{ fixed, lo, hi int }

// runsOf は種類 k のタイルを、行ごと (byRow) か列ごとの、続いた区間にまとめる
func runsOf(g Ground, k Kind, byRow bool) []tileRun {
	lines := map[int][]int{}
	for p, v := range g {
		if v != k || abs(p.F) > ViewRadius || abs(p.R) > ViewRadius {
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

// Describe は、Claude に渡す「今の地面」の文を作る。見せるのは、まわり ViewRadius 枚まで。
// 絵だけだと列を数え間違えるおそれがあるので、草以外のタイルを数字でも書く
func Describe(g Ground) string {
	var b strings.Builder
	fmt.Fprintf(&b, "足元のタイル (forward=0, right=0): %s\n", kindLabels[g[Pos{0, 0}]])
	b.WriteString("草以外のタイル (ここにない所は草):\n")
	var listed []string
	for _, k := range []Kind{Path, River} {
		rows, cols := runsOf(g, k, true), runsOf(g, k, false)
		if len(rows) <= len(cols) {
			for _, r := range rows {
				listed = append(listed, fmt.Sprintf("- %s (%s): forward=%d, right=%s\n", kindNames[k], kindLabels[k], r.fixed, span(r.lo, r.hi)))
			}
			continue
		}
		for _, r := range cols {
			listed = append(listed, fmt.Sprintf("- %s (%s): right=%d, forward=%s\n", kindNames[k], kindLabels[k], r.fixed, span(r.lo, r.hi)))
		}
	}
	switch {
	case len(listed) == 0:
		b.WriteString("- なし (全部が草)\n")
	case len(listed) > maxListedRuns:
		b.WriteString(strings.Join(listed[:maxListedRuns], ""))
		fmt.Fprintf(&b, "- ほかに %d か所 (下の絵を見てください)\n", len(listed)-maxListedRuns)
	default:
		b.WriteString(strings.Join(listed, ""))
	}
	fmt.Fprintf(&b, "絵 (上が前、右が右。左端が right=-%d、右端が right=%d。「.」草 「P」道 「R」川 「@」あなた):\n", ViewRadius, ViewRadius)
	for f := ViewRadius; f >= -ViewRadius; f-- {
		fmt.Fprintf(&b, "forward=%+3d |", f)
		for r := -ViewRadius; r <= ViewRadius; r++ {
			mark := kindMarks[g[Pos{f, r}]]
			if f == 0 && r == 0 {
				mark = "@"
			}
			b.WriteString(" " + mark)
		}
		b.WriteByte('\n')
	}
	return b.String()
}

// UserMessage は、今の地面と指示を 1 通にまとめる。
// 指示は JSON の文字列にする。< > と改行がエスケープされ、指示の中身で囲みを閉じられない
func UserMessage(g Ground, text string) (string, error) {
	quoted, err := json.Marshal(text)
	if err != nil {
		return "", fmt.Errorf("指示を JSON にできません: %w", err)
	}
	return "<ground>\n" + Describe(g) + "</ground>\n持ち主の指示 (JSON の文字列):\n" + string(quoted), nil
}

// Plan は Claude の答え (schema.json の形)
type Plan struct {
	Lines   []Line `json:"lines"`
	Message string `json:"message"`
}

// Line は、From から To までのタイルを、両端を含めて Kind (path / river / erase) に変える
type Line struct {
	Kind string `json:"kind"`
	From Point  `json:"from"`
	To   Point  `json:"to"`
}

type Point struct {
	Forward int `json:"forward"`
	Right   int `json:"right"`
}

func (l Line) String() string {
	return fmt.Sprintf("%s (%d,%d)→(%d,%d)", l.Kind, l.From.Forward, l.From.Right, l.To.Forward, l.To.Right)
}

// ErrInvalidPlan は、案が決まり (本数・枚数・範囲・種類) に合わない
var ErrInvalidPlan = errors.New("groundplan: 案が決まりに合わない")

// ErrTooLarge は、案のタイルが MaxCells 枚を超える。ErrInvalidPlan の 1 つで、頼んだ範囲が広すぎるときに起きる
var ErrTooLarge = fmt.Errorf("%w: タイルが %d 枚を超える", ErrInvalidPlan, MaxCells)

// ParsePlan は、Claude の答えの本文を読む
func ParsePlan(text string) (Plan, error) {
	var p Plan
	if err := json.Unmarshal([]byte(text), &p); err != nil {
		return Plan{}, fmt.Errorf("%w: JSON でない: %v", ErrInvalidPlan, err)
	}
	return p, nil
}

// Cell は、案で変えるタイル 1 枚
type Cell struct {
	Pos  Pos
	Kind Kind // Grass は「消す」
}

// Cells は、線を上から順に当てはめて、変えるタイルを返す。同じ所を通る線は、後の線の種類になる。
// 形が合っていても、数と範囲はここで必ず調べる。決まりに 1 つでも外れたら、ErrInvalidPlan を返す
func (p Plan) Cells() ([]Cell, error) {
	if len(p.Lines) > MaxLines {
		return nil, fmt.Errorf("%w: 線が %d 本 (上限 %d)", ErrInvalidPlan, len(p.Lines), MaxLines)
	}
	index := map[Pos]int{}
	var cells []Cell
	for i, l := range p.Lines {
		kind, ok := lineKinds[l.Kind]
		if !ok {
			return nil, fmt.Errorf("%w: 線 %d の kind %q が不明", ErrInvalidPlan, i, l.Kind)
		}
		from, to := Pos{l.From.Forward, l.From.Right}, Pos{l.To.Forward, l.To.Right}
		if outOfRange(from) || outOfRange(to) {
			return nil, fmt.Errorf("%w: 線 %d が範囲の外: %s", ErrInvalidPlan, i, l)
		}
		for _, c := range lineCells(from, to) {
			if at, seen := index[c]; seen {
				cells[at].Kind = kind
				continue
			}
			index[c] = len(cells)
			cells = append(cells, Cell{Pos: c, Kind: kind})
		}
		if len(cells) > MaxCells {
			return nil, ErrTooLarge
		}
	}
	return cells, nil
}

// lineCells は a から b までのタイル。斜めの線は、辺でつながる階段にする (角だけで接すると、道がつながらない)
func lineCells(a, b Pos) []Pos {
	nf, nr := abs(b.F-a.F), abs(b.R-a.R)
	sf, sr := sign(b.F-a.F), sign(b.R-a.R)
	cells := []Pos{a}
	for f, r := 0, 0; f < nf || r < nr; {
		if f < nf && (r >= nr || f*nr <= r*nf) {
			f++
		} else {
			r++
		}
		cells = append(cells, Pos{a.F + sf*f, a.R + sr*r})
	}
	return cells
}

// outOfRange は、案の位置が範囲の外か。abs を通すと、int の最小値が負のまま残って通り抜けるので、両側を直接比べる。
// ここを通った位置どうしの差は 2×CoordLimit 以下なので、lineCells の引き算はあふれない
func outOfRange(p Pos) bool {
	return p.F < -CoordLimit || p.F > CoordLimit || p.R < -CoordLimit || p.R > CoordLimit
}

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
