import assert from 'node:assert/strict'
import test from 'node:test'

import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import { buildLoginRedirectTarget, sanitizeReturnTo } from '../../src/lib/bff/cookies.ts'
import { isPaymentCardsWorkbenchEnabled } from '../../src/lib/feature-flags.ts'
import { resolveNavPermissions } from '../../src/lib/permissions.ts'
import { translateStaffPage } from '../../src/lib/phase3-api.ts'
import {
  billListTimeHint,
  billSearchSubmission,
  billStatusTone,
  customOrderIdentity,
  displayOrUnfilled,
  encodeBillQueryParam,
  extractAuditDiffEntries,
  formatAuditEventTitle,
  formatAuditFieldValue,
  formatBillMoneyOrDash,
  formatBillNumber,
  formatPaymentBillPdfError,
  formatPaymentBillsError,
  formatShanghaiDateTime,
  formatTodayPaidDateTzLabel,
  getAuthorizedBillSources,
  getBillPaymentMethodLabel,
  getSafeReferenceImageUrl,
  isBillPdfExportable,
  isInvoiceStatusChangeConflict,
  isMatchingCustomDetailForOrder,
  isMatchingDepositBillForOrder,
  parseBillQueryParam,
  parseBillSourceQueryParam,
  pruneSelectedBillsBySources,
  resolveEffectiveVisibleSources,
  selectPageExportableBills,
  toggleBillSelection,
  translateBillGateway,
  translateBillOrigin,
  translateBillRiskReason,
  translateBillSource,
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
import { AdminApiError } from '../../src/lib/api-client.ts'
import { formatPhase4OrderError } from '../../src/lib/phase4-orders-api.ts'
import {
  PAYMENT_BILL_PDF_LIMIT,
  SELF_SERVE_PDF_ERROR,
  type PaymentBillRef,
} from '@d4u/contracts'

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

  const depositDetailRes = validateAdminProxySegments([
    'payment-bills',
    'self_serve_deposit',
    'co_01ABC',
  ])
  assert.equal(depositDetailRes.ok, true)
  if (depositDetailRes.ok) {
    assert.equal(depositDetailRes.adminPath, '/admin/payment-bills/self_serve_deposit/co_01ABC')
  }

  const depositSingleSegRef = validateAdminProxySegments(['payment-bills', 'co_01ABC'])
  assert.equal(depositSingleSegRef.ok, true)

  const depositBillKeySeg = validateAdminProxySegments([
    'payment-bills',
    'self_serve_deposit:co_01ABC',
  ])
  assert.equal(depositBillKeySeg.ok, true)
  if (depositBillKeySeg.ok) {
    assert.equal(depositBillKeySeg.adminPath, '/admin/payment-bills/self_serve_deposit%3Aco_01ABC')
  }

  const blockedProtocol = validateAdminProxySegments(['payment-bills', 'http:evil'])
  assert.equal(blockedProtocol.ok, false)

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

  const customOrdersOnly = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['custom-orders'],
    create_invoices: false,
    manage_payment_limit: false,
  })
  assert.equal(customOrdersOnly.canAccessPaymentBills, true)
  assert.equal(customOrdersOnly.canCreateManualInvoices, false)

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

test('Payment bills helpers format Shanghai times, hide internal risk codes, and enforce PDF selection cap', () => {
  assert.equal(formatShanghaiDateTime(null, 'zh-CN'), '—')
  const shanghaiFormatted = formatShanghaiDateTime('2026-12-20T00:30:00.000Z', 'zh-CN')
  assert.ok(shanghaiFormatted.includes('2026/12/20') || shanghaiFormatted.includes('2026-12-20'))
  assert.ok(shanghaiFormatted.includes('08:30'), `Expected UTC+8 08:30, got ${shanghaiFormatted}`)
  assert.equal(formatTodayPaidDateTzLabel('2026-12-20', 'zh-CN'), '2026-12-20 · 北京时间 (UTC+8)')
  assert.equal(formatTodayPaidDateTzLabel('2026-12-20', 'en'), '2026-12-20 · Beijing Time (UTC+8)')

  assert.equal(translateBillSource('medusa_invoice', 'zh-CN'), '人工账单')
  assert.equal(translateBillSource('woo_legacy', 'zh-CN'), 'Woo 账单')
  assert.equal(translateBillSource('woo_receipt', 'zh-CN'), 'Woo 账单')
  assert.equal(translateBillSource('self_serve_deposit', 'zh-CN'), '高定自助定金')
  assert.equal(translateBillSource('self_serve_deposit', 'en'), 'Self-Serve Deposit')

  assert.equal(translateBillOrigin('woo_migrated', 'zh-CN'), 'Woo 转入')
  assert.equal(translateBillOrigin('woo_legacy', 'zh-CN'), 'Woo 账单')
  assert.equal(translateBillOrigin('self_serve_deposit', 'zh-CN'), '高定自助定金')
  assert.equal(translateBillStatus('paid', 'zh-CN'), '已实付')
  assert.equal(billStatusTone('paid'), 'emerald')
  assert.equal(billStatusTone('approved'), 'emerald')
  assert.equal(translateBillStatus('approved','zh-CN'),'支付已批准，待入账')
  assert.equal(translateBillTimeBasis('receipt_received_at', 'zh-CN'), '支付回调')
  assert.equal(translateBillGateway('ppcp-gateway', 'zh-CN'), 'PayPal')
  assert.equal(translateBillGateway('pp_oceanpayment_oceanpayment', 'en'), 'Oceanpayment Card')
  assert.equal(translateBillGateway('ocean_card', 'zh-CN'), '银行卡')
  assert.equal(formatBillMoneyOrDash(null, 'usd'), '—')
  assert.equal(formatBillMoneyOrDash(25000, 'usd'), '$250.00')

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

test('P1-5, P2-2, P1-2, Wave 2 helpers: source authorization intersection, custom date validation, and status conflict classification', () => {
  assert.deepEqual(
    getAuthorizedBillSources({
      isSuperAdmin: true,
      canAccessManualInvoices: false,
      canAccessNativeOrders: false,
      canAccessCustomOrders: false,
    }),
    ['medusa_invoice', 'woo_legacy', 'self_serve_deposit']
  )
  assert.deepEqual(
    getAuthorizedBillSources({
      isSuperAdmin: false,
      canAccessManualInvoices: true,
      canAccessNativeOrders: false,
      canAccessCustomOrders: false,
    }),
    ['medusa_invoice', 'self_serve_deposit']
  )
  assert.deepEqual(
    getAuthorizedBillSources({
      isSuperAdmin: false,
      canAccessManualInvoices: false,
      canAccessNativeOrders: true,
      canAccessCustomOrders: false,
    }),
    ['woo_legacy']
  )
  assert.deepEqual(
    getAuthorizedBillSources({
      isSuperAdmin: false,
      canAccessManualInvoices: false,
      canAccessNativeOrders: false,
      canAccessCustomOrders: true,
    }),
    ['self_serve_deposit']
  )
  assert.deepEqual(
    resolveEffectiveVisibleSources(
      ['medusa_invoice', 'self_serve_deposit'],
      ['medusa_invoice', 'woo_legacy', 'self_serve_deposit']
    ),
    ['medusa_invoice', 'self_serve_deposit']
  )
  assert.deepEqual(
    resolveEffectiveVisibleSources(['medusa_invoice', 'woo_legacy'], ['medusa_invoice']),
    ['medusa_invoice']
  )
  // Server empty visible_sources is strictly honored as upper bound
  assert.deepEqual(resolveEffectiveVisibleSources(['medusa_invoice'], []), [])
  assert.deepEqual(resolveEffectiveVisibleSources(['medusa_invoice'], null), ['medusa_invoice'])

  // URL source query param parsing & permission clamping
  assert.equal(
    parseBillSourceQueryParam('self_serve_deposit', ['medusa_invoice', 'self_serve_deposit']),
    'self_serve_deposit'
  )
  assert.equal(parseBillSourceQueryParam('self_serve_deposit', ['woo_legacy']), 'all')
  assert.equal(parseBillSourceQueryParam('woo_receipt', ['woo_legacy']), 'woo_legacy')
  assert.equal(parseBillSourceQueryParam('unknown', ['medusa_invoice']), 'all')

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
  assert.equal(isInvoiceStatusChangeConflict('INVOICE_APPROVED'), true)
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
    assert.equal(
      sanitizeReturnTo('/app/payment-bills?source=self_serve_deposit&q=CO_20261220_0001'),
      '/payment-bills?source=self_serve_deposit&q=CO_20261220_0001'
    )
  } finally {
    if (prevBasePath === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH
    else process.env.NEXT_PUBLIC_BASE_PATH = prevBasePath
  }
})

test('Wave 2 self-serve deposit guards: PDF exclusion, page select-all skipping, error mapping, URL sanitization, and read-only badge', () => {
  const depositRow = {
    bill_key: 'self_serve_deposit:co_01',
    source: 'self_serve_deposit' as const,
    ref: 'co_01',
    pdf_available: false,
    capabilities: {
      can_copy_payment_url: false,
      can_edit_contact: false,
      can_resend: false,
      can_void: false,
      can_manage_payment_limit: false,
      can_export_pdf: false,
    },
  }
  const invoiceRow = {
    bill_key: 'medusa_invoice:200025',
    source: 'medusa_invoice' as const,
    ref: '200025',
    pdf_available: true,
    capabilities: {
      can_copy_payment_url: false,
      can_edit_contact: false,
      can_resend: false,
      can_void: false,
      can_manage_payment_limit: false,
      can_export_pdf: true,
    },
  }

  assert.equal(isBillPdfExportable(depositRow), false)
  assert.equal(isBillPdfExportable(invoiceRow), true)

  // Single toggle refuses self_serve_deposit
  const singleRes = toggleBillSelection(new Map(), depositRow.bill_key, {
    source: depositRow.source,
    ref: depositRow.ref,
  })
  assert.equal(singleRes.next.size, 0)
  assert.equal(singleRes.limitReached, false)

  // Page select-all automatically skips pdf_available === false rows
  const pageRes = selectPageExportableBills(new Map(), [depositRow, invoiceRow], true)
  assert.equal(pageRes.skippedCount, 1)
  assert.equal(pageRes.next.size, 1)
  assert.equal(pageRes.next.has(invoiceRow.bill_key), true)
  assert.equal(pageRes.next.has(depositRow.bill_key), false)

  // Error mapping for PDF_NOT_AVAILABLE_FOR_SELF_SERVE_DEPOSIT
  const pdfErr = Object.assign(new Error('raw'), { code: SELF_SERVE_PDF_ERROR })
  assert.equal(formatPaymentBillPdfError(pdfErr, 'zh-CN'), '暂不支持导出 PDF')
  assert.equal(
    formatPaymentBillPdfError(pdfErr, 'en'),
    'PDF export is unavailable.'
  )

  // Safe reference image URL & missing-field fallback
  assert.equal(getSafeReferenceImageUrl('https://cdn.365d4u.com/img/ring.webp'), 'https://cdn.365d4u.com/img/ring.webp')
  assert.equal(getSafeReferenceImageUrl('javascript:alert(1)'), null)
  assert.equal(getSafeReferenceImageUrl('data:text/html,<script>alert(1)</script>'), null)
  assert.equal(getSafeReferenceImageUrl('   '), null)
  assert.equal(displayOrUnfilled(null, 'zh-CN'), '未填写')
  assert.equal(displayOrUnfilled('', 'en'), 'Not provided')
  assert.equal(displayOrUnfilled(' 18K White Gold ', 'zh-CN'), '18K White Gold')

  // Payment method display uses payment_method_label without leaking gateway codes
  assert.equal(
    getBillPaymentMethodLabel(
      {
        gateway: 'ocean_card',
        self_serve_deposit: {
          custom_order_id: 'co_01',
          custom_order_no: 'CO_20261220_0001',
          reference_product_id: null,
          reference_product_title: 'Ring',
          reference_product_sku: null,
          reference_product_handle: null,
          reference_product_thumbnail_url: null,
          customer_email: 'a@example.com',
          customer_phone: null,
          customization_notes: null,
          preferred_contact: null,
          metal_preference: null,
          size_note: null,
          payment_method_label: '银行卡',
        },
      },
      'zh-CN'
    ),
    '银行卡'
  )
  assert.equal(
    getBillPaymentMethodLabel(
      {
        gateway: 'ocean_card',
        self_serve_deposit: {
          custom_order_id: 'co_01',
          custom_order_no: 'CO_20261220_0001',
          reference_product_id: null,
          reference_product_title: 'Ring',
          reference_product_sku: null,
          reference_product_handle: null,
          reference_product_thumbnail_url: null,
          customer_email: 'a@example.com',
          customer_phone: null,
          customization_notes: null,
          preferred_contact: null,
          metal_preference: null,
          size_note: null,
          payment_method_label: '银行卡',
        },
      },
      'en'
    ),
    'Card'
  )

  // Read-only storefront_self_serve custom order badge never shows write action labels
  const tZh = (zh: string, _en: string) => zh
  const readOnlySelfServeOrder: UnifiedOrderRow = {
    id: 'order_ss_01',
    customOrderId: 'co_01',
    orderNo: 'CO_20261220_0001',
    kind: 'custom',
    source: 'storefront_self_serve',
    customerEmail: 'buyer@example.com',
    repLabel: null,
    productTitle: 'Custom Emerald Cut Ring',
    productSubtitle: null,
    currencyCode: 'usd',
    minorDigits: 2,
    totalMinor: 250000,
    capturedMinor: 50000,
    refundedMinor: 0,
    netMinor: 50000,
    dueMinor: 200000,
    orderStatus: 'active',
    paymentStatus: 'partial',
    refundStatus: 'none',
    fulfillmentStatus: 'design',
    riskStatus: 'clear',
    stage: 1,
    stageStarted: true,
    needsPayment: true,
    readyToShip: false,
    createdAt: '2026-12-20T00:00:00.000Z',
    orderCenterRecord: {
      order_id: 'order_ss_01',
      order_no: 'CO_20261220_0001',
      order_kind: 'custom',
      source: 'storefront_self_serve',
      order_status: 'active',
      payment_status: 'partial',
      refund_status: 'none',
      fulfillment_status: 'design',
      risk_status: 'clear',
      currency_code: 'usd',
      minor_digits: 2,
      amounts: {
        total_minor: 250000,
        captured_minor: 50000,
        refunded_minor: 0,
        net_minor: 50000,
        due_minor: 200000,
        overpaid_minor: 0,
      },
      custom_stage: 1,
      allowed_actions: [],
      blocked_actions: {},
      version: 'v1',
      created_at: '2026-12-20T00:00:00.000Z',
      updated_at: '2026-12-20T00:00:00.000Z',
    },
  }
  const badge = resolveUnifiedOrderBadge(readOnlySelfServeOrder, tZh)
  assert.equal(badge.actionLabel, '查看详情')

  // P1-5: Stage 3 self-serve order WITH non-empty allowed_actions STILL shows 查看详情 (never 发尾款卡)
  const stage3SelfServeManaged: UnifiedOrderRow = {
    ...readOnlySelfServeOrder,
    stage: 3,
    orderCenterRecord: {
      ...readOnlySelfServeOrder.orderCenterRecord!,
      allowed_actions: ['propose_quote', 'record_payment'],
    },
  }
  assert.equal(resolveUnifiedOrderBadge(stage3SelfServeManaged, tZh).actionLabel, '查看详情')

  // P1-5: Ordinary custom order when paymentCardsWorkbenchEnabled is false shows 查看详情
  const ordinaryCustom: UnifiedOrderRow = {
    ...stage3SelfServeManaged,
    source: 'admin_workbench',
  }
  assert.equal(
    resolveUnifiedOrderBadge(ordinaryCustom, tZh, { paymentCardsWorkbenchEnabled: false }).actionLabel,
    '查看详情'
  )

  // R2 P2: Shipped, review, and unpriced self-serve deposit rows keep status badge but unify button to 查看详情
  const shippedSelfServe: UnifiedOrderRow = {
    ...readOnlySelfServeOrder,
    orderStatus: 'shipped',
    fulfillmentStatus: 'shipped',
  }
  const shippedBadge = resolveUnifiedOrderBadge(shippedSelfServe, tZh)
  assert.equal(shippedBadge.label, '已发货')
  assert.equal(shippedBadge.actionLabel, '查看详情')

  const reviewSelfServe: UnifiedOrderRow = {
    ...readOnlySelfServeOrder,
    riskStatus: 'review',
  }
  const reviewBadge = resolveUnifiedOrderBadge(reviewSelfServe, tZh)
  assert.equal(reviewBadge.label, '待人工复核')
  assert.equal(reviewBadge.actionLabel, '查看详情')

  const unpricedSelfServe: UnifiedOrderRow = {
    ...readOnlySelfServeOrder,
    totalMinor: null,
    netMinor: null,
  }
  assert.equal(resolveUnifiedOrderBadge(unpricedSelfServe, tZh).actionLabel, '查看详情')

  // R2 P2: Unrecognized 400 and 500 on order center never leak raw "Medusa BFF error"
  const orderErr400 = formatPhase4OrderError(
    new AdminApiError(400, 'Medusa BFF error: invalid payload', 'UNKNOWN_ORDER_400'),
    'zh-CN'
  )
  assert.equal(/Medusa|BFF/i.test(orderErr400), false)
  const orderErr500 = formatPhase4OrderError(
    new AdminApiError(500, 'Medusa BFF error: db crash', 'INTERNAL_ERROR'),
    'en'
  )
  assert.equal(/Medusa|BFF/i.test(orderErr500), false)
})

test('Codex P1-1, P1-3, P2-2, P2-3 regressions: selection pruning, 401 returnTo query preservation, ownership validation, and error sanitization', () => {
  // P1-1: pruneSelectedBillsBySources removes revoked sources and empty array clears all
  const initialSelected = new Map<string, PaymentBillRef>([
    ['medusa_invoice:200025', { source: 'medusa_invoice', ref: '200025' }],
    ['woo_legacy:189760', { source: 'woo_legacy', ref: '189760' }],
  ])
  const narrowed = pruneSelectedBillsBySources(initialSelected, ['woo_legacy'])
  assert.equal(narrowed.size, 1)
  assert.equal(narrowed.has('woo_legacy:189760'), true)
  assert.equal(narrowed.has('medusa_invoice:200025'), false)
  assert.equal(pruneSelectedBillsBySources(initialSelected, []).size, 0)

  // P1-3: buildLoginRedirectTarget preserves Feishu deep-link query params with single basePath handling
  const prevBasePath = process.env.NEXT_PUBLIC_BASE_PATH
  try {
    delete process.env.NEXT_PUBLIC_BASE_PATH
    assert.equal(
      buildLoginRedirectTarget('/payment-bills', '?source=self_serve_deposit&q=CO_20261220_0001'),
      `/login?returnTo=${encodeURIComponent('/payment-bills?source=self_serve_deposit&q=CO_20261220_0001')}`
    )
    assert.equal(buildLoginRedirectTarget('/login', '?returnTo=%2F'), '/login')
    assert.equal(buildLoginRedirectTarget('/', ''), '/login')

    process.env.NEXT_PUBLIC_BASE_PATH = '/app'
    assert.equal(
      buildLoginRedirectTarget('/app/payment-bills', '?source=self_serve_deposit&q=CO_20261220_0001'),
      `/login?returnTo=${encodeURIComponent('/payment-bills?source=self_serve_deposit&q=CO_20261220_0001')}`
    )
    assert.equal(
      buildLoginRedirectTarget('/app/app/payment-bills', '?source=self_serve_deposit&q=CO_1'),
      `/login?returnTo=${encodeURIComponent('/payment-bills?source=self_serve_deposit&q=CO_1')}`
    )
  } finally {
    if (prevBasePath === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH
    else process.env.NEXT_PUBLIC_BASE_PATH = prevBasePath
  }

  assert.equal(formatBillNumber('medusa_invoice', 200169), 'INV-200169')
  assert.equal(formatBillNumber('self_serve_deposit', 'INV-200175'), 'INV-200175')
  assert.equal(formatBillNumber('self_serve_deposit', 'CO_internal'), '—')
  assert.equal(formatBillNumber('woo_legacy', '189760'), '#189760')

  // P2-2: Strict ownership checks reject mismatched linked deposit bill or custom order detail
  const validBill = {
    source: 'self_serve_deposit' as const,
    ref: 'co_ss_001',
    medusa_order_id: 'order_ss_001',
    self_serve_deposit: {
      custom_order_id: 'co_ss_001',
      custom_order_no: 'CO_20261220_0001',
    },
  } as unknown as import('@d4u/contracts').PaymentBillDetail
  const expected = customOrderIdentity({
    order_id: 'order_ss_001',
    order_no: 'INV-200175',
    aliases: [{ source: 'custom_number', value: 'CO_20261220_0001' }],
  }, 'co_ss_001')
  assert.equal(isMatchingDepositBillForOrder(validBill, expected), true)
  assert.equal(isMatchingCustomDetailForOrder({
    order: { id: 'co_ss_001', medusa_order_id: 'order_ss_001', order_no: 'CO_20261220_0001' },
  }, expected), true)
  assert.equal(isMatchingDepositBillForOrder(validBill, { ...expected, orderNo: 'CO_wrong' }), false)
  assert.equal(
    isMatchingDepositBillForOrder(validBill, {
      orderId: 'order_ss_001',
      customOrderId: 'co_ss_001',
      orderNo: 'CO_20261220_0001',
    }),
    true
  )
  assert.equal(
    isMatchingDepositBillForOrder(
      { ...validBill, ref: 'co_ss_002' },
      { orderId: 'order_ss_001', customOrderId: 'co_ss_001', orderNo: 'CO_20261220_0001' }
    ),
    false
  )
  assert.equal(
    isMatchingDepositBillForOrder(
      { ...validBill, medusa_order_id: 'order_ss_002' },
      { orderId: 'order_ss_001', customOrderId: 'co_ss_001', orderNo: 'CO_20261220_0001' }
    ),
    false
  )
  assert.equal(
    isMatchingCustomDetailForOrder(
      { order: { id: 'co_ss_001', medusa_order_id: 'order_ss_001', order_no: 'CO_20261220_0001' } },
      { orderId: 'order_ss_001', customOrderId: 'co_ss_001', orderNo: 'CO_20261220_0001' }
    ),
    true
  )
  assert.equal(
    isMatchingCustomDetailForOrder(
      { order: { id: 'co_ss_002', medusa_order_id: 'order_ss_001', order_no: 'CO_20261220_0001' } },
      { orderId: 'order_ss_001', customOrderId: 'co_ss_001', orderNo: 'CO_20261220_0001' }
    ),
    false
  )

  // P2-3: Unknown 500 or raw technical jargon MUST NEVER pass through to staff UI
  const jargon500 = Object.assign(new Error('Medusa BFF error: custom_order_id tranche failed'), {
    status: 500,
  })
  const formattedZh = formatPaymentBillsError(jargon500, 'zh-CN', {
    zh: '加载支付账单失败，请稍后重试。',
    en: 'Failed to load payment bills.',
  })
  assert.equal(formattedZh, '加载支付账单失败，请稍后重试。')
  assert.equal(/Medusa|BFF|custom_order_id|tranche/i.test(formattedZh), false)

  const jargon400 = Object.assign(new Error('Invalid self_serve_deposit BFF payload'), {
    status: 400,
  })
  assert.equal(
    formatPaymentBillsError(jargon400, 'en', {
      zh: '操作失败',
      en: 'Operation failed.',
    }),
    'Operation failed.'
  )
})

test('Item 353: translateBillGateway maps all Medusa, Oceanpayment, and legacy WooCommerce gateway IDs without falling back to Other', () => {
  const cases: Array<{ raw: string; zh: string; en: string }> = [
    // PayPal
    { raw: 'pp_paypal_paypal', zh: 'PayPal', en: 'PayPal' },
    { raw: 'ppcp-gateway', zh: 'PayPal', en: 'PayPal' },
    { raw: 'paypal', zh: 'PayPal', en: 'PayPal' },
    { raw: 'paypal_ppcp', zh: 'PayPal', en: 'PayPal' },
    { raw: 'paypal_pay_in_4', zh: 'PayPal Pay in 4', en: 'PayPal Pay in 4' },
    // Oceanpayment Card
    { raw: 'pp_oceanpayment_oceanpayment', zh: 'Oceanpayment 银行卡', en: 'Oceanpayment Card' },
    { raw: 'oceancreditcard', zh: 'Oceanpayment 银行卡', en: 'Oceanpayment Card' },
    { raw: 'oceancreditcardonepage', zh: 'Oceanpayment 银行卡', en: 'Oceanpayment Card' },
    { raw: 'oceanpayment', zh: 'Oceanpayment 银行卡', en: 'Oceanpayment Card' },
    { raw: 'credit card', zh: 'Oceanpayment 银行卡', en: 'Oceanpayment Card' },
    { raw: 'ocean_card', zh: '银行卡', en: 'Card' },
    // Apple Pay
    { raw: 'pp_oceanpayment-applepay_oceanpayment', zh: 'Apple Pay', en: 'Apple Pay' },
    { raw: 'oceanapplepay', zh: 'Apple Pay', en: 'Apple Pay' },
    { raw: 'ocean_applepay', zh: 'Apple Pay', en: 'Apple Pay' },
    { raw: 'oceanpayment_applepay', zh: 'Apple Pay', en: 'Apple Pay' },
    { raw: 'applepay', zh: 'Apple Pay', en: 'Apple Pay' },
    { raw: 'apple pay', zh: 'Apple Pay', en: 'Apple Pay' },
    // Klarna (including legacy Woo typo klarana)
    { raw: 'klarna', zh: 'Klarna', en: 'Klarna' },
    { raw: 'pp_oceanpayment-klarna_oceanpayment', zh: 'Klarna', en: 'Klarna' },
    { raw: 'oceanpayment_klarana', zh: 'Klarna', en: 'Klarna' },
    { raw: 'oceanpayment_klarna', zh: 'Klarna', en: 'Klarna' },
    { raw: 'oceanklarna', zh: 'Klarna', en: 'Klarna' },
    // Afterpay
    { raw: 'afterpay', zh: 'Afterpay', en: 'Afterpay' },
    { raw: 'pp_oceanpayment-afterpay_oceanpayment', zh: 'Afterpay', en: 'Afterpay' },
    { raw: 'oceanpayment_afterpay', zh: 'Afterpay', en: 'Afterpay' },
    { raw: 'oceanafterpay', zh: 'Afterpay', en: 'Afterpay' },
    { raw: 'cash app afterpay', zh: 'Afterpay', en: 'Afterpay' },
    // Affirm
    { raw: 'affirm', zh: 'Affirm', en: 'Affirm' },
    // Offline / Bank Transfer
    { raw: 'bank_wire', zh: '银行转账', en: 'Bank Transfer' },
    { raw: 'manual_recorded', zh: '线下付款', en: 'Offline Payment' },
  ]

  for (const c of cases) {
    const zh = translateBillGateway(c.raw, 'zh-CN')
    const en = translateBillGateway(c.raw, 'en')
    assert.equal(zh, c.zh, `Expected zh-CN "${c.zh}" for gateway "${c.raw}", got "${zh}"`)
    assert.equal(en, c.en, `Expected en "${c.en}" for gateway "${c.raw}", got "${en}"`)
    assert.notEqual(zh, '其他付款方式', `Gateway "${c.raw}" must not fall back to 其他付款方式`)
    assert.notEqual(en, 'Other Payment Method', `Gateway "${c.raw}" must not fall back to Other Payment Method`)

    // Case-insensitive & whitespace-trimmed
    const paddedUpper = `  ${c.raw.toUpperCase()}  `
    assert.equal(translateBillGateway(paddedUpper, 'zh-CN'), c.zh)
    assert.equal(translateBillGateway(paddedUpper, 'en'), c.en)
  }

  // Empty / whitespace -> dash; genuinely unknown -> Other fallback
  assert.equal(translateBillGateway(null, 'zh-CN'), '—')
  assert.equal(translateBillGateway(undefined, 'en'), '—')
  assert.equal(translateBillGateway('', 'zh-CN'), '—')
  assert.equal(translateBillGateway('   ', 'en'), '—')
  assert.equal(translateBillGateway('unknown_future_psp', 'zh-CN'), '其他付款方式')
  assert.equal(translateBillGateway('unknown_future_psp', 'en'), 'Other Payment Method')
})

test('Woo labels and payment time hints distinguish list rows from details', () => {
  assert.equal(translateBillOrigin('woo_mobile'), 'Woo App')
  assert.equal(translateBillOrigin('manual'), '人工账单')
  assert.equal(translateBillOrigin('crm'), '客服账单')
  for (const [basis, label] of [
    ['receipt_received_at', '支付回调'],
    ['legacy_payment_date', 'Woo 付款时间'],
    ['capture_settled_at', '收款入账'],
    ['payment_captured_at', '收款入账'],
  ] as const) {
    assert.equal(translateBillTimeBasis(basis), label)
    assert.equal(billListTimeHint(basis), null)
  }
  assert.equal(billListTimeHint('missing_review'), '时间待复核')
  assert.equal(billListTimeHint('unpaid'), '尚未实付')
})

test('risk labels never expose internal codes', () => {
  for (const [reason, label] of Object.entries({
    INVOICE_MISMATCH: '账单金额或状态不一致',
    UNALLOCATED_EXTRA_CAPTURE: '存在多余扣款待处理',
    UNRESOLVED_CAPTURE: '存在未入账扣款',
    CONTACT_CONFLICT: '收件与付款人不一致',
    LEGACY_RECEIPT_REVIEW: 'Woo 收款记录待复核',
    MISSING_PAID_AT: '缺少实付时间',
    DUAL_PATH_CAPTURE: '存在重复扣款风险',
    CUSTOM_FUTURE_RISK_CODE: '其他风险待复核',
  })) {
    assert.equal(translateBillRiskReason(reason), label)
    assert.ok(!translateBillRiskReason(reason, 'en').includes(reason))
  }
})

test('nonempty bill searches clear date limits while blank submissions preserve them', () => {
  for (const q of ['167109', 'INV-167109', 'customer@example.com']) {
    assert.deepEqual(billSearchSubmission(' ' + q + ' '), {
      q, dates: { preset: 'all', from: '', to: '' },
    })
  }
  assert.deepEqual(billSearchSubmission('  '), { q: '', dates: null })
})
