// 地面の編集「文章で敷く」(docs/design/60-設計-地面の編集.md の段階 2) の試し。
// 例文を Claude Haiku に送り、「前・右」を正しく使えるか、返事の時間とトークン数を測る。
//
// 実際の API を呼ぶので、費用がかかる (全部を 1 回ずつで 0.01 ドルほど)。ふだんのテストには入れない。
//
//	go run . -dry                          # 送る文を見るだけ (API を呼ばない)
//	ANTHROPIC_API_KEY=... go run .         # 全部の例文を 1 回ずつ
//	ANTHROPIC_API_KEY=... go run . -only 前6,池3x3 -runs 3 -effort medium
//	ANTHROPIC_API_KEY=... go run . -system 別の指示文.txt -count next   # 指示文を変えて比べる
//
// 表は標準エラーに、1 件ずつの結果 (JSON) は標準出力に出す。
// サーバーと同じ要求を送るため、公式の SDK ではなく net/http で呼ぶ (nakama/go_src/npc_claude.go と同じ)。
package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	apiURL     = "https://api.anthropic.com/v1/messages"
	apiVersion = "2026-10-21" // npc_claude.go の npcAPIVersion と同じ
	model      = "claude-haiku-5-5"
	// 単価 (ナノドル/トークン)。npc_claude.go と同じ
	inputNanoUSD  = 100
	outputNanoUSD = 500
	// サーバーが待つ時間 (設計では NPC と同じ 10 秒)。これを超えた件数を数える
	serverTimeout    = 10 * time.Second
	maxResponseBytes = 1 << 20
)

//go:embed system_prompt.txt
var systemPrompt string

//go:embed schema.json
var schemaJSON []byte

type apiRequest struct {
	Model        string       `json:"model"`
	MaxTokens    int          `json:"max_tokens"`
	System       string       `json:"system"`
	OutputConfig outputConfig `json:"output_config"`
	Messages     []apiMessage `json:"messages"`
}

type outputConfig struct {
	Effort string       `json:"effort"`
	Format outputFormat `json:"format"`
}

type outputFormat struct {
	Type   string          `json:"type"`
	Schema json.RawMessage `json:"schema"`
}

type apiMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type apiResponse struct {
	Content []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
	StopReason string `json:"stop_reason"`
	Usage      struct {
		InputTokens  int64 `json:"input_tokens"`
		OutputTokens int64 `json:"output_tokens"`
	} `json:"usage"`
	Error struct {
		Type    string `json:"type"`
		Message string `json:"message"`
	} `json:"error"`
}

// result は例文 1 回分の結果
type result struct {
	ID       string     `json:"id"`
	Run      int        `json:"run"`
	Text     string     `json:"text"`
	Verdict  verdict    `json:"verdict"`
	Detail   string     `json:"detail,omitempty"`
	Millis   int64      `json:"ms"`
	Input    int64      `json:"input_tokens"`
	Output   int64      `json:"output_tokens"`
	Stop     string     `json:"stop_reason,omitempty"`
	Lines    []planLine `json:"lines"`
	Message  string     `json:"message,omitempty"`
	Touched  int        `json:"touched"`
	Changed  int        `json:"changed"`
	NanoUSD  int64      `json:"nano_usd"`
	HTTPCode int        `json:"http_status,omitempty"`
}

// userMessage は、今の地面と指示を 1 通にまとめる。
// 指示は JSON の文字列にする。< > と改行がエスケープされ、指示の中身で囲みを閉じられない。
func userMessage(c trialCase) (string, error) {
	text, err := json.Marshal(c.Text)
	if err != nil {
		return "", err
	}
	return "<ground>\n" + describeGround(c.Before) + "</ground>\n" +
		"持ち主の指示 (JSON の文字列):\n" + string(text), nil
}

type caller struct {
	http      *http.Client
	apiKey    string
	effort    string
	maxTokens int
	timeout   time.Duration
	system    string
	fromNext  bool // 「N 枚」を足元の隣から数える決まりで判定する
}

// call は例文を 1 回送り、結果を判定する。失敗しても、分かった所までを result に入れて返す
func (cl *caller) call(ctx context.Context, c trialCase, run int) result {
	res := result{ID: c.ID, Run: run, Text: c.Text, Verdict: verdictError, Lines: []planLine{}}
	content, err := userMessage(c)
	if err != nil {
		res.Detail = err.Error()
		return res
	}
	body, err := json.Marshal(apiRequest{
		Model:        model,
		MaxTokens:    cl.maxTokens,
		System:       cl.system,
		OutputConfig: outputConfig{Effort: cl.effort, Format: outputFormat{Type: "json_schema", Schema: schemaJSON}},
		Messages:     []apiMessage{{Role: "user", Content: content}},
	})
	if err != nil {
		res.Detail = err.Error()
		return res
	}
	ctx, cancel := context.WithTimeout(ctx, cl.timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, apiURL, bytes.NewReader(body))
	if err != nil {
		res.Detail = err.Error()
		return res
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Api-Key", cl.apiKey)
	req.Header.Set("Anthropic-Version", apiVersion)

	start := time.Now()
	resp, err := cl.http.Do(req)
	if err != nil {
		res.Millis = time.Since(start).Milliseconds()
		res.Detail = "通信の失敗: " + err.Error()
		return res
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	res.Millis = time.Since(start).Milliseconds()
	res.HTTPCode = resp.StatusCode
	if err != nil {
		res.Detail = "応答を読めない: " + err.Error()
		return res
	}
	var parsed apiResponse
	if err := json.Unmarshal(raw, &parsed); err != nil {
		res.Detail = "応答が JSON でない: " + err.Error()
		return res
	}
	if resp.StatusCode != http.StatusOK {
		res.Detail = fmt.Sprintf("HTTP %d %s: %s", resp.StatusCode, parsed.Error.Type, parsed.Error.Message)
		return res
	}
	res.Stop = parsed.StopReason
	res.Input, res.Output = parsed.Usage.InputTokens, parsed.Usage.OutputTokens
	res.NanoUSD = res.Input*inputNanoUSD + res.Output*outputNanoUSD
	// 形が保証されるのは end_turn のときだけ。refusal や max_tokens の案は使わない
	if parsed.StopReason != "end_turn" {
		res.Detail = "stop_reason が " + parsed.StopReason
		return res
	}
	p, err := lastTextAsPlan(parsed)
	if err != nil {
		res.Detail = err.Error()
		return res
	}
	v, detail, ap := judge(c, p, cl.fromNext)
	res.Verdict, res.Detail = v, detail
	res.Lines, res.Message = p.Lines, p.Message
	if res.Lines == nil {
		res.Lines = []planLine{}
	}
	res.Touched, res.Changed = ap.touched, ap.changed
	return res
}

// lastTextAsPlan は、最後の text ブロックを案として読む (前に thinking ブロックが付くことがある)
func lastTextAsPlan(resp apiResponse) (plan, error) {
	for i := len(resp.Content) - 1; i >= 0; i-- {
		if resp.Content[i].Type != "text" {
			continue
		}
		var p plan
		if err := json.Unmarshal([]byte(resp.Content[i].Text), &p); err != nil {
			return plan{}, fmt.Errorf("案が JSON でない: %w", err)
		}
		return p, nil
	}
	return plan{}, errors.New("text ブロックがない")
}

func main() {
	effort := flag.String("effort", "low", "output_config.effort (low / medium / high)")
	runs := flag.Int("runs", 1, "例文 1 つを何回送るか")
	only := flag.String("only", "", "送る例文の ID (カンマ区切り。空なら全部)")
	parallel := flag.Int("parallel", 3, "同時に送る数")
	maxTokens := flag.Int("max-tokens", 2048, "max_tokens")
	timeout := flag.Duration("timeout", 30*time.Second, "1 回を待つ時間")
	dry := flag.Bool("dry", false, "送る文を出すだけで、API を呼ばない")
	systemFile := flag.String("system", "", "指示文のファイル (空なら、組み込みの system_prompt.txt)")
	count := flag.String("count", "feet", "「N 枚」の数え方の決まり。feet: 足元のタイルから、next: 足元の隣から")
	flag.Parse()
	if *count != "feet" && *count != "next" {
		fmt.Fprintln(os.Stderr, "-count は feet か next です")
		os.Exit(2)
	}
	system := systemPrompt
	if *systemFile != "" {
		raw, err := os.ReadFile(*systemFile)
		if err != nil {
			fmt.Fprintln(os.Stderr, "指示文を読めません:", err)
			os.Exit(2)
		}
		system = string(raw)
	}

	cases, err := selectCases(trialCases(), *only)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	if *dry {
		printPrompts(system, cases)
		return
	}
	apiKey := os.Getenv("ANTHROPIC_API_KEY")
	if apiKey == "" {
		fmt.Fprintln(os.Stderr, "ANTHROPIC_API_KEY が未設定です")
		os.Exit(2)
	}
	cl := &caller{
		// 別ホストへの転送に X-Api-Key を付けないよう、転送には従わない
		http: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}},
		apiKey: apiKey, effort: *effort, maxTokens: *maxTokens, timeout: *timeout,
		system: system, fromNext: *count == "next",
	}
	ctx := context.Background()

	// 新しいスキーマは、初回だけ準備に時間がかかる。測る前に 1 回送って、別に記録する
	warm := cl.call(ctx, cases[0], 0)
	fmt.Fprintf(os.Stderr, "初回 (スキーマの準備を含む): %d ms、%s %s\n\n", warm.Millis, warm.Verdict, warm.Detail)
	if warm.HTTPCode != http.StatusOK {
		os.Exit(1)
	}

	results := runAll(ctx, cl, cases, *runs, *parallel)
	enc := json.NewEncoder(os.Stdout)
	for _, r := range results {
		if err := enc.Encode(r); err != nil {
			fmt.Fprintln(os.Stderr, "結果を書けません:", err)
		}
	}
	printTable(results)
	printSummary(results, *effort+" / count="+*count)
}

func selectCases(all []trialCase, only string) ([]trialCase, error) {
	if only == "" {
		return all, nil
	}
	byID := map[string]trialCase{}
	for _, c := range all {
		byID[c.ID] = c
	}
	var picked []trialCase
	for _, id := range strings.Split(only, ",") {
		c, ok := byID[strings.TrimSpace(id)]
		if !ok {
			return nil, fmt.Errorf("例文 %q はありません", id)
		}
		picked = append(picked, c)
	}
	return picked, nil
}

func printPrompts(system string, cases []trialCase) {
	fmt.Println("=== system ===")
	fmt.Println(system)
	for _, c := range cases {
		content, err := userMessage(c)
		if err != nil {
			fmt.Fprintln(os.Stderr, c.ID, err)
			continue
		}
		fmt.Printf("=== %s ===\n%s\n\n", c.ID, content)
	}
}

// runAll は例文を parallel 件ずつ送り、例文の順・回の順に並べて返す
func runAll(ctx context.Context, cl *caller, cases []trialCase, runs, parallel int) []result {
	type job struct {
		index int
		c     trialCase
		run   int
	}
	jobs := make(chan job)
	results := make([]result, len(cases)*runs)
	var wg sync.WaitGroup
	for w := 0; w < max(parallel, 1); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs {
				results[j.index] = cl.call(ctx, j.c, j.run)
			}
		}()
	}
	for i, c := range cases {
		for run := 0; run < runs; run++ {
			jobs <- job{index: i*runs + run, c: c, run: run + 1}
		}
	}
	close(jobs)
	wg.Wait()
	return results
}

func printTable(results []result) {
	fmt.Fprintf(os.Stderr, "%-6s %-12s %6s %5s %5s %3s %4s  %s\n", "判定", "例文", "ms", "入力", "出力", "線", "枚", "内容")
	for _, r := range results {
		note := r.Detail
		if r.Verdict != verdictPass {
			lines := make([]string, len(r.Lines))
			for i, l := range r.Lines {
				lines[i] = l.String()
			}
			note = strings.TrimSpace(note + " [" + strings.Join(lines, "; ") + "] " + r.Message)
		}
		fmt.Fprintf(os.Stderr, "%-6s %-12s %6d %5d %5d %3d %4d  %s\n",
			r.Verdict, r.ID, r.Millis, r.Input, r.Output, len(r.Lines), r.Changed, note)
	}
}

func printSummary(results []result, effort string) {
	counts := map[verdict]int{}
	var millis, inputs, outputs []int64
	var cost int64
	slow := 0
	for _, r := range results {
		counts[r.Verdict]++
		cost += r.NanoUSD
		if r.Verdict == verdictError && r.Input == 0 {
			continue
		}
		millis, inputs, outputs = append(millis, r.Millis), append(inputs, r.Input), append(outputs, r.Output)
		if time.Duration(r.Millis)*time.Millisecond > serverTimeout {
			slow++
		}
	}
	fmt.Fprintf(os.Stderr, "\n%s / effort=%s / %d 件: 合格 %d、別解 %d、不合格 %d、エラー %d\n", model, effort, len(results),
		counts[verdictPass], counts[verdictAlt], counts[verdictFail], counts[verdictError])
	if len(millis) == 0 {
		return
	}
	fmt.Fprintf(os.Stderr, "時間 [ms]: 中央 %d、90%% %d、最大 %d (10 秒を超えた件数 %d)\n",
		percentile(millis, 50), percentile(millis, 90), percentile(millis, 100), slow)
	fmt.Fprintf(os.Stderr, "入力トークン: 中央 %d、最大 %d / 出力トークン: 中央 %d、最大 %d\n",
		percentile(inputs, 50), percentile(inputs, 100), percentile(outputs, 50), percentile(outputs, 100))
	fmt.Fprintf(os.Stderr, "費用: 合計 %.5f ドル、1 回の平均 %.5f ドル\n", float64(cost)/1e9, float64(cost)/1e9/float64(len(results)))
}

// percentile は、小さい順に並べて p% の位置の値を返す (p=100 で最大)
func percentile(values []int64, p int) int64 {
	sorted := append([]int64(nil), values...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	index := (len(sorted)*p + 99) / 100
	return sorted[min(max(index-1, 0), len(sorted)-1)]
}
