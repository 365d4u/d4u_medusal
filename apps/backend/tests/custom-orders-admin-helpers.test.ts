import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CustomOrderApiError,
  buildCustomerLookupQuery,
  clearPendingFinanceOp,
  formatCentsToMajor,
  formatCurrencyCode,
  formatMoney,
  formatSignedDeltaMoney,
  getArtifactKindLabel,
  getArtifactReviewChannelLabel,
  getArtifactReviewStatusMeta,
  getCardShareTarget,
  getEventTypeLabel,
  getOrderStatusMeta,
  getOutboxChannelLabel,
  getOutboxChannelMeta,
  getOutboxStatusMeta,
  getPaymentCardStatusMeta,
  getPaymentIntentStatusMeta,
  getProviderLabel,
  getRefundStatusMeta,
  getRoleLabel,
  getStageLabel,
  getTrancheRefundSummary,
  isCardExpired,
  isOutboxRetryable,
  loadPendingFinanceOp,
  mapApiErrorMessage,
  matchesOrderLookup,
  parseMajorToCents,
  resolveArtifactReviewStatus,
  savePendingFinanceOp,
  shouldKeepPendingIdempotencyKey,
  summarizeSpecs,
  toSafeHttpUrl,
} from '../src/admin/lib/custom-orders-api'

test('parseMajorToCents converts decimal strings cleanly without IEEE-754 float drift', () => {
  // Classic floating-point traps where parseFloat(x) * 100 drifts
  assert.equal(parseMajorToCents('19.99'), 1999)
  assert.equal(parseMajorToCents('0.14'), 14)
  assert.equal(parseMajorToCents('1.15'), 115)
  assert.equal(parseMajorToCents('35.85'), 3585)
  assert.equal(parseMajorToCents('1,535.5'), 153550)
  assert.equal(parseMajorToCents(' $2,000.00 '), 200000)
  assert.equal(parseMajorToCents('1000000'), 100_000_000)

  // Zero handling
  assert.equal(parseMajorToCents('0'), null)
  assert.equal(parseMajorToCents('0.00'), null)
  assert.equal(parseMajorToCents('0', { allowZero: true }), 0)
  assert.equal(parseMajorToCents('0.00', { allowZero: true }), 0)

  // Valid standard thousands grouping & custom high maxCents
  assert.equal(parseMajorToCents('1,234.56'), 123456)
  assert.equal(parseMajorToCents('$2,000.00'), 200000)
  assert.equal(parseMajorToCents('1,000,000'), 100_000_000)
  assert.equal(parseMajorToCents('1,500,000.00', { maxCents: 200_000_000 }), 150_000_000)

  // Strict comma grouping: reject comma-decimal ambiguity & malformed groups
  assert.equal(parseMajorToCents('1,25'), null)
  assert.equal(parseMajorToCents('1,,2'), null)
  assert.equal(parseMajorToCents(',500'), null)
  assert.equal(parseMajorToCents('12,34'), null)
  assert.equal(parseMajorToCents('1,23.45'), null)
  assert.equal(parseMajorToCents('0,500'), null)
  assert.equal(parseMajorToCents('1234,567'), null)

  // Invalid inputs & boundary overflow
  assert.equal(parseMajorToCents(''), null)
  assert.equal(parseMajorToCents('-10.00'), null)
  assert.equal(parseMajorToCents('12.345'), null)
  assert.equal(parseMajorToCents('abc'), null)
  assert.equal(parseMajorToCents('1000000.01'), null)
  assert.equal(parseMajorToCents('9999999999999'), null)
})

test('toSafeHttpUrl enforces strict http(s) protocol allowlist', () => {
  assert.equal(toSafeHttpUrl('https://cdn.example.com/render.png'), 'https://cdn.example.com/render.png')
  assert.equal(
    toSafeHttpUrl('  http://cdn.example.com/photo.jpg?v=1#preview  '),
    'http://cdn.example.com/photo.jpg?v=1#preview'
  )

  assert.equal(toSafeHttpUrl('javascript:alert(1)'), null)
  assert.equal(toSafeHttpUrl('JAVASCRIPT:alert(1)'), null)
  assert.equal(toSafeHttpUrl('data:text/html,<script>alert(1)</script>'), null)
  assert.equal(toSafeHttpUrl('vbscript:msgbox(1)'), null)
  assert.equal(toSafeHttpUrl('file:///etc/passwd'), null)
  assert.equal(toSafeHttpUrl(''), null)
  assert.equal(toSafeHttpUrl('   '), null)
  assert.equal(toSafeHttpUrl('not-a-valid-url'), null)
  assert.equal(toSafeHttpUrl('//cdn.example.com/relative-scheme.png'), null)
})

test('formatCentsToMajor, formatMoney, and formatSignedDeltaMoney format integer cents accurately', () => {
  assert.equal(formatCentsToMajor(1999), '19.99')
  assert.equal(formatCentsToMajor(0), '0.00')
  assert.equal(formatCentsToMajor(5), '0.05')
  assert.equal(formatCentsToMajor(-1250), '-12.50')

  assert.equal(formatMoney(153500), '$1,535.00')
  assert.equal(formatMoney(0), '$0.00')
  assert.equal(formatMoney(-5000), '-$50.00')
  assert.equal(formatMoney(123456, 'cad'), 'CAD 1,234.56')
  assert.equal(formatMoney(null), '—')
  assert.equal(formatMoney(undefined), '—')

  assert.equal(formatSignedDeltaMoney(50000), '+$500.00')
  assert.equal(formatSignedDeltaMoney(-12050), '-$120.50')
  assert.equal(formatSignedDeltaMoney(0), '$0.00')
})

test('mapApiErrorMessage maps backend contract codes, combined conflicts, and HTTP statuses', () => {
  assert.match(
    mapApiErrorMessage('FINAL_SHIPMENT_OVERRIDE_LOCKED'),
    /100% 结清含运费全款/
  )
  assert.match(
    mapApiErrorMessage('PHYSICAL_ANCHOR_REQUIRED'),
    /实体珠宝 SKU/
  )
  assert.match(
    mapApiErrorMessage('STAFF_PROXY_AUDIT_REQUIRED'),
    /客服代客户确认/
  )
  assert.match(
    mapApiErrorMessage('COMBINED_PAYMENT_CONFLICT', undefined, 409, [
      { custom_order_id: 'co_1', reason: 'ORDER_ALREADY_PAID_IN_FULL' },
      { custom_order_id: 'co_2', reason: 'REMAINING_BALANCE_CHANGED' },
    ]),
    /定制单已 100% 结清；订单实时欠款已变动/
  )
  assert.match(
    mapApiErrorMessage('INVALID_PAYMENT_REFERENCE'),
    /外部交易号无效|已绑定的支付网关会话/
  )
  assert.match(mapApiErrorMessage('CARD_EXPIRED'), /支付卡片已过期/)
  assert.match(mapApiErrorMessage(undefined, undefined, 403), /无权限/)
  assert.match(mapApiErrorMessage(undefined, undefined, 401), /登录态已失效/)
  assert.equal(mapApiErrorMessage('UNKNOWN_CODE', 'Raw fallback'), 'Raw fallback')
})

test('status, stage, role, share target, outbox retry, and customer lookup helpers match domain rules', () => {
  assert.deepEqual(
    getOrderStatusMeta({ status: 'draft', current_stage: 1, stage_started: false }),
    { label: '初创草稿', color: 'grey' }
  )
  assert.deepEqual(
    getOrderStatusMeta({ status: 'active', current_stage: 1, stage_started: false }),
    { label: '已付待排单', color: 'blue' }
  )
  assert.deepEqual(
    getOrderStatusMeta({ status: 'active', current_stage: 3, stage_started: true }),
    { label: '在制·第 3 阶 生产 QC', color: 'blue' }
  )
  assert.deepEqual(
    getOrderStatusMeta({ status: 'active', current_stage: 4, stage_started: true }),
    { label: '在制·第 4 阶 待发货', color: 'green' }
  )
  assert.deepEqual(
    getOrderStatusMeta({ status: 'cancelled', current_stage: 2, stage_started: true }),
    { label: '已取消', color: 'red' }
  )

  assert.equal(getStageLabel(2), '3D 设计')
  assert.equal(getStageLabel(4, true), '第 4 阶 · 成品发货交付')
  assert.equal(getRoleLabel('admin', true), '超级管理员')
  assert.equal(getRoleLabel('finance', false), '财务专员')
  assert.equal(getProviderLabel('paypal_pay_in_4'), 'PayPal Pay in 4')
  assert.equal(getArtifactKindLabel('cad_3d_render'), '3D 建模渲染图')

  assert.equal(getPaymentCardStatusMeta('open').color, 'green')
  assert.equal(getPaymentCardStatusMeta('expired').color, 'orange')
  assert.equal(getPaymentIntentStatusMeta('unallocated_needs_refund').color, 'red')
  assert.equal(getRefundStatusMeta('pending').color, 'orange')
  assert.equal(getOutboxStatusMeta('dead_letter').color, 'red')

  // Card share target strictly open-only, preferring payment_url over share_path
  assert.deepEqual(
    getCardShareTarget({
      effective_status: 'open',
      payment_url: 'https://shop.example/custom-payment-cards/tok',
      share_path: '/custom-payment-cards/tok',
    }),
    { url: 'https://shop.example/custom-payment-cards/tok', isFullUrl: true }
  )
  assert.deepEqual(
    getCardShareTarget({
      effective_status: 'open',
      share_path: '/custom-payment-cards/tok',
    }),
    { url: '/custom-payment-cards/tok', isFullUrl: false }
  )
  assert.equal(
    getCardShareTarget({
      effective_status: 'expired',
      share_path: '/custom-payment-cards/tok',
    }),
    null
  )

  // Outbox retry eligibility matches backend outbox.ts rule
  assert.equal(isOutboxRetryable({ status: 'dead_letter', attempts: 8 }, true), true)
  assert.equal(isOutboxRetryable({ status: 'dead_letter', attempts: 8 }, false), false)
  assert.equal(isOutboxRetryable({ status: 'pending', attempts: 1 }, true), true)
  assert.equal(isOutboxRetryable({ status: 'pending', attempts: 0 }, true), false)
  assert.equal(isOutboxRetryable({ status: 'delivered', attempts: 1 }, true), false)

  // Customer lookup parser
  assert.deepEqual(buildCustomerLookupQuery(' VIP@Example.com '), {
    customer_email: 'vip@example.com',
    displayLabel: 'vip@example.com',
  })
  assert.deepEqual(buildCustomerLookupQuery(' cus_01ABC '), {
    customer_id: 'cus_01ABC',
    displayLabel: 'cus_01ABC',
  })
  assert.equal(buildCustomerLookupQuery('   '), null)

  // Spec summary
  assert.equal(
    summarizeSpecs({ metal_type: '18K Gold', main_stone: '2ct Oval', note: 'Rush' }),
    '材质：18K Gold · 主石：2ct Oval · 备注：Rush'
  )

  // Currency code formatting & card expiry checks
  assert.equal(formatCurrencyCode('eur'), 'EUR')
  assert.equal(formatCurrencyCode(undefined), 'USD')

  const now = Date.parse('2026-06-01T12:00:00.000Z')
  assert.equal(isCardExpired('2026-06-01T11:59:59.000Z', now), true)
  assert.equal(isCardExpired('2026-06-01T12:00:01.000Z', now), false)
  assert.equal(
    getCardShareTarget(
      {
        effective_status: 'open',
        payment_url: 'https://shop.example/custom-payment-cards/tok',
        expires_at: '2026-06-01T11:59:59.000Z',
      },
      now
    ),
    null
  )
  assert.deepEqual(
    getCardShareTarget(
      {
        effective_status: 'open',
        payment_url: 'https://shop.example/custom-payment-cards/tok',
        expires_at: '2026-06-01T12:05:00.000Z',
      },
      now
    ),
    { url: 'https://shop.example/custom-payment-cards/tok', isFullUrl: true }
  )
})

test('pending finance operation storage and idempotency retention policy work cleanly', () => {
  const store = new Map<string, string>()
  const mockStorage = {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(k: string) {
      return store.get(k) ?? null
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null
    },
    removeItem(k: string) {
      store.delete(k)
    },
    setItem(k: string, v: string) {
      store.set(k, v)
    },
  } as Storage

  const savedOk = savePendingFinanceOp(
    {
      op: 'record_payment',
      target_id: 'co_123',
      idempotency_key: 'pay_fin_abc',
      amount_major: '500.00',
      summary: '定制单 CO-1 录款 $500.00',
      saved_at: '2026-06-01T12:00:00.000Z',
    },
    mockStorage
  )
  assert.equal(savedOk, true)

  const loaded = loadPendingFinanceOp('record_payment', 'co_123', mockStorage)
  assert.equal(loaded?.idempotency_key, 'pay_fin_abc')
  assert.equal(loadPendingFinanceOp('order_refund', 'co_123', mockStorage), null)

  // Pending refund receipt persistence retains status, refund_id, and refund_no
  const savedPendingRefund = savePendingFinanceOp(
    {
      op: 'order_refund',
      target_id: 'co_123',
      idempotency_key: 'rf_ord_xyz',
      amount_major: '200.00',
      tranche_id: 'tr_1',
      reason: 'Customer partial refund',
      status: 'pending',
      refund_id: 'crf_01',
      refund_no: 'RF-2026-0001',
      summary: '定制单 CO-1 退款 $200.00',
      saved_at: '2026-06-01T12:05:00.000Z',
    },
    mockStorage
  )
  assert.equal(savedPendingRefund, true)
  const loadedPendingRefund = loadPendingFinanceOp('order_refund', 'co_123', mockStorage)
  assert.equal(loadedPendingRefund?.status, 'pending')
  assert.equal(loadedPendingRefund?.refund_id, 'crf_01')
  assert.equal(loadedPendingRefund?.refund_no, 'RF-2026-0001')
  assert.equal(loadedPendingRefund?.idempotency_key, 'rf_ord_xyz')

  // Storage failure / unavailable storage returns false instead of failing silently
  const throwingStorage = {
    ...mockStorage,
    setItem() {
      throw new Error('QuotaExceededError')
    },
  } as Storage
  assert.equal(
    savePendingFinanceOp(
      {
        op: 'record_payment',
        target_id: 'co_456',
        idempotency_key: 'pay_fin_def',
        amount_major: '100.00',
        summary: 'test',
        saved_at: '2026-06-01T12:00:00.000Z',
      },
      throwingStorage
    ),
    false
  )
  assert.equal(
    savePendingFinanceOp(
      {
        op: 'record_payment',
        target_id: 'co_456',
        idempotency_key: 'pay_fin_def',
        amount_major: '100.00',
        summary: 'test',
        saved_at: '2026-06-01T12:00:00.000Z',
      },
      null
    ),
    false
  )

  clearPendingFinanceOp('record_payment', 'co_123', mockStorage)
  assert.equal(loadPendingFinanceOp('record_payment', 'co_123', mockStorage), null)

  // Fresh submission (isRestored = false): retain on unknown network/5xx/timeout/reconciliation; clear on definite 4xx
  assert.equal(shouldKeepPendingIdempotencyKey(new TypeError('Failed to fetch')), true)
  assert.equal(shouldKeepPendingIdempotencyKey(new CustomOrderApiError(502, 'BAD_GATEWAY')), true)
  assert.equal(shouldKeepPendingIdempotencyKey(new CustomOrderApiError(408, 'TIMEOUT')), true)
  assert.equal(shouldKeepPendingIdempotencyKey(new CustomOrderApiError(429, 'RATE_LIMITED')), true)
  assert.equal(
    shouldKeepPendingIdempotencyKey(
      new CustomOrderApiError(409, 'REFUND_RECONCILIATION_REQUIRED')
    ),
    true
  )
  assert.equal(
    shouldKeepPendingIdempotencyKey(new CustomOrderApiError(409, 'PAYMENT_CONFLICT'), {
      isRestored: false,
    }),
    false
  )
  assert.equal(
    shouldKeepPendingIdempotencyKey(new CustomOrderApiError(422, 'INVALID_AMOUNT_CENTS'), {
      isRestored: false,
    }),
    false
  )
  assert.equal(shouldKeepPendingIdempotencyKey(new CustomOrderApiError(403, 'FORBIDDEN')), false)

  // Restored pending operation (isRestored = true): always retain key on 4xx (409/422/etc.)
  assert.equal(
    shouldKeepPendingIdempotencyKey(new CustomOrderApiError(409, 'PAYMENT_CONFLICT'), {
      isRestored: true,
    }),
    true
  )
  assert.equal(
    shouldKeepPendingIdempotencyKey(new CustomOrderApiError(422, 'INVALID_PAYMENT_REFERENCE'), {
      isRestored: true,
    }),
    true
  )
  assert.equal(
    shouldKeepPendingIdempotencyKey(new CustomOrderApiError(422, 'INVALID_REFUND_AMOUNT'), {
      isRestored: true,
    }),
    true
  )

  // Refund receipt status policy: retain on pending, clear only on terminal succeeded / failed
  assert.equal(shouldKeepPendingIdempotencyKey(null, { receiptStatus: 'pending' }), true)
  assert.equal(shouldKeepPendingIdempotencyKey(null, { receiptStatus: 'succeeded' }), false)
  assert.equal(shouldKeepPendingIdempotencyKey(null, { receiptStatus: 'failed' }), false)
})

test('matchesOrderLookup, getTrancheRefundSummary, and custom_payment_card.settled label match backend contract', () => {
  const order = { id: 'co_01ABC123', order_no: 'CO_2026_0088' }
  assert.equal(matchesOrderLookup(order, 'co_01ABC123'), true)
  assert.equal(matchesOrderLookup(order, '  CO_2026_0088  '), true)
  assert.equal(matchesOrderLookup(order, 'co_2026_0088'), true)
  assert.equal(matchesOrderLookup(order, 'CO_01ABC123'), false)
  assert.equal(matchesOrderLookup(order, 'co_OTHER'), false)
  assert.equal(matchesOrderLookup(order, '   '), false)

  // Tranche refund summary uses server-provided fields when available and computes fallback cleanly
  assert.deepEqual(
    getTrancheRefundSummary({
      amount_cents: 100000,
      refunded_cents: 25000,
      pending_refund_cents: 15000,
      refundable_cents: 60000,
    }),
    {
      amount_cents: 100000,
      refunded_cents: 25000,
      pending_refund_cents: 15000,
      refundable_cents: 60000,
    }
  )
  assert.deepEqual(
    getTrancheRefundSummary({
      amount_cents: 50000,
      refunded_cents: 30000,
      pending_refund_cents: 25000,
    }),
    {
      amount_cents: 50000,
      refunded_cents: 30000,
      pending_refund_cents: 25000,
      refundable_cents: 0,
    }
  )
  assert.deepEqual(
    getTrancheRefundSummary({
      amount_cents: 50000,
    }),
    {
      amount_cents: 50000,
      refunded_cents: 0,
      pending_refund_cents: 0,
      refundable_cents: 50000,
    }
  )

  // Outbox event type label includes custom_payment_card.settled
  assert.equal(getEventTypeLabel('custom_payment_card.settled'), '聚合支付卡片结清')
})

test('Closure Pack B: shipped status, 3-channel outbox helpers, artifact review helpers, and new error codes', () => {
  // Shipped & completed status labels
  assert.deepEqual(
    getOrderStatusMeta({ status: 'shipped', current_stage: 4, stage_started: true }),
    { label: '已发货', color: 'purple' }
  )
  assert.deepEqual(
    getOrderStatusMeta({ status: 'completed', current_stage: 4, stage_started: true }),
    { label: '已完结', color: 'green' }
  )

  // Three-channel outbox labels & badge colors
  assert.deepEqual(getOutboxChannelMeta('webhook'), { label: 'Webhook', color: 'blue' })
  assert.deepEqual(getOutboxChannelMeta('amqp'), { label: '阿里云 RabbitMQ', color: 'purple' })
  assert.deepEqual(getOutboxChannelMeta('customer_email'), {
    label: '客户收款邮件',
    color: 'green',
  })
  assert.equal(getOutboxChannelLabel('webhook'), 'Webhook')
  assert.equal(getOutboxChannelLabel('amqp'), '阿里云 RabbitMQ')
  assert.equal(getOutboxChannelLabel('customer_email'), '客户收款邮件')

  // New outbox event type labels
  assert.equal(getEventTypeLabel('custom_order.shipped'), '订单已发货')
  assert.equal(getEventTypeLabel('custom_order.completed'), '订单已完结')
  assert.equal(getEventTypeLabel('custom_order.artifact_reviewed'), '交付物审阅确认')
  assert.equal(getEventTypeLabel('custom_order.stage_advanced'), '履约阶段推进')

  // New fulfillment & review error code mappings
  assert.match(mapApiErrorMessage('ORDER_NOT_READY_TO_SHIP'), /第 4 阶待发货/)
  assert.match(mapApiErrorMessage('ORDER_ALREADY_SHIPPED'), /已登记发货/)
  assert.match(mapApiErrorMessage('ORDER_NOT_SHIPPED'), /仅已发货状态/)
  assert.match(mapApiErrorMessage('ORDER_ALREADY_COMPLETED'), /已完结/)
  assert.match(mapApiErrorMessage('ORDER_NOT_REVIEWABLE'), /活跃在制状态/)
  assert.match(mapApiErrorMessage('ARTIFACT_ALREADY_REVIEWED'), /已有审阅结论/)
  assert.match(mapApiErrorMessage('INVALID_SHIPMENT'), /承运商/)

  // Artifact review status & channel helpers
  assert.equal(
    resolveArtifactReviewStatus({
      review_status: 'pending_review',
      customer_confirmed_at: null,
      review_json: null,
    }),
    'pending_review'
  )
  assert.deepEqual(
    getArtifactReviewStatusMeta({
      review_status: 'approved',
      customer_confirmed_at: '2026-12-10T10:00:00.000Z',
      review_json: null,
    }),
    { label: '已确认', color: 'green' }
  )
  assert.deepEqual(
    getArtifactReviewStatusMeta({
      review_status: 'revision_requested',
      customer_confirmed_at: null,
      review_json: null,
    }),
    { label: '需修改', color: 'red' }
  )
  assert.equal(getArtifactReviewChannelLabel('customer_self'), '客户自助')
  assert.equal(getArtifactReviewChannelLabel('staff_proxy'), '员工代确认')

  // toSafeHttpUrl rejects embedded credentials as well as unsafe protocols
  assert.equal(toSafeHttpUrl('https://user:pass@tracking.example.com/123'), null)
  assert.equal(toSafeHttpUrl('https://user@tracking.example.com/123'), null)
  assert.equal(
    toSafeHttpUrl('https://www.dhl.com/global-en/home/tracking.html?tracking-id=12345'),
    'https://www.dhl.com/global-en/home/tracking.html?tracking-id=12345'
  )
})
