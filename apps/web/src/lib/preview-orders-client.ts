import type { StorefrontPreviewSession } from '../../../../packages/contracts/src/customer-tools.ts'
import { studioOrderNumber } from '../../../../packages/contracts/src/studio-order.ts'
import {
  parseStoreUnifiedOrderQuery,
  storeUnifiedOrderId,
} from '../../../../packages/contracts/src/store-unified-orders.ts'
import {
  buildPreviewChatMediaUrl,
  PREVIEW_CHAT_TOKEN_PATTERN,
  PREVIEW_ORDERS_ROOT,
  PREVIEW_RESOURCE_ID_PATTERN,
} from './preview-orders-path.ts'

export interface PreviewHandshakeContext {
  nonce: string | null
  parentOrigin: string | null
}

const sessionStore = new Map<string, StorefrontPreviewSession>()
const handshakeStore = new Map<string, PreviewHandshakeContext>()

export function setPreviewSessionMetadata(
  session: StorefrontPreviewSession,
  handshake?: PreviewHandshakeContext
): void {
  sessionStore.set(session.view_id, session)
  if (handshake) {
    handshakeStore.set(session.view_id, handshake)
  }
}

export function getPreviewSessionMetadata(
  viewId: string
): StorefrontPreviewSession | null {
  return sessionStore.get(viewId) ?? null
}

export function getPreviewHandshakeContext(
  viewId: string
): PreviewHandshakeContext | null {
  return handshakeStore.get(viewId) ?? null
}

export function clearPreviewSessionMetadata(viewId?: string): void {
  if (viewId) {
    sessionStore.delete(viewId)
    handshakeStore.delete(viewId)
    return
  }
  sessionStore.clear()
  handshakeStore.clear()
}

// Native image/video errors hide the HTTP status. Check only the failed ticket,
// with one in-flight byte request per view. Never retry or consume the file here.
export function createPreviewChatMediaProbe(
  viewId: string,
  onAuthError: (status: 401 | 403) => void,
  fetchImpl: typeof fetch = fetch
) {
  let active = true
  let pending: AbortController | null = null
  return {
    async check(key: string) {
      if (!active || pending) return
      const url = buildPreviewChatMediaUrl(viewId, key)
      if (!url) return
      const controller = new AbortController()
      pending = controller
      const timer = setTimeout(() => controller.abort(), 10_000)
      try {
        const response = await fetchImpl(url, {
          method: 'GET',
          headers: { Range: 'bytes=0-0' },
          signal: controller.signal,
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
        })
        void response.body?.cancel().catch(() => {})
        if (!active || controller.signal.aborted) return
        if (response.status === 401 || response.status === 403) {
          active = false
          onAuthError(response.status)
        }
      } catch {
        // A network or decode error alone is not evidence of revoked access.
      } finally {
        clearTimeout(timer)
        pending = null
      }
    },
    dispose() {
      active = false
      pending?.abort()
    },
  }
}

/**
 * Rewrites ONLY the 8 allowlisted read-only `/account/api/...` endpoints to the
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

  if (pathname === '/account/api/unified-orders') {
    const allowedKeys = new Set(['limit', 'offset', 'fulfillment_mode', 'q'])
    const rawInput: Record<string, string> = {}
    const seen = new Set<string>()
    for (const [key, value] of parsed.searchParams.entries()) {
      if (!allowedKeys.has(key) || seen.has(key)) return null
      seen.add(key)
      rawInput[key] = value
    }
    try {
      const validated = parseStoreUnifiedOrderQuery(rawInput)
      const out = new URLSearchParams()
      if (validated.limit !== undefined) out.set('limit', String(validated.limit))
      if (validated.offset !== undefined) out.set('offset', String(validated.offset))
      if (validated.fulfillment_mode !== undefined) {
        out.set('fulfillment_mode', validated.fulfillment_mode)
      }
      if (validated.q !== undefined) out.set('q', validated.q)
      const qs = out.toString()
      return `${base}/unified-orders${qs ? `?${qs}` : ''}`
    } catch {
      return null
    }
  }

  const unifiedDetailMatch = /^\/account\/api\/unified-orders\/([^/]+)$/.exec(
    pathname
  )
  if (unifiedDetailMatch) {
    let rawId: string
    try {
      rawId = decodeURIComponent(unifiedDetailMatch[1] ?? '')
    } catch {
      return null
    }
    if (!storeUnifiedOrderId.test(rawId) || parsed.search !== '') {
      return null
    }
    return `${base}/unified-orders/${encodeURIComponent(rawId)}`
  }

  if (pathname === '/account/api/studio-orders') {
    if (parsed.search !== '') return null
    return `${base}/studio-orders`
  }

  if (pathname === '/account/api/studio-orders/detail') {
    const entries = Array.from(parsed.searchParams.entries())
    if (entries.length !== 1 || entries[0]?.[0] !== 'order_no') {
      return null
    }
    const orderNo = entries[0][1]
    if (!studioOrderNumber.test(orderNo)) return null
    const qs = new URLSearchParams({ order_no: orderNo }).toString()
    return `${base}/studio-orders/detail?${qs}`
  }

  if (pathname === '/account/api/chat-history') {
    const seen = new Set<string>()
    let thread: string | null = null
    let earlier: string | null = null
    for (const [key, value] of parsed.searchParams.entries()) {
      if ((key !== 'thread' && key !== 'earlier') || seen.has(key)) {
        return null
      }
      if (!PREVIEW_CHAT_TOKEN_PATTERN.test(value)) {
        return null
      }
      seen.add(key)
      if (key === 'thread') thread = value
      else earlier = value
    }
    if (earlier !== null && thread === null) return null
    const out = new URLSearchParams()
    if (thread !== null) out.set('thread', thread)
    if (earlier !== null) out.set('earlier', earlier)
    const qs = out.toString()
    return `${base}/chat-history${qs ? `?${qs}` : ''}`
  }

  if (pathname === '/account/api/chat-history/media') {
    const entries = Array.from(parsed.searchParams.entries())
    if (entries.length !== 1 || entries[0]?.[0] !== 'key') {
      return null
    }
    const key = entries[0][1]
    if (!PREVIEW_CHAT_TOKEN_PATTERN.test(key)) return null
    const qs = new URLSearchParams({ key }).toString()
    return `${base}/chat-history/media?${qs}`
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
