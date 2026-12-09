# 365D4U Bespoke Studio — Headless Client Portal (`apps/web`)

Next.js App Router + React 19 + TypeScript + Tailwind CSS headless storefront foundation for North American fine custom jewelry checkout and bespoke progress tracking.

## Architecture Principles

- **100% Headless & App-First**: All payment authentication uses Medusa v2 customer Bearer JWT (`POST /auth/customer/emailpass`) stored in `sessionStorage` (zero cookies) or payment-card header tokens (`X-Custom-Payment-Card-Token`). All Store API requests include `x-publishable-api-key` and `cache: 'no-store'`.
- **Zero Business Logic Duplication**: Milestone thresholds, shortfalls, Oceanpayment single-transaction limits, and settlement receipts are rendered strictly from Medusa Store API responses.
- **Security & Privacy Guardrails**:
  - `next.config.ts` enforces `Referrer-Policy: no-referrer` and `Cache-Control: no-store, max-age=0` on `/custom-payment-cards/:path*` and `/payment/:path*`.
  - Payment gateway `return_path` values never contain private payment card tokens; card tokens remain in tab-scoped `sessionStorage` and are sent via `X-Custom-Payment-Card-Token` to `POST /store/custom-orders/payment-intents/:id/capture`.
  - Payment confirmation never trusts URL query flags (`payment_status`, `success`, etc.); all settlements are verified server-side via `/capture`.
  - All external media and deliverable URLs pass strict `http:` / `https:` allowlisting (`toSafeHttpUrl`).

## Routes

- `/` — Bespoke Studio Portal home (4-stage craft promise, client portal sign-in entry, and concierge payment card lookup).
- `/custom-payment-cards/[token]` — Structured Combined Payment Card checkout & receipt view (`open`, `paid`, `expired`, `cancelled`).
- `/account/custom-orders` — Customer custom orders overview (pure Bearer JWT auth).
- `/account/custom-orders/[id]` — Individual bespoke order detail with 4-stage milestone timeline, deliverable gallery, flexible top-up payment flow, and payment summary.
- `/payment/return` — Unified payment gateway return and server-side capture verification screen.

## Quick Start

```bash
cd apps/web
cp .env.example .env.local
# Edit .env.local with your Medusa backend URL and publishable API key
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
