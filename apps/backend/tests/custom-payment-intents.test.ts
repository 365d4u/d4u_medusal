import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { clerk, finance, admin, fixture } from './customization-fixture'
import { billing, protocolFixture } from './custom-gateway-fixture'
import { createPaymentIntent, capturePaymentIntent, confirmCustomWebhook, getIntent, recoverCapturedIntents } from '../src/workflows/customization/intents'
import { refundOrder, refundUnallocatedIntent, recoverPendingRefunds } from '../src/workflows/customization/refunds'
import { recordCustomPayment } from '../src/workflows/customization/payments'
import { cancelCustomOrder } from '../src/workflows/customization/orders'
import { createCombinedPaymentCard, settleCombinedPaymentCard } from '../src/workflows/customization/cards'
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
  const events = await pg.query<Row>('SELECT event_type FROM d4u_custom_outbox_event WHERE aggregate_id=$1 ORDER BY event_type',[o.id])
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
  await assert.rejects(postRefund('outside-approval',2001),{httpStatus:409})
  psp.calls.rejectRefund = true
  assert.equal((await postRefund('decline',1000)).status,'failed')
  assert.equal((await getOrder(pg,o.id)).refunded_total_cents,4500)
  assert.equal((await pg.query("SELECT id FROM d4u_custom_outbox_event WHERE event_type='custom_order.refund_recorded'")).rows.length,1)
})

test('PayPal card allocations use token ownership, survive session timeout, and a second real capture goes through exception refund', async t => {
  const { rt, pg, draft, card, session, capture, psp } = await setup(t)
  const a = await draft(), b = await draft()
  const items = [a,b].map(o=>({custom_order_id:o.id,amount_cents:100,allow_amount_edit:true}))
  const c = await card(items), other = await card(items)
  const fields = { selected_order_ids: [b.id,a.id], amount_overrides_cents:{[a.id]:20} }
  psp.calls.failSession = true
  await assert.rejects(session(c.access_token,'winner',fields,holder),{code:'SESSION_FAILED'})
  const failed = (await pg.query<Row>("SELECT * FROM d4u_custom_payment_intent WHERE status='failed'")).rows[0]
  assert.doesNotMatch(JSON.stringify(failed),/sensitive fixture/)
  psp.calls.failSession = false
  const first = await session(c.access_token,'winner',{...fields,selected_order_ids:[a.id,b.id]},holder)
  assert.equal(first.id,failed.id)
  assert.equal(psp.orders.size,1)
  const second = await session(c.access_token,'loser',fields,holder)
  await assert.rejects(capture(first.id,holder,other.access_token),{httpStatus:404})
  const r = await settleCombinedPaymentCard(rt,{actor:holder,id:c.access_token,body:{...fields,idempotency_key:'winner',
    payment_provider:'paypal_ppcp',receipt_reference:first.session!.order_id}})
  assert.deepEqual(Object.fromEntries(r.receipts.map(v=>[v.order.id,v.order.paid_total_cents])),{ [a.id]:20, [b.id]:100 })
  assert.equal((await capture(first.id,holder,c.access_token)).card.settled_total_cents,120)
  await assert.rejects(capture(second.id,holder,c.access_token),{code:'UNALLOCATED_NEEDS_REFUND',httpStatus:409})
  assert.equal((await getIntent(pg,second.id)).status,'unallocated_needs_refund')
  assert.equal((await getIntent(pg,second.id)).provider_payment_id,'CAP-'+second.session!.order_id)
  assert.equal((await pg.query('SELECT id FROM d4u_custom_payment_tranche')).rows.length,2)
  const refund = (actor:Actor) => refundUnallocatedIntent(rt,{id:second.id,actor,body:{amount_cents:120,idempotency_key:'return',reason:'Duplicate checkout'}})
  await assert.rejects(refund(clerk),{httpStatus:403})
  assert.equal((await refund(finance)).status,'succeeded')
  assert.equal((await refund(finance)).status,'succeeded')
  const resolved = await getIntent(pg,second.id)
  assert.equal(resolved.failure_code,'CAPTURE_REFUNDED')
  assert.equal(resolved.status,'cancelled')
  assert.equal((await getOrder(pg,a.id)).refunded_total_cents,0)
  assert.equal((await pg.query("SELECT id FROM d4u_custom_outbox_event WHERE event_type='custom_payment_intent.unallocated_needs_refund'")).rows.length,1)
  assert.equal((await pg.query("SELECT id FROM d4u_custom_outbox_event WHERE event_type='custom_payment_card.settled'")).rows.length,1)
})

test('Ocean hosted card and Apple Pay use pinned encrypted terminal settings, signed results, safe return URLs and refund query', async t => {
  const { rt, pg, draft, session, capture, psp } = await setup(t)
  const a = await draft(), b = await draft()
  const ocean = {payment_provider:'ocean_card',billing_address:billing}
  for (const bad of ['//another.test/path','https://another.test','/\\another.test','/%2fexample.test'])
    await assert.rejects(session(a.id,'bad',{...ocean,return_path:bad}),{httpStatus:400})
  const card = await session(a.id,'card',{...ocean,return_path:'/custom-orders/return?done=1'})
  const apple = await session(b.id,'apple',{...ocean,payment_provider:'ocean_applepay'})
  const fields = card.session!.fields
  assert.equal(fields.methods,'Credit Card')
  assert.equal(fields.order_number,card.intent_no)
  assert.equal(fields.backUrl,'https://store.example.test/custom-orders/return?done=1')
  assert.equal(fields.noticeUrl,'https://api.example.test/webhooks/oceanpayment')
  assert.equal(fields.signValue,createHash('sha256').update(['account','terminal','order_number','order_currency','order_amount','billing_firstName','billing_lastName','billing_email'].map(k=>fields[k]).join('')+'c-1').digest('hex'))
  assert.equal(apple.session!.fields.terminal,'apple-1')
  assert.equal(apple.session!.fields.methods,'ApplePay')
  assert.doesNotMatch(JSON.stringify(apple),/secure_code|a-1"/)
  psp.rotate()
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

test('Ocean policy gates sessions at the live limit and caps editable amounts at the waived card total', async t => {
  const { rt, draft, card, session } = await setup(t)
  const o = await draft()
  const fields = {payment_provider:'ocean_card',billing_address:billing}
  await assert.rejects(session(o.id,'over',{...fields,amount_cents:100000}),{code:'OCEAN_LIMIT_EXCEEDED'})
  const items = [{custom_order_id:o.id,amount_cents:100000,allow_amount_edit:true}]
  const issued = await card(items)
  await assert.rejects(session(issued.access_token,'over',fields,holder),{code:'OCEAN_LIMIT_EXCEEDED'})
  const approved = await createCombinedPaymentCard(rt,{actor:admin,body:{items,request_ocean_limit_exemption:true}})
  await assert.rejects(session(approved.access_token,'too-large',{...fields,amount_overrides_cents:{[o.id]:100001}},holder),{code:'OCEAN_LIMIT_EXCEEDED'})
  assert.equal((await session(approved.access_token,'original',fields,holder)).amount_cents,100000)
  rt.oceanPolicy = async () => ({ enabled:true,threshold:500,currency:'usd' })
  await assert.rejects(session(o.id,'changed',{...fields,amount_cents:50000}),{code:'OCEAN_LIMIT_EXCEEDED'})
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
  await assert.rejects(capture(j.id),{code:'UNALLOCATED_NEEDS_REFUND'})
  t.mock.method(rt.acl,'resolvePhysicalAnchorSku',async () => { throw new CustomizationError(422,'ANCHOR','Delisted') })
  await assert.rejects(capture(k.id),{code:'UNALLOCATED_NEEDS_REFUND'})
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
  assert.equal((await refundOrder(rt,proof)).status,'pending')
  psp.refunds.get(providerId)!.invoice_id = pending.refund_no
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
  await assert.rejects(refundOrder(rt,{id:a.id,actor:finance,body:{...manual,idempotency_key:'duplicate'}}),{code:'23505'})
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
