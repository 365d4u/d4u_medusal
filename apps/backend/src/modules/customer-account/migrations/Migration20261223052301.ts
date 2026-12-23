import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261223052301 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_order_daily_seq (
      order_date text PRIMARY KEY CHECK (order_date ~ '^[0-9]{6}$'),
      last_seq integer NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    // Numeric intermediates avoid bigint overflow. div computes exact half-up
    // rounding, including for values just below the half-basis-point boundary.
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_order (
      id text PRIMARY KEY,
      order_no text NOT NULL CHECK (btrim(order_no) <> ''),
      legacy_order_no text,
      customer_no text REFERENCES public.d4u_customer_profile(customer_no) ON DELETE RESTRICT,
      medusa_order_id text,
      origin text NOT NULL CHECK (origin IN ('website_checkout','website_admin','crm_api','legacy_flow','legacy_custom')),
      fulfillment_mode text NOT NULL DEFAULT 'standard' CHECK (fulfillment_mode IN ('standard','bespoke')),
      title text NOT NULL, status text NOT NULL DEFAULT 'draft', preview_url text,
      currency_code text NOT NULL DEFAULT 'usd', minor_digits smallint NOT NULL DEFAULT 2,
      product_total_cents bigint CHECK (product_total_cents >= 0),
      shipping_fee_cents bigint NOT NULL DEFAULT 0 CHECK (shipping_fee_cents >= 0),
      adjustment_cents bigint NOT NULL DEFAULT 0,
      grand_total_cents bigint CHECK (grand_total_cents >= 0),
      total_paid_cents bigint NOT NULL DEFAULT 0 CHECK (total_paid_cents >= 0),
      paid_ratio_bps integer GENERATED ALWAYS AS (CASE WHEN product_total_cents > 0 THEN
        div(total_paid_cents::numeric * 20000 + product_total_cents, product_total_cents::numeric * 2)::integer END) STORED,
      threshold_policy_code text, threshold_policy_snapshot_json jsonb, custom_stage_thresholds_json jsonb,
      current_stage text, sketch_at timestamptz, cad_at timestamptz, production_at timestamptz,
      ready_at timestamptz, shipping_at timestamptz, delivered_at timestamptz,
      spec_json jsonb, detail_json jsonb, shipping_carrier text, tracking_number text, tracking_url text,
      is_test boolean NOT NULL DEFAULT false, version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    )`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS idx_d4u_order_canonical_no
      ON public.d4u_order (upper(btrim(order_no))) WHERE origin <> 'legacy_flow' AND deleted_at IS NULL`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS idx_d4u_order_medusa
      ON public.d4u_order (medusa_order_id) WHERE medusa_order_id IS NOT NULL`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_order_customer
      ON public.d4u_order (customer_no, created_at DESC, id)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_order_no ON public.d4u_order (upper(btrim(order_no)))`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_order_legacy_no
      ON public.d4u_order (upper(btrim(legacy_order_no))) WHERE legacy_order_no IS NOT NULL`)
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_order_source (
      id text PRIMARY KEY,
      source_system text NOT NULL CHECK (source_system IN ('flow_staging','legacy_custom_order','medusa_native','website')),
      source_key text NOT NULL, order_id text NOT NULL REFERENCES public.d4u_order(id) ON DELETE RESTRICT,
      legacy_id text, legacy_order_no text, snapshot_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (source_system,source_key)
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_order_source_order ON public.d4u_order_source (order_id)`)
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_order_stage_media (
      id text PRIMARY KEY, order_id text REFERENCES public.d4u_order(id) ON DELETE SET NULL,
      legacy_staging_id text, order_no text NOT NULL, source_system text NOT NULL, source_report_id text NOT NULL,
      gallery_kind text NOT NULL CHECK (gallery_kind IN ('sketch','cad','wax','casting','polish','finished','additional')),
      media_type text NOT NULL CHECK (media_type IN ('image','video')),
      media_role text CHECK (media_role IN ('orig','crop','video')),
      media_url text NOT NULL CHECK (
        length(media_url) <= 2048 AND media_url LIKE 'https://img.3654u.top/_%'
        AND strpos(media_url,chr(63)) = 0 AND strpos(media_url,'#') = 0 AND strpos(media_url,chr(92)) = 0
        AND media_url !~ '[[:space:][:cntrl:]\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
        AND CASE WHEN media_type = 'video' THEN media_url ~* '[.](mp4|mov|m4v|webm)$'
                 ELSE media_url ~* '[.](jpg|jpeg|png|webp|gif|avif)$' END
      ),
      crop_index integer,
      sort_order integer NOT NULL DEFAULT 0,
      is_visible boolean NOT NULL DEFAULT true,
      captured_at timestamptz,
      snapshot_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (source_system,source_report_id)
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_order_media_visible
      ON public.d4u_order_stage_media (order_id,is_visible)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_order_media_no
      ON public.d4u_order_stage_media (upper(btrim(order_no)))`)
  }

  override async down() {
    // Preserve issued numbers, orders, lineage and visibility decisions on rollback.
  }
}
