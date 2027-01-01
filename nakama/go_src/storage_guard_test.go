package main

import (
	"context"
	"errors"
	"testing"

	"github.com/heroiclabs/nakama-common/api"
	"github.com/heroiclabs/nakama-common/runtime"
)

const guardAdminEmail = "admin@example.com"

// guardFakeNakama は、本人の account_ext/google の記録と、Google 連携の有無だけを返す
type guardFakeNakama struct {
	runtime.NakamaModule
	email      string
	googleID   string
	accountErr error
}

func (f *guardFakeNakama) StorageRead(context.Context, []*runtime.StorageRead) ([]*api.StorageObject, error) {
	return []*api.StorageObject{{Value: `{"email":"` + f.email + `"}`}}, nil
}

func (f *guardFakeNakama) AccountGetId(context.Context, string) (*api.Account, error) {
	if f.accountErr != nil {
		return nil, f.accountErr
	}
	return &api.Account{User: &api.User{GoogleId: f.googleID}}, nil
}

func TestIsAdminByEmail(t *testing.T) {
	adminEmails[guardAdminEmail] = true
	t.Cleanup(func() { delete(adminEmails, guardAdminEmail) })

	cases := []struct {
		name string
		nk   *guardFakeNakama
		want bool
	}{
		{"Google 連携済みで、管理者のメール", &guardFakeNakama{email: "Admin@Example.com", googleID: "g-1"}, true},
		{"Google 連携済みで、管理者でないメール", &guardFakeNakama{email: "user@example.com", googleID: "g-1"}, false},
		{"記録は管理者のメールでも、Google 連携をしていない", &guardFakeNakama{email: guardAdminEmail}, false},
		{"アカウントを確かめられない", &guardFakeNakama{email: guardAdminEmail, googleID: "g-1", accountErr: errors.New("db")}, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := isAdminByEmail(context.Background(), c.nk, "user-1"); got != c.want {
				t.Fatalf("got %v, want %v", got, c.want)
			}
		})
	}
}

// guardInitializer は、登録されたフックを控える
type guardInitializer struct {
	runtime.Initializer
	write func(context.Context, *api.WriteStorageObjectsRequest) (*api.WriteStorageObjectsRequest, error)
	del   func(context.Context, *api.DeleteStorageObjectsRequest) (*api.DeleteStorageObjectsRequest, error)
}

func (i *guardInitializer) RegisterBeforeWriteStorageObjects(fn beforeWriteStorageFunc) error {
	i.write = func(ctx context.Context, in *api.WriteStorageObjectsRequest) (*api.WriteStorageObjectsRequest, error) {
		return fn(ctx, groundNopLogger{}, nil, nil, in)
	}
	return nil
}

func (i *guardInitializer) RegisterBeforeDeleteStorageObjects(fn beforeDeleteStorageFunc) error {
	i.del = func(ctx context.Context, in *api.DeleteStorageObjectsRequest) (*api.DeleteStorageObjectsRequest, error) {
		return fn(ctx, groundNopLogger{}, nil, nil, in)
	}
	return nil
}

func TestStorageGuard_RejectsClientWriteAndDelete(t *testing.T) {
	hooks := &guardInitializer{}
	if err := registerStorageGuard(hooks); err != nil {
		t.Fatal(err)
	}

	written, err := hooks.write(userCtx("user-1"), &api.WriteStorageObjectsRequest{})
	assertRejected(t, written != nil, err, codePermissionDenied)

	deleted, err := hooks.del(userCtx("user-1"), &api.DeleteStorageObjectsRequest{})
	assertRejected(t, deleted != nil, err, codePermissionDenied)
}
