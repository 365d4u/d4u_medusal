import assert from 'node:assert/strict'
import test from 'node:test'

import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import { sanitizeReturnTo } from '../../src/lib/bff/cookies.ts'
import { isPaymentCardsWorkbenchEnabled } from '../../src/lib/feature-flags.ts'
import { resolveNavPermissions } from '../../src/lib/permissions.ts'
import { translateStaffPage } from '../../src/lib/phase3-api.ts'
import {
  billStatusTone,
  encodeBillQueryParam,
  extractAuditDiffEntries,
  formatAuditEventTitle,
  formatAuditFieldValue,
  formatBillMoneyOrDash,
  formatShanghaiDateTime,
  getAuthorizedBillSources,
  isInvoiceStatusChangeConflict,
  parseBillQueryParam,
  resolveEffectiveVisibleSources,
  toggleBillSelection,
  translateBillGateway,
  translateBillOrigin,
  translateBillRiskReason,
  translateBillStatus,
  translateBillTimeBasis,
  validateCustomDateRange,
} from '../../src/lib/payment-bills-helpers.ts'
import {
  resolveOrderPaymentBadge,
  resolveOrderRiskBadge,
  resolveUnifiedOrderBadge,
  type UnifiedOrderRow,
} from '../../src/lib/order-badge-helpers.ts'
import { PAYMENT_BILL_PDF_LIMIT, type PaymentBillRef } from '@d4u/contracts'

test('BFF proxy guard allows payment-bills and keeps invoices allowlisted while blocking traversal', () => {
  const listRes = validateAdminProxySegments(['payment-bills'])
  assert.equal(listRes.ok, true)
  if (listRes.ok) {
    assert.equal(listRes.prefix, 'payment-bills')
    assert.equal(listRes.adminPath, '/admin/payment-bills')
  }

  const detailRes = validateAdminProxySegments(['payment-bills', 'woo_legacy', 'woo_189760_tx1'])
  assert.equal(detailRes.ok, true)
  if (detailRes.ok) {
    assert.equal(detailRes.adminPath, '/admin/payment-bills/woo_legacy/woo_189760_tx1')
  }

  const pdfRes = validateAdminProxySegments(['payment-bills', 'pdf'])
  assert.equal(pdfRes.ok, true)

  const invoicesPolicyRes = validateAdminProxySegments(['invoices', '200027', 'payment-policy'])
  assert.equal(invoicesPolicyRes.ok, true)

  const traversal = validateAdminProxySegments(['payment-bills', '..', 'users'])
  assert.equal(traversal.ok, false)
})

test('isPaymentCardsWorkbenchEnabled defaults to false and respects env & runtime override', () => {
  const prev = process.env.NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH
  try {
    delete process.env.NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH
    assert.equal(isPaymentCardsWorkbenchEnabled(), false)
    assert.equal(isPaymentCardsWorkbenchEnabled(true), true)
    assert.equal(isPaymentCardsWorkbenchEnabled(false), false)

    process.env.NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH = 'true'
    assert.equal(isPaymentCardsWorkbenchEnabled(), true)
    assert.equal(isPaymentCardsWorkbenchEnabled(false), false)

    process.env.NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH = 'false'
    assert.equal(isPaymentCardsWorkbenchEnabled(), false)
  } finally {
    if (prev === undefined) delete process.env.NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH
    else process.env.NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH = prev
  }
})

test('resolveNavPermissions grants canAccessPaymentBills to super_admin, invoices, or orders staff', () => {
  const invoicesOnly = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['invoices'],
    create_invoices: false,
    manage_payment_limit: false,
  })
  assert.equal(invoicesOnly.canAccessPaymentBills, true)
  assert.equal(invoicesOnly.canCreateManualInvoices, false)

  const ordersOnly = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['orders'],
    create_invoices: false,
    manage_payment_limit: false,
  })
  assert.equal(ordersOnly.canAccessPaymentBills, true)

  const productsOnly = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['products'],
    create_invoices: false,
    manage_payment_limit: false,
  })
  assert.equal(productsOnly.canAccessPaymentBills, false)

  const disabled = resolveNavPermissions({
    enabled: false,
    super_admin: true,
    pages: ['invoices', 'orders'],
    create_invoices: true,
    manage_payment_limit: true,
  })
  assert.equal(disabled.canAccessPaymentBills, false)
})

test('Payment bills helpers format Shanghai times, preserve unknown risk reasons, and enforce PDF selection cap', () => {
  assert.equal(formatShanghaiDateTime(null, 'zh-CN'), '—')
  const shanghaiFormatted = formatShanghaiDateTime('2026-12-20T00:30:00.000Z', 'zh-CN')
  assert.ok(shanghaiFormatted.includes('2026/12/20') || shanghaiFormatted.includes('2026-12-20'))
  assert.ok(shanghaiFormatted.includes('08:30'), `Expected UTC+8 08:30, got ${shanghaiFormatted}`)

  assert.equal(translateBillOrigin('woo_migrated', 'zh-CN'), '老Woo迁移')
  assert.equal(translateBillOrigin('woo_legacy', 'zh-CN'), '老Woo回执')
  assert.equal(translateBillStatus('paid', 'zh-CN'), '已实付')
  assert.equal(billStatusTone('paid'), 'emerald')
  assert.equal(translateBillTimeBasis('receipt_received_at', 'zh-CN'), 'Woo 回执')
  assert.equal(translateBillGateway('ppcp-gateway', 'zh-CN'), 'PayPal')
  assert.equal(translateBillGateway('pp_oceanpayment_oceanpayment', 'en'), 'Oceanpayment Card')
  assert.equal(formatBillMoneyOrDash(null, 'usd'), '—')
  assert.equal(formatBillMoneyOrDash(25000, 'usd'), '$250.00')

  // Unknown risk reason code MUST be preserved verbatim per Wave 1 contract
  assert.equal(translateBillRiskReason('CUSTOM_FUTURE_RISK_CODE', 'zh-CN'), 'CUSTOM_FUTURE_RISK_CODE')
  assert.ok(translateBillRiskReason('DUAL_PATH_CAPTURE', 'zh-CN').includes('DUAL_PATH_CAPTURE'))

  // Query param encode/parse
  assert.equal(encodeBillQueryParam('medusa_invoice', '200027'), 'medusa_invoice:200027')
  assert.deepEqual(parseBillQueryParam('woo_legacy:woo:189760:tx1'), {
    source: 'woo_legacy',
    ref: 'woo:189760:tx1',
  })
  assert.equal(parseBillQueryParam('invalid_source:123'), null)
  assert.equal(parseBillQueryParam('medusa_invoice:'), null)

  // Cross-page selection cap at PAYMENT_BILL_PDF_LIMIT (20)
  let selected: Map<string, PaymentBillRef> = new Map()
  for (let i = 1; i <= PAYMENT_BILL_PDF_LIMIT; i += 1) {
    const res = toggleBillSelection(selected, `medusa_invoice:${i}`, {
      source: 'medusa_invoice',
      ref: String(i),
    })
    assert.equal(res.limitReached, false)
    selected = res.next
  }
  assert.equal(selected.size, 20)
  const over = toggleBillSelection(selected, 'woo_legacy:21', {
    source: 'woo_legacy',
    ref: '21',
  })
  assert.equal(over.limitReached, true)
  assert.equal(over.next.size, 20)
  // Deselecting an existing item works even when at cap
  const deselect = toggleBillSelection(selected, 'medusa_invoice:1', {
    source: 'medusa_invoice',
    ref: '1',
  })
  assert.equal(deselect.limitReached, false)
  assert.equal(deselect.next.size, 19)
})

test('Audit history helpers format major-unit values and titles accurately', () => {
  const diffs = extractAuditDiffEntries(
    { amount: 120, no_ocean_limit: false },
    { amount: 120, no_ocean_limit: true }
  )
  assert.equal(diffs.length, 1)
  assert.equal(diffs[0].key, 'no_ocean_limit')
  assert.equal(formatAuditFieldValue('amount', 120, 'en', 'usd'), '$120.00')

  const titleZh = formatAuditEventTitle(
    {
      id: 'ev_1',
      occurred_at: '2026-12-20T01:00:00.000Z',
      source: 'd4u_content_record',
      operation: 'UPDATE',
      actor: 'usr_1',
      actor_name: 'Wilson',
      provenance: null,
      before_value: { no_ocean_limit: false },
      after_value: { no_ocean_limit: true },
    },
    'zh-CN'
  )
  assert.equal(titleZh, '豁免 Oceanpayment 限额')
})

test('Settled manual invoice with risk_status clear NEVER displays Needs Review in order-visuals', () => {
  const t = (zh: string, _en: string) => zh
  const settledInvoice: UnifiedOrderRow = {
    id: 'order_inv_200027',
    customOrderId: null,
    orderNo: 'INV-200027',
    kind: 'invoice',
    source: 'manual_invoice',
    customerEmail: 'buyer@example.com',
    repLabel: null,
    productTitle: 'Custom Diamond Chain',
    productSubtitle: null,
    currencyCode: 'usd',
    minorDigits: 2,
    totalMinor: 25000,
    capturedMinor: 25000,
    refundedMinor: 0,
    netMinor: 25000,
    dueMinor: 0,
    orderStatus: 'review', // Even if legacy order_status was review, settled + risk clear must NOT flag review
    paymentStatus: 'settled',
    refundStatus: 'none',
    fulfillmentStatus: 'manual',
    riskStatus: 'clear',
    stage: null,
    stageStarted: false,
    needsPayment: false,
    readyToShip: false,
    createdAt: '2026-12-20T00:00:00.000Z',
  }

  const unified = resolveUnifiedOrderBadge(settledInvoice, t)
  assert.equal(unified.tone, 'emerald')
  assert.notEqual(unified.label, '待人工复核')

  const payBadge = resolveOrderPaymentBadge(settledInvoice, t)
  assert.equal(payBadge.tone, 'emerald')
  assert.equal(payBadge.label, '已结清')

  const riskBadge = resolveOrderRiskBadge(settledInvoice, t)
  assert.equal(riskBadge.isReview, false)
  assert.equal(riskBadge.label, '正常')

  const reviewRisk = resolveOrderRiskBadge({ riskStatus: 'review' }, t)
  assert.equal(reviewRisk.isReview, true)
  assert.equal(reviewRisk.label, '需复核')
})

test('Staff page permission label for invoices uses Payment Bills / 支付账单', () => {
  assert.equal(translateStaffPage('invoices', 'zh-CN'), '支付账单')
  assert.equal(translateStaffPage('invoices', 'en'), 'Payment Bills')
})

test('P1-5, P2-2, P1-2 helpers: source authorization intersection, custom date validation, and status conflict classification', () => {
  assert.deepEqual(
    getAuthorizedBillSources({ isSuperAdmin: true, canAccessManualInvoices: false, canAccessNativeOrders: false }),
    ['medusa_invoice', 'woo_legacy']
  )
  assert.deepEqual(
    getAuthorizedBillSources({ isSuperAdmin: false, canAccessManualInvoices: true, canAccessNativeOrders: false }),
    ['medusa_invoice']
  )
  assert.deepEqual(
    getAuthorizedBillSources({ isSuperAdmin: false, canAccessManualInvoices: false, canAccessNativeOrders: true }),
    ['woo_legacy']
  )
  assert.deepEqual(
    resolveEffectiveVisibleSources(['medusa_invoice'], ['medusa_invoice', 'woo_legacy']),
    ['medusa_invoice']
  )
  assert.deepEqual(
    resolveEffectiveVisibleSources(['medusa_invoice', 'woo_legacy'], ['medusa_invoice']),
    ['medusa_invoice']
  )

  // Custom date range validation
  assert.deepEqual(validateCustomDateRange('', '', 'zh-CN'), {
    ready: false,
    error: null,
    needsInput: true,
  })
  assert.deepEqual(validateCustomDateRange('2026-12-20', '', 'zh-CN'), {
    ready: true,
    error: null,
    needsInput: false,
  })
  assert.deepEqual(validateCustomDateRange('', '2026-12-20', 'zh-CN'), {
    ready: true,
    error: null,
    needsInput: false,
  })
  const inverted = validateCustomDateRange('2026-12-21', '2026-12-20', 'zh-CN')
  assert.equal(inverted.ready, false)
  assert.ok(inverted.error?.includes('不能晚于'))
  assert.deepEqual(validateCustomDateRange('2026-12-19', '2026-12-20', 'en'), {
    ready: true,
    error: null,
    needsInput: false,
  })

  // Status-change conflict codes vs version conflict
  assert.equal(isInvoiceStatusChangeConflict('INVOICE_PAID'), true)
  assert.equal(isInvoiceStatusChangeConflict('INVOICE_ON_HOLD'), true)
  assert.equal(isInvoiceStatusChangeConflict('INVOICE_REFUNDED'), true)
  assert.equal(isInvoiceStatusChangeConflict('INVOICE_CANCELED'), true)
  assert.equal(isInvoiceStatusChangeConflict('INVOICE_VERSION_CONFLICT'), false)
  assert.equal(isInvoiceStatusChangeConflict(undefined), false)
})

test('Payment bills route (/payment-bills) deep links survive returnTo sanitization with or without /app basePath', () => {
  const prevBasePath = process.env.NEXT_PUBLIC_BASE_PATH
  try {
    delete process.env.NEXT_PUBLIC_BASE_PATH
    assert.equal(sanitizeReturnTo('/payment-bills?action=new'), '/payment-bills?action=new')
    assert.equal(
      sanitizeReturnTo('/payment-bills?bill=medusa_invoice%3A200027'),
      '/payment-bills?bill=medusa_invoice%3A200027'
    )

    process.env.NEXT_PUBLIC_BASE_PATH = '/app'
    assert.equal(sanitizeReturnTo('/app/payment-bills'), '/payment-bills')
    assert.equal(sanitizeReturnTo('/app/payment-bills?action=new'), '/payment-bills?action=new')
    assert.equal(
      sanitizeReturnTo('/app/payment-bills?bill=medusa_invoice:200027'),
      '/payment-bills?bill=medusa_invoice:200027'
    )
  } finally {
    if (prevBasePath === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH
    else process.env.NEXT_PUBLIC_BASE_PATH = prevBasePath
  }
})
