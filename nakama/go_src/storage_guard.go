package main

import (
	"context"
	"database/sql"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

type (
	beforeWriteStorageFunc  = func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.WriteStorageObjectsRequest) (*api.WriteStorageObjectsRequest, error)
	beforeDeleteStorageFunc = func(context.Context, runtime.Logger, *sql.DB, runtime.NakamaModule, *api.DeleteStorageObjectsRequest) (*api.DeleteStorageObjectsRequest, error)
)

var errStorageReadOnly = runtime.NewError("storage is read-only for clients", 7) // PERMISSION_DENIED

// registerStorageGuard は、利用者が標準の保存 API で記録を書く・消すのを断る。
// 記録がまだなければ、利用者はどの collection にも自分の記録を作れるので、サーバーが書いた物と見分けられない。
// 画面は保存 API を使わず、記録はすべて RPC の中でサーバーが書く (サーバーの nk.StorageWrite には掛からない)。
func registerStorageGuard(initializer runtime.Initializer) error {
	if err := initializer.RegisterBeforeWriteStorageObjects(func(ctx context.Context, logger runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, _ *api.WriteStorageObjectsRequest) (*api.WriteStorageObjectsRequest, error) {
		logStorageRejected(ctx, logger, "write")
		return nil, errStorageReadOnly
	}); err != nil {
		return err
	}
	return initializer.RegisterBeforeDeleteStorageObjects(func(ctx context.Context, logger runtime.Logger, _ *sql.DB, _ runtime.NakamaModule, _ *api.DeleteStorageObjectsRequest) (*api.DeleteStorageObjectsRequest, error) {
		logStorageRejected(ctx, logger, "delete")
		return nil, errStorageReadOnly
	})
}

func logStorageRejected(ctx context.Context, logger runtime.Logger, action string) {
	uid, _ := ctx.Value(runtime.RUNTIME_CTX_USER_ID).(string)
	logger.Warn("storage guard: rejected client %s uid=%s", action, uid)
}
