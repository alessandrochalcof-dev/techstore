import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RabbitMQContainer, StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import amqplib from 'amqplib';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { AppConfig } from '../src/config';

const EXCHANGE = 'techstore.events';

type Evt = { type: string; correlationId: string; payload: Record<string, unknown> };

describe('Payment Service (integración: Postgres + RabbitMQ con Testcontainers)', () => {
  let pg: StartedPostgreSqlContainer;
  let rabbit: StartedRabbitMQContainer;
  let app: INestApplication;
  let conn: amqplib.ChannelModel;
  let ch: amqplib.Channel;
  const received: Evt[] = [];

  const waitFor = async <T>(fn: () => T | undefined, what: string): Promise<T> => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const v = fn();
      if (v !== undefined) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timeout esperando: ${what}`);
  };

  const publish = (type: string, payload: Record<string, unknown>, eventId = randomUUID()) => {
    ch.publish(
      EXCHANGE,
      type,
      Buffer.from(
        JSON.stringify({
          eventId,
          type,
          version: 1,
          occurredAt: new Date().toISOString(),
          correlationId: `corr-${payload.orderId}`,
          payload,
        }),
      ),
    );
    return eventId;
  };

  /** Simula order.created y luego stock.reserved (lo que harían Order e Inventory). */
  const buy = (total: number, paymentToken?: string) => {
    const orderId = randomUUID();
    const userId = randomUUID();
    publish('order.created', {
      orderId,
      userId,
      total,
      paymentToken,
      items: [{ productId: randomUUID(), quantity: 1, unitPrice: total }],
    });
    const reservedId = publish('stock.reserved', { orderId, userId, total });
    return { orderId, userId, reservedId };
  };
  const resultFor = (orderId: string) =>
    waitFor(
      () => received.find((e) => e.type.startsWith('payment.') && e.payload.orderId === orderId),
      `resultado de pago de ${orderId}`,
    );

  beforeAll(async () => {
    [pg, rabbit] = await Promise.all([
      new PostgreSqlContainer('postgres:16-alpine').withDatabase('payments_db').start(),
      new RabbitMQContainer('rabbitmq:3.13-management-alpine').start(),
    ]);
    conn = await amqplib.connect(rabbit.getAmqpUrl());
    ch = await conn.createChannel();
    await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
    const q = await ch.assertQueue('', { exclusive: true });
    await ch.bindQueue(q.queue, EXCHANGE, 'payment.*');
    await ch.consume(q.queue, (m) => m && received.push(JSON.parse(m.content.toString())), {
      noAck: true,
    });

    const config: AppConfig = {
      port: 0,
      db: {
        host: pg.getHost(),
        port: pg.getPort(),
        user: pg.getUsername(),
        password: pg.getPassword(),
        name: pg.getDatabase(),
      },
      messaging: {
        url: rabbit.getAmqpUrl(),
        exchange: EXCHANGE,
        retryDelaysMs: [200, 400, 800],
        prefetch: 5,
        outbox: { pollMs: 100, batchSize: 50 },
      },
      maxAmountCents: 500000,
    };
    process.env.LOG_LEVEL = 'silent';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(config)],
    }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await conn?.close();
    await Promise.all([pg?.stop(), rabbit?.stop()]);
  });

  it('aprueba un pago normal y publica payment.approved', async () => {
    const { orderId } = buy(1999);
    const e = await resultFor(orderId);
    expect(e).toMatchObject({
      type: 'payment.approved',
      correlationId: `corr-${orderId}`,
      payload: { orderId, amount: 1999 },
    });
  });

  it('rechaza el token de prueba de rechazo', async () => {
    const { orderId } = buy(1999, 'tok_chargeDeclined');
    const e = await resultFor(orderId);
    expect(e).toMatchObject({ type: 'payment.failed', payload: { orderId } });
    expect(e.payload.reason).toMatch(/rechazada/);
  });

  it('rechaza si el importe supera el límite configurado', async () => {
    const { orderId } = buy(500001);
    expect((await resultFor(orderId)).type).toBe('payment.failed');
  });

  it('es idempotente: un stock.reserved repetido no cobra dos veces', async () => {
    const { orderId, userId } = buy(2500);
    await resultFor(orderId);
    publish('stock.reserved', { orderId, userId, total: 2500 }); // otro eventId, mismo pedido
    await new Promise((r) => setTimeout(r, 800));
    expect(received.filter((e) => e.payload.orderId === orderId)).toHaveLength(1);
  });

  it('si stock.reserved llega antes que order.created, reintenta con backoff hasta cobrar', async () => {
    const orderId = randomUUID();
    const userId = randomUUID();
    publish('stock.reserved', { orderId, userId, total: 3000 });
    await new Promise((r) => setTimeout(r, 300));
    publish('order.created', {
      orderId,
      userId,
      total: 3000,
      items: [{ productId: randomUUID(), quantity: 1, unitPrice: 3000 }],
    });
    expect((await resultFor(orderId)).type).toBe('payment.approved');
  });

  it('/health responde ok', async () => {
    await request(app.getHttpServer()).get('/health').expect(200);
  });
});
