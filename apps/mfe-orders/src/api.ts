import { apiRequest } from '@techstore/session';
import type { Order } from './orders';

export const ordersKeys = {
  all: ['orders'] as const,
  detail: (id: string) => ['orders', id] as const,
};

export const ordersApi = {
  list: () => apiRequest<Order[]>('/orders'),
  get: (id: string) => apiRequest<Order>(`/orders/${encodeURIComponent(id)}`),
};
