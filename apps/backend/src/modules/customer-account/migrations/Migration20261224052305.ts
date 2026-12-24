import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261224052305 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_order_stage_version (
      id text PRIMARY KEY CHECK (id ~ '^OSV_[0-9A-F]{32}$'),
      order_id text NOT NULL REFERENCES public.d4u_order(id) ON DELETE RESTRICT,
      stage_bucket text NOT NULL CHECK (stage_bucket IN ('sketch','cad','wax','casting','finished')),
      version_no integer NOT NULL CHECK (version_no >= 1),
      revision_note text, created_by text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (order_id,stage_bucket,version_no)
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_order_stage_version_latest
      ON public.d4u_order_stage_version (order_id,stage_bucket,version_no DESC)`)
    // The original media_url CHECK already accepts the public order-media path and all upload formats.
    this.addSql(`ALTER TABLE public.d4u_order_stage_media
      ADD COLUMN IF NOT EXISTS version_no integer NOT NULL DEFAULT 1 CHECK (version_no >= 1),
      ADD COLUMN IF NOT EXISTS stage_version_id text REFERENCES public.d4u_order_stage_version(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS uploaded_by text`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_order_stage_media_version
      ON public.d4u_order_stage_media (order_id,gallery_kind,version_no DESC,sort_order ASC)`)
  }

  override async down() {
    // Rollback keeps all uploads, version references and revision history.
  }
}
