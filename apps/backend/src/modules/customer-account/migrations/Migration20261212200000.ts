import { Migration } from '@medusajs/framework/mikro-orm/migrations'

const challenges = 'd4u_customer_google_challenge'
const archive = 'd4u_v10_google_challenge_rollback'
const mail = 'd4u_customer_auth_mail_outbox'
const statuses = "'pending','sending','sent','failed','expired'"
const check = (allowed: string) => `ALTER TABLE ${mail} DROP CONSTRAINT IF EXISTS chk_customer_mail_status,
  ADD CONSTRAINT chk_customer_mail_status CHECK (status IN (${allowed}))`

// Run after V8. Only digests are stored. The rollback keeps even outstanding
// challenges and represents skipped mail using a reversible V8 terminal state.
export class Migration20261212200000 extends Migration {
  override async up() {
    this.addSql(`ALTER TABLE IF EXISTS ${archive} RENAME TO ${challenges}`)
    this.addSql(`CREATE TABLE IF NOT EXISTS ${challenges} (
      token_hash text PRIMARY KEY, nonce_hash text NOT NULL, pending_id_token_hash text,
      expires_at timestamptz NOT NULL, consumed_at timestamptz)`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_customer_google_expiry ON ${challenges} (expires_at)`)
    this.addSql(check(statuses + ",'skipped'"))
    this.addSql(`UPDATE ${mail} SET status='skipped',last_error_code=NULL
      WHERE status='expired' AND last_error_code='V10_SKIPPED'`)
  }
  override async down() {
    this.addSql(`ALTER TABLE IF EXISTS ${challenges} RENAME TO ${archive}`)
    this.addSql(`LOCK TABLE ${mail} IN ACCESS EXCLUSIVE MODE`)
    this.addSql(`UPDATE ${mail} SET status='expired',last_error_code='V10_SKIPPED' WHERE status='skipped'`)
    this.addSql(check(statuses))
  }
}
