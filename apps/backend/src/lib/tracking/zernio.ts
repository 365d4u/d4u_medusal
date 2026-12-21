import { createHash } from 'node:crypto'
import type { TrackingClient, TrackingPayload } from '../../modules/tracking/service'
import { parseAttributionTouch, isMetaFbc, metaFbc, trackingMetadataValue, TRACKING_MODES, trackingObject, trackingUnixSeconds,
  type StandardTrackingEvent, type StandardTrackingEventName, type TrackingMode } from '../../shared/contracts'
import { MAX_TRACKING_BACKOFF_MS, type Delivery, type Identity, type TrackingDestinationAdapter } from './adapter'

const names: Record<StandardTrackingEventName,string> = {
  page_view:'PageView',view_item:'ViewContent',search:'Search',add_to_wishlist:'AddToWishlist',
  contact:'Contact',lead:'Lead',add_to_cart:'AddToCart',begin_checkout:'InitiateCheckout',add_payment_info:'AddPaymentInfo',
  payment_card_viewed:'PaymentCardViewed',
  complete_registration:'CompleteRegistration',purchase:'Purchase',custom_payment_received:'Purchase',order_refunded:'Refund',
}
function parseDestinations(raw?: string) {
  if (!raw?.trim()) return undefined
  const pairs: unknown = raw.trim().startsWith('[') ? JSON.parse(raw) : raw.split(',').map(pair=>{
    const [accountId,destinationId,extra] = pair.split(':').map(id=>id.trim())
    if (extra !== undefined) throw new Error('Invalid destination pair')
    return {accountId,destinationId}
  })
  if (!Array.isArray(pairs) || !pairs.length) throw new Error('Missing destinations')
  const valid = (id: unknown): id is string => typeof id === 'string' && /^[\w.-]{1,200}$/.test(id)
  return pairs.map(pair=>{
    const {accountId,destinationId} = trackingObject(pair,['accountId','destinationId'])
    if (!valid(accountId) || !valid(destinationId)) throw new Error('Invalid destination')
    return {accountId,destinationId}
  })
}
function storefrontOrigin(raw?: string) {
  try {
    const origin = new URL(raw ?? '')
    if (origin.protocol === 'https:' && !origin.username && !origin.password &&
        origin.pathname === '/' && !origin.search && !origin.hash) return origin
  } catch { return undefined }
}
function prodAllowed(env: NodeJS.ProcessEnv, origin?: URL) {
  const hosts = (env.ANALYTICS_ZERNIO_ALLOWED_PROD_HOSTS ?? '365d4u.com,www.365d4u.com').split(',').map(h=>h.trim().toLowerCase())
  return env.NODE_ENV === 'production' && (env.BUSINESS_ENVIRONMENT ?? 'production') === 'production' &&
    origin && hosts.includes(origin.host)
}
export function zernioConfig(env: NodeJS.ProcessEnv = process.env) {
  const enabled = env.ANALYTICS_ZERNIO_ENABLED === 'true'
  const raw = env.ANALYTICS_ZERNIO_MODE || 'dry_run'
  const mode = TRACKING_MODES.find(m=>m===raw) ?? 'dry_run'
  const apiKey = env.ANALYTICS_ZERNIO_API_KEY?.trim()
  const profileId = env.ANALYTICS_ZERNIO_PROFILE_ID?.trim()
  const testCode = env.ANALYTICS_ZERNIO_TEST_CODE?.trim()
  const base = (env.ANALYTICS_ZERNIO_API_BASE_URL || 'https://api.zernio.com').replace(/\/+$/,'')
  const origin = storefrontOrigin(env.ANALYTICS_STOREFRONT_ORIGIN)
  const errors: string[] = []
  let destinations: ReturnType<typeof parseDestinations>
  try { destinations = parseDestinations(env.ANALYTICS_ZERNIO_DESTINATION_IDS) }
  catch { errors.push('Invalid ANALYTICS_ZERNIO_DESTINATION_IDS: expected accountId:destinationId pairs or a JSON array of {accountId,destinationId}') }
  try {
    const url = new URL(base)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error()
  } catch { errors.push('Invalid ANALYTICS_ZERNIO_API_BASE_URL') }
  if (mode !== raw) errors.push('Invalid ANALYTICS_ZERNIO_MODE')
  if (mode !== 'dry_run') {
    if (!enabled) errors.push('ANALYTICS_ZERNIO_ENABLED must be true')
    if (!apiKey) errors.push('Missing ANALYTICS_ZERNIO_API_KEY')
    if (!profileId) errors.push('Missing ANALYTICS_ZERNIO_PROFILE_ID')
    if (mode === 'test' && !testCode) errors.push('Missing ANALYTICS_ZERNIO_TEST_CODE')
    if (mode === 'production' && !prodAllowed(env,origin))
      errors.push('Production requires NODE_ENV=production, BUSINESS_ENVIRONMENT=production if set, and an allowed storefront origin')
  }
  return {enabled,mode,apiKey,profileId,testCode,base,origin:origin?.origin,destinations,errors}
}

function publicSourceUrl(landing_page?: string | null, origin?: string) {
  if (!landing_page) return
  try {
    // Apply the Store's privacy checks to older outbox snapshots as well.
    const page = parseAttributionTouch({landing_page}).landing_page
    if (page?.startsWith('https://')) return page
    if (origin && page?.startsWith('/')) return origin + page
  } catch { return undefined }
}
function present(fields: Record<string,string | null | undefined>) {
  const result: Record<string,string> = {}
  for (const [key,value] of Object.entries(fields)) if (value) result[key] = value
  return result
}
function hashed(fields: Record<string,string>) {
  return Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,createHash('sha256').update(v).digest('hex')]))
}
// https://docs.zernio.com/products/conversions-api/platforms.md
// v2 platformData is flat. Meta receives it as custom_data.
function conversionData(metadata: StandardTrackingEvent['metadata']) {
  const data: Record<string,string> = {}
  for (const key of ['channel','placement','product_id','product_handle','lead_type']) {
    if (!metadata[key]) continue
    try { data[key] = trackingMetadataValue(key,metadata[key]) }
    catch { /* Exclude malformed historical values. */ }
  }
  return data
}

function wireEvent(event: TrackingPayload, identity: Identity, origin?: string) {
  const invoice = event.event_name==='purchase' && event.payment_stage==='invoice_full'
  // Order attribution can belong to the recipient, even with a complete frozen payer.
  const {first_touch:first,last_touch:last,anonymous_id,zernio_visitor_id} = invoice || identity.verifiedCardPayer ? {} : event.attribution
  const eventTime = trackingUnixSeconds(event.event_time)
  const isolatedPayment = event.event_name==='add_payment_info' && event.metadata.page_type?.startsWith('payment_card')
  const landing = event.attribution.last_touch?.landing_page ?? event.attribution.first_touch?.landing_page
  const sourceUrl = publicSourceUrl(isolatedPayment || identity.verifiedCardPayer ? '/tracking/meta-payment' : landing,origin) ??
    (invoice || identity.verifiedCardPayer ? (origin ?? 'https://www.365d4u.com')+'/tracking/meta-payment' : undefined)
  const campaign = last?.utm_campaign ?? first?.utm_campaign
  const client = identity.verifiedCardPayer ? undefined : event.client ?? (last as TrackingClient | undefined)
  const fbc = last?.fbclid ? metaFbc(last,first?.fbc,eventTime*1000)
    : isMetaFbc(last?.fbc) ? last.fbc : metaFbc(first ?? {},undefined,eventTime*1000)
  const data = conversionData(event.metadata)
  const clickIds = present({
    fbp:last?.fbp ?? first?.fbp,
    fbc,
    gclid:last?.gclid ?? first?.gclid,ttclid:last?.ttclid ?? first?.ttclid,
  })
  const user = present({
    email:identity.email?.trim().toLowerCase(),phone:identity.phone?.replace(/\D/g,''),
    ipAddress:client?.client_ip_address,userAgent:client?.client_user_agent,
    firstName:identity.firstName,lastName:identity.lastName,city:identity.city,
    state:identity.state,zip:identity.zip,country:identity.country,
    externalId:identity.externalId?.trim() || anonymous_id,visitorId:zernio_visitor_id,
  })
  return {
    eventName:names[event.event_name],eventId:event.event_id,eventTime,
    ...((event.event_name==='contact' || event.event_name==='lead') && Object.keys(data).length && {platformData:data}),
    actionSource:event.source === 'app' ? 'app' : 'web',
    ...(event.value_cents != null && {value:event.value_cents/100}),
    ...(event.currency && {currency:event.currency}),
    ...(sourceUrl && {sourceUrl}),...(campaign && {campaign:{name:campaign}}),
    ...(event.items.length && {items:event.items.map(i=>({id:i.sku ?? i.item_id,quantity:i.quantity,
      ...(i.price_cents != null && {price:i.price_cents/100})}))}),
    user:{...user,...(Object.keys(clickIds).length && {clickIds})},
  }
}
function retryAfter(header: string | null) {
  if (!header) return
  const ms = /^\d+$/.test(header) ? Number(header)*1000 : Date.parse(header)-Date.now()
  if (ms > 0) return Math.min(ms,MAX_TRACKING_BACKOFF_MS)
}

export class ZernioTrackingAdapter implements TrackingDestinationAdapter {
  readonly name = 'zernio'
  readonly mode: TrackingMode
  readonly enabled: boolean
  get testCodeConfigured() { return !!this.config.testCode }
  get warnings() { return this.config.errors }
  constructor(private readonly config = zernioConfig(), private readonly send: typeof fetch = fetch) {
    this.mode = config.mode
    this.enabled = config.enabled
  }

  async deliver(event: TrackingPayload, identity: Identity = {}): Promise<Delivery> {
    const {profileId,destinations,base,origin,apiKey,testCode,errors,mode} = this.config
    const refund = event.event_name === 'order_refunded'
    const original = event.metadata.original_event_id
    const method = refund ? 'DELETE' : 'POST'
    const path = '/v2/tracking/events' + (refund
      ? `/${encodeURIComponent(original ?? '')}?profileId=${encodeURIComponent(profileId ?? '')}` : '')
    const wire = wireEvent(event,identity,origin)
    const body = {profileId:profileId || null,events:[wire],...(destinations && {destinations}),
      ...(mode === 'test' && {testCode})}
    const {clickIds,...fields} = wire.user
    const preview = {...wire,user:{...hashed(fields),...(clickIds && {clickIds:hashed(clickIds)})}}
    const request = {method,path,idempotencyKey:event.event_id,...(!refund && {
      body:{...body,events:[preview],...(mode === 'test' && {testCode:'[redacted]'})}})}
    if (errors.length) return {request,status:'failed',error:errors.join(', ')}
    if (event.payment_stage==='invoice_full' && event.event_name==='purchase' && !identity.email?.trim())
      return {request,status:'failed',error:'Invoice payer unavailable',retry:true}
    if (!event.event_id || (refund && !original) || (wire.eventName === 'Purchase' &&
        (!event.currency || !Number.isSafeInteger(event.value_cents) || event.value_cents! <= 0)))
      return {request,status:'failed',error:'Invalid tracking receipt'}
    if (mode === 'dry_run') return {request,status:'skipped_dry_run'}
    // Response bodies can echo identifiers and credentials. Keep bounded, scrubbed diagnostics only.
    const sensitive = [apiKey,testCode,...Object.values<string>(fields),...Object.values<string>(clickIds ?? {})]
    const safe = (raw: unknown) => {
      if (typeof raw !== 'string') return ''
      let text = raw
      for (const value of sensitive) if (value) text = text.replaceAll(value,'[redacted]')
      return text.replace(/\S+@\S+|(?:\+?\d[ .()-]?){7,}|(?:bearer|token|api[_-]?key|secret)[ :=]+\S+/gi,'[redacted]').slice(0,200)
    }
    try {
      const result = await this.send(base+path,{method,redirect:'error',signal:AbortSignal.timeout(10000),
        headers:{Authorization:'Bearer '+apiKey,'Idempotency-Key':event.event_id,...(!refund && {'Content-Type':'application/json'})},
        ...(!refund && {body:JSON.stringify(body)})})
      const httpStatus = result.status
      const data = await result.json().catch(()=>null)
      const code = safe(data?.error?.code ?? data?.code ?? data?.error)
      const reason = safe(data?.error?.message ?? data?.message)
      const common = {request,httpStatus,response:{code,reason}}
      if (refund && (httpStatus === 404 || (httpStatus === 422 && /\b(?:platform_)?not_supported\b/i.test(code+' '+reason))))
        return {...common,status:'not_supported_by_platform',error:code || reason || 'Original event not found',retry:false}
      if (!result.ok) {
        const retry = [408,409,429].includes(httpStatus) || httpStatus>=500
        return {...common,status:'failed',error:[String(httpStatus),code,reason].filter(Boolean).join(' '),retry,
          retryAfterMs:retry ? retryAfter(result.headers.get('retry-after')) : undefined}
      }
      if (!refund && (!data || typeof data !== 'object' || Array.isArray(data)))
        return {...common,status:'failed',error:'Invalid delivery response',retry:true}
      const results = Array.isArray(data?.destinations) ? data.destinations : []
      const queued = data?.queuedDestinations
      const noDestination = Array.isArray(data?.warnings) && data.warnings.some(w=>(w?.code ?? w)==='no_destination')
      const response = {destinations:results.length,...(Number.isInteger(queued) && {queuedDestinations:queued}),
        ...(noDestination && {warnings:['no_destination']})}
      if (refund && results.length && results.every(d=>d?.status === 'not_supported'))
        return {request,httpStatus,response,status:'not_supported_by_platform',retry:false}
      if (!refund && noDestination && queued === 0 && !results.length)
        return {request,httpStatus,response,status:'failed',error:'no_destination',retry:false}
      const failures: string[] = []
      for (const d of [data,...results]) {
        const list = Array.isArray(d?.failures) ? d.failures : []
        if (!list.length && !(Number(d?.eventsFailed)>0) && d?.status !== 'failed') continue
        const reasons = list.slice(0,5).map(f=>safe(f?.message ?? f?.reason ?? f?.error?.message ?? f?.error ?? f?.code ?? f))
        if (d.status === 'failed') reasons.push(safe(d.error?.message ?? d.error ?? d.message))
        failures.push([safe(d.platform ?? d.destinationId),...reasons].filter(Boolean).join(' ') || 'Destination rejected events')
      }
      if (failures.length) return {request,httpStatus,status:'partial_failed',error:failures.join(', ').slice(0,500),
        response:{...response,failures:failures.slice(0,10)},retry:true}
      return {request,httpStatus,status:'sent',response}
    } catch {
      return {request,status:'failed',error:'Tracking request failed or timed out',retry:true}
    }
  }
}
