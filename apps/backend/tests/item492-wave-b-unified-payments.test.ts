import { approvedPayPalWebhook } from '../src/lib/paypal-approval'
import assert from 'node:assert/strict'
import { randomBytes, createHmac } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { Modules } from '@medusajs/framework/utils'
import { cardPendingView, recovery } from '../src/modules/customization/card-recovery'
import { getCard, type Row } from '../src/modules/customization/store'
import {
  capturePaymentIntent,
  checkCardIntent,
  createPaymentIntent,
  getIntent,
  recoverCapturedIntents,
} from '../src/workflows/customization/intents'
import { cancelCheckoutAttempt, readAttempt } from '../src/modules/storefront-checkout/attempts'
import { cartRevision } from '../src/modules/storefront-checkout/cart'
import { beginStorefrontCapture } from '../src/modules/storefront-checkout/receipts'
import { beginInvoicePayment, completeInvoicePayment, invoiceRecord } from '../src/lib/invoices'
import { database, seal, sha256 } from '../src/modules/payment-shared/security'
import PayPalProvider from '../src/modules/paypal/service'
import { billing, protocolFixture } from './custom-gateway-fixture'
import { fixture } from './customization-fixture'

const actor = { type: 'card' as const, id: 'token-holder' }
const contact = {
  contact_version: 1,
  email: 'payer@example.test',
  same_address: true,
  shipping_address: {
    first_name: 'Casey',
    last_name: 'Lee',
    address_1: '1 Main St',
    city: 'Seattle',
    province: 'WA',
    country_code: 'us',
    postal_code: '98101',
    phone: '+12065552345',
  },
}

test('Item 492 Wave B: /pay/[token] resolves pi_5068e668 legacy expired signed_no_order and pi_2d310d5a PayPal unapproved without deadlock while blocking double capture', async (t: TestContext) => {
  const { rt, pg, draft, card } = await fixture()
  t.after(() => pg.close())
  const psp = protocolFixture()
  rt.intentGateway = psp.gateway

  const order = await draft()
  const issued = await card([{ custom_order_id: order.id, amount_cents: 10000 }])
  const cardToken = issued.access_token
  const start = (key: string, provider = 'paypal_ppcp', patch: Row = {}) =>
    createPaymentIntent(rt, {
      actor,
      id: cardToken,
      ip: '192.0.2.1',
      body: {
        idempotency_key: key,
        payment_provider: provider,
        ...(provider.startsWith('ocean_') ? { billing_address: billing } : {}),
        ...patch,
      },
    })
  const check = (id: string, body: Row = {}) => checkCardIntent(rt, { actor, cardToken, id, body })

  // 1. Legacy expired ocean_card embedded (pi_5068e668: no `prepared` flag, 6 rounds, expired 4.5h)
  const legacyOcean = await start('legacy-ocean', 'ocean_card', {
    ...contact,
    billing_address: undefined,
    ocean_card_mode: 'embedded',
    terms_accepted: true,
  })
  await pg.query(
    `UPDATE d4u_custom_payment_intent
     SET expires_at = now() - interval '270 minutes',
         gateway_session_json = jsonb_set(gateway_session_json, '{recovery}', '{"rounds":6,"closable":false,"authorized":false,"manual_review":false,"classification":"signed_no_order"}'::jsonb, true)
     WHERE id = $1`,
    [legacyOcean.id]
  )
  const { account, terminal, order_number, order_amount, order_currency } = legacyOcean.session!.fields
  psp.oceanOrders.set(order_number, {
    account,
    terminal,
    order_number,
    order_amount,
    order_currency,
    payment_id: '',
    payment_results: '2',
    auth_status: '0',
  })

  // Recovery sweep automatically retires legacy expired signed_no_order!
  await recoverCapturedIntents(rt)
  const retiredOcean = await getIntent(pg, legacyOcean.id)
  assert.equal(retiredOcean.status, 'expired')
  assert.equal(recovery(retiredOcean).retired, true)
  assert.equal(await cardPendingView(pg, await getCard(pg, issued.id)), undefined)

  // 2. PayPal unapproved direct return (pi_2d310d5a): closable=true, can_request_cancel=true,
  // seamlessly superseded when shopper switches to Credit Card, and late capture on superseded PayPal strictly refused.
  const ppIntent = await start('pp-unapproved', 'paypal_ppcp', { ...contact })
  psp.orders.get(ppIntent.session!.order_id)!.status = 'PAYER_ACTION_REQUIRED'
  const statusView = await check(ppIntent.id)
  assert.equal(statusView.status_classification, 'unapproved')
  assert.equal(statusView.can_request_cancel, true)
  assert.equal(recovery(await getIntent(pg, ppIntent.id)).closable, true)

  // Switching directly to ocean_card via createPaymentIntent supersedes the unapproved PayPal intent!
  const switchedCard = await start('switch-to-card', 'ocean_card', {
    ...contact,
    billing_address: undefined,
    ocean_card_mode: 'embedded',
    terms_accepted: true,
  })
  assert.equal(switchedCard.payment_provider, 'ocean_card')
  assert.equal((await getIntent(pg, ppIntent.id)).status, 'cancelled')

  const sendApproval = async (id: string, forge=false) => {
    const body = { event_type:'CHECKOUT.ORDER.APPROVED', resource:psp.orders.get(id)! }
    const headers = {'paypal-auth-algo':'SHA256withRSA','paypal-cert-url':'https://example.test/cert',
      'paypal-transmission-id':'notice','paypal-transmission-time':'time',
      'paypal-transmission-sig':forge ? 'bad' : createHmac('sha256','fixture-callback').update(JSON.stringify(body)).digest('hex')}
    const res:any={code:200,status(code){this.code=code;return this},setHeader(){},json(){},type(){return this},send(){}}
    await approvedPayPalWebhook({scope:{resolve:()=>rt},headers} as any,res,body)
    return res.code
  }

  // Even if PayPal order later turns APPROVED, capturing the cancelled intent NEVER calls PayPal /capture!
  psp.orders.get(ppIntent.session!.order_id)!.status = 'APPROVED'
  const opsBefore = psp.operations.length
  await sendApproval(ppIntent.session!.order_id)
  await assert.rejects(
    capturePaymentIntent(rt, { actor, id: ppIntent.id, cardToken, body: {} }),
    { code: 'PAYMENT_FAILED' }
  )
  assert.equal(
    psp.operations.slice(opsBefore).some((op) => op.endsWith('/capture')),
    false
  )

  // 3. Real APPROVED PayPal intent is NEVER superseded (zero double-charge redline)!
  const swFields = switchedCard.session!.fields
  psp.oceanOrders.set(swFields.order_number, {
    account: swFields.account,
    terminal: swFields.terminal,
    order_number: swFields.order_number,
    order_amount: swFields.order_amount,
    order_currency: swFields.order_currency,
    payment_id: '',
    payment_results: '2',
    auth_status: '0',
  })
  const ppApproved = await start('pp-approved', 'paypal_ppcp', { ...contact })
  psp.orders.get(ppApproved.session!.order_id)!.status = 'APPROVED'
  await assert.rejects(
    start('blocked-after-approved', 'ocean_card', {
      ...contact,
      billing_address: undefined,
      ocean_card_mode: 'embedded',
      terms_accepted: true,
    }),
    { code: 'PAYMENT_PENDING' }
  )
  const orderId = ppApproved.session!.order_id
  assert.equal(await sendApproval(orderId,true),422)
  assert.equal(psp.operations.filter(path=>path.endsWith('/capture')).length,0)
  assert.equal(await sendApproval(orderId),200)
  assert.equal(await sendApproval(orderId),200)
  assert.equal(psp.operations.filter(path=>path.endsWith('/capture')).length,1)
  const settled=await getIntent(pg,ppApproved.id)
  assert.equal(settled.status,'settled')
  assert.ok(settled.settlement_receipt_json)
})

test('Item 492 Wave B: /payit beginInvoicePayment allows editing contact and switching methods on unpaid invoices while fencing superseded PayPal capture', async (t: TestContext) => {
  const env = { ...process.env }
  const url = 'postgres://item492-invoice-waveb'
  const secret = 'waveb-invoice-secret'
  Object.assign(process.env, {
    DATABASE_URL: url,
    COOKIE_SECRET: secret,
    PAYPAL_ENABLED: 'true',
    PAYPAL_ENVIRONMENT: 'sandbox',
    PAYPAL_CLIENT_ID: 'client-492',
    PAYPAL_CLIENT_SECRET: secret,
    OCEAN_ENABLED: 'true',
    OCEAN_ENVIRONMENT: 'production',
    OCEAN_KLARNA_ENABLED: 'true',
    WOO_KLARNA_ACCOUNT: 'acct',
    WOO_KLARNA_TERMINAL: 'term',
    WOO_KLARNA_SECURE_CODE: secret,
  })
  const pg = new PGlite()
  const pool = database(url)
  t.after(async () => {
    process.env = env
    await pool.end()
    await pg.close()
  })
  const query = async (sql: string, args?: any[]) => ({ ...(await pg.query(sql, args)), command: sql })
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'connect', async () => ({ query, release() {} }))

  await pg.exec(`
    CREATE TABLE d4u_storefront_checkout_attempt(cart_id text,payment_session_id text,deleted_at timestamptz);
    CREATE TABLE "order"(id text, metadata jsonb, deleted_at timestamptz);
    INSERT INTO "order" VALUES ('ord_492', '{}', null);
    CREATE TABLE d4u_custom_order(medusa_order_id text);
    CREATE TABLE d4u_order_action(order_id text, business_env text, state text, action text, result jsonb);
    CREATE TABLE d4u_content_record(id text, key text PRIMARY KEY, payload jsonb, created_at timestamptz, updated_at timestamptz, deleted_at timestamptz);
    CREATE TABLE d4u_payment_contact(
      business_env text, session_id text, collection_id text, target_type text,
      target_id text, provider_id text, payment_version text, contact_json jsonb,
      UNIQUE(business_env, session_id)
    );
    CREATE TABLE payment_session(id text PRIMARY KEY, payment_collection_id text, provider_id text, status text,
      amount numeric, currency_code text, data jsonb, created_at timestamptz, authorized_at timestamptz, deleted_at timestamptz);
    CREATE TABLE d4u_payment_gateway_evidence(business_env text, session_id text, target_type text, target_ref text, allocation_status text);
  `)

  const record = {
    display_id: 200999,
    order_id: 'ord_492',
    token: 'b'.repeat(64),
    payment_collection_id: 'pc_492',
    payment_version: 0,
    payment_provider: 'pp_paypal_paypal',
    amount: 120,
    currency_code: 'usd',
  }
  await pg.query(
    `INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES ('inv_492','invoice:200999',$1,now(),now())`,
    [JSON.stringify(record)]
  )

  const addr1 = {
    first_name: 'Alice',
    last_name: 'Smith',
    address_1: '100 Main St',
    address_2: '',
    city: 'New York',
    province: 'NY',
    postal_code: '10001',
    country_code: 'us',
    phone: '+12125552345',
  }
  const binding1 = {
    session_id: 'payses_pp_1',
    order_id: 'PPORDER492A',
    invoice_id: '200999',
    amount: '120.00',
    currency: 'USD',
  }
  const existingSession = {
    id: 'payses_pp_1',
    provider_id: 'pp_paypal_paypal',
    status: 'pending',
    data: {
      invoice_number: 200999,
      invoice_payment_version: 0,
      email: 'old@example.test',
      shipping_address: addr1,
      billing_address: addr1,
      binding: binding1,
      seal: seal(binding1, secret),
    },
  }
  await pg.query(
    `INSERT INTO payment_session VALUES ('payses_pp_1','pc_492','pp_paypal_paypal','pending',120,'usd',$1,now(),NULL,NULL)`,
    [JSON.stringify(existingSession.data)]
  )

  let paypalStatus = 'PAYER_ACTION_REQUIRED'
  const paypalCalls: string[] = []
  t.mock.method(globalThis, 'fetch', async (u: string, init?: RequestInit) => {
    if (u.endsWith('/v1/oauth2/token')) {
      return Response.json({ access_token: 'tok', expires_in: 3600 })
    }
    paypalCalls.push(`${init?.method ?? 'GET'} ${u}`)
    if (u.endsWith('/verify-webhook-signature')) return Response.json({ verification_status:'SUCCESS' })
    return Response.json({
      id: 'PPORDER492A',
      status: paypalStatus,
      purchase_units: [
        {
          custom_id: 'payses_pp_1',
          invoice_id: '200999',
          amount: { currency_code: 'USD', value: '120.00' },
          payments: { captures: [] },
        },
      ],
    })
  })

  const authorized: string[] = []
  const createdSessions: any[] = []
  let seq = 2
  const scope = {
    resolve(name: string) {
      if (name === Modules.LOCKING) return { execute: async (_k: string, fn: any) => fn() }
      if (name === 'logger') return { warn() {} }
      if (name === 'query') {
        return {
          graph: async () => ({
            data: [
              {
                id: 'ord_492',
                display_id: 200999,
                status: 'pending',
                created_at: new Date().toISOString(),
                email: '',
                currency_code: 'usd',
                total: 120,
                metadata: {},
                items: [{ title: 'Custom Ring', quantity: 1, unit_price: 120 }],
                payment_collections: [
                  {
                    id: 'pc_492',
                    captured_amount: 0,
                    payment_sessions: (await pg.query('SELECT * FROM payment_session')).rows,
                    payments: [],
                  },
                ],
              },
            ],
          }),
        }
      }
      if (name === Modules.PAYMENT) {
        return {
          listPaymentSessions: async () => (await pg.query('SELECT * FROM payment_session')).rows,
          deletePaymentSession: async () => {},
          createPaymentSession: async (_col: string, input: any) => {
            const id = `payses_new_${seq++}`
            const row = { id, provider_id: input.provider_id, status: 'pending', data: input.data }
            createdSessions.push(row)
            await pg.query(
              `INSERT INTO payment_session VALUES ($1,'pc_492',$2,'pending',120,'usd',$3,now(),NULL,NULL)`,
              [id, input.provider_id, JSON.stringify(input.data)]
            )
            return row
          },
          getWebhookActionAndData: ({payload})=>provider.getWebhookActionAndData(payload),
          retrievePaymentSession: async (id:string)=>(await pg.query('SELECT * FROM payment_session WHERE id=$1',[id])).rows[0],
          authorizePaymentSession: async (id:string) => {authorized.push(id);return null},
        }
      }
      throw new Error('Unexpected resolve: ' + name)
    },
  }

  const provider = new PayPalProvider({}, {
    client_id: 'client-492',
    client_secret: secret,
    webhook_id: 'wh',
    environment: 'sandbox',
    storefront_url: 'https://www.365d4u.com',
    session_secret: secret,
    database_url: url,
  })
  const invoiceApproval = async ()=>{
    const res:any={code:200,setHeader(){},status(code){this.code=code;return this},json(){},type(){return this},send(){}}
    await approvedPayPalWebhook({scope,headers:{'paypal-auth-algo':'algo','paypal-cert-url':'test',
      'paypal-transmission-id':'id','paypal-transmission-time':'time','paypal-transmission-sig':'signature'}} as any,res,
      {event_type:'CHECKOUT.ORDER.APPROVED',resource:{id:binding1.order_id,purchase_units:[{
        custom_id:binding1.session_id,amount:{value:'120.00',currency_code:'USD'}}]}})
    assert.equal(res.code,200)
  }
  paypalStatus='APPROVED'
  await invoiceApproval()
  assert.deepEqual(authorized,[binding1.session_id])
  authorized.length=0
  paypalStatus='PAYER_ACTION_REQUIRED'

  // Item 698: an expired redirect must be checked even with identical contact.
  await pg.exec("UPDATE payment_session SET created_at=now()-interval '4 hours'")
  paypalStatus='COMPLETED'
  await assert.rejects(beginInvoicePayment(scope,record,{provider_id:existingSession.provider_id,payment_version:0,
    email:existingSession.data.email,shipping_address:addr1},'192.0.2.10'),/Cancellation has not been confirmed/)
  assert.equal(createdSessions.length,0)
  paypalStatus='PAYER_ACTION_REQUIRED'

  // 1. Customer edits email & phone on an unpaid invoice with open PayPal session -> succeeds cleanly without deadlock!
  const updated = await beginInvoicePayment(
    scope,
    record,
    {
      provider_id: 'pp_paypal_paypal',
      payment_version: 0,
      email: 'updated@example.test',
      same_address: true,
      shipping_address: { ...addr1, phone: '+12125559999' },
    },
    '192.0.2.10'
  )
  assert.equal(updated.session.id, 'payses_new_2')
  assert.equal(updated.payment_choice.version, 1)
  assert.equal((await invoiceRecord('200999')).payment_version, 1)

  // 2. Old superseded PayPal session (version 0) is strictly fenced from calling PayPal /capture even if status becomes APPROVED!
  paypalStatus = 'APPROVED'
  await invoiceApproval()
  assert.deepEqual(authorized,[], 'stale approved order must not authorize the new session')
  const callsBeforeAuth = paypalCalls.length
  const authRes = await provider.authorizePayment({ data: existingSession.data } as any)
  assert.equal(authRes.status, 'error')
  assert.equal(
    paypalCalls.slice(callsBeforeAuth).some((c) => c.includes('/capture')),
    false
  )

  // 3. Unpaid Klarna return via completeInvoicePayment does NOT lock invoice into on_hold!
  const retRes = await completeInvoicePayment(scope, await invoiceRecord('200999'), 'payment_return')
  assert.equal(retRes.invoice.status, 'unpaid')
})

test('Item 492 Wave B: /checkout protects approved PayPal, retires unpaid attempts on lookup failure and fences further capture', async (t: TestContext) => {
  const pg = new PGlite()
  t.after(() => pg.close())
  const url = 'postgres://item492-checkout-waveb'
  const pool = database(url)
  t.after(() => pool.end())
  const sql = async (q: string, args?: any[]) => ({ ...(await pg.query(q, args)), command: q })
  t.mock.method(pool, 'query', sql)
  t.mock.method(pool, 'connect', async () => ({ query: sql, release() {} }))
  const work: any = {
    query: (q: string, args?: any[]) => pg.query(q, args),
    transaction: async (fn: any) => fn({ query: (q: string, args?: any[]) => pg.query(q, args) }),
  }

  await pg.exec(`
    CREATE TABLE cart(id text PRIMARY KEY, sales_channel_id text, deleted_at timestamptz);
    INSERT INTO cart VALUES ('cart_492', 'ch_1', NULL);
    CREATE TABLE payment_session(id text PRIMARY KEY, payment_collection_id text, provider_id text, status text, data jsonb, deleted_at timestamptz);
    CREATE TABLE payment(payment_session_id text, captured_at timestamptz, deleted_at timestamptz, data jsonb);
    CREATE TABLE d4u_content_record(id text, key text, payload jsonb, deleted_at timestamptz);
    CREATE TABLE d4u_catalog_sale_hold(attempt_id text, status text, updated_at timestamptz, deleted_at timestamptz);
    CREATE TABLE d4u_storefront_checkout_attempt(
      id text PRIMARY KEY, attempt_ref text, capability_hash text, idempotency_key text, fingerprint_hash text,
      cart_id text, cart_revision text, customer_id text, provider_id text, return_profile text,
      payment_collection_id text, payment_session_id text, amount_major text, currency_code text, state text,
      order_id text, failure_code text, recovery_status text DEFAULT 'pending', recovery_lease_token text,
      recovery_lease_until timestamptz, next_recovery_at timestamptz, action_ciphertext text,
      expires_at timestamptz, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
  `)

  const secret = 'waveb-secret'
  const cap = randomBytes(32).toString('base64url')
  const ref = 'chk_' + randomBytes(32).toString('base64url')
  const cart: any = {
    id: 'cart_492',
    sales_channel_id: 'ch_1',
    currency_code: 'usd',
    total: 99,
    email: 'buyer@example.test',
    items: [],
    shipping_methods: [],
  }
  const binding = { session_id: 'payses_pp_chk', attempt_ref: ref, order_id: 'PPCHK492', amount: '99.00', currency: 'USD' }
  await pg.query(
    `INSERT INTO payment_session VALUES ('payses_pp_chk','pc_1','pp_paypal_paypal','pending',$1,NULL)`,
    [JSON.stringify({ binding, seal: seal(binding, secret) })]
  )
  await pg.query(
    `INSERT INTO d4u_storefront_checkout_attempt(id,attempt_ref,capability_hash,idempotency_key,fingerprint_hash,cart_id,cart_revision,provider_id,return_profile,payment_collection_id,payment_session_id,amount_major,currency_code,state,expires_at)
     VALUES ('att_1',$1,$2,'k1','fp','cart_492',$3,'pp_paypal_paypal','next_storefront','pc_1','payses_pp_chk','99.00','usd','awaiting_provider',now()+interval '15 minutes')`,
    [ref, sha256(cap), cartRevision(cart)]
  )

  const native: any = {
    cart: async () => cart,
    order: async () => undefined,
    paypalEvidence: async () => 'pending',
  }
  const caller = { channels: ['ch_1'], ip: '127.0.0.1', capability: cap }
  await assert.rejects(cancelCheckoutAttempt(work, { ...native, paypalEvidence: async () => 'approved' }, ref, caller, secret),
    { code: 'CANCELLATION_UNCONFIRMED' })
  const cancelled = await cancelCheckoutAttempt(work, { ...native, paypalEvidence: async () => 'unknown' }, ref, caller, secret)
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(cancelled.safe_to_retry, true)
  assert.equal((await readAttempt(work, native, ref, caller, secret)).safe_to_retry, true)

  // beginStorefrontCapture strictly refuses to capture the cancelled PayPal attempt!
  await assert.rejects(beginStorefrontCapture(url, ref, 'payses_pp_chk'), /no longer eligible for capture/)
})
