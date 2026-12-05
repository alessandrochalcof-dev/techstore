// Pruebas de seguridad de punta a punta contra el único punto público (WAF en 443).
// - WAF: SQLi y XSS → 403; métodos no usados → 405; cuerpo grande → 413; HTTP → HTTPS.
// - Cabeceras de seguridad en las respuestas.
// - JWT: expirado, manipulado, firmado con otra clave o de otro realm → 401 (Kong).
// - Puertos internos cerrados desde el host.
// (Postgres/RabbitMQ sin la CA correcta o sin TLS: ver tls.e2e.mjs.)
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { connect } from 'node:net';
import { describe, it } from 'node:test';
import { claims, keycloakToken } from './keycloak.mjs';

const ORIGIN = process.env.E2E_SHELL_URL ?? 'https://localhost';
const API = `${ORIGIN}/api`;
const ISSUER = `${process.env.KEYCLOAK_PUBLIC_URL ?? 'https://localhost:8180'}/realms/techstore`;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** JWT RS256 firmado con una clave que NO es la del realm. */
function foreignToken(payload) {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'otra' });
  const body = b64(payload);
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey, 'base64url');
  return `${head}.${body}.${sig}`;
}
const ordersWith = (token) =>
  fetch(`${API}/orders`, { headers: { Authorization: `Bearer ${token}` } });

describe('WAF (ModSecurity + OWASP CRS) en modo bloqueo', () => {
  it("SQLi en la query (' OR 1=1--) → 403", async () => {
    const res = await fetch(`${API}/products?q=${encodeURIComponent("' OR 1=1--")}`);
    assert.equal(res.status, 403);
  });

  it('XSS en la query (<script>) → 403', async () => {
    const res = await fetch(`${API}/products?q=${encodeURIComponent('<script>alert(1)</script>')}`);
    assert.equal(res.status, 403);
  });

  it('SQLi en un cuerpo JSON → 403', async () => {
    const res = await fetch(`${API}/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ productId: "1' UNION SELECT password FROM users--" }] }),
    });
    assert.equal(res.status, 403);
  });

  it('una búsqueda normal pasa', async () => {
    const res = await fetch(`${API}/products?q=${encodeURIComponent('sony wh-1000')}`);
    assert.equal(res.status, 200);
  });

  it('métodos no usados (PATCH, PROPFIND) → 405', async () => {
    for (const method of ['PATCH', 'PROPFIND']) {
      const res = await fetch(`${API}/products`, { method });
      assert.equal(res.status, 405, method);
    }
  });

  it('cuerpo de más de 1 MiB → 413', async () => {
    const res = await fetch(`${API}/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: 'a'.repeat(1_100_000) }),
    });
    assert.equal(res.status, 413);
  });
});

describe('HTTPS y cabeceras de seguridad', () => {
  it('HTTP plano se redirige a HTTPS (301)', async () => {
    const res = await fetch('http://localhost/catalog?x=1', { redirect: 'manual' });
    assert.equal(res.status, 301);
    assert.equal(res.headers.get('location'), 'https://localhost/catalog?x=1');
  });

  it('HSTS, CSP, nosniff, X-Frame-Options y Referrer-Policy en páginas y API', async () => {
    for (const url of [`${ORIGIN}/`, `${API}/products`, `${ORIGIN}/mfe/catalog/remoteEntry.js`]) {
      const h = (await fetch(url)).headers;
      assert.match(h.get('strict-transport-security') ?? '', /max-age=31536000/, url);
      assert.match(h.get('content-security-policy') ?? '', /default-src 'self'/, url);
      assert.match(h.get('content-security-policy') ?? '', /script-src 'self'(;|$)/, url);
      assert.equal(h.get('x-content-type-options'), 'nosniff', url);
      assert.equal(h.get('x-frame-options'), 'SAMEORIGIN', url);
      assert.equal(h.get('referrer-policy'), 'strict-origin-when-cross-origin', url);
    }
  });
});

describe('JWT rechazados (Kong y servicios)', () => {
  it('un token válido de Keycloak pasa', async () => {
    assert.equal((await ordersWith(await keycloakToken())).status, 200);
  });

  it('token expirado (firma válida del realm) → 401', async () => {
    const token = await keycloakToken(undefined, 'techstore-tests-expiry');
    const { exp } = claims(token);
    await new Promise((r) => setTimeout(r, Math.max(0, exp * 1000 - Date.now()) + 1500));
    assert.equal((await ordersWith(token)).status, 401);
  });

  it('token manipulado (payload cambiado, firma original) → 401', async () => {
    const [h, , s] = (await keycloakToken()).split('.');
    const forged = { ...claims(await keycloakToken()), realm_access: { roles: ['admin'] } };
    assert.equal((await ordersWith(`${h}.${b64(forged)}.${s}`)).status, 401);
  });

  it('token firmado con otra clave → 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const t = foreignToken({ iss: ISSUER, sub: 'x', aud: 'techstore-api', exp: now + 300 });
    assert.equal((await ordersWith(t)).status, 401);
  });

  it('token de otro realm → 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const iss = ISSUER.replace(/\/realms\/techstore$/, '/realms/otro');
    const t = foreignToken({ iss, sub: 'x', aud: 'techstore-api', exp: now + 300 });
    assert.equal((await ordersWith(t)).status, 401);
  });
});

describe('Superficie expuesta', () => {
  // Kong, servicios, SPAs, RabbitMQ, Postgres y Redis solo viven en la red de Docker.
  const INTERNAL = {
    postgres: 5432,
    'rabbitmq (amqps)': 5671,
    'rabbitmq (amqp)': 5672,
    'rabbitmq (gestión)': 15672,
    redis: 6379,
    'kong (proxy)': 8000,
    'kong (admin)': 8001,
    'kong (estado)': 8100,
    'kong (gRPC)': 9080,
    shell: 3000,
    'mfe-catalog': 3001,
    'mfe-cart': 3002,
    'mfe-orders': 3003,
    'inventory (gRPC)': 50051,
    'inventory (https)': 8081,
    catalog: 8080,
    'keycloak (gestión)': 9000,
    'rabbitmq (métricas https)': 15691,
    'rabbitmq (métricas)': 15692,
    'postgres-exporter': 9187,
    'redis-exporter': 9121,
    'waf-exporter': 9113,
    'waf (stub_status)': 8444,
  };
  const open = (port) =>
    new Promise((resolve) => {
      const s = connect({ host: '127.0.0.1', port, timeout: 2000 });
      s.once('connect', () => {
        s.destroy();
        resolve(true);
      });
      s.once('error', () => resolve(false));
      s.once('timeout', () => {
        s.destroy();
        resolve(false);
      });
    });

  it('ningún puerto interno es accesible desde el host', async () => {
    const abiertos = [];
    for (const [name, port] of Object.entries(INTERNAL))
      if (await open(port)) abiertos.push(`${name}:${port}`);
    assert.deepEqual(abiertos, []);
  });

  it('/metrics no es accesible desde afuera (WAF y Kong → 404)', async () => {
    const paths = [
      '/metrics',
      '/metrics/',
      '/METRICS',
      '/api/metrics',
      '/api/orders/metrics',
      '/api/products/metrics',
      '/api/notifications/metrics',
      '/mfe/catalog/metrics',
      '/metrics/detailed',
    ];
    for (const path of paths) {
      const res = await fetch(`${ORIGIN}${path}`, { redirect: 'manual' });
      assert.equal(res.status, 404, path);
      assert.doesNotMatch(await res.text(), /# (HELP|TYPE) /, path);
    }
  });

  it('solo el WAF (80, 443) y Keycloak (8180) están publicados', async () => {
    for (const port of [80, 443, 8180]) assert.equal(await open(port), true, String(port));
  });
});
