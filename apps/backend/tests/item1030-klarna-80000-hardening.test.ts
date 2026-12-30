import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { createCustomPaymentGateway } from '../src/adapters/custom-payment-gateway'
import { environmentConnections } from '../src/lib/payment-connections'
import { RESPONSE_FIELDS } from '../src/modules/oceanpayment/protocol'
import { oceanFinality } from '../src/modules/payment-shared/ocean-finality'
import { sha256 } from '../src/modules/payment-shared/security'
import { UnifiedPspGateway } from '../src/modules/unified-payment/gateway'
import { UnifiedPaymentCore } from '../src/modules/unified-payment/core'
import { Migration20261225070901 } from '../src/modules/unified-payment/migrations/Migration20261225070901'
import { Migration20261230100000 } from '../src/modules/unified-payment/migrations/Migration20261230100000'
import type { Quote } from '../src/modules/unified-payment/types'

function xml(row: Record<string, string>) {
  return Object.entries(row)
    .map(([key, value]) => `<${key}>${value}</${key}>`)
    .join('')
}

test('Item 1030: ocean_80000 extends clearing_until to 12h, throttles sweep 2m->10m, exits awaiting_clearing on auth_status=2, and captures on auth_status=3 or auth_status=1 with payment_debitTime', async (t) => {
  const db = new PGlite()
  const old = process.env
  t.after(async () => {
    process.env = old
    await db.close()
  })

  const account = 'k-acc'
  const terminal = 'k-term'
  const code = 'k-secret'
  process.env = {
    ...old,
    BUSINESS_ENVIRONMENT: 'test',
    COOKIE_SECRET: 'cookie-secret-1030',
    UNIFIED_PAYMENT_CART_ENABLED: 'true',
    OCEAN_ENABLED: 'true',
    OCEAN_ENVIRONMENT: 'sandbox',
    OCEAN_ACCOUNT: 'main',
    OCEAN_TERMINAL: 'main',
    OCEAN_SECURE_CODE: 'main',
    OCEAN_KLARNA_ENABLED: 'true',
    OCEAN_KLARNA_ACCOUNT: account,
    OCEAN_KLARNA_TERMINAL: terminal,
    OCEAN_KLARNA_SECURE_CODE: code,
  }

  const migration = new Migration20261225070901(null!, null!)
  await migration.up()
  for (const sql of migration.getQueries()) await db.exec(String(sql))
  const migration2 = new Migration20261230100000(null!, null!)
  await migration2.up()
  for (const sql of migration2.getQueries()) await db.exec(String(sql))
  await db.exec(`
    CREATE TABLE d4u_catalog_sale_hold (
      attempt_id text,
      status text,
      expires_at timestamptz,
      deleted_at timestamptz,
      updated_at timestamptz
    );
    CREATE TABLE d4u_payment_gateway_evidence (
      business_env text NOT NULL,
      gateway_family text NOT NULL,
      psp_transaction_id text NOT NULL,
      target_type text NOT NULL,
      target_ref text NOT NULL,
      session_id text NOT NULL,
      amount_minor bigint NOT NULL,
      currency_code text NOT NULL,
      allocation_status text NOT NULL,
      note text,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      PRIMARY KEY (business_env, gateway_family, psp_transaction_id)
    );
    CREATE TABLE d4u_content_record (
      id text PRIMARY KEY,
      key text UNIQUE,
      value jsonb,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      deleted_at timestamptz
    );
  `)

  const query = async (sql: string, args?: unknown[]) => {
    if (sql.startsWith('WITH linked AS')) return { rows: [] }
    if (sql.startsWith('INSERT INTO d4u_payment_contact')) return { rows: [{}] }
    if (sql.includes('d4u_payment_notification_outbox')) return { rows: [] }
    const result = await db.query(sql, args)
    return { ...result, command: sql }
  }
  const pool = { query, connect: async () => ({ query, release() {} }) } as any

  let queryResponse: {
    payment_results: string
    auth_status: string
    payment_debitTime?: string
  } = {
    payment_results: '-1',
    auth_status: '1',
  }

  let tradeSeq = 0
  const transport: typeof fetch = async (url, init) => {
    const f = Object.fromEntries(init?.body as URLSearchParams)
    if (String(url).endsWith('/sendTrade')) {
      const pid = `KLARNA_TRADE_${++tradeSeq}`
      const reply = {
        account,
        terminal,
        order_number: f.order_number,
        order_currency: 'USD',
        order_amount: '100.00',
        order_notes: '',
        payment_id: pid,
        pay_url: 'https://test-secure.oceanpayment.com/redirect',
        pay_results: '1',
        pay_details: '0000:Success',
      }
      return new Response(
        `<respon>${xml({ ...reply, signValue: sha256(Object.values(reply).join('') + code) })}</respon>`
      )
    }
    const intentRow = (
      await db.query<{ provider_session_id: string }>(
        'SELECT provider_session_id FROM d4u_payment_intent WHERE gateway_order_no=$1 OR intent_no=$1',
        [f.order_number]
      )
    ).rows[0]
    const row: Record<string, string> = {
      account,
      terminal,
      order_number: f.order_number,
      order_currency: 'USD',
      order_amount: '100.00',
      order_sourceUrl: '',
      payment_id: intentRow?.provider_session_id ?? 'KLARNA_TRADE_1',
      payment_results: queryResponse.payment_results,
      payment_dateTime: '2026-12-20 13:00:00',
      auth_status: queryResponse.auth_status,
    }
    const signValue = sha256(Object.values(row).join('') + code)
    const fullRow: Record<string, string> = {
      ...row,
      ...(queryResponse.payment_debitTime !== undefined
        ? { payment_debitTime: queryResponse.payment_debitTime }
        : {}),
      signValue,
    }
    return new Response(`<response><paymentInfo>${xml(fullRow)}</paymentInfo></response>`)
  }

  const gateway = new UnifiedPspGateway(
    '8.8.8.8',
    createCustomPaymentGateway({
      transport,
      assertEnabled: async () => {},
      connections: async () => environmentConnections(),
      storefront: 'https://shop.example.test',
      backend: 'https://api.example.test',
    })
  )
  gateway.channels = async () => ['klarna']

  const address = {
    first_name: 'Test',
    last_name: 'Buyer',
    country_code: 'us',
    city: 'New York',
    province: 'NY',
    postal_code: '10001',
    address_1: '100 Fifth Ave',
    phone: '+12125552345',
  }
  const makeQuote = (cartId: string): Quote => ({
    type: 'cart',
    id: cartId,
    display: cartId,
    revision: 'rev-1',
    cents: 10000,
    currency: 'usd',
    plan: {},
    resources: [`cart:${cartId}`],
    contact: {
      email: 'buyer@example.test',
      billing_address: address,
      shipping_address: address,
      same_address: true,
    },
  })

  let activeQuote = makeQuote('cart_1030_1')
  const fulfilled: string[] = []
  const core = new UnifiedPaymentCore({
    pool,
    secret: 'cookie-secret-1030',
    gateway,
    publish: async () => {},
    adapter: () =>
      ({
        resolve: async () => activeQuote,
        validate: async () => {},
        fulfill: async (i: { id: string }) => {
          fulfilled.push(i.id)
          return { orderId: `ord_${i.id}`, display: '201755' }
        },
      }) as any,
  })

  const send80000Webhook = async (intentNo: string, paymentId: string) => {
    const body: Record<string, string> = {
      account,
      terminal,
      order_number: intentNo,
      order_currency: 'USD',
      order_amount: '100.00',
      order_notes: '',
      card_number: '',
      payment_id: paymentId,
      payment_authType: '1',
      payment_status: '-1',
      payment_details: '80000:Transaction pending',
      payment_risk: '',
      methods: 'Klarna',
      notice_type: 'transaction',
      response_type: '1',
    }
    body.signValue = sha256(RESPONSE_FIELDS.map((k) => body[k] ?? '').join('') + code)
    return core.handleOceanWebhook({ body } as any)
  }

  // 1. Create Klarna intent, hold cart, receive 80000 webhook -> 12h clearing_until + hold extended
  const created = await core.create(
    {
      version: 1,
      platform: 'web',
      channel: 'klarna',
      target: { kind: 'cart', cart_id: activeQuote.id },
      target_revision: activeQuote.revision,
      currency_code: 'usd',
      amount_cents: 10000,
    } as any,
    'idem-1030-1'
  )
  await db.query(
    "INSERT INTO d4u_catalog_sale_hold VALUES ($1, 'held', now() + interval '15 minutes', NULL, now())",
    [created.ref]
  )
  const intentRow1 = (
    await db.query<{ intent_no: string; gateway_order_no: string | null; provider_session_id: string }>(
      'SELECT intent_no, gateway_order_no, provider_session_id FROM d4u_payment_intent WHERE id=$1',
      [created.ref]
    )
  ).rows[0]

  const approvedView = await send80000Webhook(intentRow1.gateway_order_no ?? intentRow1.intent_no, intentRow1.provider_session_id)
  assert.equal(approvedView.status, 'awaiting_clearing')
  assert.equal(approvedView.clearing_kind, 'ocean_80000')

  const windowCheck = (
    await db.query<{
      clearing_hours: number
      hold_matches: boolean
      evidence_count: number
    }>(
      `SELECT
        EXTRACT(EPOCH FROM (i.clearing_until - i.authorized_at)) / 3600.0 AS clearing_hours,
        (h.expires_at >= i.clearing_until) AS hold_matches,
        (SELECT count(*)::int FROM d4u_payment_gateway_evidence) AS evidence_count
      FROM d4u_payment_intent i
      JOIN d4u_catalog_sale_hold h ON h.attempt_id = i.id
      WHERE i.id = $1`,
      [created.ref]
    )
  ).rows[0]
  assert.ok(
    Math.abs(Number(windowCheck.clearing_hours) - 12) < 0.05,
    `Expected ~12h clearing_until, got ${windowCheck.clearing_hours}`
  )
  assert.equal(windowCheck.hold_matches, true, 'Cart sale hold must extend to 12h clearing_until')
  assert.equal(windowCheck.evidence_count, 0, '80000 must never write gateway evidence')

  // 2. Stepped polling: within 1h of authorized_at -> +2 minutes; after 1h -> +10 minutes
  queryResponse = { payment_results: '1', auth_status: '1' } // still pre-auth without debitTime -> must stay awaiting_clearing
  await db.query("UPDATE d4u_payment_intent SET next_recovery_at = now() - interval '1 second' WHERE id=$1", [
    created.ref,
  ])
  await core.sweep(false)
  const earlyPoll = (
    await db.query<{ status: string; next_minutes: number }>(
      "SELECT status, EXTRACT(EPOCH FROM (next_recovery_at - now())) / 60.0 AS next_minutes FROM d4u_payment_intent WHERE id=$1",
      [created.ref]
    )
  ).rows[0]
  assert.equal(earlyPoll.status, 'awaiting_clearing')
  assert.ok(
    Number(earlyPoll.next_minutes) > 1.5 && Number(earlyPoll.next_minutes) <= 2.2,
    `Expected ~2m next_recovery_at within first hour, got ${earlyPoll.next_minutes}`
  )

  // Move authorized_at > 1 hour ago -> sweep should schedule +10 minutes
  await db.query(
    "UPDATE d4u_payment_intent SET authorized_at = now() - interval '65 minutes', next_recovery_at = now() - interval '1 second' WHERE id=$1",
    [created.ref]
  )
  await core.sweep(false)
  const latePoll = (
    await db.query<{ status: string; next_minutes: number }>(
      "SELECT status, EXTRACT(EPOCH FROM (next_recovery_at - now())) / 60.0 AS next_minutes FROM d4u_payment_intent WHERE id=$1",
      [created.ref]
    )
  ).rows[0]
  assert.equal(latePoll.status, 'awaiting_clearing')
  assert.ok(
    Number(latePoll.next_minutes) > 9.5 && Number(latePoll.next_minutes) <= 10.2,
    `Expected ~10m next_recovery_at after 1 hour, got ${latePoll.next_minutes}`
  )

  // 3. auth_status='2' (pre-auth cancelled) must exit awaiting_clearing -> failed & unblock retry
  queryResponse = { payment_results: '1', auth_status: '2' }
  await db.query("UPDATE d4u_payment_intent SET next_recovery_at = now() - interval '1 second' WHERE id=$1", [
    created.ref,
  ])
  await core.sweep(false)
  const cancelledRow = (
    await db.query<{ status: string; failure_code: string | null }>(
      'SELECT status, failure_code FROM d4u_payment_intent WHERE id=$1',
      [created.ref]
    )
  ).rows[0]
  assert.equal(cancelledRow.status, 'failed')
  assert.equal(cancelledRow.failure_code, 'PAYMENT_FAILED')
  assert.equal(fulfilled.length, 0)

  // 4. Fallback capture via check/normal when payment_results='1' && auth_status='1' && explicit payment_debitTime
  activeQuote = makeQuote('cart_1030_2')
  const created2 = await core.create(
    {
      version: 1,
      platform: 'web',
      channel: 'klarna',
      target: { kind: 'cart', cart_id: activeQuote.id },
      target_revision: activeQuote.revision,
      currency_code: 'usd',
      amount_cents: 10000,
    } as any,
    'idem-1030-2'
  )
  const intentRow2 = (
    await db.query<{ intent_no: string; gateway_order_no: string | null; provider_session_id: string }>(
      'SELECT intent_no, gateway_order_no, provider_session_id FROM d4u_payment_intent WHERE id=$1',
      [created2.ref]
    )
  ).rows[0]
  await send80000Webhook(intentRow2.gateway_order_no ?? intentRow2.intent_no, intentRow2.provider_session_id)

  // First: payment_results='-1' WITH payment_debitTime must NOT capture
  queryResponse = {
    payment_results: '-1',
    auth_status: '1',
    payment_debitTime: '2026-12-20 14:00:17',
  }
  await db.query("UPDATE d4u_payment_intent SET next_recovery_at = now() - interval '1 second' WHERE id=$1", [
    created2.ref,
  ])
  await core.sweep(false)
  assert.equal(
    (await db.query<{ status: string }>('SELECT status FROM d4u_payment_intent WHERE id=$1', [created2.ref])).rows[0]
      .status,
    'awaiting_clearing'
  )

  // Next: payment_results='1' && auth_status='1' WITH valid payment_debitTime captures & settles!
  queryResponse = {
    payment_results: '1',
    auth_status: '1',
    payment_debitTime: '2026-12-20 14:00:17',
  }
  await db.query("UPDATE d4u_payment_intent SET next_recovery_at = now() - interval '1 second' WHERE id=$1", [
    created2.ref,
  ])
  await core.sweep(false)
  const settled2 = (
    await db.query<{ status: string; provider_payment_id: string | null }>(
      'SELECT status, provider_payment_id FROM d4u_payment_intent WHERE id=$1',
      [created2.ref]
    )
  ).rows[0]
  assert.equal(settled2.status, 'settled')
  assert.equal(settled2.provider_payment_id, intentRow2.provider_session_id)
  assert.deepEqual(fulfilled, [created2.ref])

  // Direct oceanFinality matrix double-check
  assert.equal(oceanFinality('query', { payment_results: '1', auth_status: '3' }), 'captured')
  assert.equal(
    oceanFinality('query', { payment_results: '1', auth_status: '1', payment_debitTime: '2026-12-20 14:00:17' }),
    'captured'
  )
  assert.equal(oceanFinality('query', { payment_results: '1', auth_status: '1' }), 'pending')
  assert.equal(
    oceanFinality('query', { payment_results: '-1', auth_status: '1', payment_debitTime: '2026-12-20 14:00:17' }),
    'pending'
  )
  assert.equal(oceanFinality('query', { payment_results: '1', auth_status: '2' }), 'declined')
  assert.equal(oceanFinality('query', { payment_results: '-1', auth_status: '2' }), 'declined')
})
