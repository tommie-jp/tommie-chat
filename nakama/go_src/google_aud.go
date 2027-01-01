package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

// Google の ID トークンの宛先 (aud) の確認。
//
// Nakama は、設定 (google_auth.client_ids) がないと、トークンの署名と期限だけを確かめて、宛先を確かめない。
// そのままでは、別のサイトの「Google でログイン」で得た人のトークンを、標準の API (/v2/account/authenticate/google) に
// 送るだけで、その人のアカウントに入れる。管理者のアカウントなら、管理者の権限も取れる。
//
// このアプリの画面は、標準の API を使わない (連携は linkGoogleByCode RPC で、サーバーが Google から直接トークンを受け取る)。
// それでも標準の API は nginx を通って届くので、ここで、このアプリ宛てのトークンだけに絞る。
// docker-compose の google_auth.client_ids も同じ値にしてあり、Nakama 自身も確かめる (二重にする)

// googleAudLogMax は、ログに出す宛先の長さ (文字)。標準の Google ログインは、ログインしていない人も呼べるので、
// 長い文字列を送ってログをふくらませられないようにする
const googleAudLogMax = 80

// googleTokenAudience は、ID トークンの宛先 (aud) を読む。署名は確かめない (Nakama が確かめる)。
// 読むのは、名前が aud ちょうどの項目で、値は文字列だけ。Go の JSON は、構造体に読むと名前の大文字と小文字を区別しないが、
// Nakama は区別する。"AUD" などの項目で、ここだけを通るトークンを作れないようにする
func googleTokenAudience(token string) (string, error) {
	payload, err := decodeJWTPayload(token)
	if err != nil {
		return "", err
	}
	var claims map[string]json.RawMessage
	if err := json.Unmarshal(payload, &claims); err != nil {
		return "", fmt.Errorf("payload json parse: %w", err)
	}
	var aud string
	if err := json.Unmarshal(claims["aud"], &aud); err != nil {
		return "", fmt.Errorf("aud is not a string: %w", err)
	}
	return aud, nil
}

// checkGoogleTokenAudience は、token がこのアプリ宛て (aud が GOOGLE_CLIENT_ID) かを確かめる。
// GOOGLE_CLIENT_ID がないサーバーでは、確かめられないので断る (素通しにしない)
func checkGoogleTokenAudience(logger runtime.Logger, what, token string) error {
	expected := os.Getenv("GOOGLE_CLIENT_ID")
	if expected == "" {
		logger.Warn("%s: GOOGLE_CLIENT_ID がないので、Google のトークンを受け付けません", what)
		return runtime.NewError("google login is not configured on this server", 9)
	}
	if token == "" {
		return runtime.NewError("google token required", 3)
	}
	aud, err := googleTokenAudience(token)
	if err != nil {
		logger.Warn("%s: parse aud failed: %s", what, truncateRunes(err.Error(), googleAudLogMax))
		return runtime.NewError("invalid google id token", 3)
	}
	if aud != expected {
		logger.Warn("%s: aud mismatch got=%q want=%s", what, truncateRunes(aud, googleAudLogMax), expected)
		return runtime.NewError("google token audience mismatch", 3)
	}
	return nil
}

// beforeAuthenticateGoogle は、標準の Google ログイン (/v2/account/authenticate/google) の前に呼ばれる
func beforeAuthenticateGoogle(_ context.Context, logger runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, in *api.AuthenticateGoogleRequest) (*api.AuthenticateGoogleRequest, error) {
	if err := checkGoogleTokenAudience(logger, "BeforeAuthenticateGoogle", in.GetAccount().GetToken()); err != nil {
		return nil, err
	}
	return in, nil
}

// beforeLinkGoogle は、標準の Google 連携 (/v2/account/link/google) の前に呼ばれる。
// Nakama 3.42 / nakama-common v1.49 で、引数が AccountGoogle から LinkGoogleRequest に変わった
func beforeLinkGoogle(_ context.Context, logger runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, in *api.LinkGoogleRequest) (*api.LinkGoogleRequest, error) {
	if err := checkGoogleTokenAudience(logger, "BeforeLinkGoogle", in.GetAccount().GetToken()); err != nil {
		return nil, err
	}
	return in, nil
}

// registerGoogleAudienceHooks は、標準の Google ログインと連携に、宛先の確認を付ける。
// プラグインの中から nk.AuthenticateGoogle や nk.LinkGoogle を呼ぶときは、このフックは走らない
func registerGoogleAudienceHooks(initializer runtime.Initializer) error {
	if err := initializer.RegisterBeforeAuthenticateGoogle(beforeAuthenticateGoogle); err != nil {
		return err
	}
	return initializer.RegisterBeforeLinkGoogle(beforeLinkGoogle)
}
