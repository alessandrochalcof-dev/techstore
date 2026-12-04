import { DataSource, EntityManager } from 'typeorm';
import { EventEnvelope } from './envelope';
import { OutboxEvent, ProcessedEvent } from './outbox.entity';

/** Guarda un evento en el outbox dentro de la transacción `em` (lo publica OutboxPublisher). */
export async function addToOutbox(em: EntityManager, event: EventEnvelope): Promise<void> {
  const row = Object.assign(new OutboxEvent(), {
    id: event.eventId,
    routingKey: event.type,
    payload: event,
  });
  await em.save(OutboxEvent, row);
}

/**
 * Consumer idempotente: registra `eventId` en processed_events y ejecuta `fn` en la misma
 * transacción. Devuelve false (sin ejecutar `fn`) si el evento ya se había procesado.
 */
export async function processOnce(
  dataSource: DataSource,
  eventId: string,
  routingKey: string,
  fn: (em: EntityManager) => Promise<void>,
): Promise<boolean> {
  return dataSource.transaction(async (em) => {
    const inserted = await em
      .createQueryBuilder()
      .insert()
      .into(ProcessedEvent)
      .values({ eventId, routingKey })
      .orIgnore()
      .returning(['event_id'])
      .execute();
    if ((inserted.raw as unknown[]).length === 0) return false;
    await fn(em);
    return true;
  });
}

/** SQL de las tablas outbox y processed_events, para las migraciones de cada servicio. */
export const OUTBOX_TABLES_SQL = [
  `CREATE TABLE "outbox" (
    "id" uuid PRIMARY KEY,
    "routing_key" varchar(64) NOT NULL,
    "payload" jsonb NOT NULL,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "published_at" timestamptz,
    "attempts" integer NOT NULL DEFAULT 0,
    "last_error" text
  )`,
  `CREATE INDEX "idx_outbox_pending" ON "outbox" ("created_at") WHERE "published_at" IS NULL`,
  `CREATE TABLE "processed_events" (
    "event_id" uuid PRIMARY KEY,
    "routing_key" varchar(64) NOT NULL,
    "processed_at" timestamptz NOT NULL DEFAULT now()
  )`,
];
