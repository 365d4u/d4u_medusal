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
  type DispatchedWebEvent,
  type WebTrackingAdapter,
} from './types.ts'

export const TIKTOK_SCRIPT_ORIGIN = 'https://analytics.tiktok.com'

export const TIKTOK_CSP_ALLOWLIST = {
  scriptSrc: ['https://analytics.tiktok.com'],
  connectSrc: ['https://analytics.tiktok.com'],
  imgSrc: ['https://analytics.tiktok.com'],
} as const

const TIKTOK_PIXEL_ID_PATTERN = /^[A-Za-z0-9]{8,32}$/
const TIKTOK_SCRIPT_ATTR = 'data-d4u-tiktok'
const TIKTOK_INIT_SYMBOL = Symbol.for('d4u.web.tracking.tiktok.initialized')

export interface TikTokQueue {
  load: (pixelId: string) => void
  page: () => void
  track: (event: string, data?: Record<string, unknown>, options?: { event_id?: string }) => void
  _i?: Record<string, unknown[]>
}

export interface TikTokBrowserWindow {
  ttq?: TikTokQueue
  d4uTikTokPixel?: string
  location?: {
    href?: string
    origin?: string
    pathname?: string
    search?: string
    hash?: string
  }
  localStorage?: Storage
  sessionStorage?: Storage
  [TIKTOK_INIT_SYMBOL]?: Set<string>
}

export interface TikTokAdapterConfig {
  enabled?: boolean
  pixelId?: string
  env?: Record<string, string | undefined>
}

export interface TikTokRuntimeOverrides {
  getWindow?: () => TikTokBrowserWindow | null
  getDocument?: () => Document | null
}

export interface TikTokMappedEvent {
  type: 'page' | 'track'
  event?: string
  data?: Record<string, unknown>
  eventId: string
}

export function isValidTikTokPixelId(value: unknown): value is string {
  return typeof value === 'string' && TIKTOK_PIXEL_ID_PATTERN.test(value.trim())
}

function readStaticTikTokEnv(env?: Record<string, string | undefined>): string | undefined {
  if (env) return env.NEXT_PUBLIC_TIKTOK_PIXEL_ID
  return typeof process !== 'undefined'
    ? process.env.NEXT_PUBLIC_TIKTOK_PIXEL_ID
    : undefined
}

export function resolveTikTokConfig(config: TikTokAdapterConfig = {}): {
  enabled: boolean
  pixelId: string
} {
  if (config.pixelId !== undefined || config.enabled !== undefined || config.env !== undefined) {
    const rawId = (config.pixelId ?? readStaticTikTokEnv(config.env) ?? '').trim()
    const validId = isValidTikTokPixelId(rawId) ? rawId : ''
    const enabled = config.enabled === false ? false : Boolean(validId)
    return { enabled, pixelId: validId }
  }
  const runtimeChannel = getRuntimeTrackingConfig()?.channels.tiktok
  const resolved = resolveRuntimeChannelState(
    runtimeChannel,
    'pixel_id',
    readStaticTikTokEnv(),
    isValidTikTokPixelId
  )
  return { enabled: resolved.enabled, pixelId: resolved.id }
}

export function isTikTokBlockedRoute(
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

function isTikTokSafeContext(
  win: TikTokBrowserWindow,
  doc: Document,
  options: { allowCheckout?: boolean; allowCheckoutSuccess?: boolean } = {}
): boolean {
  const pathname = win.location?.pathname ?? '/'
  const search = win.location?.search ?? ''
  const hash = win.location?.hash ?? ''
  if (isTikTokBlockedRoute(pathname, options)) return false
  if (hasSensitiveQueryParams(search) || hasSensitiveReferrer(doc.referrer)) return false
  if (isSensitiveTrackingValue(hash)) return false
  if (isSensitiveTrackingValue(pathname) && !pathname.startsWith('/checkout')) return false
  return true
}

export function mapWebEventToTikTok(event: DispatchedWebEvent): TikTokMappedEvent | null {
  const contents = event.items
    .map((item) => {
      const id = metaProductContentId(item.item_id, item.sku)
      if (!id) return null
      return {
        content_id: id,
        content_type: 'product',
        quantity: Number.isSafeInteger(item.quantity) && item.quantity > 0 ? item.quantity : 1,
        ...(typeof item.price_cents === 'number' && item.price_cents >= 0
          ? { price: item.price_cents / 100 }
          : {}),
      }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)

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
      return { type: 'page', eventId: event.event_id }
    case 'view_item':
      return {
        type: 'track',
        event: 'ViewContent',
        eventId: event.event_id,
        data: {
          ...(contents.length > 0 ? { contents } : {}),
          ...(currency ? { currency } : {}),
          ...(value !== undefined ? { value } : {}),
        },
      }
    case 'search': {
      const term =
        typeof event.metadata.search_term === 'string' &&
        !isSensitiveTrackingValue(event.metadata.search_term)
          ? sanitizeFreeTextValue(event.metadata.search_term, 128)
          : undefined
      if (!term) return null
      return {
        type: 'track',
        event: 'Search',
        eventId: event.event_id,
        data: { search_string: term },
      }
    }
    case 'add_to_wishlist':
      return {
        type: 'track',
        event: 'AddToWishlist',
        eventId: event.event_id,
        data: {
          ...(contents.length > 0 ? { contents } : {}),
          ...(currency ? { currency } : {}),
          ...(value !== undefined ? { value } : {}),
        },
      }
    case 'add_to_cart':
      return {
        type: 'track',
        event: 'AddToCart',
        eventId: event.event_id,
        data: {
          ...(contents.length > 0 ? { contents } : {}),
          ...(currency ? { currency } : {}),
          ...(value !== undefined ? { value } : {}),
        },
      }
    case 'begin_checkout':
      return {
        type: 'track',
        event: 'InitiateCheckout',
        eventId: event.event_id,
        data: {
          ...(contents.length > 0 ? { contents } : {}),
          ...(currency ? { currency } : {}),
          ...(value !== undefined ? { value } : {}),
        },
      }
    case 'contact':
      return {
        type: 'track',
        event: 'Contact',
        eventId: event.event_id,
        data: {},
      }
    case 'lead': {
      const leadType = event.metadata.lead_type
      if (leadType === 'newsletter' || leadType === 'contact_channel') return null
      return {
        type: 'track',
        event: 'SubmitForm',
        eventId: event.event_id,
        data: {},
      }
    }
    default:
      return null
  }
}

function getDefaultWindow(): TikTokBrowserWindow | null {
  return typeof window !== 'undefined'
    ? (window as unknown as TikTokBrowserWindow)
    : null
}

function getDefaultDocument(): Document | null {
  return typeof document !== 'undefined' ? document : null
}

function ensureTikTokBootstrapped(
  win: TikTokBrowserWindow,
  doc: Document,
  pixelId: string
): TikTokQueue | null {
  if (!win.ttq) {
    const queueStore: unknown[][] = []
    const stub: TikTokQueue = {
      _i: { [pixelId]: queueStore },
      load(id: string) {
        queueStore.push(['load', id])
      },
      page() {
        queueStore.push(['page'])
      },
      track(ev: string, data?: Record<string, unknown>, opts?: { event_id?: string }) {
        queueStore.push(['track', ev, data ?? {}, opts ?? {}])
      },
    }
    win.ttq = stub
  }

  if (!win[TIKTOK_INIT_SYMBOL]) {
    win[TIKTOK_INIT_SYMBOL] = new Set<string>()
  }
  const initialized = win[TIKTOK_INIT_SYMBOL]!
  if (!initialized.has(pixelId)) {
    const selector = `script[${TIKTOK_SCRIPT_ATTR}="${pixelId}"]`
    const existing =
      typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null
    if (!existing && typeof doc.createElement === 'function') {
      const script = doc.createElement('script')
      script.async = true
      script.referrerPolicy = 'no-referrer'
      script.src = `${TIKTOK_SCRIPT_ORIGIN}/i18n/pixel/events.js?sdkid=${encodeURIComponent(pixelId)}&lib=ttq`
      if (typeof script.setAttribute === 'function') {
        script.setAttribute(TIKTOK_SCRIPT_ATTR, pixelId)
        script.setAttribute('referrerpolicy', 'no-referrer')
      }
      const mount = doc.head ?? doc.documentElement
      if (mount && typeof mount.appendChild === 'function') {
        mount.appendChild(script)
      }
    }
    win.ttq.load(pixelId)
    win.d4uTikTokPixel = pixelId
    initialized.add(pixelId)
  }

  return win.ttq
}

export function createTikTokPixelAdapter(
  config: TikTokAdapterConfig = {},
  runtime: TikTokRuntimeOverrides = {}
): WebTrackingAdapter {
  return {
    name: 'tiktok',
    isEnabled: () => resolveTikTokConfig(config).enabled,
    track(event: DispatchedWebEvent): void {
      try {
        const cfg = resolveTikTokConfig(config)
        if (!cfg.enabled || !cfg.pixelId) return

        const win = (runtime.getWindow ?? getDefaultWindow)()
        const doc = (runtime.getDocument ?? getDefaultDocument)()
        if (!win || !doc) return

        if (event.metadata.page_type?.startsWith('payment_card')) return
        const allowCheckout = event.event_name === 'begin_checkout'
        if (!isTikTokSafeContext(win, doc, { allowCheckout })) return

        if (
          event.event_name === 'page_view' &&
          typeof event.properties.path === 'string' &&
          isTikTokBlockedRoute(event.properties.path)
        ) {
          return
        }

        const mapped = mapWebEventToTikTok(event)
        if (!mapped) return

        const ttq = ensureTikTokBootstrapped(win, doc, cfg.pixelId)
        if (!ttq) return

        if (mapped.type === 'page') {
          ttq.page()
        } else if (mapped.event) {
          ttq.track(mapped.event, mapped.data ?? {}, { event_id: mapped.eventId })
        }
      } catch {
        // Isolate TikTok SDK errors from storefront UX.
      }
    },
  }
}

const submittedTikTokPurchases = new Set<string>()

export function trackTikTokConfirmedPurchases(
  raw: unknown,
  isolated = false,
  config: TikTokAdapterConfig = {},
  runtime: TikTokRuntimeOverrides = {}
): void {
  try {
    if (isolated) return
    const cfg = resolveTikTokConfig(config)
    if (!cfg.enabled || !cfg.pixelId) return
    const win = (runtime.getWindow ?? getDefaultWindow)()
    const doc = (runtime.getDocument ?? getDefaultDocument)()
    if (!win || !doc) return
    if (!isTikTokSafeContext(win, doc, { allowCheckoutSuccess: true })) return

    const signals = purchaseSignals(raw)
    if (signals.length === 0) return

    const ttq = ensureTikTokBootstrapped(win, doc, cfg.pixelId)
    if (!ttq) return

    for (const signal of signals) {
      const key = 'd4u.tiktok.purchase.' + signal.event_id
      if (submittedTikTokPurchases.has(key)) continue
      try {
        if (win.localStorage?.getItem(key) || win.sessionStorage?.getItem(key)) {
          submittedTikTokPurchases.add(key)
          continue
        }
      } catch { /* ignore */ }
      ttq.track(
        'CompletePayment',
        {
          currency: signal.currency,
          value: signal.value_cents / 100,
          contents: signal.content_ids.map((id) => ({
            content_id: id,
            content_type: 'product',
            quantity: 1,
          })),
        },
        { event_id: signal.event_id }
      )
      submittedTikTokPurchases.add(key)
      try {
        win.localStorage?.setItem(key, '1')
      } catch {
        try {
          win.sessionStorage?.setItem(key, '1')
        } catch { /* ignore */ }
      }
    }
  } catch {
    // Receipt rendering never depends on tracking.
  }
}

export function resetTikTokRuntimeForTests(win?: TikTokBrowserWindow | null): void {
  submittedTikTokPurchases.clear()
  const target = win ?? getDefaultWindow()
  if (target) {
    target[TIKTOK_INIT_SYMBOL]?.clear()
    delete target.d4uTikTokPixel
  }
}
