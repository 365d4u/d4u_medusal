import { createHash } from 'node:crypto'
import type { TrackingClient, TrackingPayload } from '../../modules/tracking/service'
import { freshMetaFbc, metaProductContentId, trackingMetadataValue, trackingUnixSeconds, type StandardTrackingEventName,
  type TrackingDeliveryMode, type TrackingMode } from '../../shared/contracts'
import { visitorIp, visitorUserAgent } from '../../shared/contracts/tracking-client'
import { isCrmInquiry, productionGates, retryAfter, storefrontOrigin, type Delivery, type Identity, type TrackingDestinationAdapter } from './adapter'
import { eventSourceUrl } from './zernio'
import { metaPhone } from './phone'

type Names = Partial<Record<StandardTrackingEventName,string>>
const meta:Names = {view_item:'ViewContent',search:'Search',add_to_cart:'AddToCart',
  crm_inquiry_contacted:'Contact',crm_inquiry_qualified:'Lead',
  begin_checkout:'InitiateCheckout',add_payment_info:'AddPaymentInfo',lead:'Lead',contact:'Contact',
  open_contact_widget:'OpenContactWidget',complete_registration:'CompleteRegistration',purchase:'Purchase',custom_payment_received:'Purchase'}
const pinterest:Names = {view_item:'page_visit',search:'search',add_to_cart:'add_to_cart',
  crm_inquiry_qualified:'lead',
  lead:'lead',contact:'lead',complete_registration:'signup',
  purchase:'checkout',custom_payment_received:'checkout'}

interface CapiConfig {
  enabled:boolean
  mode:TrackingDeliveryMode
  pixelId?:string|null
  adAccountId?:string
  accessToken?:string
  testEventCode?:string|null
  env?:NodeJS.ProcessEnv
}

const sha = (value:string)=>[createHash('sha256').update(value).digest('hex')]
function userData(event:TrackingPayload,identity:Identity,isMeta:boolean) {
  // Shared payment links can be funded by someone other than the owner.
  const isolated = event.order_type==='invoice' || event.payment_stage==='invoice_full' || identity.verifiedCardPayer ||
    identity.differentPayer || !!event.metadata.payment_card_id || event.metadata.page_type?.startsWith('payment_card')
  const attribution = isolated ? {} : event.attribution
  const {first_touch:first,last_touch:last} = attribution
  const previous = last as TrackingClient | undefined
  const client = isolated && event.source==='server' ? identity.payerClient : event.client
  const fbc = freshMetaFbc(attribution,Date.now(),Date.parse(event.event_time))
  const fbp = last?.fbp ?? first?.fbp
  const epik = last?.epik ?? attribution.epik ?? first?.epik
  const email = identity.email?.trim().toLowerCase()
  const phone = metaPhone(identity.phone,identity.country)
  const external = !isolated && (event.external_id || identity.externalId?.trim() || attribution.anonymous_id)
  const ip = visitorIp(client?.client_ip_address,previous?.client_ip_address)
  const ua = visitorUserAgent(client?.client_user_agent) ?? visitorUserAgent(previous?.client_user_agent)
  return {
    ...(email && {em:sha(email)}),...(phone && {ph:sha(phone)}),...(external && {external_id:sha(external)}),
    ...(ip && {client_ip_address:ip}),...(ua && {client_user_agent:ua}),
    ...(isMeta && fbp && {fbp}),...(isMeta && fbc && {fbc}),...(!isMeta && epik && {click_id:epik}),
  }
}

abstract class DirectCapi implements TrackingDestinationAdapter {
  abstract readonly name:'meta_capi'|'pinterest_capi'
  readonly mode:TrackingMode
  readonly enabled:boolean
  readonly testCodeConfigured:boolean
  constructor(private readonly config:CapiConfig,private readonly send:typeof fetch = fetch) {
    this.mode = config.mode==='disabled' ? 'dry_run' : config.mode
    this.enabled = config.enabled && config.mode!=='disabled'
    this.testCodeConfigured = !!config.testEventCode
  }

  async deliver(event:TrackingPayload,identity:Identity = {}):Promise<Delivery> {
    const {accessToken,adAccountId,pixelId,testEventCode,env=process.env} = this.config
    const isMeta = this.name==='meta_capi'
    const event_name = (isMeta ? meta : pinterest)[event.event_name]
    const request = {method:'POST',event_name}
    if (!this.enabled || !event_name || (isCrmInquiry(event.event_name) && event.source!=='server')) return {status:'not_supported_by_platform',request,
      response:{reason:event.event_name==='order_refunded' ? 'refund_not_supported' : 'unsupported_event'}}
    const fail = (error:string):Delivery=>({status:'failed',request,error,retry:false})
    const purchase = event.event_name==='purchase' || event.event_name==='custom_payment_received'
    const prefix = event.order_type==='invoice' ? 'inv_pay_' : event.order_type==='custom' ? 'cst_pay_' : 'std_pay_'
    if (!event.event_id || (purchase && (event.source!=='server' || !event.currency || !Number.isSafeInteger(event.value_cents) ||
        event.value_cents!<=0 || !event.event_id.startsWith(prefix) || !/^[\w.:-]+$/.test(event.event_id.slice(prefix.length)) ||
        (event.payment_id && event.event_id!==prefix+event.payment_id)))) return fail('Invalid tracking receipt')
    if (this.mode==='dry_run') return {status:'skipped_dry_run',request}
    const test = this.mode==='test'
    if (!test && (this.mode!=='production' || !Object.values(productionGates(env)).every(Boolean))) return fail('Production gated')
    if (!accessToken || !(isMeta ? /^\d{4,24}$/.test(pixelId ?? '') : /^\d{1,32}$/.test(adAccountId ?? '')))
      return fail('Missing CAPI configuration')
    if (test && isMeta && !testEventCode?.trim()) return fail('Missing test_event_code')
    if (event.event_name==='custom_payment_received' && event.metadata.payment_card_id && !identity.verifiedCardPayer)
      return {status:'not_supported_by_platform',request,response:{reason:'unverified_card_payer'}}
    const user_data = userData(event,identity,isMeta)
    if (!Object.keys(user_data).length) return {status:'not_supported_by_platform',request,response:{reason:'missing_match_key'}}
    const content_ids = event.items.flatMap(item=>metaProductContentId(item.item_id,item.sku) ?? [])
    const product = metaProductContentId(event.metadata.product_id)
    if (!content_ids.length && product) content_ids.push(product)
    const order_id = event.order_id || event.metadata.order_id || event.metadata.custom_order_id
    const safeMetaField = (key: 'channel' | 'placement') => {
      if (!event.metadata[key]) return undefined
      try { return trackingMetadataValue(key,event.metadata[key]) } catch { return undefined }
    }
    const contactChannel = isMeta && event.event_name==='contact' ? safeMetaField('channel') : undefined
    const contactPlacement = isMeta && (event.event_name==='contact' || event.event_name==='open_contact_widget')
      ? safeMetaField('placement') : undefined
    const custom_data = {...(event.currency && {currency:event.currency}),
      ...(event.value_cents!=null && {value:isMeta ? event.value_cents/100 : (event.value_cents/100).toFixed(2)}),
      ...(order_id && {order_id}),...(content_ids.length && {content_ids,content_type:'product'}),
      ...(contactChannel && {content_category:contactChannel,channel:contactChannel}),
      ...(contactPlacement && {placement:contactPlacement,...(event.event_name==='contact' && {content_name:contactPlacement})})}
    const event_source_url = eventSourceUrl(event,identity,storefrontOrigin(env.ANALYTICS_STOREFRONT_ORIGIN)?.origin)
    const data = [{event_name,event_time:trackingUnixSeconds(event.event_time),event_id:event.event_id,
      action_source:isMeta ? 'website' : 'web',event_source_url,user_data,custom_data}]
    const url = isMeta ? new URL('https://graph.facebook.com/v21.0/'+pixelId+'/events') :
      new URL('https://api.pinterest.com/v5/ad_accounts/'+adAccountId+'/events')
    if (isMeta) url.searchParams.set('access_token',accessToken)
    else if (test) url.searchParams.set('test','true')
    try {
      const result = await this.send(url.href,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
        headers:{'Content-Type':'application/json',...(!isMeta && {Authorization:'Bearer '+accessToken})},
        body:JSON.stringify({data,...(test && isMeta && {test_event_code:testEventCode})})})
      const httpStatus = result.status
      const json = await result.json().catch(()=>null)
      // No upstream messages, URLs or match keys in delivery logs or diagnostics.
      const received = isMeta ? json?.events_received : json?.num_events_processed
      const response = {received:Number.isSafeInteger(received) ? received : null}
      if (result.ok && received===1) return {status:'sent',request,response,httpStatus}
      const retry = httpStatus===408 || httpStatus===429 || httpStatus>=500 || (result.ok && received==null)
      return {status:'failed',request,response,httpStatus,error:result.ok ? 'CAPI event not accepted' : 'CAPI HTTP '+httpStatus,
        retry,retryAfterMs:retry ? retryAfter(result.headers.get('retry-after')) : undefined}
    } catch { return {status:'failed',request,error:'CAPI request failed or timed out',retry:true} }
  }
}

export class MetaCapiTrackingAdapter extends DirectCapi { readonly name = 'meta_capi' }
export class PinterestCapiTrackingAdapter extends DirectCapi { readonly name = 'pinterest_capi' }
