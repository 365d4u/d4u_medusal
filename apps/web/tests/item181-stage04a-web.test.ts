import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import { formatMajorDecimalCurrency } from '../src/lib/format.ts'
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
  orderBalanceState,
  resolveCustomOrderCenterDetail,
  UNDER_REVIEW_AMOUNT_LABEL,
  type OrderDetail,
  type OrderPage,
  type OrderSummary,
} from '../src/lib/order-center-api.ts'
import { describeAccountError } from '../src/lib/account-api.ts'
import { StoreApiError, type CustomerOrderDetailResponse } from '../src/lib/store-api.ts'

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
    assert.equal(formatMinorMoney(1, 'usd', 3), '$0.001')
    assert.equal(formatMinorMoney(12345, 'usd', 4), '$1.2345')
    assert.equal(formatMinorMoney(12300, 'usd', 4), '$1.2300')
    assert.equal(formatMinorMoney(Number.MAX_SAFE_INTEGER, 'usd', 4), '$900,719,925,474.0991')
    for (const decimal of ['0.001', '1.2345']) {
      assert.equal(formatMajorDecimalCurrency(decimal, 'usd', {
        fractionDigits: decimal.split('.')[1].length, forceStringFallback: true,
      }), '$' + decimal)
    }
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
  it('resolves self-serve orders by the exact customer number in both account APIs', async () => {
    const fields = { order_no: '#204825', source: 'storefront_self_serve' as const }
    const detail = makeOrderDetail(fields)
    const paths: string[] = []
    const result = await resolveCustomOrderCenterDetail(
      { id: detail.custom!.custom_order_id, order_no: fields.order_no, status: 'active' },
      async input => {
        paths.push(String(input))
        return String(input).includes('?')
          ? Response.json({ orders: [makeOrderSummary(fields)], count: 1 })
          : Response.json({ order: detail })
      }
    )
    assert.equal(result.kind, 'resolved')
    assert.equal(result.order.order_no, '#204825')
    assert.deepEqual(paths, [
      '/account/api/order-center/orders?order_kind=custom&q=%23204825&limit=10&offset=0',
      '/account/api/order-center/orders/' + detail.order_id,
    ])
  })

  it('resolves Order Center detail for promoted custom orders, identifies drafts, and submits confirm_quote / review_artifact with version + idempotency_key', async () => {
    // 1. Unpromoted Draft -> returns draft without making any network call
    let draftCalls = 0
    const draftResult = await resolveCustomOrderCenterDetail(
      { id: 'co_draft_1', order_no: 'CO-2026-DRAFT', status: 'draft' },
      async () => {
        draftCalls += 1
        return new Response('{}', { status: 200 })
      }
    )
    assert.equal(draftResult.kind, 'draft')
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
    const result = await resolveCustomOrderCenterDetail(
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
    assert.equal(result.kind, 'resolved')
    const resolved = result.order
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
  it('enforces zero blur effects across account order-center components', () => {
    const files = [
      'src/components/account/AccountOverviewClient.tsx',
      'src/components/account/AccountStandardOrdersClient.tsx',
      'src/components/account/AccountShell.tsx',
      'src/components/OrderDetailClient.tsx',
      'src/components/StageTimeline.tsx',
      'src/components/AccountOrdersClient.tsx',
    ]
    for (const rel of files) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        src.includes(['backdrop', 'blur'].join('-')),
        false,
        `${rel} must NEVER use blur effects`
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
    assert.match(detailSrc, /await loadDetail\(\{ afterConflict: true \}\)/)
    assert.match(detailSrc, /reviewBffOrderArtifact/)

    // Anonymous /pay/[token] page remains completely free of /account/api/ session probes
    const payTokenPageSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/pay/[token]/page.tsx'),
      'utf8'
    )
    assert.equal(payTokenPageSrc.includes('/account/api/'), false)
  })
})

const centerPath = '/account/api/order-center/orders'
const orderId = makeOrderDetail().order_id
const customId = makeOrderDetail().custom!.custom_order_id
const detailPath = centerPath + '/' + orderId
const studioPath = '/account/custom-orders/' + customId
const customPath = '/account/api/custom-orders/' + customId
const command = { version: VALID_VERSION, idempotency_key: 'test-command' }

function orderRequest(body?: unknown) {
  return new Request(TEST_ENV.APP_ORIGIN + centerPath, {
    headers: {
      Origin: TEST_ENV.APP_ORIGIN,
      'Content-Type': 'application/json',
      Cookie: makeCookies({
        [ACCESS_COOKIE_NAME]: 'expired',
        [REFRESH_COOKIE_NAME]: 'refresh',
        [DEVICE_ID_COOKIE_NAME]: VALID_DEVICE_ID,
      }),
    },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  })
}

describe('Item 181 · Customer response and action contracts', () => {
  it('classifies complete staff commands before validating customer fields', async () => {
    let calls = 0
    const send = (body: unknown) => handleOrderCenterAction(orderRequest(body), { id: orderId }, {
      env: TEST_ENV, fetchImpl: async () => { calls++; return Response.json({}) },
    })
    const funds = { ...command, amount_minor: 1000, currency_code: 'usd', reason: 'Adjustment' }
    for (const body of [
      { ...funds, action: 'record_payment', reference: 'ref-1' },
      { ...funds, action: 'refund', allocation_id: 'alloc-1', offline_reference: 'ref-2' },
      { ...command, action: 'fulfill', package_id: 'pkg', location_id: 'loc', items: [{ id: 'item', quantity: 1 }] },
    ]) {
      const res = await send(body)
      assert.equal(res.status, 403)
      assert.equal((await res.json()).code, 'ORDER_ACCESS_DENIED')
    }
    assert.equal((await send({ ...command, action: 'confirm_quote', revision: 2, reason: 'extra' })).status, 400)
    assert.equal((await send([{ action: 'refund' }])).status, 400)
    assert.equal((await send({ action: 'refund', reason: 'a'.repeat(40000) })).status, 413)
    assert.equal(calls, 0)
  })

  for (const status of [500, 502, 503, 504, 409]) {
    it(`keeps status, Retry-After and all cookies after a shared refresh for ${status}`, async () => {
      let refreshes = 0
      const payload = status === 409
        ? { code: 'ORDER_ACTION_CONFLICT', message: 'Changed', order_id: orderId, details: { revision: 3 } }
        : { code: status === 503 ? 'ORDER_SOURCE_UNAVAILABLE' : 'UNEXPECTED', message: 'Internal text', diagnostics: ['private'] }
      const fetchImpl: typeof fetch = async (url, init) => {
        if (String(url).endsWith('/auth/refresh')) {
          refreshes++
          return Response.json({
            access_token: 'fresh', refresh_token: 'rotated', expires_in: 900,
            refresh_expires_at: new Date(Date.now() + 86400000).toISOString(),
          })
        }
        if (new Headers(init?.headers).get('authorization') === 'Bearer expired') {
          return Response.json({ code: 'ORDER_SIGN_IN_REQUIRED' }, { status: 401 })
        }
        return Response.json(payload, { status, headers: { 'Retry-After': '31' } })
      }
      const runtime = { env: TEST_ENV, fetchImpl }
      const responses = await Promise.all([
        handleOrderCenterList(orderRequest(), runtime),
        handleOrderCenterDetail(orderRequest(), { id: orderId }, runtime),
        handleOrderCenterAction(orderRequest({ ...command, action: 'confirm_quote', revision: 1 }), { id: orderId }, runtime),
      ])
      assert.equal(refreshes, 1)
      for (const response of responses) {
        assert.equal(response.status, status)
        assert.equal(response.headers.get('retry-after'), '31')
        const cookies = response.headers.getSetCookie()
        assert.equal(cookies.length, 3)
        for (const value of [ACCESS_COOKIE_NAME + '=fresh', REFRESH_COOKIE_NAME + '=rotated', DEVICE_ID_COOKIE_NAME + '=' + VALID_DEVICE_ID]) {
          assert.ok(cookies.some(cookie => cookie.startsWith(value)))
        }
        assert.deepEqual(await response.json(), status === 409 ? payload : {
          code: status === 503 ? 'ORDER_SOURCE_UNAVAILABLE' : 'SERVICE_UNAVAILABLE',
          message: 'Orders are temporarily unavailable. Please try again in a moment.',
        })
      }
    })
  }

  it('also projects errors from the refresh service', async () => {
    const response = await handleOrderCenterList(orderRequest(), {
      env: TEST_ENV,
      fetchImpl: async url => String(url).endsWith('/auth/refresh')
        ? Response.json({ code: 'SERVICE_UNAVAILABLE', message: 'private details', debug: 1 },
          { status: 502, headers: { 'Retry-After': '9' } })
        : Response.json({ code: 'ORDER_SIGN_IN_REQUIRED' }, { status: 401 }),
    })
    assert.equal(response.status, 502)
    assert.equal(response.headers.get('retry-after'), '9')
    assert.deepEqual(await response.json(), {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Orders are temporarily unavailable. Please try again in a moment.',
    })
  })

  it('requires affirmative permission even for a positive balance', () => {
    assert.equal(orderBalanceState(makeOrderSummary()), 'payable')
    for (const overrides of [
      { allowed_actions: [] }, { refund_status: 'full' }, { refund_status: 'pending' },
      { payment_status: 'review' }, { order_status: 'cancelled' }, { risk_status: 'review' },
      { amounts: null }, { minor_digits: null },
    ] satisfies Partial<OrderSummary>[]) {
      assert.notEqual(orderBalanceState(makeOrderSummary(overrides)), 'payable')
    }
  })

  it('distinguishes explicit non-linkage, unavailable searches and unverifiable direct matches', async () => {
    const input = { id: customId, order_no: makeOrderSummary().order_no, status: 'active' }
    const empty = async () => Response.json({ orders: [], count: 0 })
    assert.equal((await resolveCustomOrderCenterDetail({ ...input, medusa_order_id: null }, empty)).kind, 'unlinked')
    assert.equal((await resolveCustomOrderCenterDetail(input, empty)).kind, 'unavailable')
    const direct = { ...input, medusa_order_id: orderId }
    for (const order of [
      makeOrderDetail({ custom: null }), makeOrderDetail({ order_id: 'other' }),
      makeOrderDetail({ custom: { ...makeOrderDetail().custom!, custom_order_id: 'other' } }),
    ]) {
      const result = await resolveCustomOrderCenterDetail(direct, async () => Response.json({ order }))
      assert.equal(result.kind, 'unavailable')
    }
    assert.equal((await resolveCustomOrderCenterDetail(input, async () => { throw new TypeError() })).kind, 'unavailable')
    const result = await resolveCustomOrderCenterDetail(direct, async () => Response.json({ order: makeOrderDetail() }))
    assert.equal(result.kind, 'resolved')
  })
})

function pageOf(row: OrderSummary, overrides: Partial<OrderPage> = {}): OrderPage {
  return {
    orders: [row], count: 1, offset: 0, limit: 20,
    unpriced_count: row.amounts ? 0 : 1,
    totals: row.amounts && row.minor_digits != null
      ? [{ ...row.amounts, count: 1, currency_code: row.currency_code, minor_digits: row.minor_digits }]
      : [],
    ...overrides,
  }
}

function studioDetail(version = 3, remaining = 150000): CustomerOrderDetailResponse {
  return {
    order: {
      id: customId, order_no: makeOrderSummary().order_no, status: 'active', version,
      title: 'Studio ring', sku: 'RING', current_stage: 2, stage_started: true,
      bundle_group_no: null, product_total_cents: 240000, shipping_fee_cents: 10000,
      currency_code: 'usd', paid_total_cents: 250000 - remaining, refunded_total_cents: 0,
    },
    remaining_balance_cents: remaining,
    stages: [{
      stage_no: 2, label: 'Design', unlock_threshold_cents: 120000,
      is_already_unlocked: true, is_threshold_met: remaining === 0, shortfall_cents: 0,
    }],
    artifacts: [{
      ...makeOrderDetail().custom!.artifacts[0], title: 'Ring sketch',
      media_urls: [], customer_confirmed_at: null,
    }],
  }
}

type Reply = { json: unknown; status?: number }
const unavailable = { status: 503, json: { code: 'ORDER_SOURCE_UNAVAILABLE' } }
const conflict = { status: 409, json: { code: 'ORDER_ACTION_CONFLICT' } }

describe('Item 181 · Account pages in Chromium with controlled local responses', () => {
  let workspace: string | undefined
  let next: ChildProcess | undefined
  let origin: string
  let browser: Browser
  let page: Page
  let customerId: string
  let list: (query: URLSearchParams) => Reply | Promise<Reply>
  let studio: () => Reply | Promise<Reply>
  let center: () => Reply | Promise<Reply>
  let action: () => Reply | Promise<Reply>
  const writes: { path: string; body: Record<string, unknown> }[] = []
  const errors: string[] = []

  before(async () => {
    const env: NodeJS.ProcessEnv = {
      ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
      MEDUSA_BACKEND_URL: 'http://127.0.0.1:1', NEXT_PUBLIC_MEDUSA_BACKEND_URL: 'http://127.0.0.1:1',
      MEDUSA_PUBLISHABLE_KEY: '', NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: '',
    }
    // Build from source on a clean checkout, without overwriting the developer's .next.
    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM181_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item181-'))
      cwd = path.join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(path.resolve(WEB_ROOT, '../../packages'), path.join(workspace, 'packages'), 'dir')
      for (const file of ['src', 'public', 'package.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json']) {
        await cp(path.join(WEB_ROOT, file), path.join(cwd, file), { recursive: true })
      }
      await promisify(execFile)(process.execPath, [cli, 'build'], { cwd, env })
    }
    const server = spawn(process.execPath, [cli, 'start', '-H', '127.0.0.1', '-p', '0'], { cwd, env })
    next = server
    origin = await new Promise<string>((resolve, reject) => {
      let output = ''
      const timeout = setTimeout(() => reject(new Error(output)), 20000)
      server.once('exit', () => { clearTimeout(timeout); reject(new Error(output)) })
      server.once('error', reject)
      server.stderr.on('data', chunk => { output += chunk })
      server.stdout.on('data', chunk => {
        output += chunk
        const local = output.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (local && output.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(local[0])
        }
      })
    })
    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    if (next?.pid && next.exitCode == null && next.signalCode == null) {
      const stopped = once(next, 'exit')
      next.kill('SIGTERM')
      const force = setTimeout(() => next?.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(force)
    }
    if (workspace) await rm(workspace, { recursive: true, force: true })
  })

  beforeEach(async () => {
    writes.length = errors.length = 0
    customerId = 'cust_first'
    list = () => ({ json: pageOf(makeOrderSummary()) })
    studio = () => ({ json: studioDetail() })
    center = () => ({ json: { order: makeOrderDetail() } })
    action = () => conflict
    page = await browser.newPage({ baseURL: origin, viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(6000)
    page.on('pageerror', err => errors.push(err.message))
    await page.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin) return route.abort()
      const path = url.pathname
      if (path === '/account/api/auth/session') {
        return route.fulfill({ json: { authenticated: true, customer: {
          id: customerId, email: 'buyer@example.test',
          custom_orders_summary: { active_count: 7, pending_review_count: 0, unpaid_balance_cents: 99999 },
        } } })
      }
      if (path === centerPath) return route.fulfill(await list(url.searchParams))
      if (path === detailPath) return route.fulfill(await center())
      if (path === customPath) return route.fulfill(await studio())
      if (path.startsWith('/account/api/') && req.method() === 'POST') {
        writes.push({ path, body: req.postDataJSON() })
        return route.fulfill(await action())
      }
      if (path.includes('/api/')) return route.fulfill({ json: {} })
      return route.continue()
    })
  })

  afterEach(async () => {
    await page?.close()
    assert.deepEqual(errors, [])
  })

  const text = () => page.locator('body').innerText()
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
  const card = () => page.getByTestId('order-card-' + makeOrderSummary().order_no)
  const panel = () => page.getByTestId('order-detail-panel-' + makeOrderSummary().order_no)
  const refresh = () => button('Refresh').click()
  const checkLayout = async () => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      assert.equal(overflow, 0, page.url() + ' at ' + viewport.width)
      assert.doesNotMatch(await text(), /backdrop|medusa|ledger|allocation|tranche|native_workflow|order_source_unavailable/i)
    }
  }

  it('renders the same single # on all four self-serve customer order views', async () => {
    const fields = { order_no: '#204825', source: 'storefront_self_serve' as const }
    const detail = studioDetail()
    detail.order.order_no = fields.order_no
    list = () => ({ json: pageOf(makeOrderSummary(fields)) })
    center = () => ({ json: { order: makeOrderDetail(fields) } })
    studio = () => ({ json: detail })
    await page.route('**/account/api/custom-orders?*', route =>
      route.fulfill({ json: { orders: [detail.order], count: 1, limit: 20, offset: 0 } })
    )
    for (const path of ['/account', '/account/orders', '/account/custom-orders', studioPath]) {
      await page.goto(path)
      await page.getByText(fields.order_no, { exact: true }).first().waitFor()
      assert.doesNotMatch(await text(), /##|INV-204825/)
      await checkLayout()
    }
  })

  it('shows the original business avatar and name without carrying either to other threads', async () => {
    const at = '2025-03-18T03:53:00Z'
    const threads = [
      { key:'a'.repeat(43), channel:'instagram', instagram_handle:'custom365d', last_at:at },
      { key:'b'.repeat(43), channel:'instagram', instagram_handle:'365d4u_women', last_at:at },
      { key:'c'.repeat(43), channel:'whatsapp', instagram_handle:null, account_label:'+1 (617) 309-7363', last_at:at },
      { key:'d'.repeat(43), channel:'whatsapp', instagram_handle:null, last_at:at },
    ]
    await page.route('**/account/api/chat-history*', route => {
      const selected = new URL(route.request().url()).searchParams.get('thread') ?? threads[0].key
      return route.fulfill({ json: { threads, selected, earlier:null, messages:[
        { side:'customer', at, text:'Question' },
        { side:'support', at, text:'Reply', attachment:'video' },
      ] } })
    })
    await page.goto('/account/chat-history')
    const support = page.locator('[data-side=support]')
    const customer = page.locator('[data-side=customer]')
    const selector = page.getByRole('combobox', { name:'Conversation' })
    await support.getByText('@custom365d', {exact:true}).waitFor()
    const avatar = support.locator('img[src="/images/chat-custom365d.jpg"]')
    await avatar.evaluate((image: HTMLImageElement) => image.decode())
    assert.equal(await customer.locator('img').count(),0)
    assert.match(await customer.innerText(),/You/)
    assert.doesNotMatch(await support.innerText(),/365D4U Support/)
    await page.setViewportSize({ width:390,height:844 })
    await checkLayout()
    await selector.selectOption(threads[1].key)
    await support.getByText('@365d4u_women',{exact:true}).waitFor()
    assert.equal(await avatar.count(),0)
    await page.getByRole('button',{ name:'WhatsApp', exact:true }).click()
    await support.getByText('+1 (617) 309-7363',{exact:true}).waitFor()
    await selector.selectOption(threads[3].key)
    await support.getByText('WhatsApp',{exact:true}).waitFor()
    assert.equal(await avatar.count(),0)
    assert.doesNotMatch(await support.innerText(), /unverified|365d/i)
    await checkLayout()
    assert.deepEqual(writes,[])
  })

  it('bounds the chat DOM, preserves the reading position and reuses loaded pages in both directions', async () => {
    const key = 'p'.repeat(43)
    const at = '2025-03-18T03:53:00Z'
    const requests: number[] = []
    const photos: string[] = []
    await page.route('**/account/api/chat-history*', route => {
      const pageId = Number(new URL(route.request().url()).searchParams.get('earlier') ?? 0)
      requests.push(pageId)
      const size = pageId === 54 ? 24 : 30
      const messages = Array.from({length:size}, (_,i) => {
        const n = pageId*30 + size-i
        return { side: n%2 ? 'customer' : 'support', at, text: 'Message '+n, attachment: null,
          media: n===30 ? Array.from({length:30},(_,j)=>({type:'image',key:'f'.repeat(43)+j})) : [] }
      })
      return route.fulfill({json:{
        threads:[{key,channel:'instagram',instagram_handle:'custom365d',last_at:at}],selected:key,
        earlier:pageId === 54 ? null : String(pageId+1).padStart(43,'0'), messages,
      }})
    })
    await page.route('**/account/api/chat-history/media?*',route=>{
      photos.push(route.request().url())
      return route.fulfill({contentType:'image/png',headers:{'Cache-Control':'no-store'},
        body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=','base64')})
    })
    await page.goto('/account/chat-history')
    const box = page.getByTestId('chat-history-transcript')
    const bubbles = box.getByTestId('chat-history-message')
    await box.getByText('Message 1',{exact:true}).waitFor()
    assert.equal(await bubbles.count(),30)
    assert.equal(await box.locator('[data-side=support]').count(),15)
    assert.equal(await box.getByText('@custom365d',{exact:true}).count(),15)
    assert.deepEqual(requests,[0])
    assert.equal(photos.length,0)
    const sameBubble = await box.getByText('Message 1',{exact:true}).elementHandle()
    await box.evaluate(el=>{el.scrollTop=0})
    await box.getByText('Message 60',{exact:true}).waitFor()
    assert.ok(await sameBubble!.evaluate(el=>el.isConnected))
    assert.ok(await box.evaluate(el=>el.scrollTop > el.clientHeight))
    assert.ok(photos.length<10,'offscreen images should not start downloading')
    for (let n=2; n<55; n++) {
      if (n===4) await page.setViewportSize({width:390,height:844})
      await box.evaluate(el=>{el.scrollTop=0})
      await box.getByText('Message '+Math.min((n+1)*30,1644),{exact:true}).waitFor()
      assert.equal(await bubbles.count(),90)
    }
    assert.deepEqual(requests,Array.from({length:55},(_,i)=>i))
    assert.equal(await button('Earlier messages').count(),0)
    for (let n=0; n<52; n++) {
      const pos = Math.min(1644,90+(n+1)*30)
      await box.evaluate(el=>{el.scrollTop=el.scrollHeight})
      await box.getByText('Message '+Math.max(1,1645-pos),{exact:true}).waitFor()
    }
    assert.equal(await button('Newer messages').count(),0)
    assert.equal(await box.getByText('@custom365d',{exact:true}).count(),45)
    assert.equal(requests.length,55)
    assert.deepEqual(writes,[])
  })

  it('reconnects chat reads, preserves message history and hides the order menu at both widths', async () => {
    const threads = ['primary', 'second'].map((name, i) => ({
      key: String(i + 1).repeat(43), channel: 'instagram', instagram_handle: name, last_at: '2026-09-14T12:00:00Z',
    }))
    const cursor = 'c'.repeat(45)
    const calls: {id: string; attempt: string; url: string}[] = []
    let mode = 'recover'
    await page.route('**/account/api/chat-history*', route => {
      const req = route.request()
      const params = new URL(req.url()).searchParams
      const id = req.headers()['x-chat-request-id']
      const attempt = req.headers()['x-chat-attempt']
      calls.push({ id, attempt, url: req.url() })
      if (mode === 'forbidden') return route.fulfill({ status: 403, json: { code: 'CHAT_VERIFICATION_REQUIRED' } })
      if (mode === 'unavailable' || attempt === '1') {
        return route.fulfill({ status: 503, json: { code: 'CHAT_UNAVAILABLE' } })
      }
      const selected = params.get('thread') || threads[0].key
      const old = params.get('earlier') === cursor
      return route.fulfill({ json: {
        threads, selected, earlier: old ? null : cursor,
        messages: [{ side: 'customer', at: old ? '2026-09-13T12:00:00Z' : threads[0].last_at,
          text: old ? 'Earlier example' : selected === threads[0].key ? 'First example' : 'Second example' }],
      } })
    })
    await page.goto('/account/chat-history')
    await page.getByText('First example').waitFor()
    const selector = page.getByRole('combobox', { name: 'Conversation' })
    assert.match(await selector.locator('option').first().innerText(), /@primary · Sep 14, 2026/)
    await checkLayout()
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 850 })
      const nav = width === 1440
        ? page.getByRole('navigation', { name: 'Account navigation' })
        : page.getByTestId('mobile-bottom-tabbar')
      await nav.getByRole('link', { name: width === 1440 ? 'Product Orders' : 'Orders' }).waitFor()
      assert.equal(await page.getByRole('link', { name: /^My (Custom )?Orders$/ }).count(), 0)
    }
    await selector.selectOption(threads[1].key)
    await page.getByText('Second example').waitFor()
    await button('Earlier messages').click()
    await page.getByText('Earlier example').waitFor()
    assert.equal(await page.getByText('Second example').count(), 1)
    assert.equal(calls.length, 6)
    for (const i of [0, 2, 4]) {
      assert.match(calls[i].id, /^[a-f0-9]{16}$/)
      assert.equal(calls[i].attempt, '1')
      assert.deepEqual(calls[i + 1], { ...calls[i], attempt: '2' })
    }
    mode = 'unavailable'
    await refresh()
    await page.getByText(/Reconnecting to your chats/).waitFor()
    await page.getByText(/Reference [a-f0-9]{16}/).waitFor()
    assert.equal(calls.length, 9)
    assert.equal(calls[8].attempt, '3')
    assert.ok((await text()).includes(calls[8].id))
    assert.equal(await page.getByText('Earlier example').count(), 1)
    mode = 'forbidden'
    await refresh()
    await page.getByText(/Sign in with a verified email/).waitFor()
    assert.equal(calls.length, 10)
    assert.equal(await page.getByRole('region', { name: 'Messages' }).count(), 0)
    mode = 'recover'
    await refresh()
    await page.getByText('First example').waitFor()
    assert.equal(calls.length, 12)
    assert.deepEqual(writes, [])
  })

  it('never requests payment for refunded or held orders, even with positive totals across pages', async () => {
    const refunded = makeOrderSummary({
      payment_status: 'review', risk_status: 'review', refund_status: 'full', allowed_actions: [],
      amounts: { total_minor: 10000, captured_minor: 10000, refunded_minor: 10000, net_minor: 0, due_minor: 10000, overpaid_minor: 0 },
    })
    const held = makeOrderSummary({ order_id: 'held', order_no: '#48', payment_status: 'unpaid', allowed_actions: [] })
    list = () => ({ json: pageOf(refunded, { orders: [refunded, held], count: 21 }) })
    for (const path of ['/account', '/account/orders']) {
      await page.goto(path)
      await page.getByText(/Refund: Refunded/i).first().waitFor()
      assert.doesNotMatch(await text(), /action needed|balance due|payment due|remaining balance|payment options are available/i)
      assert.match(await text(), /Under review/i)
      await checkLayout()
    }
    list = () => ({ json: pageOf(makeOrderSummary(), { count: 21 }) })
    await page.goto('/account')
    await page.getByText(/Payment options are available/).waitFor()
    assert.doesNotMatch(await page.getByTestId('overview-payments').innerText(), /1,500/)
    assert.match(await text(), /Balance due: \$1,500.00/)
  })

  it('shows loading and retry instead of custom totals, then settles JPY without a USD zero', async () => {
    const response = Promise.withResolvers<Reply>()
    list = () => response.promise
    await page.goto('/account')
    const count = page.getByTestId('overview-total-orders')
    const summary = page.getByTestId('overview-payments')
    assert.equal(await count.innerText(), 'Loading…')
    assert.equal(await summary.innerText(), 'Loading…')
    response.resolve(unavailable)
    await button('Retry').waitFor()
    assert.equal(await count.innerText(), 'Unavailable')
    assert.equal(await summary.innerText(), 'Unavailable')
    assert.doesNotMatch(await text(), /\$0\.00|\$999\.99|No orders yet/i)
    const settled = makeOrderSummary({
      currency_code: 'jpy', minor_digits: 0, payment_status: 'settled', allowed_actions: [],
      amounts: { total_minor: 8000, captured_minor: 8000, net_minor: 8000, refunded_minor: 0, due_minor: 0, overpaid_minor: 0 },
    })
    list = () => ({ json: pageOf(settled) })
    await button('Retry').click()
    await page.getByText('All settled').waitFor()
    assert.equal(await count.innerText(), '1')
    assert.match(await text(), /¥8,000/)
    assert.doesNotMatch(await text(), /\$0\.00/)
  })

  it('keeps a zero legacy balance under review and hides legacy payments and milestone amounts', async () => {
    studio = () => ({ json: studioDetail(3, 0) })
    for (const overrides of [
      { amounts: null }, { minor_digits: null }, { payment_status: 'review' }, { risk_status: 'review' },
    ] satisfies Partial<OrderDetail>[]) {
      center = () => ({ json: { order: makeOrderDetail({ ...overrides, allowed_actions: [] }) } })
      await page.goto(studioPath)
      await page.getByText('Balance Under Review', { exact: true }).waitFor()
      assert.doesNotMatch(await text(), /fully funded|paid in full|confirmed payments to date|\$2,500|\$1,200|pay .*securely/i)
    }
    await checkLayout()
    center = () => ({ json: { order: makeOrderDetail({
      payment_status: 'settled', allowed_actions: [],
      amounts: { total_minor: 250000, captured_minor: 250000, refunded_minor: 0, net_minor: 250000, due_minor: 0, overpaid_minor: 0 },
    }) } })
    await page.goto(studioPath)
    await page.getByText('Balance Paid in Full').waitFor()
    center = () => ({ json: { order: makeOrderDetail({ order_status: 'cancelled', allowed_actions: [] }) } })
    await page.goto(studioPath)
    await page.getByText('This Order Is Cancelled').waitFor()
    assert.doesNotMatch(await text(), /fully funded|pay .*securely/i)
  })

  it('retries the pair before displaying a changed price, and uses aligned payment limits and version', async () => {
    let reads = 0
    const retry = Promise.withResolvers<Reply>()
    studio = () => ++reads === 1 ? { json: studioDetail(3, 5000) } : retry.promise
    let checks = 0
    center = () => {
      checks++
      return { json: { order: makeOrderDetail({ custom: { ...makeOrderDetail().custom!, version: 4 } }) } }
    }
    const secondRead = page.waitForRequest(req => req.url().endsWith(customPath) && checks === 1)
    await page.goto(studioPath)
    await secondRead
    assert.doesNotMatch(await text(), /Pay Full Remaining|Approve Design|\$50\.00|\$1,500/)
    retry.resolve({ json: studioDetail(4) })
    await button(/Pay Full Remaining/).waitFor()
    assert.equal(reads, 2)
    assert.equal(checks, 2)
    assert.match(await button(/Pay Full Remaining/).innerText(), /\$1,500.00/)
    assert.match(await button(/Custom Amount/).innerText(), /\$1,500.00/)
    assert.doesNotMatch(await text(), /\$50\.00/)
    await checkLayout()
    await button(/Pay .* Securely/).click()
    await page.getByText(/refreshed the latest details/).waitFor()
    assert.equal(writes.length, 1)
    assert.equal(writes[0].path, customPath + '/payment-intents')
    assert.equal(writes[0].body.expected_version, 4)
    assert.equal(writes[0].body.amount_cents, 150000)
    assert.equal(reads, 3)
    assert.equal(checks, 3)
  })

  it('stops after two retries with no mixed data or actions, then allows a manual retry', async () => {
    let reads = 0
    studio = () => ({ json: studioDetail(4, 5000) })
    center = () => {
      reads++
      return { json: { order: makeOrderDetail() } }
    }
    await page.goto(studioPath)
    await page.getByText(/order is being updated/).waitFor()
    assert.equal(reads, 3)
    assert.doesNotMatch(await text(), /Pay Full Remaining|Approve Design|\$50\.00|\$1,500/)
    studio = () => ({ json: studioDetail() })
    await button('Retry').click()
    await button('Approve Design').waitFor()
    assert.equal(reads, 4)
    assert.equal(writes.length, 0)
  })

  it('never falls back to legacy actions when a promoted order fails verification', async () => {
    const replies = [
      unavailable, { status: 429, json: { code: 'RATE_LIMITED' } },
      { json: { order: makeOrderDetail({ custom: null, amounts: null, payment_status: 'review' }) } },
      { json: { order: makeOrderDetail({ custom: { ...makeOrderDetail().custom!, custom_order_id: 'other' } }) } },
    ]
    studio = () => ({ json: studioDetail(3, 0) })
    let calls = 0
    center = () => replies[calls++] ?? { json: { order: makeOrderDetail() } }
    await page.goto(studioPath)
    for (let i = 0; i < replies.length; i++) {
      await page.getByText(/temporarily unavailable/).waitFor()
      assert.equal(calls, i + 1)
      assert.doesNotMatch(await text(), /pay .*securely|approve design|request revision|confirm updated quote|fully funded|paid in full/i)
      await button('Retry').click()
    }
    await button('Approve Design').waitFor()
    assert.equal(writes.length, 0)
    await button('Approve Design').click()
    await page.getByText(/refreshed the latest details/).waitFor()
    assert.deepEqual(writes.map(w => w.path), [detailPath + '/actions'])
  })

  for (const kind of ['review_artifact', 'confirm_quote'] as const) {
    it(`locks ${kind} throughout a 409 reread, rotates versions on retry and handles refresh failure`, async () => {
      const pending = Promise.withResolvers<Reply>()
      const quote = kind === 'confirm_quote'
      const snapshot = (version: string) => ({ json: { order: makeOrderDetail({
        version, allowed_actions: [kind], custom: {
          ...makeOrderDetail().custom!,
          ...(quote ? { pending_quote: { revision: 2, product_minor: 260000, shipping_minor: 10000 } } : {}),
        },
      }) } })
      let reads = 0
      center = () => ++reads === 1 ? snapshot(VALID_VERSION) : reads === 2 ? pending.promise : unavailable
      await page.goto(studioPath)
      const submit = quote ? page.getByTestId('confirm-quote-btn') : button('Approve Design')
      await submit.waitFor()
      if (quote) await checkLayout()
      await submit.click()
      await button('Refreshing…').waitFor()
      assert.equal(await submit.isDisabled(), true)
      assert.doesNotMatch(await text(), /refreshed the latest details/)
      await submit.evaluate(el => (el as HTMLButtonElement).click())
      assert.equal(writes.length, 1)
      assert.equal(writes[0].path, detailPath + '/actions')
      assert.equal(writes[0].body.action, kind)
      const updated = 'b'.repeat(64)
      pending.resolve(snapshot(updated))
      await page.getByText(/refreshed the latest details/).waitFor()
      assert.equal(await submit.isEnabled(), true)
      await submit.click()
      await page.getByText(/temporarily unavailable/).waitFor()
      assert.doesNotMatch(await text(), /refreshed the latest details/)
      assert.equal(await button('Retry').isEnabled(), true)
      assert.deepEqual(writes.map(w => w.body.version), [VALID_VERSION, updated])
      assert.notEqual(writes[0].body.idempotency_key, writes[1].body.idempotency_key)
    })
  }

  // Wait until the delayed response has reached the page and React has painted.
  const finishLate = async (release: () => void) => {
    const delivered = page.waitForResponse(res => res.url().endsWith(detailPath))
    release()
    await (await delivered).finished()
    await page.evaluate(() => new Promise<void>(done =>
      requestAnimationFrame(() => requestAnimationFrame(() => done()))
    ))
  }

  it('discards stale drawer success and error responses and clears the open panel on Refresh', async () => {
    await page.goto('/account/orders')
    const open = () => card().getByRole('button', { name: 'View Details' }).click()
    const hide = () => button('Hide Details').click()
    const detail = (captured: number, version = VALID_VERSION) => ({
      json: { order: makeOrderDetail({
        version, amounts: { ...makeOrderSummary().amounts!, captured_minor: captured, net_minor: captured },
      }) },
    })
    for (const stale of [detail(1000), unavailable]) {
      const pending = Promise.withResolvers<Reply>()
      const first = page.waitForRequest(req => req.url().endsWith(detailPath))
      center = () => pending.promise
      await open()
      await first
      await hide()
      center = () => detail(5000)
      await open()
      await panel().getByText('$50.00', { exact: true }).waitFor()
      await finishLate(() => pending.resolve(stale))
      assert.match(await panel().innerText(), /\$50\.00/)
      assert.doesNotMatch(await panel().innerText(), /\$10\.00|unavailable/i)
      if (stale !== unavailable) await hide()
    }
    const updated = 'e'.repeat(64)
    list = () => ({ json: pageOf(makeOrderSummary({ version: updated })) })
    await refresh()
    await card().waitFor()
    assert.equal(await panel().count(), 0)
    center = () => detail(7500, updated)
    await open()
    await panel().getByText('$75.00', { exact: true }).waitFor()
    await checkLayout()
  })

  it('invalidates delayed Studio Progress navigation on both Refresh and a filter change', async () => {
    const invoice = makeOrderSummary({
      order_kind: 'invoice', order_no: 'INV-10', order_id: 'invoice10', allowed_actions: [],
    })
    list = query => ({ json: pageOf(query.get('order_kind') === 'invoice' ? invoice : makeOrderSummary()) })
    await page.goto('/account/orders')
    for (const filter of [false, true]) {
      const pending = Promise.withResolvers<Reply>()
      center = () => pending.promise
      const first = page.waitForRequest(req => req.url().endsWith(detailPath))
      await button(/Studio Progress/).click()
      await first
      if (filter) await page.getByTestId('order-kind-tab-invoice').click()
      else await refresh()
      const current = filter ? page.getByTestId('order-card-INV-10') : card()
      await current.waitFor()
      await finishLate(() => pending.resolve({ json: { order: makeOrderDetail() } }))
      assert.equal(new URL(page.url()).pathname, '/account/orders')
      assert.equal(await current.isVisible(), true)
      assert.equal(await panel().count(), 0)
    }
  })

  it('binds filtered results, failure and Retry to the current query without a stale or empty list', async () => {
    await page.goto('/account/orders?q=CO-2026-0001')
    await card().waitFor()
    const queries: string[] = []
    list = query => {
      queries.push(query.toString())
      return queries.length === 1 ? unavailable : { json: pageOf(makeOrderSummary(), { orders: [], count: 0, totals: [] }) }
    }
    await page.getByTestId('order-kind-tab-invoice').click()
    await page.getByText(/couldn’t load orders for this selection/).waitFor()
    assert.equal(await card().count(), 0)
    assert.equal(await page.getByTestId('orders-total-count').count(), 0)
    assert.doesNotMatch(await text(), /matching orders|order history is empty|no orders match|\$2,500/i)
    await button('Retry').click()
    await page.getByText('No orders match your current filters').waitFor()
    assert.deepEqual(queries, Array(2).fill('order_kind=invoice&q=CO-2026-0001&limit=20&offset=0'))
  })

  it('recovers the previous page once when the last order vanishes and never loops on inconsistent results', async () => {
    const offsets: number[] = []
    const firstPage = Array.from({ length: 20 }, (_, i) =>
      makeOrderSummary({ order_no: 'CO-' + i, order_id: 'id-' + i }))
    list = query => {
      const offset = Number(query.get('offset'))
      offsets.push(offset)
      const count = offsets.length <= 2 ? 21 : 20
      const orders = !offset ? firstPage : count === 21 ? [makeOrderSummary()] : []
      return { json: pageOf(makeOrderSummary(), { offset, count, orders }) }
    }
    await page.goto('/account/orders')
    await button(/Next →/).click()
    await card().waitFor()
    await refresh()
    await page.getByTestId('order-card-CO-0').waitFor()
    assert.deepEqual(offsets, [0, 20, 20, 0])
    assert.equal(await page.getByTestId('orders-total-count').innerText(), '20')
    assert.doesNotMatch(await text(), /history is empty/i)
    let calls = 0
    list = () => {
      calls++
      return { json: pageOf(makeOrderSummary(), { count: 20, offset: 20, orders: [] }) }
    }
    await refresh()
    await button('Retry').waitFor()
    assert.equal(calls, 2)
    assert.doesNotMatch(await text(), /history is empty/i)
  })

  it('rejects late list results and a previous customer’s delayed navigation', async () => {
    const slow = Promise.withResolvers<Reply>()
    const nextOrder = makeOrderSummary({ order_no: 'CO-NEW', order_id: 'order_NEW' })
    list = query => {
      if (query.get('order_kind') === 'standard') return slow.promise
      return { json: pageOf(customerId === 'cust_first' ? makeOrderSummary() : nextOrder) }
    }
    await page.goto('/account/orders')
    await card().waitFor()
    const first = page.waitForRequest(req => req.url().includes('order_kind=standard'))
    await page.getByTestId('order-kind-tab-standard').click()
    await first
    await page.getByTestId('order-kind-tab-custom').click()
    await card().waitFor()
    const settled = page.waitForResponse(res => res.url().includes('order_kind=standard'))
    slow.resolve(unavailable)
    await (await settled).finished()
    const pending = Promise.withResolvers<Reply>()
    center = () => pending.promise
    const loading = page.waitForRequest(req => req.url().endsWith(detailPath))
    await button(/Studio Progress/).click()
    await loading
    customerId = 'cust_second'
    await page.evaluate(() => {
      const channel = new BroadcastChannel('d4u-auth-session-sync')
      channel.postMessage({ senderId: 'another-tab', eventId: 'changed' })
      channel.close()
    })
    await page.getByTestId('order-card-CO-NEW').waitFor()
    await finishLate(() => pending.resolve({ json: { order: makeOrderDetail() } }))
    assert.equal(new URL(page.url()).pathname, '/account/orders')
    assert.equal(await card().count(), 0)
    assert.equal(await page.getByTestId('order-card-CO-NEW').isVisible(), true)
  })

  it('allows a revision only for the current pending preview and sends the matching action version', async () => {
    center = () => ({ json: { order: makeOrderDetail({
      custom: { ...makeOrderDetail().custom!, artifacts: [] },
    }) } })
    await page.goto(studioPath)
    await page.getByText(/Design review is currently paused/).waitFor()
    assert.equal(await button('Approve Design').count(), 0)
    center = () => ({ json: { order: makeOrderDetail() } })
    await button('Refresh Latest Progress').click()
    await button('Request Revision').click()
    await page.locator('textarea[id^="revision-note-"]').fill('Slimmer\nband')
    await button('Submit Revision Request').click()
    await page.getByText(/refreshed the latest details/).waitFor()
    assert.equal(writes.length, 1)
    assert.deepEqual(writes[0], {
      path: detailPath + '/actions',
      body: {
        action: 'review_artifact', decision: 'revision_requested', version: VALID_VERSION,
        artifact_id: 'art_01JTEST001', evidence: 'Slimmer band', idempotency_key: writes[0].body.idempotency_key,
      },
    })
  })
})
