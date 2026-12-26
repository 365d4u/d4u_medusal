import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261226180900 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_pds_sync_state (
      drive_id text PRIMARY KEY CHECK (drive_id IN ('1070','1040')),
      last_scanned_at timestamptz, status text NOT NULL DEFAULT 'idle',
      scanned_count integer NOT NULL DEFAULT 0, committed_count integer NOT NULL DEFAULT 0,
      last_error text, updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_pds_media_file (
      drive_id text NOT NULL CHECK (drive_id IN ('1070','1040')), pds_file_id text NOT NULL,
      order_no text NOT NULL, stage_bucket text NOT NULL CHECK(stage_bucket IN ('sketch','cad','wax','casting','finished')),
      pds_revision_id text, pds_sha1 text NOT NULL CHECK(pds_sha1 ~ '^[0-9a-f]{40}$'),
      original_name text NOT NULL, version_hint text, source_created_at timestamptz, source_updated_at timestamptz,
      media_kind text NOT NULL CHECK(media_kind IN ('image','video')),
      r2_key text, r2_sha256 text, bytes bigint, width integer, height integer, duration_ms bigint,
      retries integer NOT NULL DEFAULT 0, processor_job_id text, processor_slot integer CHECK(processor_slot BETWEEN 0 AND 2),
      stage_media_id text UNIQUE, committed_url text, committed_stamp text, generation uuid NOT NULL DEFAULT gen_random_uuid(),
      status text NOT NULL CHECK(status IN ('pending','processing','processed','committed','skipped_protected',
        'skipped_ineligible','needs_review','failed')), last_error text, updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(drive_id,pds_file_id)
    )`)
    this.addSql('CREATE INDEX IF NOT EXISTS idx_pds_stage ON public.d4u_pds_media_file(order_no,stage_bucket,status)')
  }
  override async down() {
    // Preserve receipts and overwrite identities across a worker rollback.
  }
}
