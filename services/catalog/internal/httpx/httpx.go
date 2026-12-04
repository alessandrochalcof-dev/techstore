// Package httpx agrupa utilidades HTTP: respuestas JSON, correlation-id y log de accesos.
package httpx

import (
	"context"
	"encoding/json"
	"go.opentelemetry.io/otel/trace"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/google/uuid"
)

const CorrelationHeader = "X-Correlation-ID"

type corrKey struct{}

func CorrelationID(ctx context.Context) string {
	id, _ := ctx.Value(corrKey{}).(string)
	return id
}

// Correlation toma X-Correlation-ID (lo pone Kong) o genera uno, y lo devuelve en la respuesta.
func Correlation(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get(CorrelationHeader)
		if id == "" {
			id = uuid.NewString()
		}
		w.Header().Set(CorrelationHeader, id)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), corrKey{}, id)))
	})
}

// AccessLog registra cada petición en JSON (excepto /health).
func AccessLog(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
			next.ServeHTTP(ww, r)
			if r.URL.Path == "/health" {
				return
			}
			log.InfoContext(r.Context(), "request completed",
				"method", r.Method, "path", r.URL.Path, "status", ww.Status(),
				"durationMs", time.Since(start).Milliseconds())
		})
	}
}

// LogHandler añade correlationId y trace_id a cada registro con el contexto de la petición.
type LogHandler struct{ slog.Handler }

func (h LogHandler) Handle(ctx context.Context, r slog.Record) error {
	if id := CorrelationID(ctx); id != "" {
		r.AddAttrs(slog.String("correlationId", id))
	}
	if sc := trace.SpanContextFromContext(ctx); sc.IsValid() {
		r.AddAttrs(slog.String("trace_id", sc.TraceID().String()), slog.String("span_id", sc.SpanID().String()))
	}
	return h.Handler.Handle(ctx, r)
}

func (h LogHandler) WithAttrs(a []slog.Attr) slog.Handler { return LogHandler{h.Handler.WithAttrs(a)} }
func (h LogHandler) WithGroup(n string) slog.Handler      { return LogHandler{h.Handler.WithGroup(n)} }

func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

type ErrorBody struct {
	StatusCode    int               `json:"statusCode"`
	Message       string            `json:"message"`
	Errors        map[string]string `json:"errors,omitempty"`
	CorrelationID string            `json:"correlationId,omitempty"`
}

func Error(w http.ResponseWriter, r *http.Request, status int, msg string) {
	JSON(w, status, ErrorBody{StatusCode: status, Message: msg, CorrelationID: CorrelationID(r.Context())})
}

func ValidationError(w http.ResponseWriter, r *http.Request, fields map[string]string) {
	JSON(w, http.StatusBadRequest, ErrorBody{StatusCode: http.StatusBadRequest, Message: "Datos inválidos",
		Errors: fields, CorrelationID: CorrelationID(r.Context())})
}
