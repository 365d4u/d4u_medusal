const attributes = ['epik','platform','ad_account_id','ad_id']
export const trackingChannelSchema = [
  `CREATE TABLE IF NOT EXISTS d4u_tracking_channel_config (
    channel text PRIMARY KEY,
    public_config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    secret_config_enc text,
    delivery_engine text NOT NULL DEFAULT 'direct',
    mode text NOT NULL DEFAULT 'disabled',
    test_event_code text,
    version integer NOT NULL DEFAULT 1,
    updated_by_open_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT chk_tracking_engine CHECK (delivery_engine IN ('direct','zernio')),
    CONSTRAINT chk_tracking_mode CHECK (mode IN ('disabled','dry_run','test','production'))
  )`,
  'ALTER TABLE d4u_attribution_record '+attributes.map(key=>'ADD COLUMN IF NOT EXISTS '+key+' text').join(', '),
  ...attributes.map(key=>'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_attribution_record_'+key+
    ' ON d4u_attribution_record ('+key+')'),
]
