import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCustomPaymentGateway } from '../src/adapters/custom-payment-gateway'
import { environmentConnections, encryptConnections } from '../src/lib/payment-connections'
import { createHash } from 'node:crypto'
import { clerk, finance, admin, fixture } from './customization-fixture'
import { verifyInterruptedRecovery, verifyConcurrentCapture } from './custom-recovery-cases'
import { billing, protocolFixture } from './custom-gateway-fixture'
import { oceanHostedSessionFields, oceanSessionFields } from '../src/modules/oceanpayment/session'
import { createPaymentIntent, capturePaymentIntent, confirmCustomWebhook, confirmPaymentReturn, getIntent, recoverCapturedIntents } from '../src/workflows/customization/intents'
import { refundOrder, refundUnallocatedIntent, recoverPendingRefunds, closePendingRefund } from '../src/workflows/customization/refunds'
import { recordCustomPayment } from '../src/workflows/customization/payments'
import { orderDetail } from '../src/modules/customization/queries'
import { shipCustomOrder, completeCustomOrder, reviewCustomArtifact } from '../src/workflows/customization/fulfillment'
import { addCustomArtifact, advanceCustomStage, reviseCustomQuote, cancelCustomOrder } from '../src/workflows/customization/orders'
import { cancelPaymentCard, createCombinedPaymentCard, settleCombinedPaymentCard } from '../src/workflows/customization/cards'
import { CustomizationError, getOrder, type Actor, type Row } from '../src/modules/customization/store'

const buyer: Actor = { type: 'customer', id: 'cus_a' }
const holder: Actor = { type: 'card', id: 'token-holder' }
async function setup(t: { after(fn: () => Promise<void>): void }) {
  const f = await fixture()
  t.after(() => f.pg.close())
  const transact = f.rt.transaction
  let inLedger = 0
  f.rt.transaction = run => transact(async tx => {
    inLedger++
    try { return await run(tx) } finally { inLedger-- }
  })
  const psp = protocolFixture(async () => { assert.equal(inLedger, 0, 'PSP called under ledger lock') })
  delete f.rt.gateway
  f.rt.intentGateway = psp.gateway
  const session = (id: string, key: string, body: Row = {}, actor = buyer) => createPaymentIntent(f.rt, { id, actor,
    body: { payment_provider: 'paypal_ppcp', idempotency_key: key, ...(actor.type === 'customer' ? { amount_cents: 300 } : {}), ...body }, ip: '192.0.2.1' })
  const capture = (id: string, actor = buyer, token?: string) => capturePaymentIntent(f.rt, { id, actor, body: {}, cardToken: token })
  return { ...f, psp, session, capture }
}

test('a verified PayPal instrument decline frees the lease and allows immediate card switching',async t=>{
  const {pg,rt,draft,card,session,psp}=await setup(t)
  const issued=await card([{custom_order_id:(await draft()).id,amount_cents:300}])
  const first=await session(issued.access_token,'first',{},holder)
  const order=psp.orders.get(first.session!.order_id)!
  assert.equal(order.payment_source.paypal.experience_context.brand_name,'365D4U')
  assert.equal(order.payment_source.paypal.experience_context.shipping_preference,'NO_SHIPPING')
  psp.calls.declineCapture=true
  const result=await confirmPaymentReturn(rt,{actor:holder,body:{return_ref:first.return_ref,provider_token:order.id}})
  assert.equal(result.safe_to_retry,true)
  const saved=await getIntent(pg,first.id)
  assert.equal(saved.capture_lease_until,null)
  assert.equal(saved.gateway_session_json!.recovery?.authorized,false)
  const next=await session(issued.access_token,'second',{payment_provider:'ocean_card',billing_address:billing},holder)
  assert.equal(next.status,'pending_gateway')
})

test('a pending card notification followed by a verified cancellation immediately frees the card',async t=>{
  const {rt,draft,card,session,psp,pg}=await setup(t)
  const issued=await card([{custom_order_id:(await draft()).id,amount_cents:300}])
  for (const code of ['50008','80101','80005']) {
    const i=await session(issued.access_token,code,{payment_provider:'ocean_card',billing_address:billing},holder)
    const notice=(payment_status:string)=>confirmCustomWebhook(rt,'ocean',i.intent_no,psp.oceanNotice(i.session!.fields,code,
      {payment_status,payment_details:code+':Cancelled'}))
    await assert.rejects(notice('-1'),{code:'PAYMENT_PENDING'})
    assert.equal((await getIntent(pg,i.id)).gateway_session_json!.recovery?.authorized,false)
    await notice('0')
    assert.equal((await confirmPaymentReturn(rt,{actor:holder,body:{return_ref:i.return_ref}})).safe_to_retry,true)
  }
})

test('Single PayPal Intent pins revision, verifies payee and captured amount, allocates and refunds the captured tranche exactly once', async t => {
  const { rt, draft, session, capture, psp, pg } = await setup(t)
  const o = await draft()
  const key = 'first'
  const fields = { amount_cents: 153500, payment_provider: 'paypal_pay_in_4' }
  await assert.rejects(session(o.id,key,fields,{ type: 'customer',id: 'another' }), { httpStatus: 404 })
  const i = await session(o.id,key,fields)
  assert.equal(i.status, 'pending_gateway')
  assert.match(i.intent_no, /^d4u_ci_/)
  assert.equal(i.session?.funding_source, 'paylater')
  const order = psp.orders.get(i.session!.order_id)!
  assert.equal(order.purchase_units[0].custom_id, i.intent_no)
  psp.rotate()
  await assert.rejects(session(o.id,key,{ ...fields, amount_cents: 153499 }), { httpStatus: 409 })
  assert.equal((await session(o.id,key,fields)).id,i.id)
  const captureCalls = psp.operations.length
  await assert.rejects(capture(i.id,{ type: 'customer', id: 'another' }), { httpStatus: 404 })
  assert.equal(psp.operations.length,captureCalls)
  order.purchase_units[0].payee.merchant_id = 'wrong'
  await assert.rejects(capture(i.id), { code: 'UNVERIFIED_PAYMENT' })
  order.purchase_units[0].payee.merchant_id = 'merchant-1'
  order.payment_source = { paylater: {} }
  const notice = psp.paypalNotice(order.id)
  await assert.rejects(confirmCustomWebhook(rt,'paypal',i.intent_no,{ ...notice, headers: {} }),{ code: 'UNVERIFIED_PAYMENT' })
  order.purchase_units[0].payments.captures[0].amount.value = '1.00'
  await assert.rejects(capture(i.id),{ code: 'UNVERIFIED_PAYMENT' })
  order.purchase_units[0].payments.captures[0].amount.value = '1535.00'
  await confirmCustomWebhook(rt,'paypal',i.intent_no,notice)
  const receipt = await capture(i.id)
  assert.equal(receipt.order.paid_total_cents,153500)
  assert.ok(receipt.medusa_order_id)
  assert.equal((await getIntent(pg,i.id)).payment_config_version,1)
  const tranche = (await pg.query<Row>('SELECT * FROM d4u_custom_payment_tranche WHERE id=$1',[receipt.tranche_id])).rows[0]
  assert.equal(tranche.payment_method,'paypal_pay_in_4')
  assert.equal(tranche.metadata_json.details.installment.bnpl_provider,'paypal')
  assert.equal(tranche.metadata_json.details.installment.merchant_settled_full_upfront,true)
  await confirmCustomWebhook(rt,'paypal',i.intent_no,notice)
  const events = await pg.query<Row>("SELECT event_type FROM d4u_custom_outbox_event WHERE delivery_channel='webhook' AND aggregate_id=$1 ORDER BY event_type",[o.id])
  assert.deepEqual(events.rows.map(e=>e.event_type),['custom_order.fully_paid','custom_order.payment_recorded','custom_order.promoted','custom_order.stage_unlocked'])
  const postRefund = (key: string, amount: number, actor: Actor = finance) => refundOrder(rt,{ id:o.id,actor,
    body:{ idempotency_key:key, amount_cents:amount, tranche_id:receipt.tranche_id, reason:'Adjustment' } })
  await assert.rejects(postRefund('fake',4500,clerk),{httpStatus:403})
  psp.calls.loseRefundResponse = true
  const pending = await postRefund('refund-one',4500)
  assert.equal(pending.status,'pending')
  assert.equal((await getOrder(pg,o.id)).refunded_total_cents,0)
  await assert.rejects(postRefund('over',150000),{httpStatus:409})
  const completed = await postRefund('refund-one',4500)
  assert.equal(completed.status,'succeeded')
  assert.deepEqual(await postRefund('refund-one',4500),completed)
  assert.equal(psp.refunds.size,1)
  assert.equal((await getOrder(pg,o.id)).refunded_total_cents,4500)
  await cancelCustomOrder(rt,{id:o.id,actor:finance,body:{reason:'Customer request',approved_refund_cents:2000,refund_decision_note:'Approved'}})
  assert.equal((await session(o.id, key, fields)).status, 'settled')
  const limits = await orderDetail(pg, o.id, finance)
  assert.ok('payments' in limits && limits.payments)
  assert.equal(limits.order_refundable_cents, 2000)
  assert.equal(limits.payments[0].refundable_cents, 149000)
  assert.equal(limits.payments[0].effective_refundable_cents, 2000)
  await assert.rejects(postRefund('outside-approval',2001),{httpStatus:409})
  psp.calls.rejectRefund = true
  assert.equal((await postRefund('decline',1000)).status,'failed')
  assert.equal((await getOrder(pg,o.id)).refunded_total_cents,4500)
  assert.equal((await pg.query("SELECT id FROM d4u_custom_outbox_event WHERE delivery_channel='webhook' AND event_type='custom_order.refund_recorded'")).rows.length,1)
})

for (const scenario of ['order A and card B', 'workbench order and card B', 'order A without card']) {
  test('Payment and refund CRM routing for ' + scenario, async t => {
    const { rt, pg, draft, card, session, capture } = await setup(t)
    const route = (id: string) => ({ crm_contact_id: 'contact-' + id, crm_conversation_id: id, crm_channel: 'chat-' + id })
    const order = await draft(scenario.startsWith('workbench') ? {} : route('A'))
    const cardRouting = scenario.startsWith('order A') ? { crm_conversation_id: 'B', crm_channel: 'chat-B' } : route('B')
    const c = scenario.endsWith('card B') ? await card([{ custom_order_id: order.id, amount_cents: 300 }], cardRouting) : null
    const actor = c ? holder : buyer
    const intent = await session(c?.access_token ?? order.id, 'payment', {}, actor)
    await capture(intent.id, actor, c?.access_token)
    const tranche = (await pg.query<Row>('SELECT id FROM d4u_custom_payment_tranche WHERE custom_order_id=$1', [order.id])).rows[0]
    const refund = await refundOrder(rt, { id: order.id, actor: finance, body: { idempotency_key: 'refund', reason: 'Adjustment',
      tranche_id: tranche.id, amount_cents: 100 } })
    assert.equal(refund.status, 'succeeded')
    const events = (await pg.query<Row>(`SELECT delivery_channel, event_type, payload_json FROM d4u_custom_outbox_event
      WHERE aggregate_id=$1 AND delivery_channel IN ('webhook','amqp') AND event_type IN ('custom_order.payment_recorded','custom_order.refund_recorded')
      ORDER BY delivery_channel, event_type`, [order.id])).rows
    assert.deepEqual(events.map(e => [e.delivery_channel, e.event_type]), ['amqp','webhook'].flatMap(channel =>
      ['custom_order.payment_recorded','custom_order.refund_recorded'].map(type => [channel, type])))
    for (const e of events) {
      const routing = Object.fromEntries(Object.entries(e.payload_json.payload).filter(([field]) => field.startsWith('crm_')))
      assert.deepEqual(routing, c ? cardRouting : route('A'))
    }
  })
}

test('Only issued prices reach the gateway, with required items and a single settlement for the selected subset', async t => {
  const { pg, draft, card, session, capture, psp } = await setup(t)
  const a = await draft(), b = await draft()
  const issued = await card([{ custom_order_id:a.id, amount_cents:275, allow_customer_deselect:false },
    { custom_order_id:b.id, amount_cents:125, allow_customer_deselect:true }])
  const start = (fields:Row) => session(issued.access_token,'fixed',fields,holder)
  const err = { httpStatus:400, code:'COMBINED_CARD_ITEM_INVALID' }
  await assert.rejects(start({selected_order_ids:[b.id]}),err)
  for (const amount_overrides_cents of [{[a.id]:1}, {[b.id]:125}, {[a.id]:150,[b.id]:250}])
    await assert.rejects(start({amount_overrides_cents}),err)
  assert.equal(psp.orders.size,0)
  assert.deepEqual((await pg.query('SELECT id FROM d4u_custom_payment_intent')).rows,[])
  const intent = await start({selected_order_ids:[a.id]})
  assert.equal(intent.amount_cents,275)
  assert.deepEqual((await getIntent(pg,intent.id)).amount_overrides_json,{})
  assert.equal(psp.orders.get(intent.session!.order_id)!.purchase_units[0].amount.value,'2.75')
  const paid = (await capture(intent.id,holder,issued.access_token)).card
  assert.equal(paid.status,'paid')
  assert.equal(paid.settled_total_cents,275)
  assert.deepEqual(paid.deselected_order_ids,[b.id])
  await assert.rejects(session(issued.access_token,'again',{},holder),{httpStatus:409})
  assert.equal(psp.orders.size,1)
})

test('Returning from unapproved PayPal retires only that intent and allows a fresh card checkout', async t => {
  const { rt, pg, draft, card, session, capture, psp } = await setup(t)
  const order = await draft()
  const issued = await card([{ custom_order_id: order.id, amount_cents: 500 }])
  const intent = await session(issued.access_token, 'paypal-return', {}, holder)
  const paypal = psp.orders.get(intent.session!.order_id)!
  paypal.status = 'CREATED'
  const cancel = () => confirmPaymentReturn(rt, { actor: holder, body: { return_ref: intent.return_ref, cancelled: true } })
  assert.equal((await cancel()).safe_to_retry,true)
  assert.equal((await cancel()).safe_to_retry,true)
  assert.equal((await getIntent(pg, intent.id)).failure_code, 'CUSTOMER_CANCELLED')

  paypal.status = 'APPROVED'
  await assert.rejects(capture(intent.id, holder, issued.access_token), { httpStatus: 409 })
  assert.equal(psp.operations.filter(path => path.endsWith('/capture')).length, 0)
  const replacement = await session(issued.access_token, 'card-return', { payment_provider: 'ocean_card', billing_address: billing }, holder)
  assert.equal(replacement.session?.method, 'Credit Card')
  assert.equal(replacement.amount_cents, 500)
  assert.equal((await getOrder(pg, order.id)).paid_total_cents, 0)
})

test('Cancellation does not supersede a concurrent or completed PayPal capture', async t => {
  const { rt, pg, draft, card, session, psp } = await setup(t)
  const order = await draft()
  const issued = await card([{ custom_order_id: order.id, amount_cents: 500 }])
  const intent = await session(issued.access_token, 'race-return', {}, holder)
  const paypal = psp.orders.get(intent.session!.order_id)!
  paypal.status = 'CREATED'
  rt.intentGateway = {
    ...psp.gateway,
    async capture(row,options) {
      const unpaid = await psp.gateway.capture(row,options)
      paypal.status = 'APPROVED'
      await pg.query(`UPDATE d4u_custom_payment_intent
        SET capture_lease_until=now()+interval '1 minute',version=version+1 WHERE id=$1`, [row.id])
      return unpaid
    },
  }
  const cancel = () => confirmPaymentReturn(rt, { actor: holder,
    body: { return_ref: intent.return_ref, provider_token: paypal.id, cancelled: true } })
  assert.equal((await cancel()).status, 'pending')
  assert.equal((await getIntent(pg, intent.id)).status, 'pending_gateway')
  psp.paypalNotice(paypal.id)
  assert.equal((await cancel()).status, 'settled')
  assert.equal((await getOrder(pg, order.id)).paid_total_cents, 500)
  assert.equal(psp.operations.filter(path => path.endsWith('/capture')).length, 0)
})

test('A returned Oceanpayment session requires a verified result to release the payment card', async t => {
  const { rt, pg, draft, card, session, psp } = await setup(t)
  const order = await draft()
  const issued = await card([{ custom_order_id: order.id, amount_cents: 500 }])
  for (const provider of ['ocean_card', 'ocean_applepay']) {
    const intent = await session(issued.access_token, provider, { payment_provider: provider, billing_address: billing }, holder)
    const cancel = () => confirmPaymentReturn(rt, { actor: holder, body: { return_ref: intent.return_ref, cancelled: true } })
    assert.equal((await cancel()).status, 'pending')
    const { account, terminal, order_number } = intent.session!.fields
    psp.oceanOrders.set(order_number, { account, terminal, order_number, payment_results: '2', payment_id: '' })
    psp.calls.forgedQuery = true
    assert.equal((await cancel()).status_classification,'gateway_or_sig_error')
    assert.equal((await getIntent(pg, intent.id)).status, 'pending_gateway')
    psp.calls.forgedQuery = false
    const miss = await cancel()
    assert.equal(miss.status_classification,'signed_no_order')
    assert.equal(miss.safe_to_retry,true)
    assert.equal((await getIntent(pg, intent.id)).status, 'cancelled')
    const closedIntent = await session(issued.access_token, `${provider}-closed`, { payment_provider: provider, billing_address: billing }, holder)
    const closedFields = closedIntent.session!.fields
    psp.oceanOrders.set(closedFields.order_number,{account:closedFields.account,terminal:closedFields.terminal,order_number:closedFields.order_number,order_currency:'USD',order_amount:'5.00',
      payment_results:'15',auth_status:'0',payment_id:'closed'})
    assert.equal((await confirmPaymentReturn(rt, { actor: holder, body: { return_ref: closedIntent.return_ref, cancelled: true } })).safe_to_retry,true)
    assert.equal((await getIntent(pg, closedIntent.id)).status, 'cancelled')
  }
  const apple = await session(issued.access_token, 'apple-cancel', { payment_provider: 'ocean_applepay', billing_address: billing }, holder)
  const fields = apple.session!.fields
  const notice = psp.oceanNotice(fields, 'wallet-closed', { payment_status: '0', payment_details: '50008:Transaction canceled by customer' })
  await confirmCustomWebhook(rt, 'ocean', apple.intent_no, notice)
  psp.oceanOrders.set(apple.intent_no, { ...fields, payment_results: '0', auth_status: '0', payment_id: 'wallet-closed' })
  const result = await confirmPaymentReturn(rt, { actor: holder, body: { return_ref: apple.return_ref } })
  assert.equal(result.status, 'cancelled')
  assert.equal(result.safe_to_retry, true)
  const declined = await session(issued.access_token, 'declined-return', { payment_provider: 'ocean_card', billing_address: billing }, holder)
  const { account, terminal, order_number } = declined.session!.fields
  psp.oceanOrders.set(order_number, { account, terminal, order_number, order_currency: 'USD', order_amount: '5.00',
    payment_results: '0', auth_status: '0', payment_id: 'test-declined' })
  assert.equal((await confirmPaymentReturn(rt, { actor: holder, body: { return_ref: declined.return_ref } })).safe_to_retry,true)
  assert.equal((await getIntent(pg, declined.id)).status, 'cancelled')
})

test('Pre-upgrade edited intents cannot start a debit but verified historical receipts retain their allocation', async t => {
  const { pg, rt, draft, card, session, capture, psp } = await setup(t)
  const order = await draft()
  const issued = await card([{ custom_order_id:order.id, amount_cents:125 }])
  const intent = await session(issued.access_token,'historical',{},holder)
  // Simulate the original card (300) and an already issued PSP checkout for 125.
  const items = [{ ...issued.items_json[0], suggested_amount_cents:300, allow_amount_edit:true }]
  await pg.query('UPDATE d4u_custom_payment_card SET items_json=$1,total_amount_cents=300 WHERE id=$2',[JSON.stringify(items),issued.id])
  await pg.query('UPDATE d4u_custom_payment_intent SET amount_overrides_json=$1 WHERE id=$2',
    [JSON.stringify({[order.id]:125}),intent.id])
  await assert.rejects(capture(intent.id,holder,issued.access_token),{httpStatus:409})
  assert.equal(psp.operations.some(path => path.endsWith('/capture')),false)
  await confirmCustomWebhook(rt,'paypal',intent.intent_no,psp.paypalNotice(intent.session!.order_id))
  assert.equal((await getIntent(pg,intent.id)).status,'settled')
  assert.equal((await getOrder(pg,order.id)).paid_total_cents,125)
})

test('PayPal card allocations use token ownership, survive session timeout, and a second real capture goes through exception refund', async t => {
  const { rt, pg, draft, card, session, capture, psp } = await setup(t)
  const a = await draft(), b = await draft()
  const items = [a,b].map(o=>({custom_order_id:o.id,amount_cents:o===a?20:100}))
  const c = await card(items), other = await card(items)
  const fields = { selected_order_ids: [b.id,a.id] }
  psp.calls.failSession = true
  await assert.rejects(session(c.access_token,'winner',fields,holder),{code:'SESSION_FAILED'})
  const failed = (await pg.query<Row>("SELECT * FROM d4u_custom_payment_intent WHERE status='failed'")).rows[0]
  assert.doesNotMatch(JSON.stringify(failed),/sensitive fixture/)
  psp.calls.failSession = false
  const first = await session(c.access_token,'winner',{...fields,selected_order_ids:[a.id,b.id]},holder)
  assert.equal(first.id,failed.id)
  assert.equal(psp.orders.size,1)
  await assert.rejects(session(c.access_token,'loser',fields,holder),{code:'PAYMENT_PENDING'})
  // Reproduce two outstanding sessions from before card-level exclusion.
  await pg.query('UPDATE d4u_custom_payment_intent SET deleted_at=now() WHERE id=$1',[first.id])
  const second = await session(c.access_token,'loser',fields,holder)
  await pg.query('UPDATE d4u_custom_payment_intent SET deleted_at=NULL WHERE id=$1',[first.id])
  await assert.rejects(capture(first.id,holder,other.access_token),{httpStatus:404})
  const r = await settleCombinedPaymentCard(rt,{actor:holder,id:c.access_token,body:{...fields,idempotency_key:'winner',
    payment_provider:'paypal_ppcp',receipt_reference:first.session!.order_id}})
  assert.deepEqual(Object.fromEntries(r.receipts.map(v=>[v.order.id,v.order.paid_total_cents])),{ [a.id]:20, [b.id]:100 })
  assert.equal((await capture(first.id,holder,c.access_token)).card.settled_total_cents,120)
  await assert.rejects(capture(second.id,holder,c.access_token),{httpStatus:409})
  assert.equal(psp.operations.filter(path => path.endsWith('/capture')).length, 1)
  await assert.rejects(confirmCustomWebhook(rt, 'paypal', second.intent_no, psp.paypalNotice(second.session!.order_id)),
    {code:'UNALLOCATED_NEEDS_REFUND',httpStatus:409})
  assert.equal((await getIntent(pg,second.id)).status,'unallocated_needs_refund')
  assert.equal((await getIntent(pg,second.id)).provider_payment_id,'CAP-'+second.session!.order_id)
  assert.equal((await pg.query('SELECT id FROM d4u_custom_payment_tranche')).rows.length,2)
  const refund = (actor:Actor) => refundUnallocatedIntent(rt,{id:second.id,actor,body:{amount_cents:120,idempotency_key:'return',reason:'Duplicate checkout'}})
  await assert.rejects(refund(clerk),{httpStatus:403})
  assert.equal((await refund(finance)).status,'succeeded')
  assert.equal((await refund(finance)).status,'succeeded')
  const resolved = await getIntent(pg,second.id)
  assert.equal(resolved.failure_code,'CAPTURE_REFUNDED')
  assert.deepEqual((await pg.query(`SELECT allocation_status FROM d4u_payment_gateway_evidence
    WHERE target_type='custom_order' AND session_id=$1`,[second.intent_no])).rows,[{allocation_status:'resolved'}])
  assert.equal(resolved.status,'cancelled')
  assert.equal((await getOrder(pg,a.id)).refunded_total_cents,0)
  assert.equal((await pg.query("SELECT id FROM d4u_custom_outbox_event WHERE delivery_channel='webhook' AND event_type='custom_payment_intent.unallocated_needs_refund'")).rows.length,1)
  assert.equal((await pg.query("SELECT id FROM d4u_custom_outbox_event WHERE delivery_channel='webhook' AND event_type='custom_payment_card.settled'")).rows.length,1)
})

test('Ocean hosted card and Apple Pay use pinned encrypted terminal settings, signed results, safe return URLs and refund query', async t => {
  const { rt, pg, draft, session, capture, psp } = await setup(t)
  const a = await draft(), b = await draft()
  const ocean = {payment_provider:'ocean_card',billing_address:billing}
  for (const bad of ['//another.test/path','https://another.test','/\\another.test','/%2fexample.test','/pay/callback?crm_contact_id=internal','/pay/return?card_token=private'])
    await assert.rejects(session(a.id,'bad',{...ocean,return_path:bad}),{httpStatus:400})
  const cardBody = { ...ocean, return_path: '/pay/callback?target=order&ref=ref_123' }
  const card = await session(a.id,'card',cardBody)
  const apple = await session(b.id,'apple',{...ocean,payment_provider:'ocean_applepay'})
  assert.equal(apple.session!.fields.backUrl, 'https://store.example.test/pay/return?ref=' + apple.return_ref)
  const fields = card.session!.fields
  assert.equal(fields.methods,'Credit Card')
  assert.equal(fields.order_number,card.intent_no)
  assert.equal(fields.backUrl,'https://store.example.test/pay/callback?target=order&ref=' + card.return_ref)
  assert.equal(fields.noticeUrl,'https://api.example.test/webhooks/oceanpayment')
  for (const [checkout, method, code] of [[card.session!, 'Credit Card', 'c-1'], [apple.session!, 'ApplePay', 'a-1']] as const) {
    assert.equal(checkout.mode, 'hosted')
    assert.equal(checkout.action_url, 'https://test-secure.oceanpayment.com/gateway/service/pay')
    assert.equal(checkout.sandbox, true)
    assert.equal(checkout.method, method)
    const f = checkout.fields
    assert.ok(!('key' in f) && !('publicKey' in f))
    assert.equal(f.billing_state, billing.province)
    const expected = [f.account, f.terminal, f.backUrl, f.order_number, f.order_currency, f.order_amount,
      f.billing_firstName, f.billing_lastName, f.billing_email, code].join('')
    assert.equal(f.signValue, createHash('sha256').update(expected).digest('hex'))
  }
  assert.equal(apple.session!.fields.terminal,'apple-1')
  assert.equal(apple.session!.fields.methods,'ApplePay')
  assert.doesNotMatch(JSON.stringify(apple),/secure_code|a-1"/)
  psp.rotate()
  // A pre-Hosted pending intent keeps its ID and pinned revision on replay.
  const legacy = { id: card.intent_no, checkout: { method: 'Credit Card', sandbox: true,
    fields: { ...fields, key: 'embedded-card-key', signValue: 'old-signature' } } }
  await pg.query('UPDATE d4u_custom_payment_intent SET gateway_session_json=$1 WHERE id=$2', [JSON.stringify(legacy), card.id])
  assert.deepEqual(await session(a.id,'card',cardBody), card)
  const storedCheckout = (await getIntent(pg,card.id)).gateway_session_json?.checkout
  assert.deepEqual(storedCheckout, { ...card.session, fields: { ...fields, backUrl: fields.backUrl.split('&ref=')[0] } })
  const confirm = (no:string, data:Row) => confirmCustomWebhook(rt,'ocean',no,{body:data,headers:{}})
  const good = psp.oceanNotice(fields,'OP1')
  for (const forged of [{...good.body,payment_id:'OP2'},{...good.body,terminal:'apple-1'},{...good.body,order_amount:'0.01'}, {...fields,payment_status:'1'}])
    await assert.rejects(confirm(card.intent_no,forged),{code:'UNVERIFIED_PAYMENT'})
  await assert.rejects(confirm(card.intent_no,psp.oceanNotice(fields,'OP1',{payment_authType:'1'}).body),{code:'PAYMENT_PENDING'})
  await assert.rejects(confirm(card.intent_no,psp.oceanNotice(fields,'OP1',{order_currency:'EUR'}).body),{code:'UNVERIFIED_PAYMENT'})
  await confirm(card.intent_no,good.body)
  await confirm(apple.intent_no,psp.oceanNotice(apple.session!.fields,'OP2').body)
  assert.equal((await getIntent(pg,apple.id)).payment_method,'apple_pay')
  const r = await capture(card.id)
  const refund = () => refundOrder(rt,{actor:finance,id:a.id,body:{idempotency_key:'OP-r',reason:'Adjustment',tranche_id:r.tranche_id,amount_cents:100}})
  assert.equal((await refund()).status,'pending')
  assert.equal((await getOrder(pg,a.id)).refunded_total_cents,0)
  psp.calls.forgedQuery = true
  assert.equal((await refund()).status,'pending')
  psp.calls.forgedQuery = false
  await pg.query("UPDATE d4u_custom_refund SET updated_at=now()-interval '2 minutes' WHERE idempotency_key='OP-r'")
  await recoverPendingRefunds(rt)
  assert.equal((await refund()).status,'succeeded')
  assert.equal((await getOrder(pg,a.id)).refunded_total_cents,100)
  assert.equal(psp.operations.filter(p=>p.endsWith('applyRefund')).length,1)
})

test('Ocean Apple Pay hosted forms use the WooCommerce redirect protocol for both return paths', () => {
  const credentials = { account: '100000', terminal: '10000002', code: 'hosted-fixture' }
  const storefront = 'https://store.example.test'
  for (const path of ['/pay/inv_fixture?payment_return=1', '/checkout/callback?target=storefront&ref=chk_fixture']) {
    const backUrl = storefront + path
    const fields = oceanHostedSessionFields(credentials, { id: 'payses_fixture', method: 'ApplePay',
      currency_code: 'usd', amount: '12.30', email: billing.email, ip: '192.0.2.1',
      address: billing, storefront, backUrl, noticeUrl: storefront + '/webhooks/oceanpayment' })
    assert.equal(fields.methods, 'ApplePay')
    assert.equal(fields.backUrl, backUrl)
    assert.equal(fields.signValue, createHash('sha256').update(
      '10000010000002' + backUrl + 'payses_fixtureUSD12.30AdaTestpayer@example.testhosted-fixture').digest('hex'))
    assert.equal('key' in fields, false)
  }
})

test('Embedded invoice form keeps its card key and signature across payit return URLs', () => {
  const credentials = { account: '100000', terminal: '10000001', code: 'embedded-fixture' }
  const input = { id: 'payses_fixture', method: 'Credit Card', currency_code: 'usd', amount: '12.30',
    email: 'ada@example.test', ip: '192.0.2.1', address: { ...billing, province: '' },
    storefront: 'https://store.example.test', noticeUrl: 'https://api.example.test/webhooks/oceanpayment', publicKey: 'embedded-card-key' }
  const expected = createHash('sha256').update('10000010000001payses_fixtureUSD12.30AdaTestada@example.testembedded-fixture').digest('hex')
  for (const path of ['/payit/200000/mo_abcdefg', '/payit/200000/mo_abcdefg?payment_return=1']) {
    const backUrl = input.storefront + path
    const fields = oceanSessionFields(credentials, { ...input, backUrl })
    assert.equal(fields.backUrl, backUrl)
    assert.equal(fields.key, input.publicKey)
    assert.equal(fields.signValue, expected)
  }
})

test('Ocean allows large orders and cards while retaining fixed allocations', async t => {
  const { rt, draft, card, session } = await setup(t)
  const o = await draft()
  const fields = {payment_provider:'ocean_card',billing_address:billing}
  assert.equal((await session((await draft()).id,'over',{...fields,amount_cents:100000})).amount_cents,100000)
  const items = [{custom_order_id:o.id,amount_cents:100000}]
  const issued = await card(items)
  assert.equal((await session(issued.access_token,'over',fields,holder)).amount_cents,100000)
  const approved = await createCombinedPaymentCard(rt,{actor:admin,body:{items,request_ocean_limit_exemption:true}})
  await assert.rejects(session(approved.access_token,'too-large',{...fields,amount_overrides_cents:{[o.id]:100001}},holder),
    {httpStatus:400,code:'COMBINED_CARD_ITEM_INVALID'})
  rt.oceanPolicy = async () => ({ enabled:true,threshold:500,currency:'usd' })
  assert.equal((await session((await draft()).id,'changed',{...fields,amount_cents:50000})).amount_cents,50000)
})

test('Verified captures survive failed native allocations, cancellation and delisting, without phantom outbox events', async t => {
  const { rt, pg, draft, session, capture, failOn, psp } = await setup(t)
  const a = await draft(), b = await draft(), c = await draft()
  const i = await session(a.id,'retry')
  failOn(a.id)
  await assert.rejects(capture(i.id),/Native promotion failed/)
  assert.equal((await getIntent(pg,i.id)).status,'captured_pending_allocation')
  for (const table of ['d4u_custom_outbox_event','d4u_custom_payment_tranche','fixture_native_order'])
    assert.equal((await pg.query('SELECT id FROM '+table)).rows.length,0)
  const count = psp.operations.length
  failOn('')
  await recoverCapturedIntents(rt)
  assert.equal((await getIntent(pg,i.id)).status,'settled')
  await capture(i.id)
  assert.equal(psp.operations.length,count)
  const j = await session(b.id,'cancel'), k = await session(c.id,'delist')
  await cancelCustomOrder(rt,{id:b.id,actor:clerk,body:{reason:'Customer request'}})
  await assert.rejects(capture(j.id),{httpStatus:409})
  await assert.rejects(confirmCustomWebhook(rt,'paypal',j.intent_no,psp.paypalNotice(j.session!.order_id)),{code:'UNALLOCATED_NEEDS_REFUND'})
  t.mock.method(rt.acl,'resolvePhysicalAnchorSku',async () => { throw new CustomizationError(422,'ANCHOR','Delisted') })
  await assert.rejects(capture(k.id),{httpStatus:409})
  await assert.rejects(confirmCustomWebhook(rt,'paypal',k.intent_no,psp.paypalNotice(k.session!.order_id)),{code:'UNALLOCATED_NEEDS_REFUND'})
  for (const id of [j.id,k.id]) {
    assert.equal((await getIntent(pg,id)).status,'unallocated_needs_refund')
    assert.ok((await getIntent(pg,id)).provider_payment_id)
  }
})

test('Revision zero encrypts only this channel on the intent and survives an environment credential change', async t => {
  const { rt, pg, draft, session, capture } = await setup(t)
  const original = process.env.COOKIE_SECRET
  process.env.COOKIE_SECRET = 'local-config-fixture'
  t.after(() => { if (original === undefined) delete process.env.COOKIE_SECRET; else process.env.COOKIE_SECRET = original })
  const psp = protocolFixture(async () => {}, 0)
  rt.intentGateway = psp.gateway
  const o = await draft()
  const i = await session(o.id,'initial',{payment_provider:'ocean_applepay',billing_address:billing})
  const before = await getIntent(pg,i.id)
  assert.equal(before.payment_config_version,0)
  assert.ok(before.environment_config_json.tag)
  assert.doesNotMatch(JSON.stringify(before.environment_config_json),/secure_code|client_secret|apple-0/)
  assert.doesNotMatch(JSON.stringify(i),/environment_config|secure_code/)
  psp.rotate()
  await confirmCustomWebhook(rt,'ocean',i.intent_no,psp.oceanNotice(i.session!.fields,'OP-env'))
  assert.equal((await capture(i.id)).order.paid_total_cents,300)
})

test('Finance can reconcile a lost PayPal refund after its request-key window by verified refund ID', async t => {
  const { rt, pg, draft, session, capture, psp } = await setup(t)
  const o = await draft(), i = await session(o.id,'approved')
  const r = await capture(i.id)
  const command = { actor:finance,id:o.id,body:{ idempotency_key:'lost',amount_cents:100,reason:'Adjustment',tranche_id:r.tranche_id } }
  psp.calls.loseRefundResponse = true
  const pending = await refundOrder(rt,command)
  await pg.query("UPDATE d4u_custom_refund SET created_at=now()-interval '8 hours' WHERE id=$1",[pending.id])
  assert.equal((await refundOrder(rt,command)).status,'pending')
  assert.equal(psp.operations.filter(p=>p.endsWith('/refund')).length,1)
  const providerId = [...psp.refunds.keys()][0]
  const proof = { ...command,body:{...command.body,provider_refund_id:providerId} }
  psp.refunds.get(providerId)!.invoice_id = 'other-refund'
  const result = psp.refunds.get(providerId)!
  assert.equal(result.custom_id, i.intent_no)
  await assert.rejects(refundOrder(rt,proof), {code:'UNVERIFIED_PAYMENT'})
  result.invoice_id = pending.refund_no
  const links = result.links
  for (const parents of [[], [{rel:'up',href:'https://api.paypal.com/v2/payments/captures/OTHER'}],
      [{rel:'up',href:links[0].href+'/extra'}]]) {
    result.links = parents
    await assert.rejects(refundOrder(rt,proof), {code:'UNVERIFIED_PAYMENT'})
  }
  result.links = links
  result.custom_id = 'another-intent'
  await assert.rejects(refundOrder(rt,proof), {code:'UNVERIFIED_PAYMENT'})
  assert.equal((await getOrder(pg,o.id)).refunded_total_cents,0)
  assert.equal((await pg.query<Row>('SELECT status FROM d4u_custom_refund WHERE id=$1',[pending.id])).rows[0].status,'pending')
  result.custom_id = i.intent_no
  assert.equal((await refundOrder(rt,proof)).status,'succeeded')
  assert.equal((await getOrder(pg,o.id)).refunded_total_cents,100)
  assert.equal(psp.operations.filter(p=>p.endsWith('/refund')).length,1)
})

test('Phase 2A historical online receipts still replay after enabling the intent gateway; used financial keys cannot open a new checkout', async t => {
  const { rt, pg, draft, card, settle } = await fixture()
  t.after(()=>pg.close())
  const a = await draft(), b = await draft()
  const body = { amount_cents:200, payment_provider:'paypal_ppcp', idempotency_key:'original', receipt_reference:'old-proof' }
  const pay = () => recordCustomPayment(rt,{id:a.id,actor:buyer,body})
  const saved = await pay()
  const batch = await card([{custom_order_id:b.id,amount_cents:20}])
  const oldCard = await settle(batch.access_token,'old-card')
  delete rt.gateway
  rt.intentGateway = protocolFixture().gateway
  assert.deepEqual(await pay(),saved)
  assert.deepEqual(await settle(batch.access_token,'old-card'),oldCard)
  await assert.rejects(createPaymentIntent(rt,{id:a.id,actor:buyer,body}),{httpStatus:409})
  const manual = { amount_cents:100, tranche_id:saved.tranche_id, idempotency_key:'portal', reason:'Merchant portal adjustment', offline_reference:'bank-ref' }
  assert.equal((await refundOrder(rt,{id:a.id,actor:finance,body:manual})).status,'succeeded')
  await assert.rejects(refundOrder(rt,{id:a.id,actor:finance,body:{...manual,idempotency_key:'duplicate'}}),{code:'PAYMENT_CONFLICT',httpStatus:409})
  assert.equal((await getOrder(pg,a.id)).refunded_total_cents,100)
})

test('Ocean server-side lookup requires a signed final sale for the pinned card terminal, amount and currency', async t => {
  const { rt, pg, draft, session, capture, psp } = await setup(t)
  const o = await draft()
  const intent = await session(o.id, 'lookup', { payment_provider: 'ocean_card', billing_address: billing })
  const { account, terminal, order_number, order_currency, order_amount } = intent.session!.fields
  const result = { account, terminal, order_number, order_currency, order_amount, order_sourceUrl: 'https://store.example.test',
    payment_id: 'OP-lookup', payment_results: '1', payment_dateTime: '2026-12-09 12:00:00', auth_status: '1' }
  psp.oceanOrders.set(order_number, result)
  psp.rotate()
  await assert.rejects(capturePaymentIntent(rt, { id: intent.id, actor: buyer, body: { payment_status: '1' } }), { code: 'PAYMENT_PENDING' })
  result.auth_status = '0'
  psp.calls.forgedQuery = true
  await assert.rejects(capture(intent.id), { code: 'GATEWAY_UNAVAILABLE' })
  psp.calls.forgedQuery = false
  result.order_amount = '0.01'
  await assert.rejects(capture(intent.id), { code: 'UNVERIFIED_PAYMENT' })
  result.order_amount = order_amount
  result.order_currency = 'EUR'
  await assert.rejects(capture(intent.id), { code: 'UNVERIFIED_PAYMENT' })
  assert.equal((await getOrder(pg, o.id)).paid_total_cents, 0)
  result.order_currency = order_currency
  assert.equal((await capture(intent.id)).order.paid_total_cents, 300)
  assert.equal((await getIntent(pg, intent.id)).provider_payment_id, 'OP-lookup')
})

test('Recovery resumes interrupted PayPal creation and reads back captured, absent and pending transactions across both PSPs', async t => {
  const {rt,draft,pg} = await fixture()
  t.after(() => pg.close())
  await verifyInterruptedRecovery(rt,draft)
})

test('One PayPal capture lease fences concurrent POSTs; an additional verified debit gets one separately refundable exception', async t => {
  const {rt,draft,pg} = await fixture()
  t.after(() => pg.close())
  await verifyConcurrentCapture(rt,draft)
})

test('Allocation uses the original capture instant even when promotion resumes 31 minutes after intent and card expiry', async t => {
  const {rt,pg,draft,card,session,capture,failOn} = await setup(t)
  const order = await draft(), now = Date.now()
  t.mock.timers.enable({apis:['Date'],now})
  const batch = await card([{custom_order_id:order.id,amount_cents:100}],{expires_at:new Date(now+30*60_000).toISOString()})
  const intent = await session(batch.access_token,'interrupted',{},holder)
  failOn(order.id)
  await assert.rejects(capture(intent.id,holder,batch.access_token), /Native promotion failed/)
  const saved = await getIntent(pg,intent.id)
  assert.equal(saved.status,'captured_pending_allocation')
  assert.equal(new Date(saved.captured_at!).toISOString(),saved.verified_capture_json!.captured_at)
  t.mock.timers.tick(61*60_000)
  await pg.query("UPDATE d4u_custom_payment_card SET status='expired' WHERE id=$1",[batch.id])
  assert.equal(Date.now() - new Date(saved.expires_at).getTime(),31*60_000)
  failOn('')
  await recoverCapturedIntents(rt)
  assert.equal((await getIntent(pg,intent.id)).status,'settled')
  assert.equal((await getOrder(pg,order.id)).paid_total_cents,100)
})

test('A cancelled order cannot initiate a PayPal capture; an authenticated late debit still reaches refund review', async t => {
  const {rt,pg,draft,session,capture,psp} = await setup(t)
  const order = await draft(), intent = await session(order.id,'cancelled')
  await cancelCustomOrder(rt,{id:order.id,actor:clerk,body:{reason:'Cancelled'}})
  await assert.rejects(session(order.id, 'cancelled'), { httpStatus: 409 })
  assert.equal((await getIntent(pg, intent.id)).failure_code, 'TARGET_NOT_PAYABLE')
  await assert.rejects(capture(intent.id),{httpStatus:409})
  assert.equal(psp.operations.filter(path => path.endsWith('/capture')).length,0)
  await assert.rejects(confirmCustomWebhook(rt,'paypal',intent.intent_no,psp.paypalNotice(intent.session!.order_id)),{code:'UNALLOCATED_NEEDS_REFUND'})
  assert.equal((await getOrder(pg,order.id)).paid_total_cents,0)
  assert.equal((await getIntent(pg,intent.id)).status,'unallocated_needs_refund')
})

test('Order closure fences single and card checkout replays in every unpublished or pending state', async t => {
  const { rt, pg, draft, pay, card, session, psp } = await setup(t)
  for (const terminal of ['shipped', 'completed', 'cancelled']) {
    const o = await draft()
    const c = await card([{ custom_order_id: o.id, amount_cents: 100 }])
    const attempts: { id: string; state: string; replay: () => Promise<unknown> }[] = []
    for (const [target, actor] of [[o.id, buyer], [c.access_token, holder]] as const) {
      for (const state of ['pending_gateway','created','failed']) {
        const key = state + '-' + actor.type
        const fields = { payment_provider: actor === holder ? 'ocean_card' : 'paypal_ppcp', billing_address: billing }
        const replay = () => session(target, key, fields, actor)
        const intent = await replay()
        // Model the durable row before session commit or after an unsuccessful creation.
        if (state !== 'pending_gateway') await pg.query(`UPDATE d4u_custom_payment_intent SET
          status=$2,provider_session_id=NULL,gateway_session_json=NULL WHERE id=$1`, [intent.id, state])
        // Seed pre-471 attempts independently, then restore the historical set.
        await pg.query('UPDATE d4u_custom_payment_intent SET deleted_at=now() WHERE id=$1',[intent.id])
        attempts.push({ id: intent.id, state, replay })
      }
    }
    await pg.query('UPDATE d4u_custom_payment_intent SET deleted_at=NULL WHERE id=ANY($1::text[])',[attempts.map(a=>a.id)])
    const cmd = { id: o.id, actor: finance }
    if (terminal === 'cancelled') {
      await cancelCustomOrder(rt, { ...cmd, body: { reason: 'Customer request' } })
      await assert.rejects(shipCustomOrder(rt, { ...cmd, body: { shipping_carrier: 'Courier', tracking_number: 'T' } }), { code: 'ORDER_CANCELLED' })
    } else {
      await pay(o.id, 153500, 'paid-elsewhere')
      for (const stage of [1,2,3]) await addCustomArtifact(rt, { ...cmd, body: { stage, kind: 'other', url: 'https://example.test/a',
        review: { decision: 'approved', crm_message_ref: 'accepted' } } })
      await pg.query("UPDATE fixture_native_order SET verified=true WHERE id=$1",['order_'+o.id])
      await shipCustomOrder(rt, { ...cmd, body: { shipping_carrier: 'Courier', tracking_number: 'T' } })
      if (terminal === 'completed') await completeCustomOrder(rt, { ...cmd, body: {} })
    }
    const calls = psp.operations.length
    for (const { id, state, replay } of attempts) {
      const saved = await getIntent(pg, id)
      assert.equal(saved.status, state === 'pending_gateway' ? state : 'expired')
      await assert.rejects(replay, { httpStatus: 409 })
      if (state === 'pending_gateway') {
        const blocked = await getIntent(pg, id)
        assert.equal(blocked.failure_code, 'TARGET_NOT_PAYABLE')
        assert.deepEqual(blocked.expires_at, saved.expires_at)
        await assert.rejects(replay, { httpStatus: 409 })
      }
    }
    assert.equal(psp.operations.length, calls)
  }
})

test('Payability is rechecked after PSP I/O and when replaying an expired, void or settled card', async t => {
  const { rt, pg, draft, card, session, capture, psp } = await setup(t)
  const o = await draft()
  const create = psp.gateway.createSession
  rt.intentGateway = { ...psp.gateway, async createSession(...args) {
    const generated = await create(...args)
    await cancelCustomOrder(rt, { id: o.id, actor: clerk, body: { reason: 'Cancelled during checkout' } })
    return generated
  } }
  await assert.rejects(session(o.id, 'interrupted'), { httpStatus: 409 })
  rt.intentGateway = psp.gateway
  for (const state of ['expired','cancelled','paid']) {
    const order = await draft()
    const c = await card([{ custom_order_id: order.id, amount_cents: 200 }])
    const replay = () => session(c.access_token, 'original', {}, holder)
    const original = await replay()
    if (state === 'expired') await pg.query("UPDATE d4u_custom_payment_card SET expires_at=now()-interval '1 minute' WHERE id=$1", [c.id])
    if (state === 'cancelled') await cancelPaymentCard(rt, { id: c.id, actor: clerk, body: {} })
    if (state === 'paid') {
      await pg.query('UPDATE d4u_custom_payment_intent SET deleted_at=now() WHERE id=$1',[original.id])
      const settled = await session(c.access_token, 'winner', {}, holder)
      await pg.query('UPDATE d4u_custom_payment_intent SET deleted_at=NULL WHERE id=$1',[original.id])
      await capture(settled.id, holder, c.access_token)
      assert.equal((await session(c.access_token, 'winner', {}, holder)).status, 'settled')
    }
    const count = psp.operations.length
    await assert.rejects(replay, { httpStatus: 409 })
    assert.equal(count, psp.operations.length)
  }
})

test('Two verified single captures competing for the last balance produce one posting and one refundable exception', async t => {
  const { pg, rt, draft, session, psp } = await setup(t)
  const o = await draft({ product_total_cents: 300, shipping_fee_cents: 0 })
  const intents = await Promise.all([session(o.id, 'one'), session(o.id, 'two')])
  const notices = intents.map(i => psp.paypalNotice(i.session!.order_id))
  const outcomes = await Promise.allSettled(intents.map((i, n) => confirmCustomWebhook(rt, 'paypal', i.intent_no, notices[n])))
  assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(outcomes.find(r => r.status === 'rejected')?.reason.code, 'UNALLOCATED_NEEDS_REFUND')
  const saved = await Promise.all(intents.map(i => getIntent(pg, i.id)))
  assert.deepEqual(saved.map(i => i.status).sort(), ['settled','unallocated_needs_refund'])
  assert.equal((await getOrder(pg, o.id)).paid_total_cents, 300)
})

test('Verified single and card payments survive review and repricing when their allocations fit the live balances', async t => {
  const { rt, pg, draft, pay, card, session, psp } = await setup(t)
  for (const combined of [false, true]) {
    const o = await draft()
    await pay(o.id, 10000, 'deposit')
    const cmd = { id: o.id, actor: clerk }
    const artifact = await addCustomArtifact(rt, { ...cmd, body: { stage: 1, kind: 'other', url: 'https://example.test/a' } })
    const c = combined ? await card([{ custom_order_id: o.id, amount_cents: 300 }]) : null
    const intent = c ? await session(c.access_token, 'hosted', { payment_provider: 'ocean_card', billing_address: billing }, holder)
      : await session(o.id, 'paypal')
    const notice = c ? psp.oceanNotice(intent.session!.fields, 'OP-review') : psp.paypalNotice(intent.session!.order_id)
    const before = await getOrder(pg, o.id)
    await reviewCustomArtifact(rt, { id: o.id, actor: buyer, artifactId: artifact.id, body: { decision: 'revision_requested', review_note: 'Widen the band' } })
    const after = await getOrder(pg, o.id)
    assert.ok(after.version > before.version)
    assert.equal(after.current_stage, before.current_stage)
    assert.equal(after.paid_total_cents, before.paid_total_cents)
    if (c) await reviseCustomQuote(rt, { ...cmd, body: { new_product_total_cents: 151000, revision_reason: 'Stone upgrade' } })
    await confirmCustomWebhook(rt, c ? 'ocean' : 'paypal', intent.intent_no, notice)
    assert.equal((await getIntent(pg, intent.id)).status, 'settled')
    assert.equal((await getOrder(pg, o.id)).paid_total_cents, 10300)
  }
})

test('A Stage 4 approval can be audited and renewed but cannot waive the final balance', async t => {
  const { rt, pg, draft, pay } = await setup(t)
  const o = await draft(), cmd = { id: o.id, actor: clerk }
  const receipt = await pay(o.id, 153500, 'full')
  for (const stage of [1,2,3]) await addCustomArtifact(rt, { ...cmd, body: { stage, kind: 'other', url: 'https://example.test/a',
    review: { decision: 'approved', crm_message_ref: 'accepted' } } })
  const refund = (amount: number, key: string) => refundOrder(rt, { id: o.id, actor: finance, body: { amount_cents: amount,
    reason: 'Adjustment', offline_reference: key, tranche_id: receipt.tranche_id, idempotency_key: key } })
  const ship = () => shipCustomOrder(rt, { ...cmd, body: { shipping_carrier: 'Courier', tracking_number: 'TRACK' } })
  const approve = (actor: Actor, ref: string) => advanceCustomStage(rt, { id: o.id, actor,
    body: { target_stage: 4, override_reason: 'Authorized final shipment', approval_ref: ref, is_superadmin: true } })
  const blocked = (cents: number) => assert.rejects(ship, { httpStatus: 409, code: 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP', details: { shortfall_cents: cents } })
  assert.equal((await orderDetail(pg, o.id, clerk)).can_ship, false) // no address review
  await refund(500, 'refund-1')
  await blocked(500)
  await assert.rejects(approve({ ...admin, is_superadmin: false } as Actor, 'forged'), { httpStatus: 403 })
  await assert.rejects(approve(admin, ' '), { httpStatus: 422 })
  await approve(admin, 'approval-1')
  // A pre-upgrade authenticated approval is identified by its release mode, reference and audit snapshot.
  await pg.query("UPDATE d4u_custom_stage_override SET snapshot_json=snapshot_json-'is_superadmin' WHERE custom_order_id=$1", [o.id])
  assert.equal((await orderDetail(pg, o.id, clerk)).can_ship, false)
  await refund(1, 'refund-2')
  await blocked(501)
  await approve(admin, 'approval-2')
  await pay(o.id, 5, 'partial')
  await reviseCustomQuote(rt, { ...cmd, body: { new_product_total_cents: 150005, revision_reason: 'Upgrade',customer_acknowledged:true } })
  await blocked(501) // same approved shortfall, higher price
  await approve(admin, 'approval-3')
  await approve(admin, 'duplicate')
  const audit = await orderDetail(pg, o.id, clerk)
  assert.equal(audit.stage_overrides?.length, 3)
  assert.ok(audit.stage_overrides?.every(row => row.actor_staff_id === admin.id))
  assert.ok(audit.stage_overrides?.filter(row => row.approval_ref !== 'approval-1').every(row => row.snapshot_json.is_superadmin))
  await blocked(501)
  await pay(o.id,501,'settle-after-override')
  await pg.query("UPDATE fixture_native_order SET verified=true WHERE id=$1",['order_'+o.id])
  assert.equal((await ship()).order.status, 'shipped')
})

test('Ocean creation validates billing before reserving a key; lookup checks every signed attempt and requires one final sale', async t => {
  const {rt,pg,draft,session,capture,psp} = await setup(t)
  const order = await draft(), key = 'retry-with-address'
  const body = {payment_provider:'ocean_card',idempotency_key:key,amount_cents:100}
  const { province, ...withoutState } = billing
  for (const address of [{}, withoutState, { ...withoutState, country_code: 'ca' },
    ...Object.keys(billing).map(key=>({...billing,[key]:' '})),
    ...['first_name','last_name','phone','postal_code'].map(key=>({...billing,[key]:'x'.repeat(51)})),
    { ...billing, province: 'x'.repeat(101) }, { ...billing, city: 'x'.repeat(501) },
    { ...billing, address_1: 'x'.repeat(250), address_2: 'y'.repeat(250) }])
    await assert.rejects(session(order.id,key,{...body,billing_address:address}),{code:'INVALID_INTENT',httpStatus:400})
  const longEmail = await draft({ customer_email: 'a'.repeat(88) + '@example.test' })
  await assert.rejects(session(longEmail.id,key,{...body,billing_address:billing}),{code:'INVALID_INTENT',httpStatus:400})
  assert.equal((await pg.query('SELECT id FROM d4u_custom_payment_intent')).rows.length,0)
  const address = { ...withoutState, country_code: 'gb', first_name: 'A'.repeat(50), city: 'x'.repeat(500),
    address_1: 'x'.repeat(300), address_2: 'y'.repeat(199), postal_code: 'Z'.repeat(50) }
  const i = await session(order.id,key,{...body,billing_address:address})
  assert.equal(i.session!.fields.billing_country, 'GB')
  assert.equal(i.session!.fields.billing_state, '')
  assert.equal(i.session!.fields.billing_address, address.address_1 + ' ' + address.address_2)
  await assert.rejects(capture(i.id), {code:'PAYMENT_PENDING'})
  const failed = { ...i.session!.fields, payment_results:'0', auth_status:'0', payment_id:'declined' }
  const paid = { ...failed, payment_results:'1', payment_id:'confirmed' }
  for (const extra of [{...failed,querySignature:'invalid'}, {...failed,terminal:'other'}, {...failed,account:'other'}]) {
    psp.oceanOrders.set(i.intent_no,[paid,extra])
    await assert.rejects(capture(i.id),{httpStatus:502})
  }
  psp.oceanOrders.set(i.intent_no,[paid,{...paid,payment_id:'ambiguous'}])
  await assert.rejects(capture(i.id),{code:'UNVERIFIED_PAYMENT'})
  psp.oceanOrders.set(i.intent_no,[failed,paid])
  assert.equal((await capture(i.id)).order.paid_total_cents,100)
})

test('Custom checkout uses its own origin and rejects unusable Ocean notice URLs with 503', async t => {
  const { rt, draft, session } = await setup(t)
  const original = process.env
  const legacy = 'https://legacy.example.test', custom = 'https://custom.example.test'
  process.env = { ...original, STOREFRONT_URL: legacy, CUSTOM_STOREFRONT_URL: '  ' + custom + '/// ' }
  t.after(() => { process.env = original })
  const psp = protocolFixture(undefined, 1, {})
  rt.intentGateway = psp.gateway
  const order = await draft()
  const path = '/pay/return'
  const ocean = { payment_provider: 'ocean_card', billing_address: billing, return_path: path }
  delete process.env.PUBLIC_BACKEND_URL
  const paypal = await session(order.id, 'paypal', { return_path: path + '?target=order&cancelled=1' })
  const context = psp.orders.get(paypal.session!.order_id)!.payment_source.paypal.experience_context
  const approved = custom + path + '?target=order&ref=' + paypal.return_ref
  assert.equal(context.return_url, approved)
  assert.equal(context.cancel_url, approved + '&cancelled=1')
  const invalidConfig = { httpStatus: 503, code: 'PAYMENT_CONFIG_UNAVAILABLE' }
  await assert.rejects(session(order.id, 'ocean', ocean), invalidConfig)
  for (const invalid of ['   ', 'relative/path', 'https://', 'ftp://api.example.test']) {
    process.env.PUBLIC_BACKEND_URL = invalid
    await assert.rejects(session(order.id, 'ocean', ocean), invalidConfig)
  }
  process.env.PUBLIC_BACKEND_URL = ' https://api.example.test/ '
  const created = await session(order.id, 'ocean', ocean)
  const fields = created.session!.fields
  assert.equal(fields.backUrl, custom + path + '?ref=' + created.return_ref)
  assert.equal(fields.noticeUrl, 'https://api.example.test/webhooks/oceanpayment')
  process.env.CUSTOM_STOREFRONT_URL = ' '
  const fallback = await session(order.id, 'fallback', ocean)
  assert.equal(fallback.session!.fields.backUrl, legacy + path + '?ref=' + fallback.return_ref)
})

test('Ocean card and Apple Pay reject missing credentials at lock and on every use of a pinned snapshot', async t => {
  const {rt,pg,draft,session,psp} = await setup(t)
  const order = await draft()
  const error = {code:'PAYMENT_CONFIG_UNAVAILABLE'}
  const old = process.env.COOKIE_SECRET
  process.env.COOKIE_SECRET = 'test-snapshot'
  t.after(()=>{ if (old === undefined) delete process.env.COOKIE_SECRET; else process.env.COOKIE_SECRET=old })
  for (const provider of ['ocean_card','ocean_applepay'] as const) {
    rt.intentGateway = psp.gateway
    const i = await session(order.id,provider,{payment_provider:provider,billing_address:billing})
    const saved = await getIntent(pg,i.id)
    const c = environmentConnections({OCEAN_ENVIRONMENT:'production',OCEAN_ENABLED:'true',APPLEPAY_ENABLED:'true',OCEAN_ACCOUNT:'account',
      OCEAN_TERMINAL:'card',OCEAN_SECURE_CODE:'card-key',OCEAN_APPLEPAY_TERMINAL:'apple',OCEAN_APPLEPAY_SECURE_CODE:'apple-key'})
    const settings = provider === 'ocean_applepay' ? c.applepay : c.ocean
    const gateway = createCustomPaymentGateway({connections:async()=>c,assertEnabled:async()=>{},transport:async()=>assert.fail('Unexpected gateway call'),
      storefront:'https://store.example.test',backend:'https://api.example.test'})
    const production = await gateway.createSession(saved,billing,'192.0.2.1')
    assert.equal(production.checkout.sandbox,false)
    assert.equal(production.checkout.action_url,'https://secure.oceanpayment.com/gateway/service/pay')
    rt.intentGateway = gateway
    for (const field of ['account','terminal','secure_code']) {
      const credentials = field === 'account' ? c.ocean : settings
      const original = credentials[field]
      credentials[field] = ' '
      await assert.rejects(session(order.id,provider+'-new',{payment_provider:provider,billing_address:billing}),error)
      await assert.rejects(session(order.id,provider,{payment_provider:provider,billing_address:billing}),error)
      const zero = { ...saved, payment_config_version:0, environment_config_json:encryptConnections(c) }
      for (const i of [zero,saved]) {
        await assert.rejects(gateway.capture(i),error)
        await assert.rejects(gateway.capture(i,{notification:{body:{},headers:{}}}),error)
        await assert.rejects(gateway.createSession(i,billing,'192.0.2.1'),error)
        await assert.rejects(gateway.refund({...i,provider_payment_id:'capture'},{refund_no:'R',amount_cents:100,provider_refund_id:null,
          reason:'Adjustment',retry:false,created_at:new Date()}),error)
      }
      credentials[field] = original
    }
  }
  assert.equal(environmentConnections({OCEAN_SECURE_CODE:'card-only'}).applepay.secure_code,'')
})

test('PayPal 422 releases the reservation; 5xx keeps it until an administrator records merchant evidence', async t => {
  const {rt,pg,draft,session,capture,psp} = await setup(t)
  const o = await draft(), i = await session(o.id,'pay'), receipt = await capture(i.id)
  const refund = (key:string) => refundOrder(rt,{actor:finance,id:o.id,body:{idempotency_key:key,amount_cents:300,
    tranche_id:receipt.tranche_id,reason:'Adjustment'}})
  psp.calls.refundHttpStatus = 422
  const failed = await refund('declined')
  assert.equal(failed.status,'failed')
  assert.equal(failed.failure_reason,'REFUND_TIME_LIMIT_EXCEEDED')
  psp.calls.refundHttpStatus = 503
  const unknown = await refund('unconfirmed')
  assert.equal(unknown.status,'pending')
  await assert.rejects(refund('over'),{httpStatus:409})
  const close = (actor:Actor,reason:string) => closePendingRefund(rt,{actor,id:unknown.id,body:{reason}})
  await assert.rejects(close(admin,'Portal shows no refund'),{httpStatus:409})
  await pg.query("UPDATE d4u_custom_refund SET created_at=now()-interval '8 hours' WHERE id=$1",[unknown.id])
  await assert.rejects(close(finance,'Portal checked'),{httpStatus:403})
  await assert.rejects(close(admin,' '))
  const reason = 'Merchant history shows no refund for this capture'
  assert.equal((await close(admin,reason)).status,'failed')
  assert.equal((await close(admin,reason)).status,'failed')
  const audit = (await pg.query<Row>('SELECT metadata_json FROM d4u_custom_refund WHERE id=$1',[unknown.id])).rows[0].metadata_json
  assert.equal(audit.closed_by,admin.id)
  assert.equal(audit.closure_reason,reason)
  assert.ok(Date.parse(audit.closed_at))
  psp.calls.refundHttpStatus = 0
  assert.equal((await refund('replacement')).status,'succeeded')
  await assert.rejects(close(admin,'Already refunded'),{httpStatus:409})
  assert.equal((await getOrder(pg,o.id)).refunded_total_cents,300)
})

test('An ordinary wallet capture from the Pay Later button stays ordinary, including a one-cent repayment at the order cap', async t => {
  const {rt,pg,draft,session,capture,psp} = await setup(t)
  const order = await draft({product_total_cents:100_000_000, shipping_fee_cents:0})
  const i = await session(order.id,'full',{payment_provider:'paypal_pay_in_4',amount_cents:100_000_000})
  psp.orders.get(i.session!.order_id)!.payment_source = {paypal:{}}
  const full = await capture(i.id)
  const tranche = (await pg.query<Row>('SELECT * FROM d4u_custom_payment_tranche WHERE id=$1',[full.tranche_id])).rows[0]
  assert.equal(tranche.payment_method,'paypal_ppcp')
  assert.equal(tranche.metadata_json.details.installment,undefined)
  await refundOrder(rt,{id:order.id,actor:finance,body:{idempotency_key:'one',amount_cents:1,tranche_id:full.tranche_id,reason:'Adjustment'}})
  const last = await capture((await session(order.id,'repay',{amount_cents:1})).id)
  assert.equal(last.progress.is_fully_paid,true)
  assert.equal(last.progress.total_paid_cents,100_000_000)
  assert.equal(last.order.paid_total_cents,100_000_001)
  assert.equal(last.order.refunded_total_cents,1)
  await assert.rejects(session(order.id,'oversize',{amount_cents:100_000_001}),{code:'INVALID_AMOUNT_CENTS'})
})

test('Finance records unsupported BNPL gateway tranches and cards with external proof; customers still need verified captures',async t=>{
  const {rt,pg,draft,card} = await setup(t)
  for (const channel of ['klarna','afterpay','affirm']) {
    const order = await draft()
    const body = {idempotency_key:'manual',amount_cents:100,payment_provider:channel,provider_transaction_id:'external-'+channel}
    const record = (actor:Actor,fields:Row) => recordCustomPayment(rt,{id:order.id,actor,body:fields})
    await assert.rejects(record(buyer,{...body,receipt_reference:body.provider_transaction_id}),{code:'INVALID_PAYMENT_REFERENCE'})
    await assert.rejects(record(clerk,body),{httpStatus:403})
    await assert.rejects(record(finance,{...body,provider_transaction_id:''}),{code:'PAYMENT_EVIDENCE_REQUIRED'})
    const posted = await record(finance,body)
    const tranche = (await pg.query<Row>('SELECT * FROM d4u_custom_payment_tranche WHERE id=$1',[posted.tranche_id])).rows[0]
    assert.equal(tranche.actor_id,finance.id)
    assert.equal(tranche.provider_payment_id,body.provider_transaction_id)
    await assert.rejects(record(finance,{...body,idempotency_key:'duplicate'}),{httpStatus:409})
    const batch = await card([{custom_order_id:order.id,amount_cents:50}])
    const request = {idempotency_key:'card',payment_provider:channel,provider_transaction_id:'card-'+channel,selected_order_ids:[order.id]}
    await assert.rejects(settleCombinedPaymentCard(rt,{id:batch.access_token,actor:holder,
      body:{...request,receipt_reference:'unverified'}}),{code:'INVALID_PAYMENT_REFERENCE'})
    assert.equal((await settleCombinedPaymentCard(rt,{id:batch.id,actor:finance,body:request})).total_charged_cents,50)
  }
})

test('Refund evidence is unique within a provider family across buttons and independent across PSP and offline channels',async t=>{
  const {rt,pg,draft,pay} = await fixture()
  t.after(()=>pg.close())
  for (const [provider,expected] of [['paypal_ppcp','paypal'],['ocean_card','ocean'],['manual_recorded','manual_recorded'],
      ['paypal_pay_in_4',null],['ocean_applepay',null]] as const) {
    const order = await draft(), tranche = await pay(order.id,100,provider,{payment_provider:provider,provider_transaction_id:'tx-'+provider})
    const refund = refundOrder(rt,{id:order.id,actor:finance,body:{idempotency_key:'refund',amount_cents:100,
      tranche_id:tranche.tranche_id,offline_reference:'duplicate-number',reason:'Merchant receipt'}})
    if (!expected) { await assert.rejects(refund,{code:'PAYMENT_CONFLICT',httpStatus:409}); continue }
    const r = await refund
    assert.equal(r.status,'succeeded')
    assert.equal((await pg.query<Row>('SELECT provider_family FROM d4u_custom_refund WHERE id=$1',[r.id])).rows[0].provider_family,expected)
  }
})

test('Before-upgrade allocation retries with ambiguous dates recover the original PSP capture time before settlement',async t=>{
  const {rt,pg,draft,session,capture,failOn,psp} = await setup(t)
  const o = await draft(), i = await session(o.id,'legacy')
  failOn(o.id)
  await assert.rejects(capture(i.id),/Native promotion failed/)
  await pg.query("UPDATE d4u_custom_payment_intent SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour',captured_at=NULL,failure_code='ALLOCATION_RETRY' WHERE id=$1",[i.id])
  const proof = psp.orders.get(i.session!.order_id)!.purchase_units[0].payments.captures[0]
  proof.create_time = new Date(Date.now()-90*60_000).toISOString()
  failOn('')
  await recoverCapturedIntents(rt)
  const saved = await getIntent(pg,i.id)
  assert.equal(saved.status,'settled')
  assert.equal(new Date(saved.captured_at!).toISOString(),proof.create_time)
  assert.equal(psp.operations.filter(p=>p.endsWith('/capture')).length,1)
})

test('A signed Ocean refund rejection preserves its business code and releases the amount',async t=>{
  const {rt,pg,draft,session,capture,psp} = await setup(t)
  const o = await draft(), i = await session(o.id,'ocean',{payment_provider:'ocean_card',billing_address:billing})
  await confirmCustomWebhook(rt,'ocean',i.intent_no,psp.oceanNotice(i.session!.fields,'OP-declined-refund'))
  const paid = await capture(i.id)
  const refund = (key:string) => refundOrder(rt,{actor:finance,id:o.id,body:{idempotency_key:key,reason:'Adjustment',amount_cents:300,tranche_id:paid.tranche_id}})
  psp.calls.oceanRefundCode = '41'
  const declined = await refund('decline')
  assert.equal(declined.status,'failed')
  assert.equal(declined.failure_reason,'OCEAN_REFUND_41')
  psp.calls.oceanRefundCode = '02'
  assert.equal((await refund('retry')).status,'pending')
  assert.equal((await refund('retry')).status,'succeeded')
  assert.equal((await getOrder(pg,o.id)).refunded_total_cents,300)
})
