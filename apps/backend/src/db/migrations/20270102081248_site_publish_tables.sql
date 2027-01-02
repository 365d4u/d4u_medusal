-- Site snapshots are private. An operator must bootstrap version 0 from a known live version.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.d4u_site_state (
  site_key text PRIMARY KEY,
  current_version bigint NOT NULL DEFAULT 0 CHECK (current_version >= 0),
  current_release_id text,
  approval_mode text NOT NULL DEFAULT 'required' CHECK (approval_mode IN ('required','scoped')),
  guardrail_version text NOT NULL DEFAULT '1',
  editable_paths_json jsonb NOT NULL DEFAULT '["src/content/pages/**","public/images/**"]',
  protected_paths_json jsonb NOT NULL DEFAULT '["src/kit/**","src/styles/tokens*","astro.config.*","wrangler.*","package.json","package-lock.json"]',
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.d4u_site_state (site_key) VALUES ('default') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.d4u_site_upload (
  upload_id text PRIMARY KEY,
  site_key text NOT NULL REFERENCES public.d4u_site_state,
  object_key text NOT NULL UNIQUE,
  base_version bigint NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 20971520),
  file_count integer NOT NULL CHECK (file_count BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','consumed')),
  requested_by text NOT NULL,
  actor_mode text NOT NULL CHECK (actor_mode IN ('human','ai_assisted')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.d4u_site_preview (
  preview_id text PRIMARY KEY,
  site_key text NOT NULL REFERENCES public.d4u_site_state,
  upload_id text NOT NULL UNIQUE REFERENCES public.d4u_site_upload,
  base_version bigint NOT NULL,
  sha256 text NOT NULL,
  scope text,
  summary text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','building','ready','failed')),
  stage text NOT NULL DEFAULT 'guardrail_check' CHECK (stage IN ('guardrail_check','astro_build','cf_deploy')),
  preview_url text,
  cf_version_id text,
  bundle_object_key text,
  diff_summary_json jsonb,
  violations_json jsonb NOT NULL DEFAULT '[]',
  build_log_tail text,
  requested_by text NOT NULL,
  actor_mode text NOT NULL CHECK (actor_mode IN ('human','ai_assisted')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS d4u_site_preview_active ON public.d4u_site_preview(site_key,status,expires_at);

CREATE TABLE IF NOT EXISTS public.d4u_site_approval (
  approval_id text PRIMARY KEY,
  site_key text NOT NULL REFERENCES public.d4u_site_state,
  preview_id text NOT NULL REFERENCES public.d4u_site_preview,
  base_version bigint NOT NULL,
  release_note text NOT NULL,
  status text NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('pending_approval','approved','rejected','published','expired')),
  requested_by text NOT NULL,
  actor_mode text NOT NULL CHECK (actor_mode IN ('human','ai_assisted')),
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  release_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS d4u_site_approval_pending ON public.d4u_site_approval(site_key,preview_id)
  WHERE status='pending_approval';

CREATE TABLE IF NOT EXISTS public.d4u_site_release (
  release_id text PRIMARY KEY,
  site_key text NOT NULL REFERENCES public.d4u_site_state,
  version bigint NOT NULL,
  preview_id text REFERENCES public.d4u_site_preview,
  approval_id text UNIQUE REFERENCES public.d4u_site_approval,
  snapshot_object_key text NOT NULL,
  snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  snapshot_size_bytes integer NOT NULL CHECK (snapshot_size_bytes BETWEEN 1 AND 20971520),
  cf_version_id text NOT NULL,
  cf_deployment_id text,
  summary text NOT NULL,
  actor text NOT NULL,
  actor_mode text NOT NULL CHECK (actor_mode IN ('human','ai_assisted')),
  approved_by text,
  git_backup_commit text,
  rollback_from_release_id text REFERENCES public.d4u_site_release,
  is_current boolean NOT NULL DEFAULT false,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (site_key,version)
);
CREATE UNIQUE INDEX IF NOT EXISTS d4u_site_release_current ON public.d4u_site_release(site_key) WHERE is_current;

CREATE TABLE IF NOT EXISTS public.d4u_site_idempotency (
  site_key text NOT NULL REFERENCES public.d4u_site_state,
  action text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  response_status integer NOT NULL,
  response_body_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_key,action,idempotency_key)
);
