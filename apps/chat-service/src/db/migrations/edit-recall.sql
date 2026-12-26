ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS recalled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS customer_mutation_version INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS crm_mutation_synced_version INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS crm_delivery_claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS crm_delivery_text TEXT;

ALTER TABLE chat_media_uploads ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

-- Existing timeline indexes cover only live rows. Keep the second arm of the
-- customer timeline lookup indexed without duplicating the full history.
CREATE INDEX IF NOT EXISTS chat_timeline_recalled
  ON chat_messages(medusa_customer_id,occurred_at DESC,sequence_id DESC)
  WHERE channel='live_chat' AND recalled_at IS NOT NULL;
