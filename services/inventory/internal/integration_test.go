//go:build integration

package internal_test

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"testing"
	"time"

	"github.com/google/uuid"
	amqp "github.com/rabbitmq/amqp091-go"
	"github.com/testcontainers/testcontainers-go"
	tcpostgres "github.com/testcontainers/testcontainers-go/modules/postgres"
	tcrabbit "github.com/testcontainers/testcontainers-go/modules/rabbitmq"
	"github.com/testcontainers/testcontainers-go/wait"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"

	"github.com/techstore/authgo/authtest"

	inventoryv1 "github.com/techstore/inventory/gen/inventory/v1"
	"github.com/techstore/inventory/internal/database"
	"github.com/techstore/inventory/internal/events"
	"github.com/techstore/inventory/internal/grpcserver"
	"github.com/techstore/inventory/internal/observability"
	"github.com/techstore/inventory/internal/stock"
)

const exchange = "techstore.events"

func TestInventoryIntegration(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))

	pg, err := tcpostgres.Run(ctx, "postgres:16-alpine",
		tcpostgres.WithDatabase("inventory_db"), tcpostgres.WithUsername("test"), tcpostgres.WithPassword("test"),
		testcontainers.WithWaitStrategy(wait.ForLog("database system is ready to accept connections").
			WithOccurrence(2).WithStartupTimeout(60*time.Second)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = testcontainers.TerminateContainer(pg) })
	rmq, err := tcrabbit.Run(ctx, "rabbitmq:3.13-management-alpine")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = testcontainers.TerminateContainer(rmq) })

	dbURL, _ := pg.ConnectionString(ctx, "sslmode=disable")
	amqpURL, _ := rmq.AmqpURL(ctx)
	if err := database.Migrate(dbURL); err != nil {
		t.Fatal(err)
	}
	db, err := database.Connect(ctx, dbURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	store := stock.NewStore(db)

	laptop, phone, missing := uuid.NewString(), uuid.NewString(), uuid.NewString()
	_, _ = store.InsertIfMissing(ctx, laptop, 5)
	_, _ = store.InsertIfMissing(ctx, phone, 1)

	stockOf := func(id string) (avail, reserved int) {
		t.Helper()
		if err := db.QueryRow(ctx, "SELECT available, reserved FROM stock WHERE product_id=$1", id).Scan(&avail, &reserved); err != nil {
			t.Fatal(err)
		}
		return
	}

	// --- gRPC sobre bufconn contra la BD real ---
	lis := bufconn.Listen(1 << 20)
	// Igual que en producción: cada llamada exige un token de Keycloak (aquí, RS256 de test).
	kc := authtest.Start(t)
	gs := grpc.NewServer(grpc.UnaryInterceptor(grpcserver.AuthInterceptor(kc.Validator(t))))
	inventoryv1.RegisterInventoryServiceServer(gs, grpcserver.New(store, log))
	go func() { _ = gs.Serve(lis) }()
	t.Cleanup(gs.Stop)
	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return lis.Dial() }),
		grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	client := inventoryv1.NewInventoryServiceClient(conn)

	t.Run("gRPC sin token responde Unauthenticated", func(t *testing.T) {
		_, err := client.CheckStock(ctx, &inventoryv1.CheckStockRequest{Items: []*inventoryv1.StockItem{{ProductId: phone, Quantity: 1}}})
		if status.Code(err) != codes.Unauthenticated {
			t.Fatalf("se esperaba Unauthenticated, llegó %v", err)
		}
	})

	t.Run("gRPC CheckStock/ReserveStock/ReleaseStock", func(t *testing.T) {
		ctx := metadata.AppendToOutgoingContext(ctx, "authorization", "Bearer "+kc.Token(t, "order-user", "customer"))
		res, err := client.CheckStock(ctx, &inventoryv1.CheckStockRequest{Items: []*inventoryv1.StockItem{
			{ProductId: laptop, Quantity: 2}, {ProductId: phone, Quantity: 1}}})
		if err != nil || !res.Available {
			t.Fatalf("CheckStock: %v %+v", err, res)
		}
		res, _ = client.CheckStock(ctx, &inventoryv1.CheckStockRequest{Items: []*inventoryv1.StockItem{{ProductId: phone, Quantity: 2}}})
		if res.Available {
			t.Fatal("no debería haber 2 unidades del teléfono")
		}
		if _, err := client.CheckStock(ctx, &inventoryv1.CheckStockRequest{}); err == nil {
			t.Fatal("CheckStock sin ítems debe fallar con InvalidArgument")
		}

		order := uuid.NewString()
		req := &inventoryv1.ReserveStockRequest{OrderId: order, Items: []*inventoryv1.StockItem{{ProductId: laptop, Quantity: 2}}}
		for range 2 { // idempotente
			r, err := client.ReserveStock(ctx, req)
			if err != nil || !r.Reserved {
				t.Fatalf("ReserveStock: %v %+v", err, r)
			}
		}
		if a, r := stockOf(laptop); a != 3 || r != 2 {
			t.Fatalf("tras reservar: available=%d reserved=%d", a, r)
		}
		for i, want := range []bool{true, false} { // idempotente
			r, err := client.ReleaseStock(ctx, &inventoryv1.ReleaseStockRequest{OrderId: order})
			if err != nil || r.Released != want {
				t.Fatalf("ReleaseStock #%d: %v %+v", i, err, r)
			}
		}
		if a, r := stockOf(laptop); a != 5 || r != 0 {
			t.Fatalf("tras liberar: available=%d reserved=%d", a, r)
		}
	})

	// --- Consumer RabbitMQ ---
	bus, err := events.Dial(amqpURL, exchange, []time.Duration{100 * time.Millisecond, 200 * time.Millisecond}, log, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = bus.Close() })
	payments := events.NewPaymentHandlers(store, log)
	for _, c := range []struct {
		queue, key string
		h          events.Handler
	}{
		{events.OrderCreatedQueue, events.OrderCreated, events.NewOrderCreatedHandler(db, bus, log, observability.NewMetrics("inventory").StockReservations).Handle},
		{events.PaymentApprovedQueue, events.PaymentApproved, payments.Approved},
		{events.PaymentFailedQueue, events.PaymentFailed, payments.Failed},
	} {
		if err := bus.DeclareQueue(c.queue, c.key); err != nil {
			t.Fatal(err)
		}
		if err := bus.Consume(ctx, c.queue, 5, c.h); err != nil {
			t.Fatal(err)
		}
	}

	// Cola de observación: recibe todos los stock.*
	tconn, _ := amqp.Dial(amqpURL)
	t.Cleanup(func() { _ = tconn.Close() })
	ch, _ := tconn.Channel()
	q, _ := ch.QueueDeclare("", false, true, true, false, nil)
	_ = ch.QueueBind(q.Name, "stock.*", exchange, false, nil)
	results, _ := ch.Consume(q.Name, "", true, true, false, false, nil)

	publish := func(body []byte, key string) {
		t.Helper()
		if err := ch.PublishWithContext(ctx, exchange, key, false, false, amqp.Publishing{
			ContentType: "application/json", Body: body, Headers: amqp.Table{"x-correlation-id": "it-corr"}}); err != nil {
			t.Fatal(err)
		}
	}
	orderCreated := func(orderID, product string, qty int32) (events.Envelope, []byte) {
		e, _ := events.NewEnvelope(events.OrderCreated, "it-corr", events.OrderCreatedV1{
			OrderID: orderID, UserID: uuid.NewString(), Total: int64(qty) * 1000,
			Items: []events.OrderItem{{ProductID: product, Quantity: qty, UnitPrice: 1000}}})
		b, _ := json.Marshal(e)
		return e, b
	}
	next := func() events.Envelope {
		t.Helper()
		select {
		case d := <-results:
			var e events.Envelope
			_ = json.Unmarshal(d.Body, &e)
			return e
		case <-time.After(10 * time.Second):
			t.Fatal("no llegó ningún evento stock.*")
		}
		return events.Envelope{}
	}

	t.Run("order.created con stock → stock.reserved, idempotente ante reentregas", func(t *testing.T) {
		order := uuid.NewString()
		_, body := orderCreated(order, laptop, 3)
		publish(body, events.OrderCreated)
		first := next()
		if first.Type != events.StockReserved || first.CorrelationID != "it-corr" {
			t.Fatalf("se esperaba stock.reserved: %+v", first)
		}
		publish(body, events.OrderCreated) // reentrega del mismo evento
		dup := next()
		if dup.EventID != first.EventID {
			t.Fatalf("la reentrega debe republicar el mismo resultado: %s vs %s", dup.EventID, first.EventID)
		}
		if a, r := stockOf(laptop); a != 2 || r != 3 {
			t.Fatalf("no debe reservar dos veces: available=%d reserved=%d", a, r)
		}
	})

	t.Run("order.created sin stock suficiente → stock.failed", func(t *testing.T) {
		order := uuid.NewString()
		_, body := orderCreated(order, phone, 5)
		publish(body, events.OrderCreated)
		e := next()
		var p events.StockFailedV1
		_ = json.Unmarshal(e.Payload, &p)
		if e.Type != events.StockFailed || p.OrderID != order || p.Reason == "" {
			t.Fatalf("se esperaba stock.failed: %+v %+v", e, p)
		}
		_, body = orderCreated(uuid.NewString(), missing, 1)
		publish(body, events.OrderCreated)
		if e := next(); e.Type != events.StockFailed {
			t.Fatalf("producto sin stock registrado debe dar stock.failed: %+v", e)
		}
		if a, r := stockOf(phone); a != 1 || r != 0 {
			t.Fatalf("el stock no debe cambiar: available=%d reserved=%d", a, r)
		}
	})

	waitStock := func(id string, wantAvail, wantReserved int) {
		t.Helper()
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			if a, r := stockOf(id); a == wantAvail && r == wantReserved {
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
		a, r := stockOf(id)
		t.Fatalf("stock de %s: available=%d reserved=%d, se esperaba %d/%d", id, a, r, wantAvail, wantReserved)
	}
	paymentEvent := func(eventType, orderID string) []byte {
		e, _ := events.NewEnvelope(eventType, "it-corr", map[string]any{
			"orderId": orderID, "userId": uuid.NewString(), "reason": "rechazado", "paymentId": uuid.NewString(), "amount": 1000})
		b, _ := json.Marshal(e)
		return b
	}

	t.Run("compensación: payment.failed libera el stock reservado (idempotente)", func(t *testing.T) {
		product := uuid.NewString()
		_, _ = store.InsertIfMissing(ctx, product, 10)
		order := uuid.NewString()
		_, body := orderCreated(order, product, 4)
		publish(body, events.OrderCreated)
		if e := next(); e.Type != events.StockReserved {
			t.Fatalf("se esperaba stock.reserved: %+v", e)
		}
		waitStock(product, 6, 4)
		failed := paymentEvent(events.PaymentFailed, order)
		publish(failed, events.PaymentFailed)
		publish(failed, events.PaymentFailed) // reentrega
		waitStock(product, 10, 0)
		time.Sleep(300 * time.Millisecond)
		waitStock(product, 10, 0)
	})

	t.Run("payment.approved consolida la reserva", func(t *testing.T) {
		product := uuid.NewString()
		_, _ = store.InsertIfMissing(ctx, product, 10)
		order := uuid.NewString()
		_, body := orderCreated(order, product, 3)
		publish(body, events.OrderCreated)
		_ = next()
		waitStock(product, 7, 3)
		publish(paymentEvent(events.PaymentApproved, order), events.PaymentApproved)
		waitStock(product, 7, 0)
		// Un payment.failed posterior ya no puede liberar unidades vendidas.
		publish(paymentEvent(events.PaymentFailed, order), events.PaymentFailed)
		time.Sleep(300 * time.Millisecond)
		waitStock(product, 7, 0)
	})

	t.Run("mensaje inválido → DLQ", func(t *testing.T) {
		publish([]byte(`{"esto":"no es un evento"}`), events.OrderCreated)
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			qi, err := ch.QueueDeclarePassive(events.DLQ(events.OrderCreatedQueue), true, false, false, false, nil)
			if err == nil && qi.Messages == 1 {
				msg, _, _ := ch.Get(events.DLQ(events.OrderCreatedQueue), true)
				if msg.Headers[events.HeaderLastError] == nil {
					t.Fatal("el mensaje en DLQ debe llevar x-last-error")
				}
				return
			}
			time.Sleep(200 * time.Millisecond)
		}
		t.Fatal("el mensaje inválido no llegó a la DLQ")
	})
}
