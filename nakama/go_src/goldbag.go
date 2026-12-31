package main

import "math/rand/v2"

// 宝箱からもらえるゴールドのくじ。10〜100 の 10 単位を 1 枚ずつ、順番を混ぜて人ごとに持つ。
// 1 回取るごとに先頭から 1 枚引き、なくなったら混ぜ直す。誰でも 10 回で合計 550 になる

const (
	goldTicketUnit  = 10
	goldTicketCount = 10
)

// goldBagKey は、くじの記録の名前 (宝の ID と重ならないこと)
const goldBagKey = "goldBag"

// goldBagRecord は storage に置く、まだ引いていないくじ。先の額が分かってしまうので、本人にも読ませない
type goldBagRecord struct {
	Bag []int64 `json:"bag"`
}

// shuffleGoldBag はテストで差し替える
var shuffleGoldBag = newGoldBag

func newGoldBag() []int64 {
	bag := make([]int64, goldTicketCount)
	for i, n := range rand.Perm(goldTicketCount) {
		bag[i] = int64(n+1) * goldTicketUnit
	}
	return bag
}

// drawGold は、くじを 1 枚引き、その額と残りを返す
func drawGold(bag []int64) (int64, []int64) {
	if len(bag) == 0 {
		bag = shuffleGoldBag()
	}
	return bag[0], bag[1:]
}
