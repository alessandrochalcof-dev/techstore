import { api } from '../api';
import type { Order } from './orders';

export const ordersKeys = {
  all: ['orders'] as const,
  detail: (id: string) => ['orders', id] as const,
};

export const ordersApi = {
  list: () => api.request<Order[]>('/orders'),
  get: (id: string) => api.request<Order>(`/orders/${encodeURIComponent(id)}`),
  create: (body: unknown) => api.request<Order>('/orders', { body }),
};
