package grpcserver

import (
	"context"
	"testing"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"github.com/techstore/authgo"
	"github.com/techstore/authgo/authtest"
)

func TestAuthInterceptor(t *testing.T) {
	kc := authtest.Start(t)
	intercept := AuthInterceptor(kc.Validator(t))
	var gotSub string
	handler := func(ctx context.Context, _ any) (any, error) {
		if c, ok := authgo.FromContext(ctx); ok {
			gotSub = c.Subject
		}
		return "ok", nil
	}
	call := func(method, auth string) codes.Code {
		ctx := context.Background()
		if auth != "" {
			ctx = metadata.NewIncomingContext(ctx, metadata.Pairs("authorization", auth))
		}
		_, err := intercept(ctx, nil, &grpc.UnaryServerInfo{FullMethod: method}, handler)
		return status.Code(err)
	}
	const check = "/techstore.inventory.v1.InventoryService/CheckStock"

	if c := call(check, "Bearer "+kc.Token(t, "user-1", "customer")); c != codes.OK || gotSub != "user-1" {
		t.Fatalf("token válido: código %v, sub %q", c, gotSub)
	}
	for name, auth := range map[string]string{
		"sin token":  "",
		"no Bearer":  "Basic abc",
		"manipulado": "Bearer " + kc.Token(t, "user-1", "customer") + "x",
	} {
		if c := call(check, auth); c != codes.Unauthenticated {
			t.Errorf("%s: código %v, se esperaba Unauthenticated", name, c)
		}
	}
	if c := call("/grpc.health.v1.Health/Check", ""); c != codes.OK {
		t.Errorf("el healthcheck gRPC debe ser público: %v", c)
	}
}
