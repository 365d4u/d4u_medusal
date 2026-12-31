import type { FastifyReply, FastifyRequest } from 'fastify'

export type CorsScope = 'store' | 'admin' | 'auth'

export interface CorsConfig {
  storeCors?: string
  adminCors?: string
  authCors?: string
}

type OriginMatcher = string | RegExp

const DEFAULT_ALLOWED_METHODS = 'GET,HEAD,PUT,PATCH,POST,DELETE'

function buildRegexpIfValid(value: string): RegExp | undefined {
  const match = /^\/(.+)\/([a-z]*)$/.exec(value)
  if (!match) return undefined
  try {
    return new RegExp(match[1], match[2])
  } catch {
    return undefined
  }
}

export function parseCorsOrigins(raw: string | undefined): OriginMatcher[] {
  if (!raw) return []
  return raw
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => buildRegexpIfValid(part) ?? part)
}

function isOriginAllowed(origin: string, matchers: OriginMatcher[]): boolean {
  for (const matcher of matchers) {
    if (matcher === '*') return true
    if (typeof matcher === 'string') {
      if (matcher === origin) return true
    } else if (matcher.test(origin)) {
      return true
    }
  }
  return false
}

export function appendVaryHeader(reply: FastifyReply, field: string): void {
  const existing = reply.getHeader('vary')
  const raw = Array.isArray(existing)
    ? existing.join(', ')
    : typeof existing === 'string'
      ? existing
      : ''
  const parts = raw
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
  if (!parts.some(part => part.toLowerCase() === field.toLowerCase())) {
    parts.push(field)
    reply.header('vary', parts.join(', '))
  }
}

export function corsScopeForPath(pathname: string): CorsScope | undefined {
  if (pathname === '/store' || pathname.startsWith('/store/')) return 'store'
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return 'admin'
  if (pathname === '/auth' || pathname.startsWith('/auth/')) return 'auth'
  return undefined
}

/**
 * Mirrors Medusa ApiLoader's `cors({ origin: parseCorsOrigins(...), credentials: true, preflightContinue: false })`
 * behavior for `/store/*`, `/admin/*`, and `/auth/*` routes without adding an extra plugin dependency.
 * Returns `true` if a preflight OPTIONS response was sent and processing should stop.
 */
export function applyCorsHeaders(
  request: FastifyRequest,
  reply: FastifyReply,
  scope: CorsScope,
  config?: CorsConfig,
): boolean {
  const rawCors = scope === 'store'
    ? (config?.storeCors ?? process.env.STORE_CORS)
    : scope === 'admin'
      ? (config?.adminCors ?? process.env.ADMIN_CORS)
      : (config?.authCors ?? process.env.AUTH_CORS)
  const matchers = parseCorsOrigins(rawCors)
  const originHeader = request.headers.origin
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader

  if (origin && isOriginAllowed(origin, matchers)) {
    reply.header('access-control-allow-origin', origin)
    appendVaryHeader(reply, 'Origin')
    reply.header('access-control-allow-credentials', 'true')
  }

  if (request.method === 'OPTIONS') {
    reply.header('access-control-allow-methods', DEFAULT_ALLOWED_METHODS)
    const reqHeaders = request.headers['access-control-request-headers']
    const allowHeaders = Array.isArray(reqHeaders) ? reqHeaders.join(', ') : reqHeaders
    if (allowHeaders) {
      reply.header('access-control-allow-headers', allowHeaders)
      appendVaryHeader(reply, 'Access-Control-Request-Headers')
    }
    reply.header('content-length', '0')
    reply.code(204).send()
    return true
  }

  return false
}
