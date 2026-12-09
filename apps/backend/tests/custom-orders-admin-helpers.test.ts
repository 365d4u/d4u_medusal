import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCustomerLookupQuery,
  formatCentsToMajor,
  formatMoney,
  formatSignedDeltaMoney,
  getArtifactKindLabel,
  getCardShareTarget,
  getOrderStatusMeta,
  getOutboxStatusMeta,
  getPaymentCardStatusMeta,
  getPaymentIntentStatusMeta,
  getProviderLabel,
  getRefundStatusMeta,
  getRoleLabel,
  getStageLabel,
  isOutboxRetryable,
  mapApiErrorMessage,
  parseMajorToCents,
  summarizeSpecs,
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

  // Invalid inputs & boundary overflow
  assert.equal(parseMajorToCents(''), null)
  assert.equal(parseMajorToCents('-10.00'), null)
  assert.equal(parseMajorToCents('12.345'), null)
  assert.equal(parseMajorToCents('abc'), null)
  assert.equal(parseMajorToCents('1000000.01'), null)
  assert.equal(parseMajorToCents('9999999999999'), null)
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
})
