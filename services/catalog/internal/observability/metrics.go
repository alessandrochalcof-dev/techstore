package observability

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Metrics agrupa las series HTTP del servicio (mismos nombres que en los servicios NestJS).
type Metrics struct {
	registry     *prometheus.Registry
	HTTPRequests *prometheus.CounterVec
	HTTPDuration *prometheus.HistogramVec
}

var httpLabels = []string{"method", "route", "status", "client_platform"}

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
	m := &Metrics{
		registry: reg,
		HTTPRequests: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "techstore_http_requests_total", Help: "Peticiones HTTP atendidas",
			ConstLabels: prometheus.Labels{"service": service},
		}, httpLabels),
		HTTPDuration: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name: "techstore_http_request_duration_seconds", Help: "Duración de las peticiones HTTP atendidas",
			ConstLabels: prometheus.Labels{"service": service},
			Buckets:     []float64{.005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5},
		}, httpLabels),
	}
	reg.MustRegister(m.HTTPRequests, m.HTTPDuration, collectors.NewGoCollector(),
		collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	return m
}

// Handler expone GET /metrics.
func (m *Metrics) Handler() http.Handler {
	return promhttp.HandlerFor(m.registry, promhttp.HandlerOpts{})
}

// Middleware mide cada petición con el patrón de ruta de chi (/api/products/{id}).
func (m *Metrics) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" || r.URL.Path == "/metrics" {
			next.ServeHTTP(w, r)
			return
		}
		start := time.Now()
		ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
		next.ServeHTTP(ww, r)
		route := "unmatched"
		if rc := chi.RouteContext(r.Context()); rc != nil && rc.RoutePattern() != "" {
			route = rc.RoutePattern()
		}
		status := ww.Status()
		if status == 0 {
			status = http.StatusOK
		}
		labels := []string{r.Method, route, strconv.Itoa(status), ClientPlatform(r.Header.Get("X-Client-Platform"))}
		m.HTTPRequests.WithLabelValues(labels...).Inc()
		m.HTTPDuration.WithLabelValues(labels...).Observe(time.Since(start).Seconds())
	})
}
