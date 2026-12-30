import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261230150000 extends Migration {
  override async up() {
    this.addSql('ALTER TABLE public.d4u_live_chat_outbound_delivery ADD COLUMN IF NOT EXISTS operator_user_id text')
    this.addSql('ALTER TABLE public.d4u_live_chat_outbound_delivery ADD COLUMN IF NOT EXISTS operator_name text')
    this.addSql('ALTER TABLE public.d4u_order_progress_queue ADD COLUMN IF NOT EXISTS latest_chat_delivery_id text')
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_lcod_order_created
      ON public.d4u_live_chat_outbound_delivery (order_id, created_at DESC) WHERE order_id IS NOT NULL`)
  }

  override async down() {
    // Preserve operator attribution and in-flight delivery associations.
  }
}
