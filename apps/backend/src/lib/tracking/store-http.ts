import type { AuthenticatedMedusaRequest, MedusaRequest, MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { parseStoreTrackingAttribution, parseStoreTrackingEvent, TrackingInputError } from '../../shared/contracts'
import TrackingService, { attribution, snapshot, type TrackingTarget } from '../../modules/tracking/service'
import { accountIp, requestLimiter } from '../account-rate-limit'
import { AccountError } from '../../modules/customer-account/errors'

const limit = requestLimiter()
export async function limitTrackingIp(req: MedusaRequest,res: MedusaResponse,next: (error?: unknown)=>void) {
  try { await limit([['tracking:'+accountIp(req),60]]) }
  catch (error) {
    if (!(error instanceof AccountError) || error.status!==429) return next(error)
    res.setHeader('Retry-After',String(error.retryAfter))
    res.status(429).json({code:error.code,retry_after_seconds:error.retryAfter})
    return
  }
  next()
}

function store(run: (req: MedusaRequest,res: MedusaResponse,actor?: string)=>Promise<unknown>) {
  return async (req: MedusaRequest,res: MedusaResponse) => {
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
    target = {entity_type:'session',entity_id:input.anonymous_id!}
  }
  const service = req.scope.resolve<TrackingService>('tracking')
  const session = target.entity_type!=='session' && input.anonymous_id
    ? await attribution(service.db,'session',input.anonymous_id) : undefined
  const record = await service.merge(target,session ? {
    ...input,first_touch:session.first_touch_json ?? input.first_touch,
    last_touch:input.last_touch ?? session.last_touch_json,
    zernio_visitor_id:session.zernio_visitor_id ?? input.zernio_visitor_id,
  } : input)
  return res.json({entity_type:target.entity_type,entity_id:target.entity_id,source_locked:record.source_locked})
})

export const storeEvent = store(async (req,res,actor)=>{
  const event = parseStoreTrackingEvent(req.body)
  const allowed = (process.env.ANALYTICS_STORE_OUTBOX_EVENTS ?? 'lead,add_to_cart,begin_checkout,payment_card_viewed')
    .split(',').map(name=>name.trim())
  let queued = false
  if (allowed.includes(event.event_name)) {
    const service = req.scope.resolve<TrackingService>('tracking')
    const target: TrackingTarget = actor ? {entity_type:'customer',entity_id:actor,customer_id:actor}
      : {entity_type:'session',entity_id:event.attribution.anonymous_id ?? event.event_id}
    const prior = await attribution(service.db,target.entity_type,target.entity_id)
    if (prior) {
      const saved = snapshot(prior)
      event.attribution = prior.crm_contact_id ? saved : {...event.attribution,
        first_touch:saved.first_touch ?? event.attribution.first_touch,
        last_touch:event.attribution.last_touch ?? saved.last_touch,
        anonymous_id:saved.anonymous_id ?? event.attribution.anonymous_id,
        zernio_visitor_id:saved.zernio_visitor_id ?? event.attribution.zernio_visitor_id}
    }
    queued = await service.enqueue(target,event)
  }
  res.status(202).json({event_id:event.event_id,queued})
})
