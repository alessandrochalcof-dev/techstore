package grpcserver

import (
	"context"
	"strings"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"github.com/techstore/authgo"
)

// Servicios gRPC de infraestructura que no exigen token (healthchecks y reflexión).
var publicServices = []string{"/grpc.health.v1.Health/", "/grpc.reflection."}

// AuthInterceptor exige en los metadatos `authorization: Bearer <token de Keycloak>` válido.
// Order reenvía el token del usuario; Kong también lo valida en la ruta gRPC pública.
func AuthInterceptor(v *authgo.Validator) grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, h grpc.UnaryHandler) (any, error) {
		for _, p := range publicServices {
			if strings.HasPrefix(info.FullMethod, p) {
				return h(ctx, req)
			}
		}
		md, _ := metadata.FromIncomingContext(ctx)
		values := md.Get("authorization")
		if len(values) == 0 {
			return nil, status.Error(codes.Unauthenticated, "token ausente")
		}
		scheme, token, _ := strings.Cut(values[0], " ")
		if scheme != "Bearer" || token == "" {
			return nil, status.Error(codes.Unauthenticated, "token ausente")
		}
		claims, err := v.Validate(token)
		if err != nil {
			return nil, status.Error(codes.Unauthenticated, "token inválido o expirado")
		}
		return h(authgo.WithClaims(ctx, claims), req)
	}
}
