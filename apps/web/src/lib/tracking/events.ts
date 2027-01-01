import type { StorefrontCartLineItem, StorefrontCartShippingMethod, StorefrontCartView } from '../cart-api.ts'
import { parseMajorToCents } from '../format.ts'
import { isSensitiveTrackingValue, sanitizeFreeTextValue } from './attribution.ts'
import { recordPanelOpenBehavior } from './behavior.ts'
import { track, type TrackDispatchOptions } from './dispatcher.ts'
import { currentProductView } from './pdp-context.ts'
export { registerProductContext } from './pdp-context.ts'
import { safeShippingTier } from './ga4.ts'
import { CHAT_HISTORY_AUTH, type ChatHistoryAuthAction, type ChatHistoryAuthProperties } from './types.ts'
import type { ContactChannel, ContactPlacement, ContactWidgetAction, DispatchedWebEvent, TrackingItem, TrackingPropertyValue, WebTrackingItem } from './types.ts'

export const MAX_SEARCH_QUERY_CHARS = 120
const MAX_PENDING_SEARCH_QUEUE = 8
const SEARCH_RESULT_PATHS = ['/search', '/shop'] as const

interface PendingSearchNavigation {
  normalizedLowerKey: string
  targetPaths: readonly string[]
  navGen: number
}

const pendingSearchQueue: PendingSearchNavigation[] = []
let searchNavGeneration = 0

function hasNonEmptySearchQueryParam(search?: string): boolean {
  if (!search) return false
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
    return Boolean((params.get('q') ?? '').trim())
  } catch {
    return false
  }
}

function resolveSearchDedupKey(raw: string): string {
  const clean = normalizeSearchQuery(raw).toLowerCase()
  if (clean) return clean
  const fallback = (raw || '')
    .trim()
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, MAX_SEARCH_QUERY_CHARS)
    .trim()
    .toLowerCase()
  return fallback
}

/**
 * Shared search query normalization (P1-07 + P2-05):
 * - Collapses whitespace and trims
 * - Uses UTF-16 `.slice(0, 120)` matching `catalog-api.ts#parseShopSearchParams` and
 *   `<input maxLength={120}>` so submit, server parsing, and results mount agree 1:1
 * - Scrubs phone numbers and private payment links
 */
export function normalizeSearchQuery(raw: string): string {
  const collapsed = (raw || '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
  if (!collapsed) return ''
  const capped = collapsed.slice(0, MAX_SEARCH_QUERY_CHARS).trim()
  return sanitizeFreeTextValue(capped, MAX_SEARCH_QUERY_CHARS) ?? ''
}

/**
 * Registers a pending search submission bound to target search routes (`/search`, `/shop`)
 * and the current navigation generation. Supports consecutive A -> B submissions (P2-7).
 */
export function markPendingSearchNavigation(
  rawQuery: string,
  targetPaths: readonly string[] = SEARCH_RESULT_PATHS
): void {
  const key = resolveSearchDedupKey(rawQuery)
  if (!key) return
  pendingSearchQueue.push({
    normalizedLowerKey: key,
    targetPaths,
    navGen: searchNavGeneration,
  })
  if (pendingSearchQueue.length > MAX_PENDING_SEARCH_QUEUE) {
    pendingSearchQueue.shift()
  }
}

/**
 * Invalidates pending search handoffs when navigation lands on an unrelated route OR
 * navigates to bare `/shop` / `/search` without a `?q=` query parameter (P2-7).
 */
export function invalidatePendingSearchNavigation(
  pathname?: string,
  search?: string
): void {
  searchNavGeneration += 1
  const isSearchRoute = pathname === '/search' || pathname === '/shop'
  if (isSearchRoute && hasNonEmptySearchQueryParam(search)) {
    return
  }
  pendingSearchQueue.length = 0
}

/**
 * Consumes the matching pending search submission for `rawQuery` AND purges any older
 * superseded/cancelled submissions queued before it, leaving later submissions intact (P2-7).
 */
export function consumePendingSearchNavigation(
  rawQuery: string,
  currentPathname?: string
): boolean {
  if (pendingSearchQueue.length === 0) return false
  const candidate = resolveSearchDedupKey(rawQuery)
  if (!candidate) return false
  const idx = pendingSearchQueue.findIndex(
    (entry) =>
      entry.normalizedLowerKey === candidate &&
      (!currentPathname || entry.targetPaths.includes(currentPathname))
  )
  if (idx < 0) return false
  pendingSearchQueue.splice(0, idx + 1)
  return true
}

export function resetPendingSearchNavigationForTests(): void {
  pendingSearchQueue.length = 0
  searchNavGeneration = 0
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
  if (clean === '/timeline' || clean.startsWith('/timeline/')) return 'timeline'
  if (clean === '/share-collection' || clean.startsWith('/share-collection/')) {
    return 'share_collection'
  }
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
  if (cleanPath.startsWith('/account/messages/notice/')) return null
  if (cleanPath === '/track' || cleanPath.startsWith('/track/')) {
    return null
  }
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
    targetPath?: '/search' | '/shop'
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  const rawTrimmed = (input.query || '').trim()
  if (!rawTrimmed) return null

  const cleanTerm = normalizeSearchQuery(rawTrimmed)
  const pageType = input.pageType ?? 'search'

  if (input.fromFormSubmit) {
    markPendingSearchNavigation(
      rawTrimmed,
      input.targetPath ? [input.targetPath] : SEARCH_RESULT_PATHS
    )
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

export type LeadEventType = 'custom_inquiry' | 'product_question'

export function contactChannelForHref(href: string): ContactChannel | undefined {
  try {
    const { protocol, hostname } = new URL(href)
    if (protocol === 'mailto:') return 'email'
    if (protocol === 'sms:' || protocol === 'imessage:') return 'sms'
    if (protocol === 'tel:') return 'phone'
    if (protocol !== 'https:' && protocol !== 'http:') return
    const matches = (domain: string) => hostname === domain || hostname.endsWith('.' + domain)
    if (matches('wa.me') || matches('whatsapp.com')) return 'whatsapp'
    if (matches('youtu.be')) return 'youtube'
    for (const channel of ['instagram', 'facebook', 'youtube', 'tiktok'] as const) {
      if (matches(channel + '.com')) return channel
    }
  } catch { /* Ignore unrelated or invalid links. */ }
}

export interface ContactInput {
  channel: ContactChannel
  placement: string
  pageType?: string
  productId?: string
  productHandle?: string
}

export function trackContact(input: ContactInput, options?: TrackDispatchOptions) {
  if (typeof window !== 'undefined' && /^\/(?:pay|payit|checkout\/(?:callback|return)|reset-password)(?:\/|$)/i.test(window.location?.pathname ?? '')) return null
  return track({
    event_name: 'contact',
    ...(input.channel === 'copy_contact' && { dedup_key: 'copy_contact', dedup_window_ms: 1000 }),
    metadata: {
      channel: input.channel, placement: input.placement, page_type: input.pageType ?? input.placement,
      product_id: input.productId, product_handle: input.productHandle,
    },
  }, options)
}

export function trackOpenContactWidget(action: ContactWidgetAction, placement: ContactPlacement = 'floating_contact_widget') {
  recordPanelOpenBehavior({ placement })
  return track({
    event_name: 'open_contact_widget',
    metadata: { placement, action },
  })
}

// Window capture runs before the document privacy guard stops propagation and
// calls location.assign. Ordinary React clicks share the same two-second dedup key.
export function registerGuardedLinkClick(anchor: HTMLAnchorElement | null, trackClick: () => void) {
  if (!anchor) return
  const capture = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
        event.shiftKey || event.altKey || !event.composedPath().includes(anchor)) return
    trackClick()
  }
  window.addEventListener('click', capture, true)
  return () => window.removeEventListener('click', capture, true)
}

export function trackChatHistoryAuthClick(input: ChatHistoryAuthAction | ChatHistoryAuthProperties) {
  const properties = typeof input === 'string' ? CHAT_HISTORY_AUTH[input] : input
  return track({ event_name: 'chat_history_auth_click', properties })
}

type ProductInteraction =
  | { event: 'watch_video_click' | 'get_price_click'; action?: never }
  | { event: 'pdp_gallery_interact'; action: 'swipe' | 'zoom' }
  | { event: 'pdp_tab_switch'; action: 'how-to-start' | 'comments' | 'reviews' | 'faq' | 'qa' }

export function trackProductInteraction({ event, action }: ProductInteraction) {
  const view = currentProductView()
  if (!view) return null
  if (event === 'pdp_gallery_interact') {
    if (view.gallerySent) return null
    view.gallerySent = true
  }
  const { item_id, item_name, pricing_mode, page_type } = view.product
  return track({
    event_name: event,
    metadata: { product_id: item_id, pricing_mode, page_type,
      ...(event === 'get_price_click' && { placement: 'pdp_custom_cta' }) },
    properties: { item_name, action },
  })
}

export function trackQuoteOpen() {
  trackProductInteraction({ event: 'get_price_click' })
  trackOpenContactWidget('widget_open', 'pdp_custom_cta')
}

export function trackNewsletterSignup() {
  return track({ event_name: 'newsletter_signup', metadata: { page_type: 'newsletter' },
    isolated_attribution: true })
}

export interface ProductReviewContext {
  productId: string
  pageType: 'pdp_standard' | 'pdp_custom' | 'pdp'
}

export function trackProductReview(
  input: ProductReviewContext & { rating: number; hasMedia: boolean },
  options?: TrackDispatchOptions
) {
  return track({
    event_name: 'custom_comment',
    metadata: { product_id: input.productId, page_type: input.pageType },
    properties: { rating: input.rating, has_media: input.hasMedia },
    dedup_key: `custom_comment:${input.productId}`,
    dedup_window_ms: 2_000,
  }, options)
}

export function trackAddPaymentInfo(input: {
  amountCents: number | null
  currency: string
  kind?: 'custom' | 'invoice'
  properties?: Record<string, TrackingPropertyValue>
}, options?: TrackDispatchOptions) {
  if (input.amountCents == null || !Number.isSafeInteger(input.amountCents) || input.amountCents < 0) return null
  return track({
    event_name: 'add_payment_info',
    isolated_attribution: !!input.kind,
    metadata: { page_type: input.kind ? 'payment_card_' + input.kind : 'checkout' },
    ...(input.properties ? { properties: input.properties } : {}),
    value_cents: input.amountCents,
    currency: input.currency,
  }, options)
}

export function trackLead(
  input: {
    leadType: LeadEventType
    channel?: ContactChannel | null
    placement?: string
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
        lead_type: input.leadType,
        channel: input.channel ?? undefined,
        placement: input.placement,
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

function cartTrackingItem(line: StorefrontCartLineItem): WebTrackingItem {
  const cents = parseMajorToCents(line.unit_price, { allowZero: true })
  return {
    item_id: line.variant_id || line.id,
    quantity: line.quantity,
    ...(line.product_title && !isSensitiveTrackingValue(line.product_title)
      ? { item_name: line.product_title } : {}),
    ...(line.variant_sku && !isSensitiveTrackingValue(line.variant_sku)
      ? { sku: line.variant_sku } : {}),
    ...(cents !== null ? { price_cents: cents } : {}),
  }
}

function hasCartItems(lines: StorefrontCartLineItem[]) {
  return lines.length > 0 && lines.every(line => Number.isSafeInteger(line.quantity) && line.quantity > 0)
}

// Local dedup only. Exclude checkout fields and revision changes, and ignore line order.
function cartSignature(items: TrackingItem[]) {
  return items.map(item => JSON.stringify([item.item_id, item.quantity, item.price_cents])).sort()
}

type TrackingCart = Pick<StorefrontCartView, 'id' | 'items' | 'currency_code'>

export function trackViewCart(
  surface: 'drawer' | 'page',
  cart: TrackingCart,
  options?: TrackDispatchOptions
) {
  if (!cart.id || !hasCartItems(cart.items)) return null
  const items = cart.items.map(cartTrackingItem)
  return track({
    event_name: 'view_cart',
    metadata: { page_type: 'cart' },
    currency: cart.currency_code,
    items,
    dedup_key: JSON.stringify(['view_cart', surface, cart.id, cartSignature(items)]),
    dedup_window_ms: 5_000,
  }, options)
}

export function trackRemoveFromCart(
  before: TrackingCart,
  after: TrackingCart,
  lineId: string,
  requestedQuantity: number
) {
  if (!before.id || before.id !== after.id) return null
  const line = before.items.find(item => item.id === lineId)
  if (!line || requestedQuantity >= line.quantity) return null
  const remaining = after.items.find(item => item.id === lineId)?.quantity ?? 0
  const removed = line.quantity - remaining
  if (!Number.isSafeInteger(removed) || removed <= 0 || remaining < 0) return null
  return track({
    event_name: 'remove_from_cart',
    metadata: { page_type: 'cart' },
    currency: before.currency_code,
    items: [{ ...cartTrackingItem(line), quantity: removed }],
  })
}

export function trackAddShippingInfo(
  cartId: string,
  lines: StorefrontCartLineItem[],
  methods: StorefrontCartShippingMethod[]
) {
  if (!cartId || !hasCartItems(lines)) return null
  const method = methods.find(m => m.shipping_option_id?.trim() && (m.amount == null || Number(m.amount) === 0))
  if (!method) return null
  const tier = safeShippingTier(method.name)
  const items = lines.map(cartTrackingItem)
  return track({
    event_name: 'add_shipping_info',
    metadata: { page_type: 'checkout' },
    properties: { shipping_tier: tier },
    currency: 'USD',
    items,
    dedup_key: JSON.stringify(['add_shipping_info', cartId, tier, cartSignature(items)]),
    // Once per confirmation in the dispatcher's bounded, in-memory page session.
    dedup_window_ms: Infinity,
  })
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
    properties?: Record<string, TrackingPropertyValue>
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
        ...(input.properties ?? {}),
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
