import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateOrders1733356800000 implements MigrationInterface {
  name = 'CreateOrders1733356800000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`);
    await q.query(`CREATE TYPE "order_status" AS ENUM ('PENDING', 'CONFIRMED', 'CANCELLED')`);
    await q.query(`
      CREATE TABLE "orders" (
        "id" uuid PRIMARY KEY,
        "user_id" uuid NOT NULL,
        "status" "order_status" NOT NULL DEFAULT 'PENDING',
        "total_cents" integer NOT NULL CHECK ("total_cents" >= 0),
        "cancel_reason" varchar(500),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE INDEX "idx_orders_user_created" ON "orders" ("user_id", "created_at" DESC)`,
    );
    await q.query(`
      CREATE TABLE "order_items" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "order_id" uuid NOT NULL REFERENCES "orders" ("id") ON DELETE CASCADE,
        "product_id" uuid NOT NULL,
        "product_name" varchar(200) NOT NULL,
        "quantity" integer NOT NULL CHECK ("quantity" > 0),
        "unit_price_cents" integer NOT NULL CHECK ("unit_price_cents" >= 0)
      )`);
    await q.query(`CREATE INDEX "idx_order_items_order" ON "order_items" ("order_id")`);
    await q.query(`
      CREATE TABLE "outbox" (
        "id" uuid PRIMARY KEY,
        "routing_key" varchar(64) NOT NULL,
        "payload" jsonb NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "published_at" timestamptz,
        "attempts" integer NOT NULL DEFAULT 0,
        "last_error" text
      )`);
    await q.query(
      `CREATE INDEX "idx_outbox_pending" ON "outbox" ("created_at") WHERE "published_at" IS NULL`,
    );
    await q.query(`
      CREATE TABLE "processed_events" (
        "event_id" uuid PRIMARY KEY,
        "routing_key" varchar(64) NOT NULL,
        "processed_at" timestamptz NOT NULL DEFAULT now()
      )`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "processed_events"`);
    await q.query(`DROP TABLE "outbox"`);
    await q.query(`DROP TABLE "order_items"`);
    await q.query(`DROP TABLE "orders"`);
    await q.query(`DROP TYPE "order_status"`);
  }
}
