// Package auth valida el JWT emitido por el Auth Service y comprueba roles.
// Kong ya valida el token en las rutas de escritura; aquí se repite (defensa en profundidad)
// y se aplica la autorización por rol, que Kong no hace.
package auth

import (
	"context"
	"net/http"
	"strings"

	"github.com/golang-jwt/jwt/v5"

	"github.com/techstore/catalog/internal/httpx"
)

type Claims struct {
	Email string `json:"email"`
	Role  string `json:"role"`
	jwt.RegisteredClaims
}

type ctxKey struct{}

func FromContext(ctx context.Context) (*Claims, bool) {
	c, ok := ctx.Value(ctxKey{}).(*Claims)
	return c, ok
}

// RequireRole exige un Bearer token válido (HS256, issuer correcto) con alguno de los roles.
func RequireRole(secret, issuer string, roles ...string) func(http.Handler) http.Handler {
	parser := jwt.NewParser(
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithIssuer(issuer),
		jwt.WithExpirationRequired(),
	)
	key := []byte(secret)
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
			if !ok || raw == "" {
				httpx.Error(w, r, http.StatusUnauthorized, "Token ausente")
				return
			}
			claims := &Claims{}
			if _, err := parser.ParseWithClaims(raw, claims, func(*jwt.Token) (any, error) { return key, nil }); err != nil {
				httpx.Error(w, r, http.StatusUnauthorized, "Token inválido o expirado")
				return
			}
			for _, role := range roles {
				if claims.Role == role {
					next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, claims)))
					return
				}
			}
			httpx.Error(w, r, http.StatusForbidden, "Rol insuficiente")
		})
	}
}
