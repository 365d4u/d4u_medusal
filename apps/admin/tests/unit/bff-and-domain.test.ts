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
  computePaymentProgressPercent,
  evaluateStageWatermarks,
  formatMoney,
  parseMajorToCents,
} from '../../src/lib/format.ts'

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
  assert.equal(upstream, 'http://127.0.0.1:9000/admin/order-center/orders?limit=20&order_kind=standard')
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

test('Role permissions accurately prune Finance & Settings navigation sections', () => {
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
  assert.equal(canAccessFinance(superadminGrant), true)

  const basicStaffGrant = {
    enabled: true,
    super_admin: false,
    pages: ['orders', 'custom-orders'],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff' as const,
  }
  assert.deepEqual(getVisibleNavSections(basicStaffGrant), ['operations'])
  assert.equal(canAccessFinance(basicStaffGrant), false)
  assert.equal(resolveNavPermissions(basicStaffGrant).canOverrideStage1To3, false)
  assert.equal(resolveNavPermissions(basicStaffGrant).isSuperAdmin, false)

  const financeGrant = {
    enabled: true,
    super_admin: false,
    pages: ['orders', 'custom-orders'],
    create_invoices: false,
    manage_payment_limit: true,
    custom_order_role: 'finance' as const,
  }
  assert.deepEqual(getVisibleNavSections(financeGrant), ['operations', 'finance_data'])
  assert.equal(canAccessFinance(financeGrant), true)
  assert.equal(resolveNavPermissions(financeGrant).canExemptOcean, true)

  const disabledGrant = { ...superadminGrant, enabled: false }
  assert.equal(canAccessFinance(disabledGrant), false)
  assert.equal(resolveNavPermissions(disabledGrant).canAccessOrders, false)
})

test('Four-stage watermark evaluator and exact decimal money formatter work without float drift', () => {
  assert.equal(parseMajorToCents('19.99'), 1999)
  assert.equal(parseMajorToCents('$1,280.50'), 128050)
  assert.equal(parseMajorToCents('0', { allowZero: true }), 0)
  assert.equal(parseMajorToCents('0'), null)
  assert.equal(parseMajorToCents('-10'), null)
  assert.equal(parseMajorToCents('12.345'), null)

  assert.equal(formatMoney(128000, 'usd'), '$1,280.00')
  assert.equal(formatMoney(128000, 'usd', { compactWhole: true }), '$1,280')
  assert.equal(formatMoney(38050, 'usd', { compactWhole: true }), '$380.50')
  assert.equal(formatMoney(-5000, 'usd'), '-$50.00')

  const watermarks = evaluateStageWatermarks(38000, 128000) // $380 paid / $1,280 total
  assert.equal(watermarks.length, 4)
  // Stage 1: 10% = $128 -> met
  assert.equal(watermarks[0].thresholdCents, 12800)
  assert.equal(watermarks[0].met, true)
  assert.equal(watermarks[0].shortfallCents, 0)
  // Stage 2: 30% = $384 -> $4 short
  assert.equal(watermarks[1].thresholdCents, 38400)
  assert.equal(watermarks[1].met, false)
  assert.equal(watermarks[1].shortfallCents, 400)
  // Stage 3: 50% = $640 -> $260 short
  assert.equal(watermarks[2].thresholdCents, 64000)
  assert.equal(watermarks[2].shortfallCents, 26000)
  // Stage 4: 100% = $1,280 -> $900 short
  assert.equal(watermarks[3].thresholdCents, 128000)
  assert.equal(watermarks[3].shortfallCents, 90000)

  assert.equal(computePaymentProgressPercent(38000, 128000), 30)
  assert.equal(computePaymentProgressPercent(25000, 25000), 100)
  assert.equal(computePaymentProgressPercent(0, 100000), 0)
})

test('Zero backdrop-blur or backdrop-filter exists anywhere in apps/admin/src', () => {
  const files = collectFiles(SRC_DIR).filter(f => /\.(ts|tsx|css)$/.test(f))
  assert.ok(files.length > 20, 'Expected source files to exist')
  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(content),
      false,
      `Forbidden backdrop-blur/backdrop-filter found in ${file}`
    )
  }
})
