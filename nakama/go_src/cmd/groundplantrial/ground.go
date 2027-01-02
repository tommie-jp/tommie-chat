package main

import (
	"github.com/tommie/nakama-tommie-chat/groundplan"
)

// 例文の地面を組み立てる道具と、案を地面に当てはめる所。
// Claude に渡す文と、案の読み取りは、サーバーと同じ groundplan パッケージを使う

type (
	ground = groundplan.Ground
	pos    = groundplan.Pos
	plan   = groundplan.Plan
)

const (
	kindGrass = groundplan.Grass
	kindPath  = groundplan.Path
	kindRiver = groundplan.River
)

func equalGround(a, b ground) bool {
	if len(a) != len(b) {
		return false
	}
	for p, k := range a {
		if b[p] != k {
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
func block(k groundplan.Kind, f0, f1, r0, r1 int) ground {
	out := ground{}
	for f := min(f0, f1); f <= max(f0, f1); f++ {
		for r := min(r0, r1); r <= max(r0, r1); r++ {
			out[pos{F: f, R: r}] = k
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

type applied struct {
	after   ground
	touched int // 線が通ったタイルの枚数 (重なりは 1 枚に数える)
	changed int // 種類が変わった枚数
}

// applyPlan は、案を地面に当てはめる。案が決まりに合わなければ、groundplan.ErrInvalidPlan を返す
func applyPlan(before ground, p plan) (applied, error) {
	cells, err := p.Cells()
	if err != nil {
		return applied{after: before}, err
	}
	res := applied{after: merge(before), touched: len(cells)}
	for _, c := range cells {
		if before[c.Pos] != c.Kind {
			res.changed++
		}
		if c.Kind == kindGrass {
			delete(res.after, c.Pos)
		} else {
			res.after[c.Pos] = c.Kind
		}
	}
	return res, nil
}
