import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261216210000 extends Migration {
  async up() {
    this.addSql(`ALTER TABLE d4u_staff_iam_login_state
      ADD COLUMN IF NOT EXISTS target text NOT NULL DEFAULT 'medusa_admin',
      ADD COLUMN IF NOT EXISTS console_tx_hash text`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_iam_console_handoff (
      code_hash text PRIMARY KEY, sid_enc text NOT NULL, console_tx_hash text NOT NULL,
      return_to text NOT NULL, max_age_ms bigint NOT NULL, expires_at timestamptz NOT NULL,
      consumed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS staff_iam_console_handoff_expiry
      ON d4u_staff_iam_console_handoff(expires_at)`)
  }

  async down() {
    // Older workers ignore the additive schema. Preserve in-flight state across rollbacks.
  }
}
