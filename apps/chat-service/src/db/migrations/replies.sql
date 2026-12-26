-- Keep provider references even when the original arrives later. Resolution uses
-- the existing unique indexes on id, external_message_id and crm_message_id.
ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS reply_to_message_id TEXT,
  ADD COLUMN IF NOT EXISTS reply_to_external_message_id TEXT,
  ADD COLUMN IF NOT EXISTS reply_to_crm_message_id TEXT;
