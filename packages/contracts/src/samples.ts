import { RoutingKeys, type RoutingKey } from './events/index.js';

/**
 * Ejemplos canónicos v1 de cada evento (contrato publicado). Se exportan a fixtures/ junto
 * a los JSON Schema para que los consumers de cualquier lenguaje se prueben contra ellos.
 */
const envelope = (type: RoutingKey, n: number) => ({
  eventId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  type,
  version: 1 as const,
  occurredAt: '2026-01-15T10:00:00.000Z',
  correlationId: 'contract-test-corr',
});
const orderId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const productId = '33333333-3333-4333-8333-333333333333';
const paymentId = '44444444-4444-4444-8444-444444444444';

export const SampleEvents = {
  [RoutingKeys.OrderCreated]: {
    ...envelope(RoutingKeys.OrderCreated, 1),
    payload: {
      orderId,
      userId,
      items: [{ productId, quantity: 2, unitPrice: 1999 }],
      total: 3998,
      paymentToken: 'tok_visa',
    },
  },
  [RoutingKeys.StockReserved]: {
    ...envelope(RoutingKeys.StockReserved, 2),
    payload: { orderId, userId, total: 3998 },
  },
  [RoutingKeys.StockFailed]: {
    ...envelope(RoutingKeys.StockFailed, 3),
    payload: { orderId, userId, reason: 'stock insuficiente' },
  },
  [RoutingKeys.PaymentApproved]: {
    ...envelope(RoutingKeys.PaymentApproved, 4),
    payload: { orderId, userId, paymentId, amount: 3998 },
  },
  [RoutingKeys.PaymentFailed]: {
    ...envelope(RoutingKeys.PaymentFailed, 5),
    payload: { orderId, userId, reason: 'tarjeta rechazada' },
  },
  [RoutingKeys.OrderConfirmed]: {
    ...envelope(RoutingKeys.OrderConfirmed, 6),
    payload: { orderId, userId },
  },
  [RoutingKeys.OrderCancelled]: {
    ...envelope(RoutingKeys.OrderCancelled, 7),
    payload: { orderId, userId, reason: 'stock insuficiente' },
  },
} as const;

/** Variantes que rompen el contrato: todo consumer debe rechazarlas (error permanente → DLQ). */
export function invalidSamples(key: RoutingKey): Array<{ name: string; event: unknown }> {
  const valid = SampleEvents[key];
  const payloadWithoutOrder: Record<string, unknown> = { ...valid.payload };
  delete payloadWithoutOrder.orderId;
  return [
    { name: 'sin payload.orderId', event: { ...valid, payload: payloadWithoutOrder } },
    {
      name: 'orderId no es UUID',
      event: { ...valid, payload: { ...valid.payload, orderId: 'x' } },
    },
    { name: 'versión no soportada', event: { ...valid, version: 99 } },
    { name: 'eventId no es UUID', event: { ...valid, eventId: 'abc' } },
  ];
}
