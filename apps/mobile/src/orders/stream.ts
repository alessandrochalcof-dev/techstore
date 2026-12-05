import type { OrderStatusNotification } from './orders';

export type StreamState = 'connecting' | 'live' | 'offline';

type StreamEvent =
  | { type: 'connected' | 'order-status' | 'heartbeat'; data: string | null }
  | { type: 'open' | 'close' }
  | { type: 'error'; xhrStatus?: number; message?: string }
  | { type: 'exception' | 'timeout'; message?: string };

/** Lo que se usa de react-native-sse (inyectable en las pruebas). */
export interface EventSourceLike {
  addEventListener(type: string, listener: (e: StreamEvent) => void): void;
  removeAllEventListeners(): void;
  close(): void;
}

export type EventSourceFactory = (
  url: string,
  options: { headers: Record<string, string>; pollingInterval: number },
) => EventSourceLike;

export interface OrderStreamDeps {
  url: string;
  platform: string;
  getAccessToken: () => Promise<string | null>;
  /** Renueva tras un 401 del stream; null si la sesión ya no es válida. */
  forceRefresh: () => Promise<string | null>;
  createEventSource: EventSourceFactory;
  onStatus: (n: OrderStatusNotification) => void;
  /** El servidor confirmó la conexión: momento de resincronizar lo perdido. */
  onConnected: () => void;
  onState: (s: StreamState) => void;
  maxDelayMs?: number;
}

/**
 * Stream SSE de Notification (vía WAF y Kong) con `Authorization: Bearer`: el token nunca va en
 * la URL. Sin reconexión automática de la librería: aquí se controla el backoff y, ante 401/403,
 * se renueva el token antes de reconectar. `stop()` corta el stream (app en segundo plano).
 */
export function createOrderStream(deps: OrderStreamDeps) {
  const maxDelay = deps.maxDelayMs ?? 30_000;
  let es: EventSourceLike | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  let attempts = 0;
  let running = false;

  const teardown = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (es) {
      es.removeAllEventListeners();
      es.close();
    }
    es = null;
  };

  const retry = async (gen: number, authFailed: boolean) => {
    if (gen !== generation) return;
    teardown();
    deps.onState('offline');
    if (authFailed) {
      const token = await deps.forceRefresh().catch(() => null);
      if (gen !== generation) return;
      if (!token) {
        running = false;
        return;
      }
    }
    const delay = Math.min(maxDelay, 1000 * 2 ** attempts++);
    timer = setTimeout(() => void connect(gen), delay);
  };

  const connect = async (gen: number) => {
    if (gen !== generation) return;
    deps.onState('connecting');
    const token = await deps.getAccessToken().catch(() => null);
    if (gen !== generation) return;
    if (!token) {
      void retry(gen, true);
      return;
    }
    const source = deps.createEventSource(deps.url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
        'X-Client-Platform': deps.platform,
      },
      pollingInterval: 0,
    });
    es = source;
    source.addEventListener('connected', () => {
      if (gen !== generation) return;
      attempts = 0;
      deps.onState('live');
      deps.onConnected();
    });
    source.addEventListener('order-status', (e) => {
      if (gen !== generation || !('data' in e) || !e.data) return;
      try {
        deps.onStatus(JSON.parse(e.data) as OrderStatusNotification);
      } catch {
        // Evento mal formado: se ignora (el resync al reconectar corrige el estado).
      }
    });
    source.addEventListener('error', (e) => {
      const status = 'xhrStatus' in e ? e.xhrStatus : undefined;
      void retry(gen, status === 401 || status === 403);
    });
    source.addEventListener('close', () => void retry(gen, false));
  };

  return {
    start() {
      if (running) return;
      running = true;
      attempts = 0;
      void connect(++generation);
    },
    stop() {
      running = false;
      generation++;
      teardown();
      deps.onState('offline');
    },
    get running() {
      return running;
    },
  };
}
