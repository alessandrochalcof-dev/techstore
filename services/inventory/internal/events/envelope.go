// Package events implementa el Event Bus sobre RabbitMQ: sobre de eventos (igual que
// packages/contracts), publicación con confirmaciones y consumo con reintentos y DLQ.
package events

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
)

const (
	OrderCreated  = "order.created"
	StockReserved = "stock.reserved"
	StockFailed   = "stock.failed"
)

// Envelope es el sobre común definido en packages/contracts (eventId, type, version...).
type Envelope struct {
	EventID       string          `json:"eventId"`
	Type          string          `json:"type"`
	Version       int             `json:"version"`
	OccurredAt    time.Time       `json:"occurredAt"`
	CorrelationID string          `json:"correlationId"`
	Payload       json.RawMessage `json:"payload"`
}

func NewEnvelope(eventType, correlationID string, payload any) (Envelope, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return Envelope{}, err
	}
	return Envelope{EventID: uuid.NewString(), Type: eventType, Version: 1,
		OccurredAt: time.Now().UTC(), CorrelationID: correlationID, Payload: raw}, nil
}

// ParseEnvelope valida los campos comunes y el tipo/versión esperados.
func ParseEnvelope(body []byte, wantType string, wantVersion int) (Envelope, error) {
	var e Envelope
	if err := json.Unmarshal(body, &e); err != nil {
		return e, fmt.Errorf("JSON inválido: %w", err)
	}
	if _, err := uuid.Parse(e.EventID); err != nil {
		return e, fmt.Errorf("eventId inválido")
	}
	if e.Type != wantType || e.Version != wantVersion {
		return e, fmt.Errorf("se esperaba %s v%d, llegó %s v%d", wantType, wantVersion, e.Type, e.Version)
	}
	if e.CorrelationID == "" || e.OccurredAt.IsZero() || len(e.Payload) == 0 {
		return e, fmt.Errorf("sobre incompleto")
	}
	return e, nil
}

// --- Payloads v1 (ver packages/contracts/src/events) ---

type OrderItem struct {
	ProductID string `json:"productId"`
	Quantity  int32  `json:"quantity"`
	UnitPrice int64  `json:"unitPrice"`
}

type OrderCreatedV1 struct {
	OrderID string      `json:"orderId"`
	UserID  string      `json:"userId"`
	Items   []OrderItem `json:"items"`
	Total   int64       `json:"total"`
}

func (p OrderCreatedV1) Validate() error {
	if _, err := uuid.Parse(p.OrderID); err != nil {
		return fmt.Errorf("orderId inválido")
	}
	if _, err := uuid.Parse(p.UserID); err != nil {
		return fmt.Errorf("userId inválido")
	}
	if len(p.Items) == 0 {
		return fmt.Errorf("el pedido no tiene ítems")
	}
	for _, it := range p.Items {
		if _, err := uuid.Parse(it.ProductID); err != nil || it.Quantity <= 0 || it.UnitPrice < 0 {
			return fmt.Errorf("ítem inválido: %+v", it)
		}
	}
	if p.Total < 0 {
		return fmt.Errorf("total inválido")
	}
	return nil
}

type StockReservedV1 struct {
	OrderID string `json:"orderId"`
	UserID  string `json:"userId"`
	Total   int64  `json:"total"`
}

type StockFailedV1 struct {
	OrderID string `json:"orderId"`
	UserID  string `json:"userId"`
	Reason  string `json:"reason"`
}
