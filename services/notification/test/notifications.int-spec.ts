import { INestApplication } from '@nestjs/common';
import { startTestKeycloak, type TestKeycloak } from '@techstore/auth-nest/testing';
import { Test } from '@nestjs/testing';
import { RabbitMQContainer, StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import { RedisContainer, StartedRedisContainer } from '@testcontainers/redis';
import amqplib from 'amqplib';
import Redis from 'ioredis';
import { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { AppConfig } from '../src/config';
import { EMAIL_QUEUE, NotificationsService } from '../src/notifications/notifications.service';
import { setupApp } from '../src/setup-app';

const EXCHANGE = 'techstore.events';

interface SseEvent {
  event: string;
  id?: string;
  data: Record<string, unknown>;
}

/** Abre un stream SSE con fetch y acumula los eventos recibidos. */
async function openStream(url: string, headers: Record<string, string> = {}) {
  const controller = new AbortController();
  const res = await fetch(url, { headers, signal: controller.signal });
  const events: SseEvent[] = [];
  if (res.ok && res.body) {
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          buffer += decoder.decode(chunk, { stream: true });
          let idx;
          while ((idx = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const e: SseEvent = { event: 'message', data: {} };
            for (const line of block.split('\n')) {
              const [k, ...rest] = line.split(':');
              const v = rest.join(':').trim();
              if (k === 'event') e.event = v;
              if (k === 'id') e.id = v;
              if (k === 'data') e.data = JSON.parse(v);
            }
            events.push(e);
          }
        }
      } catch {
        /* stream cerrado por la prueba */
      }
    })();
  }
  return { res, events, close: () => controller.abort() };
}

describe('Notification Service (integración: RabbitMQ + Redis con Testcontainers)', () => {
  let rabbit: StartedRabbitMQContainer;
  let redisC: StartedRedisContainer;
  let app: INestApplication;
  let baseUrl: string;
  let conn: amqplib.ChannelModel;
  let ch: amqplib.Channel;
  let redis: Redis;
  // El usuario del stream es el `sub` de Keycloak (tokens RS256 de test con JWKS local).
  let keycloak: TestKeycloak;
  const tokenFor = (sub: string) => keycloak.token(sub);

  const waitFor = async <T>(fn: () => T | undefined | Promise<T | undefined>, what: string) => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const v = await fn();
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
          correlationId: 'int-n',
          payload,
        }),
      ),
    );
    return eventId;
  };

  beforeAll(async () => {
    [rabbit, redisC] = await Promise.all([
      new RabbitMQContainer('rabbitmq:3.13-management-alpine').start(),
      new RedisContainer('redis:7-alpine').start(),
    ]);
    keycloak = await startTestKeycloak();
    const config: AppConfig = {
      port: 0,
      auth: keycloak.options,
      messaging: {
        url: rabbit.getAmqpUrl(),
        exchange: EXCHANGE,
        retryDelaysMs: [100],
        prefetch: 5,
      },
      redisUrl: redisC.getConnectionUrl(),
      heartbeatMs: 300,
    };
    process.env.LOG_LEVEL = 'silent';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(config)],
    }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true });
    setupApp(app);
    await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

    conn = await amqplib.connect(rabbit.getAmqpUrl());
    ch = await conn.createChannel();
    await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
    redis = new Redis(redisC.getConnectionUrl());
  });

  afterAll(async () => {
    await app?.close();
    await conn?.close();
    redis?.disconnect();
    await keycloak?.close();
    await Promise.all([rabbit?.stop(), redisC?.stop()]);
  });

  it('sin token o con token inválido responde 401', async () => {
    expect((await fetch(`${baseUrl}/api/notifications/stream`)).status).toBe(401);
    // Un token válido en la query string no se acepta: solo cabecera Authorization.
    const valid = await keycloak.token(randomUUID());
    expect((await fetch(`${baseUrl}/api/notifications/stream?access_token=${valid}`)).status).toBe(
      401,
    );
    // Token caducado o de otra audiencia en la cabecera: 401.
    for (const bad of [
      'x.y.z',
      await keycloak.token(randomUUID(), { expiresInSeconds: -120 }),
      await keycloak.token(randomUUID(), { audience: 'account' }),
    ]) {
      const res = await fetch(`${baseUrl}/api/notifications/stream`, {
        headers: { Authorization: `Bearer ${bad}` },
      });
      expect(res.status).toBe(401);
    }
  });

  it('emite cada cambio de estado solo al dueño del pedido, con heartbeat', async () => {
    const user = randomUUID();
    const other = randomUUID();
    const mine = await openStream(`${baseUrl}/api/notifications/stream`, {
      Authorization: `Bearer ${await tokenFor(user)}`,
    });
    const theirs = await openStream(`${baseUrl}/api/notifications/stream`, {
      Authorization: `Bearer ${await tokenFor(other)}`,
    });
    expect(mine.res.headers.get('content-type')).toContain('text/event-stream');
    await waitFor(() => mine.events.find((e) => e.event === 'connected'), 'connected');

    const orderId = randomUUID();
    publish('order.created', {
      orderId,
      userId: user,
      total: 5000,
      items: [{ productId: randomUUID(), quantity: 1, unitPrice: 5000 }],
    });
    publish('order.confirmed', { orderId, userId: user });

    const statuses = await waitFor(() => {
      const s = mine.events.filter((e) => e.event === 'order-status').map((e) => e.data.status);
      return s.length === 2 ? s : undefined;
    }, 'dos order-status');
    expect(statuses).toEqual(['PENDING', 'CONFIRMED']);
    await waitFor(() => mine.events.find((e) => e.event === 'heartbeat'), 'heartbeat');
    expect(theirs.events.filter((e) => e.event === 'order-status')).toHaveLength(0);
    mine.close();
    theirs.close();
  });

  it('el correo simulado se envía una sola vez por evento (idempotente con Redis)', async () => {
    const eventId = randomUUID();
    const payload = { orderId: randomUUID(), userId: randomUUID(), reason: 'Pago rechazado' };
    publish('order.cancelled', payload, eventId);
    publish('order.cancelled', payload, eventId);
    await waitFor(
      async () => ((await redis.exists(`notification:email:${eventId}`)) ? true : undefined),
      'correo',
    );
    await new Promise((r) => setTimeout(r, 300));
    const info = await ch.checkQueue(EMAIL_QUEUE);
    expect(info.messageCount).toBe(0);
    expect(await redis.ttl(`notification:email:${eventId}`)).toBeGreaterThan(0);
    // Un tercer intento con el mismo eventId no vuelve a enviar.
    const again = await app.get(NotificationsService).sendEmail({
      eventId,
      ...payload,
      status: 'CANCELLED',
      occurredAt: new Date().toISOString(),
      correlationId: 'int-n',
    });
    expect(again).toBe(false);
  });

  it('/health informa rabbitmq y redis', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      details: { rabbitmq: { status: 'up' }, redis: { status: 'up' } },
    });
  });
});
