import {
  RoutingKeys,
  parseEvent,
  type OrderCancelled,
  type OrderConfirmed,
  type OrderCreated,
} from '@techstore/contracts';
import { PermanentError } from '@techstore/nest-common';

export const ORDER_EVENT_KEYS = [
  RoutingKeys.OrderCreated,
  RoutingKeys.OrderConfirmed,
  RoutingKeys.OrderCancelled,
] as const;

/** Lo que recibe el cliente por SSE ante cada cambio de estado de un pedido. */
export interface OrderNotification {
  eventId: string;
  userId: string;
  orderId: string;
  status: 'PENDING' | 'CONFIRMED' | 'CANCELLED';
  reason?: string;
  total?: number;
  occurredAt: string;
  correlationId: string;
}

/** Valida el evento con packages/contracts y lo traduce a una notificación de estado. */
export function toNotification(routingKey: string, body: Buffer): OrderNotification {
  let event: OrderCreated | OrderConfirmed | OrderCancelled;
  try {
    event = parseEvent(routingKey, JSON.parse(body.toString())) as typeof event;
  } catch (err) {
    throw new PermanentError(`${routingKey} inválido: ${(err as Error).message}`);
  }
  const base = {
    eventId: event.eventId,
    userId: event.payload.userId,
    orderId: event.payload.orderId,
    occurredAt: event.occurredAt,
    correlationId: event.correlationId,
  };
  switch (event.type) {
    case RoutingKeys.OrderCreated:
      return { ...base, status: 'PENDING', total: event.payload.total };
    case RoutingKeys.OrderConfirmed:
      return { ...base, status: 'CONFIRMED' };
    default:
      return { ...base, status: 'CANCELLED', reason: event.payload.reason };
  }
}

/** Asunto y cuerpo del correo simulado. */
export function emailFor(n: OrderNotification): { subject: string; body: string } {
  const ref = n.orderId.slice(0, 8);
  switch (n.status) {
    case 'PENDING':
      return {
        subject: `Recibimos tu pedido ${ref}`,
        body: `Estamos procesando tu pedido por ${((n.total ?? 0) / 100).toFixed(2)} USD.`,
      };
    case 'CONFIRMED':
      return {
        subject: `Pedido ${ref} confirmado`,
        body: 'Tu pago fue aprobado. ¡Gracias por tu compra!',
      };
    case 'CANCELLED':
      return { subject: `Pedido ${ref} cancelado`, body: `Motivo: ${n.reason}` };
  }
}
