import type { StorefrontPreviewSession } from '../../../../packages/contracts/src/customer-tools.ts'
import {
  PREVIEW_ORDERS_ROOT,
  PREVIEW_RESOURCE_ID_PATTERN,
} from './preview-orders-path.ts'

const sessionStore = new Map<string, StorefrontPreviewSession>()

export function setPreviewSessionMetadata(session: StorefrontPreviewSession): void {
  sessionStore.set(session.view_id, session)
}

export function getPreviewSessionMetadata(
  viewId: string
): StorefrontPreviewSession | null {
  return sessionStore.get(viewId) ?? null
}

export function clearPreviewSessionMetadata(viewId?: string): void {
  if (viewId) {
    sessionStore.delete(viewId)
    return
  }
  sessionStore.clear()
}

/**
 * Rewrites ONLY the 4 allowlisted read-only `/account/api/...` endpoints to the
 * view-scoped preview BFF under `/account/preview-orders/<viewId>/api/...`.
 * Returns `null` for any other path or any non-GET request (fail closed).
 */
export function rewriteToPreviewApiPath(
  viewId: string,
  inputUrl: string,
  method = 'GET'
): string | null {
  if (method.toUpperCase() !== 'GET') return null
  if (!inputUrl || !inputUrl.startsWith('/') || inputUrl.startsWith('//')) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(inputUrl, 'https://preview.local')
  } catch {
    return null
  }
  if (parsed.origin !== 'https://preview.local') return null

  const pathname = parsed.pathname
  const base = `${PREVIEW_ORDERS_ROOT}/${encodeURIComponent(viewId)}/api`

  if (pathname === '/account/api/order-center/orders') {
    return `${base}/order-center/orders${parsed.search}`
  }

  const orderCenterDetailMatch = /^\/account\/api\/order-center\/orders\/([^/]+)$/.exec(
    pathname
  )
  if (orderCenterDetailMatch) {
    const rawId = decodeURIComponent(orderCenterDetailMatch[1] ?? '')
    if (!PREVIEW_RESOURCE_ID_PATTERN.test(rawId) || parsed.search !== '') {
      return null
    }
    return `${base}/order-center/orders/${encodeURIComponent(rawId)}`
  }

  if (pathname === '/account/api/custom-orders') {
    return `${base}/custom-orders${parsed.search}`
  }

  const customDetailMatch = /^\/account\/api\/custom-orders\/([^/]+)$/.exec(
    pathname
  )
  if (customDetailMatch) {
    const rawId = decodeURIComponent(customDetailMatch[1] ?? '')
    if (!PREVIEW_RESOURCE_ID_PATTERN.test(rawId) || parsed.search !== '') {
      return null
    }
    return `${base}/custom-orders/${encodeURIComponent(rawId)}`
  }

  return null
}

export function createPreviewScopedFetch(
  viewId: string,
  baseFetch: typeof fetch = fetch
): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? `${input.pathname}${input.search}`
          : input.url
    const method = (
      init?.method ||
      (typeof Request !== 'undefined' && input instanceof Request
        ? input.method
        : 'GET')
    ).toUpperCase()

    const scopedPath = rewriteToPreviewApiPath(viewId, rawUrl, method)
    if (!scopedPath) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            code: 'READ_ONLY_PREVIEW_FORBIDDEN',
            message: 'This action is disabled in read-only preview.',
          }),
          {
            status: 403,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'private, no-store',
            },
          }
        )
      )
    }

    return baseFetch(scopedPath, {
      ...init,
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    })
  }
}
