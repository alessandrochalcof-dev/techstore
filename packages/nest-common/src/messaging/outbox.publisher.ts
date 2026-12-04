import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import { MESSAGING_OPTIONS, MessagingOptions } from '../options';
import { contextFromCarrier } from '../observability/trace-context';
import { EventEnvelope } from './envelope';
import { OutboxEvent } from './outbox.entity';
import { RabbitMqService } from './rabbitmq.service';

/**
 * Relay del patrón Outbox: lee eventos no publicados (FOR UPDATE SKIP LOCKED, seguro con varias
 * réplicas), los publica con confirmación del broker y los marca como publicados.
 * Garantía "al menos una vez": los consumers deduplican por eventId.
 */
@Injectable()
export class OutboxPublisher implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OutboxPublisher.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly bus: RabbitMqService,
    @Inject(MESSAGING_OPTIONS) private readonly options: MessagingOptions,
  ) {}

  private get outbox() {
    if (!this.options.outbox) throw new Error('OutboxPublisher requiere options.outbox');
    return this.options.outbox;
  }

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), this.outbox.pollMs);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async tick() {
    if (this.running || !this.bus.isConnected()) return;
    this.running = true;
    try {
      await this.publishPending();
    } catch (err) {
      this.logger.error(`Error en el relay del outbox: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** Publica un lote; devuelve cuántos eventos se publicaron. */
  async publishPending(): Promise<number> {
    return this.dataSource.transaction(async (em) => {
      const batch = await em.find(OutboxEvent, {
        where: { publishedAt: IsNull() },
        order: { createdAt: 'ASC' },
        take: this.outbox.batchSize,
        lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' },
      });
      let published = 0;
      for (const evt of batch) {
        try {
          await this.bus.publishEvent(
            evt.payload as unknown as EventEnvelope,
            contextFromCarrier(evt.traceContext),
          );
        } catch (err) {
          await em.update(
            OutboxEvent,
            { id: evt.id },
            {
              attempts: evt.attempts + 1,
              lastError: (err as Error).message,
            },
          );
          this.logger.warn({ message: 'no se pudo publicar evento del outbox', eventId: evt.id });
          break; // conserva el orden: el resto se intenta en el siguiente ciclo
        }
        await em.update(
          OutboxEvent,
          { id: evt.id },
          {
            publishedAt: new Date(),
            attempts: evt.attempts + 1,
            lastError: null,
          },
        );
        published++;
        this.logger.log({
          message: 'evento publicado',
          eventId: evt.id,
          routingKey: evt.routingKey,
          correlationId: (evt.payload as { correlationId?: string }).correlationId,
        });
      }
      return published;
    });
  }
}
