// Utilidades de las e2e de la app móvil: reproducen lo que hace la app (cliente techstore-mobile,
// Authorization Code + PKCE con redirect techstore://auth/callback) y sus cabeceras de Android.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { launchBrowser } from './browser.mjs';
import { CUSTOMER } from './keycloak.mjs';

const KEYCLOAK = process.env.KEYCLOAK_PUBLIC_URL ?? 'https://localhost:8180';
const REALM = process.env.KEYCLOAK_REALM ?? 'techstore';
export const ISSUER = `${KEYCLOAK}/realms/${REALM}`;
export const OIDC = `${ISSUER}/protocol/openid-connect`;
export const CLIENT_ID = 'techstore-mobile';
export const REDIRECT = 'techstore://auth/callback';
/** Cabeceras que envía la app según la plataforma (X-Client-Platform + User-Agent nativo). */
const CLIENTS = {
  android: { 'X-Client-Platform': 'android', 'User-Agent': 'okhttp/4.12.0' },
  ios: {
    'X-Client-Platform': 'ios',
    'User-Agent': 'TechStore/1 CFNetwork/3826.500.131 Darwin/24.5.0',
  },
};
/** Plataforma simulada: MOBILE_PLATFORM=android (por defecto) o ios. */
export const PLATFORM = process.env.MOBILE_PLATFORM ?? 'android';
if (!CLIENTS[PLATFORM]) throw new Error(`MOBILE_PLATFORM inválido: ${PLATFORM}`);
export const CLIENT = CLIENTS[PLATFORM];

/** Login PKCE en el formulario de Keycloak; devuelve la respuesta del token endpoint. */
export async function mobileLogin({ email, password } = CUSTOMER) {
  const browser = await launchBrowser();
  try {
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
    await page.locator('#username').fill(email);
    await page.locator('#password').fill(password);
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
    const tokens = await res.json();
    assert.equal(res.status, 200, JSON.stringify(tokens));
    return tokens;
  } finally {
    await browser.close();
  }
}
