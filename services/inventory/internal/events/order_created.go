package events

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	amqp "github.com/rabbitmq/amqp091-go"

	"github.com/techstore/inventory/internal/stock"
)

const OrderCreatedQueue = "inventory.order-created"

// Publisher es lo que necesita el handler para publicar (lo implementa Bus).
type Publisher interface {
	PublishEvent(ctx context.Context, e Envelope) error
}

// OrderCreatedHandler reserva stock para cada order.created y publica stock.reserved / stock.failed.
//
// Idempotencia: la reserva y el registro en processed_events (con el evento resultante) se
// guardan en la misma transacción. Si el mensaje se reentrega, no se vuelve a reservar: se
// republica el mismo evento resultante (mismo eventId), por si la publicación anterior falló.
type OrderCreatedHandler struct {
	db           *pgxpool.Pool
	pub          Publisher
	log          *slog.Logger
	reservations *prometheus.CounterVec
}

// NewOrderCreatedHandler: reservations cuenta cada reserva nueva por resultado (reserved | failed).
func NewOrderCreatedHandler(db *pgxpool.Pool, pub Publisher, log *slog.Logger, reservations *prometheus.CounterVec) *OrderCreatedHandler {
	return &OrderCreatedHandler{db: db, pub: pub, log: log, reservations: reservations}
}

func (h *OrderCreatedHandler) Handle(ctx context.Context, d amqp.Delivery) error {
	in, payload, err := DecodeOrderCreated(d.Body)
	if err != nil {
		return Permanent(err)
	}

	var result Envelope
	var duplicate bool
	err = pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
		var stored []byte
		err := tx.QueryRow(ctx, "SELECT result_body FROM processed_events WHERE event_id = $1", in.EventID).Scan(&stored)
		if err == nil {
			duplicate = true
			return json.Unmarshal(stored, &result)
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		items := make([]stock.Item, len(payload.Items))
		for i, it := range payload.Items {
			items[i] = stock.Item{ProductID: it.ProductID, Quantity: it.Quantity}
		}
		res, err := stock.ReserveTx(ctx, tx, payload.OrderID, items)
		if err != nil {
			return err
		}
		result, err = ResultEvent(in.CorrelationID, payload, res)
		if err != nil {
			return err
		}
		body, err := json.Marshal(result)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO processed_events (event_id, routing_key, result_routing_key, result_body)
			VALUES ($1, $2, $3, $4)`, in.EventID, OrderCreated, result.Type, body)
		return err
	})
	if err != nil {
		return err
	}
	// Solo reservas nuevas y confirmadas en la base: una reentrega (duplicate) no cuenta otra vez.
	if !duplicate {
		outcome := "failed"
		if result.Type == StockReserved {
			outcome = "reserved"
		}
		h.reservations.WithLabelValues(outcome).Inc()
	}
	if err := h.pub.PublishEvent(ctx, result); err != nil {
		return err
	}
	h.log.InfoContext(ctx, "order.created procesado", "orderId", payload.OrderID,
		"result", result.Type, "duplicate", duplicate)
	return nil
}

// DecodeOrderCreated valida el sobre y el payload v1.
func DecodeOrderCreated(body []byte) (Envelope, OrderCreatedV1, error) {
	var p OrderCreatedV1
	e, err := ParseEnvelope(body, OrderCreated, 1)
	if err != nil {
		return e, p, err
	}
	if err := json.Unmarshal(e.Payload, &p); err != nil {
		return e, p, err
	}
	return e, p, p.Validate()
}

// ResultEvent construye stock.reserved o stock.failed según el resultado de la reserva.
func ResultEvent(correlationID string, p OrderCreatedV1, res stock.ReserveResult) (Envelope, error) {
	if res.Reserved {
		return NewEnvelope(StockReserved, correlationID, StockReservedV1{OrderID: p.OrderID, UserID: p.UserID, Total: p.Total})
	}
	return NewEnvelope(StockFailed, correlationID, StockFailedV1{OrderID: p.OrderID, UserID: p.UserID, Reason: res.Reason})
}
