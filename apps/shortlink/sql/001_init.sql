BEGIN;
CREATE TABLE IF NOT EXISTS public.d4u_short_link (
  id text PRIMARY KEY,
  namespace text NOT NULL DEFAULT 'p' CHECK (namespace ~ '^[a-z0-9]{1,12}$'),
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9]{8}$'),
  target_url text NOT NULL,
  entity_type text,
  entity_ref text,
  idempotency_key text,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  click_count bigint NOT NULL DEFAULT 0,
  bot_click_count bigint NOT NULL DEFAULT 0,
  last_clicked_at timestamptz,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (namespace, code)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_d4u_short_link_idempotency
  ON public.d4u_short_link (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_d4u_short_link_entity_active
  ON public.d4u_short_link (entity_type, entity_ref) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.d4u_short_link_click (
  id bigserial PRIMARY KEY,
  short_link_id text NOT NULL REFERENCES public.d4u_short_link(id) ON DELETE CASCADE,
  clicked_at timestamptz NOT NULL DEFAULT now(),
  is_bot boolean NOT NULL DEFAULT false,
  ua_family text NOT NULL DEFAULT 'other'
);
COMMIT;
