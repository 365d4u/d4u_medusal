import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { createCustomPaymentGateway } from '../src/adapters/custom-payment-gateway'
import { environmentConnections } from '../src/lib/payment-connections'
import { cancelOceanOrder } from '../src/modules/oceanpayment/cancel-checkout'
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

function makeQueryResponseXml(
  credentials: { account: string; terminal: string; code: string },
  fields: {
    order_number: string
    payment_id: string
    payment_results: string
    auth_status: string
    payment_details?: string
    payment_authType?: string
    payment_debitTime?: string
  }
) {
  const signed: Record<string, string> = {
    account: credentials.account,
    terminal: credentials.terminal,
    order_number: fields.order_number,
    order_currency: 'USD',
    order_amount: '100.00',
    order_sourceUrl: '',
    payment_id: fields.payment_id,
    payment_results: fields.payment_results,
    payment_dateTime: '2026-12-30 13:00:00',
    auth_status: fields.auth_status,
  }
  const signValue = sha256(Object.values(signed).join('') + credentials.code)
  const fullRow: Record<string, string> = {
    ...signed,
    ...(fields.payment_details !== undefined ? { payment_details: fields.payment_details } : {}),
    ...(fields.payment_authType !== undefined ? { payment_authType: fields.payment_authType } : {}),
    ...(fields.payment_debitTime !== undefined ? { payment_debitTime: fields.payment_debitTime } : {}),
    signValue,
  }
  return `<response><paymentInfo>${xml(fullRow)}</paymentInfo></response>`
}

test('Oceanpayment preauth auth_status=2 (Pending) / 80000 regression (order 201887): protects awaiting_clearing across all 3 payment pages, polling, void (auth_status=1), normal cancel, and capture (auth_status=3)', async (t) => {
  const db = new PGlite()
  const old = process.env
  t.after(async () => {
    process.env = old
    await db.close()
  })

  const klarnaCred = { account: 'k-acc', terminal: 'k-term', code: 'k-secret' }
  const afterpayCred = { account: 'a-acc', terminal: 'a-term', code: 'a-secret' }
  process.env = {
    ...old,
    BUSINESS_ENVIRONMENT: 'test',
    COOKIE_SECRET: 'cookie-secret-201887',
    UNIFIED_PAYMENT_CART_ENABLED: 'true',
    UNIFIED_PAYMENT_CARD_ENABLED: 'true',
    UNIFIED_PAYMENT_INVOICE_ENABLED: 'true',
    OCEAN_ENABLED: 'true',
    OCEAN_ENVIRONMENT: 'sandbox',
    OCEAN_ACCOUNT: 'main',
    OCEAN_TERMINAL: 'main',
    OCEAN_SECURE_CODE: 'main',
    OCEAN_KLARNA_ENABLED: 'true',
    OCEAN_KLARNA_ACCOUNT: klarnaCred.account,
    OCEAN_KLARNA_TERMINAL: klarnaCred.terminal,
    OCEAN_KLARNA_SECURE_CODE: klarnaCred.code,
    OCEAN_AFTERPAY_ENABLED: 'true',
    OCEAN_AFTERPAY_ACCOUNT: afterpayCred.account,
    OCEAN_AFTERPAY_TERMINAL: afterpayCred.terminal,
    OCEAN_AFTERPAY_SECURE_CODE: afterpayCred.code,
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
      payload jsonb,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE d4u_custom_payment_intent (
      id text PRIMARY KEY,
      intent_no text,
      status text,
      provider_payment_id text,
      custom_order_id text,
      order_versions_json jsonb,
      deleted_at timestamptz
    );
    CREATE TABLE payment_session (
      id text PRIMARY KEY,
      data jsonb,
      deleted_at timestamptz
    );
  `)

  const query = async (sql: string, args?: unknown[]) => {
    if (sql.startsWith('WITH linked AS')) return { rows: [] }
    if (sql.startsWith('SELECT i.*,i.xmin::text AS intent_version')) return { rows: [] }
    if (sql.startsWith('INSERT INTO d4u_payment_contact')) return { rows: [{}] }
    if (sql.includes('d4u_payment_notification_outbox')) return { rows: [] }
    const result = await db.query(sql, args)
    return { ...result, command: sql }
  }
  const pool = { query, connect: async () => ({ query, release() {} }) } as any

  let queryResponse: {
    payment_results: string
    auth_status: string
    payment_details?: string
    payment_authType?: string
    payment_debitTime?: string
  } = {
    payment_results: '-1',
    payment_details: '80000:Transaction Approved',
    auth_status: '2',
    payment_authType: '1',
  }

  let tradeSeq = 0
  let closeTradeCalls = 0
  const credForTerminal = (terminal: string) =>
    terminal === afterpayCred.terminal ? afterpayCred : klarnaCred

  const transport: typeof fetch = async (url, init) => {
    const f = Object.fromEntries(init?.body as URLSearchParams)
    const cred = credForTerminal(f.terminal)
    if (String(url).endsWith('/sendTrade')) {
      const pid = `BNPL_TRADE_${++tradeSeq}`
      const reply = {
        account: cred.account,
        terminal: cred.terminal,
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
        `<respon>${xml({ ...reply, signValue: sha256(Object.values(reply).join('') + cred.code) })}</respon>`
      )
    }
    if (String(url).endsWith('/auth')) {
      closeTradeCalls++
      const reply = {
        account: cred.account,
        terminal: cred.terminal,
        payment_id: f.payment_id,
        order_number: f.order_number,
        payment_status: '1',
        payment_details: '80103:Closed',
      }
      return new Response(
        `<response>${xml({ ...reply, signValue: sha256(Object.values(reply).join('') + cred.code) })}</response>`
      )
    }
    const intentRow = (
      await db.query<{ provider_session_id: string }>(
        'SELECT provider_session_id FROM d4u_payment_intent WHERE gateway_order_no=$1 OR intent_no=$1',
        [f.order_number]
      )
    ).rows[0]
    return new Response(
      makeQueryResponseXml(cred, {
        order_number: f.order_number,
        payment_id: intentRow?.provider_session_id ?? 'BNPL_TRADE_1',
        ...queryResponse,
      })
    )
  }

  const customGateway = createCustomPaymentGateway({
    transport,
    assertEnabled: async () => {},
    connections: async () => environmentConnections(),
    storefront: 'https://shop.example.test',
    backend: 'https://api.example.test',
  })
  const gateway = new UnifiedPspGateway('8.8.8.8', customGateway)
  gateway.channels = async () => ['afterpay', 'klarna']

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
  const makeQuote = (
    type: 'cart' | 'payment_card' | 'invoice',
    id: string
  ): Quote => ({
    type,
    id,
    display: type === 'invoice' ? '201887' : id,
    revision: 'rev-1',
    cents: 10000,
    currency: 'usd',
    plan: type === 'payment_card' ? { selected: [id], versions: { [id]: 1 } } : {},
    resources: [`${type}:${id}`],
    contact: {
      email: 'buyer@example.test',
      billing_address: address,
      shipping_address: address,
      same_address: true,
    },
  })

  const quotes = new Map<string, Quote>()
  const fulfilled: string[] = []
  const core = new UnifiedPaymentCore({
    pool,
    secret: 'cookie-secret-201887',
    gateway,
    publish: async () => {},
    adapter: () =>
      ({
        resolve: async (req: { target: { kind: string; cart_id?: string; token?: string } }) => {
          const key =
            req.target.kind === 'cart'
              ? `cart:${req.target.cart_id}`
              : req.target.kind === 'payment_card'
                ? `payment_card:${req.target.token}`
                : `invoice:${req.target.token}`
          const found = quotes.get(key)
          if (!found) throw new Error(`Missing fixture quote for ${key}`)
          return found
        },
        validate: async () => {},
        fulfill: async (i: { id: string }) => {
          fulfilled.push(i.id)
          return { orderId: `ord_${i.id}`, display: '201887' }
        },
      }) as any,
  })

  const sendOceanWebhook = async (
    channel: 'afterpay' | 'klarna',
    orderNumber: string,
    paymentId: string,
    paymentStatus: '-1' | '0' | '1',
    paymentDetails: string
  ) => {
    const cred = channel === 'afterpay' ? afterpayCred : klarnaCred
    const body: Record<string, string> = {
      account: cred.account,
      terminal: cred.terminal,
      order_number: orderNumber,
      order_currency: 'USD',
      order_amount: '100.00',
      order_notes: '',
      card_number: '',
      payment_id: paymentId,
      payment_authType: '1',
      payment_status: paymentStatus,
      payment_details: paymentDetails,
      payment_risk: '',
      methods: channel === 'afterpay' ? 'Afterpay' : 'Klarna',
      notice_type: 'transaction',
      response_type: '1',
    }
    body.signValue = sha256(RESPONSE_FIELDS.map((k) => body[k] ?? '').join('') + cred.code)
    return core.handleOceanWebhook({ body } as any)
  }

  // =========================================================================
  // 1. Exact 201887 live incident regression across ALL 3 payment pages:
  //    /checkout (cart), /pay/[token] (payment_card), /payit/[id]/[token] (invoice)
  // =========================================================================
  const pageScenarios = [
    {
      label: '/checkout (cart)',
      quoteType: 'cart' as const,
      id: 'cart_201887',
      target: { kind: 'cart' as const, cart_id: 'cart_201887' },
      channel: 'afterpay' as const,
    },
    {
      label: '/pay/[token] (payment_card)',
      quoteType: 'payment_card' as const,
      id: 'card_201887',
      target: { kind: 'payment_card' as const, token: 'card_201887' },
      channel: 'afterpay' as const,
    },
    {
      label: '/payit/[id]/[token] (invoice)',
      quoteType: 'invoice' as const,
      id: 'inv_201887',
      target: { kind: 'invoice' as const, token: 'inv_201887' },
      channel: 'klarna' as const,
    },
  ]

  let cartIntentId = ''
  let cartIntentMeta: { intent_no: string; gateway_order_no: string | null; provider_session_id: string } | null = null

  for (const scenario of pageScenarios) {
    quotes.set(`${scenario.quoteType}:${scenario.id}`, makeQuote(scenario.quoteType, scenario.id))
    const created = await core.create(
      {
        version: 1,
        platform: 'web',
        channel: scenario.channel,
        target: scenario.target,
        target_revision: 'rev-1',
        currency_code: 'usd',
        amount_cents: 10000,
      } as any,
      `idem-201887-${scenario.id}`
    )
    if (scenario.quoteType === 'cart') {
      await db.query(
        "INSERT INTO d4u_catalog_sale_hold VALUES ($1, 'held', now() + interval '15 minutes', NULL, now())",
        [created.ref]
      )
    }
    const intentRow = (
      await db.query<{ intent_no: string; gateway_order_no: string | null; provider_session_id: string }>(
        'SELECT intent_no, gateway_order_no, provider_session_id FROM d4u_payment_intent WHERE id=$1',
        [created.ref]
      )
    ).rows[0]
    if (scenario.quoteType === 'cart') {
      cartIntentId = created.ref
      cartIntentMeta = intentRow
    }

    // Step 1a: Webhook persists awaiting_clearing (ocean_80000) with authorized_trade
    const approvedView = await sendOceanWebhook(
      scenario.channel,
      intentRow.gateway_order_no ?? intentRow.intent_no,
      intentRow.provider_session_id,
      '-1',
      '80000:Transaction Approved'
    )
    assert.equal(approvedView.status, 'awaiting_clearing', `${scenario.label}: webhook 80000 must enter awaiting_clearing`)
    assert.equal(approvedView.clearing_kind, 'ocean_80000')
    assert.equal(approvedView.safe_to_retry, false)

    // Step 1b: 3 seconds later, browser returns -> returns/confirm calls check/normal
    // Live 201887 response: payment_results="-1", payment_details="80000:Transaction Approved", auth_status="2", payment_authType="1"
    queryResponse = {
      payment_results: '-1',
      payment_details: '80000:Transaction Approved',
      auth_status: '2',
      payment_authType: '1',
    }
    const returnView = await core.confirm({
      version: 1,
      platform: 'web',
      return_token: created.return_token!,
      cancelled: false,
    })
    assert.equal(returnView.status, 'awaiting_clearing', `${scenario.label}: return must keep awaiting_clearing`)
    assert.equal(returnView.clearing_kind, 'ocean_80000')
    assert.equal(returnView.safe_to_retry, false)

    const dbAfterReturn = (
      await db.query<{
        status: string
        clearing_kind: string | null
        authorized_trade: string | null
        next_recovery_at: Date | null
        failure_code: string | null
      }>(
        'SELECT status, clearing_kind, authorized_trade, next_recovery_at, failure_code FROM d4u_payment_intent WHERE id=$1',
        [created.ref]
      )
    ).rows[0]
    assert.equal(dbAfterReturn.status, 'awaiting_clearing')
    assert.equal(dbAfterReturn.clearing_kind, 'ocean_80000')
    assert.equal(dbAfterReturn.authorized_trade, intentRow.provider_session_id)
    assert.ok(dbAfterReturn.next_recovery_at !== null, `${scenario.label}: next_recovery_at must remain scheduled`)
    assert.equal(dbAfterReturn.failure_code, null)

    // Step 1c: Browser cancelled=true return and capability cancel must ALSO never wipe awaiting_clearing
    const cancelledReturnView = await core.confirm({
      version: 1,
      platform: 'web',
      return_token: created.return_token!,
      cancelled: true,
    })
    assert.equal(cancelledReturnView.status, 'awaiting_clearing')
    assert.equal(cancelledReturnView.safe_to_retry, false)

    const cancelCallView = await core.cancel(created.ref, created.capability_token!)
    assert.equal(cancelCallView.status, 'awaiting_clearing')
    assert.equal(cancelCallView.safe_to_retry, false)

    // Step 1d: Resolve on all 3 payment pages must show approved / non-retryable with zero payment channels
    const resolved = await core.resolve({ version: 1, target: scenario.target } as any)
    assert.equal(resolved.current?.status, 'awaiting_clearing', `${scenario.label}: resolve must report awaiting_clearing`)
    assert.equal(resolved.current?.clearing_kind, 'ocean_80000')
    assert.equal(resolved.current?.safe_to_retry, false)
    assert.deepEqual(resolved.channels, [], `${scenario.label}: resolve must disable all payment channels to prevent double pay`)
  }
  assert.equal(closeTradeCalls, 0, 'auth_status=2 / 80000 must never call closeTrade')

  // Step 1e: Defense-in-depth in UnifiedPaymentCore.advance():
  // Even if gateway.inspect erroneously returned declined/cancelled/unpaid on browser return (mode='return'),
  // awaiting_clearing MUST NOT be downgraded to cancelled/failed and next_recovery_at MUST stay non-null.
  const cartRowForMock = (
    await db.query<{ return_token_hash: string; next_recovery_at: Date }>(
      'SELECT return_token_hash, next_recovery_at FROM d4u_payment_intent WHERE id=$1',
      [cartIntentId]
    )
  ).rows[0]
  assert.ok(cartRowForMock.next_recovery_at !== null)
  const cartReplayed = await core.create(
    {
      version: 1,
      platform: 'web',
      channel: 'afterpay',
      target: { kind: 'cart', cart_id: 'cart_201887' },
      target_revision: 'rev-1',
      currency_code: 'usd',
      amount_cents: 10000,
    } as any,
    'idem-201887-cart_201887'
  )
  for (const forced of [{ kind: 'declined' as const }, { kind: 'cancelled' as const }, { kind: 'unpaid' as const }]) {
    const spy = t.mock.method(gateway, 'inspect', async () => forced)
    const guarded = await core.confirm({
      version: 1,
      platform: 'web',
      return_token: cartReplayed.return_token!,
      cancelled: false,
    })
    spy.mock.restore()
    assert.equal(guarded.status, 'awaiting_clearing', `return mode must never downgrade awaiting_clearing on ${forced.kind}`)
    assert.equal(guarded.safe_to_retry, false)
    const rowCheck = (
      await db.query<{ status: string; next_recovery_at: Date | null; failure_code: string | null }>(
        'SELECT status, next_recovery_at, failure_code FROM d4u_payment_intent WHERE id=$1',
        [cartIntentId]
      )
    ).rows[0]
    assert.equal(rowCheck.status, 'awaiting_clearing')
    assert.ok(rowCheck.next_recovery_at !== null)
    assert.equal(rowCheck.failure_code, null)
  }

  // Verify 12h clearing window + cart hold extension + 0 evidence on cart intent
  const windowCheck = (
    await db.query<{ clearing_hours: number; hold_matches: boolean; evidence_count: number }>(
      `SELECT
        EXTRACT(EPOCH FROM (i.clearing_until - i.authorized_at)) / 3600.0 AS clearing_hours,
        (h.expires_at >= i.clearing_until) AS hold_matches,
        (SELECT count(*)::int FROM d4u_payment_gateway_evidence) AS evidence_count
      FROM d4u_payment_intent i
      JOIN d4u_catalog_sale_hold h ON h.attempt_id = i.id
      WHERE i.id = $1`,
      [cartIntentId]
    )
  ).rows[0]
  assert.ok(Math.abs(Number(windowCheck.clearing_hours) - 12) < 0.05)
  assert.equal(windowCheck.hold_matches, true)
  assert.equal(windowCheck.evidence_count, 0)

  // =========================================================================
  // 2. Scheduled polling (recover) receiving auth_status='2' (Pending) or 80000
  //    must keep awaiting_clearing and stepped backoff (2m -> 10m), NEVER failed!
  // =========================================================================
  for (const pendingResp of [
    { payment_results: '-1', payment_details: '80000:Transaction Approved', auth_status: '2', payment_authType: '1' },
    { payment_results: '1', auth_status: '2' },
    { payment_results: '-1', auth_status: '2' },
    { payment_results: '0', auth_status: '2' },
    { payment_results: '-1', payment_details: '80000:Transaction Approved', auth_status: '0' },
    { payment_results: '-1', payment_details: '80000:Transaction Approved', auth_status: '1' },
    { payment_results: '1', auth_status: '1', payment_debitTime: '2026-12-30 14:00:17' },
  ]) {
    queryResponse = pendingResp
    await db.query("UPDATE d4u_payment_intent SET next_recovery_at = now() - interval '1 second' WHERE id=$1", [
      cartIntentId,
    ])
    await core.sweep(false)
    const polled = (
      await db.query<{ status: string; next_minutes: number }>(
        "SELECT status, EXTRACT(EPOCH FROM (next_recovery_at - now())) / 60.0 AS next_minutes FROM d4u_payment_intent WHERE id=$1",
        [cartIntentId]
      )
    ).rows[0]
    assert.equal(polled.status, 'awaiting_clearing', `recover must stay awaiting_clearing for ${JSON.stringify(pendingResp)}`)
    assert.ok(Number(polled.next_minutes) > 1.5 && Number(polled.next_minutes) <= 2.2)
  }

  // After 1 hour -> stepped polling throttles to +10 minutes while staying awaiting_clearing on auth_status='2'
  queryResponse = {
    payment_results: '-1',
    payment_details: '80000:Transaction Approved',
    auth_status: '2',
    payment_authType: '1',
  }
  await db.query(
    "UPDATE d4u_payment_intent SET authorized_at = now() - interval '65 minutes', next_recovery_at = now() - interval '1 second' WHERE id=$1",
    [cartIntentId]
  )
  await core.sweep(false)
  const latePoll = (
    await db.query<{ status: string; next_minutes: number }>(
      "SELECT status, EXTRACT(EPOCH FROM (next_recovery_at - now())) / 60.0 AS next_minutes FROM d4u_payment_intent WHERE id=$1",
      [cartIntentId]
    )
  ).rows[0]
  assert.equal(latePoll.status, 'awaiting_clearing')
  assert.ok(Number(latePoll.next_minutes) > 9.5 && Number(latePoll.next_minutes) <= 10.2)

  // Mismatched webhook payment_status='0' with different payment_id must NOT exit awaiting_clearing
  const wrongTradeWebhook = await sendOceanWebhook(
    'afterpay',
    cartIntentMeta!.gateway_order_no ?? cartIntentMeta!.intent_no,
    'WRONG_TRADE_ID',
    '0',
    '30003:Declined'
  ).catch(() => null)
  assert.equal(wrongTradeWebhook, null, 'mismatched trade id webhook must fail plan identity verification')
  assert.equal(
    (await db.query<{ status: string }>('SELECT status FROM d4u_payment_intent WHERE id=$1', [cartIntentId])).rows[0]
      .status,
    'awaiting_clearing'
  )

  // =========================================================================
  // 3. Real preauth Void (auth_status='1', no 80000, no valid payment_debitTime)
  //    cleanly exits awaiting_clearing -> failed (PAYMENT_FAILED) & unlocks retry
  // =========================================================================
  queryResponse = {
    payment_results: '1',
    auth_status: '1',
    payment_details: '80103:Preauth voided',
  }
  await db.query("UPDATE d4u_payment_intent SET next_recovery_at = now() - interval '1 second' WHERE id=$1", [
    cartIntentId,
  ])
  await core.sweep(false)
  const voidedRow = (
    await db.query<{ status: string; failure_code: string | null; next_recovery_at: Date | null }>(
      'SELECT status, failure_code, next_recovery_at FROM d4u_payment_intent WHERE id=$1',
      [cartIntentId]
    )
  ).rows[0]
  assert.equal(voidedRow.status, 'failed')
  assert.equal(voidedRow.failure_code, 'PAYMENT_FAILED')
  assert.equal(voidedRow.next_recovery_at, null)
  assert.equal(fulfilled.length, 0)
  const resolvedAfterVoid = await core.resolve({ version: 1, target: { kind: 'cart', cart_id: 'cart_201887' } } as any)
  assert.deepEqual(resolvedAfterVoid.channels, ['afterpay', 'klarna'])

  // =========================================================================
  // 4. Normal cancellations / failures (80101 webhook, payment_results='0'/'15'
  //    auth_status='0') still unlock immediately with safe_to_retry=true
  // =========================================================================
  quotes.set('cart:cart_cancel_normal', makeQuote('cart', 'cart_cancel_normal'))
  const normalCancel1 = await core.create(
    {
      version: 1,
      platform: 'web',
      channel: 'afterpay',
      target: { kind: 'cart', cart_id: 'cart_cancel_normal' },
      target_revision: 'rev-1',
      currency_code: 'usd',
      amount_cents: 10000,
    } as any,
    'idem-cancel-80101'
  )
  const normalRow1 = (
    await db.query<{ intent_no: string; gateway_order_no: string | null; provider_session_id: string }>(
      'SELECT intent_no, gateway_order_no, provider_session_id FROM d4u_payment_intent WHERE id=$1',
      [normalCancel1.ref]
    )
  ).rows[0]
  const cancel80101View = await sendOceanWebhook(
    'afterpay',
    normalRow1.gateway_order_no ?? normalRow1.intent_no,
    normalRow1.provider_session_id,
    '0',
    '80101:Customer cancelled'
  )
  assert.equal(cancel80101View.status, 'cancelled')
  assert.equal(cancel80101View.safe_to_retry, true)

  const normalCancel2 = await core.create(
    {
      version: 1,
      platform: 'web',
      channel: 'klarna',
      target: { kind: 'cart', cart_id: 'cart_cancel_normal' },
      target_revision: 'rev-1',
      currency_code: 'usd',
      amount_cents: 10000,
    } as any,
    'idem-cancel-query-0'
  )
  queryResponse = { payment_results: '0', auth_status: '0', payment_details: '80101:Customer cancelled' }
  const cancelQueryView = await core.confirm({
    version: 1,
    platform: 'web',
    return_token: normalCancel2.return_token!,
    cancelled: false,
  })
  assert.equal(cancelQueryView.status, 'cancelled')
  assert.equal(cancelQueryView.safe_to_retry, true)

  // =========================================================================
  // 5. Clearing completion (payment_results='1', auth_status='3') cleanly
  //    transitions awaiting_clearing -> captured_pending_fulfillment -> settled!
  // =========================================================================
  quotes.set('cart:cart_settle_auth3', makeQuote('cart', 'cart_settle_auth3'))
  const settleCreated = await core.create(
    {
      version: 1,
      platform: 'web',
      channel: 'afterpay',
      target: { kind: 'cart', cart_id: 'cart_settle_auth3' },
      target_revision: 'rev-1',
      currency_code: 'usd',
      amount_cents: 10000,
    } as any,
    'idem-settle-auth3'
  )
  const settleMeta = (
    await db.query<{ intent_no: string; gateway_order_no: string | null; provider_session_id: string }>(
      'SELECT intent_no, gateway_order_no, provider_session_id FROM d4u_payment_intent WHERE id=$1',
      [settleCreated.ref]
    )
  ).rows[0]
  const clearingView = await sendOceanWebhook(
    'afterpay',
    settleMeta.gateway_order_no ?? settleMeta.intent_no,
    settleMeta.provider_session_id,
    '-1',
    '80000:Transaction Approved'
  )
  assert.equal(clearingView.status, 'awaiting_clearing')

  queryResponse = {
    payment_results: '1',
    auth_status: '3',
    payment_debitTime: '2026-12-30 15:00:00',
  }
  await db.query("UPDATE d4u_payment_intent SET next_recovery_at = now() - interval '1 second' WHERE id=$1", [
    settleCreated.ref,
  ])
  await core.sweep(false)
  const settledRow = (
    await db.query<{ status: string; provider_payment_id: string | null; captured_at: Date | null }>(
      'SELECT status, provider_payment_id, captured_at FROM d4u_payment_intent WHERE id=$1',
      [settleCreated.ref]
    )
  ).rows[0]
  assert.equal(settledRow.status, 'settled')
  assert.equal(settledRow.provider_payment_id, settleMeta.provider_session_id)
  assert.ok(settledRow.captured_at !== null)
  assert.deepEqual(fulfilled, [settleCreated.ref])

  // =========================================================================
  // 6. Direct oceanFinality + cancelOceanOrder + gateway.observe verification
  // =========================================================================
  assert.equal(oceanFinality('query', { payment_results: '1', auth_status: '3' }), 'captured')
  assert.equal(oceanFinality('query', { payment_results: '1', auth_status: '0' }), 'captured')
  assert.equal(
    oceanFinality('query', {
      payment_results: '-1',
      auth_status: '2',
      payment_details: '80000:Transaction Approved',
    }),
    'pending'
  )
  assert.equal(oceanFinality('query', { payment_results: '1', auth_status: '2' }), 'pending')
  assert.equal(oceanFinality('query', { payment_results: '0', auth_status: '2' }), 'pending')
  assert.equal(oceanFinality('query', { payment_results: '1', auth_status: '1' }), 'declined')
  assert.equal(oceanFinality('query', { payment_results: '-1', auth_status: '1' }), 'declined')
  assert.equal(
    oceanFinality('query', {
      payment_results: '1',
      auth_status: '1',
      payment_debitTime: '2026-12-30 14:00:17',
    }),
    'pending'
  )
  assert.equal(
    oceanFinality('query', {
      payment_results: '-1',
      auth_status: '1',
      payment_details: '80000:Transaction Approved',
    }),
    'pending'
  )

  // cancelOceanOrder: auth_status='2' stays pending_or_authorized; auth_status='1' (Void) is closed
  const cancelCheck = async (fields: {
    payment_results: string
    auth_status: string
    payment_details?: string
    payment_debitTime?: string
  }) =>
    cancelOceanOrder(afterpayCred, '201887', 'USD', '100.00', true, {
      send: async () =>
        new Response(
          makeQueryResponseXml(afterpayCred, {
            order_number: '201887',
            payment_id: 'TRADE_201887',
            ...fields,
          })
        ),
    })

  assert.equal(
    await cancelCheck({ payment_results: '-1', auth_status: '2', payment_details: '80000:Transaction Approved' }),
    'pending_or_authorized'
  )
  assert.equal(
    await cancelCheck({ payment_results: '-1', auth_status: '0', payment_details: '80000:Transaction Approved' }),
    'pending_or_authorized'
  )
  assert.equal(await cancelCheck({ payment_results: '1', auth_status: '1' }), 'closed')
  assert.equal(await cancelCheck({ payment_results: '-1', auth_status: '1' }), 'closed')
  assert.equal(
    await cancelCheck({ payment_results: '1', auth_status: '1', payment_debitTime: '2026-12-30 14:00:17' }),
    'pending_or_authorized'
  )
  assert.equal(await cancelCheck({ payment_results: '1', auth_status: '3' }), 'paid')

  // Verify custom-payment-gateway observe() for live 201887: authorized=true, closableTrade=undefined
  queryResponse = {
    payment_results: '-1',
    payment_details: '80000:Transaction Approved',
    auth_status: '2',
    payment_authType: '1',
  }
  const lockedAfterpay = await customGateway.lockConfig('afterpay')
  let observed201887: any = null
  const captureResult = await customGateway.capture(
    {
      id: 'pi_201887',
      intent_no: '999887',
      oceanOrderNumber: '999887',
      target_type: 'payment_card',
      payment_card_id: 'card_1',
      custom_order_id: null,
      payment_provider: 'afterpay',
      payment_method: 'afterpay',
      payment_mode: 'installment',
      amount_cents: 10000,
      currency_code: 'usd',
      provider_session_id: 'BNPL_TRADE_1',
      gateway_session_json: {
        id: 'BNPL_TRADE_1',
        checkout: { mode: 'installment', method: 'Afterpay' },
      },
      payment_config_version: lockedAfterpay.version,
      environment_config_json: lockedAfterpay.environmentSnapshot ?? null,
      selected_order_ids_json: [],
      order_versions_json: {},
      amount_overrides_json: {},
      customer_email: 'buyer@example.test',
      customer_id: '',
      source_intent_no: null,
      return_path: '/',
      status: 'pending_gateway',
      captured_at: null,
      capture_lease_until: null,
      verified_capture_json: null,
      request_fingerprint: 'fp',
    } as any,
    {
      observe: (o) => {
        observed201887 = o
      },
    }
  )
  assert.equal(captureResult, null)
  assert.equal(observed201887?.classification, 'in_flight_or_authorized')
  assert.equal(observed201887?.closableTrade, undefined)
  assert.equal(observed201887?.authorized, true)
  assert.deepEqual(observed201887?.authorizedTrades, ['BNPL_TRADE_1'])
})
