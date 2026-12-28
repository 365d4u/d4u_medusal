import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261228141500 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_comms_channel_config (
      config_key text PRIMARY KEY, config_json jsonb NOT NULL DEFAULT '{}', encrypted_secrets text,
      version integer NOT NULL DEFAULT 1 CHECK(version>0), updated_by text, updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    // Reset keeps a versioned tombstone so stale editors cannot overwrite a later edit.
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_comms_template (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), channel text NOT NULL CHECK(channel IN ('email','sms')),
      template_key text NOT NULL, enabled boolean NOT NULL, subject text, body_html text, body_text text,
      use_brand_layout boolean NOT NULL DEFAULT false, is_customized boolean NOT NULL DEFAULT true,
      version integer NOT NULL DEFAULT 1 CHECK(version>0),updated_by text, updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(channel,template_key)
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_comms_delivery_log (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), channel text NOT NULL CHECK(channel IN ('email','sms')),
      template_key text NOT NULL, recipient text NOT NULL, recipient_masked text NOT NULL, order_no text,
      provider text NOT NULL, provider_message_id text,
      status text NOT NULL CHECK(status IN ('queued','sent','delivered','failed','dry_run','skipped','suppressed')),
      error_code text, error_message text, segment_count integer, is_test boolean NOT NULL DEFAULT false,
      meta_json jsonb NOT NULL DEFAULT '{}', idempotency_key text UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS d4u_comms_channel_time ON public.d4u_comms_delivery_log(channel,created_at DESC)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS d4u_comms_order ON public.d4u_comms_delivery_log(order_no)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS d4u_comms_message ON public.d4u_comms_delivery_log(provider_message_id)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS d4u_comms_rate ON public.d4u_comms_delivery_log(recipient,created_at DESC) WHERE channel='sms'`)
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_comms_sms_suppression (
      phone_e164 text PRIMARY KEY, reason text NOT NULL CHECK(reason IN ('stop','carrier_opt_out','admin_block')),
      source text NOT NULL,note text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
    )`)
  }
  override async down() {
    // Preserve opt-outs and delivery history on rollback.
  }
}
