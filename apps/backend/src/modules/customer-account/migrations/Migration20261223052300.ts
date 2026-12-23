import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261223052300 extends Migration {
  override async up() {
    this.addSql('CREATE SEQUENCE IF NOT EXISTS public.d4u_customer_no_seq AS BIGINT START WITH 1 INCREMENT BY 1')
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_customer_profile (
      customer_no text PRIMARY KEY CHECK (btrim(customer_no) <> '' AND customer_no = upper(btrim(customer_no))),
      crm_id text,
      primary_medusa_customer_id text,
      merged_into_customer_no text REFERENCES public.d4u_customer_profile(customer_no),
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','hold','merged')),
      display_name text, phone text, contact_channel text, audit_status text NOT NULL DEFAULT 'ok',
      source text NOT NULL DEFAULT 'website' CHECK (source IN ('website','legacy_flow_migration','admin_manual')),
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK (merged_into_customer_no IS NULL OR merged_into_customer_no <> customer_no),
      CHECK ((status = 'merged') = (merged_into_customer_no IS NOT NULL))
    )`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS idx_d4u_customer_profile_crm
      ON public.d4u_customer_profile(crm_id) WHERE crm_id IS NOT NULL AND status <> 'merged'`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS idx_d4u_customer_profile_primary
      ON public.d4u_customer_profile(primary_medusa_customer_id)
      WHERE primary_medusa_customer_id IS NOT NULL AND status = 'active'`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_customer_profile_parent
      ON public.d4u_customer_profile(merged_into_customer_no) WHERE merged_into_customer_no IS NOT NULL`)
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_customer_identity (
      id text PRIMARY KEY CHECK (id ~ '^CID_[0-9A-F]{32}$'),
      customer_no text NOT NULL REFERENCES public.d4u_customer_profile(customer_no) ON DELETE RESTRICT,
      email_normalized text NOT NULL CHECK (email_normalized = lower(btrim(email_normalized)) AND email_normalized <> ''),
      medusa_customer_id text,
      is_primary boolean NOT NULL DEFAULT false,
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','conflict','hold','revoked')),
      verified_at timestamptz, source text NOT NULL DEFAULT 'website_auth', source_id text, snapshot_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (customer_no,email_normalized)
    )`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS idx_d4u_customer_identity_active_email
      ON public.d4u_customer_identity(email_normalized) WHERE status = 'active'`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS idx_d4u_customer_identity_active_medusa
      ON public.d4u_customer_identity(medusa_customer_id) WHERE medusa_customer_id IS NOT NULL AND status = 'active'`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS idx_d4u_customer_identity_active_primary
      ON public.d4u_customer_identity(customer_no) WHERE is_primary = true AND status = 'active'`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_customer_identity_blocked
      ON public.d4u_customer_identity(email_normalized) WHERE status <> 'active'`)
    // Status-agnostic lookups distinguish absent mailboxes from explicit denials.
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_customer_identity_email
      ON public.d4u_customer_identity(email_normalized)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_customer_identity_medusa
      ON public.d4u_customer_identity(medusa_customer_id) WHERE medusa_customer_id IS NOT NULL`)
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_customer_merge_log (
      id text PRIMARY KEY, request_id text NOT NULL UNIQUE,
      from_customer_no text NOT NULL, to_customer_no text NOT NULL,
      actor_id text NOT NULL, reason text NOT NULL, evidence_ref text,
      moved_identities_count integer NOT NULL DEFAULT 0, before_json jsonb NOT NULL, after_json jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (from_customer_no <> to_customer_no)
    )`)
  }

  override async down() {
    // Customer numbers, identity decisions and audit evidence survive code rollback.
  }
}
