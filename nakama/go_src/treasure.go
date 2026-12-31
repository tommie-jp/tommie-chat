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

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

// 宝物。決まった場所に、全員で共通の箱がある。箱ごとに、先に開けた 1 人が取り、30 秒たつとまた取れる。
//
// 独り占めを防ぐため、箱のそばにいる人だけが取れ、取った人は 2 分たつまで同じ箱を取れない。
// 位置はクライアントの申告なので、嘘の位置までは見抜けない。ゴールドの使い道を作るなら、その前に位置の検証が要る。

const treasureCollection = "treasures"

// treasureRefill は、取ってから次に取れるようになるまでの時間 (全員で共通)
const treasureRefill = 30 * time.Second

// treasureRest は、取った人が同じ箱をまた取れるようになるまでの時間 (人ごと)
const treasureRest = 2 * time.Minute

// treasureReach は、取れる距離 (マス)。画面側は 1.5 マスで取りにくる。
// 位置は 0.1 秒おきに届くので、通信の遅れで弾かないように余裕を持たせる
const treasureReach = 3.0

// treasureNow はテストで差し替える
var treasureNow = time.Now

type treasureDef struct {
	ID      string  `json:"id"`
	X       float64 `json:"x"`
	Z       float64 `json:"z"`
	worldID int
	// そばにゾンビがいる。代わりに、もらえる額が zombieChestBonus 倍になる。画面では赤い箱にする
	Zombie bool `json:"zombie,omitempty"`
}

const zombieChestBonus = 3

// treasureRecord は storage に置く、最後に取った時刻 (Unix ミリ秒)。
// 全員で共通の記録 (持ち主なし) と、本人の記録 (持ち主は本人) の 2 つがある
type treasureRecord struct {
	ClaimedAt int64 `json:"claimedAt"`
}

// treasures は宝の置き場所。10 マスおきに並べる。ID は画面に出す名前にもなる。
// 画面の座標表示では、順に (520, 490)、(530, 490)、(540, 490)。
// 後の 3 つはゾンビのいる箱で、その 15 マス奥の (520, 475)、(530, 475)、(540, 475)
var treasures = []treasureDef{
	{ID: "chest001", X: 7.5, Z: -22.5},
	{ID: "chest002", X: 17.5, Z: -22.5},
	{ID: "chest003", X: 27.5, Z: -22.5},
	{ID: "chest004", X: 7.5, Z: -37.5, Zombie: true},
	{ID: "chest005", X: 17.5, Z: -37.5, Zombie: true},
	{ID: "chest006", X: 27.5, Z: -37.5, Zombie: true},
}

func findTreasure(id string) (treasureDef, bool) {
	for _, def := range treasures {
		if def.ID == id {
			return def, true
		}
	}
	return treasureDef{}, false
}

// treasureTaken は、宝が取られたことを部屋の全員へ知らせる内容
type treasureTaken struct {
	ID     string `json:"id"`
	WaitMs int64  `json:"waitMs"`
	Amount int64  `json:"amount"` // 取った人が手に入れたゴールド
	UID    string `json:"uid"`    // 取った人
	Gold   int64  `json:"gold"`   // 取った人の、増えた後の所持数
}

func parseTreasureRecord(obj *api.StorageObject) (treasureRecord, error) {
	var rec treasureRecord
	if err := json.Unmarshal([]byte(obj.Value), &rec); err != nil {
		return rec, fmt.Errorf("unmarshal treasure %s: %w", obj.Key, err)
	}
	return rec, nil
}

// treasureStatus は、記録から分かる、宝とこの人の状態
type treasureStatus struct {
	wait    time.Duration // 金貨が戻るまで (全員で共通)
	rest    time.Duration // この人がまた取れるまで
	version string        // 共通の記録の版。記録がなければ "*" (まだないときだけ書く)

	bag        []int64 // この人の、まだ引いていないくじ
	bagVersion string  // くじの記録の版
}

func readTreasureStatus(ctx context.Context, nk runtime.NakamaModule, id, uid string) (treasureStatus, error) {
	status := treasureStatus{version: "*", bagVersion: "*"}
	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{
		{Collection: treasureCollection, Key: id},
		{Collection: treasureCollection, Key: id, UserID: uid},
		{Collection: treasureCollection, Key: goldBagKey, UserID: uid},
	})
	if err != nil {
		return status, fmt.Errorf("read treasure: %w", err)
	}
	for _, obj := range objs {
		if obj.Key == goldBagKey {
			var rec goldBagRecord
			if err := json.Unmarshal([]byte(obj.Value), &rec); err != nil {
				return status, fmt.Errorf("unmarshal gold bag: %w", err)
			}
			status.bag, status.bagVersion = rec.Bag, obj.Version
			continue
		}
		rec, err := parseTreasureRecord(obj)
		if err != nil {
			return status, err
		}
		if obj.UserId == uid {
			status.rest = remaining(rec, treasureRest)
		} else {
			status.wait, status.version = remaining(rec, treasureRefill), obj.Version
		}
	}
	return status, nil
}

// remaining は、取ってから period がたつまでの残り。サーバーの時計が戻っても、period より長くは待たせない
func remaining(rec treasureRecord, period time.Duration) time.Duration {
	left := time.UnixMilli(rec.ClaimedAt).Add(period).Sub(treasureNow())
	return min(max(left, 0), period)
}

// shownTreasure は、画面に出す宝
type shownTreasure struct {
	treasureDef
	WaitMs int64 `json:"waitMs"` // 次に取れるまでの時間
}

// readTreasures は、部屋にある宝を、次に取れるまでの時間つきで返す
func readTreasures(ctx context.Context, nk runtime.NakamaModule, worldID int) ([]shownTreasure, error) {
	shown := []shownTreasure{} // ないときも null でなく [] にする
	var reads []*runtime.StorageRead
	for _, def := range treasures {
		if def.worldID == worldID {
			shown = append(shown, shownTreasure{treasureDef: def})
			reads = append(reads, &runtime.StorageRead{Collection: treasureCollection, Key: def.ID})
		}
	}
	if len(reads) == 0 {
		return shown, nil
	}
	objs, err := nk.StorageRead(ctx, reads)
	if err != nil {
		return nil, fmt.Errorf("read treasures: %w", err)
	}
	waits := map[string]int64{}
	for _, obj := range objs {
		rec, err := parseTreasureRecord(obj)
		if err != nil {
			return nil, err
		}
		waits[obj.Key] = remaining(rec, treasureRefill).Milliseconds()
	}
	for i := range shown {
		shown[i].WaitMs = waits[shown[i].ID]
	}
	return shown, nil
}

// rpcGetTreasures は、部屋にある宝と、次に取れるまでの時間 (ミリ秒) を返す。payload: {"worldId": N}
func rpcGetTreasures(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetTreasures")()
	var req struct {
		WorldID int `json:"worldId"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	shown, err := readTreasures(ctx, nk, req.WorldID)
	if err != nil {
		logf("treasure: 取得の記録を読めません world=%d: %v\n", req.WorldID, err)
		return "", runtime.NewError("storage error", 13)
	}
	out, err := json.Marshal(map[string][]shownTreasure{"treasures": shown})
	if err != nil {
		return "", fmt.Errorf("marshal treasures: %w", err)
	}
	return string(out), nil
}

// rpcClaimTreasure は宝を取る。payload: {"id": "first"}
// 取れたら claimed が true で、amount は増えた額、gold は増えた後の所持数。取れなければ false で、理由は待ち時間 (ミリ秒) で分かる。
// waitMs > 0: 空で、金貨が戻るのを待つ / restMs > 0: この人は取ったばかり / どちらも 0: 箱から離れているか、少し待てばやり直せる
func rpcClaimTreasure(ctx context.Context, _ runtime.Logger, _ *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcClaimTreasure")()
	var req struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	def, ok := findTreasure(req.ID)
	if !ok {
		return "", runtime.NewError("treasure not found", 5)
	}
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	status, err := readTreasureStatus(ctx, nk, def.ID, uid)
	if err != nil {
		logf("treasure: 取得の記録を読めません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("storage error", 13)
	}
	if status.wait > 0 {
		return refusedResult(status.wait, 0), nil
	}
	if status.rest > 0 {
		return refusedResult(0, status.rest), nil
	}
	sid, _ := ctx.Value(runtime.RUNTIME_CTX_SESSION_ID).(string)
	near, err := isNearTreasure(ctx, nk, def, sid)
	if err != nil {
		logf("treasure: 位置を確かめられません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("match error", 13)
	}
	if !near {
		logf("treasure: 離れているので渡しません id=%s uid=%s%s\n", def.ID, uid, dn(uid))
		return refusedResult(0, 0), nil
	}
	value, err := json.Marshal(treasureRecord{ClaimedAt: treasureNow().UnixMilli()})
	if err != nil {
		return "", fmt.Errorf("marshal treasure record: %w", err)
	}
	amount, bag := drawGold(status.bag)
	if def.Zombie {
		amount *= zombieChestBonus
	}
	bagValue, err := json.Marshal(goldBagRecord{Bag: bag})
	if err != nil {
		return "", fmt.Errorf("marshal gold bag: %w", err)
	}
	// 3 つの記録とゴールドは、全部書けるか、全部書けないかのどちらか
	_, wallets, err := nk.MultiUpdate(ctx, nil, []*runtime.StorageWrite{
		{
			Collection: treasureCollection, Key: def.ID, Value: string(value),
			Version: status.version, // 読んだ後に変わっていたら書かない。同時に何人が開けても、取れるのは 1 人だけ
		},
		{Collection: treasureCollection, Key: def.ID, UserID: uid, Value: string(value)},
		{Collection: treasureCollection, Key: goldBagKey, UserID: uid, Value: string(bagValue), Version: status.bagVersion},
	}, nil, []*runtime.WalletUpdate{{UserID: uid, Changeset: map[string]int64{goldKey: amount}}}, false)
	if errors.Is(err, runtime.ErrStorageRejectedVersion) {
		// 先を越されたか、同じ人が別の画面でくじを引いた。後の場合は箱が空でないので、待ち時間なしで返る
		latest, err := readTreasureStatus(ctx, nk, def.ID, uid)
		if err != nil {
			logf("treasure: 取得の記録を読めません uid=%s: %v\n", uid, err)
			return "", runtime.NewError("storage error", 13)
		}
		return refusedResult(latest.wait, 0), nil
	}
	if err != nil {
		logf("treasure: 取得を保存できません uid=%s: %v\n", uid, err)
		return "", runtime.NewError("storage error", 13)
	}
	var gold int64
	for _, w := range wallets {
		gold = w.Updated[goldKey]
	}
	logf("treasure: 取得 id=%s amount=%d gold=%d uid=%s%s\n", def.ID, amount, gold, uid, dn(uid))
	goldCache.Store(uid, gold)
	tellGold(ctx, nk, uid, gold)
	tellTreasureTaken(ctx, nk, def, treasureTaken{def.ID, treasureRefill.Milliseconds(), amount, uid, gold})
	return fmt.Sprintf(`{"claimed":true,"waitMs":%d,"restMs":0,"amount":%d,"gold":%d}`, treasureRefill.Milliseconds(), amount, gold), nil
}

// signalRoom は、部屋の match loop に頼み、その返事を返す
func signalRoom(ctx context.Context, nk runtime.NakamaModule, worldID int, kind string, payload any) (string, error) {
	worldMatchMu.Lock()
	matchID := worldMatchIDs[worldID]
	worldMatchMu.Unlock()
	if matchID == "" {
		return "", fmt.Errorf("部屋 %d が動いていません", worldID)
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
func tellTreasureTaken(ctx context.Context, nk runtime.NakamaModule, def treasureDef, taken treasureTaken) {
	if _, err := signalRoom(ctx, nk, def.worldID, "treasureTaken", taken); err != nil {
		logf("treasure: 部屋に知らせられません: %v\n", err)
	}
}

type treasureNearQuery struct {
	SID string `json:"sid"`
	ID  string `json:"id"` // 宝
}

// isNearTreasure は、その接続の人が宝の部屋にいて、箱のそばにいるかを確かめる。
// 位置は match loop だけが持つので、signal で尋ねる
func isNearTreasure(ctx context.Context, nk runtime.NakamaModule, def treasureDef, sid string) (bool, error) {
	answer, err := signalRoom(ctx, nk, def.worldID, "treasureNear", treasureNearQuery{sid, def.ID})
	return answer == "true", err
}

// treasureNearAnswer は isNearTreasure への返事 ("true" か "false")。match loop の中で呼ぶ
func treasureNearAnswer(ms *matchState, payload []byte) string {
	var q treasureNearQuery
	if err := json.Unmarshal(payload, &q); err != nil {
		logf("treasureNear json.Unmarshal error: %v\n", err)
		return "false"
	}
	def, found := findTreasure(q.ID)
	pos, ok := ms.Positions[q.SID]
	return strconv.FormatBool(found && ok && math.Hypot(pos.X-def.X, pos.Z-def.Z) <= treasureReach)
}

// refusedResult は、取れなかったときの返事
func refusedResult(wait, rest time.Duration) string {
	return fmt.Sprintf(`{"claimed":false,"waitMs":%d,"restMs":%d}`, wait.Milliseconds(), rest.Milliseconds())
}
