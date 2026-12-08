// E2E de la tienda móvil (Paso M2) contra el stack real, con las mismas peticiones que la app:
// catálogo paginado, POST /api/orders y estado en vivo por SSE con el Bearer en la cabecera,
// todo como Android (X-Client-Platform) por WAF → Kong. Al final, las métricas en Prometheus.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CLIENT, PLATFORM, mobileLogin } from './mobile.mjs';
import { productInStock } from './stock.mjs';

const API = process.env.E2E_API_URL ?? 'https://localhost/api';
// E2E_PROMETHEUS_URL=off: sin Prometheus (clúster de k3d antes de desplegar la observabilidad).
const PROMETHEUS = process.env.E2E_PROMETHEUS_URL ?? 'http://localhost:9090';
const LOW_STOCK_SKU = 'GAM-SNY-PS5-SLIM'; // sembrado con 1 unidad (make seed)

const address = {
  fullName: 'Cliente Móvil',
  line1: 'Av. Túpac Amaru 210',
  city: 'Lima',
  phone: '999888777',
};

async function waitFor(fn, what, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn().catch(() => undefined);
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timeout esperando: ${what}`);
}

/** SSE como react-native-sse: GET con Authorization y Accept: text/event-stream. */
async function openStream(token) {
  const controller = new AbortController();
  const res = await fetch(`${API}/notifications/stream`, {
    headers: { ...CLIENT, Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
    signal: controller.signal,
  });
  assert.equal(res.status, 200);
  const events = [];
  (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const evt = { event: 'message', data: null };
          for (const line of block.split('\n')) {
            const sep = line.indexOf(':');
            if (sep <= 0) continue;
            const key = line.slice(0, sep);
            const value = line.slice(sep + 1).trim();
            if (key === 'event') evt.event = value;
            if (key === 'data') evt.data = JSON.parse(value);
          }
          events.push(evt);
        }
      }
    } catch {
      /* cerrado por la prueba */
    }
  })();
  return { events, close: () => controller.abort() };
}

const statusEvent = (stream, orderId, status) =>
  waitFor(
    async () =>
      stream.events.find(
        (e) =>
          e.event === 'order-status' && e.data?.orderId === orderId && e.data?.status === status,
      ),
    `order-status ${status} de ${orderId}`,
  );

async function placeOrder(token, items) {
  const res = await fetch(`${API}/orders`, {
    method: 'POST',
    headers: { ...CLIENT, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ items, paymentToken: 'tok_visa', shippingAddress: address }),
  });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.status, 'PENDING');
  return body;
}

describe('App móvil: tienda (catálogo, checkout y pedidos en vivo)', () => {
  let token;
  let stream;

  before(async () => {
    token = (await mobileLogin()).access_token;
    stream = await openStream(token);
    await waitFor(
      async () => stream.events.find((e) => e.event === 'connected'),
      'evento connected',
    );
  });

  after(() => stream?.close());

  it('catálogo público paginado con búsqueda y categoría', async () => {
    const get = (qs) => fetch(`${API}/products?${qs}`, { headers: CLIENT }).then((r) => r.json());
    const p1 = await get('page=1&pageSize=12');
    const p2 = await get('page=2&pageSize=12');
    assert.equal(p1.items.length, 12);
    assert.ok(p1.totalPages >= 2);
    assert.ok(!p2.items.some((p) => p1.items.some((q) => q.id === p.id)), 'páginas distintas');
    const gaming = await get('page=1&pageSize=12&category=gaming&q=playstation');
    assert.ok(gaming.items.length > 0 && gaming.items.every((p) => p.category === 'gaming'));
  });

  it('compra: PENDING → CONFIRMED en vivo por SSE', async () => {
    const product = await productInStock({ min: 2 });
    const order = await placeOrder(token, [{ productId: product.id, quantity: 1 }]);
    await statusEvent(stream, order.id, 'CONFIRMED');
    const res = await fetch(`${API}/orders/${order.id}`, {
      headers: { ...CLIENT, Authorization: `Bearer ${token}` },
    });
    assert.equal((await res.json()).status, 'CONFIRMED');
  });

  it('stock insuficiente: PENDING → CANCELLED en vivo con el motivo', async () => {
    const { items } = await fetch(`${API}/products?pageSize=100`).then((r) => r.json());
    const ps5 = items.find((p) => p.sku === LOW_STOCK_SKU);
    assert.ok(ps5, `${LOW_STOCK_SKU} sembrado`);
    const order = await placeOrder(token, [{ productId: ps5.id, quantity: 2 }]);
    const evt = await statusEvent(stream, order.id, 'CANCELLED');
    assert.ok(evt.data.reason, 'motivo de cancelación');
  });

  it('el stream exige el Bearer en la cabecera: sin él o con token en la URL → 401', async () => {
    assert.equal((await fetch(`${API}/notifications/stream`, { headers: CLIENT })).status, 401);
    const inQuery = await fetch(
      `${API}/notifications/stream?access_token=${encodeURIComponent(token)}`,
      { headers: CLIENT },
    );
    assert.equal(inQuery.status, 401);
  });

  it(
    `Prometheus tiene tráfico y pedidos con client_platform="${PLATFORM}"`,
    { skip: PROMETHEUS === 'off' },
    async () => {
      const query = async (q) => {
        const r = await fetch(`${PROMETHEUS}/api/v1/query?query=${encodeURIComponent(q)}`);
        return (await r.json()).data.result;
      };
      await waitFor(
        async () =>
          (await query(`sum(techstore_http_requests_total{client_platform="${PLATFORM}"}) > 0`))
            .length
            ? true
            : undefined,
        `techstore_http_requests_total ${PLATFORM}`,
        60000,
      );
      await waitFor(
        async () =>
          (await query(`sum(techstore_orders_created_total{client_platform="${PLATFORM}"}) > 0`))
            .length
            ? true
            : undefined,
        `techstore_orders_created_total ${PLATFORM}`,
        60000,
      );
    },
  );
});
