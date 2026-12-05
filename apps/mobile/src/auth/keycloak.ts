import {
  AuthRequest,
  ResponseType,
  TokenResponse,
  TokenTypeHint,
  exchangeCodeAsync,
  fetchDiscoveryAsync,
  refreshAsync,
  revokeAsync,
  type DiscoveryDocument,
} from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import { POST_LOGOUT_REDIRECT_URI, REDIRECT_URI, env } from '../config/env';
import type { StoredTokens } from './token-store';

let discovery: Promise<DiscoveryDocument> | null = null;

/** Endpoints OIDC del realm (.well-known); se reintenta si la primera carga falla. */
export function getDiscovery(): Promise<DiscoveryDocument> {
  discovery ??= fetchDiscoveryAsync(env.keycloakIssuer).catch((err: unknown) => {
    discovery = null;
    throw err;
  });
  return discovery;
}

function toStored(res: TokenResponse, previous?: StoredTokens): StoredTokens {
  return {
    accessToken: res.accessToken,
    // Keycloak rota el refresh token; si no envía uno nuevo se conserva el anterior.
    refreshToken: res.refreshToken ?? previous?.refreshToken,
    idToken: res.idToken ?? previous?.idToken,
    expiresAt: res.issuedAt + (res.expiresIn ?? 60),
  };
}

/**
 * Authorization Code + PKCE (S256) en el navegador del sistema (Custom Tabs en Android,
 * ASWebAuthenticationSession en iOS). La pantalla de Keycloak incluye el botón de Google si el
 * realm lo tiene activo: la app no cambia. Devuelve null si el usuario cierra el navegador.
 */
export async function loginWithKeycloak(): Promise<StoredTokens | null> {
  const doc = await getDiscovery();
  const request = new AuthRequest({
    clientId: env.keycloakClientId,
    redirectUri: REDIRECT_URI,
    responseType: ResponseType.Code,
    scopes: ['openid', 'profile', 'email'],
    usePKCE: true,
  });
  const result = await request.promptAsync(doc);
  if (result.type === 'cancel' || result.type === 'dismiss') return null;
  if (result.type !== 'success') {
    throw new Error(
      result.type === 'error'
        ? (result.error?.description ?? result.error?.message ?? 'Error de autenticación')
        : `Login no completado (${result.type})`,
    );
  }
  const tokens = await exchangeCodeAsync(
    {
      clientId: env.keycloakClientId,
      code: result.params.code,
      redirectUri: REDIRECT_URI,
      extraParams: { code_verifier: request.codeVerifier ?? '' },
    },
    doc,
  );
  return toStored(tokens);
}

export async function refreshWithKeycloak(previous: StoredTokens): Promise<StoredTokens> {
  if (!previous.refreshToken)
    throw Object.assign(new Error('Sin refresh token'), { code: 'invalid_grant' });
  const res = await refreshAsync(
    { clientId: env.keycloakClientId, refreshToken: previous.refreshToken },
    await getDiscovery(),
  );
  return toStored(res, previous);
}

/**
 * Cierra la sesión también en Keycloak: revoca el refresh token y abre el end_session del realm
 * en el navegador (borra la cookie SSO; si no, el siguiente login entraría sin contraseña).
 * Los fallos de red no impiden el cierre local, que ya hizo quien llama.
 */
export async function logoutFromKeycloak(tokens: StoredTokens): Promise<void> {
  const doc = await getDiscovery();
  if (tokens.refreshToken && doc.revocationEndpoint) {
    await revokeAsync(
      {
        clientId: env.keycloakClientId,
        token: tokens.refreshToken,
        tokenTypeHint: TokenTypeHint.RefreshToken,
      },
      doc,
    ).catch(() => false);
  }
  if (doc.endSessionEndpoint && tokens.idToken) {
    const params = new URLSearchParams({
      client_id: env.keycloakClientId,
      id_token_hint: tokens.idToken,
      post_logout_redirect_uri: POST_LOGOUT_REDIRECT_URI,
    });
    await WebBrowser.openAuthSessionAsync(
      `${doc.endSessionEndpoint}?${params.toString()}`,
      POST_LOGOUT_REDIRECT_URI,
    );
  }
}
