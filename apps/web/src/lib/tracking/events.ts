import { sanitizeFreeTextValue } from './attribution.ts'
import { track, type TrackDispatchOptions } from './dispatcher.ts'
import type { DispatchedWebEvent, TrackingItem } from './types.ts'

export const MAX_SEARCH_QUERY_CHARS = 120

interface PendingSearchNavigation {
  normalizedLowerKey: string
}

let pendingSearchNav: PendingSearchNavigation | null = null

/**
 * Shared search query normalization (P1-07 + P2-05):
 * - Collapses whitespace and trims
 * - Scrubs phone numbers and private payment links
 * - Applies the exact 120-character cap used by `<input maxLength={120}>` and catalog-api
 *   so header submit, SearchBarClient, and results pages always produce identical keys.
 */
export function normalizeSearchQuery(raw: string): string {
  const collapsed = (raw || '').trim().replace(/\s+/g, ' ')
  if (!collapsed) return ''
  const capped = Array.from(collapsed).slice(0, MAX_SEARCH_QUERY_CHARS).join('').trim()
  return sanitizeFreeTextValue(capped, MAX_SEARCH_QUERY_CHARS) ?? ''
}

/**
 * Marks an interactive search form submission so the subsequent `/search?q=...` or
 * `/shop?q=...` mount consumes the handoff token instead of double-counting (even if
 * SSR takes >5 seconds).
 */
export function markPendingSearchNavigation(rawQuery: string): void {
  const key = normalizeSearchQuery(rawQuery).toLowerCase()
  const fallbackKey = Array.from((rawQuery || '').trim().replace(/\s+/g, ' '))
    .slice(0, MAX_SEARCH_QUERY_CHARS)
    .join('')
    .trim()
    .toLowerCase()
  const finalKey = key || fallbackKey
  pendingSearchNav = finalKey ? { normalizedLowerKey: finalKey } : null
}

/**
 * Consumes a pending search submission handoff if it matches `rawQuery`.
 * Returns `true` if this results view was already counted on form submission.
 */
export function consumePendingSearchNavigation(rawQuery: string): boolean {
  if (!pendingSearchNav) return false
  const key = normalizeSearchQuery(rawQuery).toLowerCase()
  const fallbackKey = Array.from((rawQuery || '').trim().replace(/\s+/g, ' '))
    .slice(0, MAX_SEARCH_QUERY_CHARS)
    .join('')
    .trim()
    .toLowerCase()
  const candidate = key || fallbackKey
  if (candidate && pendingSearchNav.normalizedLowerKey === candidate) {
    pendingSearchNav = null
    return true
  }
  pendingSearchNav = null
  return false
}

export function resetPendingSearchNavigationForTests(): void {
  pendingSearchNav = null
}

export function inferStorefrontPageType(pathname: string): string {
  const clean = (pathname || '/').split(/[?#]/, 1)[0] || '/'
  if (clean === '/') return 'home'
  if (clean.startsWith('/product/')) return 'pdp'
  if (clean.startsWith('/product-category/')) return 'category'
  if (clean.startsWith('/product-tag/')) return 'tag'
  if (clean.startsWith('/brand/')) return 'brand'
  if (clean === '/shop') return 'shop'
  if (clean === '/search') return 'search'
  if (clean === '/cart') return 'cart'
  if (clean.startsWith('/checkout')) return 'checkout'
  if (clean === '/pay' || clean.startsWith('/pay/') || clean.startsWith('/payit/')) {
    return 'payment_card'
  }
  if (clean === '/contact') return 'contact'
  if (clean.startsWith('/account')) return 'account'
  return 'content'
}

export function trackPageView(
  input: {
    pathname: string
    pageType?: string
    navigationId?: string
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  const pageType = input.pageType ?? inferStorefrontPageType(input.pathname)
  const cleanPath = (input.pathname || '/').split(/[?#]/, 1)[0] || '/'
  const isPayRoute =
    cleanPath === '/pay' ||
    cleanPath.startsWith('/pay/') ||
    cleanPath.startsWith('/payit/') ||
    pageType.startsWith('payment_card')

  // Never put raw secret /pay/[token] into properties or dedup keys; enforce isolated attribution.
  const safePathKey = isPayRoute ? '/pay/[token]' : cleanPath

  return track(
    {
      event_name: 'page_view',
      isolated_attribution: isPayRoute,
      metadata: { page_type: pageType },
      properties: {
        page_type: pageType,
        ...(isPayRoute ? { path_group: '/pay/[token]' } : { path: cleanPath }),
      },
      dedup_key: input.navigationId
        ? `page_view:${input.navigationId}`
        : `page_view:${safePathKey}`,
      dedup_window_ms: 1_500,
    },
    options
  )
}

export function trackViewItem(
  input: {
    productId: string
    handle: string
    title: string
    isCustomQuote: boolean
    variantId?: string | null
    sku?: string | null
    /**
     * Retail unit price (standard items, including valid 0 cents) or estimated total min
     * (custom items). NEVER pass a starter deposit as `priceCents` when no estimate exists (P2-07).
     */
    priceCents?: number | null
    estimatedMaxCents?: number | null
    estimatedPriceLabel?: string | null
    depositCents?: number | null
    currency?: string | null
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  const itemId = input.variantId || input.productId
  const safePriceCents =
    typeof input.priceCents === 'number' &&
    Number.isSafeInteger(input.priceCents) &&
    input.priceCents >= 0
      ? input.priceCents
      : undefined
  const safeEstimatedMaxCents =
    typeof input.estimatedMaxCents === 'number' &&
    Number.isSafeInteger(input.estimatedMaxCents) &&
    input.estimatedMaxCents >= 0
      ? input.estimatedMaxCents
      : undefined
  const safeDepositCents =
    typeof input.depositCents === 'number' &&
    Number.isSafeInteger(input.depositCents) &&
    input.depositCents >= 0
      ? input.depositCents
      : undefined

  return track(
    {
      event_name: 'view_item',
      items: [
        {
          item_id: itemId,
          quantity: 1,
          ...(input.sku ? { sku: input.sku } : {}),
          ...(safePriceCents !== undefined ? { price_cents: safePriceCents } : {}),
        },
      ],
      metadata: {
        product_id: input.productId,
        ...(input.variantId ? { variant_id: input.variantId } : {}),
        page_type: input.isCustomQuote ? 'pdp_custom' : 'pdp_standard',
      },
      properties: {
        product_id: input.productId,
        handle: input.handle,
        title: input.title,
        is_custom: input.isCustomQuote,
        ...(input.isCustomQuote && safePriceCents !== undefined
          ? { estimated_min_cents: safePriceCents }
          : {}),
        ...(safeEstimatedMaxCents !== undefined
          ? { estimated_max_cents: safeEstimatedMaxCents }
          : {}),
        ...(input.estimatedPriceLabel
          ? { estimated_price_label: input.estimatedPriceLabel }
          : {}),
        ...(safeDepositCents !== undefined ? { deposit_cents: safeDepositCents } : {}),
      },
      currency: input.currency ?? 'USD',
      ...(safePriceCents !== undefined ? { value_cents: safePriceCents } : {}),
      dedup_key: `view_item:${input.productId}`,
      dedup_window_ms: 3_000,
    },
    options
  )
}

export function trackSearch(
  input: {
    query: string
    pageType?: string
    /**
     * When true (form submission / quick search click), marks a pending navigation
     * handoff so the results page does not double-count even on >5s slow loads.
     */
    fromFormSubmit?: boolean
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  const rawTrimmed = (input.query || '').trim()
  if (!rawTrimmed) return null

  const cleanTerm = normalizeSearchQuery(rawTrimmed)
  const pageType = input.pageType ?? 'search'

  if (input.fromFormSubmit) {
    markPendingSearchNavigation(rawTrimmed)
  }

  return track(
    {
      event_name: 'search',
      metadata: {
        page_type: pageType,
        ...(cleanTerm ? { search_term: cleanTerm } : {}),
      },
      properties: {
        page_type: pageType,
        ...(cleanTerm ? { search_term: cleanTerm } : { search_term_redacted: true }),
      },
      // Short StrictMode guard only; cross-nav dedup is handled by the explicit handoff token.
      dedup_key: `search:${pageType}:${cleanTerm ? cleanTerm.toLowerCase() : '_redacted'}`,
      dedup_window_ms: 500,
    },
    options
  )
}

export function trackAddToWishlist(
  input: {
    productId: string
    handle?: string | null
    title?: string | null
    variantId?: string | null
    sku?: string | null
    /**
     * Retail unit price or custom estimated min price. NEVER pass a starter deposit
     * as `priceCents` when no estimate exists (P2-07).
     */
    priceCents?: number | null
    depositCents?: number | null
    isCustomQuote?: boolean
    currency?: string | null
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  const safePriceCents =
    typeof input.priceCents === 'number' &&
    Number.isSafeInteger(input.priceCents) &&
    input.priceCents >= 0
      ? input.priceCents
      : undefined
  const safeDepositCents =
    typeof input.depositCents === 'number' &&
    Number.isSafeInteger(input.depositCents) &&
    input.depositCents >= 0
      ? input.depositCents
      : undefined
  return track(
    {
      event_name: 'add_to_wishlist',
      items: [
        {
          item_id: input.variantId || input.productId,
          quantity: 1,
          ...(input.sku ? { sku: input.sku } : {}),
          ...(safePriceCents !== undefined ? { price_cents: safePriceCents } : {}),
        },
      ],
      metadata: {
        product_id: input.productId,
        ...(input.variantId ? { variant_id: input.variantId } : {}),
        page_type: 'pdp',
      },
      properties: {
        product_id: input.productId,
        ...(input.handle ? { handle: input.handle } : {}),
        ...(input.title ? { title: input.title } : {}),
        ...(input.isCustomQuote !== undefined ? { is_custom: input.isCustomQuote } : {}),
        ...(safeDepositCents !== undefined ? { deposit_cents: safeDepositCents } : {}),
      },
      currency: input.currency ?? 'USD',
      ...(safePriceCents !== undefined ? { value_cents: safePriceCents } : {}),
      dedup_key: `add_to_wishlist:${input.productId}`,
      dedup_window_ms: 2_000,
    },
    options
  )
}

export type LeadEventType =
  | 'custom_inquiry'
  | 'contact_channel'
  | 'newsletter'
  | 'product_question'

export function trackLead(
  input: {
    leadType: LeadEventType
    channel?: string | null
    productId?: string | null
    pageType?: string | null
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  const pageType = input.pageType || input.leadType
  return track(
    {
      event_name: 'lead',
      metadata: {
        page_type: pageType,
        ...(input.productId ? { product_id: input.productId } : {}),
      },
      properties: {
        lead_type: input.leadType,
        ...(input.channel ? { channel: input.channel } : {}),
        ...(input.productId ? { product_id: input.productId } : {}),
      },
      dedup_key: `lead:${input.leadType}:${input.channel ?? ''}:${input.productId ?? ''}`,
      dedup_window_ms: 2_000,
    },
    options
  )
}

export function trackAddToCart(
  input: {
    variantId: string
    quantity: number
    productId?: string | null
    sku?: string | null
    unitPriceCents?: number | null
    currency?: string | null
    cartId?: string | null
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  const safeQuantity = Math.max(1, Math.floor(input.quantity || 1))
  const safeUnitPrice =
    typeof input.unitPriceCents === 'number' &&
    Number.isSafeInteger(input.unitPriceCents) &&
    input.unitPriceCents >= 0
      ? input.unitPriceCents
      : undefined
  return track(
    {
      event_name: 'add_to_cart',
      items: [
        {
          item_id: input.variantId,
          quantity: safeQuantity,
          ...(input.sku ? { sku: input.sku } : {}),
          ...(safeUnitPrice !== undefined ? { price_cents: safeUnitPrice } : {}),
        },
      ],
      metadata: {
        ...(input.productId ? { product_id: input.productId } : {}),
        variant_id: input.variantId,
        page_type: 'pdp',
      },
      properties: {
        variant_id: input.variantId,
        quantity: safeQuantity,
        ...(input.productId ? { product_id: input.productId } : {}),
        ...(input.cartId ? { cart_id: input.cartId } : {}),
      },
      currency: input.currency ?? 'USD',
      ...(safeUnitPrice !== undefined
        ? { value_cents: safeUnitPrice * safeQuantity }
        : {}),
    },
    options
  )
}

export function trackBeginCheckout(
  input: {
    cartId: string
    items: TrackingItem[]
    totalCents?: number | null
    currency?: string | null
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  if (!input.items.length) return null
  const safeTotal =
    typeof input.totalCents === 'number' &&
    Number.isSafeInteger(input.totalCents) &&
    input.totalCents >= 0
      ? input.totalCents
      : undefined
  return track(
    {
      event_name: 'begin_checkout',
      items: input.items,
      metadata: {
        page_type: 'checkout',
      },
      properties: {
        cart_id: input.cartId,
        item_count: input.items.reduce((sum, item) => sum + item.quantity, 0),
      },
      currency: input.currency ?? 'USD',
      ...(safeTotal !== undefined ? { value_cents: safeTotal } : {}),
      dedup_key: `begin_checkout:${input.cartId}`,
      dedup_window_ms: 10_000,
    },
    options
  )
}

export function trackPaymentCardViewed(
  input: {
    kind: 'custom' | 'invoice'
    /**
     * Stable non-secret reference:
     * - Custom payment cards: prefers `card.id` when exposed by backend DTO, otherwise
     *   falls back to non-secret public `card_no` (e.g. `PC-2026-001`).
     * - Invoices: native Medusa `invoice.id` (order ID).
     * NEVER pass raw secret URL token or plaintext customer email.
     */
    cardRef: string
    cardNo?: string | null
    amountCents?: number | null
    currency?: string | null
    items?: TrackingItem[]
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  const safeAmount =
    typeof input.amountCents === 'number' &&
    Number.isSafeInteger(input.amountCents) &&
    input.amountCents >= 0
      ? input.amountCents
      : undefined
  const pageType =
    input.kind === 'custom' ? 'payment_card_custom' : 'payment_card_invoice'

  return track(
    {
      event_name: 'payment_card_viewed',
      // P1-03: strictly isolate from payer device cookies/attribution across all adapters.
      isolated_attribution: true,
      items: input.items ?? [],
      metadata: {
        payment_card_id: input.cardRef,
        page_type: pageType,
      },
      properties: {
        card_kind: input.kind,
        payment_card_id: input.cardRef,
        ...(input.cardNo ? { card_no: input.cardNo } : {}),
        ...(safeAmount !== undefined ? { amount_cents: safeAmount } : {}),
      },
      currency: input.currency ?? 'USD',
      ...(safeAmount !== undefined ? { value_cents: safeAmount } : {}),
      dedup_key: `payment_card_viewed:${input.kind}:${input.cardRef}`,
      dedup_window_ms: 10_000,
    },
    options
  )
}
