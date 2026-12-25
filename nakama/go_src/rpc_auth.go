package main

import (
	"context"
	"database/sql"

	"github.com/heroiclabs/nakama-common/runtime"
)

// rpcFunc は Nakama の RPC ハンドラの型
type rpcFunc = func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, string) (string, error)

// requireUser はユーザー ID のない呼び出しを拒否するラッパー。
// http_key による呼び出しはユーザー ID が空のまま届くため、鍵が漏れた場合に備えて全 RPC に掛ける。
func requireUser(fn rpcFunc) rpcFunc {
	return func(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
		if uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string); uid == "" {
			return "", runtime.NewError("not authenticated", 16) // UNAUTHENTICATED
		}
		return fn(ctx, logger, db, nk, payload)
	}
}

// requireAdminOrDev は管理者以外の呼び出しを拒否するラッパー。
// 開発環境 (ENABLE_TEST_RPC=true) では、管理者を設定していなくても使えるようにする。
func requireAdminOrDev(fn rpcFunc) rpcFunc {
	return func(ctx context.Context, logger runtime.Logger, db *sql.DB, nk runtime.NakamaModule, payload string) (string, error) {
		env, _ := ctx.Value(runtime.RUNTIME_CTX_ENV).(map[string]string)
		uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
		if env["ENABLE_TEST_RPC"] != "true" && !isAdmin(ctx, nk, uid) {
			return "", runtime.NewError("permission denied", 7) // PERMISSION_DENIED
		}
		return fn(ctx, logger, db, nk, payload)
	}
}
