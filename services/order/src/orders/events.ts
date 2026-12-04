import { randomUUID } from 'node:crypto';
import { OrderCancelledV1, OrderCreatedV1, RoutingKeys } from '@techstore/contracts';
import { EventEnvelope } from '../messaging/rabbitmq.service';
import { Order } from './order.entity';

function envelope(type: string, correlationId: string, payload: unknown): EventEnvelope {
  return {
    eventId: randomUUID(),
    type,
    version: 1,
    occurredAt: new Date().toISOString(),
    correlationId,
    payload,
  };
}

/** Construye order.created v1 y lo valida contra el esquema de packages/contracts. */
export function orderCreatedEvent(order: Order, correlationId: string): EventEnvelope {
  return OrderCreatedV1.parse(
    envelope(RoutingKeys.OrderCreated, correlationId, {
      orderId: order.id,
      userId: order.userId,
      items: order.items.map((i) => ({
        productId: i.productId,
        quantity: i.quantity,
        unitPrice: i.unitPriceCents,
      })),
      total: order.totalCents,
    }),
  );
}

export function orderCancelledEvent(
  orderId: string,
  userId: string,
  reason: string,
  correlationId: string,
): EventEnvelope {
  return OrderCancelledV1.parse(
    envelope(RoutingKeys.OrderCancelled, correlationId, { orderId, userId, reason }),
  );
}
