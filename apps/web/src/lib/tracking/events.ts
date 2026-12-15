import { track, type TrackDispatchOptions } from './dispatcher.ts'
import type { DispatchedWebEvent, TrackingItem } from './types.ts'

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
  if (clean.startsWith('/pay')) return 'payment_card'
  if (clean === '/contact') return 'contact'
  if (clean.startsWith('/account')) return 'account'
  return 'content'
}

export function trackPageView(
  input: {
    pathname: string
    pageType?: string
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  const pageType = input.pageType ?? inferStorefrontPageType(input.pathname)
  const cleanPath = (input.pathname || '/').split(/[?#]/, 1)[0] || '/'
  return track(
    {
      event_name: 'page_view',
      metadata: { page_type: pageType },
      properties: {
        page_type: pageType,
        // Avoid exposing private payment tokens in client properties.
        ...(cleanPath.startsWith('/pay/') ? { path_group: '/pay/[token]' } : { path: cleanPath }),
      },
      dedup_key: `page_view:${cleanPath}`,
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
    priceCents?: number | null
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
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  const normalized = input.query.trim().replace(/\s+/g, ' ')
  if (!normalized) return null
  const pageType = input.pageType ?? 'search'
  return track(
    {
      event_name: 'search',
      metadata: {
        search_term: normalized,
        page_type: pageType,
      },
      properties: {
        search_term: normalized,
        page_type: pageType,
      },
      // Deduplicate form submit immediately followed by /search?q=... or /shop?q=... mount.
      dedup_key: `search:${normalized.toLowerCase()}`,
      dedup_window_ms: 5_000,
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
    priceCents?: number | null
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
     * Safe non-secret reference (e.g. `card_no` like `PC-2026-001` or `invoice.id`).
     * NEVER pass raw secret URL token or plaintext customer email.
     */
    cardRef: string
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
      items: input.items ?? [],
      metadata: {
        payment_card_id: input.cardRef,
        page_type: pageType,
      },
      properties: {
        card_kind: input.kind,
        payment_card_id: input.cardRef,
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
