// Prueba de contrato: Notification traduce los eventos publicados en packages/contracts.
import { RoutingKeys, contractFixtures, type RoutingKey } from '@techstore/contracts';
import { PermanentError } from '@techstore/nest-common';
import { toNotification } from '../src/notifications/order-notification';

const body = (e: unknown) => Buffer.from(JSON.stringify(e));
const expected: Array<[RoutingKey, string]> = [
  [RoutingKeys.OrderCreated, 'PENDING'],
  [RoutingKeys.OrderConfirmed, 'CONFIRMED'],
  [RoutingKeys.OrderCancelled, 'CANCELLED'],
];

describe('contrato de eventos (consumer Notification)', () => {
  it.each(expected)('%s: acepta el ejemplo publicado → %s', (key, status) => {
    const n = toNotification(key, body(contractFixtures.valid(key)));
    expect(n.status).toBe(status);
    expect(n.correlationId).toBe('contract-test-corr');
  });

  it.each(expected)('%s: rechaza como permanente lo que rompe el contrato', (key) => {
    for (const { event } of contractFixtures.invalid(key))
      expect(() => toNotification(key, body(event))).toThrow(PermanentError);
  });
});
