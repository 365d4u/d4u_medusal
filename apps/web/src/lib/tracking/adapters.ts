import { isPaymentLinkSubmission, isPaymentPageId } from '../../../../../packages/contracts/src/tracking.ts'
import {
  fallbackDocumentAnonymousId,
  generateAnonymousId,
  isAttributionRevokedOrIsolated,
  isValidAnonymousId,
  sanitizedAttributionTouches,
  sanitizeFreeTextValue,
  utf8ByteLength,
} from './attribution.ts'
import {
  CLARITY_CSP_ALLOWLIST,
  createClarityAdapter,
  hasSensitiveQueryParams,
  isValidClarityProjectId,
} from './clarity.ts'
import {
  GA4_CSP_ALLOWLIST,
  createGa4Adapter,
  isValidGa4MeasurementId,
} from './ga4.ts'
import {
  GOOGLE_ADS_CSP_ALLOWLIST,
  createGoogleAdsTagAdapter,
  isValidGoogleAdsConversionId,
} from './google-ads.ts'
import {
  GTM_CSP_ALLOWLIST,
  createGtmRestrictedAdapter,
  isValidGtmContainerId,
} from './gtm-restricted.ts'
import {
  PINTEREST_CSP_ALLOWLIST,
  createPinterestTagAdapter,
  isValidPinterestTagId,
} from './pinterest.ts'
import {
  getRuntimeTrackingConfig,
  resolveRuntimeChannelState,
} from './runtime-config.ts'
import {
  TIKTOK_CSP_ALLOWLIST,
  createTikTokPixelAdapter,
  isValidTikTokPixelId,
} from './tiktok.ts'
import {
  ALLOWED_STORE_METADATA_KEYS, trackingPageUrl,
  RESERVED_SERVER_EVENT_ID_PREFIXES,
  SERVER_TRACKING_EVENTS,
  STORE_TRACKING_EVENTS,
  trackingId,
  trackingText,
  type DispatchedWebEvent,
  STORE_COMMERCE_EVENTS,
  trackingMetadataValue,
  type PostHogAdapterConfig,
  type StoreAttributionSnapshot,
  type StoreEventMetadata,
  type StoreTrackingEventName,
  type StoreTrackingEventRequest,
  type StoreTrackingPublicConfig,
  type TrackingItem,
  type WebTrackingAdapter,
  type ZernioWebAdapterConfig,
} from './types.ts'

const SERVER_EVENT_SET = new Set<string>(SERVER_TRACKING_EVENTS)
const STORE_EVENT_SET = new Set<string>(STORE_TRACKING_EVENTS)

// Safely below the 32 KiB (32,768 B) BFF & Medusa body cap.
export const MAX_STORE_EVENT_PAYLOAD_BYTES = 31_744

export const DEFAULT_FIRST_PARTY_FORWARD_EVENTS: ReadonlySet<StoreTrackingEventName> =
  new Set<StoreTrackingEventName>([
    'view_item',
    'search',
    'add_to_wishlist',
    'lead',
    'contact',
    'open_contact_widget',
    'add_payment_info',
    'add_to_cart',
    'begin_checkout',
    'payment_card_viewed',
  ])

export interface PublicTrackingEnvSnapshot {
  nodeEnv: string | undefined
  trackingDebug: string | undefined
  sendPageView: string | undefined
  zernioEnabled: string | undefined
  zernioEndpoint: string | undefined
  zernioKey: string | undefined
  ga4MeasurementId: string | undefined
  ga4DebugMode: string | undefined
  clarityProjectId: string | undefined
  metaPixelId: string | undefined
  pinterestTagId: string | undefined
  googleAdsConversionId: string | undefined
  tiktokPixelId: string | undefined
  gtmContainerId: string | undefined
}

/**
 * Uses static `process.env.NEXT_PUBLIC_*` property accesses so Next.js 15
 * reliably inlines public toggles into client bundles at build time (P2-02).
 */
export function readPublicTrackingEnv(
  env?: Record<string, string | undefined>
): PublicTrackingEnvSnapshot {
  if (env) {
    return {
      nodeEnv: env.NODE_ENV,
      trackingDebug: env.NEXT_PUBLIC_TRACKING_DEBUG,
      sendPageView: env.NEXT_PUBLIC_TRACKING_SEND_PAGE_VIEW,
      zernioEnabled: env.NEXT_PUBLIC_ZERNIO_WEB_ENABLED,
      zernioEndpoint: env.NEXT_PUBLIC_ZERNIO_WEB_ENDPOINT,
      zernioKey: env.NEXT_PUBLIC_ZERNIO_WEB_KEY,
      ga4MeasurementId: env.NEXT_PUBLIC_GA4_MEASUREMENT_ID,
      ga4DebugMode: env.NEXT_PUBLIC_GA4_DEBUG_MODE,
      clarityProjectId: env.NEXT_PUBLIC_CLARITY_PROJECT_ID,
      metaPixelId: env.NEXT_PUBLIC_META_PIXEL_ID,
      pinterestTagId: env.NEXT_PUBLIC_PINTEREST_TAG_ID,
      googleAdsConversionId: env.NEXT_PUBLIC_GOOGLE_ADS_CONVERSION_ID,
      tiktokPixelId: env.NEXT_PUBLIC_TIKTOK_PIXEL_ID,
      gtmContainerId: env.NEXT_PUBLIC_GTM_CONTAINER_ID,
    }
  }
  return {
    nodeEnv: typeof process !== 'undefined' ? process.env.NODE_ENV : undefined,
    trackingDebug:
      typeof process !== 'undefined' ? process.env.NEXT_PUBLIC_TRACKING_DEBUG : undefined,
    sendPageView:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_TRACKING_SEND_PAGE_VIEW
        : undefined,
    zernioEnabled:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_ZERNIO_WEB_ENABLED
        : undefined,
    zernioEndpoint:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_ZERNIO_WEB_ENDPOINT
        : undefined,
    zernioKey:
      typeof process !== 'undefined' ? process.env.NEXT_PUBLIC_ZERNIO_WEB_KEY : undefined,
    ga4MeasurementId:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID
        : undefined,
    ga4DebugMode:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_GA4_DEBUG_MODE
        : undefined,
    clarityProjectId:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID
        : undefined,
    metaPixelId:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_META_PIXEL_ID
        : undefined,
    pinterestTagId:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_PINTEREST_TAG_ID
        : undefined,
    googleAdsConversionId:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_GOOGLE_ADS_CONVERSION_ID
        : undefined,
    tiktokPixelId:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_TIKTOK_PIXEL_ID
        : undefined,
    gtmContainerId:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_GTM_CONTAINER_ID
        : undefined,
  }
}

export function isServerAuthoritativeEventName(name: unknown): boolean {
  return typeof name === 'string' && SERVER_EVENT_SET.has(name)
}

export function isStoreTrackingEventName(name: unknown): name is StoreTrackingEventName {
  return typeof name === 'string' && STORE_EVENT_SET.has(name)
}

export function hasReservedServerEventIdPrefix(eventId: string): boolean {
  const lower = eventId.toLowerCase()
  return RESERVED_SERVER_EVENT_ID_PREFIXES.some((prefix) => lower.startsWith(prefix))
}

export function isPaymentCardIsolatedEvent(
  eventName: string,
  metadata?: StoreEventMetadata
): boolean {
  if (eventName === 'payment_card_viewed') return true
  const pageType = metadata?.page_type
  return typeof pageType === 'string' && pageType.startsWith('payment_card')
}

function sanitizeMetadataFieldForStore(
  key: (typeof ALLOWED_STORE_METADATA_KEYS)[number],
  raw: unknown
): string | undefined {
  if (typeof raw !== 'string') return undefined
  if (key === 'search_term') {
    return sanitizeFreeTextValue(raw, 128)
  }
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  try {
    return trackingMetadataValue(key, trimmed)
  } catch {
    return undefined
  }
}

function enforceEventPayloadByteBudget(
  payload: StoreTrackingEventRequest
): StoreTrackingEventRequest {
  const fits = (candidate: StoreTrackingEventRequest) =>
    utf8ByteLength(JSON.stringify(candidate)) <= MAX_STORE_EVENT_PAYLOAD_BYTES

  if (fits(payload)) return payload

  const working: StoreTrackingEventRequest = {
    ...payload,
    ...(payload.items ? { items: payload.items.map((item) => ({ ...item })) } : {}),
    ...(payload.attribution
      ? {
          attribution: {
            ...payload.attribution,
            ...(payload.attribution.first_touch
              ? { first_touch: { ...payload.attribution.first_touch } }
              : {}),
            ...(payload.attribution.last_touch
              ? { last_touch: { ...payload.attribution.last_touch } }
              : {}),
          },
        }
      : {}),
  }

  // A page hint must never displace checkout items.
  if (working.page_url) {
    delete working.page_url
    if (fits(working)) return working
  }
  // Step 1: Strip optional `sku` strings from items (preserves all item IDs, quantities & prices).
  if (working.items) {
    for (const item of working.items) {
      if (item.sku !== undefined) {
        delete item.sku
      }
    }
    if (fits(working)) return working
  }

  // Step 2: Trim optional long URLs from attribution touches.
  if (working.attribution) {
    for (const touchKey of ['last_touch', 'first_touch'] as const) {
      const touch = working.attribution[touchKey]
      if (!touch) continue
      for (const field of ['referrer', 'landing_page', 'utm_term', 'utm_content', 'utm_adset'] as const) {
        if (touch[field] !== undefined) {
          delete touch[field]
          if (fits(working)) return working
        }
      }
    }
  }

  // Step 3: Trim items tail so the single checkout/event still fits within 32 KiB without splitting.
  if (working.items && working.items.length > 0) {
    while (working.items.length > 0 && !fits(working)) {
      working.items.pop()
    }
    if (working.items.length === 0) {
      delete working.items
    }
  }

  return working
}

// Each payment document gets an independent ID. Only the first-party wire
// payload sees it, never the shared event, Pixel frame, logs or storage.
const paymentIds = new WeakMap<Document, string>()
function paymentPageId() {
  if (typeof document === 'undefined') return
  const existing = paymentIds.get(document)
  if (existing) return existing
  // Retry if generateAnonymousId escaped a card-like digit sequence with underscores.
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = generateAnonymousId()
    if (!isPaymentPageId(id)) continue
    paymentIds.set(document, id)
    return id
  }
}

const FALLBACK_EXTERNAL_ID_EVENTS: ReadonlySet<StoreTrackingEventName> = new Set([
  'contact',
  'open_contact_widget',
  'add_to_cart',
  'begin_checkout',
  'add_payment_info',
  'lead',
])

export function buildStoreTrackingEventPayload(
  event: DispatchedWebEvent
): StoreTrackingEventRequest | null {
  if (
    !isStoreTrackingEventName(event.event_name) ||
    isServerAuthoritativeEventName(event.event_name) ||
    hasReservedServerEventIdPrefix(event.event_id)
  ) {
    return null
  }

  const cleanMetadata: StoreEventMetadata = {}
  for (const key of ALLOWED_STORE_METADATA_KEYS) {
    const raw = event.metadata[key]
    if (raw == null) continue
    const clean = sanitizeMetadataFieldForStore(key, raw)
    if (clean) {
      cleanMetadata[key] = clean
    }
  }

  const cleanItems: TrackingItem[] = []
  for (const rawItem of event.items.slice(0, 100)) {
    let itemId: string
    try {
      itemId = trackingId(rawItem.item_id)
    } catch {
      continue
    }
    const quantity = Number.isSafeInteger(rawItem.quantity)
      ? Math.max(1, Math.min(100_000, rawItem.quantity))
      : 1
    let sku: string | undefined
    if (typeof rawItem.sku === 'string' && rawItem.sku.trim()) {
      try {
        sku = trackingText(rawItem.sku.trim().slice(0, 128), 128)
      } catch {
        sku = undefined
      }
    }
    const priceCents =
      typeof rawItem.price_cents === 'number' &&
      Number.isSafeInteger(rawItem.price_cents) &&
      rawItem.price_cents >= 0 &&
      rawItem.price_cents <= 100_000_000
        ? rawItem.price_cents
        : undefined
    cleanItems.push({
      item_id: itemId,
      quantity,
      ...(sku ? { sku } : {}),
      ...(priceCents !== undefined ? { price_cents: priceCents } : {}),
    })
  }

  const isolatedPaymentCard = isPaymentCardIsolatedEvent(event.event_name, cleanMetadata)
  const cleanAttribution: StoreAttributionSnapshot = {}
  if (isPaymentLinkSubmission(event.event_name, cleanMetadata.page_type)) {
    const id = paymentPageId()
    if (!id) return null
    cleanAttribution.anonymous_id = id
  } else if (!isolatedPaymentCard &&
    !isAttributionRevokedOrIsolated(undefined, event.attribution.anonymous_id ?? undefined)) {
    // A queued event may predate a same-tab logout or cross-tab rotation.
    if (isValidAnonymousId(event.attribution.anonymous_id)) {
      cleanAttribution.anonymous_id = event.attribution.anonymous_id
    } else if (FALLBACK_EXTERNAL_ID_EVENTS.has(event.event_name)) {
      const fallbackId = fallbackDocumentAnonymousId()
      if (fallbackId) {
        cleanAttribution.anonymous_id = fallbackId
      }
    }
    const nowMs = Date.now()
    const { firstTouch, lastTouch } = sanitizedAttributionTouches(event.attribution, nowMs, Date.parse(event.event_time))
    if (Object.keys(firstTouch).length > 0) {
      cleanAttribution.first_touch = firstTouch
    }
    if (Object.keys(lastTouch).length > 0) {
      cleanAttribution.last_touch = lastTouch
    }
    if (typeof event.attribution.zernio_visitor_id === 'string') {
      try {
        cleanAttribution.zernio_visitor_id = trackingId(event.attribution.zernio_visitor_id)
      } catch {
        // Omit invalid visitor id.
      }
    }
  }

  const location = typeof window !== 'undefined' ? window.location : undefined
  const page_url = !isolatedPaymentCard && location?.origin &&
    trackingPageUrl(location.origin + location.pathname + (location.search || ''), location.origin)
  const payload: StoreTrackingEventRequest = {
    ...(page_url && { page_url }),
    event_id: event.event_id,
    event_name: event.event_name,
    source: 'web',
    event_time: event.event_time,
    ...(STORE_COMMERCE_EVENTS.includes(event.event_name) && /^[A-Z]{3}$/.test(event.currency ?? '') && {
      currency: event.currency,
      ...(event.value_cents != null && Number.isSafeInteger(event.value_cents) && event.value_cents >= 0
        ? { value_cents: event.value_cents } : {}),
    }),
    ...(cleanItems.length > 0 ? { items: cleanItems } : {}),
    ...(Object.keys(cleanAttribution).length > 0
      ? { attribution: cleanAttribution }
      : {}),
    ...(Object.keys(cleanMetadata).length > 0 ? { metadata: cleanMetadata } : {}),
  }

  return enforceEventPayloadByteBudget(payload)
}

export interface FirstPartyStoreAdapterOptions {
  enabled?: boolean
  endpoint?: string
  sendPageView?: boolean
  forwardEvents?: ReadonlySet<StoreTrackingEventName>
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
}

/**
 * Default first-party adapter forwarding high-value storefront events to
 * Next.js BFF `POST /api/tracking/events` -> Medusa `POST /store/tracking/events`.
 *
 * - `page_view` is NOT forwarded to backend Outbox by default; when explicitly
 *   enabled (`NEXT_PUBLIC_TRACKING_SEND_PAGE_VIEW=true`), distinct page navigations
 *   are forwarded cleanly without cross-page 15s throttling (P2-02).
 * - Always fire-and-forget (`keepalive: true`), silently catching network failures.
 */
export function createFirstPartyStoreAdapter(
  options: FirstPartyStoreAdapterOptions = {}
): WebTrackingAdapter {
  return {
    name: 'first_party_store',
    isEnabled() {
      if (options.enabled !== undefined) return options.enabled
      return true
    },
    async track(event: DispatchedWebEvent): Promise<void> {
      const envSnapshot = readPublicTrackingEnv(options.env)
      const sendPageView =
        options.sendPageView ?? envSnapshot.sendPageView === 'true'

      if (!isStoreTrackingEventName(event.event_name)) return
      const allowedSet = options.forwardEvents ?? DEFAULT_FIRST_PARTY_FORWARD_EVENTS
      if (event.event_name === 'page_view') {
        // P2-6: Rely on per-navigation sequence dedup in processDocumentNavigation/dispatcher
        // instead of collapsing adjacent distinct payment pages by sanitized `page_type`.
        if (!sendPageView) return
      } else if (!allowedSet.has(event.event_name)) {
        return
      }

      const payload = buildStoreTrackingEventPayload(event)
      if (!payload) return

      const fetchImpl = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : null)
      const endpoint = options.endpoint ?? '/api/tracking/events'
      const body = JSON.stringify(payload)
      const beacon = () => {
        if (event.event_name !== 'contact' && event.event_name !== 'open_contact_widget' &&
            event.event_name !== 'add_payment_info') return
        if (typeof window !== 'undefined' && hasSensitiveQueryParams(window.location?.search)) return
        try {
          navigator.sendBeacon?.(endpoint, new Blob([body], { type: 'application/json' }))
        } catch { /* Transport is best effort during navigation. */ }
      }
      if (!fetchImpl) return beacon()

      try {
        const res = await fetchImpl(endpoint, {
          method: 'POST',
          credentials: isPaymentLinkSubmission(event.event_name, event.metadata.page_type) ? 'omit' : 'same-origin',
          keepalive: true,
          referrerPolicy: 'no-referrer',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body,
        })
        await res.text().catch(() => {})
      } catch {
        beacon() // Reuse the same event_id if the first attempt actually arrived.
      }
    },
  }
}

export interface DebugConsoleAdapterOptions {
  enabled?: boolean
  env?: Record<string, string | undefined>
  logger?: Pick<Console, 'debug'>
}

/**
 * Development / debug console adapter.
 * Enabled ONLY when `NODE_ENV=development` or `NEXT_PUBLIC_TRACKING_DEBUG=true`.
 */
export function createDebugConsoleAdapter(
  options: DebugConsoleAdapterOptions = {}
): WebTrackingAdapter {
  return {
    name: 'debug_console',
    isEnabled() {
      if (options.enabled !== undefined) return options.enabled
      const envSnapshot = readPublicTrackingEnv(options.env)
      if (envSnapshot.trackingDebug === 'true') return true
      if (envSnapshot.trackingDebug === 'false') return false
      return envSnapshot.nodeEnv === 'development'
    },
    track(event: DispatchedWebEvent): void {
      const targetLogger = options.logger ?? (typeof console !== 'undefined' ? console : null)
      if (!targetLogger || typeof targetLogger.debug !== 'function') return
      targetLogger.debug('[d4u:track]', event.event_name, {
        event_id: event.event_id,
        event_time: event.event_time,
        metadata: event.metadata,
        properties: event.properties,
        items: event.items,
        attribution: event.attribution,
      })
    },
  }
}

/**
 * Optional, decoupled Zernio Web adapter.
 *
 * Vendor-lock-in guardrails:
 * - Strictly DISABLED by default (`NEXT_PUBLIC_ZERNIO_WEB_ENABLED=false`).
 * - Zero external network requests when disabled.
 * - Never depends on `@zernio/tracking`, never owns attribution cookies, and
 *   never attaches automatic DOM form-capture listeners even when enabled.
 */
export function createZernioWebAdapter(
  options: ZernioWebAdapterConfig & { env?: Record<string, string | undefined> } = {}
): WebTrackingAdapter {
  const resolveConfig = () => {
    const envSnapshot = readPublicTrackingEnv(options.env)
    const enabled = options.enabled ?? envSnapshot.zernioEnabled === 'true'
    const endpoint = (options.endpoint ?? envSnapshot.zernioEndpoint ?? '').trim()
    const publicKey = (options.publicKey ?? envSnapshot.zernioKey ?? '').trim()
    return {
      enabled: enabled && /^https:\/\/[^\s]+$/i.test(endpoint),
      endpoint,
      publicKey,
    }
  }

  return {
    name: 'zernio_web',
    isEnabled: () => resolveConfig().enabled,
    async track(event: DispatchedWebEvent): Promise<void> {
      const cfg = resolveConfig()
      // The Medusa outbox owns this custom conversion even if generic Web forwarding is enabled.
      if (!cfg.enabled || event.event_name === 'open_contact_widget') return

      const fetchImpl = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : null)
      if (!fetchImpl) return

      try {
        const res = await fetchImpl(cfg.endpoint, {
          method: 'POST',
          keepalive: true,
          headers: {
            'Content-Type': 'application/json',
            ...(cfg.publicKey ? { 'x-api-key': cfg.publicKey } : {}),
          },
          body: JSON.stringify({
            event_id: event.event_id,
            event_name: event.event_name,
            event_time: event.event_time,
            source: 'web',
            items: event.items,
            metadata: event.metadata,
            attribution: event.attribution,
          }),
        })
        await res.text().catch(() => {})
      } catch {
        // Silent isolation.
      }
    },
  }
}

// --- Incremental Edge CSP Allowlist Contract for Direct GA4 + Clarity (P1-A8 / P2-A8) ---
// Global base CSP (`'self'`, R2 CDN, PayPal, Oceanpayment, Google Sign-In) is managed
// at the edge (Nginx / Cloudflare). These helpers export ONLY this project's
// intentionally narrowed least-privilege incremental origins for GA4 (omitting broad
// `*.google.com`; merge in edge base CSP if Google Signals or regional probing is
// enabled) and Microsoft Clarity so disabled adapters add ZERO third-party origins.
export interface AnalyticsCspDirectives {
  scriptSrc: readonly string[]
  connectSrc: readonly string[]
  imgSrc: readonly string[]
}

export const ANALYTICS_CSP_DIRECTIVES: AnalyticsCspDirectives = {
  scriptSrc: [...GA4_CSP_ALLOWLIST.scriptSrc, ...CLARITY_CSP_ALLOWLIST.scriptSrc],
  connectSrc: [...GA4_CSP_ALLOWLIST.connectSrc, ...CLARITY_CSP_ALLOWLIST.connectSrc],
  imgSrc: [...GA4_CSP_ALLOWLIST.imgSrc, ...CLARITY_CSP_ALLOWLIST.imgSrc],
}

export const ALL_TRACKING_CSP_DIRECTIVES: AnalyticsCspDirectives = {
  scriptSrc: Array.from(
    new Set([
      ...GA4_CSP_ALLOWLIST.scriptSrc,
      ...CLARITY_CSP_ALLOWLIST.scriptSrc,
      ...PINTEREST_CSP_ALLOWLIST.scriptSrc,
      ...GOOGLE_ADS_CSP_ALLOWLIST.scriptSrc,
      ...TIKTOK_CSP_ALLOWLIST.scriptSrc,
      ...GTM_CSP_ALLOWLIST.scriptSrc,
    ])
  ),
  connectSrc: Array.from(
    new Set([
      ...GA4_CSP_ALLOWLIST.connectSrc,
      ...CLARITY_CSP_ALLOWLIST.connectSrc,
      ...PINTEREST_CSP_ALLOWLIST.connectSrc,
      ...GOOGLE_ADS_CSP_ALLOWLIST.connectSrc,
      ...TIKTOK_CSP_ALLOWLIST.connectSrc,
      ...GTM_CSP_ALLOWLIST.connectSrc,
    ])
  ),
  imgSrc: Array.from(
    new Set([
      ...GA4_CSP_ALLOWLIST.imgSrc,
      ...CLARITY_CSP_ALLOWLIST.imgSrc,
      ...PINTEREST_CSP_ALLOWLIST.imgSrc,
      ...GOOGLE_ADS_CSP_ALLOWLIST.imgSrc,
      ...TIKTOK_CSP_ALLOWLIST.imgSrc,
      ...GTM_CSP_ALLOWLIST.imgSrc,
    ])
  ),
}

export const ANALYTICS_CSP_ALLOWLIST = ANALYTICS_CSP_DIRECTIVES

export function buildAnalyticsCspDirectives(
  env?: Record<string, string | undefined>,
  runtimeConfig?: StoreTrackingPublicConfig | null
): AnalyticsCspDirectives {
  const snap = readPublicTrackingEnv(env)
  const cfg =
    runtimeConfig !== undefined
      ? runtimeConfig
      : env !== undefined
        ? null
        : getRuntimeTrackingConfig()

  const ga4On = resolveRuntimeChannelState(
    cfg?.channels.ga4,
    'measurement_id',
    snap.ga4MeasurementId,
    isValidGa4MeasurementId
  ).enabled
  const clarityOn = resolveRuntimeChannelState(
    cfg?.channels.clarity,
    'project_id',
    snap.clarityProjectId,
    isValidClarityProjectId
  ).enabled
  const metaOn =
    resolveRuntimeChannelState(
      cfg?.channels.meta,
      'pixel_id',
      snap.metaPixelId,
      (v) => typeof v === 'string' && /^\d{10,20}$/.test(v.trim())
    ).enabled ||
    Boolean(
      cfg?.channels.meta.enabled &&
        cfg.channels.meta.pixel_id &&
        /^\d{4,24}$/.test(cfg.channels.meta.pixel_id)
    )
  const pinterestOn = resolveRuntimeChannelState(
    cfg?.channels.pinterest,
    'tag_id',
    snap.pinterestTagId,
    isValidPinterestTagId
  ).enabled
  const googleAdsOn = resolveRuntimeChannelState(
    cfg?.channels.google_ads,
    'conversion_id',
    snap.googleAdsConversionId,
    isValidGoogleAdsConversionId
  ).enabled
  const tiktokOn = resolveRuntimeChannelState(
    cfg?.channels.tiktok,
    'pixel_id',
    snap.tiktokPixelId,
    isValidTikTokPixelId
  ).enabled
  const gtmOn = resolveRuntimeChannelState(
    cfg?.channels.gtm_restricted,
    'container_id',
    snap.gtmContainerId,
    isValidGtmContainerId
  ).enabled

  const dedupe = (list: string[]) => Array.from(new Set(list))
  return {
    scriptSrc: dedupe([
      ...(metaOn ? ['https://connect.facebook.net'] : []),
      ...(ga4On ? GA4_CSP_ALLOWLIST.scriptSrc : []),
      ...(clarityOn ? CLARITY_CSP_ALLOWLIST.scriptSrc : []),
      ...(pinterestOn ? PINTEREST_CSP_ALLOWLIST.scriptSrc : []),
      ...(googleAdsOn ? GOOGLE_ADS_CSP_ALLOWLIST.scriptSrc : []),
      ...(tiktokOn ? TIKTOK_CSP_ALLOWLIST.scriptSrc : []),
      ...(gtmOn ? GTM_CSP_ALLOWLIST.scriptSrc : []),
    ]),
    connectSrc: dedupe([
      ...(metaOn ? ['https://www.facebook.com'] : []),
      ...(ga4On ? GA4_CSP_ALLOWLIST.connectSrc : []),
      ...(clarityOn ? CLARITY_CSP_ALLOWLIST.connectSrc : []),
      ...(pinterestOn ? PINTEREST_CSP_ALLOWLIST.connectSrc : []),
      ...(googleAdsOn ? GOOGLE_ADS_CSP_ALLOWLIST.connectSrc : []),
      ...(tiktokOn ? TIKTOK_CSP_ALLOWLIST.connectSrc : []),
      ...(gtmOn ? GTM_CSP_ALLOWLIST.connectSrc : []),
    ]),
    imgSrc: dedupe([
      ...(metaOn ? ['https://www.facebook.com'] : []),
      ...(ga4On ? GA4_CSP_ALLOWLIST.imgSrc : []),
      ...(clarityOn ? CLARITY_CSP_ALLOWLIST.imgSrc : []),
      ...(pinterestOn ? PINTEREST_CSP_ALLOWLIST.imgSrc : []),
      ...(googleAdsOn ? GOOGLE_ADS_CSP_ALLOWLIST.imgSrc : []),
      ...(tiktokOn ? TIKTOK_CSP_ALLOWLIST.imgSrc : []),
      ...(gtmOn ? GTM_CSP_ALLOWLIST.imgSrc : []),
    ]),
  }
}

// --- Direct GA4, Clarity, Meta, Pinterest, Google Ads, TikTok & Restricted GTM Adapters ---
export {
  createGa4Adapter,
  createClarityAdapter,
  createPinterestTagAdapter,
  createGoogleAdsTagAdapter,
  createTikTokPixelAdapter,
  createGtmRestrictedAdapter,
}

export { createMetaPixelAdapter } from './meta-pixel.ts'

export function createPostHogAdapter(
  config: PostHogAdapterConfig = {}
): WebTrackingAdapter {
  return {
    name: 'posthog',
    isEnabled: () => Boolean(config.enabled && config.apiKey),
    track(_event: DispatchedWebEvent): void {
      // Reserved plugin slot for future PostHog client delivery.
    },
  }
}
