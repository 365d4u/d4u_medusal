import type { OrderKind } from '@d4u/contracts/order-center'
import { getPublicStorefrontUrl } from './bff/config'

export const DEFAULT_PRODUCTION_STOREFRONT_ORIGIN = 'https://www.365d4u.com'
export const STOREFRONT_PREVIEW_ENTRY_PATH = '/account/preview-orders'

export const STOREFRONT_PREVIEW_MESSAGE_TYPES = {
  READY: 'd4u.storefront_preview.ready',
  CODE: 'd4u.storefront_preview.code',
  ACK: 'd4u.storefront_preview.ack',
  EXPIRED: 'd4u.storefront_preview.expired',
} as const

const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/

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

export function isValidPreviewHandshakeNonce(value: unknown): value is string {
  return typeof value === 'string' && NONCE_PATTERN.test(value)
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
