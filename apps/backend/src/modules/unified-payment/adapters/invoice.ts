import type { MedusaContainer } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { capturePaymentWorkflow } from '@medusajs/medusa/core-flows'
import type { Pool } from 'pg'
import { invoiceOrder, invoiceView, invoiceOrderSnapshot, invoiceRecord, invoiceRecordByToken, invoiceStatus } from '../../../lib/invoices'
import { invoiceReceiptPayment } from '../../../lib/invoice-receipt'
import { capturedPurchases } from '../../../lib/tracking/native'
import { capturedSessions } from '../../payment-shared/payment-contact'
import { oceanPaidTimes } from '../../payment-shared/ocean-payment-time'
import { resolveWooInvoice } from '../../../lib/woo-invoice-links'
import { parseUnifiedInvoiceDisplayId, unifiedInvoiceSummarySchema, assertCardPaymentContact, type UnifiedCreate, type UnifiedResolve } from '../../../shared/contracts'
import { installmentItems } from '../../oceanpayment/installments'
import { invoiceKey } from '../../payment-shared/target'
import { minorUnits } from '../../payment-shared/money-amount'
import { sha256 } from '../../payment-shared/security'
import { postingFact } from '../payment-fact'
import { postLocally, retireCartSessions } from '../posting'
import { absent, changed, provider, type FulfillmentAdapter, type Intent, type Quote } from '../types'

function summary(view:any,sharePath:boolean) {
  return unifiedInvoiceSummarySchema.parse({
    ...view,created_at:new Date(view.created_at).toISOString(),
    items:view.items.map((item:any)=>({...item,quantity:Number(item.quantity),unit_price:Number(item.unit_price)})),
    ocean_sandbox:view.payment_config?.ocean_sandbox===true,
    payment_path:sharePath?view.payment_path:undefined,
  })
}

export class InvoiceAdapter implements FulfillmentAdapter {
  constructor(private scope:MedusaContainer,private pool:Pool) {}
  private async quote(record:any,preview=false,sharePath=false):Promise<Quote & {
    status:string; nativeTargetOrderId:string|null
  }> {
    const order=preview?await invoiceOrder(this.scope,record):await invoiceOrderSnapshot(this.scope,record,this.pool)
    const collection=order.payment_collections.find(c=>c.id===record.payment_collection_id)
    const cents=Number(minorUnits(record.amount))
    if (order.metadata?.is_invoice!==true || String(record.display_id)!==String(order.display_id) ||
        order.currency_code!==record.currency_code || minorUnits(order.total)!==BigInt(cents) ||
        !collection || minorUnits(collection.amount)!==BigInt(cents) || collection.currency_code!==order.currency_code) changed()
    // The legacy page's return flag is only a browser hint. Retain server receipts.
    const sanitized={...record,installment_return_session_id:null,klarna_return_session_id:null}
    const status=invoiceStatus(sanitized,order)
    // A partial payment is also a conflict for an intent covering the full bill.
    if (!preview && order.payment_collections.some(c=>Number(c.captured_amount)>0 &&
        (c.id!==collection.id || minorUnits(c.captured_amount)!==BigInt(cents) || Number(c.refunded_amount)>0))) changed()
    const invoice=preview?summary(invoiceView(sanitized,order),sharePath):undefined
    if (invoice && status==='paid') {
      const times=await oceanPaidTimes(this.pool,capturedSessions(order))
      invoice.receipt_payment=unifiedInvoiceSummarySchema.shape.receipt_payment.parse(
        invoiceReceiptPayment(order.payment_collections,record.amount,times))
      invoice.tracking_purchases=capturedPurchases(order,'invoice')
    }
    const paymentVersion=Number(record.payment_version??0)
    const legacyWoo=record.created_by==='api:woo-bill' && /^1\d{5}$/.test(String(record.display_id))
    const revision=sha256(JSON.stringify([String(record.display_id),cents,record.currency_code,paymentVersion,
      record.contact_version??0,record.target_order_id??null]))
    return {type:'invoice',invoice,status,nativeTargetOrderId:order.metadata.target_order_id??null,
      id:order.id,display:String(record.display_id),revision,cents,currency:record.currency_code,
      customer:order.customer_id,owner:order.email,resources:[invoiceKey(order.id)],items:installmentItems(order),
      paid:!['unpaid','failed'].includes(status),plan:{collection:collection.id,paymentVersion,
        targetOrderId:record.target_order_id??null,exempt:order.metadata.no_ocean_limit===true,
        ...(legacyWoo?{legacyWoo:true}:{})}}
  }
  async resolve({target,contact}:UnifiedResolve,create?:UnifiedCreate):Promise<Quote> {
    if (target.kind!=='invoice' && target.kind!=='legacy_invoice') absent()
    const legacy=target.kind==='legacy_invoice'
    const key=legacy?target.key:target.token
    const embeddedId=parseUnifiedInvoiceDisplayId(key)
    if (legacy && embeddedId!==null && String(embeddedId)!==target.number) absent()
    const sharePath=legacy && !key.startsWith('irt_')
    const woo=await resolveWooInvoice(this.scope,legacy && embeddedId===null?target.number:undefined,
      key,create?'payment':'unified-view')
    const payer=contact && assertCardPaymentContact({...contact,same_address:!contact.billing_address,contact_version:1},
      create?provider(create.channel):'paypal_ppcp')
    if (woo?.view) {
      const v=woo.view,cents=Number(minorUnits(v.amount)),display=String(v.display_id)
      return {type:'invoice',invoice:summary(v,sharePath),id:v.id,display,cents,currency:v.currency_code,plan:{},resources:[invoiceKey(v.id)],
        paid:v.status!=='unpaid',contact:payer,revision:sha256(JSON.stringify([display,cents,v.currency_code,0,0,null]))}
    }
    const record=woo?.record??(legacy?await invoiceRecord(target.number,target.key):await invoiceRecordByToken(target.token))
    if (record.created_by==='api:woo-bill' && process.env.WOO_INVOICE_LINKS_ENABLED!=='true' &&
        !key.startsWith('irt_')) absent()
    const q=await this.quote(record,!create,sharePath)
    if (q.invoice && !q.paid && woo?.prefill) {
      q.invoice.email ||= woo.prefill.email
      q.invoice.shipping_address ??= woo.prefill.shipping_address
      q.invoice.billing_address ??= woo.prefill.billing_address
    }
    return {...q,contact:payer}
  }
  private async check(i:Intent,stage:'before_capture'|'posting') {
    const q=await this.quote(await invoiceRecord(i.target_display_ref))
    if (q.id!==i.target_id || q.display!==i.target_display_ref || q.plan.collection!==i.plan_json.collection ||
        q.cents!==Number(i.amount_cents) || q.currency!==i.currency_code || (q.customer??null)!==i.customer_id ||
        (q.owner??null)!==i.owner_email || q.plan.paymentVersion!==i.plan_json.paymentVersion) changed()
    // The full revision protects checkout. After debit a note edit must not
    // invalidate the frozen payer, amount or allocation. For older plans the
    // original target is also recorded on the native order at invoice creation.
    const target='targetOrderId' in i.plan_json ? i.plan_json.targetOrderId : q.nativeTargetOrderId
    if (q.revision!==i.target_revision && (stage==='before_capture' || q.plan.targetOrderId!==target)) changed()
    // A crash can occur after the local capture but before marking the intent
    // settled. Only this exact posting may recover an already-paid invoice.
    if (q.paid && !(stage==='posting' && q.status==='paid' && i.posting_session_id &&
        (await postingFact(this.pool,i.posting_session_id,i.target_id))?.source_session===i.intent_no)) changed()
  }
  retireSessions(sessions:import('../../customization/store').Row[]) {return retireCartSessions(this.scope,sessions)}
  validate(i:Intent) {
    return this.check(i,'before_capture')
  }
  async fulfill(i:Intent) {
    const collection=i.plan_json.collection
    await this.check(i,'posting')
    await postLocally(this.scope,this.pool,i,collection,async session=>{
      if (await postingFact(this.pool,session,i.target_id)) return
      const service=this.scope.resolve(Modules.PAYMENT)
      const payment=await service.authorizePaymentSession(session,{})
      if (!payment) throw new Error('Invoice authorization incomplete')
      if (!payment.captured_at) await capturePaymentWorkflow(this.scope).run({input:{payment_id:payment.id}})
      if (!await postingFact(this.pool,session,i.target_id)) throw new Error('Invoice posting incomplete')
    })
    return {orderId:i.target_id,display:i.target_display_ref}
  }
}
