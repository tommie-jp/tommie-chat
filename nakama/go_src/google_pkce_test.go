package main

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"github.com/heroiclabs/nakama-common/runtime"
)

// fakeGoogleTokenEndpoint は、Google のトークン交換の代わり。届いた要求を覚え、いつも「コードが違う」と答える
// (その先の連携は、ここでは確かめない)
func fakeGoogleTokenEndpoint(t *testing.T) (forms func() []url.Values) {
	t.Helper()
	var mu sync.Mutex
	var got []url.Values
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			t.Errorf("ParseForm: %v", err)
		}
		mu.Lock()
		got = append(got, r.PostForm)
		mu.Unlock()
		w.WriteHeader(http.StatusBadRequest)
		fmt.Fprint(w, `{"error":"invalid_grant","error_description":"Bad Request"}`)
	}))
	saved := googleTokenURL
	googleTokenURL = server.URL
	t.Cleanup(func() {
		googleTokenURL = saved
		server.Close()
	})
	t.Setenv("GOOGLE_CLIENT_ID", testGoogleClientID)
	t.Setenv("GOOGLE_CLIENT_SECRET", "test-secret")
	return func() []url.Values {
		mu.Lock()
		defer mu.Unlock()
		return append([]url.Values(nil), got...)
	}
}

func linkByCode(payload string) error {
	_, err := rpcLinkGoogleByCode(treasureCtx("alice"), groundNopLogger{}, nil, nil, payload)
	return err
}

// 連携の認可コードは、頼んだブラウザーだけが知る合言葉 (PKCE の code_verifier) と一緒でないと、Google が受け付けない。
// サーバーは、合言葉のない要求を断り、ある要求は、合言葉を付けて Google に渡す
func TestLinkGoogleByCode_RequiresCodeVerifier(t *testing.T) {
	forms := fakeGoogleTokenEndpoint(t)
	verifier := strings.Repeat("aB3-._~x", 6) // 48 文字

	for name, payload := range map[string]string{
		"合言葉なし":         `{"code":"c","redirectUri":"https://example.test/oauth-callback.html"}`,
		"合言葉が空":         `{"code":"c","redirectUri":"https://example.test/oauth-callback.html","codeVerifier":""}`,
		"短すぎる (42 文字)":  `{"code":"c","redirectUri":"https://example.test/oauth-callback.html","codeVerifier":"` + strings.Repeat("a", 42) + `"}`,
		"長すぎる (129 文字)": `{"code":"c","redirectUri":"https://example.test/oauth-callback.html","codeVerifier":"` + strings.Repeat("a", 129) + `"}`,
		"使えない文字":        `{"code":"c","redirectUri":"https://example.test/oauth-callback.html","codeVerifier":"` + strings.Repeat("a", 42) + `+"}`,
		"空白が混ざる":        `{"code":"c","redirectUri":"https://example.test/oauth-callback.html","codeVerifier":"` + strings.Repeat("a", 42) + ` "}`,
		"数":             `{"code":"c","redirectUri":"https://example.test/oauth-callback.html","codeVerifier":12345}`,
	} {
		var rtErr *runtime.Error
		if err := linkByCode(payload); !errors.As(err, &rtErr) || rtErr.Code != 3 {
			t.Errorf("%s: err = %v, want code 3", name, err)
		}
	}
	if n := len(forms()); n != 0 {
		t.Fatalf("合言葉のない要求で、Google に %d 回問い合わせた", n)
	}

	// 合言葉があれば、そのまま Google に渡す。Google が断ったら、コード 7 で返す
	payload := `{"code":"the-code","redirectUri":"https://example.test/oauth-callback.html","codeVerifier":"` + verifier + `"}`
	var rtErr *runtime.Error
	if err := linkByCode(payload); !errors.As(err, &rtErr) || rtErr.Code != 7 {
		t.Errorf("Google が断ったとき: err = %v, want code 7", err)
	}
	got := forms()
	if len(got) != 1 {
		t.Fatalf("Google への問い合わせ = %d 回, want 1 回", len(got))
	}
	want := map[string]string{
		"code": "the-code", "code_verifier": verifier, "client_id": testGoogleClientID, "client_secret": "test-secret",
		"redirect_uri": "https://example.test/oauth-callback.html", "grant_type": "authorization_code",
	}
	for key, value := range want {
		if got[0].Get(key) != value {
			t.Errorf("Google に渡した %s = %q, want %q", key, got[0].Get(key), value)
		}
	}

	// 上限と下限ちょうどの長さは使える
	for _, n := range []int{43, 128} {
		if !isPKCECodeVerifier(strings.Repeat("Z", n)) {
			t.Errorf("%d 文字の合言葉が使えない", n)
		}
	}
}
