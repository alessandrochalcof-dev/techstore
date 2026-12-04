import { Injectable } from '@nestjs/common';
import { EventEnvelope, addToOutbox, processOnce } from '@techstore/nest-common';
import { DataSource, EntityManager } from 'typeorm';
import { Order, OrderStatus } from './order.entity';

/** Acceso a datos de pedidos. Toda escritura que emite un evento lo guarda en el outbox en la misma transacción. */
@Injectable()
export class OrdersRepository {
  constructor(private readonly dataSource: DataSource) {}

  async createWithEvent(order: Order, event: EventEnvelope): Promise<Order> {
    return this.dataSource.transaction(async (em) => {
      const saved = await em.save(Order, order);
      await addToOutbox(em, event);
      return saved;
    });
  }

  findByUser(userId: string): Promise<Order[]> {
    return this.dataSource.getRepository(Order).find({
      where: { userId },
      relations: { items: true },
      order: { createdAt: 'DESC' },
    });
  }

  findOneForUser(id: string, userId: string): Promise<Order | null> {
    return this.dataSource
      .getRepository(Order)
      .findOne({ where: { id, userId }, relations: { items: true } });
  }

  /**
   * Transición de estado disparada por un evento entrante, una sola vez por eventId.
   * `fn` recibe el pedido bloqueado (FOR UPDATE) y devuelve el evento a emitir o null.
   * Devuelve false si el evento ya se había procesado.
   */
  transitionOnce(
    eventId: string,
    routingKey: string,
    orderId: string,
    fn: (order: Order) => { status: OrderStatus; reason?: string; event: EventEnvelope } | null,
  ): Promise<boolean> {
    return processOnce(this.dataSource, eventId, routingKey, async (em: EntityManager) => {
      const order = await em.findOne(Order, {
        where: { id: orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new OrderNotFoundError(orderId);
      const change = fn(order);
      if (!change) return;
      await em.update(
        Order,
        { id: orderId },
        { status: change.status, cancelReason: change.reason ?? null },
      );
      await addToOutbox(em, change.event);
    });
  }
}

export class OrderNotFoundError extends Error {
  constructor(orderId: string) {
    super(`Pedido ${orderId} no encontrado`);
  }
}
