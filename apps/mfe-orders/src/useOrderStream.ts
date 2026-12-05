import { fetchEventSource } from '@microsoft/fetch-event-source';
import {
  BrowserEvents,
  CLIENT_PLATFORM_HEADER,
  on,
  renewSession,
  useSession,
} from '@techstore/session';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ordersKeys } from './api';
import { applyStatus, type Order, type OrderStatusNotification } from './orders';

const API_URL: string = __API_URL__;

export type StreamState = 'connecting' | 'live' | 'offline';

/** 401/403 del stream: hay que renovar el token antes de reconectar. */
class StreamAuthError extends Error {}

/**
 * Conecta al SSE de Notification (vía Kong) con `Authorization: Bearer` (fetch-event-source:
 * EventSource no admite cabeceras y el token nunca va en la URL) y aplica cada order-status a
 * la caché de TanStack Query, así la lista y el detalle cambian sin recargar. Si el stream se
 * corta reconecta con backoff; si el token caducó, lo renueva en silencio antes.
 */
export function useOrderStream(): StreamState {
  const queryClient = useQueryClient();
  const token = useSession((s) => s.accessToken);
  const [state, setState] = useState<StreamState>('connecting');

  useEffect(
    () =>
      on(BrowserEvents.OrderCreated, () =>
        queryClient.invalidateQueries({ queryKey: ordersKeys.all }),
      ),
    [queryClient],
  );

  // El stream depende de si hay sesión, no de cada renovación del token: reconectar en cada
  // renovación cortaría el stream sin necesidad (el token se lee al (re)conectar).
  const authenticated = token !== null;

  useEffect(() => {
    if (!authenticated) return;
    const controller = new AbortController();
    let attempts = 0;

    const onStatus = (n: OrderStatusNotification) => {
      queryClient.setQueryData<Order>(ordersKeys.detail(n.orderId), (o) => o && applyStatus(o, n));
      const list = queryClient.getQueryData<Order[]>(ordersKeys.all);
      if (list?.some((o) => o.id === n.orderId)) {
        queryClient.setQueryData<Order[]>(
          ordersKeys.all,
          list.map((o) => applyStatus(o, n)),
        );
      } else {
        void queryClient.invalidateQueries({ queryKey: ordersKeys.all, exact: true });
      }
    };

    const run = async () => {
      while (!controller.signal.aborted) {
        setState('connecting');
        const current = useSession.getState().accessToken;
        if (!current) return;
        try {
          await fetchEventSource(`${API_URL}/notifications/stream`, {
            signal: controller.signal,
            headers: {
              ...CLIENT_PLATFORM_HEADER,
              Authorization: `Bearer ${current}`,
              Accept: 'text/event-stream',
            },
            // Sigue conectado con la pestaña en segundo plano (no se pierden cambios de estado).
            openWhenHidden: true,
            async onopen(res) {
              if (res.status === 401 || res.status === 403) throw new StreamAuthError();
              if (!res.ok) throw new Error(`SSE ${res.status}`);
            },
            onmessage(msg) {
              if (msg.event === 'connected') {
                attempts = 0;
                setState('live');
                // Resincroniza lo que pudo cambiar mientras no había conexión.
                void queryClient.invalidateQueries({ queryKey: ordersKeys.all });
              } else if (msg.event === 'order-status') {
                onStatus(JSON.parse(msg.data) as OrderStatusNotification);
              }
            },
            onclose() {
              throw new Error('stream cerrado por el servidor');
            },
            // Sin reintentos internos: el bucle controla el backoff y la renovación del token.
            onerror(err) {
              throw err;
            },
          });
        } catch (err) {
          if (controller.signal.aborted) return;
          setState('offline');
          if (err instanceof StreamAuthError && !(await renewSession())) return;
          const delay = Math.min(30_000, 1000 * 2 ** attempts++);
          await new Promise((r) => setTimeout(r, delay));
        }
      }
    };

    void run();
    return () => controller.abort();
  }, [authenticated, queryClient]);

  return state;
}
