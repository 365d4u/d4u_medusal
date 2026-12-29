/// <reference lib="es2022.intl" />
import { createHash } from 'node:crypto'
import { CONTACT_CHANNELS, isGaClientId, isGaSessionId, TRACKING_MODES,
  type StandardTrackingEvent, type TrackingAdapterCard, type TrackingMode } from '../../shared/contracts'
import { isCrmInquiry, isGa4Conversion, prodAllowed, retryAfter, storefrontOrigin,
  type Delivery, type Identity, type TrackingDestinationAdapter } from './adapter'
import { amountParam, paymentMethod, promotionCode } from './purchase-dimensions'
import { purchasePrefixes } from './authoritative'

const collect = 'https://www.google-analytics.com/mp/collect'
const debug = 'https://www.google-analytics.com/debug/mp/collect'
const currencies = new Set(Intl.supportedValuesOf('currency'))

export function ga4MpConfig(env: NodeJS.ProcessEnv = process.env) {
  const enabled = env.ANALYTICS_GA4_MP_ENABLED==='true'
  const rawMode = env.ANALYTICS_GA4_MP_MODE || 'dry_run'
  const mode = TRACKING_MODES.find(m=>m===rawMode) ?? 'dry_run'
  const id = env.ANALYTICS_GA4_MEASUREMENT_ID?.trim()
  const measurementId = id && /^G-[A-Z0-9]{4,20}$/.test(id) ? id : undefined
  const secret = (env.GA4_MP_API_SECRET || env.ANALYTICS_GA4_API_SECRET)?.trim()
  const endpoint = env.ANALYTICS_GA4_MP_ENDPOINT?.trim() || collect
  const origin = storefrontOrigin(env.ANALYTICS_STOREFRONT_ORIGIN)
  const missingEnv = [
    ...(!measurementId ? ['ANALYTICS_GA4_MEASUREMENT_ID'] : []),
    ...(!secret ? ['ANALYTICS_GA4_API_SECRET'] : []),
    ...(!enabled ? ['ANALYTICS_GA4_MP_ENABLED'] : []),
    ...(mode==='production' && !origin ? ['ANALYTICS_STOREFRONT_ORIGIN'] : []),
  ]
  const errors: string[] = []
  if (mode!==rawMode) errors.push('Invalid ANALYTICS_GA4_MP_MODE')
  if (id && !measurementId) errors.push('Invalid ANALYTICS_GA4_MEASUREMENT_ID')
  // A secret is appended to this URL. Accept only Google's exact collection endpoints.
  if (![collect,'https://region1.google-analytics.com/mp/collect'].includes(endpoint))
    errors.push('Invalid ANALYTICS_GA4_MP_ENDPOINT')
  if (mode!=='dry_run') {
    if (!id) errors.push('Missing ANALYTICS_GA4_MEASUREMENT_ID')
    if (!secret) errors.push('Missing ANALYTICS_GA4_API_SECRET')
    if (mode==='production' && !prodAllowed(env,origin))
      errors.push('GA4 production requires a production environment and an allowed HTTPS storefront origin')
  }

  // The credential only enters the outgoing URL, never serializable configuration or previews.
  function requestUrl() {
    const url = new URL(mode==='test' ? debug : endpoint)
    url.searchParams.set('measurement_id',measurementId!)
    url.searchParams.set('api_secret',secret!)
    return url.toString()
  }
  return {enabled,mode,measurementId,missingEnv,errors,requestUrl}
}

function digest(id: string) {
  return createHash('sha256').update(id).digest()
}

function transactionId(id: string) {
  return /^(?:(?:std|inv)_pay_(?:pay_)?[a-zA-Z0-9]{1,80}|cst_pay_tr_[a-f0-9-]{1,36})$/.test(id) &&
    !/_\d{7,}$/.test(id) ? id : digest(id).toString('hex')
}

function orderSource(event: StandardTrackingEvent) {
  if (event.order_type==='invoice' || event.payment_stage==='invoice_full') return 'invoice'
  if (event.order_type==='custom') return event.metadata.order_source==='custom_deposit' ? 'custom_deposit' : 'custom_card'
  return 'standard'
}

const purchasePaymentStages = new Set([
  'standard_full','custom_deposit','custom_installment','custom_final','invoice_full',
])

function purchasePaymentStage(value: unknown) {
  return typeof value==='string' && purchasePaymentStages.has(value) ? value : undefined
}

function clientContext(event: StandardTrackingEvent, identity: Identity, receipt: string) {
  const {order_type,attribution} = event
  const accountOrInquiry = event.event_name==='complete_registration' || isCrmInquiry(event.event_name)
  const refund = event.event_name==='order_refunded'
  // Invoice recipients and card owners may be different from the payer. Never
  // stitch their browser or customer identifiers onto a payment link receipt.
  const memberDeposit = orderSource(event)==='custom_deposit' && event.metadata.payment_card_id?.startsWith('cc_ss_')
  const isolated = !accountOrInquiry && (identity.verifiedCardPayer || identity.differentPayer || event.payment_stage==='invoice_full' ||
    (order_type!=='standard' && !memberDeposit))
  const touches = isolated ? [] : [attribution.last_touch,attribution.first_touch]
  const touch = touches.find(t=>isGaClientId(t?.ga_client_id))
  const seed = !isolated && (attribution.anonymous_id || identity.externalId ||
    (isCrmInquiry(event.event_name) && event.external_id))
  const hash = digest(seed || receipt)
  const client_id = touch?.ga_client_id ?? (hash.readUInt32BE(0)+'.'+hash.readUInt32BE(4))
  // Registration requires a matching client. Retain the legacy session-only
  // purchase fallback. Refunds require a matching client and session.
  const session = !touch && !accountOrInquiry && !refund
    ? touches.find(t=>isGaSessionId(t?.ga_session_id))?.ga_session_id : touch?.ga_session_id
  const time = Date.parse(event.event_time)
  const age = Date.now()-time
  const body = {client_id,...(age>=0 && age<=72*3600_000 && {timestamp_micros:time*1000})}
  const engagement = {engagement_time_msec:1,...(isGaSessionId(session) && {session_id:Number(session)})}
  return {body,engagement}
}

function conversionBody(event: StandardTrackingEvent, identity: Identity) {
  const {currency,value_cents,event_id,order_type,metadata} = event
  if (!event_id) return
  const refund = event.event_name==='order_refunded'
  const receipt = refund ? metadata.original_event_id : event_id
  // recordReceipt pairs refunds with the capture/tranche, never the order ID.
  if (refund) {
    const prefix = order_type && purchasePrefixes[order_type]
    if (!prefix || typeof receipt!=='string' || !receipt.startsWith(prefix) || !receipt.slice(prefix.length).trim()) return
  }
  const {body,engagement} = clientContext(event,identity,receipt)
  if (isCrmInquiry(event.event_name)) {
    const qualified = event.event_name==='crm_inquiry_qualified'
    const channel = CONTACT_CHANNELS.find(c=>c===metadata.channel)
    const source = metadata.qualification_source
    const amount = qualified && currency && currencies.has(currency.toUpperCase()) &&
      value_cents!=null && Number.isSafeInteger(value_cents) && value_cents>0
      ? {value:value_cents/100,currency:currency.toUpperCase()} : {}
    return {...body,events:[{name:qualified ? 'generate_lead' : 'contact',params:{...engagement,...amount,
      ...(channel && {channel}),...(qualified && (source==='agent' || source==='ai') && {qualification_source:source})}}]}
  }
  if (event.event_name==='complete_registration') {
    const method = ['email_otp','google','apple','password'].includes(metadata.method) ? metadata.method : 'unknown'
    return {...body,events:[{name:'sign_up',params:{...engagement,method}}]}
  }
  if (!currency || !/^[a-z]{3}$/i.test(currency) || !currencies.has(currency.toUpperCase()) ||
      value_cents==null || !Number.isSafeInteger(value_cents) || value_cents<=0) return
  const value = value_cents/100
  const payment_method = paymentMethod(metadata?.payment_method)
  const paymentParams = payment_method ? {payment_method,payment_type:payment_method} : {}
  const params = {...engagement,transaction_id:transactionId(receipt),currency:currency.toUpperCase(),value,
    order_source:orderSource(event),...paymentParams}
  // Native lines describe the full order even for partial refunds. Custom
  // allocations also lack refunded quantities, so report only the amount.
  if (refund) return {...body,events:[{name:'refund',params}]}
  // Use only server receipt IDs and catalog identifiers. A custom SKU, order
  // title, or invoice description can be free text, including a person's name.
  const item_name = order_type==='custom' ? 'Custom order' : order_type==='invoice' ? 'Invoice' : 'Product'
  const items = event.items.map(({item_id,quantity,price_cents})=>{
    const catalogId = order_type!=='custom' && /^(variant|ordli|item)_[A-Za-z0-9]{1,80}$/.test(item_id) && !/_\d{7,}$/.test(item_id)
      ? item_id : 'item_'+digest(item_id).toString('hex').slice(0,24)
    return {item_id:catalogId,item_name,quantity,...(price_cents!=null && {price:price_cents/100})}
  })
  if (items.some(item=>!Number.isSafeInteger(item.quantity) || item.quantity<=0 ||
      (item.price!=null && (!Number.isFinite(item.price) || item.price<0)))) return
  if (!items.length) items.push({item_id:'receipt',item_name,quantity:1,price:value})
  const shipping = amountParam(metadata?.shipping_cents), tax = amountParam(metadata?.tax_cents)
  const coupon = promotionCode(metadata?.coupon)
  const payment_stage = purchasePaymentStage(event.payment_stage ?? metadata?.payment_stage)
  return {...body,events:[{name:'purchase',params:{...params,items,
    ...(payment_stage && {payment_stage}),...(coupon && {coupon}),
    ...(shipping!=null && {shipping}),...(tax!=null && {tax})}}]}
}

export class Ga4MpTrackingAdapter implements TrackingDestinationAdapter {
  readonly name = 'ga4_mp'
  readonly subscription = 'ga4_conversions'
  readonly mode: TrackingMode
  readonly enabled: boolean
  get warnings() { return this.enabled ? this.config.errors : [] }
  get card(): TrackingAdapterCard {
    const {enabled,mode,measurementId,missingEnv,errors} = this.config
    const status = !enabled ? (missingEnv.length>1 ? 'unconfigured' : 'disabled') :
      errors.length ? 'unconfigured' : mode==='production' ? 'active' : mode
    return {key:this.name,enabled,mode,status,implemented:true,missing_env:missingEnv,supported_events:['purchase','sign_up','refund','contact','generate_lead'],
      ...(measurementId && {measurement_id:measurementId})}
  }
  constructor(private readonly config = ga4MpConfig(), private readonly send: typeof fetch = fetch) {
    this.mode = config.mode
    this.enabled = config.enabled
  }

  async deliver(event: StandardTrackingEvent, identity: Identity = {}): Promise<Delivery> {
    const {enabled,mode,errors,requestUrl} = this.config
    // Refunds inherit payment_card_id from the original tranche. Manual
    // tranches have no GA purchase, so only Zernio may reverse them.
    const syntheticLead = mode==='test' && event.event_name==='lead' && event.source==='server'
    if (!enabled || (!syntheticLead && !isGa4Conversion(event)) ||
        (event.event_name==='order_refunded' && event.order_type==='custom' && !event.metadata.payment_card_id))
      return {status:'not_supported_by_platform',request:{}}
    if (errors.length) return {status:'failed',request:{},error:errors.join(', '),retry:false}
    const body = syntheticLead ? {client_id:'123.456',events:[{name:'generate_lead',params:{session_id:1}}]}
      : conversionBody(event,identity)
    if (!body) return {status:'failed',request:{},error:'Invalid GA4 conversion',retry:false}
    const [{name,params}] = body.events
    const request = {method:'POST',path:mode==='test' ? '/debug/mp/collect' : '/mp/collect',
      body:{...body,client_id:'[redacted]',events:[{name,params:{...params,...(params.session_id && {session_id:'[redacted]'})}}]}}
    if (mode==='dry_run') return {request,status:'skipped_dry_run'}
    const json = JSON.stringify(body)
    if (Buffer.byteLength(json)>=130000) return {request,status:'failed',error:'GA4 request too large',retry:false}
    try {
      const result = await this.send(requestUrl(),{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
        headers:{'Content-Type':'application/json'},body:json})
      const httpStatus = result.status
      if (!result.ok) {
        const retry = httpStatus===408 || httpStatus===429 || httpStatus>=500
        return {request,httpStatus,status:'failed',error:'GA4 HTTP '+httpStatus,retry,
          retryAfterMs:retry ? retryAfter(result.headers.get('retry-after')) : undefined}
      }
      // Google returns an empty 2xx in production. Only debug provides validation.
      if (mode==='production') return {request,httpStatus,status:'sent'}
      const data = await result.json().catch(()=>null)
      if (!Array.isArray(data?.validationMessages))
        return {request,httpStatus,status:'failed',error:'Invalid GA4 validation response',retry:true}
      const count = data.validationMessages.length
      const response = {validationMessages:count}
      return count ? {request,httpStatus,response,status:'failed',error:'GA4 validation failed',retry:false}
        : {request,httpStatus,response,status:'sent'}
    } catch {
      // Transport errors and debug responses may echo the full URL or payload.
      return {request,status:'failed',error:'GA4 request failed or timed out',retry:true}
    }
  }
}
