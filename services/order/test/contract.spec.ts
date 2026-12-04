// Prueba de contrato: Order consume los eventos publicados en packages/contracts/fixtures y
// produce eventos que cumplen los esquemas de packages/contracts.
import { EventSchemas, RoutingKeys, contractFixtures, type RoutingKey } from '@techstore/contracts';
import { PermanentError } from '@techstore/nest-common';
import type { ConsumeMessage } from 'amqplib';
import { randomUUID } from 'node:crypto';
import { orderCancelledEvent, orderConfirmedEvent, orderCreatedEvent } from '../src/orders/events';
import { Order, OrderStatus } from '../src/orders/order.entity';
import { decode } from '../src/orders/saga.consumer';

const msg = (body: unknown) => ({ content: Buffer.from(JSON.stringify(body)) }) as ConsumeMessage;
const consumed: RoutingKey[] = [
  RoutingKeys.StockFailed,
  RoutingKeys.PaymentApproved,
  RoutingKeys.PaymentFailed,
];

describe('contrato de eventos (consumer Order)', () => {
  it.each(consumed)('%s: acepta el ejemplo publicado', (key) => {
    const event = contractFixtures.valid(key);
    expect(decode(key, msg(event))).toEqual(event);
  });

  it.each(consumed)('%s: rechaza como permanente lo que rompe el contrato', (key) => {
    for (const { event } of contractFixtures.invalid(key))
      expect(() => decode(key, msg(event))).toThrow(PermanentError);
  });
});

describe('contrato de eventos (producer Order)', () => {
  const order = Object.assign(new Order(), {
    id: randomUUID(),
    userId: randomUUID(),
    status: OrderStatus.Pending,
    totalCents: 3998,
    items: [{ productId: randomUUID(), quantity: 2, unitPriceCents: 1999 }],
  });

  it('order.created, order.confirmed y order.cancelled cumplen su esquema v1', () => {
    const produced = [
      orderCreatedEvent(order, 'tok_visa', 'corr'),
      orderConfirmedEvent(order.id, order.userId, 'corr'),
      orderCancelledEvent(order.id, order.userId, 'sin stock', 'corr'),
    ];
    for (const e of produced) {
      const schema = EventSchemas[e.type as RoutingKey][1];
      expect(schema.safeParse(JSON.parse(JSON.stringify(e))).success).toBe(true);
    }
  });
});
