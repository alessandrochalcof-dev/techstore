import { BrowserEvents, apiRequest, on, useSession } from '@techstore/session';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ordersKeys } from './api';
import { applyStatus, type Order, type OrderStatusNotification } from './orders';

const API_URL: string = __API_URL__;

export type StreamState = 'connecting' | 'live' | 'offline';

/**
 * Conecta al SSE de Notification (vía Kong) y aplica cada order-status a la caché de
 * TanStack Query: la lista y el detalle cambian sin recargar. Si el stream se cierra (p. ej.
 * token caducado → 401) fuerza un refresh de sesión y reconecta con backoff.
 */
export function useOrderStream(): StreamState {
  const queryClient = useQueryClient();
  const token = useSession((s) => s.tokens?.accessToken);
  const [state, setState] = useState<StreamState>('connecting');

  useEffect(
    () =>
      on(BrowserEvents.OrderCreated, () =>
        queryClient.invalidateQueries({ queryKey: ordersKeys.all }),
      ),
    [queryClient],
  );

  useEffect(() => {
    if (!token) return;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    let disposed = false;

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

    const connect = () => {
      setState('connecting');
      source = new EventSource(
        `${API_URL}/notifications/stream?access_token=${encodeURIComponent(token)}`,
      );
      source.addEventListener('connected', () => {
        attempts = 0;
        setState('live');
        // Resincroniza lo que pudo cambiar mientras no había conexión.
        void queryClient.invalidateQueries({ queryKey: ordersKeys.all });
      });
      source.addEventListener('order-status', (e) =>
        onStatus(JSON.parse((e as MessageEvent<string>).data) as OrderStatusNotification),
      );
      source.onerror = () => {
        if (source?.readyState !== EventSource.CLOSED) {
          setState('connecting');
          return;
        }
        setState('offline');
        source.close();
        const delay = Math.min(30_000, 1000 * 2 ** attempts++);
        // Una petición autenticada renueva el token si caducó; el cambio de token reinicia el efecto.
        void apiRequest('/auth/me')
          .catch(() => undefined)
          .finally(() => {
            if (!disposed) retry = setTimeout(connect, delay);
          });
      };
    };

    connect();
    return () => {
      disposed = true;
      clearTimeout(retry);
      source?.close();
    };
  }, [token, queryClient]);

  return state;
}
