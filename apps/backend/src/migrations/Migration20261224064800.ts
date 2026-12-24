import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261224064800 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_order_progress_queue (
      order_id text PRIMARY KEY REFERENCES public.d4u_order(id) ON DELETE RESTRICT,
      customer_no text NOT NULL,
      notify_bucket text NOT NULL CHECK (notify_bucket IN ('sketch','cad','wax','casting','finished')),
      stage_version_id text, version_no integer NOT NULL DEFAULT 1 CHECK (version_no >= 1),
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','notified','confirmed','dismissed')),
      trigger_source text NOT NULL DEFAULT 'stage_media_commit',
      latest_media_at timestamptz, latest_link_id text, notified_at timestamptz, confirmed_at timestamptz,
      dismissed_at timestamptz, dismissed_by text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_progress_queue_status
      ON public.d4u_order_progress_queue(status,notify_bucket,latest_media_at DESC)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_progress_queue_customer
      ON public.d4u_order_progress_queue(customer_no,status)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_d4u_progress_queue_link
      ON public.d4u_order_progress_queue(latest_link_id) WHERE status='notified'`)
    // Keep the original offer and paid_at_issue intact when a card is repriced.
    // Legacy allocations fall back to next_amount_cents and paid_at_issue.
    this.addSql(`ALTER TABLE public.d4u_order_progress_link_item
      ADD COLUMN IF NOT EXISTS issued_amount_cents integer CHECK (issued_amount_cents BETWEEN 0 AND 100000000),
      ADD COLUMN IF NOT EXISTS card_paid_cents bigint CHECK (card_paid_cents >= 0)`)
    this.addSql(`DO $migration$
      DECLARE old_check text;
      BEGIN
        FOR old_check IN SELECT conname FROM pg_constraint
          WHERE conrelid='public.d4u_order_progress_link_item'::regclass AND contype='c'
            AND pg_get_constraintdef(oid) LIKE '%focus_stage%'
            AND pg_get_constraintdef(oid) LIKE '%casting%'
            AND pg_get_constraintdef(oid) NOT LIKE '%finished%'
        LOOP
          EXECUTE format('ALTER TABLE public.d4u_order_progress_link_item DROP CONSTRAINT IF EXISTS %I',old_check);
          EXECUTE format('ALTER TABLE public.d4u_order_progress_link_item ADD CONSTRAINT %I
            CHECK (focus_stage IN (''sketch'',''cad'',''wax'',''casting'',''finished''))',old_check);
        END LOOP;
      END $migration$`)
  }

  override async down() {
    // Keep notifications, active link terms and settlement evidence on rollback.
  }
}
