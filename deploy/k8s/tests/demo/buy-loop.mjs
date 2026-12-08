// Compras en bucle contra la entrada pública del clúster (Ingress → WAF → Kong → Order), para las
// demos de `make k8s-demo-rollout` y `make k8s-demo-failover`.
//
// Lanza un POST /api/orders cada INTERVAL_MS, sin esperar al anterior (una petición colgada no
// frena a las siguientes), hasta que aparece STOP_FILE. Cada petición se intenta UNA sola vez: lo
// que se cuenta como fallo es lo que vería un cliente sin reintentos. Al terminar consulta el
// estado final de los pedidos creados y escribe un resumen JSON en SUMMARY_FILE.
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { keycloakToken } from '../../../../tests/e2e/keycloak.mjs';

const API = process.env.E2E_API_URL ?? 'https://localhost/api';
const INTERVAL_MS = Number(process.env.INTERVAL_MS ?? 1000);
const TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS ?? 10000);
const PAYMENT_TOKEN = process.env.PAYMENT_TOKEN ?? 'tok_visa';
const STOP_FILE = process.env.STOP_FILE;
const SUMMARY_FILE = process.env.SUMMARY_FILE;
const MAX_SECONDS = Number(process.env.MAX_SECONDS ?? 900);
if (!STOP_FILE || !SUMMARY_FILE) throw new Error('Faltan STOP_FILE y SUMMARY_FILE');

const started = Date.now();
const seconds = () => Math.round((Date.now() - started) / 1000);
const log = (msg) => console.log(`[compras] ${String(seconds()).padStart(3)} s  ${msg}`);

const request = async (path, { token, body } = {}) => {
  const res = await fetch(`${API}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

let token = await keycloakToken();
const catalog = await request('/products?pageSize=20');
if (catalog.status !== 200) throw new Error(`GET /products → ${catalog.status}`);
const productIds = catalog.body.items.map((p) => p.id);

const orders = []; // ids de los pedidos aceptados (201)
const acceptedAt = []; // segundo del bucle en que se aceptó cada uno
const failures = []; // { at, reason }
let sent = 0;
let refreshing;
const pending = new Set();

async function buy() {
  sent += 1;
  const productId = productIds[Math.floor(Math.random() * productIds.length)];
  try {
    const res = await request('/orders', {
      token,
      body: { items: [{ productId, quantity: 1 }], paymentToken: PAYMENT_TOKEN },
    });
    if (res.status === 201) {
      orders.push(res.body.id);
      acceptedAt.push(seconds());
      return;
    }
    const detail = typeof res.body.message === 'string' ? ` (${res.body.message})` : '';
    failures.push({ at: seconds(), reason: `HTTP ${res.status}${detail}` });
    // Token caducado: se renueva una vez para las siguientes compras (esta ya cuenta como fallo).
    if (res.status === 401) {
      refreshing ??= keycloakToken()
        .then((t) => (token = t))
        .catch(() => undefined)
        .finally(() => (refreshing = undefined));
    }
  } catch (err) {
    failures.push({
      at: seconds(),
      reason: err.name === 'TimeoutError' ? 'timeout' : (err.cause?.code ?? err.name),
    });
  }
}

let reported = 0;
while (!existsSync(STOP_FILE) && seconds() < MAX_SECONDS) {
  const p = buy();
  pending.add(p);
  p.finally(() => pending.delete(p));
  if (seconds() - reported >= 10) {
    reported = seconds();
    log(`enviadas ${sent} · aceptadas ${orders.length} · fallidas ${failures.length}`);
  }
  await sleep(INTERVAL_MS);
}
await Promise.all(pending);
log(`fin del bucle: enviadas ${sent} · aceptadas ${orders.length} · fallidas ${failures.length}`);

// Estado final de cada pedido aceptado: la saga (Inventory → Payment) debe haber terminado.
const final = {};
const deadline = Date.now() + Number(process.env.SETTLE_SECONDS ?? 90) * 1000;
let open = [...orders];
token = await keycloakToken().catch(() => token);
while (open.length > 0) {
  const still = [];
  for (const id of open) {
    const res = await request(`/orders/${id}`, { token }).catch(() => ({ status: 0, body: {} }));
    const status = res.status === 200 ? res.body.status : 'PENDING';
    if (status === 'PENDING') still.push(id);
    else final[status] = (final[status] ?? 0) + 1;
  }
  open = still;
  if (open.length === 0 || Date.now() > deadline) break;
  await sleep(2000);
}
if (open.length > 0) final.PENDING = open.length;

const reasons = {};
for (const f of failures) reasons[f.reason] = (reasons[f.reason] ?? 0) + 1;
const summary = {
  seconds: seconds(),
  sent,
  accepted: orders.length,
  failed: failures.length,
  failedPercent: sent ? Number(((failures.length * 100) / sent).toFixed(1)) : 0,
  firstFailureAt: failures[0]?.at ?? null,
  lastFailureAt: failures.at(-1)?.at ?? null,
  failureSeconds: failures.map((f) => f.at),
  acceptedSeconds: acceptedAt,
  reasons,
  final,
};
writeFileSync(SUMMARY_FILE, JSON.stringify(summary, null, 2));
log(`estado final de los pedidos: ${JSON.stringify(final)}`);
