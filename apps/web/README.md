# 365D4U Custom Fine Jewelry Portal (`apps/web`)

Next.js App Router + React 19 + TypeScript + Tailwind CSS headless storefront portal aligned with the 365D4U brand system (`www.365d4u.com`) for custom fine jewelry checkout and 4-stage milestone tracking.

## Architecture Principles

- **100% Headless & Zero-Cookie Auth**:
  - Customer sign-in uses Medusa v2 customer auth providers (`POST /auth/customer/customer-emailpass`, falling back ONLY on HTTP `401` to `POST /auth/customer/wordpress` for migrated legacy accounts).
  - Access JWTs and payment verification contexts stay strictly in tab-scoped `sessionStorage` (zero cookies).
  - Payment cards authenticate via `X-Custom-Payment-Card-Token` header; all Store API calls include `x-publishable-api-key` and `cache: 'no-store'`.
- **Zero Business Logic Duplication**: Milestone thresholds, shortfalls, Oceanpayment single-transaction limits, `ocean_exempt` overrides, and settlement receipts are authoritative from the Medusa Store API.
- **Security & Privacy Guardrails**:
  - `next.config.ts` enforces `Referrer-Policy: no-referrer`, `Cache-Control: no-store, max-age=0`, and `X-Content-Type-Options: nosniff` on `/custom-payment-cards/:path*`, `/custom-payment/:path*`, and `/account/:path*`.
  - Payment gateway `return_path` values point to `/custom-payment/callback` (never `/payment/return/`, keeping the legacy storefront's cart return path completely untouched) and never contain private payment card tokens.
  - `/custom-payment/callback` accepts cross-site `POST` (Oceanpayment Hosted Page) and `GET` (PayPal) redirects, discards untrusted body/query status flags (`payment_status`, `success`, `token`, `PayerID`), and returns `303 See Other` to same-origin `/custom-payment/return?target=...&ref=...` with `no-store` and `no-referrer` headers.
  - PayPal (`approval_url`) and Oceanpayment Hosted (`action_url`) redirects are strictly HTTPS + hostname allowlisted.
  - All external media/deliverable URLs pass strict `http:` / `https:` allowlisting (`toSafeHttpUrl`).

## Three-Layer UI Architecture

1. **Layer 1 · Brand Tokens** (`src/app/globals.css`): 365D4U monochrome palette (`#FFFFFF`, `#F6F6F6`, `#E5E5E5`, `#0B0B0B`, `#0D0D0D`), restrained semantic colors, system/DM Sans stack (zero `next/font/google` network fetch), `tabular-nums` pricing.
2. **Layer 2 · Site Shell & Base Primitives**:
   - `src/components/layout/`: `SiteHeader`, `SiteFooter` (mounted once in root `src/app/layout.tsx`), and `PageContainer`.
   - `src/components/ui/`: `Button` / `ButtonLink` (pill `rounded-full`), `Badge`, `Card` (`rounded-xl`), `Input` / `Select`, `Alert`, `MoneyText`.
3. **Layer 3 · Domain Flows**: `CardCheckoutClient`, `AccountOrdersClient`, `OrderDetailClient`, `PaymentReturnClient`, `PaymentMethodSelector`, `CustomerSignInCard`, `StageTimeline`.

## Routes

- `/` — Studio Portal home (4-stage process overview, client sign-in entry, direct payment card lookup).
- `/custom-payment-cards/[token]` — Structured Combined Payment Card checkout & receipt view.
- `/account/custom-orders` — Paginated customer custom orders list.
- `/account/custom-orders/[id]` — Individual order detail with 4-stage milestone timeline, deliverable gallery, payment summary, and flexible top-up checkout.
- `/custom-payment/callback` — `POST`/`GET` → `303 See Other` allowlisted return sanitizer (dedicated namespace that does not collide with the legacy storefront's `/payment/return/`).
- `/custom-payment/return` — Strict-matched, StrictMode-deduplicated payment confirmation screen.

## Quick Start & Backend Integration (`localhost:3001`)

Because `sessionStorage` is strictly origin-scoped, **the Medusa backend `STOREFRONT_URL` MUST match the exact origin where `apps/web` is served**:

- **Dual-Storefront Production Coexistence (Reverse Proxy on a Shared Origin)**:
  - Route **only** `/custom-payment-cards/*`, `/custom-payment/*`, and `/account/custom-orders*` to `apps/web`.
  - Leave `/payment/return/` (and all standard cart checkout paths) routed to the legacy storefront (`apps/storefront`) so legacy PayPal and Oceanpayment cart completions (`/api/cart/complete`) continue uninterrupted with zero path collision.
- **Standalone Local Development (`http://localhost:3001`)**:
  - Set `STOREFRONT_URL=http://localhost:3001` in `apps/backend/.env` alongside both storefront origins in CORS.

Configure `apps/backend/.env` before running end-to-end checkout:

```env
STORE_CORS=http://localhost:8000,http://localhost:3001
AUTH_CORS=http://localhost:8000,http://localhost:9000,http://localhost:3001
STOREFRONT_URL=http://localhost:3001
```

Then start `apps/web`:

```bash
cd apps/web
cp .env.example .env.local
# Set NEXT_PUBLIC_MEDUSA_BACKEND_URL=http://localhost:9000
# Set NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=<your_publishable_key>
npm install
npm run dev
```

## Verification Commands

```bash
cd apps/web
npx tsc --noEmit
npm test
npm run build
```
