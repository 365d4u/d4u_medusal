import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261231120000 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_stage_notice_batch (
      id uuid PRIMARY KEY,request_id text NOT NULL UNIQUE,request_digest text NOT NULL,
      customer_no text NOT NULL,medusa_customer_id text,mode text NOT NULL CHECK(mode IN ('single','batch')),
      send_live_chat boolean NOT NULL,send_email boolean NOT NULL,default_email text,recipient_email text,
      email_edited boolean NOT NULL,operator_user_id text NOT NULL,operator_name text,track_link_id text,
      created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK(send_live_chat OR send_email), CHECK(NOT send_live_chat OR medusa_customer_id IS NOT NULL)
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_stage_notice_batch_item (
      id uuid PRIMARY KEY,batch_id uuid NOT NULL REFERENCES d4u_stage_notice_batch(id),
      sort_order int NOT NULL CHECK(sort_order BETWEEN 0 AND 4),order_id text NOT NULL,order_no text NOT NULL,
      stage_bucket text NOT NULL,version_no int NOT NULL,stage_version_id text,latest_media_at timestamptz,
      message_text text NOT NULL,media_snapshot_json jsonb NOT NULL,live_chat_delivery_id text UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(batch_id,order_id),UNIQUE(batch_id,sort_order)
    )`)
    this.addSql('CREATE INDEX IF NOT EXISTS stage_notice_order ON d4u_stage_notice_batch_item(order_id,created_at DESC)')
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_chat_notice_batch_link (
      id uuid PRIMARY KEY,token_hash text NOT NULL UNIQUE,batch_id uuid NOT NULL REFERENCES d4u_stage_notice_batch(id),
      medusa_customer_id text NOT NULL,anchor_items_json jsonb NOT NULL CHECK(jsonb_array_length(anchor_items_json) BETWEEN 2 AND 5),
      automation_origin text NOT NULL CHECK(automation_origin='order_progress_notice'),expires_at timestamptz NOT NULL,
      revoked_at timestamptz,created_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql('CREATE INDEX IF NOT EXISTS stage_notice_batch_links ON d4u_chat_notice_batch_link(batch_id)')
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_stage_notice_email_outbox (
      id uuid PRIMARY KEY,idempotency_key text UNIQUE NOT NULL,batch_id uuid UNIQUE REFERENCES d4u_stage_notice_batch(id),
      order_id text,customer_no text NOT NULL,recipient_email text NOT NULL,default_email text,email_edited boolean NOT NULL,
      template_key text NOT NULL DEFAULT 'order_progress_notice',template_version int,
      link_mode text NOT NULL CHECK(link_mode IN ('live_chat_notice','track','none')),
      payload_snapshot_json jsonb NOT NULL,sealed_link_url text,
      status text NOT NULL CHECK(status IN ('waiting_live_chat','queued','sending','sent','failed','uncertain','cancelled')),
      attempt_count int NOT NULL DEFAULT 0,max_attempts int NOT NULL DEFAULT 2,next_retry_at timestamptz DEFAULT now(),
      lease_until timestamptz,lock_token uuid,provider_message_id text,delivery_log_id uuid,last_error text,
      operator_user_id text NOT NULL,operator_name text,sent_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql('CREATE INDEX IF NOT EXISTS stage_notice_due ON d4u_stage_notice_email_outbox(status,next_retry_at)')
  }
  override async down() { /* Keep audit and delivery ledgers. */ }
}
