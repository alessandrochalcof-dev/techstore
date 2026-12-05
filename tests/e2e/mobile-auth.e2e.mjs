// E2E del cliente móvil `techstore-mobile`: reproduce lo que hace la app (Authorization Code +
// PKCE con redirect techstore://auth/callback) y llama a la API por el WAF como Android.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { launchBrowser } from './browser.mjs';
import { CUSTOMER } from './keycloak.mjs';

const KEYCLOAK = process.env.KEYCLOAK_PUBLIC_URL ?? 'https://localhost:8180';
const REALM = process.env.KEYCLOAK_REALM ?? 'techstore';
const API = process.env.E2E_API_URL ?? 'https://localhost/api';
const OIDC = `${KEYCLOAK}/realms/${REALM}/protocol/openid-connect`;
const CLIENT_ID = 'techstore-mobile';
const REDIRECT = 'techstore://auth/callback';
const ANDROID = { 'X-Client-Platform': 'android', 'User-Agent': 'okhttp/4.12.0' };

describe('App móvil: login PKCE con techstore-mobile y API por el WAF', () => {
  let browser;
  let tokens;

  before(async () => {
    browser = await launchBrowser();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = randomBytes(8).toString('hex');
    const page = await browser.newPage();
    // Keycloak redirige al esquema propio de la app: se captura esa navegación.
    const callback = new Promise((resolve) => {
      page.on('request', (r) => r.url().startsWith(REDIRECT) && resolve(new URL(r.url())));
      page.on('framenavigated', (f) => f.url().startsWith(REDIRECT) && resolve(new URL(f.url())));
    });
    const auth = new URL(`${OIDC}/auth`);
    auth.search = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope: 'openid profile email',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).toString();
    await page.goto(auth.toString());
    await page.locator('#username').fill(CUSTOMER.email);
    await page.locator('#password').fill(CUSTOMER.password);
    await page
      .locator('#kc-login')
      .click()
      .catch(() => undefined);
    const url = await callback;
    assert.equal(url.searchParams.get('state'), state);
    const res = await fetch(`${OIDC}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: CLIENT_ID,
        code: url.searchParams.get('code'),
        redirect_uri: REDIRECT,
        code_verifier: verifier,
      }),
    });
    tokens = await res.json();
    assert.equal(res.status, 200, JSON.stringify(tokens));
  });

  after(() => browser?.close());

  it('emite tokens RS256 con refresh token y rol customer', () => {
    const [header, payload] = tokens.access_token
      .split('.')
      .slice(0, 2)
      .map((p) => JSON.parse(Buffer.from(p, 'base64url').toString('utf8')));
    assert.equal(header.alg, 'RS256');
    assert.equal(payload.azp, CLIENT_ID);
    assert.equal(payload.iss, `${KEYCLOAK}/realms/${REALM}`);
    assert.ok(payload.realm_access.roles.includes('customer'));
    assert.ok(tokens.refresh_token && tokens.id_token);
  });

  it('GET /api/auth/me por el WAF: 200 con token y 401 sin él', async () => {
    const ok = await fetch(`${API}/auth/me`, {
      headers: { ...ANDROID, Authorization: `Bearer ${tokens.access_token}` },
    });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).email, CUSTOMER.email);
    const anon = await fetch(`${API}/auth/me`, { headers: ANDROID });
    assert.equal(anon.status, 401);
  });

  it('la API del pedido acepta el token móvil (defensa en profundidad en el servicio)', async () => {
    const res = await fetch(`${API}/orders`, {
      headers: { ...ANDROID, Authorization: `Bearer ${tokens.access_token}` },
    });
    assert.equal(res.status, 200);
  });

  it('renueva con el refresh token (renovación silenciosa de la app)', async () => {
    const res = await fetch(`${OIDC}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: CLIENT_ID,
        refresh_token: tokens.refresh_token,
      }),
    });
    assert.equal(res.status, 200);
    assert.ok((await res.json()).access_token);
  });

  it('rechaza un redirect_uri que no es el de la app', async () => {
    const res = await fetch(
      `${OIDC}/auth?client_id=${CLIENT_ID}&response_type=code&scope=openid&redirect_uri=${encodeURIComponent('https://evil.example/cb')}`,
      { redirect: 'manual' },
    );
    assert.equal(res.status, 400);
  });
});
