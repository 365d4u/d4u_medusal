// Additive audit storage. No FK into a Medusa table or cascading history deletion.
export const eventSchemaV8 = [
  `CREATE TABLE IF NOT EXISTS d4u_payment_contact (
    business_env text NOT NULL, session_id text NOT NULL, collection_id text NOT NULL,
    target_type text NOT NULL CONSTRAINT chk_d4u_payment_contact_target_type CHECK (target_type IN ('invoice', 'cart', 'payment_card')), target_id text NOT NULL,
    provider_id text NOT NULL, payment_version text NOT NULL, contact_json jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(business_env,session_id)
  )`,
  `CREATE TABLE IF NOT EXISTS d4u_order_settlement (
    business_env text NOT NULL, order_id text NOT NULL, settlement_sequence integer NOT NULL DEFAULT 0
      CHECK(settlement_sequence>=0), was_due boolean NOT NULL DEFAULT true, updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(business_env,order_id)
  )`,
  `CREATE TABLE IF NOT EXISTS d4u_order_event (
    event_id text PRIMARY KEY, business_env text NOT NULL, order_id text NOT NULL, event_type text NOT NULL,
    cause_key text NOT NULL, occurred_at timestamptz NOT NULL, payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(business_env,order_id,event_type,cause_key)
  )`,
  `CREATE TABLE IF NOT EXISTS d4u_order_delivery (
    id text PRIMARY KEY, event_id text NOT NULL REFERENCES d4u_order_event(event_id),
    business_env text NOT NULL, target text NOT NULL CHECK(target IN ('webhook','amqp')), destination_hash text,
    state text NOT NULL CHECK(state IN ('held','pending','sending','sent','dead_letter','suppressed')),
    attempts integer NOT NULL DEFAULT 0, next_at timestamptz NOT NULL DEFAULT now(), lease text,
    last_error text, sent_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(event_id,target)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_order_delivery ON d4u_order_delivery(business_env,target,created_at,id)
    WHERE state IN ('pending','sending')`,
  `CREATE TABLE IF NOT EXISTS d4u_order_replay (
    id text PRIMARY KEY, delivery_id text NOT NULL REFERENCES d4u_order_delivery(id), actor_id text NOT NULL,
    business_env text NOT NULL, window_start timestamptz NOT NULL, window_end timestamptz NOT NULL,
    reason text NOT NULL, previous_state text NOT NULL, previous_error text, previous_attempts integer NOT NULL,
    previous_destination text, destination_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS d4u_notification_cursor (
    business_env text NOT NULL, job text NOT NULL, last_at timestamptz, last_id text,
    updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(business_env,job)
  )`,
  `CREATE TABLE IF NOT EXISTS d4u_notification_review (
    business_env text NOT NULL, job text NOT NULL, source_id text NOT NULL, revision text NOT NULL,
    reason text NOT NULL, state text NOT NULL CHECK(state IN ('quarantined','retry','resolved')),
    attempts integer NOT NULL DEFAULT 1, next_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(business_env,job,source_id,revision)
  )`,
  'ALTER TABLE d4u_custom_outbox_event DROP CONSTRAINT IF EXISTS chk_custom_outbox_status',
  `ALTER TABLE d4u_custom_outbox_event ADD CONSTRAINT chk_custom_outbox_status
    CHECK(status IN ('pending','processing','delivered','dead_letter','suppressed'))`,
]
