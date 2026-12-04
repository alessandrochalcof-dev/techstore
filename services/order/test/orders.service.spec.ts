import {
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { OrderCreatedV1 } from '@techstore/contracts';
import { randomUUID } from 'node:crypto';
import { CatalogClient, CatalogUnavailableError } from '../src/clients/catalog.client';
import { InventoryClient } from '../src/clients/inventory.client';
import { EventEnvelope } from '@techstore/nest-common';
import { Order, OrderStatus } from '../src/orders/order.entity';
import { OrdersRepository } from '../src/orders/orders.repository';
import { OrdersService, mergeItems } from '../src/orders/orders.service';

const laptop = { id: randomUUID(), name: 'Laptop', priceCents: 100000 };
const mouse = { id: randomUUID(), name: 'Mouse', priceCents: 2500 };
const user = randomUUID();

function setup(opts: { available?: boolean; inventoryDown?: boolean; catalogDown?: boolean } = {}) {
  const products = new Map<string, typeof laptop>([laptop, mouse].map((p) => [p.id, p]));
  const catalog = {
    getProduct: jest.fn(async (id: string) => {
      if (opts.catalogDown) throw new CatalogUnavailableError('caído');
      return products.get(id) ?? null;
    }),
  };
  const inventory = {
    checkStock: jest.fn(async (items: { productId: string; quantity: number }[]) => {
      if (opts.inventoryDown) throw new Error('UNAVAILABLE');
      const available = opts.available ?? true;
      return {
        available,
        items: items.map((i) => ({ ...i, requested: i.quantity, available: available ? 99 : 0 })),
      };
    }),
  };
  const repo = {
    createWithEvent: jest.fn(async (...args: [Order, EventEnvelope]) =>
      Object.assign(args[0], { createdAt: new Date(), updatedAt: new Date() }),
    ),
    findOneForUser: jest.fn(async () => null),
    transitionOnce: jest.fn(),
  };
  const service = new OrdersService(
    repo as unknown as OrdersRepository,
    catalog as unknown as CatalogClient,
    inventory as unknown as InventoryClient,
  );
  return { service, repo, catalog, inventory };
}

describe('OrdersService.create', () => {
  it('crea el pedido PENDING con precios del catálogo y order.created válido en el outbox', async () => {
    const { service, repo } = setup();
    const res = await service.create(
      user,
      {
        items: [
          { productId: laptop.id, quantity: 1 },
          { productId: mouse.id, quantity: 2 },
        ],
        shippingAddress: { fullName: ' Ana ', line1: 'Av. 1', city: 'Lima', phone: '987654321' },
      },
      'corr-1',
      'token-usuario',
    );
    expect(res.status).toBe(OrderStatus.Pending);
    expect(res.totalCents).toBe(100000 + 2 * 2500);
    expect(res.items.map((i) => i.productName)).toEqual(['Laptop', 'Mouse']);
    expect(res.shippingAddress).toEqual({
      fullName: 'Ana',
      line1: 'Av. 1',
      city: 'Lima',
      phone: '987654321',
    });

    const [order, event] = repo.createWithEvent.mock.calls[0];
    expect(order.userId).toBe(user);
    expect(() => OrderCreatedV1.parse(event)).not.toThrow();
    expect(event).toMatchObject({
      type: 'order.created',
      version: 1,
      correlationId: 'corr-1',
      payload: { orderId: order.id, userId: user, total: 105000 },
    });
  });

  it('agrupa productos repetidos antes de consultar stock', async () => {
    const { service, inventory } = setup();
    await service.create(
      user,
      {
        items: [
          { productId: mouse.id, quantity: 1 },
          { productId: mouse.id, quantity: 2 },
        ],
      },
      'c',
      'token-usuario',
    );
    expect(inventory.checkStock).toHaveBeenCalledWith(
      [{ productId: mouse.id, quantity: 3 }],
      'c',
      'token-usuario',
    );
    expect(mergeItems([{ productId: 'a', quantity: 1 }])).toEqual([
      { productId: 'a', quantity: 1 },
    ]);
  });

  it('con stock insuficiente según CheckStock crea el pedido PENDING: decide la reserva', async () => {
    const { service, repo } = setup({ available: false });
    const res = await service.create(
      user,
      { items: [{ productId: laptop.id, quantity: 3 }] },
      'c',
      'token-usuario',
    );
    expect(res.status).toBe(OrderStatus.Pending);
    expect(repo.createWithEvent).toHaveBeenCalledTimes(1);
  });

  it('responde 422 si un producto no existe en el catálogo', async () => {
    const { service, inventory } = setup();
    await expect(
      service.create(
        user,
        { items: [{ productId: randomUUID(), quantity: 1 }] },
        'c',
        'token-usuario',
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(inventory.checkStock).not.toHaveBeenCalled();
  });

  it('responde 503 si inventory o catalog no están disponibles', async () => {
    const body = { items: [{ productId: laptop.id, quantity: 1 }] };
    await expect(
      setup({ inventoryDown: true }).service.create(user, body, 'c', 'token-usuario'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(
      setup({ catalogDown: true }).service.create(user, body, 'c', 'token-usuario'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('get devuelve 404 si el pedido no es del usuario', async () => {
    const { service } = setup();
    await expect(service.get(randomUUID(), user)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('OrdersService: transiciones de la saga', () => {
  type Change = { status: OrderStatus; reason?: string; event: EventEnvelope } | null;
  const pending = Object.assign(new Order(), {
    id: randomUUID(),
    userId: user,
    status: OrderStatus.Pending,
  });

  function capture(order: Order) {
    const ctx = setup();
    let change: Change = null;
    ctx.repo.transitionOnce.mockImplementation(
      async (_e: string, _k: string, _id: string, fn: (o: Order) => Change) => {
        change = fn(order);
        return true;
      },
    );
    return { ...ctx, change: () => change };
  }

  it('payment.approved confirma un pedido PENDING y emite order.confirmed', async () => {
    const { service, change } = capture(pending);
    await service.confirm(randomUUID(), pending.id, 'c1');
    expect(change()).toMatchObject({
      status: OrderStatus.Confirmed,
      event: { type: 'order.confirmed', correlationId: 'c1', payload: { orderId: pending.id } },
    });
  });

  it('payment.failed cancela con motivo y emite order.cancelled', async () => {
    const { service, change } = capture(pending);
    await service.cancel(randomUUID(), 'payment.failed', pending.id, 'Pago rechazado: x', 'c2');
    expect(change()).toMatchObject({
      status: OrderStatus.Cancelled,
      reason: 'Pago rechazado: x',
      event: { type: 'order.cancelled', payload: { reason: 'Pago rechazado: x' } },
    });
  });

  it('no cambia pedidos que ya no están PENDING', async () => {
    const confirmed = Object.assign(new Order(), { ...pending, status: OrderStatus.Confirmed });
    const { service, change } = capture(confirmed);
    await service.cancel(randomUUID(), 'payment.failed', confirmed.id, 'tarde', 'c3');
    expect(change()).toBeNull();
  });
});
