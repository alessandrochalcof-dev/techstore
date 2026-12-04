import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import amqp, { AmqpConnectionManager, ChannelWrapper } from 'amqp-connection-manager';
import { SpanKind, SpanStatusCode, context, type Context } from '@opentelemetry/api';
import type { Channel, ConsumeMessage } from 'amqplib';
import { messagesConsumed, messagesPublished } from '../observability/metrics';
import {
  captureTraceContext,
  contextFromCarrier,
  messagingTracer,
} from '../observability/trace-context';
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

  /**
   * Publica un sobre en el exchange topic; resuelve cuando el broker confirma. Crea un span
   * PRODUCER hijo de `parent` (el contexto guardado en el outbox) o del contexto activo, y lo
   * propaga en las cabeceras W3C (traceparent) junto al correlation-id.
   */
  async publishEvent(envelope: EventEnvelope, parent: Context = context.active()): Promise<void> {
    const { exchange } = this.options;
    await messagingTracer().startActiveSpan(
      `${envelope.type} publish`,
      {
        kind: SpanKind.PRODUCER,
        attributes: {
          'messaging.system': 'rabbitmq',
          'messaging.operation.type': 'publish',
          'messaging.destination.name': exchange,
          'messaging.rabbitmq.destination.routing_key': envelope.type,
          'messaging.message.id': envelope.eventId,
          'techstore.correlation_id': envelope.correlationId,
        },
      },
      parent,
      async (span) => {
        try {
          await this.channel.publish(
            exchange,
            envelope.type,
            Buffer.from(JSON.stringify(envelope)),
            {
              persistent: true,
              contentType: 'application/json',
              messageId: envelope.eventId,
              type: envelope.type,
              timestamp: Math.floor(new Date(envelope.occurredAt).getTime() / 1000),
              headers: {
                [HEADER_CORRELATION_ID]: envelope.correlationId,
                ...captureTraceContext(),
              },
            },
          );
          messagesPublished.inc({ routing_key: envelope.type, result: 'ok' });
        } catch (err) {
          messagesPublished.inc({ routing_key: envelope.type, result: 'error' });
          span.recordException(err as Error);
          span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
          throw err;
        } finally {
          span.end();
        }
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
          void this.traced('ephemeral', msg, async () => {
            try {
              await handler(msg);
              return 'ok';
            } catch (err) {
              this.logger.warn(`Fallo en suscripción efímera: ${(err as Error).message}`);
              return 'error';
            }
          });
        },
        { noAck: true },
      );
    });
  }

  /**
   * Ejecuta el procesamiento de un mensaje dentro de un span CONSUMER cuyo padre es el
   * traceparent del mensaje: así la traza continúa de servicio en servicio por el bus.
   */
  private traced(queue: string, msg: ConsumeMessage, fn: () => Promise<string>): Promise<void> {
    const routingKey = msg.fields.routingKey;
    const headers = msg.properties.headers ?? {};
    return messagingTracer().startActiveSpan(
      `${queue} process`,
      {
        kind: SpanKind.CONSUMER,
        attributes: {
          'messaging.system': 'rabbitmq',
          'messaging.operation.type': 'process',
          'messaging.destination.name': queue,
          'messaging.rabbitmq.destination.routing_key': routingKey,
          'messaging.message.id': msg.properties.messageId as string | undefined,
          'techstore.correlation_id': headers[HEADER_CORRELATION_ID] as string | undefined,
        },
      },
      contextFromCarrier(headers),
      async (span) => {
        const result = await fn();
        messagesConsumed.inc({ queue, routing_key: routingKey, result });
        span.setAttribute('techstore.result', result);
        if (result !== 'ok') span.setStatus({ code: SpanStatusCode.ERROR, message: result });
        span.end();
      },
    );
  }

  private handle(queue: string, msg: ConsumeMessage, handler: MessageHandler) {
    return this.traced(queue, msg, () => this.process(queue, msg, handler));
  }

  /** Devuelve el resultado para métricas: ok, retry (a q.retry.N) o dlq. */
  private async process(queue: string, msg: ConsumeMessage, handler: MessageHandler) {
    try {
      await handler(msg);
      this.channel.ack(msg);
      return 'ok';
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
        return dest.queue === dlq(queue) ? 'dlq' : 'retry';
      } catch (pubErr) {
        this.logger.error(`No se pudo reencolar: ${(pubErr as Error).message}`);
        this.channel.nack(msg, false, true);
        return 'requeue';
      }
    }
  }

  async onModuleDestroy() {
    await this.channel.close();
    await this.connection.close();
  }
}
