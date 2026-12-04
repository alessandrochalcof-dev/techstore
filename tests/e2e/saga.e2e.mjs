// Pruebas end-to-end de la saga "Comprar" contra el stack real (make up && make seed),
// siempre a través de Kong: REST en :8000, SSE en /api/notifications/stream y gRPC en :9080.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, describe, it } from 'node:test';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';

const require = createRequire(import.meta.url);
const API = process.env.E2E_API_URL ?? 'http://localhost:8000/api';
const GRPC = process.env.E2E_GRPC_ADDR ?? 'localhost:9080';
const EMAIL = process.env.CUSTOMER_EMAIL ?? 'cliente@techstore.dev';
const PASSWORD = process.env.CUSTOMER_PASSWORD ?? 'change_me_cliente';
const MAX_AMOUNT = Number(process.env.PAYMENT_MAX_AMOUNT_CENTS ?? 500000);

// --- utilidades -------------------------------------------------------------------------

async function api(path, { token, body, method } = {}) {
  const res = await fetch(`${API}${path}`, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

async function waitFor(fn, what, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timeout esperando: ${what}`);
}

/** Abre el stream SSE (token por query, como EventSource) y acumula los eventos. */
async function openStream(token) {
  const controller = new AbortController();
  const res = await fetch(`${API}/notifications/stream?access_token=${token}`, {
    signal: controller.signal,
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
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

/** Cliente gRPC de CheckStock a través de Kong (ruta de demostración). */
function inventoryClient() {
  const def = protoLoader.loadSync(require.resolve('@techstore/contracts/proto/inventory.proto'), {
    keepCase: false,
    longs: Number,
    defaults: true,
  });
  const Ctor = grpc.loadPackageDefinition(def).techstore.inventory.v1.InventoryService;
  return new Ctor(GRPC, grpc.credentials.createInsecure());
}

// --- pruebas ---------------------------------------------------------------------------

describe('Saga Comprar (end-to-end vía Kong)', () => {
  let token;
  let stream;
  let inventory;
  const products = {};

  const available = (productId) =>
    new Promise((resolve, reject) =>
      inventory.CheckStock({ items: [{ productId, quantity: 1 }] }, (err, res) =>
        err ? reject(err) : resolve(res.items[0].available),
      ),
    );

  const order = async (items, paymentToken) => {
    const res = await api('/orders', { token, body: { items, paymentToken } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.status, 'PENDING');
    return res.body;
  };

  const finalStatus = (id) =>
    waitFor(async () => {
      const r = await api(`/orders/${id}`, { token });
      return r.body.status === 'PENDING' ? undefined : r.body;
    }, `estado final del pedido ${id}`);

  const streamStatuses = (orderId, count) =>
    waitFor(() => {
      const s = stream.events
        .filter((e) => e.event === 'order-status' && e.data.orderId === orderId)
        .map((e) => e.data.status);
      return s.length >= count ? s : undefined;
    }, `${count} eventos SSE del pedido ${orderId}`);

  before(async () => {
    const login = await api('/auth/login', { body: { email: EMAIL, password: PASSWORD } });
    assert.equal(login.status, 200, 'login del cliente de seed (¿ejecutaste make seed?)');
    token = login.body.accessToken;
    for (const [key, q] of [
      ['mouse', 'mx master 3s'],
      ['monitor', 'u2723qe'],
      ['laptop', 'x1 carbon'],
    ]) {
      const r = await api(`/products?q=${encodeURIComponent(q)}`);
      assert.equal(r.body.total, 1, `producto de seed "${q}"`);
      products[key] = r.body.items[0];
    }
    inventory = inventoryClient();
    stream = await openStream(token);
    await waitFor(() => stream.events.find((e) => e.event === 'connected'), 'SSE connected');
  });

  after(() => {
    stream?.close();
    inventory?.close();
  });

  it('pedido feliz: PENDING → CONFIRMED, stock descontado y SSE emite cada cambio', async () => {
    const p = products.mouse;
    const before = await available(p.id);
    const o = await order([{ productId: p.id, quantity: 1 }], 'tok_visa');

    const done = await finalStatus(o.id);
    assert.equal(done.status, 'CONFIRMED');
    assert.equal(await available(p.id), before - 1);
    assert.deepEqual(await streamStatuses(o.id, 2), ['PENDING', 'CONFIRMED']);
  });

  it('pago rechazado (token de prueba): CANCELLED, stock restaurado y SSE emite cada cambio', async () => {
    const p = products.monitor;
    const before = await available(p.id);
    const o = await order([{ productId: p.id, quantity: 2 }], 'tok_chargeDeclined');

    const done = await finalStatus(o.id);
    assert.equal(done.status, 'CANCELLED');
    assert.match(done.cancelReason, /Pago rechazado/);
    await waitFor(
      async () => ((await available(p.id)) === before ? true : undefined),
      'stock restaurado',
    );
    assert.deepEqual(await streamStatuses(o.id, 2), ['PENDING', 'CANCELLED']);
  });

  it('importe por encima del límite: CANCELLED y stock restaurado', async () => {
    const p = products.laptop;
    const quantity = Math.floor(MAX_AMOUNT / p.priceCents) + 1;
    assert.ok(quantity <= 20, 'la cantidad cabe en el DTO');
    const before = await available(p.id);
    const o = await order([{ productId: p.id, quantity }]);

    const done = await finalStatus(o.id);
    assert.equal(done.status, 'CANCELLED');
    assert.match(done.cancelReason, /supera el límite/);
    await waitFor(
      async () => ((await available(p.id)) === before ? true : undefined),
      'stock restaurado',
    );
  });

  it('el stream SSE exige JWT', async () => {
    const res = await fetch(`${API}/notifications/stream`);
    assert.equal(res.status, 401);
  });
});
