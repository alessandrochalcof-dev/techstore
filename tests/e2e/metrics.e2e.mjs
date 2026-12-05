// Métricas de aplicación tras una compra (make metrics-e2e o dentro de make e2e): lee los
// contadores en Prometheus, compra como cliente "android" y comprueba que cada uno sube.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keycloakToken } from './keycloak.mjs';
import { productInStock } from './stock.mjs';

const API = process.env.E2E_API_URL ?? 'https://localhost/api';
const PROMETHEUS = process.env.E2E_PROMETHEUS_URL ?? 'http://localhost:9090';
const GRAFANA =
  process.env.E2E_GRAFANA_URL ?? `http://localhost:${process.env.GRAFANA_PORT ?? 3300}`;
const GRAFANA_AUTH = `Basic ${Buffer.from(
  `${process.env.GRAFANA_ADMIN_USER ?? 'admin'}:${process.env.GRAFANA_ADMIN_PASSWORD ?? 'change_me_grafana'}`,
).toString('base64')}`;

// Paneles que solo tienen datos si ocurrió un fallo (cancelaciones, bloqueos, logins fallidos…).
const MAY_BE_EMPTY = new Set(['Cancelaciones y fallos por causa', 'Alertas activas']);

async function scalar(query) {
  const res = await fetch(`${PROMETHEUS}/api/v1/query?query=${encodeURIComponent(query)}`);
  assert.ok(res.ok, `Prometheus ${res.status}`);
  const [first] = (await res.json()).data.result;
  return first ? Number(first.value[1]) : 0;
}

// Las series de una compra pueden tardar un scrape (5 s) más la saga en aparecer.
async function waitIncrease(query, before, what, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let now = before;
  while (Date.now() < deadline) {
    now = await scalar(query);
    if (now > before) return now;
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert.fail(`${what}: sigue en ${now} (antes ${before}) → ${query}`);
}

const COUNTERS = {
  'pedidos creados desde android': 'sum(techstore_orders_created_total{client_platform="android"})',
  'peticiones HTTP android a /api/orders':
    'sum(techstore_http_requests_total{service="order",route="/api/orders",method="POST",client_platform="android"})',
  'transiciones a CONFIRMED': 'sum(techstore_order_status_changes_total{status="CONFIRMED"})',
  'reservas de stock correctas': 'sum(techstore_stock_reservations_total{result="reserved"})',
  'cobros aprobados': 'sum(techstore_payments_total{result="approved"})',
  'order.created publicados':
    'sum(techstore_events_published_total{routing_key="order.created",result="ok"})',
  'order.created consumidos':
    'sum(techstore_events_consumed_total{routing_key="order.created",result="ok"})',
  'payment.approved publicados':
    'sum(techstore_events_published_total{routing_key="payment.approved",result="ok"})',
  'tiempo PENDING → CONFIRMED (observaciones)': 'sum(techstore_order_confirmation_seconds_count)',
  'pedidos en CONFIRMED (orders_db)': 'max(techstore_orders{status="CONFIRMED"})',
  'respuestas 201 del WAF': 'sum(techstore_waf_responses_total{status="201"})',
};

describe('Métricas de negocio tras una compra', () => {
  it('cada contador sube y la etiqueta client_platform distingue la plataforma', async () => {
    const before = {};
    for (const [what, q] of Object.entries(COUNTERS)) before[what] = await scalar(q);

    const product = await productInStock({ min: 1 });
    const res = await fetch(`${API}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${await keycloakToken()}`,
        'X-Client-Platform': 'android',
      },
      body: JSON.stringify({ items: [{ productId: product.id, quantity: 1 }] }),
    });
    assert.equal(res.status, 201);

    for (const [what, q] of Object.entries(COUNTERS)) await waitIncrease(q, before[what], what);
  });

  it('un valor de plataforma fuera de la lista cuenta como unknown', async () => {
    const q =
      'sum(techstore_http_requests_total{service="catalog",route="/api/products",client_platform="unknown"})';
    const before = await scalar(q);
    const res = await fetch(`${API}/products?limit=1`, {
      headers: { 'X-Client-Platform': 'playstation' },
    });
    assert.equal(res.status, 200);
    await waitIncrease(q, before, 'peticiones unknown');
    assert.equal(
      await scalar('count(techstore_http_requests_total{client_platform="playstation"})'),
      0,
    );
  });
});

describe('Dashboards de Grafana', () => {
  const dashboard = async (uid) => {
    const res = await fetch(`${GRAFANA}/api/dashboards/uid/${uid}`, {
      headers: { Authorization: GRAFANA_AUTH },
    });
    assert.equal(res.status, 200, `dashboard ${uid}`);
    return (await res.json()).dashboard;
  };

  it('los cuatro dashboards están provisionados', async () => {
    for (const uid of [
      'techstore-red',
      'techstore-negocio',
      'techstore-infra',
      'techstore-seguridad',
    ]) {
      const d = await dashboard(uid);
      assert.ok(d.panels.filter((p) => p.type !== 'row').length >= 8, `${uid}: paneles`);
    }
  });

  it('tras una compra, cada panel de RED y Negocio tiene datos', async () => {
    for (const uid of ['techstore-red', 'techstore-negocio']) {
      for (const panel of (await dashboard(uid)).panels) {
        if (panel.type === 'row' || MAY_BE_EMPTY.has(panel.title)) continue;
        for (const { expr } of panel.targets) {
          const q = expr.replaceAll('$__range', '1h');
          // rate()/increase() necesitan dos muestras de la serie: en un stack recién creado el
          // contador nace con la compra, así que se espera a los siguientes scrapes (cada 5 s).
          let result = [];
          for (let deadline = Date.now() + 60000; Date.now() < deadline;) {
            const res = await fetch(`${PROMETHEUS}/api/v1/query?query=${encodeURIComponent(q)}`);
            result = (await res.json()).data.result;
            if (result.length > 0) break;
            await new Promise((r) => setTimeout(r, 2000));
          }
          assert.ok(result.length > 0, `${uid} · ${panel.title}: sin datos (${q})`);
        }
      }
    }
  });
});
