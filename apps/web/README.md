# 365D4U Fine Jewelry Storefront & Custom Atelier Portal (`apps/web`)

Next.js App Router + React 19 + TypeScript + Tailwind CSS headless storefront and custom fine jewelry portal aligned with the 365D4U brand system (`www.365d4u.com`).

## Customer support email

Use `support@365d4u.com` for customer inquiries. Storefront pages and error messages read the address and mailto link from `SITE_CONTACT_CONFIG.email` in `src/content/pages/contact-config.ts`. The backend uses the same address in `apps/backend/src/lib/brand-email-layout.ts` for verification codes, invoices, payment confirmations, and custom order receipts. SMTP sender settings and internal notification recipients are configured separately.

## Architecture Principles

- **Next.js BFF Customer Auth (`HttpOnly` Cookies, Zero Browser JWT Storage)**:
  - Customer sign-in, password reset, Google GIS sign-in, profile, wishlist, standard orders, custom orders, cart, and checkout run through same-origin Next.js BFF routes under `/account/api/*`.
  - Session credentials stay strictly in `HttpOnly`, `SameSite=Lax`, `Path=/account` cookies (`d4u_cust_at`, `d4u_cust_rt`, `d4u_cust_did`) managed by `src/lib/bff-auth.ts` with authoritative backend `refresh_expires_at` lifetimes, single-flight in-process refresh deduplication, and request-scoped auth context reuse across multi-step cart/checkout BFF calls.
  - Email OTP (`POST /account/api/auth/otp/request` → `POST /account/api/auth/otp/verify`) is the unified sign-in, registration, and legacy WooCommerce account claim path; password sign-in (`POST /account/api/auth/password/login`) authenticates strictly against native Medusa `customer-emailpass` credentials.
  - Google Identity Services (`Continue with Google`) fetches a fresh single-use challenge (`POST /account/api/auth/google/challenge`), passes the raw `nonce` verbatim to GIS `initialize({ nonce, ... })`, and submits `{ id_token, challenge_token }` (plus optional 6-digit email `code` on `409 GOOGLE_EMAIL_VERIFICATION_REQUIRED`) to `POST /account/api/auth/google`.
  - Cross-tab sign-in, account switch, and sign-out notifications propagate via `BroadcastChannel` (with `localStorage` signal fallback, carrying timestamps only—never credentials or PII) and re-sync on tab focus/visibility.
- **Zero-Login Anonymous Payment Card Isolation (`/pay/[token]`)**:
  - Public storefront pages (`/`, `/shop`, `/product/[handle]`, `/pay/[token]`) never probe `/account/api/auth/session` for unauthenticated visitors.
  - Combined payment cards (`GET/POST /store/payment-cards/:token*`) and stateless return verification (`POST /store/payment-cards/returns/confirm`) send `credentials: 'omit'` and authenticate strictly via `x-publishable-api-key` + card path token / server-issued `return_ref` (`rt_...`) so partner/gift payers stay completely isolated from any signed-in customer session.
- **Signed Storefront Commerce Cookies**:
  - Cart, checkout attempt, and receipt pointers are stored in HMAC-signed `HttpOnly` cookies (`d4u_web_cart_v1`, `d4u_web_chk_v1`, `d4u_web_rcpt_v1`) signed with `STOREFRONT_COOKIE_SECRET` (at least 32 characters in production).
- **Security & Privacy Guardrails**:
  - `next.config.ts` enforces `Referrer-Policy: no-referrer`, `Cache-Control: no-store, max-age=0`, and `X-Content-Type-Options: nosniff` on `/pay`, `/pay/:path*`, `/account`, `/account/:path*`, `/cart`, `/checkout`, and `/share-collection`, with scoped GIS headers (`no-referrer-when-downgrade` and `same-origin-allow-popups`) strictly on `/account/login`.
  - Mutating BFF routes enforce strict `Origin` / `Referer` allowlisting against `APP_ORIGIN` / `NEXT_PUBLIC_SITE_URL` (fail-closed HTTPS-only in production), exact `application/json` MIME validation, and streaming 32 KiB body caps.
  - `/pay/callback` accepts cross-site `POST` (Oceanpayment Hosted Page) and `GET` (PayPal) redirects, discards all POST form bodies and non-allowlisted query parameters, and returns `303 See Other` to same-origin `/pay/return?ref=...&target=...`.
  - PayPal (`approval_url`), Oceanpayment Hosted (`action_url`), and external media URLs pass strict HTTPS / hostname allowlists.

## Routes & Legacy Aliases

- `/` — Storefront home showcase.
- `/shop`, `/product-category/[...slug]`, `/search`, `/product/[handle]` — Headless catalog browsing and PDP.
- `/cart`, `/checkout`, `/account/checkout-resume` — Standard storefront shopping bag and checkout.
- `/pay`, `/pay/[token]`, `/pay/callback`, `/pay/return` — Anonymous combined payment card lookup, checkout, callback sanitizer, and receipt.
- `/account/login` (supports `?mode=reset` and allowlisted `next` / `redirect` / `returnTo`), `/account`, `/account/profile`, `/account/addresses`, `/account/orders`, `/account/custom-orders`, `/account/custom-orders/[id]`, `/account/wishlist` — Authenticated customer workspace.
- Permanent `308` aliases in `next.config.ts`:
  - `/login`, `/register`, `/account/register` → `/account/login`
  - `/my-account` → `/account`
  - `/forgot-password`, `/account/forgot-password`, `/reset-password`, `/account/reset-password` → `/account/login?mode=reset`
  - `/account/security` → `/account/profile`
  - `/wishlist` → `/account/wishlist`

## Quick Start & Backend Integration (`localhost:3001`)

Configure `apps/backend/.env` with matching storefront CORS origins and `STOREFRONT_URL`:

```env
STORE_CORS=http://localhost:3001
AUTH_CORS=http://localhost:9000,http://localhost:3001
STOREFRONT_URL=http://localhost:3001
```

Then configure and start `apps/web`:

```bash
cd apps/web
cp .env.example .env.local
# Fill MEDUSA_BACKEND_URL, MEDUSA_PUBLISHABLE_KEY, NEXT_PUBLIC_MEDUSA_BACKEND_URL,
# NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY, STOREFRONT_COOKIE_SECRET, and optional GOOGLE_OAUTH_CLIENT_ID
npm install
npm run dev
```

## Verification Commands

The payment regression suite builds a temporary production app and runs
Chromium against local Next.js and Medusa test servers. Install the Playwright
browser once after installing dependencies.

```bash
cd apps/web
npx playwright install chromium
npx tsc --noEmit
npm test
npm run build
```
