import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import { admin, finance } from './customization-fixture'
import { protocolFixture } from './custom-gateway-fixture'
import { createCustomDraft } from '../src/workflows/customization/orders'
import { createShippingFeeBill } from '../src/workflows/customization/shipping-bills'
import { getBill } from '../src/modules/customization/shipping-bills'
import { getOrder, type CustomizationRuntime, type Row } from '../src/modules/customization/store'
import { createCombinedPaymentCard } from '../src/workflows/customization/cards'
import { confirmCustomWebhook, createPaymentIntent, getIntent, confirmPaymentReturn } from '../src/workflows/customization/intents'
import { refundShippingFeeBill } from '../src/workflows/customization/refunds'
import { shipCustomOrder } from '../src/workflows/customization/fulfillment'

export async function shippingPaymentCases(t: TestContext, runtime: CustomizationRuntime, detail: (id: string) => Promise<Row>) {
  const psp = protocolFixture()
  const rt = { ...runtime, intentGateway: psp.gateway }
  const email = randomUUID()+'@example.test'
  const create = async (fields: Row = {}) => (await createShippingFeeBill(rt,{ actor: admin, body: {
    customer_email: email, source_order_type: 'legacy_order', source_order_no: 'WC-190',
    original_shipping_method: 'Free', requested_shipping_method: 'Insured', amount_cents: 900, ...fields } })).bill
  const checkout = async (billId: string, orderId?: string) => {
    const card = await createCombinedPaymentCard(rt,{ actor: admin, body: { customer_email: email.toUpperCase(),
      items: [...(orderId ? [{custom_order_id:orderId,amount_cents:10000}] : []),{shipping_fee_bill_id:billId}] } })
    return createPaymentIntent(rt,{ actor: {type:'card',id:'holder'},id:card.access_token,
      body:{payment_provider:'paypal_ppcp',idempotency_key:randomUUID()} })
  }
  await t.test('PG17 two verified captures compete for one legacy bill, retaining the losing evidence',async()=>{
    const b = await create()
    const first = await checkout(b.id)
    await assert.rejects(checkout(b.id),{httpStatus:409,code:'PAYMENT_PENDING'})
    // Recreate overlapping sessions issued before the cross-card guard. Restore
    // both pending intents before delivering the two verified capture notices.
    const setFirst = (status:string)=>rt.transaction(tx=>tx.query(
      'UPDATE d4u_custom_payment_intent SET status=$2 WHERE id=$1',[first.id,status]))
    await setFirst('cancelled')
    const second = await checkout(b.id).finally(()=>setFirst('pending_gateway'))
    const sessions = [first,second]
    const results = await Promise.allSettled(sessions.map(i =>
      confirmCustomWebhook(rt,'paypal',i.intent_no,psp.paypalNotice(i.session!.order_id))))
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1,JSON.stringify(results))
    const loser = results.find(r=>r.status==='rejected')
    assert.equal(loser?.reason.code,'UNALLOCATED_NEEDS_REFUND')
    const intents = await Promise.all(sessions.map(i=>getIntent(rt.reader,i.id)))
    assert.deepEqual(intents.map(i=>i.status).sort(),['settled','unallocated_needs_refund'])
    assert.equal(new Set(intents.map(i=>i.provider_payment_id)).size,2)
    const paid = await getBill(rt.reader,b.id)
    assert.equal(paid.paid_total_cents,900)
    assert.equal(paid.provider_payment_id,intents.find(i=>i.status==='settled')!.provider_payment_id)
    assert.equal(intents.find(i=>i.status!=='settled')!.failure_code,'SHIPPING_BILL_NOT_PAYABLE')
  })
  await t.test('PG17 mixed PayPal return, independent shipping ledger and serialized partial and full refunds',async()=>{
    const order = await createCustomDraft(rt,{actor:admin,body:{customer_email:email,title:'Local',
      product_total_cents:10000,shipping_fee_cents:0}})
    const b = await create({source_order_type:'custom_order',source_order_id:order.id,source_order_no:order.order_no})
    const i = await checkout(b.id,order.id)
    assert.equal(i.amount_cents,10900)
    const result = await confirmPaymentReturn(rt,{actor:admin,body:{return_ref:i.return_ref,provider_token:i.session!.order_id}})
    assert.equal(result.status,'settled')
    if (result.status==='settled') assert.deepEqual(result.receipt.items.map(r=>r.amount_cents),[10000,900])
    const posted = await getOrder(rt.reader,order.id)
    const snapshot = async () => (await detail(posted.medusa_order_id!)).amounts
    const amounts = await snapshot()
    assert.deepEqual([posted.paid_total_cents,posted.shipping_fee_cents,amounts.total_minor,amounts.captured_minor],[10000,0,10000,10000])
    const refund = (amount_cents:number,idempotency_key:string) => refundShippingFeeBill(rt,{actor:finance,id:b.id,
      body:{amount_cents,idempotency_key,reason:'Shipping adjustment'}})
    const results = await Promise.allSettled([refund(500,'first'),refund(500,'second')])
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
    const key = results[0].status==='fulfilled'?'first':'second'
    assert.equal((await refund(500,key)).bill.refunded_total_cents,500)
    await assert.rejects(refund(200,key),{httpStatus:409})
    assert.equal((await refund(400,'rest')).bill.status,'refunded')
    assert.equal((await refund(400,'rest')).refund.status,'succeeded')
    assert.equal(psp.refunds.size,2)
    assert.deepEqual(await snapshot(),amounts)
    const extra = await create({source_order_type:'custom_order',source_order_id:order.id,source_order_no:order.order_no})
    const ship = (body: Row) => shipCustomOrder(rt,{actor:admin,id:order.id,body:{shipping_carrier:'Local',tracking_number:'ABC',...body}})
    await assert.rejects(ship({}),{code:'UNPAID_SHIPPING_BILL_WARNING'})
    await assert.rejects(ship({force_ship_with_unpaid_shipping_bill:true,force_ship_reason:'Review'}))
    assert.equal((await getBill(rt.reader,extra.id)).override_ship_audit_json,null)
  })
}
