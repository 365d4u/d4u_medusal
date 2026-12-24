import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261225021500 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_flow_sync_state (
      stream_key text PRIMARY KEY, cursor_ts timestamptz, cursor_text text, cursor_bigint bigint,
      last_run_at timestamptz, last_success_at timestamptz, consecutive_failures integer NOT NULL DEFAULT 0,
      last_stats jsonb NOT NULL DEFAULT '{}'::jsonb, last_error text, updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_media_transfer_job (
      id text PRIMARY KEY, order_id text, order_no text NOT NULL,
      gallery_kind text NOT NULL DEFAULT 'finished' CHECK (gallery_kind IN ('sketch','cad','wax','casting','finished')),
      source_system text NOT NULL DEFAULT 'legacy_shipping_media', source_media_id text, source_url text NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','succeeded','failed','skipped')),
      attempts integer NOT NULL DEFAULT 0, next_retry_at timestamptz NOT NULL DEFAULT now(),
      r2_key text, public_url text, content_sha256 text, media_type text, bytes_raw bigint, bytes_compressed bigint,
      last_error text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz, UNIQUE(order_no,gallery_kind,source_url)
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_media_retry ON public.d4u_media_transfer_job(status,next_retry_at)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_media_order ON public.d4u_media_transfer_job(order_no,status)`)
  }

  override async down() {
    // Preserve checkpoints and transfer history on rollback.
  }
}
