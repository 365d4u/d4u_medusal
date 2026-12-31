import type { IncomingHttpHeaders } from 'node:http'
import type { CorsScope } from './cors'

export type RouteMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface FastifyRouteEntry {
  readonly pattern: string
  readonly methods: readonly RouteMethod[]
  readonly corsScope?: CorsScope
}

/**
 * Deterministic manifest of all routes owned by the Step 2A Fastify coprocess.
 * Only requests matching an entry here (and matching an allowed method or CORS preflight
 * for an allowed method) are dispatched to Fastify; every other request passes untouched
 * to Medusa's Express stack.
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

export function createRouteMatcher(entries: readonly FastifyRouteEntry[] = STEP2A_FASTIFY_ROUTES): RouteMatcher {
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
