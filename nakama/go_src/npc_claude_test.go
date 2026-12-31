package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/heroiclabs/nakama-common/runtime"
)

type npcFakeReply struct {
	status int
	body   string
}

const npcErrBody = `{"type":"error","error":{"type":"some_error","message":"だめ"}}`

// npcSequenceAPI は呼ばれるたびに replies を順に返す (最後のものは繰り返す)。受けた要求も記録する
func npcSequenceAPI(t *testing.T, replies ...npcFakeReply) (npcResponder, *[]*http.Request) {
	t.Helper()
	got := &[]*http.Request{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		rep := replies[min(len(*got), len(replies)-1)]
		*got = append(*got, r)
		w.WriteHeader(rep.status)
		_, _ = io.WriteString(w, rep.body)
	}))
	t.Cleanup(srv.Close)
	return newNpcResponder("test-key", srv.URL), got
}

func TestNpcResponder_SendsRequiredHeaders(t *testing.T) {
	respond, got := npcSequenceAPI(t, npcFakeReply{200, npcOKBody})
	if _, err := respond(context.Background(), &npcShiro, nil); err != nil {
		t.Fatal(err)
	}
	r := (*got)[0]
	if r.Method != http.MethodPost || r.URL.Path != "/v1/messages" {
		t.Errorf("要求先: %s %s", r.Method, r.URL.Path)
	}
	want := map[string]string{"X-Api-Key": "test-key", "Anthropic-Version": "2026-10-21", "Content-Type": "application/json"}
	for k, v := range want {
		if r.Header.Get(k) != v {
			t.Errorf("%s: got %q want %q", k, r.Header.Get(k), v)
		}
	}
}

func TestNpcResponder_RequestBody(t *testing.T) {
	respond, req := npcFakeAPI(t, 200, npcOKBody, 0)
	if _, err := respond(context.Background(), &npcShiro, nil); err != nil {
		t.Fatal(err)
	}
	if (*req)["max_tokens"] != float64(npcMaxTokens) || (*req)["system"] != npcShiro.systemPrompt() {
		t.Errorf("max_tokens / system: %v", *req)
	}
	if oc, _ := (*req)["output_config"].(map[string]any); oc["effort"] != "low" {
		t.Errorf("output_config: %v", (*req)["output_config"])
	}
	msgs, _ := (*req)["messages"].([]any)
	if len(msgs) != 1 {
		t.Fatalf("messages: %v", (*req)["messages"])
	}
	if m, _ := msgs[0].(map[string]any); m["role"] != "user" || m["content"] != npcPrompt(npcShiro.selfName, nil) {
		t.Errorf("messages[0]: %v", msgs[0])
	}
}

func TestNpcResponder_Retry(t *testing.T) {
	cases := []struct {
		name      string
		replies   []npcFakeReply
		wantCalls int
		wantErr   bool
	}{
		{"500 のあと成功", []npcFakeReply{{500, npcErrBody}, {200, npcOKBody}}, 2, false},
		{"529 のあと成功", []npcFakeReply{{529, npcErrBody}, {200, npcOKBody}}, 2, false},
		{"500 が続けば 1 回であきらめる", []npcFakeReply{{500, npcErrBody}}, 2, true},
		{"400 は再試行しない", []npcFakeReply{{400, npcErrBody}}, 1, true},
		{"401 は再試行しない", []npcFakeReply{{401, npcErrBody}}, 1, true},
		{"429 は再試行しない", []npcFakeReply{{429, npcErrBody}}, 1, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			respond, got := npcSequenceAPI(t, c.replies...)
			_, err := respond(context.Background(), &npcShiro, nil)
			if (err != nil) != c.wantErr || len(*got) != c.wantCalls {
				t.Errorf("回数=%d err=%v", len(*got), err)
			}
		})
	}
}

func TestNpcResponder_RetryStopsAtDeadline(t *testing.T) {
	respond, got := npcSequenceAPI(t, npcFakeReply{500, npcErrBody})
	ctx, cancel := context.WithTimeout(context.Background(), npcRetryWait/5)
	defer cancel()
	start := time.Now()
	_, err := respond(ctx, &npcShiro, nil)
	if !errors.Is(err, context.DeadlineExceeded) || len(*got) != 1 {
		t.Errorf("回数=%d err=%v", len(*got), err)
	}
	if d := time.Since(start); d >= npcRetryWait {
		t.Errorf("時間切れのあとも待っている: %v", d)
	}
}

func TestNpcResponder_RetriesConnectionError(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		if calls == 1 {
			panic(http.ErrAbortHandler) // 応答せずに接続を切る
		}
		_, _ = io.WriteString(w, npcOKBody)
	}))
	defer srv.Close()
	ans, err := newNpcResponder("test-key", srv.URL)(context.Background(), &npcShiro, nil)
	if err != nil || ans.text != "わーい！" || calls != 2 {
		t.Errorf("回数=%d ans=%+v err=%v", calls, ans, err)
	}
}

func TestNpcResponder_ErrorHasReasonButNoKey(t *testing.T) {
	respond, _ := npcSequenceAPI(t, npcFakeReply{400, npcErrBody})
	_, err := respond(context.Background(), &npcShiro, nil)
	if err == nil {
		t.Fatal("エラーになるはず")
	}
	for _, want := range []string{"400", "some_error", "だめ"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("%q がない: %v", want, err)
		}
	}
	if strings.Contains(err.Error(), "test-key") {
		t.Errorf("鍵が出ている: %v", err)
	}
}

func TestNpcResponder_NonJSONError(t *testing.T) {
	respond, _ := npcSequenceAPI(t, npcFakeReply{403, "<html>proxy</html>"})
	if _, err := respond(context.Background(), &npcShiro, nil); err == nil || !strings.Contains(err.Error(), "403") {
		t.Errorf("got %v", err)
	}
}

// 200 なら課金されている。本文が読めなくても費用の上限が効くよう、最悪の額を計上する
func TestNpcResponder_BrokenSuccessCountsWorstCase(t *testing.T) {
	bodies := map[string]string{
		"壊れた JSON": `{"content":[`,
		"大きすぎる本文":  `{"pad":"` + strings.Repeat("x", npcMaxResponseBytes) + `"}`,
	}
	for name, body := range bodies {
		t.Run(name, func(t *testing.T) {
			respond, got := npcSequenceAPI(t, npcFakeReply{200, body})
			ans, err := respond(context.Background(), &npcShiro, nil)
			if err == nil || ans.costNanoUSD != npcWorstCaseNanoUSD || len(*got) != 1 {
				t.Errorf("回数=%d 費用=%d err=%v", len(*got), ans.costNanoUSD, err)
			}
		})
	}
}

// Go の http.Client は転送先の別ホストにも x-api-key を送るため、転送に従わない
func TestNpcResponder_DoesNotFollowRedirect(t *testing.T) {
	leaked := false
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { leaked = true }))
	defer other.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	}))
	defer srv.Close()
	if _, err := newNpcResponder("test-key", srv.URL)(context.Background(), &npcShiro, nil); err == nil {
		t.Error("転送はエラーにする")
	}
	if leaked {
		t.Error("転送先へ要求を送った")
	}
}

// ── 費用の上限が効くこと ──

// 1 文字が最も長く (6 バイト) なる発言と名前で記憶を埋めても、入力は見積もり以下に収まる。
// 1 トークンは 1 バイト以上なので、バイト数を入力トークン数の上限とみなせる
func TestNpcPrompt_FitsWorstCaseEstimate(t *testing.T) {
	heard := make([]npcUtterance, npcMemoryMax)
	for i := range heard {
		heard[i] = npcUtterance{Name: strings.Repeat("<", 4000), Text: strings.Repeat("<", maxChatLen)}
	}
	if n := len(npcPrompt(npcKita.selfName, heard)) + max(len(npcShiro.systemPrompt()), len(npcKita.systemPrompt())); n > npcMaxInputTokens {
		t.Errorf("入力 %d バイトが見積もり %d を超える", n, npcMaxInputTokens)
	}
}

func TestMatchJoinAttempt_TruncatesDisplayName(t *testing.T) {
	ms := &matchState{PendingInit: map[string]*playerPos{}, PrevSIDs: map[string]string{}}
	p := npcFakeJoiner{npcFakePresence{uid: "u1"}}
	(&worldMatch{}).MatchJoinAttempt(context.Background(), npcNopLogger{}, nil, nil, nil, 0, ms, p,
		map[string]string{"dn": strings.Repeat("あ", 4000)})
	init := ms.PendingInit["s1"]
	if init == nil {
		t.Fatal("初期位置が保存されていない")
	}
	if n := len([]rune(init.DisplayName)); n != maxDisplayNameLen {
		t.Errorf("表示名の長さ: %d", n)
	}
}

func TestNpcResponder_MissingUsageCountsWorstCase(t *testing.T) {
	respond, _ := npcSequenceAPI(t, npcFakeReply{200, `{}`})
	if ans, err := respond(context.Background(), &npcShiro, nil); err == nil || ans.costNanoUSD != npcWorstCaseNanoUSD {
		t.Errorf("費用=%d err=%v", ans.costNanoUSD, err)
	}
}

// 要求が届いた後に切れた試行は、課金されたか分からないので多めに数える
func TestNpcResponder_LostConnectionCost(t *testing.T) {
	cases := []struct {
		name string
		lost int
		want int64
	}{
		{"1 回切れて成功", 1, npcWorstCaseNanoUSD + 1000*npcInputNanoUSD + 100*npcOutputNanoUSD},
		{"2 回とも切れる", 2, 2 * npcWorstCaseNanoUSD},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			calls := 0
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.Copy(io.Discard, r.Body)
				calls++
				if calls <= c.lost {
					panic(http.ErrAbortHandler)
				}
				_, _ = io.WriteString(w, npcOKBody)
			}))
			defer srv.Close()
			ans, err := newNpcResponder("test-key", srv.URL)(context.Background(), &npcShiro, nil)
			if ans.costNanoUSD != c.want || (err != nil) != (c.lost == 2) {
				t.Errorf("費用=%d want=%d err=%v", ans.costNanoUSD, c.want, err)
			}
		})
	}
}

func TestNpcResponder_UnreachableCostsNothing(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	srv.Close() // 接続そのものができない
	if ans, err := newNpcResponder("test-key", srv.URL)(context.Background(), &npcShiro, nil); err == nil || ans.costNanoUSD != 0 {
		t.Errorf("費用=%d err=%v", ans.costNanoUSD, err)
	}
}

type npcNopLogger struct{ runtime.Logger }

func (npcNopLogger) Info(string, ...interface{}) {}

type npcFakeJoiner struct{ npcFakePresence }

func (npcFakeJoiner) GetSessionId() string { return "s1" }
