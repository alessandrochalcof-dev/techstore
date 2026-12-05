import { ApiError, createApiClient } from '../src/api/client';

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

function setup(os: string, responder: (init: RequestInit) => Response) {
  let token: string | null = 'old';
  const fetchFn = jest.fn(async (_url: string | URL | Request, init?: RequestInit) =>
    responder(init ?? {}),
  );
  const forceRefresh = jest.fn(async () => {
    token = 'new';
    return token;
  });
  const client = createApiClient({
    baseUrl: 'https://localhost:8443/api',
    os,
    getAccessToken: async () => token,
    forceRefresh,
    fetchFn: fetchFn as unknown as typeof fetch,
  });
  return { client, fetchFn, forceRefresh };
}

const headers = (init: RequestInit) => init.headers as Record<string, string>;

describe('createApiClient', () => {
  it.each([
    ['android', 'android'],
    ['ios', 'ios'],
    ['web', 'unknown'],
  ])('Platform.OS=%s → X-Client-Platform: %s, con Bearer', async (os, expected) => {
    const { client, fetchFn } = setup(os, () => json(200, { ok: true }));
    await expect(client.request('/auth/me')).resolves.toEqual({ ok: true });
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://localhost:8443/api/auth/me');
    expect(headers(init!)['X-Client-Platform']).toBe(expected);
    expect(headers(init!).Authorization).toBe('Bearer old');
  });

  it('auth:false no envía token', async () => {
    const { client, fetchFn } = setup('android', () => json(401, { message: 'Unauthorized' }));
    await expect(client.request('/auth/me', { auth: false })).rejects.toMatchObject({
      status: 401,
    });
    expect(headers(fetchFn.mock.calls[0][1]!).Authorization).toBeUndefined();
  });

  it('ante 401 renueva una vez y reintenta con el token nuevo', async () => {
    const { client, forceRefresh, fetchFn } = setup('android', (init) =>
      headers(init).Authorization === 'Bearer new' ? json(200, { me: 1 }) : json(401),
    );
    await expect(client.request('/auth/me')).resolves.toEqual({ me: 1 });
    expect(forceRefresh).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('propaga ApiError con el estado y el mensaje del servidor', async () => {
    const { client } = setup('android', () => json(422, { message: 'Producto inexistente' }));
    const err = await client.request('/orders', { body: { items: [] } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, message: 'Producto inexistente' });
  });
});
