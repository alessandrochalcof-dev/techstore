import { createApiClient, type ApiClient, type RequestOptions } from './http';
import { useSession } from './store';

let client: ApiClient | null = null;

/** El Shell la llama al arrancar con la URL de Kong; los remotes reutilizan el mismo cliente. */
export function configureApi(baseUrl: string): void {
  client = createApiClient({
    baseUrl,
    getTokens: () => useSession.getState().tokens,
    setTokens: (tokens) => useSession.getState().setTokens(tokens),
    onAuthFailure: () => useSession.getState().logout(),
  });
}

/** Petición a Kong con el JWT de la sesión y refresh automático ante 401. */
export function apiRequest<T>(path: string, opts?: RequestOptions): Promise<T> {
  if (!client) throw new Error('API no configurada: el Shell debe llamar a configureApi()');
  return client.request<T>(path, opts);
}
