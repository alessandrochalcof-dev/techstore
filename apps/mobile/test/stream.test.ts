import { createOrderStream, type EventSourceLike } from '../src/orders/stream';

type Listener = (e: never) => void;

class FakeSource implements EventSourceLike {
  listeners: Record<string, Listener> = {};
  closed = false;
  constructor(
    readonly url: string,
    readonly options: { headers: Record<string, string>; pollingInterval: number },
  ) {}
  addEventListener(type: string, l: Listener) {
    this.listeners[type] = l;
  }
  removeAllEventListeners() {
    this.listeners = {};
  }
  close() {
    this.closed = true;
  }
  emit(type: string, e: object = {}) {
    this.listeners[type]?.({ type, ...e } as never);
  }
}

const flush = () => new Promise((r) => setImmediate(r));

function setup(refreshed: string | null = 'nuevo') {
  const sources: FakeSource[] = [];
  const states: string[] = [];
  const onStatus = jest.fn();
  const onConnected = jest.fn();
  let token = 'viejo';
  const forceRefresh = jest.fn(async () => {
    if (refreshed) token = refreshed;
    return refreshed;
  });
  const stream = createOrderStream({
    url: 'https://localhost:8443/api/notifications/stream',
    platform: 'android',
    getAccessToken: async () => token,
    forceRefresh,
    createEventSource: (url, options) => {
      const s = new FakeSource(url, options);
      sources.push(s);
      return s;
    },
    onStatus,
    onConnected,
    onState: (s) => states.push(s),
    maxDelayMs: 1,
  });
  return { stream, sources, states, onStatus, onConnected, forceRefresh };
}

describe('stream SSE de pedidos', () => {
  it('envía el Bearer en la cabecera (nunca en la URL) y aplica order-status', async () => {
    const { stream, sources, states, onStatus, onConnected } = setup();
    stream.start();
    await flush();
    const s = sources[0];
    expect(s.url).not.toContain('token');
    expect(s.options.headers).toMatchObject({
      Authorization: 'Bearer viejo',
      'X-Client-Platform': 'android',
    });
    expect(s.options.pollingInterval).toBe(0);
    s.emit('connected', { data: '{}' });
    s.emit('order-status', { data: JSON.stringify({ orderId: 'o1', status: 'CONFIRMED' }) });
    expect(states).toContain('live');
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenCalledWith({ orderId: 'o1', status: 'CONFIRMED' });
    stream.stop();
  });

  it('ante 401 renueva el token y reconecta con el nuevo', async () => {
    const { stream, sources, forceRefresh } = setup();
    stream.start();
    await flush();
    sources[0].emit('error', { xhrStatus: 401 });
    await new Promise((r) => setTimeout(r, 10));
    expect(forceRefresh).toHaveBeenCalledTimes(1);
    expect(sources[0].closed).toBe(true);
    expect(sources[1].options.headers.Authorization).toBe('Bearer nuevo');
    stream.stop();
  });

  it('si la sesión no se puede renovar deja de reconectar', async () => {
    const { stream, sources } = setup(null);
    stream.start();
    await flush();
    sources[0].emit('error', { xhrStatus: 401 });
    await new Promise((r) => setTimeout(r, 10));
    expect(sources).toHaveLength(1);
    expect(stream.running).toBe(false);
  });

  it('stop() (app en segundo plano) cierra y no reconecta; start() vuelve a conectar', async () => {
    const { stream, sources, states } = setup();
    stream.start();
    await flush();
    stream.stop();
    expect(sources[0].closed).toBe(true);
    expect(states.at(-1)).toBe('offline');
    sources[0].emit('close');
    await new Promise((r) => setTimeout(r, 10));
    expect(sources).toHaveLength(1);
    stream.start();
    await flush();
    expect(sources).toHaveLength(2);
    stream.stop();
  });
});
