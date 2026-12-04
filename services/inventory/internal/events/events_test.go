package events

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"
	amqp "github.com/rabbitmq/amqp091-go"

	"github.com/techstore/inventory/internal/stock"
)

func validOrderCreated(t *testing.T) []byte {
	t.Helper()
	e, err := NewEnvelope(OrderCreated, "corr-1", OrderCreatedV1{
		OrderID: uuid.NewString(), UserID: uuid.NewString(), Total: 2000,
		Items: []OrderItem{{ProductID: uuid.NewString(), Quantity: 2, UnitPrice: 1000}},
	})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(e)
	return b
}

func TestDecodeOrderCreated(t *testing.T) {
	if _, p, err := DecodeOrderCreated(validOrderCreated(t)); err != nil || len(p.Items) != 1 {
		t.Fatalf("evento válido rechazado: %v", err)
	}
	bad := map[string]string{
		"json roto":        `{`,
		"tipo incorrecto":  `{"eventId":"` + uuid.NewString() + `","type":"stock.failed","version":1,"occurredAt":"2026-01-01T00:00:00Z","correlationId":"c","payload":{}}`,
		"versión 2":        `{"eventId":"` + uuid.NewString() + `","type":"order.created","version":2,"occurredAt":"2026-01-01T00:00:00Z","correlationId":"c","payload":{}}`,
		"sin ítems":        `{"eventId":"` + uuid.NewString() + `","type":"order.created","version":1,"occurredAt":"2026-01-01T00:00:00Z","correlationId":"c","payload":{"orderId":"` + uuid.NewString() + `","userId":"` + uuid.NewString() + `","items":[],"total":0}}`,
		"eventId inválido": `{"eventId":"x","type":"order.created","version":1,"occurredAt":"2026-01-01T00:00:00Z","correlationId":"c","payload":{}}`,
	}
	for name, body := range bad {
		if _, _, err := DecodeOrderCreated([]byte(body)); err == nil {
			t.Errorf("%s: se esperaba error", name)
		}
	}
}

func TestResultEvent(t *testing.T) {
	p := OrderCreatedV1{OrderID: uuid.NewString(), UserID: uuid.NewString(), Total: 500}
	ok, _ := ResultEvent("c1", p, stock.ReserveResult{Reserved: true})
	if ok.Type != StockReserved || ok.CorrelationID != "c1" || ok.Version != 1 {
		t.Fatalf("stock.reserved incorrecto: %+v", ok)
	}
	ko, _ := ResultEvent("c1", p, stock.ReserveResult{Reason: "sin stock"})
	if ko.Type != StockFailed {
		t.Fatalf("se esperaba stock.failed: %+v", ko)
	}
	if ok.EventID == ko.EventID {
		t.Fatal("cada evento debe tener su propio eventId")
	}
}

func TestNextDestinationBackoffAndDLQ(t *testing.T) {
	q := "inventory.order-created"
	transient := errors.New("postgres caído")
	cases := []struct {
		attempt int
		err     error
		want    string
	}{
		{1, transient, q + ".retry.1"},
		{2, transient, q + ".retry.2"},
		{3, transient, q + ".retry.3"},
		{4, transient, q + ".dlq"},
		{1, Permanent(errors.New("json roto")), q + ".dlq"},
	}
	for _, c := range cases {
		if got, _ := NextDestination(q, c.attempt, 3, c.err); got != c.want {
			t.Errorf("intento %d (%v): %s, se esperaba %s", c.attempt, c.err, got, c.want)
		}
	}
}

func TestRetryCount(t *testing.T) {
	for _, c := range []struct {
		h    amqp.Table
		want int
	}{
		{amqp.Table{}, 0}, {amqp.Table{HeaderRetryCount: int32(2)}, 2},
		{amqp.Table{HeaderRetryCount: int64(3)}, 3}, {amqp.Table{HeaderRetryCount: "1"}, 1},
	} {
		if got := RetryCount(c.h); got != c.want {
			t.Errorf("RetryCount(%v) = %d, se esperaba %d", c.h, got, c.want)
		}
	}
}
