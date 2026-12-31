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
 * Routes with genuine req.scope / Medusa module dependencies remain on Express:
 * - GET /auth/staff/iam/callback (Modules.USER via login(req.scope))
 * - POST /internal/order-progress-links (Modules.CUSTOMER via resolveOrEnsureCustomer)
 * - POST /admin/order-progress & POST /admin/order-progress-links (Modules.CUSTOMER)
 * - POST /store/track/confirm (Modules.PRODUCT + Query graph via issueFlowCard)
 * - POST /store/review-media-upload/{prepare,complete} & POST /store/review-video-upload
 *   (Medusa authenticate('customer', ...) + accounts(req.scope).checkAccess -> Modules.AUTH/CUSTOMER)
 */
export const STEP2B1_FASTIFY_ROUTES: readonly FastifyRouteEntry[] = [
  // Auth: /auth/staff/iam/* (7 entries / 7 endpoints; callback stays in Express)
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

  // Store: /store/track/resolve (1 entry / 1 endpoint; confirm & review-*-upload stay in Express)
  { pattern: '/store/track/resolve', methods: ['POST'], corsScope: 'store' },
] as const

/**
 * Complete deterministic manifest of all routes owned by the Fastify coprocess
 * (Step 2A + Step 2B-1). Only requests matching an entry here (and matching an
 * allowed method or CORS preflight for an allowed method) are dispatched to Fastify;
 * every other request passes untouched to Medusa's Express stack.
 */
export const FASTIFY_COPROCESS_ROUTES: readonly FastifyRouteEntry[] = [
  ...STEP2A_FASTIFY_ROUTES,
  ...STEP2B1_FASTIFY_ROUTES,
] as const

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

export function createRouteMatcher(entries: readonly FastifyRouteEntry[] = FASTIFY_COPROCESS_ROUTES): RouteMatcher {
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
