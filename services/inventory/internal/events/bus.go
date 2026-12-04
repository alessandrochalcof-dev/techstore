package events

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"sync"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"

	"github.com/techstore/inventory/internal/logx"
)

const (
	HeaderRetryCount    = "x-retry-count"
	HeaderCorrelationID = "x-correlation-id"
	HeaderOriginalKey   = "x-original-routing-key"
	HeaderLastError     = "x-last-error"
)

// ErrPermanent marca errores que no se resuelven reintentando (mensaje mal formado): van directo a la DLQ.
var ErrPermanent = errors.New("error permanente")

func Permanent(err error) error { return fmt.Errorf("%w: %w", ErrPermanent, err) }

// Bus mantiene la conexión AMQP, un canal de publicación con confirmaciones y los consumers.
type Bus struct {
	conn     *amqp.Connection
	pubCh    *amqp.Channel
	pubMu    sync.Mutex
	exchange string
	delays   []time.Duration
	log      *slog.Logger
}

func Dial(url, exchange string, delays []time.Duration, log *slog.Logger) (*Bus, error) {
	conn, err := amqp.Dial(url)
	if err != nil {
		return nil, fmt.Errorf("amqp dial: %w", err)
	}
	ch, err := conn.Channel()
	if err != nil {
		conn.Close()
		return nil, err
	}
	if err := ch.Confirm(false); err != nil {
		conn.Close()
		return nil, err
	}
	if err := ch.ExchangeDeclare(exchange, "topic", true, false, false, false, nil); err != nil {
		conn.Close()
		return nil, err
	}
	return &Bus{conn: conn, pubCh: ch, exchange: exchange, delays: delays, log: log}, nil
}

func (b *Bus) Close() error { return b.conn.Close() }

func (b *Bus) IsClosed() bool { return b.conn.IsClosed() }

// NotifyClose avisa cuando se pierde la conexión (el proceso termina y Docker lo reinicia).
func (b *Bus) NotifyClose() <-chan *amqp.Error { return b.conn.NotifyClose(make(chan *amqp.Error, 1)) }

// PublishEvent publica un sobre en el exchange topic y espera la confirmación del broker.
func (b *Bus) PublishEvent(ctx context.Context, e Envelope) error {
	body, err := json.Marshal(e)
	if err != nil {
		return err
	}
	return b.publish(ctx, b.exchange, e.Type, amqp.Publishing{
		ContentType: "application/json", DeliveryMode: amqp.Persistent, MessageId: e.EventID,
		Type: e.Type, Timestamp: e.OccurredAt, Body: body,
		Headers: amqp.Table{HeaderCorrelationID: e.CorrelationID},
	})
}

func (b *Bus) publish(ctx context.Context, exchange, key string, msg amqp.Publishing) error {
	b.pubMu.Lock()
	defer b.pubMu.Unlock()
	conf, err := b.pubCh.PublishWithDeferredConfirmWithContext(ctx, exchange, key, true, false, msg)
	if err != nil {
		return err
	}
	ok, err := conf.WaitContext(ctx)
	if err != nil {
		return err
	}
	if !ok {
		return fmt.Errorf("el broker rechazó (nack) el mensaje %s", key)
	}
	return nil
}

func retryQueue(q string, n int) string { return fmt.Sprintf("%s.retry.%d", q, n) }
func DLQ(q string) string               { return q + ".dlq" }

// DeclareQueue crea la cola durable, sus colas de reintento con TTL creciente y la DLQ.
// Reintento: se publica en q.retry.N (TTL = delays[N-1]); al expirar vuelve a q vía el exchange
// por defecto. Agotados los reintentos o ante un error permanente, el mensaje va a q.dlq.
func (b *Bus) DeclareQueue(queue string, bindingKeys ...string) error {
	ch, err := b.conn.Channel()
	if err != nil {
		return err
	}
	defer ch.Close()
	if _, err := ch.QueueDeclare(DLQ(queue), true, false, false, false, nil); err != nil {
		return err
	}
	if _, err := ch.QueueDeclare(queue, true, false, false, false, amqp.Table{
		"x-dead-letter-exchange": "", "x-dead-letter-routing-key": DLQ(queue),
	}); err != nil {
		return err
	}
	for _, key := range bindingKeys {
		if err := ch.QueueBind(queue, key, b.exchange, false, nil); err != nil {
			return err
		}
	}
	for i, d := range b.delays {
		if _, err := ch.QueueDeclare(retryQueue(queue, i+1), true, false, false, false, amqp.Table{
			"x-message-ttl": d.Milliseconds(), "x-dead-letter-exchange": "", "x-dead-letter-routing-key": queue,
		}); err != nil {
			return err
		}
	}
	return nil
}

// Handler procesa un mensaje. nil = ack; ErrPermanent = DLQ; otro error = reintento con backoff.
type Handler func(ctx context.Context, d amqp.Delivery) error

// Consume procesa la cola hasta que ctx termine. prefetch limita los mensajes en vuelo.
func (b *Bus) Consume(ctx context.Context, queue string, prefetch int, h Handler) error {
	ch, err := b.conn.Channel()
	if err != nil {
		return err
	}
	if err := ch.Qos(prefetch, 0, false); err != nil {
		return err
	}
	deliveries, err := ch.ConsumeWithContext(ctx, queue, "", false, false, false, false, nil)
	if err != nil {
		return err
	}
	go func() {
		defer ch.Close()
		for d := range deliveries {
			b.handle(ctx, queue, d, h)
		}
	}()
	return nil
}

func (b *Bus) handle(ctx context.Context, queue string, d amqp.Delivery, h Handler) {
	corr, _ := d.Headers[HeaderCorrelationID].(string)
	mctx := logx.WithCorrelationID(ctx, corr)
	err := h(mctx, d)
	if err == nil {
		_ = d.Ack(false)
		return
	}
	attempt := RetryCount(d.Headers) + 1
	target, permanent := NextDestination(queue, attempt, len(b.delays), err)
	b.log.WarnContext(mctx, "fallo procesando mensaje", "queue", queue, "routingKey", d.RoutingKey,
		"messageId", d.MessageId, "attempt", attempt, "permanent", permanent, "destination", target, "error", err)

	headers := amqp.Table{}
	for k, v := range d.Headers {
		headers[k] = v
	}
	headers[HeaderRetryCount] = int32(attempt)
	headers[HeaderLastError] = err.Error()
	if _, ok := headers[HeaderOriginalKey]; !ok {
		headers[HeaderOriginalKey] = d.RoutingKey
	}
	pubErr := b.publish(ctx, "", target, amqp.Publishing{
		ContentType: d.ContentType, DeliveryMode: amqp.Persistent, MessageId: d.MessageId,
		Type: d.Type, Timestamp: d.Timestamp, Headers: headers, Body: d.Body,
	})
	if pubErr != nil {
		b.log.ErrorContext(mctx, "no se pudo reencolar; se devuelve a la cola", "error", pubErr)
		_ = d.Nack(false, true)
		return
	}
	_ = d.Ack(false)
}

// RetryCount lee x-retry-count (0 si no existe).
func RetryCount(h amqp.Table) int {
	switch v := h[HeaderRetryCount].(type) {
	case int32:
		return int(v)
	case int64:
		return int(v)
	case int:
		return v
	case string:
		n, _ := strconv.Atoi(v)
		return n
	}
	return 0
}

// NextDestination decide la cola de destino de un mensaje fallido en su intento n (1..).
func NextDestination(queue string, attempt, maxRetries int, err error) (string, bool) {
	if errors.Is(err, ErrPermanent) {
		return DLQ(queue), true
	}
	if attempt > maxRetries {
		return DLQ(queue), false
	}
	return retryQueue(queue, attempt), false
}
