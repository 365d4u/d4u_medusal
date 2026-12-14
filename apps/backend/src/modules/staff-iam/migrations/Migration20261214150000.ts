import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261214150000 extends Migration {
  async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_iam_login_state (
      state_hash text PRIMARY KEY, tx_hash text NOT NULL, code_verifier_enc text NOT NULL,
      nonce text NOT NULL, return_to text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL, consumed_at timestamptz
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS staff_iam_state_expiry ON d4u_staff_iam_login_state(expires_at)`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_iam_binding (
      id text PRIMARY KEY, issuer text NOT NULL, subject text NOT NULL, user_id text,
      upstream_provider text, upstream_subject text, display_name text NOT NULL, email text, avatar_url text,
      last_login_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(issuer,subject)
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_iam_session (
      id text PRIMARY KEY, session_token_hash text UNIQUE NOT NULL, issuer text NOT NULL,
      subject text NOT NULL, iam_session_id text NOT NULL, client_id text NOT NULL, user_id text NOT NULL,
      access_token_enc text, refresh_token_enc text, scopes_json jsonb NOT NULL,
      expires_at timestamptz NOT NULL, revoked_at timestamptz, revoked_reason text,
      last_validated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(), CHECK (access_token_enc IS NOT NULL OR revoked_at IS NOT NULL)
    )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS staff_iam_session_sid ON d4u_staff_iam_session(issuer,iam_session_id)`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_iam_revoked_session (
      issuer text NOT NULL, iam_session_id text NOT NULL, revoked_at timestamptz NOT NULL DEFAULT now(),
      source text NOT NULL, PRIMARY KEY(issuer,iam_session_id)
    )`)
  }

  async down() {
    // Keep identity history and revocation tombstones across rollbacks.
  }
}
