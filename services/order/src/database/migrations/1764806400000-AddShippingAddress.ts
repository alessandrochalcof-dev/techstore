import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddShippingAddress1764806400000 implements MigrationInterface {
  name = 'AddShippingAddress1764806400000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "orders" ADD COLUMN "shipping_address" jsonb`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "orders" DROP COLUMN "shipping_address"`);
  }
}
