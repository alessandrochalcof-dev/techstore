import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient, type Tokens } from '../src/api/http';

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

function setup(responder: (url: string, init: RequestInit) => Response) {
  let tokens: Tokens | null = { accessToken: 'old', refreshToken: 'r1' };
  const onAuthFailure = vi.fn(() => {
    tokens = null;
  });
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
    responder(String(url), init ?? {}),
  );
  const client = createApiClient({
    baseUrl: 'http://kong/api',
    getTokens: () => tokens,
    setTokens: (t) => {
      tokens = t;
    },
    onAuthFailure,
    fetchFn: fetchFn as unknown as typeof fetch,
  });
  return { client, fetchFn, onAuthFailure, tokens: () => tokens };
}

const authOf = (init: RequestInit) =>
  (init.headers as Record<string, string> | undefined)?.Authorization;

describe('createApiClient', () => {
  it('envía el access token y devuelve el JSON', async () => {
    const { client, fetchFn } = setup(() => json(200, { ok: true }));
    await expect(client.request('/auth/me')).resolves.toEqual({ ok: true });
    expect(fetchFn.mock.calls[0][0]).toBe('http://kong/api/auth/me');
    expect(authOf(fetchFn.mock.calls[0][1]!)).toBe('Bearer old');
  });

  it('ante 401 renueva el token una sola vez y reintenta', async () => {
    const { client, fetchFn, tokens } = setup((url, init) => {
      if (url.endsWith('/auth/refresh'))
        return json(200, { accessToken: 'new', refreshToken: 'r2' });
      return authOf(init) === 'Bearer new' ? json(200, { me: 1 }) : json(401, { message: 'exp' });
    });
    const results = await Promise.all([client.request('/a'), client.request('/b')]);
    expect(results).toEqual([{ me: 1 }, { me: 1 }]);
    const refreshCalls = fetchFn.mock.calls.filter(([u]) => String(u).endsWith('/auth/refresh'));
    expect(refreshCalls).toHaveLength(1);
    expect(JSON.parse(String(refreshCalls[0][1]!.body))).toEqual({ refreshToken: 'r1' });
    expect(tokens()).toEqual({ accessToken: 'new', refreshToken: 'r2' });
  });

  it('si el refresh falla cierra la sesión y propaga el 401', async () => {
    const { client, onAuthFailure, tokens } = setup(() => json(401, { message: 'Unauthorized' }));
    await expect(client.request('/auth/me')).rejects.toMatchObject({ status: 401 });
    expect(onAuthFailure).toHaveBeenCalledOnce();
    expect(tokens()).toBeNull();
  });

  it('los endpoints públicos no envían token ni hacen refresh', async () => {
    const { client, fetchFn } = setup(() => json(401, { message: 'Credenciales inválidas' }));
    const err = await client
      .request('/auth/login', { body: { email: 'a', password: 'b' }, auth: false })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe('Credenciales inválidas');
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(authOf(fetchFn.mock.calls[0][1]!)).toBeUndefined();
  });

  it('une los mensajes de validación de NestJS', async () => {
    const { client } = setup(() => json(400, { message: ['email inválido', 'muy corta'] }));
    await expect(client.request('/x', { auth: false })).rejects.toThrow(
      'email inválido. muy corta',
    );
  });
});
