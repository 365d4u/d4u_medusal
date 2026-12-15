import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyDraftReferencePricingSuggestion,
  buildProductPricingFormState,
  classifyReferenceCatalogError,
  classifyReferenceSpecError,
  formatCentsForPricingInput,
  formatProductSpecShortSummary,
  getProductPricingGuidanceExamples,
  getReferenceCatalogErrorMessage,
  getReferenceSpecErrorMessage,
  resolveDraftReferencePricingSuggestion,
  validateAndBuildProductPricingPayload,
} from '../src/admin/lib/custom-product-pricing'
import {
  CustomOrderApiError,
  buildCustomerLookupQuery,
  buildPaymentCardSharePath,
  clearPendingFinanceOp,
  customOrdersApi,
  findOpenPaymentCardAcrossPages,
  formatCentsToMajor,
  formatCurrencyCode,
  formatMoney,
  formatSignedDeltaMoney,
  getArtifactKindLabel,
  getArtifactReviewChannelLabel,
  getArtifactReviewStatusMeta,
  getCardShareTarget,
  getEffectiveTrancheRefundableCents,
  getEventTypeLabel,
  getOrderRefundableCents,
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
  resolveOrderShipmentGate,
  savePendingFinanceOp,
  shouldApplyOrderDetailSnapshot,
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
      payment_url: 'https://shop.example/pay/tok',
      share_path: '/pay/tok',
    }),
    { url: 'https://shop.example/pay/tok', isFullUrl: true }
  )
  assert.deepEqual(
    getCardShareTarget({
      effective_status: 'open',
      share_path: '/pay/tok',
    }),
    { url: '/pay/tok', isFullUrl: false }
  )
  assert.equal(
    getCardShareTarget({
      effective_status: 'expired',
      share_path: '/pay/tok',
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
        payment_url: 'https://shop.example/pay/tok',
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
        payment_url: 'https://shop.example/pay/tok',
        expires_at: '2026-06-01T12:05:00.000Z',
      },
      now
    ),
    { url: 'https://shop.example/pay/tok', isFullUrl: true }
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

test('Closure Pack A+B sync: FINAL_PAYMENT_REQUIRED_BEFORE_SHIP, ORDER_SHIPPED, refund caps, shipment gate, and monotonic detail snapshots', () => {
  assert.match(
    mapApiErrorMessage('FINAL_PAYMENT_REQUIRED_BEFORE_SHIP'),
    /未结清尾款.*续签第 4 阶发货特批/
  )
  assert.match(
    mapApiErrorMessage('COMBINED_PAYMENT_CONFLICT', undefined, 409, [
      { custom_order_id: 'co_shipped', reason: 'ORDER_SHIPPED' },
    ]),
    /该定制单已发货，不可再收款/
  )

  // Order-level refundable cap prefers authoritative server value and computes consistent fallbacks
  const baseOrder = {
    id: 'co_ref_1',
    order_no: 'CO_2026_0901',
    status: 'cancelled' as const,
    paid_total_cents: 100000,
    refunded_total_cents: 20000,
    current_stage: 2 as const,
    stage_started: true,
  }
  const baseCancellation = {
    custom_order_id: 'co_ref_1',
    total_paid_cents: 80000,
    highest_started_stage_no: 2 as const,
    highest_started_stage_code: '3d_design',
    highest_started_stage_threshold_cents: 40000,
    reference_consumed_cents: 40000,
    reference_refundable_cents: 40000,
    approved_refund_cents: 50000,
    final_retained_cents: 30000,
    is_finance_override: false,
    refunded_at_cancellation_cents: 20000,
  }
  const capturedTranche = {
    id: 'tr_1',
    status: 'captured',
    amount_cents: 100000,
    refunded_cents: 20000,
    pending_refund_cents: 10000,
    refundable_cents: 70000,
  }

  assert.equal(
    getOrderRefundableCents({
      order_refundable_cents: 35000,
      order: baseOrder as never,
      payments: [capturedTranche as never],
      cancellation_preview: baseCancellation,
    }),
    35000
  )
  // Fallback: lifetime approved cap = min(100000, 20000 + 50000) = 70000; minus refunded(20000) & pending(10000) = 40000
  assert.equal(
    getOrderRefundableCents({
      order: baseOrder as never,
      payments: [capturedTranche as never],
      cancellation_preview: baseCancellation,
    }),
    40000
  )

  // Effective tranche refundable prefers authoritative effective_refundable_cents, else min(tranche, order)
  assert.equal(
    getEffectiveTrancheRefundableCents(
      { ...capturedTranche, effective_refundable_cents: 35000 },
      70000
    ),
    35000
  )
  assert.equal(getEffectiveTrancheRefundableCents(capturedTranche, 40000), 40000)
  assert.equal(getEffectiveTrancheRefundableCents(capturedTranche, 90000), 70000)
  assert.equal(getEffectiveTrancheRefundableCents(capturedTranche), 70000)
  assert.equal(getEffectiveTrancheRefundableCents(capturedTranche, 0), 0)

  // Authoritative shipment gate respects backend can_ship and ship_blocked_reason
  assert.deepEqual(
    resolveOrderShipmentGate({
      can_ship: false,
      ship_blocked_reason: 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP',
      order: { status: 'active', stage_started: true, current_stage: 4 } as never,
      progress: { can_ship: false, ship_blocked_reason: 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP' } as never,
    }),
    {
      isReadyToShipStage: true,
      canShip: false,
      blockedReason: 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP',
      isBlockedByFinalPayment: true,
    }
  )
  assert.deepEqual(
    resolveOrderShipmentGate({
      can_ship: true,
      ship_blocked_reason: null,
      order: { status: 'active', stage_started: true, current_stage: 4 } as never,
      progress: { can_ship: true, ship_blocked_reason: null } as never,
    }),
    {
      isReadyToShipStage: true,
      canShip: true,
      blockedReason: null,
      isBlockedByFinalPayment: false,
    }
  )
  assert.deepEqual(
    resolveOrderShipmentGate({
      can_ship: false,
      ship_blocked_reason: 'ORDER_NOT_READY_TO_SHIP',
      order: { status: 'active', stage_started: true, current_stage: 3 } as never,
      progress: { can_ship: false, ship_blocked_reason: 'ORDER_NOT_READY_TO_SHIP' } as never,
    }),
    {
      isReadyToShipStage: false,
      canShip: false,
      blockedReason: 'ORDER_NOT_READY_TO_SHIP',
      isBlockedByFinalPayment: false,
    }
  )

  // Monotonic detail snapshot guard rejects older versions for the same order
  assert.equal(shouldApplyOrderDetailSnapshot(null, { id: 'co_1', version: 1 }), true)
  assert.equal(
    shouldApplyOrderDetailSnapshot({ id: 'co_1', version: 4 }, { id: 'co_1', version: 3 }),
    false
  )
  assert.equal(
    shouldApplyOrderDetailSnapshot({ id: 'co_1', version: 4 }, { id: 'co_1', version: 4 }),
    true
  )
  assert.equal(
    shouldApplyOrderDetailSnapshot({ id: 'co_1', version: 4 }, { id: 'co_1', version: 5 }),
    true
  )
  assert.equal(
    shouldApplyOrderDetailSnapshot({ id: 'co_1', version: 4 }, { id: 'co_2', version: 1 }),
    true
  )
})

test('Phase 4A: top-level /admin/payment-cards endpoints, /pay/<token> share target, and CRM error codes', async () => {
  // Share path builder strictly uses /pay/<token>
  assert.equal(buildPaymentCardSharePath('tok_abc 123'), '/pay/tok_abc%20123')
  assert.equal(buildPaymentCardSharePath('tok_clean_999'), '/pay/tok_clean_999')
  assert.equal(buildPaymentCardSharePath('   '), '')

  // getCardShareTarget prioritizes payment_url -> share_path -> /pay/<access_token> (with optional origin)
  assert.deepEqual(
    getCardShareTarget({
      effective_status: 'open',
      access_token: 'tok_open_123',
    }),
    { url: '/pay/tok_open_123', isFullUrl: false }
  )
  assert.deepEqual(
    getCardShareTarget(
      {
        effective_status: 'open',
        access_token: 'tok_open_123',
      },
      Date.now(),
      'https://studio.365d4u.com/'
    ),
    { url: 'https://studio.365d4u.com/pay/tok_open_123', isFullUrl: true }
  )
  assert.equal(
    getCardShareTarget({
      effective_status: 'paid',
      access_token: 'tok_paid_123',
      share_path: '/pay/tok_paid_123',
    }),
    null
  )

  // Phase 4A CRM & payment reference error mappings
  assert.match(mapApiErrorMessage('CRM_CONTACT_CUSTOMER_MISMATCH'), /CRM 联系人已绑定其他客户/)
  assert.match(mapApiErrorMessage('CRM_SCOPE_FORBIDDEN'), /CRM 集成凭证权限不足/)
  assert.match(mapApiErrorMessage('CRM_UNAUTHORIZED'), /CRM 集成凭证无效/)
  assert.match(mapApiErrorMessage('INVALID_PAYMENT_REFERENCE'), /外部交易号无效|已绑定的支付网关会话/)

  // Verify top-level /admin/payment-cards endpoints via mocked global fetch
  const requests: Array<{ url: string; method?: string; body?: string }> = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: String(input),
      method: init?.method,
      body: typeof init?.body === 'string' ? init.body : undefined,
    })
    return new Response(JSON.stringify({ payment_cards: [], count: 0, limit: 20, offset: 0 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch

  try {
    await customOrdersApi.listPaymentCards({ customer_email: 'vip@example.com', status: 'open' })
    await customOrdersApi.createPaymentCard({
      customer_email: 'vip@example.com',
      items: [
        {
          target_type: 'custom_draft',
          custom_order_id: 'co_1',
          suggested_amount_cents: 50000,
          item_kind: 'new_draft_deposit',
          allow_customer_deselect: true,
        },
      ],
    })
    await customOrdersApi.cancelPaymentCard('cc_123')
    await customOrdersApi.settlePaymentCard('cc_123', {
      payment_provider: 'manual_recorded',
      payment_method: 'cash',
      idempotency_key: 'idem_card_cash_1',
      note: 'In-store cash settlement',
    })
  } finally {
    globalThis.fetch = originalFetch
  }

  assert.equal(requests[0].url, '/admin/payment-cards?customer_email=vip%40example.com&status=open')
  assert.equal(requests[0].method, 'GET')
  assert.equal(requests[1].url, '/admin/payment-cards')
  assert.equal(requests[1].method, 'POST')
  const item = JSON.parse(requests[1].body!).items[0]
  assert.equal(item.allow_customer_deselect, true)
  assert.equal('allow_amount_edit' in item, false)
  assert.equal(requests[2].url, '/admin/payment-cards/cc_123/cancel')
  assert.equal(requests[2].method, 'POST')
  assert.equal(requests[3].url, '/admin/payment-cards/cc_123/payments')
  assert.equal(requests[3].method, 'POST')
  for (const req of requests) {
    assert.equal(req.url.startsWith('/admin/payment-cards'), true)
  }
})

test('findOpenPaymentCardAcrossPages paginates beyond 100 open cards, safely skips on truncation, and respects stale-request abort', async () => {
  const makeCard = (id: string) =>
    ({
      id,
      card_no: `CPC_${id}`,
      effective_status: 'open',
      status: 'open',
      currency_code: 'usd',
      total_amount_cents: 50000,
    }) as never

  // 1. Target card on page 2 when customer has >100 open cards (count = 135)
  const visitedOffsets1: number[] = []
  const foundOnPage2 = await findOpenPaymentCardAcrossPages(
    async ({ limit, offset }) => {
      visitedOffsets1.push(offset)
      if (offset === 0) {
        return {
          payment_cards: Array.from({ length: limit }, (_, idx) => makeCard(`cc_${idx}`)),
          count: 135,
          limit,
          offset,
        }
      }
      return {
        payment_cards: Array.from({ length: 35 }, (_, idx) => makeCard(`cc_${100 + idx}`)),
        count: 135,
        limit,
        offset,
      }
    },
    'cc_128'
  )
  assert.deepEqual(visitedOffsets1, [0, 100])
  assert.equal(foundOnPage2?.status, 'found')
  if (foundOnPage2?.status === 'found') {
    assert.equal(foundOnPage2.card.id, 'cc_128')
  }

  // 2. Target card genuinely absent across all 135 open cards -> returns not_found
  const visitedOffsets2: number[] = []
  const absentAfterAllPages = await findOpenPaymentCardAcrossPages(
    async ({ limit, offset }) => {
      visitedOffsets2.push(offset)
      const remaining = Math.max(0, 135 - offset)
      const size = Math.min(limit, remaining)
      return {
        payment_cards: Array.from({ length: size }, (_, idx) => makeCard(`cc_${offset + idx}`)),
        count: 135,
        limit,
        offset,
      }
    },
    'cc_closed_999'
  )
  assert.deepEqual(visitedOffsets2, [0, 100])
  assert.deepEqual(absentAfterAllPages, { status: 'not_found' })

  // 3. Open cards exceed maxPages cap (count = 650 > 500) -> returns truncated so banner is NEVER falsely cleared
  const visitedOffsets3: number[] = []
  const truncatedRes = await findOpenPaymentCardAcrossPages(
    async ({ limit, offset }) => {
      visitedOffsets3.push(offset)
      return {
        payment_cards: Array.from({ length: limit }, (_, idx) => makeCard(`cc_${offset + idx}`)),
        count: 650,
        limit,
        offset,
      }
    },
    'cc_620',
    { pageSize: 100, maxPages: 5 }
  )
  assert.deepEqual(visitedOffsets3, [0, 100, 200, 300, 400])
  assert.deepEqual(truncatedRes, { status: 'truncated' })

  // 4. Stale cardsSeq / customer switch abort stops pagination immediately and returns null
  let currentSeq = 1
  const reqSeq = 1
  const visitedOffsets4: number[] = []
  const abortedRes = await findOpenPaymentCardAcrossPages(
    async ({ limit, offset }) => {
      visitedOffsets4.push(offset)
      currentSeq = 2 // Simulate newer cards request or customer switch arriving mid-flight
      return {
        payment_cards: Array.from({ length: limit }, (_, idx) => makeCard(`cc_${offset + idx}`)),
        count: 250,
        limit,
        offset,
      }
    },
    'cc_220',
    { shouldAbort: () => reqSeq !== currentSeq }
  )
  assert.deepEqual(visitedOffsets4, [0])
  assert.equal(abortedRes, null)
})

test('validateAndBuildProductPricingPayload covers all 4 quote combinations, standard reset, exact cents, and error bounds', () => {
  // 1. Range + deposit + note with fractional cents
  const rangeRes = validateAndBuildProductPricingPayload(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '100',
      estimated_min_major: '950.50',
      estimated_max_major: '1,500',
      estimated_price_note: '  Final quote depends on stone size & gold karat  ',
      self_serve_deposit_enabled: false,
    },
    'en'
  )
  assert.equal(rangeRes.valid, true)
  assert.deepEqual(rangeRes.payload, {
    pricing_mode: 'custom_quote',
    currency_code: 'usd',
    deposit_cents: 10000,
    estimated_total_min_cents: 95050,
    estimated_total_max_cents: 150000,
    estimated_price_note: 'Final quote depends on stone size & gold karat',
    self_serve_deposit_enabled: false,
  })
  assert.equal(rangeRes.display?.kind, 'range')
  assert.equal(rangeRes.display?.primary_label, 'Est. $950.50 – $1,500')
  assert.equal(rangeRes.display?.deposit_label, 'Start with $100 Deposit')

  // 2. Single estimate via min-only, max-only, or equal values
  for (const [minVal, maxVal] of [
    ['1200', ''],
    ['', '1200'],
    ['1200', '1200'],
  ]) {
    const singleRes = validateAndBuildProductPricingPayload(
      {
        pricing_mode: 'custom_quote',
        currency_code: 'usd',
        deposit_major: '',
        estimated_min_major: minVal,
        estimated_max_major: maxVal,
        estimated_price_note: '',
        self_serve_deposit_enabled: false,
      },
      'en'
    )
    assert.equal(singleRes.valid, true)
    assert.equal(singleRes.payload?.estimated_total_min_cents, 120000)
    assert.equal(singleRes.payload?.estimated_total_max_cents, 120000)
    assert.equal(singleRes.display?.kind, 'single')
    assert.equal(singleRes.display?.primary_label, 'Est. $1,200')
  }

  // 3. Deposit-only & quote-only
  const depOnly = validateAndBuildProductPricingPayload(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '50',
      estimated_min_major: '',
      estimated_max_major: '',
      estimated_price_note: '',
      self_serve_deposit_enabled: false,
    },
    'en'
  )
  assert.equal(depOnly.valid, true)
  assert.equal(depOnly.display?.kind, 'deposit_only')
  assert.equal(depOnly.display?.card_secondary_label, 'Start with $50 deposit')

  const quoteOnly = validateAndBuildProductPricingPayload(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '',
      estimated_min_major: '',
      estimated_max_major: '',
      estimated_price_note: '',
      self_serve_deposit_enabled: false,
    },
    'en'
  )
  assert.equal(quoteOnly.valid, true)
  assert.equal(quoteOnly.display?.kind, 'quote_only')
  assert.equal(quoteOnly.display?.primary_label, 'Custom Quote')

  // 4. Switching back to standard clears custom quote fields & forces self_serve_deposit_enabled=false
  const stdRes = validateAndBuildProductPricingPayload(
    {
      pricing_mode: 'standard',
      currency_code: 'usd',
      deposit_major: '100',
      estimated_min_major: '950',
      estimated_max_major: '1500',
      estimated_price_note: 'old note',
      self_serve_deposit_enabled: true,
    },
    'en'
  )
  assert.equal(stdRes.valid, true)
  assert.equal(stdRes.display, null)
  assert.deepEqual(stdRes.payload, {
    pricing_mode: 'standard',
    currency_code: 'usd',
    deposit_cents: null,
    estimated_total_min_cents: null,
    estimated_total_max_cents: null,
    estimated_price_note: null,
    self_serve_deposit_enabled: false,
  })

  // 5. Validation failures: negative, min > max, deposit > min, note > 240 Unicode code points
  const negRes = validateAndBuildProductPricingPayload(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '-10',
      estimated_min_major: '0',
      estimated_max_major: 'abc',
      estimated_price_note: '💎'.repeat(241),
      self_serve_deposit_enabled: false,
    },
    'en'
  )
  assert.equal(negRes.valid, false)
  assert.ok(negRes.errors.deposit)
  assert.ok(negRes.errors.estimated_min)
  assert.ok(negRes.errors.estimated_max)
  assert.ok(negRes.errors.note)

  const minGtMax = validateAndBuildProductPricingPayload(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '100',
      estimated_min_major: '1500',
      estimated_max_major: '950',
      estimated_price_note: '',
      self_serve_deposit_enabled: false,
    },
    'en'
  )
  assert.equal(minGtMax.valid, false)
  assert.ok(minGtMax.errors.range)

  const depGtMin = validateAndBuildProductPricingPayload(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '500',
      estimated_min_major: '400',
      estimated_max_major: '800',
      estimated_price_note: '',
      self_serve_deposit_enabled: false,
    },
    'en'
  )
  assert.equal(depGtMin.valid, false)
  assert.ok(depGtMin.errors.deposit_exceeds_min)

  // Formatting cents back to editable strings
  assert.equal(formatCentsForPricingInput(10000), '100')
  assert.equal(formatCentsForPricingInput(95050), '950.50')
  assert.equal(formatCentsForPricingInput(null), '')
  const built = buildProductPricingFormState(rangeRes.payload!)
  assert.equal(built.deposit_major, '100')
  assert.equal(built.estimated_min_major, '950.50')
  assert.equal(built.estimated_max_major, '1500')
})

test('resolveDraftReferencePricingSuggestion and applyDraftReferencePricingSuggestion preserve manual staff edits', () => {
  const singleSuggestion = resolveDraftReferencePricingSuggestion({
    pricing_mode: 'custom_quote',
    currency_code: 'usd',
    deposit_cents: 15000,
    estimated_total_min_cents: 120000,
    estimated_total_max_cents: 120000,
    estimated_price_note: null,
    self_serve_deposit_enabled: false,
  })
  assert.equal(singleSuggestion.singleEstimateCents, 120000)
  assert.equal(singleSuggestion.rangeMinCents, null)

  const appliedSingle = applyDraftReferencePricingSuggestion(
    {
      depositValue: '',
      depositTouched: false,
      productTotalValue: '',
      productTotalTouched: false,
    },
    singleSuggestion
  )
  assert.deepEqual(appliedSingle, {
    nextDepositValue: '150.00',
    depositAutoFilled: true,
    nextProductTotalValue: '1200.00',
    productTotalAutoFilled: true,
  })

  // Switching to a range product while untouched updates deposit and clears guessed single total
  const rangeSuggestion = resolveDraftReferencePricingSuggestion({
    pricing_mode: 'custom_quote',
    currency_code: 'usd',
    deposit_cents: 10000,
    estimated_total_min_cents: 95000,
    estimated_total_max_cents: 150000,
    estimated_price_note: 'Depends on gold karat',
    self_serve_deposit_enabled: false,
  })
  assert.equal(rangeSuggestion.singleEstimateCents, null)
  assert.equal(rangeSuggestion.rangeMinCents, 95000)
  assert.equal(rangeSuggestion.rangeMaxCents, 150000)

  const switchedUntouched = applyDraftReferencePricingSuggestion(
    {
      depositValue: '150.00',
      depositTouched: false,
      productTotalValue: '1200.00',
      productTotalTouched: false,
    },
    rangeSuggestion
  )
  assert.deepEqual(switchedUntouched, {
    nextDepositValue: '100.00',
    depositAutoFilled: true,
    nextProductTotalValue: '',
    productTotalAutoFilled: false,
  })

  // Staff manual edits are never clobbered when switching reference products
  const switchedManual = applyDraftReferencePricingSuggestion(
    {
      depositValue: '250.00',
      depositTouched: true,
      productTotalValue: '1880.00',
      productTotalTouched: true,
    },
    singleSuggestion
  )
  assert.deepEqual(switchedManual, {
    nextDepositValue: '250.00',
    depositAutoFilled: false,
    nextProductTotalValue: '1880.00',
    productTotalAutoFilled: false,
  })

  // Currency mismatch (EUR spec vs USD draft) must NEVER auto-fill and must clear old auto-filled values while keeping manual edits
  const eurSuggestion = resolveDraftReferencePricingSuggestion(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'eur',
      deposit_cents: 15000,
      estimated_total_min_cents: 120000,
      estimated_total_max_cents: 120000,
      estimated_price_note: null,
      self_serve_deposit_enabled: false,
    },
    null,
    'usd'
  )
  assert.equal(eurSuggestion.currencyMismatch, true)
  assert.equal(eurSuggestion.currencyCode, 'eur')
  assert.equal(eurSuggestion.targetCurrencyCode, 'usd')
  assert.deepEqual(
    applyDraftReferencePricingSuggestion(
      {
        depositValue: '100.00',
        depositTouched: false,
        productTotalValue: '950.00',
        productTotalTouched: false,
      },
      eurSuggestion
    ),
    {
      nextDepositValue: '',
      depositAutoFilled: false,
      nextProductTotalValue: '',
      productTotalAutoFilled: false,
    }
  )
  assert.deepEqual(
    applyDraftReferencePricingSuggestion(
      {
        depositValue: '200.00',
        depositTouched: true,
        productTotalValue: '1400.00',
        productTotalTouched: true,
      },
      eurSuggestion
    ),
    {
      nextDepositValue: '200.00',
      depositAutoFilled: false,
      nextProductTotalValue: '1400.00',
      productTotalAutoFilled: false,
    }
  )

  // Non-USD widget validation messages cite actual currency code (EUR, never USD)
  const eurInvalid = validateAndBuildProductPricingPayload(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'eur',
      deposit_major: '-5',
      estimated_min_major: '0',
      estimated_max_major: 'abc',
      estimated_price_note: '',
      self_serve_deposit_enabled: false,
    },
    'en'
  )
  assert.equal(eurInvalid.valid, false)
  assert.match(eurInvalid.errors.deposit ?? '', /\bEUR\b/)
  assert.doesNotMatch(eurInvalid.errors.deposit ?? '', /\bUSD\b/)

  // Localized CS dropdown summary avoids English leakage in zhCN
  const rangeSpec = {
    pricing_mode: 'custom_quote' as const,
    currency_code: 'usd',
    deposit_cents: 10000,
    estimated_total_min_cents: 95000,
    estimated_total_max_cents: 150000,
    estimated_price_note: null,
    self_serve_deposit_enabled: false,
  }
  assert.equal(formatProductSpecShortSummary(rangeSpec, 'en'), 'Est. $950 – $1,500 · $100 deposit')
  assert.equal(formatProductSpecShortSummary(rangeSpec, 'zhCN'), '预估 $950 – $1,500 · 定金 $100')
  assert.equal(
    formatProductSpecShortSummary({ ...rangeSpec, deposit_cents: null, estimated_total_max_cents: 95000 }, 'zhCN'),
    '预估 $950'
  )
  assert.equal(
    formatProductSpecShortSummary(
      { ...rangeSpec, estimated_total_min_cents: null, estimated_total_max_cents: null },
      'zhCN'
    ),
    '定金 $100'
  )
  assert.equal(
    formatProductSpecShortSummary(
      { ...rangeSpec, deposit_cents: null, estimated_total_min_cents: null, estimated_total_max_cents: null },
      'zhCN'
    ),
    '非标定制报价'
  )

  // Dynamic currency guidance examples format according to active currency
  assert.deepEqual(getProductPricingGuidanceExamples('usd'), {
    rangeExample: '$950 – $1,500',
    singleExample: '$1,200',
  })
  assert.deepEqual(getProductPricingGuidanceExamples('eur'), {
    rangeExample: '€950 – €1,500',
    singleExample: '€1,200',
  })

  // Reference catalog & spec error classifiers localize 503 IAM_UNAVAILABLE and network failures without English leakage in zhCN
  const iam503 = new CustomOrderApiError(503, 'IAM_UNAVAILABLE', 'IAM service unavailable')
  const netErr = new TypeError('Failed to fetch')
  assert.equal(classifyReferenceCatalogError(iam503), 'unavailable_503')
  assert.equal(classifyReferenceCatalogError(netErr), 'network')
  assert.equal(classifyReferenceSpecError(iam503), 'unavailable_503')
  assert.equal(classifyReferenceSpecError(netErr), 'network')
  assert.equal(classifyReferenceSpecError(new CustomOrderApiError(404, 'NOT_FOUND', 'Not found')), 'not_found')
  assert.equal(classifyReferenceSpecError(new CustomOrderApiError(403, 'FORBIDDEN', 'Forbidden')), 'forbidden')

  const zhCat503 = getReferenceCatalogErrorMessage('unavailable_503', 'zhCN')
  const zhSpec503 = getReferenceSpecErrorMessage('unavailable_503', 'zhCN')
  const zhSpecNet = getReferenceSpecErrorMessage('network', 'zhCN')
  assert.match(zhCat503, /503/)
  assert.match(zhSpec503, /503/)
  assert.doesNotMatch(zhCat503 + zhSpec503 + zhSpecNet, /IAM service unavailable|Failed to fetch/i)
})
