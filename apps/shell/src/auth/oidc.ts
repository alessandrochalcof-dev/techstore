// Login con Keycloak (OIDC, Authorization Code + PKCE S256) usando oidc-client-ts.
// - Los tokens viven solo en memoria (InMemoryWebStorage): nada de localStorage.
// - Se renuevan en silencio antes de caducar (refresh token del realm) y, al recargar la
//   página, la sesión se recupera con un `prompt=none` en un iframe (cookie SSO de Keycloak).
// - El access token se publica en el store de sesión compartido con los remotes.
import { configureAuth, useSession, type SessionUser } from '@techstore/session';
import { InMemoryWebStorage, UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';
import { KEYCLOAK_CLIENT_ID, KEYCLOAK_REALM_URL } from '../config';

export const CALLBACK_PATH = '/auth/callback';
export const SILENT_CALLBACK_PATH = '/auth/silent-callback';

const origin = window.location.origin;

export const userManager = new UserManager({
  authority: KEYCLOAK_REALM_URL,
  client_id: KEYCLOAK_CLIENT_ID,
  redirect_uri: `${origin}${CALLBACK_PATH}`,
  silent_redirect_uri: `${origin}${SILENT_CALLBACK_PATH}`,
  post_logout_redirect_uri: `${origin}/`,
  response_type: 'code',
  scope: 'openid profile email',
  // Tokens solo en memoria; el estado temporal del login (verifier PKCE) en sessionStorage.
  userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
  automaticSilentRenew: true,
  monitorSession: false,
});

/** Lee el payload del access token (ya verificado por Kong y los servicios; aquí solo para la UI). */
function decodePayload(token: string): Record<string, unknown> {
  const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  const json = decodeURIComponent(
    atob(b64)
      .split('')
      .map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`)
      .join(''),
  );
  return JSON.parse(json) as Record<string, unknown>;
}

export function toSessionUser(user: User): SessionUser {
  const claims = decodePayload(user.access_token);
  const realm = claims.realm_access as { roles?: string[] } | undefined;
  return {
    id: user.profile.sub,
    email: user.profile.email ?? String(claims.email ?? ''),
    roles: realm?.roles ?? [],
  };
}

function publish(user: User | null): void {
  const session = useSession.getState();
  if (user && !user.expired) session.setSession(user.access_token, toSessionUser(user));
  else session.clear();
}

userManager.events.addUserLoaded(publish);
userManager.events.addUserUnloaded(() => publish(null));
userManager.events.addSilentRenewError(() => publish(null));
userManager.events.addAccessTokenExpired(() => {
  void userManager.signinSilent().catch(() => publish(null));
});

/** Ruta interna a la que volver tras el login (state del flujo OIDC). */
interface LoginState {
  returnTo?: string;
}

configureAuth({
  login: (returnTo = '/catalog') =>
    userManager.signinRedirect({ state: { returnTo } satisfies LoginState }),
  // Registro en Keycloak (OIDC prompt=create); al terminar vuelve con la sesión iniciada.
  register: (returnTo = '/catalog') =>
    userManager.signinRedirect({ state: { returnTo } satisfies LoginState, prompt: 'create' }),
  logout: async () => {
    const user = await userManager.getUser();
    publish(null);
    await userManager.removeUser();
    await userManager.signoutRedirect({ id_token_hint: user?.id_token });
  },
  renew: async () => {
    try {
      const user = await userManager.signinSilent();
      return Boolean(user && !user.expired);
    } catch {
      publish(null);
      return false;
    }
  },
});

/**
 * Arranque de la sesión. Devuelve la ruta a la que navegar tras volver de Keycloak, o null.
 * - En el iframe del silent renew solo completa el callback (no monta la app).
 * - En la vuelta del login canjea el code (PKCE) por los tokens.
 * - En cualquier otra carga intenta recuperar la sesión SSO sin interacción (prompt=none).
 */
export async function initSession(): Promise<{ mountApp: boolean; returnTo: string | null }> {
  const { pathname } = window.location;
  if (pathname === SILENT_CALLBACK_PATH) {
    await userManager.signinSilentCallback();
    return { mountApp: false, returnTo: null };
  }
  if (pathname === CALLBACK_PATH) {
    try {
      const user = await userManager.signinRedirectCallback();
      publish(user);
      return { mountApp: true, returnTo: (user.state as LoginState | undefined)?.returnTo ?? '/' };
    } catch {
      publish(null);
      return { mountApp: true, returnTo: '/login' };
    }
  }
  try {
    publish(await userManager.signinSilent());
  } catch {
    publish(null);
  }
  return { mountApp: true, returnTo: null };
}
