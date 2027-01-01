package main

import (
	"context"
	"database/sql"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

// 使っていない標準の認証と連携を閉じる。
//
// 画面が使う入口は 3 つだけ。端末認証 (authenticate/device)、端末の連携 (link/device)、Google (自前の linkGoogleByCode RPC)。
// Nakama は、ほかの認証 (カスタム ID・メール・Apple・Facebook・Game Center・Steam) も標準の API として開けていて、
// nginx はそれをそのまま通す。開けたままだと、
//   - 昔の画面やテストが作った、名前をそのまま ID にしたアカウントに、名前を知る人が入れる (カスタム ID)
//   - 一度アカウントに入った人が、自分のメールやカスタム ID を足して、後からも入れるようにできる (連携)
// 使わない入口は、フックで全部断る。プラグインの中から nk.Authenticate... や nk.Link... を呼ぶときは、フックは走らない

// rejectUnusedAuth は、使っていない認証や連携の入口を断るフック。name は、ログに出す入口の名前
func rejectUnusedAuth[T any](name string) func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *T) (*T, error) {
	return func(_ context.Context, logger runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, _ *T) (*T, error) {
		logger.Warn("使っていない入口への要求を断りました: %s", name)
		return nil, runtime.NewError("this sign-in method is not available", 7)
	}
}

// registerUnusedAuthGuards は、使っていない標準の認証と連携を全部閉じる。
// 開発環境 (ENABLE_TEST_RPC=true) だけ、カスタム ID での認証を残す (大人数のテストが、名前をそのまま ID にしてログインする)
func registerUnusedAuthGuards(initializer runtime.Initializer, env map[string]string) error {
	registrations := []func() error{
		// 種類のない 2 つは、プラグインが足した認証先 (RegisterAuthenticateProvider) を使う汎用の入口。このアプリは足していない
		func() error {
			return initializer.RegisterBeforeAuthenticate(rejectUnusedAuth[api.AuthenticateRequest]("authenticate"))
		},
		func() error {
			return initializer.RegisterBeforeLink(rejectUnusedAuth[api.AccountProvider]("link"))
		},
		func() error {
			return initializer.RegisterBeforeAuthenticateApple(rejectUnusedAuth[api.AuthenticateAppleRequest]("authenticate/apple"))
		},
		func() error {
			return initializer.RegisterBeforeAuthenticateEmail(rejectUnusedAuth[api.AuthenticateEmailRequest]("authenticate/email"))
		},
		func() error {
			return initializer.RegisterBeforeAuthenticateFacebook(rejectUnusedAuth[api.AuthenticateFacebookRequest]("authenticate/facebook"))
		},
		func() error {
			return initializer.RegisterBeforeAuthenticateFacebookInstantGame(rejectUnusedAuth[api.AuthenticateFacebookInstantGameRequest]("authenticate/facebookinstantgame"))
		},
		func() error {
			return initializer.RegisterBeforeAuthenticateGameCenter(rejectUnusedAuth[api.AuthenticateGameCenterRequest]("authenticate/gamecenter"))
		},
		func() error {
			return initializer.RegisterBeforeAuthenticateSteam(rejectUnusedAuth[api.AuthenticateSteamRequest]("authenticate/steam"))
		},
		func() error {
			return initializer.RegisterBeforeLinkApple(rejectUnusedAuth[api.LinkAppleRequest]("link/apple"))
		},
		func() error {
			return initializer.RegisterBeforeLinkCustom(rejectUnusedAuth[api.AccountCustom]("link/custom"))
		},
		func() error {
			return initializer.RegisterBeforeLinkEmail(rejectUnusedAuth[api.AccountEmail]("link/email"))
		},
		func() error {
			return initializer.RegisterBeforeLinkFacebook(rejectUnusedAuth[api.LinkFacebookRequest]("link/facebook"))
		},
		func() error {
			return initializer.RegisterBeforeLinkFacebookInstantGame(rejectUnusedAuth[api.AccountFacebookInstantGame]("link/facebookinstantgame"))
		},
		func() error {
			return initializer.RegisterBeforeLinkGameCenter(rejectUnusedAuth[api.AccountGameCenter]("link/gamecenter"))
		},
		func() error {
			return initializer.RegisterBeforeLinkSteam(rejectUnusedAuth[api.LinkSteamRequest]("link/steam"))
		},
	}
	if env["ENABLE_TEST_RPC"] != "true" {
		registrations = append(registrations, func() error {
			return initializer.RegisterBeforeAuthenticateCustom(rejectUnusedAuth[api.AuthenticateCustomRequest]("authenticate/custom"))
		})
	}
	for _, register := range registrations {
		if err := register(); err != nil {
			return err
		}
	}
	return nil
}
