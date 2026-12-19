// Executed by the incremental migration and the PGlite account fixture.
export const accountSchemaV7 = [
  `CREATE TABLE d4u_customer_auth_identity (
    id text PRIMARY KEY, customer_id text NOT NULL, provider text NOT NULL, provider_subject text NOT NULL,
    email_normalized text NOT NULL, email_verified boolean NOT NULL DEFAULT true,
    linked_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
    CONSTRAINT chk_customer_identity_provider CHECK (provider IN ('google','apple')))`,
  'CREATE INDEX idx_customer_identity_owner ON d4u_customer_auth_identity (customer_id)',
  `CREATE UNIQUE INDEX idx_customer_identity_subject ON d4u_customer_auth_identity (provider, provider_subject)
    WHERE deleted_at IS NULL`,

  `CREATE TABLE d4u_customer_auth_otp (
    id text PRIMARY KEY, email_normalized text NOT NULL, purpose text NOT NULL, code_hash text NOT NULL,
    attempt_count integer NOT NULL DEFAULT 0, max_attempts integer NOT NULL DEFAULT 5, expires_at timestamptz NOT NULL,
    consumed_at timestamptz, request_ip_hash text, created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
    CONSTRAINT chk_customer_otp_purpose CHECK (purpose IN ('login','password_reset','set_password')))`,
  'CREATE INDEX idx_customer_otp_lookup ON d4u_customer_auth_otp (email_normalized, purpose, created_at DESC)',

  `CREATE TABLE d4u_customer_refresh_session (
    id text PRIMARY KEY, customer_id text NOT NULL, family_id text NOT NULL, token_hash text NOT NULL,
    rotated_at timestamptz, revoked_at timestamptz, revoke_reason text, device_label text,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days', last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz)`,
  'CREATE INDEX idx_customer_refresh_family ON d4u_customer_refresh_session (family_id)',
  'CREATE INDEX idx_customer_refresh_owner ON d4u_customer_refresh_session (customer_id, revoked_at)',
  'CREATE UNIQUE INDEX idx_customer_refresh_hash ON d4u_customer_refresh_session (token_hash)',
]
