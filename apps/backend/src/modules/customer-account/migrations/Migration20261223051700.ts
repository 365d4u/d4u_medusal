import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261223051700 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_flow_customer_staging (
      flow_cus_id text PRIMARY KEY CHECK (flow_cus_id <> '' AND flow_cus_id = upper(btrim(flow_cus_id))),
      crm_id text CHECK (crm_id IS NULL OR (crm_id <> '' AND crm_id = btrim(crm_id))),
      display_name text,
      phone text,
      contact_channel text,
      raw_email text,
      merged_into_cus_id text,
      email_count integer NOT NULL DEFAULT 0 CHECK (email_count >= 0),
      audit_status text NOT NULL DEFAULT 'ok'
        CHECK (audit_status IN ('ok','no_email','bad_email','multi_email_overflow','conflict_multi_cus')),
      source_updated_at timestamptz,
      last_synced_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS idx_d4u_flow_customer_staging_crm_id
      ON public.d4u_flow_customer_staging (crm_id) WHERE crm_id IS NOT NULL`)
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_flow_customer_email (
      id text PRIMARY KEY CHECK (id ~ '^FCE_[0-9A-F]{32}$'),
      flow_cus_id text NOT NULL REFERENCES public.d4u_flow_customer_staging(flow_cus_id) ON DELETE CASCADE,
      crm_id text,
      email_normalized text NOT NULL CHECK (email_normalized <> '' AND email_normalized = lower(btrim(email_normalized))),
      linked_customer_id text,
      email_status text NOT NULL DEFAULT 'active'
        CHECK (email_status IN ('active','conflict_multi_cus','hold_overflow','revoked')),
      is_primary boolean NOT NULL DEFAULT false,
      source text NOT NULL DEFAULT 'flow_sync' CHECK (source IN ('flow_sync','admin_manual')),
      snapshot_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (flow_cus_id,email_normalized)
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_customer_email_active_lookup
      ON public.d4u_flow_customer_email (email_normalized) WHERE email_status = 'active'`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_customer_email_crm_id
      ON public.d4u_flow_customer_email (crm_id) WHERE crm_id IS NOT NULL`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_customer_email_linked_customer
      ON public.d4u_flow_customer_email (linked_customer_id) WHERE linked_customer_id IS NOT NULL`)
    // Also index negative decisions to guard against stale automatic links and manual collisions.
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_customer_email_blocked
      ON public.d4u_flow_customer_email (email_normalized) WHERE email_status <> 'active'`)
    this.addSql('ALTER TABLE public.d4u_flow_order_staging ADD COLUMN IF NOT EXISTS crm_id text')
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_staging_crm_id
      ON public.d4u_flow_order_staging (crm_id) WHERE crm_id IS NOT NULL`)
  }

  override async down() {
    // A code rollback must preserve the mirror, audit history and manual grants.
  }
}
