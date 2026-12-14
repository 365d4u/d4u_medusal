import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseOrderCommand } from '../src/shared/contracts'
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
  assert.equal(parseMajorToMinor('19.99', 2), 1999)
  assert.equal(parseMajorToMinor('0.14', 2), 14)
  assert.equal(parseMajorToMinor('1.15', 2), 115)
  assert.equal(parseMajorToMinor('1,234.56', 2), 123456)
  assert.equal(parseMajorToMinor('USD 2,500.5', 2), 250050)
  assert.equal(parseMajorToMinor('0.00', 2), null)
  assert.equal(parseMajorToMinor('0.00', 2, { allowZero: true }), 0)
  assert.equal(parseMajorToMinor('1500', 0), 1500)
  assert.equal(parseMajorToMinor('1500.5', 0), null)
  assert.equal(parseMajorToMinor('12.345', 3), 12345)
  assert.equal(parseMajorToMinor('12.345', 2), null)
  assert.equal(parseMajorToMinor('-10.00', 2), null)
  assert.equal(parseMajorToMinor('1,25', 2), null)
  assert.equal(parseMajorToMinor('abc', 2), null)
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
    reason: 'Exceeds tranche 02 remaining',
  })
  assert.equal(overCapRefund.ok, false)

  const customRefund = verifyWithContract(
    buildOrderCommandPayload(customCtx, {
      action: 'refund',
      allocation_id: 'tranche_01',
      amount_major: '200.00',
      reason: 'Confirmed quote reduction difference',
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
