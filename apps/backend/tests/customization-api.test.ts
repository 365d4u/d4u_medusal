import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { dirname, resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { sign } from 'jsonwebtoken'
import { configManager } from '@medusajs/framework/config'
import { ApiLoader } from '@medusajs/framework/http'
import { database } from '../src/modules/payment-shared/security'
import { billing, protocolFixture } from './custom-gateway-fixture'
import { redactWooUrl } from '../src/lib/woocommerce-logging'
import { finance, fixture } from './customization-fixture'
import type { Row } from '../src/modules/customization/store'
import { settleCombinedPaymentCard } from '../src/workflows/customization/cards'

test('Medusa file router serves all custom order endpoints with live staff grants, bearer ownership and token-only payment cards', async t => {
  const { rt, pg } = await fixture()
  t.after(() => pg.close())
  const url = 'postgres://phase2a-access-fixture', secret = 'test-customization-auth'
  const original = { ...process.env }
  Object.assign(process.env, { DATABASE_URL: url, STAFF_ACCESS_ENABLED: 'true', FEISHU_DEFAULT_ROLE: 'manual' })
  t.after(() => { for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original) })
  const grant = (id: string) => ({ enabled: true, super_admin: id === 'admin', create_invoices: false, manage_payment_limit: false,
    pages: id === 'viewer' ? ['orders'] : ['custom-orders'], custom_order_role: id === 'manager' ? 'supervisor' : id === 'finance' ? 'finance' : 'staff' })
  t.mock.method(database(url), 'query', async (_sql: string, params: string[]) => ({ rows: [{ payload: grant(params[0]) }] }))
  const app = express()
  const config = configManager.loadConfig({ projectConfig: { projectConfig: { http: {
    jwtSecret: secret, cookieSecret: secret, adminCors: 'http://localhost', storeCors: 'http://localhost', authCors: 'http://localhost' } } }, baseDir: process.cwd() })
  const services: Row = { customizationRuntime: rt, configModule: config, logger: { debug() {}, info() {}, warn() {}, error() {} },
    async remoteQuery() { return [{ id: 'test-cart', customer: { email: 'a@example.test' } }] },
    query: { async graph() { return { data: [{ token: 'pk_test', sales_channels_link: [] }] } } } }
  const scope = { resolve(key: string) { return services[key] } }
  app.use((req: any, _res, next) => {
    req.scope = scope
    if (req.headers.cookie) req.session = { auth_context: { actor_type: 'customer', actor_id: 'cus_a' } }
    next()
  })
  await new ApiLoader({ app, container: scope as any, sourceDir: [dirname(require.resolve('@medusajs/medusa/api/middlewares')), resolve('src/api')] }).load()
  const server = app.listen(0, '127.0.0.1')
  t.after(() => new Promise<void>((done, reject) => server.close(e => e ? reject(e) : done())))
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  async function request(path: string, status: number, who?: string, body?: Row, method = body ? 'POST' : 'GET', cookie = false, extraHeaders: Record<string,string> = {}) {
    const headers = { 'content-type': 'application/json', 'x-publishable-api-key': 'pk_test', ...extraHeaders,
      ...(cookie ? { cookie: 'fixture=session' } : {}), ...(who ? { authorization: 'Bearer ' + sign({
        actor_type: who.startsWith('cus_') ? 'customer' : 'user', actor_id: who, auth_identity_id: 'identity-' + who }, secret) } : {}) }
    const response = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
    if (path.startsWith('/store/custom-orders/payment-cards/')) {
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    }
    const data = await response.json() as Row
    assert.equal(response.status, status, method + ' ' + path + ' ' + JSON.stringify(data))
    return data
  }
  const admin = '/admin/custom-orders', store = '/store/custom-orders'
  const invalidFields = { code: 'INVALID_FIELDS', message: 'Unsupported Store fields' }
  for (const path of ['/store/orders', '/store/orders/test-order', '/store/customers/me']) {
    for (const fields of ['*d4u_custom_order', '*custom_orders', 'customer.custom_order.spec_json']) {
      assert.deepEqual(await request(path + '?fields=' + fields, 400, 'cus_a'), invalidFields)
    }
  }
  for (const [method, path] of [
    ['GET', '/store/carts/test-cart?fields=*customer.custom_order'],
    ['GET', '/store/carts/test-cart?fields=*customer.custom_order.spec_json,customer.custom_order.staff_id'],
    ['POST', '/store/carts/test-cart/complete?fields=*custom_order'],
    ['POST', '/store/returns?fields=*order.custom_order'],
    ['POST', '/store/payment-collections?fields=*custom_order'],
    ['PUT', '/store/carts/test-cart?fields[]=id&fields[]=*customer.custom_orders'],
    ['PATCH', '/store/carts/test-cart?fields=id,%20*customer.CUSTOM_ORDER%20'],
    ['DELETE', '/store/carts/test-cart/line-items/test-line?fields=*d4u_custom_order'],
  ]) {
    assert.deepEqual(await request(path, 400, 'cus_a', undefined, method), invalidFields)
  }
  const cart = await request('/store/carts/test-cart?fields=*customer.email', 200, 'cus_a')
  assert.equal(cart.cart.customer.email, 'a@example.test')
  await request(admin,401)
  await request(admin,403,'viewer')
  const policies = await request(admin + '/policies',200,'employee')
  assert.deepEqual(policies.policies.map(p => p.code), ['policy_b_default','policy_a_cumulative'])
  const forged = { actor: { id:'admin', is_superadmin:true }, staff_id:'fake', is_superadmin:true }
  const draft = await request(admin,201,'employee',{ title:'Ring', product_total_cents:150000, shipping_fee_cents: 3500,
    customer_id:'cus_a',customer_email:'a@example.test', note:'private-workshop-note', ...forged })
  assert.equal(draft.staff_id,'employee')
  const a = admin + '/' + draft.id, s = store + '/' + draft.id
  await request(a,200,'employee',{ bundle_group_no:'BUNDLE', specs:{metal_type:'Gold'} },'PATCH')
  assert.equal((await request(admin + '?bundle_group_no=BUNDLE&status=draft&customer_email=a%40example.test&customer_id=cus_a&limit=1&offset=0',200,'employee')).count,1)
  await request(store,401)
  await request(store,401,undefined,undefined,'GET',true)
  assert.equal((await request(store,200,'cus_b')).count,0)
  await request(s,404,'cus_b')
  await request(s + '/payments',404,'cus_b',{amount_cents:100,idempotency_key:'cross'})
  assert.equal((await request(store + '?fields=*custom_order',200,'cus_a')).count,1)
  for (const fields of [{approved_refund_cents:10},{actor:forged},{ocean_exempt_by_staff_id:'staff'},{no_ocean_limit_waiver_granted:true}])
    await request(s + '/payments',400,'cus_a',{amount_cents:100,idempotency_key:'forged',...fields})
  const gateway = rt.gateway
  rt.gateway = undefined
  await request(s + '/payments',503,'cus_a',{amount_cents:100,idempotency_key:'no-capture',payment_provider:'paypal_ppcp'})
  rt.gateway = gateway
  const paid = await request(s + '/payments',200,'cus_a',{amount_cents:40000,idempotency_key:'first',payment_provider:'paypal_ppcp',receipt_reference:'capture-1'})
  assert.equal(paid.order.paid_total_cents,40000)
  assert.equal(paid.events,undefined)
  const stage = (target: number, who = 'employee', extra: Row = {}) =>
    request(a + '/advance-stage',200,who,{target_stage:target,...extra})
  for (const [number,kind] of [[1,'concept_sketch'],[2,'cad_3d'],[3,'production_photo']] as const) {
    await request(a + '/artifacts',201,'employee',{stage:number,kind,url:'https://example.test/media',
      notes:'private-artifact-note',review:{decision:'approved',evidence_note:'private-proof'}})
    if(number===1) await stage(2)
    if(number===2) await stage(3,'manager',{override_reason:'private-manager-override'})
  }
  await request(a + '/advance-stage',403,'manager',{target_stage:4,override_reason:'Final release',approval_ref:'private-approval',...forged})
  await stage(4,'admin',{override_reason:'Final release',approval_ref:'private-approval'})
  await request(a + '/quote-revisions',200,'employee',{ new_product_total_cents:160000, revision_reason:'New stone' })
  await request(a + '/payments',403,'employee',{ amount_cents:100,idempotency_key:'manual',note:'Cash',actor:forged })
  await request(a + '/payments',200,'admin',{ amount_cents:100,idempotency_key:'manual',note:'Cash' })
  const detail = await request(a,200,'employee')
  assert.equal(detail.stage_overrides[1].actor_staff_id,'admin')
  assert.equal(detail.quote_revisions.length,1)
  assert.equal(detail.payments[1].actor_id,'admin')
  const safe = await request(s + '?fields=*customer.custom_order',200,'cus_a')
  assert.equal(safe.artifacts.length,3)
  assert.doesNotMatch(JSON.stringify(safe), /private-|staff_id|stage_overrides|spec_json|metadata_json|customer_email|approval_ref/)

  const newCard = () => request(admin + '/payment-cards',201,'employee',{items:[{custom_order_id:draft.id,amount_cents:500}]})
  const waived = { request_ocean_limit_exemption: true, ocean_exempt_by_staff_id: 'forged', items: [{ custom_order_id: draft.id, amount_cents: 100000 }] }
  await request(admin + '/payment-cards',403,'employee',waived)
  assert.equal((await request(admin + '/payment-cards',201,'admin',waived)).ocean_exempt_by_staff_id,'admin')
  const card = await newCard()
  assert.equal((await request(admin + '/payment-cards/' + card.id,200,'employee')).card_no,card.card_no)
  await request(admin + '/payment-cards/' + card.id + '/cancel',200,'employee',{})
  const closed = await request(store + '/payment-cards/' + card.access_token + '/pay',409,undefined,
    {idempotency_key:'closed',payment_provider:'paypal_ppcp',receipt_reference:'closed'})
  assert.deepEqual(closed.conflicts, [{ reason: 'CARD_NOT_PAYABLE' }])
  const expired = await newCard()
  await pg.query("UPDATE d4u_custom_payment_card SET expires_at=now()-interval '1 second' WHERE id=$1", [expired.id])
  const expiredPath = store + '/payment-cards/' + expired.access_token
  assert.equal((await request(expiredPath,200)).effective_status, 'expired')
  const expiredResponse = await request(expiredPath + '/pay',409,undefined,
    {idempotency_key:'expiry',payment_provider:'paypal_ppcp',receipt_reference:'expired-receipt'})
  assert.deepEqual(expiredResponse.conflicts, [{ reason: 'CARD_EXPIRED' }])
  const stale = await newCard()
  const open = await newCard()
  const tokenPath = store + '/payment-cards/' + open.access_token
  await request(store + '/payment-cards/missing',404)
  const preview = await request(tokenPath,200)
  assert.doesNotMatch(JSON.stringify(preview), /customer_email|actor|access_token|staff_id/)
  await request(tokenPath + '/pay',400,undefined,{approved_refund_cents:10})
  const settle = await request(tokenPath + '/pay',200,undefined,{idempotency_key:'card-pay',payment_provider:'paypal_ppcp',receipt_reference:'card-capture-1'})
  assert.equal(settle.receipts[0].order.paid_total_cents,40600)
  assert.doesNotMatch(JSON.stringify(settle),/events|private-|staff_id|customer_email/)
  const staleResponse = await request(store + '/payment-cards/' + stale.access_token + '/pay',409,undefined,
    {idempotency_key:'stale',payment_provider:'paypal_ppcp',receipt_reference:'stale-receipt'})
  assert.deepEqual(staleResponse.conflicts, [{ custom_order_id: draft.id, reason: 'REMAINING_BALANCE_CHANGED' }])
  const missingKey = await request(tokenPath + '/pay',400,undefined,{payment_provider:'paypal_ppcp',receipt_reference:'missing-key'})
  assert.equal(missingKey.code, 'IDEMPOTENCY_KEY_REQUIRED')
  const settledView = await request(tokenPath,200)
  assert.deepEqual(settledView, settle.card)
  assert.equal(settledView.settled_items[0].allocated_amount_cents,500)
  assert.doesNotMatch(JSON.stringify(settledView), /fingerprint|receipt_reference|staff_id/)
  await request(a + '/cancel',403,'employee',{reason:'Cancellation',approved_refund_cents:1,...forged})
  await request(a + '/cancel',200,'admin',{reason:'Cancellation',approved_refund_cents:1,refund_decision_note:'Expense review'})
  await request(a + '/payments',409,'admin',{amount_cents:100,idempotency_key:'cancelled',note:'Cash'})
  const psp = protocolFixture()
  rt.intentGateway = psp.gateway
  delete rt.gateway
  const draft2 = await request(admin,201,'employee',{ product_total_cents:150000,customer_id:'cus_a',customer_email:'a@example.test' })
  const newSession = store + '/' + draft2.id + '/payment-intents'
  const sessionBody = {payment_provider:'paypal_ppcp',amount_cents:100,idempotency_key:'api'}
  await request(newSession,401,undefined,sessionBody)
  await request(newSession,401,undefined,sessionBody,'POST',true)
  await request(newSession,404,'cus_b',sessionBody)
  const session = await request(newSession,201,'cus_a',sessionBody)
  const capture = store+'/payment-intents/'+session.id+'/capture'
  await request(capture,401,undefined,{})
  await request(capture,404,'cus_b',{})
  await request(capture,400,'cus_a',{payment_status:'1'})
  const webhook = psp.paypalNotice(session.session.order_id)
  const postHook = (body:Row, headers:Record<string,string>) => fetch(base+'/hooks/payment/paypal_paypal',{
    method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)})
  const unverified = await postHook(webhook.body,{})
  assert.equal(unverified.status,422)
  const missing = await postHook({...webhook.body,resource:{...webhook.body.resource,custom_id:'d4u_ci_00000000-0000-0000-0000-000000000000'}},{})
  assert.equal(missing.status,422)
  assert.deepEqual(await missing.json(),await unverified.json())
  const transaction = rt.transaction
  rt.transaction = async () => { throw new Error('temporary database outage') }
  try { assert.equal((await postHook(webhook.body,webhook.headers)).status,503) }
  finally { rt.transaction = transaction }
  assert.equal((await postHook(webhook.body,webhook.headers)).status,200)
  const receipt = await request(capture,200,'cus_a',{})
  assert.equal(receipt.order.paid_total_cents,100)
  assert.doesNotMatch(JSON.stringify(receipt),/metadata_json|events|customer_email/)
  const intents = admin+'/payment-intents'
  await request(intents,403,'viewer')
  await request(intents,403,'employee')
  assert.deepEqual((await request(intents+'?custom_order_id='+draft2.id+'&status=settled',200,'finance')).payment_intents.map(i=>i.id),[session.id])
  const rf = {idempotency_key:'refund',amount_cents:50,reason:'Adjustment',tranche_id:receipt.tranche_id}
  await request(admin+'/'+draft2.id+'/refunds',403,'employee',{...rf,...forged})
  assert.equal((await request(admin+'/'+draft2.id+'/refunds',200,'finance',rf)).status,'succeeded')

  psp.calls.refundHttpStatus = 503
  const held = await request(admin+'/'+draft2.id+'/refunds',200,'finance',{...rf,idempotency_key:'uncertain'})
  assert.equal(held.status,'pending')
  await pg.query("UPDATE d4u_custom_refund SET created_at=now()-interval '8 hours' WHERE id=$1",[held.id])
  const close = admin+'/refunds/'+held.id+'/close'
  await request(close,403,'employee',{reason:'Merchant evidence'})
  await request(close,403,'finance',{reason:'Merchant evidence'})
  await request(close,400,'admin',{reason:' '})
  assert.equal((await request(close,200,'admin',{reason:'Merchant confirmed refund was never executed'})).status,'failed')
  psp.calls.refundHttpStatus = 0

  const tokenCard = await request(admin+'/payment-cards',201,'employee',{items:[{custom_order_id:draft2.id,amount_cents:200}]})
  const tokenSession = store+'/payment-cards/'+tokenCard.access_token+'/payment-intents'
  assert.equal(redactWooUrl(tokenSession),store+'/payment-cards/[REDACTED]/payment-intents')
  await request(tokenSession,400,undefined,{...sessionBody,approved_refund_cents:100})
  const cardIntent = await request(tokenSession,201,undefined,{payment_provider:'ocean_applepay',billing_address:billing,idempotency_key:'ocean'})
  assert.ok(!JSON.stringify(cardIntent).includes(tokenCard.access_token))
  const cardCapture = store+'/payment-intents/'+cardIntent.id+'/capture'
  await request(cardCapture,401,undefined,{})
  await request(cardCapture,404,'cus_b',{})
  await request(cardCapture,404,'cus_a',{})
  await request(cardCapture,404,undefined,{},'POST',false,{'x-custom-payment-card-token':'wrong'})
  await request(admin+'/payment-cards/'+tokenCard.id+'/cancel',200,'employee',{})
  const oceanEvent = psp.oceanNotice(cardIntent.session.fields,'OP-http')
  const oceanHook = (body:Row) => fetch(base+'/webhooks/oceanpayment',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  const invalidHook = async (body:Row) => {
    const response = await oceanHook(body)
    assert.equal(response.status,422)
    return response.json()
  }
  const unknown = await invalidHook({...oceanEvent.body,order_number:'d4u_ci_00000000-0000-0000-0000-000000000000'})
  assert.deepEqual(await invalidHook({...oceanEvent.body,order_number:session.intent_no}),unknown)
  assert.deepEqual(await invalidHook({...oceanEvent.body,signValue:'bad'}),unknown)
  await pg.query("UPDATE d4u_custom_payment_intent SET provider_session_id=NULL WHERE id=$1",[cardIntent.id])
  assert.deepEqual(await invalidHook({...oceanEvent.body,signValue:'bad'}),unknown)
  const ack = async (body:Row) => {
    const response = await oceanHook(body)
    assert.equal(response.status,200)
    assert.equal(await response.text(),'receive-ok')
  }
  await ack(psp.oceanNotice(cardIntent.session.fields,'OP-http',{payment_status:'0'}).body)
  await ack(psp.oceanNotice(cardIntent.session.fields,'OP-http',{notice_type:'non_transaction',payment_status:'',payment_id:''}).body)
  assert.equal((await pg.query<Row>('SELECT provider_payment_id FROM d4u_custom_payment_intent WHERE id=$1',[cardIntent.id])).rows[0].provider_payment_id,null)
  await ack(oceanEvent.body)
  await ack(oceanEvent.body)
  assert.equal((await request(cardCapture,409,undefined,{},'POST',false,{'x-custom-payment-card-token':tokenCard.access_token})).code,'UNALLOCATED_NEEDS_REFUND')
  const exceptions = await request(intents+'?status=unallocated_needs_refund&payment_card_id='+tokenCard.id,200,'finance')
  assert.deepEqual(exceptions.payment_intents.map(i=>i.id),[cardIntent.id])
  const correction = {idempotency_key:'correct',amount_cents:200,reason:'Card cancelled'}
  await request(intents+'/'+cardIntent.id+'/refund',403,'employee',correction)
  assert.equal((await request(intents+'/'+cardIntent.id+'/refund',200,'finance',correction)).status,'pending')
  assert.equal((await request(intents+'/'+cardIntent.id+'/refund',200,'finance',correction)).status,'succeeded')
  await ack(oceanEvent.body)
  assert.equal((await request(cardCapture,409,undefined,{},'POST',false,{'x-custom-payment-card-token':tokenCard.access_token})).code,'CAPTURE_REFUNDED')
  const outbox = admin+'/outbox'
  const events = await request(outbox+'?aggregate_id='+cardIntent.id+'&event_type=custom_payment_intent.unallocated_needs_refund&status=pending',200,'finance')
  assert.equal(events.events.length,1)
  const event = events.events[0].id
  await pg.query("UPDATE d4u_custom_outbox_event SET status='dead_letter' WHERE id=$1",[event])
  await request(outbox+'/'+event+'/retry',403,'finance',{})
  assert.equal((await request(outbox+'/'+event+'/retry',200,'admin',{})).status,'pending')
})

test('Staff card settlement replays the original receipt for empty and whitespace-only notes', async t => {
  const { rt, pg, draft, card } = await fixture()
  t.after(() => pg.close())
  const order = await draft()
  const issued = await card([{ custom_order_id: order.id, amount_cents: 500 }])
  const settle = (note?: string) => settleCombinedPaymentCard(rt, {
    id: issued.id, actor: finance, body: { idempotency_key: 'card-note', provider_transaction_id: 'transfer-1', note },
  })
  const receipt = await settle()
  for (const note of ['', '   ']) assert.deepEqual(await settle(note), receipt)
  await assert.rejects(settle('different note'), { httpStatus: 409 })
})
