// Installed by the storefront checkout module, shared by all payment paths.
export const fundsTables = ['d4u_payment_refund_guard','d4u_payment_gateway_evidence']
export const fundsSchema = [
  `CREATE TABLE IF NOT EXISTS d4u_payment_refund_guard (
    business_env text NOT NULL, request_key text NOT NULL, capture_id text NOT NULL, session_id text NOT NULL,
    amount_minor bigint NOT NULL CONSTRAINT chk_refund_guard_amount CHECK (amount_minor > 0), currency_code text NOT NULL,
    status text NOT NULL CONSTRAINT chk_refund_guard_status CHECK (status IN ('in_progress','succeeded','failed_confirmed','pending_reconciliation')),
    psp_refund_id text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (business_env,request_key), CONSTRAINT uq_refund_guard_psp UNIQUE (business_env,psp_refund_id))`,
  'CREATE INDEX IF NOT EXISTS idx_refund_guard_capture ON d4u_payment_refund_guard (business_env,capture_id,status)',
  `CREATE TABLE IF NOT EXISTS d4u_payment_gateway_evidence (
    business_env text NOT NULL, gateway_family text NOT NULL CONSTRAINT chk_gateway_family CHECK (gateway_family IN ('ocean','paypal')),
    psp_transaction_id text NOT NULL, target_type text NOT NULL CONSTRAINT chk_gateway_target CHECK (target_type IN ('storefront_checkout','invoice','custom_order')),
    target_ref text NOT NULL, session_id text NOT NULL, amount_minor bigint NOT NULL CONSTRAINT chk_gateway_amount CHECK (amount_minor > 0),
    currency_code text NOT NULL, allocation_status text NOT NULL CONSTRAINT chk_gateway_status CHECK (allocation_status IN
      ('allocated','unallocated_extra_capture','manual_resolution_required','resolved')),
    note text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (business_env,gateway_family,psp_transaction_id))`,
  // A custom order may have many legitimate tranches. Its intent owns the allocation.
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_gateway_paid_target ON d4u_payment_gateway_evidence
    (business_env,target_type,target_ref) WHERE target_type <> 'custom_order' AND allocation_status IN ('allocated','manual_resolution_required')`,
  'CREATE INDEX IF NOT EXISTS idx_gateway_session ON d4u_payment_gateway_evidence (session_id,allocation_status)',
  'CREATE INDEX IF NOT EXISTS idx_gateway_anomalies ON d4u_payment_gateway_evidence (business_env,allocation_status,created_at)',
]
