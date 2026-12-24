import type { ClientBase } from 'pg'

export class Migration20261224052401 {
  async up(db: ClientBase) {
    // ALTER takes the table lock before checking the constraint name, including concurrent upgrades.
    await db.query(`DO $migration$
    BEGIN
      ALTER TABLE public.d4u_short_link ADD COLUMN IF NOT EXISTS title text;
      IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.d4u_short_link'::regclass
          AND conname='d4u_short_link_custom_code_check') THEN
        ALTER TABLE public.d4u_short_link ADD CONSTRAINT d4u_short_link_custom_code_check
          CHECK (code ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{2,31}$');
        ALTER TABLE public.d4u_short_link DROP CONSTRAINT IF EXISTS d4u_short_link_code_check;
      END IF;
    END $migration$`)
  }

  async down() {
    // Retain titles and the wider code range so issued URLs survive a rollback.
  }
}
