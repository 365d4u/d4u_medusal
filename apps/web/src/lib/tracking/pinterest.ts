import { isOrderTrackPath } from '../order-progress-track.ts'
import { isStorefrontPreviewPath } from '../preview-orders-path.ts'
import { isSensitiveTrackingValue, sanitizeFreeTextValue } from './attribution.ts'
import { hasSensitiveQueryParams, hasSensitiveReferrer, isSensitivePrivacyRoute } from './clarity.ts'
import {
  getRuntimeTrackingConfig,
  resolveRuntimeChannelState,
} from './runtime-config.ts'
import {
  metaProductContentId,
  purchaseSignals,
  trackingMetadataValue,
  type DispatchedWebEvent,
  type WebTrackingAdapter,
} from './types.ts'

export const PINTEREST_SCRIPT_URL = 'https://s.pinimg.com/ct/core.js'

export const PINTEREST_CSP_ALLOWLIST = {
  scriptSrc: ['https://s.pinimg.com'],
  connectSrc: ['https://ct.pinterest.com'],
  imgSrc: ['https://ct.pinterest.com'],
} as const

const PINTEREST_TAG_ID_PATTERN = /^\d{4,24}$/
const PINTEREST_SCRIPT_ATTR = 'data-d4u-pinterest'
const PINTEREST_INIT_SYMBOL = Symbol.for('d4u.web.tracking.pinterest.initialized')

export type PintrkFunction = ((...args: unknown[]) => void) & {
  queue?: unknown[][]
  version?: string
}

export interface PinterestBrowserWindow {
  pintrk?: PintrkFunction
  d4uPinterestTag?: string
  location?: {
    href?: string
    origin?: string
    pathname?: string
    search?: string
    hash?: string
  }
  localStorage?: Storage
  sessionStorage?: Storage
  [PINTEREST_INIT_SYMBOL]?: Set<string>
}

export interface PinterestAdapterConfig {
  enabled?: boolean
  tagId?: string
  enhancedMatchEnabled?: boolean
  env?: Record<string, string | undefined>
}

export interface PinterestRuntimeOverrides {
  getWindow?: () => PinterestBrowserWindow | null
  getDocument?: () => Document | null
}

export interface PinterestLineItem {
  product_id: string
  product_quantity: number
  product_price?: number
}

export interface PinterestMappedEvent {
  event: 'pagevisit' | 'search' | 'addtocart' | 'checkout' | 'lead' | 'signup'
  data: Record<string, unknown>
}

export function isValidPinterestTagId(value: unknown): value is string {
  return typeof value === 'string' && PINTEREST_TAG_ID_PATTERN.test(value.trim())
}

function readStaticPinterestEnv(env?: Record<string, string | undefined>): string | undefined {
  if (env) return env.NEXT_PUBLIC_PINTEREST_TAG_ID
  return typeof process !== 'undefined'
    ? process.env.NEXT_PUBLIC_PINTEREST_TAG_ID
    : undefined
}

export function resolvePinterestConfig(config: PinterestAdapterConfig = {}): {
  enabled: boolean
  tagId: string
  enhancedMatchEnabled: boolean
} {
  if (config.tagId !== undefined || config.enabled !== undefined || config.env !== undefined) {
    const rawId = (config.tagId ?? readStaticPinterestEnv(config.env) ?? '').trim()
    const validId = isValidPinterestTagId(rawId) ? rawId : ''
    const enabled = config.enabled === false ? false : Boolean(validId)
    return {
      enabled,
      tagId: validId,
      enhancedMatchEnabled: Boolean(config.enhancedMatchEnabled),
    }
  }
  const runtimeChannel = getRuntimeTrackingConfig()?.channels.pinterest
  const resolved = resolveRuntimeChannelState(
    runtimeChannel,
    'tag_id',
    readStaticPinterestEnv(),
    isValidPinterestTagId
  )
  return {
    enabled: resolved.enabled,
    tagId: resolved.id,
    enhancedMatchEnabled: Boolean(runtimeChannel?.enhanced_match_enabled),
  }
}

export function isPinterestBlockedRoute(
  pathname: string | null | undefined,
  options: { allowCheckout?: boolean; allowCheckoutSuccess?: boolean } = {}
): boolean {
  if (typeof pathname !== 'string' || !pathname.trim()) return true
  const clean = pathname.split(/[?#]/, 1)[0]?.trim() || '/'
  if (isStorefrontPreviewPath(clean) || isOrderTrackPath(clean)) return true
  if (/^\/(?:pay|payit|checkout\/(?:callback|return)|reset-password|auth|account|invoices|payment-cards|share-collection)(?:\/|$)/i.test(clean)) {
    return true
  }
  if (options.allowCheckoutSuccess && /^\/checkout\/success\/?$/i.test(clean)) {
    return false
  }
  if (options.allowCheckout && /^\/checkout\/?$/i.test(clean)) {
    return false
  }
  return isSensitivePrivacyRoute(clean)
}

function isPinterestSafeContext(
  win: PinterestBrowserWindow,
  doc: Document,
  options: { allowCheckout?: boolean; allowCheckoutSuccess?: boolean } = {}
): boolean {
  const pathname = win.location?.pathname ?? '/'
  const search = win.location?.search ?? ''
  const hash = win.location?.hash ?? ''
  if (isPinterestBlockedRoute(pathname, options)) return false
  if (hasSensitiveQueryParams(search) || hasSensitiveReferrer(doc.referrer)) return false
  if (isSensitiveTrackingValue(hash)) return false
  if (isSensitiveTrackingValue(pathname) && !pathname.startsWith('/checkout')) return false
  return true
}

function mapLineItems(event: DispatchedWebEvent, includePrice: boolean): PinterestLineItem[] {
  const items: PinterestLineItem[] = []
  for (const item of event.items) {
    const productId = metaProductContentId(item.item_id, item.sku)
    if (!productId) continue
    const quantity = Number.isSafeInteger(item.quantity) && item.quantity > 0 ? item.quantity : 1
    const entry: PinterestLineItem = {
      product_id: productId,
      product_quantity: quantity,
    }
    if (
      includePrice &&
      typeof item.price_cents === 'number' &&
      Number.isSafeInteger(item.price_cents) &&
      item.price_cents >= 0
    ) {
      entry.product_price = item.price_cents / 100
    }
    items.push(entry)
  }
  if (items.length === 0 && event.metadata.product_id) {
    try {
      const pid = trackingMetadataValue('product_id', event.metadata.product_id)
      items.push({ product_id: pid, product_quantity: 1 })
    } catch {
      // Omit invalid product_id.
    }
  }
  return items
}

export function mapWebEventToPinterest(
  event: Pick<
    DispatchedWebEvent,
    'event_id' | 'event_name' | 'items' | 'metadata' | 'properties' | 'currency' | 'value_cents'
  > | {
    event_id: string
    event_name: 'complete_registration'
    items?: DispatchedWebEvent['items']
    metadata?: DispatchedWebEvent['metadata']
    properties?: DispatchedWebEvent['properties']
    currency?: string
    value_cents?: number
  }
): PinterestMappedEvent | null {
  const eventId = event.event_id
  const metadata = event.metadata ?? {}
  const items = event.items ?? []
  const fullEvent = {
    event_id: eventId,
    event_name: event.event_name as DispatchedWebEvent['event_name'],
    items,
    metadata,
    properties: event.properties ?? {},
    currency: event.currency,
    value_cents: event.value_cents,
  } as DispatchedWebEvent

  const currency =
    typeof event.currency === 'string' && /^[A-Z]{3}$/.test(event.currency)
      ? event.currency
      : undefined
  const value =
    typeof event.value_cents === 'number' &&
    Number.isSafeInteger(event.value_cents) &&
    event.value_cents >= 0
      ? event.value_cents / 100
      : undefined

  switch (event.event_name) {
    case 'page_view':
      return {
        event: 'pagevisit',
        data: { event_id: eventId },
      }

    case 'view_item': {
      const lineItems = mapLineItems(fullEvent, true)
      return {
        event: 'pagevisit',
        data: {
          event_id: eventId,
          ...(currency ? { currency } : {}),
          ...(value !== undefined ? { value } : {}),
          ...(lineItems.length > 0 ? { line_items: lineItems } : {}),
        },
      }
    }

    case 'search': {
      const rawTerm = metadata.search_term
      const searchQuery =
        typeof rawTerm === 'string' &&
        !isSensitiveTrackingValue(rawTerm) &&
        !/^[\w-]{43}$/.test(rawTerm)
          ? sanitizeFreeTextValue(rawTerm, 128)
          : undefined
      if (!searchQuery) return null
      return {
        event: 'search',
        data: {
          event_id: eventId,
          search_query: searchQuery,
        },
      }
    }

    case 'add_to_cart': {
      const lineItems = mapLineItems(fullEvent, true)
      const orderQuantity = Math.max(
        1,
        items.reduce((sum, item) => sum + (item.quantity > 0 ? item.quantity : 1), 0)
      )
      return {
        event: 'addtocart',
        data: {
          event_id: eventId,
          ...(currency ? { currency } : {}),
          ...(value !== undefined ? { value } : {}),
          order_quantity: orderQuantity,
          ...(lineItems.length > 0 ? { line_items: lineItems } : {}),
        },
      }
    }

    case 'begin_checkout': {
      // Per Pinterest Tag spec for begin_checkout: never report monetary value before payment confirmation.
      const lineItems = mapLineItems(fullEvent, false)
      const orderQuantity = Math.max(
        1,
        items.reduce((sum, item) => sum + (item.quantity > 0 ? item.quantity : 1), 0)
      )
      return {
        event: 'checkout',
        data: {
          event_id: eventId,
          order_quantity: orderQuantity,
          ...(lineItems.length > 0 ? { line_items: lineItems } : {}),
        },
      }
    }

    case 'contact':
    case 'lead': {
      const rawCategory =
        event.event_name === 'contact' ? metadata.channel : metadata.lead_type
      let leadType: string | undefined
      if (rawCategory) {
        try {
          leadType = trackingMetadataValue(
            event.event_name === 'contact' ? 'channel' : 'lead_type',
            rawCategory
          )
        } catch {
          leadType = undefined
        }
      }
      if (!leadType || leadType === 'newsletter' || leadType === 'contact_channel') {
        return null
      }
      return {
        event: 'lead',
        data: {
          event_id: eventId,
          lead_type: leadType,
        },
      }
    }

    case 'complete_registration':
      return {
        event: 'signup',
        data: { event_id: eventId },
      }

    default:
      return null
  }
}

function getDefaultWindow(): PinterestBrowserWindow | null {
  return typeof window !== 'undefined'
    ? (window as unknown as PinterestBrowserWindow)
    : null
}

function getDefaultDocument(): Document | null {
  return typeof document !== 'undefined' ? document : null
}

function ensurePinterestBootstrapped(
  win: PinterestBrowserWindow,
  doc: Document,
  tagId: string
): PintrkFunction | null {
  if (typeof win.pintrk !== 'function') {
    const queue: PintrkFunction = function pintrkStub(...args: unknown[]) {
      queue.queue!.push(args)
    }
    queue.queue = []
    queue.version = '3.0'
    win.pintrk = queue
  }

  if (!win[PINTEREST_INIT_SYMBOL]) {
    win[PINTEREST_INIT_SYMBOL] = new Set<string>()
  }
  const initialized = win[PINTEREST_INIT_SYMBOL]!
  if (!initialized.has(tagId)) {
    const selector = `script[${PINTEREST_SCRIPT_ATTR}="${tagId}"]`
    const existing =
      typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null
    if (!existing && typeof doc.createElement === 'function') {
      const script = doc.createElement('script')
      script.async = true
      script.referrerPolicy = 'no-referrer'
      script.src = PINTEREST_SCRIPT_URL
      if (typeof script.setAttribute === 'function') {
        script.setAttribute(PINTEREST_SCRIPT_ATTR, tagId)
        script.setAttribute('referrerpolicy', 'no-referrer')
      }
      const mount = doc.head ?? doc.documentElement
      if (mount && typeof mount.appendChild === 'function') {
        mount.appendChild(script)
      }
    }
    win.pintrk('load', tagId)
    win.pintrk('page')
    win.d4uPinterestTag = tagId
    initialized.add(tagId)
  }

  return win.pintrk
}

export function createPinterestTagAdapter(
  config: PinterestAdapterConfig = {},
  runtime: PinterestRuntimeOverrides = {}
): WebTrackingAdapter {
  return {
    name: 'pinterest',
    isEnabled: () => resolvePinterestConfig(config).enabled,
    track(event: DispatchedWebEvent): void {
      try {
        const cfg = resolvePinterestConfig(config)
        if (!cfg.enabled || !cfg.tagId) return

        const win = (runtime.getWindow ?? getDefaultWindow)()
        const doc = (runtime.getDocument ?? getDefaultDocument)()
        if (!win || !doc) return

        if (event.metadata.page_type?.startsWith('payment_card')) return
        const allowCheckout = event.event_name === 'begin_checkout'
        if (!isPinterestSafeContext(win, doc, { allowCheckout })) return

        if (
          event.event_name === 'page_view' &&
          typeof event.properties.path === 'string' &&
          isPinterestBlockedRoute(event.properties.path)
        ) {
          return
        }

        const mapped = mapWebEventToPinterest(event)
        if (!mapped) return

        const pintrk = ensurePinterestBootstrapped(win, doc, cfg.tagId)
        if (!pintrk) return
        pintrk('track', mapped.event, mapped.data)
      } catch {
        // Isolate Pinterest Tag errors from shopping flow.
      }
    },
  }
}

const submittedPinterestPurchases = new Set<string>()

function hasPersistedPinterestPurchase(win: PinterestBrowserWindow, key: string): boolean {
  try {
    if (win.localStorage?.getItem(key)) return true
  } catch { /* ignore */ }
  try {
    if (win.sessionStorage?.getItem(key)) return true
  } catch { /* ignore */ }
  return false
}

function persistPinterestPurchase(win: PinterestBrowserWindow, key: string): void {
  try {
    win.localStorage?.setItem(key, '1')
    return
  } catch { /* fallback */ }
  try {
    win.sessionStorage?.setItem(key, '1')
  } catch { /* ignore */ }
}

export function trackPinterestConfirmedPurchases(
  raw: unknown,
  isolated = false,
  config: PinterestAdapterConfig = {},
  runtime: PinterestRuntimeOverrides = {}
): void {
  try {
    if (isolated) return
    const cfg = resolvePinterestConfig(config)
    if (!cfg.enabled || !cfg.tagId) return
    const win = (runtime.getWindow ?? getDefaultWindow)()
    const doc = (runtime.getDocument ?? getDefaultDocument)()
    if (!win || !doc) return
    if (!isPinterestSafeContext(win, doc, { allowCheckoutSuccess: true })) return

    const signals = purchaseSignals(raw)
    if (signals.length === 0) return

    const pintrk = ensurePinterestBootstrapped(win, doc, cfg.tagId)
    if (!pintrk) return

    for (const signal of signals) {
      const key = 'd4u.pinterest.purchase.' + signal.event_id
      if (submittedPinterestPurchases.has(key) || hasPersistedPinterestPurchase(win, key)) {
        submittedPinterestPurchases.add(key)
        continue
      }
      const lineItems: PinterestLineItem[] = signal.content_ids.map((id) => ({
        product_id: id,
        product_quantity: 1,
      }))
      pintrk('track', 'checkout', {
        event_id: signal.event_id,
        value: signal.value_cents / 100,
        currency: signal.currency,
        order_quantity: Math.max(1, lineItems.length),
        ...(lineItems.length > 0 ? { line_items: lineItems } : {}),
      })
      submittedPinterestPurchases.add(key)
      persistPinterestPurchase(win, key)
    }
  } catch {
    // Receipt rendering never depends on tracking.
  }
}

export function dispatchPinterestRuleEvent(
  input: {
    eventName: string
    eventId: string
    params?: Record<string, string | number | boolean>
    value?: number
    currency?: string
  },
  config: PinterestAdapterConfig = {},
  runtime: PinterestRuntimeOverrides = {}
): boolean {
  try {
    const cfg = resolvePinterestConfig(config)
    if (!cfg.enabled || !cfg.tagId) return false
    const win = (runtime.getWindow ?? getDefaultWindow)()
    const doc = (runtime.getDocument ?? getDefaultDocument)()
    if (!win || !doc) return false
    if (!isPinterestSafeContext(win, doc)) return false

    const pintrk = ensurePinterestBootstrapped(win, doc, cfg.tagId)
    if (!pintrk) return false
    pintrk('track', input.eventName, {
      event_id: input.eventId,
      ...(input.params ?? {}),
      ...(input.value !== undefined
        ? { value: input.value, currency: input.currency ?? 'USD' }
        : {}),
    })
    return true
  } catch {
    return false
  }
}

export function resetPinterestRuntimeForTests(win?: PinterestBrowserWindow | null): void {
  submittedPinterestPurchases.clear()
  const target = win ?? getDefaultWindow()
  if (target) {
    target[PINTEREST_INIT_SYMBOL]?.clear()
    delete target.d4uPinterestTag
  }
}
