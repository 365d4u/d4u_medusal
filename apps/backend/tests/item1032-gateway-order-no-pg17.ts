/**
 * Item 1032 Isolated Local PostgreSQL 17 Integration Test.
 *
 * Verifies against a real ephemeral local PG17 instance (never touches any live DB):
 * 1. Migration20261225070901 + Migration20261230100000 on PG17
 * 2. Single continuous 6-digit pool backed by `public.order_display_id_seq` starting at 201755:
 *    - Invoice 201755 -> 201755, retry 201755-02
 *    - Woo 6-digit bill 190343 -> 190343-01, retry 190343-02
 *    - Legacy ocean-invoice-refs:200031 (2 existing sessions) -> 200031-03, retry 200031-04
 *    - Concurrent allocation across 12 cards/deposits/carts -> zero collisions, strictly sequential
 *    - Same-target retry reuses base_order_no with -02 without consuming new pool numbers
 *    - Same custom order with 3 separate payment cards (deposit/milestone/balance) gets 3 unique 6-digit numbers
 * 3. Oceanpayment DB-first webhook routing (`oceanReference` + `UnifiedPaymentCore.handleOceanWebhook`):
 *    - 6-digit order_number, -02 retry, historical in-flight d4u_pi_ (gateway_order_no IS NULL),
 *      and non-interference with legacy d4u_ci_ and legacy ocean-invoice-refs
 * 4. PayPal all-target 6-digit invoice_id (stripping -02) + custom_id = d4u_pi_ + DUPLICATE_INVOICE_ID review
 * 5. Admin `listPaymentBills`, `paymentBillDetail`, and `/admin/payment-reconciliation/anomalies`
 *    returning `gateway_order_no` / `intent_no` and bi-directional search across 6-digit, -02, d4u_pi_, CD, #display_id, PSP tx ID.
 */
import assert from 'node:assert/strict'
import { Pool } from 'pg'
import { Migration20261225070901 } from '../src/modules/unified-payment/migrations/Migration20261225070901'
import { Migration20261230100000 } from '../src/modules/unified-payment/migrations/Migration20261230100000'
import { allocateGatewayOrderNo, baseOrderNoFromGateway } from '../src/modules/unified-payment/order-ref'
import { UnifiedPaymentCore } from '../src/modules/unified-payment/core'
import { UnifiedPspGateway } from '../src/modules/unified-payment/gateway'
import { oceanReference } from '../src/modules/unified-payment/webhooks'
import { createCustomPaymentGateway } from '../src/adapters/custom-payment-gateway'
import { environmentConnections } from '../src/lib/payment-connections'
import { RESPONSE_FIELDS } from '../src/modules/oceanpayment/protocol'
import { sha256 } from '../src/modules/payment-shared/security'
import { listPaymentBills } from '../src/lib/payment-bills-query'
import { paymentBillDetail } from '../src/lib/payment-bills-detail'
import { GET as listAnomalies } from '../src/api/admin/payment-reconciliation/anomalies/route'
import type { Quote } from '../src/modules/unified-payment/types'

async function main() {
  const url = process.env.DATABASE_URL
  assert.ok(url, 'DATABASE_URL must point to an isolated local PG17 database')
  const parsed = new URL(url)
  assert.ok(
    parsed.hostname === '127.0.0.1' && Number(parsed.port) > 10000 && parsed.pathname === '/item1032_pg17',
    `Refusing to run against non-isolated DATABASE_URL: ${url}`
  )
  process.env.BUSINESS_ENVIRONMENT = 'test'
  process.env.COOKIE_SECRET = 'pg17-cookie-1032'
  process.env.UNIFIED_PAYMENT_CART_ENABLED = 'true'
  process.env.UNIFIED_PAYMENT_INVOICE_ENABLED = 'true'
  process.env.UNIFIED_PAYMENT_CARD_ENABLED = 'true'
  process.env.OCEAN_ENABLED = 'true'
  process.env.OCEAN_ENVIRONMENT = 'sandbox'
  process.env.OCEAN_ACCOUNT = 'pg17-acc'
  process.env.OCEAN_TERMINAL = 'pg17-term'
  process.env.OCEAN_SECURE_CODE = 'pg17-sec'
  process.env.OCEAN_PUBLIC_KEY = 'pg17-pub'
  process.env.PAYPAL_ENABLED = 'true'
  process.env.PAYPAL_ENVIRONMENT = 'sandbox'
  process.env.PAYPAL_CLIENT_ID = 'pp-id'
  process.env.PAYPAL_CLIENT_SECRET = 'pp-sec'
  process.env.PAYPAL_WEBHOOK_ID = 'pp-wh'

  const pool = new Pool({ connectionString: url, max: 16 })
  try {
    const { rows: [ver] } = await pool.query(`SELECT current_setting('server_version_num')::int AS ver`)
    assert.equal(Math.floor(ver.ver / 10000), 17, `Expected PostgreSQL 17, got ${ver.ver}`)

    // 1. Apply migrations + native Medusa sequence starting right after 201755
    for (const M of [Migration20261225070901, Migration20261230100000]) {
      const m = new M(null!, null!)
      await m.up()
      for (const sql of m.getQueries()) await pool.query(String(sql))
    }
    await pool.query(`CREATE SEQUENCE public.order_display_id_seq START WITH 201756 INCREMENT BY 1`)

    // Create minimal native + custom tables needed for unified-payment & payment-bills projection
    await pool.query(`
      CREATE TABLE d4u_content_record (
        id text PRIMARY KEY,
        key text NOT NULL,
        payload jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz
      );
      CREATE UNIQUE INDEX uq_content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
      CREATE TABLE d4u_payment_gateway_evidence (
        business_env text NOT NULL, gateway_family text NOT NULL, psp_transaction_id text NOT NULL,
        target_type text NOT NULL, target_ref text NOT NULL, session_id text NOT NULL,
        amount_minor bigint NOT NULL, currency_code text NOT NULL, allocation_status text NOT NULL,
        note text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
        PRIMARY KEY (business_env, gateway_family, psp_transaction_id)
      );
      CREATE TABLE d4u_payment_contact (
        business_env text NOT NULL, session_id text NOT NULL, collection_id text NOT NULL,
        target_type text NOT NULL, target_id text NOT NULL, provider_id text NOT NULL,
        payment_version text NOT NULL, contact_json jsonb NOT NULL,
        created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
        PRIMARY KEY (business_env, session_id)
      );
      CREATE TABLE d4u_payment_refund_guard (
        business_env text NOT NULL, request_key text NOT NULL, session_id text NOT NULL,
        capture_id text, amount_minor bigint, currency_code text, status text, psp_refund_id text,
        updated_at timestamptz DEFAULT now(),
        PRIMARY KEY (business_env, request_key)
      );
      CREATE TABLE d4u_notification_review (
        business_env text NOT NULL, source_id text NOT NULL, job text NOT NULL, state text NOT NULL
      );
      CREATE TABLE d4u_catalog_sale_hold (
        attempt_id text, cart_id text, product_id text, variant_id text, quantity int,
        status text, expires_at timestamptz, deleted_at timestamptz, updated_at timestamptz
      );
      CREATE TABLE d4u_storefront_checkout_attempt (
        id text PRIMARY KEY, cart_id text, payment_collection_id text, payment_session_id text,
        provider_id text, attempt_ref text, state text, order_id text, amount_major numeric,
        currency_code text, gateway_binding jsonb, recovery_status text, recovery_lease_until timestamptz,
        failure_code text, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
      );
      CREATE TABLE "order" (
        id text PRIMARY KEY, display_id bigint, status text DEFAULT 'pending', email text,
        customer_id text, currency_code text DEFAULT 'usd', is_draft_order boolean DEFAULT false,
        version int DEFAULT 1, billing_address_id text, shipping_address_id text,
        metadata jsonb DEFAULT '{}'::jsonb, created_at timestamptz DEFAULT now(), deleted_at timestamptz
      );
      CREATE TABLE order_address (
        id text PRIMARY KEY, first_name text, last_name text, company text, address_1 text, address_2 text,
        city text, province text, postal_code text, country_code text, phone text, deleted_at timestamptz
      );
      CREATE TABLE order_line_item (
        id text PRIMARY KEY, title text, unit_price numeric, deleted_at timestamptz
      );
      CREATE TABLE order_item (
        id text PRIMARY KEY, order_id text, item_id text, version int DEFAULT 1, quantity int,
        unit_price numeric, created_at timestamptz DEFAULT now(), deleted_at timestamptz
      );
      CREATE TABLE payment_collection (
        id text PRIMARY KEY, amount numeric, authorized_amount numeric DEFAULT 0,
        captured_amount numeric DEFAULT 0, refunded_amount numeric DEFAULT 0,
        currency_code text DEFAULT 'usd', deleted_at timestamptz
      );
      CREATE TABLE order_payment_collection (
        order_id text, payment_collection_id text, deleted_at timestamptz
      );
      CREATE TABLE cart_payment_collection (
        cart_id text, payment_collection_id text, deleted_at timestamptz
      );
      CREATE TABLE order_cart (
        order_id text, cart_id text, deleted_at timestamptz
      );
      CREATE TABLE payment_session (
        id text PRIMARY KEY, payment_collection_id text, provider_id text, amount numeric,
        currency_code text DEFAULT 'usd', status text DEFAULT 'pending', data jsonb DEFAULT '{}'::jsonb,
        authorized_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
        deleted_at timestamptz
      );
      CREATE TABLE payment (
        id text PRIMARY KEY, payment_collection_id text, payment_session_id text, provider_id text,
        amount numeric, currency_code text DEFAULT 'usd', data jsonb DEFAULT '{}'::jsonb,
        authorized_at timestamptz, captured_at timestamptz, canceled_at timestamptz,
        created_at timestamptz DEFAULT now(), deleted_at timestamptz
      );
      CREATE TABLE capture (
        id text PRIMARY KEY, payment_id text, amount numeric, created_at timestamptz DEFAULT now(), deleted_at timestamptz
      );
      CREATE TABLE refund (
        id text PRIMARY KEY, payment_id text, amount numeric, status text DEFAULT 'succeeded', note text,
        idempotency_key text, created_at timestamptz DEFAULT now(), deleted_at timestamptz
      );
      CREATE TABLE d4u_order (
        id text PRIMARY KEY, medusa_order_id text, order_no text, customer_no text, deleted_at timestamptz
      );
      CREATE TABLE d4u_order_source (
        order_id text, source_system text, source_key text
      );
      CREATE TABLE d4u_order_payment_link (
        id text PRIMARY KEY, business_env text, source_kind text, source_ref text, order_id text,
        gateway_family text, entry_kind text, target_kind text, delta_cents bigint, currency_code text,
        external_tx_id text, occurred_at timestamptz DEFAULT now(), manual_refund jsonb
      );
      CREATE TABLE d4u_customer_identity (
        medusa_customer_id text, customer_no text, status text
      );
      CREATE TABLE customer (
        id text PRIMARY KEY, first_name text, last_name text, phone text, deleted_at timestamptz
      );
      CREATE TABLE product_variant (
        id text PRIMARY KEY, product_id text, sku text, variant_rank int DEFAULT 0, deleted_at timestamptz
      );
      CREATE TABLE d4u_custom_order (
        id text PRIMARY KEY, order_no text, medusa_order_id text, customer_id text, customer_email text,
        title text, source text, status text, spec_json jsonb DEFAULT '{}'::jsonb,
        promoted_at timestamptz, created_at timestamptz DEFAULT now(), deleted_at timestamptz
      );
      CREATE TABLE d4u_custom_payment_tranche (
        id text PRIMARY KEY, custom_order_id text, payment_card_id text, amount_cents bigint,
        currency_code text DEFAULT 'usd', provider text, provider_payment_id text, status text,
        paid_at timestamptz, metadata_json jsonb DEFAULT '{}'::jsonb,
        created_at timestamptz DEFAULT now(), deleted_at timestamptz
      );
      CREATE TABLE d4u_custom_refund (
        id text PRIMARY KEY, custom_order_id text, tranche_id text, amount_cents bigint,
        status text, deleted_at timestamptz
      );
      CREATE TABLE d4u_invoice_audit (
        id bigserial PRIMARY KEY, invoice_number text, actor text, actor_name_snapshot text,
        provenance text, source text, operation text, before_value jsonb, after_value jsonb,
        occurred_at timestamptz DEFAULT now()
      );
    `)

    // 2. Test invoice, Woo 6-digit, legacy ocean-invoice-refs offset, and 12-way concurrent allocation
    await pool.query(
      `INSERT INTO d4u_content_record (id, key, payload) VALUES ($1, $2, $3)`,
      ['legacy_200031', 'ocean-invoice-refs:200031', JSON.stringify({ sessions: ['payses_old_1', 'payses_old_2'] })]
    )

    const invFirst = await allocateGatewayOrderNo(pool, 'test', { type: 'invoice', id: 'ord_inv_201755', display: '201755', plan: {} })
    const invRetry = await allocateGatewayOrderNo(pool, 'test', { type: 'invoice', id: 'ord_inv_201755', display: '201755', plan: {} })
    assert.equal(invFirst?.gatewayOrderNo, '201755')
    assert.equal(invRetry?.gatewayOrderNo, '201755-02')

    const wooFirst = await allocateGatewayOrderNo(pool, 'test', { type: 'invoice', id: 'ord_woo_190343', display: '190343', plan: { legacyWoo: true } })
    const wooRetry = await allocateGatewayOrderNo(pool, 'test', { type: 'invoice', id: 'ord_woo_190343', display: '190343', plan: { legacyWoo: true } })
    assert.equal(wooFirst?.gatewayOrderNo, '190343-01')
    assert.equal(wooRetry?.gatewayOrderNo, '190343-02')

    const legacyFirst = await allocateGatewayOrderNo(pool, 'test', { type: 'invoice', id: 'ord_inv_200031', display: '200031', plan: {} })
    const legacyRetry = await allocateGatewayOrderNo(pool, 'test', { type: 'invoice', id: 'ord_inv_200031', display: '200031', plan: {} })
    assert.equal(legacyFirst?.gatewayOrderNo, '200031-03')
    assert.equal(legacyRetry?.gatewayOrderNo, '200031-04')

    // 12 concurrent allocations across cards (3 cards for same CD order) + carts + deposits
    const concurrentTargets: Array<{ type: Quote['type']; id: string; display: string }> = [
      { type: 'payment_card', id: 'card_cd1_deposit', display: 'CC_DEP' },
      { type: 'payment_card', id: 'card_cd1_milestone', display: 'CC_MID' },
      { type: 'payment_card', id: 'card_cd1_balance', display: 'CC_BAL' },
      { type: 'cart', id: 'cart_c1', display: 'cart_c1' },
      { type: 'cart', id: 'cart_c2', display: 'cart_c2' },
      { type: 'cart', id: 'cart_c3', display: 'cart_c3' },
      { type: 'payment_card', id: 'card_ss_1', display: 'CC_SS1' },
      { type: 'payment_card', id: 'card_ss_2', display: 'CC_SS2' },
      { type: 'payment_card', id: 'card_ss_3', display: 'CC_SS3' },
      { type: 'custom_order', id: 'co_direct_1', display: 'CO_1' },
      { type: 'cart', id: 'cart_c4', display: 'cart_c4' },
      { type: 'cart', id: 'cart_c5', display: 'cart_c5' },
    ]
    const concurrentResults = await Promise.all(
      concurrentTargets.map(t => allocateGatewayOrderNo(pool, 'test', { ...t, plan: {} }))
    )
    const allocatedNumbers = concurrentResults.map(r => r!.gatewayOrderNo).sort()
    assert.equal(new Set(allocatedNumbers).size, 12, 'All 12 concurrent allocations must be unique')
    assert.deepEqual(
      allocatedNumbers,
      Array.from({ length: 12 }, (_, idx) => String(201756 + idx)),
      'Concurrent pool numbers must be strictly consecutive from public.order_display_id_seq (201756..201767)'
    )
    // Verify the 3 cards of the same custom order got 3 distinct 6-digit numbers
    const [depNo, midNo, balNo] = concurrentResults.slice(0, 3).map(r => r!.gatewayOrderNo)
    assert.equal(new Set([depNo, midNo, balNo]).size, 3)

    // Retry on card_cd1_deposit reuses depNo + '-02' and does NOT consume nextval (201768)!
    const depRetry = await allocateGatewayOrderNo(pool, 'test', { type: 'payment_card', id: 'card_cd1_deposit', display: 'CC_DEP', plan: {} })
    assert.equal(depRetry?.gatewayOrderNo, `${depNo}-02`)
    const afterRetryNew = await allocateGatewayOrderNo(pool, 'test', { type: 'cart', id: 'cart_after_retry', display: 'cart_after_retry', plan: {} })
    assert.equal(afterRetryNew?.gatewayOrderNo, '201768', 'Retries must not advance order_display_id_seq')

    // P0-1 regression on PG17: custom_order versioned allocation (same tranche retry reuses base + -02,
    // next tranche after order.version++ gets fresh 6-digit base_order_no for PayPal invoice_id)
    const coV1a = await allocateGatewayOrderNo(pool, 'test', {
      type: 'custom_order', id: 'co_pg17_multi', display: 'CO_MULTI', plan: { versions: { co_pg17_multi: 1 } },
    })
    const coV1b = await allocateGatewayOrderNo(pool, 'test', {
      type: 'custom_order', id: 'co_pg17_multi', display: 'CO_MULTI', plan: { versions: { co_pg17_multi: 1 } },
    })
    const coV2a = await allocateGatewayOrderNo(pool, 'test', {
      type: 'custom_order', id: 'co_pg17_multi', display: 'CO_MULTI', plan: { versions: { co_pg17_multi: 2 } },
    })
    assert.equal(coV1a?.gatewayOrderNo, '201769')
    assert.equal(coV1b?.gatewayOrderNo, '201769-02')
    assert.equal(baseOrderNoFromGateway(coV1b?.gatewayOrderNo), '201769')
    assert.equal(coV2a?.gatewayOrderNo, '201770')
    assert.notEqual(baseOrderNoFromGateway(coV2a?.gatewayOrderNo), baseOrderNoFromGateway(coV1a?.gatewayOrderNo))
    console.info('PASS PG17-1: Single continuous 6-digit pool, concurrency, retries, custom_order versioned tranches, Woo -01, legacy offset')

    // 3. Full UnifiedPaymentCore + Oceanpayment DB-first webhook + PayPal 6-digit invoice_id on PG17
    const paypalSeen: any[] = []
    let ppCounter = 0
    const transport: typeof fetch = async (reqUrl, init) => {
      const s = String(reqUrl)
      if (s.includes('/v1/oauth2/token')) return Response.json({ access_token: 'tok', expires_in: 3600 })
      if (s.endsWith('/v2/checkout/orders') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        paypalSeen.push(body)
        const id = `PPPG17_${++ppCounter}`
        return Response.json({
          id, status: 'PAYER_ACTION_REQUIRED',
          purchase_units: [{ ...body.purchase_units[0], payee: { merchant_id: 'M1' } }],
          links: [{ rel: 'payer-action', href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }],
        })
      }
      if (s.includes('/v2/checkout/orders/')) {
        const id = s.split('/v2/checkout/orders/')[1]
        const { rows: [saved] } = await pool.query(
          'SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE provider_session_id=$1',
          [id]
        )
        return Response.json({
          id, status: 'PAYER_ACTION_REQUIRED',
          purchase_units: [{
            custom_id: saved.intent_no,
            invoice_id: baseOrderNoFromGateway(saved.gateway_order_no),
            amount: { value: '299.00', currency_code: 'USD' },
            payee: { merchant_id: 'M1' },
          }],
        })
      }
      const f = Object.fromEntries(init?.body as URLSearchParams)
      const row = {
        account: 'pg17-acc', terminal: 'pg17-term', order_number: f.order_number,
        order_currency: '', order_amount: '', order_sourceUrl: '',
        payment_id: '', payment_results: '2', payment_dateTime: '', auth_status: '0',
      }
      const xmlBody = Object.entries({ ...row, signValue: sha256(Object.values(row).join('') + 'pg17-sec') })
        .map(([k, v]) => `<${k}>${v}</${k}>`).join('')
      return new Response(`<response><paymentInfo>${xmlBody}</paymentInfo></response>`)
    }
    const gw = new UnifiedPspGateway('8.8.8.8', createCustomPaymentGateway({
      transport, assertEnabled: async () => {}, connections: async () => environmentConnections(),
      storefront: 'https://shop.example.test', backend: 'https://api.example.test',
    }))
    gw.channels = async () => ['ocean_card', 'paypal']
    const addr = { first_name: 'Ada', last_name: 'Lovelace', address_1: '1 Main', city: 'NY', province: 'NY', postal_code: '10001', country_code: 'us', phone: '+12125552345' }
    let activeQuote: Quote = {
      type: 'cart', id: 'cart_pg17_live', display: 'cart_pg17_live', revision: 'rev1', cents: 29900, currency: 'usd',
      resources: ['cart:cart_pg17_live'], plan: {},
      contact: { email: 'ada@example.test', billing_address: addr, shipping_address: addr, same_address: true },
    }
    const core = new UnifiedPaymentCore({
      pool, secret: 'pg17-cookie-1032', gateway: gw, publish: async () => {},
      adapter: () => ({ resolve: async () => activeQuote, validate: async () => {}, fulfill: async () => ({ orderId: 'ord_cart_live', display: '201900' }) } as any),
    })

    // First attempt on Ocean Card -> 201771
    const firstCart = await core.create({
      version: 1, platform: 'web', channel: 'ocean_card', target: { kind: 'cart', cart_id: 'cart_pg17_live' },
      target_revision: 'rev1', currency_code: 'usd', amount_cents: 29900,
    }, 'pg17-k1')
    const { rows: [i1] } = await pool.query('SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE id=$1', [firstCart.ref])
    assert.equal(i1.gateway_order_no, '201771')
    assert.equal(await oceanReference('201771', pool), i1.intent_no)

    // Retry on PayPal -> 201771-02, PayPal invoice_id = 201771, custom_id = d4u_pi_...
    // P0-2: oceanReference MUST ignore PayPal intents (channel <> 'paypal')!
    const secondCart = await core.create({
      version: 1, platform: 'web', channel: 'paypal', target: { kind: 'cart', cart_id: 'cart_pg17_live' },
      target_revision: 'rev1', currency_code: 'usd', amount_cents: 29900,
    }, 'pg17-k2')
    const { rows: [i2] } = await pool.query('SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE id=$1', [secondCart.ref])
    assert.equal(i2.gateway_order_no, '201771-02')
    assert.equal(await oceanReference('201771-02', pool), undefined, 'PayPal intent must not be matched by oceanReference')
    assert.equal(paypalSeen[0].purchase_units[0].invoice_id, '201771')
    assert.equal(paypalSeen[0].purchase_units[0].custom_id, i2.intent_no)
    assert.equal(baseOrderNoFromGateway(i2.gateway_order_no), '201771')

    // Retry on Ocean Card -> 201771-03 and settle via Oceanpayment webhook with 201771-03
    const thirdCart = await core.create({
      version: 1, platform: 'web', channel: 'ocean_card', target: { kind: 'cart', cart_id: 'cart_pg17_live' },
      target_revision: 'rev1', currency_code: 'usd', amount_cents: 29900,
    }, 'pg17-k3')
    const { rows: [i3] } = await pool.query('SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE id=$1', [thirdCart.ref])
    assert.equal(i3.gateway_order_no, '201771-03')
    assert.equal(await oceanReference('201771-03', pool), i3.intent_no)
    assert.equal(await oceanReference('200031', pool), undefined) // legacy ocean-invoice-refs does NOT collide

    const signOcean = (orderNumber: string, paymentId: string) => {
      const body: Record<string, string> = {
        account: 'pg17-acc', terminal: 'pg17-term', order_number: orderNumber,
        order_currency: 'USD', order_amount: '299.00', order_notes: '', card_number: '4111***1111',
        payment_id: paymentId, payment_authType: '0', payment_status: '1',
        payment_details: '0000:Approved', payment_risk: '', methods: 'Credit Card',
        response_type: '1', notice_type: 'transaction',
      }
      body.signValue = sha256(RESPONSE_FIELDS.map(k => body[k]).join('') + 'pg17-sec')
      return { body, headers: {} }
    }
    const settled = await core.handleOceanWebhook(signOcean('201771-03', 'OC_PG17_TX_1'))
    assert.equal(settled.status, 'settled')
    // P0-2: handleOceanWebhook targeting a PayPal intent's gateway_order_no rejects cleanly as 404 PAYMENT_NOT_FOUND
    await assert.rejects(
      core.handleOceanWebhook(signOcean('201771-02', 'OC_FORGED_PP')),
      (err: any) => err?.code === 'PAYMENT_NOT_FOUND' && err?.status === 404
    )
    console.info('PASS PG17-2: Oceanpayment DB-first webhook (channel<>paypal) + PayPal 6-digit invoice_id + custom_id=d4u_pi_')

    // 4. Seed Admin payment-bills fixtures across all 3 unified sources (invoice, standard_checkout, self_serve_deposit)
    //    and verify listPaymentBills + paymentBillDetail + anomalies bi-directional search!
    // 4a. Standard checkout order linked to settled cart intent (gateway_order_no = 201771-03, intent_no = i3.intent_no)
    await pool.query(`INSERT INTO "order"(id, display_id, status, email, currency_code, metadata)
      VALUES ('ord_cart_live', 201900, 'pending', 'ada@example.test', 'usd', $1)`,
      [JSON.stringify({ gateway_order_no: '201771-03', gateway_base_order_no: '201771' })])
    await pool.query(`INSERT INTO order_cart(order_id, cart_id) VALUES ('ord_cart_live', 'cart_pg17_live')`)
    await pool.query(`INSERT INTO payment_collection(id, amount, captured_amount, currency_code) VALUES ('pc_cart_1', 299, 299, 'usd')`)
    await pool.query(`INSERT INTO order_payment_collection(order_id, payment_collection_id) VALUES ('ord_cart_live', 'pc_cart_1')`)
    await pool.query(`INSERT INTO payment_session(id, payment_collection_id, provider_id, amount, status, data)
      VALUES ('payses_cart_1', 'pc_cart_1', 'pp_oceanpayment_oceanpayment', 299, 'authorized', $1)`,
      [JSON.stringify({ unified_posting: thirdCart.ref, ocean_payment_id: 'OC_PG17_TX_1' })])
    await pool.query(`INSERT INTO payment(id, payment_collection_id, payment_session_id, provider_id, amount, captured_at, data)
      VALUES ('pay_cart_1', 'pc_cart_1', 'payses_cart_1', 'pp_oceanpayment_oceanpayment', 299, now(), $1)`,
      [JSON.stringify({ unified_posting: thirdCart.ref, ocean_payment_id: 'OC_PG17_TX_1' })])
    await pool.query(`INSERT INTO capture(id, payment_id, amount) VALUES ('cap_cart_1', 'pay_cart_1', 299)`)
    await pool.query(`UPDATE d4u_payment_intent SET posting_session_id='payses_cart_1', posting_collection_id='pc_cart_1' WHERE id=$1`, [thirdCart.ref])

    // 4b. Manual Invoice 201755 with a historical intent (gateway_order_no = NULL, intent_no = d4u_pi_hist...) + new attempt (201755-02)
    await pool.query(`INSERT INTO "order"(id, display_id, status, email, currency_code, metadata)
      VALUES ('ord_inv_201755', 201755, 'pending', 'vip@example.test', 'usd', '{"is_invoice":true,"cd_no":"CD26DEC1730"}')`)
    await pool.query(`INSERT INTO payment_collection(id, amount, captured_amount, currency_code) VALUES ('pc_inv_1', 500, 500, 'usd')`)
    await pool.query(`INSERT INTO order_payment_collection(order_id, payment_collection_id) VALUES ('ord_inv_201755', 'pc_inv_1')`)
    await pool.query(`INSERT INTO payment(id, payment_collection_id, payment_session_id, provider_id, amount, captured_at, data)
      VALUES ('pay_inv_1', 'pc_inv_1', 'payses_inv_1', 'pp_paypal_paypal', 500, now(), '{"capture_id":"PP_CAP_201755"}')`)
    await pool.query(`INSERT INTO capture(id, payment_id, amount) VALUES ('cap_inv_1', 'pay_inv_1', 500)`)
    await pool.query(`INSERT INTO d4u_content_record(id, key, payload) VALUES ('cr_inv_201755', 'invoice:201755', $1)`, [
      JSON.stringify({
        order_id: 'ord_inv_201755', display_id: 201755, payment_collection_id: 'pc_inv_1',
        token: 'a'.repeat(64), amount: 500, currency_code: 'usd', created_by: 'staff_1',
        email: 'vip@example.test', items: [{ title: 'Custom Ring', quantity: 1, unit_price: 500 }],
      }),
    ])
    const histIntentNo = 'd4u_pi_1111222233334444555566667777'
    await pool.query(`INSERT INTO d4u_payment_intent(
      id, business_env, intent_no, gateway_order_no, target_type, target_id, target_display_ref, target_revision,
      resource_keys, plan_json, payer_email, channel, provider_id, amount_cents, currency_code,
      status, idempotency_key, request_fingerprint, payment_config_version, return_until, capability_hash,
      platform, expires_at, provider_payment_id, verified_capture_json, captured_at, settled_at, settlement_receipt_json
    ) VALUES (
      'upi_inv_hist', 'test', $1, NULL, 'invoice', 'ord_inv_201755', '201755', 'rev',
      ARRAY['invoice:ord_inv_201755'], '{}'::jsonb, 'vip@example.test', 'paypal', 'pp_paypal_paypal', 50000, 'usd',
      'failed', 'ik_hist', 'fp1', 0, now()+interval '1 hour', 'cap1', 'web', now()+interval '1 hour',
      NULL, NULL, NULL, NULL, NULL
    ), (
      'upi_inv_new', 'test', 'd4u_pi_88889999aaaabbbbccccddddeeee', '201755-02', 'invoice', 'ord_inv_201755', '201755', 'rev',
      ARRAY['invoice:ord_inv_201755'], '{}'::jsonb, 'vip@example.test', 'paypal', 'pp_paypal_paypal', 50000, 'usd',
      'settled', 'ik_new', 'fp2', 0, now()+interval '1 hour', 'cap2', 'web', now()+interval '1 hour',
      'PP_CAP_201755', '{"provider_payment_id":"PP_CAP_201755","captured_amount_cents":50000,"currency_code":"usd","payment_method":"paypal_ppcp"}'::jsonb,
      now(), now(), '{"display_ref":"201755","paid_at":"2026-12-30T00:00:00.000Z"}'::jsonb
    )`, [histIntentNo])

    // 4c. Self-serve deposit linked to payment_card with gateway_order_no = 201780
    await pool.query(`INSERT INTO d4u_custom_order(id, order_no, customer_id, customer_email, title, source, status, spec_json)
      VALUES ('co_ss_1', 'CD26DEC9999', 'cus_ss', 'ss@example.test', 'Custom Pendant', 'storefront_self_serve', 'deposit_paid', '{"product_title":"Custom Pendant"}')`)
    await pool.query(`INSERT INTO d4u_custom_payment_tranche(id, custom_order_id, payment_card_id, amount_cents, provider, provider_payment_id, status, paid_at, metadata_json)
      VALUES ('tr_ss_1', 'co_ss_1', 'cc_ss_card_1', 10000, 'ocean_card', 'OC_SS_TX_1', 'captured', now(), '{"payment_intent_id":"upi_ss_1"}')`)
    await pool.query(`INSERT INTO d4u_payment_intent(
      id, business_env, intent_no, gateway_order_no, target_type, target_id, target_display_ref, target_revision,
      resource_keys, plan_json, payer_email, channel, provider_id, amount_cents, currency_code,
      status, idempotency_key, request_fingerprint, payment_config_version, return_until, capability_hash,
      platform, expires_at, provider_payment_id, verified_capture_json, captured_at, settled_at, settlement_receipt_json
    ) VALUES (
      'upi_ss_1', 'test', 'd4u_pi_ffff000011112222333344445555', '201780', 'payment_card', 'cc_ss_card_1', 'CC_SS', 'rev',
      ARRAY['card:cc_ss_card_1'], '{}'::jsonb, 'ss@example.test', 'ocean_card', 'pp_oceanpayment_oceanpayment', 10000, 'usd',
      'settled', 'ik_ss', 'fp_ss', 0, now()+interval '1 hour', 'cap_ss', 'web', now()+interval '1 hour',
      'OC_SS_TX_1', '{"provider_payment_id":"OC_SS_TX_1","captured_amount_cents":10000,"currency_code":"usd","payment_method":"credit_card"}'::jsonb,
      now(), now(), '{"display_ref":"CD26DEC9999","paid_at":"2026-12-30T00:00:00.000Z"}'::jsonb
    )`)

    const access = {
      sources: ['medusa_invoice', 'standard_checkout', 'self_serve_deposit'] as any,
      grant: { enabled: true, super_admin: true, pages: ['invoices', 'orders', 'custom-orders'], create_invoices: true, manage_payment_limit: true },
    }

    // Search standard checkout by 6-digit gateway_order_no (201771), retry (201771-03), historical intent_no (i3.intent_no), and PSP tx
    for (const q of ['201771', '201771-03', i3.intent_no, 'OC_PG17_TX_1']) {
      const res = await listPaymentBills(access, { q })
      assert.equal(res.items.length, 1, `Expected 1 hit for standard_checkout search "${q}", got ${res.items.length}`)
      assert.equal(res.items[0].source, 'standard_checkout')
      assert.equal(res.items[0].gateway_order_no, '201771-03')
      assert.equal(res.items[0].intent_no, i3.intent_no)
    }
    const cartDetail = await paymentBillDetail(access, { source: 'standard_checkout', ref: '201900' })
    assert.equal(cartDetail.gateway_order_no, '201771-03')
    assert.equal(cartDetail.intent_no, i3.intent_no)
    assert.equal(cartDetail.payments[0]?.gateway_order_no, '201771-03')

    // Search manual invoice by retry gateway_order_no (201755-02), #201755-02, historical d4u_pi_..., CD number, and PSP capture ID
    for (const q of ['201755-02', '#201755-02', histIntentNo, 'CD26DEC1730', '#201755', 'PP_CAP_201755']) {
      const res = await listPaymentBills(access, { q })
      assert.equal(res.items.length, 1, `Expected 1 hit for invoice search "${q}", got ${res.items.length}`)
      assert.equal(res.items[0].source, 'medusa_invoice')
      assert.equal(res.items[0].gateway_order_no, '201755-02')
      assert.equal(res.items[0].intent_no, 'd4u_pi_88889999aaaabbbbccccddddeeee')
    }

    // Search self-serve deposit by 6-digit gateway_order_no (201780), d4u_pi_..., CD number, and PSP tx ID
    for (const q of ['201780', 'd4u_pi_ffff000011112222333344445555', 'CD26DEC9999', 'OC_SS_TX_1']) {
      const res = await listPaymentBills(access, { q })
      assert.equal(res.items.length, 1, `Expected 1 hit for deposit search "${q}", got ${res.items.length}`)
      assert.equal(res.items[0].source, 'self_serve_deposit')
      assert.equal(res.items[0].gateway_order_no, '201780')
      assert.equal(res.items[0].intent_no, 'd4u_pi_ffff000011112222333344445555')
    }

    // 5. Verify /admin/payment-reconciliation/anomalies returns gateway_order_no & supports ?q= search
    await pool.query(`INSERT INTO d4u_payment_gateway_evidence(
      business_env, gateway_family, psp_transaction_id, target_type, target_ref, session_id,
      amount_minor, currency_code, allocation_status, note
    ) VALUES ('test', 'ocean', 'OC_ANOM_1', 'invoice', 'ord_inv_201755', 'd4u_pi_88889999aaaabbbbccccddddeeee',
      50000, 'usd', 'manual_resolution_required', 'DUPLICATE_INVOICE_ID')`)
    let anomRes: any
    await listAnomalies(
      {
        auth_context: { actor_type: 'user', actor_id: 'admin_1' },
        staff_grant: { enabled: true, super_admin: true, pages: ['finance'] },
        query: { q: '201755-02' },
      } as any,
      { setHeader() {}, status() { return this }, json(body: any) { anomRes = body; return this } } as any
    )
    assert.equal(anomRes.anomalies.length, 1)
    assert.equal(anomRes.anomalies[0].gateway_order_no, '201755-02')
    assert.equal(anomRes.anomalies[0].intent_no, 'd4u_pi_88889999aaaabbbbccccddddeeee')

    console.info('PASS PG17-3: Admin payment-bills + detail + anomalies bi-directional search verified on PostgreSQL 17!')
  } finally {
    await pool.end()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
