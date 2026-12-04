export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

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
  getTokens: () => Tokens | null;
  setTokens: (tokens: Tokens) => void;
  /** Se llama cuando el refresh falla: la sesión ya no es válida. */
  onAuthFailure: () => void;
  fetchFn?: typeof fetch;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  /** false para endpoints públicos (login, registro): no se envía token ni se intenta refresh. */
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
 * Cliente HTTP contra Kong. Ante un 401 renueva el access token con el refresh token
 * (una sola renovación en vuelo aunque fallen varias peticiones a la vez) y reintenta una vez.
 */
export function createApiClient(deps: ApiClientDeps) {
  const fetchFn = deps.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let refreshing: Promise<boolean> | null = null;

  function refresh(): Promise<boolean> {
    const refreshToken = deps.getTokens()?.refreshToken;
    if (!refreshToken) return Promise.resolve(false);
    refreshing ??= (async () => {
      try {
        const res = await fetchFn(`${deps.baseUrl}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
        });
        if (!res.ok) return false;
        const body = (await res.json()) as Tokens;
        deps.setTokens({ accessToken: body.accessToken, refreshToken: body.refreshToken });
        return true;
      } catch {
        return false;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const auth = opts.auth ?? true;
    const send = () => {
      const token = auth ? deps.getTokens()?.accessToken : undefined;
      return fetchFn(`${deps.baseUrl}${path}`, {
        method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
        headers: {
          Accept: 'application/json',
          ...(opts.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
    };

    let res = await send();
    if (res.status === 401 && auth && deps.getTokens()) {
      if (await refresh()) {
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
