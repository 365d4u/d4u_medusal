import { visitorIp, visitorUserAgent } from '../../shared/contracts/tracking-client'
import { metaPhone } from './phone'
import { createHash } from 'node:crypto'
import type { TrackingClient, TrackingPayload } from '../../modules/tracking/service'
import { trackingPageUrl, isContactWidgetMetadata, parseAttributionTouch, freshMetaFbc, metaProductContentId, trackingMetadataValue, TRACKING_MODES, trackingObject, trackingUnixSeconds,
  type StandardTrackingEvent, type StandardTrackingEventName, type TrackingAdapterCard, type TrackingMode } from '../../shared/contracts'
import { validInvoiceEmail } from '../invoice-note'
import { isCrmInquiry, prodAllowed, retryAfter, storefrontOrigin, type Delivery, type Identity, type TrackingDestinationAdapter } from './adapter'

const names: Record<StandardTrackingEventName,string | undefined> = {
  crm_inquiry_contacted:undefined,crm_inquiry_qualified:undefined,
  page_view:'PageView',view_item:'ViewContent',search:'Search',add_to_wishlist:'AddToWishlist',
  contact:'Contact',open_contact_widget:'OpenContactWidget',lead:'Lead',add_to_cart:'AddToCart',begin_checkout:'InitiateCheckout',add_payment_info:'AddPaymentInfo',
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
  const missingEnv = [
    ...(!apiKey ? ['ANALYTICS_ZERNIO_API_KEY'] : []),
    ...(!profileId ? ['ANALYTICS_ZERNIO_PROFILE_ID'] : []),
    ...(!enabled ? ['ANALYTICS_ZERNIO_ENABLED'] : []),
    ...(mode==='test' && !testCode ? ['ANALYTICS_ZERNIO_TEST_CODE'] : []),
    ...(mode==='production' && !origin ? ['ANALYTICS_STOREFRONT_ORIGIN'] : []),
  ]
  return {enabled,mode,apiKey,profileId,testCode,base,origin:origin?.origin,destinations,errors,missingEnv}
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

export function eventSourceUrl(event: TrackingPayload, identity: Identity, origin?: string) {
  const {event_name,order_type,payment_stage,metadata,attribution} = event
  const landing = attribution.last_touch?.landing_page ?? attribution.first_touch?.landing_page
  const invoice = event_name==='purchase' && payment_stage==='invoice_full'
  const isolated = identity.verifiedCardPayer || (event_name==='add_payment_info' && metadata.page_type?.startsWith('payment_card'))
  const storefront = origin ?? 'https://www.365d4u.com'
  const paymentPath = '/tracking/meta-payment'
  // Even a public landing page can belong to the recipient instead of the payer.
  if (isolated || invoice || order_type==='invoice' || metadata.payment_card_id || metadata.payment_card_no)
    return storefront+paymentPath
  if (event.source==='app') return publicSourceUrl(landing,origin)
  const current = trackingPageUrl(event.page_url,storefront)
  if (current) return current
  for (const candidate of [attribution.last_touch?.landing_page,attribution.first_touch?.landing_page]) {
    const page = trackingPageUrl(publicSourceUrl(candidate,storefront),storefront)
    if (page) return page
  }
  if (event_name==='order_refunded') return

  switch (event_name) {
    case 'custom_payment_received': return storefront+paymentPath
    case 'purchase':
    case 'add_payment_info': return storefront+(order_type==='custom' ? paymentPath : '/checkout')
    case 'begin_checkout': return storefront+'/checkout'
    case 'complete_registration': return storefront+'/account/login'
    case 'open_contact_widget':
    case 'crm_inquiry_contacted':
    case 'crm_inquiry_qualified':
    case 'contact':
    case 'lead': return storefront+'/contact'
    default: return storefront+'/shop'
  }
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
  for (const key of ['channel','placement','product_id','product_handle','pricing_mode','lead_type']) {
    if (!metadata[key]) continue
    try { data[key] = trackingMetadataValue(key,metadata[key]) }
    catch { /* Exclude malformed historical values. */ }
  }
  return data
}

function unsupported(code: string): Delivery {
  return {status:'not_supported_by_platform',retry:false,request:{},response:{code}}
}

function hasMetaMatchKey(fields: Record<string,string>) {
  return validInvoiceEmail(fields.email ?? '') || ['phone','firstName','lastName','city','state','zip','country','externalId']
    .some(key=>!!fields[key]?.trim())
}

function wireEvent(event: TrackingPayload, identity: Identity, nowMs: number, origin?: string) {
  const invoice = event.event_name==='purchase' && event.payment_stage==='invoice_full'
  // Order attribution can belong to the recipient, even with a complete frozen payer.
  const sharedLink = invoice || identity.verifiedCardPayer ||
    (event.event_name==='custom_payment_received' && !!event.metadata.payment_card_id)
  const {first_touch:first,last_touch:last,anonymous_id,zernio_visitor_id} = sharedLink ? {} : event.attribution
  const eventTime = trackingUnixSeconds(event.event_time)
  const sourceUrl = eventSourceUrl(event,identity,origin)
  const campaign = last?.utm_campaign ?? first?.utm_campaign
  // A shared-link receipt must never fall back to the owner's or a callback's device.
  const client = sharedLink ? identity.payerClient : event.client
  const previous = last as TrackingClient | undefined
  const fbc = freshMetaFbc({first_touch:first,last_touch:last},nowMs,Date.parse(event.event_time))
  const data: Record<string,string> = event.event_name==='open_contact_widget' && isContactWidgetMetadata(event.metadata)
    ? {...conversionData(event.metadata),action:event.metadata.action} : conversionData(event.metadata)
  const catalog = ['view_item','add_to_cart','begin_checkout','add_to_wishlist'].includes(event.event_name) ||
    (event.event_name==='purchase' && event.order_type==='standard')
  const items = event.items.flatMap(i=>{
    const id = catalog ? metaProductContentId(i.item_id,i.sku) : i.sku ?? i.item_id
    return id ? [{id,quantity:i.quantity,...(i.price_cents != null && {price:i.price_cents/100})}] : []
  })
  const ids = items.map(item=>item.id)
  if (!ids.length && data.product_id) ids.push(data.product_id)
  const clickIds = present({
    fbp:last?.fbp ?? first?.fbp,
    fbc,
    gclid:last?.gclid ?? first?.gclid,ttclid:last?.ttclid ?? first?.ttclid,
  })
  const user = present({
    email:identity.email?.trim().toLowerCase(),phone:metaPhone(identity.phone,identity.country),
    ipAddress:visitorIp(client?.client_ip_address,previous?.client_ip_address),
    userAgent:visitorUserAgent(client?.client_user_agent) ?? visitorUserAgent(previous?.client_user_agent),
    firstName:identity.firstName,lastName:identity.lastName,city:identity.city,
    state:identity.state,zip:identity.zip,country:identity.country,
    externalId:sharedLink ? undefined : identity.externalId?.trim() || anonymous_id,visitorId:zernio_visitor_id,
  })
  return {
    eventName:names[event.event_name],eventId:event.event_id,eventTime,
    ...((event.event_name==='contact' || event.event_name==='lead' || event.event_name==='open_contact_widget') && Object.keys(data).length && {platformData:{
      ...data,...(event.metadata.page_type==='product' && data.product_id &&
        {content_ids:[data.product_id],content_type:'product'}),
    }}),
    ...(catalog && ids.length && {platformData:{content_ids:ids,content_type:'product'}}),
    actionSource:event.source === 'app' ? 'app' : 'web',
    ...(event.value_cents != null && {value:event.value_cents/100}),
    ...(event.currency && {currency:event.currency}),
    ...(sourceUrl && {sourceUrl}),...(campaign && {campaign:{name:campaign}}),
    ...(items.length && {items}),
    user:{...user,...(Object.keys(clickIds).length && {clickIds})},
  }
}
export class ZernioTrackingAdapter implements TrackingDestinationAdapter {
  readonly name = 'zernio'
  readonly mode: TrackingMode
  readonly enabled: boolean
  get testCodeConfigured() { return !!this.config.testCode }
  get warnings() { return this.config.errors }
  get card(): TrackingAdapterCard {
    const {enabled,mode,errors,missingEnv} = this.config
    return {key:this.name,enabled,mode,implemented:true,missing_env:missingEnv,covers:['meta_capi_relay'],
      status:errors.length ? 'disabled' : mode==='production' ? 'active' : mode,
      note:'Zernio relays Meta conversions according to its profile forwarding rules or configured destinations.'}
  }
  constructor(private readonly config = zernioConfig(), private readonly send: typeof fetch = fetch,
    private readonly now: () => number = Date.now) {
    this.mode = config.mode
    this.enabled = config.enabled
  }

  async deliver(event: TrackingPayload, identity: Identity = {}): Promise<Delivery> {
    // This relay uses plaintext match fields. CRM conversions are direct-only.
    if (isCrmInquiry(event.event_name)) return unsupported('direct_only')
    if (event.event_name==='open_contact_widget' && (event.source!=='web' || !isContactWidgetMetadata(event.metadata)))
      return unsupported('invalid_contact_widget')
    // Privacy-page views remain first-party only, even for historical outbox rows.
    if (event.event_name==='payment_card_viewed') return unsupported('payment_card_viewed')
    const {profileId,destinations,base,origin,apiKey,testCode,errors,mode} = this.config
    const refund = event.event_name === 'order_refunded'
    const original = event.metadata.original_event_id
    const method = refund ? 'DELETE' : 'POST'
    const path = '/v2/tracking/events' + (refund
      ? `/${encodeURIComponent(original ?? '')}?profileId=${encodeURIComponent(profileId ?? '')}` : '')
    const wire = wireEvent(event,identity,this.now(),origin)
    const body = {profileId:profileId || null,events:[wire],...(destinations && {destinations}),
      ...(mode === 'test' && {testCode})}
    const {clickIds,...fields} = wire.user
    const preview = {...wire,user:{...hashed(fields),...(clickIds && {clickIds:hashed(clickIds)})}}
    const request = {method,path,idempotencyKey:event.event_id,...(!refund && {
      body:{...body,events:[preview],...(mode === 'test' && {testCode:'[redacted]'})}})}
    if (errors.length) return {request,status:'failed',error:errors.join(', ')}
    if (event.payment_stage==='invoice_full' && event.event_name==='purchase' && !validInvoiceEmail(identity.email?.trim() ?? ''))
      return {request,status:'failed',error:'Invoice payer unavailable',retry:true}
    if (!refund && identity.verifiedCardPayer && !validInvoiceEmail(identity.email?.trim() ?? ''))
      return {request,status:'failed',error:'Card payer unavailable',retry:true}
    if (!event.event_id || (refund && !original) || (wire.eventName === 'Purchase' &&
        (!event.currency || !Number.isSafeInteger(event.value_cents) || event.value_cents! <= 0)))
      return {request,status:'failed',error:'Invalid tracking receipt'}
    if (!refund && wire.actionSource==='web' && !hasMetaMatchKey(fields)) {
      if (event.event_name==='custom_payment_received' && event.metadata.payment_card_id)
        return {request,status:'failed',error:'Card payer unavailable',retry:true}
      return unsupported('missing_meta_user_match_key')
    }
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
