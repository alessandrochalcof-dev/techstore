import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { RoutingKeys, parseEvent, type StockFailed } from '@techstore/contracts';
import type { ConsumeMessage } from 'amqplib';
import { RabbitMqService } from '../messaging/rabbitmq.service';
import { PermanentError } from '../messaging/retry';
import { OrderNotFoundError, OrdersService } from './orders.service';

export const STOCK_FAILED_QUEUE = 'order.stock-failed';

/** Consume stock.failed y cancela el pedido (paso de compensación de la saga). */
@Injectable()
export class StockFailedConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(StockFailedConsumer.name);

  constructor(
    private readonly bus: RabbitMqService,
    private readonly orders: OrdersService,
  ) {}

  async onApplicationBootstrap() {
    await this.bus.consume(STOCK_FAILED_QUEUE, [RoutingKeys.StockFailed], (msg) =>
      this.handle(msg),
    );
  }

  async handle(msg: ConsumeMessage): Promise<void> {
    let event: StockFailed;
    try {
      event = parseEvent(
        RoutingKeys.StockFailed,
        JSON.parse(msg.content.toString()),
      ) as StockFailed;
    } catch (err) {
      throw new PermanentError(`stock.failed inválido: ${(err as Error).message}`);
    }
    try {
      const processed = await this.orders.cancelForStockFailure(
        event.eventId,
        event.payload.orderId,
        event.payload.reason,
        event.correlationId,
      );
      if (!processed) {
        this.logger.log({ message: 'evento duplicado ignorado', eventId: event.eventId });
      }
    } catch (err) {
      if (err instanceof OrderNotFoundError) throw new PermanentError(err.message);
      throw err;
    }
  }
}
