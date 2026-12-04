import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import {
  RoutingKeys,
  parseEvent,
  type OrderCreated,
  type StockReserved,
} from '@techstore/contracts';
import { PermanentError, RabbitMqService } from '@techstore/nest-common';
import type { ConsumeMessage } from 'amqplib';
import { PaymentsService } from './payments.service';

export const PaymentQueues = {
  OrderCreated: 'payment.order-created',
  StockReserved: 'payment.stock-reserved',
} as const;

export function decode<T>(routingKey: string, msg: ConsumeMessage): T {
  try {
    return parseEvent(routingKey, JSON.parse(msg.content.toString())) as T;
  } catch (err) {
    throw new PermanentError(`${routingKey} inválido: ${(err as Error).message}`);
  }
}

@Injectable()
export class PaymentsConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(PaymentsConsumer.name);

  constructor(
    private readonly bus: RabbitMqService,
    private readonly payments: PaymentsService,
  ) {}

  async onApplicationBootstrap() {
    await this.bus.consume(PaymentQueues.OrderCreated, [RoutingKeys.OrderCreated], async (m) => {
      const e = decode<OrderCreated>(RoutingKeys.OrderCreated, m);
      if (!(await this.payments.registerIntent(e))) this.logger.log('order.created duplicado');
    });
    await this.bus.consume(PaymentQueues.StockReserved, [RoutingKeys.StockReserved], async (m) => {
      const e = decode<StockReserved>(RoutingKeys.StockReserved, m);
      if (!(await this.payments.charge(e))) this.logger.log('stock.reserved duplicado');
    });
  }
}
