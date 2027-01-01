import { createShippingFeeBill } from '../src/workflows/customization/shipping-bills'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import type { ChannelModel, Options, SocketOptions } from 'amqplib'
import { customAmqpSender } from '../src/adapters/custom-outbox-amqp'
import { dispatchPendingCustomOutboxEvents, retryOutboxEvent } from '../src/modules/customization/outbox'
import { nativeReadFixture, linkPromotions } from './order-center-fixture'
import { fixture, admin } from './customization-fixture'
import type { Row } from '../src/modules/customization/store'

async function receiptOwners(pg:Awaited<ReturnType<typeof fixture>>['pg']) {
  await nativeReadFixture(pg)
  await linkPromotions(pg)
  await pg.exec(`CREATE TEMP TABLE customer(id text,email text,deleted_at timestamptz);
    INSERT INTO customer(id,email) SELECT DISTINCT customer_id,customer_email FROM d4u_custom_order;
    UPDATE "order" o SET email=c.customer_email FROM d4u_custom_order c WHERE c.medusa_order_id=o.id`)
}

const env = {
  CUSTOM_ORDER_AMQP_QUEUE: 'custom_order_events', CUSTOM_ORDER_AMQP_URL: 'amqps://mq.example.test/vhost',
  CUSTOM_ORDER_EMAIL_ENABLED: '1', CUSTOM_STOREFRONT_URL: 'https://store.example.test', PAID_SMTP_HOST: 'mail.example.test',
  PAID_SMTP_USER: 'test-user', PAID_SMTP_PASSWORD: 'test-password', PAID_SMTP_FROM: 'orders@example.test',
}
function broker(confirm: () => Promise<void>, unroutable = false) {
  const published: { queue: string; event: Row; options: Options.Publish }[] = []
  let closed = 0
  const open = async (url: string, options: SocketOptions) => {
    assert.equal(url, env.CUSTOM_ORDER_AMQP_URL)
    assert.equal(options.rejectUnauthorized, true)
    const channel = Object.assign(new EventEmitter(), {
      async assertQueue(queue: string, opts: Options.AssertQueue) { assert.equal(queue, env.CUSTOM_ORDER_AMQP_QUEUE); assert.equal(opts.durable, true) },
      sendToQueue(queue: string, content: Buffer, options: Options.Publish) {
        published.push({ queue, event: JSON.parse(content.toString()), options })
        if (unroutable) channel.emit('return')
        // Backpressure is separate from the broker's publisher confirmation.
        return false
      },
      waitForConfirms: confirm,
    })
    return Object.assign(new EventEmitter(), { async createConfirmChannel() { return channel }, async close() { closed++ } }) as unknown as ChannelModel
  }
  return { open, published, closed: () => closed }
}

test('standalone and bundled receipts include shipping without a fictitious order or extra progress link',async t=>{
  const {rt,pg,card,settle,draft}=await fixture()
  t.after(()=>pg.close())
  const order=await draft()
  for (const mixed of [false,true]) {
    const {bill}=await createShippingFeeBill(rt,{actor:admin,body:{source_order_type:'custom_order',
      source_order_id:order.id,source_order_no:order.order_no,customer_email:order.customer_email,amount_cents:500,
      requested_shipping_method:'Express',note:'internal-only'}})
    const issued=await card([{shipping_fee_bill_id:bill.id},...(mixed?[{custom_order_id:order.id,amount_cents:10000}]:[])])
    await settle(issued.access_token,'shipping-'+mixed)
  }
  await receiptOwners(pg)
  const messages:Row[]=[]
  const createTransport=()=>({async sendMail(message:Row){messages.push(message);return {accepted:[message.to.address]}},close(){}})
  await dispatchPendingCustomOutboxEvents(rt,{env:{...env,CUSTOM_ORDER_AMQP_URL:''},createTransport})
  assert.equal(messages.length,2)
  const standalone=messages.find(m=>m.subject.includes('shipping'))!
  const mixed=messages.find(m=>m!==standalone)!
  assert.match(standalone.text,/Shipping fee SHP-/)
  assert.doesNotMatch(standalone.text,/Stage|Progress|internal-only|CO_/)
  assert.doesNotMatch(standalone.html,/CO_/)
  assert.match(mixed.text,/Express/)
  assert.match(mixed.text,/105\.00/)
  assert.match(mixed.text,/View Order Progress/)
  assert.doesNotMatch(mixed.text,/custom-orders\/shp_|internal-only|CO_/)
  assert.doesNotMatch(mixed.html,/CO_/)
})

test('a shipping refund before dispatch suppresses the original standalone or mixed receipt',async t=>{
  const {rt,pg,card,settle,draft}=await fixture()
  t.after(()=>pg.close())
  const order=await draft()
  const expected:Row[]=[]
  for (const [kind,refund] of [['standalone',1],['mixed',250],['full',500]] as const) {
    const {bill}=await createShippingFeeBill(rt,{actor:admin,body:{source_order_type:'custom_order',
      source_order_id:order.id,source_order_no:order.order_no,customer_email:order.customer_email,amount_cents:500,
      requested_shipping_method:'Express'}})
    const issued=await card([{shipping_fee_bill_id:bill.id},...(kind==='mixed'?[{custom_order_id:order.id,amount_cents:500}]:[])])
    await settle(issued.access_token,'refund-'+kind)
    await pg.query('UPDATE d4u_shipping_fee_bill SET refunded_total_cents=$2,status=$3 WHERE id=$1',
      [bill.id,refund,refund===500?'refunded':'paid'])
    expected.push({aggregate_id:issued.id,status:'suppressed',last_error:refund===500?'SUPPRESS_FULL_REFUND':'SUPPRESS_LEDGER_REVIEW'})
  }
  await receiptOwners(pg)
  const sent:Row[]=[]
  await dispatchPendingCustomOutboxEvents(rt,{env:{...env,CUSTOM_ORDER_AMQP_URL:''},createTransport:()=>({
    async sendMail(message:Row){sent.push(message);return {accepted:[message.to.address]}},close(){},
  })})
  const {rows}=await pg.query<Row>(`SELECT aggregate_id,status,last_error FROM d4u_custom_outbox_event
    WHERE delivery_channel='customer_email'`)
  assert.deepEqual(sent,[])
  assert.equal(rows.length,expected.length)
  for (const entry of expected) assert.deepEqual(rows.find(row=>row.aggregate_id===entry.aggregate_id),entry)
})

test('Queue configuration rejects legacy routing before connecting or claiming a delivery', () => {
  for (const queue of [' order_paid ', 'Order_Paid_Test', 'ORDER_PAID.live', 'order_paid:beta', 'order_paid-old', ' LEGACY_Q ', 'ｏｒｄｅｒ＿ｐａｉｄ']) {
    assert.throws(() => customAmqpSender({ CUSTOM_ORDER_AMQP_QUEUE: queue, PAID_QUEUE_NAME: 'legacy_q' }), /FORBIDDEN_LEGACY_QUEUE/)
  }
  assert.equal(customAmqpSender({ CUSTOM_ORDER_AMQP_QUEUE: '  ' }), null)
  assert.equal(customAmqpSender({ CUSTOM_ORDER_AMQP_QUEUE: 'custom_events' }), null)
  assert.throws(() => customAmqpSender({ ...env, CUSTOM_ORDER_AMQP_URL: 'http://mq.test' }), /AMQPS/)
})

test('custom receipts use the mail retry budget and suppress ambiguous deliveries',async t=>{
  const { pg,rt,draft,pay }=await fixture()
  t.after(()=>pg.close())
  const order=await draft({})
  await pay(order.id,12345,'receipt')
  await receiptOwners(pg)
  let calls=0
  const settings={env:{...env,CUSTOM_ORDER_AMQP_URL:''},createTransport:()=>({
    use(){},close(){},async sendMail(){calls++;throw {code:'ESOCKET',command:'CONN'}},
  })}
  for (const seconds of [15,60,300,900,null]) {
    await pg.exec("UPDATE d4u_custom_outbox_event SET next_retry_at=now() WHERE delivery_channel='customer_email'")
    await dispatchPendingCustomOutboxEvents(rt,settings)
    const [m]=(await pg.query<Row>("SELECT * FROM d4u_custom_outbox_event WHERE delivery_channel='customer_email'")).rows
    assert.equal(m.status,seconds ? 'pending' : 'dead_letter')
    if (seconds) assert.equal(+m.next_retry_at - +m.updated_at,seconds*1000)
  }
  assert.equal(calls,5)
  await pg.exec("UPDATE d4u_custom_outbox_event SET status='pending',attempts=0 WHERE delivery_channel='customer_email'")
  await dispatchPendingCustomOutboxEvents(rt,{...settings,createTransport:()=>({
    close(){},async sendMail(){throw {code:'ESOCKET',command:'CONN'}},
  })})
  const [m]=(await pg.query<Row>("SELECT * FROM d4u_custom_outbox_event WHERE delivery_channel='customer_email'")).rows
  assert.equal(m.status,'suppressed')
  assert.equal(m.last_error,'SMTP_UNCONFIRMED')
})

test('Committed payment snapshots send escaped customer mail once and isolate failed MQ, failed webhook and admin replay', async t => {
  const { pg, rt, draft, pay } = await fixture()
  t.after(() => pg.close())
  const order = await draft({ title: '<Ring & "gold">', note: 'internal-workshop' })
  await pay(order.id, 12345, 'receipt', { paid_at: '2026-10-01T01:00:00Z' })
  await pay(order.id, 12345, 'receipt', { paid_at: '2026-10-01T01:00:00Z' })
  const rows = async (channel: string) => (await pg.query<Row>(`SELECT * FROM d4u_custom_outbox_event
    WHERE delivery_channel=$1 ORDER BY event_type,id`, [channel])).rows
  await receiptOwners(pg)
  const messages: Row[] = []
  let smtpClosed = 0
  const createTransport = (opts: Row) => {
    assert.equal(opts.requireTLS, true)
    return { async sendMail(message: Row) { messages.push(message); return { accepted: [message.to.address] } },
      close() { smtpClosed++ } }
  }
  assert.equal(await dispatchPendingCustomOutboxEvents(rt, { env: {} }), 0)
  assert.equal((await rows('customer_email'))[0].attempts, 0)
  let mqFailure = true
  const mq = broker(async () => { if (mqFailure) throw new Error('test-password') })
  await pg.query("UPDATE d4u_custom_outbox_event SET max_attempts=1 WHERE delivery_channel='amqp'")
  const settings = { env, url: 'https://crm.example.test/hook', secret: 'secret', connect: mq.open, createTransport,
    transport: async () => new Response(null, { status: 503 }) }
  await assert.rejects(dispatchPendingCustomOutboxEvents(rt, { ...settings, env: { ...env, CUSTOM_ORDER_AMQP_QUEUE: 'order_paid_test' } }),
    /FORBIDDEN_LEGACY_QUEUE/)
  assert.ok((await rows('amqp')).every(row => row.attempts === 0))
  assert.ok((await rows('webhook')).every(row => row.last_error === 'HTTP_503' && row.attempts === 1))
  assert.deepEqual((await rows('customer_email')).map(row => row.status), ['delivered'])
  assert.equal(messages.length, 1)
  assert.equal(smtpClosed, 1)
  const snapshot = (await rows('customer_email'))[0].payload_json
  assert.equal(snapshot.paid_at, '2026-10-01T01:00:00.000Z')
  const mail = messages[0]
  for (const body of [mail.text, mail.html]) {
    assert.ok(body.includes('Oct 1, 2026 · 01:00 UTC'))
    assert.ok(body.includes('Paid $123.45 / $1535.00'))
  }
  assert.deepEqual(mail.to, { address: order.customer_email })
  assert.deepEqual(mail.from, { name: '365D4U', address: env.PAID_SMTP_FROM })
  assert.equal(mail.replyTo, env.PAID_SMTP_FROM)
  for (const part of ['365D4U', '&lt;Ring &amp; &quot;gold&quot;&gt;', '$123.45 USD', '$1535.00',
    'Stage 1', env.CUSTOM_STOREFRONT_URL + '/account/custom-orders/' + order.id]) assert.ok(mail.html.includes(part), part)
  assert.doesNotMatch(mail.html, /<Ring/)
  assert.equal(mail.html.includes(order.order_no), false)
  assert.equal(mail.text.includes(order.order_no), false)
  assert.doesNotMatch(JSON.stringify(mail), /internal-workshop|Cash register|test-password/)
  await dispatchPendingCustomOutboxEvents(rt, settings)
  const failed = await rows('amqp')
  assert.ok(failed.length > 1 && failed.every(row => row.status === 'dead_letter' && row.last_error === 'DELIVERY_UNCONFIRMED'))
  assert.equal(mq.closed(), failed.length)
  assert.equal(mq.published.length, failed.length)
  for (const { queue, event, options } of mq.published) {
    assert.equal(queue, 'custom_order_events')
    assert.deepEqual(options, { persistent: true, mandatory: true, contentType: 'application/json', messageId: event.event_id, type: event.event_type })
    assert.doesNotMatch(JSON.stringify(event), /staff_|customer_email|internal-workshop|override_reason|Cash register|test-password/)
  }
  assert.ok(mq.published.some(({ event }) => event.event_type === 'custom_order.stage_advanced'))
  assert.equal(messages.length, 1)
  mqFailure = false
  await retryOutboxEvent(rt, { id: failed[0].id, actor: admin })
  assert.equal(await dispatchPendingCustomOutboxEvents(rt, settings), 1)
  assert.equal(mq.published.at(-1)!.event.event_id, failed[0].payload_json.event_id)
  assert.equal((await rows('amqp')).filter(row => row.status === 'delivered').length, 1)
  assert.equal(messages.length, 1)
})

test('Card rollback creates no deliveries; a settled card produces one email with selected items and retries a rejected recipient independently', async t => {
  const { pg, rt, draft, card, settle, failOn } = await fixture()
  t.after(() => pg.close())
  const a = await draft({ title: 'Ring A' }), b = await draft({ title: 'Ring B' }), c = await draft()
  const batch = await card([a,b,c].map(order => ({ custom_order_id: order.id, amount_cents: 501 })))
  const selected = { selected_order_ids: [a.id, b.id] }
  failOn(b.id)
  await assert.rejects(settle(batch.access_token, 'batch', selected))
  assert.equal((await pg.query('SELECT id FROM d4u_custom_outbox_event')).rows.length, 0)
  failOn('')
  await settle(batch.access_token, 'batch', selected)
  await settle(batch.access_token, 'batch', selected)
  await receiptOwners(pg)
  const emails = (await pg.query<Row>("SELECT * FROM d4u_custom_outbox_event WHERE delivery_channel='customer_email'")).rows
  assert.equal(emails.length, 1)
  assert.equal(emails[0].aggregate_id, batch.id)
  assert.deepEqual(emails[0].payload_json.items.map(item => item.label).sort(), ['Ring A','Ring B'])
  assert.ok(!JSON.stringify(emails[0]).includes(batch.access_token))
  const originalPaidAt = emails[0].payload_json.paid_at
  assert.equal(originalPaidAt, (await pg.query<Row>('SELECT paid_at FROM d4u_custom_payment_card WHERE id=$1', [batch.id])).rows[0].paid_at.toISOString())
  // Replaying an email written before paid_at was added still uses the original payment's instant.
  await pg.query("UPDATE d4u_custom_outbox_event SET payload_json=payload_json-'paid_at' WHERE id=$1", [emails[0].id])
  const getEmail = async () => (await pg.query<Row>('SELECT * FROM d4u_custom_outbox_event WHERE id=$1', [emails[0].id])).rows[0]
  await pg.query('UPDATE d4u_custom_outbox_event SET max_attempts=1 WHERE id=$1', [emails[0].id])
  const failure = { createTransport: () => ({ async sendMail(mail:Row) { return { accepted: [], rejected: [mail.to.address] } }, close() {} }) }
  const disabled = { ...env, CUSTOM_ORDER_AMQP_QUEUE: '', CUSTOM_ORDER_EMAIL_ENABLED: 'false' }
  assert.equal(await dispatchPendingCustomOutboxEvents(rt, { env: disabled, ...failure }), 0)
  assert.equal(await dispatchPendingCustomOutboxEvents(rt, { env: { ...env, PAID_SMTP_USER: '', CUSTOM_ORDER_AMQP_QUEUE: '' }, ...failure }), 0)
  assert.equal((await getEmail()).attempts, 0)
  let confirm!: () => void
  let publishing!: () => void
  const issued = new Promise<void>(resolve => { publishing = resolve })
  const ack = new Promise<void>(resolve => { confirm = resolve })
  const mq = broker(async () => { publishing(); await ack })
  const drained = dispatchPendingCustomOutboxEvents(rt, { env, connect: mq.open, ...failure })
  await issued
  try {
    const statuses = await pg.query<Row>("SELECT status FROM d4u_custom_outbox_event WHERE delivery_channel='amqp'")
    assert.ok(statuses.rows.every(row => row.status === 'processing'))
  } finally { confirm() }
  await drained
  assert.equal((await getEmail()).status, 'dead_letter')
  assert.equal((await getEmail()).last_error, 'SMTP_RECIPIENT_REJECTED')
  assert.ok((await pg.query<Row>("SELECT status FROM d4u_custom_outbox_event WHERE delivery_channel='amqp'")).rows.every(row => row.status === 'delivered'))
  await retryOutboxEvent(rt, { id: emails[0].id, actor: admin })
  let html = ''
  const settled = mq.published.length
  await dispatchPendingCustomOutboxEvents(rt, { env, connect: mq.open, createTransport: () => ({
    async sendMail(mail: Row) { html = mail.html; return { accepted: [a.customer_email] } }, close() {} }) })
  assert.equal(mq.published.length, settled)
  assert.equal((await getEmail()).status, 'delivered')
  const paidDay = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(originalPaidAt))
  for (const part of ['Ring A', 'Ring B', '$10.02 USD', `${paidDay} · ${originalPaidAt.slice(11, 16)} UTC`])
    assert.ok(html.includes(part), part)
  for (const privateValue of [batch.access_token, a.order_no, b.order_no, c.order_no, 'ocean_over_limit', '/payment-cards/'])
    assert.ok(!html.includes(privateValue), privateValue)
})

test('A returned mandatory message stays failed after a broker ack; a missing usable email does not block ledger events', async t => {
  const { pg, rt, draft, pay } = await fixture()
  t.after(() => pg.close())
  const order = await draft({ customer_email: 'invalid,mail@example.test' })
  await pay(order.id, 42, 'deposit')
  assert.equal((await pg.query("SELECT id FROM d4u_custom_outbox_event WHERE delivery_channel='customer_email'")).rows.length, 0)
  const mq = broker(async () => {}, true)
  await dispatchPendingCustomOutboxEvents(rt, { env, connect: mq.open })
  const { rows } = await pg.query<Row>("SELECT * FROM d4u_custom_outbox_event WHERE delivery_channel='amqp'")
  assert.ok(rows.length > 0 && rows.every(row => row.status === 'pending' && row.last_error === 'AMQP_UNROUTABLE'))
  assert.equal(mq.closed(), rows.length)
})

test('combined payer never replaces the owner, and a single changed unit suppresses the entire receipt',async t=>{
  const {pg,rt,draft,card,settle}=await fixture()
  t.after(()=>pg.close())
  const orders=await Promise.all([draft(),draft()])
  const batch=await card(orders.map(o=>({custom_order_id:o.id,amount_cents:500})))
  const body={email:'card-holder@example.test'}
  await settle(batch.access_token,'payer',body)
  await settle(batch.access_token,'payer',body)
  await receiptOwners(pg)
  const settings={...env,CUSTOM_ORDER_AMQP_QUEUE:''}
  const sent:string[]=[]
  const dispatch=()=>dispatchPendingCustomOutboxEvents(rt,{env:settings,createTransport:()=>({
    async sendMail(m:Row){sent.push(m.to.address);return {accepted:[m.to.address]}},close(){},
  })})
  const mail=async()=>(await pg.query<Row>("SELECT * FROM d4u_custom_outbox_event WHERE delivery_channel='customer_email'")).rows
  const [receipt]=await mail()
  assert.equal((await mail()).length,1)
  assert.equal(receipt.payload_json.items.length,2)
  await dispatch()
  await dispatch()
  assert.deepEqual(sent,[orders[0].customer_email])
  for (const change of ['RECIPIENT_CHANGED','ORDER_CANCELLED','FULL_REFUND','SMTP_UNCONFIRMED']) {
    await pg.query("UPDATE d4u_custom_outbox_event SET status='pending',next_retry_at=now() WHERE id=$1",[receipt.id])
    await pg.query('UPDATE customer SET email=$1',[change==='RECIPIENT_CHANGED'?'new@example.test':orders[0].customer_email])
    await pg.query(`UPDATE "order" SET status=$1 WHERE metadata->>'custom_order_id'=$2`,
      [change==='ORDER_CANCELLED'?'canceled':'pending',orders[1].id])
    if (change==='FULL_REFUND') {
      await pg.query(`INSERT INTO d4u_custom_refund(id,refund_no,custom_order_id,tranche_id,idempotency_key,amount_cents,currency_code,
        provider,provider_family,provider_refund_id,status,reason,actor_staff_id,completed_at,metadata_json,raw_amount_cents)
        SELECT 'refund','ref',custom_order_id,id,'refund',amount_cents,currency_code,provider,'paypal','ref','succeeded',
          'return','staff',now(),'{}','{}' FROM d4u_custom_payment_tranche WHERE custom_order_id=$1`,[orders[1].id])
      await pg.query('UPDATE d4u_custom_order SET refunded_total_cents=500 WHERE id=$1',[orders[1].id])
    }
    if (change==='SMTP_UNCONFIRMED') await pg.query(`UPDATE d4u_custom_outbox_event
      SET status='processing',locked_at=now()-interval '5 minutes' WHERE id=$1`,[receipt.id])
    await dispatch()
    const [result]=await mail()
    assert.equal(result.status,'suppressed')
    assert.equal(result.last_error,change==='SMTP_UNCONFIRMED'?change:'SUPPRESS_'+change)
    await assert.rejects(retryOutboxEvent(rt,{actor:admin,id:receipt.id}))
    assert.equal(sent.length,1)
  }
})

test('100 malformed custom receipts go to dead letter before the valid owner receipt in six ticks',async t=>{
  const {pg,rt,draft,pay}=await fixture()
  t.after(()=>pg.close())
  const owner=await draft()
  await pay(owner.id,500,'receipt')
  await receiptOwners(pg)
  await pg.exec(`INSERT INTO d4u_custom_outbox_event
    (id,event_key,aggregate_type,aggregate_id,event_type,payload_json,next_retry_at,delivery_channel,created_at)
    SELECT 'bad_'||n,'bad_'||n,'custom_order','missing','custom_order.payment_recorded','{}',
      now(),'customer_email',now()-interval '1 day' FROM generate_series(1,100) n`)
  const sent:string[]=[]
  for (let i=0;i<6;i++) await dispatchPendingCustomOutboxEvents(rt,{env:{...env,CUSTOM_ORDER_AMQP_QUEUE:''},
    createTransport:()=>({async sendMail(m:Row){sent.push(m.to.address);return {accepted:[m.to.address]}},close(){}})})
  assert.equal((await pg.query("SELECT id FROM d4u_custom_outbox_event WHERE status='dead_letter' AND last_error='INVALID_OUTBOX_PAYLOAD'")).rows.length,100)
  assert.deepEqual(sent,[owner.customer_email])
})
