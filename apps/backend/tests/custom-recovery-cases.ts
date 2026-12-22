import assert from 'node:assert/strict'
import type { GatewaySession, CustomProvider } from '../src/adapters/custom-payment-gateway'
import { getOrder, type CustomOrder, type CustomizationRuntime } from '../src/modules/customization/store'
import { listFinancialRecords } from '../src/modules/customization/finance-queries'
import { capturePaymentIntent, confirmCustomWebhook, createPaymentIntent, getIntent, recoverCapturedIntents } from '../src/workflows/customization/intents'
import { refundUnallocatedIntent } from '../src/workflows/customization/refunds'
import { billing, protocolFixture } from './custom-gateway-fixture'
import { finance } from './customization-fixture'

type Draft = () => Promise<CustomOrder>
const customer = (order: CustomOrder) => ({type: 'customer' as const, id: order.customer_id})

export async function verifyInterruptedRecovery(rt: CustomizationRuntime, draft: Draft) {
  const psp = protocolFixture()
  let loseSessionWrite = false, loseCaptureWrite = false, interruptCommit = false
  let lastSession: GatewaySession
  const runtime: CustomizationRuntime = { ...rt, intentGateway: { ...psp.gateway,
    async createSession(...args) {
      lastSession = await psp.gateway.createSession(...args)
      interruptCommit = loseSessionWrite
      return lastSession
    },
    async capture(...args) {
      const receipt = await psp.gateway.capture(...args)
      interruptCommit = loseCaptureWrite
      return receipt
    },
  }, transaction: run => {
    if (interruptCommit) { interruptCommit = false; throw new Error('Interrupted before local transaction') }
    return rt.transaction(run)
  } }
  const start = (order: CustomOrder, provider: CustomProvider, key: string) => createPaymentIntent(runtime, {
    id:order.id, actor:customer(order), ip:'192.0.2.1', body:{ idempotency_key:key, payment_provider:provider,
      amount_cents:100, billing_address:billing } })

  const pp = await draft()
  const pending = await start(pp, 'paypal_ppcp', 'lost-capture')
  loseCaptureWrite = true
  await assert.rejects(capturePaymentIntent(runtime, { id:pending.id, actor:customer(pp), body:{} }), /Interrupted/)
  loseCaptureWrite = false
  assert.equal((await getIntent(rt.reader,pending.id)).status,'pending_gateway')
  assert.equal(psp.orders.get(pending.session!.order_id)!.status, 'COMPLETED')

  async function lostSession(provider: CustomProvider) {
    const order = await draft()
    loseSessionWrite = true
    await assert.rejects(start(order,provider,'lost-session'), /Interrupted/)
    loseSessionWrite = false
    const {id} = (await rt.reader.query("SELECT id FROM d4u_custom_payment_intent WHERE custom_order_id=$1 AND status='created' AND provider_session_id IS NULL",[order.id])).rows[0]
    return { order, intent:await getIntent(rt.reader,id), session:lastSession }
  }
  const ppSession = await lostSession('paypal_ppcp')
  const opPaid = await lostSession('ocean_card'), opEmpty = await lostSession('ocean_applepay')
  const idle = await start(await draft(), 'paypal_ppcp', 'idle')
  const ppIdle = psp.orders.get(idle.session!.order_id)!
  psp.oceanOrders.set(opPaid.intent.intent_no, { ...opPaid.session.checkout.fields, payment_id:'OP-' + opPaid.intent.id,
    payment_results:'1', auth_status:'0' })
  const stillPending = await start(await draft(),'ocean_card','processing')
  psp.oceanOrders.set(stillPending.intent_no, { ...stillPending.session!.fields, payment_id:'processing',payment_results:'-1',auth_status:'2' })
  psp.orders.get(pending.session!.order_id)!.purchase_units[0].payments.captures[0].create_time = new Date(Date.now()-120_000).toISOString()
  psp.rotate()
  await rt.transaction(async tx => {
    await tx.query("UPDATE d4u_custom_payment_intent SET created_at=now()-interval '31 minutes',expires_at=now()-interval '1 minute' WHERE id=$1",[pending.id])
    await tx.query("UPDATE d4u_custom_payment_intent SET updated_at=now()-interval '3 minutes' WHERE id=ANY($1::text[])",
      [[pending.id,ppSession.intent.id,opPaid.intent.id]])
    await tx.query("UPDATE d4u_custom_payment_intent SET expires_at=now()-interval '1 minute' WHERE id=ANY($1::text[])",
      [[idle.id,opEmpty.intent.id,stillPending.id]])
  })
  const before = psp.operations.length
  // Restrict the reader to this test merchant's six intents when rerunning against a populated test database.
  const ids = [pending.id,ppSession.intent.id,opPaid.intent.id,opEmpty.intent.id,idle.id,stillPending.id]
  await recoverCapturedIntents({ ...runtime, reader: { ...runtime.reader, query: (statement, params = []) =>
    rt.reader.query(`WITH d4u_custom_payment_intent AS (
      SELECT * FROM public.d4u_custom_payment_intent WHERE id=ANY($${params.length+1}::text[])
    ) ` + statement,[...params,ids]) } })
  const ops = psp.operations.slice(before)
  assert.equal(ops.filter(path => path.endsWith('/capture')).length,0)
  assert.equal(ops.filter(path => path === '/v2/checkout/orders').length,1)
  assert.equal(ops.filter(path => path === '/service/check/normal').length,3)
  assert.equal(ppIdle.status,'APPROVED')
  assert.equal((await getIntent(rt.reader,ppSession.intent.id)).provider_session_id,ppSession.session.id)
  assert.equal(psp.orders.size,3)
  for (const [id, order] of [[pending.id,pp], [opPaid.intent.id,opPaid.order]] as const) {
    assert.equal((await getIntent(rt.reader,id)).status,'settled')
    assert.equal((await getOrder(rt.reader,order.id)).paid_total_cents,100)
  }
  assert.equal((await getIntent(rt.reader,idle.id)).status,'pending_gateway')
  assert.equal((await getIntent(rt.reader,opEmpty.intent.id)).status,'created')
  assert.equal((await getIntent(rt.reader,stillPending.id)).status,'pending_gateway')
  // Even after close, a signed late sale with the original merchant order number is durable.
  await assert.rejects(confirmCustomWebhook(runtime,'ocean',opEmpty.intent.intent_no,
    psp.oceanNotice(opEmpty.session.checkout.fields,'OP-late-' + opEmpty.intent.id)), {code:'UNALLOCATED_NEEDS_REFUND'})
  assert.equal((await getIntent(rt.reader,opEmpty.intent.id)).status,'unallocated_needs_refund')
  assert.equal((await getOrder(rt.reader,opEmpty.order.id)).paid_total_cents,0)
}

export async function verifyConcurrentCapture(rt: CustomizationRuntime, draft: Draft) {
  let release!: () => void, entered!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const startPost = new Promise<void>(resolve => { entered = resolve })
  const psp = protocolFixture(async path => { if (path.endsWith('/capture')) { entered(); await hold } })
  const runtime = { ...rt, intentGateway:psp.gateway }
  const order = await draft()
  const actor = customer(order)
  const intent = await createPaymentIntent(runtime,{ id:order.id, actor, body:{ payment_provider:'paypal_ppcp', amount_cents:300, idempotency_key:'capture' } })
  const capture = () => capturePaymentIntent(runtime,{id:intent.id,actor,body:{}})
  const first = capture()
  try {
    await Promise.race([first.then(() => { throw new Error('Expected a PayPal capture') }),startPost])
    await assert.rejects(capture(), {httpStatus:409,code:'PAYMENT_PENDING'})
  } finally { release() }
  const paid = await first
  assert.equal(paid.order.paid_total_cents,300)
  assert.equal(psp.operations.filter(path => path.endsWith('/capture')).length,1)

  const extraId = 'CAP-EXTRA-' + intent.id
  const extra = psp.paypalNotice(intent.session!.order_id, extraId)
  for (let n=0; n<2; n++) {
    await assert.rejects(confirmCustomWebhook(runtime,'paypal',intent.intent_no,extra), {code:'UNALLOCATED_NEEDS_REFUND'})
  }
  const list = await listFinancialRecords('payment_intents')(rt, {actor:finance,body:{custom_order_id:order.id,status:'unallocated_needs_refund'}})
  assert.ok(Array.isArray(list.payment_intents))
  assert.equal(list.payment_intents.length,1)
  const exception = list.payment_intents[0]
  assert.equal(exception.source_intent_no,intent.intent_no)
  assert.equal(exception.provider_payment_id,extraId)
  assert.equal((await getIntent(rt.reader,intent.id)).status,'settled')
  const events = await rt.reader.query("SELECT id FROM d4u_custom_outbox_event WHERE delivery_channel='webhook' AND aggregate_id=$1 AND event_type='custom_payment_intent.unallocated_needs_refund'",[exception.id])
  assert.equal(events.rows.length,1)
  const refund = await refundUnallocatedIntent(runtime, {id:exception.id,actor:finance,body:{amount_cents:300,reason:'Additional debit',idempotency_key:'return'}})
  assert.equal(refund.status,'succeeded')
  assert.ok(psp.operations.includes('/v2/payments/captures/'+extraId+'/refund'))
  const captures = psp.orders.get(intent.session!.order_id)!.purchase_units[0].payments.captures
  captures.find(c => c.id === extraId).status = 'REFUNDED'
  await assert.rejects(confirmCustomWebhook(runtime,'paypal',intent.intent_no,extra), {code:'CAPTURE_REFUNDED'})
  assert.deepEqual(await capture(),paid)
  const ledger = await getOrder(rt.reader,order.id)
  assert.equal(ledger.paid_total_cents,300)
  assert.equal(ledger.refunded_total_cents,0)
  assert.equal((await rt.reader.query('SELECT id FROM d4u_custom_payment_tranche WHERE custom_order_id=$1',[order.id])).rows.length,1)
  return { orderId:order.id, refundId:refund.id }
}
