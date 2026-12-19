import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { database, seal, sha256 } from '../src/modules/payment-shared/security'
import { configuredPaymentOptions, decryptConnections, encryptConnections, environmentConnections, paymentConnections, redactConnections, savePaymentConnections, validateConnections } from '../src/lib/payment-connections'
import { checkoutPaymentSettings } from '../src/lib/store-management'
import { allowsStaffRequest } from '../src/lib/staff-access'
import PayPalProvider from '../src/modules/paypal/service'
import OceanPaymentProvider, { OceanApplePayProvider } from '../src/modules/oceanpayment/service'
import { RESPONSE_FIELDS, signRequest } from '../src/modules/oceanpayment/protocol'

const env = { DATABASE_URL: 'postgres://payment-connections-fixture', COOKIE_SECRET: 'fixture-encryption-key', PAYPAL_ENABLED: 'true', PAYPAL_CLIENT_ID: 'app-old', PAYPAL_CLIENT_SECRET: 'paypal-old-secret', PAYPAL_WEBHOOK_ID: 'webhook-old', PAYPAL_ENVIRONMENT: 'sandbox', OCEAN_ENABLED: 'true', OCEAN_ACCOUNT: '123456', OCEAN_TERMINAL: 'card-old', OCEAN_SECURE_CODE: 'ocean-old-secret', OCEAN_PUBLIC_KEY: 'public-old', OCEAN_ENVIRONMENT: 'sandbox', APPLEPAY_ENABLED: 'true', OCEAN_APPLEPAY_TERMINAL: 'apple-old', OCEAN_APPLEPAY_SECURE_CODE: 'apple-old-secret' }
const options = { database_url: env.DATABASE_URL, session_secret: env.COOKIE_SECRET, runtime_config: true, storefront_url: 'https://store.example.invalid', backend_url: 'https://api.example.invalid' }
const initiation = { amount: 12.3, currency_code: 'usd', data: { session_id: 'payses_fixture', ip_address: '192.0.2.10', email: 'test@example.invalid', billing_address: { first_name: 'Test', last_name: 'Buyer', address_1: 'Example Street', phone: '0000000000', country_code: 'us' } } }

test('Payment secrets are authenticated ciphertext, write-only, and empty edits preserve them', () => {
  const saved = environmentConnections(env), encrypted = encryptConnections(saved, env.COOKIE_SECRET)
  assert.deepEqual(decryptConnections(encrypted, env.COOKIE_SECRET), saved)
  for (const value of [encrypted, redactConnections(saved)]) for (const secret of [env.PAYPAL_CLIENT_SECRET, env.OCEAN_SECURE_CODE, env.OCEAN_APPLEPAY_SECURE_CODE]) assert.ok(!JSON.stringify(value).includes(secret))
  assert.throws(() => decryptConnections({ ...encrypted, revision: 3 }, env.COOKIE_SECRET), /decrypt/)
  assert.throws(() => decryptConnections(encrypted, 'wrong-key'), /decrypt/)
  const draft = { ...redactConnections(saved), paypal: { ...redactConnections(saved).paypal, client_secret: '' } }
  assert.equal(validateConnections(draft, saved).paypal.client_secret, env.PAYPAL_CLIENT_SECRET)
  assert.throws(() => validateConnections({ ...draft, revision: 99 }, saved), /changed/)
  assert.throws(() => validateConnections({ ...draft, paypal: { ...draft.paypal, environment: 'live' } }, saved), /Sandbox/)
  assert.throws(() => validateConnections({ ...draft, paypal: { ...draft.paypal, client_id: '' } }, saved), /credentials/)
  assert.throws(() => validateConnections({ ...draft, ocean: { ...draft.ocean, account: '' } }, saved), /credentials/)
})

test('Payment connection edits require full administration while page viewers get redacted reads', () => {
  const viewer = { enabled: true, super_admin: false, pages: ['store-settings'], create_invoices: false, manage_payment_limit: false }
  const route = '/admin/store-management/payment-connections'
  assert.equal(allowsStaffRequest(viewer, 'GET', route), true)
  assert.equal(allowsStaffRequest(viewer, 'POST', route), false)
  assert.equal(allowsStaffRequest({ ...viewer, pages: ['invoices'] }, 'GET', route), false)
  assert.equal(allowsStaffRequest({ ...viewer, super_admin: true }, 'POST', route), true)
})

test('Persisted configuration changes preserve original sessions, provider isolation and late receipts', async t => {
  const previous = { ...process.env }; Object.assign(process.env, env)
  const pg = new PGlite(), pool = database(env.DATABASE_URL)
  await pg.exec(`CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz); CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL; CREATE TABLE payment_session(id text,amount numeric,currency_code text,provider_id text,data jsonb,deleted_at timestamptz);`)
  const query = async (sql: string, args?: any[]) => sql.includes('pg_advisory_xact_lock') || sql.includes('SELECT i.quantity') ? { rows: [] } : pg.query(sql, args)
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'connect', async () => ({ query, release() {} }))
  try {
    const paypal = new PayPalProvider({}, { ...options, client_id: '', client_secret: '', webhook_id: '', environment: 'sandbox' })
    const ocean = new OceanPaymentProvider({}, { ...options, account: '', terminal: '', secure_code: '', environment: 'sandbox' })
    const apple = new OceanApplePayProvider({}, { ...options, account: '', terminal: '', secure_code: '', environment: 'sandbox' })
    const calls: any[] = []
    t.mock.method(globalThis, 'fetch', async (url: any, init: any) => {
      calls.push({ url, init })
      if (String(url).endsWith('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: String(init.headers.Authorization).includes(Buffer.from('app-old:').toString('base64').slice(0,5)) ? 'token' : 'new-token', expires_in: 3600 }))
      if (String(url).includes('verify-webhook-signature')) return new Response(JSON.stringify({ verification_status: 'SUCCESS' }))
      if (init.method === 'POST') return new Response(JSON.stringify({ id: 'order_fixture', links: [{ rel: 'approve', href: 'https://paypal.invalid/approve' }] }))
      const amount = { value: '12.30', currency_code: 'USD' }
      return new Response(JSON.stringify({ id: 'order_fixture', status: 'COMPLETED', purchase_units: [{ custom_id: 'payses_fixture', amount, payments: { captures: [{ id: 'capture_fixture', status: 'COMPLETED', amount }] } }] }))
    })
    const oldPayPal = await paypal.initiatePayment(initiation)
    const oldCard = await ocean.initiatePayment(initiation)
    assert.equal((oldPayPal.data!.binding as any).config_revision, '0')
    assert.equal((oldCard.data!.fields as any).terminal, 'card-old')
    const old = await paymentConnections()
    const first = await savePaymentConnections({ ...old, paypal: { ...old.paypal, app_name: 'Medusa Live', client_id: 'app-new', client_secret: 'paypal-new-secret', webhook_id: 'webhook-new', environment: 'production' }, ocean: { ...old.ocean, terminal: 'card-new', secure_code: 'ocean-new-secret', environment: 'production' }, applepay: { ...old.applepay, terminal: 'apple-new', secure_code: 'apple-new-secret' } }, 'user_admin')
    assert.equal(first.revision, 1)
    await assert.rejects(savePaymentConnections(old, 'user_admin'), /changed/)
    const raw = JSON.stringify((await pg.query('SELECT payload FROM d4u_content_record')).rows)
    for (const secret of ['paypal-new-secret', 'ocean-new-secret', 'apple-new-secret', env.PAYPAL_CLIENT_SECRET]) assert.ok(!raw.includes(secret))
    assert.equal((await paymentConnections()).paypal.client_id, 'app-new')
    assert.equal((await paymentConnections(undefined, 0)).paypal.client_id, 'app-old')
    // A new provider instance after restart reads the same persisted version.
    const restarted = new OceanPaymentProvider({}, { ...options, account: '', terminal: '', secure_code: '', environment: 'sandbox' })
    const [newCard, newApple] = await Promise.all([restarted.initiatePayment(initiation), apple.initiatePayment(initiation)])
    assert.equal((newCard.data!.fields as any).terminal, 'card-new'); assert.equal(newCard.data!.sandbox, false)
    assert.equal((newApple.data!.fields as any).terminal, 'apple-new')
    assert.equal((newApple.data!.fields as any).signValue, signRequest(newApple.data!.fields as any, 'apple-new-secret'))
    await paypal.initiatePayment(initiation)
    await paypal.getPaymentStatus({ data: oldPayPal.data })
    const authCalls = calls.filter(c => c.url.endsWith('/v1/oauth2/token'))
    assert.equal(authCalls.length, 2)
    assert.equal(authCalls[0].init.headers.Authorization, 'Basic ' + Buffer.from('app-old:paypal-old-secret').toString('base64'))
    assert.equal(authCalls[1].init.headers.Authorization, 'Basic ' + Buffer.from('app-new:paypal-new-secret').toString('base64'))
    assert.ok(calls.at(-1).url.startsWith('https://api-m.sandbox.paypal.com/'))
    // Tampering cannot choose another encrypted configuration version.
    const tampered = { ...oldCard.data, binding: { ...(oldCard.data!.binding as any), config_revision: '1' } }
    await assert.rejects(configuredPaymentOptions('ocean', options, tampered), /binding/)
    await assert.rejects(paymentConnections(undefined, 99), /unavailable/)
    const legacyBinding = { session_id: 'payses_fixture', amount: '12.30', currency: 'USD', method: 'Credit Card' }
    const legacyData = { binding: legacyBinding, seal: seal(legacyBinding, env.COOKIE_SECRET) }
    assert.equal((await configuredPaymentOptions('ocean', { ...options, terminal: '' }, legacyData)).terminal, 'card-old')
    // Disabling new payments must never disable reconciliation of existing ones.
    const current = await paymentConnections()
    await savePaymentConnections({ ...current, paypal: { ...current.paypal, enabled: false }, ocean: { ...current.ocean, enabled: false }, applepay: { ...current.applepay, enabled: false } }, 'user_admin')
    await assert.rejects(paypal.initiatePayment(initiation), /disabled/)
    await assert.rejects(ocean.initiatePayment(initiation), /disabled/)
    await assert.rejects(apple.initiatePayment(initiation), /disabled/)
    const publicSettings = await checkoutPaymentSettings()
    assert.ok(publicSettings.methods.every((method: any) => !method.enabled))
    assert.ok(!JSON.stringify(publicSettings).includes('client_secret'))
    const receipt: any = { account: env.OCEAN_ACCOUNT, terminal: 'card-old', order_number: 'payses_fixture', order_currency: 'USD', order_amount: '12.30', order_notes: '', card_number: '411111***1111', payment_id: 'receipt_fixture', payment_authType: '0', payment_status: '1', payment_details: 'Success', payment_risk: '' }
    receipt.signValue = sha256(RESPONSE_FIELDS.map(key => receipt[key]).join('') + env.OCEAN_SECURE_CODE)
    await pg.query('INSERT INTO payment_session VALUES($1,$2,$3,$4,$5,NULL)', ['payses_fixture', 12.3, 'usd', 'pp_oceanpayment_oceanpayment', JSON.stringify(oldCard.data)])
    assert.equal((await ocean.getWebhookActionAndData({ data: receipt, rawData: '', headers: {} })).action, 'captured')
    assert.equal((await ocean.getPaymentStatus({ data: oldCard.data })).status, 'captured')
    await pg.query('UPDATE payment_session SET provider_id=$1,data=$2', ['pp_paypal_paypal', JSON.stringify(oldPayPal.data)])
    const webhook = { headers: {}, rawData: '', data: { event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { custom_id: 'payses_fixture', id: 'capture_fixture', amount: { value: '12.30', currency_code: 'USD' } } } }
    assert.equal((await paypal.getWebhookActionAndData(webhook)).action, 'captured')
    const verification = [...calls].reverse().find(c => c.url.includes('verify-webhook-signature'))
    assert.ok(verification.url.startsWith('https://api-m.sandbox.paypal.com/'))
    assert.equal(JSON.parse(verification.init.body).webhook_id, 'webhook-old')
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]
    Object.assign(process.env, previous); await pg.close(); await pool.end()
  }
})
