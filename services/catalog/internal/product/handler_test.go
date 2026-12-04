package product

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/techstore/catalog/internal/auth"
)

const testSecret = "test-secret"

func token(t *testing.T, role string) string {
	t.Helper()
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub": "u1", "role": role, "iss": "techstore-auth", "exp": time.Now().Add(time.Hour).Unix(),
	})
	s, err := tok.SignedString([]byte(testSecret))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func newTestRouter() http.Handler {
	svc, _, _ := newTestService()
	h := NewHandler(svc, slog.New(slog.NewTextHandler(io.Discard, nil)))
	return h.Routes(auth.RequireRole(testSecret, "techstore-auth", "admin"))
}

func do(h http.Handler, method, path, body, bearer string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

const validBody = `{"sku":"AUD-1","name":"Auriculares","category":"audio","brand":"Sony","priceCents":1999}`

func TestCreateRequiresAdmin(t *testing.T) {
	h := newTestRouter()
	cases := []struct {
		name, bearer string
		want         int
	}{
		{"sin token", "", http.StatusUnauthorized},
		{"token inválido", "x.y.z", http.StatusUnauthorized},
		{"customer", token(t, "customer"), http.StatusForbidden},
		{"admin", token(t, "admin"), http.StatusCreated},
	}
	for _, c := range cases {
		if rec := do(h, http.MethodPost, "/", validBody, c.bearer); rec.Code != c.want {
			t.Errorf("%s: status %d, se esperaba %d (%s)", c.name, rec.Code, c.want, rec.Body)
		}
	}
}

func TestCreateValidatesBody(t *testing.T) {
	h := newTestRouter()
	rec := do(h, http.MethodPost, "/", `{"sku":"x","name":"","category":"audio","brand":"S","priceCents":-1}`, token(t, "admin"))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status %d", rec.Code)
	}
	var body struct{ Errors map[string]string }
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	for _, f := range []string{"sku", "name", "priceCents"} {
		if _, ok := body.Errors[f]; !ok {
			t.Errorf("falta error de validación para %q: %v", f, body.Errors)
		}
	}
	if rec := do(h, http.MethodPost, "/", `{"sku":"AAA","extra":1}`, token(t, "admin")); rec.Code != http.StatusBadRequest {
		t.Errorf("campos desconocidos deben dar 400, got %d", rec.Code)
	}
}

func TestPublicReadsAndNotFound(t *testing.T) {
	h := newTestRouter()
	if rec := do(h, http.MethodGet, "/?page=1&pageSize=5", "", ""); rec.Code != http.StatusOK {
		t.Fatalf("listado público: %d", rec.Code)
	}
	if rec := do(h, http.MethodGet, "/?page=abc", "", ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("page no numérico: %d", rec.Code)
	}
	if rec := do(h, http.MethodGet, "/no-es-uuid", "", ""); rec.Code != http.StatusNotFound {
		t.Fatalf("id inválido: %d", rec.Code)
	}
}
