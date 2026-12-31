import {
  createClarityAdapter,
  createDebugConsoleAdapter,
  createFirstPartyStoreAdapter,
  createGa4Adapter,
  createGoogleAdsTagAdapter,
  createGtmRestrictedAdapter,
  createMetaPixelAdapter,
  createPinterestTagAdapter,
  createTikTokPixelAdapter,
  createZernioWebAdapter,
  hasReservedServerEventIdPrefix,
  isPaymentCardIsolatedEvent,
  isServerAuthoritativeEventName,
  isStoreTrackingEventName,
} from './adapters.ts'
import {
  generateAnonymousId,
  getAttributionSnapshot,
  sanitizeFreeTextValue,
} from './attribution.ts'
import {
  ALLOWED_STORE_METADATA_KEYS,
  CHAT_HISTORY_BLOCKED_PATH,
  GA4_ONLY_EVENTS,
  resolveChatHistoryClick,
  isContactWidgetMetadata,
  trackingMetadataValue,
  type DispatchedWebEvent,
  type StoreAttributionSnapshot,
  type StoreEventMetadata,
  type TrackEventInput,
  type WebTrackingAdapter,
  type WebTrackingAdapterName,
} from './types.ts'
import { isSensitivePrivacyRoute } from './clarity.ts'
import { currentProductView } from './pdp-context.ts'
import { isOrderTrackPath } from '../order-progress-track.ts'
import { isStorefrontPreviewPath } from '../preview-orders-path.ts'

const SAFE_EVENT_ID_PATTERN = /^[\w.:-]{6,200}$/
const DEFAULT_DEDUP_WINDOW_MS = 2_000
const MAX_DEDUP_CACHE_ENTRIES = 128

interface DispatcherState {
  adapters: WebTrackingAdapter[]
  initialized: boolean
  recentDedupKeys: Map<string, number>
}

const DISPATCHER_STATE_SYMBOL = Symbol.for('d4u.web.tracking.dispatcher')

function getDispatcherState(): DispatcherState {
  const g = globalThis as Record<symbol, DispatcherState | undefined>
  if (!g[DISPATCHER_STATE_SYMBOL]) {
    g[DISPATCHER_STATE_SYMBOL] = {
      adapters: [],
      initialized: false,
      recentDedupKeys: new Map(),
    }
  }
  return g[DISPATCHER_STATE_SYMBOL]!
}

function ensureDefaultAdaptersInitialized(): DispatcherState {
  const state = getDispatcherState()
  if (!state.initialized) {
    state.adapters = [
      createFirstPartyStoreAdapter(),
      createDebugConsoleAdapter(),
      createZernioWebAdapter(),
      createGa4Adapter(),
      createMetaPixelAdapter(),
      createClarityAdapter(),
      createPinterestTagAdapter(),
      createGoogleAdsTagAdapter(),
      createTikTokPixelAdapter(),
      createGtmRestrictedAdapter(),
    ]
    state.initialized = true
  }
  return state
}

export function generateWebEventId(): string {
  return `web_${generateAnonymousId()}`
}

export function registerTrackingAdapter(adapter: WebTrackingAdapter): () => void {
  const state = ensureDefaultAdaptersInitialized()
  state.adapters = state.adapters.filter((existing) => existing.name !== adapter.name)
  state.adapters.push(adapter)
  return () => {
    unregisterTrackingAdapter(adapter.name)
  }
}

export function unregisterTrackingAdapter(name: WebTrackingAdapterName): void {
  const state = ensureDefaultAdaptersInitialized()
  state.adapters = state.adapters.filter((existing) => existing.name !== name)
}

export function getRegisteredTrackingAdapters(): readonly WebTrackingAdapter[] {
  return [...ensureDefaultAdaptersInitialized().adapters]
}

export function setTrackingAdaptersForTests(adapters: WebTrackingAdapter[]): void {
  const state = getDispatcherState()
  state.adapters = [...adapters]
  state.initialized = true
  state.recentDedupKeys.clear()
}

export function resetTrackingDispatcherForTests(): void {
  const state = getDispatcherState()
  state.adapters = []
  state.initialized = false
  state.recentDedupKeys.clear()
}

function shouldSkipDuplicate(
  dedupKey: string | undefined,
  windowMs: number,
  nowMs: number
): boolean {
  if (!dedupKey) return false
  const state = getDispatcherState()
  const prev = state.recentDedupKeys.get(dedupKey)
  if (prev !== undefined && nowMs - prev < windowMs) {
    return true
  }
  state.recentDedupKeys.set(dedupKey, nowMs)
  if (state.recentDedupKeys.size > MAX_DEDUP_CACHE_ENTRIES) {
    for (const [key, timestamp] of state.recentDedupKeys) {
      if (nowMs - timestamp >= windowMs || state.recentDedupKeys.size > MAX_DEDUP_CACHE_ENTRIES) {
        state.recentDedupKeys.delete(key)
      }
      if (state.recentDedupKeys.size <= MAX_DEDUP_CACHE_ENTRIES) break
    }
  }
  return false
}

function sanitizeProperties(
  raw: TrackEventInput['properties']
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  if (!raw) return out
  for (const [key, value] of Object.entries(raw)) {
    if (value == null) continue
    if (typeof value === 'boolean') {
      out[key] = value
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value
    } else if (typeof value === 'string') {
      const clean = sanitizeFreeTextValue(value, 256)
      if (clean) out[key] = clean
    }
  }
  return out
}

function sanitizeStoreMetadata(
  raw: TrackEventInput['metadata']
): StoreEventMetadata {
  const out: StoreEventMetadata = {}
  if (!raw) return out
  for (const key of ALLOWED_STORE_METADATA_KEYS) {
    const val = raw[key]
    if (val == null) continue
    if (key === 'search_term') {
      const clean = sanitizeFreeTextValue(val, 128)
      if (clean) out[key] = clean
      continue
    }
    const trimmed = typeof val === 'string' ? val.trim() : ''
    if (!trimmed) continue
    try {
      out[key] = trackingMetadataValue(key, trimmed)
    } catch {
      // Drop invalid metadata field cleanly.
    }
  }
  return out
}

function mergeAttributionSnapshots(
  current: StoreAttributionSnapshot,
  override?: StoreAttributionSnapshot
): StoreAttributionSnapshot {
  if (!override) return current
  return {
    ...(current.anonymous_id || override.anonymous_id
      ? { anonymous_id: override.anonymous_id ?? current.anonymous_id }
      : {}),
    ...(current.first_touch || override.first_touch
      ? { first_touch: override.first_touch ?? current.first_touch }
      : {}),
    ...(current.last_touch || override.last_touch
      ? { last_touch: override.last_touch ?? current.last_touch }
      : {}),
    ...(current.zernio_visitor_id || override.zernio_visitor_id
      ? { zernio_visitor_id: override.zernio_visitor_id ?? current.zernio_visitor_id }
      : {}),
  }
}

export interface TrackDispatchOptions {
  nowMs?: () => number
  attributionSnapshot?: StoreAttributionSnapshot
}

/**
 * Unified first-party event dispatcher.
 * Business components MUST call `track(...)` (or typed helpers in `events.ts`)
 * and NEVER hardcode vendor SDK calls (`zernio`, `gtag`, `fbq`, etc.).
 *
 * Guarantees:
 * - Strictly rejects server-authoritative events (`purchase`, `custom_payment_received`,
 *   `order_refunded`, `complete_registration`) and reserved server event_id prefixes.
 * - Automatically enforces empty isolated attribution `{}` for `payment_card_viewed`
 *   and `/pay/*` views across ALL adapters (P1-03).
 * - Automatically populates unique `event_id`, ISO `event_time`, `source: 'web'`,
 *   and the current first-party `AttributionSnapshot` for public storefront events.
 * - Dispatches asynchronously in parallel across all enabled adapters with strict
 *   error isolation (one failing adapter can never break other adapters or UI flows).
 */
export function track(
  input: TrackEventInput,
  options: TrackDispatchOptions = {}
): DispatchedWebEvent | null {
  try {
    const props: Record<string, unknown> | undefined = input?.properties
    const propPagePath =
      typeof props?.page_path === 'string' ? props.page_path :
      typeof props?.pathname === 'string' ? props.pathname : null
    const windowPath =
      typeof window !== 'undefined' ? window.location?.pathname : null
    if (
      isStorefrontPreviewPath(windowPath) ||
      isStorefrontPreviewPath(propPagePath) ||
      isOrderTrackPath(windowPath) ||
      isOrderTrackPath(propPagePath)
    ) {
      return null
    }
    let dedupKey = input.dedup_key
    if (input.event_name === 'chat_history_auth_click') {
      if ([windowPath, propPagePath].some(path =>
        isSensitivePrivacyRoute(path) || CHAT_HISTORY_BLOCKED_PATH.test(path ?? '')
      )) return null
      const properties = resolveChatHistoryClick(input.properties)
      if (!properties) return null
      // Discard caller-supplied fields, including dedup overrides and identifiers.
      input = { event_name: 'chat_history_auth_click', properties }
      dedupKey = `chat_history_auth_click:${properties.placement}:${properties.action}`
    }
    const rawName = input?.event_name
    const ga4Only = GA4_ONLY_EVENTS.some(name => name === rawName)
    if (
      (!ga4Only && !isStoreTrackingEventName(rawName)) ||
      isServerAuthoritativeEventName(rawName)
    ) {
      return null
    }

    if (typeof input.event_id === 'string' && input.event_id.trim()) {
      const candidate = input.event_id.trim()
      if (
        !SAFE_EVENT_ID_PATTERN.test(candidate) ||
        hasReservedServerEventIdPrefix(candidate)
      ) {
        return null
      }
    }

    const nowFn = options.nowMs ?? Date.now
    const now = nowFn()
    if (
      shouldSkipDuplicate(
        dedupKey,
        input.dedup_window_ms ?? DEFAULT_DEDUP_WINDOW_MS,
        now
      )
    ) {
      return null
    }

    const eventId =
      typeof input.event_id === 'string' && input.event_id.trim()
        ? input.event_id.trim()
        : generateWebEventId()

    const eventTime =
      typeof input.event_time === 'string' && Number.isFinite(Date.parse(input.event_time))
        ? new Date(input.event_time).toISOString()
        : new Date(now).toISOString()

    if (rawName === 'open_contact_widget') {
      if (!isContactWidgetMetadata(input.metadata) || input.items?.length ||
          input.value_cents != null || input.currency != null) return null
    } else if (input.metadata && 'action' in input.metadata) return null
    const cleanMetadata = sanitizeStoreMetadata(input.metadata)
    if (rawName === 'contact' && (!cleanMetadata.channel || !cleanMetadata.placement)) return null
    const properties = sanitizeProperties(input.properties)
    if (rawName === 'contact' || rawName === 'open_contact_widget' || rawName === 'chat_history_auth_click') {
      const product = currentProductView()?.product
      if (product && (!cleanMetadata.product_id || cleanMetadata.product_id === product.item_id)) {
        cleanMetadata.product_id ??= product.item_id
        cleanMetadata.pricing_mode ??= product.pricing_mode
        cleanMetadata.page_type = product.page_type
        const name = sanitizeFreeTextValue(product.item_name, 100)
        if (name) properties.item_name ??= name
      }
    }
    const shouldIsolateAttribution =
      ga4Only ||
      Boolean(input.isolated_attribution) ||
      isPaymentCardIsolatedEvent(rawName, cleanMetadata)

    const attribution: StoreAttributionSnapshot = shouldIsolateAttribution
      ? {}
      : mergeAttributionSnapshots(
          options.attributionSnapshot ?? getAttributionSnapshot(),
          input.attribution
        )

    const event: DispatchedWebEvent = {
      event_id: eventId,
      event_name: rawName,
      event_time: eventTime,
      source: 'web',
      items: Array.isArray(input.items) ? input.items : [],
      attribution,
      metadata: cleanMetadata,
      properties,
      ...(typeof input.currency === 'string' && input.currency.trim()
        ? { currency: input.currency.trim().toUpperCase() }
        : {}),
      ...(typeof input.value_cents === 'number' &&
      Number.isSafeInteger(input.value_cents) &&
      input.value_cents >= 0
        ? { value_cents: input.value_cents }
        : {}),
    }

    const state = ensureDefaultAdaptersInitialized()
    for (const adapter of state.adapters) {
      try {
        if (ga4Only && adapter.name !== 'ga4') continue
        if (!adapter.isEnabled()) continue
        const result = adapter.track(event)
        if (result && typeof (result as Promise<void>).catch === 'function') {
          void (result as Promise<void>).catch(() => {
            // Isolate async adapter failures.
          })
        }
      } catch {
        // Isolate synchronous adapter failures.
      }
    }

    return event
  } catch {
    return null
  }
}
