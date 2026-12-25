import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCustomPaymentGateway } from '../src/adapters/custom-payment-gateway'
import { environmentConnections } from '../src/lib/payment-connections'
import { plans } from '../src/modules/oceanpayment/installments'
import { RESPONSE_FIELDS, signOceanHostedRequest } from '../src/modules/oceanpayment/protocol'
import { sha256 } from '../src/modules/payment-shared/security'
import { listFinancialRecords } from '../src/modules/customization/finance-queries'
import { listRefunds } from '../src/modules/customization/workbench-queries'
import type { Row } from '../src/modules/customization/store'
import { confirmCustomWebhook, confirmPaymentReturn, createPaymentIntent, getIntent, recoverCapturedIntents } from '../src/workflows/customization/intents'
import { refundOrder, refundUnallocatedIntent } from '../src/workflows/customization/refunds'
import { billing } from './custom-gateway-fixture'
import { finance, fixture } from './customization-fixture'

const holder = { type: 'card' as const, id: 'holder' }
const storefront = 'https://store.example.test', backend = 'https://api.example.test'
const secure = 'https://secure.oceanpayment.com'

for (const plan of plans) test(plan.method + ' card checkout binds the trade, terminal, allocation and original refund', async t => {
  const { rt, pg, draft, card } = await fixture()
  t.after(() => pg.close())
  const env = process.env
  t.after(() => { process.env = env })
  const provider = plan.method.toLowerCase(), flag = 'OCEAN_' + plan.method.toUpperCase() + '_ENABLED'
  const account = 'account-' + provider, terminal = 'terminal-' + provider, code = 'private-' + provider
  process.env = { ...env, COOKIE_SECRET: 'fixture-secret', [flag]: 'true', [plan.prefix + '_ACCOUNT']: account,
    [plan.prefix + '_TERMINAL']: terminal, [plan.prefix + '_SECURE_CODE']: code }
  const config = environmentConnections({ OCEAN_ENABLED: 'true', OCEAN_ENVIRONMENT: 'production',
    OCEAN_ACCOUNT: 'card', OCEAN_TERMINAL: 'card', OCEAN_SECURE_CODE: 'card-code' })
  config.revision = provider === 'klarna' ? 0 : 2
  const trades = new Map<string, Row>()
  const routes: string[] = []
  let authStatus = '0', lostClose = false
  let duringClose: (()=>Promise<void>) | undefined
  let queryResult = '-1', wrongTrade = false, invalidRedirect = false
  const response = (fields: Row, query = false) => {
    const signValue = sha256(Object.values(fields).join('') + code)
    const tags = Object.entries({ ...fields, signValue }).map(([k,v]) => '<' + k + '>' + v + '</' + k + '>').join('')
    return new Response('<response>' + (query ? '<paymentInfo>' + tags + '</paymentInfo>' : tags) + '</response>')
  }
  const transport: typeof fetch = async (url, init) => {
    const { origin, pathname } = new URL(String(url))
    routes.push(pathname)
    const f = Object.fromEntries(new URLSearchParams(String(init?.body)))
    assert.equal(f.account, account)
    assert.equal(f.terminal, terminal)
    assert.equal(origin, pathname.startsWith('/gateway/') ? secure : 'https://query.oceanpayment.com')
    const order_number = f.order_number
    const payment_id = 'trade-' + order_number
    if (pathname === '/gateway/service/sendTrade') {
      assert.equal(f.signValue, signOceanHostedRequest(f, code))
      trades.set(order_number, f)
      return response({ account, terminal, order_number, order_currency: 'USD', order_amount: f.order_amount, order_notes: '',
        payment_id, pay_url: invalidRedirect ? 'https://other.test/pay' : secure + '/pay', pay_results: '1', pay_details: 'ok' })
    }
    if (pathname === '/service/check/normal') {
      assert.equal(f.signValue, sha256(account + terminal + order_number + code))
      return response({ account, terminal, order_number, order_currency: 'USD', order_amount: trades.get(order_number)!.order_amount,
        order_sourceUrl: '', payment_id: queryResult==='2' ? '' : wrongTrade ? 'other' : payment_id, payment_results: queryResult, payment_dateTime: '', auth_status: authStatus }, true)
    }
    if (pathname === '/gateway/service/auth') {
      assert.equal(f.payment_id, payment_id)
      assert.equal(f.signValue, sha256(account + terminal + payment_id + order_number + '4' + code))
      if (lostClose) throw new Error('Reply lost')
      await duringClose?.()
      return response({ account, terminal, payment_id, order_number, payment_status: '1', payment_details: '80103:closed' })
    }
    const refund_number = f.refund_number, refund_id = 'refund-' + refund_number
    if (pathname === '/service/applyRefund') {
      assert.ok(trades.has(f.payment_id.slice(6)))
      assert.equal(f.signValue, sha256(account + terminal + f.payment_id + refund_number + f.refund_type + f.refund_amount + f.refund_description + code))
      return response({ account, terminal, payment_id: f.payment_id, refund_id, refund_number, refund_results: '02', refund_description: 'accepted' })
    }
    assert.equal(pathname, '/service/queryRefund')
    return response({ account, terminal, refund_id, refund_number, refund_check: '00', refund_description: 'refunded' })
  }
  delete rt.gateway
  rt.intentGateway = createCustomPaymentGateway({ transport, storefront, backend, connections: async () => config,
    assertEnabled: async id => assert.equal(id, plan.id) })
  const a = await draft(), b = await draft()
  const issued = await card([{ custom_order_id: a.id, label: 'Ring deposit', amount_cents: 501 },
    { custom_order_id: b.id, label: 'Excluded', amount_cents: 123 }])
  const start = (key: string, address: Row = billing) => createPaymentIntent(rt, {
    actor: holder, id: issued.access_token, ip: '192.0.2.1', body: { payment_provider: provider, idempotency_key: key,
      selected_order_ids: [a.id], billing_address: address, return_path: '/pay/callback?target=card' },
  })
  const confirm = (return_ref: string | undefined, cancelled = false) => confirmPaymentReturn(rt, { actor: holder, body: { return_ref, cancelled } })
  for (const change of [{ country_code: 'CA' }, { province: '' }, { email: '' }, { phone: '' }])
    await assert.rejects(start('invalid', { ...billing, ...change }), { code: 'INVALID_INTENT' })
  await pg.query("UPDATE d4u_custom_payment_card SET currency_code='cad' WHERE id=$1", [issued.id])
  await assert.rejects(start('invalid'), { code: 'INVALID_INTENT' })
  await pg.query("UPDATE d4u_custom_payment_card SET currency_code='usd' WHERE id=$1", [issued.id])
  process.env[flag] = 'false'
  await assert.rejects(start('disabled'), { code: 'PROVIDER_DISABLED' })
  process.env[flag] = 'true'
  config.ocean.environment = 'sandbox'
  await assert.rejects(start('sandbox'), { code: 'PROVIDER_DISABLED' })
  config.ocean.environment = 'production'
  rt.oceanPolicy = async () => ({ enabled: true, threshold: 5.01, currency: 'usd' })
  assert.equal(routes.length, 0)
  const {email,...payer} = billing
  const address = {...payer,city:'New York',postal_code:'10001'}
  const recipient = {...address,first_name:'Recipient',address_1:'2 Real Road',city:'Toronto',province:'ON',
    country_code:'CA',postal_code:'M5V 2T6',phone:'4161234567'}
  const separate = () => createPaymentIntent(rt,{actor:holder,id:issued.access_token,ip:'192.0.2.1',body:{
    payment_provider:provider,idempotency_key:'separate',selected_order_ids:[a.id],
    contact_version:1,email,same_address:false,billing_address:address,shipping_address:recipient,
  }})
  const createSession=rt.intentGateway.createSession
  rt.intentGateway.createSession=async()=>{ throw new Error('pre-dispatch failure') }
  await assert.rejects(separate(),{code:'SESSION_FAILED'})
  rt.intentGateway.createSession=createSession
  assert.equal(routes.length,0)
  assert.equal((await pg.query<Row>('SELECT failure_code FROM d4u_custom_payment_intent WHERE payment_card_id=$1',[issued.id])).rows[0].failure_code,'SESSION_LOCAL_FAILED')
  const v1=await separate()
  const outbound = trades.get(v1.intent_no)!
  assert.deepEqual([outbound.billing_firstName,outbound.billing_email,outbound.billing_country,outbound.billing_address,
    outbound.ship_firstName,outbound.ship_country,outbound.ship_addr,outbound.ship_city,outbound.ship_phone,outbound.ship_zip],
    ['Ada',email,'US',address.address_1,'Recipient','CA',recipient.address_1,'Toronto',recipient.phone,recipient.postal_code])
  assert.equal((await pg.query<Row>('SELECT provider_id FROM d4u_payment_contact WHERE session_id=$1',[v1.intent_no])).rows[0].provider_id,provider)
  assert.equal((await confirm(v1.return_ref,true)).safe_to_retry,true)
  routes.length=0
  invalidRedirect = true
  const other = await card([{custom_order_id:(await draft()).id,amount_cents:501}])
  await assert.rejects(createPaymentIntent(rt,{actor:holder,id:other.access_token,ip:'192.0.2.1',
    body:{payment_provider:provider,idempotency_key:'invalid-url',billing_address:billing}}), { code: 'SESSION_FAILED' })
  invalidRedirect = false
  const newTrade = async (key:string) => {
    const fresh=await card([{custom_order_id:(await draft()).id,amount_cents:501}])
    return createPaymentIntent(rt,{actor:holder,id:fresh.access_token,ip:'192.0.2.1',
      body:{payment_provider:provider,idempotency_key:key,billing_address:billing}})
  }
  if (plan.method === 'Afterpay') {
    const closed = await newTrade('customer-cancel')
    const body: Row = { ...trades.get(closed.intent_no), payment_id: 'trade-' + closed.intent_no,
      notice_type: 'transaction', response_type: '1', payment_status: '0', payment_authType: '0',
      payment_details: '80101:Customer canceled transaction' }
    body.signValue = sha256(RESPONSE_FIELDS.map(k => body[k] ?? '').join('') + code)
    await confirmCustomWebhook(rt, 'ocean', closed.intent_no, { body, headers: {} })
    queryResult = '0'
    const result = await confirm(closed.return_ref)
    assert.equal(result.status, 'cancelled')
    assert.equal(result.safe_to_retry, true)
  }
  const absent=await newTrade('absent')
  queryResult='2'
  assert.equal((await confirm(absent.return_ref,true)).safe_to_retry,true)
  const approved=await newTrade('approved')
  queryResult='1'
  authStatus='1'
  assert.equal((await confirm(approved.return_ref,true)).can_request_cancel,false)
  queryResult='-1'
  authStatus='0'
  assert.equal((await confirm(approved.return_ref,true)).safe_to_retry,false)
  assert.ok(!routes.includes('/gateway/service/auth'))
  // A lost close response retains the existing trade until an authoritative recheck.
  const lost=await newTrade('lost')
  lostClose=true
  assert.equal((await confirm(lost.return_ref,true)).safe_to_retry,false)
  assert.equal(routes.filter(p=>p==='/gateway/service/auth').length,1)
  lostClose=false
  queryResult='14'
  const racing=await newTrade('race')
  duringClose=async()=>{
    const body:Row={...trades.get(racing.intent_no),payment_id:'trade-'+racing.intent_no,
      notice_type:'transaction',response_type:'1',payment_status:'1',payment_authType:'0'}
    body.signValue=sha256(RESPONSE_FIELDS.map(k=>body[k]??'').join('')+code)
    await confirmCustomWebhook(rt,'ocean',racing.intent_no,{body,headers:{}})
  }
  assert.equal((await confirm(racing.return_ref,true)).status,'settled')
  duringClose=undefined
  routes.length=0
  queryResult='-1'
  const cancelled = await start('cancel')
  await pg.query("UPDATE d4u_custom_payment_intent SET expires_at=now()-interval '10 hours 12 minutes' WHERE id=$1",[cancelled.id])
  await recoverCapturedIntents(rt)
  assert.equal((await getIntent(pg,cancelled.id)).gateway_session_json!.recovery!.rounds,1)
  assert.equal((await confirm(cancelled.return_ref)).can_request_cancel,true)
  wrongTrade = true
  assert.equal((await confirm(cancelled.return_ref, true)).status_classification,'gateway_or_sig_error')
  assert.ok(!routes.includes('/gateway/service/auth'))
  wrongTrade = false
  assert.equal((await confirm(cancelled.return_ref, true)).safe_to_retry,true)
  assert.ok(routes.includes('/gateway/service/auth'))
  const before = routes.length
  const attempts = await Promise.allSettled([start('new'), start('new')])
  const first = attempts.find(result => result.status === 'fulfilled')
  assert.ok(first && first.status === 'fulfilled')
  const intent = first.value
  for (const result of attempts) {
    if (result.status === 'rejected') assert.equal(result.reason.code, 'SESSION_NOT_READY')
    else assert.equal(result.value.id, intent.id)
  }
  assert.deepEqual(routes.slice(before), ['/gateway/service/sendTrade'])
  assert.equal(intent.payment_provider, provider)
  assert.deepEqual(intent.session, { mode: 'installment', kind: 'ocean_redirect', method: plan.method, sandbox: false, approval_url: secure + '/pay' })
  const issuedCount = routes.length
  assert.deepEqual(await start('new'), intent)
  assert.equal(routes.length, issuedCount)
  const order = trades.get(intent.intent_no)!
  assert.deepEqual([order.methods, order.order_currency, order.order_amount, order.billing_country, order.billing_email, order.ship_email,
    order.ship_phone, order.ship_country, order.pay_website, order.pages, order.productName, order.productPrice],
    [plan.method, 'USD', '5.01', 'US', billing.email, billing.email, billing.phone, 'US', storefront + '/', '0', 'Ring deposit', '5.01'])
  assert.equal(JSON.parse(order.itemList)[0].total_amount, '5.01')
  assert.equal(order.backUrl, storefront + '/pay/callback?target=card&ref=' + intent.return_ref)
  assert.equal(order.noticeUrl, backend + '/webhooks/oceanpayment')
  const saved = await getIntent(pg, intent.id)
  assert.equal(saved.payment_mode, 'installment')
  assert.equal(saved.provider_session_id, 'trade-' + intent.intent_no)
  assert.ok(!JSON.stringify(saved).includes(code))
  authStatus = '1'
  await assert.rejects(start('concurrent'),{code:'PAYMENT_PENDING'})
  authStatus = '0'
  const second = cancelled // A late sale from the first, closed trade still needs a refund.
  process.env[flag] = 'false'
  process.env[plan.prefix + '_SECURE_CODE'] = 'rotated'
  const notify = (no: string, change: Row = {}) => {
    const body: Row = { ...trades.get(no), payment_id: 'trade-' + no, notice_type: 'transaction', response_type: '1',
      payment_status: '1', payment_authType: '0', ...change }
    body.signValue = sha256(RESPONSE_FIELDS.map(k => body[k] ?? '').join('') + code)
    return confirmCustomWebhook(rt, 'ocean', no, { body, headers: {} })
  }
  await assert.rejects(confirmCustomWebhook(rt, 'ocean', intent.intent_no, { body: { ...order, signValue: 'forged' }, headers: {} }),
    { code: 'UNVERIFIED_PAYMENT' })
  for (const change of [{ methods: 'Credit Card' }, { payment_id: 'other' }, { response_type: '0' }, { order_amount: '0.01' }, { terminal: 'card' }])
    await assert.rejects(notify(intent.intent_no, change), { code: 'UNVERIFIED_PAYMENT' })
  await assert.rejects(notify(intent.intent_no, { payment_status:'-1',payment_authType:'1',payment_details:'80000:Approved' }), { code: 'PAYMENT_PENDING' })
  queryResult = '1'
  wrongTrade = true
  assert.equal((await confirm(intent.return_ref)).status_classification,'gateway_or_sig_error')
  wrongTrade = false
  if (provider === 'klarna') {
    await pg.query("UPDATE d4u_custom_payment_intent SET status='expired',expires_at=now()-interval '4 hours' WHERE id=$1",[intent.id])
    await pg.query("UPDATE d4u_custom_payment_card SET status='expired',expires_at=now()-interval '4 hours' WHERE id=$1",[issued.id])
    await notify(intent.intent_no,{payment_authType:'1',payment_dateTime:'2026-12-24 15:25:00'})
    assert.equal(new Date((await getIntent(pg,intent.id)).captured_at!).toISOString(),'2026-12-24T07:25:00.000Z')
  }
  const result = await confirm(intent.return_ref)
  assert.ok(result.status === 'settled')
  assert.equal(result.receipt.payment_method, provider)
  await notify(intent.intent_no)
  const { rows } = await pg.query<Row>('SELECT * FROM d4u_custom_payment_tranche WHERE payment_card_id=$1', [issued.id])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].provider, provider)
  assert.equal(rows[0].metadata_json.details.installment.bnpl_provider, provider)
  const refund = () => refundOrder(rt, { actor: finance, id: a.id,
    body: { idempotency_key: 'part', tranche_id: rows[0].id, amount_cents: 100, reason: 'adjustment' } })
  assert.equal((await refund()).status, 'pending')
  assert.equal((await refund()).status, 'succeeded')
  await assert.rejects(notify(second.intent_no), { code: 'UNALLOCATED_NEEDS_REFUND' })
  const reverse = () => refundUnallocatedIntent(rt, { actor: finance, id: second.id,
    body: { idempotency_key: 'extra', amount_cents: 501, reason: 'duplicate' } })
  assert.equal((await reverse()).status, 'pending')
  assert.equal((await reverse()).status, 'succeeded')
  assert.deepEqual((await pg.query('SELECT gateway_family,allocation_status FROM d4u_payment_gateway_evidence WHERE session_id=$1',
    [second.intent_no])).rows, [{ gateway_family: 'ocean', allocation_status: 'resolved' }])
  const query = { actor: finance, body: {} }
  const refunds = await listRefunds(rt, query)
  assert.deepEqual(refunds.refunds.map(r => [r.provider, r.provider_family]), [[provider,'ocean'], [provider,'ocean']])
  const intents = await listFinancialRecords('payment_intents')(rt, query)
  assert.ok(intents.payment_intents.every(i => i.payment_provider === provider))
})
