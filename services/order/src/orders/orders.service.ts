import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PaymentTestTokens } from '@techstore/contracts';
import { randomUUID } from 'node:crypto';
import { CatalogClient, CatalogUnavailableError } from '../clients/catalog.client';
import { InventoryClient, StockItem } from '../clients/inventory.client';
import { CreateOrderDto, OrderResponseDto } from './dto/order.dto';
import { orderCancelledEvent, orderConfirmedEvent, orderCreatedEvent } from './events';
import { Order, OrderItem, OrderStatus } from './order.entity';
import { ClientPlatform } from '@techstore/nest-common';
import { recordOrderCancelled, recordOrderConfirmed, recordOrderCreated } from './orders.metrics';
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
   * Inicio de la saga "Comprar": precios desde catalog (REST), consulta de stock por gRPC (503 si
   * Inventory no responde; se reenvía el token del usuario, que Inventory revalida) y pedido PENDING + order.created en el outbox en una sola transacción.
   */
  async create(
    userId: string,
    dto: CreateOrderDto,
    correlationId: string,
    accessToken: string,
    platform: ClientPlatform = 'unknown',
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
      stock = await this.inventory.checkStock(items, correlationId, accessToken);
    } catch (err) {
      this.logger.error(`CheckStock falló: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Inventario no disponible');
    }
    if (!stock.available) {
      // Consulta orientativa: la reserva en Inventory es la fuente de verdad. Si no alcanza,
      // la saga publica stock.failed y el pedido pasa a CANCELLED con el motivo (se notifica).
      this.logger.warn({
        message: 'CheckStock indica stock insuficiente; la reserva decidirá',
        items: stock.items.filter((i) => i.available < i.requested),
        correlationId,
      });
    }

    const order = Object.assign(new Order(), {
      id: randomUUID(),
      userId,
      status: OrderStatus.Pending,
      cancelReason: null,
      shippingAddress: dto.shippingAddress
        ? {
            fullName: dto.shippingAddress.fullName.trim(),
            line1: dto.shippingAddress.line1.trim(),
            city: dto.shippingAddress.city.trim(),
            phone: dto.shippingAddress.phone.trim(),
          }
        : null,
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

    const saved = await this.repo.createWithEvent(
      order,
      orderCreatedEvent(order, dto.paymentToken ?? PaymentTestTokens.Approve, correlationId),
    );
    recordOrderCreated(platform);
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

  /** payment.approved: PENDING → CONFIRMED y emite order.confirmed. Idempotente por eventId. */
  async confirm(eventId: string, orderId: string, correlationId: string): Promise<boolean> {
    let createdAt: Date | null = null;
    const processed = await this.repo.transitionOnce(
      eventId,
      'payment.approved',
      orderId,
      (order) => {
        if (order.status !== OrderStatus.Pending) {
          this.logger.warn({ message: 'payment.approved ignorado', orderId, status: order.status });
          return null;
        }
        createdAt = order.createdAt;
        this.logger.log({ message: 'pedido confirmado', orderId, correlationId });
        return {
          status: OrderStatus.Confirmed,
          event: orderConfirmedEvent(orderId, order.userId, correlationId),
        };
      },
    );
    // Solo tras el commit: una transacción revertida no cuenta.
    if (processed && createdAt) recordOrderConfirmed(createdAt);
    return processed;
  }

  /**
   * stock.failed / payment.failed: PENDING → CANCELLED y emite order.cancelled (compensación).
   * Idempotente por eventId. Devuelve false si el evento ya se había procesado.
   */
  async cancel(
    eventId: string,
    routingKey: string,
    orderId: string,
    reason: string,
    correlationId: string,
  ): Promise<boolean> {
    let cancelled = false;
    const processed = await this.repo.transitionOnce(eventId, routingKey, orderId, (order) => {
      if (order.status !== OrderStatus.Pending) {
        this.logger.warn({ message: `${routingKey} ignorado`, orderId, status: order.status });
        return null;
      }
      cancelled = true;
      this.logger.log({ message: 'pedido cancelado', orderId, reason, routingKey, correlationId });
      return {
        status: OrderStatus.Cancelled,
        reason,
        event: orderCancelledEvent(orderId, order.userId, reason, correlationId),
      };
    });
    if (processed && cancelled) recordOrderCancelled(routingKey);
    return processed;
  }
}
