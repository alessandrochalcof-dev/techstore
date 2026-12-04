import { OUTBOX_TRACE_CONTEXT_SQL } from '@techstore/nest-common';
import { MigrationInterface, QueryRunner } from 'typeorm';

/** Guarda el contexto de traza W3C de cada evento del outbox (Fase 8: trazas distribuidas). */
export class AddOutboxTraceContext1764892800000 implements MigrationInterface {
  name = 'AddOutboxTraceContext1764892800000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(OUTBOX_TRACE_CONTEXT_SQL);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE "outbox" DROP COLUMN "trace_context"');
  }
}
