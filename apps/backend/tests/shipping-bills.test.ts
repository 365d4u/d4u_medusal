import { test } from 'node:test'
import assert from 'node:assert/strict'
import { finance, clerk, fixture } from './customization-fixture'
import { protocolFixture } from './custom-gateway-fixture'
import { assertShippingFeeBillDTO } from '../src/shared/contracts'
import { createShippingFeeBill, cancelShippingFeeBill } from '../src/workflows/customization/shipping-bills'
import { getBill } from '../src/modules/customization/shipping-bills'
import { getCard, getOrder, type Actor } from '../src/modules/customization/store'
import { createPaymentIntent, getIntent, confirmCustomWebhook, confirmPaymentReturn, recoverCapturedIntents } from '../src/workflows/customization/intents'
import { refundShippingFeeBill, recoverPendingRefunds } from '../src/workflows/customization/refunds'
import { publicCard } from '../src/modules/customization/queries'

const holder: Actor = { type: 'card', id: 'holder' }
const input = { source_order_type:'legacy_order', source_order_no:'WC-081', customer_email:'a@example.test',
  requested_shipping_method:'Express', amount_cents:950 }
test('mixed allocation rolls back all writes on interruption, then recovery and webhook replay post exactly once',async t=>{
  const {rt,pg,card,draft} = await fixture()
  t.after(()=>pg.close())
  const psp=protocolFixture()
  rt.intentGateway=psp.gateway
  const order=await draft()
  const originalAddress={address_1:'Existing shipping bill address'}
  const {bill}=await createShippingFeeBill(rt,{actor:clerk,body:{...input,source_order_type:'custom_order',shipping_address_json:originalAddress,
    source_order_id:order.id,source_order_no:order.order_no}})
  assert.deepEqual(assertShippingFeeBillDTO(bill),bill)
  const issued=await card([{custom_order_id:order.id,amount_cents:5000},{shipping_fee_bill_id:bill.id,allow_customer_deselect:false}])
  const start=(selected_order_ids?:string[])=>createPaymentIntent(rt,{actor:holder,id:issued.access_token,
    body:{payment_provider:'paypal_ppcp',idempotency_key:'batch',selected_order_ids,contact_version:1,email:'other@example.test',
      shipping_address:{first_name:'Gift',last_name:'Recipient',address_1:'New delivery',city:'Seattle',country_code:'us',province:'WA',postal_code:'98101',phone:'5550100'}}})
  await assert.rejects(start([order.id]),{code:'COMBINED_CARD_ITEM_INVALID'})
  await assert.rejects(start(['not-on-card',bill.id]),{code:'COMBINED_CARD_ITEM_INVALID'})
  const session=await start()
  const notice=psp.paypalNotice(session.session!.order_id)
  const transaction=rt.transaction
  rt.transaction=run=>transaction(tx=>run({...tx,eventSink:{
    append:async(db,events,cardId)=>{
      if(events.some(event=>event.event_type==='custom_payment_card.settled')) throw Error('Outbox unavailable')
      await tx.eventSink.append(db,events,cardId)
    },
  }}))
  const confirm=()=>confirmCustomWebhook(rt,'paypal',session.intent_no,notice)
  await assert.rejects(confirm(),/Outbox unavailable/)
  assert.equal((await getIntent(rt.reader,session.id)).status,'captured_pending_allocation')
  assert.equal((await getOrder(rt.reader,order.id)).paid_total_cents,0)
  assert.equal((await getBill(rt.reader,bill.id)).status,'unpaid')
  assert.equal((await getCard(rt.reader,issued.id)).status,'open')
  rt.transaction=transaction
  await recoverCapturedIntents(rt)
  await confirm()
  const paid=await getBill(rt.reader,bill.id)
  assert.equal(paid.paid_total_cents,950)
  assert.equal(paid.version,bill.version+1)
  assert.equal(paid.paid_payment_card_id,issued.id)
  assert.deepEqual(paid.shipping_address_json,originalAddress)
  assert.equal(paid.provider_payment_id,notice.body.resource.id)
  assert.equal(paid.provider,'paypal_ppcp')
  assert.ok(paid.paid_at)
  const current=await getOrder(rt.reader,order.id)
  assert.equal(current.paid_total_cents,5000)
  assert.equal(current.shipping_fee_cents,order.shipping_fee_cents)
  assert.equal(current.product_total_cents,order.product_total_cents)
  assert.equal(publicCard(await getCard(rt.reader,issued.id)).receipt?.amount_cents,5950)
  assert.equal((await pg.query("SELECT 1 FROM d4u_custom_outbox_event WHERE delivery_channel='customer_email'")).rows.length,1)
  psp.calls.loseRefundResponse=true
  const refund=(key:string,amount=950)=>refundShippingFeeBill(rt,{id:bill.id,actor:finance,body:{idempotency_key:key,amount_cents:amount,reason:'Return'}})
  const pending=await refund('original')
  assert.equal(pending.refund.status,'pending')
  assert.equal(pending.bill.refunded_total_cents,0)
  await assert.rejects(refund('other',1),{httpStatus:409})
  await pg.query("UPDATE d4u_custom_refund SET updated_at=now()-interval '2 minutes' WHERE id=$1",[pending.refund.id])
  await recoverPendingRefunds(rt)
  const done=await refund('original')
  assert.equal(done.bill.status,'refunded')
  assert.equal(done.refund.status,'succeeded')
  assert.equal(psp.refunds.size,1)
  assert.equal((await getOrder(rt.reader,order.id)).refunded_total_cents,0)
  assert.equal((await getIntent(rt.reader,session.id)).status,'settled')
})

test('customer selections can leave only shipping or only custom, and a late capture never partially pays a cancelled bundle',async t=>{
  const {rt,pg,card,draft}=await fixture()
  t.after(()=>pg.close())
  const psp=protocolFixture()
  rt.intentGateway=psp.gateway
  for (const selection of ['bill','order','both']) {
    const order=await draft()
    const {bill}=await createShippingFeeBill(rt,{actor:clerk,body:input})
    const issued=await card([{custom_order_id:order.id,amount_cents:100},{shipping_fee_bill_id:bill.id}])
    const selected_order_ids=selection==='both'?undefined:[selection==='bill'?bill.id:order.id]
    const session=await createPaymentIntent(rt,{actor:holder,id:issued.access_token,body:{
      payment_provider:'paypal_ppcp',idempotency_key:selection,selected_order_ids}})
    assert.equal(session.amount_cents,selection==='both'?1050:selection==='bill'?950:100)
    if (selection==='both') await cancelShippingFeeBill(rt,{actor:clerk,id:bill.id,body:{reason:'Customer cancelled'}})
    const confirm=()=>confirmCustomWebhook(rt,'paypal',session.intent_no,psp.paypalNotice(session.session!.order_id))
    if (selection==='both') {
      // The webhook finishes while the return's gateway lookup still reports pending.
      const staleGateway={...psp.gateway,async capture(){
        await assert.rejects(confirm(),{code:'UNALLOCATED_NEEDS_REFUND'})
        return null
      }}
      const result=await confirmPaymentReturn({...rt,intentGateway:staleGateway},{actor:holder,body:{return_ref:session.return_ref}})
      assert.deepEqual(result,{status:'unallocated_needs_refund'})
      assert.equal((await getIntent(rt.reader,session.id)).amount_cents,1050)
      assert.equal((await getBill(rt.reader,bill.id)).status,'cancelled')
    } else {
      await confirm()
      const view=publicCard(await getCard(rt.reader,issued.id))
      assert.deepEqual(view.deselected_order_ids,[selection==='bill'?order.id:bill.id])
      assert.equal(view.receipt?.items.length,1)
    }
    assert.equal((await getBill(rt.reader,bill.id)).paid_total_cents,selection==='bill'?950:0)
    assert.equal((await getOrder(rt.reader,order.id)).paid_total_cents,selection==='order'?100:0)
  }
})
