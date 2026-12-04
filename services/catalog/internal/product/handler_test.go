package product

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/techstore/authgo/authtest"
)

// newTestRouter protege las escrituras con authgo y tokens RS256 firmados con una llave de test.
func newTestRouter(t *testing.T) (http.Handler, func(role string) string) {
	kc := authtest.Start(t)
	svc, _, _ := newTestService()
	h := NewHandler(svc, slog.New(slog.NewTextHandler(io.Discard, nil)))
	token := func(role string) string { return kc.Token(t, "u-"+role, role) }
	return h.Routes(kc.Validator(t).Require("admin")), token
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
	h, token := newTestRouter(t)
	cases := []struct {
		name, bearer string
		want         int
	}{
		{"sin token", "", http.StatusUnauthorized},
		{"token inválido", "x.y.z", http.StatusUnauthorized},
		{"customer", token("customer"), http.StatusForbidden},
		{"admin", token("admin"), http.StatusCreated},
	}
	for _, c := range cases {
		if rec := do(h, http.MethodPost, "/", validBody, c.bearer); rec.Code != c.want {
			t.Errorf("%s: status %d, se esperaba %d (%s)", c.name, rec.Code, c.want, rec.Body)
		}
	}
}

func TestCreateValidatesBody(t *testing.T) {
	h, token := newTestRouter(t)
	rec := do(h, http.MethodPost, "/", `{"sku":"x","name":"","category":"audio","brand":"S","priceCents":-1}`, token("admin"))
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
	if rec := do(h, http.MethodPost, "/", `{"sku":"AAA","extra":1}`, token("admin")); rec.Code != http.StatusBadRequest {
		t.Errorf("campos desconocidos deben dar 400, got %d", rec.Code)
	}
}

func TestPublicReadsAndNotFound(t *testing.T) {
	h, _ := newTestRouter(t)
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
