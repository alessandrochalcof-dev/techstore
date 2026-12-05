import { clientPlatform } from './platform';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
  }
}

export interface ApiClientDeps {
  baseUrl: string;
  /** Platform.OS: se traduce a la cabecera X-Client-Platform (android | ios). */
  os: string;
  /** Access token vigente (renovado si está por caducar) o null sin sesión. */
  getAccessToken: () => Promise<string | null>;
  /** Fuerza una renovación tras un 401; devuelve el token nuevo o null. */
  forceRefresh: () => Promise<string | null>;
  fetchFn?: typeof fetch;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  /** false: petición pública, sin Bearer. */
  auth?: boolean;
}

/**
 * Cliente HTTP de la app: base URL por entorno, X-Client-Platform y el Bearer en cada petición.
 * Ante un 401 renueva una vez y reintenta (el access token pudo caducar entre medias).
 */
export function createApiClient(deps: ApiClientDeps) {
  const fetchFn = deps.fetchFn ?? fetch;
  const platform = clientPlatform(deps.os);

  async function send(path: string, opts: RequestOptions, token: string | null) {
    return fetchFn(`${deps.baseUrl}${path}`, {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      headers: {
        Accept: 'application/json',
        'X-Client-Platform': platform,
        ...(opts.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  }

  async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const auth = opts.auth ?? true;
    const token = auth ? await deps.getAccessToken() : null;
    let res = await send(path, opts, token);
    if (res.status === 401 && auth && token) {
      const renewed = await deps.forceRefresh();
      if (renewed) res = await send(path, opts, renewed);
    }
    const text = await res.text();
    const body: unknown = text ? safeJson(text) : undefined;
    if (!res.ok) {
      const message =
        typeof body === 'object' && body && 'message' in body
          ? String((body as { message: unknown }).message)
          : `HTTP ${res.status}`;
      throw new ApiError(res.status, message, body);
    }
    return body as T;
  }

  return { request, platform };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
