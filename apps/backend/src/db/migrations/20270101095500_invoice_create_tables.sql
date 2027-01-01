-- Step 3A: Native PostgreSQL invoice ledger (integer cents, zero Medusa dependency)
-- Strictly additive & idempotent: zero DROP TABLE, zero DROP TRIGGER.
-- All money fields are stored in integer minor units (USD cents).

CREATE SEQUENCE IF NOT EXISTS public.order_display_id_seq START WITH 210000 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS public.d4u_invoice (
  id text PRIMARY KEY CHECK (starts_with(id, 'inv_') AND length(id) BETWEEN 16 AND 64),
  business_env text NOT NULL CHECK (business_env IN ('test', 'production')),
  display_id bigint NOT NULL CHECK (display_id > 0),
  payment_target_id text NOT NULL CHECK (btrim(payment_target_id) <> ''),
  access_token text NOT NULL CHECK (access_token ~ '^[a-f0-9]{64}$'),

  -- Lifecycle & money (strict integer cents)
  status text NOT NULL DEFAULT 'unpaid'
    CHECK (status IN ('unpaid', 'paid', 'canceled', 'refunded')),
  currency_code text NOT NULL DEFAULT 'usd' CHECK (currency_code = 'usd'),
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 100000000),
  captured_cents bigint NOT NULL DEFAULT 0 CHECK (captured_cents >= 0),
  refunded_cents bigint NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0 AND refunded_cents <= captured_cents),

  -- Origin & links
  origin text NOT NULL DEFAULT 'manual'
    CHECK (origin IN ('manual', 'crm', 'woo_mobile', 'woo_migrated')),
  created_by text NOT NULL CHECK (btrim(created_by) <> ''),
  owner_customer_id text,
  target_order_id text,

  -- Contact & notification state (optimistic concurrency via contact_version)
  recipient_email text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  customer_note text NOT NULL DEFAULT '' CHECK (length(customer_note) <= 2000),
  invoice_email_enabled boolean NOT NULL DEFAULT false,
  contact_version integer NOT NULL DEFAULT 0 CHECK (contact_version >= 0),
  contact_updated_by text,
  contact_updated_at timestamptz,

  -- Payment selection & Oceanpayment $1,000 limit exemption
  payment_provider text,
  payment_version integer NOT NULL DEFAULT 0 CHECK (payment_version >= 0),
  no_ocean_limit boolean NOT NULL DEFAULT false,
  ocean_limit_changed_by text,
  ocean_limit_changed_at timestamptz,

  -- Creation idempotency (matches sha256(actor + ':' + requestId))
  request_key text NOT NULL CHECK (request_key ~ '^[a-f0-9]{64}$'),
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),

  -- Immutable settlement snapshot (populated atomically inside InvoiceAdapter.fulfill)
  paid_intent_id text,
  paid_at timestamptz,
  paid_time_basis text CHECK (
    paid_time_basis IS NULL OR paid_time_basis IN ('receipt_received_at', 'payment_captured_at')
  ),
  held_at timestamptz,
  completed_at timestamptz,
  paid_provider_id text,
  paid_channel text CHECK (
    paid_channel IS NULL OR paid_channel IN ('paypal', 'ocean_card', 'applepay_hosted', 'klarna', 'afterpay')
  ),
  paid_transaction_id text,
  paid_paypal_order_id text,
  paid_gateway_order_no text,
  payer_email text,
  shipping_address_json jsonb,
  billing_address_json jsonb,

  -- Void metadata
  canceled_at timestamptz,
  canceled_by text,

  -- Indexed compatibility columns for Woo Mobile / CRM / Woo Bill (P0 protected contracts)
  woo_mobile_staff_id text,
  woo_mobile_draft_id text,
  woo_bill_number text,
  crm_ref text,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- Optimistic lock & timestamps
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,

  -- Domain invariants
  CHECK (status <> 'paid' OR (
    paid_intent_id IS NOT NULL AND paid_at IS NOT NULL AND paid_provider_id IS NOT NULL
    AND paid_transaction_id IS NOT NULL AND captured_cents >= amount_cents
  )),
  CHECK (status <> 'canceled' OR (canceled_at IS NOT NULL AND captured_cents = 0)),
  CHECK (status <> 'refunded' OR (captured_cents > 0 AND refunded_cents >= captured_cents)),
  CHECK (paid_intent_id IS NULL OR captured_cents > 0)
);

-- Conditional foreign keys so empty-DB sql:migrate smoke succeeds while full schemas enforce FK integrity.
DO $$
BEGIN
  IF to_regclass('public.d4u_order') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_d4u_invoice_target_order') THEN
    ALTER TABLE public.d4u_invoice
      ADD CONSTRAINT fk_d4u_invoice_target_order
      FOREIGN KEY (target_order_id) REFERENCES public.d4u_order(id) ON DELETE RESTRICT;
  END IF;

  IF to_regclass('public.d4u_payment_intent') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_d4u_invoice_paid_intent') THEN
    ALTER TABLE public.d4u_invoice
      ADD CONSTRAINT fk_d4u_invoice_paid_intent
      FOREIGN KEY (paid_intent_id) REFERENCES public.d4u_payment_intent(id) ON DELETE RESTRICT;
  END IF;
END $$;

-- Uniqueness & fast lookup indexes
CREATE UNIQUE INDEX IF NOT EXISTS uq_d4u_invoice_display_id
  ON public.d4u_invoice (display_id) WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_d4u_invoice_payment_target_id
  ON public.d4u_invoice (payment_target_id) WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_d4u_invoice_request_key
  ON public.d4u_invoice (business_env, request_key) WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_d4u_invoice_paid_intent
  ON public.d4u_invoice (paid_intent_id) WHERE paid_intent_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_d4u_invoice_woo_bill_number
  ON public.d4u_invoice (woo_bill_number) WHERE woo_bill_number IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_d4u_invoice_env_created
  ON public.d4u_invoice (business_env, created_at DESC, display_id DESC) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_d4u_invoice_env_paid
  ON public.d4u_invoice (business_env, paid_at DESC, display_id DESC)
  WHERE deleted_at IS NULL AND paid_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_d4u_invoice_created_by
  ON public.d4u_invoice (business_env, created_by, created_at DESC) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_d4u_invoice_woo_mobile_staff
  ON public.d4u_invoice (woo_mobile_staff_id, created_at DESC)
  WHERE woo_mobile_staff_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_d4u_invoice_target_order
  ON public.d4u_invoice (target_order_id) WHERE target_order_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_d4u_invoice_tx
  ON public.d4u_invoice (business_env, paid_transaction_id) WHERE paid_transaction_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_d4u_invoice_updated
  ON public.d4u_invoice (business_env, updated_at DESC) WHERE deleted_at IS NULL;

-- Normalized line items (1..30 items per invoice, integer cents)
CREATE TABLE IF NOT EXISTS public.d4u_invoice_item (
  id text PRIMARY KEY CHECK (starts_with(id, 'invi_')),
  invoice_id text NOT NULL REFERENCES public.d4u_invoice(id) ON DELETE RESTRICT,
  sort_order smallint NOT NULL CHECK (sort_order >= 0),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  unit_price_cents bigint NOT NULL CHECK (unit_price_cents BETWEEN 1 AND 100000000),
  line_total_cents bigint GENERATED ALWAYS AS (unit_price_cents * quantity) STORED,
  thumbnail text CHECK (thumbnail IS NULL OR thumbnail ~ '^https://[^[:space:]]+$'),
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (invoice_id, sort_order)
);

CREATE INDEX IF NOT EXISTS idx_d4u_invoice_item_invoice
  ON public.d4u_invoice_item (invoice_id, sort_order);

-- Independent manual refund ledger for standalone d4u_invoice (bookkeeping only; NEVER calls PSP refund APIs)
CREATE TABLE IF NOT EXISTS public.d4u_invoice_refund (
  id text PRIMARY KEY CHECK (starts_with(id, 'invr_') AND length(id) BETWEEN 16 AND 64),
  business_env text NOT NULL CHECK (business_env IN ('test', 'production')),
  invoice_id text NOT NULL REFERENCES public.d4u_invoice(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL CHECK (btrim(idempotency_key) <> ''),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 100000000),
  refund_channel text NOT NULL CHECK (btrim(refund_channel) <> ''),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 1000),
  external_refund_ref text,
  recorded_by text NOT NULL CHECK (btrim(recorded_by) <> ''),
  refunded_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_env, invoice_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_d4u_invoice_refund_invoice
  ON public.d4u_invoice_refund (invoice_id, refunded_at DESC, id DESC);

-- Ensure audit table supports optional invoice_id lookup alongside invoice_number when provisioned
DO $$
BEGIN
  IF to_regclass('public.d4u_invoice_audit') IS NOT NULL THEN
    ALTER TABLE public.d4u_invoice_audit
      ADD COLUMN IF NOT EXISTS invoice_id text;
    CREATE INDEX IF NOT EXISTS idx_d4u_invoice_audit_invoice_id
      ON public.d4u_invoice_audit (invoice_id, occurred_at DESC, id DESC)
      WHERE invoice_id IS NOT NULL;
  END IF;
END $$;
