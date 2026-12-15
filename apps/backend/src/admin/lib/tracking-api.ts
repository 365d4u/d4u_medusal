import {
  SERVER_TRACKING_EVENTS,
  STORE_TRACKING_EVENTS,
  TRACKING_ADAPTERS,
  TRACKING_ENTITIES,
  TRACKING_EVENTS,
  TRACKING_MODES,
  TRACKING_ORDER_TYPES,
  TRACKING_PAYMENT_STAGES,
  TRACKING_STATUSES,
  type AdminTrackingAttributionsQuery,
  type AdminTrackingAttributionsResponse,
  type AdminTrackingDispatchResponse,
  type AdminTrackingEventResponse,
  type AdminTrackingEventsQuery,
  type AdminTrackingEventsResponse,
  type AdminTrackingOverviewResponse,
  type AdminTrackingReplayResponse,
  type AttributionTouch,
  type StandardTrackingEventName,
  type TrackingAdapterName,
  type TrackingAttributionRecord,
  type TrackingDeliveryLog,
  type TrackingDeliveryStatus,
  type TrackingEntityType,
  type TrackingMode,
  type TrackingOrderType,
  type TrackingOutboxEvent,
  type TrackingOutboxStatus,
  type TrackingPaymentStage,
} from '../../shared/contracts/tracking'
import { getIntlLocale, translateAdmin } from './admin-i18n'
import type { StaffGrant } from './staff-iam'

export {
  SERVER_TRACKING_EVENTS,
  STORE_TRACKING_EVENTS,
  TRACKING_ADAPTERS,
  TRACKING_ENTITIES,
  TRACKING_EVENTS,
  TRACKING_MODES,
  TRACKING_ORDER_TYPES,
  TRACKING_PAYMENT_STAGES,
  TRACKING_STATUSES,
}

export type SemanticBadgeColor = 'green' | 'orange' | 'red' | 'blue' | 'purple' | 'grey'

export const TRACKING_DELIVERY_STATUSES: readonly TrackingDeliveryStatus[] = [
  'sent',
  'partial_failed',
  'failed',
  'skipped_dry_run',
  'not_supported_by_platform',
] as const

export const TRACKING_EVENT_SOURCES = ['server', 'web', 'app'] as const
export type TrackingEventSource = (typeof TRACKING_EVENT_SOURCES)[number]

export const DEFAULT_TRACKING_PAGE_LIMIT = 25
export const DEFAULT_DISPATCH_LIMIT = 25
export const MAX_TRACKING_OFFSET = 1_000_000

export const TRACKING_MODE_COLOR: Record<TrackingMode, SemanticBadgeColor> = {
  dry_run: 'orange',
  test: 'blue',
  production: 'green',
}

export const TRACKING_STATUS_COLOR: Record<TrackingOutboxStatus, SemanticBadgeColor> = {
  pending: 'blue',
  sent: 'green',
  partial_failed: 'orange',
  failed: 'red',
  skipped_dry_run: 'grey',
}

export const TRACKING_DELIVERY_STATUS_COLOR: Record<TrackingDeliveryStatus, SemanticBadgeColor> = {
  sent: 'green',
  partial_failed: 'orange',
  failed: 'red',
  skipped_dry_run: 'grey',
  not_supported_by_platform: 'purple',
}

export const TRACKING_ORDER_TYPE_COLOR: Record<TrackingOrderType, SemanticBadgeColor> = {
  standard: 'blue',
  custom: 'purple',
  invoice: 'orange',
}

export const TRACKING_SOURCE_COLOR: Record<TrackingEventSource, SemanticBadgeColor> = {
  server: 'green',
  web: 'blue',
  app: 'purple',
}

export const TRACKING_ENTITY_COLOR: Record<TrackingEntityType, SemanticBadgeColor> = {
  order: 'green',
  custom_order: 'purple',
  invoice: 'orange',
  cart: 'blue',
  customer: 'blue',
  session: 'grey',
}

export type AttributionProtectionKind =
  | 'crm_locked'
  | 'source_locked'
  | 'session_first_touch_locked'
  | 'unlocked'

export const TRACKING_BLOCKED_READINESS_REASONS = [
  'dry_run_config_warnings',
  'no_adapters',
  'missing_test_code',
  'config_warnings',
] as const

export type TrackingBlockedReadinessReason = (typeof TRACKING_BLOCKED_READINESS_REASONS)[number]

export type TrackingChannelReadiness =
  | { ready: true; reason: 'dry_run_local' | 'test_ready' | 'production_ready' }
  | { ready: false; reason: TrackingBlockedReadinessReason }

export interface TouchAdHierarchy {
  adId: string | null
  adsetId: string | null
  campaignId: string | null
}

export interface AttributionAdHierarchyGroups {
  first: TouchAdHierarchy | null
  last: TouchAdHierarchy | null
}

export interface TrackingPaginationState {
  start: number
  end: number
  hasPrev: boolean
  hasNext: boolean
  nextOffset: number
  prevOffset: number
  hitOffsetCap: boolean
}

const SERVER_EVENT_SET = new Set<string>(SERVER_TRACKING_EVENTS)
const REPLAYABLE_STATUSES = new Set<TrackingOutboxStatus>([
  'failed',
  'partial_failed',
  'skipped_dry_run',
])

const MODE_SET = new Set<string>(TRACKING_MODES)
const STATUS_SET = new Set<string>(TRACKING_STATUSES)
const DELIVERY_STATUS_SET = new Set<string>(TRACKING_DELIVERY_STATUSES)
const EVENT_NAME_SET = new Set<string>(TRACKING_EVENTS)
const ENTITY_SET = new Set<string>(TRACKING_ENTITIES)
const ORDER_TYPE_SET = new Set<string>(TRACKING_ORDER_TYPES)
const PAYMENT_STAGE_SET = new Set<string>(TRACKING_PAYMENT_STAGES)
const ADAPTER_SET = new Set<string>(TRACKING_ADAPTERS)
const SOURCE_SET = new Set<string>(TRACKING_EVENT_SOURCES)

export const KNOWN_TRACKING_WARNING_KEYS = [
  'dryRunOnly',
  'productionRealConversions',
  'invalidDestinationIds',
  'invalidApiBaseUrl',
  'invalidMode',
  'zernioEnabledRequired',
  'missingApiKey',
  'missingProfileId',
  'missingTestCode',
  'productionOriginRequired',
] as const

const KNOWN_WARNING_MAP: Record<string, (typeof KNOWN_TRACKING_WARNING_KEYS)[number]> = {
  'Dry run only. No network delivery.': 'dryRunOnly',
  'Production mode can send real conversions.': 'productionRealConversions',
  'Invalid ANALYTICS_ZERNIO_DESTINATION_IDS': 'invalidDestinationIds',
  'Invalid ANALYTICS_ZERNIO_API_BASE_URL': 'invalidApiBaseUrl',
  'Invalid ANALYTICS_ZERNIO_MODE': 'invalidMode',
  'ANALYTICS_ZERNIO_ENABLED must be true': 'zernioEnabledRequired',
  'Missing ANALYTICS_ZERNIO_API_KEY': 'missingApiKey',
  'Missing ANALYTICS_ZERNIO_PROFILE_ID': 'missingProfileId',
  'Missing ANALYTICS_ZERNIO_TEST_CODE': 'missingTestCode',
  'Production requires NODE_ENV=production and an allowed storefront origin':
    'productionOriginRequired',
}

export class TrackingApiError extends Error {
  status: number
  code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'TrackingApiError'
    this.status = status
    this.code = code
  }
}

export function isAuthOrAccessError(err: unknown): boolean {
  return (
    err instanceof TrackingApiError &&
    (err.status === 401 ||
      err.status === 403 ||
      err.code === 'AUTH_REQUIRED' ||
      err.code === 'FORBIDDEN')
  )
}

export function canPerformTrackingWrite(grant: StaffGrant | null | undefined): boolean {
  return grant?.enabled === true && grant?.super_admin === true
}

export function isEventReplayable(status: TrackingOutboxStatus): boolean {
  return REPLAYABLE_STATUSES.has(status)
}

export function isAuthoritativeEvent(
  eventName: StandardTrackingEventName,
  source: TrackingEventSource
): boolean {
  return source === 'server' || SERVER_EVENT_SET.has(eventName)
}

const INFORMATIONAL_MODE_WARNINGS = new Set<string>([
  'Dry run only. No network delivery.',
  'Production mode can send real conversions.',
])

const SESSION_MUTABLE_LAST_TOUCH_ENTITIES = new Set<TrackingEntityType>(['session', 'cart'])

export function getBlockingTrackingWarnings(warnings: readonly string[]): string[] {
  return warnings.filter(warning => !INFORMATIONAL_MODE_WARNINGS.has(warning.trim()))
}

export function getAttributionProtectionKind(
  record: Pick<TrackingAttributionRecord, 'entity_type' | 'source_locked' | 'crm_contact_id'>
): AttributionProtectionKind {
  if (typeof record.crm_contact_id === 'string' && record.crm_contact_id.trim().length > 0) {
    return 'crm_locked'
  }
  if (record.source_locked === true) {
    return SESSION_MUTABLE_LAST_TOUCH_ENTITIES.has(record.entity_type)
      ? 'session_first_touch_locked'
      : 'source_locked'
  }
  return 'unlocked'
}

export function evaluateTrackingChannelReadiness(
  overview: AdminTrackingOverviewResponse
): TrackingChannelReadiness {
  const blockingWarnings = getBlockingTrackingWarnings(overview.warnings)
  if (overview.mode === 'dry_run') {
    if (blockingWarnings.length > 0) {
      return { ready: false, reason: 'dry_run_config_warnings' }
    }
    return { ready: true, reason: 'dry_run_local' }
  }
  if (overview.enabled_adapters.length === 0) {
    return { ready: false, reason: 'no_adapters' }
  }
  if (overview.mode === 'test') {
    if (!overview.test_code_configured) {
      return { ready: false, reason: 'missing_test_code' }
    }
    if (blockingWarnings.length > 0) {
      return { ready: false, reason: 'config_warnings' }
    }
    return { ready: true, reason: 'test_ready' }
  }
  if (blockingWarnings.length > 0) {
    return { ready: false, reason: 'config_warnings' }
  }
  return { ready: true, reason: 'production_ready' }
}

function cleanOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function normalizeTouchAdHierarchy(
  touch: AttributionTouch | null | undefined,
  fallbackAdId?: string | null,
  fallbackAdsetId?: string | null,
  fallbackCampaignId?: string | null
): TouchAdHierarchy | null {
  const adId = cleanOptionalString(touch?.ad_id) ?? cleanOptionalString(fallbackAdId)
  const adsetId = cleanOptionalString(touch?.adset_id) ?? cleanOptionalString(fallbackAdsetId)
  const campaignId =
    cleanOptionalString(touch?.campaign_id) ?? cleanOptionalString(fallbackCampaignId)
  if (!adId && !adsetId && !campaignId) return null
  return { adId, adsetId, campaignId }
}

export function extractTouchAdHierarchy(
  record: Pick<
    TrackingAttributionRecord,
    | 'first_touch_json'
    | 'last_touch_json'
    | 'first_ad_id'
    | 'last_ad_id'
    | 'last_adset_id'
    | 'last_campaign_id'
  >
): AttributionAdHierarchyGroups {
  // Never stitch first-touch ad_id with last-touch adset_id / campaign_id.
  const first = normalizeTouchAdHierarchy(record.first_touch_json, record.first_ad_id, null, null)
  const last = normalizeTouchAdHierarchy(
    record.last_touch_json,
    record.last_ad_id,
    record.last_adset_id,
    record.last_campaign_id
  )
  return { first, last }
}

export function clampTrackingOffset(
  offset: number,
  count: number,
  limit = DEFAULT_TRACKING_PAGE_LIMIT
): number {
  const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? limit : DEFAULT_TRACKING_PAGE_LIMIT
  const safeOffset = Number.isSafeInteger(offset) && offset > 0 ? offset : 0
  if (!Number.isSafeInteger(count) || count <= 0) return 0
  const maxAllowedPageStart = Math.min(
    Math.floor((count - 1) / safeLimit) * safeLimit,
    MAX_TRACKING_OFFSET
  )
  if (safeOffset >= count) {
    return maxAllowedPageStart
  }
  return Math.min(safeOffset, MAX_TRACKING_OFFSET)
}

export function getTrackingPaginationState(
  offset: number,
  rowCount: number,
  totalCount: number,
  limit = DEFAULT_TRACKING_PAGE_LIMIT
): TrackingPaginationState {
  const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? limit : DEFAULT_TRACKING_PAGE_LIMIT
  const safeOffset = Number.isSafeInteger(offset) && offset > 0 ? offset : 0
  const safeTotal = Number.isSafeInteger(totalCount) && totalCount > 0 ? totalCount : 0
  const safeRows = Number.isSafeInteger(rowCount) && rowCount > 0 ? rowCount : 0

  const start = safeTotal === 0 || safeRows === 0 ? 0 : safeOffset + 1
  const end = safeTotal === 0 || safeRows === 0 ? 0 : Math.min(safeOffset + safeRows, safeTotal)
  const nextOffset = safeOffset + safeLimit
  const hasMoreRecords = nextOffset < safeTotal
  const hasNext = hasMoreRecords && nextOffset <= MAX_TRACKING_OFFSET
  const hitOffsetCap = hasMoreRecords && nextOffset > MAX_TRACKING_OFFSET

  return {
    start,
    end,
    hasPrev: safeOffset > 0,
    hasNext,
    nextOffset,
    prevOffset: Math.max(0, safeOffset - safeLimit),
    hitOffsetCap,
  }
}

export function localizeTrackingWarning(warning: string, locale?: string | null): string {
  const trimmed = warning.trim()
  const knownKey = KNOWN_WARNING_MAP[trimmed]
  if (knownKey) {
    return translateAdmin(`d4u.tracking.warnings.${knownKey}`, undefined, locale)
  }
  return translateAdmin('d4u.tracking.warnings.unknownDiagnostic', { message: trimmed }, locale)
}

export function getTrackingModeLabel(mode: TrackingMode, locale?: string | null): string {
  return translateAdmin(`d4u.tracking.modes.${mode}.badge`, undefined, locale)
}

export function getTrackingStatusLabel(status: TrackingOutboxStatus, locale?: string | null): string {
  return translateAdmin(`d4u.tracking.statuses.${status}`, undefined, locale)
}

export function getTrackingDeliveryStatusLabel(
  status: TrackingDeliveryStatus,
  locale?: string | null
): string {
  return translateAdmin(`d4u.tracking.deliveryStatuses.${status}`, undefined, locale)
}

export function getTrackingEventNameLabel(
  eventName: StandardTrackingEventName,
  locale?: string | null
): string {
  return translateAdmin(`d4u.tracking.eventNames.${eventName}`, undefined, locale)
}

export function getTrackingOrderTypeLabel(
  orderType: TrackingOrderType,
  locale?: string | null
): string {
  return translateAdmin(`d4u.tracking.orderTypes.${orderType}`, undefined, locale)
}

export function getTrackingPaymentStageLabel(
  stage: TrackingPaymentStage,
  locale?: string | null
): string {
  return translateAdmin(`d4u.tracking.paymentStages.${stage}`, undefined, locale)
}

export function getTrackingEntityLabel(
  entityType: TrackingEntityType,
  locale?: string | null
): string {
  return translateAdmin(`d4u.tracking.entities.${entityType}`, undefined, locale)
}

export function getTrackingAdapterLabel(
  adapter: TrackingAdapterName,
  locale?: string | null
): string {
  return translateAdmin(`d4u.tracking.adapters.${adapter}`, undefined, locale)
}

export function getTrackingSourceLabel(
  source: TrackingEventSource,
  locale?: string | null
): string {
  return translateAdmin(`d4u.tracking.sources.${source}`, undefined, locale)
}

export function validateTrackingTextFilter(
  raw: string,
  kind: 'text' | 'id',
  locale?: string | null
): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length > 200) {
    return translateAdmin('d4u.tracking.errors.filterTooLong', undefined, locale)
  }
  if (/[\x00-\x1f\x7f-\x9f@]/.test(trimmed)) {
    return translateAdmin('d4u.tracking.errors.filterInvalidChars', undefined, locale)
  }
  if (kind === 'id' && !/^[\w.:-]+$/.test(trimmed)) {
    return translateAdmin('d4u.tracking.errors.filterInvalidId', undefined, locale)
  }
  return null
}

export function buildTrackingEventsQuery(params: AdminTrackingEventsQuery): string {
  const search = new URLSearchParams()
  if (params.status) search.set('status', params.status)
  if (params.event_name) search.set('event_name', params.event_name)
  if (params.order_type) search.set('order_type', params.order_type)
  const q = params.q?.trim()
  if (q) search.set('q', q)
  if (typeof params.limit === 'number' && Number.isSafeInteger(params.limit)) {
    search.set('limit', String(params.limit))
  }
  if (typeof params.offset === 'number' && Number.isSafeInteger(params.offset)) {
    search.set('offset', String(Math.min(Math.max(0, params.offset), MAX_TRACKING_OFFSET)))
  }
  return search.toString()
}

export function buildTrackingAttributionsQuery(params: AdminTrackingAttributionsQuery): string {
  const search = new URLSearchParams()
  if (params.entity_type) search.set('entity_type', params.entity_type)
  const entityId = params.entity_id?.trim()
  if (entityId) search.set('entity_id', entityId)
  const adId = params.ad_id?.trim()
  if (adId) search.set('ad_id', adId)
  const utmSource = params.utm_source?.trim()
  if (utmSource) search.set('utm_source', utmSource)
  if (typeof params.limit === 'number' && Number.isSafeInteger(params.limit)) {
    search.set('limit', String(params.limit))
  }
  if (typeof params.offset === 'number' && Number.isSafeInteger(params.offset)) {
    search.set('offset', String(Math.min(Math.max(0, params.offset), MAX_TRACKING_OFFSET)))
  }
  return search.toString()
}

export function formatTrackingAmount(
  valueCents: number | null | undefined,
  currency: string | null | undefined,
  locale?: string | null
): string {
  if (typeof valueCents !== 'number' || !Number.isFinite(valueCents)) return '—'
  const major = valueCents / 100
  const code = (currency || 'USD').trim().toUpperCase()
  try {
    return new Intl.NumberFormat(getIntlLocale(locale), {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(major)
  } catch {
    return `${code} ${major.toFixed(2)}`
  }
}

export function formatSuccessRate(rate: number | null | undefined, locale?: string | null): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '—'
  try {
    return new Intl.NumberFormat(getIntlLocale(locale), {
      style: 'percent',
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(rate)
  } catch {
    return `${(rate * 100).toFixed(1)}%`
  }
}

export function formatTrackingDateTime(
  value: string | null | undefined,
  locale?: string | null
): string {
  if (!value) return '—'
  const ts = Date.parse(value)
  if (!Number.isFinite(ts)) return '—'
  try {
    return new Intl.DateTimeFormat(getIntlLocale(locale), {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(ts))
  } catch {
    return new Date(ts).toISOString().slice(0, 19).replace('T', ' ')
  }
}

export function formatDurationMs(durationMs: number | null | undefined): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return '—'
  if (durationMs < 1000) return `${Math.round(durationMs)} ms`
  return `${(durationMs / 1000).toFixed(2)} s`
}

export function formatJsonPretty(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2)
  } catch {
    return '{}'
  }
}

export function collectClickIds(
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

export function touchEntries(touch: AttributionTouch | null | undefined): Array<[string, string]> {
  if (!touch || typeof touch !== 'object' || Array.isArray(touch)) return []
  return Object.entries(touch).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0
  )
}

export function mapTrackingErrorMessage(
  err: unknown,
  fallback: string,
  locale?: string | null
): string {
  if (err instanceof TrackingApiError) {
    if (err.code === 'INVALID_RESPONSE') {
      return translateAdmin('d4u.tracking.errors.invalidResponse', undefined, locale)
    }
    if (err.status === 401 || err.code === 'AUTH_REQUIRED') {
      return translateAdmin('d4u.tracking.errors.authRequired', undefined, locale)
    }
    if (err.status === 403 || err.code === 'FORBIDDEN') {
      return translateAdmin('d4u.tracking.errors.forbidden', undefined, locale)
    }
    if (err.status === 404 || err.code === 'EVENT_NOT_FOUND') {
      return translateAdmin('d4u.tracking.errors.eventNotFound', undefined, locale)
    }
    if (err.status === 409 || err.code === 'EVENT_NOT_REPLAYABLE') {
      return translateAdmin('d4u.tracking.errors.eventNotReplayable', undefined, locale)
    }
    if (err.status === 400 || err.code === 'INVALID_TRACKING_INPUT') {
      return translateAdmin('d4u.tracking.errors.invalidInput', undefined, locale)
    }
    if (err.status === 503) {
      return translateAdmin('d4u.tracking.errors.serviceUnavailable', undefined, locale)
    }
    if (err.message) {
      return translateAdmin(
        'd4u.tracking.errors.unknownWithDetail',
        { fallback, detail: err.message },
        locale
      )
    }
    return fallback
  }
  if (err instanceof TypeError) {
    return translateAdmin('d4u.tracking.errors.networkError', undefined, locale)
  }
  if (err instanceof Error && err.message) {
    if (/failed to fetch|networkerror|load failed|network request failed/i.test(err.message)) {
      return translateAdmin('d4u.tracking.errors.networkError', undefined, locale)
    }
    return translateAdmin(
      'd4u.tracking.errors.unknownWithDetail',
      { fallback, detail: err.message },
      locale
    )
  }
  return fallback
}

// --- Runtime 2xx response structure validators (P2-8) ---

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value))
}

function invalidResponse(status: number, reason: string): never {
  throw new TrackingApiError(`Invalid response payload: ${reason}`, status, 'INVALID_RESPONSE')
}

function validateTrackingItem(raw: unknown, status: number): void {
  if (!isPlainRecord(raw)) invalidResponse(status, 'payload_json.items[]')
  if (!isNonEmptyString(raw.item_id)) invalidResponse(status, 'payload_json.items[].item_id')
  if (!isNonNegativeInt(raw.quantity)) invalidResponse(status, 'payload_json.items[].quantity')
  if (raw.sku !== undefined && !isNullableString(raw.sku)) {
    invalidResponse(status, 'payload_json.items[].sku')
  }
  if (raw.price_cents !== undefined && !isNullableNumber(raw.price_cents)) {
    invalidResponse(status, 'payload_json.items[].price_cents')
  }
}

function validateAttributionTouchObject(raw: unknown, status: number, label: string): void {
  if (raw === null || raw === undefined) return
  if (!isPlainRecord(raw)) invalidResponse(status, label)
  for (const [key, value] of Object.entries(raw)) {
    if (value !== null && value !== undefined && typeof value !== 'string') {
      invalidResponse(status, `${label}.${key}`)
    }
  }
}

function validatePayloadAttribution(raw: unknown, status: number): void {
  if (raw === undefined) return
  if (!isPlainRecord(raw)) invalidResponse(status, 'payload_json.attribution')
  for (const key of ['anonymous_id', 'crm_contact_id', 'zernio_visitor_id'] as const) {
    if (raw[key] !== undefined && !isNullableString(raw[key])) {
      invalidResponse(status, `payload_json.attribution.${key}`)
    }
  }
  validateAttributionTouchObject(raw.first_touch, status, 'payload_json.attribution.first_touch')
  validateAttributionTouchObject(raw.last_touch, status, 'payload_json.attribution.last_touch')
}

function validatePayloadMetadata(raw: unknown, status: number): void {
  if (raw === undefined) return
  if (!isPlainRecord(raw)) invalidResponse(status, 'payload_json.metadata')
  for (const [key, value] of Object.entries(raw)) {
    if (value !== null && value !== undefined && typeof value !== 'string') {
      invalidResponse(status, `payload_json.metadata.${key}`)
    }
  }
}

const ATTRIBUTION_NULLABLE_STRING_FIELDS = [
  'customer_id',
  'anonymous_id',
  'crm_contact_id',
  'zernio_visitor_id',
  'first_utm_source',
  'first_utm_campaign',
  'first_ad_id',
  'last_utm_source',
  'last_utm_medium',
  'last_utm_campaign',
  'last_ad_id',
  'last_adset_id',
  'last_campaign_id',
  'fbclid',
  'gclid',
  'ttclid',
  'fbp',
  'fbc',
] as const

function validateOutboxEvent(raw: unknown, status: number): TrackingOutboxEvent {
  if (!isPlainRecord(raw)) invalidResponse(status, 'event')
  if (!isNonEmptyString(raw.id) || !isNonEmptyString(raw.event_id)) {
    invalidResponse(status, 'event identifiers')
  }
  if (typeof raw.event_name !== 'string' || !EVENT_NAME_SET.has(raw.event_name)) {
    invalidResponse(status, 'event_name')
  }
  if (typeof raw.source !== 'string' || !SOURCE_SET.has(raw.source)) {
    invalidResponse(status, 'source')
  }
  if (typeof raw.entity_type !== 'string' || !ENTITY_SET.has(raw.entity_type)) {
    invalidResponse(status, 'entity_type')
  }
  if (!isNonEmptyString(raw.entity_id)) {
    invalidResponse(status, 'entity_id')
  }
  if (typeof raw.status !== 'string' || !STATUS_SET.has(raw.status)) {
    invalidResponse(status, 'status')
  }
  if (
    raw.order_type !== null &&
    (typeof raw.order_type !== 'string' || !ORDER_TYPE_SET.has(raw.order_type))
  ) {
    invalidResponse(status, 'order_type')
  }
  if (
    raw.payment_stage !== null &&
    (typeof raw.payment_stage !== 'string' || !PAYMENT_STAGE_SET.has(raw.payment_stage))
  ) {
    invalidResponse(status, 'payment_stage')
  }
  if (!isNullableString(raw.customer_id) || !isNullableString(raw.currency)) {
    invalidResponse(status, 'customer_id/currency')
  }
  if (!isNullableNumber(raw.value_cents)) {
    invalidResponse(status, 'value_cents')
  }
  if (!isNonNegativeInt(raw.retry_count) || !isNonNegativeInt(raw.max_retries)) {
    invalidResponse(status, 'retry counters')
  }
  if (
    !isNullableString(raw.last_error) ||
    !isNullableString(raw.next_retry_at) ||
    !isNullableString(raw.dispatched_at)
  ) {
    invalidResponse(status, 'nullable fields')
  }
  if (typeof raw.created_at !== 'string' || typeof raw.updated_at !== 'string') {
    invalidResponse(status, 'timestamps')
  }
  if (!isPlainRecord(raw.payload_json)) {
    invalidResponse(status, 'payload_json')
  }
  const payload = raw.payload_json
  if (payload.event_time !== undefined && !isNullableString(payload.event_time)) {
    invalidResponse(status, 'payload_json.event_time')
  }
  if (!Array.isArray(payload.items)) {
    invalidResponse(status, 'payload_json.items')
  }
  for (const item of payload.items) {
    validateTrackingItem(item, status)
  }
  validatePayloadMetadata(payload.metadata, status)
  validatePayloadAttribution(payload.attribution, status)
  return raw as unknown as TrackingOutboxEvent
}

function validateDeliveryLog(raw: unknown, status: number): TrackingDeliveryLog {
  if (!isPlainRecord(raw)) invalidResponse(status, 'delivery log')
  if (
    !isNonEmptyString(raw.id) ||
    !isNonEmptyString(raw.event_id) ||
    (raw.outbox_event_id !== undefined && !isNullableString(raw.outbox_event_id))
  ) {
    invalidResponse(status, 'delivery identifiers')
  }
  if (typeof raw.adapter !== 'string' || !ADAPTER_SET.has(raw.adapter)) {
    invalidResponse(status, 'delivery adapter')
  }
  if (typeof raw.mode !== 'string' || !MODE_SET.has(raw.mode)) {
    invalidResponse(status, 'delivery mode')
  }
  if (typeof raw.status !== 'string' || !DELIVERY_STATUS_SET.has(raw.status)) {
    invalidResponse(status, 'delivery status')
  }
  if (!isNullableNumber(raw.http_status) || !isNullableString(raw.error_message)) {
    invalidResponse(status, 'delivery http_status/error_message')
  }
  if (typeof raw.duration_ms !== 'number' || !Number.isFinite(raw.duration_ms)) {
    invalidResponse(status, 'delivery duration_ms')
  }
  if (!isPlainRecord(raw.request_summary_json) || !isPlainRecord(raw.response_summary_json)) {
    invalidResponse(status, 'delivery summaries')
  }
  if (typeof raw.created_at !== 'string') {
    invalidResponse(status, 'delivery created_at')
  }
  return raw as unknown as TrackingDeliveryLog
}

function validateAttributionRecord(raw: unknown, status: number): TrackingAttributionRecord {
  if (!isPlainRecord(raw)) invalidResponse(status, 'attribution')
  if (!isNonEmptyString(raw.id) || !isNonEmptyString(raw.entity_id)) {
    invalidResponse(status, 'attribution identifiers')
  }
  if (typeof raw.entity_type !== 'string' || !ENTITY_SET.has(raw.entity_type)) {
    invalidResponse(status, 'attribution entity_type')
  }
  if (typeof raw.source_locked !== 'boolean') {
    invalidResponse(status, 'attribution source_locked')
  }
  for (const field of ATTRIBUTION_NULLABLE_STRING_FIELDS) {
    if (!isNullableString(raw[field])) {
      invalidResponse(status, `attribution.${field}`)
    }
  }
  validateAttributionTouchObject(raw.first_touch_json, status, 'first_touch_json')
  validateAttributionTouchObject(raw.last_touch_json, status, 'last_touch_json')
  if (typeof raw.created_at !== 'string' || typeof raw.updated_at !== 'string') {
    invalidResponse(status, 'attribution timestamps')
  }
  return raw as unknown as TrackingAttributionRecord
}

export function validateOverviewResponse(
  raw: unknown,
  status = 200
): AdminTrackingOverviewResponse {
  if (!isPlainRecord(raw)) invalidResponse(status, 'overview object')
  if (typeof raw.mode !== 'string' || !MODE_SET.has(raw.mode)) {
    invalidResponse(status, 'overview.mode')
  }
  if (
    !Array.isArray(raw.enabled_adapters) ||
    !raw.enabled_adapters.every(a => typeof a === 'string' && ADAPTER_SET.has(a))
  ) {
    invalidResponse(status, 'overview.enabled_adapters')
  }
  if (typeof raw.test_code_configured !== 'boolean') {
    invalidResponse(status, 'overview.test_code_configured')
  }
  if (!isNullableNumber(raw.success_rate_24h)) {
    invalidResponse(status, 'overview.success_rate_24h')
  }
  if (!isPlainRecord(raw.counts)) {
    invalidResponse(status, 'overview.counts')
  }
  for (const key of TRACKING_STATUSES) {
    if (!isNonNegativeInt(raw.counts[key])) {
      invalidResponse(status, `overview.counts.${key}`)
    }
  }
  if (!Array.isArray(raw.warnings) || !raw.warnings.every(w => typeof w === 'string')) {
    invalidResponse(status, 'overview.warnings')
  }
  return raw as unknown as AdminTrackingOverviewResponse
}

export function validateEventsResponse(
  raw: unknown,
  status = 200
): AdminTrackingEventsResponse {
  if (!isPlainRecord(raw)) invalidResponse(status, 'events response')
  if (
    !Array.isArray(raw.events) ||
    !isNonNegativeInt(raw.count) ||
    !isNonNegativeInt(raw.limit) ||
    !isNonNegativeInt(raw.offset)
  ) {
    invalidResponse(status, 'events pagination')
  }
  const events = raw.events.map(item => validateOutboxEvent(item, status))
  return {
    events,
    count: raw.count,
    limit: raw.limit,
    offset: raw.offset,
  }
}

export function validateEventDetailResponse(
  raw: unknown,
  status = 200
): AdminTrackingEventResponse {
  if (!isPlainRecord(raw)) invalidResponse(status, 'event detail response')
  if (!Array.isArray(raw.deliveries)) {
    invalidResponse(status, 'deliveries')
  }
  return {
    event: validateOutboxEvent(raw.event, status),
    deliveries: raw.deliveries.map(item => validateDeliveryLog(item, status)),
  }
}

export function validateAttributionsResponse(
  raw: unknown,
  status = 200
): AdminTrackingAttributionsResponse {
  if (!isPlainRecord(raw)) invalidResponse(status, 'attributions response')
  if (
    !Array.isArray(raw.attributions) ||
    !isNonNegativeInt(raw.count) ||
    !isNonNegativeInt(raw.limit) ||
    !isNonNegativeInt(raw.offset)
  ) {
    invalidResponse(status, 'attributions pagination')
  }
  const attributions = raw.attributions.map(item => validateAttributionRecord(item, status))
  return {
    attributions,
    count: raw.count,
    limit: raw.limit,
    offset: raw.offset,
  }
}

export function validateDispatchResponse(
  raw: unknown,
  status = 200
): AdminTrackingDispatchResponse {
  if (!isPlainRecord(raw) || !isNonNegativeInt(raw.processed)) {
    invalidResponse(status, 'dispatch response')
  }
  return { processed: raw.processed }
}

export function validateReplayResponse(
  raw: unknown,
  status = 200
): AdminTrackingReplayResponse {
  if (!isPlainRecord(raw) || !isNonNegativeInt(raw.processed) || !isNonEmptyString(raw.event_id)) {
    invalidResponse(status, 'replay response')
  }
  return { processed: raw.processed, event_id: raw.event_id }
}

async function requestJson<T>(
  path: string,
  validate: (raw: unknown, status: number) => T,
  init?: RequestInit
): Promise<T> {
  const response = await fetch(path, {
    credentials: 'include',
    cache: 'no-store',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  })
  let parsed: unknown = null
  let parseFailed = false
  try {
    parsed = await response.json()
  } catch {
    parseFailed = true
  }
  if (!response.ok) {
    const payload = isPlainRecord(parsed) ? parsed : null
    const code = typeof payload?.code === 'string' ? payload.code : undefined
    const message =
      typeof payload?.message === 'string' && payload.message.trim()
        ? payload.message.trim()
        : `HTTP ${response.status}`
    throw new TrackingApiError(message, response.status, code)
  }
  if (parseFailed) {
    invalidResponse(response.status, 'malformed JSON')
  }
  return validate(parsed, response.status)
}

export const trackingApi = {
  getOverview(): Promise<AdminTrackingOverviewResponse> {
    return requestJson('/admin/tracking/overview', validateOverviewResponse)
  },
  listEvents(query: AdminTrackingEventsQuery = {}): Promise<AdminTrackingEventsResponse> {
    const qs = buildTrackingEventsQuery(query)
    return requestJson(`/admin/tracking/events${qs ? `?${qs}` : ''}`, validateEventsResponse)
  },
  getEvent(id: string): Promise<AdminTrackingEventResponse> {
    return requestJson(
      `/admin/tracking/events/${encodeURIComponent(id)}`,
      validateEventDetailResponse
    )
  },
  dispatch(limit = DEFAULT_DISPATCH_LIMIT): Promise<AdminTrackingDispatchResponse> {
    return requestJson('/admin/tracking/dispatch', validateDispatchResponse, {
      method: 'POST',
      body: JSON.stringify({ limit }),
    })
  },
  replayEvent(id: string): Promise<AdminTrackingReplayResponse> {
    return requestJson(
      `/admin/tracking/events/${encodeURIComponent(id)}/replay`,
      validateReplayResponse,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    )
  },
  listAttributions(
    query: AdminTrackingAttributionsQuery = {}
  ): Promise<AdminTrackingAttributionsResponse> {
    const qs = buildTrackingAttributionsQuery(query)
    return requestJson(
      `/admin/tracking/attributions${qs ? `?${qs}` : ''}`,
      validateAttributionsResponse
    )
  },
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to temporary textarea copy path.
  }
  if (typeof document === 'undefined' || !document.body) return false
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.readOnly = true
  textarea.setAttribute('aria-hidden', 'true')
  textarea.setAttribute('data-d4u-copy-fallback', 'true')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  textarea.style.top = '0'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  try {
    textarea.focus()
    textarea.select()
    return document.execCommand('copy') === true
  } catch {
    return false
  } finally {
    if (textarea.parentNode) {
      textarea.parentNode.removeChild(textarea)
    }
    try {
      previousFocus?.focus?.()
    } catch {
      // Ignore focus restoration failures when previous element detached.
    }
  }
}
