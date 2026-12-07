// Comando catalog: `serve` (por defecto), `seed`, `migrate` y `healthcheck` (para el HEALTHCHECK de Docker).
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/techstore/authgo"
	"github.com/techstore/catalog/internal/app"
	"github.com/techstore/catalog/internal/cache"
	"github.com/techstore/catalog/internal/config"
	"github.com/techstore/catalog/internal/database"
	"github.com/techstore/catalog/internal/httpx"
	"github.com/techstore/catalog/internal/observability"
	"github.com/techstore/catalog/internal/seed"
)

func main() {
	cmd := "serve"
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	if cmd == "healthcheck" {
		os.Exit(healthcheck())
	}
	if cmd == "migrate" {
		os.Exit(runMigrate())
	}

	cfg, err := config.Load()
	log := newLogger(cfg.LogLevel)
	if err != nil {
		log.Error("configuración inválida", "error", err)
		os.Exit(1)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	switch cmd {
	case "serve":
		err = serve(ctx, cfg, log)
	case "seed":
		err = runSeed(ctx, cfg, log)
	default:
		err = fmt.Errorf("comando desconocido %q (usa serve, seed, migrate o healthcheck)", cmd)
	}
	if err != nil {
		log.Error("terminado con error", "error", err)
		os.Exit(1)
	}
}

// runMigrate aplica las migraciones pendientes y termina (Job de Kubernetes). Solo necesita
// las variables de la base de datos.
func runMigrate() int {
	log := newLogger(os.Getenv("LOG_LEVEL"))
	url, err := config.DatabaseURLFromEnv()
	if err == nil {
		err = database.Migrate(url)
	}
	if err != nil {
		log.Error("migraciones fallidas", "error", err)
		return 1
	}
	log.Info("migraciones aplicadas")
	return 0
}

func newLogger(level string) *slog.Logger {
	var lvl slog.Level
	_ = lvl.UnmarshalText([]byte(level))
	base := slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: lvl,
		ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
			if a.Key == slog.MessageKey {
				a.Key = "message"
			}
			return a
		},
	})
	return slog.New(httpx.LogHandler{Handler: base}).With("service", "catalog")
}

func serve(ctx context.Context, cfg config.Config, log *slog.Logger) error {
	shutdownTracing, err := observability.SetupTracing(ctx, "catalog")
	if err != nil {
		return fmt.Errorf("configurando OpenTelemetry: %w", err)
	}
	defer func() {
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = shutdownTracing(sctx)
	}()
	if cfg.MigrateOnStart {
		if err := database.Migrate(cfg.DatabaseURL); err != nil {
			return err
		}
	}
	db, err := database.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer db.Close()
	rdb := redis.NewClient(&redis.Options{Addr: cfg.RedisAddr, Password: cfg.RedisPass})
	defer rdb.Close()

	// Descarga la JWKS de Keycloak y la renueva en segundo plano (rotación de claves).
	authz, err := authgo.New(ctx, cfg.Auth)
	if err != nil {
		return err
	}

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           app.NewRouter(cfg, db, rdb, authz, log),
		ReadHeaderTimeout: 5 * time.Second,
		TLSConfig:         &tls.Config{MinVersion: tls.VersionTLS12},
	}
	errc := make(chan error, 1)
	go func() { errc <- srv.ListenAndServeTLS(cfg.TLSCert, cfg.TLSKey) }()
	log.Info("catalog escuchando", "port", cfg.Port)

	select {
	case err := <-errc:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
		log.Info("apagando")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return srv.Shutdown(shutdownCtx)
	}
	return nil
}

func runSeed(ctx context.Context, cfg config.Config, log *slog.Logger) error {
	if err := database.Migrate(cfg.DatabaseURL); err != nil {
		return err
	}
	db, err := database.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer db.Close()
	inserted, err := seed.Products(ctx, db)
	if err != nil {
		return err
	}
	rdb := redis.NewClient(&redis.Options{Addr: cfg.RedisAddr, Password: cfg.RedisPass})
	defer rdb.Close()
	if err := cache.NewRedis(rdb, cfg.CacheTTL).BumpListGeneration(ctx); err != nil {
		log.Warn("no se pudo invalidar la caché de listados", "error", err)
	}
	log.Info("seed de productos completado", "insertados", inserted, "total", len(seed.Catalog))
	return nil
}

func healthcheck() int {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	// HTTPS a localhost (SAN del certificado), validado con la CA de SSL_CERT_FILE.
	client := http.Client{Timeout: 3 * time.Second}
	res, err := client.Get("https://localhost:" + port + "/health")
	if err != nil || res.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}
