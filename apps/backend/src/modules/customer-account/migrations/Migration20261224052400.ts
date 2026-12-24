import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261224052400 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_order_progress_link (
      id text PRIMARY KEY,
      token_hash text UNIQUE NOT NULL,
      customer_id text, customer_email text, customer_no text NOT NULL REFERENCES public.d4u_customer_profile(customer_no), crm_id text,
      currency_code text NOT NULL DEFAULT 'usd',
      short_code text, short_url text,
      expires_at timestamptz NOT NULL, revoked_at timestamptz,
      created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_order_progress_link_item (
      id text PRIMARY KEY,
      link_id text NOT NULL REFERENCES public.d4u_order_progress_link(id) ON DELETE CASCADE,
      order_id text NOT NULL REFERENCES public.d4u_order(id) ON DELETE RESTRICT,
      order_no text NOT NULL,
      paid_at_issue bigint NOT NULL CHECK (paid_at_issue >= 0),
      focus_stage text CHECK (focus_stage IN ('sketch','cad','wax','casting')),
      milestone_label text,
      next_amount_cents integer NOT NULL CHECK (next_amount_cents BETWEEN 0 AND 100000000),
      sort_order integer NOT NULL DEFAULT 0,
      confirmed_at timestamptz, payment_card_id text, payment_card_token text, paid_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(link_id, order_id)
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_order_progress_confirm_batch (
      id text PRIMARY KEY,
      link_id text NOT NULL REFERENCES public.d4u_order_progress_link(id) ON DELETE CASCADE,
      item_ids_key text NOT NULL, payment_card_id text NOT NULL, payment_card_token text NOT NULL,
      total_amount_cents integer NOT NULL CHECK (total_amount_cents > 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(link_id, item_ids_key)
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_progress_created ON public.d4u_order_progress_link(created_at DESC,id)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_progress_card ON public.d4u_order_progress_link_item(payment_card_id) WHERE payment_card_id IS NOT NULL`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_progress_order ON public.d4u_order_progress_link_item(order_id)`)
  }

  override async down() {
    // Preserve issued credentials, payment associations and revocations.
  }
}
