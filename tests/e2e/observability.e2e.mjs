// E2E de observabilidad contra el stack levantado: tras una compra vía Kong comprueba la traza
// única en Jaeger, las métricas en Prometheus, el dashboard de Grafana y los logs JSON.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { productInStock } from './stock.mjs';

const API = process.env.E2E_API_URL ?? 'http://localhost:8000/api';
const JAEGER = process.env.E2E_JAEGER_URL ?? 'http://localhost:16686';
const PROMETHEUS = process.env.E2E_PROMETHEUS_URL ?? 'http://localhost:9090';
const GRAFANA =
  process.env.E2E_GRAFANA_URL ?? `http://localhost:${process.env.GRAFANA_PORT ?? 3300}`;
const GRAFANA_AUTH = `Basic ${Buffer.from(
  `${process.env.GRAFANA_ADMIN_USER ?? 'admin'}:${process.env.GRAFANA_ADMIN_PASSWORD ?? 'change_me_grafana'}`,
).toString('base64')}`;
const EMAIL = process.env.CUSTOMER_EMAIL ?? 'cliente@techstore.dev';
const PASSWORD = process.env.CUSTOMER_PASSWORD ?? 'change_me_cliente';
const ROOT = fileURLToPath(new URL('../../', import.meta.url));

async function json(url, init) {
  const res = await fetch(url, init);
  assert.ok(res.ok, `${url} → ${res.status}`);
  return res.json();
}

async function waitFor(fn, what, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn().catch((e) => e);
    if (last !== undefined && !(last instanceof Error)) return last;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Timeout esperando: ${what}${last instanceof Error ? ` (${last.message})` : ''}`);
}

const promQuery = async (q) =>
  (await json(`${PROMETHEUS}/api/v1/query?query=${encodeURIComponent(q)}`)).data.result;

describe('Observabilidad tras una compra', () => {
  const traceId = randomBytes(16).toString('hex');
  let correlationId;
  let orderId;

  before(async () => {
    const login = await json(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    const product = await productInStock({ min: 1 });
    // El cliente inicia la traza (W3C traceparent); Kong la continúa y la propaga.
    const res = await fetch(`${API}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${login.accessToken}`,
        traceparent: `00-${traceId}-${randomBytes(8).toString('hex')}-01`,
      },
      body: JSON.stringify({ items: [{ productId: product.id, quantity: 1 }] }),
    });
    assert.equal(res.status, 201);
    correlationId = res.headers.get('x-correlation-id');
    orderId = (await res.json()).id;
    assert.ok(correlationId, 'Kong devuelve X-Correlation-ID');
  });

  it('una única traza recorre Kong → Order → Inventory → Payment (y Catalog y Notification)', async () => {
    const expected = ['kong', 'order', 'catalog', 'inventory', 'payment', 'notification'];
    const trace = await waitFor(async () => {
      const res = await fetch(`${JAEGER}/api/traces/${traceId}`);
      if (!res.ok) return undefined;
      const t = (await res.json()).data?.[0];
      const services = new Set(Object.values(t?.processes ?? {}).map((p) => p.serviceName));
      const ops = (t?.spans ?? []).map((s) => s.operationName);
      const done =
        expected.every((s) => services.has(s)) && ops.includes('order.confirmed publish');
      return done ? t : undefined;
    }, 'traza completa en Jaeger');

    const service = (s) => trace.processes[s.processID].serviceName;
    const op = (name) => trace.spans.find((s) => s.operationName === name);
    // Saltos clave dentro de la misma traza: HTTP (Kong), gRPC y RabbitMQ.
    assert.ok(
      trace.spans.some((s) => service(s) === 'inventory' && /CheckStock/.test(s.operationName)),
    );
    for (const name of [
      'order.created publish',
      'inventory.order-created process',
      'stock.reserved publish',
      'payment.stock-reserved process',
      'payment.approved publish',
      'order.payment-approved process',
    ]) {
      assert.ok(op(name), `span ${name}`);
    }
    const ids = new Set(trace.spans.map((s) => s.spanID));
    const consumer = op('payment.stock-reserved process');
    assert.ok(
      consumer.references.some((r) => ids.has(r.spanID)),
      'el consumer cuelga de un span de la traza',
    );
  });

  it('Prometheus tiene datos de cada panel del dashboard', async () => {
    const queries = {
      'peticiones HTTP de order':
        'techstore_http_request_duration_seconds_count{service="order",route="/api/orders"}',
      'llamadas gRPC de inventory':
        'techstore_grpc_request_duration_seconds_count{service="inventory"}',
      'publicados order.created':
        'techstore_messages_published_total{routing_key="order.created",result="ok"}',
      'consumidos por payment':
        'techstore_messages_consumed_total{queue="payment.stock-reserved",result="ok"}',
      'peticiones en Kong': 'kong_http_requests_total{service="order-service"}',
      'latencia en Kong': 'kong_request_latency_ms_bucket{service="order-service"}',
      'tamaño de las DLQ': 'rabbitmq_detailed_queue_messages{queue="payment.stock-reserved.dlq"}',
    };
    for (const [what, q] of Object.entries(queries)) {
      await waitFor(async () => ((await promQuery(q)).length > 0 ? true : undefined), what, 30000);
    }
    const targets = (await json(`${PROMETHEUS}/api/v1/targets`)).data.activeTargets;
    assert.deepEqual(
      targets.filter((t) => t.health !== 'up').map((t) => t.scrapeUrl),
      [],
      'todos los targets de Prometheus están up',
    );
  });

  it('Grafana tiene el dashboard provisionado y el datasource de Prometheus funciona', async () => {
    const headers = { Authorization: GRAFANA_AUTH };
    const { dashboard } = await json(`${GRAFANA}/api/dashboards/uid/techstore-overview`, {
      headers,
    });
    const titles = dashboard.panels.map((p) => p.title);
    for (const t of [
      'Peticiones por servicio (req/s)',
      'Latencia p95 por servicio',
      'Tamaño de las DLQ',
    ]) {
      assert.ok(titles.includes(t), `panel ${t}`);
    }
    const health = await json(`${GRAFANA}/api/datasources/uid/prometheus/health`, { headers });
    assert.equal(health.status, 'OK');
  });

  it('los logs JSON llevan el correlation-id de Kong y el trace_id en todos los servicios', async () => {
    for (const svc of ['kong', 'order', 'inventory', 'payment']) {
      const lines = await waitFor(async () => {
        const out = execFileSync(
          'docker',
          [
            'compose',
            '--env-file',
            '.env',
            '-f',
            'infra/docker-compose.yml',
            'logs',
            '--no-log-prefix',
            '--since',
            '5m',
            svc,
          ],
          { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
        );
        const found = out
          .split('\n')
          .filter((l) => l.startsWith('{') && l.includes(correlationId))
          .map((l) => JSON.parse(l));
        return found.length ? found : undefined;
      }, `logs de ${svc} con ${correlationId}`);
      if (svc !== 'kong') {
        assert.ok(
          lines.some((l) => l.trace_id === traceId),
          `${svc}: trace_id ${traceId} en los logs`,
        );
      }
    }
    assert.ok(orderId);
  });
});
