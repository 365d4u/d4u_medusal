import type { StaffProductStatus, StaffProductStatusResult } from '@d4u/contracts'
import { adminApi, AdminApiError } from './api-client'
import { stripBasePath, withBasePath } from './base-path'
import type { StaffGrant, StaffPageDefinition, StaffRole } from './admin-types'
import type { AdminLocale } from './i18n'

// ============================================================================
// Tracking & Attribution Contracts (aligned with backend shared/contracts/tracking.ts)
// ============================================================================

export const STORE_TRACKING_EVENTS = [
  'page_view',
  'view_item',
  'search',
  'add_to_wishlist',
  'lead',
  'add_to_cart',
  'begin_checkout',
  'payment_card_viewed',
] as const

export const SERVER_TRACKING_EVENTS = [
  'complete_registration',
  'purchase',
  'custom_payment_received',
  'order_refunded',
] as const

export const TRACKING_EVENTS = [...STORE_TRACKING_EVENTS, ...SERVER_TRACKING_EVENTS] as const
export const TRACKING_ENTITIES = ['cart', 'order', 'custom_order', 'invoice', 'customer', 'session'] as const
export const TRACKING_MODES = ['dry_run', 'test', 'production'] as const
import type {
  AdminTrackingChannel,
  AdminTrackingChannelsResponse,
  TrackingChannelKey,
  TrackingDeliveryEngine,
  TrackingDeliveryMode,
  TrackingPublicChannels,
  TrackingChannelSecretStatus,
  TrackingTestEventResponse,
  TestEventChannelKey,
} from './tracking-channels'

import type {
  CatalogFeedAuditItem,
  CatalogFeedAuditReport,
  CatalogFeedExclusionReason,
  CatalogFeedPlatform,
  CatalogFeedPlatformStatus,
  CatalogFeedRefreshResponse,
  CatalogFeedSampleItem,
  CatalogFeedSampleResponse,
  CatalogFeedStatusResponse,
} from './catalog-feeds'
import { normalizeCatalogFeedQuery } from './catalog-feeds'

export type {
  AdminTrackingChannel,
  AdminTrackingChannelsResponse,
  TrackingChannelKey,
  TrackingDeliveryEngine,
  TrackingDeliveryMode,
  TrackingPublicChannels,
  TrackingChannelSecretStatus,
  TrackingTestEventResponse,
  TestEventChannelKey,
  CatalogFeedAuditItem,
  CatalogFeedAuditReport,
  CatalogFeedExclusionReason,
  CatalogFeedPlatform,
  CatalogFeedPlatformStatus,
  CatalogFeedRefreshResponse,
  CatalogFeedSampleItem,
  CatalogFeedSampleResponse,
  CatalogFeedStatusResponse,
}

export const TRACKING_ADAPTERS = [
  'zernio',
  'zernio_google_ads',
  'zernio_ga4',
  'zernio_pinterest',
  'zernio_tiktok',
  'meta_capi',
  'pinterest_capi',
  'google_ads',
  'ga4_mp',
] as const
export const TRACKING_STATUSES = ['pending', 'sent', 'partial_failed', 'failed', 'skipped_dry_run'] as const
export const TRACKING_DELIVERY_STATUSES = [
  'sent',
  'partial_failed',
  'failed',
  'skipped_dry_run',
  'not_supported_by_platform',
] as const
export const TRACKING_ORDER_TYPES = ['standard', 'custom', 'invoice'] as const
export const TRACKING_PAYMENT_STAGES = [
  'standard_full',
  'custom_deposit',
  'custom_installment',
  'custom_final',
  'invoice_full',
  'refund',
] as const
export const TRACKING_EVENT_SOURCES = ['server', 'web', 'app'] as const
export const TRACKING_TIME_WINDOWS = ['all', '24h', '7d', '30d'] as const

export type StandardTrackingEventName = (typeof TRACKING_EVENTS)[number]
export type TrackingEntityType = (typeof TRACKING_ENTITIES)[number]
export type TrackingMode = (typeof TRACKING_MODES)[number]
export type TrackingAdapterName = (typeof TRACKING_ADAPTERS)[number]
export type TrackingOutboxStatus = (typeof TRACKING_STATUSES)[number]
export type TrackingDeliveryStatus = (typeof TRACKING_DELIVERY_STATUSES)[number]
export type TrackingOrderType = (typeof TRACKING_ORDER_TYPES)[number]
export type TrackingPaymentStage = (typeof TRACKING_PAYMENT_STAGES)[number]
export type TrackingEventSource = (typeof TRACKING_EVENT_SOURCES)[number]
export type TrackingTimeWindow = (typeof TRACKING_TIME_WINDOWS)[number]

export type AttributionTouch = Partial<Record<string, string | null>>

export interface AttributionSnapshot {
  anonymous_id?: string | null
  first_touch?: AttributionTouch | null
  last_touch?: AttributionTouch | null
  crm_contact_id?: string | null
  zernio_visitor_id?: string | null
}

export interface TrackingItem {
  item_id: string
  sku?: string
  quantity: number
  price_cents?: number
}

export interface StandardTrackingEvent {
  event_id: string
  event_name: StandardTrackingEventName
  event_time: string
  source: TrackingEventSource
  order_type: TrackingOrderType | null
  payment_stage: TrackingPaymentStage | null
  currency: string | null
  value_cents: number | null
  items: TrackingItem[]
  attribution: AttributionSnapshot
  metadata: Record<string, string>
}

export interface TrackingOutboxEvent {
  id: string
  event_id: string
  event_name: StandardTrackingEventName
  source: TrackingEventSource
  order_type: TrackingOrderType | null
  payment_stage: TrackingPaymentStage | null
  currency: string | null
  value_cents: number | null
  entity_type: TrackingEntityType
  entity_id: string
  customer_id: string | null
  payload_json: StandardTrackingEvent
  status: TrackingOutboxStatus
  retry_count: number
  max_retries: number
  next_retry_at: string | null
  last_error: string | null
  dispatched_at: string | null
  created_at: string
  updated_at: string
}

export interface TrackingDeliveryLog {
  id: string
  outbox_event_id: string
  event_id: string
  adapter: TrackingAdapterName
  mode: TrackingMode
  status: TrackingDeliveryStatus
  http_status: number | null
  request_summary_json: Record<string, unknown>
  response_summary_json: Record<string, unknown>
  error_message: string | null
  duration_ms: number
  created_at: string
}

export interface TrackingAttributionRecord {
  id: string
  entity_type: TrackingEntityType
  entity_id: string
  source_locked: boolean
  customer_id: string | null
  anonymous_id: string | null
  crm_contact_id: string | null
  zernio_visitor_id: string | null
  first_utm_source: string | null
  first_utm_campaign: string | null
  first_ad_id: string | null
  last_utm_source: string | null
  last_utm_medium: string | null
  last_utm_campaign: string | null
  last_ad_id: string | null
  last_adset_id: string | null
  last_campaign_id: string | null
  fbclid: string | null
  gclid: string | null
  ttclid: string | null
  fbp: string | null
  fbc: string | null
  first_touch_json: AttributionTouch | null
  last_touch_json: AttributionTouch | null
  created_at: string
  updated_at: string
}

export const TRACKING_ADAPTER_CARD_STATUSES = [
  'active',
  'dry_run',
  'test',
  'unconfigured',
  'disabled',
  'delegated',
] as const

export type TrackingAdapterCardStatus = (typeof TRACKING_ADAPTER_CARD_STATUSES)[number]

export type ZernioTrackingAdapterCard = {
  key: 'zernio'
  status: 'active' | 'dry_run' | 'test' | 'disabled'
  mode: TrackingMode
  enabled: boolean
  implemented: true
  covers: ['meta_capi_relay']
  missing_env: string[]
  note: string
}

export type Ga4MpTrackingAdapterCard = {
  key: 'ga4_mp'
  status: 'active' | 'dry_run' | 'test' | 'unconfigured' | 'disabled'
  mode: TrackingMode
  enabled: boolean
  implemented: true
  measurement_id?: string
  supported_events: ['purchase']
  missing_env: string[]
}

export type DirectCapiTrackingAdapterCard = {
  key: 'meta_capi' | 'pinterest_capi'
  status: 'active' | 'dry_run' | 'test' | 'disabled'
  mode: TrackingMode
  enabled: boolean
  implemented: true
  note: string
}

export type MetaCapiTrackingAdapterCard =
  | DirectCapiTrackingAdapterCard
  | {
      key: 'meta_capi'
      status: 'delegated'
      delegated_to: 'zernio'
      implemented: false
      enabled: false
      note: string
    }

export type TrackingAdapterCard =
  | ZernioTrackingAdapterCard
  | Ga4MpTrackingAdapterCard
  | MetaCapiTrackingAdapterCard

export interface AdminTrackingOverviewResponse {
  mode: TrackingMode
  enabled_adapters: TrackingAdapterName[]
  counts: Record<TrackingOutboxStatus, number>
  test_code_configured: boolean
  success_rate_24h: number | null
  warnings: string[]
  adapter_cards?: TrackingAdapterCard[]
  browser_tracking_note?: string
}

export interface AdminTrackingEventsResponse {
  events: TrackingOutboxEvent[]
  count: number
  limit: number
  offset: number
}

export interface AdminTrackingAttributionsResponse {
  attributions: TrackingAttributionRecord[]
  count: number
  limit: number
  offset: number
}

export interface AdminTrackingEventDetailResponse {
  event: TrackingOutboxEvent
  deliveries: TrackingDeliveryLog[]
}

export interface AdminTrackingDispatchResponse {
  processed: number
}

export interface AdminTrackingReplayResponse {
  processed: number
  event_id: string
}

// ============================================================================
// Staff Access & 365D IAM Contracts (aligned with backend api/admin/staff-access)
// ============================================================================

export const CUSTOM_ORDER_ROLES: readonly StaffRole[] = ['staff', 'supervisor', 'finance', 'admin'] as const

export const STAFF_PAGE_IDS = [
  'tracking',
  'email-log',
  'reviews',
  'product-reviews',
  'store-settings',
  'contact-channels-edit',
  'invoices',
  'custom-orders',
  'short-links',
  'promotions',
  'email-manage',
  'store-settings-edit',
  'tracking-manage',
  'orders',
  'products',
  'products-publish',
  'catalog-read',
  'category-preview',
  'category-edit',
  'category-publish',
  'stories-read',
  'stories-edit',
  'stories-publish',
  'landing-edit',
  'landing-preview',
  'pay-cli-read',
  'pay-cli-create',
  'pay-cli-manage',
  'customers',
  'inventory',
] as const

export interface StaffIamIdentityRecord {
  id: string
  issuer: string
  subject: string
  display_name: string | null
  email: string | null
  avatar_url: string | null
  upstream_provider: string | null
  upstream_subject: string | null
  user_id: string | null
  last_login_at: string | null
  grant: StaffGrant | null
}

export interface StaffUserRecord {
  id: string
  email: string | null
  first_name: string | null
  last_name: string | null
  grant: StaffGrant | null
}

export interface LegacyFeishuIdentityRecord {
  identity: string
  user: {
    name?: string
    open_id?: string
    union_id?: string
    user_id?: string
  }
  binding?: {
    user_id?: string
    enabled?: boolean
  } | null
}

export interface StaffAccessListResponse {
  iam_enabled: boolean
  iam_identities: StaffIamIdentityRecord[]
  automatic: boolean
  users: StaffUserRecord[]
  identities: LegacyFeishuIdentityRecord[]
  pages: StaffPageDefinition[]
  self: string
}

export type StaffEditorMode = 'iam_create' | 'iam_bind' | 'user_edit'

export interface StaffAccessSubmitInput {
  iamEnabled: boolean
  selfUserId: string
  mode: StaffEditorMode
  userId: string
  iamBindingId: string
  selectedIamIdentity?: StaffIamIdentityRecord | null
  /** P0 CAS: expected IAM binding's current user_id before mutation (null when pending) */
  expectedBindingUserId?: string | null
  /** P0 CAS: expected target user grant updated_at timestamp before mutation (null when unconfigured) */
  expectedGrantUpdatedAt?: string | null
  enabled: boolean
  superAdmin: boolean
  pages: string[]
  customOrderRole: string
  createInvoices: boolean
  managePaymentLimit: boolean
  validPageIds?: readonly string[]
  locale?: AdminLocale
}

export interface SelfLockoutCheckResult {
  blocked: boolean
  reason: string | null
  isSelfAccount: boolean
  isSelfIamIdentity: boolean
}

export interface RecordIntegrityResult {
  valid: boolean
  reason?: string
}

// ============================================================================
// Store Settings & Email Log Contracts
// ============================================================================

export const KNOWN_PAYMENT_METHOD_IDS = [
  'pp_paypal_paypal',
  'pp_oceanpayment_oceanpayment',
  'pp_oceanpayment-applepay_oceanpayment',
  'pp_oceanpayment-klarna_oceanpayment',
  'pp_oceanpayment-afterpay_oceanpayment',
] as const

export type KnownPaymentMethodId = (typeof KNOWN_PAYMENT_METHOD_IDS)[number]

export interface StorePaymentMethodDisplayMeta {
  nameZh: string
  nameEn: string
  scopeZh: string
  scopeEn: string
  defaultLabel: string
}

export const PAYMENT_METHOD_DISPLAY_META: Record<
  KnownPaymentMethodId,
  StorePaymentMethodDisplayMeta
> = {
  pp_paypal_paypal: {
    nameZh: 'PayPal',
    nameEn: 'PayPal',
    scopeZh: '全球可用 · 常用支付',
    scopeEn: 'Global · Standard',
    defaultLabel: 'PayPal',
  },
  pp_oceanpayment_oceanpayment: {
    nameZh: '信用卡或借记卡',
    nameEn: 'Credit or Debit Card',
    scopeZh: '全球可用 · Visa / Mastercard / Amex 等',
    scopeEn: 'Global · Visa / Mastercard / Amex',
    defaultLabel: 'Debit or Credit Card Payment',
  },
  'pp_oceanpayment-applepay_oceanpayment': {
    nameZh: 'Apple Pay',
    nameEn: 'Apple Pay',
    scopeZh: '快捷支付 · 支持 Apple 设备',
    scopeEn: 'Express · Compatible Apple devices',
    defaultLabel: 'Apple Pay',
  },
  'pp_oceanpayment-klarna_oceanpayment': {
    nameZh: 'Klarna 分期',
    nameEn: 'Klarna Installments',
    scopeZh: '仅限美国地区 & USD 订单',
    scopeEn: 'US & USD orders only',
    defaultLabel: 'Pay with Klarna',
  },
  'pp_oceanpayment-afterpay_oceanpayment': {
    nameZh: 'Afterpay 分期',
    nameEn: 'Afterpay Installments',
    scopeZh: '仅限美国地区 & USD 订单',
    scopeEn: 'US & USD orders only',
    defaultLabel: 'Afterpay',
  },
}

export type StorePaymentMethodAvailabilityStatus =
  | 'ready'
  | 'gateway_disabled'
  | 'credentials_incomplete'
  | 'public_key_missing'
  | 'ocean_disabled'
  | 'env_disabled'
  | 'terminal_missing'

export interface StorePaymentMethodAvailability {
  gateway_ready: boolean
  status: StorePaymentMethodAvailabilityStatus
  reason_zh: string
  reason_en: string
}

export type StorePaymentMethodAvailabilityMap = Partial<
  Record<string, StorePaymentMethodAvailability>
>

export interface StorePaymentMethod {
  id: string
  label: string
  enabled: boolean
}

export interface StorePaymentSettings {
  revision: number
  methods: StorePaymentMethod[]
  ocean?: {
    enabled: boolean
    threshold: number
    currency: string
  }
}

export interface StorePaymentSettingsResponse {
  settings: StorePaymentSettings
  environment?: string
  availability?: StorePaymentMethodAvailabilityMap
}

export interface RedactedPaymentConnections {
  revision: number
  paypal: {
    enabled: boolean
    environment: 'sandbox' | 'production'
    app_name: string
    client_id: string
    client_secret?: string
    client_secret_configured?: boolean
    webhook_id: string
  }
  ocean: {
    enabled: boolean
    environment: 'sandbox' | 'production'
    account: string
    terminal: string
    secure_code?: string
    secure_code_configured?: boolean
    public_key: string
  }
  applepay: {
    enabled: boolean
    terminal: string
    secure_code?: string
    secure_code_configured?: boolean
  }
}

export interface PaymentConnectionsResponse {
  connections: RedactedPaymentConnections
  can_edit: boolean
  webhooks: {
    paypal: string
    ocean: string
  }
  storefront_url: string
}

export interface WebsiteContentRecord {
  key: string
  value: Record<string, unknown>
  version: string
  revision?: string
  server_now?: string
}

export interface TopAdItem {
  text: string
  link_url: string
  /** Original unknown CMS keys (e.g. id, color, badge) preserved across edits & reordering */
  rawExtra?: Record<string, unknown>
}

export interface ReviewModerationSettings {
  revision: number
  require_approval: boolean
  blocked_words: string[]
}

export const EMAIL_LOG_STATES = [
  'pending',
  'sending',
  'sent',
  'uncertain',
  'delivered',
  'suppressed',
  'quarantined',
  'retry',
  'failed',
  'canceled',
  'skipped',
] as const

export type EmailLogState = (typeof EMAIL_LOG_STATES)[number]

interface SmtpError {
  code: string
  command?: string | null
  timeout?: string | null
  response_code?: number | null
  body_read?: boolean | null
  at?: string
  elapsed_ms?: number
  attempt?: number
}

export interface EmailLogEntry {
  id: string
  key?: string
  created_at: string
  updated_at?: string
  type: string
  recipient: string
  order_number?: string | number | null
  order_id?: string | null
  channel?: string | null
  state: EmailLogState | string
  attempts?: number | string | null
  sent_at?: string | null
  last_error?: string | null
  message_id?: string | null
  smtp_error?: SmtpError | null
  recovery_id?: string | null
  recovery_state?: string | null
  recovery_error?: SmtpError | null
  delivered_at?: string | null
  mail?: {
    subject?: string
    html?: string
    text?: string
  } | null
}

export interface EmailLogListResponse {
  emails: EmailLogEntry[]
  count: number
  limit: number
  offset: number
}

export interface EmailTemplateRecord {
  id: string
  name: string
  enabled: boolean
  subject: string
  html: string
  trigger: string
  recipient: string
}

export interface EmailTemplatesResponse {
  revision: number
  templates: EmailTemplateRecord[]
}

/** Matches backend POST /admin/email-management return shape (id/enabled/subject/html) */
export interface SavedEmailTemplateSummary {
  id: string
  enabled: boolean
  subject: string
  html: string
}

export interface SaveEmailTemplatesResponse {
  revision: number
  templates: SavedEmailTemplateSummary[]
}

// ============================================================================
// Unified Phase 3 401 Session Expiry Hook (P2-3)
// ============================================================================

type Phase3UnauthorizedHandler = () => void
let phase3UnauthorizedHandler: Phase3UnauthorizedHandler | null = null

export function registerPhase3UnauthorizedHandler(handler: Phase3UnauthorizedHandler | null) {
  phase3UnauthorizedHandler = handler
}

// ============================================================================
// Runtime Integrity Validators (P0-2, P0-3, P1-3)
// ============================================================================

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const ZERNIO_CARD_STATUSES = ['active', 'dry_run', 'test', 'disabled'] as const
const GA4_MP_CARD_STATUSES = ['active', 'dry_run', 'test', 'unconfigured', 'disabled'] as const
const PUBLIC_GA4_MEASUREMENT_ID_RE = /^G-[A-Z0-9]{4,20}$/

function parsePublicGa4MeasurementId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return PUBLIC_GA4_MEASUREMENT_ID_RE.test(trimmed) ? trimmed : undefined
}

function parseMissingEnvList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    return null
  }
  return value.map(item => item.trim()).filter(Boolean)
}

function parseTrackingAdapterCard(rawCard: unknown): TrackingAdapterCard | 'unknown' {
  if (!isPlainObject(rawCard) || typeof rawCard.key !== 'string') {
    throw new AdminApiError(
      502,
      'Tracking overview invalid adapter_cards entry',
      'INVALID_TRACKING_OVERVIEW'
    )
  }

  if (rawCard.key === 'zernio') {
    const status = rawCard.status
    const mode = rawCard.mode
    const missingEnv = parseMissingEnvList(rawCard.missing_env)
    if (
      typeof status !== 'string' ||
      !(ZERNIO_CARD_STATUSES as readonly string[]).includes(status) ||
      typeof mode !== 'string' ||
      !(TRACKING_MODES as readonly string[]).includes(mode) ||
      typeof rawCard.enabled !== 'boolean' ||
      rawCard.implemented !== true ||
      !Array.isArray(rawCard.covers) ||
      rawCard.covers.some(c => typeof c !== 'string') ||
      !rawCard.covers.includes('meta_capi_relay') ||
      missingEnv === null ||
      typeof rawCard.note !== 'string'
    ) {
      throw new AdminApiError(
        502,
        'Tracking overview invalid zernio adapter card',
        'INVALID_TRACKING_OVERVIEW'
      )
    }
    return {
      key: 'zernio',
      status: status as ZernioTrackingAdapterCard['status'],
      mode: mode as TrackingMode,
      enabled: rawCard.enabled,
      implemented: true,
      covers: ['meta_capi_relay'],
      missing_env: missingEnv,
      note: rawCard.note,
    }
  }

  if (rawCard.key === 'ga4_mp') {
    const status = rawCard.status
    const mode = rawCard.mode
    const missingEnv = parseMissingEnvList(rawCard.missing_env)
    if (
      typeof status !== 'string' ||
      !(GA4_MP_CARD_STATUSES as readonly string[]).includes(status) ||
      typeof mode !== 'string' ||
      !(TRACKING_MODES as readonly string[]).includes(mode) ||
      typeof rawCard.enabled !== 'boolean' ||
      rawCard.implemented !== true ||
      !Array.isArray(rawCard.supported_events) ||
      rawCard.supported_events.some(ev => typeof ev !== 'string') ||
      !rawCard.supported_events.includes('purchase') ||
      missingEnv === null ||
      (rawCard.measurement_id !== undefined && typeof rawCard.measurement_id !== 'string')
    ) {
      throw new AdminApiError(
        502,
        'Tracking overview invalid ga4_mp adapter card',
        'INVALID_TRACKING_OVERVIEW'
      )
    }
    const validMeasurementId = parsePublicGa4MeasurementId(rawCard.measurement_id)
    return {
      key: 'ga4_mp',
      status: status as Ga4MpTrackingAdapterCard['status'],
      mode: mode as TrackingMode,
      enabled: rawCard.enabled,
      implemented: true,
      supported_events: ['purchase'],
      missing_env: missingEnv,
      ...(validMeasurementId ? { measurement_id: validMeasurementId } : {}),
    }
  }

  if (rawCard.key === 'meta_capi' || rawCard.key === 'pinterest_capi') {
    if (rawCard.key === 'meta_capi' && rawCard.status === 'delegated') {
      if (
        rawCard.delegated_to !== 'zernio' ||
        rawCard.implemented !== false ||
        rawCard.enabled !== false ||
        typeof rawCard.note !== 'string'
      ) {
        throw new AdminApiError(
          502,
          'Tracking overview invalid meta_capi adapter card',
          'INVALID_TRACKING_OVERVIEW'
        )
      }
      return {
        key: 'meta_capi',
        status: 'delegated',
        delegated_to: 'zernio',
        implemented: false,
        enabled: false,
        note: rawCard.note,
      }
    }
    const status = rawCard.status
    const mode = rawCard.mode
    if (
      typeof status !== 'string' ||
      !(ZERNIO_CARD_STATUSES as readonly string[]).includes(status) ||
      typeof mode !== 'string' ||
      !(TRACKING_MODES as readonly string[]).includes(mode) ||
      typeof rawCard.enabled !== 'boolean' ||
      rawCard.implemented !== true ||
      typeof rawCard.note !== 'string'
    ) {
      throw new AdminApiError(
        502,
        `Tracking overview invalid ${rawCard.key} adapter card`,
        'INVALID_TRACKING_OVERVIEW'
      )
    }
    return {
      key: rawCard.key,
      status: status as DirectCapiTrackingAdapterCard['status'],
      mode: mode as TrackingMode,
      enabled: rawCard.enabled,
      implemented: true,
      note: rawCard.note,
    }
  }

  return 'unknown'
}

/**
 * Strictly validates `GET /admin/tracking/overview` response so missing/unknown `mode`
 * or malformed counts fail closed instead of silently dispatching in production (P1-3).
 * Preserves `adapter_cards` and `browser_tracking_note` when present, while tolerating
 * their omission during staggered rollouts against older backends.
 */
export function parseTrackingOverviewStrict(raw: unknown): AdminTrackingOverviewResponse {
  if (!isPlainObject(raw)) {
    throw new AdminApiError(502, 'Invalid tracking overview payload', 'INVALID_TRACKING_OVERVIEW')
  }
  const mode = raw.mode
  if (typeof mode !== 'string' || !(TRACKING_MODES as readonly string[]).includes(mode)) {
    throw new AdminApiError(
      502,
      'Tracking overview missing valid mode',
      'INVALID_TRACKING_OVERVIEW'
    )
  }
  if (!Array.isArray(raw.enabled_adapters) || raw.enabled_adapters.some(a => typeof a !== 'string')) {
    throw new AdminApiError(
      502,
      'Tracking overview invalid enabled_adapters',
      'INVALID_TRACKING_OVERVIEW'
    )
  }
  if (typeof raw.test_code_configured !== 'boolean') {
    throw new AdminApiError(
      502,
      'Tracking overview missing test_code_configured',
      'INVALID_TRACKING_OVERVIEW'
    )
  }
  if (
    raw.success_rate_24h !== null &&
    (typeof raw.success_rate_24h !== 'number' || !Number.isFinite(raw.success_rate_24h))
  ) {
    throw new AdminApiError(
      502,
      'Tracking overview invalid success_rate_24h',
      'INVALID_TRACKING_OVERVIEW'
    )
  }
  if (!isPlainObject(raw.counts)) {
    throw new AdminApiError(502, 'Tracking overview missing counts', 'INVALID_TRACKING_OVERVIEW')
  }
  const counts = {} as Record<TrackingOutboxStatus, number>
  for (const st of TRACKING_STATUSES) {
    const val = raw.counts[st]
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
      throw new AdminApiError(
        502,
        `Tracking overview missing count for ${st}`,
        'INVALID_TRACKING_OVERVIEW'
      )
    }
    counts[st] = val
  }
  if (!Array.isArray(raw.warnings) || raw.warnings.some(w => typeof w !== 'string')) {
    throw new AdminApiError(502, 'Tracking overview invalid warnings', 'INVALID_TRACKING_OVERVIEW')
  }

  let adapterCards: TrackingAdapterCard[] | undefined
  if (raw.adapter_cards !== undefined) {
    if (!Array.isArray(raw.adapter_cards)) {
      throw new AdminApiError(
        502,
        'Tracking overview invalid adapter_cards',
        'INVALID_TRACKING_OVERVIEW'
      )
    }
    const seenKeys = new Set<string>()
    adapterCards = []
    for (const item of raw.adapter_cards) {
      const parsedCard = parseTrackingAdapterCard(item)
      if (parsedCard === 'unknown') continue
      // Both dispatch and replay rely on the aggregate mode for confirmation.
      // A live adapter must never be hidden behind a preview/test preflight.
      if (
        mode !== 'production' &&
        (parsedCard.status === 'active' || (parsedCard.enabled && parsedCard.mode === 'production'))
      ) {
        throw new AdminApiError(
          502,
          'Tracking overview mode conflicts with production adapter',
          'INVALID_TRACKING_OVERVIEW'
        )
      }
      if (seenKeys.has(parsedCard.key)) {
        throw new AdminApiError(
          502,
          `Tracking overview duplicate adapter card ${parsedCard.key}`,
          'INVALID_TRACKING_OVERVIEW'
        )
      }
      seenKeys.add(parsedCard.key)
      adapterCards.push(parsedCard)
    }
  }

  let browserTrackingNote: string | undefined
  if (raw.browser_tracking_note !== undefined) {
    if (typeof raw.browser_tracking_note !== 'string') {
      throw new AdminApiError(
        502,
        'Tracking overview invalid browser_tracking_note',
        'INVALID_TRACKING_OVERVIEW'
      )
    }
    const trimmedNote = raw.browser_tracking_note.trim()
    if (trimmedNote) {
      browserTrackingNote = trimmedNote
    }
  }

  return {
    mode: mode as TrackingMode,
    enabled_adapters: raw.enabled_adapters as TrackingAdapterName[],
    counts,
    test_code_configured: raw.test_code_configured,
    success_rate_24h: raw.success_rate_24h,
    warnings: raw.warnings as string[],
    ...(adapterCards !== undefined ? { adapter_cards: adapterCards } : {}),
    ...(browserTrackingNote !== undefined ? { browser_tracking_note: browserTrackingNote } : {}),
  }
}

/**
 * Validates that a StaffUser or StaffIamIdentity object explicitly carries a `grant` property
 * (`grant: null` is valid for unconfigured accounts; missing `'grant' in rec` or malformed
 * boolean/array fields are rejected as corrupted so we NEVER overwrite real grants) (P0-2).
 * Per backend contract, `custom_order_role` is optional and defaults to `'staff'`.
 */
export function validateStaffGrantContainer(record: unknown): RecordIntegrityResult {
  if (!isPlainObject(record)) {
    return { valid: false, reason: 'Record is not an object.' }
  }
  if (!Object.prototype.hasOwnProperty.call(record, 'grant')) {
    return { valid: false, reason: 'Missing grant property on staff record.' }
  }
  const grant = record.grant
  if (grant === null) {
    return { valid: true }
  }
  if (!isPlainObject(grant)) {
    return { valid: false, reason: 'Malformed grant value (expected null or object).' }
  }
  if (
    typeof grant.enabled !== 'boolean' ||
    typeof grant.super_admin !== 'boolean' ||
    !Array.isArray(grant.pages) ||
    grant.pages.some(p => typeof p !== 'string') ||
    typeof grant.create_invoices !== 'boolean' ||
    typeof grant.manage_payment_limit !== 'boolean'
  ) {
    return { valid: false, reason: 'Incomplete or corrupted grant permission fields.' }
  }
  if (
    grant.custom_order_role !== undefined &&
    (typeof grant.custom_order_role !== 'string' ||
      !(CUSTOM_ORDER_ROLES as readonly string[]).includes(grant.custom_order_role))
  ) {
    return { valid: false, reason: 'Invalid custom_order_role value in grant.' }
  }
  return { valid: true }
}

export function validateStaffUserIntegrity(user: unknown): RecordIntegrityResult {
  if (!isPlainObject(user) || typeof user.id !== 'string' || !user.id.trim()) {
    return { valid: false, reason: 'Invalid staff user ID.' }
  }
  return validateStaffGrantContainer(user)
}

export function validateStaffIamIntegrity(identity: unknown): RecordIntegrityResult {
  if (
    !isPlainObject(identity) ||
    typeof identity.id !== 'string' ||
    !identity.id.trim() ||
    typeof identity.subject !== 'string' ||
    !identity.subject.trim()
  ) {
    return { valid: false, reason: 'Invalid IAM identity identifiers.' }
  }
  if (identity.user_id !== null && typeof identity.user_id !== 'string') {
    return { valid: false, reason: 'Invalid IAM identity user_id field.' }
  }
  return validateStaffGrantContainer(identity)
}

/**
 * Validates a single website content record from `GET /admin/store-management/website` (P0-3).
 * Empty `{}` is a valid initial document, whereas missing `value`, `null`/`undefined`/non-object `value`,
 * missing/empty `version`, or non-array `top_ads` must fail closed and block saving.
 */
export function validateWebsiteRecord(raw: unknown): {
  valid: boolean
  record?: WebsiteContentRecord
  reason?: string
} {
  if (!isPlainObject(raw)) {
    return { valid: false, reason: 'Website section payload is not an object.' }
  }
  if (typeof raw.key !== 'string' || !raw.key.trim()) {
    return { valid: false, reason: 'Website section key is missing.' }
  }
  if (typeof raw.version !== 'string' || !raw.version.trim()) {
    return { valid: false, reason: 'Website section revision hash (version) is missing.' }
  }
  if (!Object.prototype.hasOwnProperty.call(raw, 'value') || !isPlainObject(raw.value)) {
    return { valid: false, reason: 'Website section value is missing or malformed.' }
  }
  const value = raw.value
  if (raw.key === 'homepage_settings') {
    if (value.data !== undefined && !isPlainObject(value.data)) {
      return { valid: false, reason: 'homepage_settings.data is malformed.' }
    }
    const container = isPlainObject(value.data) ? value.data : value
    if (container.top_ads !== undefined && !Array.isArray(container.top_ads)) {
      return { valid: false, reason: 'homepage_settings top_ads must be an array.' }
    }
    if (Array.isArray(container.top_ads)) {
      for (const item of container.top_ads) {
        if (!isPlainObject(item)) {
          return { valid: false, reason: 'homepage_settings top_ads contains a non-object entry.' }
        }
      }
    }
    if (container.sms_rotation !== undefined && !isPlainObject(container.sms_rotation)) {
      return { valid: false, reason: 'homepage_settings sms_rotation must be an object.' }
    }
  }
  const revision =
    typeof raw.revision === 'string' && raw.revision.trim() ? raw.revision.trim() : raw.version
  const serverNow =
    typeof raw.server_now === 'string' && Number.isFinite(Date.parse(raw.server_now))
      ? raw.server_now
      : undefined
  return {
    valid: true,
    record: {
      key: raw.key,
      value,
      version: raw.version,
      revision,
      ...(serverNow ? { server_now: serverNow } : {}),
    },
  }
}

// ============================================================================
// HTTP Request Helper
// ============================================================================

const PHASE3_ERROR_CODES: Record<string, { zh: string; en: string }> = {
  AUTH_REQUIRED: { zh: '登录会话已过期，请重新登录', en: 'Session expired, please sign in again.' },
  UNAUTHORIZED: { zh: '登录会话已过期，请重新登录', en: 'Session expired, please sign in again.' },
  FORBIDDEN: { zh: '当前账号无权访问该资源或执行此操作', en: 'You do not have permission for this resource or action.' },
  EVENT_NOT_FOUND: { zh: '未找到对应的追踪事件记录', en: 'Tracking event not found.' },
  EVENT_NOT_REPLAYABLE: { zh: '当前事件状态不允许补发（仅失败/部分失败/演练跳过可补发）', en: 'Event status is not replayable.' },
  INVALID_TRACKING_INPUT: { zh: '筛选参数格式无效，请检查后重试', en: 'Invalid tracking filter input.' },
  INVALID_FEED_INPUT: { zh: '商品目录查询参数无效，请刷新页面后重试', en: 'Invalid catalog feed query parameters.' },
  CATALOG_FEED_UNAVAILABLE: { zh: '商品目录服务暂不可用，请稍后重试', en: 'Catalog feed service is temporarily unavailable.' },
  UNKNOWN_FEED: { zh: '未找到对应的平台商品目录', en: 'Unknown catalog feed platform.' },
  INVALID_TRACKING_OVERVIEW: {
    zh: '追踪概览响应不完整或缺少运行模式，已阻止写入操作以防误发。',
    en: 'Tracking overview response is incomplete or missing mode; write blocked fail-closed.',
  },
  TRACKING_VERSION_CONFLICT: {
    zh: '渠道配置已被其他成员更新，请先加载最新版本后再保存。',
    en: 'Channel configuration was updated by another team member. Reload the latest version before saving.',
  },
  HTTPS_REQUIRED: {
    zh: '为保障密钥安全，保存或清空服务端密钥仅支持在 HTTPS 加密连接下执行。',
    en: 'Saving or clearing server credentials requires an HTTPS connection.',
  },
  AI_SECRET_WRITE_FORBIDDEN: {
    zh: '当前操作模式不允许写入或修改服务端密钥，请由管理员手动操作。',
    en: 'Server credentials cannot be modified in assisted mode.',
  },
  AI_PRODUCTION_MODE_FORBIDDEN: {
    zh: '当前操作模式不允许切换到正式回传模式，请由管理员手动确认。',
    en: 'Switching to production delivery mode requires direct staff confirmation.',
  },
  STAFF_OPEN_ID_REQUIRED: {
    zh: '当前账号缺少员工身份标识，请使用企业账号重新登录后再修改渠道配置。',
    en: 'Staff identity is required. Please sign in again with your staff account.',
  },
  UPSTREAM_UNAVAILABLE: { zh: '后端服务暂不可达（503），请稍后重试', en: 'Backend service temporarily unavailable (503).' },
  CONFIG_CHANGED: {
    zh: '配置已被他人更新，请先刷新最新数据。',
    en: 'Configuration has been updated by someone else. Please refresh to load the latest data.',
  },
  CONTACT_CHANNELS_MOVED: {
    zh: '在线聊天与 SMS 号码配置已迁移至「联系渠道」，请刷新官网配置后再保存其他站点项。',
    en: 'Live chat and SMS settings moved to Contact Channels. Reload website settings before saving unrelated site fields.',
  },
  INTERNAL_PRODUCT: {
    zh: '内部草稿商品不可上架或调整公开状态',
    en: 'Internal draft products cannot be published.',
  },
  PRODUCT_STATUS_CONFLICT: {
    zh: '当前商品状态不支持直接上下架，仅草稿与已上架商品可切换',
    en: 'Only draft and published products can be switched here.',
  },
  PRODUCT_NOT_FOUND: {
    zh: '未找到该商品，请刷新列表后重试',
    en: 'Product not found. Refresh the list and try again.',
  },
  INVALID_PRODUCT_STATUS_REQUEST: {
    zh: '商品状态切换请求无效，请刷新页面后重试',
    en: 'Invalid product status change request. Refresh and try again.',
  },
}

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    sp.set(k, String(v))
  }
  const str = sp.toString()
  return str ? `?${str}` : ''
}

export function formatPhase3Error(err: unknown, locale: AdminLocale = 'zh-CN'): string {
  const isEn = locale === 'en'
  if (err instanceof AdminApiError) {
    if (err.code && PHASE3_ERROR_CODES[err.code]) {
      return isEn ? PHASE3_ERROR_CODES[err.code].en : PHASE3_ERROR_CODES[err.code].zh
    }
    if (err.status === 503) {
      return isEn
        ? 'Service temporarily unavailable (503). Please retry shortly.'
        : '后端服务暂不可用（503），请稍后重试。'
    }
    if (err.status === 403) {
      return isEn
        ? 'Insufficient permissions (403) for this operation.'
        : '当前账号权限不足（403），无法执行该操作。'
    }
    if (err.status === 401) {
      return isEn
        ? 'Session expired (401). Please sign in again.'
        : '登录会话已失效（401），请重新登录。'
    }
    if (err.message) return err.message
    return isEn ? `Request failed (${err.status})` : `请求失败（${err.status}）`
  }
  if (err instanceof Error && err.message) {
    return err.message
  }
  return isEn ? 'Network request failed.' : '网络请求失败，请检查服务连接。'
}

export function formatLocaleNumber(value: number, locale: AdminLocale = 'zh-CN'): string {
  if (!Number.isFinite(value)) return '—'
  try {
    return new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'zh-CN').format(value)
  } catch {
    return String(value)
  }
}

async function phase3Request<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
    body?: unknown
    signal?: AbortSignal
  } = {}
): Promise<T> {
  const { method = 'GET', body, signal } = options
  const requestUrl = withBasePath(url)
  const res = await fetch(requestUrl, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = { message: text }
    }
  }
  if (!res.ok) {
    const code = typeof parsed.code === 'string' ? parsed.code : undefined
    const rawMessage =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim()
        : code && PHASE3_ERROR_CODES[code]
          ? `${PHASE3_ERROR_CODES[code].zh} / ${PHASE3_ERROR_CODES[code].en}`
          : `Request failed (${res.status})`
    if (res.status === 401 && stripBasePath(url).startsWith('/api/admin/')) {
      phase3UnauthorizedHandler?.()
    }
    throw new AdminApiError(res.status, rawMessage, code)
  }
  return parsed as T
}

export interface DailySyncStatus {
  enabled: boolean
  running: boolean
  report: {
    started: string
    finished?: string
    error?: string
    scanned: number
    added: number
    updated: number
    removed: number
    pending: number
    failed: number
    failures: Array<{ id: string; code: string; reason: string }>
  } | null
}

export type ProductPublishStatus = StaffProductStatus
export type ProductPublishStatusResult = StaffProductStatusResult

export function getProductPublishToggleTarget(
  status: string | null | undefined
): ProductPublishStatus | null {
  if (status === 'draft') return 'published'
  if (status === 'published') return 'draft'
  return null
}

export function updateProductPublishStatus(
  productId: string,
  status: ProductPublishStatus,
  options?: { signal?: AbortSignal; fetchImpl?: typeof fetch }
): Promise<ProductPublishStatusResult> {
  return adminApi.updateProductPublishStatus(productId, status, options)
}

export function formatProductPublishStatusError(
  err: unknown,
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  if (err instanceof AdminApiError) {
    if (err.code === 'INTERNAL_PRODUCT') {
      return isEn
        ? 'Internal draft products cannot be published.'
        : '内部草稿商品不可上架或调整公开状态。'
    }
    if (err.code === 'PRODUCT_STATUS_CONFLICT' || err.status === 409) {
      return isEn
        ? 'Only draft and published products can be switched here.'
        : '当前商品状态不支持直接上下架，仅草稿与已上架商品可切换。'
    }
    if (err.code === 'PRODUCT_NOT_FOUND' || err.status === 404) {
      return isEn
        ? 'Product not found. Refresh the list and try again.'
        : '未找到该商品，请刷新列表后重试。'
    }
    if (err.code === 'INVALID_PRODUCT_STATUS_REQUEST' || err.status === 400) {
      return isEn
        ? 'Invalid status change request. Refresh and try again.'
        : '状态切换请求无效，请刷新页面后重试。'
    }
    if (err.status === 403) {
      return isEn
        ? 'You do not have permission to publish or unpublish products.'
        : '当前账号暂无商品上架或下架权限。'
    }
    if (err.status === 401) {
      return isEn ? 'Session expired. Please sign in again.' : '登录状态已失效，请重新登录。'
    }
  }
  return isEn
    ? 'Could not update product status. Please try again.'
    : '商品状态更新失败，请稍后重试。'
}

export const phase3Api = {
  updateProductPublishStatus,
  dailySyncStatus(signal?: AbortSignal) {
    return phase3Request<DailySyncStatus>('/api/admin/store-management/daily-sync', { signal })
  },
  startDailySync(mode: 'manual' | 'retry') {
    return phase3Request('/api/admin/store-management/daily-sync', { method: 'POST', body: { mode } })
  },
  // ---- Tracking & Attribution ----
  async getTrackingOverview(signal?: AbortSignal): Promise<AdminTrackingOverviewResponse> {
    const raw = await phase3Request<unknown>('/api/admin/tracking/overview', { signal })
    return parseTrackingOverviewStrict(raw)
  },
  listTrackingEvents(
    params: {
      status?: TrackingOutboxStatus
      event_name?: StandardTrackingEventName
      order_type?: TrackingOrderType
      q?: string
      limit?: number
      offset?: number
    } = {},
    signal?: AbortSignal
  ): Promise<AdminTrackingEventsResponse> {
    // Strictly pass only backend-allowlisted keys: limit, offset, event_name, status, order_type, q
    return phase3Request<AdminTrackingEventsResponse>(
      `/api/admin/tracking/events${buildQuery({
        status: params.status,
        event_name: params.event_name,
        order_type: params.order_type,
        q: params.q?.trim() || undefined,
        limit: params.limit ?? 25,
        offset: params.offset ?? 0,
      })}`,
      { signal }
    )
  },
  getTrackingEventDetail(id: string, signal?: AbortSignal): Promise<AdminTrackingEventDetailResponse> {
    return phase3Request<AdminTrackingEventDetailResponse>(
      `/api/admin/tracking/events/${encodeURIComponent(id)}`,
      { signal }
    )
  },
  listTrackingAttributions(
    params: {
      entity_type?: TrackingEntityType
      entity_id?: string
      ad_id?: string
      utm_source?: string
      limit?: number
      offset?: number
    } = {},
    signal?: AbortSignal
  ): Promise<AdminTrackingAttributionsResponse> {
    // Strictly pass only backend-allowlisted keys: limit, offset, entity_type, entity_id, ad_id, utm_source
    return phase3Request<AdminTrackingAttributionsResponse>(
      `/api/admin/tracking/attributions${buildQuery({
        entity_type: params.entity_type,
        entity_id: params.entity_id?.trim() || undefined,
        ad_id: params.ad_id?.trim() || undefined,
        utm_source: params.utm_source?.trim() || undefined,
        limit: params.limit ?? 25,
        offset: params.offset ?? 0,
      })}`,
      { signal }
    )
  },
  dispatchTrackingEvents(limit = 25): Promise<AdminTrackingDispatchResponse> {
    return phase3Request<AdminTrackingDispatchResponse>('/api/admin/tracking/dispatch', {
      method: 'POST',
      body: { limit },
    })
  },
  replayTrackingEvent(id: string): Promise<AdminTrackingReplayResponse> {
    return phase3Request<AdminTrackingReplayResponse>(
      `/api/admin/tracking/events/${encodeURIComponent(id)}/replay`,
      { method: 'POST', body: {} }
    )
  },
  getTrackingChannels(signal?: AbortSignal): Promise<AdminTrackingChannelsResponse> {
    return phase3Request<AdminTrackingChannelsResponse>('/api/admin/tracking/channels', { signal })
  },
  updateTrackingChannel<K extends TrackingChannelKey>(
    channel: K,
    body: {
      public_config: TrackingPublicChannels[K]
      mode?: TrackingDeliveryMode
      delivery_engine?: TrackingDeliveryEngine
      test_event_code?: string | null
      expected_version?: number
    }
  ): Promise<{
    channel: K
    version: number
    public_config: TrackingPublicChannels[K]
    mode: TrackingDeliveryMode
    delivery_engine: TrackingDeliveryEngine
    test_event_code: string | null
    production_gates: AdminTrackingChannel['production_gates']
  }> {
    return phase3Request(`/api/admin/tracking/channels/${encodeURIComponent(channel)}`, {
      method: 'PUT',
      body,
    })
  },
  updateTrackingChannelSecret(
    channel: TrackingChannelKey,
    body: Record<string, string> | { clear: true }
  ): Promise<TrackingChannelSecretStatus> {
    return phase3Request<TrackingChannelSecretStatus>(
      `/api/admin/tracking/channels/${encodeURIComponent(channel)}/secret`,
      { method: 'PUT', body }
    )
  },
  sendTrackingTestEvent(
    channel: TestEventChannelKey,
    event: 'purchase' | 'lead' = 'purchase'
  ): Promise<TrackingTestEventResponse> {
    return phase3Request<TrackingTestEventResponse>(
      `/api/admin/tracking/channels/${encodeURIComponent(channel)}/test-event`,
      { method: 'POST', body: { event } }
    )
  },
  // ---- Catalog Feeds ----
  getCatalogFeedStatus(signal?: AbortSignal): Promise<CatalogFeedStatusResponse> {
    return phase3Request<CatalogFeedStatusResponse>('/api/admin/tracking/feeds/status', { signal })
  },
  getCatalogFeedAudit(
    params: {
      platform?: CatalogFeedPlatform
      include_custom?: boolean
      limit?: number
    } = {},
    signal?: AbortSignal
  ): Promise<CatalogFeedAuditReport> {
    const normalized = normalizeCatalogFeedQuery(
      params.platform ?? 'google',
      Boolean(params.include_custom)
    )
    const limit =
      typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.min(1000, Math.max(1, Math.trunc(params.limit)))
        : 50
    return phase3Request<CatalogFeedAuditReport>(
      `/api/admin/tracking/feeds/audit${buildQuery({
        platform: normalized.platform,
        include_custom: normalized.includeCustom ? '1' : '0',
        limit,
      })}`,
      { signal }
    )
  },
  getCatalogFeedSample(
    params: {
      platform?: CatalogFeedPlatform
      include_custom?: boolean
      limit?: number
    } = {},
    signal?: AbortSignal
  ): Promise<CatalogFeedSampleResponse> {
    const normalized = normalizeCatalogFeedQuery(
      params.platform ?? 'google',
      Boolean(params.include_custom)
    )
    const limit =
      typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.min(100, Math.max(1, Math.trunc(params.limit)))
        : 10
    return phase3Request<CatalogFeedSampleResponse>(
      `/api/admin/tracking/feeds/sample${buildQuery({
        platform: normalized.platform,
        include_custom: normalized.includeCustom ? '1' : '0',
        limit,
      })}`,
      { signal }
    )
  },
  refreshCatalogFeeds(): Promise<CatalogFeedRefreshResponse> {
    return phase3Request<CatalogFeedRefreshResponse>('/api/admin/tracking/feeds/refresh', {
      method: 'POST',
      body: {},
    })
  },

  // ---- Staff & 365D IAM Access ----
  getStaffAccess(signal?: AbortSignal): Promise<StaffAccessListResponse> {
    return phase3Request<StaffAccessListResponse>('/api/admin/staff-access', { signal })
  },
  saveStaffAccess(
    payload: Record<string, unknown>
  ): Promise<{ user_id: string; grant: StaffGrant }> {
    return phase3Request<{ user_id: string; grant: StaffGrant }>('/api/admin/staff-access', {
      method: 'POST',
      body: payload,
    })
  },

  // ---- Store Management ----
  getPaymentSettings(signal?: AbortSignal): Promise<StorePaymentSettingsResponse> {
    return phase3Request('/api/admin/store-management/payments', { signal })
  },
  savePaymentSettings(body: StorePaymentSettings): Promise<StorePaymentSettingsResponse> {
    return phase3Request('/api/admin/store-management/payments', {
      method: 'POST',
      body: normalizeStorePaymentSettings(body),
    })
  },
  getPaymentConnections(signal?: AbortSignal): Promise<PaymentConnectionsResponse> {
    return phase3Request('/api/admin/store-management/payment-connections', { signal })
  },
  savePaymentConnections(
    body: Record<string, unknown>
  ): Promise<{ connections: RedactedPaymentConnections }> {
    return phase3Request('/api/admin/store-management/payment-connections', {
      method: 'POST',
      body,
    })
  },
  getWebsiteContent(signal?: AbortSignal): Promise<{ records: unknown[] }> {
    return phase3Request('/api/admin/store-management/website', { signal })
  },
  saveWebsiteContent(body: {
    key: string
    value: Record<string, unknown>
    revision: string
  }): Promise<{ value: Record<string, unknown>; revision?: string; server_now?: string }> {
    return phase3Request('/api/admin/store-management/website', {
      method: 'POST',
      body,
    })
  },
  getReviewModerationSettings(
    section: 'reviews' | 'product-reviews',
    signal?: AbortSignal
  ): Promise<{ settings: ReviewModerationSettings }> {
    return phase3Request(`/api/admin/store-management/${section}?settings=true`, { signal })
  },
  saveReviewModerationSettings(
    section: 'reviews' | 'product-reviews',
    settings: ReviewModerationSettings
  ): Promise<{ settings: ReviewModerationSettings }> {
    return phase3Request(`/api/admin/store-management/${section}`, {
      method: 'POST',
      body: { action: 'settings', settings },
    })
  },

  // ---- Email Management ----
  listEmailLogs(
    params: { q?: string; state?: string; limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<EmailLogListResponse> {
    return phase3Request<EmailLogListResponse>(
      `/api/admin/email-management${buildQuery({
        q: params.q?.trim() || undefined,
        state: params.state || undefined,
        limit: params.limit ?? 25,
        offset: params.offset ?? 0,
      })}`,
      { signal }
    )
  },
  getEmailTemplates(signal?: AbortSignal): Promise<EmailTemplatesResponse> {
    return phase3Request<EmailTemplatesResponse>('/api/admin/email-management?templates=true', {
      signal,
    })
  },
  previewEmailTemplate(template: EmailTemplateRecord): Promise<{ subject: string; html: string }> {
    return phase3Request<{ subject: string; html: string }>('/api/admin/email-management', {
      method: 'POST',
      body: { preview: template },
    })
  },
  saveEmailTemplates(body: EmailTemplatesResponse): Promise<SaveEmailTemplatesResponse> {
    return phase3Request<SaveEmailTemplatesResponse>('/api/admin/email-management', {
      method: 'POST',
      body,
    })
  },
}

// ============================================================================
// Bilingual Translators & Pure Domain Helpers (Phase 3)
// ============================================================================

const TRACKING_MODE_LABELS: Record<TrackingMode, { zh: string; en: string }> = {
  dry_run: { zh: '演练模式', en: 'Dry Run' },
  test: { zh: '测试模式', en: 'Test Mode' },
  production: { zh: '生产模式', en: 'Production' },
}

const TRACKING_STATUS_LABELS: Record<TrackingOutboxStatus, { zh: string; en: string }> = {
  pending: { zh: '待派发', en: 'Pending' },
  sent: { zh: '已送达', en: 'Sent' },
  partial_failed: { zh: '部分失败', en: 'Partial Failed' },
  failed: { zh: '派发失败', en: 'Failed' },
  skipped_dry_run: { zh: '演练跳过', en: 'Skipped (Dry Run)' },
}

const TRACKING_DELIVERY_STATUS_LABELS: Record<TrackingDeliveryStatus, { zh: string; en: string }> = {
  sent: { zh: '回传成功', en: 'Delivered' },
  partial_failed: { zh: '部分失败', en: 'Partial Failed' },
  failed: { zh: '回传失败', en: 'Failed' },
  skipped_dry_run: { zh: '演练跳过', en: 'Skipped (Dry Run)' },
  not_supported_by_platform: { zh: '平台不支持', en: 'Unsupported' },
}

const TRACKING_EVENT_LABELS: Record<StandardTrackingEventName, { zh: string; en: string }> = {
  page_view: { zh: '页面浏览', en: 'Page View' },
  view_item: { zh: '浏览商品', en: 'View Item' },
  search: { zh: '站内搜索', en: 'Search' },
  add_to_wishlist: { zh: '加入心愿单', en: 'Add to Wishlist' },
  lead: { zh: '提交询盘', en: 'Lead' },
  add_to_cart: { zh: '加入购物车', en: 'Add to Cart' },
  begin_checkout: { zh: '发起结账', en: 'Begin Checkout' },
  payment_card_viewed: { zh: '查看收款卡片', en: 'Payment Card Viewed' },
  complete_registration: { zh: '完成注册', en: 'Complete Registration' },
  purchase: { zh: '完成支付购买', en: 'Purchase' },
  custom_payment_received: { zh: '定制分期收款', en: 'Custom Payment Received' },
  order_refunded: { zh: '订单退款', en: 'Order Refunded' },
}

const TRACKING_ORDER_TYPE_LABELS: Record<TrackingOrderType, { zh: string; en: string }> = {
  standard: { zh: '标准订单', en: 'Standard Order' },
  custom: { zh: '定制订单', en: 'Custom Order' },
  invoice: { zh: '发票订单', en: 'Invoice' },
}

const TRACKING_PAYMENT_STAGE_LABELS: Record<TrackingPaymentStage, { zh: string; en: string }> = {
  standard_full: { zh: '标准全款', en: 'Standard Full' },
  custom_deposit: { zh: '定制首款', en: 'Custom Deposit' },
  custom_installment: { zh: '定制进度款', en: 'Custom Installment' },
  custom_final: { zh: '定制尾款', en: 'Custom Balance' },
  invoice_full: { zh: '发票全款', en: 'Invoice Full' },
  refund: { zh: '退款冲正', en: 'Refund' },
}

const TRACKING_ENTITY_LABELS: Record<TrackingEntityType, { zh: string; en: string }> = {
  cart: { zh: '购物车', en: 'Cart' },
  order: { zh: '标准订单', en: 'Order' },
  custom_order: { zh: '定制订单', en: 'Custom Order' },
  invoice: { zh: '历史发票', en: 'Invoice' },
  customer: { zh: '客户', en: 'Customer' },
  session: { zh: '访客会话', en: 'Session' },
}

const TRACKING_ADAPTER_LABELS: Record<TrackingAdapterName, { zh: string; en: string }> = {
  zernio: { zh: 'Zernio 归因', en: 'Zernio' },
  zernio_google_ads: { zh: 'Zernio (Google Ads)', en: 'Zernio (Google Ads)' },
  zernio_ga4: { zh: 'Zernio (GA4)', en: 'Zernio (GA4)' },
  zernio_pinterest: { zh: 'Zernio (Pinterest)', en: 'Zernio (Pinterest)' },
  zernio_tiktok: { zh: 'Zernio (TikTok)', en: 'Zernio (TikTok)' },
  meta_capi: { zh: 'Meta CAPI', en: 'Meta CAPI' },
  pinterest_capi: { zh: 'Pinterest CAPI', en: 'Pinterest CAPI' },
  google_ads: { zh: 'Google Ads', en: 'Google Ads' },
  ga4_mp: { zh: 'GA4 服务端', en: 'GA4 MP' },
}

const TRACKING_SOURCE_LABELS: Record<TrackingEventSource, { zh: string; en: string }> = {
  server: { zh: '服务端权威', en: 'Server' },
  web: { zh: '官网前端', en: 'Web' },
  app: { zh: 'App 客户端', en: 'App' },
}

const TRACKING_ADAPTER_CARD_STATUS_LABELS: Record<
  TrackingAdapterCardStatus,
  { zh: string; en: string }
> = {
  active: { zh: '运行中', en: 'Active' },
  test: { zh: '测试模式', en: 'Test' },
  dry_run: { zh: '演练模式', en: 'Dry Run' },
  unconfigured: { zh: '未配置', en: 'Unconfigured' },
  disabled: { zh: '已关闭', en: 'Disabled' },
  delegated: { zh: '由 Zernio 统一转发', en: 'Relayed via Zernio' },
}

const TRACKING_ADAPTER_NOTE_LABELS: Record<string, { zh: string; en: string }> = {
  'Zernio relays Meta conversions according to its profile forwarding rules or configured destinations.':
    {
      zh: 'Zernio 根据 Profile 转发规则或已配置的目标通道（destinations）转发 Meta CAPI 服务端转化。',
      en: 'Zernio relays Meta conversions according to its profile forwarding rules or configured destinations.',
    },
  'Meta CAPI uses the Zernio relay. Direct Graph delivery is disabled to avoid duplicates.': {
    zh: 'Meta CAPI 转化由 Zernio 统一转发；为避免 Meta 重复上报，刻意不启用直连 Graph CAPI 适配器，转发就绪状态请以 Zernio 卡片为准。',
    en: 'Meta CAPI conversions are relayed via Zernio. Direct Graph CAPI delivery is intentionally absent to prevent duplicate Meta reporting; check the Zernio card for relay readiness.',
  },
}

const TRACKING_BROWSER_NOTE_LABELS: Record<string, { zh: string; en: string }> = {
  'Browser tags are configured separately on the storefront. GA4 server delivery covers purchases only.':
    {
      zh: '浏览器端追踪代码（官网 GA4 与 Meta Pixel）在商店前端（apps/web）独立配置与运行，不由服务端开关推导；服务端 GA4 Measurement Protocol 仅负责权威支付（purchase）转化回传。',
      en: 'Browser-side tags (GA4 and Meta Pixel) are configured and run independently on the storefront (apps/web) and are not inferred from server flags. Server-side GA4 Measurement Protocol covers authoritative purchases only.',
    },
}

const ZERNIO_WARNING_LABELS = {
  'Invalid ANALYTICS_ZERNIO_DESTINATION_IDS': {
    zh: 'Zernio 目标通道配置无效（ANALYTICS_ZERNIO_DESTINATION_IDS）。',
    en: 'Invalid ANALYTICS_ZERNIO_DESTINATION_IDS configuration.',
  },
  'Invalid ANALYTICS_ZERNIO_DESTINATION_IDS: expected accountId:destinationId pairs or a JSON array of {accountId,destinationId}':
    {
      zh: 'Zernio 目标通道配置无效（ANALYTICS_ZERNIO_DESTINATION_IDS 需为 accountId:destinationId 或 JSON 数组）。',
      en: 'Invalid ANALYTICS_ZERNIO_DESTINATION_IDS: expected accountId:destinationId pairs or a JSON array of {accountId,destinationId}.',
    },
  'Invalid ANALYTICS_ZERNIO_API_BASE_URL': {
    zh: 'Zernio API 地址配置无效（ANALYTICS_ZERNIO_API_BASE_URL）。',
    en: 'Invalid ANALYTICS_ZERNIO_API_BASE_URL configuration.',
  },
  'Invalid ANALYTICS_ZERNIO_MODE': {
    zh: 'Zernio 运行模式配置无效（ANALYTICS_ZERNIO_MODE）。',
    en: 'Invalid ANALYTICS_ZERNIO_MODE configuration.',
  },
  'ANALYTICS_ZERNIO_ENABLED must be true': {
    zh: '需开启 ANALYTICS_ZERNIO_ENABLED=true 才可启用真实回传。',
    en: 'ANALYTICS_ZERNIO_ENABLED must be true to deliver events.',
  },
  'Missing ANALYTICS_ZERNIO_API_KEY': {
    zh: '缺少 Zernio API 密钥（ANALYTICS_ZERNIO_API_KEY）。',
    en: 'Missing ANALYTICS_ZERNIO_API_KEY.',
  },
  'Missing ANALYTICS_ZERNIO_PROFILE_ID': {
    zh: '缺少 Zernio Profile ID（ANALYTICS_ZERNIO_PROFILE_ID）。',
    en: 'Missing ANALYTICS_ZERNIO_PROFILE_ID.',
  },
  'Missing ANALYTICS_ZERNIO_TEST_CODE': {
    zh: '测试模式缺少 Test Event Code（ANALYTICS_ZERNIO_TEST_CODE）。',
    en: 'Missing ANALYTICS_ZERNIO_TEST_CODE for test mode.',
  },
  'Production requires NODE_ENV=production and an allowed storefront origin': {
    zh: '生产模式要求 NODE_ENV=production 且配置受信任的官网域名。',
    en: 'Production requires NODE_ENV=production and an allowed storefront origin.',
  },
  'Production requires NODE_ENV=production, BUSINESS_ENVIRONMENT=production if set, and an allowed storefront origin': {
    zh: '生产模式要求 NODE_ENV=production、BUSINESS_ENVIRONMENT=production（若已设置）及受信任的官网域名。',
    en: 'Production requires NODE_ENV=production, BUSINESS_ENVIRONMENT=production if set, and an allowed storefront origin.',
  },
}

const TRACKING_WARNING_LABELS: Record<string, { zh: string; en: string }> = {
  ...ZERNIO_WARNING_LABELS,
  'Dry run only. No network delivery.': {
    zh: '当前为演练模式，仅落库演练，不会向第三方广告平台发送真实网络请求。',
    en: 'Dry run only. No external network delivery will be performed.',
  },
  'Production mode can send real conversions.': {
    zh: '当前为生产模式，派发或补发将向广告平台发送真实转化回传。',
    en: 'Production mode can send real conversion events to ad platforms.',
  },
  'Invalid ANALYTICS_GA4_MP_MODE': {
    zh: 'GA4 服务端运行模式配置无效（ANALYTICS_GA4_MP_MODE）。',
    en: 'Invalid ANALYTICS_GA4_MP_MODE configuration.',
  },
  'Invalid ANALYTICS_GA4_MEASUREMENT_ID': {
    zh: 'GA4 Measurement ID 格式无效（ANALYTICS_GA4_MEASUREMENT_ID）。',
    en: 'Invalid ANALYTICS_GA4_MEASUREMENT_ID format.',
  },
  'Invalid ANALYTICS_GA4_MP_ENDPOINT': {
    zh: 'GA4 Measurement Protocol 端点配置无效（ANALYTICS_GA4_MP_ENDPOINT）。',
    en: 'Invalid ANALYTICS_GA4_MP_ENDPOINT configuration.',
  },
  'Missing ANALYTICS_GA4_MEASUREMENT_ID': {
    zh: '缺少 GA4 Measurement ID（ANALYTICS_GA4_MEASUREMENT_ID）。',
    en: 'Missing ANALYTICS_GA4_MEASUREMENT_ID.',
  },
  'Missing ANALYTICS_GA4_API_SECRET': {
    zh: '缺少 GA4 Measurement Protocol 密钥（ANALYTICS_GA4_API_SECRET）。',
    en: 'Missing ANALYTICS_GA4_API_SECRET.',
  },
  'GA4 production requires a production environment and an allowed HTTPS storefront origin': {
    zh: 'GA4 生产模式要求 NODE_ENV=production、BUSINESS_ENVIRONMENT=production（若已设置）及受信任的 HTTPS 官网域名（ANALYTICS_STOREFRONT_ORIGIN）。',
    en: 'GA4 production requires a production environment and an allowed HTTPS storefront origin (ANALYTICS_STOREFRONT_ORIGIN).',
  },
}

const INFO_ONLY_WARNINGS = new Set([
  'Dry run only. No network delivery.',
  'Production mode can send real conversions.',
])

export function translateTrackingMode(mode: TrackingMode | string, locale: AdminLocale): string {
  const entry = TRACKING_MODE_LABELS[mode as TrackingMode]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : mode
}

export function translateTrackingStatus(status: TrackingOutboxStatus | string, locale: AdminLocale): string {
  const entry = TRACKING_STATUS_LABELS[status as TrackingOutboxStatus]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : status
}

export function translateTrackingDeliveryStatus(
  status: TrackingDeliveryStatus | string,
  locale: AdminLocale
): string {
  const entry = TRACKING_DELIVERY_STATUS_LABELS[status as TrackingDeliveryStatus]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : status
}

export function translateTrackingEventName(
  eventName: StandardTrackingEventName | string,
  locale: AdminLocale
): string {
  const entry = TRACKING_EVENT_LABELS[eventName as StandardTrackingEventName]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : eventName
}

export function translateTrackingOrderType(
  orderType: TrackingOrderType | string | null | undefined,
  locale: AdminLocale
): string {
  if (!orderType) return '—'
  const entry = TRACKING_ORDER_TYPE_LABELS[orderType as TrackingOrderType]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : orderType
}

export function translateTrackingPaymentStage(
  stage: TrackingPaymentStage | string | null | undefined,
  locale: AdminLocale
): string {
  if (!stage) return '—'
  const entry = TRACKING_PAYMENT_STAGE_LABELS[stage as TrackingPaymentStage]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : stage
}

export function translateTrackingEntity(
  entity: TrackingEntityType | string,
  locale: AdminLocale
): string {
  const entry = TRACKING_ENTITY_LABELS[entity as TrackingEntityType]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : entity
}

export function translateTrackingAdapter(
  adapter: TrackingAdapterName | string,
  locale: AdminLocale
): string {
  const entry = TRACKING_ADAPTER_LABELS[adapter as TrackingAdapterName]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : adapter
}

export function translateTrackingSource(
  source: TrackingEventSource | string,
  locale: AdminLocale
): string {
  const entry = TRACKING_SOURCE_LABELS[source as TrackingEventSource]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : source
}

export function translateTrackingAdapterCardStatus(
  status: TrackingAdapterCardStatus | string,
  locale: AdminLocale
): string {
  const entry = TRACKING_ADAPTER_CARD_STATUS_LABELS[status as TrackingAdapterCardStatus]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : status
}

export function translateTrackingAdapterNote(note: string, locale: AdminLocale): string {
  const trimmed = note.trim()
  const entry = TRACKING_ADAPTER_NOTE_LABELS[trimmed]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : trimmed
}

export function translateTrackingBrowserNote(note: string, locale: AdminLocale): string {
  const trimmed = note.trim()
  const entry = TRACKING_BROWSER_NOTE_LABELS[trimmed]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : trimmed
}

export function translateTrackingWarning(warning: string, locale: AdminLocale): string {
  const trimmed = warning.trim()
  const entry = TRACKING_WARNING_LABELS[trimmed]
  if (entry) return locale === 'en' ? entry.en : entry.zh
  return trimmed
}

export function isTrackingEventReplayable(status: TrackingOutboxStatus | string): boolean {
  return status === 'failed' || status === 'partial_failed' || status === 'skipped_dry_run'
}

export type TrackingChannelReadiness =
  | { ready: true; reason: 'dry_run_local' | 'test_ready' | 'production_ready' }
  | { ready: false; reason: 'dry_run_config_warnings' | 'no_adapters' | 'missing_test_code' | 'config_warnings' }

export function evaluateTrackingReadiness(
  overview: AdminTrackingOverviewResponse
): TrackingChannelReadiness {
  const zernioCard = overview.adapter_cards?.find(card => card.key === 'zernio')
  // The backend retains Zernio diagnostics even when only GA4 is dispatched.
  // Zernio dry runs still participate. Keep all warnings visible in the UI.
  const zernioExcluded = zernioCard?.enabled === false && zernioCard.mode !== 'dry_run' &&
    !overview.enabled_adapters.includes('zernio') && overview.enabled_adapters.includes('ga4_mp')
  const blocking = overview.warnings.filter(w =>
    !INFO_ONLY_WARNINGS.has(w.trim()) &&
    !(zernioExcluded && Object.hasOwn(ZERNIO_WARNING_LABELS, w.trim()))
  )
  if (overview.mode === 'dry_run') {
    return blocking.length > 0
      ? { ready: false, reason: 'dry_run_config_warnings' }
      : { ready: true, reason: 'dry_run_local' }
  }
  if (overview.enabled_adapters.length === 0) {
    return { ready: false, reason: 'no_adapters' }
  }
  if (overview.mode === 'test') {
    const requiresZernioTestCode = zernioCard
      ? zernioCard.enabled && zernioCard.mode === 'test'
      : overview.adapter_cards === undefined || overview.enabled_adapters.includes('zernio')
    if (requiresZernioTestCode && !overview.test_code_configured) {
      return { ready: false, reason: 'missing_test_code' }
    }
    if (blocking.length > 0) return { ready: false, reason: 'config_warnings' }
    return { ready: true, reason: 'test_ready' }
  }
  if (blocking.length > 0) return { ready: false, reason: 'config_warnings' }
  return { ready: true, reason: 'production_ready' }
}

export function formatSuccessRatePercent(rate: number | null | undefined): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '—'
  return `${(rate * 100).toFixed(1)}%`
}

/**
 * Validates tracking query filter inputs aligned with backend `shared/contracts/tracking.ts` (P2-1):
 * - `ad_id`: max 128 chars, `/^[\w.:~+/=-]+$/` (no spaces, no `@`)
 * - `id`: max 200 chars, `/^[\w.:-]+$/`
 * - `text`: max 200 chars, no `@` or control chars
 */
export function validateTrackingFilterInput(
  raw: string,
  kind: 'text' | 'id' | 'ad_id',
  locale: AdminLocale = 'zh-CN'
): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/[\x00-\x1f\x7f-\x9f@]/.test(trimmed)) {
    return locale === 'en'
      ? 'Filter cannot contain @ or control characters.'
      : '筛选词不允许包含 @ 或控制字符（请勿输入邮箱）。'
  }
  if (kind === 'ad_id') {
    if (trimmed.length > 128) {
      return locale === 'en'
        ? 'Ad ID must be 128 characters or fewer.'
        : '广告 ID（ad_id）不能超过 128 个字符。'
    }
    if (!/^[\w.:~+/=-]+$/.test(trimmed)) {
      return locale === 'en'
        ? 'Ad ID cannot contain spaces and may only use letters, digits, or _ . : ~ + / = -.'
        : '广告 ID 不能包含空格，仅支持字母、数字及 _ . : ~ + / = -。'
    }
    return null
  }
  if (trimmed.length > 200) {
    return locale === 'en' ? 'Filter text must be 200 characters or fewer.' : '筛选输入不能超过 200 个字符。'
  }
  if (kind === 'id' && !/^[\w.:-]+$/.test(trimmed)) {
    return locale === 'en'
      ? 'Identifier may only include letters, digits, _, ., :, or -.'
      : '实体 ID 仅支持字母、数字及 _ . : - 字符。'
  }
  return null
}

export function filterByTimeWindow<T extends { created_at?: string | null; updated_at?: string | null }>(
  items: readonly T[],
  windowKey: TrackingTimeWindow,
  nowMs: number = Date.now()
): T[] {
  if (windowKey === 'all') return [...items]
  const durationMs =
    windowKey === '24h'
      ? 24 * 60 * 60 * 1000
      : windowKey === '7d'
        ? 7 * 24 * 60 * 60 * 1000
        : 30 * 24 * 60 * 60 * 1000
  const cutoff = nowMs - durationMs
  return items.filter(item => {
    const raw = item.created_at || item.updated_at
    if (!raw) return false
    const ts = Date.parse(raw)
    return Number.isFinite(ts) && ts >= cutoff
  })
}

export function collectAttributionClickIds(
  record: Pick<TrackingAttributionRecord, 'fbclid' | 'gclid' | 'ttclid' | 'fbp' | 'fbc'>
): Array<{ key: 'fbclid' | 'gclid' | 'ttclid' | 'fbp' | 'fbc'; value: string }> {
  const keys = ['fbclid', 'gclid', 'ttclid', 'fbp', 'fbc'] as const
  const result: Array<{ key: (typeof keys)[number]; value: string }> = []
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string' && val.trim()) {
      result.push({ key, value: val.trim() })
    }
  }
  return result
}

export function getAttributionLockState(
  record: Pick<TrackingAttributionRecord, 'entity_type' | 'source_locked' | 'crm_contact_id'>
): 'crm_locked' | 'source_locked' | 'session_first_touch_locked' | 'unlocked' {
  if (typeof record.crm_contact_id === 'string' && record.crm_contact_id.trim()) {
    return 'crm_locked'
  }
  if (record.source_locked === true) {
    return record.entity_type === 'session' || record.entity_type === 'cart'
      ? 'session_first_touch_locked'
      : 'source_locked'
  }
  return 'unlocked'
}

// ============================================================================
// Staff & 365D IAM Helpers
// ============================================================================

const STAFF_PAGE_LABELS: Record<string, { zh: string; en: string }> = {
  tracking: { zh: '流量与归因', en: 'Traffic & Attribution' },
  'email-log': { zh: '邮件日志', en: 'Email Log' },
  reviews: { zh: '店铺评价管理', en: 'Store Reviews' },
  'product-reviews': { zh: '商品评价与问答', en: 'Product Comments' },
  'store-settings': { zh: '店铺设置查看', en: 'Store Settings' },
  'contact-channels-edit': { zh: '编辑联系渠道', en: 'Edit Contact Channels' },
  invoices: { zh: '交易与账单查看', en: 'Payment Bills' },
  'custom-orders': { zh: '定制履约与推进', en: 'Custom Orders' },
  orders: { zh: '产品订单与推进', en: 'Orders' },
  products: { zh: '商品与分类管理', en: 'Products' },
  'products-publish': { zh: '商品上架/下架', en: 'Product Publish / Unpublish' },
  'catalog-read': { zh: '商品目录只读', en: 'Catalog Read-Only' },
  'category-preview': { zh: '分类页预览', en: 'Category Page Preview' },
  'category-edit': { zh: '分类页编辑', en: 'Category Page Edit' },
  'category-publish': { zh: '分类页发布', en: 'Category Page Publish' },
  'stories-read': { zh: '故事短视频查看', en: 'View Story Videos' },
  'stories-edit': { zh: '故事短视频编辑', en: 'Edit Story Videos' },
  'stories-publish': { zh: '故事短视频发布', en: 'Publish Story Videos' },
  'landing-edit': { zh: '落地页草稿编辑', en: 'Landing Draft Edit' },
  'landing-preview': { zh: '落地页草稿预览', en: 'Landing Draft Preview' },
  'pay-cli-read': { zh: '收款账单 CLI 查看', en: 'Pay CLI Read' },
  'pay-cli-create': { zh: '收款账单 CLI 开单与分发', en: 'Pay CLI Create & Share' },
  'pay-cli-manage': { zh: '收款账单 CLI 管理', en: 'Pay CLI Manage' },
  customers: { zh: '客户档案管理', en: 'Customers' },
  'short-links': { zh: '短链管理', en: 'Short Links' },
  'store-settings-edit': { zh: '编辑店铺与网站设置', en: 'Edit Store & Website' },
  'email-manage': { zh: '管理邮件模板与发信设置', en: 'Manage Email Templates' },
  'tracking-manage': { zh: '派发与重放归因事件', en: 'Dispatch & Replay' },
  promotions: { zh: '促销与价目表', en: 'Promotions & Price Lists' },
  inventory: { zh: '库存调整', en: 'Inventory' },
}

const CUSTOM_ORDER_ROLE_LABELS: Record<StaffRole, { zh: string; en: string }> = {
  staff: { zh: '普通客服 / 跟单', en: 'Staff' },
  supervisor: { zh: '跟单主管（S1-S3 特批）', en: 'Supervisor' },
  finance: { zh: '财务（对账 / 退款 / 通道）', en: 'Finance' },
  admin: { zh: '定制管理员', en: 'Admin' },
}

export function translateStaffPage(
  pageId: string,
  locale: AdminLocale,
  fallback?: string
): string {
  const entry = STAFF_PAGE_LABELS[pageId]
  if (entry) return locale === 'en' ? entry.en : entry.zh
  return fallback || pageId
}

export function translateCustomOrderRole(
  role: StaffRole | string | undefined,
  locale: AdminLocale
): string {
  const key = (role || 'staff') as StaffRole
  const entry = CUSTOM_ORDER_ROLE_LABELS[key]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : String(role || 'staff')
}

export function sortIamIdentities(
  identities: readonly StaffIamIdentityRecord[]
): StaffIamIdentityRecord[] {
  return [...identities].sort((a, b) => {
    const aPending = !a.user_id
    const bPending = !b.user_id
    if (aPending !== bPending) return aPending ? -1 : 1
    const aTs = a.last_login_at ? Date.parse(a.last_login_at) : 0
    const bTs = b.last_login_at ? Date.parse(b.last_login_at) : 0
    const safeA = Number.isFinite(aTs) ? aTs : 0
    const safeB = Number.isFinite(bTs) ? bTs : 0
    if (safeB !== safeA) return safeB - safeA
    return a.subject.localeCompare(b.subject)
  })
}

export function checkSelfLockoutGuard(params: {
  selfUserId: string
  targetUserId: string
  selectedIamIdentity?: StaffIamIdentityRecord | null
  enabled: boolean
  superAdmin: boolean
  locale?: AdminLocale
}): SelfLockoutCheckResult {
  const isEn = params.locale === 'en'
  const selfId = params.selfUserId.trim()
  const targetId = params.targetUserId.trim()
  const bindingUserId = params.selectedIamIdentity?.user_id?.trim() || ''
  const resolvedUserId = targetId || bindingUserId
  const isSelfIamIdentity = Boolean(selfId && bindingUserId && bindingUserId === selfId)
  const isSelfAccount = Boolean(selfId && resolvedUserId && resolvedUserId === selfId)

  if (isSelfIamIdentity && resolvedUserId && resolvedUserId !== selfId) {
    return {
      blocked: true,
      reason: isEn
        ? 'Cannot rebind your own currently logged-in super administrator IAM identity.'
        : '不可将当前登录超管的 365D IAM 身份改绑到其他账号。',
      isSelfAccount: true,
      isSelfIamIdentity: true,
    }
  }

  if (isSelfAccount && (!params.enabled || !params.superAdmin)) {
    return {
      blocked: true,
      reason: isEn
        ? 'Use another super administrator to disable or downgrade your own super administrator access.'
        : '不可停用或降级当前登录的超级管理员账号，如需调整请由其他超管操作。',
      isSelfAccount: true,
      isSelfIamIdentity,
    }
  }

  return {
    blocked: false,
    reason: null,
    isSelfAccount,
    isSelfIamIdentity,
  }
}

export function buildStaffAccessSubmitPayload(
  input: StaffAccessSubmitInput
): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  const isEn = input.locale === 'en'
  const role = CUSTOM_ORDER_ROLES.includes(input.customOrderRole as StaffRole)
    ? (input.customOrderRole as StaffRole)
    : null
  if (!role) {
    return {
      ok: false,
      error: isEn ? 'Invalid custom order role.' : '定制订单角色无效。',
    }
  }

  const uniquePages = [...new Set(input.pages.filter(p => typeof p === 'string' && p.trim()))]
  if (input.validPageIds && uniquePages.some(p => !input.validPageIds!.includes(p))) {
    return {
      ok: false,
      error: isEn ? 'Selection contains unknown page permission IDs.' : '包含无效的页面权限标识。',
    }
  }

  const baseGrant = {
    enabled: input.enabled === true,
    super_admin: input.superAdmin === true,
    pages: uniquePages,
    custom_order_role: role,
    create_invoices: input.createInvoices === true,
    manage_payment_limit: input.managePaymentLimit === true,
  }

  if (input.mode === 'iam_create') {
    const bindingId = input.iamBindingId.trim()
    if (!bindingId) {
      return {
        ok: false,
        error: isEn ? 'Please select a pending IAM identity.' : '请选择待开通的 365D IAM 员工身份。',
      }
    }
    if (input.selectedIamIdentity?.user_id) {
      return {
        ok: false,
        error: isEn
          ? 'This IAM identity is already bound to an admin account.'
          : '该 365D IAM 身份已绑定账号，请使用编辑模式。',
      }
    }
    return {
      ok: true,
      payload: {
        iam_binding_id: bindingId,
        create_new_user: true,
        expected_binding_user_id: null,
        ...baseGrant,
      },
    }
  }

  if (input.mode === 'iam_bind') {
    const bindingId = input.iamBindingId.trim()
    const targetUserId = input.userId.trim()
    if (!bindingId) {
      return { ok: false, error: isEn ? 'Missing IAM identity ID.' : '缺少 IAM 身份标识。' }
    }
    if (!targetUserId) {
      return {
        ok: false,
        error: isEn ? 'Please select an admin account to bind.' : '请选择要绑定的运营台账号。',
      }
    }
    const guard = checkSelfLockoutGuard({
      selfUserId: input.selfUserId,
      targetUserId,
      selectedIamIdentity: input.selectedIamIdentity,
      enabled: input.enabled,
      superAdmin: input.superAdmin,
      locale: input.locale,
    })
    if (guard.blocked) {
      return { ok: false, error: guard.reason || 'Self lockout prevented.' }
    }
    const expectedBindingUserId =
      input.expectedBindingUserId !== undefined
        ? input.expectedBindingUserId
        : (input.selectedIamIdentity?.user_id ?? null)
    return {
      ok: true,
      payload: {
        iam_binding_id: bindingId,
        user_id: targetUserId,
        expected_binding_user_id: expectedBindingUserId ?? null,
        expected_grant_updated_at: input.expectedGrantUpdatedAt ?? null,
        ...baseGrant,
      },
    }
  }

  // user_edit
  const targetUserId = input.userId.trim()
  if (!targetUserId) {
    return { ok: false, error: isEn ? 'Please select a staff account.' : '请选择要编辑的员工账号。' }
  }
  const guard = checkSelfLockoutGuard({
    selfUserId: input.selfUserId,
    targetUserId,
    enabled: input.enabled,
    superAdmin: input.superAdmin,
    locale: input.locale,
  })
  if (guard.blocked) {
    return { ok: false, error: guard.reason || 'Self lockout prevented.' }
  }
  return {
    ok: true,
    payload: {
      user_id: targetUserId,
      expected_grant_updated_at: input.expectedGrantUpdatedAt ?? null,
      ...baseGrant,
    },
  }
}

// ============================================================================
// Store Settings (`top_ads`, payments, review policy) & Email Log Helpers
// ============================================================================

const WEBSITE_SECTION_LABELS: Record<string, { zh: string; en: string }> = {
  homepage_settings: { zh: '首页与顶栏公告', en: 'Homepage & Top Ads' },
  waterfall_ads: { zh: '瀑布流广告位', en: 'Waterfall Ads' },
  category_tree_all: { zh: '导航分类树', en: 'Category Tree' },
  all_tags: { zh: '商品标签库', en: 'Product Tags' },
  live_sale_products: { zh: '直播热卖商品', en: 'Live Sale Products' },
}

export function translateWebsiteSectionKey(key: string, locale: AdminLocale): string {
  const entry = WEBSITE_SECTION_LABELS[key]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : key
}

const EMAIL_STATE_LABELS: Record<EmailLogState, { zh: string; en: string }> = {
  pending: { zh: '待发送', en: 'Pending' },
  sending: { zh: '发送中', en: 'Sending' },
  sent: { zh: '发信服务器已接受', en: 'SMTP accepted' },
  uncertain: { zh: '待核实', en: 'Needs verification' },
  delivered: { zh: '对方服务器已接收', en: 'Recipient server accepted' },
  suppressed: { zh: '已阻止发送', en: 'Suppressed' },
  quarantined: { zh: '已隔离', en: 'Quarantined' },
  retry: { zh: '等待重试', en: 'Retrying' },
  failed: { zh: '发送失败', en: 'Failed' },
  canceled: { zh: '已取消', en: 'Canceled' },
  skipped: { zh: '已跳过', en: 'Skipped' },
}

const EMAIL_TYPE_LABELS: Record<string, { zh: string; en: string }> = {
  Invoice: { zh: '发票与收款链接', en: 'Invoice / Payment Link' },
  'Payment received - customer': { zh: '客户付款确认邮件', en: 'Payment Received (Customer)' },
  'Payment success - internal': { zh: '内部收款成功通知', en: 'Payment Success (Internal)' },
  invoice: { zh: '发票与收款链接', en: 'Invoice / Payment Link' },
  invoice_copy: { zh: '发票内部抄送', en: 'Invoice Copy (Internal)' },
  paid_notification: { zh: '内部收款成功通知', en: 'Internal Payment Success' },
  customer_processing_order: { zh: '客户付款确认邮件', en: 'Payment Received (Customer)' },
  new_order: { zh: '新订单通知', en: 'New Order' },
  failed_order: { zh: '订单失败（管理员）', en: 'Failed Order (Admin)' },
  customer_failed_order: { zh: '订单失败（客户）', en: 'Failed Order (Customer)' },
  cancelled_order: { zh: '订单取消通知', en: 'Cancelled Order' },
  customer_on_hold_order: { zh: '订单挂起通知', en: 'On-Hold Order' },
  customer_completed_order: { zh: '订单完成通知', en: 'Completed Order' },
  customer_refunded_order: { zh: '订单退款通知', en: 'Refunded Order' },
}

export function translateEmailState(state: string, locale: AdminLocale): string {
  const entry = EMAIL_STATE_LABELS[state as EmailLogState]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : state
}

export function translateEmailType(type: string, locale: AdminLocale): string {
  const entry = EMAIL_TYPE_LABELS[type]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : type
}

const ACTIVE_SCRIPT_PATTERN =
  /<\s*(script|iframe|object|embed)\b|\bon\w+\s*=|javascript\s*:|data\s*:\s*text\/html/i

const ALLOWED_STOREFRONT_HOSTS = new Set(['365d4u.com', 'www.365d4u.com'])

/**
 * Checks whether a storefront announcement link matches `apps/web/src/lib/media-url.ts`
 * `toSafeInternalHref` (relative `/...`, safe `#anchor`, or `https://(www.)365d4u.com/...`).
 */
export function isSafeStorefrontInternalHref(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  if (/[\x00-\x1f\x7f\\]/.test(trimmed) || trimmed.startsWith('//')) return false
  if (ACTIVE_SCRIPT_PATTERN.test(trimmed)) return false
  if (trimmed.startsWith('#')) {
    return /^#[A-Za-z0-9_-]{1,80}$/.test(trimmed)
  }
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const parsed = new URL(trimmed)
      if (!ALLOWED_STOREFRONT_HOSTS.has(parsed.hostname.toLowerCase())) return false
      if (parsed.username || parsed.password) return false
      return /^\/(?!\/)/.test(parsed.pathname)
    }
    if (trimmed.startsWith('/')) {
      const parsed = new URL(trimmed, 'https://365d4u.invalid')
      return parsed.origin === 'https://365d4u.invalid' && /^\/(?!\/)/.test(parsed.pathname)
    }
    return false
  } catch {
    return false
  }
}

export interface LivestreamSettings {
  enabled: boolean
  label: string
  url: string
}

export function readLivestreamSettings(value: Record<string, unknown>): LivestreamSettings {
  const data = isPlainObject(value.data) ? value.data : value
  const link = isPlainObject(data.livestream) ? data.livestream : {}
  return {
    enabled: link.enabled === true,
    label: typeof link.label === 'string' ? link.label : 'Livestream',
    url: typeof link.url === 'string' ? link.url : '',
  }
}

export function validateLivestreamSettings(link: LivestreamSettings, locale: AdminLocale): string | null {
  const label = link.label.trim()
  const url = link.url.trim()
  if ((link.enabled && !label) || label.length > 32 || /[<>\x00-\x1f]/.test(label) || ACTIVE_SCRIPT_PATTERN.test(label)) {
    return locale === 'en' ? 'Enter a livestream label of 1–32 characters.' : '直播入口文案请填写 1 至 32 个字符的纯文本。'
  }
  if (!link.enabled && !url) return null
  try {
    const parsed = new URL(url)
    if (/^https:\/\/[^/\s]/i.test(url) && !/[\s\\\x00-\x1f]/.test(url) && url.length <= 2048 &&
        !parsed.username && !parsed.password && !ACTIVE_SCRIPT_PATTERN.test(url)) return null
  } catch { /* Show the same field error for missing and malformed URLs. */ }
  return locale === 'en' ? 'Enter a valid HTTPS livestream URL.' : '请填写以 https:// 开头的有效直播地址。'
}

/**
 * Strips frozen legacy contact channel fields (`crisp_enabled`, `sms_rotation`) from both root and
 * `data` of a `homepage_settings` payload before submitting unrelated website edits (`top_ads`,
 * `livestream`, scalar fields) so `/settings/store` saves never mutate contact channels or trigger
 * `409 CONTACT_CHANNELS_MOVED`.
 */
export function omitFrozenContactChannelsFromHomepage(
  value: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  if (!isPlainObject(value)) return {}
  const next: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'crisp_enabled' || key === 'sms_rotation') continue
    if (key === 'data' && isPlainObject(entry)) {
      const nextData: Record<string, unknown> = {}
      for (const [dataKey, dataVal] of Object.entries(entry)) {
        if (dataKey === 'crisp_enabled' || dataKey === 'sms_rotation') continue
        nextData[dataKey] = dataVal
      }
      next.data = nextData
    } else {
      next[key] = entry
    }
  }
  return next
}

export function isWebsiteVersionConflictError(err: unknown): boolean {
  if (!(err instanceof AdminApiError)) {
    return false
  }
  if (err.status === 409 && err.code === 'CONFIG_CHANGED') {
    return true
  }
  if (err.status !== 400) {
    return false
  }
  return /section changed|reload it first|revision|version|冲突/i.test(err.message)
}

/**
 * Extracts `top_ads` items from `homepage_settings`, preserving all unknown extra fields
 * (e.g. `id`, `color`, `badge`) so edits and reordering never drop CMS attributes (P1-8).
 */
export function extractTopAdsFromHomepage(value: Record<string, unknown> | null | undefined): TopAdItem[] {
  if (!value || typeof value !== 'object') return []
  const dataNode =
    value.data && typeof value.data === 'object' && !Array.isArray(value.data)
      ? (value.data as Record<string, unknown>)
      : value
  const rawList = Array.isArray(dataNode.top_ads) ? dataNode.top_ads : []
  return rawList.map(entry => {
    const rec = isPlainObject(entry) ? entry : {}
    const text =
      typeof rec.text === 'string'
        ? rec.text
        : typeof rec.title === 'string'
          ? rec.title
          : ''
    const linkUrl =
      typeof rec.link_url === 'string'
        ? rec.link_url
        : typeof rec.link === 'string'
          ? rec.link
          : ''
    const rawExtra: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rec)) {
      if (k === 'text' || k === 'link_url') continue
      rawExtra[k] = v
    }
    return {
      text,
      link_url: linkUrl,
      ...(Object.keys(rawExtra).length > 0 ? { rawExtra } : {}),
    }
  })
}

/**
 * Writes updated `top_ads` back into `homepage_settings`, preserving all sibling fields
 * and each item's preserved unknown fields (`rawExtra`) immutably (P1-8).
 */
export function applyTopAdsToHomepage(
  value: Record<string, unknown> | null | undefined,
  items: readonly TopAdItem[],
  livestream?: LivestreamSettings
): Record<string, unknown> {
  const base = omitFrozenContactChannelsFromHomepage(value)
  const serialized = items.map(item => ({
    ...(item.rawExtra ? structuredClone(item.rawExtra) : {}),
    text: item.text.trim(),
    link_url: item.link_url.trim(),
  }))
  const data = isPlainObject(base.data) ? base.data : {}
  return {
    ...base,
    data: {
      ...data,
      top_ads: serialized,
      ...(livestream && {
        livestream: {
          ...(isPlainObject(data.livestream) ? data.livestream : {}),
          enabled: livestream.enabled,
          label: livestream.label.trim(),
          url: livestream.url.trim(),
        },
      }),
    },
  }
}

export function reorderTopAds(
  items: readonly TopAdItem[],
  fromIndex: number,
  toIndex: number
): TopAdItem[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length ||
    fromIndex === toIndex
  ) {
    return [...items]
  }
  const next = [...items]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

export function validateTopAds(
  items: readonly TopAdItem[],
  locale: AdminLocale = 'zh-CN'
): { ok: true } | { ok: false; error: string } {
  const isEn = locale === 'en'
  if (items.length > 20) {
    return {
      ok: false,
      error: isEn ? 'At most 20 top announcement banners are allowed.' : '顶栏公告条最多支持 20 条。',
    }
  }
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const text = (item.text || '').trim()
    const link = (item.link_url || '').trim()
    if (!text) {
      return {
        ok: false,
        error: isEn
          ? `Announcement #${i + 1} text cannot be empty.`
          : `第 ${i + 1} 条公告文案不能为空。`,
      }
    }
    if (text.length > 180) {
      return {
        ok: false,
        error: isEn
          ? `Announcement #${i + 1} text exceeds 180 characters.`
          : `第 ${i + 1} 条公告文案不能超过 180 字。`,
      }
    }
    if (ACTIVE_SCRIPT_PATTERN.test(text) || ACTIVE_SCRIPT_PATTERN.test(link)) {
      return {
        ok: false,
        error: isEn
          ? 'Active scripts or javascript: URLs are not allowed in store settings.'
          : '店铺配置不允许包含脚本标签或 javascript: 协议链接。',
      }
    }
    if (link && !isSafeStorefrontInternalHref(link)) {
      return {
        ok: false,
        error: isEn
          ? `Announcement #${i + 1} link must be a safe internal path (e.g. /collections/custom) or https://365d4u.com/... — external domains are ignored by the storefront.`
          : `第 ${i + 1} 条链接须为站内路径（如 /collections/custom）或 https://365d4u.com/...，前台不会渲染站外外链。`,
      }
    }
  }
  return { ok: true }
}

/**
 * Normalizes checkout payment settings (trimming method labels & preserving backward-compatible ocean defaults)
 * so validation and POST submission ALWAYS operate on the exact same canonical value (P2).
 */
export function normalizeStorePaymentSettings(
  settings: StorePaymentSettings
): StorePaymentSettings {
  const rawThreshold = Number(settings.ocean?.threshold)
  const threshold =
    Number.isFinite(rawThreshold) && rawThreshold > 0 && rawThreshold <= 1_000_000
      ? rawThreshold
      : 1000
  return {
    ...settings,
    methods: Array.isArray(settings.methods)
      ? settings.methods.map(method => ({
          ...method,
          label: typeof method.label === 'string' ? method.label.trim() : '',
        }))
      : [],
    ocean: {
      enabled: false,
      threshold,
      currency: 'usd',
    },
  }
}

/**
 * Validates checkout payment settings strictly matching backend `validatePaymentSettings` (P2-1):
 * must contain all 5 known payment methods exactly once, at least one enabled, trimmed labels 1-80 chars.
 * Returns the exact normalized settings object for submission so validation & POST never diverge.
 */
export function validateStorePaymentSettings(
  settings: StorePaymentSettings,
  locale: AdminLocale = 'zh-CN'
): { ok: true; normalized: StorePaymentSettings } | { ok: false; error: string } {
  const isEn = locale === 'en'
  const normalized = normalizeStorePaymentSettings(settings)
  if (
    !Array.isArray(normalized.methods) ||
    normalized.methods.length !== KNOWN_PAYMENT_METHOD_IDS.length ||
    new Set(normalized.methods.map(m => m.id)).size !== KNOWN_PAYMENT_METHOD_IDS.length ||
    normalized.methods.some(m => !(KNOWN_PAYMENT_METHOD_IDS as readonly string[]).includes(m.id))
  ) {
    return {
      ok: false,
      error: isEn
        ? 'Payment settings must include each of the 5 payment methods exactly once.'
        : '支付配置必须完整包含全部 5 种支付方式且不可重复。',
    }
  }
  if (!normalized.methods.some(m => m.enabled)) {
    return {
      ok: false,
      error: isEn ? 'Keep at least one payment method enabled.' : '请至少保持一种支付方式处于启用状态。',
    }
  }
  for (const method of normalized.methods) {
    if (typeof method.enabled !== 'boolean' || !method.label || method.label.length > 80) {
      return {
        ok: false,
        error: isEn ? 'Payment method label must be 1-80 characters.' : '支付方式名称需为 1–80 个字符。',
      }
    }
  }
  return { ok: true, normalized }
}

/**
 * Validates review blocked words explicitly without silent truncation (P2-1).
 */
export function validateBlockedWords(
  words: readonly string[],
  locale: AdminLocale = 'zh-CN'
): { ok: true; normalized: string[] } | { ok: false; error: string } {
  const isEn = locale === 'en'
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const raw of words) {
    const clean = raw.trim().toLowerCase()
    if (!clean) continue
    if (clean.length > 100) {
      return {
        ok: false,
        error: isEn
          ? 'Each blocked word must be 100 characters or fewer.'
          : '单个敏感词长度不能超过 100 个字符。',
      }
    }
    if (!seen.has(clean)) {
      seen.add(clean)
      normalized.push(clean)
    }
  }
  if (normalized.length > 200) {
    return {
      ok: false,
      error: isEn
        ? 'At most 200 blocked words are allowed.'
        : '敏感词屏蔽库最多允许 200 个词条，请删减后再保存。',
    }
  }
  return { ok: true, normalized }
}

export function normalizeBlockedWords(rawWords: readonly string[]): string[] {
  return [
    ...new Set(
      rawWords
        .map(w => w.trim().toLowerCase())
        .filter(w => w.length > 0 && w.length <= 100)
    ),
  ].slice(0, 200)
}

/**
 * Detects accidental pasting of masked placeholder strings (e.g. `********`, `••••••••`, `****1234`)
 * into payment gateway secret fields (P2-2).
 */
export function looksLikeMaskedSecret(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  if (/^[*•●▪·]+$/.test(trimmed)) return true
  if (/[*•●]{4,}/.test(trimmed)) return true
  return false
}
