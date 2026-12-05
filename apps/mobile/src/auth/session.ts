import { create } from 'zustand';
import { userFromAccessToken, type SessionUser } from './claims';
import { loginWithKeycloak, logoutFromKeycloak, refreshWithKeycloak } from './keycloak';
import { createTokenManager } from './token-manager';
import { clearTokens, loadTokens, saveTokens, type StoredTokens } from './token-store';

export type SessionStatus = 'loading' | 'signedOut' | 'signedIn';

interface SessionState {
  status: SessionStatus;
  user: SessionUser | null;
  error: string | null;
}

/** Estado de sesión para la UI. Los tokens no se guardan aquí: solo en memoria y en SecureStore. */
export const useSession = create<SessionState>(() => ({
  status: 'loading',
  user: null,
  error: null,
}));

let renewTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRenewal(tokens: StoredTokens | null) {
  if (renewTimer) clearTimeout(renewTimer);
  renewTimer = null;
  if (!tokens?.refreshToken) return;
  // Renovación silenciosa un minuto antes de que caduque el access token.
  const ms = Math.max(5, tokens.expiresAt - Math.floor(Date.now() / 1000) - 60) * 1000;
  renewTimer = setTimeout(() => {
    manager.refreshNow().catch(() => undefined);
  }, ms);
}

const manager = createTokenManager({
  refresh: async () => {
    const current = manager.get();
    if (!current) throw Object.assign(new Error('Sin sesión'), { code: 'invalid_grant' });
    return refreshWithKeycloak(current);
  },
  save: saveTokens,
  clear: clearTokens,
  onChange: (tokens) => {
    scheduleRenewal(tokens);
    useSession.setState(
      tokens
        ? { status: 'signedIn', user: userFromAccessToken(tokens.accessToken), error: null }
        : { status: 'signedOut', user: null },
    );
  },
});

/** Al abrir la app: recupera la sesión del almacén seguro y la renueva si hace falta. */
export async function restoreSession(): Promise<void> {
  try {
    manager.restore(await loadTokens());
    await manager.validAccessToken();
  } catch {
    // Sin red: se conserva la sesión guardada; la próxima petición reintenta la renovación.
    if (!manager.get()) useSession.setState({ status: 'signedOut', user: null });
  }
}

export async function login(): Promise<void> {
  useSession.setState({ error: null });
  try {
    const tokens = await loginWithKeycloak();
    if (tokens) await manager.set(tokens);
  } catch (err) {
    useSession.setState({ error: (err as Error).message });
  }
}

export async function logout(): Promise<void> {
  const tokens = manager.get();
  await manager.set(null);
  if (tokens) await logoutFromKeycloak(tokens).catch(() => undefined);
}

export const getValidAccessToken = () => manager.validAccessToken();
export const forceRefresh = async () => (await manager.refreshNow())?.accessToken ?? null;
