# 365D4U Medusa migration

Migration from the existing WordPress / WooCommerce store to a standalone Medusa v2 backend and storefront.

## Production environment

- Storefront: https://www.365d4u.com/
- Medusa Admin: https://madmin.365d4u.com/app/login
- Website updates default to Medusa production. WooCommerce is retired and kept for historical lookup.
- Run `python scripts/deploy-production.py` for a read-only incremental plan. See [production deployment and rollback](docs/production-deployment.md).

## Test environment

- Storefront: https://testmedusa.365d4u.com/
- Medusa Admin: https://testmedusa.365d4u.com/admin/ (redirects to `/app/`).
- Payment connections: https://testmedusa.365d4u.com/app/store-settings (administrator access required).
- Target runtime: Medusa 2.23.2, Node.js 22.22.x, PostgreSQL and dedicated Redis.
- Deployment: `/var/www/d4u_medusa`; services `d4u-medusa-backend`, `d4u-medusa-storefront`, `d4u-medusa-redis`.
- Local administrator access is in `.private/admin-access.json` (ignored by version control).

PayPal and Oceanpayment sandbox payments have been captured and reconciled with Medusa orders. Apple Pay remains disabled on the test domain at the owner's request. See [verification and remaining work](docs/acceptance.md).

## Migration status

The test deployment and core commerce are working. Full frontend and business-behavior parity is still in progress; passing route smoke checks does not certify a complete replica. Historical WooCommerce orders are preserved in the dedicated WordPress order-history module, separate from new Medusa orders.

- Source checkout: `E:\c365\ecom365d4u`
- Production reference: https://www.365d4u.com/
- Test deployment directory: `/var/www/d4u_medusa`
- Credentials and raw migration exports belong outside version control.
- Test payment providers must use sandbox credentials. Existing production orders must never trigger new charges, notifications, or fulfillment jobs during import.

See `docs/source-audit.md` for verified findings and migration coverage.

WooCommerce order-list/detail, batch status and Respond/CRM creation compatibility routes were deployed to the Medusa production and test sites on 2026-09-26. Existing Medusa order numbers remain unchanged. See [compatibility configuration, historical data enrichment and rollout](docs/woocommerce-compatibility.md); the original WordPress domain and external callers have not been switched.

## Development and verification

The Nginx deployment template also supports `/admin` and `/admin/` as dashboard
entry aliases, redirecting to `/app/`. All `/admin/*` API routes keep their
existing behavior. Apply the updated virtual-host configuration to enable these
aliases on an existing deployment; changing the local template alone does not
update a running server.

1. Use Node.js 22.22.x and run `npm install` at the root and in both `apps/backend` and `apps/storefront`.
2. Configure ignored `.env` files from the examples. Never commit credentials, raw customer exports or payment receipts.
3. Run `npm run dev:backend` and `npm run dev:storefront`; the backend requires PostgreSQL. Local test queue setup is in docs/payment-business-rules.md. Production also requires Redis.
4. Run `npm test` and `npm run build:backend`. Browser smoke checks are in `scripts/check-pages.cjs` and `scripts/check-mobile.cjs`.

When upgrading an existing Medusa 2.18.0 database to 2.23.2, `db:migrate` prompts for confirmation before changing `product_variant_inventory_item.required_quantity` from `integer` to `numeric`. Review and confirm the link changes on a restored production backup and arrange the confirmation for rollout before running an unattended deployment.

### Storefront source

The Express storefront renders its shared layout and invoice payment view in
`apps/storefront/src/pages.mjs`. Its content pages and route metadata live under
`apps/storefront/templates`, with browser code, styles, and packaged assets in
`apps/storefront/public/assets`. A fresh checkout can run and package the
storefront using these files and its npm dependencies. Page preparation, private
HTML captures, and WordPress theme or plugin directories are no longer part of
the storefront runtime or release package. Media content still uses its existing
CDN addresses and commerce data still comes from Medusa.

The shipment content import reads `.private/shipment-verified-media.json` when
the source export contains legacy shipment image URLs.

`scripts/deploy-test.py --build --upload-only` packages built application files and writes the dedicated test configuration. It does not restart the application services. Restart only the two named application services after uploading; use `scripts/configure-nginx.py` only for this test virtual host. Initial imports, metadata refreshes and history imports are separate operations; a history reimport replaces imported review content and must not be run after new reviews are accepted without reconciliation.
# d4u_medusal
