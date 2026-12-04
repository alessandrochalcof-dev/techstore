import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CatalogClient, CatalogUnavailableError } from '../clients/catalog.client';
import { InventoryClient, StockItem } from '../clients/inventory.client';
import { CreateOrderDto, OrderResponseDto } from './dto/order.dto';
import { orderCancelledEvent, orderCreatedEvent } from './events';
import { Order, OrderItem, OrderStatus } from './order.entity';
import { OrdersRepository } from './orders.repository';

/** Suma cantidades de productos repetidos, conservando el orden de aparición. */
export function mergeItems(items: StockItem[]): StockItem[] {
  const byId = new Map<string, number>();
  for (const it of items) byId.set(it.productId, (byId.get(it.productId) ?? 0) + it.quantity);
  return [...byId].map(([productId, quantity]) => ({ productId, quantity }));
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly repo: OrdersRepository,
    private readonly catalog: CatalogClient,
    private readonly inventory: InventoryClient,
  ) {}

  /**
   * Inicio de la saga "Comprar": precios desde catalog (REST), stock por gRPC, y pedido PENDING +
   * order.created en el outbox en una sola transacción.
   */
  async create(
    userId: string,
    dto: CreateOrderDto,
    correlationId: string,
  ): Promise<OrderResponseDto> {
    const items = mergeItems(dto.items);

    const products = await Promise.all(
      items.map((i) =>
        this.catalog.getProduct(i.productId, correlationId).catch((err: unknown) => {
          if (err instanceof CatalogUnavailableError) {
            throw new ServiceUnavailableException('Catálogo no disponible');
          }
          throw err;
        }),
      ),
    );
    const unknown = items.filter((_, idx) => products[idx] === null).map((i) => i.productId);
    if (unknown.length) {
      throw new UnprocessableEntityException({
        message: 'Productos inexistentes',
        productIds: unknown,
      });
    }

    let stock;
    try {
      stock = await this.inventory.checkStock(items, correlationId);
    } catch (err) {
      this.logger.error(`CheckStock falló: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Inventario no disponible');
    }
    if (!stock.available) {
      throw new ConflictException({
        message: 'Stock insuficiente',
        items: stock.items.filter((i) => i.available < i.requested),
      });
    }

    const order = Object.assign(new Order(), {
      id: randomUUID(),
      userId,
      status: OrderStatus.Pending,
      cancelReason: null,
      items: items.map((i, idx) =>
        Object.assign(new OrderItem(), {
          productId: i.productId,
          productName: products[idx]!.name,
          quantity: i.quantity,
          unitPriceCents: products[idx]!.priceCents,
        }),
      ),
    });
    order.totalCents = order.items.reduce((sum, i) => sum + i.quantity * i.unitPriceCents, 0);

    const saved = await this.repo.createWithEvent(order, orderCreatedEvent(order, correlationId));
    this.logger.log({ message: 'pedido creado', orderId: saved.id, correlationId });
    return OrderResponseDto.from(saved);
  }

  async list(userId: string): Promise<OrderResponseDto[]> {
    return (await this.repo.findByUser(userId)).map((o) => OrderResponseDto.from(o));
  }

  async get(id: string, userId: string): Promise<OrderResponseDto> {
    const order = await this.repo.findOneForUser(id, userId);
    if (!order) throw new NotFoundException('Pedido no encontrado');
    return OrderResponseDto.from(order);
  }

  /**
   * stock.failed: el pedido PENDING pasa a CANCELLED y se emite order.cancelled (vía outbox).
   * Idempotente por eventId. Devuelve false si el evento ya se había procesado.
   */
  async cancelForStockFailure(
    eventId: string,
    orderId: string,
    reason: string,
    correlationId: string,
  ): Promise<boolean> {
    return this.repo.processOnce(eventId, 'stock.failed', async (em) => {
      const order = await this.repo.lockOrder(em, orderId);
      if (!order) throw new OrderNotFoundError(orderId);
      if (order.status !== OrderStatus.Pending) {
        this.logger.warn({ message: 'stock.failed ignorado', orderId, status: order.status });
        return;
      }
      await this.repo.setStatus(em, orderId, OrderStatus.Cancelled, reason);
      await this.repo.addToOutbox(
        em,
        orderCancelledEvent(orderId, order.userId, reason, correlationId),
      );
      this.logger.log({ message: 'pedido cancelado por falta de stock', orderId, correlationId });
    });
  }
}

export class OrderNotFoundError extends Error {
  constructor(orderId: string) {
    super(`Pedido ${orderId} no encontrado`);
  }
}
