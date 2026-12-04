import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RoutingKeys, parseEvent } from '../src/index.js';

const base = () => ({
  eventId: randomUUID(),
  version: 1,
  occurredAt: new Date().toISOString(),
  correlationId: 'corr-1',
});

describe('contratos de eventos', () => {
  it('valida order.created v1', () => {
    const evt = {
      ...base(),
      type: RoutingKeys.OrderCreated,
      payload: {
        orderId: randomUUID(),
        userId: randomUUID(),
        items: [{ productId: randomUUID(), quantity: 2, unitPrice: 1999 }],
        total: 3998,
      },
    };
    expect(parseEvent(RoutingKeys.OrderCreated, evt)).toEqual(evt);
  });

  it('rechaza un pedido sin ítems', () => {
    const evt = {
      ...base(),
      type: RoutingKeys.OrderCreated,
      payload: { orderId: randomUUID(), userId: randomUUID(), items: [], total: 0 },
    };
    expect(() => parseEvent(RoutingKeys.OrderCreated, evt)).toThrow();
  });

  it('rechaza versiones no soportadas y routing keys desconocidas', () => {
    const evt = {
      ...base(),
      version: 2,
      type: RoutingKeys.OrderConfirmed,
      payload: { orderId: randomUUID(), userId: randomUUID() },
    };
    expect(() => parseEvent(RoutingKeys.OrderConfirmed, evt)).toThrow(/Versión no soportada/);
    expect(() => parseEvent('foo.bar', evt)).toThrow(/desconocida/);
  });
});
