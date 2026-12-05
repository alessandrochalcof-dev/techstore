// E2E del cliente móvil `techstore-mobile`: reproduce lo que hace la app (Authorization Code +
// PKCE con redirect techstore://auth/callback) y llama a la API por el WAF como Android.
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { CUSTOMER } from './keycloak.mjs';
import { ANDROID, CLIENT_ID, ISSUER, OIDC, mobileLogin } from './mobile.mjs';

const API = process.env.E2E_API_URL ?? 'https://localhost/api';

describe('App móvil: login PKCE con techstore-mobile y API por el WAF', () => {
  let tokens;

  before(async () => {
    tokens = await mobileLogin();
  });

  it('emite tokens RS256 con refresh token y rol customer', () => {
    const [header, payload] = tokens.access_token
      .split('.')
      .slice(0, 2)
      .map((p) => JSON.parse(Buffer.from(p, 'base64url').toString('utf8')));
    assert.equal(header.alg, 'RS256');
    assert.equal(payload.azp, CLIENT_ID);
    assert.equal(payload.iss, ISSUER);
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
