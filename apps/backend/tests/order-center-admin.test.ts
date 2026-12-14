import { after, before, describe, test } from 'node:test'
import { EventEmitter, once } from 'node:events'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page, type Route } from 'playwright'
import assert from 'node:assert/strict'
import { MAX_ORDER_CENTS, orderEventId, parseOrderCommand } from '../src/shared/contracts'
import {
  MAX_REPLAY_WINDOW_MS,
  OrderCenterApiError,
  buildOrderCenterListQuery,
  buildOrderCommandPayload,
  formatMinorAmount,
  formatMinorInputDefault,
  formatOrderAmountsSummary,
  generateOrderCenterIdempotencyKey,
  getBlockReasonLabel,
  getEffectiveRefundCapMinor,
  getReviewReasonLabel,
  isVersionConflictError,
  mapOrderCenterErrorMessage,
  orderCenterApi,
  parseMajorToMinor,
  prepareOrderAction,
  sanitizeSingleLineText,
  validateReplayRequest,
  type OrderCommandOrderContext,
  type OrderPage,
  type StaffOrderDetail,
} from '../src/admin/lib/order-center-api'

const VALID_VERSION = 'a'.repeat(64)

function makeCustomOrderContext(
  overrides: Partial<OrderCommandOrderContext> = {}
): OrderCommandOrderContext {
  return {
    version: VALID_VERSION,
    currency_code: 'usd',
    minor_digits: 2,
    order_kind: 'custom',
    amounts: {
      total_minor: 150000,
      captured_minor: 100000,
      refunded_minor: 0,
      net_minor: 100000,
      due_minor: 50000,
      overpaid_minor: 0,
    },
    finance: {
      approved_difference_minor: 20000,
      reserved_minor: 0,
      refundable_minor: 100000,
      allocations: [
        {
          basis: 'custom_tranche',
          capture_refundable_minor: null,
          allocation_id: 'tranche_01',
          captured_minor: 60000,
          refunded_minor: 0,
          reserved_minor: 0,
          refundable_minor: 60000,
        },
        {
          basis: 'custom_tranche',
          capture_refundable_minor: null,
          allocation_id: 'tranche_02',
          captured_minor: 40000,
          refunded_minor: 25000,
          reserved_minor: 0,
          refundable_minor: 15000,
        },
      ],
    },
    custom: {
      custom_order_id: 'co_01',
      version: 3,
      quote_revision: 1,
      pending_quote: {
        revision: 2,
        product_minor: 120000,
        shipping_minor: 10000,
      },
      product_minor: 140000,
      shipping_minor: 10000,
      stages: [
        { stage: 1, threshold_minor: 50000, previous_approved: true },
        { stage: 2, threshold_minor: 100000, previous_approved: true },
        { stage: 3, threshold_minor: 150000, previous_approved: false },
        { stage: 4, threshold_minor: 150000, previous_approved: false },
      ],
      artifacts: [
        { id: 'art_01', stage: 2, kind: 'cad_3d_render', review_status: 'pending_review' },
      ],
    },
    ...overrides,
  }
}

function makeStandardOrderContext(
  overrides: Partial<OrderCommandOrderContext> = {}
): OrderCommandOrderContext {
  return {
    version: VALID_VERSION,
    currency_code: 'usd',
    minor_digits: 2,
    order_kind: 'standard',
    amounts: {
      total_minor: 8000,
      captured_minor: 8000,
      refunded_minor: 0,
      net_minor: 8000,
      due_minor: 0,
      overpaid_minor: 0,
    },
    finance: {
      reserved_minor: 0,
      refundable_minor: 8000,
      allocations: [
        {
          basis: 'payment',
          capture_refundable_minor: null,
          allocation_id: 'pay_01',
          captured_minor: 8000,
          refunded_minor: 0,
          reserved_minor: 0,
          refundable_minor: 8000,
        },
      ],
    },
    custom: null,
    ...overrides,
  }
}

function mockJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

test('formatMinorAmount and formatOrderAmountsSummary handle amounts=null safely without treating null as 0', () => {
  assert.equal(formatMinorAmount(153500, 'usd', 2), 'USD 1,535.00')
  assert.equal(formatMinorAmount(0, 'usd', 2), 'USD 0.00')
  assert.equal(formatMinorAmount(5, 'usd', 2), 'USD 0.05')
  assert.equal(formatMinorAmount(-2500, 'cad', 2), '-CAD 25.00')
  assert.equal(formatMinorAmount(12500, 'jpy', 0), 'JPY 12,500')
  assert.equal(formatMinorAmount(12345, 'kwd', 3), 'KWD 12.345')

  // Null / undefined / invalid minor_digits MUST never render as 0
  assert.equal(formatMinorAmount(null, 'usd', 2), '金额待核')
  assert.equal(formatMinorAmount(undefined, 'usd', 2), '金额待核')
  assert.equal(formatMinorAmount(1000, 'usd', null), '金额待核')
  assert.equal(formatMinorAmount(1000, 'usd', 7), '金额待核')
  assert.equal(formatMinorAmount(Number.NaN, 'usd', 2), '金额待核')

  const unpriced = formatOrderAmountsSummary(null, 'usd', 2)
  assert.equal(unpriced.priced, false)
  assert.equal(unpriced.total, '金额待核')
  assert.equal(unpriced.captured, '金额待核')
  assert.equal(unpriced.refunded, '金额待核')
  assert.equal(unpriced.net, '金额待核')
  assert.equal(unpriced.due, '金额待核')
  assert.equal(unpriced.overpaid, '金额待核')

  const missingDigits = formatOrderAmountsSummary(
    {
      total_minor: 1000,
      captured_minor: 1000,
      refunded_minor: 0,
      net_minor: 1000,
      due_minor: 0,
      overpaid_minor: 0,
    },
    'usd',
    null
  )
  assert.equal(missingDigits.priced, false)
  assert.equal(missingDigits.total, '金额待核')

  const priced = formatOrderAmountsSummary(
    {
      total_minor: 10000,
      captured_minor: 12000,
      refunded_minor: 500,
      net_minor: 11500,
      due_minor: 0,
      overpaid_minor: 1500,
    },
    'usd',
    2
  )
  assert.equal(priced.priced, true)
  assert.equal(priced.total, 'USD 100.00')
  assert.equal(priced.net, 'USD 115.00')
  assert.equal(priced.overpaid, 'USD 15.00')
})

test('parseMajorToMinor converts exact decimal strings without float drift across precisions', () => {
  assert.equal(parseMajorToMinor('19.99', 2, 'usd'), 1999)
  assert.equal(parseMajorToMinor('0.14', 2, 'usd'), 14)
  assert.equal(parseMajorToMinor('1.15', 2, 'usd'), 115)
  assert.equal(parseMajorToMinor('1,234.56', 2, 'usd'), 123456)
  assert.equal(parseMajorToMinor('USD 2,500.5', 2, 'usd'), 250050)
  assert.equal(parseMajorToMinor('0.00', 2, 'usd'), null)
  assert.equal(parseMajorToMinor('0.00', 2, 'usd', { allowZero: true }), 0)
  assert.equal(parseMajorToMinor('1500', 0, 'jpy'), 1500)
  assert.equal(parseMajorToMinor('1500.5', 0, 'jpy'), null)
  assert.equal(parseMajorToMinor('12.345', 3, 'kwd'), 12345)
  assert.equal(parseMajorToMinor('12.345', 2, 'usd'), null)
  assert.equal(parseMajorToMinor('-10.00', 2, 'usd'), null)
  assert.equal(parseMajorToMinor('1,25', 2, 'usd'), null)
  assert.equal(parseMajorToMinor('abc', 2, 'usd'), null)
  assert.equal(formatMinorInputDefault(1999, 2), '19.99')
  assert.equal(formatMinorInputDefault(1500, 0), '1500')
})

test('generateOrderCenterIdempotencyKey produces unique UUID-v4 contract-valid keys', () => {
  const keys = new Set<string>()
  for (let i = 0; i < 20; i += 1) {
    const key = generateOrderCenterIdempotencyKey()
    assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    assert.match(key, /^[a-zA-Z0-9_.:-]{1,128}$/)
    keys.add(key)
  }
  assert.equal(keys.size, 20)
})

test('buildOrderCenterListQuery serializes valid filters cleanly and strips blank/invalid values', () => {
  const qs = buildOrderCenterListQuery({
    order_kind: 'custom',
    risk_status: 'review',
    payment_status: 'overpaid',
    refund_status: 'partial',
    fulfillment_status: 'ready_to_ship',
    order_status: 'active',
    currency_code: ' USD ',
    q: '  CO-2026-001  ',
    limit: 250, // clamped to 100
    offset: 25,
  })
  const parsed = new URLSearchParams(qs)
  assert.equal(parsed.get('order_kind'), 'custom')
  assert.equal(parsed.get('risk_status'), 'review')
  assert.equal(parsed.get('payment_status'), 'overpaid')
  assert.equal(parsed.get('refund_status'), 'partial')
  assert.equal(parsed.get('fulfillment_status'), 'ready_to_ship')
  assert.equal(parsed.get('order_status'), 'active')
  assert.equal(parsed.get('currency_code'), 'usd')
  assert.equal(parsed.get('q'), 'CO-2026-001')
  assert.equal(parsed.get('limit'), '100')
  assert.equal(parsed.get('offset'), '25')

  assert.equal(buildOrderCenterListQuery({ order_kind: '', q: '   ', currency_code: 'us' }), '')
})

test('buildOrderCommandPayload constructs contract-valid payloads for all staff actions', () => {
  const customCtx = makeCustomOrderContext()
  const stdCtx = makeStandardOrderContext()

  const verifyWithContract = (built: ReturnType<typeof buildOrderCommandPayload>) => {
    if (!built.ok) {
      assert.fail(`Expected valid payload, got error: ${built.error}`)
    }
    const wire = { ...built.payload, idempotency_key: generateOrderCenterIdempotencyKey() }
    assert.doesNotThrow(() => parseOrderCommand(wire))
    return built.payload
  }

  // 1. verify_address
  const verify = verifyWithContract(buildOrderCommandPayload(customCtx, { action: 'verify_address' }))
  assert.deepEqual(verify, { action: 'verify_address', version: VALID_VERSION })

  // 2. set_address (lowercases country_code, omits blank optional fields)
  const setAddr = verifyWithContract(
    buildOrderCommandPayload(customCtx, {
      action: 'set_address',
      address: {
        first_name: ' Alice ',
        last_name: 'Smith',
        address_1: '123 Main St',
        address_2: '   ',
        city: 'New York',
        province: 'NY',
        country_code: 'US',
        postal_code: '10001',
        phone: '+12125551234',
      },
    })
  )
  assert.equal(setAddr.action, 'set_address')
  if (setAddr.action === 'set_address') {
    assert.equal(setAddr.address.country_code, 'us')
    assert.equal('address_2' in setAddr.address, false)
    assert.equal(setAddr.address.province, 'NY')
  }

  // 3. propose_quote (shipping can be 0)
  const propose = verifyWithContract(
    buildOrderCommandPayload(customCtx, {
      action: 'propose_quote',
      product_major: '1200.50',
      shipping_major: '0',
      reason: 'Customer chose smaller center stone',
    })
  )
  assert.deepEqual(propose, {
    action: 'propose_quote',
    version: VALID_VERSION,
    product_minor: 120050,
    shipping_minor: 0,
    reason: 'Customer chose smaller center stone',
  })

  // 4. confirm_quote (mandatory evidence for staff)
  const missingEvidence = buildOrderCommandPayload(customCtx, {
    action: 'confirm_quote',
    revision: 2,
    evidence: '   ',
  })
  assert.equal(missingEvidence.ok, false)

  const confirm = verifyWithContract(
    buildOrderCommandPayload(customCtx, {
      action: 'confirm_quote',
      revision: '2',
      evidence: 'WhatsApp 2026-12-14 customer confirmed Rev.2',
    })
  )
  assert.deepEqual(confirm, {
    action: 'confirm_quote',
    version: VALID_VERSION,
    revision: 2,
    evidence: 'WhatsApp 2026-12-14 customer confirmed Rev.2',
  })

  // 5. void_quote
  const voidQuote = verifyWithContract(
    buildOrderCommandPayload(customCtx, {
      action: 'void_quote',
      revision: 2,
      reason: 'Superseded by new design',
    })
  )
  assert.equal(voidQuote.action, 'void_quote')

  // 6. record_payment (enforces due_minor cap)
  const overDue = buildOrderCommandPayload(customCtx, {
    action: 'record_payment',
    amount_major: '600.00',
    reference: 'WIRE-001',
    reason: 'Manual wire',
  })
  assert.equal(overDue.ok, false)

  const recPay = verifyWithContract(
    buildOrderCommandPayload(customCtx, {
      action: 'record_payment',
      amount_major: '500.00',
      reference: 'WIRE-001',
      reason: 'Final wire confirmed by finance',
    })
  )
  assert.deepEqual(recPay, {
    action: 'record_payment',
    version: VALID_VERSION,
    amount_minor: 50000,
    currency_code: 'usd',
    reference: 'WIRE-001',
    reason: 'Final wire confirmed by finance',
  })

  // 7. refund (enforces approved_difference_minor & allocation cap & offline_reference guard)
  assert.equal(getEffectiveRefundCapMinor(customCtx, 'tranche_01'), 20000)
  assert.equal(getEffectiveRefundCapMinor(customCtx, 'tranche_02'), 15000)

  const overCapRefund = buildOrderCommandPayload(customCtx, {
    action: 'refund',
    allocation_id: 'tranche_02',
    amount_major: '180.00',
    refund_mode: 'gateway',
    reason: 'Exceeds tranche 02 remaining',
  })
  assert.equal(overCapRefund.ok, false)

  const customRefund = verifyWithContract(
    buildOrderCommandPayload(customCtx, {
      action: 'refund',
      allocation_id: 'tranche_01',
      amount_major: '200.00',
      reason: 'Confirmed quote reduction difference',
      refund_mode: 'offline',
      offline_reference: 'OFFLINE-REF-88',
    })
  )
  assert.equal(customRefund.action, 'refund')
  if (customRefund.action === 'refund') {
    assert.equal(customRefund.offline_reference, 'OFFLINE-REF-88')
  }

  // Native standard refund must reject offline_reference
  const nativeOffline = buildOrderCommandPayload(stdCtx, {
    action: 'refund',
    allocation_id: 'pay_01',
    amount_major: '50.00',
    reason: 'Native refund',
    offline_reference: 'SHOULD-FAIL',
  })
  assert.equal(nativeOffline.ok, false)

  const nativeRefund = verifyWithContract(
    buildOrderCommandPayload(stdCtx, {
      action: 'refund',
      allocation_id: 'pay_01',
      amount_major: '50.00',
      reason: 'Native refund',
    })
  )
  assert.equal(nativeRefund.action, 'refund')

  // 8. review_artifact
  verifyWithContract(
    buildOrderCommandPayload(customCtx, {
      action: 'review_artifact',
      artifact_id: 'art_01',
      decision: 'approved',
      evidence: 'Customer approved CAD via email',
    })
  )

  // 9. cancel
  verifyWithContract(
    buildOrderCommandPayload(customCtx, {
      action: 'cancel',
      reason: 'Customer requested cancellation',
    })
  )

  // 10. fulfill (rejects duplicate line IDs, validates items)
  const dupFulfill = buildOrderCommandPayload(stdCtx, {
    action: 'fulfill',
    package_id: 'pkg_01',
    location_id: 'sloc_01',
    items: [
      { id: 'ordli_1', quantity: 1 },
      { id: 'ordli_1', quantity: 2 },
    ],
  })
  assert.equal(dupFulfill.ok, false)

  verifyWithContract(
    buildOrderCommandPayload(stdCtx, {
      action: 'fulfill',
      package_id: 'pkg_01',
      location_id: 'sloc_01',
      items: [{ id: 'ordli_1', quantity: '2' }],
    })
  )

  // 11. ship (custom forbids fulfillment_id; standard requires fulfillment_id)
  assert.equal(
    buildOrderCommandPayload(customCtx, {
      action: 'ship',
      carrier: 'DHL',
      tracking_number: 'DHL123456',
      fulfillment_id: 'ful_01',
    }).ok,
    false
  )
  verifyWithContract(
    buildOrderCommandPayload(customCtx, {
      action: 'ship',
      carrier: 'DHL',
      tracking_number: 'DHL123456',
    })
  )
  assert.equal(
    buildOrderCommandPayload(stdCtx, {
      action: 'ship',
      carrier: 'DHL',
      tracking_number: 'DHL123456',
    }).ok,
    false
  )
  verifyWithContract(
    buildOrderCommandPayload(stdCtx, {
      action: 'ship',
      carrier: 'DHL',
      tracking_number: 'DHL123456',
      fulfillment_id: 'ful_01',
    })
  )

  // 12. complete (custom forbids fulfillment_id; standard requires fulfillment_id)
  assert.equal(
    buildOrderCommandPayload(customCtx, { action: 'complete', fulfillment_id: 'ful_01' }).ok,
    false
  )
  verifyWithContract(buildOrderCommandPayload(customCtx, { action: 'complete' }))
  assert.equal(buildOrderCommandPayload(stdCtx, { action: 'complete' }).ok, false)
  verifyWithContract(
    buildOrderCommandPayload(stdCtx, { action: 'complete', fulfillment_id: 'ful_01' })
  )

  // Rejects control characters and invalid version
  assert.equal(
    buildOrderCommandPayload(customCtx, { action: 'cancel', reason: 'line1\nline2' }).ok,
    false
  )
  assert.equal(sanitizeSingleLineText('line1\nline2\t '), 'line1 line2')
  assert.equal(
    buildOrderCommandPayload({ ...customCtx, version: 'short' }, { action: 'verify_address' }).ok,
    false
  )
})

test('validateReplayRequest enforces strict 24h window and bounded single-event rules', () => {
  const start = '2026-12-14T00:00:00.000Z'
  const exact24h = new Date(Date.parse(start) + MAX_REPLAY_WINDOW_MS).toISOString()
  const over24h = new Date(Date.parse(start) + MAX_REPLAY_WINDOW_MS + 1).toISOString()

  const valid = validateReplayRequest({
    environment: 'production',
    event_id: 'order-v1:production:order_01:fully_paid:1',
    target: 'webhook',
    from: start,
    to: exact24h,
    reason: 'Verified consumer did not receive event_id; replaying once.',
  })
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.equal(valid.payload.from, start)
    assert.equal(valid.payload.to, exact24h)
    assert.equal(valid.payload.target, 'webhook')
  }

  // Exceeds 24h by 1ms -> rejected
  const tooLong = validateReplayRequest({
    environment: 'production',
    event_id: 'order-v1:production:order_01:fully_paid:1',
    target: 'amqp',
    from: start,
    to: over24h,
    reason: 'Too wide window',
  })
  assert.equal(tooLong.ok, false)

  // to <= from -> rejected
  assert.equal(
    validateReplayRequest({
      environment: 'test',
      event_id: 'order-v1:test:order_01:fully_paid:1',
      target: 'webhook',
      from: start,
      to: start,
      reason: 'Equal start and end',
    }).ok,
    false
  )

  // Invalid environment / target / missing reason / >500 chars reason
  assert.equal(
    validateReplayRequest({
      environment: 'staging',
      event_id: 'evt_1',
      target: 'webhook',
      from: start,
      to: exact24h,
      reason: 'ok',
    }).ok,
    false
  )
  assert.equal(
    validateReplayRequest({
      environment: 'test',
      event_id: 'evt_1',
      target: 'email',
      from: start,
      to: exact24h,
      reason: 'ok',
    }).ok,
    false
  )
  assert.equal(
    validateReplayRequest({
      environment: 'test',
      event_id: 'evt_1',
      target: 'amqp',
      from: start,
      to: exact24h,
      reason: 'x'.repeat(501),
    }).ok,
    false
  )
})

test('orderCenterApi handles list, detail, 200/202 actions, 409 version conflict, and replay', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    calls.push({ url, init })

    if (url.startsWith('/admin/order-center/orders?')) {
      const page: OrderPage = {
        orders: [],
        count: 2,
        limit: 25,
        offset: 0,
        totals: [],
        unpriced_count: 1,
      }
      return mockJsonResponse(200, page)
    }

    if (url === '/admin/order-center/orders/order_01') {
      const detail = {
        order_id: 'order_01',
        order_no: '#1001',
        order_kind: 'standard',
        source: 'storefront',
        order_status: 'active',
        payment_status: 'settled',
        refund_status: 'none',
        fulfillment_status: 'unfulfilled',
        risk_status: 'clear',
        currency_code: 'usd',
        minor_digits: 2,
        amounts: null,
        custom_stage: null,
        version: VALID_VERSION,
        created_at: '2026-12-14T00:00:00.000Z',
        updated_at: '2026-12-14T00:00:00.000Z',
        allowed_actions: ['verify_address'],
        blocked_actions: { ship: 'ADDRESS_UNVERIFIED' },
        custom: null,
        aliases: [{ source: 'medusa', value: '1001' }],
        review_reasons: ['AMOUNT_UNAVAILABLE'],
      } satisfies StaffOrderDetail
      return mockJsonResponse(200, { order: detail })
    }

    if (url === '/admin/order-center/orders/order_01/actions') {
      const body = JSON.parse(String(init?.body ?? '{}'))
      if (body.action === 'refund') {
        return mockJsonResponse(202, {
          receipt: {
            action_id: 'oca_202',
            order_id: 'order_01',
            action: 'refund',
            status: 'pending',
            resource_id: 'pay_01',
            previous_version: VALID_VERSION,
          },
        })
      }
      if (body.action === 'cancel') {
        return mockJsonResponse(409, {
          code: 'ORDER_VERSION_CONFLICT',
          message: 'Refresh the order',
        })
      }
      return mockJsonResponse(200, {
        receipt: {
          action_id: 'oca_200',
          order_id: 'order_01',
          action: body.action,
          status: 'applied',
          resource_id: 'order_01',
          previous_version: VALID_VERSION,
        },
      })
    }

    if (url === '/admin/order-center/events/replay') {
      return mockJsonResponse(202, {
        replay_id: 'replay_01',
        event_id: 'order-v1:test:order_01:fully_paid:1',
        target: 'webhook',
      })
    }

    return mockJsonResponse(404, { code: 'ORDER_NOT_FOUND', message: 'Not found' })
  }

  // 1. listOrders
  const page = await orderCenterApi.listOrders({ risk_status: 'review', limit: 25 }, fakeFetch)
  assert.equal(page.unpriced_count, 1)
  assert.equal(calls[0].url, '/admin/order-center/orders?risk_status=review&limit=25')

  // 2. getOrderDetail + invalid ID guard
  await assert.rejects(
    () => orderCenterApi.getOrderDetail('order/bad', fakeFetch),
    (err: unknown) => err instanceof OrderCenterApiError && err.code === 'INVALID_ORDER_QUERY'
  )
  const order = await orderCenterApi.getOrderDetail('order_01', fakeFetch)
  assert.equal(order.order_no, '#1001')
  assert.equal(order.amounts, null)

  // 3. executeOrderAction 200 with auto-generated UUID idempotency_key
  const applied = await orderCenterApi.executeOrderAction(
    'order_01',
    { action: 'verify_address', version: VALID_VERSION },
    fakeFetch
  )
  assert.equal(applied.httpStatus, 200)
  assert.equal(applied.receipt.status, 'applied')
  assert.match(applied.idempotencyKey, /^[0-9a-f-]{36}$/i)
  const sentBody = JSON.parse(String(calls[calls.length - 1].init?.body ?? '{}'))
  assert.equal(sentBody.version, VALID_VERSION)
  assert.equal(sentBody.idempotency_key, applied.idempotencyKey)

  // 4. executeOrderAction 202 pending
  const pending = await orderCenterApi.executeOrderAction(
    'order_01',
    {
      action: 'refund',
      version: VALID_VERSION,
      allocation_id: 'pay_01',
      amount_minor: 1000,
      currency_code: 'usd',
      reason: 'Refund pending gateway confirmation',
    },
    fakeFetch
  )
  assert.equal(pending.httpStatus, 202)
  assert.equal(pending.receipt.status, 'pending')

  // 5. executeOrderAction 409 ORDER_VERSION_CONFLICT detection
  await assert.rejects(
    () =>
      orderCenterApi.executeOrderAction(
        'order_01',
        { action: 'cancel', version: VALID_VERSION, reason: 'Stale version' },
        fakeFetch
      ),
    (err: unknown) => {
      assert.equal(isVersionConflictError(err), true)
      assert.match(mapOrderCenterErrorMessage(err), /409/)
      return true
    }
  )

  // 6. replayOrderEvent 202
  const replay = await orderCenterApi.replayOrderEvent(
    {
      environment: 'test',
      event_id: 'order-v1:test:order_01:fully_paid:1',
      target: 'webhook',
      from: '2026-12-14T00:00:00.000Z',
      to: '2026-12-14T12:00:00.000Z',
      reason: 'Confirmed missing delivery on webhook consumer',
    },
    fakeFetch
  )
  assert.equal(replay.replay_id, 'replay_01')
  assert.equal(replay.target, 'webhook')

  // 7. Label fallbacks
  assert.match(getReviewReasonLabel('AMOUNT_UNAVAILABLE'), /amounts=null/)
  assert.match(getReviewReasonLabel('FUTURE_REASON_CODE'), /FUTURE_REASON_CODE/)
  assert.match(getBlockReasonLabel('ADDRESS_UNVERIFIED'), /地址/)
})

test('amounts require a matching currency prefix for quotes, receipts and refunds', () => {
  assert.equal(parseMajorToMinor('USD 2,500.50', 2, 'usd'), 250050)
  assert.equal(parseMajorToMinor('$50', 2, 'USD'), 5000)
  assert.equal(parseMajorToMinor('JPY 500', 0, 'jpy'), 500)
  assert.equal(parseMajorToMinor('JPY 500.10', 0, 'jpy'), null)
  assert.equal(parseMajorToMinor('$50', 2, 'cad'), null)
  assert.equal(parseMajorToMinor('€50', 2, 'eur'), 5000)
  const order = makeCustomOrderContext()
  for (const foreign of ['JPY 500', 'EUR 50', '€50', '¥50', 'GBP 0.01']) {
    assert.equal(parseMajorToMinor(foreign, 2, 'usd'), null)
    for (const draft of [
      { action: 'record_payment', reference: 'bank', amount_major: foreign },
      { action: 'propose_quote', product_major: foreign, shipping_major: '0' },
      { action: 'propose_quote', product_major: '1', shipping_major: foreign },
      { action: 'refund', allocation_id: 'tranche_01', refund_mode: 'gateway', amount_major: foreign },
    ] as const) {
      const result = buildOrderCommandPayload(order, { ...draft, reason: 'audit' })
      assert.equal(result.ok, false)
      assert.match(result.error, /币种 USD/)
    }
  }
})

test('custom quote and shipping limits match business rules without reducing native limits', () => {
  const custom = makeCustomOrderContext()
  const quote = (product_major: string, shipping_major: string) => buildOrderCommandPayload(custom, {
    action: 'propose_quote', product_major, shipping_major, reason: 'adjusted',
  })
  assert.equal(MAX_ORDER_CENTS, 100_000_000)
  assert.equal(quote('1000000.00', '0').ok, true)
  assert.equal(quote('0.01', '999999.99').ok, true)
  for (const [product, shipping] of [['1000000.01', '0'], ['0.01', '1000000.01'], ['1000000', '0.01']]) {
    const result = quote(product, shipping)
    assert.equal(result.ok, false)
    assert.match(result.error, /1,000,000\.00/)
  }
  assert.equal(quote('0', '1').ok, false)
  assert.equal(quote('1', '-1').ok, false)
  assert.equal(parseMajorToMinor('90,071,992,547,409.91', 2, 'usd'), Number.MAX_SAFE_INTEGER)
  const ship = (a: number, b: number) => ({
    action: 'ship' as const, carrier: 'C'.repeat(a), tracking_number: 'T'.repeat(b),
  })
  assert.ok(buildOrderCommandPayload(custom, ship(80, 120)).ok)
  assert.equal(buildOrderCommandPayload(custom, ship(81, 120)).ok, false)
  assert.equal(buildOrderCommandPayload(custom, ship(80, 121)).ok, false)
  assert.ok(buildOrderCommandPayload(makeStandardOrderContext(), {
    ...ship(81, 121), fulfillment_id: 'native',
  }).ok)
})

test('both staff review decisions require evidence and an artifact still pending on this order', () => {
  const order = makeCustomOrderContext()
  order.custom!.artifacts.push(
    { id: 'done', stage: 1, kind: 'cad', review_status: 'approved' },
    { id: 'returned', stage: 2, kind: 'cad', review_status: 'revision_requested' }
  )
  for (const decision of ['approved', 'revision_requested'] as const) {
    const buildReview = (artifact_id: string, evidence?: string) => buildOrderCommandPayload(order, {
      action: 'review_artifact', artifact_id, decision, evidence,
    })
    for (const empty of [undefined, '', '   \t ']) assert.equal(buildReview('art_01', empty).ok, false)
    for (const id of ['done', 'returned', 'other']) assert.equal(buildReview(id, 'proof').ok, false)
    const accepted = buildReview('art_01', ' proof ')
    assert.ok(accepted.ok && accepted.payload.action === 'review_artifact')
    assert.equal(accepted.payload.evidence, 'proof')
  }
})

test('custom refund channel is explicit and local only, missing financial snapshots fail closed', () => {
  const order = makeCustomOrderContext()
  const refund = {
    action: 'refund' as const, allocation_id: 'tranche_01', amount_major: '100', reason: 'difference',
  }
  const gateway = { ...refund, refund_mode: 'gateway' as const }
  const offline = { ...refund, refund_mode: 'offline' as const }
  assert.equal(buildOrderCommandPayload(order, refund).ok, false)
  assert.equal(buildOrderCommandPayload(order, { ...gateway, offline_reference: 'bank' }).ok, false)
  for (const offline_reference of [undefined, '', '  ']) {
    assert.equal(buildOrderCommandPayload(order, { ...offline, offline_reference }).ok, false)
  }
  const online = buildOrderCommandPayload(order, gateway)
  assert.ok(online.ok)
  assert.equal('offline_reference' in online.payload, false)
  assert.equal('refund_mode' in online.payload, false)
  const paid = buildOrderCommandPayload(order, { ...offline, offline_reference: ' BANK-1 ' })
  assert.ok(paid.ok && paid.payload.action === 'refund')
  assert.equal(paid.payload.offline_reference, 'BANK-1')
  assert.equal('refund_mode' in paid.payload, false)
  assert.equal(buildOrderCommandPayload(makeStandardOrderContext(), {
    ...offline, allocation_id: 'pay_01', amount_major: '5', offline_reference: 'BANK-1',
  }).ok, false)
  for (const missing of [{ finance: undefined }, { amounts: null }]) {
    const context = makeCustomOrderContext(missing)
    assert.equal(buildOrderCommandPayload(context, gateway).ok, false)
    assert.equal(buildOrderCommandPayload(context, {
      action: 'record_payment', amount_major: '1', reference: 'bank', reason: 'audit',
    }).ok, false)
  }
})

test('invalid exact searches and offsets never reach fetch', async () => {
  let calls = 0
  const fetchFn = async () => { calls++; return mockJsonResponse(200, {}) }
  for (const q of ['X'.repeat(129), 'X\tY', 'X\n', '\rY', 'X\x00Y', 'X\x7fY']) {
    await assert.rejects(orderCenterApi.listOrders({ q }, fetchFn), /128|控制字符/)
  }
  for (const offset of [2147483648, -1, 0.1]) {
    await assert.rejects(orderCenterApi.listOrders({ offset }, fetchFn), /2147483647/)
  }
  assert.equal(calls, 0)
  const q = 'X'.repeat(128)
  assert.equal(buildOrderCenterListQuery({ q, offset: 2147483647 }), 'q=' + q + '&offset=2147483647')
})

test('single-event replay accepts composite IDs and verifies HTTP status and all receipt fields', async () => {
  const event_id = orderEventId('test', 'order_' + 'o'.repeat(50), 'order.payment_recorded', 'p'.repeat(220))
  assert.equal(event_id.length, 308)
  const request = {
    environment: 'test', event_id, target: 'webhook', reason: 'audit',
    from: '2026-12-14T00:00:00Z', to: '2026-12-14T01:00:00Z',
  } as const
  assert.ok(validateReplayRequest(request).ok)
  for (const invalid of ['', ' one', 'one two', 'one\t', 'one\ntwo', 'one\x7f']) {
    assert.equal(validateReplayRequest({ ...request, event_id: invalid }).ok, false)
  }
  const receipt = { event_id, target: request.target, replay_id: 'replay-01' }
  assert.deepEqual(await orderCenterApi.replayOrderEvent(request, async (_, init) => {
    assert.equal(JSON.parse(String(init?.body)).event_id, event_id)
    return mockJsonResponse(202, receipt)
  }), receipt)
  for (const response of [
    mockJsonResponse(200, {}), mockJsonResponse(200, receipt), mockJsonResponse(202, null),
    mockJsonResponse(202, { ...receipt, replay_id: ' ' }), new Response('invalid', { status: 202 }),
    mockJsonResponse(202, { ...receipt, target: 'amqp' }), mockJsonResponse(202, { ...receipt, event_id: 'other' }),
  ]) {
    await assert.rejects(orderCenterApi.replayOrderEvent(request, async () => response), /响应异常，结果待核对/)
  }
})

test('prepared commands freeze nested body values and reject receipts for a different order or version', async () => {
  const items = [{ id: 'line', quantity: 1 }]
  const command = prepareOrderAction('A', {
    action: 'fulfill', version: VALID_VERSION, package_id: 'pkg', location_id: 'loc', items,
  })
  items[0].quantity = 20
  assert.ok(Object.isFrozen(command))
  const bodies = new Set<string>()
  for (const mismatch of [{ order_id: 'B' }, { previous_version: 'b'.repeat(64) }, { status: 'pending' }]) {
    await assert.rejects(command.execute(async (_, init) => {
      bodies.add(String(init?.body))
      return mockJsonResponse(200, { receipt: {
        order_id: 'A', previous_version: VALID_VERSION, action: 'fulfill', action_id: 'act', status: 'applied', ...mismatch,
      } })
    }), /回执异常/)
  }
  assert.equal(bodies.size, 1)
  assert.equal(JSON.parse([...bodies][0]).items[0].quantity, 1)
  await assert.rejects(orderCenterApi.getOrderDetail('B', async () => mockJsonResponse(200, {
    order: { order_id: 'A' },
  })), /订单详情响应/)
})

function screenOrder(id: string, overrides: Partial<StaffOrderDetail> = {}): StaffOrderDetail {
  return {
    ...makeCustomOrderContext(),
    order_id: id, order_no: 'NO-' + id, version: id.toLowerCase().repeat(64),
    source: 'customization', order_status: 'active', payment_status: 'partial',
    refund_status: 'none', fulfillment_status: 'design', risk_status: 'clear', custom_stage: 2,
    created_at: '2026-12-14T00:00:00Z', updated_at: '2026-12-14T00:00:00Z',
    allowed_actions: ['record_payment', 'refund', 'verify_address', 'review_artifact'],
    blocked_actions: {}, aliases: [], review_reasons: [], ...overrides,
  }
}

const initialPage: OrderPage = {
  orders: [screenOrder('A'), screenOrder('B')], count: 36, offset: 0, limit: 25, totals: [], unpriced_count: 0,
}

function staff(super_admin: unknown = true, custom_order_role = 'finance') {
  return {
    grant: { enabled: true, super_admin, pages: ['orders', 'custom-orders'], custom_order_role },
    pages: [{ id: 'orders', paths: ['/orders'] }],
  }
}

function actionReceipt(id: string, action: string, status: 'pending' | 'applied', previous_version = VALID_VERSION) {
  return { receipt: { order_id: id, action, status, action_id: 'action-' + id, previous_version } }
}

// Run real React, Router, StaffBoundary and Medusa controls. All routes are
// intercepted in the browser context, including the document, with no server.
describe('order center in offline Chromium', () => {
  let browser: Browser
  let bundle: string
  before(async () => {
    const built = await build({
      stdin: {
        resolveDir: resolve(__dirname, '../src/admin/lib'),
        loader: 'tsx',
        contents: `
          import { createRoot } from 'react-dom/client'
          import { BrowserRouter } from 'react-router-dom'
          import { StaffBoundary } from './staff-boundary'
          import Orders from './unified-orders'
          createRoot(document.getElementById('root')).render(
            <BrowserRouter><StaffBoundary><Orders /></StaffBoundary></BrowserRouter>
          )
        `,
      },
      bundle: true, write: false, jsx: 'automatic', minify: true, format: 'esm',
      loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' },
    })
    bundle = built.outputFiles[0].text
    browser = await chromium.launch({ channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome' })
  })

  after(async () => { await browser?.close() })

  const listUrl = '/admin/order-center/orders'
  const accessUrl = '/admin/staff-access/me'
  const replayUrl = '/admin/order-center/events/replay'
  const detailUrl = (id: string) => listUrl + '/' + id
  const actionUrl = (id: string) => detailUrl(id) + '/actions'

  async function mount(page: Page, selected = '') {
    page.setDefaultTimeout(15000)
    const arrivals = new EventEmitter()
    const routes: Route[] = []
    const requests: string[] = []
    const errors: Error[] = []
    page.on('pageerror', e => errors.push(e))
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.pathname === '/app/orders') {
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
      }
      if (!url.pathname.startsWith('/admin/')) return route.abort()
      requests.push(url.pathname)
      routes.push(route)
      arrivals.emit('request')
    })
    const take = async (path: string) => {
      const signal = AbortSignal.timeout(15000)
      let index: number
      while ((index = routes.findIndex(r => new URL(r.request().url()).pathname === path)) === -1) {
        await once(arrivals, 'request', { signal }).catch(() => {
          throw errors[0] ?? new Error('Missing ' + path + ', received ' + requests.join(', '))
        })
      }
      return routes.splice(index, 1)[0]
    }
    const reply = async (path: string, json: unknown, status = 200) => {
      const route = await take(path)
      await route.fulfill({ status, json })
      return route.request()
    }
    const detail = async (order: StaffOrderDetail) => {
      await reply(detailUrl(order.order_id), { order })
      await page.getByRole('dialog').getByText(order.order_no, { exact: true }).first().waitFor()
    }
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const access = async (data: ReturnType<typeof staff>) => {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await reply(accessUrl, data)
    }
    await page.goto('https://admin.invalid/app/orders' + (selected ? '?order_id=' + selected : ''))
    await page.addScriptTag({ content: bundle, type: 'module' })
    await reply(accessUrl, staff())
    await reply(listUrl, initialPage)
    await page.getByText('NO-A', { exact: true }).first().waitFor()
    return { take, reply, detail, button, access, requests, errors, dialog: page.getByRole('dialog') }
  }

  test('one history entry per button or row, back navigation removes the draft and ignores late POST / GET', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const { detail, button, take, dialog, requests, errors } = await mount(page)
    const historyLength = () => page.evaluate(() => history.length)
    const start = await historyLength()
    await button('详情 / 动作').nth(1).click()
    await detail(screenOrder('B'))
    assert.equal(await historyLength(), start + 1)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    const beforeRow = await historyLength()
    await page.getByText('NO-A', { exact: true }).click()
    await detail(screenOrder('A'))
    assert.equal(await historyLength(), beforeRow + 1)
    await button('登记人工收款').click()
    await page.fill('#oc-pay-amount', '7.23')
    await page.fill('#oc-pay-ref', 'BANK-A')
    await page.fill('#oc-pay-reason', 'For A')
    await page.evaluate(() => history.go(-2))
    const b = await take(detailUrl('B'))
    assert.equal(await page.locator('#oc-pay-ref').count(), 0)
    assert.doesNotMatch(await dialog.innerText(), /NO-A|BANK-A/)
    await b.fulfill({ json: { order: screenOrder('B') } })
    await button('登记人工收款').click()
    assert.equal(await page.inputValue('#oc-pay-ref'), '')
    assert.equal(await page.inputValue('#oc-pay-reason'), '')
    await page.fill('#oc-pay-ref', 'BANK-B')
    await page.fill('#oc-pay-reason', 'For B')
    await button('确认执行：登记人工收款').click()
    const post = await take(actionUrl('B'))
    assert.equal(post.request().postDataJSON().reference, 'BANK-B')
    await page.evaluate(() => history.go(2))
    await detail(screenOrder('A'))
    await post.fulfill({ json: actionReceipt('B', 'record_payment', 'applied', 'b'.repeat(64)) })
    await button('刷新快照').click()
    const late = await take(detailUrl('A'))
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await button('详情 / 动作').first().click()
    await detail(screenOrder('A', { order_no: 'NEW-A' }))
    await late.fulfill({ json: { order: screenOrder('A', { order_no: 'OLD-A' }) } })
    await button('登记人工收款').click()
    assert.match(await dialog.innerText(), /NEW-A/)
    assert.doesNotMatch(await dialog.innerText(), /OLD-A|NO-B|action-B|核对原操作/)
    assert.equal(requests.filter(url => url === detailUrl('B')).length, 2)
    assert.equal(requests.filter(url => url === actionUrl('A')).length, 0)
    assert.deepEqual(errors, [])
  })

  test('two requestSubmit calls send one UUID, pending refund recovers with identical bytes after refresh, 409 and disconnect', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const { detail, button, take, reply, dialog, requests, errors } = await mount(page, 'A')
    await detail(screenOrder('A'))
    await button('执行退款').click()
    await page.fill('#oc-refund-reason', 'Approved difference')
    const submit = button('确认执行：执行退款')
    assert.ok(await submit.isDisabled())
    await page.check('input[value="offline"]')
    assert.ok(await page.locator('#oc-refund-offline').evaluate((el: HTMLInputElement) => el.required))
    await page.fill('#oc-refund-offline', 'OFFLINE')
    await page.check('input[value="gateway"]')
    assert.equal(await page.locator('#oc-refund-offline').count(), 0)
    await submit.evaluate((el: HTMLButtonElement) => {
      el.form!.requestSubmit()
      el.form!.requestSubmit()
    })
    const original = await take(actionUrl('A'))
    const raw = original.request().postData()
    const body = original.request().postDataJSON()
    assert.match(body.idempotency_key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.equal(body.version, VALID_VERSION)
    assert.equal('offline_reference' in body, false)
    assert.equal('refund_mode' in body, false)
    assert.doesNotThrow(() => parseOrderCommand(body))
    await original.fulfill({ status: 202, json: actionReceipt('A', 'refund', 'pending') })
    await reply(listUrl, initialPage)
    const frozen = screenOrder('A', { version: 'c'.repeat(64), allowed_actions: [] })
    await detail(frozen)
    assert.equal(requests.filter(p => p === actionUrl('A')).length, 1)
    assert.equal(await button('执行退款').count(), 0)
    const retry = button('核对原操作（同幂等键重查）')
    await retry.waitFor()
    await button('刷新快照').click()
    await detail(frozen)
    await retry.click()
    const again = await reply(actionUrl('A'), { code: 'ORDER_ACTION_PENDING' }, 409)
    assert.equal(again.postData(), raw)
    await dialog.getByText(/操作结果待核对/).waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await button('刷新列表').click()
    await reply(listUrl, initialPage)
    await button('详情 / 动作').first().click()
    await detail(frozen)
    await retry.click()
    const offline = await take(actionUrl('A'))
    assert.equal(offline.request().postData(), raw)
    await offline.abort('failed')
    await dialog.getByText(/操作结果待核对/).waitFor()
    await retry.click()
    const applied = await reply(actionUrl('A'), actionReceipt('A', 'refund', 'applied'))
    assert.equal(applied.postData(), raw)
    await reply(listUrl, initialPage)
    await reply(detailUrl('A'), { code: 'ORDER_SOURCE_UNAVAILABLE' }, 503)
    await dialog.getByText(/动作已提交成功，但最新快照刷新失败，请手动刷新/).waitFor()
    assert.doesNotMatch(await dialog.innerText(), /自动刷新最新快照|核对原操作|tranche_01/)
    assert.equal(await dialog.locator('form').count(), 0)
    await button('刷新快照').click()
    await detail(screenOrder('A', { version: 'd'.repeat(64) }))
    assert.ok(await button('执行退款').isEnabled())
    assert.equal(requests.filter(p => p === actionUrl('A')).length, 4)
    assert.deepEqual(errors, [])
  })

  test('a lost first reply or 202 with failed refresh keeps recovery independent of the action bar until manual clear', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const { detail, button, take, reply, dialog } = await mount(page, 'A')
    await detail(screenOrder('A'))
    await button('核验地址').click()
    await button('确认执行：核验地址').click()
    const lost = await take(actionUrl('A'))
    await lost.abort('failed')
    const retry = button('核对原操作（同幂等键重查）')
    await retry.waitFor()
    assert.ok(await button('核验地址').isDisabled())
    await retry.click()
    const again = await reply(actionUrl('A'), actionReceipt('A', 'verify_address', 'pending'), 202)
    assert.equal(again.postData(), lost.request().postData())
    await reply(listUrl, initialPage)
    await reply(detailUrl('A'), {}, 503)
    await dialog.getByText(/最新快照刷新失败/).waitFor()
    assert.ok(await retry.isEnabled())
    await button('清除待核对记录').click()
    await detail(screenOrder('A'))
    assert.equal(await retry.count(), 0)
    assert.ok(await button('核验地址').isEnabled())
  })

  test('version conflict locks normal submission through refresh, then uses the new snapshot and a fresh key', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const { detail, button, reply, take, requests, dialog } = await mount(page, 'A')
    await detail(screenOrder('A'))
    await button('核验地址').click()
    const submit = button('确认执行：核验地址')
    await submit.click()
    const original = await reply(actionUrl('A'), { code: 'ORDER_VERSION_CONFLICT' }, 409)
    await dialog.getByText(/409 版本冲突/).waitFor()
    assert.ok(await submit.isDisabled())
    await submit.evaluate((el: HTMLButtonElement) => el.form!.requestSubmit())
    await button('立即刷新最新快照').click()
    const refresh = await take(detailUrl('A'))
    assert.equal(await submit.count(), 0)
    assert.equal(requests.filter(p => p === actionUrl('A')).length, 1)
    await refresh.fulfill({ json: { order: screenOrder('A') } })
    await dialog.getByText(/版本仍然过期/).waitFor()
    await button('刷新快照').click()
    const next = 'd'.repeat(64)
    await detail(screenOrder('A', { version: next }))
    await button('核验地址').click()
    await submit.click()
    const current = await reply(actionUrl('A'), { code: 'ORDER_ACCESS_DENIED' }, 403)
    assert.equal(current.postDataJSON().version, next)
    assert.notEqual(current.postDataJSON().idempotency_key, original.postDataJSON().idempotency_key)
    await dialog.getByText(/缺少此订单域/).waitFor()
    assert.doesNotMatch(await dialog.innerText(), /tranche_01|NO-A|核对原操作/)
    assert.equal(await dialog.locator('form').count(), 0)
    await reply(listUrl, initialPage)
  })

  test('focus grant refresh replaces the entire list and drawer, and only boolean true enables replay', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const { detail, button, access, reply, dialog, errors } = await mount(page, 'A')
    await detail(screenOrder('A'))
    await button('执行退款').click()
    await page.fill('#oc-refund-reason', 'draft')
    assert.match(await dialog.innerText(), /tranche_01/)
    await access(staff(false))
    await reply(listUrl, initialPage)
    assert.doesNotMatch(await dialog.innerText(), /tranche_01|NO-A/)
    assert.equal(await dialog.locator('form').count(), 0)
    await detail(screenOrder('A'))
    await button('执行退款').click()
    await access(staff(false, 'staff'))
    await reply(listUrl, initialPage)
    assert.doesNotMatch(await dialog.innerText(), /tranche_01/)
    assert.equal(await dialog.locator('form').count(), 0)
    await detail(screenOrder('A', { finance: undefined, allowed_actions: [] }))
    assert.doesNotMatch(await dialog.innerText(), /tranche_01|执行退款/)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    for (const value of ['false', '0', 1, 0, null, true]) {
      await access(staff(value))
      await reply(listUrl, initialPage)
      await page.getByText('NO-A', { exact: true }).waitFor()
      assert.equal(await button('超管：单事件受控重放').count(), value === true ? 1 : 0)
    }
    await button('超管：单事件受控重放').click()
    const longId = orderEventId('test', 'order_' + 'o'.repeat(50), 'order.payment_recorded', 'p'.repeat(220))
    await page.fill('#oc-replay-event-id', longId)
    await page.fill('#oc-replay-reason', 'audit')
    await button('提交单事件审计重放').click()
    const replay = await reply(replayUrl, {}, 200)
    assert.equal(replay.postDataJSON().event_id, longId)
    await page.getByText(/响应异常，结果待核对/).waitFor()
    assert.doesNotMatch(await page.locator('body').innerText(), /已受理（HTTP 202）/)
    await access(staff('false'))
    await reply(listUrl, initialPage)
    assert.equal(await page.locator('#oc-replay-event-id').count(), 0)
    assert.deepEqual(errors, [])
  })

  test('401, 403 and 404 clear prior financial allocations, payment IDs and writable controls', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const { button, detail, reply, dialog } = await mount(page, 'A')
    const order = screenOrder('A', { ...makeStandardOrderContext(), allowed_actions: ['refund'] })
    for (const [status, message] of [[401, /登录会话/], [403, /缺少此订单域/], [404, /未找到该订单/]] as const) {
      await detail(order)
      await button('执行退款').click()
      assert.match(await dialog.innerText(), /pay_01/)
      assert.equal(await page.locator('#oc-refund-offline, input[name="refund-mode"]').count(), 0)
      await button('刷新快照').click()
      await reply(detailUrl('A'), {}, status)
      await dialog.getByText(message).waitFor()
      await reply(listUrl, initialPage)
      assert.doesNotMatch(await dialog.innerText(), /pay_01|NO-A|执行退款|核对原操作/)
      assert.equal(await dialog.locator('form').count(), 0)
      if (status !== 404) await button('重试加载').click()
    }
  })

  test('only pending artifacts can be selected and staff evidence is mandatory', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const { button, detail, dialog } = await mount(page, 'A')
    const order = screenOrder('A')
    order.custom!.artifacts.unshift({ id: 'old', kind: 'cad', stage: 1, review_status: 'approved' })
    await detail(order)
    await button('代审交付物').click()
    const submit = button('确认执行：代审交付物')
    assert.ok(await submit.isDisabled())
    await page.locator('#oc-artifact-id').click()
    const options = await page.getByRole('option').allTextContents()
    assert.equal(options.length, 1)
    assert.match(options[0], /art_01/)
    await page.keyboard.press('Escape')
    await page.fill('#oc-artifact-evidence', '   ')
    assert.ok(await submit.isDisabled())
    await page.fill('#oc-artifact-evidence', 'approved by email')
    assert.ok(await submit.isEnabled())
    await button('刷新快照').click()
    order.custom!.artifacts.pop()
    await detail(order)
    await button('代审交付物').click()
    await dialog.getByText(/没有待审交付物/).waitFor()
    await page.fill('#oc-artifact-evidence', 'proof')
    assert.ok(await submit.isDisabled())
  })

  test('paging and search never relabel stale rows or totals and reject invalid q before dispatch', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const { take, button, requests, reply } = await mount(page)
    const text = () => page.locator('body').innerText()
    const q = page.getByLabel('多编号别名检索')
    await button('下一页').click()
    const late = await take(listUrl)
    assert.match(late.request().url(), /offset=25/)
    assert.doesNotMatch(await text(), /NO-A|当前筛选权威汇总|显示第|详情 \/ 动作/)
    await q.fill('TARGET')
    await button('精确查询').click()
    const search = await take(listUrl)
    assert.match(search.request().url(), /q=TARGET.*offset=0/)
    assert.doesNotMatch(await text(), /命中|NO-A|当前筛选权威汇总|显示第/)
    await search.fulfill({ status: 503, json: { code: 'ORDER_SOURCE_UNAVAILABLE' } })
    await page.getByText(/503/).waitFor()
    await late.fulfill({ json: { ...initialPage, offset: 25 } })
    assert.doesNotMatch(await text(), /命中|NO-A|当前筛选权威汇总|显示第|详情 \/ 动作/)
    await button('精确查询').click()
    await reply(listUrl, { ...initialPage, count: 26, offset: 25, orders: [screenOrder('B')] })
    await page.getByText(/本页显示/).waitFor()
    assert.match(await text(), /显示第 26 - 26 条，共 26 条/)
    assert.doesNotMatch(await text(), /系统已全部列出/)
    const issued = requests.length
    for (const [value, error] of [['X'.repeat(129), /不能超过 128/], ['A\tB', /控制字符/]] as const) {
      await q.fill(value)
      await button('精确查询').click()
      await page.getByText(error).waitFor()
      assert.doesNotMatch(await text(), /命中|NO-B|当前筛选权威汇总|显示第/)
    }
    assert.equal(requests.length, issued)
  })
})
