import { applyStatus, humanizeReason, type Order } from '../src/orders/orders';
import { nextPage, productsQuery } from '../src/catalog/api';

jest.mock('../src/api', () => ({ api: { request: jest.fn() } }));

const order: Order = {
  id: 'o1',
  status: 'PENDING',
  totalCents: 100,
  cancelReason: null,
  shippingAddress: null,
  items: [{ productId: 'p1', productName: 'PS5', quantity: 2, unitPriceCents: 50 }],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};
const n = (status: Order['status'], reason?: string) => ({
  eventId: 'e',
  orderId: 'o1',
  status,
  reason,
  occurredAt: '2026-01-01T00:00:01Z',
});

describe('estado del pedido', () => {
  it('PENDING → CONFIRMED y no retrocede', () => {
    const confirmed = applyStatus(order, n('CONFIRMED'));
    expect(confirmed.status).toBe('CONFIRMED');
    expect(applyStatus(confirmed, n('PENDING'))).toBe(confirmed);
  });

  it('CANCELLED guarda el motivo con el nombre del producto', () => {
    const cancelled = applyStatus(order, n('CANCELLED', 'Stock insuficiente para p1'));
    expect(humanizeReason(cancelled.cancelReason!, cancelled.items)).toBe(
      'Stock insuficiente para PS5',
    );
  });
});

describe('catálogo', () => {
  it('query string con filtros codificados y paginación infinita', () => {
    expect(productsQuery({ q: ' sony ps5 ', category: 'gaming' }, 2)).toBe(
      'page=2&pageSize=12&q=sony%20ps5&category=gaming',
    );
    expect(productsQuery({ q: '', category: '' }, 1)).toBe('page=1&pageSize=12');
    expect(nextPage({ items: [], page: 1, pageSize: 12, total: 30, totalPages: 3 })).toBe(2);
    expect(
      nextPage({ items: [], page: 3, pageSize: 12, total: 30, totalPages: 3 }),
    ).toBeUndefined();
  });
});
