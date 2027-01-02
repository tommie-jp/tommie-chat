package main

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"math"
	"regexp"
	"strconv"
	"hash/fnv"
	"net/http"
	_ "net/http/pprof"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

// ビルド時に -ldflags で埋め込まれる値
var (
	buildDate   = "unknown" // ビルド日時、UTC (例: 2026-04-06T05:20:39Z)
	buildCommit = "unknown" // gitコミットハッシュ (短縮)
)



// ── サニタイズ用ヘルパー ──

// 入力長さ制限（環境変数で上書き可能）
var (
	maxDisplayNameLen = 30  // 表示名の最大文字数 (MAX_DISPLAY_NAME_LEN)
	maxTextureUrlLen  = 128 // テクスチャURLの最大バイト数 (MAX_TEXTURE_URL_LEN)
	maxArraySize      = 100 // 配列リクエストの最大要素数 (MAX_ARRAY_SIZE)
)

// truncateRunes は文字列をルーン単位で最大n文字に切り捨てる
func truncateRunes(s string, n int) string {
	i := 0
	for pos := range s {
		if i >= n { return s[:pos] }
		i++
	}
	return s
}

// sanitizeText は HTML 特殊文字をエスケープし、制御文字を除去する
func sanitizeText(s string) string {
	cleaned := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' { return -1 }
		return r
	}, s)
	return html.EscapeString(cleaned)
}

var colorCodeRe = regexp.MustCompile(`^#[0-9a-fA-F]{3,8}$`)

// sanitizeColor は CSS 色コードとして安全な値のみ通す（不正値は空文字）
func sanitizeColor(s string) string {
	if colorCodeRe.MatchString(s) { return s }
	return ""
}

// sanitizeTextureUrl はアバターテクスチャ URL を許可リストで検証する（不正値は空文字）
// 許可: /avatars/<NNN-xxx>.png （デフォルト群、public/avatars/ 配下、dist/ 同梱配信）
//       /s3/avatars/<NNN-xxx>.png （MinIO 配下、UGC 投稿含む）
func sanitizeTextureUrl(s string) string {
	if strings.Contains(s, "..") || strings.Contains(s, "<") {
		return ""
	}
	if strings.HasPrefix(s, "/avatars/") || strings.HasPrefix(s, "/s3/avatars/") {
		return s
	}
	return ""
}

// loginRateLimiter はログイン試行を秒あたりの最大数で制限する
var loginRateLimiter = newLoginRateLimiter()

type loginRateLimiterT struct {
	mu       sync.Mutex
	maxPerSec int
	window   []time.Time
}

func newLoginRateLimiter() *loginRateLimiterT {
	maxPerSec := 50
	if v := os.Getenv("MAX_LOGIN_RATE_PER_SEC"); v != "" {
		var n int
		if _, err := fmt.Sscanf(v, "%d", &n); err == nil && n > 0 {
			maxPerSec = n
		}
	}
	logf("loginRateLimiter: MAX_LOGIN_RATE_PER_SEC=%d\n", maxPerSec)
	return &loginRateLimiterT{maxPerSec: maxPerSec}
}

func (r *loginRateLimiterT) Allow() bool {
	now := time.Now()
	cutoff := now.Add(-time.Second)
	r.mu.Lock()
	defer r.mu.Unlock()
	// 1秒より古いエントリを削除
	i := 0
	for i < len(r.window) && r.window[i].Before(cutoff) {
		i++
	}
	r.window = r.window[i:]
	if len(r.window) >= r.maxPerSec {
		return false
	}
	r.window = append(r.window, now)
	return true
}

// rpcRateLimiter はユーザーごとのRPCレート制限（トークンバケット方式）
type rpcRateLimiter struct {
	mu      sync.Mutex
	buckets map[string]*rpcBucket
	rate    float64 // トークン補充レート[個/秒]
	burst   int     // バケット最大容量
}

type rpcBucket struct {
	tokens   float64
	lastTime time.Time
}

var rateLimitRPC = 10 // デフォルト: 秒間10回 (RATE_LIMIT_RPC)
var rateLimitRPCBurst = 20 // バースト上限 (RATE_LIMIT_RPC_BURST)

func initRpcRateLimiter() *rpcRateLimiter {
	readInt := func(key string, dst *int) {
		if v := os.Getenv(key); v != "" {
			var n int
			if _, err := fmt.Sscanf(v, "%d", &n); err == nil && n > 0 {
				*dst = n
			}
		}
	}
	readInt("RATE_LIMIT_RPC", &rateLimitRPC)
	readInt("RATE_LIMIT_RPC_BURST", &rateLimitRPCBurst)
	logf("rpcRateLimiter: RATE_LIMIT_RPC=%d RATE_LIMIT_RPC_BURST=%d\n", rateLimitRPC, rateLimitRPCBurst)
	rl := &rpcRateLimiter{
		buckets: make(map[string]*rpcBucket),
		rate:    float64(rateLimitRPC),
		burst:   rateLimitRPCBurst,
	}
	// 古いバケットの定期GC（60秒ごと）
	go func() {
		for {
			time.Sleep(60 * time.Second)
			rl.gc()
			groundFillLimiter.gc()
			roomCreateLimiter.gc()
		}
	}()
	return rl
}

func (rl *rpcRateLimiter) allow(userID string) bool {
	now := time.Now()
	rl.mu.Lock()
	defer rl.mu.Unlock()
	b, ok := rl.buckets[userID]
	if !ok {
		b = &rpcBucket{tokens: float64(rl.burst), lastTime: now}
		rl.buckets[userID] = b
	}
	// 経過時間分トークンを補充
	elapsed := now.Sub(b.lastTime).Seconds()
	b.tokens += elapsed * rl.rate
	if b.tokens > float64(rl.burst) {
		b.tokens = float64(rl.burst)
	}
	b.lastTime = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

func (rl *rpcRateLimiter) gc() {
	cutoff := time.Now().Add(-5 * time.Minute)
	rl.mu.Lock()
	defer rl.mu.Unlock()
	for uid, b := range rl.buckets {
		if b.lastTime.Before(cutoff) {
			delete(rl.buckets, uid)
		}
	}
}

// withRateLimit はRPC関数にユーザーごとのレート制限を適用するラッパー
func withRateLimit(rl *rpcRateLimiter, fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, string) (string, error)) func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, string) (string, error) {
	return func(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
		userID, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
		if !rl.allow(userID) {
			logger.Warn("RPC rate limit exceeded: user=%s", userID)
			return "", runtime.NewError("rate limit exceeded", 8) // RESOURCE_EXHAUSTED
		}
		return fn(ctx, logger, db, nk, payload)
	}
}

// displayNameCache は uid → 表示名 のキャッシュ
var displayNameCache sync.Map

// usernameCache は uid → username のキャッシュ（オセロ対戦履歴の @username フォールバック用）
var usernameCache sync.Map

// dn は uid に対応する表示名を "(name)" 形式で返す（未登録時は "(?)"）
func dn(uid string) string {
	if v, ok := displayNameCache.Load(uid); ok {
		return "(" + v.(string) + ")"
	}
	return "(?)"
}

// cacheDN は uid の表示名をキャッシュに登録する（未登録時のみ nk.UsersGetId を呼ぶ）
// 同時に username も usernameCache に登録する
func cacheDN(ctx context.Context, nk runtime.NakamaModule, uid string) {
	if _, ok := displayNameCache.Load(uid); ok {
		return
	}
	users, err := nk.UsersGetId(ctx, []string{uid}, nil)
	if err != nil || len(users) == 0 {
		return
	}
	displayNameCache.Store(uid, users[0].DisplayName)
	usernameCache.Store(uid, users[0].Username)
}

// playerInfo は uid に対応する表示名・ユーザ名・認証フラグをキャッシュから返す
// オセロ対戦履歴／一覧でチャットオーバレイ形式の表示名を組み立てるのに使う
func playerInfo(uid string) (displayName, username string, hasGoogle, isAdmin bool) {
	if v, ok := displayNameCache.Load(uid); ok {
		displayName = v.(string)
	}
	if v, ok := usernameCache.Load(uid); ok {
		username = v.(string)
	}
	if v, ok := authFlagsCache.Load(uid); ok {
		f := v.(authFlags)
		hasGoogle = f.HasGoogle
		isAdmin = f.IsAdmin
	}
	return
}

// ─── サーバサイド プロファイラ ───

type funcProfile struct {
	Calls   int64   `json:"calls"`
	TotalUs int64   `json:"totalUs"` // マイクロ秒
	MaxUs   int64   `json:"maxUs"`
}

var (
	profileMu   sync.RWMutex
	profileData = make(map[string]*funcProfile)
	profileOn   int32 // atomic: 0=off, 1=on
)

// prof はプロファイル計測を開始し、deferで呼ぶクロージャを返す
// 使い方: defer prof("funcName")()
func prof(name string) func() {
	if atomic.LoadInt32(&profileOn) == 0 {
		return func() {}
	}
	t0 := time.Now()
	return func() {
		us := time.Since(t0).Microseconds()
		profileMu.Lock()
		p, ok := profileData[name]
		if !ok {
			p = &funcProfile{}
			profileData[name] = p
		}
		p.Calls++
		p.TotalUs += us
		if us > p.MaxUs {
			p.MaxUs = us
		}
		profileMu.Unlock()
	}
}

func rpcProfileStart(_ context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, _ string) (string, error) {
	profileMu.Lock()
	profileData = make(map[string]*funcProfile)
	profileMu.Unlock()
	atomic.StoreInt32(&profileOn, 1)
	logf("Profile started\n")
	return `{"status":"started"}`, nil
}

func rpcProfileStop(_ context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, _ string) (string, error) {
	atomic.StoreInt32(&profileOn, 0)
	logf("Profile stopped\n")
	return `{"status":"stopped"}`, nil
}

func rpcProfileDump(_ context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, _ string) (string, error) {
	profileMu.RLock()
	defer profileMu.RUnlock()
	type entry struct {
		Name    string  `json:"name"`
		Calls   int64   `json:"calls"`
		TotalMs float64 `json:"totalMs"`
		AvgUs   float64 `json:"avgUs"`
		MaxUs   int64   `json:"maxUs"`
	}
	var entries []entry
	for name, p := range profileData {
		avgUs := float64(0)
		if p.Calls > 0 {
			avgUs = float64(p.TotalUs) / float64(p.Calls)
		}
		entries = append(entries, entry{
			Name:    name,
			Calls:   p.Calls,
			TotalMs: float64(p.TotalUs) / 1000.0,
			AvgUs:   avgUs,
			MaxUs:   p.MaxUs,
		})
	}
	b, _ := json.Marshal(map[string]interface{}{"profiling": atomic.LoadInt32(&profileOn) == 1, "functions": entries})
	return string(b), nil
}

const (
	chunkSize               = 16 // 1チャンク = 16x16セル
	defaultChunkCount       = 64 // デフォルトワールドのチャンク数 64x64
	// matchデータ opコード（WebSocket sendMatchState 経由の双方向メッセージ）
	// MatchLoop のメッセージキューで処理。同一接続内で送信順が保証される。
	// RPC と異なり非同期応答（別opコード）で結果を返す。
	opInitPos          int64 = 1  // C→S     ログイン時の初期位置・表示名・テクスチャ・loginTime
	opMoveTarget       int64 = 2  // C→S→C   クリック移動の目標位置（AOI内ブロードキャスト）
	opAvatarChange     int64 = 3  // C→S→C   アバターテクスチャ変更（AOI内ブロードキャスト）
	opBlockUpdate      int64 = 4  // C→S→C   ブロック設置/削除（AOI内ブロードキャスト＋Storage保存）
	opAOIUpdate        int64 = 5  // C→S     AOI範囲更新（チャンク座標）
	opAOIEnter         int64 = 6  // S→C     プレイヤーがAOI内に入った（位置のみ）
	opAOILeave         int64 = 7  // S→C     プレイヤーがAOI外に出た
	opDisplayName      int64 = 8  // C→S→C   表示名変更（全員ブロードキャスト）
	opProfileRequest   int64 = 9  // C→S     プロフィール要求（sessionId[]）
	opProfileResponse  int64 = 10 // S→C     プロフィール応答（要求者のみ）
	opPlayersAOIReq    int64 = 11 // C→S     全プレイヤーAOI情報要求
	opPlayersAOIResp   int64 = 12 // S→C     全プレイヤーAOI情報応答（要求者のみ）
	opChat             int64 = 13 // C→S→C   チャットメッセージ（全員ブロードキャスト）
	opSystemMsg        int64 = 14 // S→C     システムメッセージ（ログイン/ログアウト通知）
	opJump             int64 = 15 // C→S→C   アバタージャンプ演出（AOI内ブロードキャスト、ペイロード {}）
	opPlayerListSub    int64 = 16 // C→S     プレイヤーリスト購読（{subscribe:true/false}）
	opPlayerListData   int64 = 17 // S→C     全プレイヤーリスト（プッシュ配信）
	opOthelloUpdate    int64 = 18 // S→C     オセロ盤面更新（購読者へ配信）
	opOthelloSub       int64 = 19 // C→S     オセロ購読/解除（{subscribe:true/false}）
	opNpcMove          int64 = 20 // S→C     AI の NPC の位置（{id,x,z}）
	opNpcNotice        int64 = 21 // C→S     AI の NPC の案内を表示した（{id}）
	opTreasureTaken    int64 = 22 // S→C     誰かが宝を取った（{id,waitMs,amount,uid,gold}、部屋の全員へ）
	opZombies          int64 = 23 // S→C     ゾンビの状態（{worldId,zombies:[{id,x,z,hp}]}、hp 0 は倒れている）
	opMagic            int64 = 24 // C→S→C   ゾンビに魔法を撃つ（C→S {id}、S→C {id,sid} を見えている人へ）
	opVitals           int64 = 25 // S→C     自分の HP と MP（{hp,mp}、本人の全画面へ）
	opDied             int64 = 26 // S→C     HP が尽きた（{}、本人の全画面へ）
	opGoldLost         int64 = 27 // S→C     死んだ人が失ったゴールド（{uid,gold,lost}、部屋の全員へ）
	opGroundPatch      int64 = 28 // S→C     地面の変わったタイル（{worldId,rev,tiles:[[x,z,番号,向き]]}、部屋の全員へ）
	opVitalsBars       int64 = 29 // S→C     ほかの人の頭の上に出す HP と MP（[{sid,hp,mp}]、hp 0 は倒れた、見えている人へ）
	opGroundPlan       int64 = 30 // S→C     地面に敷く案（{id,cells:[[x,z,種類]],message,error?,clipped?}、頼んだ本人へ）

	// ── ブロードキャスト最適化定数 ──
	safeMessageSize      = 4096 // broadcastSafe のデフォルトチャンク上限[bytes]
	aoiEnterMaxPerTick   = 20   // AOI_ENTER ドリップ送信: 1tick あたりの最大件数/受信者
	nearThresholdChunks  = 2    // 距離間引き: このチェビシェフ距離以内は「近距離」(毎tick送信)
)

// 地面セル: blockID (uint16) + RGBA 各1バイト
type blockData struct {
	BlockID    uint16
	R, G, B, A uint8
}

// chunk はチャンク単位のデータとロックをまとめた構造体
type chunk struct {
	mu    sync.RWMutex
	cells [chunkSize][chunkSize]blockData
	hash  uint64 // FNV-1a 64bit ハッシュ（setBlock更新時に再計算）
}

// worldMovingUsers はワールド移動中のユーザー（userID → true）。MatchLoop と MatchLeave で共有。
var worldMovingUsers sync.Map

// ghostKickedSessions はゴーストキックされたセッション（sessionID → true）。MatchLeave でシステムメッセージを抑制。
var ghostKickedSessions sync.Map

// worldPlayerCounts はワールドごとのプレイヤー数。MatchJoin/MatchLeave で更新。
var worldPlayerCounts sync.Map // worldID (int) → count (int32), atomic操作

// dirtyChunks は更新されたチャンク座標のキュー（重複排除付き）
var (
	dirtyChunksMu  sync.Mutex
	dirtyChunksSet = make(map[[3]int]struct{}) // [worldId, cx, cz] 重複排除用
)

// calcHash: チャンクのFNV-1a 64bitハッシュを計算してhashメンバに格納。呼び出し元がLock保持
func (ch *chunk) calcHash() {
	h := fnv.New64a()
	for lx := 0; lx < chunkSize; lx++ {
		for lz := 0; lz < chunkSize; lz++ {
			c := ch.cells[lx][lz]
			h.Write([]byte{
				uint8(c.BlockID & 0xFF), uint8(c.BlockID >> 8),
				c.R, c.G, c.B, c.A,
			})
		}
	}
	ch.hash = h.Sum64()
}

// toFlat: 16x16 セルを 6バイト/セル (lo,hi,R,G,B,A) へ変換。呼び出し元がRLock保持
func (ch *chunk) toFlat() []uint8 {
	flat := make([]uint8, chunkSize*chunkSize*6)
	for lx := 0; lx < chunkSize; lx++ {
		for lz := 0; lz < chunkSize; lz++ {
			i := (lx*chunkSize + lz) * 6
			c := ch.cells[lx][lz]
			flat[i] = uint8(c.BlockID & 0xFF)
			flat[i+1] = uint8(c.BlockID >> 8)
			flat[i+2] = c.R
			flat[i+3] = c.G
			flat[i+4] = c.B
			flat[i+5] = c.A
		}
	}
	return flat
}

// fromFlat: 6バイト/セル の []uint8 からチャンクを復元。呼び出し元がLock保持
func (ch *chunk) fromFlat(flat []uint8) bool {
	if len(flat) != chunkSize*chunkSize*6 {
		return false
	}
	for lx := 0; lx < chunkSize; lx++ {
		for lz := 0; lz < chunkSize; lz++ {
			i := (lx*chunkSize + lz) * 6
			ch.cells[lx][lz] = blockData{
				BlockID: uint16(flat[i]) | uint16(flat[i+1])<<8,
				R: flat[i+2], G: flat[i+3], B: flat[i+4], A: flat[i+5],
			}
		}
	}
	return true
}

// World はワールドごとのチャンクデータを保持する（サイズ可変）
type World struct {
	ID          int
	ChunkCountX int
	ChunkCountZ int
	Name        string // 表示用
	OwnerUID    string // 作成者UID（空=システム）
	OwnerGoogle string // 作成者の Google のアカウントを表す文字列（room_limit.go の roomGoogleKey。認証済みの人が作った部屋だけ）
	mu          sync.RWMutex                // Chunks map の保護
	Chunks      map[[2]int]*chunk
	loaded      map[[2]int]bool             // Storage からロード試行済みか（遅延ロード用）
	ground      roomGround                  // 利用者が敷いた地面のタイル（ground_edit.go）
}

// グローバル NakamaModule 参照（遅延ロード用、InitModule で設定）
var globalNK runtime.NakamaModule

// getChunk はチャンクを取得する。メモリになければ Storage から遅延ロードし、なければ空チャンクを返す。
func (w *World) getChunk(cx, cz int) *chunk {
	key := [2]int{cx, cz}
	w.mu.RLock()
	ch, ok := w.Chunks[key]
	w.mu.RUnlock()
	if ok {
		return ch
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	// ダブルチェック
	if ch, ok = w.Chunks[key]; ok {
		return ch
	}
	// Storage から遅延ロード（未試行の場合のみ）
	if !w.loaded[key] && globalNK != nil {
		w.loaded[key] = true
		if objs, err := globalNK.StorageRead(context.Background(), []*runtime.StorageRead{{
			Collection: groundCollection,
			Key:        chunkStorageKey(w.ID, cx, cz),
			UserID:     systemUserID,
		}}); err == nil && len(objs) > 0 {
			var chunkData struct {
				Table []int `json:"table"`
			}
			if err := json.Unmarshal([]byte(objs[0].Value), &chunkData); err == nil && len(chunkData.Table) == chunkSize*chunkSize*6 {
				flat8 := make([]uint8, len(chunkData.Table))
				for i, v := range chunkData.Table { flat8[i] = uint8(v) }
				ch = &chunk{}
				ch.fromFlat(flat8)
				ch.calcHash()
				w.Chunks[key] = ch
				return ch
			}
		}
	}
	ch = &chunk{}
	w.Chunks[key] = ch
	return ch
}

// inBounds はチャンク座標がワールド範囲内か判定する
func (w *World) inBounds(cx, cz int) bool {
	return cx >= 0 && cx < w.ChunkCountX && cz >= 0 && cz < w.ChunkCountZ
}

// worldSize はワールドのセル数を返す（正方形前提: ChunkCountX == ChunkCountZ の場合）
func (w *World) worldSize() int {
	return w.ChunkCountX * chunkSize
}

var (
	worldsMu     sync.RWMutex
	worlds       = map[int]*World{}
	defaultWorld *World // デフォルトワールドへのショートカット
)

const defaultWorldID = 0

// getWorld はワールドを取得する。存在しなければ nil を返す。
func getWorld(id int) *World {
	worldsMu.RLock()
	defer worldsMu.RUnlock()
	return worlds[id]
}

// createWorld はワールドを作成して登録する。既に存在すればそれを返す。
func createWorld(id int, chunkCountX, chunkCountZ int) *World {
	worldsMu.Lock()
	defer worldsMu.Unlock()
	if w, ok := worlds[id]; ok {
		return w
	}
	w := newWorld(id, chunkCountX, chunkCountZ)
	worlds[id] = w
	return w
}

// ─── ワールド定義の永続化 ───

// worldDef はワールド定義（Storage に保存する構造）
type worldDef struct {
	ID          int    `json:"id"`
	ChunkCountX int    `json:"chunkCountX"`
	ChunkCountZ int    `json:"chunkCountZ"`
	Name        string `json:"name"`
	OwnerUID    string `json:"ownerUid"` // 作成者（空=システム）
	OwnerGoogle string `json:"ownerGoogle,omitempty"` // 作成者の Google のアカウントを表す文字列（ID そのものではない）
}

// nextWorldID は次に割り当てるワールドID
var nextWorldID int

// worldsMetaSaveMu は、部屋の一覧の保存を 1 つずつにする
var worldsMetaSaveMu sync.Mutex

// saveWorldsMeta は全ワールド定義を Storage に保存する
func saveWorldsMeta(ctx context.Context, nk runtime.NakamaModule) error {
	// 一覧を写し取ってから書き終わるまでを、1 つずつにする。
	// 同時に呼ばれて、古い一覧が新しい一覧の後に書かれると、再起動のときに部屋が消える
	worldsMetaSaveMu.Lock()
	defer worldsMetaSaveMu.Unlock()
	worldsMu.RLock()
	defs := make([]worldDef, 0, len(worlds))
	for _, w := range worlds {
		defs = append(defs, worldDef{
			ID: w.ID, ChunkCountX: w.ChunkCountX, ChunkCountZ: w.ChunkCountZ,
			Name: w.Name, OwnerUID: w.OwnerUID, OwnerGoogle: w.OwnerGoogle,
		})
	}
	nextID := nextWorldID
	worldsMu.RUnlock()
	data, err := json.Marshal(map[string]interface{}{"worlds": defs, "nextId": nextID})
	if err != nil {
		return err
	}
	_, err = nk.StorageWrite(ctx, []*runtime.StorageWrite{{
		Collection: groundCollection, Key: worldsMetaKey, UserID: systemUserID,
		Value: string(data), PermissionRead: 2, PermissionWrite: 0,
	}})
	return err
}

// loadWorldsMeta は Storage からワールド定義を読み込み、World を作成する
func loadWorldsMeta(ctx context.Context, nk runtime.NakamaModule, logger runtime.Logger) {
	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: groundCollection, Key: worldsMetaKey, UserID: systemUserID,
	}})
	if err != nil || len(objs) == 0 {
		return
	}
	var meta struct {
		Worlds []worldDef `json:"worlds"`
		NextId int        `json:"nextId"`
	}
	if err := json.Unmarshal([]byte(objs[0].Value), &meta); err != nil {
		logger.Warn("loadWorldsMeta unmarshal: %v", err)
		return
	}
	for _, d := range meta.Worlds {
		w := createWorld(d.ID, d.ChunkCountX, d.ChunkCountZ)
		w.Name = d.Name
		w.OwnerUID = d.OwnerUID
		w.OwnerGoogle = d.OwnerGoogle
	}
	nextWorldID = meta.NextId
	logger.Info("loadWorldsMeta: loaded %d worlds, nextId=%d", len(meta.Worlds), nextWorldID)
}

// 同接数履歴（2層）
// 1秒間隔: 最大300サンプル（5分間）
// 1分間隔: 最大14400サンプル（10日間）
const (
	ccu1sMax        = 300   // 5分 × 60秒
	ccu1mMax        = 14400 // 10日 × 24時間 × 60分
	ccuSampleTicks  = 10    // 10tick/s × 1s = 10
)

var (
	ccuMu          sync.Mutex
	ccuHistory1s   []int   // 1秒間隔サンプル
	ccuHistory1m   []int   // 1分間隔サンプル（1分間の平均値）
	ccuHistory1mTs []int64 // 1分間隔サンプルのUnix秒タイムスタンプ
	ccu1sAccum     []int   // 1分間の1sサンプル蓄積（平均計算用）
	ccuLiveCount   int64   // 全部の部屋を合わせた今の同接数 (ccu_recorder.go)
)

func appendCcu1sSample(count int) {
	ccuMu.Lock()
	ccuHistory1s = append(ccuHistory1s, count)
	if len(ccuHistory1s) > ccu1sMax {
		ccuHistory1s = ccuHistory1s[len(ccuHistory1s)-ccu1sMax:]
	}
	ccu1sAccum = append(ccu1sAccum, count)
	ccuMu.Unlock()
}

func flushCcu1mSample() {
	ccuMu.Lock()
	if len(ccu1sAccum) > 0 {
		sum := 0
		for _, v := range ccu1sAccum {
			sum += v
		}
		avg := sum / len(ccu1sAccum)
		ccuHistory1m = append(ccuHistory1m, avg)
		ccuHistory1mTs = append(ccuHistory1mTs, time.Now().Unix())
		if len(ccuHistory1m) > ccu1mMax {
			ccuHistory1m = ccuHistory1m[len(ccuHistory1m)-ccu1mMax:]
			ccuHistory1mTs = ccuHistory1mTs[len(ccuHistory1mTs)-ccu1mMax:]
		}
		ccu1sAccum = ccu1sAccum[:0]
	}
	ccuMu.Unlock()
}

// getCcuHistoryRange は指定レンジの履歴を返す
// "1m"=直近60件(1s), "5m"=直近300件(1s), "1h"=直近60件(1m),
// "12h"=直近720件(1m), "1d"=直近1440件(1m), "10d"=全件(1m)
type ccuHistoryResult struct {
	Values     []int
	Timestamps []int64 // Unix秒。1sデータの場合はnil
}

func getCcuHistoryRange(rangeStr string) ccuHistoryResult {
	ccuMu.Lock()
	defer ccuMu.Unlock()

	var src []int
	var n int
	var maxSec int64 // 期間の秒数（0=件数のみでフィルタ）
	switch rangeStr {
	case "1m":
		src = ccuHistory1s
		n = 60
	case "5m":
		src = ccuHistory1s
		n = 300
	case "1h":
		src = ccuHistory1m
		n = 60
		maxSec = 3600
	case "12h":
		src = ccuHistory1m
		n = 720
		maxSec = 12 * 3600
	case "1d":
		src = ccuHistory1m
		n = 1440
		maxSec = 24 * 3600
	case "10d":
		src = ccuHistory1m
		n = 14400
		maxSec = 10 * 24 * 3600
	default:
		src = ccuHistory1s
		n = 300
	}

	// 1分間隔データはタイムスタンプでフィルタ（サーバ停止中のギャップを除外）
	if maxSec > 0 && len(ccuHistory1mTs) == len(src) {
		cutoff := time.Now().Unix() - maxSec
		startIdx := len(src)
		for i := len(ccuHistory1mTs) - 1; i >= 0; i-- {
			if ccuHistory1mTs[i] < cutoff {
				break
			}
			startIdx = i
		}
		vals := make([]int, len(src)-startIdx)
		copy(vals, src[startIdx:])
		ts := make([]int64, len(vals))
		copy(ts, ccuHistory1mTs[startIdx:])
		return ccuHistoryResult{Values: vals, Timestamps: ts}
	}

	if n > len(src) {
		n = len(src)
	}
	vals := make([]int, n)
	copy(vals, src[len(src)-n:])
	// 1sデータにはタイムスタンプなし
	return ccuHistoryResult{Values: vals}
}

func getLatestCcu() int {
	return int(atomic.LoadInt64(&ccuLiveCount))
}

// ストレージキー
const (
	groundCollection    = "world_data"
	worldsMetaKey       = "worlds_meta"
	ccuCollection       = "ccu_data"
	ccuStorageKey       = "history_1m"
	systemUserID        = "00000000-0000-0000-0000-000000000000"
	metaCollection      = "meta"
	loginCounterKey     = "login_counter"
	userMetaCollection  = "user_meta"
	initialAvatarIdxKey = "initial_avatar_idx"
)

// loginCounter は累計ログインカウンター。
// 新規ユーザーが初回ログインしたときだけインクリメントされ、ユーザーに割り当てたインデックスを
// user_meta/initial_avatar_idx として保存する。
var loginCounter int64

func loadLoginCounter(ctx context.Context, nk runtime.NakamaModule, logger runtime.Logger) {
	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: metaCollection,
		Key:        loginCounterKey,
		UserID:     systemUserID,
	}})
	if err != nil || len(objs) == 0 {
		return
	}
	var v struct {
		Counter int64 `json:"counter"`
	}
	if err := json.Unmarshal([]byte(objs[0].Value), &v); err != nil {
		return
	}
	atomic.StoreInt64(&loginCounter, v.Counter)
	logger.Info("login counter loaded: %d", v.Counter)
}

func persistLoginCounter(ctx context.Context, nk runtime.NakamaModule) {
	v := atomic.LoadInt64(&loginCounter)
	payload, _ := json.Marshal(map[string]int64{"counter": v})
	_, _ = nk.StorageWrite(ctx, []*runtime.StorageWrite{{
		Collection:      metaCollection,
		Key:             loginCounterKey,
		UserID:          systemUserID,
		Value:           string(payload),
		PermissionRead:  0,
		PermissionWrite: 0,
	}})
}

// marshalCcuHistory1m はccuHistory1mをJSON化して返す（ロック取得・解放込み）
func marshalCcuHistory1m() ([]byte, int, error) {
	ccuMu.Lock()
	n := len(ccuHistory1m)
	if n == 0 {
		ccuMu.Unlock()
		return nil, 0, nil
	}
	if len(ccuHistory1mTs) != n {
		ccuMu.Unlock()
		return nil, 0, fmt.Errorf("length mismatch ts=%d vals=%d", len(ccuHistory1mTs), n)
	}
	ts := make([]int64, n)
	vals := make([]int, n)
	copy(ts, ccuHistory1mTs)
	copy(vals, ccuHistory1m)
	ccuMu.Unlock()

	data, err := json.Marshal(struct {
		Timestamps []int64 `json:"timestamps"`
		Values     []int   `json:"values"`
	}{Timestamps: ts, Values: vals})
	return data, n, err
}

// saveCcuHistory1m は1分間隔の同接履歴をNakama StorageAPIで保存する
func saveCcuHistory1m(ctx context.Context, nk runtime.NakamaModule, logger runtime.Logger) {
	data, n, err := marshalCcuHistory1m()
	if n == 0 || err != nil {
		if err != nil {
			logger.Warn("saveCcuHistory1m: %v", err)
		}
		return
	}
	if _, err := nk.StorageWrite(ctx, []*runtime.StorageWrite{{
		Collection:      ccuCollection,
		Key:             ccuStorageKey,
		UserID:          systemUserID,
		Value:           string(data),
		PermissionRead:  0,
		PermissionWrite: 0,
	}}); err != nil {
		logger.Warn("saveCcuHistory1m StorageWrite: %v", err)
		return
	}
	logger.Info("saveCcuHistory1m: saved %d samples", n)
}


// loadCcuHistory1m はDBから1分間隔の同接履歴を復元する（過去10日分のみ）。DB を読めないときだけエラーを返す
func loadCcuHistory1m(ctx context.Context, nk runtime.NakamaModule, logger runtime.Logger) error {
	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: ccuCollection,
		Key:        ccuStorageKey,
		UserID:     systemUserID,
	}})
	if err != nil {
		return err
	}
	if len(objs) == 0 {
		return nil
	}
	var stored struct {
		Timestamps []int64 `json:"timestamps"`
		Values     []int   `json:"values"`
	}
	if err := json.Unmarshal([]byte(objs[0].Value), &stored); err != nil {
		logger.Warn("loadCcuHistory1m unmarshal: %v", err)
		return nil
	}
	if len(stored.Timestamps) != len(stored.Values) {
		logger.Warn("loadCcuHistory1m: length mismatch ts=%d vals=%d", len(stored.Timestamps), len(stored.Values))
		return nil
	}
	// 過去10日分のみフィルタ＋重複タイムスタンプ除去
	cutoff := time.Now().Unix() - int64(10*24*60*60)
	seen := make(map[int64]bool, len(stored.Timestamps))
	ccuMu.Lock()
	ccuHistory1m = ccuHistory1m[:0]
	ccuHistory1mTs = ccuHistory1mTs[:0]
	for i, t := range stored.Timestamps {
		if t >= cutoff && !seen[t] {
			seen[t] = true
			ccuHistory1m = append(ccuHistory1m, stored.Values[i])
			ccuHistory1mTs = append(ccuHistory1mTs, t)
		}
	}
	ccuMu.Unlock()
	logger.Info("loadCcuHistory1m: restored %d samples (filtered from %d, deduped)", len(ccuHistory1m), len(stored.Values))
	return nil
}

func chunkStorageKey(worldId, cx, cz int) string {
	return fmt.Sprintf("w%d_chunk_%d_%d", worldId, cx, cz)
}

// flatToInts は []uint8 を JSON 数値配列として出力するための []int に変換する
// Go の json.Marshal は []uint8 を base64 文字列にしてしまうため必要
func flatToInts(flat []uint8) []int {
	ints := make([]int, len(flat))
	for i, v := range flat {
		ints[i] = int(v)
	}
	return ints
}

// markChunkDirty は更新されたチャンク座標をキューに追加する（重複排除）
func markChunkDirty(worldId, cx, cz int) {
	key := [3]int{worldId, cx, cz}
	dirtyChunksMu.Lock()
	dirtyChunksSet[key] = struct{}{}
	dirtyChunksMu.Unlock()
}

// flushDirtyChunks はキューからダーティチャンクを取り出し、1回の StorageWrite でバッチ保存する
func flushDirtyChunks(ctx context.Context, nk runtime.NakamaModule, logger runtime.Logger) {
	dirtyChunksMu.Lock()
	if len(dirtyChunksSet) == 0 {
		dirtyChunksMu.Unlock()
		return
	}
	// キューをコピーしてクリア
	keys := make([][3]int, 0, len(dirtyChunksSet))
	for k := range dirtyChunksSet {
		keys = append(keys, k)
	}
	dirtyChunksSet = make(map[[3]int]struct{})
	dirtyChunksMu.Unlock()

	// 全ダーティチャンクを1回の StorageWrite でバッチ保存
	writes := make([]*runtime.StorageWrite, 0, len(keys))
	for _, k := range keys {
		wid, cx, cz := k[0], k[1], k[2]
		w := getWorld(wid)
		if w == nil { continue }
		ch := w.getChunk(cx, cz)
		ch.mu.RLock()
		flat := ch.toFlat()
		ch.mu.RUnlock()
		data, err := json.Marshal(struct {
			Table []int `json:"table"`
		}{Table: flatToInts(flat)})
		if err != nil {
			logger.Warn("saveChunk marshal chunk(%d,%d): %v", cx, cz, err)
			continue
		}
		writes = append(writes, &runtime.StorageWrite{
			Collection:      groundCollection,
			Key:             chunkStorageKey(wid, cx, cz),
			UserID:          systemUserID,
			Value:           string(data),
			PermissionRead:  2,
			PermissionWrite: 1,
		})
	}
	if len(writes) > 0 {
		if _, err := nk.StorageWrite(ctx, writes); err != nil {
			logger.Warn("flushDirtyChunks StorageWrite %d chunks: %v", len(writes), err)
		} else {
			logf("flushDirtyChunks: saved %d chunks\n", len(writes))
		}
	}
}

// rpcGetServerInfo はサーバ情報（ノード名・バージョン・起動時刻・プレイヤー数）を返す
func rpcGetServerInfo(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetServerInfo")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	sid, _ := ctx.Value(runtime.RUNTIME_CTX_SESSION_ID).(string)
	cacheDN(ctx, nk, uid)
	logf("rcv getServerInfo uid=%s%s sid=%s\n", shortSID(uid), dn(uid), shortSID(sid))
	env, _ := ctx.Value(runtime.RUNTIME_CTX_ENV).(map[string]string)
	node, _ := ctx.Value(runtime.RUNTIME_CTX_NODE).(string)

	version := "unknown"
	if v, ok := env["NAKAMA_VERSION"]; ok {
		version = v
	}

	// Google OAuth 設定状態: 0=OK, 1=CLIENT_ID未設定, 2=CLIENT_SECRET未設定
	// GOOGLE_CLIENT_ID / SECRET は argv 経由ではなく env_file→os.Getenv 経由で取得
	googleClientID := os.Getenv("GOOGLE_CLIENT_ID")
	googleOAuthErr := 0
	if googleClientID == "" {
		googleOAuthErr = 1
	} else if os.Getenv("GOOGLE_CLIENT_SECRET") == "" {
		googleOAuthErr = 2
	}

	info := map[string]interface{}{
		"name":           node,
		"version":        version,
		"pluginDate":     buildDate,
		"pluginCommit":   buildCommit,
		"worldSize":      defaultWorld.worldSize(),
		"chunkSize":      chunkSize,
		"chunkCount":     defaultWorld.ChunkCountX,
		"googleOAuthErr": googleOAuthErr,
		"googleClientId": googleClientID,
	}
	b, err := json.Marshal(info)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// worldMatchID はプロセス内で一意のワールドマッチIDをキャッシュする
var (
	worldMatchMu       sync.Mutex
	worldMatchIDs      = make(map[int]string)    // worldId -> matchId
	worldMatchCachedAt = make(map[int]time.Time) // worldId -> cached time
)

// worldPlayersCache は getWorldMatch RPC 用のプレイヤー情報キャッシュ
type worldPlayerEntry struct {
	SessionID   string  `json:"sessionId"`
	X           float64 `json:"x"`
	Z           float64 `json:"z"`
	RY          float64 `json:"ry"`
	TextureUrl  string  `json:"textureUrl"`
	DisplayName string  `json:"displayName"`
}
var (
	worldPlayersMu    sync.RWMutex
	worldPlayersCache map[string]*worldPlayerEntry // sessionID -> entry
)

// ── グローバル全プレイヤーリスト（プレイヤーリスト「すべて」用）──
type globalPlayerEntry struct {
	SessionID   string `json:"sessionId"`
	UserID      string `json:"userId"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	LoginTime   string `json:"loginTime"`
	NameColor   string `json:"nameColor,omitempty"`
	WorldID     int    `json:"worldId"`
	MatchID     string `json:"matchId"`
}

var (
	gplMu        sync.RWMutex
	gplMap       = make(map[string]*globalPlayerEntry) // sessionID -> entry
	gplVer       uint64                                // atomic: mutation ごとにインクリメント
	gplCacheData []byte                                // snapshot JSON キャッシュ
	gplCacheVer  uint64                                // キャッシュの version
)

func gplAdd(sid string, e *globalPlayerEntry) {
	gplMu.Lock()
	gplMap[sid] = e
	gplMu.Unlock()
	atomic.AddUint64(&gplVer, 1)
}

func gplRemove(sid string, matchID string) {
	gplMu.Lock()
	if e, ok := gplMap[sid]; ok && (matchID == "" || e.MatchID == matchID) {
		delete(gplMap, sid)
		gplMu.Unlock()
		atomic.AddUint64(&gplVer, 1)
		return
	}
	gplMu.Unlock()
}

func gplUpdate(sid string, displayName, loginTime, nameColor string) {
	gplMu.Lock()
	if e, ok := gplMap[sid]; ok {
		changed := e.DisplayName != displayName || e.LoginTime != loginTime || e.NameColor != nameColor
		if changed {
			e.DisplayName = displayName
			e.LoginTime = loginTime
			e.NameColor = nameColor
		}
		gplMu.Unlock()
		if changed {
			atomic.AddUint64(&gplVer, 1)
		}
		return
	}
	gplMu.Unlock()
}

// dnSaveState は displayName の DB 永続化デバウンス用状態
type dnSaveState struct {
	mu      sync.Mutex
	pending string
	timer   *time.Timer
}

var dnSaveStates sync.Map // uid → *dnSaveState

// saveDisplayNameAsync は指定 uid の DisplayName を 2 秒デバウンスで users.display_name に保存する。
// 同 uid で連続呼び出された場合は最新値のみ保存される。マッチループをブロックしないよう非同期。
func saveDisplayNameAsync(logger runtime.Logger, nk runtime.NakamaModule, uid, name string) {
	if uid == "" || name == "" {
		return
	}
	v, _ := dnSaveStates.LoadOrStore(uid, &dnSaveState{})
	st := v.(*dnSaveState)
	st.mu.Lock()
	defer st.mu.Unlock()
	st.pending = name
	if st.timer != nil {
		return // 既にタイマーが走っているので pending 更新だけで済む
	}
	st.timer = time.AfterFunc(2*time.Second, func() {
		st.mu.Lock()
		toSave := st.pending
		st.timer = nil
		st.mu.Unlock()
		if toSave == "" {
			return
		}
		if err := nk.AccountUpdateId(context.Background(), uid, "", nil, toSave, "", "", "", ""); err != nil {
			logger.Warn("saveDisplayNameAsync AccountUpdateId uid=%s: %v", uid, err)
		} else {
			logger.Info("saveDisplayNameAsync saved uid=%s name=%q", uid, toSave)
		}
	})
}

func gplSnapshot() ([]byte, uint64) {
	ver := atomic.LoadUint64(&gplVer)
	gplMu.RLock()
	if gplCacheVer == ver && gplCacheData != nil {
		data := gplCacheData
		gplMu.RUnlock()
		return data, ver
	}
	gplMu.RUnlock()
	// キャッシュ miss — marshal して保存
	gplMu.Lock()
	// double-check
	if gplCacheVer == ver && gplCacheData != nil {
		data := gplCacheData
		gplMu.Unlock()
		return data, ver
	}
	entries := make([]*globalPlayerEntry, 0, len(gplMap))
	for _, e := range gplMap { entries = append(entries, e) }
	data, _ := json.Marshal(map[string]interface{}{"players": entries})
	gplCacheData = data
	gplCacheVer = ver
	gplMu.Unlock()
	return data, ver
}

const worldMatchCacheTTL = 10 * time.Second

// buildWorldMatchResponse は matchId とワールド情報を含むレスポンスを構築する。
// displayName には users.display_name（DB 値）を入れ、クライアントが別デバイスでも同名を引き継げるようにする。
func buildWorldMatchResponse(matchId string, w *World, displayName string) map[string]interface{} {
	return map[string]interface{}{
		"matchId":     matchId,
		"worldId":     w.ID,
		"chunkCountX": w.ChunkCountX,
		"chunkCountZ": w.ChunkCountZ,
		"displayName": displayName,
	}
}

// rpcGetWorldMatch は指定ワールドの稼働中マッチを探し、なければ新規作成して返す
func rpcGetWorldMatch(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetWorldMatch")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	sid, _ := ctx.Value(runtime.RUNTIME_CTX_SESSION_ID).(string)
	cacheDN(ctx, nk, uid)
	savedDN := ""
	if v, ok := displayNameCache.Load(uid); ok {
		if s, ok := v.(string); ok {
			savedDN = s
		}
	}

	var req struct {
		WorldID int `json:"worldId"`
	}
	if payload != "" {
		json.Unmarshal([]byte(payload), &req)
	}
	wid := req.WorldID
	w := getWorld(wid)
	if w == nil {
		return "", runtime.NewError(fmt.Sprintf("unknown worldId=%d", wid), 3)
	}
	label := fmt.Sprintf("world_%d", wid)
	logf("rcv getWorldMatch uid=%s%s sid=%s worldId=%d\n", shortSID(uid), dn(uid), shortSID(sid), wid)

	worldMatchMu.Lock()
	defer worldMatchMu.Unlock()

	// キャッシュを最優先で確認
	if mid, ok := worldMatchIDs[wid]; ok && mid != "" && time.Since(worldMatchCachedAt[wid]) < worldMatchCacheTTL {
		logger.Info("Returning cached world match: %s (worldId=%d)", mid, wid)
		b, _ := json.Marshal(buildWorldMatchResponse(mid, w, savedDN))
		return string(b), nil
	}

	// MatchList で検索
	matches, err := nk.MatchList(ctx, 1, true, label, nil, nil, "")
	if err != nil {
		logger.Warn("MatchList failed: %v", err)
	} else if len(matches) > 0 {
		mid := matches[0].GetMatchId()
		worldMatchIDs[wid] = mid
		worldMatchCachedAt[wid] = time.Now()
		logger.Info("Found active world match: %s (worldId=%d)", mid, wid)
		b, _ := json.Marshal(buildWorldMatchResponse(mid, w, savedDN))
		return string(b), nil
	}

	// 新規作成
	mid, err := nk.MatchCreate(ctx, "world", map[string]interface{}{"worldId": float64(wid)})
	if err != nil {
		return "", err
	}
	worldMatchIDs[wid] = mid
	worldMatchCachedAt[wid] = time.Now()
	logger.Info("Created world match: %s (worldId=%d)", mid, wid)
	b, _ := json.Marshal(buildWorldMatchResponse(mid, w, savedDN))
	return string(b), nil
}

// playerAOI はプレイヤーのArea of Interest（チャンク範囲）
type playerAOI struct {
	MinCX, MinCZ, MaxCX, MaxCZ int
}

// containsChunk はチャンク(cx,cz)がAOI内かどうか
func (a *playerAOI) containsChunk(cx, cz int) bool {
	return cx >= a.MinCX && cx <= a.MaxCX && cz >= a.MinCZ && cz <= a.MaxCZ
}

// addChunkViewer はプレイヤーのAOI範囲内の全チャンクを ChunkViewers に登録する
func (ms *matchState) addChunkViewer(sid string, aoi *playerAOI) {
	if aoi.MinCX < 0 { return } // センチネルAOI(-1,-1,-1,-1)はスキップ
	for cx := aoi.MinCX; cx <= aoi.MaxCX; cx++ {
		for cz := aoi.MinCZ; cz <= aoi.MaxCZ; cz++ {
			key := [2]int{cx, cz}
			if ms.ChunkViewers[key] == nil {
				ms.ChunkViewers[key] = make(map[string]bool)
			}
			ms.ChunkViewers[key][sid] = true
		}
	}
}

// removeChunkViewer はプレイヤーのAOI範囲内の全チャンクを ChunkViewers から除去する
func (ms *matchState) removeChunkViewer(sid string, aoi *playerAOI) {
	if aoi.MinCX < 0 { return }
	for cx := aoi.MinCX; cx <= aoi.MaxCX; cx++ {
		for cz := aoi.MinCZ; cz <= aoi.MaxCZ; cz++ {
			key := [2]int{cx, cz}
			if m := ms.ChunkViewers[key]; m != nil {
				delete(m, sid)
				if len(m) == 0 { delete(ms.ChunkViewers, key) }
			}
		}
	}
}

// playerPos はプレイヤーの最新位置（チャンク座標）
type playerPos struct {
	CX, CZ      int     // チャンク座標
	X, Z        float64 // ワールド座標
	RY          float64 // 回転
	CamTurn     float64 // カメラの向き (初期の向きからの回転、ラジアン)。AI の NPC が立つ所を決めるのに使う
	TextureUrl  string  // アバターテクスチャ
	CharCol     int     // スプライトシート キャラ列
	CharRow     int     // スプライトシート キャラ行
	DisplayName string  // 表示名
	LoginTime   string  // ログイン時刻（サーバーの時計、UTC の ISO8601）
	NameColor   string  // 名前色（#RRGGBB）
	HasGoogle   bool    // Google 認証済み
	IsAdmin     bool    // 管理者（ADMIN_UIDS || ADMIN_EMAILS）
}

// authFlagsCache は uid → (hasGoogle, isAdmin) のキャッシュ。
// MatchJoin のたびに DB を叩かないための軽量キャッシュ。
// 連携解除や管理者昇降格は稀なため、プロセス起動中のみ保持する。
type authFlags struct {
	HasGoogle bool
	IsAdmin   bool
}

var authFlagsCache sync.Map // uid -> authFlags

// computeAuthFlags は uid の認証フラグを算出する（キャッシュあり）。
// MatchJoin から呼ばれるため、エラー時はゼロ値を返す（非 fatal）。
func computeAuthFlags(ctx context.Context, nk runtime.NakamaModule, uid string) authFlags {
	if uid == "" {
		return authFlags{}
	}
	if v, ok := authFlagsCache.Load(uid); ok {
		return v.(authFlags)
	}
	f := authFlags{}
	if acc, err := nk.AccountGetId(ctx, uid); err == nil {
		if u := acc.GetUser(); u != nil {
			f.HasGoogle = u.GetGoogleId() != ""
		}
		rememberGoldOnJoin(uid, acc)
	}
	f.IsAdmin = isAdmin(ctx, nk, uid)
	authFlagsCache.Store(uid, f)
	return f
}

// セッション単位のレートリミッター（1秒ごとにリセット）
type sessionRate struct {
	chatCount  int
	blockCount int
	moveCount  int
	// ドロップ統計（1秒分の累積、リセットされる）
	chatDrop  int
	blockDrop int
	moveDrop  int
	// ドロップ累計（セッション全体、リセットされない）
	totalChatDrop  int
	totalBlockDrop int
	totalMoveDrop  int
}

// バリデーション設定（環境変数で上書き可能、initValidationConfig で初期化）
var (
	rateLimitChat  = 5   // チャット: N回/秒 (RATE_LIMIT_CHAT)
	rateLimitBlock = 20  // ブロック設置: N回/秒 (RATE_LIMIT_BLOCK)
	rateLimitMove  = 30  // 移動: N回/秒 (RATE_LIMIT_MOVE)
	maxBlockID     = 255 // 有効ブロックID上限 (MAX_BLOCK_ID)
	maxChatLen     = 200 // チャット文字数上限 (MAX_CHAT_LEN)
	adminUIDs      = map[string]bool{} // 管理者UIDセット (ADMIN_UIDS, カンマ区切り)
	adminEmails    = map[string]bool{} // 管理者メールセット (ADMIN_EMAILS, カンマ区切り)
)

func initValidationConfig(ctx context.Context) {
	env, _ := ctx.Value(runtime.RUNTIME_CTX_ENV).(map[string]string)
	readInt := func(key string, dst *int) {
		if v, ok := env[key]; ok && v != "" {
			var n int
			if _, err := fmt.Sscanf(v, "%d", &n); err == nil && n > 0 {
				*dst = n
			}
		}
	}
	readInt("MAX_CHAT_LEN", &maxChatLen)
	readInt("RATE_LIMIT_CHAT", &rateLimitChat)
	readInt("RATE_LIMIT_BLOCK", &rateLimitBlock)
	readInt("RATE_LIMIT_MOVE", &rateLimitMove)
	readInt("MAX_BLOCK_ID", &maxBlockID)
	readInt("MAX_DISPLAY_NAME_LEN", &maxDisplayNameLen)
	readInt("MAX_TEXTURE_URL_LEN", &maxTextureUrlLen)
	readInt("MAX_ARRAY_SIZE", &maxArraySize)
	readInt("MAX_ROOMS_PER_USER", &maxRoomsPerUser)
	readInt("MAX_ROOMS_PER_GUEST", &maxRoomsPerGuest)
	readInt("MAX_ROOMS", &maxRooms)
	readInt("MAX_ROOMS_GUEST", &maxRoomsGuest)
	readInt("MAX_ROOM_SIZE", &maxRoomSize)
	readInt("MAX_ROOM_SIZE_GUEST", &maxRoomSizeGuest)
	normalizeRoomLimits()
	logf("roomLimit: MAX_ROOMS_PER_USER=%d MAX_ROOMS_PER_GUEST=%d MAX_ROOMS=%d MAX_ROOMS_GUEST=%d MAX_ROOM_SIZE=%d MAX_ROOM_SIZE_GUEST=%d\n",
		maxRoomsPerUser, maxRoomsPerGuest, maxRooms, maxRoomsGuest, maxRoomSize, maxRoomSizeGuest)
	// 管理者UID読込（カンマ区切り）— argv 非露出のため env_file→os.Getenv 経由
	if v := os.Getenv("ADMIN_UIDS"); v != "" {
		for _, uid := range strings.Split(v, ",") {
			uid = strings.TrimSpace(uid)
			if uid != "" {
				adminUIDs[uid] = true
			}
		}
	}
	// 管理者メール読込（カンマ区切り）— 同上
	if v := os.Getenv("ADMIN_EMAILS"); v != "" {
		for _, email := range strings.Split(v, ",") {
			email = strings.TrimSpace(email)
			if email != "" {
				adminEmails[strings.ToLower(email)] = true
			}
		}
	}
	logf("validationConfig: MAX_CHAT_LEN=%d RATE_LIMIT_CHAT=%d RATE_LIMIT_BLOCK=%d RATE_LIMIT_MOVE=%d MAX_BLOCK_ID=%d MAX_DISPLAY_NAME_LEN=%d MAX_TEXTURE_URL_LEN=%d MAX_ARRAY_SIZE=%d ADMIN_UIDS=%d人 ADMIN_EMAILS=%d件\n",
		maxChatLen, rateLimitChat, rateLimitBlock, rateLimitMove, maxBlockID, maxDisplayNameLen, maxTextureUrlLen, maxArraySize, len(adminUIDs), len(adminEmails))
}

// isAdminByUID は ADMIN_UIDS による管理者判定（Google未設定環境用フォールバック）
func isAdminByUID(uid string) bool {
	return adminUIDs[uid]
}

// isAdminByEmail は Google 認証済みかつ ADMIN_EMAILS に一致するかを判定する（サーバ権威）
// ctx, nk を必要とするため RPC ハンドラ内でのみ使用可能
func isAdminByEmail(ctx context.Context, nk runtime.NakamaModule, uid string) bool {
	if len(adminEmails) == 0 {
		return false
	}
	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: "account_ext", Key: "google", UserID: uid,
	}})
	if err != nil || len(objs) == 0 {
		return false
	}
	var ge struct {
		Email string `json:"email"`
	}
	if jErr := json.Unmarshal([]byte(objs[0].Value), &ge); jErr != nil || ge.Email == "" {
		return false
	}
	if !adminEmails[strings.ToLower(ge.Email)] {
		return false
	}
	// メールの記録だけでは信じない。Google 連携が実際にあるアカウントだけを管理者にする
	return isGoogleLinked(ctx, nk, uid)
}

// isAdmin は管理者かどうかを判定する（ADMIN_UIDS || ADMIN_EMAILS）
func isAdmin(ctx context.Context, nk runtime.NakamaModule, uid string) bool {
	return isAdminByUID(uid) || isAdminByEmail(ctx, nk, uid)
}

// pendingLeaveMsg は遅延送信中の leave システムメッセージ
type pendingLeaveMsg struct {
	tick    int64
	sysMsg  []byte
	targets []runtime.Presence
}

// 部屋ごとのチャット履歴（最新 chatHistoryMax 件）
const chatHistoryMax = 20

type chatHistoryRing struct {
	mu   sync.Mutex
	buf  [][]byte // 各要素は enriched JSON（opChat ブロードキャストと同じ形式）
}

// worldID -> *chatHistoryRing
var chatHistoryByWorld sync.Map

func chatHistoryGet(worldID int) *chatHistoryRing {
	v, _ := chatHistoryByWorld.LoadOrStore(worldID, &chatHistoryRing{})
	return v.(*chatHistoryRing)
}

func (r *chatHistoryRing) append(msg []byte) {
	r.mu.Lock()
	defer r.mu.Unlock()
	// 元 slice が再利用される可能性があるためコピー
	cp := make([]byte, len(msg))
	copy(cp, msg)
	r.buf = append(r.buf, cp)
	if len(r.buf) > chatHistoryMax {
		r.buf = r.buf[len(r.buf)-chatHistoryMax:]
	}
}

func (r *chatHistoryRing) snapshot() [][]byte {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([][]byte, len(r.buf))
	copy(out, r.buf)
	return out
}

// matchState はマッチの状態（プレイヤーごとのAOI管理）
type matchState struct {
	WorldID          int                                  // このマッチのワールドID
	Npcs             []*npcActor                          // AI の NPC の状態（NPC のいない部屋は空）
	AOIs             map[string]*playerAOI               // sessionID -> AOI
	Presences        map[string]runtime.Presence          // sessionID -> Presence
	Positions        map[string]*playerPos               // sessionID -> 位置
	PendingAOIEnter  map[string][]map[string]interface{} // recipientSID -> 未送信 AOI_ENTER エントリ
	Joining          map[string]time.Time                // sessionID -> 入室を許可した時刻。MatchJoin がまだの人 (early_messages.go)
	EarlyMessages    []runtime.MatchData                 // 入室の処理より先に届いたメッセージ (early_messages.go)
	PendingFarMoves  map[string]farMove                  // senderSID -> 遠い人へまだ送っていない最後の移動 (far_moves.go)
	PendingInit      map[string]*playerPos               // sessionID -> joinMatch metadata から取得した初期位置
	PrevSIDs         map[string]string                   // sessionID -> 前回セッションID（ゴーストキック用）
	Rates            map[string]*sessionRate              // sessionID -> レートリミッター
	WorldMoveJoin    map[string]bool                      // sessionID -> ワールド移動による入室か
	PendingLeave     map[string]*pendingLeaveMsg          // userID -> 遅延送信中のleaveメッセージ
	PlayerListSubs      map[string]string                    // sessionID -> "count" or "full"
	PlayerListVerSub    map[string]uint64                   // sessionID -> 前回送信した gplVer（full用、スロット分散対応）
	PlayerListCountSub  map[string]int                      // sessionID -> 前回送信した部屋人数（count用、スロット分散対応）
	ChunkViewers        map[[2]int]map[string]bool          // (cx,cz) → AOI内にこのチャンクを含むセッションID群
	OthelloSubs         map[string]bool                     // sessionID → オセロ更新を購読中か
	Zombies             []*zombie                           // ゾンビ（いない部屋は空）
	VitalsSent          map[string]vitalsView               // sessionID → 最後に知らせた HP と MP
	BarsSent            map[string]map[string]vitalsView    // sessionID → その人に最後に送った、ほかの人の棒（満タンの人は置かない）
}

// worldMatch は Nakama マッチハンドラの実装
type worldMatch struct{}

func (m *worldMatch) MatchInit(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, params map[string]interface{}) (interface{}, int, string) {
	defer prof("MatchInit")()
	wid := 0
	if v, ok := params["worldId"].(float64); ok { wid = int(v) }
	label := fmt.Sprintf("world_%d", wid)
	logger.Info("MatchInit worldId=%d label=%s", wid, label)
	return &matchState{
		WorldID:         wid,
		AOIs:            make(map[string]*playerAOI),
		Presences:       make(map[string]runtime.Presence),
		Positions:       make(map[string]*playerPos),
		PendingAOIEnter: make(map[string][]map[string]interface{}),
		PendingFarMoves: make(map[string]farMove),
		PendingInit:     make(map[string]*playerPos),
		PrevSIDs:        make(map[string]string),
		Rates:           make(map[string]*sessionRate),
		WorldMoveJoin:    make(map[string]bool),
		PendingLeave:     make(map[string]*pendingLeaveMsg),
		PlayerListSubs:      make(map[string]string),
		PlayerListVerSub:    make(map[string]uint64),
		PlayerListCountSub:  make(map[string]int),
		ChunkViewers:        make(map[[2]int]map[string]bool),
		OthelloSubs:         make(map[string]bool),
		Npcs:                newNpcActors(wid),
		Zombies:             newZombies(wid),
	}, 10, label
}

// shortSID はセッションIDを先頭8文字に切り詰める（クライアント送信用）
func shortSID(sid string) string {
	if len(sid) > 8 {
		return sid[:8]
	}
	return sid
}

func (m *worldMatch) MatchJoinAttempt(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, dispatcher runtime.MatchDispatcher, tick int64, state interface{}, presence runtime.Presence, metadata map[string]string) (interface{}, bool, string) {
	defer prof("MatchJoinAttempt")()
	if !loginRateLimiter.Allow() {
		return state, false, "too many logins, try again later"
	}
	ms := state.(*matchState)
	newSID := presence.GetSessionId()

	// metadata から初期位置を保存（joinMatch 1回で全て完結するため）
	if metadata != nil {
		x, _ := strconv.ParseFloat(metadata["x"], 64)
		z, _ := strconv.ParseFloat(metadata["z"], 64)
		ry, _ := strconv.ParseFloat(metadata["ry"], 64)
		cc, _ := strconv.Atoi(metadata["cc"])
		cr, _ := strconv.Atoi(metadata["cr"])
		ms.PendingInit[newSID] = &playerPos{
			X: x, Z: z, RY: ry,
			TextureUrl:  sanitizeTextureUrl(metadata["tx"]),
			DisplayName: sanitizeText(truncateRunes(metadata["dn"], maxDisplayNameLen)),
			CharCol:     cc,
			CharRow:     cr,
			NameColor:   sanitizeColor(metadata["nc"]),
		}
		logger.Info("PendingInit stored for sid=%s x=%.1f z=%.1f prevSid=%s worldMove=%s", shortSID(newSID), x, z, metadata["prevSid"], metadata["worldMove"])
		// 前回セッションIDを保存（MatchJoin でゴーストキック用）
		if prevSid := metadata["prevSid"]; prevSid != "" {
			ms.PrevSIDs[newSID] = prevSid
			// 前セッションの PendingLeave をキャンセル（ブラウザリフレッシュによる再接続）
			uid := presence.GetUserId()
			if _, pending := ms.PendingLeave[uid]; pending {
				logf("MatchJoinAttempt cancelled pending leave for uid=%s prevSid=%s\n", shortSID(uid), shortSID(prevSid))
				delete(ms.PendingLeave, uid)
			}
		}
		// ワールド移動フラグ
		if metadata["worldMove"] == "1" {
			worldMovingUsers.Store(presence.GetUserId(), true) // 旧マッチの MatchLeave で参照
			ms.WorldMoveJoin[newSID] = true                    // 新マッチの MatchJoin で参照
		}
	}

	ms.expectJoin(newSID, time.Now())
	return state, true, ""
}

func (m *worldMatch) MatchJoin(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, dispatcher runtime.MatchDispatcher, tick int64, state interface{}, presences []runtime.Presence) interface{} {
	defer prof("MatchJoin")()
	ms := state.(*matchState)
	w := getWorld(ms.WorldID); if w == nil { return state }
	half := float64(w.worldSize() / 2)
	for _, p := range presences {
		sid := p.GetSessionId()
		uid := p.GetUserId()

		// 同一UUIDの遅延 leave メッセージをキャンセル（ブラウザリフレッシュ時の再接続）
		if _, pending := ms.PendingLeave[uid]; pending {
			logf("MatchJoin cancelled pending leave for uid=%s\n", shortSID(uid))
			delete(ms.PendingLeave, uid)
		}

		// 前回セッションIDが指定されていれば、そのセッションをキック（ゴーストアバター防止）
		if prevSid, ok := ms.PrevSIDs[sid]; ok && prevSid != "" {
			if oldP, exists := ms.Presences[prevSid]; exists {
				logger.Info("MatchKick prevSid: old=%s new=%s", shortSID(prevSid), shortSID(sid))
				ghostKickedSessions.Store(prevSid, true)
				dispatcher.MatchKick([]runtime.Presence{oldP})

				// MatchLoop が MatchJoin より先に実行されるため、キック対象の
				// AOI_ENTER が既にフラッシュ済みの場合がある。
				// 明示的に AOI_LEAVE を全員に送信して打ち消す。
				leaveData, _ := json.Marshal(map[string]interface{}{"sessionId": prevSid})
				leaveTargets := make([]runtime.Presence, 0, len(ms.Presences))
				for otherSID2, otherP2 := range ms.Presences {
					if otherSID2 != prevSid && otherSID2 != sid {
						leaveTargets = append(leaveTargets, otherP2)
					}
				}
				if len(leaveTargets) > 0 {
					dispatcher.BroadcastMessage(opAOILeave, leaveData, leaveTargets, nil, true)
				}

				// ステートから即座に除去
				delete(ms.Presences, prevSid)
				delete(ms.Positions, prevSid)
				if oldAOI, ok := ms.AOIs[prevSid]; ok { ms.removeChunkViewer(prevSid, oldAOI) }
				delete(ms.AOIs, prevSid)
				delete(ms.PendingInit, prevSid)
				delete(ms.PendingAOIEnter, prevSid)
				delete(ms.PrevSIDs, prevSid)
				for recipSID, entries := range ms.PendingAOIEnter {
					filtered := entries[:0]
					for _, e := range entries {
						if e["sessionId"] != prevSid {
							filtered = append(filtered, e)
						}
					}
					if len(filtered) > 0 {
						ms.PendingAOIEnter[recipSID] = filtered
					} else {
						delete(ms.PendingAOIEnter, recipSID)
					}
				}
				worldPlayersMu.Lock()
				delete(worldPlayersCache, prevSid)
				worldPlayersMu.Unlock()
				worldMatchMu.Lock()
				kickMid := worldMatchIDs[ms.WorldID]
				worldMatchMu.Unlock()
				gplRemove(prevSid, kickMid)
			}
			delete(ms.PrevSIDs, sid)
		}

		ms.AOIs[sid] = &playerAOI{-1, -1, -1, -1}
		ms.Presences[sid] = p
		delete(ms.Joining, sid)

		// 認証フラグを算出（クライアントへアイコン表示するため）
		af := computeAuthFlags(ctx, nk, uid)

		loginTime := sessionLoginTime(sid, time.Now())

		// PendingInit があれば初期位置を即座に登録（joinMatch 1回で完結）
		if init, ok := ms.PendingInit[sid]; ok {
			cx := int((init.X + half) / chunkSize)
			cz := int((init.Z + half) / chunkSize)
			if cx < 0 { cx = 0 }
			if cz < 0 { cz = 0 }
			if cx >= w.ChunkCountX { cx = w.ChunkCountX - 1 }
			if cz >= w.ChunkCountZ { cz = w.ChunkCountZ - 1 }
			init.CX = cx
			init.CZ = cz
			init.LoginTime = loginTime
			init.HasGoogle = af.HasGoogle
			init.IsAdmin = af.IsAdmin
			ms.Positions[sid] = init
			delete(ms.PendingInit, sid)
			logger.Info("MatchJoin with init pos: uid=%s sid=%s x=%.1f z=%.1f", uid, shortSID(sid), init.X, init.Z)

			// displayNameCache 更新
			if init.DisplayName != "" {
				displayNameCache.Store(uid, init.DisplayName)
			}
			// usernameCache も合わせて更新（オセロ対戦履歴の @username 表示用）
			if uname := p.GetUsername(); uname != "" {
				usernameCache.Store(uid, uname)
			}
			// グローバルキャッシュ更新
			if init.TextureUrl != "" {
				worldPlayersMu.Lock()
				if worldPlayersCache == nil { worldPlayersCache = make(map[string]*worldPlayerEntry) }
				worldPlayersCache[sid] = &worldPlayerEntry{SessionID: sid, X: init.X, Z: init.Z, RY: init.RY, TextureUrl: init.TextureUrl, DisplayName: init.DisplayName}
				worldPlayersMu.Unlock()
			}
			// グローバルプレイヤーリスト登録
			worldMatchMu.Lock()
			mid := worldMatchIDs[ms.WorldID]
			worldMatchMu.Unlock()
			gplAdd(sid, &globalPlayerEntry{
				SessionID: sid, UserID: uid, Username: p.GetUsername(),
				DisplayName: init.DisplayName, LoginTime: loginTime,
				NameColor: init.NameColor, WorldID: ms.WorldID, MatchID: mid,
			})
		} else {
			ms.Positions[sid] = &playerPos{CX: -1, CZ: -1, X: 0, Z: 0, RY: 0, TextureUrl: "", LoginTime: loginTime, HasGoogle: af.HasGoogle, IsAdmin: af.IsAdmin}
			// グローバルプレイヤーリスト登録（initPos 未受信なので最小限）
			worldMatchMu.Lock()
			mid := worldMatchIDs[ms.WorldID]
			worldMatchMu.Unlock()
			gplAdd(sid, &globalPlayerEntry{
				SessionID: sid, UserID: uid, Username: p.GetUsername(),
				LoginTime: loginTime, WorldID: ms.WorldID, MatchID: mid,
			})
		}

		// システムメッセージ: ログイン or 入室通知を全員に送信
		uname := p.GetUsername()
		joinType := "join"
		if ms.WorldMoveJoin[sid] {
			joinType = "world_enter"
			delete(ms.WorldMoveJoin, sid)
		}
		// 同一UUIDのセッション数をカウント
		uidCount := 0
		for _, pr := range ms.Presences { if pr.GetUserId() == uid { uidCount++ } }
		nc := ""
		dn2 := ""
		hg2, ad2 := false, false
		if pos, ok := ms.Positions[sid]; ok {
			nc = pos.NameColor
			dn2 = pos.DisplayName
			hg2 = pos.HasGoogle
			ad2 = pos.IsAdmin
		}
		sysFields := map[string]interface{}{
			"type":      joinType,
			"username":  uname,
			"userId":    uid,
			"sessionId": sid,
			"uidCount":  uidCount,
			"nameColor": nc,
			"ts":        time.Now().UnixMilli(),
		}
		if dn2 != "" { sysFields["displayName"] = dn2 }
		if hg2 { sysFields["hg"] = true }
		if ad2 { sysFields["ad"] = true }
		sysMsg, _ := json.Marshal(sysFields)
		dispatcher.BroadcastMessage(opSystemMsg, sysMsg, nil, p, true)

		// ワールド人数カウンター更新
		if v, ok := worldPlayerCounts.Load(ms.WorldID); ok {
			worldPlayerCounts.Store(ms.WorldID, v.(int)+1)
		} else {
			worldPlayerCounts.Store(ms.WorldID, 1)
		}
	}
	return ms
}

func (m *worldMatch) MatchLeave(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, dispatcher runtime.MatchDispatcher, tick int64, state interface{}, presences []runtime.Presence) interface{} {
	defer prof("MatchLeave")()
	ms := state.(*matchState)
	w := getWorld(ms.WorldID); if w == nil { return state }
	half := float64(w.worldSize() / 2)
	for _, p := range presences {
		sid := p.GetSessionId()
		npcLeave(ms, sid)
		delete(ms.VitalsSent, sid)
		ms.forgetBars(sid)
		delete(ms.Joining, sid)
		// 退出プレイヤーの位置を取得し、そのチャンクをAOIに含む他プレイヤーへAOI_LEAVEを通知
		if pos, ok := ms.Positions[sid]; ok {
			cx, cz := pos.CX, pos.CZ
			if cx < 0 {
				// initPos未受信の場合はX/Z座標からチャンクを算出
				cx = int((pos.X + half) / chunkSize)
				cz = int((pos.Z + half) / chunkSize)
			}
			leaveData, _ := json.Marshal(map[string]interface{}{"sessionId": sid})
			for otherSID, otherAOI := range ms.AOIs {
				if otherSID == sid {
					continue
				}
				if otherAOI.containsChunk(cx, cz) {
					if otherP, ok := ms.Presences[otherSID]; ok {
						toUID := otherP.GetUserId()
						logf("snd AOI_LEAVE uid=%s%s sid=%s about=%s\n", toUID, dn(toUID), shortSID(otherSID), shortSID(sid))
						dispatcher.BroadcastMessage(opAOILeave, leaveData, []runtime.Presence{otherP}, nil, true)
					}
				}
			}
		}
		// ゴーストキックされたセッションはシステムメッセージを抑制
		if _, ghosted := ghostKickedSessions.LoadAndDelete(sid); ghosted {
			logf("MatchLeave ghost-kicked sid=%s (suppressed)\n", shortSID(sid))
			if a, ok := ms.AOIs[sid]; ok { ms.removeChunkViewer(sid, a) }
			delete(ms.AOIs, sid)
			delete(ms.Presences, sid)
			delete(ms.Positions, sid)
			delete(ms.Rates, sid)
			if v, ok := worldPlayerCounts.Load(ms.WorldID); ok {
				n := v.(int) - 1; if n < 0 { n = 0 }
				worldPlayerCounts.Store(ms.WorldID, n)
			}
			worldMatchMu.Lock()
			ghostMid := worldMatchIDs[ms.WorldID]
			worldMatchMu.Unlock()
			gplRemove(sid, ghostMid)
			continue
		}
		// システムメッセージ: ログアウト or ワールド移動通知を全員に送信
		uname := p.GetUsername()
		uid := p.GetUserId()
		leaveType := "leave"
		if _, moving := worldMovingUsers.LoadAndDelete(uid); moving {
			leaveType = "world_move"
		}
		logf("MatchLeave uid=%s uname=%s leaveType=%s\n", shortSID(uid), uname, leaveType)
		// 同一UUIDのセッション数をカウント（自分を含む、削除前）
		uidCount := 0
		for _, pr := range ms.Presences { if pr.GetUserId() == uid { uidCount++ } }
		nc := ""
		dn3 := ""
		hg3, ad3 := false, false
		if pos, ok := ms.Positions[sid]; ok {
			nc = pos.NameColor
			dn3 = pos.DisplayName
			hg3 = pos.HasGoogle
			ad3 = pos.IsAdmin
		}
		sysFields := map[string]interface{}{
			"type":      leaveType,
			"username":  uname,
			"userId":    uid,
			"sessionId": sid,
			"uidCount":  uidCount,
			"nameColor": nc,
			"ts":        time.Now().UnixMilli(),
		}
		if dn3 != "" { sysFields["displayName"] = dn3 }
		if hg3 { sysFields["hg"] = true }
		if ad3 { sysFields["ad"] = true }
		sysMsg, _ := json.Marshal(sysFields)
		// 残っている全プレゼンスのスナップショット（退出者自身は除外）
		targets := make([]runtime.Presence, 0, len(ms.Presences))
		for otherSID, otherP := range ms.Presences {
			if otherSID != sid { targets = append(targets, otherP) }
		}
		if leaveType == "world_move" {
			// ワールド移動は即送信
			if len(targets) > 0 {
				dispatcher.BroadcastMessage(opSystemMsg, sysMsg, targets, nil, true)
			}
		} else if len(targets) > 0 {
			// 通常 leave は遅延送信（同一UUIDの再接続でキャンセル可能）
			ms.PendingLeave[uid] = &pendingLeaveMsg{tick: tick, sysMsg: sysMsg, targets: targets}
		}

		if a, ok := ms.AOIs[sid]; ok { ms.removeChunkViewer(sid, a) }
		delete(ms.AOIs, sid)
		delete(ms.Presences, sid)
		delete(ms.Positions, sid)
		delete(ms.Rates, sid)
		delete(ms.PendingInit, sid)
		delete(ms.PrevSIDs, sid)
		delete(ms.PlayerListSubs, sid)
		delete(ms.PlayerListVerSub, sid)
		delete(ms.PlayerListCountSub, sid)
		delete(ms.OthelloSubs, sid)
		// ワールド人数カウンター更新
		if v, ok := worldPlayerCounts.Load(ms.WorldID); ok {
			n := v.(int) - 1; if n < 0 { n = 0 }
			worldPlayerCounts.Store(ms.WorldID, n)
		}
		// PendingAOIEnter からも除去（退出セッション宛の通知 + 退出セッションに関する通知）
		delete(ms.PendingAOIEnter, sid)
		for recipSID, entries := range ms.PendingAOIEnter {
			filtered := entries[:0]
			for _, e := range entries {
				if e["sessionId"] != sid {
					filtered = append(filtered, e)
				}
			}
			if len(filtered) > 0 {
				ms.PendingAOIEnter[recipSID] = filtered
			} else {
				delete(ms.PendingAOIEnter, recipSID)
			}
		}
		worldPlayersMu.Lock()
		delete(worldPlayersCache, sid)
		worldPlayersMu.Unlock()
		worldMatchMu.Lock()
		leaveMid := worldMatchIDs[ms.WorldID]
		worldMatchMu.Unlock()
		gplRemove(sid, leaveMid)
	}
	// 最後のプレイヤーが退出したらダーティチャンクを即座に保存
	if len(ms.Presences) == 0 {
		flushDirtyChunks(ctx, nk, logger)
		flushDirtyGround(ctx, nk)
	}
	return ms
}

// collectAOITargets は送信者のチャンク位置(cx,cz)がAOI内にある他プレイヤーを収集する
// ChunkViewers 空間インデックスを使用: O(N)全走査 → O(viewers) に高速化
func (ms *matchState) collectAOITargets(senderSID string, cx, cz int) []runtime.Presence {
	defer prof("collectAOITargets")()
	viewers := ms.ChunkViewers[[2]int{cx, cz}]
	targets := make([]runtime.Presence, 0, len(viewers))
	for viewerSID := range viewers {
		if viewerSID == senderSID {
			continue // 送信者自身はスキップ（reliable=true で自動受信）
		}
		if p, ok := ms.Presences[viewerSID]; ok {
			targets = append(targets, p)
		}
	}
	return targets
}

// collectAOITargetsNearFar は AOI ターゲットをチャンク距離で near/far に分割する。
// near: nearThresholdChunks 以内（毎tick送信）, far: それ以外（間引き送信）
func (ms *matchState) collectAOITargetsNearFar(senderSID string, cx, cz int) (near, far []runtime.Presence) {
	defer prof("collectAOITargetsNearFar")()
	viewers := ms.ChunkViewers[[2]int{cx, cz}]
	near = make([]runtime.Presence, 0, len(viewers))
	far = make([]runtime.Presence, 0, len(viewers)/2)
	for viewerSID := range viewers {
		if viewerSID == senderSID {
			continue
		}
		p, ok := ms.Presences[viewerSID]
		if !ok {
			continue
		}
		vPos, ok := ms.Positions[viewerSID]
		if !ok {
			near = append(near, p) // 位置不明は安全側（near）
			continue
		}
		dx := vPos.CX - cx; if dx < 0 { dx = -dx }
		dz := vPos.CZ - cz; if dz < 0 { dz = -dz }
		dist := dx; if dz > dist { dist = dz } // チェビシェフ距離
		if dist <= nearThresholdChunks {
			near = append(near, p)
		} else {
			far = append(far, p)
		}
	}
	return
}

// broadcastSafe は JSON 配列メッセージが maxBytes を超える場合、自動的にチャンク分割して送信する。
// クライアント側の変更は不要 — 同じ opcode の小さいメッセージが複数届くだけ。
func broadcastSafe(d runtime.MatchDispatcher, op int64, data []byte, targets []runtime.Presence, sender runtime.Presence, maxBytes int) error {
	if len(data) <= maxBytes {
		return d.BroadcastMessage(op, data, targets, sender, true)
	}
	// JSON 配列として分割を試みる
	var arr []json.RawMessage
	if err := json.Unmarshal(data, &arr); err != nil {
		// 配列でない場合はそのまま送信
		return d.BroadcastMessage(op, data, targets, sender, true)
	}
	if len(arr) == 0 {
		return d.BroadcastMessage(op, data, targets, sender, true)
	}
	// 配列をサイズに収まるチャンクに分割
	batchSize := max(1, len(arr)*maxBytes/len(data))
	for i := 0; i < len(arr); i += batchSize {
		end := min(i+batchSize, len(arr))
		chunk, _ := json.Marshal(arr[i:end])
		if err := d.BroadcastMessage(op, chunk, targets, sender, true); err != nil {
			return err
		}
	}
	return nil
}

func (m *worldMatch) MatchLoop(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, dispatcher runtime.MatchDispatcher, tick int64, state interface{}, messages []runtime.MatchData) interface{} {
	defer prof("MatchLoop")()
	ms := state.(*matchState)
	// 遅延 leave メッセージの送信（30tick = 3秒後）
	for uid, pl := range ms.PendingLeave {
		if tick-pl.tick >= 30 {
			dispatcher.BroadcastMessage(opSystemMsg, pl.sysMsg, pl.targets, nil, true)
			delete(ms.PendingLeave, uid)
		}
	}
	// レートリミッター: 1秒ごとにドロップ統計ログ出力＋カウンタリセット（10Hz × 10tick = 1秒）
	if tick%10 == 0 {
		for sid, r := range ms.Rates {
			if r.chatDrop > 0 || r.blockDrop > 0 || r.moveDrop > 0 {
				r.totalChatDrop += r.chatDrop
				r.totalBlockDrop += r.blockDrop
				r.totalMoveDrop += r.moveDrop
				logf("RATE_DROP sid=%s chat=%d block=%d move=%d (total chat=%d block=%d move=%d)\n",
					shortSID(sid), r.chatDrop, r.blockDrop, r.moveDrop,
					r.totalChatDrop, r.totalBlockDrop, r.totalMoveDrop)
			}
			r.chatCount = 0; r.blockCount = 0; r.moveCount = 0
			r.chatDrop = 0; r.blockDrop = 0; r.moveDrop = 0
		}
	}
	for _, msg := range ms.messagesFromJoined(messages, time.Now()) {
		sid := msg.GetSessionId()
		op := msg.GetOpCode()

		if op == opAOIUpdate {
			// AOI更新: {"minCX":0,"minCZ":0,"maxCX":15,"maxCZ":15}
			var aoi struct {
				MinCX int `json:"minCX"`
				MinCZ int `json:"minCZ"`
				MaxCX int `json:"maxCX"`
				MaxCZ int `json:"maxCZ"`
			}
			if err := json.Unmarshal(msg.GetData(), &aoi); err != nil {
				continue
			}
			// マッチのワールドに基づいてクランプ
			pw := getWorld(ms.WorldID); if pw == nil { return state }
			if aoi.MinCX < 0 { aoi.MinCX = 0 }
			if aoi.MinCZ < 0 { aoi.MinCZ = 0 }
			if aoi.MaxCX >= pw.ChunkCountX { aoi.MaxCX = pw.ChunkCountX - 1 }
			if aoi.MaxCZ >= pw.ChunkCountZ { aoi.MaxCZ = pw.ChunkCountZ - 1 }
			// min > max は不正
			if aoi.MinCX > aoi.MaxCX || aoi.MinCZ > aoi.MaxCZ {
				logf("WARN invalid AOI sid=%s min(%d,%d) > max(%d,%d)\n", shortSID(sid), aoi.MinCX, aoi.MinCZ, aoi.MaxCX, aoi.MaxCZ)
				continue
			}

			oldAOI := ms.AOIs[sid]
			newAOI := &playerAOI{aoi.MinCX, aoi.MinCZ, aoi.MaxCX, aoi.MaxCZ}
			// ChunkViewers 更新: 旧AOI除去 → 新AOI登録
			if oldAOI != nil { ms.removeChunkViewer(sid, oldAOI) }
			ms.addChunkViewer(sid, newAOI)
			ms.AOIs[sid] = newAOI

			// AOI変更時: 新しいAOI内に入ったプレイヤーの情報を通知
			senderPresence, hasSender := ms.Presences[sid]
			if !hasSender {
				continue
			}
			aoiUID := ""
			if p, ok := ms.Presences[sid]; ok { aoiUID = p.GetUserId() }
			logf("rcv AOI_UPDATE uid=%s%s sid=%s (%d,%d)-(%d,%d)\n", aoiUID, dn(aoiUID), shortSID(sid), aoi.MinCX, aoi.MinCZ, aoi.MaxCX, aoi.MaxCZ)
			logf("rcv DBG AOI_UPDATE sid=%s newAOI=(%d,%d)-(%d,%d) checking %d other players\n", shortSID(sid), aoi.MinCX, aoi.MinCZ, aoi.MaxCX, aoi.MaxCZ, len(ms.Positions)-1)
			half := float64(pw.worldSize()) / 2
			// AOI_ENTER はバルク送信（N-1件→1件に削減）
			enterBulk := make([]map[string]interface{}, 0, len(ms.Positions))
			toUID := senderPresence.GetUserId()
			for otherSID, otherPos := range ms.Positions {
				if otherSID == sid {
					continue
				}
				// CX<0はopInitPos未受信（センチネル）→ X/Z座標から正確なchunkを算出
				effectiveCX, effectiveCZ := otherPos.CX, otherPos.CZ
				if effectiveCX < 0 {
					effectiveCX = int((otherPos.X + half) / chunkSize)
					effectiveCZ = int((otherPos.Z + half) / chunkSize)
				}
				wasVisible := oldAOI != nil && oldAOI.containsChunk(effectiveCX, effectiveCZ)
				nowVisible := newAOI.containsChunk(effectiveCX, effectiveCZ)
				logf("rcv DBG AOI_UPDATE sid=%s other=%s CX=%d CZ=%d effCX=%d effCZ=%d nowVisible=%v wasVisible=%v\n", shortSID(sid), shortSID(otherSID), otherPos.CX, otherPos.CZ, effectiveCX, effectiveCZ, nowVisible, wasVisible)
				if nowVisible && !wasVisible {
					// このプレイヤーが新しく見えるようになった → バルクリストに追加
					logf("snd AOI_ENTER uid=%s%s sid=%s about=%s\n", toUID, dn(toUID), shortSID(sid), shortSID(otherSID))
					enterBulk = append(enterBulk, map[string]interface{}{
						"sessionId": otherSID,
						"x":         otherPos.X,
						"z":         otherPos.Z,
						"ry":        otherPos.RY,
					})
				} else if wasVisible && !nowVisible {
					// このプレイヤーがAOI外に出た → OP_AOI_LEAVE を送信
					logf("snd AOI_LEAVE uid=%s%s sid=%s about=%s\n", toUID, dn(toUID), shortSID(sid), shortSID(otherSID))
					leaveData, _ := json.Marshal(map[string]interface{}{
						"sessionId": otherSID,
					})
					dispatcher.BroadcastMessage(opAOILeave, leaveData, []runtime.Presence{senderPresence}, nil, true)
				}
			}
			// AOI_ENTER をバッファに積む（aoiEnterFlushTicks 後にバルクフラッシュ）
			for _, entry := range enterBulk {
				ms.PendingAOIEnter[sid] = append(ms.PendingAOIEnter[sid], entry)
			}
			continue
		}

		if op == opInitPos {
			// 初期位置: {"x":..., "z":..., "ry":..., "lt":..., "dn":..., "tx":..., "cc":..., "cr":...}
			var pos struct {
				X           float64 `json:"x"`
				Z           float64 `json:"z"`
				RY          float64 `json:"ry"`
				TextureUrl  string  `json:"tx"`
				DisplayName string  `json:"dn"`
				LoginTime   string  `json:"lt"` // 申告は使わず、下でサーバーの値に置き換える
				CharCol     int     `json:"cc"`
				CharRow     int     `json:"cr"`
				NameColor   string  `json:"nc"`
				Gold        *int64  `json:"gold,omitempty"` // 申告は使わず、下でサーバーの値に置き換える
			}
			var initData []byte // 他プレイヤーへ送る内容。受け取ったままではなく、値を整えたもの
			if err := json.Unmarshal(msg.GetData(), &pos); err == nil {
				pos.DisplayName = sanitizeText(truncateRunes(pos.DisplayName, maxDisplayNameLen))
				pos.TextureUrl = sanitizeTextureUrl(pos.TextureUrl[:min(len(pos.TextureUrl), maxTextureUrlLen)])
				pos.LoginTime = sessionLoginTime(sid, time.Now())
				pos.NameColor = sanitizeColor(pos.NameColor)
				initUID := ""
				if p, ok := ms.Presences[sid]; ok { initUID = p.GetUserId() }
				logf("rcv initPos uid=%s%s sid=%s x=%.1f z=%.1f\n", initUID, dn(initUID), shortSID(sid), pos.X, pos.Z)
				// マッチのワールドに基づいてチャンク計算
				ipw := getWorld(ms.WorldID); if ipw == nil { continue }
				half := float64(ipw.worldSize()) / 2
				// 座標範囲クランプ
				if pos.X < -half { pos.X = -half }
				if pos.X > half-1 { pos.X = half-1 }
				if pos.Z < -half { pos.Z = -half }
				if pos.Z > half-1 { pos.Z = half-1 }
				pos.Gold = cachedGold(initUID)
				initData, _ = json.Marshal(pos)
				cx := int((pos.X + half) / chunkSize)
				cz := int((pos.Z + half) / chunkSize)
				if cx < 0 { cx = 0 }
				if cz < 0 { cz = 0 }
				if cx >= ipw.ChunkCountX { cx = ipw.ChunkCountX - 1 }
				if cz >= ipw.ChunkCountZ { cz = ipw.ChunkCountZ - 1 }
				oldCX, oldCZ := -1, -1
				if p, ok := ms.Positions[sid]; ok {
					oldCX, oldCZ = p.CX, p.CZ
					p.CX = cx; p.CZ = cz; p.X = pos.X; p.Z = pos.Z; p.RY = pos.RY
					if pos.TextureUrl != "" { p.TextureUrl = pos.TextureUrl }
					p.CharCol = pos.CharCol; p.CharRow = pos.CharRow
					if pos.DisplayName != "" { p.DisplayName = pos.DisplayName }
					p.LoginTime = pos.LoginTime
					if pos.NameColor != "" { p.NameColor = pos.NameColor }
				} else {
					var af2 authFlags
					if pres, ok := ms.Presences[sid]; ok {
						af2 = computeAuthFlags(ctx, nk, pres.GetUserId())
					}
					ms.Positions[sid] = &playerPos{CX: cx, CZ: cz, X: pos.X, Z: pos.Z, RY: pos.RY, TextureUrl: pos.TextureUrl, CharCol: pos.CharCol, CharRow: pos.CharRow, DisplayName: pos.DisplayName, LoginTime: pos.LoginTime, NameColor: pos.NameColor, HasGoogle: af2.HasGoogle, IsAdmin: af2.IsAdmin}
				}
				// グローバルプレイヤーリスト更新
				gplUpdate(sid, pos.DisplayName, pos.LoginTime, pos.NameColor)
				logf("rcv DBG INIT_POS sid=%s oldCX=%d newCX=%d oldCZ=%d newCZ=%d\n", shortSID(sid), oldCX, cx, oldCZ, cz)
				// チャンクが変わった場合、他プレイヤーのAOIへの入退場を通知（opMoveTargetと同様）
				logf("rcv DBG INIT_POS sid=%s cx=%d cz=%d oldCX=%d oldCZ=%d chunkChanged=%v\n", shortSID(sid), cx, cz, oldCX, oldCZ, cx != oldCX || cz != oldCZ)
				if cx != oldCX || cz != oldCZ {
					// AOI_ENTER: 自分の参加を他プレイヤーへ通知（presencesをまとめてBroadcastMessage1回）
					enterTargets := make([]runtime.Presence, 0, len(ms.AOIs))
					for otherSID, otherAOI := range ms.AOIs {
						if otherSID == sid { continue }
						wasVisible := oldCX >= 0 && otherAOI.containsChunk(oldCX, oldCZ)
						nowVisible := otherAOI.containsChunk(cx, cz)
						logf("rcv DBG INIT_POS sid=%s other=%s AOI=(%d,%d)-(%d,%d) nowVisible=%v\n", shortSID(sid), shortSID(otherSID), otherAOI.MinCX, otherAOI.MinCZ, otherAOI.MaxCX, otherAOI.MaxCZ, nowVisible)
						if nowVisible && !wasVisible {
							if otherP, ok := ms.Presences[otherSID]; ok {
								toUID := otherP.GetUserId()
								logf("snd AOI_ENTER uid=%s%s sid=%s about=%s\n", toUID, dn(toUID), shortSID(otherSID), shortSID(sid))
								enterTargets = append(enterTargets, otherP)
							}
						}
					}
					if len(enterTargets) > 0 {
						myPos := ms.Positions[sid]
						entry := map[string]interface{}{
							"sessionId": sid,
							"x":         myPos.X,
							"z":         myPos.Z,
							"ry":        myPos.RY,
						}
						// AOI_ENTER をバッファに積む（aoiEnterFlushTicks 後にバルクフラッシュ）
						for _, otherP := range enterTargets {
							recipSID := otherP.GetSessionId()
							ms.PendingAOIEnter[recipSID] = append(ms.PendingAOIEnter[recipSID], entry)
						}
					}
				}
			}
			// RPC用グローバルキャッシュを更新
			if p, ok := ms.Positions[sid]; ok && p.TextureUrl != "" {
				worldPlayersMu.Lock()
				if worldPlayersCache == nil { worldPlayersCache = make(map[string]*worldPlayerEntry) }
				worldPlayersCache[sid] = &worldPlayerEntry{SessionID: sid, X: p.X, Z: p.Z, RY: p.RY, TextureUrl: p.TextureUrl, DisplayName: p.DisplayName}
				worldPlayersMu.Unlock()
			}
			// 送信者のチャンク位置がAOI内のプレイヤーにだけ送信。
			// 1 回しか届かない通知なので間引かない。前の移動が残っていれば、この位置を上書きしないよう捨てる
			delete(ms.PendingFarMoves, sid)
			if p, ok := ms.Positions[sid]; ok && initData != nil {
				if targets := ms.collectAOITargets(sid, p.CX, p.CZ); len(targets) > 0 {
					dispatcher.BroadcastMessage(op, initData, targets, msg, true)
				}
			}
			continue
		}

		if op == opMagic {
			castMagic(ms, dispatcher, sid, msg.GetData(), time.Now())
			continue
		}

		if op == opMoveTarget {
			// レート制限
			rate := ms.Rates[sid]
			if rate == nil { rate = &sessionRate{}; ms.Rates[sid] = rate }
			rate.moveCount++
			if rate.moveCount > rateLimitMove { rate.moveDrop++; continue }
			// 移動目標: {"x":..., "z":..., "cam":...}。cam はカメラの向きで、初期の向きなら省かれる
			var pos struct {
				X   float64 `json:"x"`
				Z   float64 `json:"z"`
				Cam float64 `json:"cam"`
			}
			if err := json.Unmarshal(msg.GetData(), &pos); err == nil {
				moveUID := ""
				if p, ok := ms.Presences[sid]; ok { moveUID = p.GetUserId() }
				logf("rcv moveTarget uid=%s%s sid=%s x=%.1f z=%.1f\n", moveUID, dn(moveUID), shortSID(sid), pos.X, pos.Z)
				mpw := getWorld(ms.WorldID); if mpw == nil { continue }
				half := float64(mpw.worldSize()) / 2
				// 座標範囲クランプ
				if pos.X < -half { pos.X = -half }
				if pos.X > half-1 { pos.X = half-1 }
				if pos.Z < -half { pos.Z = -half }
				if pos.Z > half-1 { pos.Z = half-1 }
				oldCX, oldCZ := -1, -1
				if p, ok := ms.Positions[sid]; ok {
					oldCX, oldCZ = p.CX, p.CZ
				}
				cx := int((pos.X + half) / chunkSize)
				cz := int((pos.Z + half) / chunkSize)
				if cx < 0 { cx = 0 }
				if cz < 0 { cz = 0 }
				if cx >= mpw.ChunkCountX { cx = mpw.ChunkCountX - 1 }
				if cz >= mpw.ChunkCountZ { cz = mpw.ChunkCountZ - 1 }
				if p, ok := ms.Positions[sid]; ok {
					p.CX = cx; p.CZ = cz; p.X = pos.X; p.Z = pos.Z; p.CamTurn = pos.Cam
				} else {
					ms.Positions[sid] = &playerPos{CX: cx, CZ: cz, X: pos.X, Z: pos.Z, CamTurn: pos.Cam}
				}
				// チャンクが変わった場合、新しいチャンクのAOIに入っている他プレイヤーに通知
				// Enter/Leave対象を先に収集し、Marshal 1回 + BroadcastMessage 1回にバッチ化
				if cx != oldCX || cz != oldCZ {
					aoiCap := len(ms.AOIs)
					enterTargets := make([]runtime.Presence, 0, aoiCap)
					leaveTargets := make([]runtime.Presence, 0, aoiCap)
					for otherSID, otherAOI := range ms.AOIs {
						if otherSID == sid {
							continue
						}
						wasVisible := oldCX >= 0 && otherAOI.containsChunk(oldCX, oldCZ)
						nowVisible := otherAOI.containsChunk(cx, cz)
						if nowVisible && !wasVisible {
							if otherP, ok := ms.Presences[otherSID]; ok {
								enterTargets = append(enterTargets, otherP)
							}
						} else if wasVisible && !nowVisible {
							if otherP, ok := ms.Presences[otherSID]; ok {
								leaveTargets = append(leaveTargets, otherP)
							}
						}
					}
					if len(enterTargets) > 0 {
						myPos := ms.Positions[sid]
						entry := map[string]interface{}{
							"sessionId": sid,
							"x":         myPos.X,
							"z":         myPos.Z,
							"ry":        myPos.RY,
						}
						// PendingAOIEnter バッファに積む（tick末にバルクフラッシュ）
						for _, otherP := range enterTargets {
							recipSID := otherP.GetSessionId()
							ms.PendingAOIEnter[recipSID] = append(ms.PendingAOIEnter[recipSID], entry)
						}
					}
					if len(leaveTargets) > 0 {
						leaveData, _ := json.Marshal(map[string]interface{}{
							"sessionId": sid,
						})
						dispatcher.BroadcastMessage(opAOILeave, leaveData, leaveTargets, nil, true)
					}
				}
			}
			// AOIフィルタ + 距離ベース間引き: near=毎tick(10Hz), far=最後の位置だけを3tickごと(3.3Hz)
			if p, ok := ms.Positions[sid]; ok {
				near, far := ms.collectAOITargetsNearFar(sid, p.CX, p.CZ)
				data := msg.GetData()
				if len(near) > 0 {
					logf("snd moveTarget sid=%s near=%d\n", shortSID(sid), len(near))
					dispatcher.BroadcastMessage(op, data, near, msg, true)
				}
				ms.holdFarMove(sid, data, far)
			}
			continue
		}

		if op == opAvatarChange {
			// アバター変更: {"textureUrl":..., "cc":..., "cr":...}
			var av struct {
				TextureUrl string `json:"textureUrl"`
				CharCol    int    `json:"cc"`
				CharRow    int    `json:"cr"`
			}
			if err := json.Unmarshal(msg.GetData(), &av); err == nil {
				av.TextureUrl = sanitizeTextureUrl(av.TextureUrl[:min(len(av.TextureUrl), maxTextureUrlLen)])
				avatarUID := ""
				if p, ok := ms.Presences[sid]; ok { avatarUID = p.GetUserId() }
				logf("rcv avatarChange uid=%s%s sid=%s\n", avatarUID, dn(avatarUID), shortSID(sid))
				if p, ok := ms.Positions[sid]; ok {
					p.TextureUrl = av.TextureUrl
					p.CharCol = av.CharCol
					p.CharRow = av.CharRow
				}
			}
			// 保存済みの位置でAOIフィルタ
			if p, ok := ms.Positions[sid]; ok {
				targets := ms.collectAOITargets(sid, p.CX, p.CZ)
				if len(targets) > 0 {
					logf("snd avatarChange sid=%s targets=%d\n", shortSID(sid), len(targets))
					dispatcher.BroadcastMessage(op, msg.GetData(), targets, msg, true)
				}
			}
			continue
		}

		if op == opJump {
			// ジャンプ演出: ペイロードは {} 固定。送信者を除く AOI 内プレイヤーへブロードキャスト
			if p, ok := ms.Positions[sid]; ok {
				targets := ms.collectAOITargets(sid, p.CX, p.CZ)
				if len(targets) > 0 {
					dispatcher.BroadcastMessage(op, msg.GetData(), targets, msg, true)
				}
			}
			continue
		}

		if op == opBlockUpdate {
			// レート制限
			rate := ms.Rates[sid]
			if rate == nil { rate = &sessionRate{}; ms.Rates[sid] = rate }
			rate.blockCount++
			if rate.blockCount > rateLimitBlock { rate.blockDrop++; continue }
			// ブロック設置/削除: {"gx":...,"gz":...,"blockId":...,"r":...,"g":...,"b":...,"a":...}
			var req blockReq
			if err := json.Unmarshal(msg.GetData(), &req); err != nil {
				continue
			}
			logf("rcv setBlock(match) sid=%s gx=%d gz=%d blockId=%d\n", shortSID(sid), req.GX, req.GZ, req.BlockID)
			bw := getWorld(ms.WorldID); if bw == nil { continue }
			if req.GX < 0 || req.GX >= bw.worldSize() || req.GZ < 0 || req.GZ >= bw.worldSize() {
				continue
			}
			// BlockID の有効性チェック（0=削除 は許可）
			if int(req.BlockID) > maxBlockID {
				logf("WARN invalid blockId sid=%s blockId=%d\n", shortSID(sid), req.BlockID)
				continue
			}
			a := req.A
			if a == 0 { a = 255 }
			cx := req.GX / chunkSize
			cz := req.GZ / chunkSize
			lx := req.GX % chunkSize
			lz := req.GZ % chunkSize
			ch := bw.getChunk(cx, cz)
			ch.mu.Lock()
			ch.cells[lx][lz] = blockData{BlockID: req.BlockID, R: req.R, G: req.G, B: req.B, A: a}
			ch.calcHash()
			ch.mu.Unlock()
			markChunkDirty(ms.WorldID, cx, cz)
			// AOI内のプレイヤーにブロードキャスト
			targets := make([]runtime.Presence, 0, len(ms.ChunkViewers[[2]int{cx, cz}]))
			for aoiSid, aoi := range ms.AOIs {
				if aoi.containsChunk(cx, cz) {
					if p, ok := ms.Presences[aoiSid]; ok {
						targets = append(targets, p)
					}
				}
			}
			if len(targets) > 0 {
				logf("snd blockUpdate sid=%s chunk=(%d,%d) targets=%d\n", shortSID(sid), cx, cz, len(targets))
				dispatcher.BroadcastMessage(opBlockUpdate, msg.GetData(), targets, nil, false)
			}
			continue
		}

		if op == opPlayersAOIReq {
			// 全プレイヤーAOI情報要求 → 応答を送信者に返す
			type aoiEntry struct {
				SessionID string  `json:"sessionId"`
				Username  string  `json:"username"`
				MinCX     int     `json:"minCX"`
				MinCZ     int     `json:"minCZ"`
				MaxCX     int     `json:"maxCX"`
				MaxCZ     int     `json:"maxCZ"`
				X         float64 `json:"x"`
				Z         float64 `json:"z"`
			}
			var entries []aoiEntry
			for aoiSid, aoi := range ms.AOIs {
				p, ok := ms.Presences[aoiSid]
				if !ok { continue }
				var x, z float64
				if pos, ok := ms.Positions[aoiSid]; ok { x = pos.X; z = pos.Z }
				entries = append(entries, aoiEntry{
					SessionID: shortSID(aoiSid), Username: p.GetUsername(),
					MinCX: aoi.MinCX, MinCZ: aoi.MinCZ, MaxCX: aoi.MaxCX, MaxCZ: aoi.MaxCZ,
					X: x, Z: z,
				})
			}
			respData, _ := json.Marshal(map[string]interface{}{"players": entries})
			if senderP, ok := ms.Presences[sid]; ok {
				dispatcher.BroadcastMessage(opPlayersAOIResp, respData, []runtime.Presence{senderP}, nil, true)
			}
			continue
		}

		if op == opProfileRequest {
			// プロフィール要求: {"sessionIds":["sid1","sid2",...]}
			var req struct {
				SessionIds []string `json:"sessionIds"`
			}
			if err := json.Unmarshal(msg.GetData(), &req); err == nil {
				if len(req.SessionIds) > maxArraySize {
					req.SessionIds = req.SessionIds[:maxArraySize]
				}
				type profileEntry struct {
					SessionId   string `json:"sessionId"`
					DisplayName string `json:"displayName"`
					TextureUrl  string `json:"textureUrl"`
					CharCol     int    `json:"cc"`
					CharRow     int    `json:"cr"`
					LoginTime   string `json:"loginTime"`
					NameColor   string `json:"nameColor,omitempty"`
					HasGoogle   bool   `json:"hg,omitempty"`
					IsAdmin     bool   `json:"ad,omitempty"`
					Gold        *int64 `json:"gold,omitempty"` // 分からないときは送らない
				}
				profiles := make([]profileEntry, 0, len(req.SessionIds))
				for _, reqSid := range req.SessionIds {
					pos, ok := ms.Positions[reqSid]
					if !ok {
						continue
					}
					var gold *int64
					if p, ok := ms.Presences[reqSid]; ok {
						gold = cachedGold(p.GetUserId())
					}
					profiles = append(profiles, profileEntry{
						SessionId:   reqSid,
						DisplayName: pos.DisplayName,
						TextureUrl:  pos.TextureUrl,
						CharCol:     pos.CharCol,
						CharRow:     pos.CharRow,
						LoginTime:   pos.LoginTime,
						NameColor:   pos.NameColor,
						HasGoogle:   pos.HasGoogle,
						IsAdmin:     pos.IsAdmin,
						Gold:        gold,
					})
				}
				respData, _ := json.Marshal(map[string]interface{}{"profiles": profiles})
				logf("snd profileResponse sid=%s count=%d\n", shortSID(sid), len(profiles))
				if senderP, ok := ms.Presences[sid]; ok {
					dispatcher.BroadcastMessage(opProfileResponse, respData, []runtime.Presence{senderP}, nil, true)
				}
			}
			continue
		}

		if op == opDisplayName {
			// 表示名変更: {"displayName":..., "nc":...}
			var dn struct {
				DisplayName string `json:"displayName"`
				NameColor   string `json:"nc"`
			}
			if err := json.Unmarshal(msg.GetData(), &dn); err == nil {
				dn.DisplayName = sanitizeText(truncateRunes(dn.DisplayName, maxDisplayNameLen))
				dn.NameColor = sanitizeColor(dn.NameColor)
				// 表示名はユーザリスト全体に影響するため全員に送る（AOIフィルタなし）。
				// 受け取ったままではなく、長さと文字を整えたものを送る
				if out, err := json.Marshal(dn); err == nil {
					dispatcher.BroadcastMessage(op, out, nil, msg, true)
				}
				if p, ok := ms.Positions[sid]; ok {
					p.DisplayName = dn.DisplayName
					if dn.NameColor != "" { p.NameColor = dn.NameColor }
					// グローバルプレイヤーリスト更新
					gplUpdate(sid, p.DisplayName, p.LoginTime, p.NameColor)
				}
				// DB 永続化（users.display_name）。別デバイス・別セッションでも引き継ぐため。
				// デバウンス付き非同期保存でマッチループをブロックしない。
				if dn.DisplayName != "" {
					if pres, ok := ms.Presences[sid]; ok {
						if uid := pres.GetUserId(); uid != "" {
							saveDisplayNameAsync(logger, nk, uid, dn.DisplayName)
							// displayNameCache も即時更新（同一プロセス内の表示整合のため）
							displayNameCache.Store(uid, dn.DisplayName)
						}
					}
				}
			}
			continue
		}

		if op == opChat {
			// レート制限
			rate := ms.Rates[sid]
			if rate == nil { rate = &sessionRate{}; ms.Rates[sid] = rate }
			rate.chatCount++
			if rate.chatCount > rateLimitChat { rate.chatDrop++; continue }
			// チャットメッセージ: 全員にブロードキャスト（AOIフィルタなし）
			// クライアントは {"text":"..."} を送信。本文以外の項目は受け取らない (chat_message.go)
			raw := msg.GetData()
			text, err := parseChatText(raw)
			if err != nil {
				logger.Warn("opChat json.Unmarshal error: %v, raw=%s", err, string(raw))
				continue
			}
			p, ok := ms.Presences[sid]
			if !ok { continue }
			now := time.Now()
			cleaned := cleanChatText(text, maxChatLen)
			chatMsg := newPlayerChatMessage(cleaned, p.GetUsername(), p.GetUserId(), sid, ms.Positions[sid], now)
			enriched, err := json.Marshal(chatMsg)
			if err != nil {
				logger.Warn("opChat json.Marshal error: %v", err)
				continue
			}
			logger.Info("opChat broadcast sid=%s len=%d text=%v", sid, len(enriched), chatMsg.Text)
			if err := dispatcher.BroadcastMessage(opChat, enriched, nil, nil, true); err != nil {
				logger.Warn("opChat BroadcastMessage error: %v", err)
			}
			chatHistoryGet(ms.WorldID).append(enriched)
			npcOnChat(nk, dispatcher, ms, sid, cleaned, now)
			continue
		}

		if op == opNpcNotice {
			npcNotice(ms, sid, msg.GetData())
			continue
		}

		if op == opPlayerListSub {
			var sub struct {
				Subscribe bool   `json:"subscribe"`
				Mode      string `json:"mode"` // "count" or "full"（省略時は後方互換で "full"）
			}
			if err := json.Unmarshal(msg.GetData(), &sub); err == nil {
				if sub.Subscribe {
					mode := sub.Mode
					if mode == "" { mode = "full" }
					ms.PlayerListSubs[sid] = mode
					// 即座に現在のデータを送信
					if p, ok := ms.Presences[sid]; ok {
						if mode == "full" {
							data, _ := gplSnapshot()
							dispatcher.BroadcastMessage(opPlayerListData, data, []runtime.Presence{p}, nil, true)
						} else {
							data, _ := json.Marshal(map[string]interface{}{"count": len(ms.Presences)})
							dispatcher.BroadcastMessage(opPlayerListData, data, []runtime.Presence{p}, nil, true)
						}
					}
				} else {
					delete(ms.PlayerListSubs, sid)
					delete(ms.PlayerListVerSub, sid)
					delete(ms.PlayerListCountSub, sid)
				}
			}
			continue
		}

		if op == opOthelloSub {
			var sub struct {
				Subscribe bool `json:"subscribe"`
			}
			if err := json.Unmarshal(msg.GetData(), &sub); err == nil {
				if sub.Subscribe {
					ms.OthelloSubs[sid] = true
					// 即座に現在のゲーム一覧と対戦履歴を送信（初回購読時は必ず履歴も含める）
					if p, ok := ms.Presences[sid]; ok {
						listData := othelloListPayload(ctx, nk, ms.WorldID, true)
						dispatcher.BroadcastMessage(opOthelloUpdate, listData, []runtime.Presence{p}, nil, true)
						logf("snd OthelloUpdate(list+history) uid=%s%s sid=%s\n", shortSID(p.GetUserId()), dn(p.GetUserId()), shortSID(sid))
					}
				} else {
					delete(ms.OthelloSubs, sid)
				}
			}
			continue
		}

		// クライアントが送ってよいものは上ですべて処理した。残りはサーバー専用の opcode (S→C) か未知のもので、
		// 中継するとシステムメッセージや NPC の位置を偽装できるので捨てる
		logf("WARN drop opcode=%d sid=%s\n", op, shortSID(sid))
	}

	ms.flushFarMoves(dispatcher, tick)

	// AOI_ENTER バッファ: 距離順ソート + ドリップ送信（最大 aoiEnterMaxPerTick 件/tick/受信者）
	if len(ms.PendingAOIEnter) > 0 {
		for recipSID, entries := range ms.PendingAOIEnter {
			p, ok := ms.Presences[recipSID]
			if !ok || len(entries) == 0 {
				delete(ms.PendingAOIEnter, recipSID)
				continue
			}
			// 受信者の位置からの距離順にソート（近い人を優先表示）
			if recipPos, ok := ms.Positions[recipSID]; ok {
				slices.SortFunc(entries, func(a, b map[string]interface{}) int {
					ax, _ := a["x"].(float64)
					az, _ := a["z"].(float64)
					bx, _ := b["x"].(float64)
					bz, _ := b["z"].(float64)
					da := math.Max(math.Abs(ax-recipPos.X), math.Abs(az-recipPos.Z))
					db := math.Max(math.Abs(bx-recipPos.X), math.Abs(bz-recipPos.Z))
					if da < db { return -1 }
					if da > db { return 1 }
					return 0
				})
			}
			// 先頭 N 件を送信、残りは次 tick へ繰り越し
			n := min(aoiEnterMaxPerTick, len(entries))
			send := entries[:n]
			data, _ := json.Marshal(send)
			broadcastSafe(dispatcher, opAOIEnter, data, []runtime.Presence{p}, nil, safeMessageSize)
			if n < len(entries) {
				ms.PendingAOIEnter[recipSID] = entries[n:]
			} else {
				delete(ms.PendingAOIEnter, recipSID)
			}
		}
	}

	// プレイヤーリスト購読者へスロット分散プッシュ配信
	// 10tick(1秒)サイクルで全購読者に行き渡る。各tickは slot = tick%10 の購読者のみ処理。
	if len(ms.PlayerListSubs) > 0 {
		slot := int(tick % 10)
		curCount := len(ms.Presences)
		curVer := atomic.LoadUint64(&gplVer)
		for sid, mode := range ms.PlayerListSubs {
			// FNV-1a ハッシュでスロット 0〜9 を割り当て
			h := fnv.New32a()
			h.Write([]byte(sid))
			if int(h.Sum32()%10) != slot {
				continue
			}
			p, ok := ms.Presences[sid]
			if !ok {
				continue
			}
			if mode == "full" {
				// full モード: gplVer が変わった時のみ送信（per-subscriber 追跡）
				if ms.PlayerListVerSub[sid] != curVer {
					data, ver := gplSnapshot()
					ms.PlayerListVerSub[sid] = ver
					broadcastSafe(dispatcher, opPlayerListData, data, []runtime.Presence{p}, nil, safeMessageSize)
				}
			} else {
				// count モード: 部屋人数が変わった時のみ送信（per-subscriber 追跡）
				if ms.PlayerListCountSub[sid] != curCount {
					ms.PlayerListCountSub[sid] = curCount
					cdata, _ := json.Marshal(map[string]interface{}{"count": curCount})
					dispatcher.BroadcastMessage(opPlayerListData, cdata, []runtime.Presence{p}, nil, true)
				}
			}
		}
	}

	npcTick(ms, dispatcher, tick, time.Now())
	zombieTick(nk, ms, dispatcher, tick, time.Now())
	vitalsTick(ms, dispatcher, tick, time.Now())

	// 今の人数を知らせる（1秒ごと）。記録と保存は ccu_recorder.go
	if tick%ccuSampleTicks == 0 {
		reportRoomCcu(ms.WorldID, len(ms.Presences), time.Now())
	}

	// ダーティチャンクをDBにバッチ保存（60秒ごと）
	if tick%600 == 0 {
		flushDirtyChunks(ctx, nk, logger)
		flushDirtyGround(ctx, nk)
	}

	return ms
}

func (m *worldMatch) MatchTerminate(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, dispatcher runtime.MatchDispatcher, tick int64, state interface{}, graceSeconds int) interface{} {
	defer prof("MatchTerminate")()
	ms := state.(*matchState)
	logger.Info("MatchTerminate called: worldId=%d graceSeconds=%d tick=%d", ms.WorldID, graceSeconds, tick)
	// シャットダウン時: 当ワールドの未クリーン・オセロ盤面を直接クリア
	// （60秒遅延 goroutine が完走できないケースの保険。MatchSignal は match loop 停止中で使えないため直接 chunk を書き換える）
	othelloCleanedCount := 0
	othelloGames.Range(func(_, v interface{}) bool {
		g := v.(*OthelloGame)
		if g.WorldID != ms.WorldID {
			return true
		}
		othelloClearBlocksDirect(g.BoardGX, g.BoardGZ, g.WorldID)
		othelloCleanedCount++
		return true
	})
	if othelloCleanedCount > 0 {
		logger.Info("MatchTerminate: cleaned %d othello board(s) for worldId=%d", othelloCleanedCount, ms.WorldID)
	}
	// シャットダウン時: ダーティチャンクを保存
	flushDirtyChunks(ctx, nk, logger)
	flushDirtyGround(ctx, nk)
	// グローバルプレイヤーリストからこのマッチの全プレイヤーを除去
	worldMatchMu.Lock()
	termMid := worldMatchIDs[ms.WorldID]
	worldMatchMu.Unlock()
	for sid := range ms.Presences {
		gplRemove(sid, termMid)
	}
	// キャッシュをクリア（次の getWorldMatch で新マッチが作成される）
	worldMatchMu.Lock()
	delete(worldMatchIDs, ms.WorldID)
	delete(worldMatchCachedAt, ms.WorldID)
	worldMatchMu.Unlock()
	return state
}

func (m *worldMatch) MatchSignal(_ context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, dispatcher runtime.MatchDispatcher, _ int64, state interface{}, data string) (interface{}, string) {
	ms := state.(*matchState)

	// オセロ更新シグナルの処理
	var sig struct {
		Type    string          `json:"type"`
		Payload json.RawMessage `json:"payload"`
	}
	if err := json.Unmarshal([]byte(data), &sig); err == nil {
		switch sig.Type {
		case "npcChat":
			// AI の NPC の返事（npc_ai.go の goroutine から届く）
			var npc npcChatPayload
			if err := json.Unmarshal(sig.Payload, &npc); err != nil {
				logf("npcChat json.Unmarshal error: %v\n", err)
				break
			}
			npcDeliver(ms, dispatcher, npc.NpcID, npc.UID, npc.Text, time.Now())
		case "treasureNear":
			return state, treasureNearAnswer(ms, sig.Payload)
		case "treasureTaken":
			if err := dispatcher.BroadcastMessage(opTreasureTaken, sig.Payload, nil, nil, true); err != nil {
				logf("treasure: 部屋に配信できません: %v\n", err)
			}
		case "goldLost":
			sendJSON(dispatcher, opGoldLost, sig.Payload, nil)
		case "groundPatch":
			// 地面の変わったタイル（ground_edit.go の setGroundTiles から届く）
			if err := dispatcher.BroadcastMessage(opGroundPatch, sig.Payload, nil, nil, true); err != nil {
				logf("ground: 部屋に配信できません: %v\n", err)
			}
		case groundPlanSignal:
			// 地面に敷く案（ground_plan.go の goroutine から届く）
			groundPlanDeliver(ms, dispatcher, sig.Payload)
		case "othelloUpdate":
			// オセロ購読者のみに配信
			var targets []runtime.Presence
			for sid := range ms.OthelloSubs {
				if p, ok := ms.Presences[sid]; ok {
					targets = append(targets, p)
				}
			}
			if len(targets) > 0 {
				dispatcher.BroadcastMessage(opOthelloUpdate, sig.Payload, targets, nil, true)
				logf("snd OthelloUpdate targets=%d\n", len(targets))
			}
		case "othelloList":
			// ゲーム一覧を全オセロ購読者に配信
			var listTargets []runtime.Presence
			for sid := range ms.OthelloSubs {
				if p, ok := ms.Presences[sid]; ok {
					listTargets = append(listTargets, p)
				}
			}
			if len(listTargets) > 0 {
				dispatcher.BroadcastMessage(opOthelloUpdate, sig.Payload, listTargets, nil, true)
				logf("snd OthelloUpdate(list) targets=%d\n", len(listTargets))
			}
		case "othelloBlocks":
			// ブロック更新を AOI 内プレイヤーにブロードキャスト + チャンク保存
			var blocks []struct {
				GX      int   `json:"gx"`
				GZ      int   `json:"gz"`
				BlockID int   `json:"blockId"`
				R       uint8 `json:"r"`
				G       uint8 `json:"g"`
				B       uint8 `json:"b"`
				A       uint8 `json:"a"`
			}
			if json.Unmarshal(sig.Payload, &blocks) == nil {
				bw := getWorld(ms.WorldID)
				if bw == nil {
					break
				}
				// チャンクごとにターゲットを集約してブロードキャスト
				chunkTargets := map[[2]int][]runtime.Presence{}
				for _, blk := range blocks {
					cx := blk.GX / chunkSize
					cz := blk.GZ / chunkSize
					lx := blk.GX % chunkSize
					lz := blk.GZ % chunkSize
					ch := bw.getChunk(cx, cz)
					ch.mu.Lock()
					ch.cells[lx][lz] = blockData{BlockID: uint16(blk.BlockID), R: blk.R, G: blk.G, B: blk.B, A: blk.A}
					ch.calcHash()
					ch.mu.Unlock()
					markChunkDirty(ms.WorldID, cx, cz)

					key := [2]int{cx, cz}
					if _, ok := chunkTargets[key]; !ok {
						var targets []runtime.Presence
						for aoiSid, aoi := range ms.AOIs {
							if aoi.containsChunk(cx, cz) {
								if p, ok2 := ms.Presences[aoiSid]; ok2 {
									targets = append(targets, p)
								}
							}
						}
						chunkTargets[key] = targets
					}

					// 個別ブロック更新をブロードキャスト
					blkJSON, _ := json.Marshal(blk)
					if targets := chunkTargets[key]; len(targets) > 0 {
						dispatcher.BroadcastMessage(opBlockUpdate, blkJSON, targets, nil, false)
					}
				}
			}
		}
	}

	return state, data
}

// rpcPing はクライアントのラウンドトリップ時間計測用 RPC
func rpcPing(_ context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, _ string) (string, error) {
	defer prof("rpcPing")()
	return "{}", nil
}

// rpcGetRecentChat は指定ワールドの最新チャット履歴（最大 chatHistoryMax 件）を返す
// payload: {"worldId": N}
func rpcGetRecentChat(_ context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetRecentChat")()
	var req struct {
		WorldID int `json:"worldId"`
	}
	if payload != "" {
		_ = json.Unmarshal([]byte(payload), &req)
	}
	msgs := chatHistoryGet(req.WorldID).snapshot()
	// 各要素は JSON バイト列なので json.RawMessage として組み立てる
	raws := make([]json.RawMessage, len(msgs))
	for i, m := range msgs {
		raws[i] = m
	}
	out, _ := json.Marshal(map[string]interface{}{"messages": raws})
	return string(out), nil
}

// rpcGetPlayerCount は現在の同接数を返す RPC
// payload: {"range":"5m"} で履歴も返す。range省略時は count のみ。
func rpcGetPlayerCount(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetPlayerCount")()
	var req struct {
		Range string `json:"range"`
	}
	if payload != "" {
		json.Unmarshal([]byte(payload), &req)
	}

	// 1秒キャッシュから最新の同接数を取得
	count := getLatestCcu()
	out := map[string]interface{}{"count": count}
	if req.Range != "" {
		hr := getCcuHistoryRange(req.Range)
		out["history"] = hr.Values
		if hr.Timestamps != nil {
			out["timestamps"] = hr.Timestamps
		}
	}

	b, _ := json.Marshal(out)
	return string(b), nil
}


// rpcListOnlinePlayers は全マッチの全プレイヤー一覧を返す RPC
func rpcListOnlinePlayers(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcListOnlinePlayers")()
	data, _ := gplSnapshot()
	return string(data), nil
}

type blockReq struct {
	GX      int    `json:"gx"`
	GZ      int    `json:"gz"`
	BlockID uint16 `json:"blockId"`
	R       uint8  `json:"r"`
	G       uint8  `json:"g"`
	B       uint8  `json:"b"`
	A       uint8  `json:"a"`
}

// dumpGroundTableCSV は地面テーブルを /nakama/data/log/groundTable.csv に書き出す
func dumpGroundTableCSV(logger runtime.Logger) {
	const path = "/nakama/data/log/groundTable.csv"
	if err := os.MkdirAll("/nakama/data/log", 0755); err != nil {
		logger.Warn("dumpGroundTableCSV MkdirAll: %v", err)
		return
	}
	// チャンクごとにロックしてスナップショットを取る（ヒープ確保）
	w := defaultWorld
	ws := w.worldSize()
	snapshot := make([][]uint16, ws)
	for i := range snapshot { snapshot[i] = make([]uint16, ws) }
	for cx := 0; cx < w.ChunkCountX; cx++ {
		for cz := 0; cz < w.ChunkCountZ; cz++ {
			ch := w.getChunk(cx, cz)
			ch.mu.RLock()
			for lx := 0; lx < chunkSize; lx++ {
				for lz := 0; lz < chunkSize; lz++ {
					snapshot[cx*chunkSize+lx][cz*chunkSize+lz] = ch.cells[lx][lz].BlockID
				}
			}
			ch.mu.RUnlock()
		}
	}
	var sb strings.Builder
	for gz := 0; gz < ws; gz++ {
		cols := make([]string, ws)
		for gx := 0; gx < ws; gx++ {
			cols[gx] = fmt.Sprintf("%d", snapshot[gx][gz])
		}
		sb.WriteString(strings.Join(cols, ","))
		sb.WriteByte('\n')
	}
	if err := os.WriteFile(path, []byte(sb.String()), 0644); err != nil {
		logger.Warn("dumpGroundTableCSV WriteFile: %v", err)
	}
}

// rpcGetGroundChunk は指定チャンクの地面テーブルを返す
// payload: {"cx":0,"cz":0}
func rpcGetGroundChunk(ctx context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetGroundChunk")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	sid, _ := ctx.Value(runtime.RUNTIME_CTX_SESSION_ID).(string)
	var req struct {
		WorldID int `json:"worldId"`
		CX      int `json:"cx"`
		CZ      int `json:"cz"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", err
	}
	logf("rcv getGroundChunk uid=%s%s sid=%s cx=%d cz=%d worldId=%d\n", shortSID(uid), dn(uid), shortSID(sid), req.CX, req.CZ, req.WorldID)
	w := getWorld(req.WorldID)
	if w == nil { w = defaultWorld }
	if !w.inBounds(req.CX, req.CZ) {
		return "", fmt.Errorf("getGroundChunk: out of bounds cx=%d cz=%d", req.CX, req.CZ)
	}
	ch := w.getChunk(req.CX, req.CZ)
	ch.mu.RLock()
	flat := ch.toFlat()
	ch.mu.RUnlock()
	b, err := json.Marshal(map[string]interface{}{
		"cx":    req.CX,
		"cz":    req.CZ,
		"table": flatToInts(flat),
	})
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// rpcGetGroundTable は廃止（ワールドが1024x1024になり全チャンク一括返却は非現実的）
func rpcGetGroundTable(_ context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, _ string) (string, error) {
	defer prof("rpcGetGroundTable")()
	// deprecated: use syncChunks
	return `{"error":"deprecated: use syncChunks with AOI range"}`, nil
}

// rpcSyncChunks はクライアントのハッシュと比較し、差分チャンクだけ返す
// payload: {"minCX":0,"minCZ":0,"maxCX":15,"maxCZ":15,"hashes":{"0_0":"12345",...}}
// AOI範囲内のチャンクのみ比較し、差分を返す
func rpcSyncChunks(ctx context.Context, _ runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcSyncChunks")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	sid, _ := ctx.Value(runtime.RUNTIME_CTX_SESSION_ID).(string)
	var req struct {
		WorldID int               `json:"worldId"`
		MinCX   int               `json:"minCX"`
		MinCZ   int               `json:"minCZ"`
		MaxCX   int               `json:"maxCX"`
		MaxCZ   int               `json:"maxCZ"`
		Hashes  map[string]string `json:"hashes"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", err
	}
	w := getWorld(req.WorldID)
	if w == nil { w = defaultWorld }
	// クランプ
	if req.MinCX < 0 { req.MinCX = 0 }
	if req.MinCZ < 0 { req.MinCZ = 0 }
	if req.MaxCX >= w.ChunkCountX { req.MaxCX = w.ChunkCountX - 1 }
	if req.MaxCZ >= w.ChunkCountZ { req.MaxCZ = w.ChunkCountZ - 1 }
	// クランプ後に min > max なら範囲外（空結果を返す）
	if req.MinCX > req.MaxCX || req.MinCZ > req.MaxCZ {
		return `{"chunks":[]}`, nil
	}
	if req.Hashes == nil { req.Hashes = make(map[string]string) }

	type chunkResp struct {
		CX    int    `json:"cx"`
		CZ    int    `json:"cz"`
		Hash  string `json:"hash"`
		Table []int  `json:"table"`
	}
	diff := []chunkResp{} // nil だと差分なしのとき JSON が null になる
	total := 0

	for cx := req.MinCX; cx <= req.MaxCX; cx++ {
		for cz := req.MinCZ; cz <= req.MaxCZ; cz++ {
			total++
			key := fmt.Sprintf("%d_%d", cx, cz)
			ch := w.getChunk(cx, cz)
			ch.mu.RLock()
			serverHashStr := fmt.Sprintf("%d", ch.hash)
			ch.mu.RUnlock()
			if clientHash, ok := req.Hashes[key]; ok && clientHash == serverHashStr {
				continue
			}
			ch.mu.RLock()
			flat := ch.toFlat()
			h := fmt.Sprintf("%d", ch.hash)
			ch.mu.RUnlock()
			diff = append(diff, chunkResp{
				CX:    cx,
				CZ:    cz,
				Hash:  h,
				Table: flatToInts(flat),
			})
		}
	}
	logf("rcv syncChunks uid=%s%s sid=%s sent=%d/%d (range %d,%d-%d,%d)\n", shortSID(uid), dn(uid), shortSID(sid), len(diff), total, req.MinCX, req.MinCZ, req.MaxCX, req.MaxCZ)
	b, err := json.Marshal(map[string]interface{}{"chunks": diff})
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func rpcUpdateDisplayName(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	uid, ok := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if !ok || uid == "" {
		return "", runtime.NewError("not authenticated", 16)
	}
	var req struct {
		DisplayName string `json:"displayName"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	dn := strings.TrimSpace(req.DisplayName)
	if utf8.RuneCountInString(dn) > maxDisplayNameLen {
		return "", runtime.NewError("display name too long", 3)
	}
	for _, r := range dn {
		if unicode.IsControl(r) {
			return "", runtime.NewError("display name must not contain control characters", 3)
		}
	}
	dn = html.EscapeString(dn)
	if dn == "" {
		// AccountUpdateId は空文字を「変更なし」と見なすため、直接DBでクリア
		if _, err := db.ExecContext(ctx, "UPDATE users SET display_name = '' WHERE id = $1", uid); err != nil {
			return "", runtime.NewError("failed to clear display name: "+err.Error(), 13)
		}
	} else {
		if err := nk.AccountUpdateId(ctx, uid, "", nil, dn, "", "", "", ""); err != nil {
			return "", err
		}
	}
	return `{"ok":true}`, nil
}

func rpcGetDisplayNames(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	var req struct {
		UserIds []string `json:"userIds"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	if len(req.UserIds) == 0 {
		return `{"users":[]}`, nil
	}
	if len(req.UserIds) > maxArraySize {
		req.UserIds = req.UserIds[:maxArraySize]
	}
	users, err := nk.UsersGetId(ctx, req.UserIds, nil)
	if err != nil {
		return "", err
	}
	type userResult struct {
		ID          string `json:"id"`
		DisplayName string `json:"displayName"`
		HasGoogle   bool   `json:"hg,omitempty"`
		IsAdmin     bool   `json:"ad,omitempty"`
	}
	results := make([]userResult, 0, len(users))
	for _, u := range users {
		af := computeAuthFlags(ctx, nk, u.Id)
		results = append(results, userResult{ID: u.Id, DisplayName: u.DisplayName, HasGoogle: af.HasGoogle, IsAdmin: af.IsAdmin})
	}
	b, err := json.Marshal(map[string]interface{}{"users": results})
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// rpcDeleteUsers はテスト用: 指定ユーザーIDを一括削除する（ENABLE_TEST_RPC=true 時のみ登録）
func rpcDeleteUsers(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	var req struct {
		UserIds []string `json:"userIds"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	deleted := 0
	for _, uid := range req.UserIds {
		if err := nk.AccountDeleteId(ctx, uid, false); err != nil {
			logger.Warn("deleteUser %s: %v", uid, err)
			continue
		}
		deleted++
	}
	b, _ := json.Marshal(map[string]int{"deleted": deleted})
	return string(b), nil
}

// ─── ブックマーク（ユーザーごとの位置保存） ───

const bookmarkCollection = "bookmarks"
const bookmarkKey = "list"

// rpcGetBookmarks はユーザーの保存済みブックマークを返す
func rpcGetBookmarks(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if uid == "" {
		return "", runtime.NewError("authentication required", 16)
	}
	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: bookmarkCollection,
		Key:        bookmarkKey,
		UserID:     uid,
	}})
	if err != nil {
		return "", err
	}
	if len(objs) == 0 {
		return `{"items":[]}`, nil
	}
	return objs[0].Value, nil
}

// rpcSaveBookmarks はユーザーのブックマークを保存する
func rpcSaveBookmarks(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if uid == "" {
		return "", runtime.NewError("authentication required", 16)
	}
	// バリデーション: items 配列を持つ JSON か確認
	var req struct {
		Items []struct {
			Name    string  `json:"name"`
			X       float64 `json:"x"`
			Z       float64 `json:"z"`
			Ry      float64 `json:"ry"`
			WorldID int     `json:"worldId"`
		} `json:"items"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	if len(req.Items) > 50 {
		return "", runtime.NewError("too many bookmarks (max 50)", 3)
	}
	for i, item := range req.Items {
		name := strings.TrimSpace(item.Name)
		if name == "" || utf8.RuneCountInString(name) > 20 {
			return "", runtime.NewError("bookmark name must be 1-20 characters", 3)
		}
		for _, r := range name {
			if unicode.IsControl(r) {
				return "", runtime.NewError("bookmark name must not contain control characters", 3)
			}
		}
		req.Items[i].Name = html.EscapeString(name)
	}
	sanitized, _ := json.Marshal(req)
	if _, err := nk.StorageWrite(ctx, []*runtime.StorageWrite{{
		Collection:      bookmarkCollection,
		Key:             bookmarkKey,
		UserID:          uid,
		Value:           string(sanitized),
		PermissionRead:  1, // 本人のみ読み取り
		PermissionWrite: 1, // 本人のみ書き込み
	}}); err != nil {
		return "", err
	}
	return `{}`, nil
}

// rpcGetInitialAvatarIndex はユーザーに割り当てる初期アバターのインデックスを返す。
// 既に割り当て済みならそれを返し、未割り当てなら累計ログインカウンターを 1 つ進めて割り当てる。
// クライアントは 36.Avatar の選択肢を fetch し、index % 選択数 の位置を初期値に使う。
func rpcGetInitialAvatarIndex(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if uid == "" {
		return "", runtime.NewError("authentication required", 16)
	}
	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: userMetaCollection,
		Key:        initialAvatarIdxKey,
		UserID:     uid,
	}})
	if err != nil {
		return "", err
	}
	if len(objs) > 0 {
		return objs[0].Value, nil
	}
	idx := atomic.AddInt64(&loginCounter, 1) - 1
	result := fmt.Sprintf(`{"index":%d}`, idx)
	if _, err := nk.StorageWrite(ctx, []*runtime.StorageWrite{{
		Collection:      userMetaCollection,
		Key:             initialAvatarIdxKey,
		UserID:          uid,
		Value:           result,
		PermissionRead:  1,
		PermissionWrite: 0,
	}}); err != nil {
		logger.Warn("save initial_avatar_idx: %v", err)
	}
	go persistLoginCounter(context.Background(), nk)
	return result, nil
}

// ─── 部屋管理 RPC ───

// rpcGetWorldList はワールド一覧を返す
func rpcGetWorldList(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	worldsMu.RLock()
	type entry struct {
		ID          int    `json:"id"`
		Name        string `json:"name"`
		ChunkCountX int    `json:"chunkCountX"`
		ChunkCountZ int    `json:"chunkCountZ"`
		OwnerUID    string `json:"ownerUid"`
		OwnerName   string `json:"ownerName"`
		PlayerCount int    `json:"playerCount"`
	}
	list := make([]entry, 0, len(worlds))
	for _, w := range worlds {
		list = append(list, entry{
			ID: w.ID, Name: w.Name,
			ChunkCountX: w.ChunkCountX, ChunkCountZ: w.ChunkCountZ,
			OwnerUID: w.OwnerUID,
		})
	}
	worldsMu.RUnlock()
	// オーナー表示名を取得（キャッシュ優先、なければ UsersGetId）
	needLookup := make([]string, 0)
	for _, e := range list {
		if e.OwnerUID != "" {
			if _, ok := displayNameCache.Load(e.OwnerUID); !ok {
				needLookup = append(needLookup, e.OwnerUID)
			}
		}
	}
	if len(needLookup) > 0 {
		if users, err := nk.UsersGetId(ctx, needLookup, nil); err == nil {
			for _, u := range users {
				name := u.DisplayName
				if name == "" {
					name = u.Username
				}
				displayNameCache.Store(u.Id, name)
			}
		}
	}
	for i := range list {
		if list[i].OwnerUID != "" {
			if v, ok := displayNameCache.Load(list[i].OwnerUID); ok {
				list[i].OwnerName = v.(string)
			}
		}
	}
	// グローバルカウンターから接続人数を取得
	for i := range list {
		if v, ok := worldPlayerCounts.Load(list[i].ID); ok {
			list[i].PlayerCount = v.(int)
		}
	}
	// 呼び出し元ユーザーの管理者判定（サーバ権威）
	callerUID, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	callerIsAdmin := isAdmin(ctx, nk, callerUID)

	b, _ := json.Marshal(map[string]interface{}{"worlds": list, "isAdmin": callerIsAdmin})
	return string(b), nil
}

// rpcCreateRoom はワールドを動的に作成する
func rpcCreateRoom(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if uid == "" {
		return "", runtime.NewError("authentication required", 16)
	}
	var req struct {
		Name        string `json:"name"`
		ChunkCountX int    `json:"chunkCountX"`
		ChunkCountZ int    `json:"chunkCountZ"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	// バリデーション
	name := strings.TrimSpace(req.Name)
	if name == "" || utf8.RuneCountInString(name) > maxDisplayNameLen {
		return "", runtime.NewError(fmt.Sprintf("name must be 1-%d characters", maxDisplayNameLen), 3)
	}
	name = html.EscapeString(name)
	// 大きさ・部屋の数・作る回数の上限は、一般・認証済み・管理者で違う (room_limit.go)
	limits := roomLimitsFor(ctx, nk, uid)
	req.ChunkCountX = max(req.ChunkCountX, roomSizeMin)
	req.ChunkCountZ = max(req.ChunkCountZ, roomSizeMin)
	if req.ChunkCountX > limits.size || req.ChunkCountZ > limits.size {
		// 黙って小さくすると、頼んだ大きさと違う部屋ができる。断って、画面に理由を出させる
		return "", runtime.NewError(fmt.Sprintf("room size limit: %d", limits.size), 3)
	}
	w, err := addRoom(uid, name, req.ChunkCountX, req.ChunkCountZ, limits)
	if err != nil {
		if strings.HasPrefix(err.Error(), "room limit:") {
			// サーバー全体の上限。ほかの人も作れなくなっているので、運用者が気づけるようにする
			logger.Warn("createRoom 全体の上限で断りました owner=%s: %v", uid, err)
		} else {
			logger.Info("createRoom 断りました owner=%s: %v", uid, err)
		}
		return "", err
	}

	if err := saveWorldsMeta(ctx, nk); err != nil {
		logger.Warn("createRoom saveWorldsMeta: %v", err)
	}
	logger.Info("createRoom id=%d name=%s size=%dx%d owner=%s", w.ID, name, req.ChunkCountX, req.ChunkCountZ, uid)
	b, _ := json.Marshal(map[string]interface{}{"worldId": w.ID})
	return string(b), nil
}

// rpcDeleteRoom はワールドを削除する
func rpcDeleteRoom(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if uid == "" {
		return "", runtime.NewError("authentication required", 16)
	}
	var req struct {
		WorldID int `json:"worldId"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	if req.WorldID == defaultWorldID {
		return "", runtime.NewError("cannot delete default world", 3)
	}
	w := getWorld(req.WorldID)
	if w == nil {
		return "", runtime.NewError("world not found", 5)
	}
	// 権限チェック: 管理者 or 作成者のみ削除可
	if !isAdmin(ctx, nk, uid) && w.OwnerUID != uid {
		return "", runtime.NewError("permission denied", 7)
	}
	// プレイヤーがいる部屋は削除不可
	if v, ok := worldPlayerCounts.Load(req.WorldID); ok && v.(int) > 0 {
		return "", runtime.NewError("cannot delete room with players", 9)
	}

	// ワールドを削除
	worldsMu.Lock()
	delete(worlds, req.WorldID)
	worldsMu.Unlock()

	// チャンクデータを Storage から削除
	deletes := make([]*runtime.StorageDelete, 0)
	for cx := 0; cx < w.ChunkCountX; cx++ {
		for cz := 0; cz < w.ChunkCountZ; cz++ {
			deletes = append(deletes, &runtime.StorageDelete{
				Collection: groundCollection,
				Key:        chunkStorageKey(req.WorldID, cx, cz),
				UserID:     systemUserID,
			})
		}
	}
	// 利用者が敷いた地面も消す（この後は保存しないよう、先に止める）。
	// 途中の保存が書き終わるのを待ってから消す（消した後に書き戻されないように）
	groundFlushMu.Lock()
	w.ground.drop()
	deletes = append(deletes, groundRegionDeletes(w)...)
	if len(deletes) > 0 {
		if err := nk.StorageDelete(ctx, deletes); err != nil {
			logger.Warn("deleteRoom StorageDelete chunks: %v", err)
		}
	}
	groundFlushMu.Unlock()

	if err := saveWorldsMeta(ctx, nk); err != nil {
		logger.Warn("deleteRoom saveWorldsMeta: %v", err)
	}
	logger.Info("deleteRoom id=%d name=%s by=%s", req.WorldID, w.Name, uid)
	b, _ := json.Marshal(map[string]interface{}{"deleted": true})
	return string(b), nil
}

// ─────────────────────────────────────────
// Google OAuth2 アカウントリンク
// ─────────────────────────────────────────
//
// クライアント (public/js/google-oauth.js) は OAuth 2.0 Authorization Code Flow で
// 認可コードを取得し、この RPC に渡す。サーバ側で:
//   1. code → ID token を Google に問い合わせて交換
//   2. ID token を使って nk.LinkGoogle で現在のユーザーにリンク
//
// 必要な環境変数:
//   GOOGLE_CLIENT_ID     — Google Cloud Console の OAuth 2.0 クライアント ID
//   GOOGLE_CLIENT_SECRET — 同シークレット（Web アプリケーションタイプの場合）
//
// redirect_uri は client から渡された値をそのまま使う（リダイレクトとポップアップで
// 同一のパスを使うが、Origin が異なる検証環境を考慮して client から受け取る）。

type linkGoogleByCodeReq struct {
	Code        string `json:"code"`
	RedirectURI string `json:"redirectUri"`
	// CodeVerifier は PKCE の合言葉。認可を頼んだブラウザーだけが知っていて、Google がコードと突き合わせる。
	// 他人の未使用のコードを手に入れても、これがないと使えない（google_pkce.go）
	CodeVerifier string `json:"codeVerifier"`
}

// googleTokenURL は Google のトークン交換の URL（テストで差し替える）
var googleTokenURL = "https://oauth2.googleapis.com/token"

type googleTokenResp struct {
	IDToken     string `json:"id_token"`
	AccessToken string `json:"access_token"`
	Error       string `json:"error"`
	ErrorDesc   string `json:"error_description"`
}

// googleIDTokenClaims は ID token JWT のペイロードから必要なフィールドだけを取り出す。
// 署名検証は Nakama (nk.LinkGoogle) が Google の公開鍵で行うので、ここでは base64 デコードのみ。
// 目的は aud (audience) クレームの照合 — 別の Google OAuth クライアント向けに発行されたトークンで
// ログインやリンクをされる攻撃を防ぐ（google_aud.go）。
type googleIDTokenClaims struct {
	Aud   string `json:"aud"`
	Iss   string `json:"iss"`
	Email string `json:"email"`
	Sub   string `json:"sub"`
	Name  string `json:"name"`
}

// parseGoogleIDTokenClaims は ID token (JWT) のペイロード部分をデコードして claims を取り出す。
// 署名検証はしない（呼び出し側で Nakama に委ねるか別途検証する）。
func parseGoogleIDTokenClaims(idToken string) (*googleIDTokenClaims, error) {
	payload, err := decodeJWTPayload(idToken)
	if err != nil {
		return nil, err
	}
	var claims googleIDTokenClaims
	if err := json.Unmarshal(payload, &claims); err != nil {
		return nil, fmt.Errorf("payload json parse: %w", err)
	}
	return &claims, nil
}

// decodeJWTPayload は JWT のペイロード部分（まん中）を base64 から戻す。署名検証はしない。
func decodeJWTPayload(token string) ([]byte, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, fmt.Errorf("invalid jwt format")
	}
	// JWT は base64url (padding なし) エンコード
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		// パディング付きの場合にも対応
		payload, err = base64.URLEncoding.DecodeString(parts[1])
		if err != nil {
			return nil, fmt.Errorf("payload base64 decode: %w", err)
		}
	}
	return payload, nil
}

func rpcLinkGoogleByCode(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcLinkGoogleByCode")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if uid == "" {
		return "", runtime.NewError("not authenticated", 16)
	}

	var req linkGoogleByCodeReq
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid payload", 3)
	}
	if req.Code == "" || req.RedirectURI == "" {
		return "", runtime.NewError("code and redirectUri required", 3)
	}
	if !isPKCECodeVerifier(req.CodeVerifier) {
		return "", runtime.NewError("codeVerifier required", 3)
	}

	// GOOGLE_CLIENT_ID / SECRET は argv 経由ではなく env_file→os.Getenv 経由で取得
	clientID := os.Getenv("GOOGLE_CLIENT_ID")
	clientSecret := os.Getenv("GOOGLE_CLIENT_SECRET")
	if clientID == "" || clientSecret == "" {
		logger.Warn("rpcLinkGoogleByCode: GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET 未設定")
		return "", runtime.NewError("google oauth not configured on server", 13)
	}

	// ─── 1. code → token 交換 ───
	form := url.Values{}
	form.Set("code", req.Code)
	form.Set("client_id", clientID)
	form.Set("client_secret", clientSecret)
	form.Set("redirect_uri", req.RedirectURI)
	form.Set("grant_type", "authorization_code")
	form.Set("code_verifier", req.CodeVerifier)

	httpReq, err := http.NewRequestWithContext(ctx, "POST", googleTokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		logger.Warn("rpcLinkGoogleByCode: NewRequest: %v", err)
		return "", runtime.NewError("internal", 13)
	}
	httpReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	httpClient := &http.Client{Timeout: 10 * time.Second}
	resp, err := httpClient.Do(httpReq)
	if err != nil {
		logger.Warn("rpcLinkGoogleByCode: token endpoint: %v", err)
		return "", runtime.NewError("google token exchange failed", 13)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if err != nil {
		logger.Warn("rpcLinkGoogleByCode: read body: %v", err)
		return "", runtime.NewError("google token exchange read failed", 13)
	}

	var tok googleTokenResp
	if err := json.Unmarshal(body, &tok); err != nil {
		logger.Warn("rpcLinkGoogleByCode: parse token resp: %v body=%s", err, string(body))
		return "", runtime.NewError("google token parse failed", 13)
	}
	if resp.StatusCode != 200 || tok.Error != "" {
		logger.Warn("rpcLinkGoogleByCode: token exchange error status=%d err=%s desc=%s",
			resp.StatusCode, tok.Error, tok.ErrorDesc)
		return "", runtime.NewError("google rejected the code", 7)
	}
	if tok.IDToken == "" {
		return "", runtime.NewError("google did not return id_token", 13)
	}

	// ─── 2. nk.LinkGoogle で現在のユーザーにリンク ───
	// nk.LinkGoogle をランタイムから呼ぶと BeforeLinkGoogle フックは走らない。
	// ここの ID token は自サーバの client_id/secret で code 交換して得たものなので、aud は自クライアントに限られる。
	// 第4引数 importEmail=true: Nakama 3.42 で追加。3.41 以前と同じくメールアドレスを取り込む。
	if err := nk.LinkGoogle(ctx, uid, tok.IDToken, true); err != nil {
		logger.Warn("rpcLinkGoogleByCode: LinkGoogle uid=%s: %v", uid, err)
		// 重複リンク（別ユーザーが既に同じ Google アカウントをリンク済み）の場合、
		// サーバ側で既存アカウントのセッショントークンを発行し、
		// クライアントがそのアカウントに切り替えられるようにする。
		if strings.Contains(err.Error(), "already") {
			existingUID, existingUsername, _, authErr := nk.AuthenticateGoogle(ctx, tok.IDToken, "", false, true)
			if authErr != nil {
				logger.Warn("rpcLinkGoogleByCode: AuthenticateGoogle for switch failed: %v", authErr)
				return "", runtime.NewError("account switch failed", 13)
			}
			token, _, tokenErr := nk.AuthenticateTokenGenerate(existingUID, existingUsername, 0, nil)
			if tokenErr != nil {
				logger.Warn("rpcLinkGoogleByCode: AuthenticateTokenGenerate failed: %v", tokenErr)
				return "", runtime.NewError("token generation failed", 13)
			}
			// Google プロフィール名・メールアドレスを更新
			googleName := ""
			if claims, parseErr := parseGoogleIDTokenClaims(tok.IDToken); parseErr == nil {
				if claims.Name != "" {
					googleName = claims.Name
					if updateErr := nk.AccountUpdateId(ctx, existingUID, "", nil, googleName, "", "", "", ""); updateErr != nil {
						logger.Warn("rpcLinkGoogleByCode: AccountUpdateId displayName failed: %v", updateErr)
					}
				}
				if claims.Email != "" {
					if _, wErr := nk.StorageWrite(ctx, []*runtime.StorageWrite{{
						Collection:      "account_ext",
						Key:             "google",
						UserID:          existingUID,
						Value:           fmt.Sprintf(`{"email":%q}`, claims.Email),
						PermissionRead:  1,
						PermissionWrite: 0,
					}}); wErr != nil {
						logger.Warn("rpcLinkGoogleByCode: storage write email (switch) failed: %v", wErr)
					}
				}
			}
			logger.Info("rpcLinkGoogleByCode: already linked, switching uid=%s → %s (%s) displayName=%q", uid, existingUID, existingUsername, googleName)
			out, _ := json.Marshal(map[string]interface{}{
				"linked":        false,
				"alreadyLinked": true,
				"token":         token,
				"displayName":   googleName,
			})
			return string(out), nil
		}
		return "", runtime.NewError("link failed", 9)
	}

	// Google プロフィールの表示名・メールアドレスを保存
	if claims, parseErr := parseGoogleIDTokenClaims(tok.IDToken); parseErr == nil {
		if claims.Name != "" {
			if updateErr := nk.AccountUpdateId(ctx, uid, "", nil, claims.Name, "", "", "", ""); updateErr != nil {
				logger.Warn("rpcLinkGoogleByCode: AccountUpdateId displayName failed: %v", updateErr)
			} else {
				logger.Info("rpcLinkGoogleByCode: updated displayName=%q uid=%s", claims.Name, uid)
			}
		}
		if claims.Email != "" {
			// Nakama Storage に保存（users.email カラムは UNIQUE 制約の問題があるため避ける）
			if acks, wErr := nk.StorageWrite(ctx, []*runtime.StorageWrite{{
				Collection:      "account_ext",
				Key:             "google",
				UserID:          uid,
				Value:           fmt.Sprintf(`{"email":%q}`, claims.Email),
				PermissionRead:  1,
				PermissionWrite: 0,
			}}); wErr != nil {
				logger.Warn("rpcLinkGoogleByCode: storage write email failed: %v", wErr)
			} else {
				logger.Info("rpcLinkGoogleByCode: saved google email=%q uid=%s acks=%d", claims.Email, uid, len(acks))
			}
		}
	}

	authFlagsCache.Delete(uid)
	logger.Info("rpcLinkGoogleByCode: linked uid=%s", uid)
	out, _ := json.Marshal(map[string]interface{}{"linked": true})
	return string(out), nil
}

// rpcRegisterDeviceInfo はクライアントから送られたデバイス情報（プラットフォーム）を Storage に保存する。
// Storage: collection="account_ext", key="device_info", value={"devices":{"<deviceId>":"<platform>",...}}
func rpcRegisterDeviceInfo(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcRegisterDeviceInfo")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if uid == "" {
		return "", runtime.NewError("not authenticated", 16)
	}
	var req struct {
		DeviceID string `json:"deviceId"`
		Platform string `json:"platform"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil || req.DeviceID == "" {
		return "", runtime.NewError("invalid payload", 3)
	}
	// 許可されたプラットフォーム値のみ受け付ける
	validPlatforms := map[string]bool{
		"Windows": true, "Mac": true, "iPhone": true, "iPad": true, "Android": true, "その他": true,
	}
	if !validPlatforms[req.Platform] {
		req.Platform = "その他"
	}

	// 既存のデバイス情報を読み取り
	devMap := make(map[string]string)
	if objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: "account_ext", Key: "device_info", UserID: uid,
	}}); err == nil && len(objs) > 0 {
		var stored struct {
			Devices map[string]string `json:"devices"`
		}
		if jErr := json.Unmarshal([]byte(objs[0].Value), &stored); jErr == nil && stored.Devices != nil {
			devMap = stored.Devices
		}
	}

	// アカウントに実在するデバイス ID だけ残す（古いデバイスを自動削除）
	acc, err := nk.AccountGetId(ctx, uid)
	if err != nil {
		return "", runtime.NewError("account fetch failed", 13)
	}
	activeIDs := make(map[string]bool, len(acc.GetDevices()))
	for _, d := range acc.GetDevices() {
		activeIDs[d.GetId()] = true
	}
	for id := range devMap {
		if !activeIDs[id] {
			delete(devMap, id)
		}
	}

	// 現在のデバイスを追加/更新
	devMap[req.DeviceID] = req.Platform

	val, _ := json.Marshal(map[string]interface{}{"devices": devMap})
	if _, err := nk.StorageWrite(ctx, []*runtime.StorageWrite{{
		Collection:      "account_ext",
		Key:             "device_info",
		UserID:          uid,
		Value:           string(val),
		PermissionRead:  1,
		PermissionWrite: 0,
	}}); err != nil {
		logger.Warn("rpcRegisterDeviceInfo: storage write failed uid=%s: %v", uid, err)
		return "", runtime.NewError("storage write failed", 13)
	}

	return "{}", nil
}

// rpcGetAccountStatus は「保存済みアカウントか」フラグを返す
// （フレンド機能の前提チェック用 — docs/53 §8）
func rpcGetAccountStatus(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcGetAccountStatus")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if uid == "" {
		return "", runtime.NewError("not authenticated", 16)
	}
	acc, err := nk.AccountGetId(ctx, uid)
	if err != nil {
		return "", runtime.NewError("account fetch failed", 13)
	}
	user := acc.GetUser()
	hasGoogle := user != nil && user.GetGoogleId() != ""
	hasApple := user != nil && user.GetAppleId() != ""
	hasEmail := acc.GetEmail() != ""
	devices := acc.GetDevices()
	hasDevice := len(devices) > 0
	saved := hasGoogle || hasApple || hasEmail

	// Google メールアドレスを Storage から取得
	googleEmail := ""
	if hasGoogle {
		if objs, rErr := nk.StorageRead(ctx, []*runtime.StorageRead{{
			Collection: "account_ext",
			Key:        "google",
			UserID:     uid,
		}}); rErr == nil && len(objs) > 0 {
			var ge struct {
				Email string `json:"email"`
			}
			if jErr := json.Unmarshal([]byte(objs[0].Value), &ge); jErr == nil {
				googleEmail = ge.Email
			}
		}
	}

	// デバイス ID 一覧
	deviceIDs := make([]string, 0, len(devices))
	for _, d := range devices {
		deviceIDs = append(deviceIDs, d.GetId())
	}

	// デバイスごとのプラットフォーム情報を Storage から取得
	devicePlatforms := make(map[string]string)
	if objs, rErr := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: "account_ext", Key: "device_info", UserID: uid,
	}}); rErr == nil && len(objs) > 0 {
		var stored struct {
			Devices map[string]string `json:"devices"`
		}
		if jErr := json.Unmarshal([]byte(objs[0].Value), &stored); jErr == nil && stored.Devices != nil {
			devicePlatforms = stored.Devices
		}
	}

	out, _ := json.Marshal(map[string]interface{}{
		"saved":           saved,
		"hasGoogle":       hasGoogle,
		"hasApple":        hasApple,
		"hasEmail":        hasEmail,
		"hasDevice":       hasDevice,
		"email":           googleEmail,
		"devices":         deviceIDs,
		"devicePlatforms": devicePlatforms,
		"isAdmin":         isAdmin(ctx, nk, uid),
	})
	return string(out), nil
}

// rpcUnlinkGoogle は現在のユーザーから Google アカウントの紐付けを解除する。
// デバイス認証が残っていない場合はロックアウト防止のため拒否する。
func rpcUnlinkGoogle(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcUnlinkGoogle")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if uid == "" {
		return "", runtime.NewError("not authenticated", 16)
	}
	acc, err := nk.AccountGetId(ctx, uid)
	if err != nil {
		return "", runtime.NewError("account fetch failed", 13)
	}
	user := acc.GetUser()
	if user == nil || user.GetGoogleId() == "" {
		return "", runtime.NewError("no google account linked", 9)
	}
	// ロックアウト防止: 他に認証手段がなければ解除不可
	if len(acc.GetDevices()) == 0 && acc.GetEmail() == "" && (user.GetAppleId() == "") {
		return "", runtime.NewError("cannot unlink: no other auth method", 9)
	}
	// google_id をクリア（nk.UnlinkGoogle は Google ID token が必要なため SQL で実施）
	if _, err := db.ExecContext(ctx,
		"UPDATE users SET google_id = '' WHERE id = $1::uuid AND google_id != ''",
		uid); err != nil {
		logger.Warn("rpcUnlinkGoogle: SQL failed uid=%s: %v", uid, err)
		return "", runtime.NewError("unlink failed: "+err.Error(), 13)
	}
	// Storage の Google メール情報も削除
	if err := nk.StorageDelete(ctx, []*runtime.StorageDelete{{
		Collection: "account_ext",
		Key:        "google",
		UserID:     uid,
	}}); err != nil {
		logger.Warn("rpcUnlinkGoogle: storage delete failed uid=%s: %v", uid, err)
	}
	authFlagsCache.Delete(uid)
	logger.Info("rpcUnlinkGoogle: unlinked google from uid=%s", uid)
	out, _ := json.Marshal(map[string]interface{}{"unlinked": true})
	return string(out), nil
}

// rpcDetachDevice は現在のデバイス ID をアカウントからアンリンクし、
// device_info Storage からも削除する。
// Google 認証が残っているため、他のデバイスには影響しない。
func rpcDetachDevice(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcDetachDevice")()
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if uid == "" {
		return "", runtime.NewError("not authenticated", 16)
	}
	var req struct {
		DeviceID string `json:"deviceId"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil || req.DeviceID == "" {
		return "", runtime.NewError("invalid payload", 3)
	}

	// アカウント取得 → デバイスが実在するか確認
	acc, err := nk.AccountGetId(ctx, uid)
	if err != nil {
		return "", runtime.NewError("account fetch failed", 13)
	}
	found := false
	for _, d := range acc.GetDevices() {
		if d.GetId() == req.DeviceID {
			found = true
			break
		}
	}
	if !found {
		return "", runtime.NewError("device not found on this account", 5)
	}

	// ロックアウト防止: Google 連携がないとデバイスを外せない
	user := acc.GetUser()
	if user == nil || user.GetGoogleId() == "" {
		return "", runtime.NewError("cannot detach: no google account linked", 9)
	}

	// デバイスをアンリンク
	if err := nk.UnlinkDevice(ctx, uid, req.DeviceID); err != nil {
		logger.Warn("rpcDetachDevice: UnlinkDevice failed uid=%s device=%s: %v", uid, req.DeviceID, err)
		return "", runtime.NewError("unlink device failed: "+err.Error(), 13)
	}

	// device_info Storage からこのデバイスのプラットフォーム情報を削除
	if objs, rErr := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: "account_ext", Key: "device_info", UserID: uid,
	}}); rErr == nil && len(objs) > 0 {
		var stored struct {
			Devices map[string]string `json:"devices"`
		}
		if jErr := json.Unmarshal([]byte(objs[0].Value), &stored); jErr == nil && stored.Devices != nil {
			delete(stored.Devices, req.DeviceID)
			val, _ := json.Marshal(map[string]interface{}{"devices": stored.Devices})
			nk.StorageWrite(ctx, []*runtime.StorageWrite{{
				Collection:      "account_ext",
				Key:             "device_info",
				UserID:          uid,
				Value:           string(val),
				PermissionRead:  1,
				PermissionWrite: 0,
			}})
		}
	}

	logger.Info("rpcDetachDevice: detached device=%s from uid=%s", req.DeviceID, uid)
	out, _ := json.Marshal(map[string]interface{}{"detached": true})
	return string(out), nil
}

// ===== socket.notification コード定義（仕様書 docs/20 参照） =====
const (
	CodeOthelloJoined         = 1001 // オセロ参加通知（オーナーへ）
	CodeDirectMessage         = 1002 // DM
	CodeLiked                 = 1003 // いいね
	CodeFriendRequest         = 1004 // フレンド申請
	CodeOthelloInvite         = 1005 // オセロ招待（相手へ）
	CodeOthelloInviteRejected = 1006 // オセロ招待拒否（オーナーへ）
	CodeGoldChanged           = 1007 // ゴールドの所持数が変わった（本人の全画面へ）
)

// ===== オセロ ゲームロジック =====

// OthelloGame はオセロ1局の状態を管理する
type OthelloGame struct {
	GameID    string   `json:"gameId"`
	GameNo    int64    `json:"gameNo"`    // DB永続連番（作成ごとに+1）
	Board     [64]int8 `json:"board"`     // 0=空, 1=黒, 2=白
	BlackUID  string   `json:"black"`     // 黒プレイヤーの userID
	WhiteUID  string   `json:"white"`     // 白プレイヤーの userID
	Turn      int8     `json:"turn"`      // 1=黒の番, 2=白の番
	Status    string   `json:"status"`    // "waiting" / "playing" / "finished"
	LastMove  int      `json:"lastMove"`  // 最後に石を置いた位置(0-63), -1=なし
	PassCount int      `json:"passCount"` // 連続パス回数
	Winner    int8     `json:"winner"`    // 0=未定, 1=黒勝ち, 2=白勝ち, 3=引き分け
	WorldID   int      `json:"worldId"`   // 所属する部屋ID
	BoardGX   int      `json:"boardGX"`   // ブロック盤面���左上ワールドX座標
	BoardGZ   int      `json:"boardGZ"`   // ブロック盤面の左上ワールドZ座標
	Comment   string   `json:"comment"`   // ロビーのコメント列に表示する文言（クライアント整形）
	IsCpu        bool     `json:"isCpu"`        // 自作 CPU 対戦ゲーム（CPU 操作者は観戦のみ、CPU 席はその操作者経由で中継）
	CpuColor     int8     `json:"cpuColor"`     // CPU 席のビットマスク: 1=黒のみ / 2=白のみ / 3=双方(CPU vs CPU) / 0=CPU 無し
	BlackCpuName string   `json:"blackCpuName"` // BLACK 席が CPU のときの識別名（+VE 応答 name 部分）
	WhiteCpuName string   `json:"whiteCpuName"` // WHITE 席が CPU のときの識別名（+VE 応答 name 部分）
	PrevBoard    [64]int8 `json:"-"`            // 前回の盤面（差分検出用）
}

// othelloGames はアクティブなオセロゲームをインメモリで管理する
var othelloGames sync.Map // gameID (string) → *OthelloGame

// othelloInviteCooldown は招待のクールダウンを管理する（キー="inviterUID:targetUID"）
// 同一招待者→同一対象への連続招待を OthelloInviteCooldownSec 秒間抑制する
var othelloInviteCooldown sync.Map // string → time.Time

const OthelloInviteCooldownSec = 0 // デバッグ用: 本番は 180（3分）

// othelloNewGame は初期盤面のゲームを作成する
func othelloNewGame(gameID, blackUID string, worldID int) *OthelloGame {
	g := &OthelloGame{
		GameID:   gameID,
		BlackUID: blackUID,
		Turn:     1,
		Status:   "waiting",
		LastMove: -1,
		WorldID:  worldID,
	}
	// 初期配置: 中央4マス
	g.Board[3*8+3] = 2 // 白
	g.Board[3*8+4] = 1 // 黒
	g.Board[4*8+3] = 1 // 黒
	g.Board[4*8+4] = 2 // 白
	// PrevBoard を -1 で初期化（初回ブロック同期で全マス差分検出用）
	for i := range g.PrevBoard {
		g.PrevBoard[i] = -1
	}
	logf("othelloNewGame(%s) blackUID=%s worldID=%d board=%s\n",
		gameID, shortSID(blackUID), worldID, othelloBoardToBO(&g.Board))
	return g
}

// othelloGetFlips は (row,col) に color の石を置いたとき裏返せる位置を返す
func othelloGetFlips(board *[64]int8, row, col int, color int8) []int {
	if board[row*8+col] != 0 {
		return nil
	}
	opp := int8(3) - color // 1→2, 2→1
	dirs := [8][2]int{{-1, -1}, {-1, 0}, {-1, 1}, {0, -1}, {0, 1}, {1, -1}, {1, 0}, {1, 1}}
	var flips []int
	for _, d := range dirs {
		var line []int
		nr, nc := row+d[0], col+d[1]
		for nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[nr*8+nc] == opp {
			line = append(line, nr*8+nc)
			nr += d[0]
			nc += d[1]
		}
		if len(line) > 0 && nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[nr*8+nc] == color {
			flips = append(flips, line...)
		}
	}
	return flips
}

// othelloGetLegalMoves は指定色の合法手を {位置 → 裏返し位置リスト} で返す
func othelloGetLegalMoves(board *[64]int8, color int8) map[int][]int {
	moves := make(map[int][]int)
	for r := 0; r < 8; r++ {
		for c := 0; c < 8; c++ {
			flips := othelloGetFlips(board, r, c, color)
			if len(flips) > 0 {
				moves[r*8+c] = flips
			}
		}
	}
	return moves
}

// othelloCalcScore は黒と白の石数を返す
func othelloCalcScore(board *[64]int8) (black, white int) {
	for i := 0; i < 64; i++ {
		if board[i] == 1 {
			black++
		} else if board[i] == 2 {
			white++
		}
	}
	return
}

// othelloApplyMove は石を置いて裏返し、ターン交代・自動パス・終局判定を行う
// 戻り値: 裏返した位置リスト, エラー
func othelloApplyMove(g *OthelloGame, row, col int) ([]int, error) {
	if g.Status != "playing" {
		return nil, fmt.Errorf("game not in playing state")
	}
	// DEBUG: 適用前の盤面スナップショット
	logf("othelloApplyMove(%s) PRE  turn=%d move=(%d,%d) board=%s\n",
		g.GameID, g.Turn, row, col, othelloBoardToBO(&g.Board))
	flips := othelloGetFlips(&g.Board, row, col, g.Turn)
	if len(flips) == 0 {
		logf("othelloApplyMove(%s) ILLEGAL move=(%d,%d) turn=%d\n", g.GameID, row, col, g.Turn)
		return nil, fmt.Errorf("illegal move (%d,%d)", row, col)
	}

	// 石を置く
	idx := row*8 + col
	g.Board[idx] = g.Turn
	for _, fi := range flips {
		g.Board[fi] = g.Turn
	}
	g.LastMove = idx
	g.PassCount = 0

	// DEBUG: flip 適用直後の盤面（ターン交代前）
	logf("othelloApplyMove(%s) POST turn=%d move=(%d,%d) flips=%v board=%s\n",
		g.GameID, g.Turn, row, col, flips, othelloBoardToBO(&g.Board))

	// ターン交代
	next := int8(3) - g.Turn
	if len(othelloGetLegalMoves(&g.Board, next)) > 0 {
		g.Turn = next
	} else {
		// 相手に合法手がない → もう一度自分の番
		if len(othelloGetLegalMoves(&g.Board, g.Turn)) == 0 {
			// 両者合法手なし → 終局
			othelloFinish(g)
			logf("othelloApplyMove(%s) FINISH winner=%d board=%s\n",
				g.GameID, g.Winner, othelloBoardToBO(&g.Board))
		} else {
			logf("othelloApplyMove(%s) AUTO_PASS opp has no legal moves, turn stays=%d\n",
				g.GameID, g.Turn)
		}
		// else: g.Turn はそのまま（自分がもう1回打てる）
	}
	return flips, nil
}

// othelloPass は手番をパスする（合法手がないときのみ有効）
func othelloPass(g *OthelloGame) error {
	if g.Status != "playing" {
		return fmt.Errorf("game not in playing state")
	}
	if len(othelloGetLegalMoves(&g.Board, g.Turn)) > 0 {
		return fmt.Errorf("cannot pass when legal moves exist")
	}
	g.PassCount++
	logf("othelloPass(%s) turn=%d passCount=%d board=%s\n",
		g.GameID, g.Turn, g.PassCount, othelloBoardToBO(&g.Board))
	if g.PassCount >= 2 {
		othelloFinish(g)
		logf("othelloPass(%s) FINISH (double pass) winner=%d\n", g.GameID, g.Winner)
		return nil
	}
	g.Turn = int8(3) - g.Turn
	return nil
}

// othelloFinish は終局処理を行い、勝者を決定する
func othelloFinish(g *OthelloGame) {
	g.Status = "finished"
	b, w := othelloCalcScore(&g.Board)
	if b > w {
		g.Winner = 1
	} else if w > b {
		g.Winner = 2
	} else {
		g.Winner = 3 // 引き分け
	}
}

// othelloResign は投了処理を行う
func othelloResign(g *OthelloGame, uid string) {
	g.Status = "finished"
	if uid == g.BlackUID {
		g.Winner = 2 // 黒が投了 → 白勝ち
	} else {
		g.Winner = 1 // 白が投了 → 黒勝ち
	}
	logf("othelloResign(%s) by=%s winner=%d board=%s\n",
		g.GameID, shortSID(uid), g.Winner, othelloBoardToBO(&g.Board))
}

// othelloSaveHistory は終局（通常終了・投了・中断）時に対戦結果をサーバDBに保存する
// systemUserID 所有の共有レコードとして保存し、誰でも閲覧可能にする
func othelloSaveHistory(ctx context.Context, nk runtime.NakamaModule, g *OthelloGame, reason string) {
	b, w := othelloCalcScore(&g.Board)

	// キャッシュ未登録時のフォールバック（通常は create/join 時点でキャッシュ済み）
	cacheDN(ctx, nk, g.BlackUID)
	cacheDN(ctx, nk, g.WhiteUID)
	computeAuthFlags(ctx, nk, g.BlackUID)
	computeAuthFlags(ctx, nk, g.WhiteUID)

	bName, bUser, bGoogle, bAdmin := playerInfo(g.BlackUID)
	wName, wUser, wGoogle, wAdmin := playerInfo(g.WhiteUID)

	record := map[string]interface{}{
		"gameId":         g.GameID,
		"gameNo":         g.GameNo,
		"black":          g.BlackUID,
		"blackName":      bName, // 括弧なし生値（空なら空文字）
		"blackUser":      bUser,
		"blackHasGoogle": bGoogle,
		"blackIsAdmin":   bAdmin,
		"white":          g.WhiteUID,
		"whiteName":      wName,
		"whiteUser":      wUser,
		"whiteHasGoogle": wGoogle,
		"whiteIsAdmin":   wAdmin,
		"blackCount":     b,
		"whiteCount":     w,
		"winner":         g.Winner, // 0=未定, 1=黒勝, 2=白勝, 3=引分
		"reason":         reason,   // "normal", "resign", "cancel"
		"ts":             time.Now().UnixMilli(),
		"isCpu":          g.IsCpu,
		"cpuColor":       g.CpuColor, // ビットマスク 1=黒CPU / 2=白CPU / 3=双方CPU / 0=人間のみ
		"blackCpuName":   g.BlackCpuName, // BLACK 席 CPU 識別名 (+VE 応答 name 部分)
		"whiteCpuName":   g.WhiteCpuName, // WHITE 席 CPU 識別名
	}

	// 既存履歴を読み込み
	const maxHistory = 50
	var history []map[string]interface{}
	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: "othello_history", Key: "history", UserID: systemUserID,
	}})
	if err == nil && len(objs) > 0 {
		var stored struct {
			Records []map[string]interface{} `json:"records"`
		}
		if json.Unmarshal([]byte(objs[0].Value), &stored) == nil {
			history = stored.Records
		}
	}
	// 先頭に追加して最大件数に制限
	history = append([]map[string]interface{}{record}, history...)
	if len(history) > maxHistory {
		history = history[:maxHistory]
	}
	data, _ := json.Marshal(map[string]interface{}{"records": history})
	nk.StorageWrite(ctx, []*runtime.StorageWrite{{
		Collection:      "othello_history",
		Key:             "history",
		UserID:          systemUserID,
		Value:           string(data),
		PermissionRead:  2, // 誰でも読み取り可
		PermissionWrite: 0, // サーバのみ書き込み可
	}})
	logf("othello saveHistory: gameId=%s reason=%s winner=%d black=%d white=%d\n", g.GameID, reason, g.Winner, b, w)
}

// ===== オセロ RPC =====

// othelloNextGameID は一意なゲームIDを生成する
var othelloGameSeq int64

func othelloNextGameID() string {
	seq := atomic.AddInt64(&othelloGameSeq, 1)
	return fmt.Sprintf("oth_%d_%d", time.Now().UnixMilli(), seq)
}

// othelloGameNoSeq は DB永続のゲーム番号カウンタ（InitModule で復元）
var othelloGameNoSeq int64

// othelloLoadGameNoSeq はサーバ起動時にゲーム番号カウンタを DB から復元する
func othelloLoadGameNoSeq(ctx context.Context, nk runtime.NakamaModule) {
	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: "othello_counter", Key: "counter", UserID: systemUserID,
	}})
	if err != nil || len(objs) == 0 {
		return
	}
	var stored struct {
		N int64 `json:"n"`
	}
	if json.Unmarshal([]byte(objs[0].Value), &stored) == nil {
		atomic.StoreInt64(&othelloGameNoSeq, stored.N)
	}
}

// othelloNextGameNo は新しいゲーム番号を採番して DB に永続化する
func othelloNextGameNo(ctx context.Context, nk runtime.NakamaModule) int64 {
	n := atomic.AddInt64(&othelloGameNoSeq, 1)
	data, _ := json.Marshal(map[string]interface{}{"n": n})
	_, err := nk.StorageWrite(ctx, []*runtime.StorageWrite{{
		Collection:      "othello_counter",
		Key:             "counter",
		UserID:          systemUserID,
		Value:           string(data),
		PermissionRead:  2,
		PermissionWrite: 0,
	}})
	if err != nil {
		logf("othello nextGameNo StorageWrite: %v\n", err)
	}
	return n
}

// othelloBoardToBO は盤面を BO 形式の 64 文字列に変換する（行優先 a1..h8, 空=0/黒=1/白=2）
// 診断ログで使用。ブラウザ側 adapter の BOARD log, Python の ST BO と直接突合可能。
func othelloBoardToBO(board *[64]int8) string {
	var buf [64]byte
	for i := 0; i < 64; i++ {
		buf[i] = '0' + byte(board[i])
	}
	return string(buf[:])
}

// othelloBoardToInts は [64]int8 を []int に変換する（JSONシリアライズ用）
func othelloBoardToInts(board *[64]int8) []int {
	out := make([]int, 64)
	for i, v := range board {
		out[i] = int(v)
	}
	return out
}

// sanitizeCpuName は +VE name 部分を安全な文字列に整形する。
// ASCII printable (0x20-0x7E) のみ許可、改行・制御文字は除外、最大 64 文字に切り詰め。
// 仕様 §7.2B #10 では 0-16 文字 ASCII printable を推奨だが、表示余地のため 64 まで許容。
func sanitizeCpuName(s string) string {
	var b []byte
	for i := 0; i < len(s) && len(b) < 64; i++ {
		c := s[i]
		if c >= 0x20 && c <= 0x7E {
			b = append(b, c)
		}
	}
	return string(b)
}

// othelloGameResponse はオセロゲームの状態をJSON用mapで返す
func othelloGameResponse(g *OthelloGame) map[string]interface{} {
	b, w := othelloCalcScore(&g.Board)
	bName, bUser, bGoogle, bAdmin := playerInfo(g.BlackUID)
	wName, wUser, wGoogle, wAdmin := playerInfo(g.WhiteUID)
	return map[string]interface{}{
		"type":           "game",
		"gameId":         g.GameID,
		"gameNo":         g.GameNo,
		"board":          othelloBoardToInts(&g.Board),
		"black":          g.BlackUID,
		"blackName":      bName,
		"blackUser":      bUser,
		"blackHasGoogle": bGoogle,
		"blackIsAdmin":   bAdmin,
		"white":          g.WhiteUID,
		"whiteName":      wName,
		"whiteUser":      wUser,
		"whiteHasGoogle": wGoogle,
		"whiteIsAdmin":   wAdmin,
		"turn":           g.Turn,
		"status":         g.Status,
		"lastMove":       g.LastMove,
		"winner":         g.Winner,
		"blackCount":     b,
		"whiteCount":     w,
		"boardGX":        g.BoardGX,
		"boardGZ":        g.BoardGZ,
		"comment":        g.Comment,
		"isCpu":          g.IsCpu,
		"cpuColor":       g.CpuColor,
		"blackCpuName":   g.BlackCpuName,
		"whiteCpuName":   g.WhiteCpuName,
	}
}

// othelloReadHistory はストレージから対戦履歴レコードを読み込む
func othelloReadHistory(ctx context.Context, nk runtime.NakamaModule) []json.RawMessage {
	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: "othello_history", Key: "history", UserID: systemUserID,
	}})
	if err != nil || len(objs) == 0 {
		return []json.RawMessage{}
	}
	var stored struct {
		Records []json.RawMessage `json:"records"`
	}
	if err := json.Unmarshal([]byte(objs[0].Value), &stored); err != nil {
		return []json.RawMessage{}
	}
	if stored.Records == nil {
		return []json.RawMessage{}
	}
	return stored.Records
}

// othelloListPayload はワールドのオセロゲーム一覧ペイロードを JSON で返す
// includeHistory=true のときは history フィールドも含める（対戦履歴更新通知を兼ねる）
// includeHistory=false のときは history フィールドを含めない（更新なし）
func othelloListPayload(ctx context.Context, nk runtime.NakamaModule, worldID int, includeHistory bool) []byte {
	var games []map[string]interface{}
	othelloGames.Range(func(_, v interface{}) bool {
		g := v.(*OthelloGame)
		if g.WorldID == worldID && g.Status != "finished" {
			b, w := othelloCalcScore(&g.Board)
			bName, bUser, bGoogle, bAdmin := playerInfo(g.BlackUID)
			wName, wUser, wGoogle, wAdmin := playerInfo(g.WhiteUID)
			games = append(games, map[string]interface{}{
				"gameId":         g.GameID,
				"gameNo":         g.GameNo,
				"black":          g.BlackUID,
				"blackName":      bName, // 括弧なし生値
				"blackUser":      bUser,
				"blackHasGoogle": bGoogle,
				"blackIsAdmin":   bAdmin,
				"white":          g.WhiteUID,
				"whiteName":      wName,
				"whiteUser":      wUser,
				"whiteHasGoogle": wGoogle,
				"whiteIsAdmin":   wAdmin,
				"status":         g.Status,
				"turn":           g.Turn,
				"blackCount":     b,
				"whiteCount":     w,
				"comment":        g.Comment,
				"isCpu":          g.IsCpu,
				"cpuColor":       g.CpuColor,
				"blackCpuName":   g.BlackCpuName,
				"whiteCpuName":   g.WhiteCpuName,
			})
		}
		return true
	})
	if games == nil {
		games = []map[string]interface{}{}
	}
	out := map[string]interface{}{
		"type":  "list",
		"games": games,
	}
	if includeHistory {
		out["history"] = othelloReadHistory(ctx, nk)
	}
	data, _ := json.Marshal(out)
	return data
}

// othelloListBroadcast は MatchSignal 経由でオセロゲーム一覧を全購読者に配信する
// historyUpdated=true のときは対戦履歴も同じ通知に含めて配信する（更新通知を兼ねる）
func othelloListBroadcast(ctx context.Context, nk runtime.NakamaModule, worldID int, historyUpdated bool) {
	worldMatchMu.Lock()
	matchID := worldMatchIDs[worldID]
	worldMatchMu.Unlock()
	if matchID == "" {
		return
	}
	listData := othelloListPayload(ctx, nk, worldID, historyUpdated)
	sigData, err := json.Marshal(map[string]interface{}{
		"type":    "othelloList",
		"payload": json.RawMessage(listData),
	})
	if err != nil {
		return
	}
	nk.MatchSignal(ctx, matchID, string(sigData))
}

// othelloSignalBroadcast は MatchSignal 経由でオセロ更新を対局者＋同部屋プレイヤーに配信する
func othelloSignalBroadcast(ctx context.Context, nk runtime.NakamaModule, g *OthelloGame) {
	// ゲームが所属するワールドのマッチIDを取得
	worldMatchMu.Lock()
	matchID := worldMatchIDs[g.WorldID]
	worldMatchMu.Unlock()
	if matchID == "" {
		return
	}

	resp := othelloGameResponse(g)
	data, err := json.Marshal(map[string]interface{}{
		"type":    "othelloUpdate",
		"payload": resp,
	})
	if err != nil {
		return
	}
	nk.MatchSignal(ctx, matchID, string(data))

	// ブロック盤面の差分更新をシグナル送信
	// 3D画面にオセロの盤面をブロックで置く処理はコメントアウト（2D盤面のみ）
	// othelloBlockSignal(ctx, nk, g, matchID)
}

// othelloBlockSignal はオセロ盤面の変更をブロック更新シグナルとして送信する
func othelloBlockSignal(ctx context.Context, nk runtime.NakamaModule, g *OthelloGame, matchID string) {
	if g.BoardGX == 0 && g.BoardGZ == 0 {
		return // 盤面位置未設定
	}
	// 差分を検出してブロック更新リストを作成
	type blockUpdate struct {
		GX      int   `json:"gx"`
		GZ      int   `json:"gz"`
		BlockID int   `json:"blockId"`
		R       uint8 `json:"r"`
		G       uint8 `json:"g"`
		B       uint8 `json:"b"`
		A       uint8 `json:"a"`
	}
	var blocks []blockUpdate
	for i := 0; i < 64; i++ {
		if g.Board[i] != g.PrevBoard[i] {
			row, col := i/8, i%8
			gx := g.BoardGX + col
			gz := g.BoardGZ + row
			var r, gr, b uint8
			switch g.Board[i] {
			case 1: // 黒石
				r, gr, b = 15, 15, 15
			case 2: // 白石
				r, gr, b = 250, 250, 250
			default: // 空 = 深緑（地面より暗い盤面色）
				r, gr, b = 0, 100, 0
			}
			blocks = append(blocks, blockUpdate{GX: gx, GZ: gz, BlockID: 1, R: r, G: gr, B: b, A: 255})
		}
	}
	if len(blocks) == 0 {
		return
	}
	// PrevBoard を更新
	g.PrevBoard = g.Board

	data, err := json.Marshal(map[string]interface{}{
		"type":    "othelloBlocks",
		"payload": blocks,
	})
	if err != nil {
		return
	}
	nk.MatchSignal(ctx, matchID, string(data))
}

// othelloFrameSignal は盤面の外枠（木目色）ブロックを配置するシグナルを送信する
func othelloFrameSignal(ctx context.Context, nk runtime.NakamaModule, g *OthelloGame, matchID string) {
	if g.BoardGX == 0 && g.BoardGZ == 0 {
		return
	}
	type blockUpdate struct {
		GX      int   `json:"gx"`
		GZ      int   `json:"gz"`
		BlockID int   `json:"blockId"`
		R       uint8 `json:"r"`
		G       uint8 `json:"g"`
		B       uint8 `json:"b"`
		A       uint8 `json:"a"`
	}
	var blocks []blockUpdate
	// 10x10 外枠（boardGX-1 〜 boardGX+8, boardGZ-1 〜 boardGZ+8）
	for dz := -1; dz <= 8; dz++ {
		for dx := -1; dx <= 8; dx++ {
			if dx >= 0 && dx < 8 && dz >= 0 && dz < 8 {
				continue // 内側8x8はスキップ（盤面ブロックが置かれる）
			}
			blocks = append(blocks, blockUpdate{
				GX: g.BoardGX + dx, GZ: g.BoardGZ + dz,
				BlockID: 1, R: 60, G: 35, B: 10, A: 255, // 木目色
			})
		}
	}
	data, err := json.Marshal(map[string]interface{}{
		"type":    "othelloBlocks",
		"payload": blocks,
	})
	if err != nil {
		return
	}
	nk.MatchSignal(ctx, matchID, string(data))
}

// othelloClearBlocksDirect は MatchSignal を経由せず、直接チャンクをクリアする。
// MatchTerminate（プロセス停止時）などで match loop が動かない状況で使う。
// クライアントへのブロードキャストは行わないが、markChunkDirty でDBに保存されるため、
// 次回接続時にハッシュ同期で空チャンクが配信される。
func othelloClearBlocksDirect(boardGX, boardGZ, worldID int) {
	if boardGX == 0 && boardGZ == 0 {
		return
	}
	bw := getWorld(worldID)
	if bw == nil {
		return
	}
	for dz := -1; dz <= 8; dz++ {
		for dx := -1; dx <= 8; dx++ {
			gx := boardGX + dx
			gz := boardGZ + dz
			cx := gx / chunkSize
			cz := gz / chunkSize
			lx := gx % chunkSize
			lz := gz % chunkSize
			ch := bw.getChunk(cx, cz)
			ch.mu.Lock()
			ch.cells[lx][lz] = blockData{}
			ch.calcHash()
			ch.mu.Unlock()
			markChunkDirty(worldID, cx, cz)
		}
	}
}

// othelloClearBlocks は盤面ブロック（10x10:外枠含む）をクリアする（blockId=0 で削除）
// MatchSignal("othelloBlocks") 経由でチャンク更新＆AOI 内プレイヤーへのブロードキャストを行う
func othelloClearBlocks(ctx context.Context, nk runtime.NakamaModule, boardGX, boardGZ, worldID int) {
	if boardGX == 0 && boardGZ == 0 {
		return
	}
	worldMatchMu.Lock()
	matchID := worldMatchIDs[worldID]
	worldMatchMu.Unlock()
	if matchID == "" {
		return
	}
	type blockUpdate struct {
		GX      int   `json:"gx"`
		GZ      int   `json:"gz"`
		BlockID int   `json:"blockId"`
		R       uint8 `json:"r"`
		G       uint8 `json:"g"`
		B       uint8 `json:"b"`
		A       uint8 `json:"a"`
	}
	var blocks []blockUpdate
	for dz := -1; dz <= 8; dz++ {
		for dx := -1; dx <= 8; dx++ {
			blocks = append(blocks, blockUpdate{
				GX: boardGX + dx, GZ: boardGZ + dz,
				BlockID: 0, R: 0, G: 0, B: 0, A: 0,
			})
		}
	}
	data, err := json.Marshal(map[string]interface{}{
		"type":    "othelloBlocks",
		"payload": blocks,
	})
	if err != nil {
		return
	}
	nk.MatchSignal(ctx, matchID, string(data))
	logf("othello clearBlocks: board=(%d,%d) worldId=%d blocks=%d\n", boardGX, boardGZ, worldID, len(blocks))
}

// rpcOthelloCreate は新しいオセロゲームを作成する
func rpcOthelloCreate(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcOthelloCreate")()
	uid, ok := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if !ok || uid == "" {
		return "", runtime.NewError("authentication required", 7) // UNAUTHENTICATED
	}

	var req struct {
		WorldID  int    `json:"worldId"`
		IsCpu    bool   `json:"isCpu"`
		CpuColor int8   `json:"cpuColor"` // 1=黒(CPU 先手, 既定) / 2=白(CPU 後手)。IsCpu=true のときのみ意味あり
		CpuName  string `json:"cpuName"`  // 自作 CPU 識別名（+VE 応答の name 部分）。空文字なら付与しない
	}
	if payload != "" {
		json.Unmarshal([]byte(payload), &req)
	}

	// 既に待機中のゲームがあれば返す（同時に複数ゲーム作成を防止）
	// オーナーは BlackUID か WhiteUID のどちらかに座っている
	var existingGame *OthelloGame
	othelloGames.Range(func(_, v interface{}) bool {
		g := v.(*OthelloGame)
		if (g.BlackUID == uid || g.WhiteUID == uid) && g.Status == "waiting" {
			existingGame = g
			return false
		}
		return true
	})
	if existingGame != nil {
		resp := othelloGameResponse(existingGame)
		out, _ := json.Marshal(resp)
		return string(out), nil
	}

	// CPU 対戦時は CpuColor で席を決める。CpuColor=2(白) のときオーナーは白席に座る
	cpuColor := int8(0)
	if req.IsCpu {
		cpuColor = req.CpuColor
		if cpuColor != 1 && cpuColor != 2 {
			cpuColor = 1 // 既定: CPU 先手 (黒)
		}
	}
	gameID := othelloNextGameID()
	var g *OthelloGame
	if cpuColor == 2 {
		// CPU 後手: オーナーが白席（人間先手対戦相手は黒席に JOIN する）
		g = othelloNewGame(gameID, "", req.WorldID)
		g.WhiteUID = uid
	} else {
		// CPU 先手 or 通常対戦: オーナーが黒席
		g = othelloNewGame(gameID, uid, req.WorldID)
	}
	g.GameNo = othelloNextGameNo(ctx, nk)
	g.IsCpu = req.IsCpu
	g.CpuColor = cpuColor
	// ブロック盤面の配置位置（ワールド中心付近に固定）
	g.BoardGX = 504
	g.BoardGZ = 504
	// 表示名・username・認証フラグをキャッシュに読み込み（以降の list/history で cache-only で参照可）
	cacheDN(ctx, nk, uid)
	computeAuthFlags(ctx, nk, uid)
	// CPU 対戦ゲームのコメントはサーバ側で固定フォーマット（「〇〇のCPU」、CPU 識別名あれば末尾に付与）
	if g.IsCpu {
		ownerName := ""
		if v, ok := displayNameCache.Load(uid); ok {
			ownerName = v.(string)
		}
		if ownerName == "" {
			if v, ok := usernameCache.Load(uid); ok {
				ownerName = v.(string)
			}
		}
		// 識別名は ASCII printable に制限し、最大 64 文字に切り詰める (DOS 防御)。
		// 作成者の席 (cpuColor=1 → 黒、cpuColor=2 → 白) に CPU 識別名を割り当てる。
		ownerCpuName := sanitizeCpuName(req.CpuName)
		if cpuColor == 2 {
			g.WhiteCpuName = ownerCpuName
		} else {
			g.BlackCpuName = ownerCpuName
		}
		g.Comment = ownerName + "のCPU"
		if ownerCpuName != "" {
			g.Comment += " " + ownerCpuName
		}
	}
	othelloGames.Store(gameID, g)

	logf("othello create: gameId=%s black=%s%s white=%s%s worldId=%d board=(%d,%d) isCpu=%v cpuColor=%d blackCpuName=%q whiteCpuName=%q\n",
		gameID, shortSID(g.BlackUID), dn(g.BlackUID), shortSID(g.WhiteUID), dn(g.WhiteUID),
		req.WorldID, g.BoardGX, g.BoardGZ, g.IsCpu, g.CpuColor, g.BlackCpuName, g.WhiteCpuName)

	// 盤面ブロックを配置（初期盤面＝緑60マス+石4つ）
	worldMatchMu.Lock()
	matchID := worldMatchIDs[req.WorldID]
	worldMatchMu.Unlock()
	// 3D画面にオセロの盤面をブロックで置く処理はコメントアウト（2D盤面のみ）
	// if matchID != "" {
	// 	othelloFrameSignal(ctx, nk, g, matchID)
	// 	othelloBlockSignal(ctx, nk, g, matchID)
	// }
	_ = matchID

	// 購読者にゲーム一覧を配信（履歴更新なし）
	othelloListBroadcast(ctx, nk, req.WorldID, false)

	resp := othelloGameResponse(g)
	out, _ := json.Marshal(resp)
	return string(out), nil
}

// rpcOthelloJoin は待機中のオセロゲームに参加する（watch=true で観戦取得、状態変更なし）
func rpcOthelloJoin(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcOthelloJoin")()
	uid, ok := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if !ok || uid == "" {
		return "", runtime.NewError("authentication required", 7)
	}

	var req struct {
		GameID  string `json:"gameId"`
		Watch   bool   `json:"watch"`
		WithCpu bool   `json:"withCpu"` // 自分のシリアル CPU で参加（CPU vs CPU 対戦）
		CpuName string `json:"cpuName"` // joiner 側 CPU の +VE 識別名（withCpu=true のときのみ意味あり）
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil || req.GameID == "" {
		return "", runtime.NewError("gameId required", 3) // INVALID_ARGUMENT
	}

	v, ok := othelloGames.Load(req.GameID)
	if !ok {
		return "", runtime.NewError("game not found", 5) // NOT_FOUND
	}
	g := v.(*OthelloGame)

	// 観戦モード: 状態を変更せず現在盤面を返すだけ
	if req.Watch {
		resp := othelloGameResponse(g)
		out, _ := json.Marshal(resp)
		return string(out), nil
	}

	if g.Status != "waiting" {
		return "", runtime.NewError("game already started or finished", 9) // FAILED_PRECONDITION
	}
	// オーナーは対局席に座れない（通常ゲームの自己対戦禁止、CPU 対戦ゲームの観戦専念）
	if g.BlackUID == uid || g.WhiteUID == uid {
		return "", runtime.NewError("cannot join own game", 3)
	}

	// 空いている席に着席する。CPU 対戦の CpuColor=2 ではオーナーが白席なので joiner は黒席へ
	var joinerColor int8
	if g.WhiteUID == "" {
		g.WhiteUID = uid
		joinerColor = 2
	} else if g.BlackUID == "" {
		g.BlackUID = uid
		joinerColor = 1
	} else {
		return "", runtime.NewError("game already full", 9)
	}
	// シリアル CPU で参加する場合は joiner 席のビットを CpuColor に立てる (CPU vs CPU 対戦に昇格)。
	// 識別名は joiner の席に割り当てる。
	if req.WithCpu {
		g.CpuColor |= joinerColor
		g.IsCpu = true
		joinerCpuName := sanitizeCpuName(req.CpuName)
		if joinerColor == 1 {
			g.BlackCpuName = joinerCpuName
		} else {
			g.WhiteCpuName = joinerCpuName
		}
	}
	g.Status = "playing"

	// 表示名・username・認証フラグをキャッシュに読み込み
	cacheDN(ctx, nk, uid)
	computeAuthFlags(ctx, nk, uid)

	logf("othello join: gameId=%s joiner=%s%s black=%s white=%s cpuColor=%d\n",
		g.GameID, shortSID(uid), dn(uid), shortSID(g.BlackUID), shortSID(g.WhiteUID), g.CpuColor)

	// 内蔵 CPU (ひよこ等) がオーナーの場合は通知を送らない (存在しないユーザなので Notification 失敗)。
	// 代わりに (a) ロビーに新しい hiyoko 待機ゲームを補充、(b) CPU の初手 (黒なので先手) をスケジュール。
	if isCpuUID(g.BlackUID) {
		go ensureHiyokoWaitingGame(context.Background(), nk, g.WorldID)
		go scheduleCpuMove(nk, g.GameID)
	} else {
		// オーナーへ参加通知を送信（DB永続化）。
		// 通常対戦・CPU 対戦(先手) ではオーナーは黒席、CPU 対戦(後手) ではオーナーは白席。
		ownerUID := g.BlackUID
		if g.IsCpu && g.CpuColor == 2 {
			ownerUID = g.WhiteUID
		}
		// 仕様書 docs/20 ⭐️通知 参照
		opponentName := ""
		if v, ok := displayNameCache.Load(uid); ok {
			opponentName = v.(string)
		}
		if opponentName == "" {
			if v, ok := usernameCache.Load(uid); ok {
				opponentName = v.(string)
			}
		}
		notifContent := map[string]interface{}{
			"gameNo":       g.GameNo,
			"opponentName": opponentName,
		}
		if err := nk.NotificationSend(ctx, ownerUID, "対戦相手が見つかりました", notifContent, CodeOthelloJoined, uid, true); err != nil {
			logf("othello join: NotificationSend failed gameId=%s owner=%s err=%v\n", g.GameID, shortSID(ownerUID), err)
		}
	}

	// 両者に配信（join は履歴更新なし）
	othelloSignalBroadcast(ctx, nk, g)
	othelloListBroadcast(ctx, nk, g.WorldID, false)

	resp := othelloGameResponse(g)
	out, _ := json.Marshal(resp)
	return string(out), nil
}

// rpcOthelloMove はオセロで石を置く
func rpcOthelloMove(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcOthelloMove")()
	uid, ok := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if !ok || uid == "" {
		return "", runtime.NewError("authentication required", 7)
	}

	var req struct {
		GameID string `json:"gameId"`
		Row    int    `json:"row"`
		Col    int    `json:"col"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil {
		return "", runtime.NewError("invalid request", 3)
	}

	v, ok := othelloGames.Load(req.GameID)
	if !ok {
		return "", runtime.NewError("game not found", 5)
	}
	g := v.(*OthelloGame)

	// ターン確認
	if (g.Turn == 1 && uid != g.BlackUID) || (g.Turn == 2 && uid != g.WhiteUID) {
		return "", runtime.NewError("not your turn", 9)
	}

	flips, err := othelloApplyMove(g, req.Row, req.Col)
	if err != nil {
		return "", runtime.NewError(err.Error(), 3)
	}

	logf("othello move: gameId=%s uid=%s%s (%d,%d) flips=%d\n", g.GameID, shortSID(uid), dn(uid), req.Row, req.Col, len(flips))

	// 終局時はゲームをクリーンアップ予約（少し遅延してブロック削除＆ゲーム削除）
	if g.Status == "finished" {
		othelloSaveHistory(ctx, nk, g, "normal")
		boardGX, boardGZ, worldID := g.BoardGX, g.BoardGZ, g.WorldID
		gameID := g.GameID
		go func() {
			time.Sleep(60 * time.Second)
			othelloClearBlocks(context.Background(), nk, boardGX, boardGZ, worldID)
			othelloGames.Delete(gameID)
		}()
	}

	// 両者に配信（終局時は履歴更新を伴う）
	othelloSignalBroadcast(ctx, nk, g)
	if g.Status == "finished" {
		othelloListBroadcast(ctx, nk, g.WorldID, true)
	}

	// 次の手番が内蔵 CPU なら scheduleCpuMove をトリガー (reversi_cpu.go)。
	// CPU 対戦ゲーム (black=人間, white=cpu:xxx) の人間着手後に発火する。
	if g.Status == "playing" {
		nextUID := g.BlackUID
		if g.Turn == 2 {
			nextUID = g.WhiteUID
		}
		if isCpuUID(nextUID) {
			go scheduleCpuMove(nk, g.GameID)
		}
	}

	// 裏返し情報も含めて返す
	resp := othelloGameResponse(g)
	flipsInts := make([]int, len(flips))
	copy(flipsInts, flips)
	resp["flipped"] = flipsInts
	out, _ := json.Marshal(resp)
	return string(out), nil
}

// rpcOthelloResign はオセロで投了する
func rpcOthelloCancel(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcOthelloCancel")()
	uid, ok := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if !ok || uid == "" {
		return "", runtime.NewError("authentication required", 7)
	}

	var req struct {
		GameID string `json:"gameId"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil || req.GameID == "" {
		return "", runtime.NewError("gameId required", 3)
	}

	v, ok := othelloGames.Load(req.GameID)
	if !ok {
		return "", runtime.NewError("game not found", 5)
	}
	g := v.(*OthelloGame)
	if g.Status != "waiting" {
		return "", runtime.NewError("game not in waiting state", 9)
	}
	// オーナーは BlackUID か WhiteUID のどちらか（CPU 対戦後手では WhiteUID）
	if uid != g.BlackUID && uid != g.WhiteUID {
		return "", runtime.NewError("only the creator can cancel", 3)
	}

	worldID := g.WorldID
	boardGX, boardGZ := g.BoardGX, g.BoardGZ
	gameID := g.GameID

	logf("othello cancel: gameId=%s uid=%s%s\n", gameID, shortSID(uid), dn(uid))

	// ブロック盤面を即座に削除
	othelloClearBlocks(ctx, nk, boardGX, boardGZ, worldID)
	othelloGames.Delete(gameID)

	// 購読者にゲーム一覧を配信（キャンセルは履歴更新なし）
	othelloListBroadcast(ctx, nk, worldID, false)

	return "{}", nil
}

// rpcOthelloInvite は待機中ゲームのオーナーから指定ユーザへ招待通知を送る
// - オーナーのみ呼び出し可
// - ゲームが "waiting" 状態であること
// - 対象ユーザが進行中の別ゲームに参加中なら拒否（inGame）
// - 直近 OthelloInviteCooldownSec 以内の同一(inviter,target)は拒否（cooldown）
func rpcOthelloInvite(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcOthelloInvite")()
	uid, ok := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if !ok || uid == "" {
		return "", runtime.NewError("authentication required", 7)
	}

	var req struct {
		GameID   string `json:"gameId"`
		TargetID string `json:"targetId"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil || req.GameID == "" || req.TargetID == "" {
		return "", runtime.NewError("gameId and targetId required", 3)
	}
	if req.TargetID == uid {
		return "", runtime.NewError("cannot invite yourself", 3)
	}

	v, ok := othelloGames.Load(req.GameID)
	if !ok {
		return "", runtime.NewError("game not found", 5)
	}
	g := v.(*OthelloGame)
	// オーナーのみ招待可。ただし内蔵 CPU ゲーム (ひよこ等、BlackUID = "cpu:xxx") は
	// 常駐の公共ゲームなので誰でも招待を出せるようにする。
	// 自作 CPU 対戦 (CpuColor=2) ではオーナーが白席なので両席をチェック。
	if !g.IsCpu && g.BlackUID != uid && g.WhiteUID != uid {
		return "", runtime.NewError("only the creator can invite", 3)
	}
	if g.Status != "waiting" {
		return "", runtime.NewError("game not in waiting state", 9)
	}

	// 対象ユーザが進行中の別ゲームに参加中か確認
	inGame := false
	othelloGames.Range(func(_, val interface{}) bool {
		og := val.(*OthelloGame)
		if og.Status != "finished" && (og.BlackUID == req.TargetID || og.WhiteUID == req.TargetID) {
			inGame = true
			return false
		}
		return true
	})
	if inGame {
		return "", runtime.NewError("target is already in a game", 9)
	}

	// クールダウンチェック
	key := uid + ":" + req.TargetID
	if v, ok := othelloInviteCooldown.Load(key); ok {
		last := v.(time.Time)
		if since := time.Since(last); since < time.Duration(OthelloInviteCooldownSec)*time.Second {
			remain := int((time.Duration(OthelloInviteCooldownSec)*time.Second - since).Seconds()) + 1
			return "", runtime.NewError(fmt.Sprintf("cooldown: %ds remaining", remain), 9)
		}
	}

	// 招待者表示名を解決
	cacheDN(ctx, nk, uid)
	inviterName := ""
	if v, ok := displayNameCache.Load(uid); ok {
		inviterName = v.(string)
	}
	if inviterName == "" {
		if v, ok := usernameCache.Load(uid); ok {
			inviterName = v.(string)
		}
	}

	notifContent := map[string]interface{}{
		"gameNo":      g.GameNo,
		"gameId":      g.GameID,
		"inviterName": inviterName,
		"inviterUid":  uid,
	}
	// 内蔵 CPU ゲーム (ひよこ等) は対戦相手が CPU であることをクライアントに伝える。
	// クライアント側の招待トーストはこれを見て「ひよこ(3歳)と対戦しませんか？」の文言に切替える。
	if g.IsCpu && isCpuUID(g.BlackUID) {
		notifContent["cpuUid"] = g.BlackUID
		notifContent["cpuName"] = cpuDisplayName(g.BlackUID)
	}
	if err := nk.NotificationSend(ctx, req.TargetID, "オセロに招待されました", notifContent, CodeOthelloInvite, uid, true); err != nil {
		logf("othello invite: NotificationSend failed gameId=%s target=%s err=%v\n", g.GameID, shortSID(req.TargetID), err)
		return "", runtime.NewError("failed to send invite", 13)
	}

	othelloInviteCooldown.Store(key, time.Now())
	logf("othello invite: gameId=%s inviter=%s%s target=%s\n", g.GameID, shortSID(uid), dn(uid), shortSID(req.TargetID))

	return "{}", nil
}

// rpcOthelloInviteReject は招待を受けたユーザが NO を押したときにオーナーへ拒否通知を送る
func rpcOthelloInviteReject(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcOthelloInviteReject")()
	uid, ok := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if !ok || uid == "" {
		return "", runtime.NewError("authentication required", 7)
	}

	var req struct {
		InviterUID string `json:"inviterUid"`
		GameNo     int64  `json:"gameNo"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil || req.InviterUID == "" {
		return "", runtime.NewError("inviterUid required", 3)
	}

	// 拒否者表示名を解決
	cacheDN(ctx, nk, uid)
	rejecterName := ""
	if v, ok := displayNameCache.Load(uid); ok {
		rejecterName = v.(string)
	}
	if rejecterName == "" {
		if v, ok := usernameCache.Load(uid); ok {
			rejecterName = v.(string)
		}
	}

	notifContent := map[string]interface{}{
		"gameNo":       req.GameNo,
		"rejecterName": rejecterName,
	}
	if err := nk.NotificationSend(ctx, req.InviterUID, "オセロ招待が断られました", notifContent, CodeOthelloInviteRejected, uid, true); err != nil {
		logf("othello invite reject: NotificationSend failed inviter=%s err=%v\n", shortSID(req.InviterUID), err)
		return "", runtime.NewError("failed to send reject", 13)
	}

	logf("othello invite reject: inviter=%s rejecter=%s%s gameNo=%d\n", shortSID(req.InviterUID), shortSID(uid), dn(uid), req.GameNo)
	return "{}", nil
}

// rpcOthelloComment は待機中ゲームのコメント列を更新する（ロビー購読者に配信）
// 呼び出し権は作成者（black）のみ。text はクライアント整形済み文字列。
func rpcOthelloComment(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcOthelloComment")()
	uid, ok := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if !ok || uid == "" {
		return "", runtime.NewError("authentication required", 7)
	}

	var req struct {
		GameID string `json:"gameId"`
		Text   string `json:"text"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil || req.GameID == "" {
		return "", runtime.NewError("gameId required", 3)
	}

	v, ok := othelloGames.Load(req.GameID)
	if !ok {
		return "", runtime.NewError("game not found", 5)
	}
	g := v.(*OthelloGame)
	if g.Status != "waiting" {
		return "", runtime.NewError("game not in waiting state", 9)
	}
	if uid != g.BlackUID {
		return "", runtime.NewError("only the creator can set comment", 3)
	}

	g.Comment = sanitizeText(truncateRunes(req.Text, 200))
	othelloSignalBroadcast(ctx, nk, g)
	return "{}", nil
}

func rpcOthelloResign(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcOthelloResign")()
	uid, ok := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	if !ok || uid == "" {
		return "", runtime.NewError("authentication required", 7)
	}

	var req struct {
		GameID string `json:"gameId"`
	}
	if err := json.Unmarshal([]byte(payload), &req); err != nil || req.GameID == "" {
		return "", runtime.NewError("gameId required", 3)
	}

	v, ok := othelloGames.Load(req.GameID)
	if !ok {
		return "", runtime.NewError("game not found", 5)
	}
	g := v.(*OthelloGame)
	if g.Status != "playing" {
		return "", runtime.NewError("game not in playing state", 9)
	}
	if uid != g.BlackUID && uid != g.WhiteUID {
		return "", runtime.NewError("not a player in this game", 3)
	}

	othelloResign(g, uid)
	othelloSaveHistory(ctx, nk, g, "resign")

	logf("othello resign: gameId=%s uid=%s%s winner=%d\n", g.GameID, shortSID(uid), dn(uid), g.Winner)

	// クリーンアップ（遅延してブロック削除＆ゲーム削除）
	boardGX, boardGZ, worldID := g.BoardGX, g.BoardGZ, g.WorldID
	gameID := g.GameID
	go func() {
		time.Sleep(60 * time.Second)
		othelloClearBlocks(context.Background(), nk, boardGX, boardGZ, worldID)
		othelloGames.Delete(gameID)
	}()

	othelloSignalBroadcast(ctx, nk, g)
	// 投了で履歴更新
	othelloListBroadcast(ctx, nk, g.WorldID, true)

	resp := othelloGameResponse(g)
	out, _ := json.Marshal(resp)
	return string(out), nil
}

// rpcOthelloHistory は全プレイヤー共有の対戦履歴を返す
func rpcOthelloHistory(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
	defer prof("rpcOthelloHistory")()

	objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
		Collection: "othello_history", Key: "history", UserID: systemUserID,
	}})
	if err != nil {
		return "[]", nil
	}
	if len(objs) == 0 {
		return "[]", nil
	}

	var stored struct {
		Records []json.RawMessage `json:"records"`
	}
	if err := json.Unmarshal([]byte(objs[0].Value), &stored); err != nil {
		return "[]", nil
	}
	out, _ := json.Marshal(stored.Records)
	return string(out), nil
}

// InitModule は Nakama プラグインのエントリポイント
func InitModule(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, initializer runtime.Initializer) error {
	// バリデーション設定の読み込み（runtime.env から）
	initValidationConfig(ctx)

	// pprof サーバ (ポート6060)
	go func() {
		logger.Info("pprof server starting on :6060")
		if err := http.ListenAndServe(":6060", nil); err != nil {
			logger.Error("pprof server error: %v", err)
		}
	}()

	// google_id の UNIQUE 制約を部分インデックスに変換（Nakama 初期マイグレーションとの互換）
	// 空文字の重複を許可しないと google_id = '' への UPDATE（紐付け解除）が SQLSTATE 23505 で失敗する
	// 初期マイグレーションではテーブル制約として作られるため ALTER TABLE で落とす
	{
		const constraint = "users_google_id_key"
		if _, err := db.ExecContext(ctx,
			"ALTER TABLE users DROP CONSTRAINT IF EXISTS "+constraint); err != nil {
			logger.Warn("InitModule: drop google_id constraint: %v", err)
		}
		if _, err := db.ExecContext(ctx,
			"DROP INDEX IF EXISTS "+constraint); err != nil {
			logger.Warn("InitModule: drop google_id index: %v", err)
		}
		if _, err := db.ExecContext(ctx,
			"CREATE UNIQUE INDEX IF NOT EXISTS "+constraint+
				" ON users (google_id) WHERE google_id != ''"); err != nil {
			logger.Warn("InitModule: create partial google_id index: %v", err)
		}
	}

	// グローバル NakamaModule 参照を設定（World.getChunk の遅延ロード用）
	globalNK = nk

	// オセロゲーム番号カウンタを復元
	othelloLoadGameNoSeq(ctx, nk)

	// ワールド定義を Storage から復元
	loadWorldsMeta(ctx, nk, logger)

	// デフォルトワールドが未作成なら作成
	if getWorld(defaultWorldID) == nil {
		w := createWorld(defaultWorldID, defaultChunkCount, defaultChunkCount)
		w.Name = "main"
		if nextWorldID <= defaultWorldID { nextWorldID = defaultWorldID + 1 }
		saveWorldsMeta(ctx, nk)
	}
	// デフォルトワールドの名前を常に最新に更新
	if w := getWorld(defaultWorldID); w != nil && w.Name != "main" {
		w.Name = "main"
		saveWorldsMeta(ctx, nk)
	}
	defaultWorld = getWorld(defaultWorldID)

	// ひよこ(3歳) の待機中ゲームをデフォルトワールドに配置（ロビー常時表示用）。
	// 詳細は reversi_cpu.go / docs/reversi/70-実装計画-内蔵CPU.md 参照。
	ensureHiyokoWaitingGame(ctx, nk, defaultWorldID)

	// 旧フォーマットからのマイグレーション（ground_table キーが残っている場合、デフォルトワールドのみ）
	w := defaultWorld
	loadedChunks := 0
	{
		// ワールド0のチャンクが1つでも新キーで存在するか確認
		objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
			Collection: groundCollection,
			Key:        chunkStorageKey(0, 0, 0),
			UserID:     systemUserID,
		}})
		if err == nil && len(objs) > 0 { loadedChunks = 1 }
	}
	if loadedChunks == 0 {
		objs, err := nk.StorageRead(ctx, []*runtime.StorageRead{{
			Collection: groundCollection,
			Key:        "ground_table",
			UserID:     systemUserID,
		}})
		if err == nil && len(objs) > 0 {
			const oldSize = 100
			// 新フォーマット (6バイト/セル, 100x100)
			var newData struct {
				Table []int `json:"table"`
			}
			if err := json.Unmarshal([]byte(objs[0].Value), &newData); err == nil && len(newData.Table) == oldSize*oldSize*6 {
				for gx := 0; gx < oldSize; gx++ {
					for gz := 0; gz < oldSize; gz++ {
						i := (gx*oldSize + gz) * 6
						cx := gx / chunkSize
						cz := gz / chunkSize
						lx := gx % chunkSize
						lz := gz % chunkSize
						ch := w.getChunk(cx, cz)
						ch.cells[lx][lz] = blockData{
							BlockID: uint16(newData.Table[i]) | uint16(newData.Table[i+1])<<8,
							R: uint8(newData.Table[i+2]), G: uint8(newData.Table[i+3]),
							B: uint8(newData.Table[i+4]), A: uint8(newData.Table[i+5]),
						}
					}
				}
				logger.Info("Migrated old ground_table (100x100) to chunk format")
				for cx := 0; cx < w.ChunkCountX; cx++ {
					for cz := 0; cz < w.ChunkCountZ; cz++ {
						ch := w.getChunk(cx, cz)
						ch.calcHash()
						markChunkDirty(w.ID, cx, cz)
					}
				}
				flushDirtyChunks(ctx, nk, logger)
			} else {
				// 旧旧フォーマット (blockIDのみ uint16 x 10000)
				var oldData struct {
					Table []uint16 `json:"table"`
				}
				if err2 := json.Unmarshal([]byte(objs[0].Value), &oldData); err2 == nil && len(oldData.Table) == oldSize*oldSize {
					for gx := 0; gx < oldSize; gx++ {
						for gz := 0; gz < oldSize; gz++ {
							cx := gx / chunkSize
							cz := gz / chunkSize
							lx := gx % chunkSize
							lz := gz % chunkSize
							ch := w.getChunk(cx, cz)
							ch.cells[lx][lz] = blockData{BlockID: oldData.Table[gx*oldSize+gz], R: 51, G: 102, B: 255, A: 255}
						}
					}
					logger.Info("Migrated old ground_table (100x100, blockID only) to chunk format")
					for cx := 0; cx < w.ChunkCountX; cx++ {
						for cz := 0; cz < w.ChunkCountZ; cz++ {
							ch := w.getChunk(cx, cz)
							ch.calcHash()
							markChunkDirty(w.ID, cx, cz)
						}
					}
					flushDirtyChunks(ctx, nk, logger)
				}
			}
		}
	}

	if loadedChunks > 0 {
		logger.Info("ground_table loaded: %d chunks", loadedChunks)
	}

	// 同接履歴の復元（過去10日分）と記録
	if err := startCcuRecorder(ctx, nk, logger, initializer); err != nil {
		return err
	}

	// 累計ログインカウンターをDBから復元
	loadLoginCounter(ctx, nk, logger)

	// AI の NPC（部屋の match を作る前に設定する）
	initNpcAI(ctx, nk)
	// 地面を文章で敷く案（GROUND_AI_ENABLED で有効にする）
	initGroundPlan(ctx, nk)

	if err := initializer.RegisterMatch("world", func(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule) (runtime.Match, error) {
		return &worldMatch{}, nil
	}); err != nil {
		return err
	}
	// RPC レート制限（ユーザーごと）とログイン必須の検査を全 RPC に適用する
	rl := initRpcRateLimiter()

	rpcs := []struct {
		name string
		fn   func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, string) (string, error)
	}{
		{"getServerInfo", rpcGetServerInfo},
		{"getWorldMatch", rpcGetWorldMatch},
		{"ping", rpcPing},
		{"getGroundTable", rpcGetGroundTable},
		{"getGroundChunk", rpcGetGroundChunk},
		{"syncChunks", rpcSyncChunks},
		{"getPlayerCount", rpcGetPlayerCount},
		{"profileStart", requireAdminOrDev(rpcProfileStart)},
		{"profileStop", requireAdminOrDev(rpcProfileStop)},
		{"profileDump", requireAdminOrDev(rpcProfileDump)},
		{"updateDisplayName", rpcUpdateDisplayName},
		{"getDisplayNames", rpcGetDisplayNames},
		{"getBookmarks", rpcGetBookmarks},
		{"saveBookmarks", rpcSaveBookmarks},
		{"getWorldList", rpcGetWorldList},
		{"createRoom", rpcCreateRoom},
		{"getRoomLimits", rpcGetRoomLimits},
		{"deleteRoom", rpcDeleteRoom},
		{"listOnlinePlayers", rpcListOnlinePlayers},
		{"linkGoogleByCode", rpcLinkGoogleByCode},
		{"unlinkGoogle", rpcUnlinkGoogle},
		{"detachDevice", rpcDetachDevice},
		{"registerDeviceInfo", rpcRegisterDeviceInfo},
		{"getAccountStatus", rpcGetAccountStatus},
		{"getInitialAvatarIndex", rpcGetInitialAvatarIndex},
		{"getRecentChat", rpcGetRecentChat},
		{"getNpcs", rpcGetNpcs},
		{"getTreasures", rpcGetTreasures},
		{"getScenery", rpcGetScenery},
		{"getGroundTiles", rpcGetGroundTiles},
		{"setGroundTiles", rpcSetGroundTiles},
		{"fillGroundTiles", rpcFillGroundTiles},
		{"undoGroundTiles", rpcUndoGroundTiles},
		{"planGround", rpcPlanGround},
		{"claimTreasure", rpcClaimTreasure},
		{"getGold", rpcGetGold},
		{"othelloCreate", rpcOthelloCreate},
		{"othelloJoin", rpcOthelloJoin},
		{"othelloMove", rpcOthelloMove},
		{"othelloResign", rpcOthelloResign},
		{"othelloCancel", rpcOthelloCancel},
		{"othelloComment", rpcOthelloComment},
		{"othelloHistory", rpcOthelloHistory},
		{"othelloInvite", rpcOthelloInvite},
		{"othelloInviteReject", rpcOthelloInviteReject},
	}
	for _, r := range rpcs {
		if err := initializer.RegisterRpc(r.name, requireUser(withRateLimit(rl, r.fn))); err != nil {
			return err
		}
	}

	// テスト用 RPC（ENABLE_TEST_RPC=true 時のみ）
	env, _ := ctx.Value(runtime.RUNTIME_CTX_ENV).(map[string]string)
	if env["ENABLE_TEST_RPC"] == "true" {
		logger.Info("Test RPCs enabled (ENABLE_TEST_RPC=true)")
		if err := initializer.RegisterRpc("deleteUsers", requireUser(withRateLimit(rl, rpcDeleteUsers))); err != nil {
			return err
		}
	}

	// Google の ID トークンの宛先 (aud) を確かめる。標準の Google ログインと連携の両方 (google_aud.go)
	if err := registerGoogleAudienceHooks(initializer); err != nil {
		return err
	}

	// 使っていない標準の認証と連携 (カスタム ID・メール・Apple など) を閉じる (auth_guard.go)
	if err := registerUnusedAuthGuards(initializer, env); err != nil {
		return err
	}

	// 利用者からの保存 API の書き込みと削除を断る
	if err := registerStorageGuard(initializer); err != nil {
		return err
	}

	// 表示名バリデーション（updateAccount のフック）
	if err := initializer.RegisterBeforeUpdateAccount(func(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, in *api.UpdateAccountRequest) (*api.UpdateAccountRequest, error) {
		if in.DisplayName != nil {
			dn := in.DisplayName.Value
			if strings.TrimSpace(dn) == "" {
				return nil, runtime.NewError("display name must not be empty", 3) // INVALID_ARGUMENT
			}
			for _, r := range dn {
				if unicode.IsControl(r) {
					return nil, runtime.NewError("display name must not contain control characters", 3)
				}
			}
		}
		return in, nil
	}); err != nil {
		return err
	}

	// ログイン検知（カスタム認証 — 後方互換）
	if err := initializer.RegisterAfterAuthenticateCustom(func(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, out *api.Session, in *api.AuthenticateCustomRequest) error {
		uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
		cacheDN(ctx, nk, uid)
		logf("rcv login/custom uid=%s%s\n", shortSID(uid), dn(uid))
		return nil
	}); err != nil {
		return err
	}

	// ログイン検知（デバイス認証）
	if err := initializer.RegisterAfterAuthenticateDevice(func(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, out *api.Session, in *api.AuthenticateDeviceRequest) error {
		uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
		cacheDN(ctx, nk, uid)
		logf("rcv login/device uid=%s%s\n", shortSID(uid), dn(uid))
		return nil
	}); err != nil {
		return err
	}

	// ログアウト（セッション切断）検知
	if err := initializer.RegisterEventSessionEnd(func(ctx context.Context, logger runtime.Logger, evt *api.Event) {
		uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
		displayName := dn(uid)
		displayNameCache.Delete(uid)
		if sid, ok := ctx.Value(runtime.RUNTIME_CTX_SESSION_ID).(string); ok {
			forgetSessionLoginTime(sid)
		}
		logf("rcv logout uid=%s%s\n", shortSID(uid), displayName)
	}); err != nil {
		return err
	}

	logger.Info("server_info module loaded (world=%dx%d, chunk=%dx%d, %dx%d chunks)", defaultWorld.worldSize(), defaultWorld.worldSize(), chunkSize, chunkSize, defaultWorld.ChunkCountX, defaultWorld.ChunkCountZ)
	return nil
}
