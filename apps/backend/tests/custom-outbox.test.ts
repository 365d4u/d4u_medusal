import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { fixture, admin, finance, clerk } from './customization-fixture'
import { dispatchPendingCustomOutboxEvents, retryOutboxEvent } from '../src/modules/customization/outbox'
import { addCustomArtifact, advanceCustomStage, cancelCustomOrder, reviseCustomQuote } from '../src/workflows/customization/orders'
import type { Row } from '../src/modules/customization/store'

test('Outbox commits every ledger event, de-duplicates business keys and rolls back with unsuccessful allocations', async t => {
  const { rt, pg, draft, pay, card, settle, failOn } = await fixture()
  t.after(()=>pg.close())
  const o = await draft(), b = await draft()
  const batch = await card([o,b].map(x=>({custom_order_id:x.id,amount_cents:500})))
  failOn(b.id)
  await assert.rejects(settle(batch.access_token,'rollback'))
  const events = () => pg.query<Row>("SELECT * FROM d4u_custom_outbox_event WHERE delivery_channel='webhook' ORDER BY created_at,event_type")
  assert.equal((await events()).rows.length,0)
  const first = await pay(o.id,40000,'deposit')
  await rt.transaction(tx => tx.eventSink.append(tx,first.events))
  await reviseCustomQuote(rt,{actor:clerk,id:o.id,body:{ new_product_total_cents:160000,revision_reason:'Changed stone',customer_acknowledged:true }})
  await addCustomArtifact(rt,{actor:clerk,id:o.id,body:{stage:1,kind:'concept_sketch',url:'https://example.org/art',
    review:{decision:'approved',evidence_note:'Confirmed'}}})
  await advanceCustomStage(rt,{actor:admin,id:o.id,body:{target_stage:2,override_reason:'Approved'}})
  await pay(o.id,123500,'full')
  await pay(o.id,123500,'full')
  await cancelCustomOrder(rt,{actor:finance,id:o.id,body:{reason:'Customer request'}})
  const types = (await events()).rows.map(e=>e.event_type)
  assert.deepEqual(new Set(types),new Set(['custom_order.promoted','custom_order.payment_recorded','custom_order.stage_unlocked',
    'custom_order.quote_revised','custom_order.fully_paid','custom_order.cancelled','custom_order.artifact_reviewed']))
  assert.equal(types.filter(x=>x==='custom_order.fully_paid').length,1)
  assert.equal(types.filter(x=>x==='custom_order.payment_recorded').length,2)
})

test('Independent dispatcher signs event bytes, retains unconfigured rows, backs off, dead-letters and allows admin replay', async t => {
  const { rt, pg, draft, pay } = await fixture()
  t.after(()=>pg.close())
  const o = await draft()
  await pay(o.id,50,'one')
  assert.equal(await dispatchPendingCustomOutboxEvents(rt,{url:''}),0)
  const list = async () => (await pg.query<Row>("SELECT * FROM d4u_custom_outbox_event WHERE delivery_channel='webhook' ORDER BY created_at,id")).rows
  const [first,second] = await list()
  assert.equal(first.status,'pending')
  assert.equal(first.attempts,0)
  await pg.query('UPDATE d4u_custom_outbox_event SET max_attempts=2 WHERE id=$1',[first.id])
  const attempts: string[] = []
  let succeed = false
  const transport: typeof fetch = async (_url,init) => {
    const h = new Headers(init!.headers)
    const key = h.get('X-Event-Key')!, body = String(init!.body)
    assert.equal(h.get('X-Event-Signature'),'sha256='+createHmac('sha256','secret').update(h.get('X-Event-Timestamp')+'.'+key+'.'+body).digest('hex'))
    assert.equal(JSON.parse(body).idempotency_key,key)
    assert.ok(init!.signal)
    attempts.push(key)
    if (!succeed && key===first.event_key) throw new Error('private-destination-token')
    return new Response(null,{status:204})
  }
  const dispatch = () => dispatchPendingCustomOutboxEvents(rt,{url:'https://fixture.invalid',secret:'secret',transport})
  await Promise.all([dispatch(),dispatch()])
  assert.deepEqual(attempts.sort(),[first.event_key,second.event_key].sort())
  let [failed,delivered] = await list()
  assert.equal(delivered.status,'delivered')
  assert.equal(failed.status,'pending')
  assert.equal(failed.attempts,1)
  assert.ok(new Date(failed.next_retry_at).getTime() > Date.now())
  assert.equal(failed.last_error,'DELIVERY_UNCONFIRMED')
  assert.equal(await dispatch(),0)
  await pg.query('UPDATE d4u_custom_outbox_event SET next_retry_at=now() WHERE id=$1',[first.id])
  assert.equal(await dispatch(),1)
  assert.equal((await list())[0].status,'dead_letter')
  await assert.rejects(retryOutboxEvent(rt,{actor:finance,id:first.id}),{httpStatus:403})
  await retryOutboxEvent(rt,{actor:admin,id:first.id})
  succeed = true
  assert.equal(await dispatch(),1)
  assert.ok((await list()).every(e=>e.status==='delivered'))
  assert.equal(await dispatch(),0)
})

test('A crashed dispatcher releases its lease, fences the exhausted event and replays the remaining event once', async t => {
  const { rt, pg, draft, pay } = await fixture()
  t.after(() => pg.close())
  const order = await draft()
  await pay(order.id, 50, 'deposit')
  const events = async () => (await pg.query<Row>("SELECT * FROM d4u_custom_outbox_event WHERE delivery_channel='webhook' ORDER BY id")).rows
  const [exhausted, retryable] = await events()
  await pg.query(`UPDATE d4u_custom_outbox_event SET status='processing', locked_at=now()-interval '3 minutes',
    lock_token='terminated-worker', max_attempts=2, attempts=CASE WHEN id=$1 THEN 2 ELSE 1 END WHERE delivery_channel='webhook'`, [exhausted.id])
  const sent: string[] = []
  const dispatch = () => dispatchPendingCustomOutboxEvents(rt, { url:'https://fixture.invalid', secret:'fixture',
    transport: async (_url, init) => { sent.push(new Headers(init!.headers).get('X-Event-Key')!); return new Response(null, { status:204 }) } })
  assert.equal(await dispatch(), 1)
  assert.equal(await dispatch(), 0)
  assert.deepEqual(sent, [retryable.event_key])
  const [dead, delivered] = await events()
  assert.equal(dead.status, 'dead_letter')
  assert.equal(dead.last_error, 'DELIVERY_UNCONFIRMED')
  assert.equal(delivered.status, 'delivered')
  assert.equal(delivered.attempts, 2)
})

test('Outbox validates HTTPS before leasing and redacts card URLs in new and previously queued payloads; the internal reason survives', async t => {
  const {rt,pg,draft} = await fixture()
  t.after(()=>pg.close())
  const order = await draft()
  const reason = ['https://store.example.test/pay/fixture-card-token', '/store/payment-cards/fixture-card-token/payment-intents',
    '/custom-payment-cards/fixture-card-token', '/store/custom-orders/payment-cards/fixture-card-token/pay',
    '/custom-payment/callback?ref=fixture-card-token&intent_id=fixture-card-token', '/custom-payment/return?r%65f=fixture-card-token'].join(' ')
  const redacted = reason.replaceAll('fixture-card-token', '[REDACTED]')
  await cancelCustomOrder(rt,{actor:clerk,id:order.id,body:{reason}})
  const internal = (await pg.query<Row>('SELECT cancellation_summary_json FROM d4u_custom_order WHERE id=$1',[order.id])).rows[0]
  assert.equal(internal.cancellation_summary_json.reason,reason)
  for (const url of ['http://localhost/webhook','invalid'])
    await assert.rejects(dispatchPendingCustomOutboxEvents(rt,{url,secret:'test'}),/HTTPS/)
  const event = (await pg.query<Row>("SELECT * FROM d4u_custom_outbox_event WHERE delivery_channel='webhook' AND aggregate_id=$1",[order.id])).rows[0]
  assert.equal(event.attempts,0)
  assert.equal(event.payload_json.payload.cancellation_reason, redacted)
  await pg.query("UPDATE d4u_custom_outbox_event SET payload_json=jsonb_set(payload_json,'{payload,cancellation_reason}',to_jsonb($1::text)) WHERE id=$2",[reason,event.id])
  let body = ''
  assert.equal(await dispatchPendingCustomOutboxEvents(rt,{url:'http://test.invalid',secret:'test',transport: async (_url,init) => {
    body = String(init!.body)
    return new Response(null,{status:204})
  }}),1)
  assert.equal(JSON.parse(body).payload.cancellation_reason, redacted)
})
