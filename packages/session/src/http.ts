/** Identifica a la web en las métricas (`client_platform`); la app móvil envía android o ios. */
export const CLIENT_PLATFORM_HEADER = { 'X-Client-Platform': 'web' } as const;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiClientDeps {
  baseUrl: string;
  getAccessToken: () => string | null;
  /** Renueva el token (silent renew de OIDC). false si la sesión ya no es válida. */
  renew: () => Promise<boolean>;
  /** Se llama cuando la renovación falla. */
  onAuthFailure: () => void;
  fetchFn?: typeof fetch;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  /** false para endpoints públicos: no se envía token ni se intenta renovar. */
  auth?: boolean;
}

function errorMessage(status: number, body: unknown): string {
  if (body && typeof body === 'object' && 'message' in body) {
    const m = (body as { message: unknown }).message;
    if (Array.isArray(m)) return m.join('. ');
    if (typeof m === 'string') return m;
  }
  return `Error HTTP ${status}`;
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Cliente HTTP contra Kong con el access token de Keycloak. Ante un 401 renueva el token en
 * silencio (una sola renovación en vuelo aunque fallen varias peticiones a la vez) y reintenta.
 */
export function createApiClient(deps: ApiClientDeps) {
  const fetchFn = deps.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let renewing: Promise<boolean> | null = null;

  function renew(): Promise<boolean> {
    renewing ??= deps
      .renew()
      .catch(() => false)
      .finally(() => {
        renewing = null;
      });
    return renewing;
  }

  async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const auth = opts.auth ?? true;
    const send = () => {
      const token = auth ? deps.getAccessToken() : null;
      return fetchFn(`${deps.baseUrl}${path}`, {
        method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
        headers: {
          ...CLIENT_PLATFORM_HEADER,
          Accept: 'application/json',
          ...(opts.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
    };

    let res = await send();
    if (res.status === 401 && auth && deps.getAccessToken()) {
      if (await renew()) {
        res = await send();
      } else {
        deps.onAuthFailure();
      }
    }
    const body = await readBody(res);
    if (!res.ok) throw new ApiError(res.status, errorMessage(res.status, body), body);
    return body as T;
  }

  return { request };
}

export type ApiClient = ReturnType<typeof createApiClient>;
