import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import amqp, { AmqpConnectionManager, ChannelWrapper } from 'amqp-connection-manager';
import type { Channel, ConsumeMessage } from 'amqplib';
import { MESSAGING_OPTIONS, MessagingOptions } from '../options';
import { EventEnvelope } from './envelope';
import {
  HEADER_CORRELATION_ID,
  HEADER_LAST_ERROR,
  HEADER_ORIGINAL_KEY,
  HEADER_RETRY_COUNT,
  dlq,
  nextDestination,
  retryCount,
  retryQueue,
} from './retry';

export type MessageHandler = (msg: ConsumeMessage) => Promise<void>;

/**
 * Event Bus sobre RabbitMQ con reconexión automática (amqp-connection-manager).
 * Publicación con confirmaciones del broker; consumo con reintentos (colas q.retry.N con TTL
 * creciente que devuelven el mensaje a q) y DLQ (q.dlq) para errores permanentes o agotados.
 */
@Injectable()
export class RabbitMqService implements OnModuleDestroy {
  private readonly logger = new Logger(RabbitMqService.name);
  private readonly connection: AmqpConnectionManager;
  private readonly channel: ChannelWrapper;

  constructor(@Inject(MESSAGING_OPTIONS) private readonly options: MessagingOptions) {
    this.connection = amqp.connect([options.url]);
    this.connection.on('disconnect', ({ err }) =>
      this.logger.warn(`RabbitMQ desconectado: ${err?.message ?? 'sin detalle'}`),
    );
    this.channel = this.connection.createChannel({
      json: false,
      confirm: true,
      setup: (ch: Channel) => ch.assertExchange(options.exchange, 'topic', { durable: true }),
    });
  }

  isConnected(): boolean {
    return this.connection.isConnected();
  }

  async waitForConnect(): Promise<void> {
    await this.channel.waitForConnect();
  }

  /** Publica un sobre en el exchange topic; resuelve cuando el broker confirma. */
  async publishEvent(envelope: EventEnvelope): Promise<void> {
    await this.channel.publish(
      this.options.exchange,
      envelope.type,
      Buffer.from(JSON.stringify(envelope)),
      {
        persistent: true,
        contentType: 'application/json',
        messageId: envelope.eventId,
        type: envelope.type,
        timestamp: Math.floor(new Date(envelope.occurredAt).getTime() / 1000),
        headers: { [HEADER_CORRELATION_ID]: envelope.correlationId },
      },
    );
  }

  /** Declara la cola durable (con reintentos y DLQ) y empieza a consumir. */
  async consume(queue: string, bindingKeys: string[], handler: MessageHandler): Promise<void> {
    const { exchange, retryDelaysMs, prefetch } = this.options;
    // Con el canal ya conectado, addSetup ejecuta el setup y espera a que termine: así las colas
    // y bindings existen antes de que el servicio se declare listo (si no, se perderían eventos).
    await this.channel.waitForConnect();
    await this.channel.addSetup(async (ch: Channel) => {
      await ch.assertQueue(dlq(queue), { durable: true });
      await ch.assertQueue(queue, {
        durable: true,
        arguments: { 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': dlq(queue) },
      });
      for (const key of bindingKeys) await ch.bindQueue(queue, exchange, key);
      for (const [i, ttl] of retryDelaysMs.entries()) {
        await ch.assertQueue(retryQueue(queue, i + 1), {
          durable: true,
          arguments: {
            'x-message-ttl': ttl,
            'x-dead-letter-exchange': '',
            'x-dead-letter-routing-key': queue,
          },
        });
      }
    });
    await this.channel.consume(queue, (msg) => this.handle(queue, msg, handler), {
      noAck: false,
      prefetch,
    });
  }

  /**
   * Suscripción efímera: cola exclusiva y autoborrable por instancia (fan-out a cada réplica,
   * p. ej. para SSE). Sin reintentos: si el handler falla, el mensaje se descarta con un log.
   */
  async subscribeEphemeral(bindingKeys: string[], handler: MessageHandler): Promise<void> {
    const { exchange } = this.options;
    await this.channel.waitForConnect();
    await this.channel.addSetup(async (ch: Channel) => {
      const { queue } = await ch.assertQueue('', { exclusive: true, autoDelete: true });
      for (const key of bindingKeys) await ch.bindQueue(queue, exchange, key);
      await ch.consume(
        queue,
        (msg) => {
          if (!msg) return;
          handler(msg).catch((err: Error) =>
            this.logger.warn(`Fallo en suscripción efímera: ${err.message}`),
          );
        },
        { noAck: true },
      );
    });
  }

  private async handle(queue: string, msg: ConsumeMessage, handler: MessageHandler) {
    try {
      await handler(msg);
      this.channel.ack(msg);
      return;
    } catch (err) {
      const headers = { ...(msg.properties.headers ?? {}) };
      const attempt = retryCount(headers) + 1;
      const dest = nextDestination(queue, attempt, this.options.retryDelaysMs.length, err);
      this.logger.warn({
        message: 'fallo procesando mensaje',
        queue,
        routingKey: msg.fields.routingKey,
        messageId: msg.properties.messageId,
        correlationId: headers[HEADER_CORRELATION_ID],
        attempt,
        destination: dest.queue,
        permanent: dest.permanent,
        error: (err as Error).message,
      });
      headers[HEADER_RETRY_COUNT] = attempt;
      headers[HEADER_LAST_ERROR] = (err as Error).message;
      headers[HEADER_ORIGINAL_KEY] ??= msg.fields.routingKey;
      try {
        await this.channel.sendToQueue(dest.queue, msg.content, {
          ...msg.properties,
          persistent: true,
          headers,
        });
        this.channel.ack(msg);
      } catch (pubErr) {
        this.logger.error(`No se pudo reencolar: ${(pubErr as Error).message}`);
        this.channel.nack(msg, false, true);
      }
    }
  }

  async onModuleDestroy() {
    await this.channel.close();
    await this.connection.close();
  }
}
