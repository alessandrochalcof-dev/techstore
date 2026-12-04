import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import {
  type PaymentApproved,
  type PaymentFailed,
  RoutingKeys,
  type StockFailed,
  parseEvent,
} from '@techstore/contracts';
import { PermanentError, RabbitMqService } from '@techstore/nest-common';
import type { ConsumeMessage } from 'amqplib';
import { OrderNotFoundError } from './orders.repository';
import { OrdersService } from './orders.service';

export const SagaQueues = {
  StockFailed: 'order.stock-failed',
  PaymentApproved: 'order.payment-approved',
  PaymentFailed: 'order.payment-failed',
} as const;

/** Decodifica y valida un evento con packages/contracts; si no es válido, es un error permanente. */
export function decode<T>(routingKey: string, msg: ConsumeMessage): T {
  try {
    return parseEvent(routingKey, JSON.parse(msg.content.toString())) as T;
  } catch (err) {
    throw new PermanentError(`${routingKey} inválido: ${(err as Error).message}`);
  }
}

/** Reacciones de Order en la saga "Comprar": confirmar o compensar (cancelar). */
@Injectable()
export class SagaConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(SagaConsumer.name);

  constructor(
    private readonly bus: RabbitMqService,
    private readonly orders: OrdersService,
  ) {}

  async onApplicationBootstrap() {
    await this.bus.consume(SagaQueues.StockFailed, [RoutingKeys.StockFailed], (m) =>
      this.guard(async () => {
        const e = decode<StockFailed>(RoutingKeys.StockFailed, m);
        return this.orders.cancel(
          e.eventId,
          e.type,
          e.payload.orderId,
          e.payload.reason,
          e.correlationId,
        );
      }),
    );
    await this.bus.consume(SagaQueues.PaymentApproved, [RoutingKeys.PaymentApproved], (m) =>
      this.guard(async () => {
        const e = decode<PaymentApproved>(RoutingKeys.PaymentApproved, m);
        return this.orders.confirm(e.eventId, e.payload.orderId, e.correlationId);
      }),
    );
    await this.bus.consume(SagaQueues.PaymentFailed, [RoutingKeys.PaymentFailed], (m) =>
      this.guard(async () => {
        const e = decode<PaymentFailed>(RoutingKeys.PaymentFailed, m);
        return this.orders.cancel(
          e.eventId,
          e.type,
          e.payload.orderId,
          `Pago rechazado: ${e.payload.reason}`,
          e.correlationId,
        );
      }),
    );
  }

  /** Traduce "pedido inexistente" a error permanente (DLQ) y registra duplicados. */
  private async guard(fn: () => Promise<boolean>): Promise<void> {
    try {
      const processed = await fn();
      if (!processed) this.logger.log('evento duplicado ignorado');
    } catch (err) {
      if (err instanceof OrderNotFoundError) throw new PermanentError(err.message);
      throw err;
    }
  }
}
