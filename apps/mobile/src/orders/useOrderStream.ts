import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import EventSource from 'react-native-sse';
import { create } from 'zustand';
import { api } from '../api';
import { forceRefresh, getValidAccessToken, useSession } from '../auth/session';
import { env } from '../config/env';
import { ordersKeys } from './api';
import { applyStatus, type Order, type OrderStatusNotification } from './orders';
import { createOrderStream, type EventSourceLike, type StreamState } from './stream';

/** Estado del stream para los indicadores "En vivo" de las pantallas de pedidos. */
export const useStreamState = create<{ state: StreamState }>(() => ({ state: 'offline' }));
const setState = (state: StreamState) => useStreamState.setState({ state });

/**
 * Estado de pedidos en vivo (se monta una vez en el layout de pestañas). En primer plano mantiene el SSE abierto y aplica cada order-status a
 * la caché de TanStack Query; al ir a segundo plano lo cierra y al volver reconecta y vuelve a
 * pedir los pedidos (pudieron cambiar mientras tanto).
 */
export function useOrderStream(): void {
  const queryClient = useQueryClient();
  const signedIn = useSession((s) => s.status === 'signedIn');

  useEffect(() => {
    if (!signedIn) return;
    const resync = () => void queryClient.invalidateQueries({ queryKey: ordersKeys.all });
    const stream = createOrderStream({
      url: `${env.apiUrl}/notifications/stream`,
      platform: api.platform,
      getAccessToken: getValidAccessToken,
      forceRefresh,
      createEventSource: (url, options) =>
        new EventSource<'connected' | 'order-status' | 'heartbeat'>(
          url,
          options,
        ) as unknown as EventSourceLike,
      onState: setState,
      onConnected: resync,
      onStatus: (n: OrderStatusNotification) => {
        queryClient.setQueryData<Order>(
          ordersKeys.detail(n.orderId),
          (o) => o && applyStatus(o, n),
        );
        const list = queryClient.getQueryData<Order[]>(ordersKeys.all);
        if (list?.some((o) => o.id === n.orderId)) {
          queryClient.setQueryData<Order[]>(
            ordersKeys.all,
            list.map((o) => applyStatus(o, n)),
          );
        } else {
          resync();
        }
      },
    });

    if (AppState.currentState === 'active') stream.start();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        stream.start();
        resync();
      } else {
        stream.stop();
      }
    });
    return () => {
      sub.remove();
      stream.stop();
    };
  }, [signedIn, queryClient]);
}
