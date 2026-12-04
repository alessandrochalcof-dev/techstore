package authgo

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	issuer   = "http://localhost:8180/realms/techstore"
	audience = "techstore-api"
)

// jwksServer sirve la clave pública como lo hace Keycloak en .../protocol/openid-connect/certs.
func jwksServer(t *testing.T, key *rsa.PrivateKey) *httptest.Server {
	b64 := base64.RawURLEncoding.EncodeToString
	jwk := map[string]any{"kty": "RSA", "kid": "realm-key", "alg": "RS256", "use": "sig",
		"n": b64(key.N.Bytes()), "e": b64(big.NewInt(int64(key.E)).Bytes())}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []any{jwk}})
	}))
	t.Cleanup(srv.Close)
	return srv
}

func sign(t *testing.T, key *rsa.PrivateKey, mutate func(jwt.MapClaims)) string {
	claims := jwt.MapClaims{"sub": "user-1", "iss": issuer, "aud": []string{audience, "account"},
		"exp": time.Now().Add(5 * time.Minute).Unix(), "email": "ana@techstore.dev",
		"realm_access": map[string]any{"roles": []string{"customer"}}}
	if mutate != nil {
		mutate(claims)
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	tok.Header["kid"] = "realm-key"
	s, err := tok.SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func setup(t *testing.T) (*rsa.PrivateKey, http.Handler) {
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	srv := jwksServer(t, key)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	v, err := New(ctx, Config{JWKSURL: srv.URL, Issuer: issuer, Audience: audience, Leeway: time.Second})
	if err != nil {
		t.Fatal(err)
	}
	h := v.Require("admin")(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, _ := FromContext(r.Context())
		_, _ = w.Write([]byte(c.Subject))
	}))
	return key, h
}

func call(h http.Handler, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/products", nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestRequire(t *testing.T) {
	key, h := setup(t)
	other, _ := rsa.GenerateKey(rand.Reader, 2048)
	admin := func(c jwt.MapClaims) { c["realm_access"] = map[string]any{"roles": []string{"customer", "admin"}} }

	hs256, _ := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"sub": "x", "iss": issuer,
		"aud": audience, "exp": time.Now().Add(time.Minute).Unix()}).SignedString([]byte("secreto"))
	valid := sign(t, key, admin)
	parts := strings.Split(valid, ".")
	forged, _ := json.Marshal(map[string]any{"sub": "intruso", "iss": issuer, "aud": audience,
		"exp": time.Now().Add(time.Hour).Unix(), "realm_access": map[string]any{"roles": []string{"admin"}}})
	tampered := parts[0] + "." + base64.RawURLEncoding.EncodeToString(forged) + "." + parts[2]

	cases := []struct {
		name  string
		token string
		want  int
	}{
		{"admin válido", valid, http.StatusOK},
		{"sin token", "", http.StatusUnauthorized},
		{"cliente sin rol admin", sign(t, key, nil), http.StatusForbidden},
		{"issuer distinto", sign(t, key, func(c jwt.MapClaims) { admin(c); c["iss"] = "http://evil" }), http.StatusUnauthorized},
		{"audiencia distinta", sign(t, key, func(c jwt.MapClaims) { admin(c); c["aud"] = "account" }), http.StatusUnauthorized},
		{"expirado", sign(t, key, func(c jwt.MapClaims) { admin(c); c["exp"] = time.Now().Add(-time.Hour).Unix() }), http.StatusUnauthorized},
		{"otra clave", sign(t, other, admin), http.StatusUnauthorized},
		{"payload manipulado", tampered, http.StatusUnauthorized},
		{"HS256 (confusión de algoritmo)", hs256, http.StatusUnauthorized},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := call(h, tc.token).Code; got != tc.want {
				t.Fatalf("código %d, se esperaba %d", got, tc.want)
			}
		})
	}
}

func TestConfigFromEnv(t *testing.T) {
	t.Setenv("KEYCLOAK_JWKS_URL", "http://keycloak:8080/realms/techstore/protocol/openid-connect/certs")
	t.Setenv("KEYCLOAK_ISSUER", issuer)
	t.Setenv("KEYCLOAK_AUDIENCE", "")
	c, err := ConfigFromEnv()
	if err != nil || c.Audience != audience {
		t.Fatalf("config %+v, err %v", c, err)
	}
}
