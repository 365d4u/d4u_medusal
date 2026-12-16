import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildUpstreamAdminUrl,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  buildAuthCookieHeader,
  buildClearAuthCookieHeader,
  readAuthTokenFromHeaders,
  sanitizeReturnTo,
  shouldSetSecureCookie,
} from '../../src/lib/bff/cookies.ts'
import {
  canAccessFinance,
  getVisibleNavSections,
  resolveNavPermissions,
} from '../../src/lib/permissions.ts'
import {
  computeNetPaidCents,
  computePaymentProgressPercent,
  DEFAULT_CUSTOM_PHYSICAL_SKU,
  formatCurrencyBucketsSummary,
  formatMinorAmount,
  formatMoney,
  groupCentsByCurrency,
  parseMajorToCents,
  translateAnomalyKind,
  translateAnomalyStatus,
  translateArtifactKind,
  translateFulfillmentStatus,
  translateLegacyStatus,
  translateOrderStatus,
  translateOutboxStatus,
  translatePaymentStatus,
  translatePaymentTrancheStatus,
  translateRefundStatus,
} from '../../src/lib/format.ts'
import {
  buildLegacyInvoiceSearchParam,
  extractCustomOrderIdFromCenterDetail,
} from '../../src/lib/order-id-resolver.ts'
import { normalizeLegacyWpOrder } from '../../src/lib/legacy-wp-adapter.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const SRC_DIR = path.resolve(THIS_DIR, '../../src')

function collectFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...collectFiles(full))
    else out.push(full)
  }
  return out
}

test('BFF proxy guard allows valid allowlisted admin paths and encodes safely', () => {
  const res = validateAdminProxySegments(['custom-orders', 'co_123', 'advance-stage'])
  assert.equal(res.ok, true)
  if (res.ok) {
    assert.equal(res.prefix, 'custom-orders')
    assert.equal(res.adminPath, '/admin/custom-orders/co_123/advance-stage')
  }

  const upstream = buildUpstreamAdminUrl(
    'http://127.0.0.1:9000',
    '/admin/order-center/orders',
    '?limit=20&order_kind=standard'
  )
  assert.equal(
    upstream,
    'http://127.0.0.1:9000/admin/order-center/orders?limit=20&order_kind=standard'
  )
})

test('BFF proxy guard blocks path traversal, SSRF, encoded dots, and non-allowlisted prefixes', () => {
  const attackVectors: string[][] = [
    [],
    ['..', 'auth', 'session'],
    ['custom-orders', '..', 'secrets'],
    ['custom-orders', '%2e%2e', 'users'],
    ['custom-orders', 'co_1?evil=1'],
    ['custom-orders', 'co_1#frag'],
    ['http://evil.example', 'admin'],
    ['custom-orders', 'a\\b'],
    ['custom-orders', 'user@evil.com'],
    ['unknown-plugin', 'dump'],
  ]

  for (const segments of attackVectors) {
    const result = validateAdminProxySegments(segments)
    assert.equal(result.ok, false, `Expected vector ${JSON.stringify(segments)} to be rejected`)
  }

  const nonAllowed = validateAdminProxySegments(['unknown-plugin', 'test'])
  assert.equal(nonAllowed.ok, false)
  if (!nonAllowed.ok) {
    assert.equal(nonAllowed.status, 403)
    assert.equal(nonAllowed.code, 'PROXY_PREFIX_FORBIDDEN')
  }

  assert.equal(
    buildUpstreamAdminUrl('http://127.0.0.1:9000', '//evil.example/admin/test', ''),
    null
  )
})

test('BFF auth cookie helpers enforce HttpOnly, SameSite=Lax, adaptive Secure, and safe returnTo', () => {
  const httpsHeaders = new Headers({ 'x-forwarded-proto': 'https' })
  assert.equal(shouldSetSecureCookie(httpsHeaders, 'http://127.0.0.1:3002/api/auth/login'), true)

  const httpHeaders = new Headers({ 'x-forwarded-proto': 'http' })
  assert.equal(shouldSetSecureCookie(httpHeaders, 'https://admin.365d4u.com/api/auth/login'), false)

  const cookie = buildAuthCookieHeader('jwt.token.abc', { secure: true, maxAgeSeconds: 3600 })
  assert.match(cookie, /^d4u_admin_token=jwt\.token\.abc;/)
  assert.match(cookie, /HttpOnly/)
  assert.match(cookie, /SameSite=Lax/)
  assert.match(cookie, /Path=\//)
  assert.match(cookie, /Secure/)
  assert.match(cookie, /Max-Age=3600/)

  const cleared = buildClearAuthCookieHeader({ secure: false })
  assert.match(cleared, /Max-Age=0/)
  assert.doesNotMatch(cleared, /Secure/)

  const parsed = readAuthTokenFromHeaders(
    new Headers({ cookie: 'other=1; d4u_admin_token=tok_xyz%2B1; foo=bar' })
  )
  assert.equal(parsed, 'tok_xyz+1')

  assert.equal(sanitizeReturnTo('/orders/custom?stage=2'), '/orders/custom?stage=2')
  assert.equal(sanitizeReturnTo('//evil.com/phish'), '/')
  assert.equal(sanitizeReturnTo('https://evil.com'), '/')
  assert.equal(sanitizeReturnTo('/orders/../login'), '/')
  assert.equal(sanitizeReturnTo('/login'), '/')
  assert.equal(sanitizeReturnTo('/api/auth/session'), '/')
})

test('Granular role permissions prune Finance, Admin, Legacy WP/Invoices, and fail closed on null grant', () => {
  assert.equal(resolveNavPermissions(null).hasActiveGrant, false)
  assert.equal(resolveNavPermissions(null).canAccessOrders, false)

  const superadminGrant = {
    enabled: true,
    super_admin: true,
    pages: [],
    create_invoices: true,
    manage_payment_limit: true,
    custom_order_role: 'admin' as const,
  }
  assert.deepEqual(getVisibleNavSections(superadminGrant), ['operations', 'finance_data', 'settings'])
  assert.equal(resolveNavPermissions(superadminGrant).canOverrideStage4, true)
  assert.equal(resolveNavPermissions(superadminGrant).canAdminCustomOrders, true)

  const invoicesOnlyGrant = {
    enabled: true,
    super_admin: false,
    pages: ['invoices'],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff' as const,
  }
  const invPerms = resolveNavPermissions(invoicesOnlyGrant)
  assert.equal(invPerms.canAccessLegacyInvoices, true)
  assert.equal(invPerms.canAccessLegacyWp, false)
  assert.equal(invPerms.canAccessNativeOrders, false)

  const financeOnlyGrant = {
    enabled: true,
    super_admin: false,
    pages: ['orders', 'custom-orders'],
    create_invoices: false,
    manage_payment_limit: true,
    custom_order_role: 'finance' as const,
  }
  const finPerms = resolveNavPermissions(financeOnlyGrant)
  assert.equal(canAccessFinance(financeOnlyGrant), true)
  assert.equal(finPerms.canAdminCustomOrders, false)
  assert.equal(finPerms.canExemptOcean, true)
})

test('Multi-currency minor amount formatting, net payment pool, and SKU constant match backend', () => {
  assert.equal(DEFAULT_CUSTOM_PHYSICAL_SKU, 'CUSTOM-JEWELRY-GENERIC')

  assert.equal(parseMajorToCents('19.99'), 1999)
  assert.equal(parseMajorToCents('$1,280.50'), 128050)
  assert.equal(parseMajorToCents('0', { allowZero: true }), 0)
  assert.equal(parseMajorToCents('0'), null)
  assert.equal(parseMajorToCents('-10'), null)
  assert.equal(parseMajorToCents('12.345'), null)

  // Exact minor_digits support (JPY=0, USD=2, null=unpriced)
  assert.equal(formatMinorAmount(15000, 'jpy', 0), 'JPY 15,000')
  assert.equal(formatMinorAmount(128000, 'usd', 2), '$1,280.00')
  assert.equal(formatMinorAmount(null, 'usd', 2, { unpricedLabel: '待核对' }), '待核对')
  assert.equal(formatMinorAmount(100, 'usd', null, { unpricedLabel: '待核对' }), '待核对')
  assert.equal(formatMoney(128000, 'usd', { compactWhole: true }), '$1,280')

  // Net paid deducts refunds
  assert.equal(computeNetPaidCents(110000, 20000), 90000)
  assert.equal(computeNetPaidCents(20000, 50000), 0)
  assert.equal(computePaymentProgressPercent(null, 100000), null)
  assert.equal(computePaymentProgressPercent(90000, 110000), 82)

  // P1-07: Mixed-currency payment card grouping MUST NOT merge USD + EUR into $150.00
  const buckets = groupCentsByCurrency([
    { currency_code: 'usd', total_amount_cents: 10000 },
    { currency_code: 'eur', total_amount_cents: 5000 },
    { currency_code: 'USD', total_amount_cents: 2500 },
  ])
  assert.equal(buckets.length, 2)
  assert.deepEqual(buckets.find(b => b.currencyCode === 'usd'), {
    currencyCode: 'usd',
    totalCents: 12500,
    count: 2,
  })
  assert.deepEqual(buckets.find(b => b.currencyCode === 'eur'), {
    currencyCode: 'eur',
    totalCents: 5000,
    count: 1,
  })
  const summary = formatCurrencyBucketsSummary(buckets)
  assert.ok(summary.includes('$125.00'))
  assert.ok(summary.includes('EUR 50.00'))
  assert.ok(!summary.includes('$175.00'))
})

test('Double-ID resolver separates native order_id from custom_order_id and normalizes INV- invoice search', () => {
  // P1-08: Extract true custom_order_id from order-center detail
  const fromCustomObj = extractCustomOrderIdFromCenterDetail({
    custom: {
      custom_order_id: 'co_01',
      version: 3,
      quote_revision: 1,
      product_minor: 128000,
      shipping_minor: 0,
      stages: [],
      artifacts: [],
    },
    aliases: [
      { source: 'medusa', value: 'order_9188' },
      { source: 'custom_id', value: 'co_01' },
      { source: 'cd_no', value: 'TAGXYZ987' },
    ],
  })
  assert.equal(fromCustomObj, 'co_01')

  // Fallback to aliases when custom block is absent
  const fromAliasOnly = extractCustomOrderIdFromCenterDetail({
    custom: null,
    aliases: [{ source: 'custom_id', value: 'co_alias_77' }],
  })
  assert.equal(fromAliasOnly, 'co_alias_77')

  // Invoice search param strips INV- / # prefix to exact display_id digits
  assert.equal(buildLegacyInvoiceSearchParam('INV-9001', 'ord_inv_9001'), '9001')
  assert.equal(buildLegacyInvoiceSearchParam('#9001', 'ord_inv_9001'), '9001')
  assert.equal(buildLegacyInvoiceSearchParam('INV-0042', 'ord_inv_42'), '42')
  assert.equal(buildLegacyInvoiceSearchParam('CUSTOM-TXT', 'ord_inv_9001'), 'ord_inv_9001')
})

test('Bilingual status translators cover all business enums without raw English leaks in zh-CN', () => {
  assert.equal(translateFulfillmentStatus('unfulfilled', 'zh-CN'), '待发货')
  assert.equal(translateFulfillmentStatus('ready_to_ship', 'zh-CN'), '待发货')
  assert.equal(translateFulfillmentStatus('production', 'zh-CN'), '工厂生产')
  assert.equal(translatePaymentStatus('settled', 'zh-CN'), '已结清')
  assert.equal(translateOrderStatus('cancelled', 'zh-CN'), '已取消')
  assert.equal(translateRefundStatus('pending', 'zh-CN'), '处理中')
  assert.equal(translateOutboxStatus('suppressed', 'zh-CN'), '已抑制')
  assert.equal(translateOutboxStatus('dead_letter', 'zh-CN'), '死信')
  assert.equal(translateAnomalyStatus('unallocated_extra_capture', 'zh-CN'), '重复捕获未分配')
  assert.equal(translateAnomalyStatus('manual_resolution_required', 'zh-CN'), '需人工核销处置')
  assert.equal(translateAnomalyStatus('pending', 'zh-CN'), '待恢复处理')
  assert.equal(translateAnomalyKind('checkout', 'zh-CN'), '结账恢复')
  assert.equal(translateLegacyStatus('completed', 'zh-CN'), '已完成')
  assert.equal(translateLegacyStatus('paid', 'zh-CN'), '已支付')
  assert.equal(translateArtifactKind('cad_3d_render', 'zh-CN'), '3D 建模渲染图')
  assert.equal(translatePaymentTrancheStatus('captured', 'zh-CN'), '已入账')
  // English locale
  assert.equal(translateFulfillmentStatus('unfulfilled', 'en'), 'Unfulfilled')
  assert.equal(translateOutboxStatus('suppressed', 'en'), 'Suppressed')
  assert.equal(translateLegacyStatus('completed', 'en'), 'Completed')
  assert.equal(translateArtifactKind('cad_3d_render', 'en'), '3D CAD Render')
  assert.equal(translatePaymentTrancheStatus('captured', 'en'), 'Captured')
})

test('WP legacy order adapter maps real export-history/import-history payload fields', () => {
  const normalized = normalizeLegacyWpOrder({
    id: 55102,
    status: 'wc-completed',
    currency: 'USD',
    total_amount: '420.00',
    billing_email: 'legacy.vip@gmail.com',
    date_created_gmt: '2025-11-20 10:15:00',
    payment_method: 'paypal',
    transaction_id: 'TXN-55102',
    addresses: [
      {
        address_type: 'billing',
        first_name: 'Chris',
        last_name: 'Lee',
        email: 'legacy.vip@gmail.com',
        city: 'Miami',
      },
      {
        address_type: 'shipping',
        first_name: 'Chris',
        last_name: 'Lee',
        address_1: '100 Ocean Dr',
        city: 'Miami',
        state: 'FL',
        postcode: '33139',
        country: 'US',
      },
    ],
    items: [
      {
        id: 1,
        name: 'Vintage 14K Cuban Ring',
        type: 'line_item',
        metadata: { _qty: '2', _line_total: '400.00' },
      },
      {
        id: 2,
        name: 'DHL Express',
        type: 'shipping',
        metadata: { cost: '20.00' },
      },
    ],
  })

  assert.equal(normalized.displayNumber, '55102')
  assert.equal(normalized.status, 'completed')
  assert.equal(normalized.billingEmail, 'legacy.vip@gmail.com')
  assert.equal(normalized.totalAmount, '420.00')
  assert.equal(normalized.createdAtGmt, '2025-11-20 10:15:00')
  assert.equal(normalized.shippingAddress?.address_1, '100 Ocean Dr')
  assert.equal(normalized.lineItems.length, 1)
  assert.equal(normalized.lineItems[0].name, 'Vintage 14K Cuban Ring')
  assert.equal(normalized.lineItems[0].quantity, 2)
  assert.equal(normalized.lineItems[0].total, '400.00')
})

test('Zero backdrop-blur/backdrop-filter and zero hardcoded 10/30/50% watermark formula in apps/admin/src', () => {
  const files = collectFiles(SRC_DIR).filter(f => /\.(ts|tsx|css)$/.test(f))
  assert.ok(files.length > 20, 'Expected source files to exist')
  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(content),
      false,
      `Forbidden backdrop-blur/backdrop-filter found in ${file}`
    )
    assert.equal(
      /D4U-CUSTOM-GENERIC/.test(content),
      false,
      `Stale wrong SKU D4U-CUSTOM-GENERIC found in ${file}`
    )
    assert.equal(
      /evaluateStageWatermarks/.test(content),
      false,
      `Forbidden client-side watermark evaluator found in ${file}`
    )
  }
})
