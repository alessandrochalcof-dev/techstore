package events

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"

	"github.com/google/uuid"
	amqp "github.com/rabbitmq/amqp091-go"
)

const (
	PaymentApproved = "payment.approved"
	PaymentFailed   = "payment.failed"

	PaymentApprovedQueue = "inventory.payment-approved"
	PaymentFailedQueue   = "inventory.payment-failed"
)

type paymentPayload struct {
	OrderID string `json:"orderId"`
}

// Settler lo implementa stock.Store.
type Settler interface {
	Release(ctx context.Context, orderID string) (bool, error)
	Commit(ctx context.Context, orderID string) (bool, error)
}

// PaymentHandlers cierran las reservas según el resultado del pago.
// Son idempotentes por naturaleza: solo actúan sobre reservas en estado RESERVED.
type PaymentHandlers struct {
	store Settler
	log   *slog.Logger
}

func NewPaymentHandlers(store Settler, log *slog.Logger) *PaymentHandlers {
	return &PaymentHandlers{store: store, log: log}
}

// Approved consolida la reserva (las unidades quedan vendidas).
func (h *PaymentHandlers) Approved(ctx context.Context, d amqp.Delivery) error {
	orderID, err := decodeOrderID(d.Body, PaymentApproved)
	if err != nil {
		return Permanent(err)
	}
	changed, err := h.store.Commit(ctx, orderID)
	if err != nil {
		return err
	}
	h.log.InfoContext(ctx, "reserva consolidada tras pago aprobado", "orderId", orderID, "changed", changed)
	return nil
}

// Failed es la compensación de la saga: libera el stock reservado.
func (h *PaymentHandlers) Failed(ctx context.Context, d amqp.Delivery) error {
	orderID, err := decodeOrderID(d.Body, PaymentFailed)
	if err != nil {
		return Permanent(err)
	}
	released, err := h.store.Release(ctx, orderID)
	if err != nil {
		return err
	}
	h.log.InfoContext(ctx, "stock liberado por pago rechazado", "orderId", orderID, "released", released)
	return nil
}

func decodeOrderID(body []byte, eventType string) (string, error) {
	e, err := ParseEnvelope(body, eventType, 1)
	if err != nil {
		return "", err
	}
	var p paymentPayload
	if err := json.Unmarshal(e.Payload, &p); err != nil {
		return "", err
	}
	if _, err := uuid.Parse(p.OrderID); err != nil {
		return "", fmt.Errorf("orderId inválido")
	}
	return p.OrderID, nil
}
