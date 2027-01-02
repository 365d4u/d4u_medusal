import type { MedusaContainer } from '@medusajs/framework/types'
import { minorUnits } from '../../modules/payment-shared/money-amount'
import { database } from '../../modules/payment-shared/security'
import { attribution, mergeAttribution, snapshot, type TrackingDatabase } from '../../modules/tracking/service'
import { metaProductContentId, purchaseSignals, parseAttributionSnapshot, trackingText, type TrackingItem } from '../../shared/contracts'
import type { Pool } from 'pg'
import { loadPaidOrder } from '../paid-order-reader'
import { paymentMethod, promotionCode } from './purchase-dimensions'
import { purchaseEventId, recentCapture, recordReceipt } from './authoritative'

type Adjustments = { adjustments?: { code?: string }[] }
interface NativeOrder {
  shipping_total?: unknown
  tax_total?: unknown
  shipping_methods?: Adjustments[]
  promotions?: { code?: string }[]
  id: string
  display_id?: number
  customer_id?: string | null
  metadata?: Record<string,unknown> | null
  currency_code: string
  items: (Adjustments & {id:string; variant_id?:string; variant_sku?:string; quantity:number; unit_price:unknown})[]
  payment_collections: {payments: {
    id:string; captured_at?:string | Date; currency_code:string
    provider_id?: string
    data?: { method?: string; payment_method?: string; binding?: { method?: string } }
    captures: {amount:unknown}[]
    refunds: {id:string; status:string; amount:unknown; created_at:string | Date}[]
  }[]}[]
}

// Read-only snapshot from the same captured payments and allocation units as the outbox.
// The asynchronous order subscriber may not have enqueued its rows yet.
export function capturedPurchases(order: NativeOrder, type: 'standard' | 'invoice') {
  try {
    if (order.metadata?.custom_order_id || order.metadata?.d4u_ledger_authority === 'customization_module') return []
    const content_ids = order.items.map(i=>type==='invoice' ? i.variant_sku || i.variant_id || i.id
      : metaProductContentId(i.variant_id || i.id,i.variant_sku))
    return purchaseSignals(order.payment_collections.flatMap(c=>c.payments ?? []).flatMap(payment=>{
      if (!payment.captured_at || !recentCapture(payment.captured_at) ||
          !payment.captures?.length || payment.currency_code?.toLowerCase()!==order.currency_code.toLowerCase()) return []
      return [{event_id:purchaseEventId(type,payment.id),currency:order.currency_code.toUpperCase(),
        ...(type==='standard' && {captured_at:new Date(payment.captured_at).toISOString()}),
        value_cents:Number(payment.captures.reduce((sum,c)=>sum+minorUnits(c.amount),0n)),content_ids}]
    }))
  } catch { return [] }
}

export async function checkoutPurchases(scope: MedusaContainer, id: string) {
  try {
    const {data:[order]} = await scope.resolve('query').graph({entity:'order',filters:{id},fields:[
      'metadata','currency_code','items.id','items.variant_id','items.variant_sku',
      ...['id','currency_code','captured_at','captures.amount'].map(key=>'payment_collections.payments.'+key),
    ]})
    return capturedPurchases(order as unknown as NativeOrder,'standard')
  } catch { return [] }
}

function legacySource(metadata: NativeOrder['metadata']) {
  const raw = metadata?.d4u_attribution_v1
  if (!raw || typeof raw !== 'object') return
  try {
    const touch = (value?: Record<string,unknown>) => {
      if (!value) return
      const {utm_id,landing_path,...other} = value
      return {...other,campaign_id:utm_id,landing_page:landing_path}
    }
    const {first_touch,last_touch} = raw as Record<string,Record<string,unknown>>
    return parseAttributionSnapshot({first_touch:touch(first_touch),last_touch:touch(last_touch)})
  } catch { return }
}

function amountField(key: string, value: unknown) {
  if (value == null) return {}
  try {
    const cents = /^0(?:\.0+)?$/.test(String(value)) ? 0 : Number(minorUnits(value))
    if (Number.isSafeInteger(cents) && cents>=0) return { [key]:String(cents) }
  } catch { /* Optional dimensions must not suppress the payment. */ }
  return {}
}

interface NativeSignal {
  paymentId?: string
  refundOnly?: boolean
  refundId?: string
}

export async function projectNativeOrder(db: TrackingDatabase, order: NativeOrder, cartId?: string, signal: NativeSignal = {}) {
  if (order.metadata?.custom_order_id || order.metadata?.d4u_ledger_authority === 'customization_module') return
  const invoice = order.metadata?.is_invoice === true
  const target = {entity_type:invoice ? 'invoice' as const : 'order' as const,entity_id:order.id,customer_id:order.customer_id}
  const cart = cartId && await attribution(db,'cart',cartId)
  const source = cart ? snapshot(cart) : legacySource(order.metadata) ??
    (order.customer_id ? snapshot(await attribution(db,'customer',order.customer_id)) : {})
  if (Object.keys(source).length) await mergeAttribution(db,target,source,true)
  const payments = order.payment_collections.flatMap(c=>c.payments ?? [])
  const coupon = [...(order.promotions ?? []), ...[...order.items,...(order.shipping_methods ?? [])]
    .flatMap(line=>line.adjustments ?? [])].map(p=>promotionCode(p.code)).find(Boolean)
  // A receipt with multiple payments has no reliable share of the order totals.
  const totals = payments.length===1 ? {...amountField('shipping_cents',order.shipping_total),
    ...amountField('tax_cents',order.tax_total)} : {}
  for (const payment of payments) {
    if (signal.paymentId && payment.id !== signal.paymentId) continue
    if (!payment.captured_at || !payment.captures?.length || !payment.currency_code ||
        payment.currency_code.toLowerCase() !== order.currency_code?.toLowerCase()) continue
    const actual = payment.captures.reduce((sum,capture)=>sum+minorUnits(capture.amount),0n)
    const items: TrackingItem[] = order.items.map(item=>{
      const line: TrackingItem = {item_id:item.variant_id || item.id,quantity:Number(item.quantity)}
      try {
        if (item.variant_sku) line.sku = trackingText(item.variant_sku,128)
        line.price_cents = Number(minorUnits(item.unit_price))
      } catch { /* A free line or an invalid optional SKU must not lose the receipt. */ }
      return line
    })
    const method = paymentMethod(payment.data?.binding?.method,payment.data?.method,payment.data?.payment_method,payment.provider_id)
    const receipt = {payment_id:payment.id,
      ...(invoice && order.display_id && {invoice_no:String(order.display_id)}),currency:payment.currency_code,items,
      metadata:{order_id:order.id,...(invoice && {payment_card_id:order.id}),...totals,
        ...(method && {payment_method:method}),...(coupon && {coupon})},
      order_type:invoice ? 'invoice' as const : 'standard' as const,
      payment_stage:invoice ? 'invoice_full' as const : 'standard_full' as const}
    // Refunding an old order must not publish a historical purchase.
    if (!signal.refundOnly) await recordReceipt(db,target,{...receipt,time:payment.captured_at,value_cents:Number(actual)})
    for (const refund of payment.refunds ?? []) {
      if (signal.refundId && signal.refundId !== refund.id) continue
      if (refund.status === 'succeeded') await recordReceipt(db,target,{...receipt,refund_id:refund.id,
        time:refund.created_at,value_cents:Number(minorUnits(refund.amount))})
    }
  }
}

// Either signal can arrive before the other. Read committed state using public
// Medusa relationships and let the unique receipt key absorb duplicate notices.
export async function trackNative(scope: MedusaContainer, id: string, event = 'order.placed', refundId?: string) {
  const byPayment = event.startsWith('payment.')
  const query = scope.resolve('query')
  const orderId = byPayment ? (await query.graph({entity:'payment',filters:{id},
    fields:['payment_collection.order.id']})).data[0]?.payment_collection?.order?.id : id
  if (!orderId) return
  const {data:[order]} = await query.graph({entity:'order',filters:{id:orderId},fields:[
    'id','display_id','customer_id','metadata','currency_code','items.id','items.variant_id','items.variant_sku','items.quantity','items.unit_price',
    'shipping_total','tax_total','items.adjustments.code','shipping_methods.adjustments.code',
    'items.tax_lines.*','shipping_methods.*','shipping_methods.tax_lines.*','credit_lines.*','summary.*',
    ...['id','provider_id','data','currency_code','captured_at','captures.amount','refunds.id','refunds.amount','refunds.status','refunds.created_at']
      .map(key=>'payment_collections.payments.'+key),
  ]})
  if (!order) return
  const {data:[link]} = await query.graph({entity:'order_cart',filters:{order_id:orderId},fields:['cart_id']})
  await projectNativeOrder(database(process.env.DATABASE_URL!),order as unknown as NativeOrder,link?.cart_id,
    {paymentId:byPayment ? id : undefined,refundOnly:event==='payment.refunded',refundId})
}

/**
 * Pure-PG Tracking Purchase Outbox publisher for direct-settled invoices
 * (`d4u_invoice` and direct-settled legacy `"order"` invoices that bypass `postLocally()`).
 */
export async function trackDirectSettledInvoice(db: Pool, orderId: string) {
  const order = await loadPaidOrder(db, orderId)
  if (!order) return
  await projectNativeOrder(db, order as unknown as NativeOrder)
}
