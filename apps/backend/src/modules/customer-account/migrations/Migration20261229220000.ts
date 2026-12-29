import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261229220000 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_live_chat_outbound_delivery (
      id text PRIMARY KEY, idempotency_key text UNIQUE NOT NULL, medusa_customer_id text NOT NULL,
      automation_origin text NOT NULL, order_id text, payload_snapshot_json jsonb NOT NULL,
      status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','failed','cancelled')),
      chat_message_id text, chat_external_message_id text, chat_conversation_id text,
      attempt_count integer NOT NULL DEFAULT 0, last_error text, sent_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql('CREATE INDEX IF NOT EXISTS idx_chat_delivery_status ON public.d4u_live_chat_outbound_delivery(status,updated_at)')
    this.addSql('CREATE INDEX IF NOT EXISTS idx_chat_delivery_owner ON public.d4u_live_chat_outbound_delivery(medusa_customer_id,created_at)')
    this.addSql('CREATE INDEX IF NOT EXISTS idx_chat_delivery_order ON public.d4u_live_chat_outbound_delivery(order_id) WHERE order_id IS NOT NULL')
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_chat_notice_link (
      id text PRIMARY KEY, token_hash text UNIQUE NOT NULL,
      delivery_id text NOT NULL REFERENCES public.d4u_live_chat_outbound_delivery(id),
      medusa_customer_id text NOT NULL, chat_message_id text, automation_origin text NOT NULL,
      expires_at timestamptz NOT NULL, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql('CREATE INDEX IF NOT EXISTS idx_chat_notice_delivery ON public.d4u_chat_notice_link(delivery_id)')
    this.addSql('CREATE INDEX IF NOT EXISTS idx_chat_notice_expiry ON public.d4u_chat_notice_link(expires_at)')
  }

  override async down() {
    // Keep the idempotency ledger and revocations intact on application rollback.
  }
}
