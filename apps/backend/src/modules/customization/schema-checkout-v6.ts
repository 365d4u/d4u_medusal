import { allPaymentRows } from './index-scopes'

const auditColumns = ['crm_contact_id', 'crm_channel', 'crm_conversation_id', 'source', 'crm_agent_id']
const auditTables = ['d4u_custom_order', 'd4u_custom_payment_card']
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

export const revertCheckoutSchemaV6 = [
  'ALTER TABLE d4u_custom_payment_intent DROP COLUMN return_token_hash',
  ...auditTables.map(table => 'ALTER TABLE ' + table + ' ' + auditColumns.map(col => 'DROP COLUMN ' + col).join(', ')),
  'DROP TABLE d4u_crm_contact_link',
]
