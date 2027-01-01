package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

const testGoogleClientID = "1234567890-ours.apps.googleusercontent.com"

// fakeGoogleToken は、宛先 (aud) が aud の、署名のない ID トークン。署名は Nakama が確かめるので、ここでは要らない
func fakeGoogleToken(t *testing.T, aud any) string {
	t.Helper()
	part := func(v any) string {
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return base64.RawURLEncoding.EncodeToString(raw)
	}
	return part(map[string]string{"alg": "RS256"}) + "." + part(map[string]any{"aud": aud, "sub": "108000000000000000001", "iss": "https://accounts.google.com"}) + ".signature"
}

// rawGoogleToken は、中身 (JSON) を payload のとおりにした、署名のない ID トークン
func rawGoogleToken(payload string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256"}`)) + "." + base64.RawURLEncoding.EncodeToString([]byte(payload)) + ".signature"
}

// logCapture は、Warn に出た文を集める
type logCapture struct {
	groundNopLogger
	warns []string
}

func (l *logCapture) Warn(format string, args ...interface{}) {
	l.warns = append(l.warns, fmt.Sprintf(format, args...))
}

func wantGoogleError(t *testing.T, what string, err error, code int) {
	t.Helper()
	var rtErr *runtime.Error
	if !errors.As(err, &rtErr) || int(rtErr.Code) != code {
		t.Errorf("%s: err = %v, want code %d", what, err, code)
	}
}

// Nakama 標準の Google ログインと連携は、このアプリ宛て (aud が GOOGLE_CLIENT_ID) のトークンだけを通す。
// 別のサイトの「Google でログイン」で得たトークンでは、その人のアカウントに入れない
func TestGoogleAudience_OnlyOurClientID(t *testing.T) {
	t.Setenv("GOOGLE_CLIENT_ID", testGoogleClientID)
	ctx := context.Background()
	login := func(token string) error {
		in := &api.AuthenticateGoogleRequest{Account: &api.AccountGoogle{Token: token}}
		out, err := beforeAuthenticateGoogle(ctx, groundNopLogger{}, nil, nil, in)
		if err == nil && out != in {
			t.Error("通すときは、受け取った要求をそのまま返すはず")
		}
		return err
	}
	link := func(token string) error {
		in := &api.LinkGoogleRequest{Account: &api.AccountGoogle{Token: token}}
		out, err := beforeLinkGoogle(ctx, groundNopLogger{}, nil, nil, in)
		if err == nil && out != in {
			t.Error("通すときは、受け取った要求をそのまま返すはず")
		}
		return err
	}
	for name, check := range map[string]func(string) error{"ログイン": login, "連携": link} {
		if err := check(fakeGoogleToken(t, testGoogleClientID)); err != nil {
			t.Errorf("%s: このアプリ宛てのトークンが通らない: %v", name, err)
		}
		wantGoogleError(t, name+": 別のアプリ宛て", check(fakeGoogleToken(t, "9999-attacker.apps.googleusercontent.com")), 3)
		wantGoogleError(t, name+": 宛先が前だけ同じ", check(fakeGoogleToken(t, testGoogleClientID+".evil")), 3)
		wantGoogleError(t, name+": 宛先が空", check(fakeGoogleToken(t, "")), 3)
		wantGoogleError(t, name+": 宛先が配列", check(fakeGoogleToken(t, []string{testGoogleClientID, "other"})), 3)
		wantGoogleError(t, name+": トークンが空", check(""), 3)
		wantGoogleError(t, name+": JWT でない", check("not-a-jwt"), 3)
		wantGoogleError(t, name+": 中身が読めない", check("a.!!!.c"), 3)
	}
	// 宛先は、Nakama と同じく、名前が aud ちょうどの項目だけを読む。大文字の AUD などで、確認をすり抜けさせない
	for _, payload := range []string{
		`{"aud":"9999-attacker.apps.googleusercontent.com","AUD":"` + testGoogleClientID + `"}`,
		`{"aud":"9999-attacker.apps.googleusercontent.com","Aud":"` + testGoogleClientID + `"}`,
		`{"AUD":"` + testGoogleClientID + `"}`,
		`{"aud":null}`, `{"aud":123}`, `{}`, `[]`, `"aud"`,
	} {
		wantGoogleError(t, "ログイン: "+payload, login(rawGoogleToken(payload)), 3)
	}
	if err := login(rawGoogleToken(`{"aud":"` + testGoogleClientID + `","AUD":"9999-attacker.apps.googleusercontent.com"}`)); err != nil {
		t.Errorf("aud が合っていれば、ほかの名前の項目は見ない: %v", err)
	}
	// 同じ名前が 2 つあれば、後のほう (Nakama が読むほう) で確かめる
	wantGoogleError(t, "ログイン: aud が 2 つ", login(rawGoogleToken(`{"aud":"`+testGoogleClientID+`","aud":"9999-attacker.apps.googleusercontent.com"}`)), 3)

	// 要求に Account がなくても落ちない
	if _, err := beforeAuthenticateGoogle(ctx, groundNopLogger{}, nil, nil, &api.AuthenticateGoogleRequest{}); err == nil {
		t.Error("Account のない要求が通った")
	}
	if _, err := beforeLinkGoogle(ctx, groundNopLogger{}, nil, nil, &api.LinkGoogleRequest{}); err == nil {
		t.Error("Account のない要求が通った")
	}
}

// GOOGLE_CLIENT_ID がないサーバーでは、宛先を確かめられないので、標準の Google ログインと連携を断る (素通しにしない)
func TestGoogleAudience_RejectsWhenNotConfigured(t *testing.T) {
	t.Setenv("GOOGLE_CLIENT_ID", "")
	ctx := context.Background()
	token := fakeGoogleToken(t, testGoogleClientID)
	_, err := beforeAuthenticateGoogle(ctx, groundNopLogger{}, nil, nil, &api.AuthenticateGoogleRequest{Account: &api.AccountGoogle{Token: token}})
	wantGoogleError(t, "ログイン", err, 9)
	_, err = beforeLinkGoogle(ctx, groundNopLogger{}, nil, nil, &api.LinkGoogleRequest{Account: &api.AccountGoogle{Token: token}})
	wantGoogleError(t, "連携", err, 9)
}

// ログインしていない人が、長い宛先を送って、サーバーのログをふくらませられない
func TestGoogleAudience_LogsShortAudience(t *testing.T) {
	t.Setenv("GOOGLE_CLIENT_ID", testGoogleClientID)
	logger := &logCapture{}
	long := strings.Repeat("x", 100000)
	in := &api.AuthenticateGoogleRequest{Account: &api.AccountGoogle{Token: fakeGoogleToken(t, long)}}
	if _, err := beforeAuthenticateGoogle(context.Background(), logger, nil, nil, in); err == nil {
		t.Fatal("宛先の違うトークンが通った")
	}
	if len(logger.warns) != 1 || len(logger.warns[0]) > 400 {
		t.Errorf("ログ = %d 件, 1 件目の長さ %d。want 1 件で 400 文字以下", len(logger.warns), len(strings.Join(logger.warns, "")))
	}
}
