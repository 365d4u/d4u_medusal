import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { Modules } from '@medusajs/framework/utils'
import { changeInvoicePaymentMethod, invoiceRecord } from '../src/lib/invoices'
import { database, seal } from '../src/modules/payment-shared/security'
import { readStorefrontPayPalEvidence } from '../src/modules/paypal/service'
import { PayPalClient, PayPalOrderRequestError } from '../src/modules/paypal/client'

const paypal = 'pp_paypal_paypal', klarna = 'pp_oceanpayment-klarna_oceanpayment'
const id = 'payses_463', secret = 'fixture-secret', expiry = 3 * 60 * 60 * 1000
const record = { display_id: 200463, order_id: 'order_463', token: 'a'.repeat(64), payment_collection_id: 'pc_463',
  payment_version: 3, payment_provider: paypal, amount: 25, currency_code: 'usd' }
const binding = { session_id: id, order_id: 'ORDER463', invoice_id: '200463', amount: '25.00', currency: 'USD' }
const privateText = 'First Last buyer@example.test +15550123 oauth-token fixture-secret'
const missing = () => Response.json({ name: 'RESOURCE_NOT_FOUND', message: privateText,
  details: [{ issue: 'INVALID_RESOURCE_ID', description: privateText }] }, { status: 404 })

test('Item 463 invoice PayPal retirement uses signed Orders v2 reads and live payment evidence', async t => {
  const env = { ...process.env }, url = 'postgres://invoice-paypal-expiry'
  Object.assign(process.env, { DATABASE_URL: url, COOKIE_SECRET: secret, PAYPAL_ENABLED: 'true',
    PAYPAL_ENVIRONMENT: 'sandbox', PAYPAL_CLIENT_ID: 'client-463', PAYPAL_CLIENT_SECRET: secret,
    OCEAN_ENABLED: 'true', OCEAN_ENVIRONMENT: 'production', OCEAN_KLARNA_ENABLED: 'true',
    WOO_KLARNA_ACCOUNT: 'fixture', WOO_KLARNA_TERMINAL: 'fixture', WOO_KLARNA_SECURE_CODE: secret })
  const pg = new PGlite(), pool = database(url)
  t.after(async () => { process.env = env; await pool.end(); await pg.close() })
  const query = async (sql: string, args?: any[]) => ({ ...await pg.query(sql, args), command: sql })
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'connect', async () => ({ query, release() {} }))
  await pg.exec(`
    CREATE TABLE "order"(id text, metadata jsonb, deleted_at timestamptz);
    INSERT INTO "order" VALUES ('order_463','{}',null);
    CREATE TABLE d4u_custom_order(medusa_order_id text);
    CREATE TABLE d4u_order_action(order_id text,business_env text,state text,action text,result jsonb);
    CREATE TABLE d4u_content_record(key text PRIMARY KEY,payload jsonb,deleted_at timestamptz,updated_at timestamptz);
    CREATE TABLE payment_collection(id text,authorized_amount numeric,captured_amount numeric,refunded_amount numeric,deleted_at timestamptz);
    INSERT INTO payment_collection VALUES ('pc_463',0,0,0,NULL);
    CREATE TABLE payment_session(id text PRIMARY KEY, payment_collection_id text, provider_id text, status text,
      amount numeric, currency_code text, data jsonb, created_at timestamptz, authorized_at timestamptz, deleted_at timestamptz);
    CREATE TABLE d4u_payment_gateway_evidence(session_id text,target_type text,target_ref text,allocation_status text,business_env text DEFAULT 'test');
    CREATE TABLE payment(id text,payment_collection_id text,data jsonb,captured_at timestamptz,deleted_at timestamptz);
    CREATE TABLE capture(payment_id text,deleted_at timestamptz);
  `)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const log: string[] = []
  const scope = { resolve(name: string) {
    if (name === Modules.LOCKING) return { execute(key: string, run: () => Promise<unknown>) {
      assert.equal(key, 'invoice-payment:pc_463')
      return run()
    } }
    if (name === 'logger') return { warn: (line: string) => log.push(line) }
    if (name === 'query') return { graph: async () => ({ data: [{ id: record.order_id, status: 'pending',
      display_id: record.display_id, items: [], total: 25, currency_code: 'usd', payment_collections: [{
        id: record.payment_collection_id, captured_amount: 0, payments: [],
        payment_sessions: (await pg.query('SELECT * FROM payment_session')).rows,
      }] }] }) }
    throw new Error('Unexpected service: ' + name)
  } }
  let respond: () => Response | Promise<Response> = missing
  let calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === 'https://api-m.sandbox.paypal.com/v1/oauth2/token')
      return Response.json({ access_token: 'oauth-token', expires_in: 3600 })
    calls.push(init.method + ' ' + url)
    return respond()
  })
  const getOrder = 'GET https://api-m.sandbox.paypal.com/v2/checkout/orders/ORDER463'
  async function reset(age: number | null = expiry, overrides = {}) {
    calls = []
    log.length = 0
    respond = missing
    await pg.exec('TRUNCATE d4u_content_record, payment_session, payment, capture, d4u_payment_gateway_evidence; UPDATE payment_collection SET captured_amount=0')
    await pg.query("INSERT INTO d4u_content_record(key,payload) VALUES ('invoice:200463',$1)", [record])
    const data = { invoice_number: record.display_id, invoice_payment_version: 3, binding, seal: seal(binding, secret),
      email: 'buyer@example.test', billing_address: { first_name: 'First', phone: '+15550123' }, ...overrides }
    await pg.query(`INSERT INTO payment_session VALUES ($1,'pc_463',$2,'pending',25,'usd',$3,$4,NULL,NULL)`,
      [id, paypal, data, age == null ? null : new Date(now - age)])
    return data
  }
  const change = () => changeInvoicePaymentMethod(scope, record, { payment_version: 3, provider_id: klarna })
  function warning(retired: boolean, status: number | null, code: string, name: string | null, age: number | null) {
    assert.equal(log.length, 1)
    assert.doesNotMatch(log[0], /@|First|Last|5550123|oauth-token|fixture-secret|client-463|ORDER463|INVALID_RESOURCE_ID|aaaaaaa/)
    assert.deepEqual(JSON.parse(log[0]), { event: 'invoice_selection_retirement', order_id: record.order_id,
      invoice_number: 200463, payment_version: 3, provider_id: paypal, session_id: id,
      session_age_seconds: age == null ? null : Math.floor(age / 1000), http_status: status,
      gateway_error_name: name, code, retired })
  }
  async function blocked(status: number | null, code: string, name: string | null = null,
    age: number | null = expiry, expected = [getOrder]) {
    await assert.rejects(change(), /Cancellation has not been confirmed/)
    assert.deepEqual(await invoiceRecord('200463'), record)
    assert.deepEqual(calls, expected)
    warning(false, status, code, name, age)
  }

  for (const age of [expiry, expiry + 3600000]) await t.test('a confirmed 404 switches at age ' + age, async () => {
    const data = await reset(age)
    if (age > expiry) respond = () => Response.json({ code: 'RESOURCE_NOT_FOUND' }, { status: 404 })
    const { invoice } = await change()
    assert.deepEqual(invoice.payment_choice, { provider_id: klarna, version: 4 })
    assert.deepEqual(calls, [getOrder])
    warning(true, 404, 'PAYPAL_EXPIRED', 'RESOURCE_NOT_FOUND', age)
    assert.deepEqual((await pg.query('SELECT status,data FROM payment_session')).rows, [{ status: 'pending', data }])
    await assert.rejects(change(), /changed in another page/)
    assert.deepEqual(calls, [getOrder])
  })
  for (const age of [expiry - 1, -1000, null]) await t.test('rejects 404 at age ' + age, async () => {
    await reset(age)
    await blocked(404, 'EXPIRY_AGE_UNCONFIRMED', 'RESOURCE_NOT_FOUND', age)
  })
  for (const status of ['APPROVED', 'COMPLETED']) for (const declined of [false, true]) {
    await t.test(status + ' stays blocked even with a declined capture: ' + declined, async () => {
      await reset()
      respond = () => Response.json({ id: binding.order_id, status, purchase_units: [{
        custom_id: id, invoice_id: '200463', amount: { currency_code: 'USD', value: '25.00' },
        payments: { captures: declined ? [{ status: 'DECLINED' }] : [] },
      }] })
      await blocked(200, 'PAYPAL_' + status)
    })
  }
  for (const [status, name] of [[500, 'INTERNAL_SERVER_ERROR'], [503, 'RESOURCE_NOT_FOUND'],
    [401, 'AUTHENTICATION_FAILURE'], [403, 'NOT_AUTHORIZED'], [404, 'NOT_AUTHORIZED']] as const) {
    await t.test('blocks HTTP ' + status + ' ' + name, async () => {
      await reset()
      respond = () => Response.json({ name, message: privateText }, { status })
      await blocked(status, 'UNVERIFIED_RESPONSE', name)
    })
  }
  await t.test('timeout cannot retire a session or log the transport message', async () => {
    await reset()
    respond = () => { throw new DOMException(privateText, 'TimeoutError') }
    await blocked(null, 'TIMEOUT')
  })
  for (const body of [null, [], { name: privateText }, { details: [{ issue: 'RESOURCE_NOT_FOUND' }] },
    { name: 'RESOURCE_NOT_FOUND', code: 'NOT_AUTHORIZED' }, { name: 'RESOURCE_NOT_FOUND', status: 'COMPLETED' },
    { name: 'RESOURCE_NOT_FOUND', details: [{ issue: 'PERMISSION_DENIED' }] },
    '<html>RESOURCE_NOT_FOUND</html>', '{"name":"RESOURCE_NOT_FOUND"']) {
    await t.test('rejects malformed or ambiguous 404 #' + JSON.stringify(body).length, async () => {
      await reset()
      respond = () => new Response(typeof body === 'string' ? body : JSON.stringify(body),
        { status: 404, headers: { 'Content-Type': 'application/json' } })
      await blocked(404, 'UNVERIFIED_RESPONSE')
    })
  }
  await t.test('rejects a non-JSON content type', async () => {
    await reset()
    respond = () => new Response('{"name":"RESOURCE_NOT_FOUND"}', { status: 404 })
    await blocked(404, 'UNVERIFIED_RESPONSE')
  })
  for (const [label, sql] of Object.entries({
    paypal: "INSERT INTO d4u_content_record(key,payload) VALUES ('paypal-receipt:payses_463','{}')",
    ocean: "INSERT INTO d4u_content_record(key,payload) VALUES ('ocean-receipt:payses_463','{}')",
    evidence: "INSERT INTO d4u_payment_gateway_evidence VALUES ('payses_463','invoice','elsewhere','resolved')",
    invoice: "INSERT INTO d4u_payment_gateway_evidence VALUES ('another','invoice','order_463','allocated')",
    captured: "INSERT INTO payment VALUES ('p','pc_463','{}',now(),NULL)",
    partial: "INSERT INTO payment VALUES ('p','pc_463','{}',NULL,NULL); INSERT INTO capture VALUES ('p',NULL)",
    collection: 'UPDATE payment_collection SET captured_amount=5',
    authorized: 'UPDATE payment_session SET authorized_at=now()',
    changed: "UPDATE payment_session SET status='authorized'",
    deleted: 'UPDATE payment_session SET deleted_at=now()',
    replaced: "UPDATE payment_session SET data=data||'{\"seal\":\"other\"}'::jsonb",
    version: "UPDATE payment_session SET data=data||'{\"invoice_payment_version\":4}'::jsonb",
    young: 'UPDATE payment_session SET created_at=now()',
  })) await t.test('rechecks ' + label + ' arriving during GET before changing version', async () => {
    await reset()
    respond = async () => { await pg.exec(sql); return missing() }
    await blocked(404, 'LOCAL_STATE_CONFLICT', 'RESOURCE_NOT_FOUND')
  })
  await t.test('a pending session with a failed receipt cannot skip retirement checks', async () => {
    await reset()
    await pg.query("INSERT INTO d4u_content_record(key,payload) VALUES ('paypal-receipt:payses_463',$1)", [{ status: 'failed' }])
    await blocked(null, 'LOCAL_PAYMENT_EVIDENCE', null, expiry, [])
  })
  await t.test('a wrong invoice or invalid seal cannot benefit from a missing order', async () => {
    await reset(expiry, { invoice_number: 200464 })
    await blocked(404, 'INVALID_INVOICE_BINDING', 'RESOURCE_NOT_FOUND')
    await reset(expiry, { seal: 'invalid' })
    await blocked(null, 'UNVERIFIED_RESPONSE', null, expiry, [])
  })
  await t.test('cart reads still throw and non-order 404s never qualify', async () => {
    const cart = { ...binding, invoice_id: undefined, attempt_ref: 'chk_cart' }
    await assert.rejects(readStorefrontPayPalEvidence({ binding: cart, seal: seal(cart, secret) }, id), PayPalOrderRequestError)
    const client = new PayPalClient(async url => String(url).endsWith('/token')
      ? Response.json({ access_token: 'token', expires_in: 3600 }) : missing())
    const options = { environment: 'sandbox', client_id: 'client', client_secret: secret }
    for (const [path, method] of [['/v2/checkout/orders/ORDER463/capture', 'POST'], ['/v2/checkout/orders/ORDER463', 'POST'],
      ['/v2/payments/captures/ORDER463', 'GET']]) {
      await assert.rejects(client.request(options, path, method), error => !(error instanceof PayPalOrderRequestError))
    }
  })
})
