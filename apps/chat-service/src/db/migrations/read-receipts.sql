-- Version all badge changes, including new messages at the same read cursor.
ALTER TABLE chat_customer_bindings ADD COLUMN IF NOT EXISTS unread_version BIGINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS chat_read_receipts (
  medusa_customer_id TEXT NOT NULL REFERENCES chat_customer_bindings,
  external_conversation_id TEXT NOT NULL,
  pending_read_sequence_id BIGINT NOT NULL,
  pending_message_created_at TIMESTAMPTZ NOT NULL,
  pending_read_crm_message_id TEXT,
  pending_read_external_message_id TEXT,
  pending_read_at TIMESTAMPTZ NOT NULL,
  pending_event_id TEXT NOT NULL,
  pending_allow_crm_history BOOLEAN NOT NULL,
  client_platform TEXT NOT NULL CHECK(client_platform IN ('web','ios_app','android_app')),
  synced_read_sequence_id BIGINT NOT NULL DEFAULT 0,
  synced_read_at TIMESTAMPTZ,
  rejected_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (medusa_customer_id,external_conversation_id),
  CHECK (pending_read_sequence_id >= synced_read_sequence_id),
  CHECK (pending_read_crm_message_id IS NOT NULL OR pending_read_external_message_id IS NOT NULL)
);
