package main

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"testing"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

// authGuardInitializer は、どの入口にフックが付いたかを覚える。付いたフックは、その場で 1 回呼んで、断るかを確かめる
type authGuardInitializer struct {
	runtime.Initializer
	t      *testing.T
	closed []string
}

// checkRejects は、フック fn が、要求を通さずに PERMISSION_DENIED で断ることを確かめて、name を覚える
func checkRejects[T any](f *authGuardInitializer, name string, fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *T) (*T, error)) error {
	f.t.Helper()
	out, err := fn(context.Background(), groundNopLogger{}, nil, nil, new(T))
	var rtErr *runtime.Error
	if out != nil || !errors.As(err, &rtErr) || rtErr.Code != 7 {
		f.t.Errorf("%s: out = %v, err = %v, want 断る (code 7)", name, out, err)
	}
	f.closed = append(f.closed, name)
	return nil
}

func (f *authGuardInitializer) RegisterBeforeAuthenticate(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AuthenticateRequest) (*api.AuthenticateRequest, error)) error {
	return checkRejects(f, "authenticate", fn)
}
func (f *authGuardInitializer) RegisterBeforeAuthenticateApple(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AuthenticateAppleRequest) (*api.AuthenticateAppleRequest, error)) error {
	return checkRejects(f, "authenticate/apple", fn)
}
func (f *authGuardInitializer) RegisterBeforeAuthenticateCustom(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AuthenticateCustomRequest) (*api.AuthenticateCustomRequest, error)) error {
	return checkRejects(f, "authenticate/custom", fn)
}
func (f *authGuardInitializer) RegisterBeforeAuthenticateEmail(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AuthenticateEmailRequest) (*api.AuthenticateEmailRequest, error)) error {
	return checkRejects(f, "authenticate/email", fn)
}
func (f *authGuardInitializer) RegisterBeforeAuthenticateFacebook(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AuthenticateFacebookRequest) (*api.AuthenticateFacebookRequest, error)) error {
	return checkRejects(f, "authenticate/facebook", fn)
}
func (f *authGuardInitializer) RegisterBeforeAuthenticateFacebookInstantGame(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AuthenticateFacebookInstantGameRequest) (*api.AuthenticateFacebookInstantGameRequest, error)) error {
	return checkRejects(f, "authenticate/facebookinstantgame", fn)
}
func (f *authGuardInitializer) RegisterBeforeAuthenticateGameCenter(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AuthenticateGameCenterRequest) (*api.AuthenticateGameCenterRequest, error)) error {
	return checkRejects(f, "authenticate/gamecenter", fn)
}
func (f *authGuardInitializer) RegisterBeforeAuthenticateSteam(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AuthenticateSteamRequest) (*api.AuthenticateSteamRequest, error)) error {
	return checkRejects(f, "authenticate/steam", fn)
}
func (f *authGuardInitializer) RegisterBeforeLink(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AccountProvider) (*api.AccountProvider, error)) error {
	return checkRejects(f, "link", fn)
}
func (f *authGuardInitializer) RegisterBeforeLinkApple(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.LinkAppleRequest) (*api.LinkAppleRequest, error)) error {
	return checkRejects(f, "link/apple", fn)
}
func (f *authGuardInitializer) RegisterBeforeLinkCustom(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AccountCustom) (*api.AccountCustom, error)) error {
	return checkRejects(f, "link/custom", fn)
}
func (f *authGuardInitializer) RegisterBeforeLinkEmail(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AccountEmail) (*api.AccountEmail, error)) error {
	return checkRejects(f, "link/email", fn)
}
func (f *authGuardInitializer) RegisterBeforeLinkFacebook(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.LinkFacebookRequest) (*api.LinkFacebookRequest, error)) error {
	return checkRejects(f, "link/facebook", fn)
}
func (f *authGuardInitializer) RegisterBeforeLinkFacebookInstantGame(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AccountFacebookInstantGame) (*api.AccountFacebookInstantGame, error)) error {
	return checkRejects(f, "link/facebookinstantgame", fn)
}
func (f *authGuardInitializer) RegisterBeforeLinkGameCenter(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.AccountGameCenter) (*api.AccountGameCenter, error)) error {
	return checkRejects(f, "link/gamecenter", fn)
}
func (f *authGuardInitializer) RegisterBeforeLinkSteam(fn func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.LinkSteamRequest) (*api.LinkSteamRequest, error)) error {
	return checkRejects(f, "link/steam", fn)
}

// 画面が使う入口は、端末認証・端末の連携・Google (自前の RPC) だけ。ほかの標準の認証と連携は、全部断る。
// 名前に種類のない "authenticate" と "link" は、プラグインが足した認証先を使う汎用の入口 (このアプリは足していない)。
// 端末 (device) と Google の入口にフックを付けようとすると、この偽の initializer では nil を呼んで落ちるので、付けていないことも分かる
func TestAuthGuard_ClosesUnusedEntries(t *testing.T) {
	all := []string{
		"authenticate", "authenticate/apple", "authenticate/custom", "authenticate/email", "authenticate/facebook",
		"authenticate/facebookinstantgame", "authenticate/gamecenter", "authenticate/steam",
		"link", "link/apple", "link/custom", "link/email", "link/facebook", "link/facebookinstantgame", "link/gamecenter", "link/steam",
	}
	for _, env := range []map[string]string{{"ENABLE_TEST_RPC": "false"}, {}, nil, {"ENABLE_TEST_RPC": "TRUE"}} {
		f := &authGuardInitializer{t: t}
		if err := registerUnusedAuthGuards(f, env); err != nil {
			t.Fatalf("registerUnusedAuthGuards(%v): %v", env, err)
		}
		slices.Sort(f.closed)
		if !slices.Equal(f.closed, all) {
			t.Errorf("env %v: 閉じた入口 = %v\nwant %v", env, f.closed, all)
		}
	}

	// 開発環境 (ENABLE_TEST_RPC=true) だけ、カスタム ID での認証を残す。大人数のテストが、名前をそのまま ID にしてログインする
	f := &authGuardInitializer{t: t}
	if err := registerUnusedAuthGuards(f, map[string]string{"ENABLE_TEST_RPC": "true"}); err != nil {
		t.Fatal(err)
	}
	slices.Sort(f.closed)
	want := slices.DeleteFunc(slices.Clone(all), func(name string) bool { return name == "authenticate/custom" })
	if !slices.Equal(f.closed, want) {
		t.Errorf("開発環境: 閉じた入口 = %v\nwant %v", f.closed, want)
	}
}
