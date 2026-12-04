import {
  OrderCancelledV1,
  OrderConfirmedV1,
  OrderCreatedV1,
  RoutingKeys,
} from '@techstore/contracts';
import { EventEnvelope, createEnvelope } from '@techstore/nest-common';
import { Order } from './order.entity';

/** Construye order.created v1 y lo valida contra el esquema de packages/contracts. */
export function orderCreatedEvent(
  order: Order,
  paymentToken: string,
  correlationId: string,
): EventEnvelope {
  return OrderCreatedV1.parse(
    createEnvelope(RoutingKeys.OrderCreated, correlationId, {
      orderId: order.id,
      userId: order.userId,
      items: order.items.map((i) => ({
        productId: i.productId,
        quantity: i.quantity,
        unitPrice: i.unitPriceCents,
      })),
      total: order.totalCents,
      paymentToken,
    }),
  );
}

export function orderConfirmedEvent(
  orderId: string,
  userId: string,
  correlationId: string,
): EventEnvelope {
  return OrderConfirmedV1.parse(
    createEnvelope(RoutingKeys.OrderConfirmed, correlationId, { orderId, userId }),
  );
}

export function orderCancelledEvent(
  orderId: string,
  userId: string,
  reason: string,
  correlationId: string,
): EventEnvelope {
  return OrderCancelledV1.parse(
    createEnvelope(RoutingKeys.OrderCancelled, correlationId, { orderId, userId, reason }),
  );
}
