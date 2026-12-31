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
  type StoreTrackingRuleEventRequest,
  type TrackingItem,
} from '../../../../../packages/contracts/src/tracking.ts'
import {
  TRACKING_AD_KEYS,
  TRACKING_COMPONENT_REGISTRY,
  TRACKING_PARAM_PLACEHOLDERS,
  TRACKING_RESTRICTED_PATHS,
  TRACKING_RULE_TARGETS,
  TRACKING_TRIGGER_TYPES,
  isTrackingPublicPath,
  parsePublishedTrackingRules,
  trackingRuleContext,
  trackingRuleMismatch,
  trackingRuleParams,
  type PublishedTrackingRule,
  type TrackingRule,
  type TrackingRuleQuery,
} from '../../../../../packages/contracts/src/tracking-rules.ts'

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
  type StoreTrackingRuleEventRequest,
  type TrackingItem,
  TRACKING_AD_KEYS,
  TRACKING_COMPONENT_REGISTRY,
  TRACKING_PARAM_PLACEHOLDERS,
  TRACKING_RESTRICTED_PATHS,
  TRACKING_RULE_TARGETS,
  TRACKING_TRIGGER_TYPES,
  isTrackingPublicPath,
  parsePublishedTrackingRules,
  trackingRuleContext,
  trackingRuleMismatch,
  trackingRuleParams,
  type PublishedTrackingRule,
  type TrackingRule,
  type TrackingRuleQuery,
}

export type StoreTrackingEventName = (typeof STORE_TRACKING_EVENTS)[number]
export const GA4_ONLY_EVENTS = [
  'chat_history_auth_click',
  'newsletter_signup', 'view_cart', 'remove_from_cart', 'add_shipping_info',
  'custom_comment', 'get_price_click', 'watch_video_click', 'pdp_tab_switch', 'pdp_gallery_interact',
  'custom_deposit_start', 'payment_method_selected', 'payment_attempt_failed',
] as const
type WebTrackingEventName = StoreTrackingEventName | (typeof GA4_ONLY_EVENTS)[number]

export const PAYMENT_ORDER_SOURCES = [
  'standard',
  'invoice',
  'custom_deposit',
  'custom_card',
  'shipping_fee_bill',
  'flow_milestone',
  'custom_mixed',
] as const
export type PaymentOrderSource = (typeof PAYMENT_ORDER_SOURCES)[number]

export const PAYMENT_TYPES = [
  'card',
  'paypal',
  'apple_pay',
  'klarna',
  'afterpay',
] as const
export type PaymentType = (typeof PAYMENT_TYPES)[number]

export const PAYMENT_AUTH_STATES = ['guest', 'member'] as const
export type PaymentAuthState = (typeof PAYMENT_AUTH_STATES)[number]

export const PAYMENT_ATTEMPT_BUCKETS = ['1', '2', '3_plus'] as const
export type PaymentAttemptBucket = (typeof PAYMENT_ATTEMPT_BUCKETS)[number]

export const PAYMENT_CARD_VIEW_STATES = [
  'first_open',
  'gateway_return',
  'paid_revisit',
  'closed_revisit',
] as const
export type PaymentCardViewState = (typeof PAYMENT_CARD_VIEW_STATES)[number]

export const PAYMENT_FAILURE_STAGES = [
  'client_validation',
  'ocean_limit_blocked',
  'session_init',
  'gateway_declined',
  'gateway_cancelled',
  'returned_unpaid',
  'wallet_closed',
] as const
export type PaymentFailureStage = (typeof PAYMENT_FAILURE_STAGES)[number]

export const PAYMENT_FAILURE_CODES = [
  'invalid_email',
  'invalid_name',
  'invalid_phone',
  'invalid_address',
  'invalid_deposit_brief',
  'terms_unchecked',
  'incomplete_card',
  'invalid_form',
  'ocean_limit_1000',
  'declined',
  'expired',
  'cancelled',
  'returned_unpaid',
  'wallet_closed',
  'network_error',
  'session_error',
] as const
export type PaymentFailureCode = (typeof PAYMENT_FAILURE_CODES)[number]

export const CUSTOM_DEPOSIT_PLACEMENTS = ['hero', 'how_to_start'] as const
export type CustomDepositPlacement = (typeof CUSTOM_DEPOSIT_PLACEMENTS)[number]

const PAYMENT_ORDER_SOURCE_SET = new Set<string>(PAYMENT_ORDER_SOURCES)
const PAYMENT_TYPE_SET = new Set<string>(PAYMENT_TYPES)
const PAYMENT_AUTH_STATE_SET = new Set<string>(PAYMENT_AUTH_STATES)
const PAYMENT_ATTEMPT_BUCKET_SET = new Set<string>(PAYMENT_ATTEMPT_BUCKETS)
const PAYMENT_CARD_VIEW_STATE_SET = new Set<string>(PAYMENT_CARD_VIEW_STATES)
const PAYMENT_FAILURE_STAGE_SET = new Set<string>(PAYMENT_FAILURE_STAGES)
const PAYMENT_FAILURE_CODE_SET = new Set<string>(PAYMENT_FAILURE_CODES)
const CUSTOM_DEPOSIT_PLACEMENT_SET = new Set<string>(CUSTOM_DEPOSIT_PLACEMENTS)

export function sanitizePaymentOrderSource(value: unknown): PaymentOrderSource | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return PAYMENT_ORDER_SOURCE_SET.has(trimmed) ? (trimmed as PaymentOrderSource) : undefined
}

export function sanitizePaymentType(value: unknown): PaymentType | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return PAYMENT_TYPE_SET.has(trimmed) ? (trimmed as PaymentType) : undefined
}

export function sanitizePaymentAuthState(value: unknown): PaymentAuthState | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return PAYMENT_AUTH_STATE_SET.has(trimmed) ? (trimmed as PaymentAuthState) : undefined
}

export function sanitizePaymentAttemptBucket(value: unknown): PaymentAttemptBucket | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return PAYMENT_ATTEMPT_BUCKET_SET.has(trimmed) ? (trimmed as PaymentAttemptBucket) : undefined
}

export function sanitizePaymentCardViewState(value: unknown): PaymentCardViewState | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return PAYMENT_CARD_VIEW_STATE_SET.has(trimmed) ? (trimmed as PaymentCardViewState) : undefined
}

export function sanitizePaymentFailureStage(value: unknown): PaymentFailureStage | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return PAYMENT_FAILURE_STAGE_SET.has(trimmed) ? (trimmed as PaymentFailureStage) : undefined
}

export function sanitizePaymentFailureCode(value: unknown): PaymentFailureCode | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return PAYMENT_FAILURE_CODE_SET.has(trimmed) ? (trimmed as PaymentFailureCode) : undefined
}

export function sanitizeCustomDepositPlacement(value: unknown): CustomDepositPlacement | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return CUSTOM_DEPOSIT_PLACEMENT_SET.has(trimmed) ? (trimmed as CustomDepositPlacement) : undefined
}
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
const ORDER_SUPPORT_PLACEMENTS = [
  'mobile_chat_drawer', 'floating_contact_widget', 'pdp_custom_cta', 'high_custom_story_player',
] as const
export type OrderSupportPlacement = (typeof ORDER_SUPPORT_PLACEMENTS)[number]

const CHAT_HISTORY_CLICKS = [
  ...Object.values(CHAT_HISTORY_AUTH),
  ...ORDER_SUPPORT_PLACEMENTS.flatMap(placement => [
    { placement, action: 'order_support_sign_in', method: 'login_page' },
    { placement, action: 'open_order_support_chat', method: 'in_app_drawer' },
  ] as const),
  { placement: 'order_help_modal', action: 'chat_history_link', method: 'chat_history_page' },
] as const
export type ChatHistoryAuthProperties = (typeof CHAT_HISTORY_CLICKS)[number]

export function resolveChatHistoryClick(props: Record<string, unknown> | undefined) {
  return CHAT_HISTORY_CLICKS.find(({ placement, action, method }) =>
    props?.placement === placement && props.action === action && props.method === method
  ) ?? null
}

export function isChatHistoryAuthProperties(
  props: Record<string, unknown> | undefined
): props is ChatHistoryAuthProperties {
  return resolveChatHistoryClick(props) !== null
}

// Additional chat-only exclusions shared by dispatch and direct GA4 mapping.
export const CHAT_HISTORY_BLOCKED_PATH = /^\/(?:sms-consent|preview\/orders|track)(?:\/|$|[?#])/i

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
  listeners: Set<(config: StoreTrackingPublicConfig | null) => void>
}

function getRuntimeConfigHolder(): RuntimeConfigHolder {
  const g = globalThis as Record<symbol, RuntimeConfigHolder | undefined>
  if (!g[RUNTIME_CONFIG_SYMBOL]) {
    g[RUNTIME_CONFIG_SYMBOL] = { config: null, listeners: new Set() }
  } else if (!g[RUNTIME_CONFIG_SYMBOL]!.listeners) {
    g[RUNTIME_CONFIG_SYMBOL]!.listeners = new Set()
  }
  return g[RUNTIME_CONFIG_SYMBOL]!
}

export function setRuntimeTrackingConfig(
  config: StoreTrackingPublicConfig | null | undefined
): void {
  const holder = getRuntimeConfigHolder()
  holder.config = config ?? null
  for (const listener of holder.listeners) {
    try {
      listener(holder.config)
    } catch {
      // Isolate subscriber errors from runtime config updates.
    }
  }
}

export function subscribeRuntimeTrackingConfig(
  listener: (config: StoreTrackingPublicConfig | null) => void
): () => void {
  const holder = getRuntimeConfigHolder()
  holder.listeners.add(listener)
  return () => {
    holder.listeners.delete(listener)
  }
}

export function getRuntimeTrackingConfig(): StoreTrackingPublicConfig | null {
  return getRuntimeConfigHolder().config
}

export function resetRuntimeTrackingConfigForTests(): void {
  const holder = getRuntimeConfigHolder()
  holder.config = null
  holder.listeners.clear()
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
