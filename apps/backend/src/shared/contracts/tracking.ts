// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
export const STORE_TRACKING_EVENTS = [
  'page_view','view_item','search','add_to_wishlist','lead','add_to_cart','begin_checkout','payment_card_viewed',
] as const
export const SERVER_TRACKING_EVENTS = [
  'complete_registration','purchase','custom_payment_received','order_refunded',
] as const
export const TRACKING_EVENTS = [...STORE_TRACKING_EVENTS,...SERVER_TRACKING_EVENTS] as const
export const TRACKING_ENTITIES = ['cart','order','custom_order','invoice','customer','session'] as const
export const TRACKING_MODES = ['dry_run','test','production'] as const
export const TRACKING_ADAPTERS = ['zernio','meta_capi','google_ads','ga4_mp'] as const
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
  utm_source:128, utm_medium:128, utm_campaign:256, utm_content:256, utm_term:256,
  fbclid:512, gclid:512, gbraid:512, wbraid:512, ttclid:512, ad_id:128, adset_id:128, campaign_id:128,
  fbp:256, fbc:512, ttp:256, landing_page:1024, referrer:1024, captured_at:40,
} as const
export type AttributionTouch = Partial<Record<keyof typeof TOUCH_LIMITS,string | null>>
export interface AttributionSnapshot {
  anonymous_id?: string | null
  first_touch?: AttributionTouch | null
  last_touch?: AttributionTouch | null
  crm_contact_id?: string | null
  zernio_visitor_id?: string | null
}
export interface TrackingItem { item_id: string; sku?: string; quantity: number; price_cents?: number }
export interface StandardTrackingEvent {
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
  event_name: typeof STORE_TRACKING_EVENTS[number]
  event_id: string
  source: 'web' | 'app'
  event_time?: string | number
  items?: TrackingItem[]
  attribution?: StoreAttributionSnapshot
  metadata?: Partial<Record<'product_id'|'variant_id'|'payment_card_id'|'page_type'|'search_term',string>>
}
export interface StoreTrackingEventResponse { event_id: string; queued: boolean }
export interface TrackingPage { limit: number; offset: number }
export interface AdminTrackingEventsQuery extends Partial<TrackingPage> {
  status?: TrackingOutboxStatus
  event_name?: StandardTrackingEventName
  order_type?: TrackingOrderType
  q?: string
}
export interface AdminTrackingAttributionsQuery extends Partial<TrackingPage> {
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
export interface AdminTrackingOverviewResponse {
  mode: TrackingMode
  enabled_adapters: TrackingAdapterName[]
  counts: Record<TrackingOutboxStatus,number>
  test_code_configured: boolean
  success_rate_24h: number | null
  warnings: string[]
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
export function trackingText(value: unknown, limit = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit ||
      /[\x00-\x1f\x7f-\x9f@]|(?:sk|rk)_(?:live|test)_|(?:api[_-]?key|bearer|password|secret|token)\s*[:= ]/i.test(value) ||
      /(?:^|[^\d])(?:\d[ -]?){13,19}(?!\d)/.test(value) && looksLikeCard(value)) invalid('text')
  return value.trim()
}
// Keep numeric ad identifiers while rejecting likely PANs in user-controlled strings.
function looksLikeCard(value: string) {
  return (value.match(/(?:\d[ -]?){13,19}/g) ?? []).some(match => {
    const digits = match.replace(/\D/g,'').split('').reverse()
    return digits.reduce((sum,n,i) => {
      const digit = Number(n) * (i%2 ? 2 : 1)
      return sum + (digit > 9 ? digit - 9 : digit)
    },0) % 10 === 0
  })
}
export function trackingId(value: unknown) {
  const id = trackingText(value)
  if (!/^[\w.:-]+$/.test(id)) invalid('identifier')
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

function publicPage(value: string) {
  try {
    const relative = /^\/(?!\/)/.test(value)
    if (!relative && !/^https?:\/\//i.test(value)) invalid('page')
    const url = new URL(value,'https://store.invalid')
    const path = decodeURIComponent(url.pathname)
    if (url.username || url.password || /[%?#\\\x00-\x1f@]/.test(path) ||
        /\/(?:pay|payit|account|checkout|share-collection|invoices|payment-cards|auth|reset-password)(?:\/|$)/i.test(path)) invalid('page')
    return (relative ? '' : url.origin) + url.pathname
  } catch { return invalid('page') }
}
export function parseAttributionTouch(value: unknown): AttributionTouch {
  const input = trackingObject(value,Object.keys(TOUCH_LIMITS))
  const result: AttributionTouch = {}
  for (const key of Object.keys(TOUCH_LIMITS) as (keyof AttributionTouch)[]) {
    if (input[key] == null) continue
    const text = trackingText(input[key],TOUCH_LIMITS[key])
    result[key] = key === 'captured_at' ? trackingIsoTime(text) :
      key === 'landing_page' || key === 'referrer' ? publicPage(text) : text
  }
  return result
}
const snapshotFields = ['anonymous_id','first_touch','last_touch','crm_contact_id','zernio_visitor_id']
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
export function parseStoreTrackingEvent(value: unknown): StandardTrackingEvent {
  const input = trackingObject(value,['event_id','event_name','source','event_time','attribution','metadata','items'])
  const event_name = trackingOption(input.event_name,STORE_TRACKING_EVENTS)
  const event_id = trackingId(input.event_id)
  if (/^(std_pay|cst_pay|inv_pay|cust_reg|ref)_/i.test(event_id)) invalid('reserved event_id')
  const items = input.items ?? []
  if (!Array.isArray(items) || items.length > 100) invalid('items')
  const metadata = trackingObject(input.metadata ?? {},['product_id','variant_id','payment_card_id','page_type','search_term'])
  return {event_id,event_name,source:trackingOption(input.source,['web','app'] as const),
    event_time:trackingIsoTime((input.event_time ?? new Date().toISOString()) as string | number),
    order_type:null,payment_stage:null,currency:null,value_cents:null,
    attribution:parseAttributionSnapshot(input.attribution ?? {}),
    metadata:Object.fromEntries(Object.entries(metadata).map(([key,val])=>[key,trackingText(val,128)])),
    items:items.map(raw=>{
      const item = trackingObject(raw,['item_id','sku','quantity','price_cents'])
      return {item_id:trackingId(item.item_id),quantity:trackingInteger(item.quantity,1,100000),
        ...(item.sku != null && {sku:trackingText(item.sku,128)}),
        ...(item.price_cents != null && {price_cents:trackingInteger(item.price_cents,0,100000000)})}
    })}
}
