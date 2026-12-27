import {
  CONTACT_CHANNELS, CONTACT_PLACEMENTS, type ContactPlacement, trackingPageUrl,
  type ContactChannel,
  type ContactWidgetAction,
  isContactWidgetMetadata,
  META_FBC_MAX_AGE_MS,
  STORE_COMMERCE_EVENTS,
  STORE_METADATA_KEYS,
  boundMetaFbc,
  freshMetaFbc,
  isGaClientId,
  isGaSessionId,
  isMetaClickId,
  isMetaFbc,
  metaFbc,
  metaProductContentId,
  trackingMetadataValue,
  purchaseSignals,
  type PurchaseSignal,
  SERVER_TRACKING_EVENTS,
  SITE_VERIFICATION_NAMES,
  STORE_TRACKING_EVENTS,
  TOUCH_LIMITS,
  TrackingInputError,
  parseAttributionSnapshot,
  parseAttributionTouch,
  parseStoreTrackingAttribution,
  parseStoreTrackingEvent,
  parseTrackingPublicConfig,
  trackingAdIdentifier,
  trackingId,
  trackingIsoTime,
  trackingText,
  type AttributionSnapshot,
  type AttributionTouch,
  type StandardTrackingEventName,
  type StoreAttributionSnapshot,
  type StoreTrackingAttributionRequest,
  type StoreTrackingAttributionResponse,
  type StoreTrackingEventRequest,
  type StoreTrackingEventResponse,
  type StoreTrackingPublicConfig,
  type TrackingItem,
} from '../../../../../packages/contracts/src/tracking.ts'

export {
  CONTACT_CHANNELS, CONTACT_PLACEMENTS, type ContactPlacement, trackingPageUrl,
  type ContactChannel,
  type ContactWidgetAction,
  isContactWidgetMetadata,
  META_FBC_MAX_AGE_MS,
  STORE_COMMERCE_EVENTS,
  STORE_METADATA_KEYS,
  boundMetaFbc,
  freshMetaFbc,
  isGaClientId,
  isGaSessionId,
  isMetaClickId,
  isMetaFbc,
  metaFbc,
  metaProductContentId,
  trackingMetadataValue,
  purchaseSignals,
  type PurchaseSignal,
  SERVER_TRACKING_EVENTS,
  SITE_VERIFICATION_NAMES,
  STORE_TRACKING_EVENTS,
  TOUCH_LIMITS,
  TrackingInputError,
  parseAttributionSnapshot,
  parseAttributionTouch,
  parseStoreTrackingAttribution,
  parseStoreTrackingEvent,
  parseTrackingPublicConfig,
  trackingAdIdentifier,
  trackingId,
  trackingIsoTime,
  trackingText,
  type AttributionSnapshot,
  type AttributionTouch,
  type StandardTrackingEventName,
  type StoreAttributionSnapshot,
  type StoreTrackingAttributionRequest,
  type StoreTrackingAttributionResponse,
  type StoreTrackingEventRequest,
  type StoreTrackingEventResponse,
  type StoreTrackingPublicConfig,
  type TrackingItem,
}

export type StoreTrackingEventName = (typeof STORE_TRACKING_EVENTS)[number]
export const GA4_ONLY_EVENTS = [
  'chat_history_auth_click',
  'newsletter_signup', 'view_cart', 'remove_from_cart', 'add_shipping_info',
  'custom_comment', 'get_price_click', 'watch_video_click', 'pdp_tab_switch', 'pdp_gallery_interact',
] as const
type WebTrackingEventName = StoreTrackingEventName | (typeof GA4_ONLY_EVENTS)[number]
export type WebTrackingItem = TrackingItem & { item_name?: string }
export type ServerTrackingEventName = (typeof SERVER_TRACKING_EVENTS)[number]
export type StoreEventMetadata = NonNullable<StoreTrackingEventRequest['metadata']>

export const RESERVED_SERVER_EVENT_ID_PREFIXES = [
  'std_pay_',
  'cst_pay_',
  'inv_pay_',
  'cust_reg_',
  'ref_',
] as const

export const ALLOWED_STORE_METADATA_KEYS = STORE_METADATA_KEYS

export type AllowedStoreMetadataKey = (typeof ALLOWED_STORE_METADATA_KEYS)[number]

export const AD_IDENTIFIER_TOUCH_KEYS = [
  'epik',
  'platform',
  'ad_account_id',
  'ad_id',
  'adset_id',
  'campaign_id',
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'ttclid',
  'fbp',
  'fbc',
  'ttp',
] as const

export type AdIdentifierTouchKey = (typeof AD_IDENTIFIER_TOUCH_KEYS)[number]

export type TrackingPropertyValue = string | number | boolean | null | undefined

export const CHAT_HISTORY_AUTH = {
  send_code: { placement: 'mobile_chat_drawer', action: 'send_code', method: 'email_otp' },
  google: { placement: 'mobile_chat_drawer', action: 'google', method: 'google' },
  password: { placement: 'mobile_chat_drawer', action: 'password', method: 'password' },
} as const

export type ChatHistoryAuthAction = keyof typeof CHAT_HISTORY_AUTH
type ChatHistoryAuthProperties = (typeof CHAT_HISTORY_AUTH)[ChatHistoryAuthAction]

export function isChatHistoryAuthProperties(
  props: Record<string, unknown> | undefined
): props is ChatHistoryAuthProperties {
  return Object.values(CHAT_HISTORY_AUTH).some(({ placement, action, method }) =>
    props?.placement === placement && props.action === action && props.method === method
  )
}

export type TrackEventInput = StandardTrackEventInput | ({
  event_name: 'chat_history_auth_click'
  properties: ChatHistoryAuthProperties
} & { [K in Exclude<keyof StandardTrackEventInput, 'event_name' | 'properties'>]?: never })

interface StandardTrackEventInput {
  event_name: Exclude<WebTrackingEventName, 'chat_history_auth_click'>
  event_id?: string
  event_time?: string
  items?: WebTrackingItem[]
  attribution?: StoreAttributionSnapshot
  /**
   * When true (enforced automatically for `payment_card_viewed` and `/pay/*` views),
   * skips reading/merging the device's `_d4u_aid` / `_d4u_attr` cookies and delivers
   * an explicitly empty attribution object `{}` to every adapter so third-party payers
   * never contaminate payment card telemetry.
   */
  isolated_attribution?: boolean
  /**
   * Strict Wave 1 Store API metadata keys accepted by POST /store/tracking/events.
   */
  metadata?: StoreEventMetadata
  /**
   * Rich client-side properties delivered to DebugConsoleAdapter and future
   * pluggable browser adapters (GA4 / Meta Pixel / Clarity / PostHog).
   * Never forwarded raw to Medusa /store/tracking/events.
   */
  properties?: Record<string, TrackingPropertyValue>
  /**
   * Optional indicative client-side currency/value for browser adapters.
   * Never sent as authoritative revenue to Medusa /store/tracking/events.
   */
  currency?: string
  value_cents?: number
  /**
   * Optional short-window deduplication key to prevent accidental double fires.
   */
  dedup_key?: string
  dedup_window_ms?: number
}

export interface DispatchedWebEvent {
  event_id: string
  event_name: WebTrackingEventName
  event_time: string
  source: 'web'
  items: WebTrackingItem[]
  attribution: StoreAttributionSnapshot
  metadata: StoreEventMetadata
  properties: Record<string, string | number | boolean>
  currency?: string
  value_cents?: number
}

export type BuiltinWebTrackingAdapterName =
  | 'first_party_store'
  | 'debug_console'
  | 'zernio_web'
  | 'ga4'
  | 'meta_pixel'
  | 'clarity'
  | 'pinterest'
  | 'google_ads'
  | 'tiktok'
  | 'gtm_restricted'
  | 'posthog'

export type WebTrackingAdapterName =
  | BuiltinWebTrackingAdapterName
  | (string & {})

export interface WebTrackingAdapter {
  readonly name: WebTrackingAdapterName
  isEnabled(): boolean
  track(event: DispatchedWebEvent): void | Promise<void>
}

export interface Ga4AdapterConfig {
  enabled?: boolean
  measurementId?: string
  debugMode?: boolean
  env?: Record<string, string | undefined>
}

export interface ClarityAdapterConfig {
  enabled?: boolean
  projectId?: string
  env?: Record<string, string | undefined>
}

export interface PostHogAdapterConfig {
  enabled?: boolean
  apiKey?: string
  apiHost?: string
}

export interface ZernioWebAdapterConfig {
  enabled?: boolean
  endpoint?: string
  publicKey?: string
  fetchImpl?: typeof fetch
}

// --- Shared Client Runtime Config Store (zero external module dependencies) ---

const RUNTIME_CONFIG_SYMBOL = Symbol.for('d4u.web.tracking.runtimeConfig')

interface RuntimeConfigHolder {
  config: StoreTrackingPublicConfig | null
}

function getRuntimeConfigHolder(): RuntimeConfigHolder {
  const g = globalThis as Record<symbol, RuntimeConfigHolder | undefined>
  if (!g[RUNTIME_CONFIG_SYMBOL]) {
    g[RUNTIME_CONFIG_SYMBOL] = { config: null }
  }
  return g[RUNTIME_CONFIG_SYMBOL]!
}

export function setRuntimeTrackingConfig(
  config: StoreTrackingPublicConfig | null | undefined
): void {
  getRuntimeConfigHolder().config = config ?? null
}

export function getRuntimeTrackingConfig(): StoreTrackingPublicConfig | null {
  return getRuntimeConfigHolder().config
}

export function resetRuntimeTrackingConfigForTests(): void {
  getRuntimeConfigHolder().config = null
}

export function resolveRuntimeChannelState(
  runtimeChannel:
    | ({ enabled: boolean } & Record<string, unknown>)
    | null
    | undefined,
  idField: string,
  envFallback: string | undefined,
  validator: (value: unknown) => boolean
): { enabled: boolean; id: string } {
  if (runtimeChannel) {
    const rawDbId = runtimeChannel[idField]
    const dbId = typeof rawDbId === 'string' ? rawDbId.trim() : ''
    if (runtimeChannel.enabled) {
      return validator(dbId) ? { enabled: true, id: dbId } : { enabled: false, id: '' }
    }
    if (dbId) {
      return { enabled: false, id: '' }
    }
  }
  const envId = typeof envFallback === 'string' ? envFallback.trim() : ''
  return validator(envId) ? { enabled: true, id: envId } : { enabled: false, id: '' }
}
