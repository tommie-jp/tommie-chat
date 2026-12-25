package main

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/heroiclabs/nakama-common/runtime"
)

const (
	codePermissionDenied = 7
	codeUnauthenticated  = 16
)

// callRPC は wrap した RPC を呼び、本体が実行されたかどうかとエラーを返す
func callRPC(ctx context.Context, wrap func(rpcFunc) rpcFunc) (bool, error) {
	called := false
	fn := wrap(func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, string) (string, error) {
		called = true
		return "{}", nil
	})
	_, err := fn(ctx, nil, nil, nil, "")
	return called, err
}

func assertRejected(t *testing.T, called bool, err error, wantCode int) {
	t.Helper()
	if called {
		t.Fatal("拒否されるべき呼び出しで RPC 本体が実行された")
	}
	var rtErr *runtime.Error
	if !errors.As(err, &rtErr) {
		t.Fatalf("runtime.Error でない: %v", err)
	}
	if rtErr.Code != wantCode {
		t.Fatalf("エラーコード: got %d, want %d", rtErr.Code, wantCode)
	}
}

func userCtx(uid string) context.Context {
	return context.WithValue(context.Background(), runtime.RUNTIME_CTX_USER_ID, uid)
}

func TestRequireUser_RejectsMissingUserID(t *testing.T) {
	called, err := callRPC(context.Background(), requireUser)
	assertRejected(t, called, err, codeUnauthenticated)
}

func TestRequireUser_RejectsEmptyUserID(t *testing.T) {
	called, err := callRPC(userCtx(""), requireUser)
	assertRejected(t, called, err, codeUnauthenticated)
}

func TestRequireUser_AllowsLoggedInUser(t *testing.T) {
	called, err := callRPC(userCtx("user-1"), requireUser)
	if err != nil || !called {
		t.Fatalf("ログイン済みユーザーが拒否された: called=%v err=%v", called, err)
	}
}

func TestRequireAdminOrDev_RejectsNormalUser(t *testing.T) {
	called, err := callRPC(userCtx("user-1"), requireAdminOrDev)
	assertRejected(t, called, err, codePermissionDenied)
}

func TestRequireAdminOrDev_AllowsAdmin(t *testing.T) {
	const uid = "admin-for-test"
	adminUIDs[uid] = true
	t.Cleanup(func() { delete(adminUIDs, uid) })

	called, err := callRPC(userCtx(uid), requireAdminOrDev)
	if err != nil || !called {
		t.Fatalf("管理者が拒否された: called=%v err=%v", called, err)
	}
}

func TestRequireAdminOrDev_AllowsAnyUserInDev(t *testing.T) {
	ctx := context.WithValue(userCtx("user-1"), runtime.RUNTIME_CTX_ENV, map[string]string{"ENABLE_TEST_RPC": "true"})
	called, err := callRPC(ctx, requireAdminOrDev)
	if err != nil || !called {
		t.Fatalf("開発環境で拒否された: called=%v err=%v", called, err)
	}
}
