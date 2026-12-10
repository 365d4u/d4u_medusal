export const accountSchemaV8 = [
  `CREATE TABLE d4u_customer_credential_state (
    customer_id text PRIMARY KEY, password_verified_source text NOT NULL DEFAULT 'none',
    password_verified_at timestamptz, wp_password_retired_at timestamptz, session_version integer NOT NULL DEFAULT 1,
    tokens_revoked_before timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz, CONSTRAINT chk_customer_password_source CHECK (password_verified_source IN ('none','account_verified','wp_imported')))`,
  `CREATE TABLE d4u_customer_auth_mail_outbox (
    id text PRIMARY KEY, purpose text NOT NULL, email_normalized text NOT NULL, payload_ciphertext text,
    status text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0, max_attempts integer NOT NULL DEFAULT 3,
    next_retry_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, sent_at timestamptz, last_error_code text,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
    CONSTRAINT chk_customer_mail_purpose CHECK (purpose IN ('login','password_reset','set_password')),
    CONSTRAINT chk_customer_mail_status CHECK (status IN ('pending','sending','sent','failed','expired')))`,
  'CREATE INDEX idx_customer_mail_due ON d4u_customer_auth_mail_outbox (status, next_retry_at)',
  'CREATE INDEX idx_customer_mail_expiry ON d4u_customer_auth_mail_outbox (expires_at)',
  `ALTER TABLE d4u_customer_refresh_session ADD COLUMN device_id_hash text,
    ADD COLUMN rotation_receipt_ciphertext text, ADD COLUMN rotation_grace_until timestamptz`,
  'CREATE INDEX idx_customer_refresh_receipt_due ON d4u_customer_refresh_session (rotation_grace_until) WHERE rotation_grace_until IS NOT NULL',
]
