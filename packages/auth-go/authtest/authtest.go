// Package authtest es solo para pruebas: firma access tokens RS256 como Keycloak con una llave
// de test y publica su JWKS en un servidor HTTP local.
package authtest

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/techstore/authgo"
)

const Issuer = "http://localhost:8180/realms/techstore"

type Keycloak struct {
	Config authgo.Config
	key    *rsa.PrivateKey
}

// Start levanta la JWKS de prueba; se cierra al terminar el test.
func Start(t testing.TB) *Keycloak {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	b64 := base64.RawURLEncoding.EncodeToString
	jwk := map[string]any{"kty": "RSA", "kid": "test-key", "alg": "RS256", "use": "sig",
		"n": b64(key.N.Bytes()), "e": b64(big.NewInt(int64(key.E)).Bytes())}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []any{jwk}})
	}))
	t.Cleanup(srv.Close)
	return &Keycloak{key: key, Config: authgo.Config{
		JWKSURL: srv.URL + "/realms/techstore/protocol/openid-connect/certs",
		Issuer:  Issuer, Audience: "techstore-api", Leeway: time.Second,
	}}
}

// Token firma un access token para sub con los roles del realm indicados.
func (k *Keycloak) Token(t testing.TB, sub string, roles ...string) string {
	t.Helper()
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"sub": sub, "iss": k.Config.Issuer, "aud": []string{k.Config.Audience, "account"},
		"exp": time.Now().Add(5 * time.Minute).Unix(), "iat": time.Now().Unix(),
		"email": sub + "@techstore.test", "realm_access": map[string]any{"roles": roles},
	})
	tok.Header["kid"] = "test-key"
	s, err := tok.SignedString(k.key)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// Validator crea un authgo.Validator real que descarga la JWKS de prueba por HTTP.
func (k *Keycloak) Validator(t testing.TB) *authgo.Validator {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	v, err := authgo.New(ctx, k.Config)
	if err != nil {
		t.Fatal(err)
	}
	return v
}
