//go:build integration

package app_test

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/redis/go-redis/v9"
	"github.com/testcontainers/testcontainers-go"
	tcpostgres "github.com/testcontainers/testcontainers-go/modules/postgres"
	tcredis "github.com/testcontainers/testcontainers-go/modules/redis"
	"github.com/testcontainers/testcontainers-go/wait"

	"github.com/techstore/catalog/internal/app"
	"github.com/techstore/catalog/internal/config"
	"github.com/techstore/catalog/internal/database"
	"github.com/techstore/catalog/internal/product"
	"github.com/techstore/catalog/internal/seed"
)

const secret = "integration-secret"

// TestCatalogIntegration levanta Postgres 16 y Redis reales con Testcontainers y prueba
// migraciones, seed, búsqueda, filtro, paginación, caché/invalidación y autorización.
func TestCatalogIntegration(t *testing.T) {
	ctx := context.Background()

	pg, err := tcpostgres.Run(ctx, "postgres:16-alpine",
		tcpostgres.WithDatabase("catalog_db"), tcpostgres.WithUsername("test"), tcpostgres.WithPassword("test"),
		testcontainers.WithWaitStrategy(wait.ForLog("database system is ready to accept connections").
			WithOccurrence(2).WithStartupTimeout(60*time.Second)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = testcontainers.TerminateContainer(pg) })
	rc, err := tcredis.Run(ctx, "redis:7-alpine")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = testcontainers.TerminateContainer(rc) })

	dbURL, _ := pg.ConnectionString(ctx, "sslmode=disable")
	redisURL, _ := rc.ConnectionString(ctx)
	ropts, _ := redis.ParseURL(redisURL)

	if err := database.Migrate(dbURL); err != nil {
		t.Fatal(err)
	}
	db, err := database.Connect(ctx, dbURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if n, err := seed.Products(ctx, db); err != nil || n != 30 {
		t.Fatalf("seed: n=%d err=%v", n, err)
	}
	if n, _ := seed.Products(ctx, db); n != 0 {
		t.Fatalf("el seed debe ser idempotente, insertó %d", n)
	}
	rdb := redis.NewClient(ropts)
	t.Cleanup(func() { _ = rdb.Close() })

	cfg := config.Config{JWTSecret: secret, JWTIssuer: "techstore-auth", CacheTTL: time.Minute}
	srv := httptest.NewServer(app.NewRouter(cfg, db, rdb, slog.New(slog.NewTextHandler(io.Discard, nil))))
	t.Cleanup(srv.Close)

	t.Run("health", func(t *testing.T) {
		res := call(t, srv, "GET", "/health", "", "")
		expectStatus(t, res, 200)
	})

	t.Run("listado paginado", func(t *testing.T) {
		var page product.Page
		decode(t, call(t, srv, "GET", "/api/products?page=2&pageSize=10", "", ""), 200, &page)
		if page.Total != 30 || page.TotalPages != 3 || len(page.Items) != 10 || page.Page != 2 {
			t.Fatalf("página inesperada: total=%d pages=%d items=%d", page.Total, page.TotalPages, len(page.Items))
		}
	})

	t.Run("búsqueda y filtro", func(t *testing.T) {
		var page product.Page
		decode(t, call(t, srv, "GET", "/api/products?q=macbook", "", ""), 200, &page)
		if page.Total != 1 || !strings.Contains(page.Items[0].Name, "MacBook") {
			t.Fatalf("búsqueda macbook: %+v", page)
		}
		decode(t, call(t, srv, "GET", "/api/products?category=audio", "", ""), 200, &page)
		if page.Total != 4 {
			t.Fatalf("categoría audio: total=%d", page.Total)
		}
		decode(t, call(t, srv, "GET", "/api/products?q=samsung&category=monitores", "", ""), 200, &page)
		if page.Total != 1 {
			t.Fatalf("samsung+monitores: total=%d", page.Total)
		}
		decode(t, call(t, srv, "GET", "/api/products?q=100%25", "", ""), 200, &page)
		if page.Total != 0 {
			t.Fatalf("el %% debe tratarse como literal: total=%d", page.Total)
		}
	})

	t.Run("CRUD admin con caché e invalidación", func(t *testing.T) {
		admin, customer := sign(t, "admin"), sign(t, "customer")
		body := `{"sku":"TST-001","name":"Producto de prueba","category":"audio","brand":"Test","priceCents":1234}`

		expectStatus(t, call(t, srv, "POST", "/api/products", body, customer), 403)
		var created product.Product
		decode(t, call(t, srv, "POST", "/api/products", body, admin), 201, &created)
		expectStatus(t, call(t, srv, "POST", "/api/products", body, admin), 409)

		var got product.Product
		decode(t, call(t, srv, "GET", "/api/products/"+created.ID, "", ""), 200, &got)
		if exists, _ := rdb.Exists(ctx, "catalog:product:"+created.ID).Result(); exists != 1 {
			t.Fatal("el detalle debería estar en Redis")
		}

		upd := strings.Replace(body, "1234", "999", 1)
		expectStatus(t, call(t, srv, "PUT", "/api/products/"+created.ID, upd, admin), 200)
		decode(t, call(t, srv, "GET", "/api/products/"+created.ID, "", ""), 200, &got)
		if got.PriceCents != 999 {
			t.Fatalf("tras editar se sirvió un valor cacheado obsoleto: %d", got.PriceCents)
		}

		var page product.Page
		decode(t, call(t, srv, "GET", "/api/products?category=audio", "", ""), 200, &page)
		if page.Total != 5 {
			t.Fatalf("el listado no refleja el alta: total=%d", page.Total)
		}
		expectStatus(t, call(t, srv, "DELETE", "/api/products/"+created.ID, "", customer), 403)
		expectStatus(t, call(t, srv, "DELETE", "/api/products/"+created.ID, "", admin), 204)
		expectStatus(t, call(t, srv, "GET", "/api/products/"+created.ID, "", ""), 404)
		decode(t, call(t, srv, "GET", "/api/products?category=audio", "", ""), 200, &page)
		if page.Total != 4 {
			t.Fatalf("el listado no refleja la baja: total=%d", page.Total)
		}
	})
}

func sign(t *testing.T, role string) string {
	t.Helper()
	s, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub": "u-" + role, "role": role, "iss": "techstore-auth", "exp": time.Now().Add(time.Hour).Unix(),
	}).SignedString([]byte(secret))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func call(t *testing.T, srv *httptest.Server, method, path, body, bearer string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = res.Body.Close() })
	return res
}

func expectStatus(t *testing.T, res *http.Response, want int) {
	t.Helper()
	if res.StatusCode != want {
		b, _ := io.ReadAll(res.Body)
		t.Fatalf("%s %s: status %d, se esperaba %d: %s", res.Request.Method, res.Request.URL.Path, res.StatusCode, want, b)
	}
}

func decode(t *testing.T, res *http.Response, want int, dst any) {
	t.Helper()
	expectStatus(t, res, want)
	if err := json.NewDecoder(res.Body).Decode(dst); err != nil {
		t.Fatal(err)
	}
}
