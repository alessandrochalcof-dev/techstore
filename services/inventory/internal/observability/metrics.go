package observability

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"google.golang.org/grpc"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

// Metrics agrupa las series del servicio con los mismos nombres que usan los servicios NestJS.
type Metrics struct {
	registry          *prometheus.Registry
	GRPCRequests      *prometheus.CounterVec
	GRPCDuration      *prometheus.HistogramVec
	EventsPublished   *prometheus.CounterVec
	EventsConsumed    *prometheus.CounterVec
	StockReservations *prometheus.CounterVec
}

// ClientPlatform reduce la cabecera X-Client-Platform a la lista cerrada web | android | ios |
// unknown: el cliente la controla, así que nunca se usa su valor tal cual (cardinalidad).
func ClientPlatform(header string) string {
	switch p := strings.ToLower(strings.TrimSpace(header)); p {
	case "web", "android", "ios":
		return p
	default:
		return "unknown"
	}
}

func NewMetrics(service string) *Metrics {
	reg := prometheus.NewRegistry()
	labels := prometheus.Labels{"service": service}
	m := &Metrics{
		registry: reg,
		GRPCRequests: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "techstore_grpc_requests_total", Help: "Llamadas gRPC atendidas",
			ConstLabels: labels,
		}, []string{"method", "code", "client_platform"}),
		GRPCDuration: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name: "techstore_grpc_request_duration_seconds", Help: "Duración de las llamadas gRPC atendidas",
			ConstLabels: labels, Buckets: []float64{.001, .005, .01, .025, .05, .1, .25, .5, 1, 2.5},
		}, []string{"method", "code", "client_platform"}),
		EventsPublished: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "techstore_events_published_total", Help: "Eventos publicados en el exchange por routing key (result: ok | error)",
			ConstLabels: labels,
		}, []string{"routing_key", "result"}),
		EventsConsumed: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "techstore_events_consumed_total", Help: "Eventos consumidos por cola y routing key (result: ok | retry | dlq)",
			ConstLabels: labels,
		}, []string{"queue", "routing_key", "result"}),
		StockReservations: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "techstore_stock_reservations_total", Help: "Reservas de stock por resultado (result: reserved | failed)",
			ConstLabels: labels,
		}, []string{"result"}),
	}
	// Ambas series existen desde el arranque (con 0) para paneles y alertas.
	m.StockReservations.WithLabelValues("reserved")
	m.StockReservations.WithLabelValues("failed")
	reg.MustRegister(m.GRPCRequests, m.GRPCDuration, m.EventsPublished, m.EventsConsumed, m.StockReservations,
		collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	return m
}

// Handler expone GET /metrics.
func (m *Metrics) Handler() http.Handler {
	return promhttp.HandlerFor(m.registry, promhttp.HandlerOpts{})
}

// GRPCInterceptor mide cada llamada gRPC por método y código de estado.
func (m *Metrics) GRPCInterceptor() grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, h grpc.UnaryHandler) (any, error) {
		start := time.Now()
		res, err := h(ctx, req)
		platform := "unknown"
		if md, ok := metadata.FromIncomingContext(ctx); ok {
			if v := md.Get("x-client-platform"); len(v) > 0 {
				platform = ClientPlatform(v[0])
			}
		}
		labels := []string{info.FullMethod, status.Code(err).String(), platform}
		m.GRPCRequests.WithLabelValues(labels...).Inc()
		m.GRPCDuration.WithLabelValues(labels...).Observe(time.Since(start).Seconds())
		return res, err
	}
}
