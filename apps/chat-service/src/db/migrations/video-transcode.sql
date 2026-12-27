ALTER TABLE chat_media_uploads
  ADD COLUMN IF NOT EXISTS transcode_status TEXT NOT NULL DEFAULT 'not_needed'
    CHECK (transcode_status IN ('not_needed','pending','processing','ready','fallback_original')),
  ADD COLUMN IF NOT EXISTS transcoded_object_key TEXT,
  ADD COLUMN IF NOT EXISTS transcoded_size_bytes INTEGER,
  ADD COLUMN IF NOT EXISTS transcoded_mime_type TEXT,
  ADD COLUMN IF NOT EXISTS transcode_slot INTEGER,
  ADD COLUMN IF NOT EXISTS transcode_job_id TEXT,
  ADD COLUMN IF NOT EXISTS transcode_deadline_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS transcoded_at TIMESTAMPTZ;
