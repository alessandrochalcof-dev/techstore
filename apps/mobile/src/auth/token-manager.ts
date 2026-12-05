import type { StoredTokens } from './token-store';

/** Margen antes de la caducidad en el que el access token ya se renueva. */
export const REFRESH_MARGIN_SECONDS = 30;

export interface TokenManagerDeps {
  /** Canjea el refresh token en Keycloak. */
  refresh: (refreshToken: string) => Promise<StoredTokens>;
  save: (tokens: StoredTokens) => Promise<void>;
  clear: () => Promise<void>;
  /** Avisa a la UI de cada cambio (null = sesión cerrada). */
  onChange: (tokens: StoredTokens | null) => void;
  now?: () => number;
}

/** Keycloak rechazó el refresh token: la sesión caducó o se cerró en el servidor. */
export function isSessionExpired(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'invalid_grant' || code === 'invalid_token' || code === 'unauthorized_client';
}

/**
 * Tokens en memoria con renovación silenciosa: una sola renovación en vuelo aunque varias
 * peticiones la pidan a la vez. Si el refresh token ya no vale, cierra la sesión local; si falla
 * la red, conserva la sesión y propaga el error.
 */
export function createTokenManager(deps: TokenManagerDeps) {
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  let tokens: StoredTokens | null = null;
  let inflight: Promise<StoredTokens | null> | null = null;

  async function set(next: StoredTokens | null) {
    tokens = next;
    if (next) await deps.save(next);
    else await deps.clear();
    deps.onChange(next);
  }

  function refreshNow(): Promise<StoredTokens | null> {
    const refreshToken = tokens?.refreshToken;
    if (!refreshToken) return set(null).then(() => null);
    inflight ??= deps
      .refresh(refreshToken)
      .then(async (next) => {
        await set(next);
        return next;
      })
      .catch(async (err: unknown) => {
        if (isSessionExpired(err)) {
          await set(null);
          return null;
        }
        throw err;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  async function validAccessToken(): Promise<string | null> {
    if (!tokens) return null;
    if (tokens.expiresAt - now() > REFRESH_MARGIN_SECONDS) return tokens.accessToken;
    return (await refreshNow())?.accessToken ?? null;
  }

  return {
    get: () => tokens,
    /** Carga sin volver a persistir (restauración desde el almacén seguro). */
    restore(stored: StoredTokens | null) {
      tokens = stored;
      deps.onChange(stored);
    },
    set,
    refreshNow,
    validAccessToken,
  };
}
