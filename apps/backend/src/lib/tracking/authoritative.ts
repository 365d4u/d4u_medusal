import { businessEnvironment } from '../../modules/payment-shared/environment'
import { resolveRootCustomer } from '../../modules/customer-account/customer-root'
import { paymentMethod } from './purchase-dimensions'
import { parseAttributionSnapshot, trackingId, trackingIsoTime, trackingText, type StandardTrackingEvent,
  type AttributionSnapshot, type TrackingItem, type TrackingOrderType, type TrackingPaymentStage } from '../../shared/contracts'
import { attribution, mergeAttribution, snapshot, enqueue, type TrackingClient, type TrackingDatabase, type TrackingTarget } from '../../modules/tracking/service'

export function bestEffort(work: () => Promise<unknown>) {
  void Promise.resolve().then(work).catch(()=>console.warn('Tracking projection failed after commit'))
}

type OrderReference = { id: string; customer_id: string; crm_contact_id?: string | null }
type CustomOrderReference = OrderReference & { source?: string; order_no: string; sku: string; currency_code: string }
export async function customSource(db: TrackingDatabase, order: OrderReference, raw?: unknown, cardContact?: string | null) {
  const target = {entity_type:'custom_order' as const,entity_id:order.id,customer_id:order.customer_id}
  const existing = await attribution(db,'custom_order',order.id)
  if (existing?.source_locked) return existing
  let source: AttributionSnapshot = {}
  // A malformed optional browser snapshot cannot discard a verified CRM source.
  try { source = parseAttributionSnapshot(raw ?? {},true) }
  catch { console.warn('Ignored invalid custom attribution snapshot') }
  const contact = existing?.crm_contact_id ?? order.crm_contact_id ?? cardContact
  if (contact) {
    try { source.crm_contact_id = trackingId(contact) }
    catch { console.warn('Ignored invalid attribution contact') }
  }
  // Draft and receipt both pass here. Explicit order/card touches take precedence.
  if (!existing?.first_touch_json && !existing?.last_touch_json && !source.first_touch && !source.last_touch) {
    const customer = await attribution(db,'customer',order.customer_id)
    if (customer) source = {...snapshot(customer),...source}
  }
  if (Object.keys(source).length) return mergeAttribution(db,target,source,true)
  return existing
}

type Receipt = {
  order_type: TrackingOrderType
  payment_stage: TrackingPaymentStage
  invoice_no?: string
  payment_id: string
  refund_id?: string
  currency: string
  value_cents: number
  time: string | Date
  items: TrackingItem[]
  metadata: Record<string,string>
}
export const purchasePrefixes = {standard:'std_pay_',invoice:'inv_pay_',custom:'cst_pay_'} as const
// Payment allocation generates tr_<UUIDv4>. Its digit runs can coincidentally
// match the free-text card-number filter. Keep the exact ID for receipt deduplication.
const trancheId = /^tr_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export function purchaseEventId(type: TrackingOrderType, id: string) {
  if (type === 'custom' && typeof id === 'string' && trancheId.test(id)) return purchasePrefixes.custom + id
  return purchasePrefixes[type] + trackingId(id)
}

// Bound receipt replays to Meta's browser / server deduplication window.
export function recentCapture(time: string | Date) {
  const age = Date.now() - new Date(time).getTime()
  return age >= -5*60*1000 && age < 48*60*60*1000
}

async function customerDimensions(db:TrackingDatabase,target:TrackingTarget,paymentId?:string) {
  // Guest receipts can already be bound to an authoritative customer via an
  // allocated order even when no registered Medusa account exists.
  let customerNo:string|undefined
  if (paymentId) {
    const {rows:[tables]} = await db.query(`SELECT to_regclass('public.d4u_order_source') AS sources,
      to_regclass('public.d4u_order_payment_link') AS payments`)
    const invoice = target.entity_type==='invoice'
    if (invoice ? tables?.payments : tables?.sources) {
      const {rows} = invoice ? await db.query(`SELECT DISTINCT o.customer_no FROM public.d4u_order_payment_link l
        JOIN public.d4u_order o ON o.id=l.order_id AND o.deleted_at IS NULL
        WHERE l.source_kind='invoice' AND l.source_ref IN ($1,$3) AND l.business_env=$2`,[paymentId,businessEnvironment(),target.entity_id])
        : await db.query(`SELECT o.customer_no FROM public.d4u_order_source s
          JOIN public.d4u_order o ON o.id=s.order_id AND o.deleted_at IS NULL
          WHERE s.source_system=$1 AND s.source_key=$2`,
        [target.entity_type==='custom_order' ? 'legacy_custom_order' : 'medusa_native',target.entity_id])
      if (rows.length>1) return {}
      customerNo = rows[0]?.customer_no
    }
  }
  if (!customerNo && !target.customer_id) return {}
  const root = await resolveRootCustomer(db,customerNo ? {customer_no:customerNo} : {medusa_customer_id:target.customer_id!})
  if (!root || !/^CUS\d+$/.test(root.root_customer_no)) return {}
  const {rows:[profile]} = await db.query('SELECT crm_id FROM public.d4u_customer_profile WHERE customer_no=$1',[root.root_customer_no])
  return {external_id:root.root_customer_no,...(profile?.crm_id && /^[\w-]{1,128}$/.test(profile.crm_id) &&
    {crm_customer_id:String(profile.crm_id)})}
}

export async function recordReceipt(db: TrackingDatabase, target: TrackingTarget, input: Receipt) {
  const {order_type,currency,value_cents,items,payment_stage,refund_id,metadata} = input
  if (!Number.isSafeInteger(value_cents) || value_cents <= 0 || !/^[a-z]{3}$/i.test(currency)) throw new Error('Invalid receipt')
  const original = purchaseEventId(order_type,input.payment_id)
  const record = await attribution(db,target.entity_type,target.entity_id)
  const event: StandardTrackingEvent = {
    order_id:target.entity_id,payment_id:input.payment_id,...(input.invoice_no && {invoice_no:input.invoice_no}),
    ...await customerDimensions(db,target,input.payment_id).catch(()=>({})),
    event_id:refund_id ? 'ref_'+trackingId(refund_id) : original,
    event_name:refund_id ? 'order_refunded' : order_type === 'custom' ? 'custom_payment_received' : 'purchase',
    source:'server',event_time:trackingIsoTime(new Date(input.time).toISOString()),order_type,
    payment_stage:refund_id ? 'refund' : payment_stage,currency:currency.toUpperCase(),value_cents,items,
    attribution:snapshot(record),metadata:{...metadata,...(refund_id && {original_event_id:original})},
  }
  return enqueue(db,target,event)
}

export async function customReceipt(db: TrackingDatabase, order: CustomOrderReference,
  input: Pick<Receipt,'payment_id'|'payment_stage'|'value_cents'|'time'|'refund_id'> & { card_id?: string | null; card_no?: string }) {
  await customSource(db,order)
  const target = {entity_type:'custom_order' as const,entity_id:order.id,customer_id:order.customer_id}
  let sku: string | undefined
  try { sku = trackingText(order.sku,128) }
  catch { console.warn('Ignored invalid tracking SKU') }
  // Read the committed allocation, never the browser payment form. A shared
  // card can promote a draft too, so payment_stage alone is insufficient.
  const deposit = order.source==='storefront_self_serve' &&
    (input.payment_stage==='custom_deposit' || !!input.refund_id) &&
    /^cc_(ss|gd)_/.test(input.card_id ?? '')
  const {rows:[tranche]} = await db.query(`SELECT payment_method,provider FROM d4u_custom_payment_tranche
    WHERE id=$1 AND custom_order_id=$2 AND deleted_at IS NULL`,[input.payment_id,order.id])
    .catch(()=>({rows:[]}))
  const method = paymentMethod(tranche?.payment_method,tranche?.provider)
  return recordReceipt(db,target,{...input,order_type:'custom',currency:order.currency_code,
    items:[{item_id:sku ?? order.id,sku,quantity:1,price_cents:input.value_cents}],
    metadata:{custom_order_id:order.id,custom_order_no:order.order_no,
      ...(deposit && {order_source:'custom_deposit'}),...(method && {payment_method:method}),
      ...(input.card_id && {payment_card_id:input.card_id}),
      ...(input.card_no && {payment_card_no:input.card_no})}})
}

export type RegistrationMethod = 'email_otp' | 'google'
export async function registration(db: TrackingDatabase, id: string, method?: RegistrationMethod, client?: TrackingClient) {
  const target = {entity_type:'customer' as const,entity_id:id,customer_id:id}
  return enqueue(db,target,{...await customerDimensions(db,target).catch(()=>({})),event_id:'cust_reg_'+trackingId(id),event_name:'complete_registration',source:'server',
    event_time:new Date().toISOString(),order_type:null,payment_stage:null,currency:null,value_cents:null,items:[],
    ...(client && Object.keys(client).length && {client}),
    attribution:snapshot(await attribution(db,'customer',id)),metadata:method ? {method} : {}})
}
