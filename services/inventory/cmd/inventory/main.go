// Comando inventory: `serve` (gRPC + consumer + /health), `seed`, `migrate` y `healthcheck`.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"go.opentelemetry.io/contrib/instrumentation/google.golang.org/grpc/otelgrpc"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/reflection"

	"github.com/techstore/authgo"
	inventoryv1 "github.com/techstore/inventory/gen/inventory/v1"
	"github.com/techstore/inventory/internal/config"
	"github.com/techstore/inventory/internal/database"
	"github.com/techstore/inventory/internal/events"
	"github.com/techstore/inventory/internal/grpcserver"
	"github.com/techstore/inventory/internal/logx"
	"github.com/techstore/inventory/internal/observability"
	"github.com/techstore/inventory/internal/seed"
	"github.com/techstore/inventory/internal/stock"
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
	log := logx.New(cfg.LogLevel, "inventory")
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
	log := logx.New(os.Getenv("LOG_LEVEL"), "inventory")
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

func openDB(ctx context.Context, cfg config.Config, migrate bool) (*pgxpool.Pool, error) {
	if migrate {
		if err := database.Migrate(cfg.DatabaseURL); err != nil {
			return nil, err
		}
	}
	return database.Connect(ctx, cfg.DatabaseURL)
}

func serve(ctx context.Context, cfg config.Config, log *slog.Logger) error {
	shutdownTracing, err := observability.SetupTracing(ctx, "inventory")
	if err != nil {
		return fmt.Errorf("configurando OpenTelemetry: %w", err)
	}
	defer func() {
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = shutdownTracing(sctx)
	}()
	metrics := observability.NewMetrics("inventory")

	db, err := openDB(ctx, cfg, cfg.MigrateOnStart)
	if err != nil {
		return err
	}
	defer db.Close()
	store := stock.NewStore(db)

	bus, err := events.Dial(cfg.AMQPURL, cfg.Exchange, cfg.RetryDelays, log, metrics)
	if err != nil {
		return err
	}
	defer bus.Close()
	payments := events.NewPaymentHandlers(store, log)
	consumers := []struct {
		queue, key string
		handle     events.Handler
	}{
		{events.OrderCreatedQueue, events.OrderCreated, events.NewOrderCreatedHandler(db, bus, log, metrics.StockReservations).Handle},
		{events.PaymentApprovedQueue, events.PaymentApproved, payments.Approved},
		{events.PaymentFailedQueue, events.PaymentFailed, payments.Failed},
	}
	for _, c := range consumers {
		if err := bus.DeclareQueue(c.queue, c.key); err != nil {
			return fmt.Errorf("declarando %s: %w", c.queue, err)
		}
		if err := bus.Consume(ctx, c.queue, 10, c.handle); err != nil {
			return err
		}
	}

	// Descarga la JWKS de Keycloak (y la renueva) para validar el token de cada llamada gRPC.
	authz, err := authgo.New(ctx, cfg.Auth)
	if err != nil {
		return err
	}

	// gRPC
	lis, err := net.Listen("tcp", ":"+cfg.GRPCPort)
	if err != nil {
		return err
	}
	// otelgrpc continúa la traza del cliente (Order) a partir de los metadatos traceparent.
	// TLS 1.2+ con el certificado de inventory (SAN inventory/localhost) firmado por la CA local.
	creds, err := credentials.NewServerTLSFromFile(cfg.GRPCTLSCert, cfg.GRPCTLSKey)
	if err != nil {
		return fmt.Errorf("certificado gRPC: %w", err)
	}
	gs := grpc.NewServer(
		grpc.Creds(creds),
		grpc.StatsHandler(otelgrpc.NewServerHandler()),
		grpc.ChainUnaryInterceptor(metrics.GRPCInterceptor(), grpcserver.LoggingInterceptor(log),
			grpcserver.AuthInterceptor(authz)),
	)
	inventoryv1.RegisterInventoryServiceServer(gs, grpcserver.New(store, log))
	hs := health.NewServer()
	healthpb.RegisterHealthServer(gs, hs)
	reflection.Register(gs)
	go func() {
		if err := gs.Serve(lis); err != nil {
			log.Error("gRPC detenido", "error", err)
		}
	}()

	// HTTPS /health y /metrics (mismo certificado que gRPC: solo red interna, lo usa Prometheus)
	hsrv := &http.Server{Addr: ":" + cfg.HTTPPort, ReadHeaderTimeout: 5 * time.Second,
		Handler: httpHandler(db, bus, metrics)}
	go func() {
		if err := hsrv.ListenAndServeTLS(cfg.GRPCTLSCert, cfg.GRPCTLSKey); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Error("HTTP detenido", "error", err)
		}
	}()
	log.Info("inventory listo", "grpcPort", cfg.GRPCPort, "httpPort", cfg.HTTPPort)

	var runErr error
	select {
	case <-ctx.Done():
		log.Info("apagando")
	case amqpErr := <-bus.NotifyClose():
		runErr = fmt.Errorf("conexión con RabbitMQ perdida: %v", amqpErr)
	}
	hs.Shutdown()
	gs.GracefulStop()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = hsrv.Shutdown(shutdownCtx)
	return runErr
}

func httpHandler(db *pgxpool.Pool, bus *events.Bus, metrics *observability.Metrics) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /metrics", metrics.Handler())
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		details := map[string]string{"database": "up", "rabbitmq": "up"}
		code := http.StatusOK
		if err := db.Ping(ctx); err != nil {
			details["database"], code = "down", http.StatusServiceUnavailable
		}
		if bus.IsClosed() {
			details["rabbitmq"], code = "down", http.StatusServiceUnavailable
		}
		status := "ok"
		if code != http.StatusOK {
			status = "error"
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		fmt.Fprintf(w, `{"status":%q,"details":{"database":%q,"rabbitmq":%q}}`, status, details["database"], details["rabbitmq"])
	})
	return mux
}

func runSeed(ctx context.Context, cfg config.Config, log *slog.Logger) error {
	db, err := openDB(ctx, cfg, true)
	if err != nil {
		return err
	}
	defer db.Close()
	inserted, total, err := seed.Stock(ctx, stock.NewStore(db), cfg.CatalogURL)
	if err != nil {
		return err
	}
	log.Info("seed de stock completado", "insertados", inserted, "productos", total)
	return nil
}

func healthcheck() int {
	port := os.Getenv("HTTP_PORT")
	if port == "" {
		port = "8081"
	}
	// HTTPS a localhost (SAN del certificado), validado con la CA de SSL_CERT_FILE.
	client := http.Client{Timeout: 3 * time.Second}
	res, err := client.Get("https://localhost:" + port + "/health")
	if err != nil || res.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}
