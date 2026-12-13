// These are audit and exclusion records, never a source of money or ownership.
// Keep on binary rollback. Removing them could permit a second external effect.
export const actionSchemaV7 = [
  `CREATE TABLE IF NOT EXISTS d4u_order_action (
    id text PRIMARY KEY, business_env text NOT NULL, order_id text NOT NULL,
    actor_type text NOT NULL CHECK(actor_type IN ('staff','customer')), actor_id text NOT NULL,
    request_key text NOT NULL, request_hash text NOT NULL, action text NOT NULL, previous_version text NOT NULL,
    state text NOT NULL CHECK(state IN ('running','applied','uncertain','rejected')),
    resource_id text, address_digest text, evidence_hash text, result jsonb,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(business_env,actor_type,actor_id,request_key)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_order_action_inflight ON d4u_order_action(business_env,order_id)
    WHERE state IN ('running','uncertain')`,
  `CREATE INDEX IF NOT EXISTS idx_order_action_audit ON d4u_order_action(business_env,order_id,action,created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS d4u_order_task (
    order_id text NOT NULL, kind text NOT NULL, reference text NOT NULL, cause text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(order_id,kind,reference)
  )`,
]
