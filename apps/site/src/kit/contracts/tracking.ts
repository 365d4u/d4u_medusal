import type { PublishedTrackingRule, TrackingRuleQuery } from './tracking-rules'
import { z } from 'zod'

function isUnifiedInvoiceToken(token: unknown): boolean {
  if (typeof token !== 'string') return false
  const match =
    /^inv_([a-z0-9]{1,11})\.[A-Za-z0-9_-]{24}$/.exec(token) ??
    /^irt_([a-z0-9]{1,11})\.[0-9]{10}\.[A-Za-z0-9_-]{24}$/.exec(token)
  if (!match) return false
  const id = Number.parseInt(match[1], 36)
  return Number.isSafeInteger(id) && id > 0 && id.toString(36) === match[1]
}

export const STORE_TRACKING_EVENTS = [
  'page_view','view_item','search','add_to_wishlist','contact','open_contact_widget','lead','add_to_cart','begin_checkout','add_payment_info','payment_card_viewed',
] as const
export type ContactWidgetAction = 'widget_open' | 'more_options'
export const CONTACT_PLACEMENTS = [
  'floating_contact_widget','mobile_chat_drawer','pdp_custom_cta','contact_page','livestream_widget','header_footer',
  'custom365d_notice','policy','login_help','checkout_help','account_chat_history','sms_consent','editorial_help',
  'faq','custom_process','about','trade_in','header_contact','mobile_header_contact','footer_social','footer_contact',
  'pdp_custom_quote','pdp_custom_how_to_start','pdp_custom_sticky',
] as const
export type ContactPlacement = typeof CONTACT_PLACEMENTS[number]
export function isContactWidgetMetadata(value?: Record<string,unknown>): value is Record<string,unknown> & {
  placement:ContactPlacement; action:ContactWidgetAction
} {
  return !!value && CONTACT_PLACEMENTS.some(p=>p===value.placement) &&
    Object.keys(value).every(key=>['placement','action','product_id','product_handle','page_type','pricing_mode'].includes(key)) &&
    (value.page_type===undefined || value.page_type==='product' || value.page_type==='landing_page') &&
    (value.action==='widget_open' || value.action==='more_options')
}
export const CONTACT_CHANNELS = [
  'whatsapp','imessage','sms','phone','email','instagram','facebook','tiktok','youtube','live_chat','social','copy_contact',
] as const
export type ContactChannel = typeof CONTACT_CHANNELS[number]
export const STORE_COMMERCE_EVENTS: readonly string[] = ['view_item','add_to_cart','begin_checkout','add_payment_info']
export const STORE_METADATA_KEYS = [
  'channel','placement','action','pricing_mode','lead_type','page_type','product_id','product_handle','variant_id',
  'payment_card_id','payment_card_no','search_term',
] as const
export const SERVER_TRACKING_EVENTS = [
  'complete_registration','purchase','custom_payment_received','order_refunded',
  'crm_inquiry_contacted','crm_inquiry_qualified',
] as const
export const TRACKING_EVENTS = [...STORE_TRACKING_EVENTS,...SERVER_TRACKING_EVENTS] as const
export const TRACKING_ENTITIES = ['cart','order','custom_order','invoice','customer','session'] as const
export const TRACKING_MODES = ['dry_run','test','production'] as const
export const TRACKING_ADAPTERS = ['zernio','zernio_google_ads','zernio_ga4','zernio_pinterest','zernio_tiktok','meta_capi','pinterest_capi','google_ads','ga4_mp'] as const
export const TRACKING_STATUSES = ['pending','sent','partial_failed','failed','skipped_dry_run'] as const
export const TRACKING_ORDER_TYPES = ['standard','custom','invoice'] as const
export const TRACKING_PAYMENT_STAGES = [
  'standard_full','custom_deposit','custom_installment','custom_final','invoice_full','refund',
] as const

export type StandardTrackingEventName = typeof TRACKING_EVENTS[number]
export type TrackingEntityType = typeof TRACKING_ENTITIES[number]
export type TrackingMode = typeof TRACKING_MODES[number]
export type TrackingAdapterName = typeof TRACKING_ADAPTERS[number]
export type TrackingOutboxStatus = typeof TRACKING_STATUSES[number]
export type TrackingDeliveryStatus = Exclude<TrackingOutboxStatus,'pending'> | 'not_supported_by_platform'
export type TrackingOrderType = typeof TRACKING_ORDER_TYPES[number]
export type TrackingPaymentStage = typeof TRACKING_PAYMENT_STAGES[number]

export const TOUCH_LIMITS = {
  utm_source:128, utm_medium:128, utm_campaign:256, utm_content:256, utm_term:256, utm_adset:256,
  fbclid:512, gclid:512, gbraid:512, wbraid:512, ttclid:512, epik:512, platform:64, ad_account_id:128, ad_id:128, adset_id:128, campaign_id:128,
  fbp:256, fbc:532, ttp:256, landing_page:1024, referrer:1024, captured_at:40,
  ga_client_id:41, ga_session_id:16,
} as const
export type AttributionTouch = Partial<Record<keyof typeof TOUCH_LIMITS,string | null>>

// Explicit wire allowlist. Neither CRM contact details nor arbitrary metadata
// belong in this callback. Keep decimal identifiers lossless across runtimes.
const crmDecimal = z.string().regex(/^\d+$/)
const crmText = (max:number) => z.string().min(1).max(max).regex(/^[^@\x00-\x1f\x7f]+$/)
  .refine(s=>!!s.trim() && !/%40|\+\d(?:[ .()-]*\d){7,14}\b/i.test(s))
const crmField = (max:number) => crmText(max).nullish()
const crmPage = z.string().max(8192).nullish()
export const CrmInquiryAttributionSchema = z.strictObject({
  anonymousId:crmField(200),utmSource:crmField(128),utmMedium:crmField(128),utmCampaign:crmField(256),
  utmContent:crmField(256),utmTerm:crmField(256),adId:crmField(128),adsetId:crmField(128),
  campaignId:crmField(128),adAccountId:crmField(128),platform:crmField(64),
  fbclid:crmField(512),gclid:crmField(512),gbraid:crmField(512),wbraid:crmField(512),ttclid:crmField(512),
  epik:crmField(512),fbp:crmField(256),fbc:crmField(532),ttp:crmField(256),
  landingPage:crmPage,referrer:crmPage,capturedAt:z.iso.datetime().nullish(),
})
export const CrmInquiryWebhookSchema = z.strictObject({
  eventId:crmText(128),eventType:z.enum(['inquiry.contacted','inquiry.qualified']),
  dedupKey:crmText(128).refine(id=>!/^(?:std_pay|cst_pay|inv_pay|cust_reg|ref)_|^\d{7,15}$/i.test(id)),
  occurredAt:z.iso.datetime(),workspaceId:crmDecimal,crmCustomerId:crmDecimal,
  medusaCustomerId:crmField(200),conversationId:crmDecimal,messageId:z.string().nullish(),
  channel:crmText(64),qualificationSource:z.enum(['agent','ai']).nullish(),
  qualificationReason:z.string().max(128).nullish(),valueCents:z.int().nonnegative().nullish(),
  currency:z.string().regex(/^[a-z]{3}$/i).nullish(),
  attribution:CrmInquiryAttributionSchema.optional(),firstTouchAttribution:CrmInquiryAttributionSchema.optional(),
})
export type CrmInquiryWebhook = z.infer<typeof CrmInquiryWebhookSchema>
export type CrmInquiryAttribution = z.infer<typeof CrmInquiryAttributionSchema>
export type TrackingAttributionTouch = AttributionTouch
const adFields = ['epik','platform','ad_account_id','ad_id','adset_id','campaign_id'] as const
export interface AttributionSnapshot extends Pick<AttributionTouch,typeof adFields[number]> {
  anonymous_id?: string | null
  first_touch?: AttributionTouch | null
  last_touch?: AttributionTouch | null
  crm_contact_id?: string | null
  zernio_visitor_id?: string | null
}
export interface TrackingItem { item_id: string; sku?: string; quantity: number; price_cents?: number }
export interface StandardTrackingEvent {
  order_id?: string
  payment_id?: string
  invoice_no?: string
  external_id?: string
  crm_customer_id?: string
  page_url?: string
  event_id: string
  event_name: StandardTrackingEventName
  event_time: string
  source: 'web' | 'app' | 'server'
  order_type: TrackingOrderType | null
  payment_stage: TrackingPaymentStage | null
  currency: string | null
  value_cents: number | null
  items: TrackingItem[]
  attribution: AttributionSnapshot
  metadata: Record<string,string>
}

export type StoreAttributionSnapshot = Omit<AttributionSnapshot,'crm_contact_id'>
export interface StoreTrackingAttributionRequest extends StoreAttributionSnapshot { cart_id?: string; customer_id?: string }
export interface StoreTrackingAttributionResponse { entity_type: TrackingEntityType; entity_id: string; source_locked: boolean }
export interface StoreTrackingEventRequest {
  page_url?: string
  event_name: typeof STORE_TRACKING_EVENTS[number]
  event_id: string
  source: 'web' | 'app'
  event_time?: string | number
  items?: TrackingItem[]
  attribution?: StoreAttributionSnapshot
  metadata?: Partial<Record<typeof STORE_METADATA_KEYS[number],string>>
  currency?: string
  value_cents?: number
}
// Rule reports are separate from standard commerce envelopes. The server must
// bind them to the current publication before accepting any client parameters.
export interface StoreTrackingRuleEventRequest {
  rule_id:string
  event_name:string
  event_id:string
  source:'web'
  page_url:string
  event_time?:string|number
  query?:TrackingRuleQuery
  params?:Record<string,string|number|boolean>
}
export type StoreTrackingEventInput = StoreTrackingEventRequest | StoreTrackingRuleEventRequest
export interface StoreTrackingEventResponse { event_id: string; queued: boolean }
export interface TrackingPage { limit: number; offset: number }
export interface AdminTrackingEventsQuery extends Partial<TrackingPage> {
  channel?: TrackingChannelKey
  status?: TrackingOutboxStatus
  event_name?: StandardTrackingEventName
  order_type?: TrackingOrderType
  q?: string
}
export interface AdminTrackingAttributionsQuery extends Partial<TrackingPage> {
  id?: string
  entity_type?: TrackingEntityType
  entity_id?: string
  ad_id?: string
  utm_source?: string
}
export interface TrackingOutboxEvent extends Omit<StandardTrackingEvent,'items'|'attribution'|'metadata'|'event_time'> {
  id: string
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
  request_summary_json: Record<string,unknown>
  response_summary_json: Record<string,unknown>
  error_message: string | null
  duration_ms: number
  created_at: string
}
export interface TrackingAttributionRecord extends StoreTrackingAttributionResponse {
  id: string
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
  epik: string | null
  platform: string | null
  ad_account_id: string | null
  ad_id: string | null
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
export interface AdminTrackingEventsResponse extends TrackingPage { events: TrackingOutboxEvent[]; count: number }
export interface AdminTrackingAttributionsResponse extends TrackingPage { attributions: TrackingAttributionRecord[]; count: number }
export interface AdminTrackingEventParams { id: string }
export interface AdminTrackingEventResponse { event: TrackingOutboxEvent; deliveries: TrackingDeliveryLog[] }
export type TrackingAdapterCard =
  | { key:'meta_capi'|'pinterest_capi'; status:'active'|'dry_run'|'test'|'disabled'; mode:TrackingMode; enabled:boolean; implemented:true; note:string }
  | { key: 'zernio'; status: 'active' | 'dry_run' | 'test' | 'disabled'; mode: TrackingMode; enabled: boolean
      implemented: true; covers: ['meta_capi_relay']; missing_env: string[]; note: string }
  | { key: 'ga4_mp'; status: 'active' | 'dry_run' | 'test' | 'unconfigured' | 'disabled'; mode: TrackingMode
      enabled: boolean; implemented: true; measurement_id?: string
      supported_events: ['purchase'] | ['purchase','sign_up','refund'] | ['purchase','sign_up','refund','contact','generate_lead']; missing_env: string[] }
  | { key: 'meta_capi'; status: 'delegated'; delegated_to: 'zernio'; implemented: false; enabled: false; note: string }

export interface AdminTrackingOverviewResponse {
  mode: TrackingMode
  enabled_adapters: TrackingAdapterName[]
  counts: Record<TrackingOutboxStatus,number>
  test_code_configured: boolean
  success_rate_24h: number | null
  warnings: string[]
  adapter_cards: TrackingAdapterCard[]
  browser_tracking_note: string
}
export interface AdminTrackingDispatchRequest { limit?: number }
export interface AdminTrackingDispatchResponse { processed: number }
export interface AdminTrackingReplayResponse extends AdminTrackingDispatchResponse { event_id: string }

export class TrackingInputError extends Error {}
function invalid(field: string): never { throw new TrackingInputError('Invalid ' + field) }
export function trackingObject(value: unknown, fields: readonly string[]) {
  if (!value || typeof value !== 'object' || ![Object.prototype,null].includes(Object.getPrototypeOf(value)) ||
      Object.keys(value).some(k => !fields.includes(k))) invalid('fields')
  return value as Record<string,unknown>
}
export function trackingOption<T extends string>(input: unknown, options: readonly T[]): T {
  if (typeof input !== 'string' || !options.includes(input as T)) invalid('option')
  return input as T
}
const secretPattern = /(?:sk|rk)_(?:live|test)_|(?:api[_-]?key|password|secret|token)\s*[:=]|\bbearer\s+[A-Za-z0-9._-]{16,}/i
const controls = /[\x00-\x1f\x7f-\x9f]/
function boundedText(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit ||
      controls.test(value) || value.includes('@') || secretPattern.test(value)) invalid('text')
  return value.trim()
}

// Only free text is screened for payment numbers. Ad IDs and cookie timestamps
// often pass the checksum by coincidence.
function looksLikeCard(value: string) {
  for (const [,match] of value.matchAll(/(?:^|\D)(\d(?:[ -]?\d){12,18})(?!\d)/g)) {
    const digits = match.replace(/\D/g,'')
    const prefix = Number(digits.slice(0,4))
    const mastercard = /^5[1-5]/.test(digits) || (prefix >= 2221 && prefix <= 2720)
    if (!mastercard && !/^(?:4|3[47]|6011|65|64[4-9]|62|35|30[0-5]|3[689])/.test(digits)) continue
    const sum = digits.split('').reverse().reduce((sum,n,i) => {
      const digit = Number(n) * (i%2 ? 2 : 1)
      return sum + (digit > 9 ? digit - 9 : digit)
    },0)
    if (sum % 10 === 0) return true
  }
  return false
}
export function trackingText(value: unknown, limit = 200) {
  const text = boundedText(value,limit)
  if (looksLikeCard(text)) invalid('text')
  return text
}
const adIdentifiers = new Set<keyof AttributionTouch>([
  ...adFields,'fbclid','gclid','gbraid','wbraid','ttclid','fbp','fbc','ttp',
])
export const META_FBC_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000
const metaClockSkewMs = 5 * 60 * 1000
const clickFormat = /^[a-zA-Z0-9_.-]{1,512}$/
const cookieFormat = /^fb\.[012]\.(\d{13})\.([a-zA-Z0-9_.-]{1,512})$/

export function isMetaClickId(value: unknown): value is string {
  return typeof value==='string' && value.length>=8 && clickFormat.test(value) && /[a-zA-Z0-9]/.test(value) &&
    !/^(?:undefined|null|none|nan|true|false|unknown|not[_-]?set|placeholder|0+)$/i.test(value)
}

export function isMetaFbc(value: unknown): value is string {
  const parts = typeof value==='string' && cookieFormat.exec(value)
  return !!parts && parts[1][0]!=='0' && isMetaClickId(parts[2])
}

export function isGaClientId(value: unknown): value is string {
  return typeof value==='string' && /^\d{1,20}\.\d{1,20}$/.test(value)
}
export function isGaSessionId(value: unknown): value is string {
  return typeof value==='string' && /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value))
}

// Bind a click to its own observation before storing it. An inconsistent
// cookie is evidence of a mixed touch, never permission to re-date the ID.
export function metaFbc(touch: AttributionTouch, cookie?: string | null): string | undefined {
  const id = touch.fbclid
  const existing = touch.fbc ?? cookie
  if (existing != null) return isMetaFbc(existing) && (id == null || cookieFormat.exec(existing)![2]===id)
    ? existing : undefined
  const time = touch.captured_at
  if (!isMetaClickId(id) || typeof time!=='string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(time)) return
  // Date.parse normalizes impossible calendar dates such as February 30.
  const day = Date.parse(time.slice(0,10))
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0,10)!==time.slice(0,10)) return
  const ms = Date.parse(time)
  return /^\d{13}$/.test(String(ms)) ? 'fb.1.'+ms+'.'+id : undefined
}

// Resolve a snapshot without a wall clock for durable storage. A bad last
// candidate must not revive a previous campaign. Repeated raw IDs keep
// their original date even when an unrelated campaign advances captured_at.
export function boundMetaFbc({first_touch:first,last_touch:last}: AttributionSnapshot): string | undefined {
  if (last?.fbc != null) return metaFbc(last)
  if (last?.fbclid == null) return first ? metaFbc(first) : undefined
  if (first && (first.fbclid===last.fbclid || (first.fbc && cookieFormat.exec(first.fbc)?.[2]===last.fbclid)))
    return metaFbc(first)
  return metaFbc(last)
}

// Always re-evaluate at delivery, including retries.
export function freshMetaFbc(snapshot: AttributionSnapshot, nowMs: number, eventTimeMs: number = nowMs): string | undefined {
  const fbc = boundMetaFbc(snapshot)
  if (!fbc) return
  const ms = Number(cookieFormat.exec(fbc)![1])
  if ([nowMs,eventTimeMs].every(time=>Number.isSafeInteger(time) && time-ms >= -metaClockSkewMs &&
      time-ms < META_FBC_MAX_AGE_MS)) return fbc
}

export function trackingAdIdentifier(value: unknown, limit: number = TOUCH_LIMITS.ad_id) {
  const id = boundedText(value,limit)
  if (!/^[\w.:~+/=-]+$/.test(id)) invalid('ad identifier')
  return id
}
export function trackingId(value: unknown) {
  const id = trackingText(value)
  if (!/^[\w.:-]+$/.test(id)) invalid('identifier')
  return id
}
// Never treat a private checkout link or its bearer token as a public reference.
function cardReference(value: unknown) {
  const id = trackingId(value)
  if (id.length > 128 || /^[A-Za-z0-9_-]{43}$/.test(id) || isUnifiedInvoiceToken(id)) invalid('card reference')
  return id
}
export function trackingUnixSeconds(time: string | number): number {
  const seconds = typeof time === 'number' ? time :
    typeof time === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(time) ? Math.floor(Date.parse(time)/1000) : NaN
  if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > 253402300799) invalid('time')
  return seconds
}
export function trackingIsoTime(time: string | number) {
  const seconds = trackingUnixSeconds(time)
  // Preserve subsecond ordering for consecutive touches. Only the wire format truncates.
  return new Date(typeof time === 'string' ? time : seconds*1000).toISOString()
}

function publicPage(value: unknown, limit: number) {
  if (typeof value !== 'string') invalid('page')
  // Check controls before URL normalization can silently remove tabs/newlines.
  const page = value.split(/[?#]/,1)[0]
  if (controls.test(page) || page.includes('\\')) invalid('page')
  try {
    const raw = page.trim()
    const relative = /^\/(?!\/)/.test(raw)
    if (!relative && !/^https?:\/\//i.test(raw)) invalid('page')
    const url = new URL(raw,'https://store.invalid')
    const clean = (relative ? '' : url.origin) + url.pathname
    const path = decodeURIComponent(url.pathname)
    if (url.username || url.password || clean.length > limit || /[%?#\\]/.test(path) ||
        controls.test(path) || secretPattern.test(path) || looksLikeCard(path) ||
        path.split('/').some(part=>part.includes('@') && !/^@[A-Za-z0-9._-]+$/.test(part)) ||
        /\/(?:pay|payit|account|checkout|share-collection|invoices|payment-cards|auth|reset-password)(?:\/|$)/i.test(path)) invalid('page')
    return clean
  } catch { return invalid('page') }
}
// A page hint is optional. Discard unsafe hints without losing the event.
export function trackingPageUrl(value: unknown, expectedOrigin?: string): string | undefined {
  if (typeof value!=='string' || value.length>8192 || controls.test(value) || value.includes('\\')) return
  try {
    const url = new URL(value)
    if (url.protocol!=='https:' || (expectedOrigin && url.origin!==expectedOrigin)) return
    const path = decodeURIComponent(url.pathname)
    if (/\/(?:pay|account|checkout|auth|reset-password|forgot-password|password|callback|share-collection|invoices?|api\/|preview-orders)/i.test(path) ||
        path.includes('@') || /(?:^|\/)[\w-]{43}(?:\/|$)/.test(path)) return
    const clean = new URL(publicPage(value,1024))
    for (const key of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','utm_adset','category','sort','page','variant']) {
      const v = url.searchParams.get(key)
      if (v && url.searchParams.getAll(key).length===1 && /^[a-z0-9_.~-]{1,100}$/i.test(v) &&
          !/^[\w-]{28,}$|\d{7}|token|secret|password|bearer/i.test(v) && !secretPattern.test(v))
        clean.searchParams.set(key,v)
    }
    return clean.href.length<=2048 ? clean.href : clean.origin+clean.pathname
  } catch { return }
}

export function parseAttributionTouch(value: unknown): AttributionTouch {
  const input = trackingObject(value,Object.keys(TOUCH_LIMITS))
  const result: AttributionTouch = {}
  for (const key of Object.keys(TOUCH_LIMITS) as (keyof AttributionTouch)[]) {
    if (input[key] == null) continue
    const limit = TOUCH_LIMITS[key]
    if (key==='ga_client_id' || key==='ga_session_id') {
      const id = input[key]
      if (typeof id!=='string' || !(key==='ga_client_id' ? isGaClientId(id) : isGaSessionId(id))) invalid(key)
      result[key] = id
      continue
    }
    // Keep the historical Store wire format for older clients. A short or
    // placeholder ID must not discard the entire event or its other match keys.
    const raw = input[key]
    if (key==='fbclid' && (typeof raw!=='string' || !clickFormat.test(raw))) invalid(key)
    if (key==='fbc' && (typeof raw!=='string' || !cookieFormat.test(raw))) invalid(key)
    if (key === 'landing_page' || key === 'referrer') result[key] = publicPage(input[key],limit)
    else if (adIdentifiers.has(key) || (key==='utm_content' && typeof raw==='string' && /^\d{1,128}$/.test(raw))) result[key] = trackingAdIdentifier(input[key],limit)
    else {
      const text = trackingText(input[key],limit)
      result[key] = key === 'captured_at' ? trackingIsoTime(text) : text
    }
  }
  if (!result.ad_id && result.utm_content && /^\d{1,128}$/.test(result.utm_content)) result.ad_id = result.utm_content
  return result
}
const snapshotFields = [...adFields,'anonymous_id','first_touch','last_touch','crm_contact_id','zernio_visitor_id']
export function parseAttributionSnapshot(value: unknown, trusted = false): AttributionSnapshot {
  const input = trackingObject(value,snapshotFields)
  const result: AttributionSnapshot = {}
  if (input.crm_contact_id != null && !trusted) invalid('crm_contact_id')
  for (const key of ['anonymous_id','crm_contact_id','zernio_visitor_id'] as const)
    if (input[key] != null) result[key] = trackingId(input[key])
  for (const key of ['first_touch','last_touch'] as const) {
    if (input[key] == null) continue
    const touch = parseAttributionTouch(input[key])
    if (Object.keys(touch).length) result[key] = touch
  }
  for (const key of adFields) if (input[key]!=null) {
    const id = trackingAdIdentifier(input[key],TOUCH_LIMITS[key])
    result[key] = id
    result.last_touch = {...result.last_touch,[key]:id}
  }
  return result
}
export function parseStoreTrackingAttribution(value: unknown): StoreTrackingAttributionRequest {
  const {cart_id,customer_id,...snapshot} = trackingObject(value,[...snapshotFields,'cart_id','customer_id'])
  const parsed = parseAttributionSnapshot(snapshot)
  if (cart_id != null && customer_id != null || !cart_id && !customer_id && !parsed.anonymous_id) invalid('target')
  return {...parsed,...(cart_id != null && {cart_id:trackingId(cart_id)}),
    ...(customer_id != null && {customer_id:trackingId(customer_id)})}
}
export function trackingInteger(value: unknown, min: number, max: number) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max) invalid('integer')
  return n
}
function storeEventTime(value: unknown) {
  const now = Date.now()
  if (value == null) return new Date(now).toISOString()
  if (typeof value !== 'number' && typeof value !== 'string') invalid('event_time')
  const iso = trackingIsoTime(value)
  // Compare Unix seconds at the precision supplied by the client.
  const delta = Date.parse(iso) - (typeof value === 'number' ? Math.floor(now/1000)*1000 : now)
  if (delta < -7*24*60*60*1000 || delta > 5*60*1000) invalid('event_time')
  return iso
}
// Reuse this at each trust boundary, including delivery of older JSONB snapshots.
export function trackingMetadataValue(key: string, value: unknown): string {
  if (key==='pricing_mode') return trackingOption(value,['standard','custom_quote'])
  if (key==='channel') return trackingOption(value,CONTACT_CHANNELS)
  if (key==='search_term') return trackingText(value,128)
  if (key==='payment_card_id' || key==='payment_card_no') return cardReference(value)
  const id = cardReference(value)
  if (/^(?:tok|token|secret|card_token|access_token|bearer|inv)_/i.test(id) ||
      /(?:^|[_.-])(?:\d[.-]?){7,15}(?:$|[_.-])/.test(id)) invalid(key)
  if (key==='product_id' || key==='variant_id' || key==='product_handle') {
    if (!/^[a-z0-9][\w.-]*$/i.test(id)) invalid(key)
  } else if (!/^[a-z][a-z0-9_-]{0,63}$/.test(id)) invalid(key)
  return id
}

// Standard item_id is the Medusa variant ID throughout the funnel. Optional
// SKUs can disappear when a browser payload is compacted and must never win.
export function metaProductContentId(itemId: unknown, sku?: unknown): string | undefined {
  for (const value of [itemId, sku]) {
    if (value == null) continue
    try { return trackingMetadataValue('product_id',value) }
    catch { /* Ignore malformed or private references, including historical data. */ }
  }
}

export function isPaymentLinkSubmission(name: string, pageType?: string) {
  return name==='add_payment_info' && (pageType==='payment_card_invoice' || pageType==='payment_card_custom')
}

export function isPaymentPageId(value: unknown): value is string {
  return typeof value==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
}

// Only a page-local UUIDv4 may cross the isolated payment boundary. Older
// clients omit it. Never carry account, visitor or campaign data with it.
function storeEventAttribution(value: unknown, paymentLink: boolean): StoreAttributionSnapshot {
  const parsed = parseAttributionSnapshot(value)
  if (!paymentLink) return parsed
  const {anonymous_id} = value as StoreAttributionSnapshot // Check before trimming.
  if (anonymous_id === undefined) return {}
  if (!isPaymentPageId(anonymous_id)) invalid('anonymous_id')
  return {anonymous_id}
}

export function parseStoreTrackingRuleEvent(value:unknown,rule:PublishedTrackingRule,
  expected:Record<string,string|number|boolean>) {
  const input = trackingObject(value,['rule_id','event_name','source','page_url','event_id','event_time','query','params'])
  if (!rule.enabled || !rule.emit.targets.includes('first_party') || input.rule_id!==rule.id ||
      input.source!=='web' || input.event_name!==rule.emit.event_name || TRACKING_EVENTS.some(e=>e===input.event_name) ||
      !/^[a-z][a-z0-9_]{1,47}$/.test(rule.emit.event_name)) invalid('rule')
  const event_id = trackingId(input.event_id)
  if (/^(std_pay|cst_pay|inv_pay|cust_reg|ref)_/i.test(event_id)) invalid('reserved event_id')
  const supplied = trackingObject(input.params===undefined ? {} : input.params,Object.keys(expected))
  if (Object.entries(supplied).some(([key,v])=>v!==expected[key])) invalid('params')
  return {rule_id:rule.id,event_name:rule.emit.event_name,event_id,source:'web' as const,
    event_time:storeEventTime(input.event_time),params:expected}
}

export function parseStoreTrackingEvent(value: unknown): StandardTrackingEvent {
  const input = trackingObject(value,['page_url','event_id','event_name','source','event_time','attribution','metadata','items','currency','value_cents'])
  const event_name = trackingOption(input.event_name,STORE_TRACKING_EVENTS)
  const event_id = trackingId(input.event_id)
  if (/^(std_pay|cst_pay|inv_pay|cust_reg|ref|crm_contact|crm_lead)_/i.test(event_id)) invalid('reserved event_id')
  const items = input.items ?? []
  if (!Array.isArray(items) || items.length > 100) invalid('items')
  const metadata = trackingObject(input.metadata ?? {},STORE_METADATA_KEYS)
  if (event_name==='open_contact_widget') {
    if (input.source!=='web' || items.length || !isContactWidgetMetadata(metadata)) invalid('open_contact_widget')
  } else if ('action' in metadata) invalid('action')
  if (event_name==='contact' && (metadata.channel == null || metadata.placement == null)) invalid('contact')
  if (event_name==='lead' && (metadata.lead_type==='newsletter' || metadata.lead_type==='contact_channel' ||
      metadata.page_type==='newsletter')) invalid('lead')
  let currency: string | null = null, value_cents: number | null = null
  if (input.currency !== undefined || input.value_cents !== undefined) {
    if (!STORE_COMMERCE_EVENTS.includes(event_name) || typeof input.currency!=='string' ||
        !/^[a-z]{3}$/i.test(input.currency)) invalid('currency')
    currency = input.currency.toUpperCase()
    if (input.value_cents !== undefined) {
      if (typeof input.value_cents!=='number') invalid('value_cents')
      value_cents = trackingInteger(input.value_cents,0,Number.MAX_SAFE_INTEGER)
    }
  }
  const cleanMetadata = Object.fromEntries(Object.entries(metadata).map(([key,val])=>[key,trackingMetadataValue(key,val)]))
  const page_url = input.source==='web' && event_name!=='payment_card_viewed' &&
    !cleanMetadata.page_type?.startsWith('payment_card') && trackingPageUrl(input.page_url)
  return {event_id,event_name,...(page_url && {page_url}),source:trackingOption(input.source,['web','app'] as const),
    event_time:storeEventTime(input.event_time),
    order_type:null,payment_stage:null,currency,value_cents,
    attribution:storeEventAttribution(input.attribution ?? {},isPaymentLinkSubmission(event_name,cleanMetadata.page_type)),
    metadata:cleanMetadata,
    items:items.map(raw=>{
      const item = trackingObject(raw,['item_id','sku','quantity','price_cents'])
      return {item_id:trackingId(item.item_id),quantity:trackingInteger(item.quantity,1,100000),
        ...(item.sku != null && {sku:trackingText(item.sku,128)}),
        ...(item.price_cents != null && {price_cents:trackingInteger(item.price_cents,0,100000000)})}
    })}
}

// Optional read-only receipt projection. Never accepted by the Store event endpoint.
export interface PurchaseSignal {
  event_id: string
  currency: string
  value_cents: number
  content_ids: string[]
  captured_at?: string
}

export function purchaseSignals(value: unknown): PurchaseSignal[] {
  if (!Array.isArray(value)) return []
  return value.flatMap(raw=>{
    try {
      const {event_id,currency,value_cents,content_ids,captured_at} =
        trackingObject(raw,['event_id','currency','value_cents','content_ids','captured_at'])
      if (typeof event_id!=='string' || !/^(?:std|inv|cst)_pay_[\w-]{1,160}$/.test(event_id) ||
          typeof currency!=='string' || !/^[A-Z]{3}$/.test(currency) ||
          typeof value_cents!=='number' || !Number.isSafeInteger(value_cents) || value_cents<=0 ||
          !Array.isArray(content_ids) || (captured_at!==undefined && typeof captured_at!=='string')) return []
      const ids = content_ids.flatMap(id=>{
        try { return [trackingMetadataValue('product_id',id)] } catch { return [] }
      })
      return [{event_id,currency,value_cents,content_ids:ids,
        ...(captured_at!==undefined && {captured_at:trackingIsoTime(captured_at)})}]
    } catch { return [] }
  })
}

export const TRACKING_CHANNELS = ['ga4','google_ads','meta','pinterest','tiktok','clarity','gtm_restricted','site_verifications'] as const
export type TrackingChannelKey = typeof TRACKING_CHANNELS[number]
export const TRACKING_DELIVERY_MODES = ['disabled',...TRACKING_MODES] as const
export type TrackingDeliveryMode = typeof TRACKING_DELIVERY_MODES[number]
export const TRACKING_ENGINES = ['direct','zernio'] as const
export type TrackingDeliveryEngine = typeof TRACKING_ENGINES[number]
export const SITE_VERIFICATION_NAMES = ['p:domain_verify','facebook-domain-verification','google-site-verification',
  'msvalidate.01','tiktok-developers-site-verification'] as const
const labelKeys = ['purchase','lead','begin_checkout','add_to_cart','sign_up'] as const
export interface StoreTrackingPublicConfig {
  rules_version?: number
  rules?: PublishedTrackingRule[]
  version: number
  updated_at: string | null
  environment: 'development' | 'test' | 'production'
  channels: {
    ga4: { enabled:boolean; measurement_id:string|null }
    google_ads: { enabled:boolean; conversion_id:string|null; enhanced_conversions_enabled:boolean
      labels: Partial<Record<typeof labelKeys[number],string>> }
    meta: { enabled:boolean; pixel_id:string|null; advanced_matching_enabled:boolean }
    pinterest: { enabled:boolean; tag_id:string|null; enhanced_match_enabled:boolean }
    tiktok: { enabled:boolean; pixel_id:string|null }
    clarity: { enabled:boolean; project_id:string|null }
    /** Never load a container on payment or account pages. */
    gtm_restricted: { enabled:boolean; container_id:string|null }
  }
  site_verifications: Array<{name:string;content:string}>
}

export type TrackingPublicChannels = StoreTrackingPublicConfig['channels'] & Pick<StoreTrackingPublicConfig,'site_verifications'>
export interface AdminTrackingChannel {
  channel: TrackingChannelKey
  public_config: TrackingPublicChannels[TrackingChannelKey]
  delivery_engine: TrackingDeliveryEngine
  mode: TrackingDeliveryMode
  test_event_code: string|null
  version: number
  has_secret: boolean
  secret_hint: string|null
  stats_24h: {sent:number;failed:number;rate:number|null;p95_ms:number|null;last_error:string|null}
  production_gates: {node_env:boolean;business_environment:boolean;https_origin:boolean;allowed_host:boolean}
}
export interface AdminTrackingChannelsResponse { channels: AdminTrackingChannel[] }

export function parseTrackingPublicConfig<K extends TrackingChannelKey>(key:K,value:unknown): TrackingPublicChannels[K] {
  if (key==='site_verifications') {
    if (!Array.isArray(value) || value.length>SITE_VERIFICATION_NAMES.length) invalid(key)
    const seen = new Set<string>()
    return value.map(item=>{
      const entry = trackingObject(item,['name','content'])
      const name = trackingOption(entry.name,SITE_VERIFICATION_NAMES)
      if (seen.has(name) || typeof entry.content!=='string' || !/^[a-zA-Z0-9_+./=-]{1,512}$/.test(entry.content)) invalid(key)
      seen.add(name)
      return {name,content:entry.content}
    }) as TrackingPublicChannels[K]
  }
  const formats = {
    ga4:['measurement_id',/^G-[A-Z0-9]{4,20}$/],
    google_ads:['conversion_id',/^AW-\d{4,20}$/,'enhanced_conversions_enabled'],
    meta:['pixel_id',/^\d{4,24}$/,'advanced_matching_enabled'],
    pinterest:['tag_id',/^\d{4,24}$/,'enhanced_match_enabled'],
    tiktok:['pixel_id',/^[A-Za-z0-9]{8,32}$/],
    clarity:['project_id',/^[a-zA-Z0-9]{6,20}$/],
    gtm_restricted:['container_id',/^GTM-[A-Z0-9]{4,20}$/],
  } as const
  const [field,pattern,flag] = formats[key as keyof typeof formats]
  const input = trackingObject(value,['enabled',field,...(flag ? [flag] : []),...(key==='google_ads' ? ['labels'] : [])])
  const id = input[field] ?? null
  if ((id!==null && (typeof id!=='string' || !pattern.test(id))) || (input.enabled && !id)) invalid(field)
  for (const prop of ['enabled',flag]) if (prop && input[prop]!==undefined && typeof input[prop]!=='boolean') invalid(prop)
  const labels = trackingObject(input.labels===undefined ? {} : input.labels,labelKeys)
  for (const label of Object.values(labels)) if (typeof label!=='string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(label)) invalid('label')
  return {enabled:input.enabled===true,[field]:id,...(flag && {[flag]:input[flag]===true}),
    ...(key==='google_ads' && {labels})} as TrackingPublicChannels[K]
}
