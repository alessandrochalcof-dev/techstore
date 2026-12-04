export type OrderStatus = 'PENDING' | 'CONFIRMED' | 'CANCELLED';

export interface OrderItem {
  productId: string;
  productName: string;
  quantity: number;
  unitPriceCents: number;
}

export interface Order {
  id: string;
  status: OrderStatus;
  totalCents: number;
  cancelReason: string | null;
  shippingAddress: { fullName: string; line1: string; city: string; phone: string } | null;
  items: OrderItem[];
  createdAt: string;
  updatedAt: string;
}

/** Evento order-status del stream SSE de Notification. */
export interface OrderStatusNotification {
  eventId: string;
  orderId: string;
  status: OrderStatus;
  reason?: string;
  occurredAt: string;
}

const rank: Record<OrderStatus, number> = { PENDING: 0, CONFIRMED: 1, CANCELLED: 1 };

/**
 * Aplica una notificación al pedido. Los estados finales no retroceden: si el SSE entrega
 * PENDING después de CONFIRMED (orden no garantizado entre colas), se ignora.
 */
export function applyStatus(order: Order, n: OrderStatusNotification): Order {
  if (order.id !== n.orderId || rank[n.status] < rank[order.status]) return order;
  if (order.status === n.status && (n.status !== 'CANCELLED' || order.cancelReason)) return order;
  return {
    ...order,
    status: n.status,
    cancelReason: n.status === 'CANCELLED' ? (n.reason ?? order.cancelReason) : order.cancelReason,
    updatedAt: n.occurredAt,
  };
}

/** Sustituye los ids de producto del motivo de cancelación por sus nombres. */
export function humanizeReason(reason: string, items: OrderItem[]): string {
  return items.reduce((text, i) => text.split(i.productId).join(i.productName), reason);
}

export const statusLabel: Record<OrderStatus, string> = {
  PENDING: 'Pendiente',
  CONFIRMED: 'Confirmado',
  CANCELLED: 'Cancelado',
};
