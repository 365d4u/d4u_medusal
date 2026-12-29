import type { OrderKind } from '@d4u/contracts/order-center'
import { studioOrderNumber } from '@d4u/contracts/studio-order'
import { getPublicStorefrontUrl } from './bff/config'

export const DEFAULT_PRODUCTION_STOREFRONT_ORIGIN = 'https://www.365d4u.com'
export const STOREFRONT_PREVIEW_ENTRY_PATH = '/account/preview-orders'

export const STOREFRONT_PREVIEW_MESSAGE_TYPES = {
  READY: 'd4u.storefront_preview.ready',
  CODE: 'd4u.storefront_preview.code',
  ACK: 'd4u.storefront_preview.ack',
  EXPIRED: 'd4u.storefront_preview.expired',
  ROUTE: 'd4u.storefront_preview.route',
  NAVIGATE: 'd4u.storefront_preview.navigate',
} as const

export type StorefrontPreviewRouteKind =
  | 'products'
  | 'studio-detail'
  | 'orders'
  | 'custom-orders'
  | 'custom-detail'
  | 'messages'
  | 'chat-history'

export type StorefrontPreviewNavigateTarget =
  | 'orders'
  | 'products'
  | 'messages'
  | 'chat-history'

export interface StorefrontPreviewRoutePayload {
  viewId: string
  routeKind: StorefrontPreviewRouteKind
  storefrontPath: string
  allowedUnifiedOrders?: boolean
  allowedStudioOrders?: boolean
  allowedChatHistory?: boolean
}

const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/
const VIEW_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/
const CUSTOM_DETAIL_PATH_PATTERN = /^\/account\/custom-orders\/[A-Za-z0-9_-]{1,128}$/
const STUDIO_DETAIL_PATH_PREFIX = '/account/custom-orders/studio/'

const ALLOWED_ROUTE_KINDS: ReadonlySet<StorefrontPreviewRouteKind> = new Set([
  'products',
  'studio-detail',
  'orders',
  'custom-orders',
  'custom-detail',
  'messages',
  'chat-history',
])

export interface StorefrontPreviewOriginTarget {
  origin: string
  entryUrl: string
}

export function resolveStorefrontPreviewTarget(
  configuredStorefrontUrl?: string | null
): StorefrontPreviewOriginTarget {
  const candidate =
    (configuredStorefrontUrl || getPublicStorefrontUrl() || DEFAULT_PRODUCTION_STOREFRONT_ORIGIN).trim()
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      const origin = parsed.origin
      return {
        origin,
        entryUrl: `${origin}${STOREFRONT_PREVIEW_ENTRY_PATH}`,
      }
    }
  } catch {
    // Fall back to canonical production storefront origin.
  }
  return {
    origin: DEFAULT_PRODUCTION_STOREFRONT_ORIGIN,
    entryUrl: `${DEFAULT_PRODUCTION_STOREFRONT_ORIGIN}${STOREFRONT_PREVIEW_ENTRY_PATH}`,
  }
}

export function resolveStorefrontDisplayOrigin(previewOrigin: string): string {
  try {
    const parsed = new URL(previewOrigin)
    const host = parsed.hostname.toLowerCase()
    const isLoopback =
      host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
    if (parsed.protocol === 'https:' && !isLoopback) {
      return parsed.origin
    }
  } catch {
    // Fall back to canonical public storefront origin.
  }
  return DEFAULT_PRODUCTION_STOREFRONT_ORIGIN
}

export function isValidPreviewHandshakeNonce(value: unknown): value is string {
  return typeof value === 'string' && NONCE_PATTERN.test(value)
}

export function isValidPreviewViewId(value: unknown): value is string {
  return typeof value === 'string' && VIEW_ID_PATTERN.test(value)
}

export function isValidSyncedStorefrontPath(
  routeKind: StorefrontPreviewRouteKind,
  value: unknown
): value is string {
  if (typeof value !== 'string') return false
  if (
    !value ||
    value.length > 320 ||
    value.includes('?') ||
    value.includes('#') ||
    value.includes('..') ||
    value.includes('//') ||
    /[\x00-\x1f\x7f\\]/.test(value)
  ) {
    return false
  }
  if (routeKind === 'products') return value === '/account/products'
  if (routeKind === 'orders') return /^\/account\/orders(?:\/[A-Za-z0-9_-]{1,128})?$/.test(value)
  if (routeKind === 'messages') return value === '/account/messages'
  if (routeKind === 'chat-history') {
    return value === '/account/messages' || value === '/account/chat-history'
  }
  if (routeKind === 'custom-orders') return value === '/account/custom-orders'
  if (routeKind === 'custom-detail') return CUSTOM_DETAIL_PATH_PATTERN.test(value)
  if (routeKind === 'studio-detail') {
    if (!value.startsWith(STUDIO_DETAIL_PATH_PREFIX)) return false
    const encodedSegment = value.slice(STUDIO_DETAIL_PATH_PREFIX.length)
    if (!encodedSegment || encodedSegment.includes('/')) return false
    try {
      const decoded = decodeURIComponent(encodedSegment)
      return studioOrderNumber.test(decoded) && encodeURIComponent(decoded) === encodedSegment
    } catch {
      return false
    }
  }
  return false
}

export function parseStorefrontPreviewReadyMessage(
  event: Pick<MessageEvent, 'origin' | 'source' | 'data'>,
  expectedOrigin: string,
  expectedSource: MessageEventSource | null
): { nonce: string } | null {
  if (!expectedSource || event.source !== expectedSource) return null
  if (event.origin !== expectedOrigin) return null
  const data = event.data as Record<string, unknown> | null | undefined
  if (!data || typeof data !== 'object') return null
  if (data.type !== STOREFRONT_PREVIEW_MESSAGE_TYPES.READY) return null
  if (!isValidPreviewHandshakeNonce(data.nonce)) return null
  return { nonce: data.nonce }
}

export function parseStorefrontPreviewAckMessage(
  event: Pick<MessageEvent, 'origin' | 'source' | 'data'>,
  expectedOrigin: string,
  expectedSource: MessageEventSource | null,
  expectedNonce: string | null
): boolean {
  if (!expectedSource || !expectedNonce || event.source !== expectedSource) return false
  if (event.origin !== expectedOrigin) return false
  const data = event.data as Record<string, unknown> | null | undefined
  if (!data || typeof data !== 'object') return false
  return (
    data.type === STOREFRONT_PREVIEW_MESSAGE_TYPES.ACK &&
    data.nonce === expectedNonce
  )
}

export function parseStorefrontPreviewExpiredMessage(
  event: Pick<MessageEvent, 'origin' | 'source' | 'data'>,
  expectedOrigin: string,
  expectedSource: MessageEventSource | null
): { reason: 'expired' | 'forbidden' | 'error' } | null {
  if (!expectedSource || event.source !== expectedSource) return null
  if (event.origin !== expectedOrigin) return null
  const data = event.data as Record<string, unknown> | null | undefined
  if (!data || typeof data !== 'object') return null
  if (data.type !== STOREFRONT_PREVIEW_MESSAGE_TYPES.EXPIRED) return null
  const reason =
    data.reason === 'forbidden' || data.reason === 'error' ? data.reason : 'expired'
  return { reason }
}

export function parseStorefrontPreviewRouteMessage(
  event: Pick<MessageEvent, 'origin' | 'source' | 'data'>,
  expectedOrigin: string,
  expectedSource: MessageEventSource | null,
  expectedNonce: string | null,
  expectedViewId?: string | null
): StorefrontPreviewRoutePayload | null {
  if (!expectedSource || !expectedNonce || event.source !== expectedSource) return null
  if (event.origin !== expectedOrigin) return null
  const data = event.data as Record<string, unknown> | null | undefined
  if (!data || typeof data !== 'object') return null
  if (data.type !== STOREFRONT_PREVIEW_MESSAGE_TYPES.ROUTE) return null
  if (data.nonce !== expectedNonce) return null
  if (!isValidPreviewViewId(data.viewId)) return null
  if (expectedViewId && data.viewId !== expectedViewId) return null

  const routeKind = data.routeKind as StorefrontPreviewRouteKind
  if (!ALLOWED_ROUTE_KINDS.has(routeKind)) return null
  if (!isValidSyncedStorefrontPath(routeKind, data.storefrontPath)) return null

  return {
    viewId: data.viewId,
    routeKind,
    storefrontPath: data.storefrontPath,
    ...(typeof data.allowedUnifiedOrders === 'boolean'
      ? { allowedUnifiedOrders: data.allowedUnifiedOrders }
      : {}),
    ...(typeof data.allowedStudioOrders === 'boolean'
      ? { allowedStudioOrders: data.allowedStudioOrders }
      : {}),
    ...(typeof data.allowedChatHistory === 'boolean'
      ? { allowedChatHistory: data.allowedChatHistory }
      : {}),
  }
}

export function buildStorefrontPreviewNavigateMessage(params: {
  nonce: string
  viewId: string
  target: StorefrontPreviewNavigateTarget
}) {
  return {
    type: STOREFRONT_PREVIEW_MESSAGE_TYPES.NAVIGATE,
    nonce: params.nonce,
    viewId: params.viewId,
    target: params.target,
  } as const
}

export function defaultPreviewRouteForAccess(
  allowedUnifiedOrders: boolean,
  allowedChatHistory = false
): {
  routeKind: StorefrontPreviewRouteKind
  storefrontPath: string
} {
  if (allowedUnifiedOrders) {
    return { routeKind: 'orders', storefrontPath: '/account/orders' }
  }
  if (allowedChatHistory) {
    return { routeKind: 'messages', storefrontPath: '/account/messages' }
  }
  return { routeKind: 'orders', storefrontPath: '/account/orders' }
}

export function formatStorefrontPreviewRouteLabel(
  routeKind: StorefrontPreviewRouteKind,
  locale: 'zh-CN' | 'en'
): string {
  if (routeKind === 'products' || routeKind === 'orders') {
    return locale === 'en'
      ? 'Account → Product Orders'
      : '个人中心 → Product Orders'
  }
  if (routeKind === 'studio-detail') {
    return locale === 'en'
      ? 'Product Order Detail'
      : '产品订单详情'
  }
  if (routeKind === 'messages' || routeKind === 'chat-history') {
    return locale === 'en'
      ? 'Account → Messages'
      : '个人中心 → Messages'
  }
  if (routeKind === 'custom-orders') {
    return locale === 'en' ? 'Custom Orders' : '定制订单'
  }
  return locale === 'en' ? 'Custom Order Detail' : '定制订单详情'
}

export function formatStorefrontPreviewSectionsScope(params: {
  allowedUnifiedOrders: boolean
  allowedChatHistory: boolean
}): string {
  const sections: string[] = []
  if (params.allowedUnifiedOrders) sections.push('Product Orders')
  if (params.allowedChatHistory) sections.push('Messages')
  return sections.join(' / ')
}

export function formatAuthorizedOrderKindsScope(
  kinds: readonly OrderKind[] | undefined | null,
  locale: 'zh-CN' | 'en'
): string {
  if (!Array.isArray(kinds) || kinds.length === 0) return ''
  const labels = kinds.map(kind => {
    if (kind === 'standard') return locale === 'en' ? 'Standard' : '标品'
    if (kind === 'custom') return locale === 'en' ? 'Custom' : '定制'
    return locale === 'en' ? 'Invoices' : '账单'
  })
  return labels.join(' / ')
}
