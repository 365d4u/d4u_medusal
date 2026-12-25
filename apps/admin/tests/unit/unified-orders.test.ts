import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import type { StaffGrant, StaffSession } from '../../src/lib/admin-types.ts'
import { AdminApiError } from '../../src/lib/api-client.ts'
import {
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import { resolveNavPermissions } from '../../src/lib/permissions.ts'
import {
  buildAdvanceStagePayload,
  buildCancelOrderPayload,
  buildCreateUnifiedOrderPayload,
  buildCustomerOrdersHref,
  parseUnifiedOrdersMode,
  buildLogisticsUpdatePayload,
  buildStageAdvancePopoverModel,
  buildUnifiedOrdersClearCustomerUrl,
  buildUpdateMilestonesPayload,
  buildUpdatePricingPayload,
  calculatePaidRatioBps,
  canAccessUnifiedOrders,
  canClaimPaymentLinks,
  canRecordManualRefund,
  centsToUsdInputString,
  computeBespokeStageReferences,
  computeDefaultClaimAmountCents,
  computeOrderPaymentProgress,
  deriveStatusForStage,
  formatBespokeProgressHeadline,
  formatBigIntUsd,
  formatUnifiedOrderError,
  getEditableStatusesForOrder,
  getManualRefundableSourceLinks,
  getNextMilestoneAction,
  getUnifiedOrderErrorMessage,
  getVisibleMilestonesForOrder,
  groupStageMediaByFourStages,
  isBespokeOrder,
  isFullPaymentRequiredError,
  isManualRefundConflictError,
  isStandardOrder,
  isUnifiedOrderVersionConflict,
  parseUnifiedOrdersCustomerFilter,
  parseUsdInputToCentsString,
  resolveStableClaimIdempotencyKey,
  resolveStableManualRefundIdempotencyKey,
  shouldShowPaymentProgressBar,
  shouldShowStageMediaSection,
  summarizeOrderPaymentLinks,
  translateFulfillmentMode,
  translateManualRefundChannel,
  translateStudioStage,
  translateUnifiedOrderOrigin,
  translateUnifiedOrderStatus,
  validateAndBuildClaimPayload,
  validateAndBuildManualRefundPayload,
  type OrderPaymentLink,
  type UnifiedOrder,
  type UnifiedOrderStageMedia,
} from '../../src/lib/unified-orders-api.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = path.resolve(THIS_DIR, '../../src')

const VALID_ORD_ID = 'ORD_0123456789ABCDEF0123456789ABCDEF'

function makeGrant(overrides: Partial<StaffGrant> = {}): StaffGrant {
  return {
    enabled: true,
    super_admin: false,
    pages: [],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff',
    ...overrides,
  }
}

function makeUnifiedOrder(overrides: Partial<UnifiedOrder> = {}): UnifiedOrder {
  return {
    id: VALID_ORD_ID,
    order_no: 'CD26DEC0001',
    legacy_order_no: null,
    customer_no: 'CUS10001',
    medusa_order_id: null,
    origin: 'website_admin',
    fulfillment_mode: 'bespoke',
    title: '18K Custom Ring',
    status: 'active',
    preview_url: null,
    currency_code: 'usd',
    minor_digits: 2,
    product_total_cents: '10000',
    shipping_fee_cents: '500',
    adjustment_cents: '0',
    grand_total_cents: '10500',
    total_paid_cents: '10000',
    paid_ratio_bps: 10000,
    current_stage: 'production',
    is_test: false,
    version: 2,
    created_at: '2026-12-23T08:00:00.000Z',
    updated_at: '2026-12-23T09:00:00.000Z',
    threshold_policy_code: 'policy_b_default',
    threshold_policy_snapshot_json: null,
    custom_stage_thresholds_json: null,
    spec_json: null,
    sketch_at: '2026-12-20T08:00:00.000Z',
    cad_at: '2026-12-21T08:00:00.000Z',
    production_at: '2026-12-22T08:00:00.000Z',
    ready_at: null,
    shipping_at: null,
    delivered_at: null,
    shipping_carrier: null,
    tracking_number: null,
    tracking_url: null,
    ...overrides,
  }
}

test('proxy guard strictly allowlists the 5 unified-orders routes and blocks traversal or arbitrary subpaths', () => {
  const allowedCases: Array<{ segments: string[]; expectedPath: string }> = [
    { segments: ['unified-orders'], expectedPath: '/admin/unified-orders' },
    {
      segments: ['unified-orders', VALID_ORD_ID],
      expectedPath: `/admin/unified-orders/${VALID_ORD_ID}`,
    },
    {
      segments: ['unified-orders', 'co_legacy_123'],
      expectedPath: '/admin/unified-orders/co_legacy_123',
    },
    {
      segments: ['unified-orders', VALID_ORD_ID, 'pricing'],
      expectedPath: `/admin/unified-orders/${VALID_ORD_ID}/pricing`,
    },
    {
      segments: ['unified-orders', VALID_ORD_ID, 'milestones'],
      expectedPath: `/admin/unified-orders/${VALID_ORD_ID}/milestones`,
    },
    {
      segments: ['unified-orders', 'payment-links', 'claim'],
      expectedPath: '/admin/unified-orders/payment-links/claim',
    },
  ]

  for (const c of allowedCases) {
    const res = validateAdminProxySegments(c.segments)
    assert.equal(res.ok, true, `Expected ${JSON.stringify(c.segments)} to be allowed`)
    if (res.ok) {
      assert.equal(res.prefix, 'unified-orders')
      assert.equal(res.adminPath, c.expectedPath)
    }
  }

  const blockedCases: string[][] = [
    ['unified-orders', '..'],
    ['unified-orders', '%2e%2e'],
    ['unified-orders', VALID_ORD_ID, '..'],
    ['unified-orders', `${VALID_ORD_ID}?evil=1`],
    ['unified-orders', `${VALID_ORD_ID}#frag`],
    ['unified-orders', 'pricing'],
    ['unified-orders', 'milestones'],
    ['unified-orders', 'payment-links'],
    ['unified-orders', 'payment-links', '..'],
    ['unified-orders', 'payment-links', 'other'],
    ['unified-orders', 'payment-links', 'pricing'],
    ['unified-orders', 'payment-links', 'claim', 'extra'],
    ['unified-orders', 'pricing', 'milestones'],
    ['unified-orders', 'milestones', 'pricing'],
    ['unified-orders', VALID_ORD_ID, 'delete'],
    ['unified-orders', VALID_ORD_ID, 'payments'],
    ['unified-orders', VALID_ORD_ID, 'pricing', 'extra'],
    ['unified-orders', VALID_ORD_ID, 'milestones', 'extra'],
    ['unified-orders', 'invalid space'],
  ]

  for (const segments of blockedCases) {
    const res = validateAdminProxySegments(segments)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(segments)} to be rejected`)
  }
})

test('proxy method guard enforces exact GET/POST/PATCH methods on unified-orders endpoints', () => {
  // GET / POST /admin/unified-orders
  assert.equal(validateAdminProxyMethod('unified-orders', '/admin/unified-orders', 'GET').ok, true)
  assert.equal(validateAdminProxyMethod('unified-orders', '/admin/unified-orders', 'POST').ok, true)
  for (const bad of ['PUT', 'PATCH', 'DELETE']) {
    const res = validateAdminProxyMethod('unified-orders', '/admin/unified-orders', bad)
    assert.equal(res.ok, false, `Expected ${bad} /admin/unified-orders to be blocked`)
    if (!res.ok) {
      assert.equal(res.status, 405)
      assert.equal(res.allow, 'GET, POST')
    }
  }

  // GET /admin/unified-orders/:id
  const detailPath = `/admin/unified-orders/${VALID_ORD_ID}`
  assert.equal(validateAdminProxyMethod('unified-orders', detailPath, 'GET').ok, true)
  for (const bad of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = validateAdminProxyMethod('unified-orders', detailPath, bad)
    assert.equal(res.ok, false, `Expected ${bad} ${detailPath} to be blocked`)
    if (!res.ok) {
      assert.equal(res.status, 405)
      assert.equal(res.allow, 'GET')
    }
  }

  // PATCH /admin/unified-orders/:id/pricing and /milestones
  const patchPaths = [
    `/admin/unified-orders/${VALID_ORD_ID}/pricing`,
    `/admin/unified-orders/${VALID_ORD_ID}/milestones`,
  ]
  for (const p of patchPaths) {
    assert.equal(validateAdminProxyMethod('unified-orders', p, 'PATCH').ok, true)
    for (const bad of ['GET', 'POST', 'PUT', 'DELETE']) {
      const res = validateAdminProxyMethod('unified-orders', p, bad)
      assert.equal(res.ok, false, `Expected ${bad} ${p} to be blocked`)
      if (!res.ok) {
        assert.equal(res.status, 405)
        assert.equal(res.allow, 'PATCH')
      }
    }
  }

  // POST only /admin/unified-orders/payment-links/claim
  const claimPath = '/admin/unified-orders/payment-links/claim'
  assert.equal(validateAdminProxyMethod('unified-orders', claimPath, 'POST').ok, true)
  for (const bad of ['GET', 'PUT', 'PATCH', 'DELETE']) {
    const res = validateAdminProxyMethod('unified-orders', claimPath, bad)
    assert.equal(res.ok, false, `Expected ${bad} ${claimPath} to be blocked`)
    if (!res.ok) {
      assert.equal(res.status, 405)
      assert.equal(res.allow, 'POST')
    }
  }
})

test('unified orders permissions allow super_admin, orders, or custom-orders and reject invoices-only or disabled grants', () => {
  const superAdmin = makeGrant({ super_admin: true, pages: [] })
  const ordersGrant = makeGrant({ pages: ['orders'] })
  const customOrdersGrant = makeGrant({ pages: ['custom-orders'] })
  const invoicesOnly = makeGrant({ pages: ['invoices'] })
  const customersOnly = makeGrant({ pages: ['customers', 'products'] })
  const disabled = makeGrant({ enabled: false, super_admin: true, pages: ['orders'] })

  assert.equal(canAccessUnifiedOrders(superAdmin), true)
  assert.equal(resolveNavPermissions(superAdmin).canAccessUnifiedOrders, true)

  assert.equal(canAccessUnifiedOrders(ordersGrant), true)
  assert.equal(resolveNavPermissions(ordersGrant).canAccessUnifiedOrders, true)

  assert.equal(canAccessUnifiedOrders(customOrdersGrant), true)
  assert.equal(resolveNavPermissions(customOrdersGrant).canAccessUnifiedOrders, true)

  assert.equal(canAccessUnifiedOrders(invoicesOnly), false)
  assert.equal(resolveNavPermissions(invoicesOnly).canAccessUnifiedOrders, false)

  assert.equal(canAccessUnifiedOrders(customersOnly), false)
  assert.equal(canAccessUnifiedOrders(disabled), false)
  assert.equal(canAccessUnifiedOrders(null), false)

  const activeSession: StaffSession = {
    authenticated: true,
    pending_access: false,
    grant: ordersGrant,
    auth_provider: 'staff_iam',
    iam_profile: null,
    pages: [],
  }
  assert.equal(canAccessUnifiedOrders(activeSession), true)

  const pendingSession: StaffSession = {
    ...activeSession,
    pending_access: true,
  }
  assert.equal(canAccessUnifiedOrders(pendingSession), false)
})

test('BIGINT decimal string USD formatting, parsing, and payment progress compute accurately without float rounding', () => {
  assert.equal(formatBigIntUsd('10000'), '$100.00')
  assert.equal(formatBigIntUsd('0'), '$0.00')
  assert.equal(formatBigIntUsd('-250'), '-$2.50')
  assert.equal(formatBigIntUsd(null, { unpricedLabel: '未定价' }), '未定价')
  // Exceeds Number.MAX_SAFE_INTEGER (9007199254740991)
  assert.equal(formatBigIntUsd('900719925474099300'), '$9,007,199,254,740,993.00')
  assert.equal(centsToUsdInputString('900719925474099325'), '9007199254740993.25')
  assert.equal(centsToUsdInputString(null), '')

  const parsedLarge = parseUsdInputToCentsString('$9,007,199,254,740,993.25')
  assert.deepEqual(parsedLarge, { ok: true, cents: '900719925474099325' })
  assert.deepEqual(parseUsdInputToCentsString('1280.5'), { ok: true, cents: '128050' })
  assert.deepEqual(parseUsdInputToCentsString('', { allowEmpty: true }), { ok: true, cents: null })
  assert.equal(parseUsdInputToCentsString('-10').ok, false)
  assert.equal(parseUsdInputToCentsString('12.345').ok, false)
  assert.equal(parseUsdInputToCentsString('999999999999999999.99').ok, false)

  // BigInt half-up ratio matches backend calculateProductPaidRatioBps
  assert.equal(calculatePaidRatioBps('10000', '10000'), 10000)
  assert.equal(calculatePaidRatioBps('10500', '10000'), 10500)
  assert.equal(calculatePaidRatioBps('1', '20000'), 1)
  assert.equal(calculatePaidRatioBps('1', '20001'), 0)
  assert.equal(calculatePaidRatioBps('450000000000000', '9000000000000000001'), 0)
  assert.equal(calculatePaidRatioBps('450000000000000', '9000000000000000000'), 1)
  assert.equal(calculatePaidRatioBps('100', '0'), null)
  assert.equal(calculatePaidRatioBps('100', null), null)

  // $100 product + $5 shipping, paid $100 -> 100% of product, but shipping $5 shortfall blocks shipment
  const shippingDueOrder = makeUnifiedOrder({
    product_total_cents: '10000',
    shipping_fee_cents: '500',
    grand_total_cents: '10500',
    total_paid_cents: '10000',
    paid_ratio_bps: 10000,
  })
  const progDue = computeOrderPaymentProgress(shippingDueOrder, 'zh-CN')
  assert.equal(progDue.paidPercentLabel, '100%')
  assert.equal(progDue.barWidthPercent, 100)
  assert.equal(progDue.isProductPaidFull, true)
  assert.equal(progDue.isFullSettlementMet, false)
  assert.equal(progDue.isProductPaidButShippingDue, true)
  assert.equal(progDue.shippingShortfallCents, 500n)

  // Settled in full ($105 paid)
  const settledProg = computeOrderPaymentProgress(
    makeUnifiedOrder({ total_paid_cents: '10500', paid_ratio_bps: 10500 }),
    'zh-CN'
  )
  assert.equal(settledProg.paidPercentLabel, '105%')
  assert.equal(settledProg.barWidthPercent, 100)
  assert.equal(settledProg.isFullSettlementMet, true)
  assert.equal(settledProg.isProductPaidButShippingDue, false)

  // Unpriced order
  const unpricedProg = computeOrderPaymentProgress(
    makeUnifiedOrder({
      product_total_cents: null,
      grand_total_cents: null,
      total_paid_cents: '5000',
      paid_ratio_bps: null,
    }),
    'zh-CN'
  )
  assert.equal(unpricedProg.paidPercentLabel, '未定价')
  assert.equal(unpricedProg.isFullSettlementMet, false)
  assert.equal(unpricedProg.barWidthPercent, 0)
})

test('error code mapper produces clear Chinese operational prompts and flags conflicts & full-payment blocks', () => {
  const codes = [
    'ORDER_VERSION_CONFLICT',
    'FULL_PAYMENT_REQUIRED',
    'CUSTOMER_NOT_ACTIVE',
    'CUSTOMER_NOT_FOUND',
    'ORDER_NOT_FOUND',
    'ORDER_ACCESS_DENIED',
    'INVALID_ORDER_REQUEST',
    'ORDER_MASTER_UNAVAILABLE',
    'IAM_LOGIN_REQUIRED',
  ]

  for (const code of codes) {
    const zh = getUnifiedOrderErrorMessage(code, 'zh-CN')
    const en = getUnifiedOrderErrorMessage(code, 'en')
    assert.ok(zh.length >= 8, `Expected non-empty Chinese message for ${code}`)
    assert.ok(en.length >= 8, `Expected non-empty English message for ${code}`)
    assert.equal(/[\u4e00-\u9fff]/.test(zh), true, `Expected Chinese text for ${code}`)
  }

  const versionErr = new AdminApiError(409, 'Conflict', 'ORDER_VERSION_CONFLICT')
  const paymentErr = new AdminApiError(409, 'Conflict', 'FULL_PAYMENT_REQUIRED')
  const notFoundErr = new AdminApiError(404, 'Not Found', 'CUSTOMER_NOT_FOUND')

  assert.equal(isUnifiedOrderVersionConflict(versionErr), true)
  assert.equal(isUnifiedOrderVersionConflict(paymentErr), false)
  assert.equal(isFullPaymentRequiredError(paymentErr), true)
  assert.equal(isFullPaymentRequiredError(versionErr), false)
  assert.equal(
    formatUnifiedOrderError(notFoundErr, 'zh-CN'),
    getUnifiedOrderErrorMessage('CUSTOMER_NOT_FOUND', 'zh-CN')
  )
})

test('payload builders and 4-stage media grouping validate inputs safely', () => {
  const createPayload = buildCreateUnifiedOrderPayload({
    customer_no: '  cus10001 ',
    title: '  Custom Pendant  ',
    fulfillment_mode: 'bespoke',
    product_total_usd: '1,280.50',
    shipping_fee_usd: '25',
    threshold_policy_code: 'policy_b_default',
  })
  assert.deepEqual(createPayload, {
    customer_no: 'CUS10001',
    title: 'Custom Pendant',
    fulfillment_mode: 'bespoke',
    product_total_cents: '128050',
    shipping_fee_cents: '2500',
    threshold_policy_code: 'policy_b_default',
  })
  assert.throws(() =>
    buildCreateUnifiedOrderPayload({
      customer_no: 'INVALID',
      title: 'Ring',
      fulfillment_mode: 'standard',
      product_total_usd: '100',
      shipping_fee_usd: '0',
    })
  )

  const pricingPayload = buildUpdatePricingPayload({
    version: 3,
    product_total_usd: '150.00',
    shipping_fee_usd: '5.00',
    current_product_total_cents: '10000',
    current_shipping_fee_cents: '500',
  })
  assert.deepEqual(pricingPayload, {
    version: 3,
    product_total_cents: '15000',
  })
  assert.throws(() =>
    buildUpdatePricingPayload({
      version: 3,
      product_total_usd: '100.00',
      shipping_fee_usd: '5.00',
      current_product_total_cents: '10000',
      current_shipping_fee_cents: '500',
    })
  )

  const baseOrder = makeUnifiedOrder({ version: 4 })
  const msPayload = buildUpdateMilestonesPayload(baseOrder, {
    current_stage: 'ready',
    status: 'ready',
    sketch_at: '',
    cad_at: '',
    production_at: '',
    ready_at: '2026-12-23T12:30',
    shipping_at: '',
    delivered_at: '',
    shipping_carrier: 'FedEx',
    tracking_number: '778899',
    tracking_url: 'https://www.fedex.com/track?id=778899',
  })
  assert.equal(msPayload.version, 4)
  assert.equal(msPayload.current_stage, 'ready')
  assert.equal(msPayload.status, 'ready')
  assert.equal(msPayload.shipping_carrier, 'FedEx')
  assert.equal(msPayload.tracking_number, '778899')
  assert.equal(msPayload.tracking_url, 'https://www.fedex.com/track?id=778899')
  assert.ok(typeof msPayload.ready_at === 'string' && msPayload.ready_at.endsWith('Z'))

  // Reject non-https tracking URL
  assert.throws(() =>
    buildUpdateMilestonesPayload(baseOrder, {
      current_stage: 'production',
      status: 'active',
      sketch_at: '',
      cad_at: '',
      production_at: '',
      ready_at: '',
      shipping_at: '',
      delivered_at: '',
      shipping_carrier: '',
      tracking_number: '',
      tracking_url: 'http://insecure.example.com/track',
    })
  )

  const media: UnifiedOrderStageMedia[] = [
    {
      id: 'm1',
      gallery_kind: 'sketch',
      media_type: 'image',
      media_role: 'orig',
      media_url: 'https://img.3654u.top/1.jpg',
      crop_index: null,
      sort_order: 1,
      captured_at: null,
      snapshot_at: '2026-12-23T08:00:00.000Z',
    },
    {
      id: 'm2',
      gallery_kind: 'cad',
      media_type: 'image',
      media_role: 'crop',
      media_url: 'https://img.3654u.top/2.jpg',
      crop_index: 1,
      sort_order: 2,
      captured_at: null,
      snapshot_at: '2026-12-23T08:00:00.000Z',
    },
    {
      id: 'm3',
      gallery_kind: 'wax',
      media_type: 'image',
      media_role: 'orig',
      media_url: 'https://img.3654u.top/3.jpg',
      crop_index: null,
      sort_order: 3,
      captured_at: null,
      snapshot_at: '2026-12-23T08:00:00.000Z',
    },
    {
      id: 'm4',
      gallery_kind: 'casting',
      media_type: 'video',
      media_role: 'video',
      media_url: 'https://img.3654u.top/4.mp4',
      crop_index: null,
      sort_order: 4,
      captured_at: null,
      snapshot_at: '2026-12-23T08:00:00.000Z',
    },
    {
      id: 'm5',
      gallery_kind: 'finished',
      media_type: 'image',
      media_role: 'orig',
      media_url: 'https://img.3654u.top/5.jpg',
      crop_index: null,
      sort_order: 5,
      captured_at: null,
      snapshot_at: '2026-12-23T08:00:00.000Z',
    },
  ]
  const groups = groupStageMediaByFourStages(media)
  assert.equal(groups.length, 4)
  assert.deepEqual(
    groups.map(g => [g.labelZh, g.items.length]),
    [
      ['平面设计', 1],
      ['3D 设计', 1],
      ['生产制作', 2],
      ['成品实拍 / 补充素材', 1],
    ]
  )

  assert.equal(translateFulfillmentMode('bespoke', 'zh-CN'), '定制')
  assert.equal(translateFulfillmentMode('standard', 'zh-CN'), '标品')
  assert.equal(translateUnifiedOrderOrigin('legacy_flow', 'zh-CN'), '历史 Flow')
  assert.equal(translateUnifiedOrderStatus('completed', 'zh-CN'), '已完成')
  assert.equal(translateStudioStage('sketch', 'zh-CN'), '平面设计')
  assert.equal(translateStudioStage('cad', 'zh-CN'), '3D 设计')
  assert.equal(translateStudioStage('production', 'zh-CN'), '生产制作')
  assert.equal(translateStudioStage('ready', 'zh-CN'), '成品待发')
  assert.equal(translateStudioStage('shipping', 'zh-CN'), '产品交付')
  assert.equal(translateStudioStage('delivered', 'zh-CN'), '已签收')
})

test('Unified orders UI files enforce zero backdrop-blur, zero technical jargon, and preserve existing menus', () => {
  const uiFiles = [
    'app/(console)/unified-orders/page.tsx',
    'components/orders/unified-order-create-dialog.tsx',
    'components/orders/unified-order-detail-sheet.tsx',
    'components/layout/admin-shell.tsx',
    'components/layout/command-search.tsx',
  ]

  for (const rel of uiFiles) {
    const abs = path.join(ADMIN_SRC, rel)
    assert.equal(existsSync(abs), true, `Expected ${rel} to exist`)
    const src = readFileSync(abs, 'utf8')
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(src),
      false,
      `${rel} must not contain backdrop-blur or backdrop-filter`
    )
  }

  for (const rel of uiFiles.slice(0, 3)) {
    const src = readFileSync(path.join(ADMIN_SRC, rel), 'utf8')
    assert.equal(
      /HttpOnly|\bRedis\b|\bJWT\b|\bBFF\b|\bPostgreSQL\b|\bMedusa\b|\bBIGINT\b|\bCroper\b/i.test(
        src
      ),
      false,
      `${rel} must not expose low-level technical jargon in UI`
    )
    assert.equal(
      /统一订单|统一产品订单|\(CD\)|CD 订单|现货|平面草图|3D 建模|正式发货|物流发货/.test(src),
      false,
      `${rel} must not contain internal engineering copy, 现货, or retired stage labels`
    )
  }

  // Ensure unified-orders-api.ts itself never regresses to retired stage copy
  const apiSrc = readFileSync(path.join(ADMIN_SRC, 'lib/unified-orders-api.ts'), 'utf8')
  assert.equal(
    /平面草图|3D 建模|正式发货|物流发货/.test(apiSrc),
    false,
    'lib/unified-orders-api.ts must not contain retired stage labels'
  )

  // Ensure sidebar and command search do not expose 统一订单 / (CD) / (CUS)
  const shellSrc = readFileSync(path.join(ADMIN_SRC, 'components/layout/admin-shell.tsx'), 'utf8')
  const cmdSrc = readFileSync(path.join(ADMIN_SRC, 'components/layout/command-search.tsx'), 'utf8')
  assert.equal(/统一订单|\(CD\)|\(CUS\)/.test(shellSrc), false)
  assert.equal(/统一订单|\(CD\)|\(CUS\)/.test(cmdSrc), false)

  // Ensure customer-profiles list page drops noisy boilerplate
  const cusPageSrc = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/customer-profiles/page.tsx'),
    'utf8'
  )
  assert.equal(/\(CUS\)|未填写姓名|已设主邮箱|官网建档|统一管理正式客户编号/.test(cusPageSrc), false)

  // Consolidated sidebar: single 产品订单 (/unified-orders), single 客户 (/customer-profiles), 交易与账单 (/payment-bills)
  assert.equal(shellSrc.includes("navigate('/unified-orders')"), true)
  assert.equal(shellSrc.includes("navigate('/customer-profiles')"), true)
  assert.equal(shellSrc.includes("navigate('/payment-bills')"), true)
  assert.equal(shellSrc.includes("navigate('/orders')"), false)
  assert.equal(shellSrc.includes("navigate('/customers')"), false)
  assert.equal(shellSrc.includes('产品订单'), true)
  assert.equal(shellSrc.includes('交易与账单'), true)
  assert.equal(cmdSrc.includes('产品订单'), true)

  const ordersPageSrc = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/unified-orders/page.tsx'),
    'utf8'
  )
  assert.equal(ordersPageSrc.includes("t('产品订单', 'Product Orders')"), true)

  // Legacy deep-link route files must remain intact on disk to prevent 404s
  assert.equal(existsSync(path.join(ADMIN_SRC, 'app/(console)/orders/page.tsx')), true)
  assert.equal(existsSync(path.join(ADMIN_SRC, 'app/(console)/customers/page.tsx')), true)
})

test('standard orders expose media and suppress bespoke stages and progress bar', () => {
  const standardOrder = makeUnifiedOrder({
    order_no: '#4',
    fulfillment_mode: 'standard',
    current_stage: null,
    sketch_at: null,
    cad_at: null,
    production_at: null,
    ready_at: null,
  })
  const bespokeOrder = makeUnifiedOrder({ fulfillment_mode: 'bespoke' })

  assert.equal(isStandardOrder(standardOrder), true)
  assert.equal(isBespokeOrder(standardOrder), false)
  assert.equal(isStandardOrder(bespokeOrder), false)
  assert.equal(isBespokeOrder(bespokeOrder), true)

  assert.equal(shouldShowPaymentProgressBar('standard'), false)
  assert.equal(shouldShowPaymentProgressBar('bespoke'), true)

  assert.equal(shouldShowStageMediaSection('standard'), true)
  assert.equal(shouldShowStageMediaSection('bespoke'), true)

  assert.deepEqual(getVisibleMilestonesForOrder('standard'), ['shipping', 'delivered'])
  assert.deepEqual(getVisibleMilestonesForOrder('bespoke'), [
    'sketch',
    'cad',
    'production',
    'ready',
    'shipping',
    'delivered',
  ])

  const stdStatuses = getEditableStatusesForOrder('standard')
  assert.equal(stdStatuses.includes('ready'), false)
  assert.equal(stdStatuses.includes('shipped'), true)
  assert.equal(stdStatuses.includes('delivered'), true)

  const bespokeStatuses = getEditableStatusesForOrder('bespoke')
  assert.equal(bespokeStatuses.includes('ready'), true)

  // Standard order milestone payload strictly excludes bespoke stage fields even if populated in form state
  const stdPayload = buildUpdateMilestonesPayload(standardOrder, {
    current_stage: 'sketch',
    status: 'shipped',
    sketch_at: '2026-12-20T10:00',
    cad_at: '2026-12-21T10:00',
    production_at: '2026-12-22T10:00',
    ready_at: '2026-12-23T10:00',
    shipping_at: '2026-12-23T14:00',
    delivered_at: '',
    shipping_carrier: 'DHL',
    tracking_number: 'DHL-100',
    tracking_url: 'https://www.dhl.com/track?id=DHL-100',
  })
  assert.equal(stdPayload.current_stage, undefined)
  assert.equal(stdPayload.sketch_at, undefined)
  assert.equal(stdPayload.cad_at, undefined)
  assert.equal(stdPayload.production_at, undefined)
  assert.equal(stdPayload.ready_at, undefined)
  assert.equal(stdPayload.status, 'shipped')
  assert.equal(stdPayload.shipping_carrier, 'DHL')
  assert.equal(stdPayload.tracking_number, 'DHL-100')
  assert.ok(typeof stdPayload.shipping_at === 'string' && stdPayload.shipping_at.endsWith('Z'))

  // Static verification of UI gating in list page and detail sheet
  const listSrc = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/unified-orders/page.tsx'),
    'utf8'
  )
  const detailSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/orders/unified-order-detail-sheet.tsx'),
    'utf8'
  )
  assert.equal(listSrc.includes('shouldShowPaymentProgressBar(order.fulfillment_mode)'), true)
  assert.equal(listSrc.includes('order-standard-payment-'), true)
  assert.equal(detailSrc.includes('shouldShowPaymentProgressBar(detail.fulfillment_mode)'), true)
  assert.equal(detailSrc.includes('shouldShowStageMediaSection(detail.fulfillment_mode)'), true)
  assert.equal(detailSrc.includes('getVisibleMilestonesForOrder(detail.fulfillment_mode)'), true)
  assert.equal(detailSrc.includes('detail-standard-payment-status'), true)
  assert.ok(detailSrc.includes('finishedOnly={isStandard}'))
  assert.ok(detailSrc.includes('detail-toggle-quick-progress-btn'))
  assert.match(detailSrc, /if \(isStandard\) \{\s*void handleSubmitQuickProgress\(\)/)
  assert.equal(detailSrc.includes('detail-bespoke-stage-thresholds'), true)
  assert.equal(detailSrc.includes('computeBespokeStageReferences(detail, locale)'), true)
  assert.equal(detailSrc.includes('{showStageMedia ? ('), true)
})

test('bespoke Policy B reference thresholds compute exact BigInt stage targets, shortfalls, and full-settlement copy', () => {
  // 1) $1,200 product, $0 shipping, $420 paid (35%) -> $100 / $340 / $700 / $1,200
  const o1200 = makeUnifiedOrder({
    product_total_cents: '120000',
    shipping_fee_cents: '0',
    grand_total_cents: '120000',
    total_paid_cents: '42000',
    paid_ratio_bps: 3500,
    threshold_policy_code: null,
  })
  const r1200 = computeBespokeStageReferences(o1200, 'zh-CN')
  assert.ok(r1200)
  assert.equal(r1200.headlineLabel, '35%')
  assert.equal(r1200.barFillPercent, 35)
  assert.deepEqual(
    r1200.stages.map(s => [s.labelZh, s.thresholdCents, s.isMet, s.shortfallCents]),
    [
      ['平面设计', 10000n, true, 0n],
      ['3D 设计', 34000n, true, 0n],
      ['生产制作', 70000n, false, 28000n],
      ['产品交付', 120000n, false, 78000n],
    ]
  )
  assert.equal(r1200.ticks.length, 3)

  // 2) $2,800 product + $50 shipping = $2,850, $1,000 paid -> $100 / $660 / $1,500 / $2,850
  const o2800 = makeUnifiedOrder({
    product_total_cents: '280000',
    shipping_fee_cents: '5000',
    grand_total_cents: '285000',
    total_paid_cents: '100000',
    paid_ratio_bps: null,
  })
  const r2800 = computeBespokeStageReferences(o2800, 'zh-CN')
  assert.ok(r2800)
  assert.deepEqual(
    r2800.stages.map(s => [s.thresholdCents, s.isMet, s.shortfallCents]),
    [
      [10000n, true, 0n],
      [66000n, true, 0n],
      [150000n, false, 50000n],
      [285000n, false, 185000n],
    ]
  )
  assert.equal(r2800.stages[3].ratioLabel, '100% 含运费')

  // 3) $950 product + $30 shipping = $980, $980 paid -> "已结清（100% 含运费）" (NOT "103%")
  const o950Settled = makeUnifiedOrder({
    order_no: 'CD26DEC0003',
    product_total_cents: '95000',
    shipping_fee_cents: '3000',
    grand_total_cents: '98000',
    total_paid_cents: '98000',
    paid_ratio_bps: 10316,
  })
  const r950 = computeBespokeStageReferences(o950Settled, 'zh-CN')
  assert.ok(r950)
  assert.equal(r950.headlineLabel, '已结清（100% 含运费）')
  assert.equal(r950.barFillPercent, 100)
  assert.deepEqual(
    r950.stages.map(s => [s.thresholdCents, s.isMet, s.shortfallCents]),
    [
      [10000n, true, 0n],
      [29000n, true, 0n],
      [57500n, true, 0n],
      [98000n, true, 0n],
    ]
  )

  // True overpayment ($1,000 paid on $980 grand total)
  const o950Over = makeUnifiedOrder({
    ...o950Settled,
    total_paid_cents: '100000',
  })
  const r950Over = computeBespokeStageReferences(o950Over, 'zh-CN')
  assert.ok(r950Over)
  assert.equal(r950Over.headlineLabel, '已结清（超付 $20）')

  // 4) Product total < $100 ($80 product + $20 shipping) -> stages 1..3 capped at $80, ticks deduplicated
  const oSmall = makeUnifiedOrder({
    product_total_cents: '8000',
    shipping_fee_cents: '2000',
    grand_total_cents: '10000',
    total_paid_cents: '8000',
    paid_ratio_bps: 10000,
  })
  const rSmall = computeBespokeStageReferences(oSmall, 'zh-CN')
  assert.ok(rSmall)
  assert.deepEqual(
    rSmall.stages.map(s => [s.thresholdCents, s.isMet, s.shortfallCents]),
    [
      [8000n, true, 0n],
      [8000n, true, 0n],
      [8000n, true, 0n],
      [10000n, false, 2000n],
    ]
  )
  assert.equal(rSmall.ticks.length, 1)
  assert.equal(rSmall.ticks[0].barPositionPercent, 80)

  // 5) Unpriced (null) or zero product total -> returns null cleanly, headline "待登记产品总价"
  for (const nullPrice of [null, '0']) {
    const unpriced = makeUnifiedOrder({
      product_total_cents: nullPrice,
      shipping_fee_cents: '0',
      grand_total_cents: nullPrice,
      total_paid_cents: '0',
      paid_ratio_bps: null,
    })
    assert.equal(computeBespokeStageReferences(unpriced, 'zh-CN'), null)
    const prog = computeOrderPaymentProgress(unpriced, 'zh-CN')
    assert.equal(formatBespokeProgressHeadline(prog, { locale: 'zh-CN' }), '待登记产品总价')
  }
})

test('table primitive and order/customer list first columns keep consistent px-4 text-left alignment', () => {
  const tableSrc = readFileSync(path.join(ADMIN_SRC, 'components/ui/table.tsx'), 'utf8')
  assert.match(tableSrc, /TableHead[\s\S]*px-4 text-left align-middle/)
  assert.match(tableSrc, /TableCell[\s\S]*px-4 py-3\.5 text-left align-middle/)

  // First column in /unified-orders and /customer-profiles must render flush-left monospace text without px-2 pill indent
  const ordersPageSrc = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/unified-orders/page.tsx'),
    'utf8'
  )
  const cusPageSrc = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/customer-profiles/page.tsx'),
    'utf8'
  )
  assert.equal(ordersPageSrc.includes('bg-[#0B0B0B] px-2 py-0.5 font-mono'), false)
  assert.equal(cusPageSrc.includes('bg-[#0B0B0B] px-2 py-0.5 font-mono'), false)
  assert.equal(
    ordersPageSrc.includes('font-mono text-xs font-semibold tabular-nums text-foreground'),
    true
  )
  assert.equal(
    cusPageSrc.includes('font-mono text-xs font-semibold tabular-nums text-foreground'),
    true
  )
})

test('streamlined 1-click stage advance, logistics payload, cancel payload, and removal of manual datetime/status selects', () => {
  const fixedNow = new Date('2026-12-23T13:30:00.000Z')

  // Automatic stage -> status mapping
  assert.equal(deriveStatusForStage('sketch'), 'active')
  assert.equal(deriveStatusForStage('cad'), 'active')
  assert.equal(deriveStatusForStage('production'), 'active')
  assert.equal(deriveStatusForStage('ready'), 'ready')
  assert.equal(deriveStatusForStage('shipping'), 'shipped')
  assert.equal(deriveStatusForStage('delivered'), 'delivered')

  // Bespoke smart next-action progression
  const bespokeSteps: Array<[UnifiedOrder['current_stage'], string, 'direct' | 'open_logistics']> = [
    [null, '开始平面设计', 'direct'],
    ['sketch', '进入 3D 设计', 'direct'],
    ['cad', '进入生产制作', 'direct'],
    ['production', '标记成品待发', 'direct'],
    ['ready', '填写物流并交付', 'open_logistics'],
    ['shipping', '标记已签收', 'direct'],
  ]
  for (const [stage, expectedLabel, expectedKind] of bespokeSteps) {
    const action = getNextMilestoneAction(
      makeUnifiedOrder({ fulfillment_mode: 'bespoke', current_stage: stage, status: 'active' })
    )
    assert.ok(action, `Expected action for bespoke stage ${String(stage)}`)
    assert.equal(action.labelZh, expectedLabel)
    assert.equal(action.kind, expectedKind)
  }
  assert.equal(
    getNextMilestoneAction(
      makeUnifiedOrder({ fulfillment_mode: 'bespoke', current_stage: 'delivered', status: 'delivered' })
    ),
    null
  )
  assert.equal(
    getNextMilestoneAction(
      makeUnifiedOrder({ fulfillment_mode: 'bespoke', current_stage: 'cad', status: 'cancelled' })
    ),
    null
  )

  // Standard smart next-action progression
  const stdUnshipped = getNextMilestoneAction(
    makeUnifiedOrder({ fulfillment_mode: 'standard', current_stage: null, status: 'active' })
  )
  assert.ok(stdUnshipped)
  assert.equal(stdUnshipped.targetStage, 'shipping')
  assert.equal(stdUnshipped.kind, 'open_logistics')
  assert.equal(stdUnshipped.labelZh, '填写物流并交付')

  const stdShipped = getNextMilestoneAction(
    makeUnifiedOrder({ fulfillment_mode: 'standard', current_stage: 'shipping', status: 'shipped' })
  )
  assert.ok(stdShipped)
  assert.equal(stdShipped.targetStage, 'delivered')
  assert.equal(stdShipped.kind, 'direct')
  assert.equal(stdShipped.labelZh, '标记已签收')

  assert.equal(
    getNextMilestoneAction(
      makeUnifiedOrder({ fulfillment_mode: 'standard', current_stage: 'delivered', status: 'delivered' })
    ),
    null
  )

  // Auto-timestamp & auto-status payload for 1-click stage advance
  const bespokeOrder = makeUnifiedOrder({ version: 5, fulfillment_mode: 'bespoke', current_stage: 'sketch' })
  assert.deepEqual(buildAdvanceStagePayload(bespokeOrder, 'cad', fixedNow), {
    version: 5,
    current_stage: 'cad',
    status: 'active',
    cad_at: '2026-12-23T13:30:00.000Z',
  })
  assert.deepEqual(buildAdvanceStagePayload(bespokeOrder, 'ready', fixedNow), {
    version: 5,
    current_stage: 'ready',
    status: 'ready',
    ready_at: '2026-12-23T13:30:00.000Z',
  })

  // Standard order rejects bespoke stages
  const stdOrder = makeUnifiedOrder({ version: 3, fulfillment_mode: 'standard', current_stage: null })
  assert.throws(() => buildAdvanceStagePayload(stdOrder, 'sketch', fixedNow))
  assert.deepEqual(buildAdvanceStagePayload(stdOrder, 'delivered', fixedNow), {
    version: 3,
    current_stage: 'delivered',
    status: 'delivered',
    delivered_at: '2026-12-23T13:30:00.000Z',
  })

  // Lightweight logistics payload: deliver mode + edit-only mode + https validation
  assert.deepEqual(
    buildLogisticsUpdatePayload(
      stdOrder,
      {
        shipping_carrier: 'FedEx',
        tracking_number: 'FX-888',
        tracking_url: 'https://www.fedex.com/track?id=FX-888',
        markAsShipped: true,
      },
      fixedNow
    ),
    {
      version: 3,
      current_stage: 'shipping',
      status: 'shipped',
      shipping_at: '2026-12-23T13:30:00.000Z',
      shipping_carrier: 'FedEx',
      tracking_number: 'FX-888',
      tracking_url: 'https://www.fedex.com/track?id=FX-888',
    }
  )
  assert.deepEqual(
    buildLogisticsUpdatePayload(
      stdOrder,
      {
        shipping_carrier: 'UPS',
        tracking_number: '',
        tracking_url: '',
        markAsShipped: false,
      },
      fixedNow
    ),
    {
      version: 3,
      shipping_carrier: 'UPS',
    }
  )
  assert.throws(() =>
    buildLogisticsUpdatePayload(stdOrder, {
      shipping_carrier: '',
      tracking_number: '',
      tracking_url: 'http://insecure.example.com',
      markAsShipped: false,
    })
  )

  // Cancel payload
  assert.deepEqual(buildCancelOrderPayload(stdOrder), {
    version: 3,
    status: 'cancelled',
  })

  // Static check: manual datetime-local inputs & 8-status dropdown are completely gone from detail sheet
  const detailSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/orders/unified-order-detail-sheet.tsx'),
    'utf8'
  )
  assert.equal(/type="datetime-local"/.test(detailSrc), false)
  assert.equal(/edit-milestones-status-select|edit-milestones-stage-select/.test(detailSrc), false)
  assert.equal(detailSrc.includes('smart-advance-stage-btn'), true)
  assert.equal(detailSrc.includes('detail-logistics-card'), true)
  assert.equal(detailSrc.includes('edit-logistics-form'), true)
  assert.equal(detailSrc.includes('trigger-cancel-order-btn'), true)
})

test('Phase 3C: claim permissions, allocation validation, idempotency reuse, payment link summary, and zero refund buttons', () => {
  // Permission matrix for POST /admin/unified-orders/payment-links/claim
  assert.equal(canClaimPaymentLinks(makeGrant({ super_admin: true })), true)
  assert.equal(
    canClaimPaymentLinks(
      makeGrant({ custom_order_role: 'finance', pages: ['invoices', 'orders'] })
    ),
    true
  )
  assert.equal(
    canClaimPaymentLinks(
      makeGrant({ custom_order_role: 'admin', pages: ['invoices', 'custom-orders'] })
    ),
    true
  )
  assert.equal(
    canClaimPaymentLinks(
      makeGrant({ custom_order_role: 'staff', pages: ['invoices', 'orders'] })
    ),
    false
  )
  assert.equal(
    canClaimPaymentLinks(makeGrant({ custom_order_role: 'finance', pages: ['orders'] })),
    false
  )
  assert.equal(
    canClaimPaymentLinks(makeGrant({ custom_order_role: 'finance', pages: ['invoices'] })),
    false
  )
  assert.equal(canClaimPaymentLinks(makeGrant({ enabled: false, super_admin: true })), false)

  // Default allocation for single order = min(claimable_cents, order unpaid balance)
  const ordA = makeUnifiedOrder({
    id: 'ORD_A',
    order_no: 'CD26DEC0001',
    version: 2,
    product_total_cents: '100000',
    shipping_fee_cents: '0',
    grand_total_cents: '100000',
    total_paid_cents: '30000',
  })
  const ordB = makeUnifiedOrder({
    id: 'ORD_B',
    order_no: 'CD26DEC0002',
    version: 3,
    product_total_cents: '50000',
    shipping_fee_cents: '0',
    grand_total_cents: '50000',
    total_paid_cents: '0',
  })
  assert.equal(computeDefaultClaimAmountCents(90000n, ordA), 70000n)
  assert.equal(computeDefaultClaimAmountCents(40000n, ordA), 40000n)

  // Multi-order split validation
  const okSplit = validateAndBuildClaimPayload({
    source: 'medusa_invoice',
    ref: '1024',
    claimableCents: 100000n,
    rows: [
      { order: ordA, amountUsd: '600.00' },
      { order: ordB, amountUsd: '400.00' },
    ],
    reason: '',
    locale: 'zh-CN',
  })
  assert.equal(okSplit.ok, true)
  if (okSplit.ok) {
    assert.equal(okSplit.totalClaimCents, 100000n)
    assert.equal(okSplit.remainingAfterClaimCents, 0n)
    assert.equal(okSplit.payload.reason, '运营台账单关联认领')
    assert.deepEqual(okSplit.payload.items, [
      { order_id: 'ORD_A', version: 2, amount_cents: '60000' },
      { order_id: 'ORD_B', version: 3, amount_cents: '40000' },
    ])

    // Stable Idempotency-Key reuse on retry, new key on change
    const firstKey = resolveStableClaimIdempotencyKey(null, okSplit.payload)
    const retryKey = resolveStableClaimIdempotencyKey(firstKey, { ...okSplit.payload })
    assert.equal(retryKey.key, firstKey.key)
    const changedKey = resolveStableClaimIdempotencyKey(firstKey, {
      ...okSplit.payload,
      reason: 'Updated reason',
    })
    assert.notEqual(changedKey.key, firstKey.key)
  }

  // Exceeds claimable balance
  const overClaimable = validateAndBuildClaimPayload({
    source: 'medusa_invoice',
    ref: '1024',
    claimableCents: 50000n,
    rows: [
      { order: ordA, amountUsd: '400.00' },
      { order: ordB, amountUsd: '200.00' },
    ],
  })
  assert.equal(overClaimable.ok, false)

  // Exceeds single order unpaid balance ($700)
  const overOrderUnpaid = validateAndBuildClaimPayload({
    source: 'medusa_invoice',
    ref: '1024',
    claimableCents: 100000n,
    rows: [{ order: ordA, amountUsd: '800.00' }],
  })
  assert.equal(overOrderUnpaid.ok, false)

  // Payment link summary totals
  const sampleLinks: OrderPaymentLink[] = [
    {
      id: 'pl_1',
      gateway_family: 'ocean',
      entry_kind: 'claim',
      target_kind: 'order',
      order_id: 'ORD_A',
      order_no: 'CD26DEC0001',
      invoice_ref: '1024',
      delta_cents: '50000',
      currency_code: 'usd',
      occurred_at: '2026-12-23T10:00:00.000Z',
    },
    {
      id: 'pl_2',
      gateway_family: 'ocean',
      entry_kind: 'refund',
      target_kind: 'order',
      order_id: 'ORD_A',
      order_no: 'CD26DEC0001',
      invoice_ref: '1024',
      delta_cents: '-10000',
      currency_code: 'usd',
      occurred_at: '2026-12-23T11:00:00.000Z',
    },
  ]
  assert.deepEqual(summarizeOrderPaymentLinks(sampleLinks), {
    grossCents: 50000n,
    refundedCents: 10000n,
    netCents: 40000n,
  })

  // Financial redline & zero backdrop-blur check across order & payment-bill detail components
  const financialFiles = [
    'components/ui/anchored-popover.tsx',
    'components/orders/unified-order-detail-sheet.tsx',
    'components/payment-bills/payment-bill-claim-panel.tsx',
    'components/payment-bills/payment-bill-detail-sheet.tsx',
    'components/payment-bills/create-payment-bill-sheet.tsx',
  ]
  for (const rel of financialFiles) {
    const src = readFileSync(path.join(ADMIN_SRC, rel), 'utf8')
    assert.equal(/backdrop-blur|backdrop-filter/i.test(src), false, `${rel} must not use backdrop-blur`)
    assert.equal(
      /发起退款|执行退款|标记退款成功|申请退款/.test(src),
      false,
      `${rel} must never expose backend refund execution buttons`
    )
  }
})

test('anchored stage progression popover covers all 4 payment-gate states and delegates thresholds to @d4u/contracts', () => {
  const fixedNow = new Date('2026-12-23T14:00:00.000Z')
  const bespokePartial = makeUnifiedOrder({
    fulfillment_mode: 'bespoke',
    product_total_cents: '120000',
    shipping_fee_cents: '3000',
    grand_total_cents: '123000',
    total_paid_cents: '42000',
    paid_ratio_bps: 3500,
    current_stage: 'sketch',
    version: 4,
  })

  // State 1: Intermediate stage threshold met (cad requires $340, paid $420)
  const metModel = buildStageAdvancePopoverModel(bespokePartial, 'cad', 'zh-CN')
  assert.equal(metModel.state, 'met_intermediate')
  assert.equal(metModel.canSubmit, true)
  assert.equal(metModel.requiresUnderThresholdConfirm, false)
  assert.equal(metModel.showLogisticsForm, false)
  assert.equal(metModel.confirmButtonLabel, '确认推进')
  assert.equal(metModel.thresholdFormatted, '$340.00')
  assert.equal(metModel.paidFormatted, '$420.00')

  // State 2: Intermediate stage under threshold (production requires $700, paid $420 -> shortfall $280, explicit confirm allowed)
  const underModel = buildStageAdvancePopoverModel(bespokePartial, 'production', 'zh-CN')
  assert.equal(underModel.state, 'under_threshold_intermediate')
  assert.equal(underModel.canSubmit, true)
  assert.equal(underModel.requiresUnderThresholdConfirm, true)
  assert.equal(underModel.shortfallFormatted, '$280.00')
  assert.equal(underModel.confirmButtonLabel, '仍要确认进入下一步')
  const underPayload = buildAdvanceStagePayload(bespokePartial, 'production', fixedNow, 'zh-CN', {
    confirmUnderThreshold: underModel.requiresUnderThresholdConfirm,
  })
  assert.equal(underPayload.confirm_under_threshold, true)

  // State 3: Delivery stage under 100% settlement -> hard blocked (cannot submit)
  const blockedDelivery = buildStageAdvancePopoverModel(
    makeUnifiedOrder({
      fulfillment_mode: 'bespoke',
      product_total_cents: '120000',
      shipping_fee_cents: '3000',
      grand_total_cents: '123000',
      total_paid_cents: '120000',
    }),
    'shipping',
    'zh-CN'
  )
  assert.equal(blockedDelivery.state, 'blocked_delivery')
  assert.equal(blockedDelivery.canSubmit, false)
  assert.equal(blockedDelivery.requiresUnderThresholdConfirm, false)
  assert.equal(blockedDelivery.showLogisticsForm, false)
  assert.equal(blockedDelivery.shortfallFormatted, '$30.00')

  // State 4: Delivery stage 100% settled (standard or bespoke) -> submittable with logistics form
  const metDelivery = buildStageAdvancePopoverModel(
    makeUnifiedOrder({
      fulfillment_mode: 'standard',
      product_total_cents: '95000',
      shipping_fee_cents: '3000',
      grand_total_cents: '98000',
      total_paid_cents: '98000',
    }),
    'shipping',
    'zh-CN'
  )
  assert.equal(metDelivery.state, 'met_delivery')
  assert.equal(metDelivery.canSubmit, true)
  assert.equal(metDelivery.showLogisticsForm, true)
  assert.equal(metDelivery.confirmButtonLabel, '确认交付')
  assert.equal(metDelivery.paidRatioLabel, '100%')

  // Single source of truth check: admin lib imports threshold/gate logic from @d4u/contracts instead of hardcoding Policy B constants
  const apiSrc = readFileSync(path.join(ADMIN_SRC, 'lib/unified-orders-api.ts'), 'utf8')
  assert.equal(apiSrc.includes('computeUnifiedOrderStageThresholds'), true)
  assert.equal(apiSrc.includes('evaluateUnifiedOrderStagePaymentGate'), true)
  assert.equal(apiSrc.includes('DEFAULT_BESPOKE_DEPOSIT_CENTS'), false)

  // Detail sheet wires AnchoredPopover for stage progression with all 4 payment-gate test IDs
  const detailSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/orders/unified-order-detail-sheet.tsx'),
    'utf8'
  )
  assert.equal(detailSrc.includes('AnchoredPopover'), true)
  assert.equal(detailSrc.includes('stage-advance-popover'), true)
  assert.equal(detailSrc.includes('stage-popover-met-box'), true)
  assert.equal(detailSrc.includes('stage-popover-under-threshold-warning'), true)
  assert.equal(detailSrc.includes('stage-popover-delivery-blocked'), true)
  assert.equal(detailSrc.includes('stage-popover-delivery-met'), true)
  assert.equal(detailSrc.includes('stage-popover-confirm-btn'), true)
})

test('customer-profiles order count button links to /unified-orders with customer_profile_id filter and removable pill', () => {
  assert.equal(
    buildCustomerOrdersHref('cus6290'),
    '/unified-orders?customer_profile_id=CUS6290&customer_code=CUS6290'
  )

  assert.deepEqual(
    parseUnifiedOrdersCustomerFilter(
      new URLSearchParams('customer_profile_id=cus6290&customer_code=cus6290')
    ),
    { customerProfileId: 'CUS6290', customerCode: 'CUS6290' }
  )
  assert.deepEqual(
    parseUnifiedOrdersCustomerFilter(new URLSearchParams('customer_profile_id=CUS6290')),
    { customerProfileId: 'CUS6290', customerCode: 'CUS6290' }
  )
  assert.deepEqual(
    parseUnifiedOrdersCustomerFilter(new URLSearchParams('customer_profile_id=bad_id')),
    { customerProfileId: null, customerCode: null }
  )

  assert.equal(
    buildUnifiedOrdersClearCustomerUrl(
      new URLSearchParams('customer_profile_id=CUS6290&customer_code=CUS6290')
    ),
    '/unified-orders'
  )
  assert.equal(
    buildUnifiedOrdersClearCustomerUrl(
      new URLSearchParams('customer_profile_id=CUS6290&customer_code=CUS6290&q=CD26DEC')
    ),
    '/unified-orders?q=CD26DEC'
  )

  const cusPageSrc = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/customer-profiles/page.tsx'),
    'utf8'
  )
  assert.equal(cusPageSrc.includes('customer-profile-order-count-btn-'), true)
  assert.equal(cusPageSrc.includes('buildCustomerOrdersHref(p.customer_no)'), true)
  assert.equal(cusPageSrc.includes('onClick={e => e.stopPropagation()}'), true)

  const cusDetailSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/customers/customer-profile-detail-sheet.tsx'),
    'utf8'
  )
  assert.equal(cusDetailSrc.includes('profile-detail-orders-link-btn'), true)
  assert.equal(cusDetailSrc.includes('buildCustomerOrdersHref(profile.customer_no)'), true)

  const ordersPageSrc = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/unified-orders/page.tsx'),
    'utf8'
  )
  assert.equal(ordersPageSrc.includes('customer_profile_id: customerProfileId || undefined'), true)
  assert.equal(ordersPageSrc.includes('unified-orders-customer-filter-pill'), true)
  assert.equal(ordersPageSrc.includes('unified-orders-customer-filter-clear'), true)
  assert.equal(ordersPageSrc.includes('buildUnifiedOrdersClearCustomerUrl'), true)
})

test('Item 523 Phase 5B: proxy-guard allowlists products search & manual-refunds with strict HTTP methods', () => {
  // GET /admin/unified-orders/products
  const prodSeg = validateAdminProxySegments(['unified-orders', 'products'])
  assert.equal(prodSeg.ok, true)
  if (prodSeg.ok) {
    assert.equal(prodSeg.adminPath, '/admin/unified-orders/products')
    assert.equal(validateAdminProxyMethod('unified-orders', prodSeg.adminPath, 'GET').ok, true)
    for (const bad of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      const m = validateAdminProxyMethod('unified-orders', prodSeg.adminPath, bad)
      assert.equal(m.ok, false, `Expected ${bad} /admin/unified-orders/products to be rejected`)
      if (!m.ok) {
        assert.equal(m.status, 405)
        assert.equal(m.allow, 'GET')
      }
    }
  }

  // POST /admin/unified-orders/:id/manual-refunds
  const refundSeg = validateAdminProxySegments(['unified-orders', VALID_ORD_ID, 'manual-refunds'])
  assert.equal(refundSeg.ok, true)
  if (refundSeg.ok) {
    assert.equal(refundSeg.adminPath, `/admin/unified-orders/${VALID_ORD_ID}/manual-refunds`)
    assert.equal(validateAdminProxyMethod('unified-orders', refundSeg.adminPath, 'POST').ok, true)
    for (const bad of ['GET', 'PATCH', 'PUT', 'DELETE']) {
      const m = validateAdminProxyMethod('unified-orders', refundSeg.adminPath, bad)
      assert.equal(m.ok, false, `Expected ${bad} ${refundSeg.adminPath} to be rejected`)
      if (!m.ok) {
        assert.equal(m.status, 405)
        assert.equal(m.allow, 'POST')
      }
    }
  }

  // Blocked reserved / malformed subpaths
  for (const blocked of [
    ['unified-orders', 'manual-refunds'],
    ['unified-orders', 'products', 'pricing'],
    ['unified-orders', 'products', 'manual-refunds'],
    ['unified-orders', VALID_ORD_ID, 'manual-refunds', 'extra'],
  ]) {
    assert.equal(
      validateAdminProxySegments(blocked).ok,
      false,
      `Expected ${JSON.stringify(blocked)} to be rejected`
    )
  }
})

test('Item 523 Phase 5B: manual refund permissions, payload validation, stable key, 409 mapping, and offline-only UI', () => {
  // IAM permissions: super_admin, or (finance|admin role) + (orders|custom-orders) page
  assert.equal(canRecordManualRefund(makeGrant({ super_admin: true })), true)
  assert.equal(
    canRecordManualRefund(makeGrant({ custom_order_role: 'finance', pages: ['orders'] })),
    true
  )
  assert.equal(
    canRecordManualRefund(makeGrant({ custom_order_role: 'admin', pages: ['custom-orders'] })),
    true
  )
  assert.equal(
    canRecordManualRefund(makeGrant({ custom_order_role: 'staff', pages: ['orders'] })),
    false
  )
  assert.equal(
    canRecordManualRefund(makeGrant({ custom_order_role: 'finance', pages: ['invoices'] })),
    false
  )
  assert.equal(
    canRecordManualRefund(makeGrant({ enabled: false, super_admin: true })),
    false
  )

  // Channel translations
  assert.equal(translateManualRefundChannel('paypal_manual', 'zh-CN'), 'PayPal 线下')
  assert.equal(translateManualRefundChannel('oceanpayment_manual', 'zh-CN'), 'Oceanpayment 线下')
  assert.equal(translateManualRefundChannel('bank_transfer', 'zh-CN'), '银行转账')
  assert.equal(translateManualRefundChannel('other', 'zh-CN'), '其他')

  // Refundable positive links filter
  const links: OrderPaymentLink[] = [
    {
      id: 'lnk_pos_1',
      gateway_family: 'paypal',
      entry_kind: 'capture',
      target_kind: 'order',
      order_id: VALID_ORD_ID,
      order_no: 'CD26DEC0001',
      invoice_ref: '200100',
      delta_cents: '10000',
      currency_code: 'usd',
      occurred_at: '2026-12-23T08:00:00.000Z',
    },
    {
      id: 'lnk_neg_1',
      gateway_family: 'paypal',
      entry_kind: 'refund',
      target_kind: 'order',
      order_id: VALID_ORD_ID,
      order_no: 'CD26DEC0001',
      invoice_ref: '200100',
      delta_cents: '-2000',
      currency_code: 'usd',
      occurred_at: '2026-12-23T09:00:00.000Z',
    },
  ]
  assert.deepEqual(
    getManualRefundableSourceLinks(links).map(l => l.id),
    ['lnk_pos_1']
  )

  // Rejects <= 0, > netPaid, missing reason, and > selected source
  assert.equal(
    validateAndBuildManualRefundPayload({
      amountUsd: '0',
      netPaidCents: '8000',
      refundChannel: 'paypal_manual',
      reason: 'Customer cancelled item',
    }).ok,
    false
  )
  assert.equal(
    validateAndBuildManualRefundPayload({
      amountUsd: '80.01',
      netPaidCents: '8000',
      refundChannel: 'paypal_manual',
      reason: 'Too much',
    }).ok,
    false
  )
  assert.equal(
    validateAndBuildManualRefundPayload({
      amountUsd: '50.00',
      netPaidCents: '8000',
      refundChannel: 'paypal_manual',
      reason: '   ',
    }).ok,
    false
  )
  assert.equal(
    validateAndBuildManualRefundPayload({
      amountUsd: '60.00',
      netPaidCents: '10000',
      refundChannel: 'bank_transfer',
      reason: 'Partial refund',
      sourcePaymentLinkId: 'lnk_pos_1',
      sourceLinkDeltaCents: '5000',
    }).ok,
    false
  )

  // Valid manual refund converts to positive safe integer amount_cents
  const valid = validateAndBuildManualRefundPayload({
    amountUsd: '35.50',
    netPaidCents: '8000',
    refundChannel: 'oceanpayment_manual',
    reason: 'Finance refunded via Oceanpayment portal',
    externalRefundRef: 'OP-REF-991',
    sourcePaymentLinkId: 'lnk_pos_1',
    sourceLinkDeltaCents: '10000',
  })
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.equal(valid.payloadWithoutKey.amount_cents, 3550)
    assert.equal(typeof valid.payloadWithoutKey.amount_cents, 'number')
    assert.equal(valid.payloadWithoutKey.refund_channel, 'oceanpayment_manual')
    assert.equal(valid.payloadWithoutKey.external_refund_ref, 'OP-REF-991')
    assert.equal(valid.payloadWithoutKey.source_payment_link_id, 'lnk_pos_1')

    // Stable key reused on identical retry, rotated on change
    let counter = 0
    const gen = () => `mref_test_${++counter}`
    const k1 = resolveStableManualRefundIdempotencyKey(null, valid.payloadWithoutKey, gen)
    const k2 = resolveStableManualRefundIdempotencyKey(k1, valid.payloadWithoutKey, gen)
    assert.equal(k1.key, k2.key)
    const k3 = resolveStableManualRefundIdempotencyKey(
      k2,
      { ...valid.payloadWithoutKey, amount_cents: 4000 },
      gen
    )
    assert.notEqual(k3.key, k2.key)
  }

  // 409 error codes map to friendly Chinese copy
  const conflictErr = new AdminApiError(409, 'conflict', 'REFUND_EXCEEDS_NET_PAID')
  assert.equal(isManualRefundConflictError(conflictErr), true)
  assert.match(formatUnifiedOrderError(conflictErr, 'zh-CN'), /超过该订单当前净实付余额/)
  assert.match(getUnifiedOrderErrorMessage('REFUND_EXCEEDS_SOURCE', 'zh-CN'), /剩余可退余额/)
  assert.match(getUnifiedOrderErrorMessage('REFUND_BALANCE_CONFLICT', 'zh-CN'), /刷新最新订单/)

  // Static checks on ManualRefundDialog: offline-only notice, zero backdrop-blur, zero auto-refund jargon
  const refundDialogSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/orders/manual-refund-dialog.tsx'),
    'utf8'
  )
  assert.equal(/backdrop-blur|backdrop-filter/i.test(refundDialogSrc), false)
  assert.equal(refundDialogSrc.includes('manual-refund-offline-notice'), true)
  assert.equal(
    refundDialogSrc.includes('仅登记财务在商户后台完成的线下退款，系统不会向支付平台发起自动退款'),
    true
  )
  assert.equal(/发起退款|执行退款|申请退款/.test(refundDialogSrc), false)
})

test('Item 523 Phase 5B: mandatory product binding on create order and ownerless bill multi-order claim', () => {
  // Standard order MUST select a product_id
  assert.throws(
    () =>
      buildCreateUnifiedOrderPayload({
        customer_no: 'CUS10001',
        title: '18K Cuban Chain',
        fulfillment_mode: 'standard',
        product_total_usd: '500.00',
        shipping_fee_usd: '20.00',
      }),
    /标品订单必须选择已上架商品/
  )

  // Standard order with product_id + variant_id succeeds
  const stdPayload = buildCreateUnifiedOrderPayload({
    customer_no: 'CUS10001',
    title: '18K Cuban Chain',
    fulfillment_mode: 'standard',
    product_total_usd: '500.00',
    shipping_fee_usd: '20.00',
    product_id: 'prod_cuban_18k',
    variant_id: 'var_cuban_20in',
  })
  assert.equal(stdPayload.product_id, 'prod_cuban_18k')
  assert.equal(stdPayload.variant_id, 'var_cuban_20in')

  // Bespoke order without product_id defaults to generic custom product (omits product_id)
  const bespokeDefault = buildCreateUnifiedOrderPayload({
    customer_no: 'CUS10001',
    title: 'Bespoke Dragon Pendant',
    fulfillment_mode: 'bespoke',
    product_total_usd: '1200.00',
    shipping_fee_usd: '0',
  })
  assert.equal('product_id' in bespokeDefault, false)

  // Bespoke order can also explicitly specify a catalog product
  const bespokeConcrete = buildCreateUnifiedOrderPayload({
    customer_no: 'CUS10001',
    title: 'Custom Cuban Variant',
    fulfillment_mode: 'bespoke',
    product_total_usd: '1200.00',
    shipping_fee_usd: '0',
    product_id: 'prod_cuban_18k',
  })
  assert.equal(bespokeConcrete.product_id, 'prod_cuban_18k')

  // Ownerless manual invoice (claimable_cents = $200) can be split across 2 orders
  const ordA = makeUnifiedOrder({
    id: 'ORD_A',
    order_no: 'CD26DEC0010',
    origin: 'legacy_custom',
    grand_total_cents: '15000',
    total_paid_cents: '0',
    version: 1,
  })
  const ordB = makeUnifiedOrder({
    id: 'ORD_B',
    order_no: 'CD26DEC0011',
    origin: 'website_checkout',
    fulfillment_mode: 'standard',
    grand_total_cents: '10000',
    total_paid_cents: '0',
    version: 2,
  })
  const splitClaim = validateAndBuildClaimPayload({
    source: 'medusa_invoice',
    ref: '200999',
    claimableCents: 20000n,
    rows: [
      { order: ordA, amountUsd: '120.00' },
      { order: ordB, amountUsd: '80.00' },
    ],
    reason: 'Ownerless bill split across two CD orders',
  })
  assert.equal(splitClaim.ok, true)
  if (splitClaim.ok) {
    assert.equal(splitClaim.totalClaimCents, 20000n)
    assert.equal(splitClaim.remainingAfterClaimCents, 0n)
    assert.equal(splitClaim.payload.items.length, 2)
  }

  // Exceeding claimable_cents is blocked in real time
  const overClaim = validateAndBuildClaimPayload({
    source: 'medusa_invoice',
    ref: '200999',
    claimableCents: 20000n,
    rows: [
      { order: ordA, amountUsd: '150.00' },
      { order: ordB, amountUsd: '60.00' },
    ],
  })
  assert.equal(overClaim.ok, false)

  // Static checks on product selector and generic badge
  const createDialogSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/orders/unified-order-create-dialog.tsx'),
    'utf8'
  )
  const detailSheetSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/orders/unified-order-detail-sheet.tsx'),
    'utf8'
  )
  const listPageSrc = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/unified-orders/page.tsx'),
    'utf8'
  )
  assert.equal(createDialogSrc.includes('create-order-product-section'), true)
  assert.equal(createDialogSrc.includes('create-order-generic-product-default'), true)
  assert.equal(createDialogSrc.includes('create-order-standard-product-required-hint'), true)
  assert.equal(detailSheetSrc.includes('detail-generic-custom-product-badge'), true)
  assert.equal(detailSheetSrc.includes('detail-product-line-items'), true)
  assert.equal(detailSheetSrc.includes('order-record-manual-refund-btn'), true)
  assert.equal(detailSheetSrc.includes('initialTargetOrder='), true)
  assert.equal(listPageSrc.includes('order-generic-product-badge-'), true)
  assert.equal(/backdrop-blur|backdrop-filter/i.test(createDialogSrc), false)
})

test('customer stat cards open the matching unified order mode within the customer filter', () => {
  for (const mode of ['standard', 'bespoke'] as const) {
    const url = new URL(buildCustomerOrdersHref('cus009138', mode), 'https://example.test')
    assert.equal(url.pathname, '/unified-orders')
    assert.equal(url.searchParams.get('customer_profile_id'), 'CUS009138')
    assert.equal(parseUnifiedOrdersMode(url.searchParams), mode)
  }
  assert.equal(parseUnifiedOrdersMode(new URLSearchParams('fulfillment_mode=broken')), 'all')
})
