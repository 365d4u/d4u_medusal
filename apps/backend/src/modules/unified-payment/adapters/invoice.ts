import type { MedusaContainer } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { capturePaymentWorkflow } from '@medusajs/medusa/core-flows'
import type { Pool } from 'pg'
import { invoiceOrderSnapshot, invoiceRecord, invoiceRecordByToken, invoiceStatus } from '../../../lib/invoices'
import { resolveWooInvoice } from '../../../lib/woo-invoice-links'
import { assertCardPaymentContact, type UnifiedCreate, type UnifiedResolve } from '../../../shared/contracts'
import { installmentItems } from '../../oceanpayment/installments'
import { invoiceKey } from '../../payment-shared/target'
import { minorUnits } from '../../payment-shared/money-amount'
import { sha256 } from '../../payment-shared/security'
import { postingFact } from '../payment-fact'
import { postLocally } from '../posting'
import { absent, changed, provider, type FulfillmentAdapter, type Intent, type Quote } from '../types'

export class InvoiceAdapter implements FulfillmentAdapter {
  constructor(private scope:MedusaContainer,private pool:Pool) {}
  private async quote(record:any):Promise<Quote> {
    const order=await invoiceOrderSnapshot(this.scope,record,this.pool)
    const collection=order.payment_collections.find(c=>c.id===record.payment_collection_id)
    const cents=Number(minorUnits(record.amount))
    if (order.metadata?.is_invoice!==true || String(record.display_id)!==String(order.display_id) ||
        order.currency_code!==record.currency_code || minorUnits(order.total)!==BigInt(cents) ||
        !collection || minorUnits(collection.amount)!==BigInt(cents) || collection.currency_code!==order.currency_code) changed()
    // The legacy page's return flag is only a browser hint. Retain server receipts.
    const status=invoiceStatus({...record,installment_return_session_id:null,klarna_return_session_id:null},order)
    const paymentVersion=Number(record.payment_version??0)
    const revision=sha256(JSON.stringify([String(record.display_id),cents,record.currency_code,paymentVersion,
      record.contact_version??0,record.target_order_id??null]))
    return {type:'invoice',id:order.id,display:String(record.display_id),revision,cents,currency:record.currency_code,
      customer:order.customer_id,owner:order.email,resources:[invoiceKey(order.id)],items:installmentItems(order),
      paid:!['unpaid','failed'].includes(status),plan:{collection:collection.id,paymentVersion,exempt:order.metadata.no_ocean_limit===true}}
  }
  async resolve({target,contact}:UnifiedResolve,create?:UnifiedCreate):Promise<Quote> {
    if (target.kind!=='invoice' && target.kind!=='legacy_invoice') absent()
    const legacy=target.kind==='legacy_invoice'
    const woo=await resolveWooInvoice(this.scope,legacy?target.number:undefined,legacy?target.key:target.token,create?'payment':'view')
    const payer=contact && assertCardPaymentContact({...contact,same_address:!contact.billing_address,contact_version:1},
      create?provider(create.channel):'paypal_ppcp')
    if (woo?.view) {
      const v=woo.view,cents=Number(minorUnits(v.amount)),display=String(v.display_id)
      return {type:'invoice',id:v.id,display,cents,currency:v.currency_code,plan:{},resources:[invoiceKey(v.id)],
        paid:v.status!=='unpaid',contact:payer,revision:sha256(JSON.stringify([display,cents,v.currency_code,0,0,null]))}
    }
    const record=woo?.record??(legacy?await invoiceRecord(target.number,target.key):await invoiceRecordByToken(target.token))
    return {...await this.quote(record),contact:payer}
  }
  async validate(i:Intent) {
    const q=await this.quote(await invoiceRecord(i.target_display_ref))
    if (q.paid || q.id!==i.target_id || q.revision!==i.target_revision || q.plan.collection!==i.plan_json.collection ||
        q.cents!==Number(i.amount_cents) || q.currency!==i.currency_code || (q.customer??null)!==i.customer_id ||
        (q.owner??null)!==i.owner_email) changed()
  }
  async fulfill(i:Intent) {
    const collection=i.plan_json.collection
    if (!i.posting_session_id) await this.validate(i)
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
