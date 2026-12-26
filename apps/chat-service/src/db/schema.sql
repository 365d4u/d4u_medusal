CREATE TABLE IF NOT EXISTS chat_customer_bindings (
  medusa_customer_id TEXT PRIMARY KEY,
  flow_crm_id TEXT, live_chat_crm_id TEXT, cus_code TEXT, display_name TEXT, verified_email TEXT,
  history_backfilled_at TIMESTAMPTZ, history_backfill_crm_id TEXT,
  session_iat BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS chat_flow ON chat_customer_bindings(flow_crm_id);
CREATE INDEX IF NOT EXISTS chat_live ON chat_customer_bindings(live_chat_crm_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  sequence_id BIGSERIAL PRIMARY KEY, id TEXT UNIQUE NOT NULL,
  medusa_customer_id TEXT NOT NULL REFERENCES chat_customer_bindings, crm_id TEXT,
  channel TEXT NOT NULL CONSTRAINT chat_messages_live_chat_channel_check CHECK(channel IN ('live_chat','whatsapp','instagram','imessage','facebook','email','apple_messages')),
  direction TEXT NOT NULL CHECK(direction IN ('inbound','outbound')),
  sender_role TEXT NOT NULL CHECK(sender_role IN ('customer','support')),
  sender_display_name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('text','media')),
  text TEXT, attachments_json JSONB NOT NULL DEFAULT '[]', context_json JSONB,
  external_message_id TEXT UNIQUE, crm_message_id TEXT UNIQUE, crm_conversation_id TEXT,
  delivery_status TEXT NOT NULL CHECK(delivery_status IN ('queued','sent','delivered','failed')),
  is_deleted BOOLEAN NOT NULL DEFAULT false, is_local BOOLEAN NOT NULL DEFAULT false,
  is_history BOOLEAN NOT NULL DEFAULT false, occurred_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS chat_timeline ON chat_messages(medusa_customer_id,occurred_at DESC,sequence_id DESC) WHERE NOT is_deleted;
CREATE INDEX IF NOT EXISTS chat_replay ON chat_messages(medusa_customer_id,sequence_id DESC) WHERE NOT is_deleted;
CREATE INDEX IF NOT EXISTS chat_channel ON chat_messages(medusa_customer_id,channel,sequence_id DESC) WHERE NOT is_deleted;
CREATE INDEX IF NOT EXISTS chat_attachment ON chat_messages USING gin(attachments_json jsonb_path_ops) WHERE NOT is_deleted;

CREATE TABLE IF NOT EXISTS chat_read_cursors (
  medusa_customer_id TEXT PRIMARY KEY REFERENCES chat_customer_bindings,
  last_read_sequence_id BIGINT NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS chat_media_uploads (
  id TEXT PRIMARY KEY, medusa_customer_id TEXT NOT NULL REFERENCES chat_customer_bindings,
  object_key TEXT UNIQUE NOT NULL, mime_type TEXT NOT NULL, file_name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL, width INTEGER, height INTEGER, sha256 TEXT,
  status TEXT NOT NULL CHECK(status IN ('prepared','completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS chat_media_owner ON chat_media_uploads(medusa_customer_id,created_at DESC);

ALTER TABLE chat_customer_bindings
  ADD COLUMN IF NOT EXISTS external_conversation_id TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS merged_flow_crm_id TEXT,
  ADD COLUMN IF NOT EXISTS login_email TEXT;
CREATE INDEX IF NOT EXISTS chat_canonical ON chat_customer_bindings
  (coalesce(merged_flow_crm_id,flow_crm_id,live_chat_crm_id));
ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS outbound_idempotency_key TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS payload_hash TEXT,
  ADD COLUMN IF NOT EXISTS crm_revision BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_edited BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cards_json JSONB NOT NULL DEFAULT '[]';

-- Keep the authorization at enqueue time across retries and session changes.
ALTER TABLE chat_customer_bindings ADD COLUMN IF NOT EXISTS allow_crm_history BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS allow_crm_history BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE chat_read_cursors ADD COLUMN IF NOT EXISTS web_read_sequence_id BIGINT NOT NULL DEFAULT 0;
