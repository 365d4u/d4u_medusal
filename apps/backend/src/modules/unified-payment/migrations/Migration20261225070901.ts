import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261225070901 extends Migration {
  override async up() {
    // Renaming the relation preserves its indexes, constraints and every debit on rollback.
    this.addSql(`ALTER TABLE IF EXISTS d4u_payment_intent_wave1_archive RENAME TO d4u_payment_intent`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_payment_intent (
      id text PRIMARY KEY CHECK (starts_with(id,'upi_')),
      business_env text NOT NULL, intent_no text NOT NULL UNIQUE CHECK (starts_with(intent_no,'d4u_pi_')),
      target_type text NOT NULL CHECK (target_type IN ('cart','invoice','payment_card','custom_order')),
      target_id text NOT NULL, target_display_ref text NOT NULL, target_revision text NOT NULL,
      resource_keys text[] NOT NULL, plan_json jsonb NOT NULL,
      customer_id text, owner_email text, payer_email text NOT NULL,
      channel text NOT NULL CHECK (channel IN ('paypal','ocean_card','applepay_hosted','klarna','afterpay')),
      provider_id text NOT NULL, amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
      currency_code text NOT NULL CHECK (currency_code ~ '^[a-z]{3}$'),
      status text NOT NULL DEFAULT 'created' CHECK (status IN ('created','awaiting_customer','capturing',
        'awaiting_clearing','captured_pending_fulfillment','settled','failed','cancelled','expired','manual_review_required')),
      clearing_kind text CHECK (clearing_kind IN ('ocean_80000','paypal_pending')), clearing_until timestamptz,
      authorized_at timestamptz, authorized_trade text,
      idempotency_key text NOT NULL, request_fingerprint text NOT NULL,
      provider_session_id text, provider_payment_id text, payment_config_version int NOT NULL,
      environment_config_json jsonb, gateway_session_json jsonb, verified_capture_json jsonb,
      capture_seq int NOT NULL DEFAULT 1, capture_lease_token text, capture_lease_until timestamptz,
      return_token_hash text, return_until timestamptz NOT NULL, capability_hash text NOT NULL,
      platform text NOT NULL, cancel_path text, action_ciphertext text,
      posting_collection_id text, posting_session_id text, fulfilled_order_id text, settlement_receipt_json jsonb,
      failure_code text, recovery_status text NOT NULL DEFAULT 'none', recovery_attempts int NOT NULL DEFAULT 0,
      recovery_lease_token text, recovery_lease_until timestamptz, next_recovery_at timestamptz,
      last_recovery_error text, version int NOT NULL DEFAULT 1,
      expires_at timestamptz NOT NULL, captured_at timestamptz, settled_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(business_env,intent_no), UNIQUE(business_env,target_type,target_id,idempotency_key),
      CHECK (status NOT IN ('captured_pending_fulfillment','settled') OR
        (captured_at IS NOT NULL AND provider_payment_id IS NOT NULL AND verified_capture_json IS NOT NULL)),
      CHECK (status <> 'settled' OR (settled_at IS NOT NULL AND settlement_receipt_json IS NOT NULL))
    )`)
    for (const definition of [
      "UNIQUE INDEX IF NOT EXISTS uq_upi_paid ON d4u_payment_intent(business_env,target_type,target_id) WHERE target_type<>'custom_order' AND status IN ('captured_pending_fulfillment','settled')",
      "UNIQUE INDEX IF NOT EXISTS uq_upi_open ON d4u_payment_intent(business_env,target_type,target_id) WHERE status IN ('created','awaiting_customer','capturing')",
      "UNIQUE INDEX IF NOT EXISTS uq_upi_return ON d4u_payment_intent(return_token_hash) WHERE return_token_hash IS NOT NULL",
      "UNIQUE INDEX IF NOT EXISTS uq_upi_session ON d4u_payment_intent(business_env,channel,provider_session_id) WHERE provider_session_id IS NOT NULL",
      "UNIQUE INDEX IF NOT EXISTS uq_upi_post ON d4u_payment_intent(posting_session_id) WHERE posting_session_id IS NOT NULL",
      "INDEX IF NOT EXISTS idx_upi_transaction ON d4u_payment_intent(business_env,channel,provider_payment_id)",
      "INDEX IF NOT EXISTS idx_upi_target ON d4u_payment_intent(business_env,target_type,target_id,created_at DESC)",
      "INDEX IF NOT EXISTS idx_upi_resources ON d4u_payment_intent USING gin(resource_keys)",
      "INDEX IF NOT EXISTS idx_upi_due ON d4u_payment_intent(business_env,next_recovery_at) WHERE status IN ('awaiting_clearing','capturing','captured_pending_fulfillment','awaiting_customer','created')",
      "INDEX IF NOT EXISTS idx_upi_review ON d4u_payment_intent(business_env,updated_at) WHERE status='manual_review_required'",
      "INDEX IF NOT EXISTS idx_upi_expiry ON d4u_payment_intent(business_env,expires_at) WHERE status IN ('created','awaiting_customer')",
    ]) this.addSql('CREATE '+definition)
  }

  override async down() {
    this.addSql('ALTER TABLE IF EXISTS d4u_payment_intent RENAME TO d4u_payment_intent_wave1_archive')
  }
}
