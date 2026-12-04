// Package authgo valida en servicios Go los access tokens de Keycloak (realm techstore):
// firma RS256 con la JWKS del realm (renovada al ver un `kid` nuevo: soporta rotación de claves),
// `iss` exacto, `aud` con la audiencia del API y `exp`. Equivale a @techstore/auth-nest.
package authgo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/MicahParks/keyfunc/v3"
	"github.com/golang-jwt/jwt/v5"
)

// Config de la validación. Normalmente se carga con ConfigFromEnv.
type Config struct {
	JWKSURL  string // http://keycloak:8080/realms/techstore/protocol/openid-connect/certs
	Issuer   string // URL pública del realm: valor exacto del claim iss
	Audience string // techstore-api
	Leeway   time.Duration
}

// ConfigFromEnv lee KEYCLOAK_JWKS_URL, KEYCLOAK_ISSUER y KEYCLOAK_AUDIENCE (techstore-api).
func ConfigFromEnv() (Config, error) {
	c := Config{
		JWKSURL:  os.Getenv("KEYCLOAK_JWKS_URL"),
		Issuer:   os.Getenv("KEYCLOAK_ISSUER"),
		Audience: os.Getenv("KEYCLOAK_AUDIENCE"),
		Leeway:   30 * time.Second,
	}
	if c.Audience == "" {
		c.Audience = "techstore-api"
	}
	if c.JWKSURL == "" || c.Issuer == "" {
		return c, errors.New("faltan KEYCLOAK_JWKS_URL o KEYCLOAK_ISSUER")
	}
	return c, nil
}

// Claims del access token de Keycloak que usan los servicios.
type Claims struct {
	Email       string `json:"email"`
	RealmAccess struct {
		Roles []string `json:"roles"`
	} `json:"realm_access"`
	jwt.RegisteredClaims
}

// HasRole indica si el usuario tiene alguno de los roles del realm.
func (c *Claims) HasRole(roles ...string) bool {
	for _, r := range roles {
		if slices.Contains(c.RealmAccess.Roles, r) {
			return true
		}
	}
	return false
}

// Validator verifica tokens. Es seguro para uso concurrente.
type Validator struct {
	keys    jwt.Keyfunc
	parser  *jwt.Parser
	onError ErrorWriter
}

// ErrorWriter escribe la respuesta 401/403 (cada servicio usa su formato de error y su log).
type ErrorWriter func(w http.ResponseWriter, r *http.Request, status int, msg string)

// WithErrorWriter cambia cómo se escriben los 401/403 (por defecto, JSON {statusCode, message}).
func (v *Validator) WithErrorWriter(fn ErrorWriter) *Validator {
	v.onError = fn
	return v
}

// New descarga la JWKS en segundo plano (y la renueva) mientras ctx siga vivo.
func New(ctx context.Context, cfg Config) (*Validator, error) {
	kf, err := keyfunc.NewDefaultCtx(ctx, []string{cfg.JWKSURL})
	if err != nil {
		return nil, fmt.Errorf("JWKS de Keycloak: %w", err)
	}
	return NewWithKeyfunc(kf.Keyfunc, cfg), nil
}

// NewWithKeyfunc permite inyectar la resolución de claves (pruebas).
func NewWithKeyfunc(keys jwt.Keyfunc, cfg Config) *Validator {
	return &Validator{keys: keys, onError: defaultError, parser: jwt.NewParser(
		jwt.WithValidMethods([]string{jwt.SigningMethodRS256.Alg()}),
		jwt.WithIssuer(cfg.Issuer),
		jwt.WithAudience(cfg.Audience),
		jwt.WithExpirationRequired(),
		jwt.WithLeeway(cfg.Leeway),
	)}
}

// Validate devuelve los claims si el token es válido.
func (v *Validator) Validate(token string) (*Claims, error) {
	claims := &Claims{}
	if _, err := v.parser.ParseWithClaims(token, claims, v.keys); err != nil {
		return nil, err
	}
	if claims.Subject == "" {
		return nil, errors.New("token sin sub")
	}
	return claims, nil
}

type ctxKey struct{}

// FromContext devuelve los claims que dejó el middleware.
func FromContext(ctx context.Context) (*Claims, bool) {
	c, ok := ctx.Value(ctxKey{}).(*Claims)
	return c, ok
}

// WithClaims guarda los claims en el contexto (útil en pruebas de handlers).
func WithClaims(ctx context.Context, c *Claims) context.Context {
	return context.WithValue(ctx, ctxKey{}, c)
}

// Require exige un Bearer token válido (401) y, si se indican roles, alguno de ellos (403).
func (v *Validator) Require(roles ...string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			scheme, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
			if scheme != "Bearer" || token == "" {
				v.onError(w, r, http.StatusUnauthorized, "Token ausente")
				return
			}
			claims, err := v.Validate(token)
			if err != nil {
				v.onError(w, r, http.StatusUnauthorized, "Token inválido o expirado")
				return
			}
			if len(roles) > 0 && !claims.HasRole(roles...) {
				v.onError(w, r, http.StatusForbidden, "Permisos insuficientes")
				return
			}
			next.ServeHTTP(w, r.WithContext(WithClaims(r.Context(), claims)))
		})
	}
}

func defaultError(w http.ResponseWriter, _ *http.Request, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"statusCode": status, "message": msg})
}
