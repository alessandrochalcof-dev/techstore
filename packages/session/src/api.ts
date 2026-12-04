import { createApiClient, type ApiClient, type RequestOptions } from './http';
import { renewSession } from './auth';
import { useSession } from './store';

let client: ApiClient | null = null;

/** El Shell la llama al arrancar con la URL de Kong; los remotes reutilizan el mismo cliente. */
export function configureApi(baseUrl: string): void {
  client = createApiClient({
    baseUrl,
    getAccessToken: () => useSession.getState().accessToken,
    renew: renewSession,
    onAuthFailure: () => useSession.getState().clear(),
  });
}

/** Petición a Kong con el token de la sesión y renovación silenciosa ante 401. */
export function apiRequest<T>(path: string, opts?: RequestOptions): Promise<T> {
  if (!client) throw new Error('API no configurada: el Shell debe llamar a configureApi()');
  return client.request<T>(path, opts);
}
