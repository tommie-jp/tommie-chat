package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 地面の編集の「元に戻す」。変えた人ごとに、直前の何回分かの「変える前」と「変えた後」をメモリに持ち、
// undoGroundTiles RPC で、新しい変更から 1 回ずつ戻す。
//
// 戻すのは、自分が変えた後、ほかの人が変えていない所だけ。ほかの人が後から変えた所 (同じ種類に敷き直した所も、
// 「元に戻す」で変わった所も) は、その時に控えから外し (forgetOthers)、そのまま残す。
// 保存はしないので、サーバーを再起動すると、戻せる変更はなくなる (地面そのものは保存してある)。
// 設計は docs/design/60-設計-地面の編集.md の「元に戻す」

const (
	// groundUndoMaxSteps は、1 人が 1 つの部屋で戻せる回数
	groundUndoMaxSteps = 20
	// groundUndoMaxCells は、1 人が 1 つの部屋で持っておく枚数の合計。四角で敷くと 1 回で 1,024 枚になるので、
	// 回数だけでなく枚数でも抑える (1 枚は 6 バイトで、1 人 1 部屋あたり 24 キロバイトまで)。
	// 1 回の変更 (groundFillMaxCells 枚まで) は必ず収まるので、直前の 1 回はいつでも戻せる
	groundUndoMaxCells = 4096
)

// groundUndoCell は、1 回の変更で変わったタイル 1 枚。位置はタイルの番号で、一番大きい部屋でも -128〜127
type groundUndoCell struct {
	x, z          int16
	before, after uint8 // 種類 (groundKind*)
}

// groundUndoStep は、1 回の呼び出しで変わったタイルの全部
type groundUndoStep []groundUndoCell

// remember は、uid の人の変更を、戻せるように取っておく。古い変更は、回数か枚数の上限を超えたら忘れる。mu を持って呼ぶ
func (g *roomGround) remember(uid string, step groundUndoStep) {
	if uid == "" || len(step) == 0 {
		return
	}
	if g.history == nil {
		g.history = map[string][]groundUndoStep{}
	}
	steps := append(g.history[uid], step)
	cells := 0
	for _, s := range steps {
		cells += len(s)
	}
	// slices.Delete は空いた末尾をゼロにするので、忘れた変更の中身も手放せる
	for len(steps) > 1 && (len(steps) > groundUndoMaxSteps || cells > groundUndoMaxCells) {
		cells -= len(steps[0])
		steps = slices.Delete(steps, 0, 1)
	}
	g.history[uid] = steps
}

// forgetOthers は、uid の人が今変えた所 (step) を、ほかの人の控えから外す。後から変えられた所は、前の人が戻しても変えない。
// 種類を比べるだけでは、同じ種類に敷き直した所を見分けられないので、変えた時に外す。外す所がなくなった変更は、回数に数えない。
// mu を持って呼ぶ
func (g *roomGround) forgetOthers(uid string, step groundUndoStep) {
	if len(step) == 0 || len(g.history) == 0 || (len(g.history) == 1 && len(g.history[uid]) > 0) {
		return
	}
	changed := make(map[[2]int16]bool, len(step))
	for _, c := range step {
		changed[[2]int16{c.x, c.z}] = true
	}
	for other, steps := range g.history {
		if other == uid {
			continue
		}
		for i := range steps {
			steps[i] = slices.DeleteFunc(steps[i], func(c groundUndoCell) bool { return changed[[2]int16{c.x, c.z}] })
		}
		g.setUndoSteps(other, slices.DeleteFunc(steps, func(s groundUndoStep) bool { return len(s) == 0 }))
	}
}

// undoSteps は、uid の人が今戻せる回数
func (g *roomGround) undoSteps(uid string) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.history[uid])
}

// undo は、uid の人の変更を、新しいものから 1 回分だけ戻す。ほかの人が後から変えた所は、控えから外してあるので戻らない。
// 念のため、今も「変えた後」のままの所だけを戻し、戻す所が 1 枚もない変更は捨てて、その前の変更を見る。戻す変更がなければ nil を返す。
// allow は、戻す枚数を受け取り、今戻してよいかを答える。断られたときと、戻せなかったときは、変更を持ったままにする
func (g *roomGround) undo(ctx context.Context, nk runtime.NakamaModule, w *World, uid string, allow func(cells int) bool) (*groundPatch, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := g.load(ctx, nk, w); err != nil {
		return nil, err
	}
	steps := g.history[uid]
	var edits [][3]int
	for len(steps) > 0 {
		if edits = g.restoringEdits(steps[len(steps)-1]); len(edits) > 0 {
			break
		}
		steps = slices.Delete(steps, len(steps)-1, len(steps))
	}
	g.setUndoSteps(uid, steps)
	if len(edits) == 0 {
		return nil, nil
	}
	if !allow(len(edits)) {
		return nil, errGroundBusy
	}
	patch, step, err := g.change(w, edits)
	if err != nil {
		return nil, err
	}
	g.forgetOthers(uid, step) // 戻した所も、ほかの人から見れば「後から変えられた所」
	g.setUndoSteps(uid, slices.Delete(steps, len(steps)-1, len(steps)))
	return patch, nil
}

// restoringEdits は、step を戻すための edits ([x, z, 種類])。今も「変えた後」のままの所だけを入れる。mu を持って呼ぶ
func (g *roomGround) restoringEdits(step groundUndoStep) [][3]int {
	edits := make([][3]int, 0, len(step))
	for _, c := range step {
		if g.cells[[2]int{int(c.x), int(c.z)}] == c.after {
			edits = append(edits, [3]int{int(c.x), int(c.z), int(c.before)})
		}
	}
	return edits
}

// setUndoSteps は、uid の人の戻せる変更を置き換える。mu を持って呼ぶ
func (g *roomGround) setUndoSteps(uid string, steps []groundUndoStep) {
	if len(steps) == 0 {
		delete(g.history, uid)
		return
	}
	g.history[uid] = steps
}

// rpcUndoGroundTiles は、呼んだ人がこの部屋で最後にした地面の変更を、1 回分だけ元に戻す。payload: {"worldId": N}
// 応答は setGroundTiles と同じ {"rev", "changed", "undo": この後に戻せる回数}。戻す変更がなければ {"changed": 0, "undo": 0}
func rpcUndoGroundTiles(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcUndoGroundTiles")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	var req struct {
		WorldID int `json:"worldId"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	w := getWorld(req.WorldID)
	if w == nil {
		return "", runtime.NewError("world not found", 5)
	}
	if !canEditGround(ctx, nk, w, uid) {
		return "", runtime.NewError("permission denied", 7)
	}
	// 広い変更を戻すと、四角で敷くのと同じ大きさの知らせが部屋の全員に届くので、四角と同じ回数の制限に数える。
	// 1 枚ずつ敷いた分を続けて戻すのは軽いので、数えない (RPC 共通の制限だけ)
	allow := func(cells int) bool { return cells <= groundEditMaxCells || groundFillLimiter.allow(uid) }
	return sendGroundChange(ctx, nk, w, uid, "undo", func() (*groundPatch, error) {
		return w.ground.undo(ctx, nk, w, uid, allow)
	})
}
