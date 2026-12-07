// Varias réplicas de Order e Inventory contra el clúster (make k8s-test): los consumidores de
// RabbitMQ compiten por los mensajes de la misma cola (cada mensaje lo recibe una sola réplica)
// y son idempotentes (un evento repetido no vuelve a reservar stock ni a cobrar).
// Escala los Deployments, lanza pedidos en paralelo, republica sus eventos y cuenta filas.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { keycloakToken } from './keycloak.mjs';
import { authMetadata, inventoryClient, productInStock } from './stock.mjs';

const API = process.env.E2E_API_URL ?? 'https://localhost/api';
const CONTEXT = process.env.E2E_KUBE_CONTEXT ?? 'k3d-techstore';
const REPLICAS = Number(process.env.E2E_REPLICAS ?? 3);
const ORDERS = Number(process.env.E2E_PARALLEL_ORDERS ?? 12);
const UUID = /^[0-9a-f-]{36}$/;

const kubectl = (ns, args, input) =>
  execFileSync('kubectl', ['--context', CONTEXT, '-n', ns, ...args], {
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
    // Git Bash no debe convertir las rutas que empiezan por "/" dentro del contenedor.
    env: { ...process.env, MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' },
  }).toString();

/** Ejecuta SQL en una base del clúster (psql dentro del pod de PostgreSQL) y devuelve las filas. */
function sql(db, query) {
  const out = kubectl(
    'techstore-data',
    [
      'exec',
      '-i',
      'postgres-0',
      '--',
      'sh',
      '-c',
      `psql -U "$POSTGRES_USER" -d ${db} -tA -F , -v ON_ERROR_STOP=1`,
    ],
    query,
  );
  return out
    .trim()
    .split('\n')
    .filter((l) => l && !/^(UPDATE|INSERT|DELETE) /.test(l))
    .map((l) => l.split(','));
}

const inList = (ids) => {
  ids.forEach((id) => assert.match(id, UUID));
  return ids.map((id) => `'${id}'`).join(',');
};

function consumers() {
  const rows = JSON.parse(
    kubectl('techstore-data', [
      'exec',
      'rabbitmq-0',
      '--',
      'rabbitmqctl',
      '-q',
      '--formatter',
      'json',
      'list_queues',
      'name',
      'consumers',
    ]),
  );
  return new Map(rows.map((q) => [q.name, q.consumers]));
}

async function waitFor(fn, what, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timeout esperando: ${what}`);
}

describe(`Order e Inventory con ${REPLICAS} réplicas: sin pedidos ni reservas duplicados`, () => {
  const original = {};
  let token;
  let inventory;
  let product;
  let stockBefore;
  let orderIds;

  const available = async () => {
    const md = await authMetadata();
    return new Promise((resolve, reject) =>
      inventory.CheckStock({ items: [{ productId: product.id, quantity: 1 }] }, md, (err, res) =>
        err ? reject(err) : resolve(res.items[0].available),
      ),
    );
  };

  const myOrders = async () => {
    const res = await fetch(`${API}/orders`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    return (await res.json()).filter((o) => orderIds.includes(o.id));
  };

  before(async () => {
    for (const name of ['order', 'inventory']) {
      original[name] = kubectl('techstore-apps', [
        'get',
        'deployment',
        name,
        '-o',
        'jsonpath={.spec.replicas}',
      ]);
      kubectl('techstore-apps', ['scale', 'deployment', name, `--replicas=${REPLICAS}`]);
    }
    for (const name of ['order', 'inventory'])
      kubectl('techstore-apps', ['rollout', 'status', `deployment/${name}`, '--timeout=180s']);
    token = await keycloakToken();
    inventory = inventoryClient();
    product = await productInStock({ min: ORDERS });
    stockBefore = await available();
  });

  after(() => {
    inventory?.close();
    for (const [name, replicas] of Object.entries(original)) {
      kubectl('techstore-apps', ['scale', 'deployment', name, `--replicas=${replicas}`]);
      kubectl('techstore-apps', ['rollout', 'status', `deployment/${name}`, '--timeout=180s']);
    }
  });

  it('cada réplica es un consumidor más de la misma cola (competing consumers)', async () => {
    const queues = [
      'inventory.order-created',
      'inventory.payment-approved',
      'inventory.payment-failed',
      'order.stock-failed',
      'order.payment-approved',
      'order.payment-failed',
    ];
    // Las réplicas nuevas se suscriben al terminar de arrancar: se espera a que estén todas.
    const counts = await waitFor(() => {
      const c = consumers();
      return queues.every((q) => c.get(q) === REPLICAS) ? c : undefined;
    }, `${REPLICAS} consumidores por cola`);
    for (const q of queues) assert.equal(counts.get(q), REPLICAS, q);
  });

  it(`${ORDERS} pedidos en paralelo: todos CONFIRMED, una reserva y un pago por pedido`, async () => {
    const created = await Promise.all(
      Array.from({ length: ORDERS }, () =>
        fetch(`${API}/orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            items: [{ productId: product.id, quantity: 1 }],
            paymentToken: 'tok_visa',
          }),
        }).then(async (r) => ({ status: r.status, body: await r.json() })),
      ),
    );
    for (const r of created) assert.equal(r.status, 201, JSON.stringify(r.body));
    orderIds = created.map((r) => r.body.id);
    assert.equal(new Set(orderIds).size, ORDERS);

    const done = await waitFor(async () => {
      const orders = await myOrders();
      return orders.every((o) => o.status !== 'PENDING') ? orders : undefined;
    }, 'estado final de todos los pedidos');
    assert.equal(done.length, ORDERS);
    assert.deepEqual([...new Set(done.map((o) => o.status))], ['CONFIRMED']);
    assert.equal(await available(), stockBefore - ORDERS);

    const ids = inList(orderIds);
    const [[reservations, perOrder, units]] = sql(
      'inventory_db',
      `select count(*), count(distinct order_id), coalesce(sum(quantity), 0) from reservations where order_id in (${ids}) and status = 'COMMITTED';`,
    );
    assert.deepEqual([reservations, perOrder, units].map(Number), [ORDERS, ORDERS, ORDERS]);
    const [[payments, paidOrders]] = sql(
      'payments_db',
      `select count(*), count(distinct order_id) from payments where order_id in (${ids});`,
    );
    assert.deepEqual([payments, paidOrders].map(Number), [ORDERS, ORDERS]);
  });

  it('eventos repetidos (el Outbox los republica): ni más reservas, ni más pagos, ni cambia el stock', async () => {
    const ids = inList(orderIds);
    const pattern = orderIds.map((id) => `payload::text like '%${id}%'`).join(' or ');
    // "Al menos una vez": se marca como no publicado todo lo que Order emitió para estos pedidos
    // (order.created y order.confirmed); el relay lo vuelve a publicar con el mismo eventId.
    const republished = sql(
      'orders_db',
      `update outbox set published_at = null where ${pattern} returning id;`,
    );
    assert.ok(republished.length >= ORDERS * 2, `eventos republicados: ${republished.length}`);
    await waitFor(() => {
      const [[pending]] = sql(
        'orders_db',
        `select count(*) from outbox where published_at is null;`,
      );
      return Number(pending) === 0 ? true : undefined;
    }, 'el relay del Outbox republica los eventos');
    // Margen para que Inventory, Payment y Order consuman los duplicados.
    await new Promise((r) => setTimeout(r, 4000));

    assert.equal(await available(), stockBefore - ORDERS);
    const [[reservations, committed]] = sql(
      'inventory_db',
      `select count(*), count(*) filter (where status = 'COMMITTED') from reservations where order_id in (${ids});`,
    );
    assert.deepEqual([reservations, committed].map(Number), [ORDERS, ORDERS]);
    const [[payments]] = sql(
      'payments_db',
      `select count(*) from payments where order_id in (${ids});`,
    );
    assert.equal(Number(payments), ORDERS);
    const orders = await myOrders();
    assert.equal(orders.length, ORDERS);
    assert.deepEqual([...new Set(orders.map((o) => o.status))], ['CONFIRMED']);
    // Ningún duplicado acabó en una cola de mensajes muertos.
    const messages = new Map(
      kubectl('techstore-data', [
        'exec',
        'rabbitmq-0',
        '--',
        'rabbitmqctl',
        '-q',
        'list_queues',
        'name',
        'messages',
      ])
        .split('\n')
        .map((l) => l.trim().split(/\s+/))
        .filter((l) => l.length === 2),
    );
    for (const queue of [
      'inventory.order-created.dlq',
      'payment.stock-reserved.dlq',
      'order.payment-approved.dlq',
    ])
      assert.equal(messages.get(queue), '0', `${queue} vacía`);
  });
});
