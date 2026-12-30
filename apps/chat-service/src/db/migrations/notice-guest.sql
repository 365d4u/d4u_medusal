-- Append-only grants. No ALTER, backfill or FK lock on the existing chat tables.
CREATE TABLE IF NOT EXISTS chat_notice_guest_resources (
  notice_link_id uuid NOT NULL,
  medusa_customer_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('message','upload')),
  resource_id text NOT NULL,
  sent_at timestamptz,
  sequence_id bigint,
  PRIMARY KEY (kind,resource_id),
  CHECK ((kind='message' AND sent_at IS NOT NULL AND sequence_id IS NOT NULL)
      OR (kind='upload' AND sent_at IS NULL AND sequence_id IS NULL))
);
CREATE INDEX IF NOT EXISTS chat_notice_guest_first ON chat_notice_guest_resources
  (notice_link_id,medusa_customer_id,sequence_id) INCLUDE(sent_at) WHERE kind='message';
