import { PermanentError } from '@techstore/nest-common';
import { randomUUID } from 'node:crypto';
import { emailFor, toNotification } from '../src/notifications/order-notification';

const evt = (type: string, payload: Record<string, unknown>) =>
  Buffer.from(
    JSON.stringify({
      eventId: randomUUID(),
      type,
      version: 1,
      occurredAt: new Date().toISOString(),
      correlationId: 'c1',
      payload,
    }),
  );

describe('toNotification / emailFor', () => {
  const orderId = randomUUID();
  const userId = randomUUID();

  it('traduce cada evento de pedido a su estado', () => {
    const created = toNotification(
      'order.created',
      evt('order.created', {
        orderId,
        userId,
        total: 12345,
        items: [{ productId: randomUUID(), quantity: 1, unitPrice: 12345 }],
      }),
    );
    expect(created).toMatchObject({ orderId, userId, status: 'PENDING', total: 12345 });
    expect(emailFor(created).body).toContain('123.45 USD');

    const confirmed = toNotification(
      'order.confirmed',
      evt('order.confirmed', { orderId, userId }),
    );
    expect(confirmed.status).toBe('CONFIRMED');
    expect(emailFor(confirmed).subject).toContain('confirmado');

    const cancelled = toNotification(
      'order.cancelled',
      evt('order.cancelled', { orderId, userId, reason: 'Pago rechazado' }),
    );
    expect(cancelled).toMatchObject({ status: 'CANCELLED', reason: 'Pago rechazado' });
    expect(emailFor(cancelled).body).toContain('Pago rechazado');
  });

  it('un evento inválido es un error permanente (va a la DLQ)', () => {
    expect(() => toNotification('order.confirmed', Buffer.from('{}'))).toThrow(PermanentError);
  });
});
