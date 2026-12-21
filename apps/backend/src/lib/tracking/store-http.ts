import { isIP } from 'node:net'
import type { AuthenticatedMedusaRequest, MedusaRequest, MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { isPaymentLinkSubmission, parseStoreTrackingAttribution, parseStoreTrackingEvent, TrackingInputError } from '../../shared/contracts'
import TrackingService, { attribution, sessionSource, snapshot, storeLastTouch, type TrackingClient, type TrackingDatabase, type TrackingTarget } from '../../modules/tracking/service'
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

// These are delivery hints, never used for authentication or rate limiting.
function trackingClient(req: MedusaRequest): TrackingClient {
  const candidates = [req.headers?.['x-forwarded-for'],req.headers?.['x-real-ip'],req.ip]
  const ip = candidates.flatMap(value=>String(value ?? '').split(','))
    .map(value=>value.trim()).find(value=>!value.includes('%') && isIP(value))
  const ua = req.headers?.['user-agent']?.replace(/[\x00-\x1f\x7f-\x9f]/g,' ').trim().slice(0,512)
  return {...(ip && {client_ip_address:ip}),...(ua && {client_user_agent:ua})}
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
  const last = storeLastTouch(input.last_touch,saved) ?? first_touch
  const client = trackingClient(req)
  const record = await service.merge(target,{
    ...input,first_touch,
    last_touch:last || (target.entity_type==='session' && Object.keys(client).length)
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
  const event = parseStoreTrackingEvent(req.body)
  const allowed = (process.env.ANALYTICS_STORE_OUTBOX_EVENTS ?? 'contact,lead,add_to_cart,begin_checkout,add_payment_info,payment_card_viewed')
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
    const prior = !isolated && await attribution(service.db,target.entity_type,target.entity_id)
    if (prior && (!prior.customer_id || prior.customer_id===actor)) {
      const saved = snapshot(prior)
      event.attribution = prior.crm_contact_id ? saved : {...event.attribution,
        first_touch:saved.first_touch ?? event.attribution.first_touch,
        last_touch:storeLastTouch(event.attribution.last_touch,saved),
        anonymous_id:saved.anonymous_id ?? event.attribution.anonymous_id,
        zernio_visitor_id:saved.zernio_visitor_id ?? event.attribution.zernio_visitor_id}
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
