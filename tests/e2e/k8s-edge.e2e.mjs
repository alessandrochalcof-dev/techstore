// E2E de la entrada del clúster de Kubernetes (make k8s-edge-test): Ingress de Traefik → WAF →
// Kong, y Keycloak en su puerto. No depende de los servicios de negocio.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { before, describe, it } from 'node:test';
import tls from 'node:tls';
import { CUSTOMER, claims, keycloakToken } from './keycloak.mjs';
import { CLIENT_ID, ISSUER, OIDC, REDIRECT } from './mobile.mjs';

const PUBLIC = process.env.E2E_PUBLIC_URL ?? 'https://localhost';
const HTTP = process.env.E2E_HTTP_URL ?? 'http://localhost';
const API = `${PUBLIC}/api`;
const host = new URL(PUBLIC).hostname;

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

/**
 * Authorization Code + PKCE del cliente público `techstore-mobile` sin navegador: pide el
 * formulario de Keycloak, lo envía con las cookies de la sesión de login, recoge el `code` de la
 * redirección a la app y lo canjea con el `code_verifier`. Así la comprobación del despliegue no
 * depende de tener Chromium instalado.
 */
async function pkceLogin({ email, password } = CUSTOMER) {
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(8).toString('hex');
  const auth = new URL(`${OIDC}/auth`);
  auth.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    response_type: 'code',
    scope: 'openid profile email',
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  const form = await fetch(auth, { redirect: 'manual' });
  assert.equal(form.status, 200, 'formulario de login de Keycloak');
  const action = (await form.text()).match(
    /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/,
  )?.[1];
  assert.ok(action, 'no se encontró el formulario de login');
  const cookies = form.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const submit = await fetch(action.replaceAll('&amp;', '&'), {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookies },
    body: new URLSearchParams({ username: email, password, credentialId: '' }),
  });
  assert.equal(submit.status, 302, 'el login debe redirigir a la app');
  const callback = new URL(submit.headers.get('location'));
  assert.ok(callback.href.startsWith(REDIRECT), callback.href);
  assert.equal(callback.searchParams.get('state'), state);
  const res = await fetch(`${OIDC}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      code: callback.searchParams.get('code'),
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    }),
  });
  const tokens = await res.json();
  assert.equal(res.status, 200, JSON.stringify(tokens));
  return tokens;
}

describe('Kubernetes: entrada por el Ingress (Traefik → WAF → Kong)', () => {
  it('HTTP redirige a HTTPS de forma permanente', async () => {
    const res = await fetch(`${HTTP}/catalog?page=2`, { redirect: 'manual' });
    assert.ok([301, 308].includes(res.status), `status ${res.status}`);
    assert.equal(res.headers.get('location'), `${PUBLIC}/catalog?page=2`);
  });

  it('el certificado público lo firma la CA local e incluye PUBLIC_HOST', async () => {
    const url = new URL(PUBLIC);
    const socket = tls.connect({ host, port: Number(url.port || 443), servername: host });
    await new Promise((resolve, reject) =>
      socket.once('secureConnect', resolve).once('error', reject),
    );
    assert.equal(socket.authorized, true, String(socket.authorizationError));
    const cert = socket.getPeerCertificate();
    socket.end();
    assert.match(cert.issuer.CN, /TechStore Dev CA/);
    assert.ok(cert.subjectaltname.includes(host), cert.subjectaltname);
    assert.ok(['TLSv1.2', 'TLSv1.3'].includes(socket.getProtocol()));
  });

  it('las respuestas pasan por el WAF y traen las cabeceras de seguridad', async () => {
    const res = await fetch(`${PUBLIC}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('server'), 'techstore-waf');
    assert.match(res.headers.get('strict-transport-security'), /max-age=31536000/);
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    assert.ok(res.headers.get('content-security-policy').includes(new URL(ISSUER).origin));
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  });

  it('el WAF bloquea SQLi y XSS con 403', async () => {
    const attacks = [
      `${API}/products?q=${encodeURIComponent("1' OR '1'='1' --")}`,
      `${API}/products?q=${encodeURIComponent('1 UNION SELECT username, password FROM users')}`,
      `${API}/products?q=${encodeURIComponent('<script>alert(document.cookie)</script>')}`,
      `${PUBLIC}/?next=${encodeURIComponent('"><img src=x onerror=alert(1)>')}`,
    ];
    for (const url of attacks) {
      const res = await fetch(url);
      assert.equal(res.status, 403, url);
      assert.equal(res.headers.get('server'), 'techstore-waf');
    }
    const body = await fetch(`${API}/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: "'; DROP TABLE orders; --" }),
    });
    assert.equal(body.status, 403);
  });

  it('el WAF rechaza métodos no permitidos y /metrics no se publica', async () => {
    assert.equal((await fetch(`${API}/products`, { method: 'PATCH' })).status, 405);
    assert.equal((await fetch(`${API}/metrics`)).status, 404);
    assert.equal((await fetch(`${PUBLIC}/metrics`)).status, 404);
  });
});

describe('Kubernetes: Keycloak por el Ingress y validación del token en Kong', () => {
  let tokens;

  before(async () => {
    // Login en el formulario de Keycloak (Authorization Code + PKCE), como la app.
    tokens = await pkceLogin();
  });

  it('el descubrimiento OIDC anuncia el emisor público', async () => {
    const res = await fetch(`${ISSUER}/.well-known/openid-configuration`);
    assert.equal(res.status, 200);
    const config = await res.json();
    assert.equal(config.issuer, ISSUER);
    assert.ok(config.authorization_endpoint.startsWith(ISSUER));
    assert.ok(config.token_endpoint.startsWith(ISSUER));
  });

  it('el login PKCE emite un token RS256 con el `iss` esperado', () => {
    const header = JSON.parse(
      Buffer.from(tokens.access_token.split('.')[0], 'base64url').toString(),
    );
    const payload = claims(tokens.access_token);
    assert.equal(header.alg, 'RS256');
    assert.equal(payload.iss, ISSUER);
    assert.ok([payload.aud].flat().includes('techstore-api'));
    assert.ok(payload.realm_access.roles.includes('customer'));
    assert.equal(claims(tokens.id_token).iss, ISSUER);
  });

  it('una contraseña incorrecta no inicia sesión', async () => {
    await assert.rejects(
      pkceLogin({ email: CUSTOMER.email, password: 'incorrecta' }),
      /redirigir a la app/,
    );
  });

  it('el token del cliente de pruebas trae el mismo `iss`', async () => {
    assert.equal(claims(await keycloakToken()).iss, ISSUER);
  });

  it('sin token: 401 de Kong, con correlation-id', async () => {
    for (const path of ['/orders', '/auth/me', '/notifications/stream']) {
      const res = await fetch(`${API}${path}`);
      assert.equal(res.status, 401, path);
      assert.ok(res.headers.get('x-correlation-id'), `${path} sin X-Correlation-ID`);
    }
  });

  it('token manipulado o de otro emisor: 401', async () => {
    const [h, p, sig] = tokens.access_token.split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...claims(tokens.access_token), sub: 'otro' }),
    ).toString('base64url');
    assert.equal(
      (await fetch(`${API}/auth/me`, { headers: bearer(`${h}.${forged}.${sig}`) })).status,
      401,
    );
    assert.equal(
      (await fetch(`${API}/auth/me`, { headers: bearer(`${h}.${p}.AAAA`) })).status,
      401,
    );
    assert.equal((await fetch(`${API}/auth/me`, { headers: bearer('no-es-un-jwt') })).status, 401);
  });

  it('con token: Kong lo acepta y consulta el perfil en Keycloak por HTTPS', async () => {
    const res = await fetch(`${API}/auth/me`, { headers: bearer(tokens.access_token) });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).email, CUSTOMER.email);
    // Límite propio de la ruta de autenticación (20/min) y correlation-id propagado.
    assert.equal(res.headers.get('ratelimit-limit'), '20');
    const tagged = await fetch(`${API}/auth/me`, {
      headers: { ...bearer(tokens.access_token), 'X-Correlation-ID': 'k8s-edge-test-1' },
    });
    assert.equal(tagged.headers.get('x-correlation-id'), 'k8s-edge-test-1');
  });

  it('con token, una ruta protegida ya no responde 401 ni 403', async () => {
    const res = await fetch(`${API}/orders`, { headers: bearer(tokens.access_token) });
    assert.ok(![401, 403].includes(res.status), `status ${res.status}`);
  });

  it('CORS: solo el origen público', async () => {
    const preflight = (origin) =>
      fetch(`${API}/orders`, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
      });
    const ok = await preflight(PUBLIC);
    assert.equal(ok.headers.get('access-control-allow-origin'), PUBLIC);
    assert.equal(ok.headers.get('access-control-allow-credentials'), 'true');
    const other = await preflight('https://evil.example');
    assert.notEqual(other.headers.get('access-control-allow-origin'), 'https://evil.example');
  });
});
