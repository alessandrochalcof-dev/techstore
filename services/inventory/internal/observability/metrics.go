package observability

import (
	"context"
	"net/http"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"google.golang.org/grpc"
	"google.golang.org/grpc/status"
)

// Metrics agrupa las series del servicio con los mismos nombres que usan los servicios NestJS.
type Metrics struct {
	registry          *prometheus.Registry
	GRPCDuration      *prometheus.HistogramVec
	MessagesPublished *prometheus.CounterVec
	MessagesConsumed  *prometheus.CounterVec
}

func NewMetrics(service string) *Metrics {
	reg := prometheus.NewRegistry()
	labels := prometheus.Labels{"service": service}
	m := &Metrics{
		registry: reg,
		GRPCDuration: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name: "techstore_grpc_request_duration_seconds", Help: "Duración de las llamadas gRPC atendidas",
			ConstLabels: labels, Buckets: []float64{.001, .005, .01, .025, .05, .1, .25, .5, 1, 2.5},
		}, []string{"method", "code"}),
		MessagesPublished: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "techstore_messages_published_total", Help: "Eventos publicados en el exchange (result: ok | error)",
			ConstLabels: labels,
		}, []string{"routing_key", "result"}),
		MessagesConsumed: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "techstore_messages_consumed_total", Help: "Mensajes consumidos (result: ok | retry | dlq)",
			ConstLabels: labels,
		}, []string{"queue", "routing_key", "result"}),
	}
	reg.MustRegister(m.GRPCDuration, m.MessagesPublished, m.MessagesConsumed,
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
		m.GRPCDuration.WithLabelValues(info.FullMethod, status.Code(err).String()).
			Observe(time.Since(start).Seconds())
		return res, err
	}
}
