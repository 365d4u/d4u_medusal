import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import {
  buildStableRefundAttemptSignature,
  canPerformNativeStandardWrite,
  classifyFulfillmentState,
  computeUnfulfilledItems,
  deriveShipmentItemsForFulfillment,
  evaluateNativeOrderCancelEligibility,
  extractRefundablePayments,
  formatMinorToInput,
  formatPhase4OrderError,
  getCurrencyMinorDigits,
  getDisplaySafeTrackingUrl,
  isSafeHttpUrlInput,
  majorToMinorSafe,
  minorToMajorNumber,
  NATIVE_ORDER_DETAIL_FIELDS,
  parseMajorInputToMinor,
  translateNativeProviderId,
  validateNativeRefundInput,
  validateShipmentInput,
  type NativeMedusaOrderDetail,
} from '../../src/lib/phase4-orders-api.ts'
import { AdminApiError } from '../../src/lib/api-client.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = path.resolve(THIS_DIR, '../../src')

test('Phase 4 proxy-guard allows payments & fulfillments prefixes while still blocking traversal & unknown prefixes', () => {
  for (const segs of [
    ['orders', 'ord_01', 'fulfillments'],
    ['orders', 'ord_01', 'fulfillments', 'ful_01', 'shipments'],
    ['orders', 'ord_01', 'cancel'],
    ['payments', 'pay_01', 'refund'],
    ['fulfillments', 'ful_01'],
  ]) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, true, `Expected ${JSON.stringify(segs)} to pass proxy-guard`)
  }

  for (const segs of [
    ['payments', '..', 'users'],
    ['payments', '%2e%2e', 'refund'],
    ['fulfillments', 'http://evil.example'],
    ['unlisted-native-route', 'foo'],
  ]) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(segs)} to be blocked`)
  }
})

test('Phase 4 NATIVE_ORDER_DETAIL_FIELDS explicitly projects all required Medusa 2.23.2 fields', () => {
  const fields = NATIVE_ORDER_DETAIL_FIELDS.split(',')
  for (const required of [
    'items.*',
    'fulfillments.*',
    'fulfillments.labels.*',
    'payment_collections.*',
    'payment_collections.payments.*',
    'payment_collections.payments.refunds.*',
    'currency_code',
    'status',
    'fulfillment_status',
    'payment_status',
    'summary.*',
  ]) {
    assert.ok(fields.includes(required), `Missing required projection field "${required}"`)
  }
})

test('Phase 4 Medusa 2.23.2 major <-> minor currency conversions avoid float drift across USD and zero-decimal JPY', () => {
  assert.equal(getCurrencyMinorDigits('usd'), 2)
  assert.equal(getCurrencyMinorDigits('jpy'), 0)
  assert.equal(getCurrencyMinorDigits('kwd'), 3)
  assert.equal(getCurrencyMinorDigits('usd', 0), 0)

  // Float-drift edge cases: 19.99, 100.55, 0.1 + 0.2
  assert.equal(majorToMinorSafe(19.99, 2), 1999)
  assert.equal(majorToMinorSafe('100.55', 2), 10055)
  assert.equal(majorToMinorSafe({ value: '189.50', precision: 20 }, 2), 18950)
  assert.equal(minorToMajorNumber(1999, 2), 19.99)
  assert.equal(minorToMajorNumber(1250, 2), 12.5)
  assert.equal(minorToMajorNumber(5000, 0), 5000)

  assert.equal(formatMinorToInput(1250, 2), '12.50')
  assert.equal(formatMinorToInput(5000, 0), '5000')

  assert.equal(parseMajorInputToMinor('12.5', 2), 1250)
  assert.equal(parseMajorInputToMinor('$1,234.56', 2), 123456)
  assert.equal(parseMajorInputToMinor('0', 2), null)
  assert.equal(parseMajorInputToMinor('-10', 2), null)
  assert.equal(parseMajorInputToMinor('12.345', 2), null)
  assert.equal(parseMajorInputToMinor('5000', 0), 5000)
  assert.equal(parseMajorInputToMinor('5000.5', 0), null)
})

test('Phase 4 fulfillment classification handles unfulfilled, packed-unshipped, shipped, partial, and cancelled orders', () => {
  const unfulfilledOrder: NativeMedusaOrderDetail = {
    id: 'ord_unfulfilled',
    status: 'pending',
    fulfillment_status: 'not_fulfilled',
    items: [
      { id: 'orli_1', title: 'Ring', quantity: 2, unit_price: 120, detail: { fulfilled_quantity: 0 } },
    ],
    fulfillments: [],
  }
  const c1 = classifyFulfillmentState(unfulfilledOrder)
  assert.equal(c1.mode, 'create_and_ship')
  assert.deepEqual(computeUnfulfilledItems(unfulfilledOrder).map(i => ({ id: i.id, qty: i.quantity })), [
    { id: 'orli_1', qty: 2 },
  ])

  // Already created fulfillment awaiting shipment (ship_existing)
  const packedOrder: NativeMedusaOrderDetail = {
    id: 'ord_packed',
    status: 'pending',
    fulfillment_status: 'fulfilled',
    items: [{ id: 'orli_1', title: 'Ring', quantity: 2, unit_price: 120, detail: { fulfilled_quantity: 2 } }],
    fulfillments: [
      {
        id: 'ful_01',
        packed_at: '2026-12-16T08:00:00.000Z',
        shipped_at: null,
        canceled_at: null,
        items: [{ id: 'fi_1', line_item_id: 'orli_1', quantity: 2 }],
        labels: [],
      },
    ],
  }
  const c2 = classifyFulfillmentState(packedOrder)
  assert.equal(c2.mode, 'ship_existing')
  assert.equal(c2.unshippedFulfillments.length, 1)
  assert.deepEqual(deriveShipmentItemsForFulfillment(packedOrder, c2.unshippedFulfillments[0]), [
    { id: 'orli_1', quantity: 2 },
  ])

  // Already shipped order with labels + safe tracking URL
  const shippedOrder: NativeMedusaOrderDetail = {
    id: 'ord_shipped',
    status: 'pending',
    fulfillment_status: 'shipped',
    items: [{ id: 'orli_1', title: 'Ring', quantity: 1, unit_price: 120, detail: { fulfilled_quantity: 1 } }],
    fulfillments: [
      {
        id: 'ful_02',
        shipped_at: '2026-12-16T10:00:00.000Z',
        canceled_at: null,
        metadata: { carrier: 'DHL' },
        labels: [
          {
            tracking_number: 'DHL99887766',
            tracking_url: 'https://www.dhl.com/track/DHL99887766',
            label_url: '',
          },
        ],
      },
    ],
  }
  const c3 = classifyFulfillmentState(shippedOrder)
  assert.equal(c3.mode, 'all_shipped')
  assert.equal(c3.trackingRecords.length, 1)
  assert.equal(c3.trackingRecords[0].trackingNumber, 'DHL99887766')
  assert.equal(c3.trackingRecords[0].carrier, 'DHL')
  assert.equal(c3.trackingRecords[0].trackingUrl, 'https://www.dhl.com/track/DHL99887766')

  // Canceled order
  const canceledOrder: NativeMedusaOrderDetail = {
    id: 'ord_canceled',
    status: 'canceled',
    canceled_at: '2026-12-16T11:00:00.000Z',
    items: [{ id: 'orli_1', title: 'Ring', quantity: 1, unit_price: 120 }],
    fulfillments: [],
  }
  assert.equal(classifyFulfillmentState(canceledOrder).mode, 'canceled')
})

test('Phase 4 cancel eligibility disables shipped, active-fulfillment, completed, and already-canceled orders with bilingual reasons', () => {
  const openOrder: NativeMedusaOrderDetail = {
    id: 'ord_open',
    status: 'pending',
    fulfillment_status: 'not_fulfilled',
    fulfillments: [],
  }
  assert.equal(evaluateNativeOrderCancelEligibility(openOrder, null, 'zh-CN').allowed, true)

  const shippedOrder: NativeMedusaOrderDetail = {
    id: 'ord_shipped',
    status: 'pending',
    fulfillment_status: 'shipped',
    fulfillments: [{ id: 'ful_1', shipped_at: '2026-12-16T10:00:00.000Z', canceled_at: null }],
  }
  const shippedZh = evaluateNativeOrderCancelEligibility(shippedOrder, null, 'zh-CN')
  const shippedEn = evaluateNativeOrderCancelEligibility(shippedOrder, null, 'en')
  assert.equal(shippedZh.allowed, false)
  assert.equal(shippedZh.reasonCode, 'already_shipped')
  assert.match(shippedZh.reason || '', /已发货/)
  assert.match(shippedEn.reason || '', /Shipped/)

  const packedOrder: NativeMedusaOrderDetail = {
    id: 'ord_packed',
    status: 'pending',
    fulfillment_status: 'fulfilled',
    fulfillments: [{ id: 'ful_2', shipped_at: null, canceled_at: null }],
  }
  const packedZh = evaluateNativeOrderCancelEligibility(packedOrder, null, 'zh-CN')
  assert.equal(packedZh.allowed, false)
  assert.equal(packedZh.reasonCode, 'has_active_fulfillment')

  const canceledOrder: NativeMedusaOrderDetail = {
    id: 'ord_canceled',
    status: 'canceled',
    canceled_at: '2026-12-16T11:00:00.000Z',
  }
  const canceledZh = evaluateNativeOrderCancelEligibility(canceledOrder, null, 'zh-CN')
  const canceledEn = evaluateNativeOrderCancelEligibility(canceledOrder, null, 'en')
  assert.equal(canceledZh.allowed, false)
  assert.equal(canceledZh.reasonCode, 'already_canceled')
  assert.match(canceledZh.reason || '', /已取消/)
  assert.match(canceledEn.reason || '', /already cancelled/)
})

test('Phase 4 payment extraction & refund validation enforce Medusa 2.23.2 MAJOR units, refundable cap, and provider localization', () => {
  const order: NativeMedusaOrderDetail = {
    id: 'ord_pay',
    currency_code: 'usd',
    payment_collections: [
      {
        id: 'pay_col_1',
        currency_code: 'usd',
        payments: [
          {
            id: 'pay_paypal_1',
            provider_id: 'pp_paypal_paypal',
            currency_code: 'usd',
            amount: 189.5,
            captured_at: '2026-12-15T12:00:00.000Z',
            captures: [{ id: 'cap_1', amount: 189.5 }],
            refunds: [{ id: 'ref_1', amount: 39.5, note: 'partial adjustment' }],
          },
          {
            id: 'pay_uncaptured',
            provider_id: 'pp_stripe_stripe',
            currency_code: 'usd',
            amount: 50,
            captured_at: null,
            captures: [],
            refunds: [],
          },
          {
            id: 'pay_canceled',
            provider_id: 'pp_stripe_stripe',
            currency_code: 'usd',
            amount: 20,
            canceled_at: '2026-12-15T12:05:00.000Z',
          },
        ],
      },
    ],
  }

  const extracted = extractRefundablePayments(order, 2, 'zh-CN')
  assert.equal(extracted.length, 2, 'Canceled payment must be excluded')
  assert.equal(extracted[0].id, 'pay_paypal_1')
  assert.equal(extracted[0].providerLabel, 'PayPal')
  assert.equal(extracted[0].capturedMinor, 18950)
  assert.equal(extracted[0].refundedMinor, 3950)
  assert.equal(extracted[0].refundableMinor, 15000)

  // Uncaptured payment has 0 refundable balance
  assert.equal(extracted[1].id, 'pay_uncaptured')
  assert.equal(extracted[1].refundableMinor, 0)

  // Over-limit refund rejected with exact cap message
  const overLimit = validateNativeRefundInput({
    payment: extracted[0],
    rawAmount: '150.01',
    locale: 'zh-CN',
  })
  assert.equal(overLimit.ok, false)
  if (!overLimit.ok) {
    assert.match(overLimit.error, /\$150\.00/)
  }

  // Zero / negative rejected
  assert.equal(validateNativeRefundInput({ payment: extracted[0], rawAmount: '0' }).ok, false)
  assert.equal(validateNativeRefundInput({ payment: extracted[0], rawAmount: '-5' }).ok, false)

  // Valid partial refund outputs exact MAJOR unit number for Medusa 2.23.2 POST /admin/payments/:id/refund
  const valid = validateNativeRefundInput({
    payment: extracted[0],
    rawAmount: '49.95',
    note: 'Size exchange credit',
    locale: 'en',
  })
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.equal(valid.amountMinor, 4995)
    assert.equal(valid.amountMajor, 49.95)
    assert.equal(valid.note, 'Size exchange credit')
  }

  // Provider translation avoids raw snake_case leaks
  assert.equal(translateNativeProviderId('pp_system_default', 'zh-CN'), '系统默认通道')
  assert.equal(translateNativeProviderId('pp_system_default', 'en'), 'System Default')
  assert.equal(translateNativeProviderId('pp_oceanpayment_oceanpayment', 'zh-CN'), 'Oceanpayment')

  // Stable attempt signature preserves idempotency_key on retry and changes on parameter edits
  assert.equal(
    buildStableRefundAttemptSignature('pay_1', 4995, 'note'),
    buildStableRefundAttemptSignature('pay_1', 4995, ' note ')
  )
  assert.notEqual(
    buildStableRefundAttemptSignature('pay_1', 4995, 'note'),
    buildStableRefundAttemptSignature('pay_1', 5000, 'note')
  )
})

test('Phase 4 permission & URL guards strictly restrict native writes to super_admin + standard orders and block XSS URLs', () => {
  // Custom & invoice orders MUST NEVER allow native standard writes, even for super_admin
  assert.equal(canPerformNativeStandardWrite('standard', true), true)
  assert.equal(canPerformNativeStandardWrite('standard', false), false)
  assert.equal(canPerformNativeStandardWrite('custom', true), false)
  assert.equal(canPerformNativeStandardWrite('invoice', true), false)

  // Safe HTTP URL checks match Medusa safeHttpUrl
  assert.equal(isSafeHttpUrlInput(''), true)
  assert.equal(isSafeHttpUrlInput('https://www.dhl.com/track?id=123'), true)
  assert.equal(isSafeHttpUrlInput('http://track.example.com/1'), true)
  assert.equal(isSafeHttpUrlInput('javascript:alert(1)'), false)
  assert.equal(isSafeHttpUrlInput('data:text/html,hi'), false)
  assert.equal(getDisplaySafeTrackingUrl('#'), null)
  assert.equal(getDisplaySafeTrackingUrl('javascript:alert(1)'), null)
  assert.equal(getDisplaySafeTrackingUrl('https://ups.com/track/1Z'), 'https://ups.com/track/1Z')

  assert.equal(
    validateShipmentInput({ carrier: 'DHL', trackingNumber: '', locale: 'zh-CN' }).ok,
    false
  )
  assert.equal(
    validateShipmentInput({
      carrier: 'DHL',
      trackingNumber: 'TRK123',
      trackingUrl: 'javascript:alert(1)',
      locale: 'en',
    }).ok,
    false
  )
  assert.equal(
    validateShipmentInput({
      carrier: 'DHL',
      trackingNumber: 'TRK123',
      trackingUrl: 'https://dhl.com/track/TRK123',
      locale: 'en',
    }).ok,
    true
  )

  // Error formatting in zh-CN & en
  assert.match(formatPhase4OrderError(new AdminApiError(503, 'Down', 'UPSTREAM_UNAVAILABLE'), 'zh-CN'), /503/)
  assert.match(formatPhase4OrderError(new AdminApiError(503, 'Down', 'UPSTREAM_UNAVAILABLE'), 'en'), /503/)
  assert.match(formatPhase4OrderError(new AdminApiError(403, 'Denied', 'FORBIDDEN'), 'zh-CN'), /超级管理员/)
})

test('Phase 4 source integrity: zero Medusa Admin link in order-detail-sheet and zero backdrop-blur in Phase 4 files', () => {
  const sheetSrc = readFileSync(path.join(ADMIN_SRC, 'components/orders/order-detail-sheet.tsx'), 'utf8')
  const actionsSrc = readFileSync(path.join(ADMIN_SRC, 'components/orders/native-order-actions.tsx'), 'utf8')
  const apiSrc = readFileSync(path.join(ADMIN_SRC, 'lib/phase4-orders-api.ts'), 'utf8')

  assert.equal(/在 Medusa 底层查看|Open in Medusa Admin|nativeAdminOrderHref/.test(sheetSrc), false)
  for (const [name, content] of [
    ['order-detail-sheet.tsx', sheetSrc],
    ['native-order-actions.tsx', actionsSrc],
    ['phase4-orders-api.ts', apiSrc],
  ] as const) {
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(content),
      false,
      `Forbidden backdrop-blur/backdrop-filter found in ${name}`
    )
  }
})
