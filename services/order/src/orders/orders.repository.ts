import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { OutboxEvent, ProcessedEvent } from '../outbox/outbox.entity';
import { EventEnvelope } from '../messaging/rabbitmq.service';
import { Order, OrderStatus } from './order.entity';

/** Acceso a datos de pedidos. Toda escritura que emite un evento lo guarda en el outbox en la misma transacción. */
@Injectable()
export class OrdersRepository {
  constructor(private readonly dataSource: DataSource) {}

  async createWithEvent(order: Order, event: EventEnvelope): Promise<Order> {
    return this.dataSource.transaction(async (em) => {
      const saved = await em.save(Order, order);
      await this.addToOutbox(em, event);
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
   * Procesa un evento entrante una sola vez: registra su eventId en processed_events y ejecuta
   * `fn` en la misma transacción. Devuelve false si ya estaba procesado.
   */
  async processOnce(
    eventId: string,
    routingKey: string,
    fn: (em: EntityManager) => Promise<void>,
  ): Promise<boolean> {
    return this.dataSource.transaction(async (em) => {
      const inserted = await em
        .createQueryBuilder()
        .insert()
        .into(ProcessedEvent)
        .values({ eventId, routingKey })
        .orIgnore()
        .returning(['event_id'])
        .execute();
      if (inserted.raw.length === 0) return false;
      await fn(em);
      return true;
    });
  }

  /** Bloquea el pedido para una transición de estado. */
  lockOrder(em: EntityManager, id: string): Promise<Order | null> {
    return em.findOne(Order, { where: { id }, lock: { mode: 'pessimistic_write' } });
  }

  async setStatus(
    em: EntityManager,
    id: string,
    status: OrderStatus,
    cancelReason: string | null = null,
  ) {
    await em.update(Order, { id }, { status, cancelReason });
  }

  async addToOutbox(em: EntityManager, event: EventEnvelope): Promise<void> {
    const row = Object.assign(new OutboxEvent(), {
      id: event.eventId,
      routingKey: event.type,
      payload: event,
    });
    await em.save(OutboxEvent, row);
  }
}
