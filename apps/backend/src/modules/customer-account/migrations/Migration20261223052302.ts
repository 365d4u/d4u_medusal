import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261223052302 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_order_monthly_seq (
      order_month text PRIMARY KEY,
      last_seq bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`)
  }

  override async down() {
    // Issued numbers and both counters survive a code rollback.
  }
}
