SET LOCAL lock_timeout = '5s';

ALTER TABLE public.d4u_site_state
  ALTER COLUMN guardrail_version SET DEFAULT '1.1.0',
  ALTER COLUMN editable_paths_json SET DEFAULT '["src/pages/index.astro","src/sections/home/**","src/sections/catalog/**","src/sections/pdp/**","src/blocks/**","src/content/pages/*.json","src/styles/custom.css","public/_site/images/**"]',
  ALTER COLUMN protected_paths_json SET DEFAULT '["src/kit/**","src/styles/tokens.css","src/pages/lp/**","src/pages/404.astro","public/_site/fonts/**","astro.config.mjs","wrangler.jsonc","package.json","package-lock.json","tsconfig.json","site-manifest.json","scripts/site-guardrails.mjs","src/pages/shop.astro","src/pages/search.astro","src/pages/product-category/**","src/pages/product/**"]';

UPDATE public.d4u_site_state
SET guardrail_version = DEFAULT, editable_paths_json = DEFAULT, protected_paths_json = DEFAULT
WHERE site_key = 'default';
