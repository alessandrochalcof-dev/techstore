// Prueba de carga de POST /api/orders vía Kong (k6). Uso: `make load` (ver README).
// Por defecto paga con tok_chargeDeclined: la saga completa se ejecuta (Order → Inventory →
// Payment) pero termina compensando, así que el stock se libera y la prueba no agota el catálogo.
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const API = __ENV.API_URL || 'https://kong:8000/api';
const RATE = Number(__ENV.RATE || 4); // pedidos por segundo (Kong limita a GLOBAL_RATE_LIMIT_PER_MINUTE por IP)
const DURATION = __ENV.DURATION || '1m';
const TOKEN = __ENV.PAYMENT_TOKEN || 'tok_chargeDeclined';

const created = new Counter('orders_created');
const rateLimited = new Counter('orders_rate_limited');

export const options = {
  scenarios: {
    orders: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 10,
      maxVUs: 50,
    },
  },
  thresholds: {
    // Solo cuentan las respuestas del servicio: un 429 de Kong no es un fallo de Order.
    'http_req_duration{expected_response:true}': ['p(95)<500'],
    'checks{check:sin errores 5xx}': ['rate==1'],
    'checks{check:201 PENDING}': ['rate>0.95'],
  },
};

// Token real de Keycloak (cliente de pruebas `techstore-tests`, password grant) obtenido por la
// red interna; el `iss` es el público porque el hostname de Keycloak es fijo.
const KEYCLOAK = __ENV.KEYCLOAK_URL || 'https://keycloak:8443';

export function setup() {
  const login = http.post(`${KEYCLOAK}/realms/techstore/protocol/openid-connect/token`, {
    grant_type: 'password',
    client_id: 'techstore-tests',
    client_secret: __ENV.KEYCLOAK_TESTS_CLIENT_SECRET || 'change_me_tests_client_secret',
    username: __ENV.CUSTOMER_EMAIL || 'cliente@techstore.dev',
    password: __ENV.CUSTOMER_PASSWORD || 'change_me_cliente',
    scope: 'openid',
  });
  if (login.status !== 200) throw new Error(`Keycloak ${login.status}: ${login.body}`);
  const products = http.get(`${API}/products?pageSize=20`).json('items');
  return { token: login.json('access_token'), productIds: products.map((p) => p.id) };
}

export default function ({ token, productIds }) {
  const productId = productIds[Math.floor(Math.random() * productIds.length)];
  const res = http.post(
    `${API}/orders`,
    JSON.stringify({ items: [{ productId, quantity: 1 }], paymentToken: TOKEN }),
    {
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      responseCallback: http.expectedStatuses(201),
      tags: { name: 'POST /api/orders' },
    },
  );
  if (res.status === 429) rateLimited.add(1);
  if (res.status === 201) created.add(1);
  check(res, {
    'sin errores 5xx': (r) => r.status < 500,
    '201 PENDING': (r) => r.status === 201 && r.json('status') === 'PENDING',
  });
}
