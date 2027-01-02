-- A 202 entry is an internal deployment intent. Only completed 200 responses are replayed.
SET LOCAL lock_timeout = '5s';
CREATE UNIQUE INDEX IF NOT EXISTS d4u_site_one_deployment_in_progress
  ON public.d4u_site_idempotency (site_key) WHERE response_status = 202;

-- Only update uninitialized sites. Bootstrap installs the exact policy from the pinned manifest.
ALTER TABLE public.d4u_site_state
  ALTER COLUMN guardrail_version SET DEFAULT '1.0.0',
  ALTER COLUMN editable_paths_json SET DEFAULT '["src/pages/index.astro","src/sections/home/**","src/content/pages/*.json","src/blocks/**","src/styles/custom.css","public/_site/images/**"]',
  ALTER COLUMN protected_paths_json SET DEFAULT '["src/kit/**","src/styles/tokens.css","src/pages/lp/**","src/pages/404.astro","public/_site/fonts/**","astro.config.mjs","wrangler.jsonc","package.json","package-lock.json","tsconfig.json","site-manifest.json","scripts/site-guardrails.mjs"]';
UPDATE public.d4u_site_state SET guardrail_version=DEFAULT, editable_paths_json=DEFAULT, protected_paths_json=DEFAULT
  WHERE site_key='default' AND current_release_id IS NULL AND guardrail_version='1';
