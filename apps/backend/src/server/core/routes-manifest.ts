import type { IncomingHttpHeaders } from 'node:http'
import type { CorsScope } from './cors'

export type RouteMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface FastifyRouteEntry {
  readonly pattern: string
  readonly methods: readonly RouteMethod[]
  readonly corsScope?: CorsScope
}

/**
 * Step 2A pilot routes (13 path entries / 15 method+path endpoints).
 */
export const STEP2A_FASTIFY_ROUTES: readonly FastifyRouteEntry[] = [
  // System
  { pattern: '/ready', methods: ['GET'] },

  // Store (pure PG, 0 req.scope)
  { pattern: '/store/contact-channels', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/shared-wishlist/:token', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/stories/:placement', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/sms-consent', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/catalog/context', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/tracking/config', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/guest-favorites', methods: ['GET', 'POST'], corsScope: 'store' },
  { pattern: '/store/guest-favorites/session', methods: ['POST'], corsScope: 'store' },

  // Admin (pure PG, 0 req.scope)
  { pattern: '/admin/sms-consent-submissions', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/staff/audit-logs', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/short-links', methods: ['GET', 'POST'], corsScope: 'admin' },
  { pattern: '/admin/short-links/:namespace/:code/revoke', methods: ['POST'], corsScope: 'admin' },
] as const

/**
 * Step 2B-1 pure PG domain routes (63 path entries / 71 method+path endpoints).
 * POST /store/track/confirm remains on Express (product + query graph dependency).
 */
export const STEP2B1_FASTIFY_ROUTES: readonly FastifyRouteEntry[] = [
  // Auth: /auth/staff/iam/* (7 entries / 7 endpoints; callback added in Step 4B)
  { pattern: '/auth/staff/iam/config', methods: ['GET'], corsScope: 'auth' },
  { pattern: '/auth/staff/iam/start', methods: ['GET'], corsScope: 'auth' },
  { pattern: '/auth/staff/iam/logout', methods: ['POST'], corsScope: 'auth' },
  { pattern: '/auth/staff/iam/console/exchange', methods: ['POST'], corsScope: 'auth' },
  { pattern: '/auth/staff/iam/cli/start', methods: ['POST'], corsScope: 'auth' },
  { pattern: '/auth/staff/iam/cli/poll', methods: ['POST'], corsScope: 'auth' },
  { pattern: '/auth/staff/iam/cli/logout', methods: ['POST'], corsScope: 'auth' },

  // Internal: IAM revocation, storefront-preview (11), croper sync, progress-link revoke (14 entries / 14 endpoints)
  { pattern: '/api/internal/iam/session-revoked', methods: ['POST'] },
  { pattern: '/api/internal/storefront-preview/exchange', methods: ['POST'] },
  { pattern: '/api/internal/storefront-preview/chat-history', methods: ['GET'] },
  { pattern: '/api/internal/storefront-preview/chat-history/media', methods: ['GET'] },
  { pattern: '/api/internal/storefront-preview/custom-orders', methods: ['GET'] },
  { pattern: '/api/internal/storefront-preview/custom-orders/:id', methods: ['GET'] },
  { pattern: '/api/internal/storefront-preview/order-center/orders', methods: ['GET'] },
  { pattern: '/api/internal/storefront-preview/order-center/orders/:id', methods: ['GET'] },
  { pattern: '/api/internal/storefront-preview/studio-orders', methods: ['GET'] },
  { pattern: '/api/internal/storefront-preview/studio-orders/detail', methods: ['GET'] },
  { pattern: '/api/internal/storefront-preview/unified-orders', methods: ['GET'] },
  { pattern: '/api/internal/storefront-preview/unified-orders/:id', methods: ['GET'] },
  { pattern: '/internal/croper/stage-media/sync', methods: ['POST'] },
  { pattern: '/internal/order-progress-links/:id/revoke', methods: ['POST'] },

  // Webhooks: pure PG comms webhooks only (2 entries / 2 endpoints)
  { pattern: '/webhooks/comms/telnyx', methods: ['POST'] },
  { pattern: '/webhooks/comms/crm-status', methods: ['POST'] },

  // Admin: /admin/staff-access/* (10 entries / 14 endpoints)
  { pattern: '/admin/staff-access', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/staff-access/me', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/staff-access/directory', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/staff-access/directory/sync', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/staff-access/employees', methods: ['GET', 'PUT'], corsScope: 'admin' },
  { pattern: '/admin/staff-access/employees/detail', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/staff-access/employees/revoke', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/staff-access/preview', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/staff-access/roles', methods: ['GET', 'POST'], corsScope: 'admin' },
  { pattern: '/admin/staff-access/roles/:roleId', methods: ['GET', 'PUT', 'DELETE'], corsScope: 'admin' },

  // Admin: /admin/comms/* (12 entries / 14 endpoints)
  { pattern: '/admin/comms/overview', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/comms/channels', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/comms/channels/:configKey', methods: ['PUT'], corsScope: 'admin' },
  { pattern: '/admin/comms/templates', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/comms/templates/:channel/:key', methods: ['GET', 'PUT'], corsScope: 'admin' },
  { pattern: '/admin/comms/templates/:channel/:key/preview', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/comms/templates/:channel/:key/reset', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/comms/logs', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/comms/logs/:id/retry', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/comms/sms-suppressions', methods: ['GET', 'POST'], corsScope: 'admin' },
  { pattern: '/admin/comms/sms-suppressions/:phone', methods: ['DELETE'], corsScope: 'admin' },
  { pattern: '/admin/comms/test-send', methods: ['POST'], corsScope: 'admin' },

  // Admin: /admin/customer-profiles/* (6 entries / 8 endpoints) & /admin/customer-tools/* (2 entries / 2 endpoints)
  { pattern: '/admin/customer-profiles', methods: ['GET', 'POST'], corsScope: 'admin' },
  { pattern: '/admin/customer-profiles/merge', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/customer-profiles/merge/preview', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/customer-profiles/:customerNo', methods: ['GET', 'PATCH'], corsScope: 'admin' },
  { pattern: '/admin/customer-profiles/:customerNo/identities', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/customer-profiles/:customerNo/identities/:id/revoke', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/customer-tools/search', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/customer-tools/preview-codes', methods: ['POST'], corsScope: 'admin' },

  // Admin: /admin/order-progress* pure PG routes (6 entries / 6 endpoints)
  { pattern: '/admin/order-progress-links', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/order-progress-links/customers/search', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/order-progress-links/orders', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/order-progress-links/:id/revoke', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/order-progress-queue', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/order-progress-queue/:orderId/dismiss', methods: ['POST'], corsScope: 'admin' },

  // Admin: /admin/r2-media-upload/* & /admin/r2-video-upload (3 entries / 3 endpoints)
  { pattern: '/admin/r2-media-upload/prepare', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/r2-media-upload/complete', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/r2-video-upload', methods: ['POST'], corsScope: 'admin' },

  // Store: /store/track/resolve (1 entry / 1 endpoint; confirm stays in Express)
  { pattern: '/store/track/resolve', methods: ['POST'], corsScope: 'store' },
] as const

/**
 * Step 2B-2 pure PG domain routes (113 path entries / 122 method+path endpoints):
 * - /admin/unified-orders/* (19 entries / 21 endpoints; standard Admin IAM + RBAC)
 * - /admin/order-media/* (4 entries / 4 endpoints; pds-logs in Admin IAM, pds-import/* in dual IAM/CLI scope)
 * - /admin/marketing-hub/* (16 entries / 17 endpoints; isolated HMAC S2S auth domain)
 * - /admin/tracking/* (16 entries / 17 endpoints; standard Admin IAM + RBAC)
 * - /store/tracking/behavior (1 entry / 1 endpoint; publishable-key + IP rate-limit; config already in Step 2A)
 * - /webhooks/tracking/crm-inquiry (1 entry / 1 endpoint; HMAC rawBody + gateway budget)
 * - /admin/catalog-cli/* pure PG content/ops subdomains (56 entries / 61 endpoints; isolated CLI auth + 426 version gate)
 *
 * Routes deferred at Step 2B-2 (see later manifests for subsequent migrations):
 * - POST /admin/unified-orders (createUnifiedOrder -> genericLine -> scope.resolve('product'))
 * - PATCH /admin/unified-orders/:id/milestones (syncNativeMilestone -> Modules.INVENTORY/ORDER + Medusa workflows)
 * - POST /admin/tracking/dispatch & POST /admin/tracking/events/:id/replay (dispatcher(req.scope) -> Query graph & invoiceOrderSnapshot)
 * - GET /admin/tracking/feeds/{status,audit,sample} & POST /admin/tracking/feeds/refresh (feeds -> storefrontChannel & catalogVariantBatch)
 * - POST /store/tracking/attribution (req.scope.resolve('query').graph + validateCartBearer customer auth)
 * - POST /admin/catalog-cli/landing/{validate,preview} & POST /admin/catalog-cli/landing/:id/refresh (landingContext -> storefrontChannel/storefrontCatalog)
 * - POST /admin/catalog-cli/tracking/events/:id/replay & /admin/catalog-cli/tracking/feeds/{status,audit,sample,refresh} (same req.scope deps as /admin/tracking)
 * - All excluded Medusa commerce/pay/category catalog-cli subdomains (products, catalog, categories, pay, media, taxonomy, storefront, whoami)
 */
export const STEP2B2_FASTIFY_ROUTES: readonly FastifyRouteEntry[] = [
  // Admin: /admin/unified-orders/* pure PG routes (19 entries / 21 endpoints; POST / & PATCH /:id/milestones stay in Express)
  { pattern: '/admin/unified-orders', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/products', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/payment-links/claim', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/progress-notices/batch/preview', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/progress-notices/batch', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/progress-notices/batches/:batchId/notice-link', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/progress-notices/batches/:batchId', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/progress-notice-emails/:emailOutboxId/retry', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/:id', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/:id/pricing', methods: ['PATCH'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/:id/manual-refunds', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/:id/progress-notices', methods: ['GET', 'POST'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/:id/progress-notices/:deliveryId/notice-link', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/:id/progress-notices/:deliveryId/retry', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/:id/stage-media/presign', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/:id/stage-media/versions/visibility', methods: ['PATCH'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/:id/stage-media/versions', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/:id/stage-media', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/unified-orders/:id/stage-media/:mediaId', methods: ['PATCH', 'DELETE'], corsScope: 'admin' },

  // Admin: /admin/order-media/* pure PG routes (4 entries / 4 endpoints)
  { pattern: '/admin/order-media/pds-logs', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/order-media/pds-import/plan', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/order-media/pds-import/presign', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/order-media/pds-import/commit', methods: ['POST'], corsScope: 'admin' },

  // Isolated Admin-prefixed S2S domain: /admin/marketing-hub/* (16 entries / 17 endpoints)
  { pattern: '/admin/marketing-hub', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/capabilities', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/candidates/products', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/candidates/daily', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/high-custom-pins', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/high-custom-pins/logs', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/high-custom-pins/:scope', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/high-custom-pins/:scope/diff', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/high-custom-pins/:scope/draft', methods: ['PUT', 'DELETE'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/high-custom-pins/:scope/history', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/high-custom-pins/:scope/history/:version', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/high-custom-pins/:scope/prepend', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/high-custom-pins/:scope/publish', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/high-custom-pins/:scope/reset', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/high-custom-pins/:scope/rollback', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/marketing-hub/high-custom-pins/:scope/validate', methods: ['POST'], corsScope: 'admin' },

  // Admin: /admin/tracking/* pure PG routes (16 entries / 17 endpoints; dispatch, replay, feed refresh stay in Express)
  { pattern: '/admin/tracking/overview', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/tracking/events', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/tracking/events/:id', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/tracking/attributions', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/tracking/channels', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/tracking/channels/:channel', methods: ['PUT'], corsScope: 'admin' },
  { pattern: '/admin/tracking/channels/:channel/secret', methods: ['PUT'], corsScope: 'admin' },
  { pattern: '/admin/tracking/channels/:channel/test-event', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/tracking/schema', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/tracking/audit', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/tracking/rules', methods: ['GET', 'PUT'], corsScope: 'admin' },
  { pattern: '/admin/tracking/rules/validate', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/tracking/rules/preview', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/tracking/rules/publish', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/tracking/rules/rollback', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/tracking/inquiry-summary', methods: ['GET'], corsScope: 'admin' },

  // Store: /store/tracking/behavior (1 entry / 1 endpoint; attribution stays in Express)
  { pattern: '/store/tracking/behavior', methods: ['POST'], corsScope: 'store' },

  // Webhooks: /webhooks/tracking/crm-inquiry (1 entry / 1 endpoint)
  { pattern: '/webhooks/tracking/crm-inquiry', methods: ['POST'] },

  // Isolated Admin-prefixed CLI domain: /admin/catalog-cli/* pure PG content & ops subdomains (56 entries / 61 endpoints)
  // banners/* (3 entries / 4 endpoints)
  { pattern: '/admin/catalog-cli/banners', methods: ['GET', 'POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/banners/media/prepare', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/banners/media/complete', methods: ['POST'], corsScope: 'admin' },

  // stories/* (11 entries / 12 endpoints)
  { pattern: '/admin/catalog-cli/stories', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/stories/media/prepare', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/stories/media/complete', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/stories/:placement', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/stories/:placement/diff', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/stories/:placement/draft', methods: ['PUT', 'DELETE'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/stories/:placement/history', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/stories/:placement/prepend', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/stories/:placement/publish', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/stories/:placement/rollback', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/stories/:placement/validate', methods: ['POST'], corsScope: 'admin' },

  // high-custom-pins/* (10 entries / 11 endpoints)
  { pattern: '/admin/catalog-cli/high-custom-pins', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/high-custom-pins/:scope', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/high-custom-pins/:scope/diff', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/high-custom-pins/:scope/draft', methods: ['PUT', 'DELETE'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/high-custom-pins/:scope/history', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/high-custom-pins/:scope/prepend', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/high-custom-pins/:scope/publish', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/high-custom-pins/:scope/reset', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/high-custom-pins/:scope/rollback', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/high-custom-pins/:scope/validate', methods: ['POST'], corsScope: 'admin' },

  // daily/* (7 entries / 7 endpoints)
  { pattern: '/admin/catalog-cli/daily/list', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/daily/status', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/daily/upsert', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/daily/publish', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/daily/unpublish', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/daily/media/prepare', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/daily/media/complete', methods: ['POST'], corsScope: 'admin' },

  // reviews/* (7 entries / 8 endpoints)
  { pattern: '/admin/catalog-cli/reviews/list', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/reviews/status', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/reviews/policy', methods: ['GET', 'POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/reviews/upsert', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/reviews/moderate', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/reviews/media/prepare', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/reviews/media/complete', methods: ['POST'], corsScope: 'admin' },

  // landing/* pure PG subset (4 entries / 4 endpoints; preview and refresh follow in Step 5A-2A)
  { pattern: '/admin/catalog-cli/landing/schema', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/landing/:id/status', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/landing/:id/revoke', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/landing/:id', methods: ['GET'], corsScope: 'admin' },

  // tracking/* pure PG subset (14 entries / 15 endpoints; replay & feed refresh stay in Express)
  { pattern: '/admin/catalog-cli/tracking/attributions', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/audit', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/channels', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/channels/:channel', methods: ['PUT'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/channels/:channel/secret', methods: ['PUT'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/channels/:channel/test-event', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/events', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/inquiry-summary', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/rules', methods: ['GET', 'PUT'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/rules/validate', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/rules/preview', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/rules/publish', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/rules/rollback', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/schema', methods: ['GET'], corsScope: 'admin' },
] as const

/** Step 4B adds 40 entries / 44 endpoints. Payment requests remain on Express. */
export const STEP4B_FASTIFY_ROUTES: readonly FastifyRouteEntry[] = [
  { pattern: '/store/account/profile', methods: ['GET', 'PATCH'], corsScope: 'store' },
  { pattern: '/store/account/password', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/password/otp', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/addresses', methods: ['GET', 'POST'], corsScope: 'store' },
  { pattern: '/store/account/addresses/:addressId', methods: ['PATCH', 'DELETE'], corsScope: 'store' },
  { pattern: '/store/account/auth/otp/request', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/auth/otp/verify', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/auth/password/login', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/auth/password/reset', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/auth/google/challenge', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/auth/google', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/auth/refresh', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/auth/logout', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/orders', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/account/orders/unified', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/account/orders/unified/:id', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/account/orders/studio', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/account/orders/studio/detail', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/account/studio-orders/:orderNo', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/account/products', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/account/products/detail', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/account/products/:orderNo', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/account/chat-history', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/account/chat-history/media', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/account/chat-session', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/chat-notice/:token', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/account/chat-notice/:token/guest-session', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/chat-notice/otp/request', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/account/chat-notice/otp/verify', methods: ['POST'], corsScope: 'store' },

  { pattern: '/store/customers/me/legacy-orders', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/customers/me/wishlist', methods: ['GET', 'POST'], corsScope: 'store' },
  { pattern: '/store/customers/me/wishlist/merge-guest', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/review-media-upload/prepare', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/review-media-upload/complete', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/review-video-upload', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/tracking/events', methods: ['POST'], corsScope: 'store' },

  { pattern: '/auth/staff/iam/callback', methods: ['GET'], corsScope: 'auth' },
  { pattern: '/admin/order-progress', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/order-progress-links', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/internal/order-progress-links', methods: ['POST'] },
] as const

// Step 5A-1. Public XML feeds deliberately have no Store key or CORS scope.
export const STEP5A1_FASTIFY_ROUTES: readonly FastifyRouteEntry[] = [
  { pattern: '/store/catalog/products', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/catalog/products/:handle', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/homepage-banners', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/catalog/high-custom-pins', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/category-pages/:id', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/catalog-feed', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/legacy', methods: ['GET'], corsScope: 'store' },
  { pattern: '/feeds/:platform', methods: ['GET'] },
  { pattern: '/store/feeds/:platform', methods: ['GET'], corsScope: 'store' },
  { pattern: '/admin/tracking/feeds/status', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/tracking/feeds/audit', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/tracking/feeds/sample', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/feeds/status', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/feeds/audit', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/feeds/sample', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/whoami', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/taxonomy', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/storefront/config', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/catalog/list', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/catalog/products/:handle', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/products/list', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/products/status', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/categories/schema', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/categories/:handle/diff', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/categories/:handle/history', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/categories/:handle/page', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/categories/:handle/validate', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/landing/validate', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/products/option-suggestions', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/products/option-governance', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/products/option-governance/products', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/products/option-governance/merge/preview', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/product-specs', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/product-specs/:product_id', methods: ['GET'], corsScope: 'admin' },
] as const

// Step 5A-2A: 18 content and preview operations, two admin PUTs, three category changes and product status.
export const STEP5A2A_FASTIFY_ROUTES: readonly FastifyRouteEntry[] = [
  { pattern: '/admin/catalog-cli/categories/:handle/draft/:draftId/revoke', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/categories/:handle/draft', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/categories/:handle/revalidate', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/categories/media/complete', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/categories/media/prepare', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/landing/:id/refresh', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/landing/preview', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/media/complete', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/media/prepare', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/feeds/refresh', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/category-preview/handoff', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/landing-preview/handoff', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/tracking/feeds/refresh', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/store/feedback', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/internal/category-preview/exchange', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/internal/landing-preview/exchange', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/internal/category-preview/:id', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/internal/landing-preview/:id', methods: ['GET'], corsScope: 'store' },
  { pattern: '/admin/custom-orders/product-specs/:product_id', methods: ['PUT'], corsScope: 'admin' },
  { pattern: '/admin/products/option-governance/library', methods: ['PUT'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/categories/:handle/publish', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/categories/:handle/reset', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/categories/:handle/rollback', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/products/:id/status', methods: ['POST'], corsScope: 'admin' },
] as const

export const STEP5A2B_FASTIFY_ROUTES: readonly FastifyRouteEntry[] = [
  { pattern: '/admin/catalog-cli/products/upsert', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/products/publish', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/products/:id/options/:optionId/sync', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/products/option-governance/merge/apply', methods: ['POST'], corsScope: 'admin' },
] as const

/**
 * Step 3B pure PG admin invoice & payment-bills read/PDF routes (7 path entries / 7 endpoints).
 * Retained on Express (5 write routes requiring Medusa workflows/Modules when D4U_INVOICE_WRITE_MODE=off
 * or mutating legacy Medusa "order" invoices):
 * - POST /admin/invoices
 * - POST /admin/invoices/:number
 * - POST /admin/invoices/:number/void
 * - POST /admin/invoices/:number/payment-policy
 * - POST /admin/invoices/:number/resend
 */
export const STEP3B_FASTIFY_ROUTES: readonly FastifyRouteEntry[] = [
  { pattern: '/admin/payment-bills', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/payment-bills/pdf', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/payment-bills/:source', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/payment-bills/:source/:ref', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/invoices', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/invoices/:number', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/invoices/:number/history', methods: ['GET'], corsScope: 'admin' },
] as const

/**
 * Step 3C pure-PG admin ops/reconciliation/management, pay CLI reads, store invoice reads/SSE,
 * store staff reads, and woo-legacy webhook routes (18 path entries / 22 endpoints).
 *
 * Retained on Express (honestly deferred — zero fake `req.scope`):
 * - `/admin/invoices/*` 5 write routes (Medusa workflows/Modules for legacy `"order"` or `D4U_INVOICE_WRITE_MODE=off`)
 * - `/admin/catalog-cli/pay/invoices` POST + `/:number/{resend,void}` POST (3 write endpoints)
 * - `/store/invoices/{by-token/:token,:number}/{method,payment,complete}` POST (6 legacy checkout write endpoints)
 * - `/store/staff/invoices` POST + `/:number` POST (2 write endpoints)
 * - 8 shared cart/invoice payment & PSP webhook routes (`/store/payments/{resolve,intents*,returns/confirm}`,
 *   `/webhooks/oceanpayment`, `/hooks/payment/paypal_paypal`) -> Step 5B
 */
export const STEP3C_FASTIFY_ROUTES: readonly FastifyRouteEntry[] = [
  // Admin standard IAM + RBAC + crmPrincipal (6 path entries / 8 endpoints)
  { pattern: '/admin/payment-reconciliation/anomalies', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/legacy-orders', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/order-management', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/order-management/pdf', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/email-management', methods: ['GET', 'POST'], corsScope: 'admin' },
  { pattern: '/admin/store-management/:section', methods: ['GET', 'POST'], corsScope: 'admin' },

  // Admin Catalog CLI pay read & link (3 path entries / 4 endpoints)
  { pattern: '/admin/catalog-cli/pay/invoices', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/pay/invoices/:number', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/pay/invoices/:number/link', methods: ['GET', 'POST'], corsScope: 'admin' },

  // Store payment-policy, invoice reads & native SSE (4 path entries / 4 endpoints)
  { pattern: '/store/payment-policy', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/invoices/by-token/:token', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/invoices/:number/events', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/invoices/:number', methods: ['GET'], corsScope: 'store' },

  // Store Staff Feishu-guarded reads (4 path entries / 4 endpoints)
  { pattern: '/store/staff/session', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/staff/invoices', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/staff/invoices/:number', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/staff/invoices/:number/history', methods: ['GET'], corsScope: 'store' },

  // Webhooks: pure-PG woo-legacy (1 path entry / 2 endpoints)
  { pattern: '/webhooks/woo-legacy/:gateway', methods: ['GET', 'POST'] },
] as const

// Native-only endpoints have no fallback route.ts. Keep them separate from migration parity checks.
export const SITE_PUBLISH_ROUTES: readonly FastifyRouteEntry[] = [
  { pattern: '/admin/catalog-cli/site/snapshot', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/site/status', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/site/previews/upload-url', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/site/previews', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/site/previews/:preview_id', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/site/publish', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/site/approvals/:approval_id', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/site/approvals/:approval_id/decision', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/site/releases', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/site/rollback', methods: ['POST'], corsScope: 'admin' },
] as const

/**
 * Step 3D pure-PG customization, payment cards, shipping fee bills, guest deposits,
 * account payment requests, unified order creation, order center reads/replay,
 * flow-sync internal endpoints, and tracking dispatch/replay routes
 * (48 path entries / 52 method+path endpoints).
 *
 * Honestly retained on Express (zero fake `req.scope` — depend on Medusa `Modules.ORDER`
 * when `CUSTOM_NATIVE_ANCHOR_ENABLED=true`, cancelling legacy anchored orders, or
 * executing native order-center workflows):
 * - POST /admin/custom-orders/:id/payments
 * - POST /admin/custom-orders/:id/cancel
 * - POST /admin/payment-cards/:id/payments
 * - POST /store/custom-orders/:id/payments
 * - POST /store/custom-orders/payment-intents/:id/capture
 * - POST /store/payment-cards/:token/intents
 * - POST /store/payment-cards/:token/payment-intents
 * - POST /store/payment-cards/:token/payment-intents/:intentId/capture
 * - POST /store/payment-cards/:token/payment-intents/:intentId/status
 * - POST /store/payment-cards/returns/confirm
 * - POST /admin/order-center/orders/:id/actions
 * - POST /store/order-center/orders/:id/actions
 */
export const STEP3D_FASTIFY_ROUTES: readonly FastifyRouteEntry[] = [
  // Admin custom orders (19 path entries / 21 endpoints; 3 product-specs already in Step 5A)
  { pattern: '/admin/custom-orders', methods: ['GET', 'POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/drafts', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/context', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/policies', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/outbox', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/outbox/:id/retry', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/outbox/:id/replay', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/payment-intents', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/payment-intents/:id/refund', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/refunds', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/refunds/:id/close', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/:id', methods: ['GET', 'PATCH'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/:id/advance-stage', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/:id/artifacts', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/:id/artifacts/:artifactId/review', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/:id/quote-revisions', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/:id/refunds', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/:id/ship', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/custom-orders/:id/complete', methods: ['POST'], corsScope: 'admin' },

  // Admin payment cards (2 path entries / 3 endpoints; /:id/payments stays on Express)
  { pattern: '/admin/payment-cards', methods: ['GET', 'POST'], corsScope: 'admin' },
  { pattern: '/admin/payment-cards/:id/cancel', methods: ['POST'], corsScope: 'admin' },

  // Admin shipping fee bills (4 path entries / 5 endpoints)
  { pattern: '/admin/shipping-fee-bills', methods: ['GET', 'POST'], corsScope: 'admin' },
  { pattern: '/admin/shipping-fee-bills/:id', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/shipping-fee-bills/:id/cancel', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/shipping-fee-bills/:id/refund', methods: ['POST'], corsScope: 'admin' },

  // Store custom orders (5 path entries / 5 endpoints; payments & capture stay on Express)
  { pattern: '/store/custom-orders', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/custom-orders/:id', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/custom-orders/:id/artifacts/:artifactId/review', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/custom-orders/:id/payment-intents', methods: ['POST'], corsScope: 'store' },
  { pattern: '/store/custom-orders/self-serve-deposit', methods: ['POST'], corsScope: 'store' },

  // Store payment cards (2 path entries / 2 endpoints; intents/capture/status/returns stay on Express)
  { pattern: '/store/payment-cards/:token', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/payment-cards/:token/payment-intents/:intentId/dispatch', methods: ['POST'], corsScope: 'store' },

  // Store guest deposits (1 path entry / 1 endpoint)
  { pattern: '/store/guest-deposits', methods: ['POST'], corsScope: 'store' },

  // Store account payment requests (1 path entry / 1 endpoint)
  { pattern: '/store/account/orders/payment-requests', methods: ['GET'], corsScope: 'store' },

  // Admin unified orders create (1 path entry / 1 endpoint; GET already in Step 2B-2)
  { pattern: '/admin/unified-orders', methods: ['POST'], corsScope: 'admin' },

  // Admin & Store order center reads + replay (7 path entries / 7 endpoints; actions stay on Express)
  { pattern: '/admin/order-center', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/order-center/orders', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/order-center/orders/:id', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/order-center/events/replay', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/order-center/:id', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/store/order-center/orders', methods: ['GET'], corsScope: 'store' },
  { pattern: '/store/order-center/orders/:id', methods: ['GET'], corsScope: 'store' },

  // Admin internal flow-sync (3 path entries / 3 endpoints; isolated x-flow-sync-token auth)
  { pattern: '/admin/internal/flow-sync/state', methods: ['GET'], corsScope: 'admin' },
  { pattern: '/admin/internal/flow-sync/apply-batch', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/internal/flow-sync/media-transferred', methods: ['POST'], corsScope: 'admin' },

  // Admin & CLI tracking dispatch / replay (3 path entries / 3 endpoints)
  { pattern: '/admin/tracking/dispatch', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/tracking/events/:id/replay', methods: ['POST'], corsScope: 'admin' },
  { pattern: '/admin/catalog-cli/tracking/events/:id/replay', methods: ['POST'], corsScope: 'admin' },
] as const

/**
 * Step 3E isolated one-way P0 Woo Mobile & CRM compatibility pure-PG plugin routes
 * (25 path entries / 31 method+path endpoints).
 *
 * Honestly retained on Express (zero fake `req.scope` — depend on Medusa
 * `createOrderWorkflow` / `Modules.LOCKING` when `D4U_INVOICE_WRITE_MODE` is
 * off/channels or operating on legacy Medusa `"order"` records):
 * - POST /wp-json/cus365d/v1/auto_create_order
 * - POST /wp-json/wc/v3/orders
 * - POST /wp-json/wc/v3/orders/:id
 * - PUT /wp-json/wc/v3/orders/:id
 * - DELETE /wp-json/wc/v3/orders/:id
 */
export const STEP3E_WOO_FASTIFY_ROUTES: readonly FastifyRouteEntry[] = [
  // CRM order status (1 path entry / 2 endpoints)
  { pattern: '/wp-json/cus365d/v1/get_order_status', methods: ['GET', 'POST'] },

  // Woo REST order reads & notes (3 path entries / 3 endpoints)
  { pattern: '/wp-json/wc/v3/orders', methods: ['GET'] },
  { pattern: '/wp-json/wc/v3/orders/:id', methods: ['GET'] },
  { pattern: '/wp-json/wc/v3/orders/:id/notes', methods: ['GET'] },

  // Woo REST products, totals, settings & system status (6 path entries / 6 endpoints)
  { pattern: '/wp-json/wc/v3/products', methods: ['GET'] },
  { pattern: '/wp-json/wc/v3/reports/orders/totals', methods: ['GET'] },
  { pattern: '/wp-json/wc/v3/settings/general', methods: ['GET'] },
  { pattern: '/wp-json/wc/v3/settings/wc_admin', methods: ['GET'] },
  { pattern: '/wp-json/wc/v3/settings/wc_admin/:id', methods: ['GET'] },
  { pattern: '/wp-json/wc/v3/system_status', methods: ['GET'] },

  // Woo discovery, onboarding & analytics (7 path entries / 7 endpoints)
  { pattern: '/wp-json', methods: ['GET'] },
  { pattern: '/wp-json/wc-admin/onboarding/tasks', methods: ['GET'] },
  { pattern: '/wp-json/wc-analytics/leaderboards', methods: ['GET'] },
  { pattern: '/wp-json/wc-analytics/leaderboards/products', methods: ['GET'] },
  { pattern: '/wp-json/wc-analytics/reports/orders/stats', methods: ['GET'] },
  { pattern: '/wp-json/wc-analytics/reports/revenue/stats', methods: ['GET'] },
  { pattern: '/wp-json/wc-analytics/reports/products', methods: ['GET'] },

  // WP REST users/me & application passwords (3 path entries / 4 endpoints)
  { pattern: '/wp-json/wp/v2/users/me', methods: ['GET'] },
  { pattern: '/wp-json/wp/v2/users/me/application-passwords', methods: ['GET', 'POST'] },
  { pattern: '/wp-json/wp/v2/users/me/application-passwords/:uuid', methods: ['DELETE'] },

  // WP Admin, Login & XML-RPC discovery/pairing (5 path entries / 9 endpoints)
  { pattern: '/wp-admin', methods: ['GET', 'POST'] },
  { pattern: '/wp-admin/admin-ajax.php', methods: ['GET'] },
  { pattern: '/wp-admin/authorize-application.php', methods: ['GET', 'POST'] },
  { pattern: '/wp-login.php', methods: ['GET', 'POST'] },
  { pattern: '/xmlrpc.php', methods: ['GET', 'POST'] },
] as const

// Migrated endpoints with a corresponding legacy route.
// Complete deterministic manifest of all migrated routes owned by the Fastify coprocess
// (Step 2A + Step 2B-1 + Step 2B-2 + Step 4B + Step 5A-1 + Step 5A-2A/B + Step 3B + Step 3C + Step 3D + Step 3E).
export const FASTIFY_COPROCESS_ROUTES: readonly FastifyRouteEntry[] = [
  ...STEP2A_FASTIFY_ROUTES,
  ...STEP2B1_FASTIFY_ROUTES,
  ...STEP2B2_FASTIFY_ROUTES,
  ...STEP4B_FASTIFY_ROUTES,
  ...STEP5A1_FASTIFY_ROUTES,
  ...STEP5A2A_FASTIFY_ROUTES,
  ...STEP5A2B_FASTIFY_ROUTES,
  ...STEP3B_FASTIFY_ROUTES,
  ...STEP3C_FASTIFY_ROUTES,
  ...STEP3D_FASTIFY_ROUTES,
  ...STEP3E_WOO_FASTIFY_ROUTES,
] as const

export const FASTIFY_ROUTES = [...FASTIFY_COPROCESS_ROUTES, ...SITE_PUBLISH_ROUTES] as const

interface CompiledRoute {
  readonly pattern: string
  readonly regex: RegExp
  readonly methods: ReadonlySet<string>
  readonly corsScope?: CorsScope
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function compilePattern(pattern: string): RegExp {
  const normalized = pattern === '/' ? '' : pattern.replace(/\/+$/, '')
  const segments = normalized.split('/').filter(Boolean)
  const regexBody = segments
    .map(segment => (segment.startsWith(':') ? '[^/]+' : escapeRegex(segment)))
    .join('/')
  return new RegExp(`^/${regexBody}/?$`)
}

export function extractPathname(rawUrl: string | undefined): string {
  if (!rawUrl) return '/'
  const queryIdx = rawUrl.indexOf('?')
  return queryIdx === -1 ? rawUrl : rawUrl.slice(0, queryIdx)
}

export interface RouteMatcher {
  match(method: string | undefined, rawUrl: string | undefined, headers?: IncomingHttpHeaders): FastifyRouteEntry | undefined
  readonly routes: readonly FastifyRouteEntry[]
}

export function createRouteMatcher(entries: readonly FastifyRouteEntry[] = FASTIFY_ROUTES): RouteMatcher {
  const compiled: Array<{ entry: FastifyRouteEntry; compiled: CompiledRoute }> = entries.map(entry => {
    const allowed = new Set<string>(entry.methods)
    if (allowed.has('GET')) allowed.add('HEAD')
    return {
      entry,
      compiled: {
        pattern: entry.pattern,
        regex: compilePattern(entry.pattern),
        methods: allowed,
        corsScope: entry.corsScope,
      },
    }
  })

  return {
    routes: entries,
    match(method, rawUrl, headers) {
      if (!method) return undefined
      const upperMethod = method.toUpperCase()
      const pathname = extractPathname(rawUrl)

      for (const { entry, compiled: route } of compiled) {
        if (!route.regex.test(pathname)) continue
        if (route.methods.has(upperMethod)) return entry
        if (upperMethod === 'OPTIONS' && route.corsScope) {
          const requestedRaw = headers?.['access-control-request-method']
          const requested = (Array.isArray(requestedRaw) ? requestedRaw[0] : requestedRaw)?.trim().toUpperCase()
          if (requested && route.methods.has(requested)) return entry
        }
      }
      return undefined
    },
  }
}
