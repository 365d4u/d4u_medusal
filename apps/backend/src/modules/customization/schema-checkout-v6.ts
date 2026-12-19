import { allPaymentRows } from './index-scopes'

const auditColumns = ['crm_contact_id', 'crm_channel', 'crm_conversation_id', 'source', 'crm_agent_id']
const auditTables = ['d4u_custom_order', 'd4u_custom_payment_card']
const archive = 'd4u_checkout_v6_rollback'
const archiveColumns = '(kind text, id text, data jsonb NOT NULL, PRIMARY KEY (kind,id))'
export const checkoutSchemaV6 = [
  `CREATE TABLE d4u_crm_contact_link (
    id text PRIMARY KEY, crm_contact_id text NOT NULL, customer_id text NOT NULL,
    crm_channel text, last_conversation_id text, created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz)`,
  'CREATE UNIQUE INDEX idx_crm_contact_live ON d4u_crm_contact_link(crm_contact_id) WHERE deleted_at IS NULL',
  'CREATE INDEX idx_crm_contact_customer ON d4u_crm_contact_link(customer_id) WHERE deleted_at IS NULL',
  'CREATE INDEX "IDX_d4u_crm_contact_link_deleted_at" ON d4u_crm_contact_link(deleted_at) WHERE deleted_at IS NULL',
  ...auditTables.map(table => 'ALTER TABLE ' + table + ' ' + auditColumns.map(col => 'ADD COLUMN ' + col + ' text').join(', ')),
  'ALTER TABLE d4u_custom_payment_intent ADD COLUMN return_token_hash text',
  'CREATE UNIQUE INDEX idx_custom_intent_return_hash ON d4u_custom_payment_intent(return_token_hash) WHERE return_token_hash IS NOT NULL AND ' + allPaymentRows,
]

// The archive exists only while downgraded. The migration transaction removes it
// after restoring every contact row (including tombstones) and per-entity value.
export const restoreCheckoutDataV6 = [
  `CREATE TABLE IF NOT EXISTS ${archive} ${archiveColumns}`,
  `INSERT INTO d4u_crm_contact_link SELECT (jsonb_populate_record(NULL::d4u_crm_contact_link, data)).*
    FROM ${archive} WHERE kind='contact'`,
  ...auditTables.map(table => `UPDATE ${table} t SET
    ${auditColumns.map(col => col + "=a.data->>'" + col + "'").join(', ')}
    FROM ${archive} a WHERE a.kind='${table}' AND t.id=a.id`),
  `UPDATE d4u_custom_payment_intent i SET return_token_hash=a.data->>'return_token_hash'
    FROM ${archive} a WHERE a.kind='intent' AND i.id=a.id`,
  `DROP TABLE ${archive}`,
]

export const revertCheckoutSchemaV6 = [
  // Exclude concurrent writes between the archive copy and destructive DDL.
  'LOCK TABLE d4u_custom_order, d4u_custom_payment_card, d4u_custom_payment_intent, d4u_crm_contact_link IN ACCESS EXCLUSIVE MODE',
  `CREATE TABLE ${archive} ${archiveColumns}`,
  `INSERT INTO ${archive} SELECT 'contact',id,to_jsonb(c) FROM d4u_crm_contact_link c`,
  ...auditTables.map(table => `INSERT INTO ${archive} SELECT '${table}',id,
    jsonb_build_object(${auditColumns.map(col => "'" + col + "'," + col).join(',')}) FROM ${table}
    WHERE ${auditColumns.map(col => col + ' IS NOT NULL').join(' OR ')}`),
  `INSERT INTO ${archive} SELECT 'intent',id,jsonb_build_object('return_token_hash',return_token_hash)
    FROM d4u_custom_payment_intent WHERE return_token_hash IS NOT NULL`,
  'ALTER TABLE d4u_custom_payment_intent DROP COLUMN return_token_hash',
  ...auditTables.map(table => 'ALTER TABLE ' + table + ' ' + auditColumns.map(col => 'DROP COLUMN ' + col).join(', ')),
  'DROP TABLE d4u_crm_contact_link',
]
