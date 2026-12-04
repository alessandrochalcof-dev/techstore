import { OUTBOX_TABLES_SQL } from '@techstore/nest-common';
import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreatePayments1733443200000 implements MigrationInterface {
  name = 'CreatePayments1733443200000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TYPE "payment_status" AS ENUM ('PENDING', 'APPROVED', 'FAILED')`);
    await q.query(`
      CREATE TABLE "payments" (
        "id" uuid PRIMARY KEY,
        "order_id" uuid NOT NULL UNIQUE,
        "user_id" uuid NOT NULL,
        "amount_cents" integer NOT NULL CHECK ("amount_cents" >= 0),
        "payment_token" varchar(64) NOT NULL,
        "status" "payment_status" NOT NULL DEFAULT 'PENDING',
        "failure_reason" varchar(200),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )`);
    for (const sql of OUTBOX_TABLES_SQL) await q.query(sql);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "processed_events"`);
    await q.query(`DROP TABLE "outbox"`);
    await q.query(`DROP TABLE "payments"`);
    await q.query(`DROP TYPE "payment_status"`);
  }
}
