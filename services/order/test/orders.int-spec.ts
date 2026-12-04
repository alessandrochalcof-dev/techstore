import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { INestApplication } from '@nestjs/common';
import { startTestKeycloak, type TestKeycloak } from '@techstore/auth-nest/testing';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RabbitMQContainer, StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import amqplib from 'amqplib';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { CatalogClient } from '../src/clients/catalog.client';
import { INVENTORY_PROTO } from '../src/clients/inventory.client';
import { AppConfig } from '../src/config';
import { SagaQueues } from '../src/orders/saga.consumer';
import { setupApp } from '../src/setup-app';

/** Tokens Bearer que llegan al Inventory falso: Order debe reenviar el del usuario. */
const forwardedAuth: string[] = [];
const EXCHANGE = 'techstore.events';
const laptop = { id: randomUUID(), name: 'Laptop Pro', priceCents: 150000 };
const stock = new Map<string, number>([[laptop.id, 5]]);

/** Inventory falso: servidor gRPC real con el mismo .proto, stock en memoria. */
async function startFakeInventory(): Promise<{ server: grpc.Server; port: number }> {
  const def = protoLoader.loadSync(INVENTORY_PROTO, {
    keepCase: false,
    longs: Number,
    defaults: true,
  });
  const pkg = grpc.loadPackageDefinition(def) as unknown as {
    techstore: { inventory: { v1: { InventoryService: { service: grpc.ServiceDefinition } } } };
  };
  const server = new grpc.Server();
  server.addService(pkg.techstore.inventory.v1.InventoryService.service, {
    CheckStock: (
      call: grpc.ServerUnaryCall<{ items: { productId: string; quantity: number }[] }, unknown>,
      cb: grpc.sendUnaryData<unknown>,
    ) => {
      forwardedAuth.push(String(call.metadata.get('authorization')[0] ?? ''));
      const items = call.request.items.map((i) => ({
        productId: i.productId,
        requested: i.quantity,
        available: stock.get(i.productId) ?? 0,
      }));
      cb(null, { available: items.every((i) => i.available >= i.requested), items });
    },
  });
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (err, p) =>
      err ? reject(err) : resolve(p),
    ),
  );
  return { server, port };
}

describe('Order Service (integración: Postgres + RabbitMQ con Testcontainers)', () => {
  let pg: StartedPostgreSqlContainer;
  let rabbit: StartedRabbitMQContainer;
  let inventory: grpc.Server;
  let app: INestApplication;
  let conn: amqplib.ChannelModel;
  let ch: amqplib.Channel;
  type Received = {
    routingKey: string;
    body: {
      version: number;
      correlationId: string;
      payload: { orderId: string; items?: unknown; paymentToken?: string };
    };
  };
  const received: Received[] = [];
  // Usuarios = `sub` de Keycloak; tokens RS256 firmados con una llave de test (JWKS local).
  let keycloak: TestKeycloak;
  const userA = randomUUID();
  const userB = randomUUID();
  const tokens: Record<string, string> = {};
  const tokenFor = (sub: string) => tokens[sub];

  const waitFor = async <T>(fn: () => Promise<T | undefined> | T | undefined, what: string) => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const v = await fn();
      if (v !== undefined) return v;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Timeout esperando: ${what}`);
  };

  beforeAll(async () => {
    [pg, rabbit] = await Promise.all([
      new PostgreSqlContainer('postgres:16-alpine').withDatabase('orders_db').start(),
      new RabbitMQContainer('rabbitmq:3.13-management-alpine').start(),
    ]);
    keycloak = await startTestKeycloak();
    tokens[userA] = await keycloak.token(userA);
    tokens[userB] = await keycloak.token(userB);
    const fake = await startFakeInventory();
    inventory = fake.server;

    const config: AppConfig = {
      port: 0,
      db: {
        host: pg.getHost(),
        port: pg.getPort(),
        user: pg.getUsername(),
        password: pg.getPassword(),
        name: pg.getDatabase(),
      },
      auth: keycloak.options,
      messaging: {
        url: rabbit.getAmqpUrl(),
        exchange: EXCHANGE,
        retryDelaysMs: [100, 200],
        prefetch: 5,
        outbox: { pollMs: 100, batchSize: 50 },
      },
      inventoryGrpcUrl: `127.0.0.1:${fake.port}`,
      // Inventory falso en claro: el TLS de gRPC se prueba en el e2e contra el stack.
      inventoryGrpcCa: null,
      catalogUrl: 'http://no-usado',
    };
    const catalogFake = {
      getProduct: async (id: string) => (id === laptop.id ? laptop : null),
    };

    // Cola de observación de todos los eventos de pedido.
    conn = await amqplib.connect(rabbit.getAmqpUrl());
    ch = await conn.createChannel();
    await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
    const q = await ch.assertQueue('', { exclusive: true });
    await ch.bindQueue(q.queue, EXCHANGE, 'order.*');
    await ch.consume(
      q.queue,
      (m) => {
        if (m)
          received.push({
            routingKey: m.fields.routingKey,
            body: JSON.parse(m.content.toString()),
          });
      },
      { noAck: true },
    );

    process.env.LOG_LEVEL = 'silent';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(config, [{ provide: CatalogClient, useValue: catalogFake }])],
    }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true });
    setupApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await conn?.close();
    inventory?.forceShutdown();
    await keycloak?.close();
    await Promise.all([pg?.stop(), rabbit?.stop()]);
  });

  const http = () => request(app.getHttpServer());

  it('exige un token de Keycloak válido y valida el DTO', async () => {
    await http().post('/api/orders').send({ items: [] }).expect(401);
    // Firmado por otra clave, con otra audiencia o caducado: 401 aunque el payload parezca válido.
    const other = await startTestKeycloak();
    for (const bad of [
      await other.token(userA),
      await keycloak.token(userA, { audience: 'account' }),
      await keycloak.token(userA, { expiresInSeconds: -120 }),
    ]) {
      await http().get('/api/orders').set('Authorization', `Bearer ${bad}`).expect(401);
    }
    await other.close();
    await http()
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(userA)}`)
      .send({ items: [{ productId: 'no-uuid', quantity: 0 }] })
      .expect(400);
    await http()
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(userA)}`)
      .send({
        items: [{ productId: laptop.id, quantity: 1 }],
        shippingAddress: { fullName: '', line1: 'x', city: 'Lima', phone: 'abc' },
      })
      .expect(400);
  });

  it('guarda la dirección de envío y la devuelve en el detalle', async () => {
    const shippingAddress = {
      fullName: 'Ana Pérez',
      line1: 'Av. Túpac Amaru 210',
      city: 'Lima',
      phone: '+51 987654321',
    };
    const res = await http()
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(userA)}`)
      .send({ items: [{ productId: laptop.id, quantity: 1 }], shippingAddress })
      .expect(201);
    const got = await http()
      .get(`/api/orders/${res.body.id}`)
      .set('Authorization', `Bearer ${tokenFor(userA)}`)
      .expect(200);
    expect(got.body.shippingAddress).toEqual(shippingAddress);
  });

  it('con stock: 201 PENDING y el outbox publica order.created; stock.failed lo cancela (idempotente)', async () => {
    const res = await http()
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(userA)}`)
      .set('X-Correlation-ID', 'int-corr-1')
      .send({ items: [{ productId: laptop.id, quantity: 2 }] })
      .expect(201);
    expect(res.body).toMatchObject({ status: 'PENDING', totalCents: 300000 });
    // El token del usuario se reenvía a Inventory en los metadatos gRPC.
    expect(forwardedAuth.at(-1)).toBe(`Bearer ${tokenFor(userA)}`);
    const orderId: string = res.body.id;

    const created = await waitFor(
      () =>
        received.find(
          (e) => e.routingKey === 'order.created' && e.body.payload.orderId === orderId,
        ),
      'order.created',
    );
    expect(created.body).toMatchObject({ version: 1, correlationId: 'int-corr-1' });
    expect(created.body.payload.items).toEqual([
      { productId: laptop.id, quantity: 2, unitPrice: 150000 },
    ]);

    // Inventory responde stock.failed (p. ej. otro pedido se llevó las unidades).
    const failed = {
      eventId: randomUUID(),
      type: 'stock.failed',
      version: 1,
      occurredAt: new Date().toISOString(),
      correlationId: 'int-corr-1',
      payload: { orderId, userId: userA, reason: 'stock insuficiente' },
    };
    const send = () =>
      ch.publish(EXCHANGE, 'stock.failed', Buffer.from(JSON.stringify(failed)), {
        contentType: 'application/json',
      });
    send();
    send(); // duplicado: no debe generar un segundo order.cancelled

    const order = await waitFor(async () => {
      const r = await http()
        .get(`/api/orders/${orderId}`)
        .set('Authorization', `Bearer ${tokenFor(userA)}`);
      return r.body.status === 'CANCELLED' ? r.body : undefined;
    }, 'pedido CANCELLED');
    expect(order.cancelReason).toBe('stock insuficiente');

    await waitFor(
      () =>
        received.find(
          (e) => e.routingKey === 'order.cancelled' && e.body.payload.orderId === orderId,
        ),
      'order.cancelled',
    );
    await new Promise((r) => setTimeout(r, 800));
    expect(
      received.filter(
        (e) => e.routingKey === 'order.cancelled' && e.body.payload.orderId === orderId,
      ),
    ).toHaveLength(1);
  });

  const createOrder = async (paymentToken?: string) => {
    const res = await http()
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(userA)}`)
      .send({ items: [{ productId: laptop.id, quantity: 1 }], paymentToken })
      .expect(201);
    const id: string = res.body.id;
    const created = await waitFor(
      () => received.find((e) => e.routingKey === 'order.created' && e.body.payload.orderId === id),
      'order.created',
    );
    return { id, created };
  };
  const publishEvent = (type: string, orderId: string, extra: Record<string, unknown> = {}) =>
    ch.publish(
      EXCHANGE,
      type,
      Buffer.from(
        JSON.stringify({
          eventId: randomUUID(),
          type,
          version: 1,
          occurredAt: new Date().toISOString(),
          correlationId: 'int-pay',
          payload: { orderId, userId: userA, ...extra },
        }),
      ),
    );
  const statusOf = (id: string, status: string) =>
    waitFor(async () => {
      const r = await http()
        .get(`/api/orders/${id}`)
        .set('Authorization', `Bearer ${tokenFor(userA)}`);
      return r.body.status === status ? r.body : undefined;
    }, `pedido ${status}`);

  it('payment.approved: PENDING → CONFIRMED y publica order.confirmed', async () => {
    const { id, created } = await createOrder();
    expect(created.body.payload).toMatchObject({ paymentToken: 'tok_visa' });
    publishEvent('payment.approved', id, { paymentId: randomUUID(), amount: 150000 });
    await statusOf(id, 'CONFIRMED');
    await waitFor(
      () =>
        received.find((e) => e.routingKey === 'order.confirmed' && e.body.payload.orderId === id),
      'order.confirmed',
    );
    // Un payment.failed tardío no deshace la confirmación.
    publishEvent('payment.failed', id, { reason: 'tarde' });
    await new Promise((r) => setTimeout(r, 500));
    await statusOf(id, 'CONFIRMED');
  });

  it('payment.failed: PENDING → CANCELLED con motivo y publica order.cancelled', async () => {
    const { id, created } = await createOrder('tok_chargeDeclined');
    expect(created.body.payload).toMatchObject({ paymentToken: 'tok_chargeDeclined' });
    publishEvent('payment.failed', id, { reason: 'tarjeta rechazada' });
    const order = await statusOf(id, 'CANCELLED');
    expect(order.cancelReason).toBe('Pago rechazado: tarjeta rechazada');
    await waitFor(
      () =>
        received.find((e) => e.routingKey === 'order.cancelled' && e.body.payload.orderId === id),
      'order.cancelled',
    );
  });

  it('sin stock suficiente según CheckStock: 201 PENDING y order.created (decide la reserva)', async () => {
    const res = await http()
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(userA)}`)
      .send({ items: [{ productId: laptop.id, quantity: 6 }] })
      .expect(201);
    expect(res.body.status).toBe('PENDING');
    await waitFor(
      () =>
        received.find(
          (e) => e.routingKey === 'order.created' && e.body.payload.orderId === res.body.id,
        ),
      'order.created',
    );
  });

  it('producto inexistente: 422', async () => {
    await http()
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(userA)}`)
      .send({ items: [{ productId: randomUUID(), quantity: 1 }] })
      .expect(422);
  });

  it('cada usuario solo ve sus pedidos', async () => {
    const mine = await http()
      .get('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(userA)}`)
      .expect(200);
    expect(mine.body.length).toBeGreaterThan(0);
    const other = await http()
      .get('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(userB)}`)
      .expect(200);
    expect(other.body).toEqual([]);
    await http()
      .get(`/api/orders/${mine.body[0].id}`)
      .set('Authorization', `Bearer ${tokenFor(userB)}`)
      .expect(404);
  });

  it('un stock.failed mal formado termina en la DLQ', async () => {
    ch.publish(EXCHANGE, 'stock.failed', Buffer.from('{"basura":true}'));
    const dlq = await waitFor(async () => {
      const info = await ch.checkQueue(`${SagaQueues.StockFailed}.dlq`);
      return info.messageCount === 1 ? info : undefined;
    }, 'mensaje en DLQ');
    expect(dlq.messageCount).toBe(1);
  });

  it('/health informa database y rabbitmq', async () => {
    const res = await http().get('/health').expect(200);
    expect(res.body.details).toMatchObject({
      database: { status: 'up' },
      rabbitmq: { status: 'up' },
    });
  });
});
