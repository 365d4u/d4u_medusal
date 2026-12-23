import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261224052304 extends Migration {
  override async up() {
    // Nullable during rolling upgrades. The first line is the primary product.
    this.addSql(`ALTER TABLE public.d4u_order ADD COLUMN IF NOT EXISTS line_items jsonb`)
    this.addSql(`ALTER TABLE public.d4u_order_payment_link ADD COLUMN IF NOT EXISTS manual_refund jsonb`)
  }

  override async down() {
    // Keep issued snapshots, refund evidence and allocation history on rollback.
  }
}
