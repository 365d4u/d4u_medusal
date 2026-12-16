import { getStaffConsoleOrigin } from './config'

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export type CsrfValidationResult =
  | { ok: true; expectedOrigin: string }
  | { ok: false; status: 403; code: 'CSRF_FORBIDDEN'; message: string; expectedOrigin: string }

function extractOriginFromHeader(raw: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.toLowerCase() === 'null') return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch {
    return null
  }
}

/**
 * Enforces same-origin verification on state-changing BFF requests using `Origin`
 * (or `Referer` as fallback when `Origin` is omitted). Fails closed with 403 CSRF_FORBIDDEN.
 */
export function validateCsrfSameOrigin(
  request: { method?: string; headers: Headers; url?: string },
  options?: { allowedOrigin?: string; enforceSafeMethods?: boolean }
): CsrfValidationResult {
  const method = (request.method || 'POST').toUpperCase()
  const expectedOrigin = options?.allowedOrigin || getStaffConsoleOrigin(request)

  if (!options?.enforceSafeMethods && SAFE_HTTP_METHODS.has(method)) {
    return { ok: true, expectedOrigin }
  }

  const originHeader = request.headers.get('origin')
  if (originHeader !== null) {
    const parsedOrigin = extractOriginFromHeader(originHeader)
    if (parsedOrigin && parsedOrigin === expectedOrigin) {
      return { ok: true, expectedOrigin }
    }
    return {
      ok: false,
      status: 403,
      code: 'CSRF_FORBIDDEN',
      message: '跨站请求来源不匹配 / Cross-origin request rejected by CSRF guard.',
      expectedOrigin,
    }
  }

  const refererHeader = request.headers.get('referer')
  if (refererHeader !== null) {
    const parsedRefererOrigin = extractOriginFromHeader(refererHeader)
    if (parsedRefererOrigin && parsedRefererOrigin === expectedOrigin) {
      return { ok: true, expectedOrigin }
    }
    return {
      ok: false,
      status: 403,
      code: 'CSRF_FORBIDDEN',
      message: '跨站 Referer 不匹配 / Cross-origin referer rejected by CSRF guard.',
      expectedOrigin,
    }
  }

  return {
    ok: false,
    status: 403,
    code: 'CSRF_FORBIDDEN',
    message: '缺少同源 Origin/Referer 请求头 / Missing Origin or Referer header.',
    expectedOrigin,
  }
}

export function createCsrfForbiddenResponse(message?: string): Response {
  return Response.json(
    {
      code: 'CSRF_FORBIDDEN',
      message: message || '跨站请求已被拦截 / Cross-origin request rejected by CSRF guard.',
    },
    { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
  )
}
