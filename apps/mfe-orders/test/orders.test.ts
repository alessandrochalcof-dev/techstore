import { describe, expect, it } from 'vitest';
import { applyStatus, humanizeReason, type Order } from '../src/orders';

const order: Order = {
  id: 'o1',
  status: 'PENDING',
  totalCents: 1000,
  cancelReason: null,
  shippingAddress: null,
  items: [
    { productId: 'p-uuid', productName: 'PlayStation 5 Slim', quantity: 2, unitPriceCents: 500 },
  ],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};
const n = (status: Order['status'], reason?: string) => ({
  eventId: 'e',
  orderId: 'o1',
  status,
  reason,
  occurredAt: '2026-01-01T00:00:05Z',
});

describe('applyStatus', () => {
  it('PENDING → CONFIRMED', () => {
    expect(applyStatus(order, n('CONFIRMED'))).toMatchObject({
      status: 'CONFIRMED',
      updatedAt: n('CONFIRMED').occurredAt,
    });
  });

  it('PENDING → CANCELLED guarda el motivo', () => {
    expect(applyStatus(order, n('CANCELLED', 'sin stock'))).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'sin stock',
    });
  });

  it('un PENDING tardío no hace retroceder un estado final', () => {
    const confirmed = applyStatus(order, n('CONFIRMED'));
    expect(applyStatus(confirmed, n('PENDING'))).toBe(confirmed);
  });

  it('ignora notificaciones de otros pedidos', () => {
    expect(applyStatus(order, { ...n('CONFIRMED'), orderId: 'otro' })).toBe(order);
  });
});

describe('humanizeReason', () => {
  it('cambia ids de producto por nombres', () => {
    expect(
      humanizeReason('stock insuficiente para p-uuid: pedidos 2, disponibles 1', order.items),
    ).toBe('stock insuficiente para PlayStation 5 Slim: pedidos 2, disponibles 1');
  });
});
