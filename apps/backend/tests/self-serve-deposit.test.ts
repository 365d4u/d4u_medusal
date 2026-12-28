import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { trackingChannelSchema } from '../src/modules/tracking/schema-v2'
import { trackingSchema } from '../src/modules/tracking/schema-v1'
import { mergeAttribution } from '../src/modules/tracking/service'
import { Ga4MpTrackingAdapter, ga4MpConfig } from '../src/lib/tracking/ga4-mp'
import { TrackingDispatcher } from '../src/lib/tracking/dispatcher'
import { issueSelfServeDeposit, startSelfServeDeposit } from '../src/workflows/customization/self-serve-deposit'
import { protocolFixture } from './custom-gateway-fixture'
import { createPaymentIntent, capturePaymentIntent } from '../src/workflows/customization/intents'
import { cardDetail } from '../src/lib/customization-http'
import { clerk, fixture } from './customization-fixture'
import { createHmac } from 'node:crypto'
import { feishuSender } from '../src/adapters/custom-outbox-feishu'
import { dispatchPendingCustomOutboxEvents } from '../src/modules/customization/outbox'
import { readOrderCenter } from '../src/modules/customization/order-center'
import { recordOrderEvents } from '../src/modules/customization/order-events'
import { checkoutCard, listOrders, orderDetail, requirePaidReceipt } from '../src/modules/customization/queries'
import { getCard, type Row } from '../src/modules/customization/store'
import { parseBillQuery } from '../src/lib/payment-bills-query'
import { billProjection } from '../src/lib/payment-bills-sql'
import { billItem } from '../src/lib/payment-bills-view'
import { parseOrderQuery } from '../src/shared/contracts'
import { nativeReadFixture, linkPromotions } from './order-center-fixture'

async function depositFixture(t: TestContext) {
  const setup = await fixture()
  const { pg, rt } = setup
  t.after(() => pg.close())
  await pg.exec(`CREATE TEMP TABLE product_variant(product_id text,sku text,variant_rank int,id text,deleted_at timestamptz);
    INSERT INTO product_variant VALUES ('one','ONE-2',2,'v2',null),('one','ONE-1',1,'v1',null);
    CREATE TEMP VIEW customer AS SELECT id,email,'Jane' AS first_name,'Doe' AS last_name,'123' AS phone,null::timestamptz AS deleted_at FROM (VALUES
      ('a','a@example.test'),('b','b@example.test'),('cus_guest@example.test','guest@example.test'),('bad','no-mail'),('empty',null)) c(id,email);
    CREATE TEMP VIEW product AS SELECT id,id AS title,id AS handle,null AS thumbnail,'published' AS status,
      CASE WHEN id='deleted' THEN now() END AS deleted_at FROM (VALUES ('one'),('two'),('three'),('deleted')) p(id);
    INSERT INTO d4u_custom_product_spec (id,product_id,deposit_cents,estimated_total_min_cents,estimated_total_max_cents,self_serve_deposit_enabled)
      VALUES ('1','one',3000,null,5000,true),('2','two',3200,1000,9000,true),('3','three',1500,null,null,true)`)
  const submit = (key: string, fields = {}, salesChannelIds?: string[]) => startSelfServeDeposit(rt, {
    actor: { type: 'customer', id: 'a' }, body: { product_id: 'one', idempotency_key: key, ...fields }, salesChannelIds,
  })
  return { ...setup, submit }
}

test('a guest can create a sixth unpaid draft and replay it with the same session and key', async t => {
  const { rt, pg } = await depositFixture(t)
  const owner = { email: 'guest@example.test', session: 'browser' }
  const issue = (key: string) => issueSelfServeDeposit(rt, { product_id: 'one', idempotency_key: key }, owner, undefined)
  for (let i = 0; i < 5; i++) await issue('attempt-' + i)
  const sixth = await issue('sixth')
  assert.equal(sixth.reused, false)
  assert.deepEqual(await issue('sixth'), { ...sixth, reused: true })
  const drafts = await pg.query("SELECT id FROM d4u_custom_order WHERE customer_email=$1 AND status='draft'", [owner.email])
  assert.equal(drafts.rows.length, 6)
})

test('only the unpaid guest card token can correct its isolated draft and frozen payment contact', async t => {
  const { rt, pg } = await depositFixture(t)
  rt.intentGateway = protocolFixture().gateway
  const owner = { email: 'guest@example.test', session: 'browser' }
  const issue = (key: string) => issueSelfServeDeposit(rt, { product_id: 'one', idempotency_key: key }, owner, undefined)
  const first = await issue('first'), second = await issue('second')
  const actor = { type:'card' as const, id:'token-holder' }
  const pay = (id:string,email:string,key:string) => createPaymentIntent(rt,{ actor,id,body:{
    payment_provider:'paypal_ppcp',idempotency_key:key,contact_version:1,email,
    shipping_address:{first_name:'Ada',last_name:"O'Neil",address_1:'Street',city:'Dubai',country_code:'AE',phone:'+971501234567'},
  }})
  await assert.rejects(pay(first.card_id,'b@example.test','wrong-token'))
  const i = await pay(first.card_token,'b@example.test','correct')
  assert.equal((await pay(first.card_token,'b@example.test','correct')).id,i.id)
  const {rows:[row]} = await pg.query<Row>(`SELECT o.customer_email, o.customer_id, i.customer_id AS payer,
    i.customer_email AS email FROM d4u_custom_order o JOIN d4u_custom_payment_intent i ON i.id=$1 WHERE o.id=$2`,[i.id,first.draft_id])
  assert.equal(row.customer_email,'b@example.test')
  assert.equal(row.email,row.customer_email)
  assert.equal(row.customer_id,first.card_id)
  assert.equal(row.payer,first.card_id)
  assert.equal((await getCard(pg,second.card_id)).customer_email,owner.email)
  await capturePaymentIntent(rt,{actor,id:i.id,cardToken:first.card_token,body:{}})
  await assert.rejects(pay(first.card_token,'other@example.test','after-capture'))
  assert.equal((await getCard(pg,first.card_id)).customer_email,'b@example.test')
  const stale = await issue('stale')
  await pg.query('UPDATE d4u_custom_payment_intent SET payment_card_id=$1 WHERE id=$2',[stale.card_id,i.id])
  await assert.rejects(pay(stale.card_token,'other@example.test','already-settled'))
  assert.equal((await getCard(pg,stale.card_id)).customer_email,owner.email)
})

test('deposit checkout exposes only the product preview and still works without one', async t => {
  const { rt, pg, submit } = await depositFixture(t)
  const { card_token, draft_id } = await submit('preview', { notes: 'private brief' })
  const read = async () => await cardDetail(rt, {
    actor: { type: 'card', id: 'token-holder' }, id: card_token, body: {},
  }) as Row
  await pg.exec('CREATE TEMP TABLE image(product_id text, id text, url text, rank int, deleted_at timestamptz)')
  const original = await read()
  assert.equal(original.items[0].thumbnail, undefined)
  assert.equal(original.receipt, null)
  assert.equal(original.masked_customer_email, 'a***@example.test')
  assert.doesNotMatch(JSON.stringify(original), /a@example\.test|receipt_email/)
  await pg.exec("INSERT INTO image VALUES ('one','i','https://example.test/catalog.jpg',0,null)")
  assert.equal((await read()).items[0].thumbnail, 'https://example.test/catalog.jpg')
  await pg.query(`UPDATE d4u_custom_order SET spec_json=spec_json || $2::jsonb WHERE id=$1`,
    [draft_id, JSON.stringify({ thumbnail: 'https://example.test/initial.jpg', reference_image_urls: ['private'] })])
  const preview = await read()
  assert.deepEqual(preview, { ...original, items: [{ ...original.items[0], thumbnail: 'https://example.test/initial.jpg' }] })
  assert.doesNotMatch(JSON.stringify(preview), /private/)
  await pg.exec('DROP TABLE image')
  assert.deepEqual(await read(), original)
})

test('self-serve validates the account, rolls back a failed card and snapshots each customer/product/key independently', async t => {
  const { rt, pg } = await depositFixture(t)
  const start = (id: string, product_id = 'one', idempotency_key = 'same') =>
    startSelfServeDeposit(rt, { actor: { type: 'customer', id }, body: { product_id, idempotency_key } })
  await assert.rejects(start('unknown'), { httpStatus: 401 })
  for (const id of ['bad','empty']) await assert.rejects(start(id), { httpStatus: 400, code: 'INVALID_CUSTOMER_EMAIL' })
  await assert.rejects(start('a','deleted'), { httpStatus: 404 })
  const counts = async () => (await pg.query(`SELECT (SELECT count(*)::int FROM d4u_custom_order) drafts,
    (SELECT count(*)::int FROM d4u_custom_payment_card) cards`)).rows[0]
  const resolve = rt.acl.resolvePhysicalAnchorSku
  rt.acl.resolvePhysicalAnchorSku = async input => {
    if (input.variant_id) throw new Error('Card snapshot failed')
    return resolve(input)
  }
  await assert.rejects(start('a'), /Card snapshot failed/)
  assert.deepEqual(await counts(), { drafts: 0, cards: 0 })
  rt.acl.resolvePhysicalAnchorSku = resolve
  const first = await start('a')
  assert.equal(first.estimated_total_cents, 5000)
  await pg.query("UPDATE d4u_custom_product_spec SET deposit_cents=3500 WHERE id='1'")
  assert.deepEqual(await start('a'), { ...first, reused: true })
  assert.equal((await start('b')).deposit_cents, 3500)
  assert.equal((await start('a','two')).estimated_total_cents, 3200)
  assert.equal((await start('a','three')).estimated_total_cents, 1500)
  assert.equal((await start('a','one','new')).reused, false)
  assert.deepEqual(await counts(), { drafts: 5, cards: 5 })
})

test('checkout and unpaid replay require an active product link in the supplied channel scope', async t => {
  const { pg, submit } = await depositFixture(t)
  await pg.exec(`CREATE TEMP VIEW sales_channel AS SELECT id, id='disabled' AS is_disabled,
      CASE WHEN id='deleted' THEN now() END AS deleted_at
      FROM (VALUES ('public'),('disabled'),('deleted'),('removed')) c(id);
    CREATE TEMP VIEW product_sales_channel AS SELECT 'one' AS product_id, id AS sales_channel_id,
      CASE WHEN id='removed' THEN now() END AS deleted_at FROM sales_channel`)
  const denied = [[], ['other'], ['disabled'], ['deleted'], ['removed']]
  for (const ids of denied) await assert.rejects(submit('key', {}, ids), { httpStatus: 404 })
  const issued = await submit('key', {}, ['other', 'public'])
  assert.equal(issued.reused, false)
  for (const ids of denied) await assert.rejects(submit('key', {}, ids), { httpStatus: 404 })
  assert.deepEqual(await submit('key', {}, ['public']), { ...issued, reused: true })
})

test('replay rejects expired or cancelled cards, cancelled drafts and inaccessible orders', async t => {
  const { pg, submit } = await depositFixture(t)
  const expired = { httpStatus: 409, code: 'CARD_EXPIRED' }
  const conflict = { httpStatus: 409, code: 'PAYMENT_CONFLICT' }
  const { card_id } = await submit('elapsed')
  await pg.query('UPDATE d4u_custom_payment_card SET expires_at=now() WHERE id=$1', [card_id])
  await assert.rejects(submit('elapsed'), expired)
  for (const status of ['cancelled', 'expired']) {
    const card = await submit(status)
    await pg.query('UPDATE d4u_custom_payment_card SET status=$1 WHERE id=$2', [status, card.card_id])
    await assert.rejects(submit(status), status === 'expired' ? expired : conflict)
  }
  const { draft_id } = await submit('draft')
  await pg.query("UPDATE d4u_custom_order SET status='cancelled' WHERE id=$1", [draft_id])
  await assert.rejects(submit('draft'), conflict)
  const order = await submit('order')
  await pg.query("UPDATE d4u_custom_order SET customer_id='b' WHERE id=$1", [order.draft_id])
  await assert.rejects(submit('order'), conflict)
  await pg.query("UPDATE d4u_custom_order SET customer_id='a', deleted_at=now() WHERE id=$1", [order.draft_id])
  await assert.rejects(submit('order'), conflict)
})

test('only a matching normalized brief can replay a paid receipt after staff opt-out', async t => {
  const { pg, submit, settle } = await depositFixture(t)
  const brief = { notes: 'Round stone', preferred_contact: 'Email', metal_preference: 'Gold', size_note: '7' }
  const issued = await submit('paid', brief)
  const replay = { ...issued, reused: true }
  const conflict = { httpStatus: 409, code: 'PAYMENT_CONFLICT' }
  assert.deepEqual(await submit('paid', { ...brief, notes: ' Round\nstone ' }), replay)
  for (const field of Object.keys(brief)) {
    await assert.rejects(submit('paid', { ...brief, [field]: 'changed' }), conflict)
    await assert.rejects(submit('paid', { ...brief, [field]: '' }), conflict)
  }
  await submit('open')
  await assert.rejects(submit('open', { notes: 'added' }), conflict)
  await settle(issued.card_token, 'settle-deposit')
  await pg.query('UPDATE d4u_custom_product_spec SET self_serve_deposit_enabled=false')
  const expires_at = new Date(Date.now() - 60_000).toISOString()
  await pg.query('UPDATE d4u_custom_payment_card SET expires_at=$1 WHERE id=$2', [expires_at, issued.card_id])
  await assert.rejects(submit('open'), { httpStatus: 409, code: 'SELF_SERVE_DEPOSIT_DISABLED' })
  await assert.rejects(submit('paid', { ...brief, size_note: '8' }), conflict)
  assert.deepEqual(await submit('paid', brief), { ...replay, expires_at })
  await pg.query('UPDATE d4u_custom_order SET deleted_at=now() WHERE id=$1', [issued.draft_id])
  await assert.rejects(submit('paid', brief), conflict)
})

const notify = {
  CUSTOM_ORDER_FEISHU_WEBHOOK_URL:'https://open.feishu.cn/open-apis/bot/v2/hook/private-key',
  CUSTOM_ORDER_FEISHU_WEBHOOK_SECRET:'private-secret', STAFF_CONSOLE_ORIGIN:'https://staff.example.test',
  CUSTOM_ORDER_EMAIL_ENABLED:'true', PAID_SMTP_HOST:'mail.example.test', PAID_SMTP_USER:'sender',
  PAID_SMTP_PASSWORD:'password', PAID_SMTP_FROM:'unused@example.test', STOREFRONT_ORIGIN:'https://shop.example.test',
}

async function paidFixture(t: TestContext, displayId = 200175) {
  const setup = await depositFixture(t)
  const {pg,submit,settle} = setup
  const checkout = await submit('paid',{ notes:'💍'.repeat(450)+'CUT-OFF-MARKER', metal_preference:'Rose gold',size_note:'7' })
  await settle(checkout.card_token,'checkout')
  await settle(checkout.card_token,'checkout')
  await nativeReadFixture(pg)
  await linkPromotions(pg)
  await pg.query(`UPDATE "order" SET email='a@example.test',display_id=$1 WHERE customer_id='a'`,[displayId])
  await pg.exec("UPDATE product_variant SET sku='CHANGED'")
  const deliveries = async () => (await pg.query<Row>(`SELECT * FROM d4u_custom_outbox_event
    WHERE delivery_channel='customer_email' OR event_type='self_serve_deposit.feishu' ORDER BY delivery_channel`)).rows
  return {...setup,checkout,deliveries}
}

test('robot destination stays within the two HTTPS hook paths, including redirects and encoded paths',async t=>{
  const {pg} = await depositFixture(t)
  assert.equal(feishuSender(pg,{}),null)
  const url = notify.CUSTOM_ORDER_FEISHU_WEBHOOK_URL
  for (const invalid of [url.replace('https:','http:'),url.replace('open.feishu.cn','127.0.0.1'),
    url.replace('open.feishu.cn','10.0.0.1'),url.replace('open.feishu.cn','[::1]'),
    url.replace('open.feishu.cn','user:pw@open.feishu.cn'),url.replace('.cn/','.cn.example.test/'),
    url.replace('.cn/','.cn:444/'),url.replace('/bot/','/bot/../bot/'),url+'/extra',url+'?url=secret',
    url+'%2f..',url+'#fragment',url.replace('v2','v1')]) {
    assert.throws(()=>feishuSender(pg,{...notify,CUSTOM_ORDER_FEISHU_WEBHOOK_URL:invalid}),error=>{
      assert.doesNotMatch(String(error),/private-key|private-secret|https:/)
      return true
    })
  }
})

test('robot rejects failed HTTP, malformed JSON and nonnumeric success codes without echoing the URL',async t=>{
  const {rt,deliveries} = await paidFixture(t)
  const event = (await deliveries())[1]
  const timeout = t.mock.method(AbortSignal,'timeout',()=>new AbortController().signal)
  for (const [response,expected] of [
    [Response.json({code:0},{status:500}),'HTTP_500'],[new Response('not-json'),'DELIVERY_UNCONFIRMED'],
    [Response.json({StatusCode:'0'}),'FEISHU_REJECTED'],[Response.json({code:0}),null],
  ] as const) {
    const send = feishuSender(rt.reader,notify,async ()=>response)!
    assert.equal(await send({event_key:event.event_key,payload_json:event.payload_json}),expected)
  }
  const failing = feishuSender(rt.reader,notify,async url=>{throw new Error(String(url))})!
  assert.equal(await failing({event_key:event.event_key,payload_json:event.payload_json}),'DELIVERY_UNCONFIRMED')
  assert.ok(timeout.mock.calls.length>=5 && timeout.mock.calls.every(call=>call.arguments[0]===8000))
})

for (const failed of ['feishu','email'] as const) test('only the failed '+failed+' delivery retries after deposit capture',async t=>{
  const {rt,pg,checkout,deliveries} = await paidFixture(t)
  const initial = await deliveries()
  assert.equal(initial.length,2)
  assert.equal(initial[0].payload_json.items[0].order_no,checkout.draft_number)
  assert.doesNotMatch(JSON.stringify(initial[1]),/a@example.test|private-key|private-secret|hidden/)
  const mail:Row[] = [], cards:Row[] = [], requests:RequestInit[] = []
  let retry = false
  const options = {env:notify,transport:async (url: string|URL|Request,init?: RequestInit)=>{
    requests.push(init!)
    cards.push({url,...JSON.parse(String(init!.body))})
    return Response.json(!retry && failed==='feishu' ? {code:1001,msg:'private-key'} : {StatusCode:0})
  },createTransport:()=>({async sendMail(message:Row){
    mail.push(message)
    if (!retry && failed==='email') throw Object.assign(new Error('password'),{responseCode:451})
    return {accepted:[message.to.address]}
  },close(){}})}
  await Promise.all([dispatchPendingCustomOutboxEvents(rt,options),dispatchPendingCustomOutboxEvents(rt,options)])
  const rows = await deliveries()
  assert.deepEqual(rows.map(row=>row.status),failed==='feishu'?['delivered','pending']:['pending','delivered'])
  assert.equal(mail.length,1)
  assert.equal(cards.length,1)
  assert.doesNotMatch(JSON.stringify(rows),/password|private-secret|private-key/)
  assert.equal(await dispatchPendingCustomOutboxEvents(rt,options),0)
  retry = true
  await pg.exec("UPDATE d4u_custom_outbox_event SET next_retry_at=now() WHERE status='pending'")
  assert.equal(await dispatchPendingCustomOutboxEvents(rt,options),1)
  assert.deepEqual((await deliveries()).map(row=>row.status),['delivered','delivered'])
  assert.equal(mail.length,failed==='email'?2:1)
  assert.equal(cards.length,failed==='feishu'?2:1)
  assert.equal(requests[0].redirect,'error')
  assert.ok(requests[0].signal)
  const robot = cards[0]
  assert.equal(robot.url,notify.CUSTOM_ORDER_FEISHU_WEBHOOK_URL)
  assert.equal(robot.msg_type,'interactive')
  assert.match(robot.timestamp,/^\d{10}$/)
  assert.equal(robot.sign,createHmac('sha256',robot.timestamp+'\nprivate-secret').update('').digest('base64'))
  assert.equal(robot.card.header.title.content,'收到新的高定自助定金')
  const body = robot.card.elements[0].text.content
  for (const part of ['INV-200175','30.00 USD','PayPal','one','ONE-1','Jane Doe','a@example.test','123',
    'Rose gold','北京时间','UTC']) assert.ok(body.includes(part),part)
  assert.equal(Array.from(body.split('定制需求  ')[1].split('\n')[0]).length,400)
  assert.doesNotMatch(body,/CUT-OFF-MARKER|CHANGED|tranche|Medusa|Outbox/)
  assert.equal(robot.card.elements[1].actions[0].url,
    notify.STAFF_CONSOLE_ORIGIN+'/app/payment-bills?source=self_serve_deposit&q=INV-200175')
  assert.ok(!body.includes(checkout.draft_number))
  assert.equal(mail[0].from.address,'support@365d4u.com')
  assert.equal(mail[0].replyTo,'support@365d4u.com')
  assert.equal(mail[0].subject,'365D4U deposit received · Order #200175')
  for (const content of [mail[0].text,mail[0].html]) {
    for (const part of ['Order #200175','one','30.00 USD','designer will contact you','support@365d4u.com',
      'https://shop.example.test/account/custom-orders/'+checkout.draft_id]) assert.ok(content.includes(part),part)
    assert.ok(!content.includes(checkout.draft_number))
    assert.doesNotMatch(content,/INV-|##|CUT-OFF-MARKER|tranche|Outbox|Medusa|private-secret|unused@example.test/)
  }
})

test('old payments and old events are suppressed independently of the integration webhook',async t=>{
  const {rt,pg,deliveries} = await paidFixture(t)
  const messages:Row[]=[]
  const options = {env:{...notify,CUSTOM_ORDER_NOTIFY_SINCE:'2026-01-02T00:00:00+08:00'},
    createTransport:()=>({async sendMail(m:Row){messages.push(m);return {accepted:[m.to.address]}},close(){}}),
    transport:async (_url:unknown,init?:RequestInit)=>{ messages.push(JSON.parse(String(init!.body)));return Response.json({code:0}) }}
  await assert.rejects(dispatchPendingCustomOutboxEvents(rt,{...options,env:{...notify,CUSTOM_ORDER_NOTIFY_SINCE:'invalid'}}))
  assert.equal(await dispatchPendingCustomOutboxEvents(rt,{env:{}}),0)
  await pg.exec(`UPDATE d4u_custom_outbox_event SET created_at='2025-12-01' WHERE delivery_channel='customer_email';
    UPDATE d4u_custom_outbox_event SET payload_json=payload_json||'{"paid_at":"2026-01-01T15:59:59Z"}'
      WHERE event_type='self_serve_deposit.feishu'`)
  assert.equal(await dispatchPendingCustomOutboxEvents(rt,options),2)
  assert.equal(messages.length,0)
  assert.deepEqual((await deliveries()).map(r=>r.last_error),['SUPPRESS_BEFORE_CUTOFF','SUPPRESS_BEFORE_CUTOFF'])
  await dispatchPendingCustomOutboxEvents(rt,{...options,url:'https://integration.example.test/',secret:'test'})
  assert.ok(messages.length>0 && messages.every(m=>m.event_type && !m.card))
})

test('the after-commit dispatch only claims the new pair, with a default storefront and unsigned Lark card',async t=>{
  const {rt,pg,submit,settle,deliveries} = await paidFixture(t)
  const callbacks:(()=>Promise<unknown>)[]=[]
  const transaction=rt.transaction
  rt.transaction=run=>transaction(tx=>run({...tx,afterCommit:fn=>callbacks.push(()=>fn(pg,rt))}))
  const next=await submit('next')
  await settle(next.card_token,'second')
  assert.equal((await deliveries()).length,4)
  await linkPromotions(pg)
  await pg.query(`UPDATE "order" SET email='a@example.test',display_id=200176 WHERE metadata->>'custom_order_id'=$1`,[next.draft_id])
  const original=process.env
  t.after(()=>{process.env=original})
  process.env={...original,...notify,STOREFRONT_ORIGIN:'',CUSTOM_ORDER_FEISHU_WEBHOOK_SECRET:'',
    CUSTOM_ORDER_FEISHU_WEBHOOK_URL:notify.CUSTOM_ORDER_FEISHU_WEBHOOK_URL.replace('feishu.cn','larksuite.com')}
  const sent:Row[]=[]
  t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
    sent.push(JSON.parse(String(init.body)))
    return Response.json({code:0})
  })
  t.mock.method(require('nodemailer'),'createTransport',()=>({async sendMail(mail:Row){
    sent.push(mail)
    return {accepted:[mail.to.address]}
  },close(){}}))
  assert.equal(sent.length,0)
  // Tracking observers use separate tables in production.
  const results=await Promise.allSettled(callbacks.map(fn=>fn()))
  assert.ok(results.some(result=>result.status==='fulfilled' && result.value===2))
  assert.equal(sent.length,2)
  assert.equal(sent.find(m=>m.card)?.sign,undefined)
  assert.match(sent.find(m=>m.text)?.text,/https:\/\/www\.365d4u\.com\/account\/custom-orders/)
  assert.match(sent.find(m=>m.card)?.card.elements[0].text.content,/INV-200176/)
  assert.equal(sent.find(m=>m.text)?.subject,'365D4U deposit received · Order #200176')
  assert.equal((await deliveries()).filter(r=>r.status==='delivered').length,2)
  assert.equal((await deliveries()).filter(r=>r.status==='pending' && r.attempts===0).length,2)
})

test('read-only center scope excludes ordinary custom orders from totals and direct lookups',async t=>{
  const {pg,draft,pay} = await paidFixture(t)
  const other = await draft()
  await pay(other.id,3000,'other')
  await linkPromotions(pg)
  for (const kind of ['standard','invoice'] as const) {
    const access = {customerId:null,kinds:[kind],finance:false,readSelfServe:true}
    const page = await readOrderCenter(pg,access,parseOrderQuery({order_kind:'custom'}))
    assert.ok('orders' in page)
    assert.equal(page.count,1)
    assert.equal(page.totals[0].captured_minor,3000)
    assert.equal(page.orders[0].order_no,'INV-200175')
    assert.equal(page.orders[0].order_kind,'custom')
    assert.deepEqual(page.orders[0].allowed_actions,[])
    await assert.rejects(readOrderCenter(pg,access,parseOrderQuery({}),'order_'+other.id),{httpStatus:404})
  }
})

test('deposits use the native invoice number while the original custom reference still resolves',async t=>{
  const {pg,checkout} = await paidFixture(t)
  const access = {customerId:null,kinds:['custom' as const],finance:false}
  const id = 'order_'+checkout.draft_id
  const detail = await readOrderCenter(pg,access,parseOrderQuery({}),id)
  assert.ok('order' in detail && 'aliases' in detail.order)
  assert.equal(detail.order.order_no,'INV-200175')
  assert.ok(detail.order.aliases.some(a=>a.source==='custom_number' && a.value===checkout.draft_number))
  assert.equal(await recordOrderEvents(pg,id),true)
  const events = await pg.query<Row>('SELECT payload FROM d4u_order_event WHERE order_id=$1',[id])
  assert.ok(events.rows.length>0)
  assert.ok(events.rows.every(event=>event.payload.order_no===checkout.draft_number))
  const list = billProjection(false,false,true,false,true)+' SELECT * FROM bills WHERE matches'
  const grant = {enabled:true,super_admin:false,pages:['invoices'],create_invoices:false,manage_payment_limit:false}
  for (const q of ['INV-200175','200175',checkout.draft_number]) {
    const results = await readOrderCenter(pg,access,parseOrderQuery({q}))
    assert.ok('orders' in results)
    assert.deepEqual(results.orders.map(o=>o.order_id),[id])
    const {rows} = await pg.query<Row>(list,['test',parseBillQuery({q}).q,[]])
    assert.equal(rows.length,1)
    const bill = billItem(rows[0],grant)
    assert.equal(bill.display_number,'INV-200175')
    assert.equal(bill.self_serve_deposit?.custom_order_no,checkout.draft_number)
    assert.equal(bill.ref,checkout.draft_id)
    assert.equal(bill.gross_cents,3000)
  }
  const selected = billProjection(false,false,false,true,true)+' SELECT * FROM bills'
  const params = ['test','',[],['self_serve_deposit:'+checkout.draft_id]]
  const readBill = async () => billItem((await pg.query<Row>(selected,params)).rows[0],grant)
  assert.equal((await readBill()).display_number,'INV-200175')
  await pg.query(`UPDATE "order" SET metadata='{}' WHERE id=$1`,[id])
  const unlinked = await readBill()
  assert.equal(unlinked.display_number,'—')
  assert.equal(unlinked.gross_cents,3000)
})

test('the account, order center and paid card agree without changing settlement snapshots',async t=>{
  const {pg,checkout} = await paidFixture(t,204825)
  const actor = {type:'customer' as const,id:'a'}
  const {orders} = await listOrders(pg,{},actor)
  assert.equal(orders[0].order_no,'#204825')
  const detail = await orderDetail(pg,checkout.draft_id,actor)
  assert.equal(detail.order.order_no,orders[0].order_no)
  const access = {customerId:actor.id,kinds:['custom' as const],finance:false}
  const id = 'order_'+checkout.draft_id
  for (const q of [undefined,'#204825','204825','INV-204825',checkout.draft_number]) {
    const query = parseOrderQuery(q ? {q} : {})
    const center = await readOrderCenter(pg,access,query)
    assert.ok('orders' in center)
    assert.deepEqual(center.orders.map(o=>[o.order_id,o.order_no]),[[id,detail.order.order_no]])
    const other = await readOrderCenter(pg,{...access,customerId:'b'},query)
    assert.ok('orders' in other && other.count===0)
  }
  const centerDetail = await readOrderCenter(pg,access,parseOrderQuery({}),id)
  assert.ok('order' in centerDetail)
  assert.equal(centerDetail.order.order_no,detail.order.order_no)
  assert.equal((await listOrders(pg,{},clerk)).orders[0].order_no,checkout.draft_number)
  assert.equal((await orderDetail(pg,checkout.draft_id,clerk)).order.order_no,checkout.draft_number)
  const card = await getCard(pg,checkout.card_id)
  const snapshot = JSON.stringify(card)
  const receipt = await requirePaidReceipt(pg,card)
  assert.equal(receipt.is_self_serve_deposit,true)
  assert.doesNotMatch(JSON.stringify(receipt), /a@example\.test|receipt_email/)
  assert.equal(receipt.masked_customer_email,'a***@example.test')
  assert.equal(receipt.items[0].order_no,orders[0].order_no)
  assert.equal(receipt.tracking_purchases?.[0].event_id,'cst_pay_'+card.receipt_json?.receipts[0].tranche_id)
  assert.match(receipt.tracking_purchases![0].event_id,/^cst_pay_tr_/)
  assert.deepEqual((await checkoutCard(pg,card)).receipt,receipt)
  assert.equal(JSON.stringify(card),snapshot)
  assert.equal(card.receipt_json?.card.receipt?.is_self_serve_deposit,undefined)
  assert.equal(card.receipt_json?.card.receipt?.receipt_email,undefined)
  assert.equal(card.receipt_json?.card.settled_items[0].custom_order_no,checkout.draft_number)
  const {rows} = await pg.query<Row>(`SELECT delivery_channel,payload_json FROM d4u_custom_outbox_event
    WHERE aggregate_id=$1 AND event_type='custom_order.payment_recorded' ORDER BY delivery_channel`,[checkout.draft_id])
  assert.deepEqual(rows.map(r=>r.delivery_channel),['amqp','webhook'])
  assert.ok(rows.every(r=>r.payload_json.custom_order_no===checkout.draft_number))
})

test('only a single self-serve first deposit is projected and a failed link lookup never hides a payment',async t=>{
  const {pg,checkout} = await paidFixture(t)
  const card = await getCard(pg,checkout.card_id)
  const [item] = card.items_json
  assert.equal(item.item_kind,'new_draft_deposit')
  for (const other of [
    {...card,source:'admin_workbench' as const},
    {...card,items_json:[item,item]},
    {...card,items_json:[{...item,item_kind:'active_order_installment' as const}]},
  ]) {
    const otherReceipt = await requirePaidReceipt(pg,other)
    assert.equal(otherReceipt.is_self_serve_deposit,undefined)
    assert.ok(!('receipt_email' in otherReceipt))
    assert.equal(otherReceipt.masked_customer_email,'a***@example.test')
    assert.doesNotMatch(JSON.stringify(otherReceipt),/a@example\.test|receipt_email/)
    assert.equal(otherReceipt.items[0].order_no,checkout.draft_number)
  }
  await pg.query(`UPDATE "order" SET metadata='{}' WHERE id=$1`,['order_'+checkout.draft_id])
  const broken = {async query(){throw new Error('lookup unavailable')}}
  for (const db of [pg,broken]) {
    const receipt = await requirePaidReceipt(db,card)
    assert.equal(receipt.is_self_serve_deposit,true)
    assert.doesNotMatch(JSON.stringify(receipt), /a@example\.test|receipt_email/)
    assert.equal(receipt.items[0].order_no,'—')
    assert.equal(receipt.amount_cents,3000)
    assert.deepEqual((await checkoutCard(db,card)).receipt,receipt)
  }
  const actor = {type:'customer' as const,id:'a'}
  assert.equal((await listOrders(pg,{},actor)).orders[0].order_no,checkout.draft_number)
  assert.equal((await orderDetail(pg,checkout.draft_id,actor)).order.order_no,checkout.draft_number)
})

test('v3 member deposit goes through card allocation and GA-only dispatch with its own session',async t=>{
  const {pg,rt,submit,settle} = await depositFixture(t)
  for (const sql of [...trackingSchema,...trackingChannelSchema]) await pg.query(sql)
  const transaction = rt.transaction
  rt.transaction = async run=>{
    const pending: (()=>Promise<unknown>)[] = []
    const result = await transaction(tx=>run({...tx,afterCommit:fn=>pending.push(()=>fn(pg,rt))}))
    for (const work of pending) await work()
    return result
  }
  await mergeAttribution(pg,{entity_type:'customer',entity_id:'a'},{
    last_touch:{ga_client_id:'123.456',ga_session_id:'987654321',utm_adset:'studio'}})
  const issued = await submit('member-ga')
  const receipt = await settle(issued.card_token,'member-settlement')
  const calls: Row[] = []
  const adapter = new Ga4MpTrackingAdapter(ga4MpConfig({ANALYTICS_GA4_MP_ENABLED:'true',ANALYTICS_GA4_MP_MODE:'test',
    ANALYTICS_GA4_MEASUREMENT_ID:'G-TEST1234',ANALYTICS_GA4_API_SECRET:'fixture'}),async (_,init)=>{
    calls.push(JSON.parse(String(init?.body)))
    return Response.json({validationMessages:[]})
  })
  const worker = new TrackingDispatcher(pg,[adapter])
  assert.equal((await worker.dispatch()).processed,1)
  assert.equal((await worker.dispatch()).processed,0)
  assert.equal(calls.length,1)
  assert.equal(calls[0].client_id,'123.456')
  const [{name,params}] = calls[0].events
  assert.equal(name,'purchase')
  assert.equal(params.session_id,987654321)
  assert.equal(params.order_source,'custom_deposit')
  assert.equal(params.payment_method,'paypal')
  assert.equal(params.transaction_id,'cst_pay_'+receipt.receipts[0].tranche_id)
  assert.equal(params.value,30)
  assert.equal(params.shipping,undefined)
})
