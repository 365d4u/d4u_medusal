import { createHash } from 'node:crypto'
import { TRACKING_MODES, trackingUnixSeconds, type StandardTrackingEvent, type StandardTrackingEventName,
  type TrackingMode } from '../../shared/contracts'
import { MAX_TRACKING_BACKOFF_MS, type Delivery, type Identity, type TrackingDestinationAdapter } from './adapter'

const names: Record<StandardTrackingEventName,string> = {
  page_view:'PageView',view_item:'ViewContent',search:'Search',add_to_wishlist:'AddToWishlist',
  lead:'Lead',add_to_cart:'AddToCart',begin_checkout:'InitiateCheckout',payment_card_viewed:'PaymentCardViewed',
  complete_registration:'CompleteRegistration',purchase:'Purchase',custom_payment_received:'Purchase',order_refunded:'Refund',
}
function destinations(raw?: string) {
  if (!raw?.trim()) return undefined
  const ids: unknown = raw.trim().startsWith('[') ? JSON.parse(raw) : raw.split(',').map(s=>s.trim())
  if (!Array.isArray(ids) || !ids.length || !ids.every(id=>typeof id === 'string' && /^[\w.:-]{1,200}$/.test(id)))
    throw new Error('Invalid destination IDs')
  return ids as string[]
}
function prodAllowed(env: NodeJS.ProcessEnv) {
  try {
    const origin = new URL(env.ANALYTICS_STOREFRONT_ORIGIN ?? '')
    const hosts = (env.ANALYTICS_ZERNIO_ALLOWED_PROD_HOSTS ?? '365d4u.com,www.365d4u.com').split(',').map(h=>h.trim().toLowerCase())
    return env.NODE_ENV === 'production' && (env.BUSINESS_ENVIRONMENT ?? 'production') === 'production' &&
      origin.protocol === 'https:' && !origin.username && !origin.password &&
      origin.pathname === '/' && !origin.search && !origin.hash && hosts.includes(origin.host)
  } catch { return false }
}
export function zernioConfig(env: NodeJS.ProcessEnv = process.env) {
  const enabled = env.ANALYTICS_ZERNIO_ENABLED === 'true'
  const raw = env.ANALYTICS_ZERNIO_MODE || 'dry_run'
  const mode = TRACKING_MODES.find(m=>m===raw) ?? 'dry_run'
  const apiKey = env.ANALYTICS_ZERNIO_API_KEY?.trim()
  const profileId = env.ANALYTICS_ZERNIO_PROFILE_ID?.trim()
  const testCode = env.ANALYTICS_ZERNIO_TEST_CODE?.trim()
  const base = (env.ANALYTICS_ZERNIO_API_BASE_URL || 'https://zernio.com/api').replace(/\/+$/,'')
  const errors: string[] = []
  let destinationIds: string[] | undefined
  try { destinationIds = destinations(env.ANALYTICS_ZERNIO_DESTINATION_IDS) }
  catch { errors.push('Invalid ANALYTICS_ZERNIO_DESTINATION_IDS') }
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
    if (mode === 'production' && !prodAllowed(env))
      errors.push('Production requires NODE_ENV=production, BUSINESS_ENVIRONMENT=production if set, and an allowed storefront origin')
  }
  return {enabled,mode,apiKey,profileId,testCode,base,destinationIds,errors}
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
function wireEvent(event: StandardTrackingEvent, identity: Identity) {
  const {first_touch:first,last_touch:last,anonymous_id,zernio_visitor_id} = event.attribution
  const user: Record<string,string> = {}
  const fields = {
    email:identity.email?.trim().toLowerCase(),phone:identity.phone?.replace(/\D/g,''),
    externalId:identity.externalId?.trim() || anonymous_id,visitorId:zernio_visitor_id,
    fbclid:last?.fbclid ?? first?.fbclid,gclid:last?.gclid ?? first?.gclid,
    fbp:last?.fbp ?? first?.fbp,fbc:last?.fbc ?? first?.fbc,
  }
  for (const [key,value] of Object.entries(fields)) if (value) user[key] = value
  const data = { ...event.metadata,order_type:event.order_type,payment_stage:event.payment_stage,
    ...(event.value_cents != null && {value:event.value_cents/100,currency:event.currency}),
    contents:event.items.map(i=>({id:i.sku ?? i.item_id,quantity:i.quantity,
      ...(i.price_cents != null && {item_price:i.price_cents/100})})) }
  return {eventName:names[event.event_name],eventId:event.event_id,eventTime:trackingUnixSeconds(event.event_time),
    user,customData:data}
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

  async deliver(event: StandardTrackingEvent, identity: Identity = {}): Promise<Delivery> {
    const {profileId,destinationIds,base,apiKey,testCode,errors,mode} = this.config
    const refund = event.event_name === 'order_refunded'
    const original = event.metadata.original_event_id
    const method = refund ? 'DELETE' : 'POST'
    const path = '/v2/tracking/events' + (refund ? '/'+encodeURIComponent(original ?? '') : '')
    const wire = wireEvent(event,identity)
    const body = {profileId:profileId || null,...(destinationIds && {destinationIds}),
      ...(mode === 'test' && {testCode}),...(!refund && {events:[wire]})}
    const hashed = Object.fromEntries(Object.entries(wire.user).map(([key,v])=>[key,digest(v)]))
    const preview = {...wire,user:hashed,customData:{...wire.customData,
      ...(event.metadata.search_term && {search_term:'[redacted]'})}}
    const request = {method,path,idempotencyKey:event.event_id,body:{...body,...(mode === 'test' && {testCode:'[redacted]'}),
      ...(!refund && {events:[preview]})}}
    if (errors.length) return {request,status:'failed',error:errors.join(', ')}
    if (!event.event_id || (refund && !original) || (wire.eventName === 'Purchase' &&
        (!event.currency || !Number.isSafeInteger(event.value_cents) || event.value_cents! <= 0)))
      return {request,status:'failed',error:'Invalid tracking receipt'}
    if (mode === 'dry_run') return {request,status:'skipped_dry_run'}
    // Response bodies can echo identifiers and credentials. Keep bounded, scrubbed diagnostics only.
    const safe = (raw: unknown) => {
      if (typeof raw !== 'string') return ''
      let text = raw
      for (const value of [apiKey,testCode,...Object.values(wire.user)]) if (value) text = text.replaceAll(value,'[redacted]')
      return text.replace(/\S+@\S+|(?:\+?\d[ .()-]?){7,}|(?:bearer|token|api[_-]?key|secret)[ :=]+\S+/gi,'[redacted]').slice(0,200)
    }
    try {
      const result = await this.send(base+path,{method,redirect:'error',signal:AbortSignal.timeout(10000),
        headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json','Idempotency-Key':event.event_id},
        body:JSON.stringify(body)})
      const httpStatus = result.status
      const data = await result.json().catch(()=>null)
      const code = safe(data?.error?.code ?? data?.code ?? data?.error)
      const reason = safe(data?.error?.message ?? data?.message)
      const common = {request,httpStatus,response:{code,reason}}
      if (refund && httpStatus === 422 && /\b(?:platform_)?not_supported\b/i.test(code+' '+reason))
        return {...common,status:'not_supported_by_platform',error:code || reason}
      if (!result.ok) return {...common,status:'failed',error:[String(httpStatus),code,reason].filter(Boolean).join(' '),
        retry:httpStatus===429 || httpStatus>=500 || httpStatus===408,
        retryAfterMs:httpStatus===429 ? retryAfter(result.headers.get('retry-after')) : undefined}
      if (!refund && (!data || typeof data !== 'object' || Array.isArray(data)))
        return {...common,status:'failed',error:'Invalid delivery response',retry:true}
      const results = Array.isArray(data?.destinations) ? data.destinations : []
      const failures: string[] = []
      for (const d of [data,...results]) {
        const list = Array.isArray(d?.failures) ? d.failures : []
        if (!list.length && !(Number(d?.eventsFailed)>0)) continue
        const reasons = list.slice(0,5).map(f=>safe(f?.message ?? f?.reason ?? f?.error?.message ?? f?.error ?? f?.code ?? f))
        failures.push([safe(d.platform ?? d.destinationId),...reasons].filter(Boolean).join(' ') || 'Destination rejected events')
      }
      if (failures.length) return {request,httpStatus,status:'partial_failed',error:failures.join(', ').slice(0,500),
        response:{failures:failures.slice(0,10)},retry:true}
      return {request,httpStatus,status:'sent',response:{destinations:results.length}}
    } catch {
      return {request,status:'failed',error:'Tracking request failed or timed out',retry:true}
    }
  }
}
