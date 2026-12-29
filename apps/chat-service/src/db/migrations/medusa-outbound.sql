-- Constant default is metadata-only on PostgreSQL 17. No backfill or new index.
ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS message_source text NOT NULL DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS automation_origin text,
  ADD COLUMN IF NOT EXISTS crm_mirror_status text,
  ADD COLUMN IF NOT EXISTS crm_mirror_error text,
  ADD COLUMN IF NOT EXISTS crm_mirrored_at timestamptz;
