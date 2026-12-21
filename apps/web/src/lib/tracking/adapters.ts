import { isPaymentLinkSubmission, isPaymentPageId } from '../../../../../packages/contracts/src/tracking.ts'
import {
  generateAnonymousId,
  isAttributionRevokedOrIsolated,
  isValidAnonymousId,
  sanitizeAttributionTouch,
  sanitizeFreeTextValue,
  sanitizeTouchMetaFreshness,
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
  ALLOWED_STORE_METADATA_KEYS,
  RESERVED_SERVER_EVENT_ID_PREFIXES,
  SERVER_TRACKING_EVENTS,
  STORE_TRACKING_EVENTS,
  boundMetaFbc,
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
      for (const field of ['referrer', 'landing_page', 'utm_term', 'utm_content'] as const) {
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
  'add_to_cart',
  'begin_checkout',
  'add_payment_info',
  'lead',
])
const BLOCKED_FALLBACK_ROUTE_PATTERN =
  /^\/(?:pay|payit|checkout\/(?:callback|return)|reset-password)(?:\/|$)/i

// Document-local UUIDv4 fallback for allowed non-revoked routes where no
// persistent `_d4u_aid` exists yet (e.g. private-page first entry or cookie-restricted
// browsers). Never persisted to cookies and never revives a revoked ID.
const fallbackDocumentIds = new WeakMap<Document, string>()
function fallbackDocumentAnonymousId(): string | undefined {
  if (typeof document === 'undefined') return undefined
  if (typeof window !== 'undefined') {
    const pathname = window.location?.pathname ?? ''
    if (BLOCKED_FALLBACK_ROUTE_PATTERN.test(pathname)) return undefined
  }
  if (isAttributionRevokedOrIsolated()) return undefined
  const existing = fallbackDocumentIds.get(document)
  if (existing) return existing
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = generateAnonymousId()
    if (!isPaymentPageId(id)) continue
    fallbackDocumentIds.set(document, id)
    return id
  }
  return undefined
}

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
  } else if (!isolatedPaymentCard) {
    if (isValidAnonymousId(event.attribution.anonymous_id)) {
      cleanAttribution.anonymous_id = event.attribution.anonymous_id
    } else if (FALLBACK_EXTERNAL_ID_EVENTS.has(event.event_name)) {
      const fallbackId = fallbackDocumentAnonymousId()
      if (fallbackId) {
        cleanAttribution.anonymous_id = fallbackId
      }
    }
    const nowMs = Date.now()
    const parsedEventMs = Date.parse(event.event_time)
    const eventTimeMs = Number.isSafeInteger(parsedEventMs) ? parsedEventMs : nowMs
    const rawFirst = sanitizeAttributionTouch(event.attribution.first_touch)
    const rawLast = sanitizeAttributionTouch(event.attribution.last_touch)
    const lastHasMeta = rawLast.fbclid != null || rawLast.fbc != null
    const lastInconsistent = lastHasMeta && !boundMetaFbc({ last_touch: rawLast })
    const firstTouch =
      (lastInconsistent
        ? (({ fbclid: _f, fbc: _c, ...rest }) => rest)(rawFirst)
        : sanitizeTouchMetaFreshness(rawFirst, nowMs, eventTimeMs)) ?? {}
    if (Object.keys(firstTouch).length > 0) {
      cleanAttribution.first_touch = firstTouch
    }
    const lastTouch = sanitizeTouchMetaFreshness(rawLast, nowMs, eventTimeMs) ?? {}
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

  const payload: StoreTrackingEventRequest = {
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
        if (event.event_name !== 'contact' && event.event_name !== 'add_payment_info') return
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
      if (!cfg.enabled) return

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

export const ANALYTICS_CSP_ALLOWLIST = ANALYTICS_CSP_DIRECTIVES

export function buildAnalyticsCspDirectives(
  env?: Record<string, string | undefined>
): AnalyticsCspDirectives {
  const snap = readPublicTrackingEnv(env)
  const ga4On = isValidGa4MeasurementId(snap.ga4MeasurementId)
  const clarityOn = isValidClarityProjectId(snap.clarityProjectId)

  const metaId = env ? env.NEXT_PUBLIC_META_PIXEL_ID : process.env.NEXT_PUBLIC_META_PIXEL_ID
  const metaOn = /^\d{10,20}$/.test(metaId?.trim() ?? '')
  const dedupe = (list: string[]) => Array.from(new Set(list))
  return {
    scriptSrc: dedupe([
      ...(metaOn && metaId ? ['https://connect.facebook.net'] : []),
      ...(ga4On ? GA4_CSP_ALLOWLIST.scriptSrc : []),
      ...(clarityOn ? CLARITY_CSP_ALLOWLIST.scriptSrc : []),
    ]),
    connectSrc: dedupe([
      ...(metaOn ? ['https://www.facebook.com'] : []),
      ...(ga4On ? GA4_CSP_ALLOWLIST.connectSrc : []),
      ...(clarityOn ? CLARITY_CSP_ALLOWLIST.connectSrc : []),
    ]),
    imgSrc: dedupe([
      ...(metaOn ? ['https://www.facebook.com'] : []),
      ...(ga4On ? GA4_CSP_ALLOWLIST.imgSrc : []),
      ...(clarityOn ? CLARITY_CSP_ALLOWLIST.imgSrc : []),
    ]),
  }
}

// --- Direct GA4 & Microsoft Clarity Adapters (Zero Zernio Dependency) ---
export { createGa4Adapter, createClarityAdapter }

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
