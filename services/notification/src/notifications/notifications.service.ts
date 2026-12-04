import { Inject, Injectable, Logger, MessageEvent, OnApplicationBootstrap } from '@nestjs/common';
import { RabbitMqService } from '@techstore/nest-common';
import type Redis from 'ioredis';
import { Observable, Subject, filter, interval, map, merge, of } from 'rxjs';
import { AppConfig, CONFIG, REDIS } from '../config';
import {
  ORDER_EVENT_KEYS,
  OrderNotification,
  emailFor,
  toNotification,
} from './order-notification';

export const EMAIL_QUEUE = 'notification.email';
const SENT_TTL_SECONDS = 7 * 24 * 3600;

/**
 * Notification Service (solo consumer):
 * - Correo SIMULADO: cola durable compartida (una vez por evento entre réplicas), idempotente con
 *   Redis (`SET NX` por eventId), con reintentos y DLQ.
 * - SSE: cada réplica tiene una cola efímera propia (fan-out) y reenvía a los streams de sus usuarios.
 */
@Injectable()
export class NotificationsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly events$ = new Subject<OrderNotification>();

  constructor(
    private readonly bus: RabbitMqService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async onApplicationBootstrap() {
    await this.bus.consume(EMAIL_QUEUE, [...ORDER_EVENT_KEYS], async (msg) => {
      await this.sendEmail(toNotification(msg.fields.routingKey, msg.content));
    });
    await this.bus.subscribeEphemeral([...ORDER_EVENT_KEYS], async (msg) => {
      this.events$.next(toNotification(msg.fields.routingKey, msg.content));
    });
  }

  /** Envía (simula) el correo una sola vez por evento. Devuelve false si ya se había enviado. */
  async sendEmail(n: OrderNotification): Promise<boolean> {
    const first = await this.redis.set(
      `notification:email:${n.eventId}`,
      '1',
      'EX',
      SENT_TTL_SECONDS,
      'NX',
    );
    if (first !== 'OK') return false;
    const { subject, body } = emailFor(n);
    this.logger.log({
      message: 'correo enviado (simulado)',
      channel: 'email',
      simulated: true,
      to: `user:${n.userId}`,
      subject,
      body,
      orderId: n.orderId,
      status: n.status,
      eventId: n.eventId,
      correlationId: n.correlationId,
    });
    return true;
  }

  /** Stream SSE de un usuario: sus cambios de pedido + heartbeat periódico. */
  streamFor(userId: string): Observable<MessageEvent> {
    const updates = this.events$.pipe(
      filter((n) => n.userId === userId),
      map((n): MessageEvent => ({
        id: n.eventId,
        type: 'order-status',
        data: {
          orderId: n.orderId,
          status: n.status,
          reason: n.reason,
          occurredAt: n.occurredAt,
        },
      })),
    );
    const heartbeat = interval(this.config.heartbeatMs).pipe(
      map((): MessageEvent => ({ type: 'heartbeat', data: { at: new Date().toISOString() } })),
    );
    const hello = of<MessageEvent>({ type: 'connected', data: { userId } });
    return merge(hello, updates, heartbeat);
  }
}
