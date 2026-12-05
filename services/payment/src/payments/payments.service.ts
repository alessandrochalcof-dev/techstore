import { paymentsTotal } from './payments.metrics';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  PaymentApprovedV1,
  PaymentFailedV1,
  PaymentTestTokens,
  RoutingKeys,
  type OrderCreated,
  type StockReserved,
} from '@techstore/contracts';
import { addToOutbox, createEnvelope, processOnce } from '@techstore/nest-common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { AppConfig, CONFIG } from '../config';
import { simulateCharge } from './gateway';
import { Payment, PaymentStatus } from './payment.entity';

/** stock.reserved llegó antes de registrar el cobro: se reintenta (backoff) hasta que exista. */
export class PaymentIntentMissingError extends Error {}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** order.created: registra el cobro pendiente con el importe y el token del pedido. */
  registerIntent(event: OrderCreated): Promise<boolean> {
    return processOnce(this.dataSource, event.eventId, event.type, async (em) => {
      await em
        .createQueryBuilder()
        .insert()
        .into(Payment)
        .values({
          id: randomUUID(),
          orderId: event.payload.orderId,
          userId: event.payload.userId,
          amountCents: event.payload.total,
          paymentToken: event.payload.paymentToken ?? PaymentTestTokens.Approve,
          status: PaymentStatus.Pending,
        })
        .orIgnore()
        .execute();
    });
  }

  /** stock.reserved: cobra (simulado) y deja payment.approved / payment.failed en el outbox. */
  async charge(event: StockReserved): Promise<boolean> {
    let approved: boolean | null = null;
    const processed = await processOnce(this.dataSource, event.eventId, event.type, async (em) => {
      const payment = await em.findOne(Payment, {
        where: { orderId: event.payload.orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!payment) throw new PaymentIntentMissingError(`Sin cobro para ${event.payload.orderId}`);
      if (payment.status !== PaymentStatus.Pending) return;

      const result = simulateCharge(
        payment.amountCents,
        payment.paymentToken,
        this.config.maxAmountCents,
      );
      const { orderId, userId } = payment;
      approved = result.approved;
      if (result.approved) {
        await em.update(Payment, { id: payment.id }, { status: PaymentStatus.Approved });
        await addToOutbox(
          em,
          PaymentApprovedV1.parse(
            createEnvelope(RoutingKeys.PaymentApproved, event.correlationId, {
              orderId,
              userId,
              paymentId: payment.id,
              amount: payment.amountCents,
            }),
          ),
        );
      } else {
        await em.update(
          Payment,
          { id: payment.id },
          { status: PaymentStatus.Failed, failureReason: result.reason },
        );
        await addToOutbox(
          em,
          PaymentFailedV1.parse(
            createEnvelope(RoutingKeys.PaymentFailed, event.correlationId, {
              orderId,
              userId,
              reason: result.reason,
            }),
          ),
        );
      }
      this.logger.log({
        message: result.approved ? 'cobro aprobado (simulado)' : 'cobro rechazado (simulado)',
        orderId,
        amountCents: payment.amountCents,
        reason: result.approved ? undefined : result.reason,
        correlationId: event.correlationId,
      });
    });
    // Solo tras el commit: una transacción revertida (y reintentada) no cuenta dos veces.
    if (processed && approved !== null) {
      paymentsTotal.inc({ result: approved ? 'approved' : 'failed' });
    }
    return processed;
  }
}
