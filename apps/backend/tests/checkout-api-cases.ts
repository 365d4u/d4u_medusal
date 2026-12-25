import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { billing, protocolFixture } from './custom-gateway-fixture'
import { createCustomDraft } from '../src/workflows/customization/orders'
import { clerk } from './customization-fixture'
import type { Row, Connection, CustomizationRuntime } from '../src/modules/customization/store'

type Request = (path: string, status: number, who?: string, body?: Row, method?: string,
  cookie?: boolean, headers?: Record<string,string>) => Promise<Row>

export async function verifyCheckoutRoutes(request: Request, db: Connection, psp: ReturnType<typeof protocolFixture>, rt: CustomizationRuntime, base: string) {
  const admin = '/admin/custom-orders', cards = '/admin/payment-cards', store = '/store/payment-cards'
  const headers = { 'X-D4U-Integration-Key': 'fixture-only-inbox-key', 'X-D4U-CRM-Agent-Id': 'agent-private-1' }
  const machine = (path: string, status: number, body?: Row, human?: string) =>
    request(path, status, human, body, body ? 'POST' : 'GET', false, headers)
  delete process.env.CRM_INTEGRATION_SECRET
  assert.equal((await machine(admin, 401)).code, 'CRM_UNAUTHORIZED')
  process.env.CRM_INTEGRATION_SECRET = headers['X-D4U-Integration-Key']
  process.env.CRM_INTEGRATION_ENABLED = 'false'
  await machine(admin, 401)
  delete process.env.CRM_INTEGRATION_ENABLED
  await request(admin, 401, undefined, undefined, 'GET', false, { 'x-d4u-integration-key': 'wrong' })

  const routing = { crm_contact_id: 'dm-private-100', crm_channel: 'instagram', crm_conversation_id: 'chat-private-1' }
  const input = { customer_email: 'owner@shop.test', product_total_cents: 16000, title: 'Ruby pendant' }
  const ordinary = await request(admin, 201, 'employee', input)
  const draft = await machine(admin + '/drafts', 201, { ...routing, ...input, crm_agent_id: 'ignored' })
  const more = await machine(admin + '/drafts', 201, { ...routing, product_total_cents: 12000 })
  assert.deepEqual([more.customer_id, draft.crm_agent_id, draft.source], [ordinary.customer_id, headers['X-D4U-CRM-Agent-Id'], 'crm_inbox'])
  const scoped = await machine(admin + '?crm_contact_id=' + routing.crm_contact_id, 200)
  assert.deepEqual(scoped.orders.map(o => o.id).sort(), [ordinary.id, draft.id, more.id].sort())
  assert.equal((await machine(admin + '/' + draft.order_no, 200)).order.crm_contact_id, routing.crm_contact_id)
  assert.equal((await machine(admin + '/drafts', 409, { ...routing, ...input, customer_email: 'other@shop.test' })).code, 'CRM_CONTACT_CUSTOMER_MISMATCH')
  const cardBody = { ...routing, items: [{ custom_order_id: draft.id, amount_cents: 320, label: 'Ruby deposit' }] }
  assert.equal((await machine(cards, 409, { ...cardBody, customer_email: 'other@shop.test' })).code, 'CRM_CONTACT_CUSTOMER_MISMATCH')
  const raced = await Promise.allSettled(['a','b'].map(id => createCustomDraft(rt, { actor: clerk,
    body: { ...input, customer_email: id + '@race.test', crm_contact_id: 'race-contact' } })))
  assert.equal(raced.filter(r => r.status === 'fulfilled').length, 1)
  const rejected = raced.find(r => r.status === 'rejected')
  assert.ok(rejected?.status === 'rejected' && rejected.reason.code === 'CRM_CONTACT_CUSTOMER_MISMATCH')
  assert.equal((await machine(admin + '?crm_contact_id=race-contact', 200)).count, 1)
  const card = await machine(cards, 201, cardBody)
  assert.equal((await machine(cards + '?crm_contact_id=' + routing.crm_contact_id, 200)).payment_cards[0].id, card.id)
  assert.equal((await machine(cards, 403, { ...cardBody, request_ocean_limit_exemption: true })).code, 'FORBIDDEN')
  const discard = await machine(cards, 201, cardBody)
  assert.equal((await machine(cards + '/' + discard.id + '/cancel', 200, {})).status, 'cancelled')
  for (const path of [admin, admin + '/' + draft.id + '/payments', cards + '/' + card.id + '/payments', admin + '/' + draft.id + '/refunds',
    admin + '/refunds/ref/close', admin + '/' + draft.id + '/advance-stage', admin + '/' + draft.id + '/ship',
    admin + '/' + draft.id + '/complete', admin + '/outbox/evt/replay', '/admin/staff-access']) {
    assert.equal((await machine(path, 403, {}, 'admin')).code, 'CRM_SCOPE_FORBIDDEN')
    assert.equal((await machine(path, 403, {})).code, 'CRM_SCOPE_FORBIDDEN')
  }
  for (const path of [admin + '/context', admin + '/policies', admin + '/payment-intents', admin + '/refunds', admin + '/outbox']) {
    assert.equal((await machine(path, 403)).code, 'CRM_SCOPE_FORBIDDEN')
  }

  const cardPath = store + '/' + card.access_token
  const publicView = await request(cardPath + '?fields=*crm_contact_id', 200, 'cus_b', undefined, 'GET', true)
  assert.deepEqual(await request(cardPath, 200, undefined, undefined, 'GET', true, { authorization: 'Bearer invalid' }), publicView)
  assert.equal(publicView.masked_customer_email, 'o***@shop.test')
  assert.equal(publicView.items[0].target_type, 'custom_draft')
  function privateFields(value: Row) {
    const json = JSON.stringify(value)
    for (const field of [card.access_token, routing.crm_contact_id, routing.crm_conversation_id, headers['X-D4U-CRM-Agent-Id'],
      input.customer_email, 'crm_contact_id', 'crm_agent_id', 'crm_conversation_id', '"customer_id"', '"customer_email"', 'staff_id'])
      assert.ok(!json.includes(field), field)
  }
  privateFields(publicView)
  const contactAdmin = '/admin/store-management/contact-channels'
  for (const body of [undefined, {}])
    assert.equal((await machine(contactAdmin, 403, body, 'admin')).code, 'CRM_SCOPE_FORBIDDEN')
  const contacts = await request('/store/contact-channels', 200)
  assert.equal(contacts.schema_version, 1)
  privateFields(contacts)
  const noKey = await fetch(base + '/store/contact-channels')
  assert.equal(noKey.status, 400)
  await noKey.body?.cancel()
  const env = process.env
  try {
    process.env = { ...env, PAYPAL_ENABLED: 'true', PAYPAL_CLIENT_ID: 'client', PAYPAL_CLIENT_SECRET: 'secret', PAYPAL_WEBHOOK_ID: 'hook',
      OCEAN_ENABLED: 'true', OCEAN_ENVIRONMENT: 'production', OCEAN_ACCOUNT: 'merchant', OCEAN_TERMINAL: 'card', OCEAN_SECURE_CODE: 'card-code', OCEAN_PUBLIC_KEY: 'public-fixture',
      APPLEPAY_ENABLED: 'true', OCEAN_APPLEPAY_TERMINAL: 'apple', OCEAN_APPLEPAY_SECURE_CODE: 'apple-code', OCEAN_APPLEPAY_MODE: 'hosted',
      OCEAN_KLARNA_ENABLED: 'true', WOO_KLARNA_ACCOUNT: 'plan', WOO_KLARNA_TERMINAL: 'klarna', WOO_KLARNA_SECURE_CODE: 'klarna-code',
      OCEAN_AFTERPAY_ENABLED: 'true', WOO_AFTERPAY_ACCOUNT: 'plan', WOO_AFTERPAY_TERMINAL: 'afterpay', WOO_AFTERPAY_SECURE_CODE: 'afterpay-code' }
    const ocean = { enabled: true, threshold: 475, currency: 'usd' }
    const methods = ['pp_paypal_paypal', 'pp_oceanpayment_oceanpayment', 'pp_oceanpayment-applepay_oceanpayment']
      .map(id => ({ id, enabled: id !== 'pp_oceanpayment_oceanpayment', label: 'private-setting' }))
    await db.query("INSERT INTO d4u_content_record(id,key,payload) VALUES ('card-policy','settings:payments',$1)", [JSON.stringify({ methods, ocean })])
    const policy = async () => (await request(cardPath, 200)).payment_policy
    const on = { enabled: true }, off = { enabled: false }
    assert.deepEqual(await policy(), {
      methods: { paypal_ppcp: on, ocean_card: off, ocean_applepay: on, klarna: on, afterpay: on },
      ocean_embedded: { enabled: false, applepay_enabled: false, sandbox: false },
      applepay_hosted: true, ocean_sandbox: false, ocean: {...ocean,enabled:false}, installment_currencies: ['USD'], installment_countries: ['US'],
    })
    Object.assign(process.env, { PAYPAL_WEBHOOK_ID: '', OCEAN_APPLEPAY_SECURE_CODE: ' ', WOO_KLARNA_ACCOUNT: '', OCEAN_AFTERPAY_ENABLED: 'false' })
    assert.deepEqual((await policy()).methods, { paypal_ppcp: off, ocean_card: off, ocean_applepay: off, klarna: off, afterpay: off })
    await db.query("DELETE FROM d4u_content_record WHERE id='card-policy'")
    Object.assign(process.env, { OCEAN_ENVIRONMENT: 'sandbox', OCEAN_APPLEPAY_MODE: 'embedded', WOO_KLARNA_ACCOUNT: 'plan', OCEAN_AFTERPAY_ENABLED: 'true' })
    const sandbox = await policy()
    const depositPolicy = await request('/store/payment-policy',200)
    assert.deepEqual(depositPolicy.ocean_embedded, sandbox.ocean_embedded)
    assert.equal(depositPolicy.ocean.enabled,false)
    assert.doesNotMatch(JSON.stringify(depositPolicy), /card-code|apple-code|secure_code|public-fixture|public_key|merchant/)
    assert.equal(sandbox.applepay_hosted, false)
    assert.equal(sandbox.ocean_sandbox, true)
    assert.deepEqual(sandbox.ocean_embedded, { enabled:true, applepay_enabled:false, sandbox:true })
    assert.doesNotMatch(JSON.stringify(await request(cardPath,200)),/card-code|apple-code|secure_code|public-fixture|public_key|merchant/)
    process.env.OCEAN_APPLEPAY_SECURE_CODE = 'apple-code'
    delete process.env.OCEAN_PUBLIC_KEY
    assert.deepEqual((await request('/store/payment-policy',200)).ocean_embedded,
      { enabled:false, applepay_enabled:true, sandbox:true })
    assert.deepEqual((await policy()).ocean_embedded, { enabled:false, applepay_enabled:true, sandbox:true })
    process.env.OCEAN_PUBLIC_KEY = 'public-fixture'
    process.env.OCEAN_SECURE_CODE = ' '
    assert.equal((await policy()).ocean_embedded.enabled,false)
    assert.deepEqual(sandbox.methods, { paypal_ppcp: off, ocean_card: on, ocean_applepay: off, klarna: off, afterpay: off })
  } finally { process.env = env }
  const start = (path: string, body: Row) => request(path + '/payment-intents', 201, undefined, body)
  const paypalBody = { payment_provider: 'paypal_ppcp', idempotency_key: 'return-paypal', return_path: '/pay/callback?target=card&ref=client' }
  const session = await start(cardPath, paypalBody)
  assert.match(session.return_ref, /^rt_[A-Za-z0-9_-]{43}$/)
  assert.equal((await start(cardPath, paypalBody)).return_ref, session.return_ref)
  const pp = psp.orders.get(session.session.order_id)!
  assert.equal(new URL(pp.payment_source.paypal.experience_context.return_url).search, '?target=card&ref=' + session.return_ref)
  const confirm = (body: Row, status = 200) => request(store + '/returns/confirm', status, undefined, body)
  await confirm({ return_ref: 'rt_' + 'A'.repeat(43) }, 404)
  await confirm({ return_ref: 'malformed' }, 404)
  await confirm({ return_ref: session.return_ref, amount_cents: 1 }, 400)
  await confirm({ return_ref: session.return_ref, provider_token: 'wrong' }, 422)
  pp.status = 'CREATED'
  const pending = await confirm({ return_ref: session.return_ref, provider_token: pp.id })
  assert.equal(pending.status,'pending')
  assert.equal(pending.can_request_cancel,true)
  const probe = (await request(cardPath,200)).pending_attempt
  assert.match(probe.intent_id,/^probe_/)
  assert.ok(!JSON.stringify(probe).includes(session.id))
  const statusPath = cardPath+'/payment-intents/'+probe.intent_id+'/status'
  await request(statusPath,400,undefined,{provider_token:pp.id})
  assert.equal((await request(statusPath,200,undefined,{})).safe_to_retry,false)
  pp.status = 'APPROVED'
  assert.equal((await confirm({ return_ref: session.return_ref })).status, 'pending')
  const before = psp.operations.filter(x => x.endsWith('/capture')).length
  const reply = { return_ref: session.return_ref, provider_token: pp.id, payer_id: 'from-provider' }
  const parallel = await Promise.all([confirm(reply), confirm(reply)])
  assert.ok(parallel.some(s => s.status === 'settled'))
  const result = await confirm({ return_ref: session.return_ref })
  privateFields(result)
  const tranches = (await db.query('SELECT id FROM d4u_custom_payment_tranche WHERE payment_card_id=$1', [card.id])).rows
  assert.equal(tranches.length, 1)
  assert.equal(result.status_classification,'captured')
  assert.deepEqual({status:result.status,receipt:result.receipt}, { status: 'settled', receipt: { amount_cents: 320, currency_code: 'usd', masked_customer_email: 'o***@shop.test',
    tracking_purchases: [{ event_id: 'cst_pay_' + tranches[0].id, value_cents: 320, currency: 'USD', content_ids: [draft.sku] }],
    paid_at: result.receipt.paid_at, payment_method: 'paypal_ppcp', items: [{ order_no: draft.order_no, title: input.title, amount_cents: 320 }] } })
  assert.ok(Number.isFinite(Date.parse(result.receipt.paid_at)))
  assert.equal(psp.operations.filter(x => x.endsWith('/capture')).length - before, 1)
  assert.deepEqual((await request(cardPath, 200)).receipt, result.receipt)
  await request(cardPath + '/payment-intents', 409, undefined, { ...paypalBody, idempotency_key: 'again' })
  const deliveries = (await db.query('SELECT delivery_channel,payload_json FROM d4u_custom_outbox_event WHERE aggregate_id=$1', [card.id])).rows
  assert.equal(deliveries.length, 3)
  for (const delivery of deliveries) {
    if (delivery.delivery_channel === 'customer_email') {
      assert.doesNotMatch(JSON.stringify(delivery.payload_json), /crm_|dm-private|chat-private|agent-private|customer_id/)
    } else {
      for (const [key, value] of Object.entries(routing)) assert.equal(delivery.payload_json.payload[key], value)
    }
  }
  const oceanCard = await machine(cards, 201, { ...routing, items: [{ custom_order_id: more.id, amount_cents: 290 }] })
  const ocean = await start(store + '/' + oceanCard.access_token, { payment_provider: 'ocean_card', billing_address: billing, idempotency_key: 'return-ocean' })
  assert.equal(new URL(ocean.session.fields.backUrl).searchParams.get('ref'), ocean.return_ref)
  privateFields(ocean)
  const saved = (await db.query('SELECT * FROM d4u_custom_payment_intent WHERE id=$1', [ocean.id])).rows[0]
  assert.equal(saved.return_token_hash, createHash('sha256').update(ocean.return_ref).digest('hex'))
  assert.ok(!JSON.stringify(saved).includes(ocean.return_ref))
  assert.equal((await confirm({ return_ref: ocean.return_ref })).status, 'pending')
  psp.oceanOrders.set(ocean.intent_no, { ...ocean.session.fields, payment_id: 'declined', payment_results: '0', auth_status: '0' })
  assert.equal((await confirm({ return_ref: ocean.return_ref })).safe_to_retry,true)
  // A verified decline retires this attempt. Cross-WebView payment uses a fresh one.
  const retry = await start(store + '/' + oceanCard.access_token, { payment_provider: 'ocean_card', billing_address: billing, idempotency_key: 'retry-ocean' })
  psp.oceanOrders.set(retry.intent_no, { ...retry.session.fields, payment_id: 'ocean-cross-webview', payment_results: '1', auth_status: '0' })
  const verified = await confirm({ return_ref: retry.return_ref })
  assert.equal(verified.receipt.amount_cents, 290)
  assert.deepEqual(await confirm({ return_ref: retry.return_ref }), verified)
  assert.equal((await confirm({ return_ref: ocean.return_ref })).safe_to_retry,false)
  const offlineCard = await machine(cards, 201, { ...routing, items: [{ custom_order_id: more.id, amount_cents: 25 }] })
  const recordPath = cards + '/' + offlineCard.id + '/payments'
  const offline = { payment_provider: 'manual_recorded', payment_method: 'cash', idempotency_key: 'cash-receipt', note: 'Internal till note' }
  await request(recordPath, 403, 'employee', offline)
  const cash = await request(recordPath, 200, 'finance', offline)
  assert.deepEqual(await request(recordPath, 200, 'finance', offline), cash)
  const cashView = await request(store + '/' + offlineCard.access_token, 200)
  assert.equal(cashView.receipt.payment_method, 'cash')
  assert.ok(!JSON.stringify(cashView).includes(offline.note))
  const hookCard = await machine(cards, 201, { ...routing, items: [{ custom_order_id: more.id, amount_cents: 270 }] })
  const hookIntent = await start(store + '/' + hookCard.access_token, { ...paypalBody, idempotency_key: 'webhook-first' })
  const hook = psp.paypalNotice(hookIntent.session.order_id)
  const ack = await fetch(base + '/hooks/payment/paypal_paypal', { method: 'POST',
    headers: { 'content-type': 'application/json', ...hook.headers }, body: JSON.stringify(hook.body) })
  assert.equal(ack.status, 200)
  const completed = await confirm({ return_ref: hookIntent.return_ref })
  assert.equal(completed.status, 'settled')
  assert.deepEqual(completed.receipt, (await request(store + '/' + hookCard.access_token, 200)).receipt)
  assert.equal((await db.query('SELECT id FROM d4u_custom_payment_tranche WHERE payment_card_id=$1', [hookCard.id])).rows.length, 1)
  const fresh = await request(admin + '/drafts', 201, 'employee', { customer_id: 'cus_a', customer_email: 'a@example.test', product_total_cents: 4000 })
  const personal = await request('/store/custom-orders/' + fresh.id + '/payment-intents', 201, 'cus_a', {
    idempotency_key: 'single-return', amount_cents: 30, payment_provider: 'paypal_ppcp' })
  assert.equal((await confirm({ return_ref: personal.return_ref, provider_token: personal.session.order_id }, 401)).code, 'AUTH_REQUIRED')
  assert.equal((await db.query('SELECT id FROM d4u_custom_payment_tranche WHERE custom_order_id=$1', [fresh.id])).rows.length, 0)
  let limited = false
  for (let i = 0; i <= 30; i++) {
    const response = await fetch(base + store + '/returns/confirm', { method: 'POST',
      headers: { 'x-publishable-api-key': 'pk_test', 'content-type': 'application/json' }, body: '{"return_ref":"absent"}' })
    const body = await response.json() as Row
    if (response.status === 429) {
      assert.equal(body.code, 'RATE_LIMITED')
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
      limited = true
      break
    }
    assert.equal(response.status, 404)
  }
  assert.equal(limited, true)
}
