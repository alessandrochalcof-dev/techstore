// Package app ensambla dependencias y el router HTTP (lo usan main y las pruebas de integración).
package app

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"

	"github.com/techstore/authgo"
	"github.com/techstore/catalog/internal/cache"
	"github.com/techstore/catalog/internal/config"
	"github.com/techstore/catalog/internal/httpx"
	"github.com/techstore/catalog/internal/observability"
	"github.com/techstore/catalog/internal/product"
)

// NewRouter monta el API. authz valida el token de Keycloak (Kong ya lo validó: aquí se repite
// por defensa en profundidad y se aplica el rol admin, que Kong no comprueba).
func NewRouter(cfg config.Config, db *pgxpool.Pool, rdb *redis.Client, authz *authgo.Validator, log *slog.Logger) http.Handler {
	svc := product.NewService(product.NewPgRepository(db), cache.NewRedis(rdb, cfg.CacheTTL), log)
	h := product.NewHandler(svc, log)

	metrics := observability.NewMetrics("catalog")
	r := chi.NewRouter()
	r.Use(httpx.Correlation, middleware.Recoverer, metrics.Middleware, httpx.AccessLog(log))
	r.Get("/health", health(db, rdb))
	r.Method(http.MethodGet, "/metrics", metrics.Handler())
	r.Mount("/api/products", h.Routes(authz.WithErrorWriter(httpx.Error).Require("admin")))
	// otelhttp abre el span de servidor continuando el traceparent de Kong u Order.
	return otelhttp.NewHandler(r, "catalog", otelhttp.WithFilter(func(req *http.Request) bool {
		return req.URL.Path != "/health" && req.URL.Path != "/metrics"
	}), otelhttp.WithSpanNameFormatter(func(_ string, req *http.Request) string {
		return req.Method + " " + req.URL.Path
	}))
}

func health(db *pgxpool.Pool, rdb *redis.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		checks := map[string]string{"database": "up", "redis": "up"}
		status := http.StatusOK
		if err := db.Ping(ctx); err != nil {
			checks["database"], status = "down", http.StatusServiceUnavailable
		}
		if err := rdb.Ping(ctx).Err(); err != nil {
			checks["redis"], status = "down", http.StatusServiceUnavailable
		}
		overall := "ok"
		if status != http.StatusOK {
			overall = "error"
		}
		httpx.JSON(w, status, map[string]any{"status": overall, "details": checks})
	}
}
