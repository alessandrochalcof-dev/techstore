import { create } from 'zustand';

/** Usuario de la sesión, derivado del access token de Keycloak. */
export interface SessionUser {
  /** `sub` de Keycloak. */
  id: string;
  email: string;
  /** Roles del realm (`realm_access.roles`): customer, admin… */
  roles: string[];
}

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous';

interface SessionState {
  status: SessionStatus;
  /** Access token de Keycloak. Solo en memoria: nunca en localStorage. */
  accessToken: string | null;
  user: SessionUser | null;
  setSession: (accessToken: string, user: SessionUser) => void;
  clear: () => void;
}

/**
 * Sesión del usuario. La escribe solo el Shell (con oidc-client-ts); los remotes la leen a
 * través del singleton compartido por Module Federation.
 */
export const useSession = create<SessionState>()((set) => ({
  status: 'loading',
  accessToken: null,
  user: null,
  setSession: (accessToken, user) => set({ status: 'authenticated', accessToken, user }),
  clear: () => set({ status: 'anonymous', accessToken: null, user: null }),
}));
