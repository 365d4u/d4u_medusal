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
  type TrackingDeliveryStatus,
  type TrackingEntityType,
  type TrackingMode,
  type TrackingOrderType,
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

const SERVER_EVENT_SET = new Set<string>(SERVER_TRACKING_EVENTS)
const REPLAYABLE_STATUSES = new Set<TrackingOutboxStatus>([
  'failed',
  'partial_failed',
  'skipped_dry_run',
])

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
    search.set('offset', String(params.offset))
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
    search.set('offset', String(params.offset))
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
  if (!touch || typeof touch !== 'object') return []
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
    return err.message || fallback
  }
  if (err instanceof Error && err.message) {
    return err.message
  }
  return fallback
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'include',
    cache: 'no-store',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  })
  const payload = (await response.json().catch(() => null)) as
    | { code?: unknown; message?: unknown }
    | null
  if (!response.ok) {
    const code = typeof payload?.code === 'string' ? payload.code : undefined
    const message =
      typeof payload?.message === 'string' && payload.message.trim()
        ? payload.message.trim()
        : `HTTP ${response.status}`
    throw new TrackingApiError(message, response.status, code)
  }
  return payload as T
}

export const trackingApi = {
  getOverview(): Promise<AdminTrackingOverviewResponse> {
    return requestJson<AdminTrackingOverviewResponse>('/admin/tracking/overview')
  },
  listEvents(query: AdminTrackingEventsQuery = {}): Promise<AdminTrackingEventsResponse> {
    const qs = buildTrackingEventsQuery(query)
    return requestJson<AdminTrackingEventsResponse>(
      `/admin/tracking/events${qs ? `?${qs}` : ''}`
    )
  },
  getEvent(id: string): Promise<AdminTrackingEventResponse> {
    return requestJson<AdminTrackingEventResponse>(
      `/admin/tracking/events/${encodeURIComponent(id)}`
    )
  },
  dispatch(limit = DEFAULT_DISPATCH_LIMIT): Promise<AdminTrackingDispatchResponse> {
    return requestJson<AdminTrackingDispatchResponse>('/admin/tracking/dispatch', {
      method: 'POST',
      body: JSON.stringify({ limit }),
    })
  },
  replayEvent(id: string): Promise<AdminTrackingReplayResponse> {
    return requestJson<AdminTrackingReplayResponse>(
      `/admin/tracking/events/${encodeURIComponent(id)}/replay`,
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
    return requestJson<AdminTrackingAttributionsResponse>(
      `/admin/tracking/attributions${qs ? `?${qs}` : ''}`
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
    // Fall through to legacy copy path.
  }
  try {
    if (typeof document === 'undefined') return false
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}
