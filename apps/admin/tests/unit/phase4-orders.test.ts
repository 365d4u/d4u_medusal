import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import {
  acknowledgeNativeOrderReloadFailure,
  acknowledgeNativeOrderReloadSuccess,
  buildStableRefundAttemptSignature,
  canPerformNativeStandardWrite,
  classifyFulfillmentState,
  clearPendingFulfillmentIntent,
  clearPendingNativeRefundIntent,
  completeNativeOrderWrite,
  computeUnfulfilledItems,
  CREATE_NEW_SHIP_TARGET_ID,
  deriveShipmentItemsForFulfillment,
  doesPaymentBelongToOrder,
  evaluateNativeActionGates,
  evaluateNativeOrderCancelEligibility,
  extractRefundablePayments,
  findPendingNativeRefundIntent,
  formatMinorToInput,
  formatPhase4OrderError,
  getCurrencyMinorDigits,
  getDisplaySafeTrackingUrl,
  getNativeOrderCoordinationState,
  getNativeOrderInFlightAction,
  getOrCreatePendingFulfillmentIntent,
  getOrCreatePendingNativeRefundIntent,
  isNativeOrderWriteInFlight,
  isOceanpaymentProvider,
  isSafeHttpUrlInput,
  isTerminalRefundRejectionStatus,
  isUncertainFulfillmentMutationError,
  listPendingNativeRefundIntentsForOrder,
  majorToMinorSafe,
  markPendingNativeRefundIntentStatus,
  MAX_NATIVE_REFUND_NOTE_LENGTH,
  minorToMajorNumber,
  NATIVE_ORDER_DETAIL_FIELDS,
  NativeOrderPartialFulfillError,
  NativeRefundStorageError,
  parseMajorInputToMinor,
  POST_MUTATION_VERIFY_TARGET_ID,
  reconcilePendingFulfillmentIntentsForOrder,
  releaseNativeOrderWriteLock,
  resetAllNativeOrderWriteLocksForTest,
  resetPendingFulfillmentIntentsForTest,
  resolveCreatedFulfillmentStrict,
  resolveDefaultFulfillmentLocationId,
  resolveShipmentDraftTargetTransition,
  subscribeNativeOrderWriteLocks,
  translateNativeProviderId,
  tryAcquireNativeOrderWriteLock,
  validateFulfillItemsSelection,
  validateNativeRefundInput,
  validateShipmentInput,
  type MinimalStorage,
  type NativeMedusaOrderDetail,
  type OrderCenterDetailWithFinance,
} from '../../src/lib/phase4-orders-api.ts'
import { AdminApiError } from '../../src/lib/api-client.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = path.resolve(THIS_DIR, '../../src')

function makeMemoryStorage(): MinimalStorage {
  const store = new Map<string, string>()
  return {
    getItem(key: string) {
      return store.get(key) ?? null
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    },
  }
}

function makeOrderCenter(
  overrides: Partial<OrderCenterDetailWithFinance> = {}
): OrderCenterDetailWithFinance {
  return {
    order_id: 'ord_1',
    order_no: '#9101',
    order_kind: 'standard',
    source: 'storefront',
    order_status: 'active',
    payment_status: 'settled',
    refund_status: 'none',
    fulfillment_status: 'unfulfilled',
    risk_status: 'clear',
    currency_code: 'usd',
    minor_digits: 2,
    amounts: {
      total_minor: 20000,
      captured_minor: 20000,
      refunded_minor: 0,
      net_minor: 20000,
      due_minor: 0,
      overpaid_minor: 0,
    },
    custom_stage: null,
    version: 'a'.repeat(64),
    created_at: '2026-12-15T10:00:00.000Z',
    updated_at: '2026-12-15T10:00:00.000Z',
    custom: null,
    aliases: [],
    review_reasons: [],
    allowed_actions: ['fulfill', 'refund'],
    blocked_actions: { cancel: 'NATIVE_WORKFLOW' },
    ...overrides,
  }
}

test('Phase 4 proxy-guard allows payments, fulfillments & stock-locations while blocking traversal & unknown prefixes', () => {
  for (const segs of [
    ['orders', 'ord_01', 'fulfillments'],
    ['orders', 'ord_01', 'fulfillments', 'ful_01', 'shipments'],
    ['orders', 'ord_01', 'cancel'],
    ['payments', 'pay_01', 'refund'],
    ['fulfillments', 'ful_01'],
    ['stock-locations'],
    ['stores'],
  ]) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, true, `Expected ${JSON.stringify(segs)} to pass proxy-guard`)
  }

  for (const segs of [
    ['payments', '..', 'users'],
    ['payments', '%2e%2e', 'refund'],
    ['stock-locations', '..'],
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
    'payment_collections.payments.captures.*',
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

test('Phase 4 Medusa 2.23.2 major <-> minor conversions handle USD (10.03), JPY (100), and KWD (1.946) without drift', () => {
  assert.equal(getCurrencyMinorDigits('usd'), 2)
  assert.equal(getCurrencyMinorDigits('jpy'), 0)
  assert.equal(getCurrencyMinorDigits('kwd'), 3)

  assert.equal(majorToMinorSafe(10.03, 2), 1003)
  assert.equal(minorToMajorNumber(1003, 2), 10.03)
  assert.equal(majorToMinorSafe(100, 0), 100)
  assert.equal(minorToMajorNumber(100, 0), 100)
  assert.equal(majorToMinorSafe(1.946, 3), 1946)
  assert.equal(minorToMajorNumber(1946, 3), 1.946)

  assert.equal(formatMinorToInput(1250, 2), '12.50')
  assert.equal(formatMinorToInput(100, 0), '100')
  assert.equal(formatMinorToInput(1946, 3), '1.946')

  assert.equal(parseMajorInputToMinor('10.03', 2), 1003)
  assert.equal(parseMajorInputToMinor('100', 0), 100)
  assert.equal(parseMajorInputToMinor('100.5', 0), null)
  assert.equal(parseMajorInputToMinor('1.946', 3), 1946)
  assert.equal(parseMajorInputToMinor('0', 2), null)
  assert.equal(parseMajorInputToMinor('-5', 2), null)
})

test('P0-1 & P0-2: Payment ownership check and persistent sessionStorage idempotency across reopen & HTTP 202', () => {
  const orderA: NativeMedusaOrderDetail = {
    id: 'ord_A',
    payment_collections: [
      {
        id: 'pc_A',
        payments: [
          { id: 'pay_A_1', amount: 100 },
          { id: 'pay_A_canceled', amount: 50, canceled_at: '2026-12-16T00:00:00.000Z' },
        ],
      },
    ],
  }
  assert.equal(doesPaymentBelongToOrder(orderA, 'pay_A_1'), true)
  assert.equal(doesPaymentBelongToOrder(orderA, 'pay_A_canceled'), false)
  assert.equal(doesPaymentBelongToOrder(orderA, 'pay_B_1'), false)

  const storage = makeMemoryStorage()
  const sig1 = buildStableRefundAttemptSignature('ord_A', 'pay_A_1', 20.5, 'Partial refund')
  const sigSame = buildStableRefundAttemptSignature('ord_A', 'pay_A_1', 20.5, '  Partial refund  ')
  const sigDiffOrder = buildStableRefundAttemptSignature('ord_B', 'pay_A_1', 20.5, 'Partial refund')
  assert.equal(sig1, sigSame)
  assert.notEqual(sig1, sigDiffOrder)

  // First attempt creates and persists key
  const first = getOrCreatePendingNativeRefundIntent(
    {
      orderId: 'ord_A',
      paymentId: 'pay_A_1',
      amountMinor: 2050,
      amountMajor: 20.5,
      currencyCode: 'usd',
      note: 'Partial refund',
    },
    storage
  )
  assert.ok(first.idempotencyKey.startsWith('natref_'))

  // After 503 + close + reopen, same params MUST reuse identical idempotencyKey!
  const reopened = getOrCreatePendingNativeRefundIntent(
    {
      orderId: 'ord_A',
      paymentId: 'pay_A_1',
      amountMinor: 2050,
      amountMajor: 20.5,
      currencyCode: 'usd',
      note: 'Partial refund',
    },
    storage
  )
  assert.equal(reopened.idempotencyKey, first.idempotencyKey)

  // HTTP 202 marks pending_confirmation and preserves key
  markPendingNativeRefundIntentStatus(first.signature, 'pending_confirmation', storage)
  const pending = findPendingNativeRefundIntent(first.signature, storage)
  assert.equal(pending?.status, 'pending_confirmation')
  assert.equal(pending?.idempotencyKey, first.idempotencyKey)
  assert.equal(listPendingNativeRefundIntentsForOrder('ord_A', storage).length, 1)

  // Terminal rejection statuses vs non-terminal (409/202/403/404/5xx MUST preserve key!)
  assert.equal(isTerminalRefundRejectionStatus(400), true)
  assert.equal(isTerminalRefundRejectionStatus(422), true)
  assert.equal(isTerminalRefundRejectionStatus(409), false)
  assert.equal(isTerminalRefundRejectionStatus(403), false)
  assert.equal(isTerminalRefundRejectionStatus(404), false)
  assert.equal(isTerminalRefundRejectionStatus(202), false)
  assert.equal(isTerminalRefundRejectionStatus(503), false)
  assert.equal(isTerminalRefundRejectionStatus(500), false)

  // Storage QuotaExceededError or null storage MUST throw NativeRefundStorageError (hard-block POST!)
  const throwingStorage: MinimalStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError')
    },
  }
  assert.throws(
    () =>
      getOrCreatePendingNativeRefundIntent(
        {
          orderId: 'ord_A',
          paymentId: 'pay_A_1',
          amountMinor: 1200,
          amountMajor: 12,
          currencyCode: 'usd',
          note: 'Quota test',
        },
        throwingStorage
      ),
    NativeRefundStorageError
  )
  assert.throws(
    () =>
      getOrCreatePendingNativeRefundIntent(
        {
          orderId: 'ord_A',
          paymentId: 'pay_A_1',
          amountMinor: 1200,
          amountMajor: 12,
          currencyCode: 'usd',
          note: 'Unavailable test',
        },
        null
      ),
    NativeRefundStorageError
  )

  // Clearing removes persisted key
  clearPendingNativeRefundIntent(first.signature, storage)
  assert.equal(findPendingNativeRefundIntent(first.signature, storage), null)
})

test('R2/R3 P0-1, P1-1 & P1-2: Per-order coordination state machine, strict all-fulfillments ref matching & missing finance fail-closed', () => {
  // R3 P0-1 & P1-1: Module-level per-orderId coordination state machine
  resetAllNativeOrderWriteLocksForTest()
  let notifyCount = 0
  const unsub = subscribeNativeOrderWriteLocks(() => {
    notifyCount += 1
  })
  assert.equal(tryAcquireNativeOrderWriteLock('ord_1', 'ship'), true)
  assert.equal(isNativeOrderWriteInFlight('ord_1'), true)
  assert.equal(getNativeOrderInFlightAction('ord_1'), 'ship')
  assert.equal(tryAcquireNativeOrderWriteLock('ord_1', 'refund'), false)
  assert.equal(tryAcquireNativeOrderWriteLock('ord_1', 'cancel'), false)
  // Different order remains independent
  assert.equal(tryAcquireNativeOrderWriteLock('ord_2', 'refund'), true)

  // Completing a write atomically bumps mutationEpoch + sets pendingReload=true BEFORE clearing inFlight
  const afterComplete = completeNativeOrderWrite('ord_1', {
    bumpEpoch: true,
    pendingReload: true,
    pendingError: null,
  })
  assert.equal(afterComplete.inFlight, false)
  assert.equal(afterComplete.mutationEpoch, 1)
  assert.equal(afterComplete.pendingReload, true)
  // While pendingReload=true, new writes on ord_1 MUST STILL BE BLOCKED!
  assert.equal(tryAcquireNativeOrderWriteLock('ord_1', 'refund'), false)
  // Stale epoch (0) cannot unlock epoch 1!
  assert.equal(acknowledgeNativeOrderReloadSuccess('ord_1', 0), false)
  assert.equal(getNativeOrderCoordinationState('ord_1').pendingReload, true)
  // Failed reload records pendingError and keeps pendingReload=true
  acknowledgeNativeOrderReloadFailure('ord_1', 1, new AdminApiError(503, 'Down', 'UPSTREAM_UNAVAILABLE'))
  assert.equal(getNativeOrderCoordinationState('ord_1').pendingReload, true)
  assert.ok(getNativeOrderCoordinationState('ord_1').pendingError !== null)
  assert.equal(tryAcquireNativeOrderWriteLock('ord_1', 'refund'), false)
  // Matching epoch reload success unlocks writes cleanly
  assert.equal(acknowledgeNativeOrderReloadSuccess('ord_1', 1), true)
  assert.equal(getNativeOrderCoordinationState('ord_1').pendingReload, false)
  assert.equal(getNativeOrderCoordinationState('ord_1').pendingError, null)
  assert.equal(tryAcquireNativeOrderWriteLock('ord_1', 'refund'), true)
  releaseNativeOrderWriteLock('ord_1')
  unsub()
  resetAllNativeOrderWriteLocksForTest()
  assert.ok(notifyCount >= 6)

  // R3 P1-2: Strict fulfillment resolution searches ALL fulfillments (including shipped!) for exact client_fulfillment_ref
  const beforeIds = new Set<string>(['ful_old_shipped'])
  const concurrentWithRef: NativeMedusaOrderDetail = {
    id: 'ord_conc',
    fulfillments: [
      { id: 'ful_old_shipped', shipped_at: '2026-12-15T00:00:00Z', canceled_at: null },
      { id: 'ful_ups_other', shipped_at: null, canceled_at: null, metadata: { carrier: 'UPS' } },
      {
        id: 'ful_dhl_mine',
        shipped_at: null,
        canceled_at: null,
        metadata: { carrier: 'DHL', client_fulfillment_ref: 'fulref_123' },
      },
    ],
  }
  const exactMatch = resolveCreatedFulfillmentStrict(concurrentWithRef, beforeIds, 'fulref_123')
  assert.equal(exactMatch.ok, true)
  if (exactMatch.ok) {
    assert.equal(exactMatch.fulfillment.id, 'ful_dhl_mine')
  }

  // R3 P1-2 exact reproduction: our DHL package was ALREADY shipped by another operator,
  // leaving ONLY someone else's unlabeled UPS unshipped package -> MUST return 'already_shipped', NEVER guess UPS!
  const mineAlreadyShippedWithOtherUps: NativeMedusaOrderDetail = {
    id: 'ord_conc',
    fulfillments: [
      { id: 'ful_ups_other', shipped_at: null, canceled_at: null, metadata: { carrier: 'UPS' } },
      {
        id: 'ful_dhl_mine',
        shipped_at: '2026-12-17T04:01:00Z',
        canceled_at: null,
        metadata: { carrier: 'DHL', client_fulfillment_ref: 'fulref_123' },
      },
    ],
  }
  assert.deepEqual(
    resolveCreatedFulfillmentStrict(mineAlreadyShippedWithOtherUps, beforeIds, 'fulref_123'),
    { ok: false, reason: 'already_shipped' }
  )

  // Single unlabeled unshipped package (zero ref matches) MUST NOT be guessed!
  const soleUnlabeled: NativeMedusaOrderDetail = {
    id: 'ord_conc',
    fulfillments: [
      { id: 'ful_ups_other', shipped_at: null, canceled_at: null, metadata: { carrier: 'UPS' } },
    ],
  }
  assert.deepEqual(resolveCreatedFulfillmentStrict(soleUnlabeled, beforeIds, 'fulref_123'), {
    ok: false,
    reason: 'ambiguous',
  })

  // Canceled matching package returns 'canceled'
  const mineCanceled: NativeMedusaOrderDetail = {
    id: 'ord_conc',
    fulfillments: [
      {
        id: 'ful_dhl_mine',
        shipped_at: null,
        canceled_at: '2026-12-17T04:02:00Z',
        metadata: { client_fulfillment_ref: 'fulref_123' },
      },
    ],
  }
  assert.deepEqual(resolveCreatedFulfillmentStrict(mineCanceled, beforeIds, 'fulref_123'), {
    ok: false,
    reason: 'canceled',
  })

  // Missing new fulfillment returns missing
  assert.deepEqual(
    resolveCreatedFulfillmentStrict(
      { id: 'ord_conc', fulfillments: [{ id: 'ful_old_shipped', shipped_at: null }] },
      beforeIds,
      'fulref_123'
    ),
    { ok: false, reason: 'missing' }
  )

  // P1-2: Missing orderCenterDetail.finance / allocations MUST fail-closed (no native refund!)
  const payOrder: NativeMedusaOrderDetail = {
    id: 'ord_nofin',
    currency_code: 'usd',
    payment_collections: [
      {
        id: 'pc_nf',
        payments: [
          {
            id: 'pay_nf_1',
            provider_id: 'pp_paypal_paypal',
            currency_code: 'usd',
            amount: 100,
            captured_at: '2026-12-15T00:00:00Z',
            captures: [{ id: 'cap_nf', amount: 100 }],
            refunds: [],
          },
        ],
      },
    ],
  }
  const centerWithoutFinance = makeOrderCenter({
    order_id: 'ord_nofin',
    allowed_actions: ['refund'],
    finance: undefined,
  })
  const extractedNoFin = extractRefundablePayments(payOrder, centerWithoutFinance, 'zh-CN')
  assert.equal(extractedNoFin.length, 1)
  assert.equal(extractedNoFin[0].hasCompleteEvidence, false)
  assert.equal(extractedNoFin[0].refundableMinor, 0)
  assert.equal(extractedNoFin[0].canNativeRefund, false)
  assert.match(extractedNoFin[0].evidenceBlockReason || '', /finance\.allocations/)
})

test('P1-1 & P1-4: Strict payment evidence (unique capture, explicit refunds, reserved_minor), Oceanpayment block & 256-char single-line note', () => {
  const order: NativeMedusaOrderDetail = {
    id: 'ord_pay',
    currency_code: 'usd',
    payment_collections: [
      {
        id: 'pay_col_1',
        currency_code: 'usd',
        payments: [
          {
            id: 'pay_valid_paypal',
            provider_id: 'pp_paypal_paypal',
            currency_code: 'usd',
            amount: 200,
            captured_at: '2026-12-15T12:00:00.000Z',
            captures: [{ id: 'cap_1', amount: 200 }],
            refunds: [{ id: 'ref_1', amount: 40 }],
          },
          {
            // captured_at=null despite capture row MUST be rejected!
            id: 'pay_null_captured_at',
            provider_id: 'pp_stripe_stripe',
            currency_code: 'usd',
            amount: 100,
            captured_at: null,
            captures: [{ id: 'cap_ghost', amount: 100 }],
            refunds: [],
          },
          {
            // Missing refunds array MUST NOT be treated as 0 refunded!
            id: 'pay_missing_refunds',
            provider_id: 'pp_stripe_stripe',
            currency_code: 'usd',
            amount: 100,
            captured_at: '2026-12-15T12:00:00.000Z',
            captures: [{ id: 'cap_mr', amount: 100 }],
          },
          {
            // Multiple captures fail backend requireCapture (must be unique capture === 1)
            id: 'pay_multi_capture',
            provider_id: 'pp_stripe_stripe',
            currency_code: 'usd',
            amount: 100,
            captured_at: '2026-12-15T12:00:00.000Z',
            captures: [
              { id: 'cap_a', amount: 50 },
              { id: 'cap_b', amount: 50 },
            ],
            refunds: [],
          },
          {
            // Oceanpayment: automatic native refund NOT supported
            id: 'pay_ocean',
            provider_id: 'pp_oceanpayment_oceanpayment',
            currency_code: 'usd',
            amount: 150,
            captured_at: '2026-12-15T12:00:00.000Z',
            captures: [{ id: 'cap_oc', amount: 150 }],
            refunds: [],
          },
        ],
      },
    ],
  }

  const center = makeOrderCenter({
    order_id: 'ord_pay',
    allowed_actions: ['refund'],
    finance: {
      reserved_minor: 2500,
      refundable_minor: 13500,
      allocations: [
        {
          basis: 'payment',
          capture_refundable_minor: null,
          allocation_id: 'pay_valid_paypal',
          captured_minor: 20000,
          refunded_minor: 4000,
          reserved_minor: 2500,
          refundable_minor: 13500,
        },
        {
          basis: 'payment',
          capture_refundable_minor: null,
          allocation_id: 'pay_ocean',
          captured_minor: 15000,
          refunded_minor: 0,
          reserved_minor: 0,
          refundable_minor: 15000,
        },
      ],
    },
  })

  const extracted = extractRefundablePayments(order, center, 'zh-CN')
  const byId = new Map(extracted.map(p => [p.id, p]))

  // Valid PayPal capped by finance allocation after deducting reserved_minor ($200 - $40 - $25 = $135)
  const validPay = byId.get('pay_valid_paypal')!
  assert.equal(validPay.canNativeRefund, true)
  assert.equal(validPay.reservedMinor, 2500)
  assert.equal(validPay.refundableMinor, 13500)

  // Ghost capture with captured_at=null blocked
  assert.equal(byId.get('pay_null_captured_at')!.canNativeRefund, false)
  assert.equal(byId.get('pay_null_captured_at')!.hasCompleteEvidence, false)

  // Missing refunds array blocked (never assumes 0 refunded)
  assert.equal(byId.get('pay_missing_refunds')!.canNativeRefund, false)
  assert.equal(byId.get('pay_missing_refunds')!.hasCompleteEvidence, false)

  // Multi-capture blocked
  assert.equal(byId.get('pay_multi_capture')!.canNativeRefund, false)
  assert.equal(byId.get('pay_multi_capture')!.hasUniqueCapture, false)

  // Oceanpayment blocked from native automatic refund
  const oceanPay = byId.get('pay_ocean')!
  assert.equal(isOceanpaymentProvider('pp_oceanpayment_oceanpayment'), true)
  assert.equal(oceanPay.isUnsupportedNativeRefund, true)
  assert.equal(oceanPay.canNativeRefund, false)
  assert.equal(
    validateNativeRefundInput({ payment: oceanPay, rawAmount: '10.00', locale: 'zh-CN' }).ok,
    false
  )

  // Refund note strictly <= 256 chars and NO newlines or control chars
  const longNote = 'a'.repeat(MAX_NATIVE_REFUND_NOTE_LENGTH + 1)
  assert.equal(
    validateNativeRefundInput({ payment: validPay, rawAmount: '10.00', note: longNote }).ok,
    false
  )
  assert.equal(
    validateNativeRefundInput({
      payment: validPay,
      rawAmount: '10.00',
      note: 'line1\nline2',
      locale: 'zh-CN',
    }).ok,
    false
  )
  assert.equal(
    validateNativeRefundInput({
      payment: validPay,
      rawAmount: '10.00',
      note: 'tab\there',
      locale: 'en',
    }).ok,
    false
  )
  assert.equal(
    validateNativeRefundInput({
      payment: validPay,
      rawAmount: '135.01',
      note: 'Over reserved cap',
    }).ok,
    false
  )
  const okRefund = validateNativeRefundInput({
    payment: validPay,
    rawAmount: '135.00',
    note: 'a'.repeat(MAX_NATIVE_REFUND_NOTE_LENGTH),
  })
  assert.equal(okRefund.ok, true)
  if (okRefund.ok) {
    assert.equal(okRefund.amountMajor, 135)
    assert.equal(okRefund.amountMinor, 13500)
  }
})

test('P1-2: Fulfillment requires location_id and supports per-item partial quantity validation', () => {
  const order: NativeMedusaOrderDetail = {
    id: 'ord_part',
    status: 'pending',
    fulfillment_status: 'not_fulfilled',
    items: [
      { id: 'orli_1', title: 'Ring', quantity: 3, unit_price: 100, detail: { fulfilled_quantity: 1 } },
      { id: 'orli_2', title: 'Chain', quantity: 2, unit_price: 150, detail: { fulfilled_quantity: 0 } },
    ],
    fulfillments: [{ id: 'ful_old', location_id: 'sloc_la', canceled_at: '2026-12-15T00:00:00Z' }],
  }

  // Remaining items: orli_1 has 2, orli_2 has 2
  const remaining = computeUnfulfilledItems(order)
  assert.deepEqual(
    remaining.map(i => ({ id: i.id, qty: i.quantity })),
    [
      { id: 'orli_1', qty: 2 },
      { id: 'orli_2', qty: 2 },
    ]
  )

  // Default location resolution: order fulfillment location > store default > first location
  assert.equal(
    resolveDefaultFulfillmentLocationId(
      order,
      [{ id: 'sloc_us', name: 'US' }],
      'sloc_store_default'
    ),
    'sloc_la'
  )
  assert.equal(
    resolveDefaultFulfillmentLocationId(
      { id: 'ord_no_ful', fulfillments: [] },
      [{ id: 'sloc_us', name: 'US' }],
      'sloc_store_default'
    ),
    'sloc_store_default'
  )

  // Partial selection: 1 of orli_1, 0 of orli_2 -> valid
  const partialOk = validateFulfillItemsSelection(remaining, { orli_1: '1', orli_2: '0' }, 'en')
  assert.equal(partialOk.ok, true)
  if (partialOk.ok) {
    assert.deepEqual(partialOk.items, [{ id: 'orli_1', quantity: 1 }])
  }

  // Exceeding remaining (3 > 2), decimal (1.5), or zero total rejected
  assert.equal(validateFulfillItemsSelection(remaining, { orli_1: '3', orli_2: '0' }).ok, false)
  assert.equal(validateFulfillItemsSelection(remaining, { orli_1: '1.5', orli_2: '0' }).ok, false)
  assert.equal(validateFulfillItemsSelection(remaining, { orli_1: '0', orli_2: '0' }).ok, false)

  // location_id required when creating a new fulfillment, optional when shipping existing package
  assert.equal(
    validateShipmentInput({
      trackingNumber: 'TRK-1',
      locationId: '',
      requireLocationId: true,
      locale: 'zh-CN',
    }).ok,
    false
  )
  assert.equal(
    validateShipmentInput({
      trackingNumber: 'TRK-1',
      locationId: 'sloc_us',
      requireLocationId: true,
      locale: 'zh-CN',
    }).ok,
    true
  )
  assert.equal(
    validateShipmentInput({
      trackingNumber: 'TRK-1',
      locationId: '',
      requireLocationId: false,
      locale: 'zh-CN',
    }).ok,
    true
  )
})

test('P1-4: Action gates strictly honor order-center allowed_actions (paid-unfulfilled cannot cancel, unverified address cannot ship)', () => {
  const openOrder: NativeMedusaOrderDetail = {
    id: 'ord_1',
    status: 'pending',
    fulfillment_status: 'not_fulfilled',
    fulfillments: [],
  }

  // Paid & unfulfilled: allowed_actions excludes 'cancel'
  const paidCenter = makeOrderCenter({
    payment_status: 'settled',
    fulfillment_status: 'unfulfilled',
    allowed_actions: ['fulfill', 'refund'],
    blocked_actions: { cancel: 'NATIVE_WORKFLOW', ship: 'FULFILLMENT_REQUIRED' },
  })
  const paidGatesZh = evaluateNativeActionGates(openOrder, paidCenter, 'zh-CN')
  const paidGatesEn = evaluateNativeActionGates(openOrder, paidCenter, 'en')
  assert.equal(paidGatesZh.cancel.allowed, false)
  assert.match(paidGatesZh.cancel.reason || '', /已支付/)
  assert.match(paidGatesEn.cancel.reason || '', /Paid orders/)
  assert.equal(paidGatesZh.fulfill.allowed, true)
  assert.equal(paidGatesZh.refund.allowed, true)
  assert.equal(evaluateNativeOrderCancelEligibility(openOrder, paidCenter, 'zh-CN').allowed, false)

  // Unpaid & unfulfilled with cancel allowed
  const unpaidCenter = makeOrderCenter({
    payment_status: 'unpaid',
    fulfillment_status: 'unfulfilled',
    allowed_actions: ['cancel'],
    blocked_actions: { fulfill: 'FINAL_PAYMENT_REQUIRED', refund: 'REFUND_LIMIT' },
  })
  const unpaidGates = evaluateNativeActionGates(openOrder, unpaidCenter, 'zh-CN')
  assert.equal(unpaidGates.cancel.allowed, true)
  assert.equal(unpaidGates.fulfill.allowed, false)
  assert.match(unpaidGates.fulfill.reason || '', /全额结清/)
  assert.equal(unpaidGates.refund.allowed, false)

  // Address unverified blocks fulfill & ship
  const unverifiedCenter = makeOrderCenter({
    allowed_actions: ['refund'],
    blocked_actions: { fulfill: 'ADDRESS_UNVERIFIED', ship: 'ADDRESS_UNVERIFIED' },
  })
  const unverifiedGates = evaluateNativeActionGates(openOrder, unverifiedCenter, 'zh-CN')
  assert.equal(unverifiedGates.fulfill.allowed, false)
  assert.match(unverifiedGates.fulfill.reason || '', /收货地址尚未核验/)
})

test('Phase 4 permission, classification, URL, error & source integrity checks', () => {
  assert.equal(canPerformNativeStandardWrite('standard', true), true)
  assert.equal(canPerformNativeStandardWrite('standard', false), false)
  assert.equal(canPerformNativeStandardWrite('custom', true), false)
  assert.equal(canPerformNativeStandardWrite('invoice', true), false)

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
  assert.deepEqual(deriveShipmentItemsForFulfillment(packedOrder, c2.unshippedFulfillments[0]), [
    { id: 'orli_1', quantity: 2 },
  ])

  assert.equal(isSafeHttpUrlInput('https://dhl.com/track/1'), true)
  assert.equal(isSafeHttpUrlInput('javascript:alert(1)'), false)
  assert.equal(getDisplaySafeTrackingUrl('#'), null)
  assert.equal(translateNativeProviderId('pp_system_default', 'zh-CN'), '系统默认通道')
  assert.equal(translateNativeProviderId('pp_oceanpayment_oceanpayment', 'zh-CN'), 'Oceanpayment 银行卡')
  assert.equal(translateNativeProviderId('oceancreditcardonepage', 'en'), 'Oceanpayment Card')
  assert.equal(translateNativeProviderId('pp_oceanpayment-applepay_oceanpayment', 'zh-CN'), 'Apple Pay')
  assert.equal(translateNativeProviderId('pp_oceanpayment-klarna_oceanpayment', 'en'), 'Klarna')
  assert.equal(translateNativeProviderId('oceanpayment_klarana', 'zh-CN'), 'Klarna')
  assert.equal(translateNativeProviderId('pp_oceanpayment-afterpay_oceanpayment', 'en'), 'Afterpay')
  assert.equal(translateNativeProviderId('oceanpayment_afterpay', 'zh-CN'), 'Afterpay')
  assert.equal(translateNativeProviderId('ppcp-gateway', 'en'), 'PayPal')
  assert.equal(translateNativeProviderId('paypal_pay_in_4', 'zh-CN'), 'PayPal Pay in 4')
  assert.equal(translateNativeProviderId('affirm', 'en'), 'Affirm')
  assert.match(formatPhase4OrderError(new AdminApiError(503, 'Down', 'UPSTREAM_UNAVAILABLE'), 'zh-CN'), /503/)

  const sheetSrc = readFileSync(path.join(ADMIN_SRC, 'components/orders/order-detail-sheet.tsx'), 'utf8')
  const actionsSrc = readFileSync(path.join(ADMIN_SRC, 'components/orders/native-order-actions.tsx'), 'utf8')
  const apiSrc = readFileSync(path.join(ADMIN_SRC, 'lib/phase4-orders-api.ts'), 'utf8')

  assert.equal(/在 Medusa 底层查看|Open in Medusa Admin|nativeAdminOrderHref/.test(sheetSrc), false)
  assert.equal(/Textarea/.test(actionsSrc), false, 'Refund note must use single-line Input (no Textarea)')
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

test('R4 P1-1 & P1-2: Draft target binding clears tracking on target change/shipped, retains client_fulfillment_ref & classifies uncertain errors', () => {
  // 1. Draft target transition rules (P1-1)
  const initRes = resolveShipmentDraftTargetTransition({
    previousDraftTargetId: '',
    nextActiveTargetId: CREATE_NEW_SHIP_TARGET_ID,
    hasDraftInput: false,
    shippedOrCanceledIds: new Set(),
  })
  assert.equal(initRes.shouldClearDraft, false)
  assert.equal(initRes.nextDraftTargetId, CREATE_NEW_SHIP_TARGET_ID)

  // Shipment 409 on ful_dhl -> auto-reload shows ful_dhl shipped & ful_ups selected -> MUST clear DHL tracking!
  const shippedSwitch = resolveShipmentDraftTargetTransition({
    previousDraftTargetId: 'ful_dhl',
    nextActiveTargetId: 'ful_ups',
    hasDraftInput: true,
    shippedOrCanceledIds: new Set(['ful_dhl']),
  })
  assert.equal(shippedSwitch.shouldClearDraft, true)
  assert.equal(shippedSwitch.reason, 'target_shipped_or_removed')
  assert.equal(shippedSwitch.nextDraftTargetId, 'ful_ups')

  // Switching dropdown between two unshipped packages with tracking typed -> MUST clear!
  const manualSwitch = resolveShipmentDraftTargetTransition({
    previousDraftTargetId: 'ful_dhl',
    nextActiveTargetId: 'ful_ups',
    hasDraftInput: true,
    shippedOrCanceledIds: new Set(),
  })
  assert.equal(manualSwitch.shouldClearDraft, true)
  assert.equal(manualSwitch.reason, 'target_changed')

  // Switching dropdown with empty input -> quietly rebinds without noisy reset notice
  const emptySwitch = resolveShipmentDraftTargetTransition({
    previousDraftTargetId: 'ful_dhl',
    nextActiveTargetId: 'ful_ups',
    hasDraftInput: false,
    shippedOrCanceledIds: new Set(),
  })
  assert.equal(emptySwitch.shouldClearDraft, false)
  assert.equal(emptySwitch.nextDraftTargetId, 'ful_ups')

  // Post-mutation uncertain reload sentinel -> MUST clear even if mode stays create_and_ship!
  const postUncertain = resolveShipmentDraftTargetTransition({
    previousDraftTargetId: POST_MUTATION_VERIFY_TARGET_ID,
    nextActiveTargetId: CREATE_NEW_SHIP_TARGET_ID,
    hasDraftInput: true,
    shippedOrCanceledIds: new Set(),
  })
  assert.equal(postUncertain.shouldClearDraft, true)
  assert.equal(postUncertain.reason, 'post_mutation_verify')

  // Same package still unshipped -> keeps draft bound
  const sameUnshipped = resolveShipmentDraftTargetTransition({
    previousDraftTargetId: 'ful_dhl',
    nextActiveTargetId: 'ful_dhl',
    hasDraftInput: true,
    shippedOrCanceledIds: new Set(),
  })
  assert.equal(sameUnshipped.shouldClearDraft, false)

  // 2. Uncertain error classification (P1-2)
  assert.equal(isUncertainFulfillmentMutationError(new TypeError('Failed to fetch')), true)
  assert.equal(isUncertainFulfillmentMutationError(new AdminApiError(503, 'Down')), true)
  assert.equal(isUncertainFulfillmentMutationError(new AdminApiError(500, 'Internal')), true)
  assert.equal(isUncertainFulfillmentMutationError(new AdminApiError(409, 'Conflict')), true)
  assert.equal(isUncertainFulfillmentMutationError(new AdminApiError(408, 'Timeout')), true)
  assert.equal(isUncertainFulfillmentMutationError(new AdminApiError(400, 'Bad input')), false)
  assert.equal(isUncertainFulfillmentMutationError(new AdminApiError(422, 'Invalid')), false)
  assert.equal(isUncertainFulfillmentMutationError(new AdminApiError(403, 'Forbidden')), false)

  // 3. Pending fulfillment clientRef retention & reconciliation (P1-2)
  const memStorage = makeMemoryStorage()
  resetPendingFulfillmentIntentsForTest(memStorage)

  const intent1 = getOrCreatePendingFulfillmentIntent(
    {
      orderId: 'ord_r4_1',
      locationId: 'sloc_main',
      items: [
        { id: 'orli_b', quantity: 2 },
        { id: 'orli_a', quantity: 1 },
      ],
      carrier: 'DHL',
    },
    memStorage
  )
  const intent1Retry = getOrCreatePendingFulfillmentIntent(
    {
      orderId: 'ord_r4_1',
      locationId: 'sloc_main',
      items: [
        { id: 'orli_a', quantity: 1 },
        { id: 'orli_b', quantity: 2 },
      ],
      carrier: 'DHL',
    },
    memStorage
  )
  assert.equal(intent1Retry.clientRef, intent1.clientRef, 'Identical attempt MUST reuse client_fulfillment_ref')

  // Reload where server did NOT create the package -> clientRef MUST still be retained!
  const notCreatedOrder: NativeMedusaOrderDetail = { id: 'ord_r4_1', fulfillments: [] }
  assert.deepEqual(reconcilePendingFulfillmentIntentsForOrder(notCreatedOrder, memStorage), [])
  const intentStillKept = getOrCreatePendingFulfillmentIntent(
    {
      orderId: 'ord_r4_1',
      locationId: 'sloc_main',
      items: [
        { id: 'orli_a', quantity: 1 },
        { id: 'orli_b', quantity: 2 },
      ],
    },
    memStorage
  )
  assert.equal(intentStillKept.clientRef, intent1.clientRef)

  // Reload where server DID persist the package with matching client_fulfillment_ref -> cleared!
  const persistedOrder: NativeMedusaOrderDetail = {
    id: 'ord_r4_1',
    fulfillments: [
      {
        id: 'ful_persisted',
        shipped_at: null,
        canceled_at: null,
        metadata: { carrier: 'DHL', client_fulfillment_ref: intent1.clientRef },
        labels: [],
      },
    ],
  }
  assert.deepEqual(reconcilePendingFulfillmentIntentsForOrder(persistedOrder, memStorage), [
    intent1.clientRef,
  ])
  const freshAfterPersist = getOrCreatePendingFulfillmentIntent(
    {
      orderId: 'ord_r4_1',
      locationId: 'sloc_main',
      items: [
        { id: 'orli_a', quantity: 1 },
        { id: 'orli_b', quantity: 2 },
      ],
    },
    memStorage
  )
  assert.notEqual(freshAfterPersist.clientRef, intent1.clientRef)
  clearPendingFulfillmentIntent(freshAfterPersist.signature, memStorage)

  // 4. Bilingual error copy for create_uncertain & shipment_uncertain
  const createUncertainErr = new NativeOrderPartialFulfillError(
    503,
    'Failed to fetch',
    'FULFILLMENT_CREATE_UNCERTAIN',
    null,
    null,
    { requiresHardWriteLock: false, reason: 'create_uncertain' }
  )
  assert.match(formatPhase4OrderError(createUncertainErr, 'zh-CN'), /结果未确认.*重新加载/)
  assert.match(formatPhase4OrderError(createUncertainErr, 'en'), /outcome is uncertain.*reloading/i)

  const shipUncertainErr = new NativeOrderPartialFulfillError(
    409,
    'Conflict',
    'ORDER_ACTION_CONFLICT',
    'ful_dhl',
    null,
    { requiresHardWriteLock: false, reason: 'shipment_uncertain' }
  )
  assert.match(formatPhase4OrderError(shipUncertainErr, 'zh-CN'), /结果未确认.*重新加载/)
  assert.match(formatPhase4OrderError(shipUncertainErr, 'en'), /outcome is uncertain.*reloading/i)
})
