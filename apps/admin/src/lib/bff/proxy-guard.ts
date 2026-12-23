/**
 * Strict BFF proxy path allowlist & SSRF / path-traversal guard.
 * Every segment passed to `/api/admin/[...path]` must pass this validator before
 * constructing the upstream `${MEDUSA_BACKEND_URL}/admin/...` URL.
 */

export const ALLOWED_ADMIN_PROXY_PREFIXES = [
  'custom-orders',
  'payment-cards',
  'order-center',
  'orders',
  'fulfillments',
  'payments',
  'order-management',
  'legacy-orders',
  'invoices',
  'payment-bills',
  'shipping-fee-bills',
  'payment-reconciliation',
  'customers',
  'customer-tools',
  'products',
  'product-categories',
  'product-options',
  'product-tags',
  'inventory-items',
  'stock-locations',
  'r2-video-upload',
  'r2-media-upload',
  'staff-access',
  'staff',
  'users',
  'stores',
  'regions',
  'currencies',
  'sales-channels',
  'store-management',
  'tracking',
  'email-management',
  'promotions',
  'price-lists',
] as const

export type ProxyPathValidationResult =
  | { ok: true; adminPath: string; prefix: string }
  | { ok: false; status: number; code: string; message: string; allow?: string }

const CONTROL_OR_SPACE_RE = /[\s\x00-\x1f\x7f\\]/
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i
const PROTOCOL_LIKE_RE = /^[a-z][a-z0-9+.-]*:/i
const SELF_SERVE_BILL_KEY_RE = /^self_serve_deposit:co_[A-Za-z0-9_-]{1,125}$/

export function validateAdminProxySegments(
  segments: readonly string[] | undefined | null,
  method?: string
): ProxyPathValidationResult {
  if (!Array.isArray(segments) || segments.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PROXY_PATH',
      message: 'Missing admin API path.',
    }
  }

  const normalized: string[] = []
  for (const rawSeg of segments) {
    if (typeof rawSeg !== 'string') {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_PROXY_PATH',
        message: 'Invalid path segment.',
      }
    }
    const seg = rawSeg.trim()
    if (!seg) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_PROXY_PATH',
        message: 'Empty path segment is not allowed.',
      }
    }
    const isAllowedDepositBillKey =
      normalized.length === 1 &&
      normalized[0] === 'payment-bills' &&
      SELF_SERVE_BILL_KEY_RE.test(seg)
    if (
      seg === '.' ||
      seg === '..' ||
      seg.includes('/') ||
      seg.includes('..') ||
      seg.includes('?') ||
      seg.includes('#') ||
      seg.includes('@') ||
      CONTROL_OR_SPACE_RE.test(seg) ||
      ENCODED_TRAVERSAL_RE.test(seg) ||
      (!isAllowedDepositBillKey && PROTOCOL_LIKE_RE.test(seg))
    ) {
      return {
        ok: false,
        status: 400,
        code: 'PATH_TRAVERSAL_BLOCKED',
        message: 'Unsafe path segment rejected by BFF security guard.',
      }
    }
    normalized.push(seg)
  }

  const prefix = normalized[0]
  if (!(ALLOWED_ADMIN_PROXY_PREFIXES as readonly string[]).includes(prefix)) {
    return {
      ok: false,
      status: 403,
      code: 'PROXY_PREFIX_FORBIDDEN',
      message: `Upstream admin prefix "${prefix}" is not allowlisted.`,
    }
  }

  if (prefix === 'r2-media-upload') {
    const action = normalized[1]
    if (normalized.length !== 2 || (action !== 'prepare' && action !== 'complete')) {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message: 'Only POST r2-media-upload/prepare and r2-media-upload/complete are allowlisted.',
      }
    }
  }

  if (prefix === 'r2-video-upload' && normalized.length !== 1) {
    return {
      ok: false,
      status: 403,
      code: 'PROXY_PREFIX_FORBIDDEN',
      message: 'Only exact POST r2-video-upload is allowlisted.',
    }
  }

  if (prefix === 'customer-tools') {
    const action = normalized[1]
    if (normalized.length !== 2 || (action !== 'search' && action !== 'preview-codes')) {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message: 'Only GET customer-tools/search and POST customer-tools/preview-codes are allowlisted.',
      }
    }
  }

  if (prefix === 'staff') {
    if (normalized.length !== 2 || normalized[1] !== 'audit-logs') {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message: 'Only GET staff/audit-logs is allowlisted.',
      }
    }
    if (method !== undefined && method.trim().toUpperCase() !== 'GET') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        message: 'Only GET staff/audit-logs is allowlisted.',
        allow: 'GET',
      }
    }
  }

  return {
    ok: true,
    adminPath: `/admin/${normalized.map(s => encodeURIComponent(s)).join('/')}`,
    prefix,
  }
}

export function buildUpstreamAdminUrl(
  backendOrigin: string,
  adminPath: string,
  rawSearch: string
): string | null {
  try {
    const base = new URL(backendOrigin)
    const cleanSearch = rawSearch ? (rawSearch.startsWith('?') ? rawSearch : `?${rawSearch}`) : ''
    const resolved = new URL(`${adminPath}${cleanSearch}`, base)
    if (resolved.origin !== base.origin) return null
    if (!resolved.pathname.startsWith('/admin/')) return null
    return resolved.toString()
  } catch {
    return null
  }
}
