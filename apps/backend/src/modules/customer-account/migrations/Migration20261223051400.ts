import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261223051400 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_order_progress_link (
      id text PRIMARY KEY,
      token_hash text UNIQUE NOT NULL,
      flow_product_no text NOT NULL,
      focus_stage text CHECK (focus_stage IS NULL OR focus_stage IN
        ('sketch','cad','wax','casting','polish','finished','shipping','delivered')),
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      created_by text,
      created_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_order_progress_link_product_active
      ON public.d4u_order_progress_link (flow_product_no) WHERE revoked_at IS NULL`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_staging_normalized_product
      ON public.d4u_flow_order_staging (upper(btrim(flow_product_no)))`)
  }

  override async down() {
    // Preserve issued credentials and revocations across code rollbacks.
  }
}
