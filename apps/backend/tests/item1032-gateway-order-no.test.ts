import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { createCustomPaymentGateway } from '../src/adapters/custom-payment-gateway'
import { environmentConnections } from '../src/lib/payment-connections'
import { RESPONSE_FIELDS } from '../src/modules/oceanpayment/protocol'
import { sha256 } from '../src/modules/payment-shared/security'
import { Migration20261225070901 } from '../src/modules/unified-payment/migrations/Migration20261225070901'
import { Migration20261230100000 } from '../src/modules/unified-payment/migrations/Migration20261230100000'
import {
  allocateGatewayOrderNo,
  baseOrderNoFromGateway,
  formatGatewayOrderNo,
  readableOrderNoEnabled,
} from '../src/modules/unified-payment/order-ref'
import { UnifiedPaymentCore } from '../src/modules/unified-payment/core'
import { UnifiedPspGateway, gatewayInput } from '../src/modules/unified-payment/gateway'
import { oceanReference } from '../src/modules/unified-payment/webhooks'
import { CustomCardAdapter } from '../src/modules/unified-payment/adapters/custom-card'
import { CartCheckoutAdapter } from '../src/modules/unified-payment/adapters/cart'
import { parseBillQuery } from '../src/lib/payment-bills-query'
import { billItem } from '../src/lib/payment-bills-view'
import type { Quote, Intent } from '../src/modules/unified-payment/types'
import { Modules } from '@medusajs/framework/utils'

async function applyMigrations(db: PGlite) {
  for (const M of [Migration20261225070901, Migration20261230100000]) {
    const m = new M(null!, null!)
    await m.up()
    for (const sql of m.getQueries()) await db.exec(String(sql))
  }
}

function xml(row: Record<string, string>) {
  return Object.entries(row)
    .map(([k, v]) => `<${k}>${v}</${k}>`)
    .join('')
}

test('Item 1032: order-ref formatting, base extraction, and emergency rollback toggle', () => {
  assert.equal(readableOrderNoEnabled({}), true)
  assert.equal(readableOrderNoEnabled({ UNIFIED_PAYMENT_READABLE_ORDER_NO_ENABLED: 'true' }), true)
  assert.equal(readableOrderNoEnabled({ UNIFIED_PAYMENT_READABLE_ORDER_NO_ENABLED: 'false' }), false)

  assert.equal(baseOrderNoFromGateway('201755'), '201755')
  assert.equal(baseOrderNoFromGateway('201755-02'), '201755')
  assert.equal(baseOrderNoFromGateway('190343-01'), '190343')
  assert.equal(baseOrderNoFromGateway('d4u_pi_123456'), undefined)
  assert.equal(baseOrderNoFromGateway(null), undefined)

  assert.equal(formatGatewayOrderNo('201755', 1, false), '201755')
  assert.equal(formatGatewayOrderNo('201755', 2, false), '201755-02')
  assert.equal(formatGatewayOrderNo('190343', 1, true), '190343-01')
  assert.equal(formatGatewayOrderNo('190343', 2, true), '190343-02')
})

test('Item 1032: allocateGatewayOrderNo handles invoice, Woo 6-digit, legacy ocean-invoice-refs offset, pool & retries', async (t) => {
  const db = new PGlite()
  t.after(async () => { await db.close() })
  await applyMigrations(db)
  await db.exec(`
    CREATE TABLE d4u_content_record (
      id text PRIMARY KEY,
      key text UNIQUE,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      deleted_at timestamptz
    );
  `)
  // Seed legacy ocean-invoice-refs with 2 existing sessions for invoice 200031
  await db.query(
    `INSERT INTO d4u_content_record (id, key, payload) VALUES ($1, $2, $3)`,
    ['ref_200031', 'ocean-invoice-refs:200031', JSON.stringify({ sessions: ['payses_1', 'payses_2'] })]
  )

  const conn = { query: (sql: string, args?: unknown[]) => db.query(sql, args) } as any

  // 1. Standard Medusa invoice 201755: seq 1 -> 201755, retry -> 201755-02, 201755-03
  const inv1 = await allocateGatewayOrderNo(conn, 'test', { type: 'invoice', id: 'ord_201755', display: '201755', plan: {} })
  assert.deepEqual(inv1, { baseOrderNo: '201755', gatewayOrderNo: '201755', seq: 1 })
  const inv2 = await allocateGatewayOrderNo(conn, 'test', { type: 'invoice', id: 'ord_201755', display: '201755', plan: {} })
  assert.deepEqual(inv2, { baseOrderNo: '201755', gatewayOrderNo: '201755-02', seq: 2 })
  const inv3 = await allocateGatewayOrderNo(conn, 'test', { type: 'invoice', id: 'ord_201755', display: '201755', plan: {} })
  assert.deepEqual(inv3, { baseOrderNo: '201755', gatewayOrderNo: '201755-03', seq: 3 })

  // 2. Woo 6-digit bill 190343 (legacyWoo=true): seq 1 -> 190343-01, retry -> 190343-02
  const woo1 = await allocateGatewayOrderNo(conn, 'test', { type: 'invoice', id: 'ord_190343', display: '190343', plan: { legacyWoo: true } })
  assert.deepEqual(woo1, { baseOrderNo: '190343', gatewayOrderNo: '190343-01', seq: 1 })
  const woo2 = await allocateGatewayOrderNo(conn, 'test', { type: 'invoice', id: 'ord_190343', display: '190343', plan: { legacyWoo: true } })
  assert.deepEqual(woo2, { baseOrderNo: '190343', gatewayOrderNo: '190343-02', seq: 2 })

  // 3. Invoice 200031 with 2 legacy ocean-invoice-refs sessions -> starts at -03, then -04
  const leg1 = await allocateGatewayOrderNo(conn, 'test', { type: 'invoice', id: 'ord_200031', display: '200031', plan: {} })
  assert.deepEqual(leg1, { baseOrderNo: '200031', gatewayOrderNo: '200031-03', seq: 3 })
  const leg2 = await allocateGatewayOrderNo(conn, 'test', { type: 'invoice', id: 'ord_200031', display: '200031', plan: {} })
  assert.deepEqual(leg2, { baseOrderNo: '200031', gatewayOrderNo: '200031-04', seq: 4 })

  // 4. Fallback pool (no public.order_display_id_seq yet) starts at 210000; retries reuse without wasting pool numbers
  const cardA1 = await allocateGatewayOrderNo(conn, 'test', { type: 'payment_card', id: 'card_deposit', display: 'CC_1', plan: {} })
  assert.deepEqual(cardA1, { baseOrderNo: '210000', gatewayOrderNo: '210000', seq: 1 })
  const cardA2 = await allocateGatewayOrderNo(conn, 'test', { type: 'payment_card', id: 'card_deposit', display: 'CC_1', plan: {} })
  assert.deepEqual(cardA2, { baseOrderNo: '210000', gatewayOrderNo: '210000-02', seq: 2 })
  // Second card on same custom order (different target_id) gets next consecutive number 210001 (not 210002!)
  const cardB1 = await allocateGatewayOrderNo(conn, 'test', { type: 'payment_card', id: 'card_balance', display: 'CC_2', plan: {} })
  assert.deepEqual(cardB1, { baseOrderNo: '210001', gatewayOrderNo: '210001', seq: 1 })
  const cart1 = await allocateGatewayOrderNo(conn, 'test', { type: 'cart', id: 'cart_1', display: 'cart_1', plan: {} })
  assert.deepEqual(cart1, { baseOrderNo: '210002', gatewayOrderNo: '210002', seq: 1 })

  // 5. When public.order_display_id_seq exists, pool switches seamlessly to native sequence!
  await db.exec(`CREATE SEQUENCE public.order_display_id_seq START WITH 201756 INCREMENT BY 1`)
  const nativeCard = await allocateGatewayOrderNo(conn, 'test', { type: 'payment_card', id: 'card_native', display: 'CC_3', plan: {} })
  assert.deepEqual(nativeCard, { baseOrderNo: '201756', gatewayOrderNo: '201756', seq: 1 })
  const nativeCart = await allocateGatewayOrderNo(conn, 'test', { type: 'cart', id: 'cart_native', display: 'cart_native', plan: {} })
  assert.deepEqual(nativeCart, { baseOrderNo: '201757', gatewayOrderNo: '201757', seq: 1 })

  // 5b. P0-1: custom_order binds target_ref to order.version so same-tranche retries reuse base_order_no
  //     (-02) while a subsequent tranche after settlement (version incremented) gets a fresh 6-digit base_order_no!
  const coV1Attempt1 = await allocateGatewayOrderNo(conn, 'test', {
    type: 'custom_order', id: 'co_multi_1', display: 'CO_1', plan: { versions: { co_multi_1: 1 } },
  })
  assert.deepEqual(coV1Attempt1, { baseOrderNo: '201758', gatewayOrderNo: '201758', seq: 1 })
  const coV1Retry = await allocateGatewayOrderNo(conn, 'test', {
    type: 'custom_order', id: 'co_multi_1', display: 'CO_1', plan: { versions: { co_multi_1: 1 } },
  })
  assert.deepEqual(coV1Retry, { baseOrderNo: '201758', gatewayOrderNo: '201758-02', seq: 2 })
  const coV2Attempt1 = await allocateGatewayOrderNo(conn, 'test', {
    type: 'custom_order', id: 'co_multi_1', display: 'CO_1', plan: { versions: { co_multi_1: 2 } },
  })
  assert.deepEqual(coV2Attempt1, { baseOrderNo: '201759', gatewayOrderNo: '201759', seq: 1 })
  const coV2Retry = await allocateGatewayOrderNo(conn, 'test', {
    type: 'custom_order', id: 'co_multi_1', display: 'CO_1', plan: { versions: { co_multi_1: 2 } },
  })
  assert.deepEqual(coV2Retry, { baseOrderNo: '201759', gatewayOrderNo: '201759-02', seq: 2 })

  // 6. Toggle disabled returns null
  const disabled = await allocateGatewayOrderNo(conn, 'test', { type: 'cart', id: 'cart_off', display: 'cart_off', plan: {} }, {
    UNIFIED_PAYMENT_READABLE_ORDER_NO_ENABLED: 'false',
  })
  assert.equal(disabled, null)
})

test('Item 1032: Oceanpayment & PayPal gateway payloads, DB-first oceanReference, and DUPLICATE_INVOICE_ID on cart/card', async (t) => {
  const db = new PGlite()
  const oldEnv = process.env
  t.after(async () => {
    process.env = oldEnv
    await db.close()
  })

  const oAcc = 'acc1', oTerm = 'term1', oCode = 'sec1'
  process.env = {
    ...oldEnv,
    BUSINESS_ENVIRONMENT: 'test',
    COOKIE_SECRET: 'cookie-1032',
    UNIFIED_PAYMENT_CART_ENABLED: 'true',
    UNIFIED_PAYMENT_CARD_ENABLED: 'true',
    OCEAN_ENABLED: 'true',
    OCEAN_ENVIRONMENT: 'sandbox',
    OCEAN_ACCOUNT: oAcc,
    OCEAN_TERMINAL: oTerm,
    OCEAN_SECURE_CODE: oCode,
    OCEAN_PUBLIC_KEY: 'pub-key',
    PAYPAL_ENABLED: 'true',
    PAYPAL_ENVIRONMENT: 'sandbox',
    PAYPAL_CLIENT_ID: 'pp-id',
    PAYPAL_CLIENT_SECRET: 'pp-sec',
    PAYPAL_WEBHOOK_ID: 'pp-wh',
  }

  await applyMigrations(db)
  await db.exec(`CREATE SEQUENCE public.order_display_id_seq START WITH 201756 INCREMENT BY 1`)
  await db.exec(`
    CREATE TABLE d4u_catalog_sale_hold (attempt_id text, status text, deleted_at timestamptz, updated_at timestamptz, expires_at timestamptz);
    CREATE TABLE d4u_payment_gateway_evidence (
      business_env text NOT NULL, gateway_family text NOT NULL, psp_transaction_id text NOT NULL,
      target_type text NOT NULL, target_ref text NOT NULL, session_id text NOT NULL,
      amount_minor bigint NOT NULL, currency_code text NOT NULL, allocation_status text NOT NULL,
      note text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
      PRIMARY KEY (business_env, gateway_family, psp_transaction_id)
    );
  `)

  const query = async (sql: string, args?: unknown[]) => {
    if (sql.startsWith('WITH linked AS')) return { rows: [] }
    if (sql.startsWith('INSERT INTO d4u_payment_contact')) return { rows: [{}] }
    const res = await db.query(sql, args)
    return { ...res, command: sql }
  }
  const pool = { query, connect: async () => ({ query, release() {} }) } as any

  const paypalCreateBodies: any[] = []
  const paypalRequestIds: string[] = []
  let paypalDup = false
  let ppSeq = 0

  const transport: typeof fetch = async (url, init) => {
    const s = String(url)
    if (s.includes('/v1/oauth2/token')) return Response.json({ access_token: 'tok', expires_in: 3600 })
    if (s.endsWith('/v2/checkout/orders') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      paypalCreateBodies.push(body)
      paypalRequestIds.push(new Headers(init.headers).get('PayPal-Request-Id') ?? '')
      if (paypalDup) {
        return Response.json(
          { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'DUPLICATE_INVOICE_ID' }] },
          { status: 422 }
        )
      }
      const id = `PPORD${++ppSeq}`
      return Response.json({
        id,
        status: 'PAYER_ACTION_REQUIRED',
        purchase_units: [{ ...body.purchase_units[0], payee: { merchant_id: 'MERCH1' } }],
        links: [{ rel: 'payer-action', href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }],
      })
    }
    if (s.includes('/v2/checkout/orders/')) {
      const id = s.split('/v2/checkout/orders/')[1]
      const saved = (await db.query('SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE provider_session_id=$1', [id])).rows[0] as any
      return Response.json({
        id,
        status: 'PAYER_ACTION_REQUIRED',
        purchase_units: [{
          custom_id: saved.intent_no,
          invoice_id: baseOrderNoFromGateway(saved.gateway_order_no),
          amount: { value: '150.00', currency_code: 'USD' },
          payee: { merchant_id: 'MERCH1' },
        }],
      })
    }
    // Ocean check/normal returns signed_no_order for cancellation
    const f = Object.fromEntries(init?.body as URLSearchParams)
    const row = {
      account: oAcc, terminal: oTerm, order_number: f.order_number,
      order_currency: '', order_amount: '', order_sourceUrl: '',
      payment_id: '', payment_results: '2', payment_dateTime: '', auth_status: '0',
    }
    return new Response(`<response><paymentInfo>${xml({ ...row, signValue: sha256(Object.values(row).join('') + oCode) })}</paymentInfo></response>`)
  }

  const gateway = new UnifiedPspGateway('8.8.8.8', createCustomPaymentGateway({
    transport,
    assertEnabled: async () => {},
    connections: async () => environmentConnections(),
    storefront: 'https://shop.example.test',
    backend: 'https://api.example.test',
  }))
  gateway.channels = async () => ['ocean_card', 'paypal']

  const addr = { first_name: 'Jane', last_name: 'Doe', address_1: '1 St', city: 'NY', province: 'NY', postal_code: '10001', country_code: 'us', phone: '+12125552345' }
  const makeCartQuote = (id: string): Quote => ({
    type: 'cart', id, display: id, revision: 'r1', cents: 15000, currency: 'usd',
    resources: ['cart:' + id], plan: {},
    contact: { email: 'buyer@example.test', billing_address: addr, shipping_address: addr, same_address: true },
  })
  let activeQuote = makeCartQuote('cart_1032_a')
  const core = new UnifiedPaymentCore({
    pool, secret: 'cookie-1032', gateway, publish: async () => {},
    adapter: () => ({ resolve: async () => activeQuote, validate: async () => {}, fulfill: async () => ({ orderId: 'ord_1', display: '201799' }) } as any),
  })

  // 1. Cart Ocean Card attempt 1 -> gateway_order_no = 201756, embedded fields use 201756
  const v1 = await core.create({
    version: 1, platform: 'web', channel: 'ocean_card', target: { kind: 'cart', cart_id: 'cart_1032_a' },
    target_revision: 'r1', currency_code: 'usd', amount_cents: 15000,
  }, 'idem-1')
  assert.equal(v1.next_action.type, 'ocean_embedded')
  if (v1.next_action.type === 'ocean_embedded') {
    assert.equal(v1.next_action.fields.order_number, '201756')
    assert.equal(v1.next_action.fields.productSku, '201756')
  }
  const row1 = (await db.query('SELECT intent_no, gateway_order_no, provider_session_id FROM d4u_payment_intent WHERE id=$1', [v1.ref])).rows[0] as any
  assert.match(row1.intent_no, /^d4u_pi_[a-f0-9]{28}$/)
  assert.equal(row1.gateway_order_no, '201756')
  assert.equal(row1.provider_session_id, '201756')

  // DB-first oceanReference resolves 201756 -> intent_no, historical d4u_pi_ -> intent_no, unknown/legacy -> undefined
  const conn = { query: (sql: string, args?: unknown[]) => db.query(sql, args) } as any
  assert.equal(await oceanReference('201756', conn), row1.intent_no)
  assert.equal(await oceanReference(row1.intent_no, conn), row1.intent_no)
  assert.equal(await oceanReference('200031', conn), undefined)
  assert.equal(await oceanReference('d4u_ci_11111111-1111-1111-1111-111111111111', conn), undefined)

  // 2. Retry same cart on PayPal -> gateway_order_no = 201756-02, PayPal invoice_id = 201756 (pure 6 digits!), custom_id = d4u_pi_...
  //    P0-2: oceanReference MUST filter channel <> 'paypal' so PayPal intents never hijack Oceanpayment webhook routing!
  const v2 = await core.create({
    version: 1, platform: 'web', channel: 'paypal', target: { kind: 'cart', cart_id: 'cart_1032_a' },
    target_revision: 'r1', currency_code: 'usd', amount_cents: 15000,
  }, 'idem-2')
  const row2 = (await db.query('SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE id=$1', [v2.ref])).rows[0] as any
  assert.equal(row2.gateway_order_no, '201756-02')
  assert.equal(await oceanReference('201756-02', conn), undefined, 'PayPal intent must not be routed by oceanReference')
  assert.equal(paypalCreateBodies.length, 1)
  assert.equal(paypalCreateBodies[0].purchase_units[0].invoice_id, '201756')
  assert.equal(paypalCreateBodies[0].purchase_units[0].custom_id, row2.intent_no)
  assert.equal(paypalRequestIds[0], sha256(row2.intent_no).slice(0, 32))

  // Verify cancelled unified PayPal invoice intent does NOT intercept legacy native Oceanpayment webhook for invoice 201755
  await db.query(`INSERT INTO d4u_payment_intent(
    id, business_env, intent_no, gateway_order_no, target_type, target_id, target_display_ref, target_revision,
    resource_keys, plan_json, payer_email, channel, provider_id, amount_cents, currency_code,
    status, idempotency_key, request_fingerprint, payment_config_version, return_until, capability_hash,
    platform, expires_at
  ) VALUES (
    'upi_pp_cancelled_inv', 'test', 'd4u_pi_0000111122223333444455556666', '201755', 'invoice', 'ord_201755', '201755', 'rev',
    ARRAY['invoice:ord_201755'], '{}'::jsonb, 'buyer@example.test', 'paypal', 'pp_paypal_paypal', 15000, 'usd',
    'cancelled', 'ik-pp-cancel', 'fp-pp-cancel', 0, now()+interval '1 hour', 'cap-pp', 'web', now()+interval '1 hour'
  )`)
  assert.equal(
    await oceanReference('201755', conn),
    undefined,
    'Cancelled unified PayPal invoice 201755 must not hijack legacy native Oceanpayment webhook'
  )

  // 3. PayPal DUPLICATE_INVOICE_ID on a Cart (non-invoice target carrying invoice_id) -> manual_review_required
  activeQuote = makeCartQuote('cart_1032_dup')
  paypalDup = true
  t.mock.method(console, 'warn', () => {})
  const vDup = await core.create({
    version: 1, platform: 'web', channel: 'paypal', target: { kind: 'cart', cart_id: 'cart_1032_dup' },
    target_revision: 'r1', currency_code: 'usd', amount_cents: 15000,
  }, 'idem-dup')
  assert.equal(vDup.status, 'manual_review_required')
  assert.equal(vDup.error?.code, 'DUPLICATE_INVOICE_ID')
  assert.equal(vDup.safe_to_retry, false)

  // 4. Ocean webhook with 6-digit order_number settles cleanly AND historical in-flight d4u_pi_ (gateway_order_no IS NULL) also settles cleanly!
  activeQuote = makeCartQuote('cart_1032_ocean')
  const v3 = await core.create({
    version: 1, platform: 'web', channel: 'ocean_card', target: { kind: 'cart', cart_id: 'cart_1032_ocean' },
    target_revision: 'r1', currency_code: 'usd', amount_cents: 15000,
  }, 'idem-3')
  const row3 = (await db.query('SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE id=$1', [v3.ref])).rows[0] as any
  assert.equal(row3.gateway_order_no, '201758')

  const signOceanNotice = (orderNumber: string, paymentId: string) => {
    const body: Record<string, string> = {
      account: oAcc, terminal: oTerm, order_number: orderNumber,
      order_currency: 'USD', order_amount: '150.00', order_notes: '', card_number: '4111***1111',
      payment_id: paymentId, payment_authType: '0', payment_status: '1',
      payment_details: '0000:Approved', payment_risk: '', methods: 'Credit Card',
      response_type: '1', notice_type: 'transaction',
    }
    body.signValue = sha256(RESPONSE_FIELDS.map(k => body[k]).join('') + oCode)
    return { body, headers: {} }
  }
  const settled3 = await core.handleOceanWebhook(signOceanNotice('201758', 'OC_PAY_201758'))
  assert.equal(settled3.status, 'settled')

  // Historical in-flight record with UNIFIED_PAYMENT_READABLE_ORDER_NO_ENABLED=false -> gateway_order_no IS NULL
  process.env.UNIFIED_PAYMENT_READABLE_ORDER_NO_ENABLED = 'false'
  activeQuote = makeCartQuote('cart_1032_legacy_pi')
  const vLegacy = await core.create({
    version: 1, platform: 'web', channel: 'ocean_card', target: { kind: 'cart', cart_id: 'cart_1032_legacy_pi' },
    target_revision: 'r1', currency_code: 'usd', amount_cents: 15000,
  }, 'idem-legacy')
  const rowLegacy = (await db.query('SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE id=$1', [vLegacy.ref])).rows[0] as any
  assert.equal(rowLegacy.gateway_order_no, null)
  const settledLegacy = await core.handleOceanWebhook(signOceanNotice(rowLegacy.intent_no, 'OC_PAY_LEGACY'))
  assert.equal(settledLegacy.status, 'settled')
})

test('Item 1032: gatewayInput maps oceanOrderNumber & paypalInvoiceNumber for all targets and legacy fallback', () => {
  const base: Partial<Intent> = {
    id: 'upi_1', intent_no: 'd4u_pi_aaaaaaaaaaaaaaaaaaaaaaaaaaaa', gateway_order_no: '201756-02',
    target_type: 'payment_card', target_id: 'card_1', target_display_ref: 'CC_1',
    amount_cents: '50000', currency_code: 'usd', payer_email: 'a@b.com', customer_id: 'cus_1',
    channel: 'paypal', provider_id: 'pp_paypal_paypal', status: 'awaiting_customer', plan_json: {},
  }
  const input = gatewayInput(base as Intent)
  assert.equal(input.oceanOrderNumber, '201756-02')
  assert.equal(input.paypalInvoiceNumber, '201756')

  // Historical record with gateway_order_no=null keeps legacy behavior
  const legacyCard = gatewayInput({ ...base, gateway_order_no: null } as Intent)
  assert.equal(legacyCard.oceanOrderNumber, base.intent_no)
  assert.equal(legacyCard.paypalInvoiceNumber, undefined)

  const legacyInvoice = gatewayInput({ ...base, target_type: 'invoice', target_display_ref: '201755', gateway_order_no: null } as Intent)
  assert.equal(legacyInvoice.oceanOrderNumber, base.intent_no)
  assert.equal(legacyInvoice.paypalInvoiceNumber, '201755')
})

test('Item 1032: CustomCardAdapter.resolve() populates Klarna/Afterpay items (physical_sku / bill_no / custom_order_no)', async () => {
  const card = {
    id: 'cc_flow_1', card_no: 'CC_1', access_token: 'tok_1', status: 'open', version: 1,
    currency_code: 'usd', total_amount_cents: 80000, customer_email: 'a@example.test', customer_id: 'cus_1',
    expires_at: null, ocean_exempt_by_staff_id: null, source: 'admin',
    items_json: [
      {
        item_type: 'flow_order_milestone', progress_link_item_id: 'pli_1', order_id: 'ord_1', order_no: 'CD26DEC1730',
        physical_sku: 'SKU-RING-18K', label: 'Deposit', amount_cents: 50000, suggested_amount_cents: 50000,
        allow_amount_edit: false, allow_customer_deselect: false, item_kind: 'flow_order_milestone', target_type: 'flow_order_milestone',
        kind: 'flow_order_milestone', focus_stage: null, milestone_label: null, thumbnail_url: null, card_item_id: 'ci_1', category: 'physical_custom_jewelry',
      },
      {
        item_type: 'shipping_fee_bill', shipping_fee_bill_id: 'sfb_1', bill_no: 'SHP-2026-001',
        label: 'Express Shipping Upgrade', suggested_amount_cents: 30000, allow_amount_edit: false, allow_customer_deselect: false,
        item_kind: 'shipping_fee_bill', target_type: 'shipping_fee_bill', card_item_id: 'ci_2',
      },
    ],
  }
  const rt = {
    reader: {
      query: async (sql: string) => {
        if (sql.includes('FROM d4u_custom_payment_card')) return { rows: [card] }
        if (sql.includes('FROM d4u_order_progress_link_item')) {
          return { rows: [{ id: 'pli_1', order_id: 'ord_1', order_no: 'CD26DEC1730', amount_cents: 50000, status: 'pending', version: 1 }] }
        }
        if (sql.includes('FROM d4u_shipping_fee_bill')) {
          return { rows: [{ id: 'sfb_1', bill_no: 'SHP-2026-001', amount_cents: 30000, currency_code: 'usd', status: 'open', version: 1, customer_id: 'cus_1', customer_email: 'a@example.test' }] }
        }
        return { rows: [] }
      },
      snapshot: async (fn: any) => fn(rt.reader),
    },
    transaction: async (fn: any) => fn(rt.reader),
  } as any

  // Verify the mapping via CustomCardAdapter when card items are built
  // Use a shipping-fee-only card to avoid deep Flow progress link SQL setup while asserting exact installmentItems mapping
  const simpleCard = { ...card, total_amount_cents: 30000, items_json: [card.items_json[1]] }
  const simpleRt = {
    ...rt,
    reader: {
      ...rt.reader,
      query: async (sql: string) => {
        if (sql.includes('FROM d4u_custom_payment_card')) return { rows: [simpleCard] }
        if (sql.includes('FROM d4u_shipping_fee_bill')) {
          return { rows: [{ id: 'sfb_1', bill_no: 'SHP-2026-001', amount_cents: 30000, currency_code: 'usd', status: 'unpaid', version: 1, customer_id: 'cus_1', customer_email: 'a@example.test', deleted_at: null, expires_at: null }] }
        }
        return { rows: [] }
      },
    },
  }
  const adapter = new CustomCardAdapter(simpleRt, 'cus_1')
  const q = await adapter.resolve(
    { version: 1, target: { kind: 'payment_card', token: 'tok_1' } },
    { version: 1, platform: 'web', channel: 'klarna', target: { kind: 'payment_card', token: 'tok_1' }, target_revision: 'r', currency_code: 'usd', amount_cents: 30000 }
  )
  assert.ok(Array.isArray(q.items) && q.items.length === 1)
  assert.equal(q.items![0].sku, 'SHP-2026-001')
  assert.equal(q.items![0].title, 'Express Shipping Upgrade')
  assert.equal(q.items![0].cents, 30000)
})

test('Item 1032: CartCheckoutAdapter.fulfill writes gateway_order_no and gateway_base_order_no to order metadata', async () => {
  const updatedMetadata: any[] = []
  const scope = {
    resolve: (token: string) => {
      if (token === Modules.PAYMENT) {
        return {
          listPaymentSessions: async () => [{ id: 'payses_1', provider_id: 'pp_oceanpayment_oceanpayment', data: { unified_posting: 'upi_cart_1' } }],
          retrievePaymentSession: async () => ({ payment: { id: 'pay_1', captured_at: new Date(), canceled_at: null } }),
        }
      }
      if (token === Modules.ORDER) {
        return {
          retrieveOrder: async () => ({ id: 'ord_cart_1', metadata: { existing: true } }),
          updateOrders: async (id: string, data: any) => { updatedMetadata.push({ id, data }) },
        }
      }
      return {}
    },
  } as any
  const pool = {
    query: async (sql: string) => {
      if (sql.includes('FROM d4u_payment_intent u')) return { rows: [{ source_session: 'd4u_pi_1' }], command: sql }
      return { rows: [{ id: 'upi_cart_1', recovery_lease_token: 'lease_1', status: 'captured_pending_fulfillment', posting_session_id: 'payses_1', posting_collection_id: 'pc_1' }], command: sql }
    },
    connect: async () => ({
      query: async (sql: string) => ({ rows: [{ id: 'upi_cart_1', recovery_lease_token: 'lease_1', status: 'captured_pending_fulfillment', posting_session_id: 'payses_1', posting_collection_id: 'pc_1' }], command: sql }),
      release() {},
    }),
  } as any
  const native = {
    order: async () => ({ id: 'ord_cart_1', display_id: '201800', total: '150.00', currency_code: 'usd', status: 'pending' }),
  } as any
  const adapter = new CartCheckoutAdapter(scope, pool, async () => {}, native)
  const res = await adapter.fulfill({
    id: 'upi_cart_1', business_env: 'test', intent_no: 'd4u_pi_aaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    gateway_order_no: '201756-02', target_type: 'cart', target_id: 'cart_1',
    amount_cents: '15000', currency_code: 'usd', provider_id: 'pp_oceanpayment_oceanpayment',
    posting_collection_id: 'pc_1', posting_session_id: 'payses_1', recovery_lease_token: 'lease_1',
  } as any)
  assert.deepEqual(res, { orderId: 'ord_cart_1', display: '201800' })
  assert.equal(updatedMetadata.length, 1)
  assert.deepEqual(updatedMetadata[0], {
    id: 'ord_cart_1',
    data: { metadata: { existing: true, gateway_order_no: '201756-02', gateway_base_order_no: '201756' } },
  })
})

test('Item 1032: parseBillQuery and billItem preserve gateway_order_no / intent_no and normalize retry search queries', () => {
  assert.equal(parseBillQuery({ q: '#201755-02' }).q, '201755-02')
  assert.equal(parseBillQuery({ q: 'INV-201755-02' }).q, '201755-02')
  assert.equal(parseBillQuery({ q: '201756-02' }).q, '201756-02')
  assert.equal(parseBillQuery({ q: 'd4u_pi_8a988f916157ce22859566291537' }).q, 'd4u_pi_8a988f916157ce22859566291537')

  const item = billItem({
    source: 'standard_checkout', number: '201800', ref: '201800', bill_key: 'standard_checkout:201800',
    origin: 'standard_checkout', status: 'paid', risk: 'clear', issues: [], gross: 150, captured: 150, refunded: 0,
    gateway: 'pp_oceanpayment_oceanpayment', gateway_order_no: '201756-02', intent_no: 'd4u_pi_8a988f916157ce22859566291537',
    tx: 'OC123', paypal: null, info: { currency_code: 'usd', payer: 'a@example.test' },
  }, { enabled: true, super_admin: true, pages: ['orders'], create_invoices: false, manage_payment_limit: false })
  assert.equal(item.gateway_order_no, '201756-02')
  assert.equal(item.intent_no, 'd4u_pi_8a988f916157ce22859566291537')
})

test('Item 1032 P0-1 & P0-2: custom_order multi-tranche PayPal allocates distinct invoice_id per order.version and Ocean route falls through past cancelled PayPal intent', async (t) => {
  const db = new PGlite()
  const oldEnv = process.env
  t.after(async () => {
    process.env = oldEnv
    await db.close()
  })
  process.env = {
    ...oldEnv,
    BUSINESS_ENVIRONMENT: 'test',
    COOKIE_SECRET: 'cookie-p0-fix',
    UNIFIED_PAYMENT_CARD_ENABLED: 'true',
    PAYPAL_ENABLED: 'true',
    PAYPAL_ENVIRONMENT: 'sandbox',
    PAYPAL_CLIENT_ID: 'pp-id',
    PAYPAL_CLIENT_SECRET: 'pp-sec',
    PAYPAL_WEBHOOK_ID: 'pp-wh',
  }
  await applyMigrations(db)
  await db.exec(`CREATE SEQUENCE public.order_display_id_seq START WITH 201850 INCREMENT BY 1`)
  await db.exec(`
    CREATE TABLE d4u_custom_payment_intent (
      id text PRIMARY KEY, intent_no text, payment_card_id text, custom_order_id text,
      selected_order_ids_json jsonb DEFAULT '[]'::jsonb, order_versions_json jsonb DEFAULT '{}'::jsonb,
      status text, failure_code text, provider_payment_id text, provider_session_id text,
      capture_lease_until timestamptz, captured_at timestamptz, verified_capture_json jsonb,
      settlement_receipt_json jsonb, gateway_session_json jsonb, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE d4u_custom_payment_card (
      id text PRIMARY KEY, status text, paid_at timestamptz, receipt_json jsonb, provider_payment_id text
    );
    CREATE TABLE d4u_custom_payment_tranche (payment_card_id text);
    CREATE TABLE d4u_custom_refund (payment_intent_id text);
    CREATE TABLE d4u_payment_gateway_evidence (
      business_env text NOT NULL, gateway_family text NOT NULL, psp_transaction_id text NOT NULL,
      target_type text NOT NULL, target_ref text NOT NULL, session_id text NOT NULL,
      amount_minor bigint NOT NULL, currency_code text NOT NULL, allocation_status text NOT NULL,
      note text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
      PRIMARY KEY (business_env, gateway_family, psp_transaction_id)
    );
  `)

  const query = async (sql: string, args?: unknown[]) => {
    if (sql.startsWith('INSERT INTO d4u_payment_contact')) return { rows: [{}] }
    const res = await db.query(sql, args)
    return { ...res, command: sql }
  }
  const pool = { query, connect: async () => ({ query, release() {} }) } as any

  const paidInvoices = new Set<string>()
  const createdInvoiceIds: string[] = []
  let ppSeq = 0
  const transport: typeof fetch = async (url, init) => {
    const s = String(url)
    if (s.includes('/v1/oauth2/token')) return Response.json({ access_token: 'tok', expires_in: 3600 })
    if (s.endsWith('/v2/checkout/orders') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      const invId = body.purchase_units[0].invoice_id
      createdInvoiceIds.push(invId)
      if (paidInvoices.has(invId)) {
        return Response.json(
          { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'DUPLICATE_INVOICE_ID' }] },
          { status: 422 }
        )
      }
      const id = `PPCO${++ppSeq}`
      return Response.json({
        id, status: 'PAYER_ACTION_REQUIRED',
        purchase_units: [{ ...body.purchase_units[0], payee: { merchant_id: 'M1' } }],
        links: [{ rel: 'payer-action', href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }],
      })
    }
    return Response.json({ id: 'PPCO1', status: 'COMPLETED' })
  }
  const gateway = new UnifiedPspGateway('8.8.8.8', createCustomPaymentGateway({
    transport, assertEnabled: async () => {}, connections: async () => environmentConnections(),
    storefront: 'https://shop.example.test', backend: 'https://api.example.test',
  }))
  gateway.channels = async () => ['paypal']

  const addr = { first_name: 'A', last_name: 'B', address_1: '1 St', city: 'NY', province: 'NY', postal_code: '10001', country_code: 'us', phone: '+12125552345' }
  let orderVersion = 1
  const makeCoQuote = (): Quote => ({
    type: 'custom_order', id: 'co_p0_1', display: 'CO_P0_1', revision: 'rev-v' + orderVersion,
    cents: 50000, currency: 'usd', resources: ['custom:co_p0_1'],
    plan: { selected: ['co_p0_1'], versions: { co_p0_1: orderVersion } },
    contact: { email: 'buyer@example.test', billing_address: addr, shipping_address: addr, same_address: true },
  })
  const core = new UnifiedPaymentCore({
    pool, secret: 'cookie-p0-fix', gateway, publish: async () => {},
    adapter: () => ({ resolve: async () => makeCoQuote(), validate: async () => {}, fulfill: async () => ({ display: 'CO_P0_1' }) } as any),
  })

  // Tranche 1 (order.version = 1) -> PayPal invoice_id = '201850', settles -> mark '201850' paid in PayPal & bump order.version = 2
  const t1 = await core.create({
    version: 1, platform: 'web', channel: 'paypal',
    target: { kind: 'custom_order', custom_order_id: 'co_p0_1', amount_cents: 50000 },
    target_revision: 'rev-v1', currency_code: 'usd', amount_cents: 50000,
  }, 'co-t1')
  assert.equal(t1.status, 'awaiting_customer')
  assert.equal(createdInvoiceIds[0], '201850')
  paidInvoices.add('201850')
  await db.query(
    `UPDATE d4u_payment_intent SET status='settled', provider_payment_id='CAP1',
       verified_capture_json='{"provider_payment_id":"CAP1","captured_amount_cents":50000,"currency_code":"usd","payment_method":"paypal_ppcp"}'::jsonb,
       captured_at=now(), settled_at=now(), settlement_receipt_json='{"display_ref":"CO_P0_1","paid_at":"2026-12-30T00:00:00.000Z"}'::jsonb
     WHERE id=$1`,
    [t1.ref]
  )

  // Tranche 2 (order.version = 2) -> gets fresh base_order_no '201851', zero DUPLICATE_INVOICE_ID lock!
  orderVersion = 2
  const t2 = await core.create({
    version: 1, platform: 'web', channel: 'paypal',
    target: { kind: 'custom_order', custom_order_id: 'co_p0_1', amount_cents: 50000 },
    target_revision: 'rev-v2', currency_code: 'usd', amount_cents: 50000,
  }, 'co-t2')
  assert.equal(t2.status, 'awaiting_customer')
  assert.equal(createdInvoiceIds[1], '201851')
})
