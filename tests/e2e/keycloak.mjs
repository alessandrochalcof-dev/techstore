// Tokens reales de Keycloak para las pruebas automáticas. Usa el cliente confidencial
// `techstore-tests` con password grant: SOLO pruebas (el Shell usa Authorization Code + PKCE).
const KEYCLOAK = process.env.KEYCLOAK_PUBLIC_URL ?? 'https://localhost:8180';
const REALM = process.env.KEYCLOAK_REALM ?? 'techstore';

export const CUSTOMER = {
  email: process.env.CUSTOMER_EMAIL ?? 'cliente@techstore.dev',
  password: process.env.CUSTOMER_PASSWORD ?? 'change_me_cliente',
};
export const ADMIN = {
  email: process.env.ADMIN_EMAIL ?? 'admin@techstore.dev',
  password: process.env.ADMIN_PASSWORD ?? 'change_me_admin',
};

/**
 * Access token RS256 del realm para un usuario existente. `techstore-tests-expiry` emite tokens
 * que caducan a los 2 s (prueba de token expirado con firma válida).
 */
export async function keycloakToken({ email, password } = CUSTOMER, clientId = 'techstore-tests') {
  const res = await fetch(`${KEYCLOAK}/realms/${REALM}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: clientId,
      client_secret: process.env.KEYCLOAK_TESTS_CLIENT_SECRET ?? 'change_me_tests_client_secret',
      username: email,
      password,
      scope: 'openid',
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`Keycloak ${res.status}: ${body.error_description ?? body.error}`);
  return body.access_token;
}

/** Decodifica (sin verificar) el payload de un JWT: para leer `sub` en las pruebas. */
export const claims = (token) =>
  JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));

/** Registro de un cliente nuevo en el formulario de Keycloak (lanzado desde /register del Shell). */
export async function registerInBrowser(page, shell, { email, password }) {
  await page.goto(`${shell}/register`);
  await page.waitForURL(new URL(KEYCLOAK).origin + '/**');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('#password-confirm').fill(password);
  await page.locator('#firstName').fill('Cliente');
  await page.locator('#lastName').fill('E2E');
  await page.locator('input[type=submit], button[type=submit]').first().click();
  await page.waitForURL(`${shell}/catalog`);
}

/** Inicio de sesión en el formulario de Keycloak (Authorization Code + PKCE del Shell). */
export async function loginInBrowser(page, shell, { email, password }, path = '/login') {
  await page.goto(`${shell}${path}`);
  await page.waitForURL(new URL(KEYCLOAK).origin + '/**');
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
  await page.waitForURL(
    (u) => u.origin === new URL(shell).origin && !u.pathname.startsWith('/auth/'),
  );
}
