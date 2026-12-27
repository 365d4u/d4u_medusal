# 365D4U `/lp/*` Edge & Origin Routing Templates

This directory provides **two zero-intrusion routing templates** for exposing the standalone `apps/lp` Astro marketing site under `https://www.365d4u.com/lp/*` while keeping every core commerce, checkout, payment, account, and API route (`/checkout`, `/pay/*`, `/payit/*`, `/account/*`, `/api/*`) completely untouched on origin `165`.

---

## Option A (Immediate Production Path — Zero DNS Cutover): Origin Nginx Reverse Proxy

Because `365d4u.com` DNS currently resides on Aliyun and points `www` / `testmedusa` directly to origin Nginx (not yet behind Cloudflare orange-cloud proxy), use **`nginx-lp-proxy.conf`** first:

1. Deploy `apps/lp` to Cloudflare Pages with:
   - **Root directory**: `apps/lp`
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
   - **Environment variable**: `NODE_VERSION=22`
2. Choose the upstream hostname in `nginx-lp-proxy.conf` (`$d4u_lp_pages_host`):
   - **Staging (`testmedusa.365d4u.com`)**: branch preview domain, e.g. `feat-wave1b-astro-lp.<project>.pages.dev` (allows live end-to-end verification of Wave 1A `/api/store/tracking/config` on `testmedusa.365d4u.com` while direct `*.pages.dev` preview remains zero-tracking).
   - **Production (`www.365d4u.com`)**: main production Pages domain, e.g. `<project>.pages.dev` (e.g. `d4u-lp.pages.dev`).
3. Copy `nginx-lp-proxy.conf` to `/etc/nginx/snippets/d4u-lp-proxy.conf` on origin `165` and include it inside the target HTTPS `server {}` block **before** `location /`:
   ```nginx
   include /etc/nginx/snippets/d4u-lp-proxy.conf;
   ```
4. Validate and reload gracefully:
   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   ```
5. Verify:
   - `curl -I https://www.365d4u.com/lp/custom-pendant` returns `200` and `X-D4U-LP-Proxy: nginx-cf-pages`.
   - `curl -I https://www.365d4u.com/shop` and `/api/store/tracking/config` continue hitting the Next.js / Medusa origin unchanged.

### Rollback (Nginx)
Comment out `include /etc/nginx/snippets/d4u-lp-proxy.conf;` and run `sudo nginx -t && sudo systemctl reload nginx`.

---

## Option B (Future Path — After Cloudflare Orange-Cloud DNS Cutover): Cloudflare Worker

Once `www.365d4u.com` is proxied through Cloudflare DNS, you can shift `/lp` routing to the edge using `worker.ts` + `wrangler.jsonc`:

1. Configure `LP_PAGES_ORIGIN` in `wrangler.jsonc` (default `https://d4u-lp.pages.dev`).
2. Uncomment the `routes` entries restricted strictly to `www.365d4u.com/lp` and `www.365d4u.com/lp/*`.
3. Deploy via `npx wrangler deploy` from `apps/lp/edge-router/`.

### Safety Guarantees (Both Options)
- Only `/lp` and `/lp/*` are routed to the Astro Pages deployment.
- `/checkout`, `/pay/*`, `/payit/*`, `/account/*`, `/api/*`, and all standard storefront routes pass through untouched.
- Same-domain hosting on `www.365d4u.com` guarantees seamless first-party `_d4u_aid` and `_d4u_attr` cookie sharing between `/lp/*` landing pages and the main storefront.
