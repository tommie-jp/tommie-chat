package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

// 宝物。決まった場所に、全員で共通の 1 個だけがある。先に開けた 1 人が取り、30 秒たつとまた取れる。
//
// 独り占めを防ぐため、箱のそばにいる人だけが取れ、取った人は 2 分たつまで次を取れない。
// 位置はクライアントの申告なので、嘘の位置までは見抜けない。ゴールドの使い道を作るなら、その前に位置の検証が要る。

const treasureCollection = "treasures"

// treasureRefill は、取ってから次に取れるようになるまでの時間 (全員で共通)
const treasureRefill = 30 * time.Second

// treasureRest は、取った人が次に取れるようになるまでの時間 (人ごと)
const treasureRest = 2 * time.Minute

// treasureReach は、取れる距離 (マス)。画面側は 1.5 マスで取りにくる。
// 位置は 0.1 秒おきに届くので、通信の遅れで弾かないように余裕を持たせる
const treasureReach = 3.0

// treasureGold は、1 回取るともらえるゴールド
const treasureGold = 100

// treasureNow はテストで差し替える
var treasureNow = time.Now

type treasureDef struct {
	ID      string  `json:"id"`
	X       float64 `json:"x"`
	Z       float64 `json:"z"`
	worldID int
}

// treasureRecord は storage に置く、最後に取った時刻 (Unix ミリ秒)。
// 全員で共通の記録 (持ち主なし) と、本人の記録 (持ち主は本人) の 2 つがある
type treasureRecord struct {
	ClaimedAt int64 `json:"claimedAt"`
}

// firstTreasure は、画面の座標表示では (530, 490)。入室地点から歩いて約 15 秒の所
var firstTreasure = treasureDef{ID: "first", X: 17.5, Z: -22.5, worldID: 0}

// treasureTaken は、宝が取られたことを部屋の全員へ知らせる内容
type treasureTaken struct {
	ID     string `json:"id"`
	WaitMs int64  `json:"waitMs"`
}

// treasureTimes は、宝の記録から分かる待ち時間
type treasureTimes struct {
	wait    time.Duration // 金貨が戻るまで (全員で共通)
	rest    time.Duration // この人がまた取れるまで
	version string        // 共通の記録の版。記録がなければ "*" (まだないときだけ書く)
}

func readTreasureTimes(ctx context.Context, nk runtime.NakamaModule, uid string) (treasureTimes, error) {
	times := treasureTimes{version: "*"}
	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{
		{Collection: treasureCollection, Key: firstTreasure.ID},
		{Collection: treasureCollection, Key: firstTreasure.ID, UserID: uid},
	})
	if err != nil {
		return times, fmt.Errorf("read treasure: %w", err)
	}
	for _, obj := range objs {
		var rec treasureRecord
		if err := json.Unmarshal([]byte(obj.Value), &rec); err != nil {
			return times, fmt.Errorf("unmarshal treasure: %w", err)
		}
		if obj.UserId == uid {
			times.rest = remaining(rec, treasureRest)
		} else {
			times.wait, times.version = remaining(rec, treasureRefill), obj.Version
		}
	}
	return times, nil
}

// remaining は、取ってから period がたつまでの残り。サーバーの時計が戻っても、period より長くは待たせない
func remaining(rec treasureRecord, period time.Duration) time.Duration {
	left := time.UnixMilli(rec.ClaimedAt).Add(period).Sub(treasureNow())
	return min(max(left, 0), period)
}

// rpcGetTreasure は、部屋にある宝と、次に取れるまでの時間 (ミリ秒) を返す。payload: {"worldId": N}
func rpcGetTreasure(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetTreasure")()
	var req struct {
		WorldID int `json:"worldId"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	if req.WorldID != firstTreasure.worldID {
		return `{"treasure":null}`, nil
	}
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	times, err := readTreasureTimes(ctx, nk, uid)
	if err != nil {
		logf("treasure: 取得の記録を読めません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("storage error", 13)
	}
	type shownTreasure struct {
		treasureDef
		WaitMs int64 `json:"waitMs"`
	}
	out, err := json.Marshal(map[string]shownTreasure{"treasure": {firstTreasure, times.wait.Milliseconds()}})
	if err != nil {
		return "", fmt.Errorf("marshal treasure: %w", err)
	}
	return string(out), nil
}

// rpcClaimTreasure は宝を取る。payload: {"id": "first"}
// 取れたら claimed が true で、gold は増えた後の所持数。取れなければ false で、理由は待ち時間 (ミリ秒) で分かる。
// waitMs > 0: 空で、金貨が戻るのを待つ / restMs > 0: この人は取ったばかり / どちらも 0: 箱から離れている
func rpcClaimTreasure(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcClaimTreasure")()
	var req struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	if req.ID != firstTreasure.ID {
		return "", runtime.NewError("treasure not found", 5)
	}
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	times, err := readTreasureTimes(ctx, nk, uid)
	if err != nil {
		logf("treasure: 取得の記録を読めません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("storage error", 13)
	}
	if times.wait > 0 {
		return refusedResult(times.wait, 0), nil
	}
	if times.rest > 0 {
		return refusedResult(0, times.rest), nil
	}
	sid, _ := ctx.Value(runtime.RUNTIME_CTX_SESSION_ID).(string)
	near, err := isNearTreasure(ctx, nk, sid)
	if err != nil {
		logf("treasure: 位置を確かめられません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("match error", 13)
	}
	if !near {
		logf("treasure: 離れているので渡しません uid=%s%s\n", uid, dn(uid))
		return refusedResult(0, 0), nil
	}
	value, err := json.Marshal(treasureRecord{ClaimedAt: treasureNow().UnixMilli()})
	if err != nil {
		return "", fmt.Errorf("marshal treasure record: %w", err)
	}
	// 2 つの記録とゴールドは、全部書けるか、全部書けないかのどちらか
	_, wallets, err := nk.MultiUpdate(ctx, nil, []*runtime.StorageWrite{
		{
			Collection: treasureCollection, Key: firstTreasure.ID, Value: string(value),
			Version: times.version, // 読んだ後に変わっていたら書かない。同時に何人が開けても、取れるのは 1 人だけ
		},
		{Collection: treasureCollection, Key: firstTreasure.ID, UserID: uid, Value: string(value)},
	}, nil, []*runtime.WalletUpdate{{UserID: uid, Changeset: map[string]int64{goldKey: treasureGold}}}, false)
	if errors.Is(err, runtime.ErrStorageRejectedVersion) {
		return refusedResult(treasureRefill, 0), nil
	}
	if err != nil {
		logf("treasure: 取得を保存できません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("storage error", 13)
	}
	var gold int64
	for _, w := range wallets {
		gold = w.Updated[goldKey]
	}
	logf("treasure: 取得 id=%s gold=%d uid=%s%s\n", firstTreasure.ID, gold, uid, dn(uid))
	tellGold(ctx, nk, uid, gold)
	tellTreasureTaken(ctx, nk, treasureTaken{firstTreasure.ID, treasureRefill.Milliseconds()})
	return fmt.Sprintf(`{"claimed":true,"waitMs":%d,"restMs":0,"gold":%d}`, treasureRefill.Milliseconds(), gold), nil
}

// signalTreasureRoom は、宝のある部屋の match loop に頼み、その返事を返す
func signalTreasureRoom(ctx context.Context, nk runtime.NakamaModule, kind string, payload any) (string, error) {
	worldMatchMu.Lock()
	matchID := worldMatchIDs[firstTreasure.worldID]
	worldMatchMu.Unlock()
	if matchID == "" {
		return "", errors.New("宝のある部屋が動いていません")
	}
	data, err := json.Marshal(struct {
		Type    string `json:"type"`
		Payload any    `json:"payload"`
	}{kind, payload})
	if err != nil {
		return "", fmt.Errorf("marshal signal: %w", err)
	}
	return nk.MatchSignal(ctx, matchID, string(data))
}

// tellTreasureTaken は、宝のある部屋の全員の画面で箱が開くように知らせる。
// 失敗しても取得は取り消さない (知らせが届かない人の画面では、近づいたときに空だと分かる)
func tellTreasureTaken(ctx context.Context, nk runtime.NakamaModule, taken treasureTaken) {
	if _, err := signalTreasureRoom(ctx, nk, "treasureTaken", taken); err != nil {
		logf("treasure: 部屋に知らせられません: %v\n", err)
	}
}

type treasureNearQuery struct {
	SID string `json:"sid"`
}

// isNearTreasure は、その接続の人が宝の部屋にいて、箱のそばにいるかを確かめる。
// 位置は match loop だけが持つので、signal で尋ねる
func isNearTreasure(ctx context.Context, nk runtime.NakamaModule, sid string) (bool, error) {
	answer, err := signalTreasureRoom(ctx, nk, "treasureNear", treasureNearQuery{sid})
	return answer == "true", err
}

// treasureNearAnswer は isNearTreasure への返事 ("true" か "false")。match loop の中で呼ぶ
func treasureNearAnswer(ms *matchState, payload []byte) string {
	var q treasureNearQuery
	if err := json.Unmarshal(payload, &q); err != nil {
		logf("treasureNear json.Unmarshal error: %v\n", err)
		return "false"
	}
	pos, ok := ms.Positions[q.SID]
	return strconv.FormatBool(ok && math.Hypot(pos.X-firstTreasure.X, pos.Z-firstTreasure.Z) <= treasureReach)
}

// refusedResult は、取れなかったときの返事
func refusedResult(wait, rest time.Duration) string {
	return fmt.Sprintf(`{"claimed":false,"waitMs":%d,"restMs":%d}`, wait.Milliseconds(), rest.Milliseconds())
}
