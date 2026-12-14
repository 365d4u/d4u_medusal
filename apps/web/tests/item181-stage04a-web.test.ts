import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  ACCESS_COOKIE_NAME,
  DEVICE_ID_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  resetBffRefreshStateForTests,
} from '../src/lib/bff-auth.ts'
import {
  handleOrderCenterAction,
  handleOrderCenterDetail,
  handleOrderCenterList,
  parseOrderCenterListQuery,
  validateCustomerOrderActionPayload,
  validateOrderCenterOrderId,
} from '../src/lib/order-center-bff.ts'
import {
  buildOrderCenterListPath,
  createOrderActionIdempotencyKey,
  describeOrderCenterError,
  executeOrderCenterAction,
  fetchOrderCenterOrders,
  formatFulfillmentStatusBadge,
  formatMinorMoney,
  formatOrderAmountField,
  formatOrderKindBadge,
  formatOrderStatusBadge,
  formatPaymentStatusBadge,
  formatRefundStatusBadge,
  isOrderCenterConflictError,
  normalizeOrderCenterEvidence,
  resolveCustomOrderCenterDetail,
  UNDER_REVIEW_AMOUNT_LABEL,
  type OrderDetail,
  type OrderPage,
  type OrderSummary,
} from '../src/lib/order-center-api.ts'
import { describeAccountError } from '../src/lib/account-api.ts'
import { StoreApiError } from '../src/lib/store-api.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const TEST_ENV = {
  NODE_ENV: 'test',
  APP_ORIGIN: 'https://shop.365d4u.test',
  MEDUSA_BACKEND_URL: 'https://api.365d4u.test',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_order_center',
}
const VALID_VERSION = 'a'.repeat(64)
const VALID_DEVICE_ID = 'dev_1234567890abcdef123456'

function makeCookies(parts: Record<string, string>): string {
  return Object.entries(parts)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ')
}

function makeOrderSummary(overrides: Partial<OrderSummary> = {}): OrderSummary {
  return {
    order_id: 'order_01JTESTORDER0001',
    order_no: 'CO-2026-0001',
    order_kind: 'custom',
    source: 'customization',
    currency_code: 'usd',
    minor_digits: 2,
    order_status: 'active',
    payment_status: 'partial',
    refund_status: 'none',
    fulfillment_status: 'design',
    risk_status: 'clear',
    amounts: {
      total_minor: 250000,
      captured_minor: 100000,
      refunded_minor: 0,
      net_minor: 100000,
      due_minor: 150000,
      overpaid_minor: 0,
    },
    allowed_actions: ['pay', 'review_artifact'],
    blocked_actions: {
      confirm_quote: 'REVIEW_REQUIRED',
    },
    custom_stage: 2,
    version: VALID_VERSION,
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-05T12:00:00.000Z',
    ...overrides,
  }
}

function makeOrderDetail(overrides: Partial<OrderDetail> = {}): OrderDetail {
  return {
    ...makeOrderSummary(),
    custom: {
      custom_order_id: 'co_01JTESTCUSTOM001',
      version: 3,
      quote_revision: 1,
      product_minor: 240000,
      shipping_minor: 10000,
      stages: [
        { stage: 1, threshold_minor: 72000, previous_approved: true },
        { stage: 2, threshold_minor: 120000, previous_approved: true },
        { stage: 3, threshold_minor: 192000, previous_approved: false },
        { stage: 4, threshold_minor: 250000, previous_approved: false },
      ],
      artifacts: [
        {
          id: 'art_01JTEST001',
          stage: 2,
          kind: 'cad_3d_render',
          review_status: 'pending_review',
        },
      ],
    },
    ...overrides,
  }
}

beforeEach(() => {
  resetBffRefreshStateForTests()
})

describe('Item 181 Stage 04A · Order Center BFF Auth, Refresh, 401, 409 & Whitelists', () => {
  it('returns 401 AUTH_REQUIRED without touching upstream when session cookies are absent', async () => {
    let called = 0
    const fetchImpl: typeof fetch = async () => {
      called += 1
      return new Response('{}', { status: 200 })
    }

    const listRes = await handleOrderCenterList(
      new Request('https://shop.365d4u.test/account/api/order-center/orders'),
      { fetchImpl, env: TEST_ENV }
    )
    assert.equal(listRes.status, 401)
    assert.equal(((await listRes.json()) as { code: string }).code, 'AUTH_REQUIRED')
    assert.equal(called, 0)

    const detailRes = await handleOrderCenterDetail(
      new Request(
        'https://shop.365d4u.test/account/api/order-center/orders/order_01JTEST'
      ),
      { id: 'order_01JTEST' },
      { fetchImpl, env: TEST_ENV }
    )
    assert.equal(detailRes.status, 401)
    assert.equal(called, 0)

    const actionRes = await handleOrderCenterAction(
      new Request(
        'https://shop.365d4u.test/account/api/order-center/orders/order_01JTEST/actions',
        {
          method: 'POST',
          headers: {
            Origin: 'https://shop.365d4u.test',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            action: 'confirm_quote',
            version: VALID_VERSION,
            idempotency_key: 'idem_unauth_1',
            revision: 2,
          }),
        }
      ),
      { id: 'order_01JTEST' },
      { fetchImpl, env: TEST_ENV }
    )
    assert.equal(actionRes.status, 401)
    assert.equal(called, 0)
  })

  it('auto-refreshes expired session on ORDER_SIGN_IN_REQUIRED 401 and emits merged Set-Cookie headers', async () => {
    const calls: { url: string; auth: string | null }[] = []
    const futureRefreshExpiry = new Date(Date.now() + 7 * 86_400_000).toISOString()

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const headers = new Headers(init?.headers)
      calls.push({ url, auth: headers.get('authorization') })

      if (url.endsWith('/store/account/auth/refresh')) {
        return new Response(
          JSON.stringify({
            access_token: 'at_fresh_token',
            refresh_token: 'rt_fresh_token',
            expires_in: 900,
            refresh_expires_at: futureRefreshExpiry,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }

      if (headers.get('authorization') === 'Bearer at_expired_token') {
        return new Response(
          JSON.stringify({
            code: 'ORDER_SIGN_IN_REQUIRED',
            message: 'Sign-in required',
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        )
      }

      assert.equal(headers.get('authorization'), 'Bearer at_fresh_token')
      assert.equal(headers.get('x-publishable-api-key'), 'pk_test_order_center')
      assert.equal(
        url,
        'https://api.365d4u.test/store/order-center/orders?order_kind=custom&q=CO-2026-0001&payment_status=partial&limit=20&offset=0'
      )
      return new Response(
        JSON.stringify({
          orders: [makeOrderSummary()],
          count: 1,
          limit: 20,
          offset: 0,
          totals: [],
          unpriced_count: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const req = new Request(
      'https://shop.365d4u.test/account/api/order-center/orders?order_kind=custom&q=CO-2026-0001&payment_status=partial&limit=20&offset=0',
      {
        headers: {
          Cookie: makeCookies({
            [ACCESS_COOKIE_NAME]: 'at_expired_token',
            [REFRESH_COOKIE_NAME]: 'rt_old_token',
            [DEVICE_ID_COOKIE_NAME]: VALID_DEVICE_ID,
          }),
        },
      }
    )

    const res = await handleOrderCenterList(req, { fetchImpl, env: TEST_ENV })
    assert.equal(res.status, 200)
    assert.equal(calls.length, 3)

    const setCookies = res.headers.getSetCookie()
    assert.equal(setCookies.length, 3)
    assert.ok(setCookies.some((c) => c.startsWith(`${ACCESS_COOKIE_NAME}=at_fresh_token`)))
    assert.ok(setCookies.some((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=rt_fresh_token`)))
    assert.ok(setCookies.some((c) => c.startsWith(`${DEVICE_ID_COOKIE_NAME}=${VALID_DEVICE_ID}`)))
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer')

    const body = (await res.json()) as OrderPage
    assert.equal(body.count, 1)
    assert.equal(body.orders[0].order_no, 'CO-2026-0001')
  })

  it('validates list query filters strictly and rejects unsupported or illegal parameters', () => {
    const valid = parseOrderCenterListQuery(
      new URLSearchParams(
        'order_kind=invoice&q=INV-2001&order_status=active&payment_status=unpaid&refund_status=none&fulfillment_status=manual&limit=25&offset=0'
      )
    )
    assert.equal(valid.ok, true)

    const illegalCustomer = parseOrderCenterListQuery(
      new URLSearchParams('customer_id=cus_other')
    )
    assert.equal(illegalCustomer.ok, false)
    assert.equal(illegalCustomer.response.status, 400)

    const badKind = parseOrderCenterListQuery(
      new URLSearchParams('order_kind=admin_secret')
    )
    assert.equal(badKind.ok, false)

    const badLimit = parseOrderCenterListQuery(new URLSearchParams('limit=500'))
    assert.equal(badLimit.ok, false)

    const badId = validateOrderCenterOrderId('../admin/orders')
    assert.equal(badId.ok, false)
  })

  it('enforces action whitelist: forwards confirm_quote/review_artifact, preserves 409 + Set-Cookie, and blocks staff/illegal fields', async () => {
    const forwardedBodies: unknown[] = []
    const futureRefreshExpiry = new Date(Date.now() + 7 * 86_400_000).toISOString()

    // 1. Staff-only action -> 403 ORDER_ACCESS_DENIED (never reaches upstream)
    const staffAttempt = await handleOrderCenterAction(
      new Request(
        'https://shop.365d4u.test/account/api/order-center/orders/order_01J/actions',
        {
          method: 'POST',
          headers: {
            Origin: 'https://shop.365d4u.test',
            'Content-Type': 'application/json',
            Cookie: makeCookies({ [ACCESS_COOKIE_NAME]: 'at_valid' }),
          },
          body: JSON.stringify({
            action: 'refund',
            version: VALID_VERSION,
            idempotency_key: 'idem_staff_1',
            amount_minor: 5000,
            currency_code: 'usd',
          }),
        }
      ),
      { id: 'order_01J' },
      {
        env: TEST_ENV,
        fetchImpl: async () => {
          throw new Error('upstream must not be called for staff action')
        },
      }
    )
    assert.equal(staffAttempt.status, 403)
    assert.equal(
      ((await staffAttempt.json()) as { code: string }).code,
      'ORDER_ACCESS_DENIED'
    )

    // 2. Illegal role/authority field -> 400
    const roleInjection = await handleOrderCenterAction(
      new Request(
        'https://shop.365d4u.test/account/api/order-center/orders/order_01J/actions',
        {
          method: 'POST',
          headers: {
            Origin: 'https://shop.365d4u.test',
            'Content-Type': 'application/json',
            Cookie: makeCookies({ [ACCESS_COOKIE_NAME]: 'at_valid' }),
          },
          body: JSON.stringify({
            action: 'confirm_quote',
            version: VALID_VERSION,
            idempotency_key: 'idem_role_1',
            revision: 2,
            role: 'admin',
          }),
        }
      ),
      { id: 'order_01J' },
      { env: TEST_ENV }
    )
    assert.equal(roleInjection.status, 400)

    // 3. Cross-origin CSRF -> 403 FORBIDDEN_ORIGIN
    const csrfAttempt = await handleOrderCenterAction(
      new Request(
        'https://shop.365d4u.test/account/api/order-center/orders/order_01J/actions',
        {
          method: 'POST',
          headers: {
            Origin: 'https://evil.example',
            'Content-Type': 'application/json',
            Cookie: makeCookies({ [ACCESS_COOKIE_NAME]: 'at_valid' }),
          },
          body: JSON.stringify({
            action: 'confirm_quote',
            version: VALID_VERSION,
            idempotency_key: 'idem_csrf_1',
            revision: 2,
          }),
        }
      ),
      { id: 'order_01J' },
      { env: TEST_ENV }
    )
    assert.equal(csrfAttempt.status, 403)

    // 4. Expired AT refreshes then upstream returns 409 ORDER_VERSION_CONFLICT -> preserves 409 AND rotated cookies
    const conflictRes = await handleOrderCenterAction(
      new Request(
        'https://shop.365d4u.test/account/api/order-center/orders/order_01J/actions',
        {
          method: 'POST',
          headers: {
            Origin: 'https://shop.365d4u.test',
            'Content-Type': 'application/json',
            Cookie: makeCookies({
              [ACCESS_COOKIE_NAME]: 'at_stale',
              [REFRESH_COOKIE_NAME]: 'rt_valid',
              [DEVICE_ID_COOKIE_NAME]: VALID_DEVICE_ID,
            }),
          },
          body: JSON.stringify({
            action: 'review_artifact',
            version: VALID_VERSION,
            idempotency_key: 'idem_review_409',
            artifact_id: 'art_01JTEST001',
            decision: 'approved',
            evidence: 'Looks great!',
          }),
        }
      ),
      { id: 'order_01J' },
      {
        env: TEST_ENV,
        fetchImpl: async (input, init) => {
          const url = typeof input === 'string' ? input : input.toString()
          const headers = new Headers(init?.headers)
          if (url.endsWith('/store/account/auth/refresh')) {
            return new Response(
              JSON.stringify({
                access_token: 'at_rotated',
                refresh_token: 'rt_rotated',
                expires_in: 900,
                refresh_expires_at: futureRefreshExpiry,
              }),
              { status: 200 }
            )
          }
          if (headers.get('authorization') === 'Bearer at_stale') {
            return new Response(
              JSON.stringify({ code: 'TOKEN_EXPIRED', message: 'Expired' }),
              { status: 401 }
            )
          }
          forwardedBodies.push(JSON.parse(String(init?.body)))
          return new Response(
            JSON.stringify({
              code: 'ORDER_VERSION_CONFLICT',
              message: 'Refresh the order',
            }),
            { status: 409 }
          )
        },
      }
    )

    assert.equal(conflictRes.status, 409)
    const conflictBody = (await conflictRes.json()) as { code: string }
    assert.equal(conflictBody.code, 'ORDER_VERSION_CONFLICT')
    assert.equal(conflictRes.headers.getSetCookie().length, 3)
    assert.deepEqual(forwardedBodies[0], {
      action: 'review_artifact',
      version: VALID_VERSION,
      idempotency_key: 'idem_review_409',
      artifact_id: 'art_01JTEST001',
      decision: 'approved',
      evidence: 'Looks great!',
    })

    // 5. Payload validation rejects bad version/control chars in evidence
    const badEvidence = validateCustomerOrderActionPayload({
      action: 'confirm_quote',
      version: VALID_VERSION,
      idempotency_key: 'idem_ok',
      revision: 2,
      evidence: 'line1\nline2',
    })
    assert.equal(badEvidence.ok, false)
  })
})

describe('Item 181 Stage 04A · Safe Minor-Unit Formatting, amounts=null Safety & Unified Filters', () => {
  it('never renders $0.00 when amounts or minor_digits are null and formats exact integer minor units', () => {
    assert.equal(formatMinorMoney(125000, 'usd', 2), '$1,250.00')
    assert.equal(formatMinorMoney(0, 'usd', 2), '$0.00')
    assert.equal(formatMinorMoney(5000, 'jpy', 0), '¥5,000')
    assert.equal(formatMinorMoney(null, 'usd', 2), UNDER_REVIEW_AMOUNT_LABEL)
    assert.equal(formatMinorMoney(125000, 'usd', null), UNDER_REVIEW_AMOUNT_LABEL)
    assert.equal(formatMinorMoney(Number.NaN, 'usd', 2), UNDER_REVIEW_AMOUNT_LABEL)

    const unpricedOrder = makeOrderSummary({
      amounts: null,
      payment_status: 'review',
      risk_status: 'review',
    })
    for (const field of ['total_minor', 'net_minor', 'due_minor', 'captured_minor', 'refunded_minor'] as const) {
      const rendered = formatOrderAmountField(unpricedOrder, field)
      assert.equal(rendered, 'Under review')
      assert.notEqual(rendered, '$0.00')
    }
  })

  it('builds unified order filter URLs for All / Standard / Custom / Invoice and q search', async () => {
    assert.equal(
      buildOrderCenterListPath({ limit: 20, offset: 0 }),
      '/account/api/order-center/orders?limit=20&offset=0'
    )
    assert.equal(
      buildOrderCenterListPath({
        order_kind: 'standard',
        q: ' #1042 ',
        limit: 20,
        offset: 0,
      }),
      '/account/api/order-center/orders?order_kind=standard&q=%231042&limit=20&offset=0'
    )
    assert.equal(
      buildOrderCenterListPath({
        order_kind: 'custom',
        payment_status: 'partial',
        fulfillment_status: 'design',
      }),
      '/account/api/order-center/orders?order_kind=custom&payment_status=partial&fulfillment_status=design'
    )

    let requestedUrl = ''
    const page = await fetchOrderCenterOrders(
      { order_kind: 'custom', q: 'CO-2026-0001' },
      async (input) => {
        requestedUrl = String(input)
        return new Response(
          JSON.stringify({
            orders: [makeOrderSummary()],
            count: 1,
            limit: 25,
            offset: 0,
            totals: [],
            unpriced_count: 0,
          }),
          { status: 200 }
        )
      }
    )
    assert.equal(
      requestedUrl,
      '/account/api/order-center/orders?order_kind=custom&q=CO-2026-0001'
    )
    assert.equal(page.orders[0].order_no, 'CO-2026-0001')
  })

  it('maps all status badges to customer-friendly copy without internal jargon', () => {
    const forbiddenTerms = /(medusa|tranche|allocation|ledger|overpaid_minor|native_workflow|quote_review|policy_review|d4u_)/i
    const badges = [
      formatOrderKindBadge('standard'),
      formatOrderKindBadge('custom'),
      formatOrderKindBadge('invoice'),
      formatOrderStatusBadge('active'),
      formatOrderStatusBadge('completed'),
      formatOrderStatusBadge('cancelled'),
      formatOrderStatusBadge('review'),
      formatPaymentStatusBadge('unpaid'),
      formatPaymentStatusBadge('partial'),
      formatPaymentStatusBadge('settled'),
      formatPaymentStatusBadge('overpaid'),
      formatPaymentStatusBadge('review'),
      formatRefundStatusBadge('none'),
      formatRefundStatusBadge('pending'),
      formatRefundStatusBadge('partial'),
      formatRefundStatusBadge('full'),
      formatRefundStatusBadge('review'),
      formatFulfillmentStatusBadge('unfulfilled'),
      formatFulfillmentStatusBadge('design'),
      formatFulfillmentStatusBadge('production'),
      formatFulfillmentStatusBadge('ready_to_ship'),
      formatFulfillmentStatusBadge('shipped'),
      formatFulfillmentStatusBadge('delivered'),
      formatFulfillmentStatusBadge('manual'),
      formatFulfillmentStatusBadge('review'),
    ]
    for (const badge of badges) {
      assert.ok(badge.label.trim().length > 0)
      assert.equal(
        forbiddenTerms.test(badge.label),
        false,
        `Badge label must not expose technical jargon: ${badge.label}`
      )
    }
  })
})

describe('Item 181 Stage 04A · Custom Order Actions (confirm_quote / review_artifact), Idempotency & 409 Refresh', () => {
  it('resolves Order Center detail for promoted custom orders, returns null for drafts, and submits confirm_quote / review_artifact with version + idempotency_key', async () => {
    // 1. Unpromoted Draft -> returns null without making any network call
    let draftCalls = 0
    const draftResult = await resolveCustomOrderCenterDetail(
      { id: 'co_draft_1', order_no: 'CO-2026-DRAFT', status: 'draft' },
      async () => {
        draftCalls += 1
        return new Response('{}', { status: 200 })
      }
    )
    assert.equal(draftResult, null)
    assert.equal(draftCalls, 0)

    // 2. Active promoted order without medusa_order_id -> resolves via q=order_no then detail
    const detailFixture = makeOrderDetail({
      allowed_actions: ['confirm_quote', 'review_artifact'],
      custom: {
        ...makeOrderDetail().custom!,
        pending_quote: {
          revision: 2,
          product_minor: 260000,
          shipping_minor: 10000,
        },
      },
    })
    const seenPaths: string[] = []
    const resolved = await resolveCustomOrderCenterDetail(
      { id: 'co_01JTESTCUSTOM001', order_no: 'CO-2026-0001', status: 'active' },
      async (input) => {
        const url = String(input)
        seenPaths.push(url)
        if (url.startsWith('/account/api/order-center/orders?')) {
          return new Response(
            JSON.stringify({
              orders: [makeOrderSummary()],
              count: 1,
              limit: 10,
              offset: 0,
              totals: [],
              unpriced_count: 0,
            }),
            { status: 200 }
          )
        }
        return new Response(JSON.stringify({ order: detailFixture }), {
          status: 200,
        })
      }
    )
    assert.ok(resolved)
    assert.equal(resolved.order_id, 'order_01JTESTORDER0001')
    assert.equal(resolved.custom?.pending_quote?.revision, 2)
    assert.deepEqual(seenPaths, [
      '/account/api/order-center/orders?order_kind=custom&q=CO-2026-0001&limit=10&offset=0',
      '/account/api/order-center/orders/order_01JTESTORDER0001',
    ])

    // 3. Submit confirm_quote and review_artifact via /actions
    const submitted: { url: string; body: Record<string, unknown> }[] = []
    const key1 = createOrderActionIdempotencyKey('confirm_quote', 'rev2')
    assert.match(key1, /^[a-zA-Z0-9_.:-]{1,128}$/)

    const quoteReceipt = await executeOrderCenterAction(
      resolved.order_id,
      {
        action: 'confirm_quote',
        version: resolved.version,
        idempotency_key: key1,
        revision: 2,
        evidence: normalizeOrderCenterEvidence('Approved\nwith thanks!'),
      },
      async (input, init) => {
        submitted.push({
          url: String(input),
          body: JSON.parse(String(init?.body)),
        })
        return new Response(
          JSON.stringify({
            receipt: {
              action_id: 'oca_01',
              order_id: resolved.order_id,
              action: 'confirm_quote',
              status: 'applied',
              previous_version: resolved.version,
            },
          }),
          { status: 200 }
        )
      }
    )
    assert.equal(quoteReceipt.receipt.status, 'applied')
    assert.equal(
      submitted[0].url,
      '/account/api/order-center/orders/order_01JTESTORDER0001/actions'
    )
    assert.equal(submitted[0].body.evidence, 'Approved with thanks!')

    // 4. 409 conflict on review_artifact throws StoreApiError recognized by isOrderCenterConflictError
    await assert.rejects(
      () =>
        executeOrderCenterAction(
          resolved.order_id,
          {
            action: 'review_artifact',
            version: resolved.version,
            idempotency_key: createOrderActionIdempotencyKey(
              'review_artifact',
              'art_01JTEST001'
            ),
            artifact_id: 'art_01JTEST001',
            decision: 'approved',
          },
          async () =>
            new Response(
              JSON.stringify({
                code: 'ORDER_VERSION_CONFLICT',
                message: 'Refresh the order',
              }),
              { status: 409 }
            )
        ),
      (err: unknown) => {
        assert.equal(err instanceof StoreApiError, true)
        assert.equal(isOrderCenterConflictError(err), true)
        assert.match(describeOrderCenterError(err), /refreshed the latest details/i)
        assert.match(describeAccountError(err), /refreshed the latest details/i)
        return true
      }
    )
  })
})

describe('Item 181 Stage 04A · Visual Guardrails, Cross-Tab Isolation & /pay/[token] Integrity', () => {
  it('enforces zero backdrop-blur across account order-center components', () => {
    const files = [
      'src/components/account/AccountOverviewClient.tsx',
      'src/components/account/AccountStandardOrdersClient.tsx',
      'src/components/account/AccountShell.tsx',
      'src/components/OrderDetailClient.tsx',
      'src/components/AccountOrdersClient.tsx',
    ]
    for (const rel of files) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        src.includes('backdrop-blur'),
        false,
        `${rel} must NEVER use backdrop-blur`
      )
    }
  })

  it('preserves cross-tab account switch isolation, server allowed_actions gating, and 409 auto-refresh', () => {
    const overviewSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountOverviewClient.tsx'),
      'utf8'
    )
    const ordersSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountStandardOrdersClient.tsx'),
      'utf8'
    )
    const detailSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/OrderDetailClient.tsx'),
      'utf8'
    )
    const shellSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountShell.tsx'),
      'utf8'
    )

    // Cross-tab customer switch guards
    assert.match(overviewSrc, /activeCustomerIdRef/)
    assert.match(ordersSrc, /activeCustomerIdRef/)
    assert.match(detailSrc, /activeCustomerIdRef/)
    assert.match(shellSrc, /<Fragment key=\{customer\.id\}>/)

    // OrderDetailClient wires confirm_quote & review_artifact through order-center /actions,
    // respects allowed_actions, auto-refreshes on 409, and keeps draft fallback
    assert.match(detailSrc, /executeOrderCenterAction/)
    assert.match(detailSrc, /allowed_actions\.includes\('confirm_quote'\)/)
    assert.match(detailSrc, /allowed_actions\.includes\(\s*'review_artifact'/)
    assert.match(detailSrc, /isOrderCenterConflictError/)
    assert.match(detailSrc, /loadDetail\(\{ forceRefresh: true \}\)/)
    assert.match(detailSrc, /reviewBffOrderArtifact/)

    // Anonymous /pay/[token] page remains completely free of /account/api/ session probes
    const payTokenPageSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/pay/[token]/page.tsx'),
      'utf8'
    )
    assert.equal(payTokenPageSrc.includes('/account/api/'), false)
  })
})
