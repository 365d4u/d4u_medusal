import { recordRuleEvent } from './rules'
import { storefrontOrigin } from './adapter'
import { trackingPageUrl } from '../../shared/contracts'
import { trackingClient } from './client'
import type { AuthenticatedMedusaRequest, MedusaRequest, MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { isPaymentLinkSubmission, parseStoreTrackingAttribution, parseStoreTrackingEvent, TrackingInputError } from '../../shared/contracts'
import TrackingService, { attribution, sessionSource, snapshot, storeLastTouch, type TrackingDatabase, type TrackingTarget } from '../../modules/tracking/service'
import { accountIp, requestLimiter } from '../account-rate-limit'
import { AccountError } from '../../modules/customer-account/errors'

const limit = requestLimiter()
export async function limitTrackingIp(req: MedusaRequest,res: MedusaResponse,next: (error?: unknown)=>void) {
  if (ignorePreview(req,res)) return
  try { await limit([['tracking:'+accountIp(req),60]]) }
  catch (error) {
    if (!(error instanceof AccountError) || error.status!==429) return next(error)
    res.setHeader('Retry-After',String(error.retryAfter))
    res.status(429).json({code:error.code,retry_after_seconds:error.retryAfter})
    return
  }
  next()
}

function previewPath(value: unknown) {
  if (typeof value !== 'string') return false
  let decoded = value
  // Decode both a nested landing_page query value and an encoded path.
  for (let pass = 0; pass < 3; pass++) {
    const path = decoded.replace(/\\/g,'/').replace(/\/+/g,'/')
    if (/\/(?:preview\/landing|account\/preview-orders)(?:[/?#&]|$)/i.test(path)) return true
    try { decoded = decodeURIComponent(path) } catch { break }
  }
  return false
}

function ignorePreview(req: MedusaRequest,res: MedusaResponse) {
  const body = req.body as Record<string,any> | undefined
  const preview = req.headers?.['x-d4u-preview-mode'] !== undefined ||
    [req.headers?.referer,body?.referer,body?.page_url,body?.first_touch?.landing_page,body?.last_touch?.landing_page,
      body?.attribution?.first_touch?.landing_page,body?.attribution?.last_touch?.landing_page].some(previewPath)
  if (preview) res.status(202).json({ ignored: true, queued: false, code: 'PREVIEW_IGNORED' })
  return preview
}

function store(run: (req: MedusaRequest,res: MedusaResponse,actor?: string)=>Promise<unknown>) {
  return async (req: MedusaRequest,res: MedusaResponse) => {
    if (ignorePreview(req,res)) return
    const auth = (req as AuthenticatedMedusaRequest).auth_context
    const actor = auth?.actor_type==='customer' ? auth.actor_id : undefined
    try { await run(req,res,actor) }
    catch (error) {
      if (!(error instanceof TrackingInputError)) throw error
      res.status(400).json({code:'INVALID_TRACKING_INPUT'})
    }
  }
}

export const storeAttribution = store(async (req,res,actor)=>{
  const {cart_id,customer_id,...input} = parseStoreTrackingAttribution(req.body)
  let target: TrackingTarget
  if (cart_id) {
    const channels = (req as MedusaStoreRequest).publishable_key_context?.sales_channel_ids
    const {data:[cart]} = await req.scope.resolve('query').graph({entity:'cart',filters:{id:cart_id},
      fields:['customer_id','customer.has_account','sales_channel_id','completed_at']})
    if (!cart?.sales_channel_id || !channels?.includes(cart.sales_channel_id) || cart.completed_at)
      return res.status(404).json({code:'CART_NOT_FOUND'})
    if (cart.customer_id && cart.customer?.has_account !== false && cart.customer_id!==actor)
      return res.status(actor ? 403 : 401).json({code:'CART_OWNERSHIP_CONFLICT'})
    target = {entity_type:'cart',entity_id:cart_id,customer_id:cart.customer_id}
  } else if (customer_id) {
    if (customer_id!==actor) return res.status(actor ? 403 : 401).json({code:'CUSTOMER_MISMATCH'})
    target = {entity_type:'customer',entity_id:actor,customer_id:actor}
  } else {
    target = {entity_type:'session',entity_id:input.anonymous_id!,customer_id:actor}
  }
  const service = req.scope.resolve<TrackingService>('tracking')
  const session = target.entity_type!=='session' && input.anonymous_id
    ? await sessionSource(service.db,input.anonymous_id,actor) : undefined
  const saved = snapshot(session)
  const first_touch = saved.first_touch ?? input.first_touch
  let last = storeLastTouch(input.last_touch,saved) ?? first_touch
  // Login pages do not read GA cookies. Preserve the same public touch only
  // after sessionSource atomically claims the session for this customer.
  const prior = saved.last_touch
  if (target.entity_type==='customer' && prior?.ga_client_id && prior.captured_at &&
      last?.captured_at===prior.captured_at && !last.ga_client_id && !last.ga_session_id) {
    last = {...last,ga_client_id:prior.ga_client_id,...(prior.ga_session_id && {ga_session_id:prior.ga_session_id})}
  }
  const client = trackingClient(req)
  const record = await service.merge(target,{
    ...input,first_touch,
    last_touch:last || (target.entity_type!=='customer' && Object.keys(client).length)
      ? {...last,...client} : undefined,
    zernio_visitor_id:session?.zernio_visitor_id ?? input.zernio_visitor_id,
  })
  return res.json({entity_type:target.entity_type,entity_id:target.entity_id,source_locked:record.source_locked})
})

async function resolveViewedCard(db: TrackingDatabase, metadata: Record<string,string>) {
  // Older clients put the public number in payment_card_id. Invoice IDs are already stable.
  const number = metadata.payment_card_no ?? metadata.payment_card_id
  if (!number || number.startsWith('order_')) return
  try {
    const {rows:[card]} = await db.query<{id:string;card_no:string}>(
      'SELECT id,card_no FROM d4u_custom_payment_card WHERE card_no=$1 AND deleted_at IS NULL LIMIT 1',[number])
    if (card) {
      metadata.payment_card_id = card.id
      metadata.payment_card_no = card.card_no
    }
  } catch { console.warn('Payment card tracking lookup failed') }
}

export const storeEvent = store(async (req,res,actor)=>{
  const origin = storefrontOrigin(process.env.ANALYTICS_STOREFRONT_ORIGIN)?.origin ?? 'https://www.365d4u.com'
  if (req.body && typeof req.body==='object' && 'rule_id' in req.body) {
    const receipt = await recordRuleEvent(req.scope.resolve<TrackingService>('tracking').db,req.body,origin)
    return res.status(202).json(receipt)
  }
  const event = parseStoreTrackingEvent(req.body)
  const page = trackingPageUrl(event.page_url,origin)
  if (page) event.page_url = page
  else delete event.page_url
  const allowed = (process.env.ANALYTICS_STORE_OUTBOX_EVENTS ?? 'view_item,search,contact,open_contact_widget,lead,add_to_cart,begin_checkout,add_payment_info,payment_card_viewed')
    .split(',').map(name=>name.trim())
  let queued = false
  if (allowed.includes(event.event_name)) {
    const service = req.scope.resolve<TrackingService>('tracking')
    const isolated = event.event_name==='payment_card_viewed' || event.metadata.page_type?.startsWith('payment_card')
    if (isolated) {
      actor = undefined
      // The shared parser retains only the submission's page-local UUID.
      if (!isPaymentLinkSubmission(event.event_name,event.metadata.page_type)) event.attribution = {}
    }
    const target: TrackingTarget = actor ? {entity_type:'customer',entity_id:actor,customer_id:actor}
      : {entity_type:'session',entity_id:event.attribution.anonymous_id ?? event.event_id}
    const adTouch = [event.attribution.last_touch,event.attribution.first_touch].some(t=>
      t && (t.ad_id || t.epik || t.platform || t.ad_account_id))
    const prior = !isolated && await attribution(service.db,target.entity_type,target.entity_id)
    if (prior && (!prior.customer_id || prior.customer_id===actor)) {
      const saved = snapshot(prior)
      event.attribution = prior.crm_contact_id ? saved : {...event.attribution,
        first_touch:saved.first_touch ?? event.attribution.first_touch,
        last_touch:storeLastTouch(event.attribution.last_touch,saved),
        anonymous_id:saved.anonymous_id ?? event.attribution.anonymous_id,
        zernio_visitor_id:saved.zernio_visitor_id ?? event.attribution.zernio_visitor_id}
    }
    if (adTouch && !isolated && (!prior || !prior.customer_id || prior.customer_id===actor) &&
        (event.attribution.first_touch || event.attribution.last_touch) && (actor || event.attribution.anonymous_id)) {
      await service.merge(target,event.attribution)
    }
    if (event.event_name==='payment_card_viewed') await resolveViewedCard(service.db,event.metadata)
    if (isolated && event.event_name==='add_payment_info') {
      event.metadata = {page_type:event.metadata.page_type}
      event.items = []
    }
    const client = !isolated || event.event_name==='add_payment_info' ? trackingClient(req) : {}
    queued = await service.enqueue(target,Object.keys(client).length ? {...event,client} : event)
  }
  res.status(202).json({event_id:event.event_id,queued})
})
