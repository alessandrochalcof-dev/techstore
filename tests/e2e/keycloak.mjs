// Tokens reales de Keycloak para las pruebas automáticas. Usa el cliente confidencial
// `techstore-tests` con password grant: SOLO pruebas (el Shell usa Authorization Code + PKCE).
const KEYCLOAK = process.env.KEYCLOAK_PUBLIC_URL ?? 'http://localhost:8180';
const REALM = process.env.KEYCLOAK_REALM ?? 'techstore';

export const CUSTOMER = {
  email: process.env.CUSTOMER_EMAIL ?? 'cliente@techstore.dev',
  password: process.env.CUSTOMER_PASSWORD ?? 'change_me_cliente',
};
export const ADMIN = {
  email: process.env.ADMIN_EMAIL ?? 'admin@techstore.dev',
  password: process.env.ADMIN_PASSWORD ?? 'change_me_admin',
};

/** Access token RS256 del realm para un usuario existente. */
export async function keycloakToken({ email, password } = CUSTOMER) {
  const res = await fetch(`${KEYCLOAK}/realms/${REALM}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'techstore-tests',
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
