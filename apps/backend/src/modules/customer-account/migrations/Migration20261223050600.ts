import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261223050600 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_flow_order_stage_media (
      id text PRIMARY KEY,
      staging_id text REFERENCES public.d4u_flow_order_staging(id) ON DELETE SET NULL,
      flow_product_no text NOT NULL CHECK (flow_product_no <> '' AND flow_product_no = upper(btrim(flow_product_no))),
      source_system text NOT NULL DEFAULT 'croper',
      source_report_id text NOT NULL,
      gallery_kind text NOT NULL CHECK (gallery_kind IN ('sketch','cad','wax','casting','polish','finished','additional')),
      media_type text NOT NULL CHECK (media_type IN ('image','video')),
      media_role text NOT NULL DEFAULT 'orig' CHECK (media_role IN ('orig','crop','video')),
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
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_stage_media_product_visible
      ON public.d4u_flow_order_stage_media (flow_product_no, gallery_kind, sort_order, id) WHERE is_visible = true`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_stage_media_staging
      ON public.d4u_flow_order_stage_media (staging_id)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_flow_stage_media_product_no
      ON public.d4u_flow_order_stage_media (flow_product_no)`)
  }

  override async down() {
    // Preserve imported media and visibility decisions across a code rollback.
  }
}
