import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from '../src/http';

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

function setup(responder: (url: string, init: RequestInit) => Response, renewOk = true) {
  let token: string | null = 'old';
  const renew = vi.fn(async () => {
    await new Promise((r) => setTimeout(r, 5));
    if (renewOk) token = 'new';
    return renewOk;
  });
  const onAuthFailure = vi.fn(() => {
    token = null;
  });
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
    responder(String(url), init ?? {}),
  );
  const client = createApiClient({
    baseUrl: 'http://kong/api',
    getAccessToken: () => token,
    renew,
    onAuthFailure,
    fetchFn: fetchFn as unknown as typeof fetch,
  });
  return { client, fetchFn, renew, onAuthFailure, token: () => token };
}

const authOf = (init: RequestInit) =>
  (init.headers as Record<string, string> | undefined)?.Authorization;

describe('createApiClient', () => {
  it('envía el access token como Bearer y devuelve el JSON', async () => {
    const { client, fetchFn } = setup(() => json(200, { ok: true }));
    await expect(client.request('/orders')).resolves.toEqual({ ok: true });
    expect(fetchFn.mock.calls[0][0]).toBe('http://kong/api/orders');
    expect(authOf(fetchFn.mock.calls[0][1]!)).toBe('Bearer old');
    // La web se identifica para la etiqueta client_platform de las métricas.
    expect((fetchFn.mock.calls[0][1]!.headers as Record<string, string>)['X-Client-Platform']).toBe(
      'web',
    );
  });

  it('ante 401 renueva en silencio una sola vez aunque fallen varias peticiones', async () => {
    const { client, renew } = setup((_url, init) =>
      authOf(init) === 'Bearer new' ? json(200, { me: 1 }) : json(401, { message: 'exp' }),
    );
    const results = await Promise.all([client.request('/a'), client.request('/b')]);
    expect(results).toEqual([{ me: 1 }, { me: 1 }]);
    expect(renew).toHaveBeenCalledOnce();
  });

  it('si la renovación falla cierra la sesión y propaga el 401', async () => {
    const { client, onAuthFailure, token } = setup(
      () => json(401, { message: 'Unauthorized' }),
      false,
    );
    await expect(client.request('/orders')).rejects.toMatchObject({ status: 401 });
    expect(onAuthFailure).toHaveBeenCalledOnce();
    expect(token()).toBeNull();
  });

  it('los endpoints públicos no envían token ni renuevan', async () => {
    const { client, fetchFn, renew } = setup(() => json(401, { message: 'No autorizado' }));
    const err = await client.request('/products', { auth: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe('No autorizado');
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(authOf(fetchFn.mock.calls[0][1]!)).toBeUndefined();
    expect(renew).not.toHaveBeenCalled();
  });

  it('une los mensajes de validación de NestJS', async () => {
    const { client } = setup(() => json(400, { message: ['email inválido', 'muy corta'] }));
    await expect(client.request('/x', { auth: false })).rejects.toThrow(
      'email inválido. muy corta',
    );
  });
});
