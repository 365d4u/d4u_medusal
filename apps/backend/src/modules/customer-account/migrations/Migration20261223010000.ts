import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261223010000 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_flow_order_staging (
      id text PRIMARY KEY CHECK (id ~ '^FS_[0-9A-F]{32}$'),
      source_key text NOT NULL UNIQUE,
      flow_product_no text NOT NULL,
      flow_cus_id text,
      flow_email_normalized text,
      linked_customer_id text,
      link_source text NOT NULL DEFAULT 'unlinked'
        CHECK (link_source IN ('unlinked','auto_email','auto_order_no','admin_manual','hold')),
      audit_bucket text NOT NULL,
      issue_flags jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(issue_flags) = 'array'),
      native_order_id text,
      order_no text NOT NULL,
      title text NOT NULL DEFAULT 'Custom jewelry',
      status text NOT NULL,
      preview_url text,
      total_cents bigint CHECK (total_cents >= 0),
      paid_cents bigint,
      detail_json jsonb NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(detail_json) = 'object' AND
          detail_json - ARRAY['current_stage','stage_updates','galleries','payments','shipment'] = '{}'::jsonb),
      source_updated_at timestamptz,
      last_synced_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_staging_linked_customer
      ON public.d4u_flow_order_staging (linked_customer_id) WHERE linked_customer_id IS NOT NULL`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_staging_audit_bucket
      ON public.d4u_flow_order_staging (audit_bucket, link_source)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_staging_email
      ON public.d4u_flow_order_staging (flow_email_normalized) WHERE flow_email_normalized IS NOT NULL`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_staging_order_no
      ON public.d4u_flow_order_staging (order_no)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_staging_cus_id
      ON public.d4u_flow_order_staging (flow_cus_id) WHERE flow_cus_id IS NOT NULL`)
  }

  override async down() {
    // Rolling the code back must preserve the historical snapshot and manual claims.
  }
}
