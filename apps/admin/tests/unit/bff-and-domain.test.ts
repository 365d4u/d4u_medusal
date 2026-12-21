import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  getAdminBasePath,
  getAdminCookiePath,
  normalizeBasePath,
  stripBasePath,
  withBasePath,
} from '../../src/lib/base-path.ts'
import {
  buildUpstreamAdminUrl,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  buildAuthCookieHeader,
  buildClearAllAuthCookieHeaders,
  buildClearAuthCookieHeader,
  buildClearConsoleIamTxCookieHeader,
  buildClearStaffIamSidCookieHeader,
  buildConsoleIamTxCookieHeader,
  buildPasswordLoginCookieHeaders,
  buildStaffIamLoginCookieHeaders,
  buildStaffIamSidCookieHeader,
  getSafeAvatarUrl,
  isSafeEndSessionUrl,
  maxAgeMsToSeconds,
  readAuthTokenFromHeaders,
  readConsoleIamTxFromHeaders,
  readStaffIamSidFromHeaders,
  sanitizeReturnTo,
  shouldSetSecureCookie,
} from '../../src/lib/bff/cookies.ts'
import { validateCsrfSameOrigin } from '../../src/lib/bff/csrf.ts'
import {
  buildUpstreamAuthSideEffectCookies,
  buildUpstreamResponsesSideEffectCookies,
  buildUpstreamStaffHeaders,
  resolveUpstreamStaffAuth,
} from '../../src/lib/bff/upstream-auth.ts'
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
  assert.equal(sanitizeReturnTo('/%2e%2e/secret'), '/')
  assert.equal(sanitizeReturnTo('/login'), '/')
  assert.equal(sanitizeReturnTo('/login?returnTo=/orders'), '/')
  assert.equal(sanitizeReturnTo('/api/auth/session'), '/')
  assert.equal(sanitizeReturnTo('/api/admin/orders'), '/')
})

test('365D IAM cookies (d4u_console_iam_sid & d4u_console_iam_tx), mutual exclusion, and safe URL guards', () => {
  assert.equal(maxAgeMsToSeconds(3_600_000), 3600)
  assert.equal(maxAgeMsToSeconds(500), 1)
  assert.equal(maxAgeMsToSeconds(0), null)
  assert.equal(maxAgeMsToSeconds(-100), null)
  assert.equal(maxAgeMsToSeconds('invalid'), null)

  const sidCookie = buildStaffIamSidCookieHeader('sid_abc+123', { secure: true, maxAgeSeconds: 1800 })
  assert.match(sidCookie, /^d4u_console_iam_sid=sid_abc%2B123;/)
  assert.match(sidCookie, /HttpOnly/)
  assert.match(sidCookie, /SameSite=Lax/)
  assert.match(sidCookie, /Path=\//)
  assert.match(sidCookie, /Max-Age=1800/)
  assert.match(sidCookie, /Secure/)

  const txCookie = buildConsoleIamTxCookieHeader('tx_nonce_xyz', { secure: false })
  assert.match(txCookie, /^d4u_console_iam_tx=tx_nonce_xyz;/)
  assert.match(txCookie, /Max-Age=600/)
  assert.doesNotMatch(txCookie, /Secure/)

  assert.match(buildClearStaffIamSidCookieHeader({ secure: false }), /^d4u_console_iam_sid=;.*Max-Age=0/)
  assert.match(buildClearConsoleIamTxCookieHeader({ secure: false }), /^d4u_console_iam_tx=;.*Max-Age=0/)

  const cookieHeaders = new Headers({
    cookie: 'd4u_console_iam_sid=sid_abc%2B123; d4u_console_iam_tx=tx_nonce_xyz; d4u_admin_token=tok_old',
  })
  assert.equal(readStaffIamSidFromHeaders(cookieHeaders), 'sid_abc+123')
  assert.equal(readConsoleIamTxFromHeaders(cookieHeaders), 'tx_nonce_xyz')
  assert.equal(readAuthTokenFromHeaders(cookieHeaders), 'tok_old')

  // Same-domain isolation: Medusa native /app's d4u_staff_iam_sid cookie MUST NEVER be read by apps/admin
  assert.equal(
    readStaffIamSidFromHeaders(new Headers({ cookie: 'd4u_staff_iam_sid=native_app_sid_only' })),
    null
  )

  // Mutual exclusion: IAM login sets d4u_console_iam_sid and clears d4u_admin_token & d4u_console_iam_tx
  const iamLoginSetCookies = buildStaffIamLoginCookieHeaders('sid_new', {
    secure: true,
    maxAgeSeconds: 7200,
  })
  assert.ok(iamLoginSetCookies.some(c => /^d4u_console_iam_sid=sid_new;.*Max-Age=7200/.test(c)))
  assert.ok(iamLoginSetCookies.some(c => /^d4u_admin_token=;.*Max-Age=0/.test(c)))
  assert.ok(iamLoginSetCookies.some(c => /^d4u_console_iam_tx=;.*Max-Age=0/.test(c)))

  // Mutual exclusion: Emergency password login sets d4u_admin_token and clears d4u_console_iam_sid & d4u_console_iam_tx
  const pwdLoginSetCookies = buildPasswordLoginCookieHeaders('jwt_emergency', { secure: false })
  assert.ok(pwdLoginSetCookies.some(c => /^d4u_admin_token=jwt_emergency;/.test(c)))
  assert.ok(pwdLoginSetCookies.some(c => /^d4u_console_iam_sid=;.*Max-Age=0/.test(c)))
  assert.ok(pwdLoginSetCookies.some(c => /^d4u_console_iam_tx=;.*Max-Age=0/.test(c)))

  // Clear all auth cookies clears all three
  const allCleared = buildClearAllAuthCookieHeaders({ secure: false })
  assert.equal(allCleared.length, 3)
  assert.ok(allCleared.some(c => c.startsWith('d4u_console_iam_sid=;') && c.includes('Max-Age=0')))
  assert.ok(allCleared.some(c => c.startsWith('d4u_console_iam_tx=;') && c.includes('Max-Age=0')))
  assert.ok(allCleared.some(c => c.startsWith('d4u_admin_token=;') && c.includes('Max-Age=0')))

  // Safe end_session_url & avatar_url checks (prevent open redirect / XSS)
  assert.equal(isSafeEndSessionUrl('https://iam.365d4u.com/oidc/logout'), true)
  assert.equal(isSafeEndSessionUrl('http://localhost:9000/logout'), true)
  assert.equal(isSafeEndSessionUrl('http://127.0.0.1:19000/logout'), true)
  assert.equal(isSafeEndSessionUrl('http://evil.example.com/phish'), false)
  assert.equal(isSafeEndSessionUrl('javascript:alert(1)'), false)
  assert.equal(isSafeEndSessionUrl('data:text/html,<script>alert(1)</script>'), false)
  assert.equal(isSafeEndSessionUrl('//evil.example.com/logout'), false)
  assert.equal(isSafeEndSessionUrl('https://user:pass@evil.example.com/logout'), false)

  assert.equal(getSafeAvatarUrl('https://s1-imfile.feishucdn.com/avatar.png'), 'https://s1-imfile.feishucdn.com/avatar.png')
  assert.equal(getSafeAvatarUrl('javascript:alert(1)'), null)
  assert.equal(getSafeAvatarUrl('http://untrusted.example/a.png'), null)
})

test('BFF CSRF same-origin guard blocks cross-origin and missing Origin/Referer mutations with 403 CSRF_FORBIDDEN', () => {
  const allowedOrigin = 'https://admin.365d4u.com'

  // GET / HEAD allowed without Origin
  assert.equal(
    validateCsrfSameOrigin(
      { method: 'GET', headers: new Headers(), url: 'https://admin.365d4u.com/api/admin/orders' },
      { allowedOrigin }
    ).ok,
    true
  )

  // Same-origin POST allowed
  assert.equal(
    validateCsrfSameOrigin(
      {
        method: 'POST',
        headers: new Headers({ origin: 'https://admin.365d4u.com' }),
        url: 'https://admin.365d4u.com/api/auth/logout',
      },
      { allowedOrigin }
    ).ok,
    true
  )

  // Missing Origin but same-origin Referer allowed
  assert.equal(
    validateCsrfSameOrigin(
      {
        method: 'PATCH',
        headers: new Headers({ referer: 'https://admin.365d4u.com/orders/custom?orderId=co_01' }),
        url: 'https://admin.365d4u.com/api/admin/custom-orders/co_01',
      },
      { allowedOrigin }
    ).ok,
    true
  )

  // Cross-origin Origin rejected with 403 CSRF_FORBIDDEN
  const crossOrigin = validateCsrfSameOrigin(
    {
      method: 'POST',
      headers: new Headers({ origin: 'https://evil.attacker.com' }),
      url: 'https://admin.365d4u.com/api/auth/logout',
    },
    { allowedOrigin }
  )
  assert.equal(crossOrigin.ok, false)
  if (!crossOrigin.ok) {
    assert.equal(crossOrigin.status, 403)
    assert.equal(crossOrigin.code, 'CSRF_FORBIDDEN')
  }

  // Origin: null rejected
  const nullOrigin = validateCsrfSameOrigin(
    {
      method: 'POST',
      headers: new Headers({ origin: 'null' }),
      url: 'https://admin.365d4u.com/api/auth/login',
    },
    { allowedOrigin }
  )
  assert.equal(nullOrigin.ok, false)
  if (!nullOrigin.ok) {
    assert.equal(nullOrigin.status, 403)
    assert.equal(nullOrigin.code, 'CSRF_FORBIDDEN')
  }

  // Cross-origin Referer rejected
  const crossReferer = validateCsrfSameOrigin(
    {
      method: 'DELETE',
      headers: new Headers({ referer: 'https://storefront.365d4u.com/checkout' }),
      url: 'https://admin.365d4u.com/api/admin/payment-cards/pc_01',
    },
    { allowedOrigin }
  )
  assert.equal(crossReferer.ok, false)
  if (!crossReferer.ok) {
    assert.equal(crossReferer.status, 403)
    assert.equal(crossReferer.code, 'CSRF_FORBIDDEN')
  }

  // Missing both Origin and Referer rejected
  const missingBoth = validateCsrfSameOrigin(
    {
      method: 'POST',
      headers: new Headers(),
      url: 'https://admin.365d4u.com/api/auth/logout',
    },
    { allowedOrigin }
  )
  assert.equal(missingBoth.ok, false)
  if (!missingBoth.ok) {
    assert.equal(missingBoth.status, 403)
    assert.equal(missingBoth.code, 'CSRF_FORBIDDEN')
  }
})

test('Upstream auth maps browser d4u_console_iam_sid -> upstream d4u_staff_iam_sid without Authorization Bearer, supports silent refresh and 401 clear', () => {
  const prevSecret = process.env.STAFF_CONSOLE_BFF_SECRET
  const prevOrigin = process.env.STAFF_CONSOLE_ORIGIN
  process.env.STAFF_CONSOLE_BFF_SECRET = 'unit-test-bff-secret'
  process.env.STAFF_CONSOLE_ORIGIN = 'https://admin.365d4u.com'

  try {
    // Native /app cookie alone MUST NOT authenticate the console
    assert.equal(
      resolveUpstreamStaffAuth({
        headers: new Headers({ cookie: 'd4u_staff_iam_sid=native_medusa_app_sid' }),
        url: 'https://admin.365d4u.com/api/admin/orders',
      }),
      null
    )

    const auth = resolveUpstreamStaffAuth({
      headers: new Headers({
        cookie: 'd4u_console_iam_sid=sid_live_99; d4u_staff_iam_sid=native_medusa_app_sid; d4u_admin_token=stale_jwt',
      }),
      url: 'https://admin.365d4u.com/api/admin/orders',
    })
    assert.ok(auth)
    assert.equal(auth.mode, 'staff_iam')

    const upstreamHeaders = buildUpstreamStaffHeaders(auth, {
      Accept: 'application/json',
      Authorization: 'Bearer should_be_stripped',
    })
    assert.equal(upstreamHeaders.get('cookie'), 'd4u_staff_iam_sid=sid_live_99')
    assert.equal(upstreamHeaders.get('x-d4u-console-bff-secret'), 'unit-test-bff-secret')
    assert.equal(upstreamHeaders.get('origin'), 'https://admin.365d4u.com')
    assert.equal(upstreamHeaders.get('authorization'), null, 'staff_iam MUST NEVER send Authorization header')

    // Silent refresh header updates browser cookie TTL on 200, 403, and 503 (P2-02)
    for (const status of [200, 403, 503]) {
      const refreshed = buildUpstreamAuthSideEffectCookies(
        auth,
        status,
        new Headers({ 'x-d4u-staff-iam-max-age-ms': '7200000' }),
        { secure: true }
      )
      assert.equal(refreshed.length, 1, `Expected refresh cookie on status ${status}`)
      assert.match(refreshed[0], /^d4u_console_iam_sid=sid_live_99;.*Max-Age=7200; Secure$/)
    }

    // No refresh header -> no side-effect cookies
    assert.deepEqual(
      buildUpstreamAuthSideEffectCookies(auth, 200, new Headers(), { secure: true }),
      []
    )

    // Multi-response helper emits single Set-Cookie with latest valid refresh TTL
    const mergedRefreshed = buildUpstreamResponsesSideEffectCookies(
      auth,
      [
        { status: 200, headers: new Headers({ 'x-d4u-staff-iam-max-age-ms': '5400000' }) },
        { status: 200, headers: new Headers({ 'x-d4u-staff-iam-max-age-ms': '7200000' }) },
      ],
      { secure: true }
    )
    assert.equal(mergedRefreshed.length, 1)
    assert.match(mergedRefreshed[0], /^d4u_console_iam_sid=sid_live_99;.*Max-Age=7200; Secure$/)

    // 401 clears invalid session cookie and ALWAYS overrides any refresh header
    const clearedOn401 = buildUpstreamAuthSideEffectCookies(
      auth,
      401,
      new Headers({ 'x-d4u-staff-iam-max-age-ms': '7200000' }),
      { secure: true }
    )
    assert.ok(clearedOn401.some(c => /^d4u_console_iam_sid=;.*Max-Age=0/.test(c)))
    assert.ok(!clearedOn401.some(c => /Max-Age=7200/.test(c)))

    // Multi-response: earlier 200+refresh followed by /admin/users/me 401 MUST clear and never refresh
    const clearedOnSecond401 = buildUpstreamResponsesSideEffectCookies(
      auth,
      [
        { status: 200, headers: new Headers({ 'x-d4u-staff-iam-max-age-ms': '5400000' }) },
        { status: 401, headers: new Headers() },
      ],
      { secure: true }
    )
    assert.ok(clearedOnSecond401.some(c => /^d4u_console_iam_sid=;.*Max-Age=0/.test(c)))
    assert.ok(!clearedOnSecond401.some(c => /Max-Age=5400/.test(c)))
  } finally {
    if (prevSecret === undefined) delete process.env.STAFF_CONSOLE_BFF_SECRET
    else process.env.STAFF_CONSOLE_BFF_SECRET = prevSecret
    if (prevOrigin === undefined) delete process.env.STAFF_CONSOLE_ORIGIN
    else process.env.STAFF_CONSOLE_ORIGIN = prevOrigin
  }
})

test('Configurable NEXT_PUBLIC_BASE_PATH helpers, Path=/test-admin cookie scoping, and double-prefix prevention', () => {
  // normalizeBasePath validation & normalization
  assert.equal(normalizeBasePath(undefined), '')
  assert.equal(normalizeBasePath(null), '')
  assert.equal(normalizeBasePath(''), '')
  assert.equal(normalizeBasePath('   '), '')
  assert.equal(normalizeBasePath('/'), '')
  assert.equal(normalizeBasePath('/test-admin'), '/test-admin')
  assert.equal(normalizeBasePath('/test-admin/'), '/test-admin')
  assert.equal(normalizeBasePath('/ops/console_v2/'), '/ops/console_v2')

  for (const invalid of [
    'test-admin',
    '//evil',
    '/test-admin//sub',
    '/../etc',
    '/test-admin/../escape',
    '/test admin',
    '/test-admin?a=1',
    '/test-admin#frag',
    'https://testmedusa.365d4u.com/test-admin',
  ]) {
    assert.throws(() => normalizeBasePath(invalid), `Expected invalid basePath ${invalid} to throw`)
  }

  // withBasePath idempotency, boundary safety, and external URL passthrough
  assert.equal(withBasePath('/api/auth/session', ''), '/api/auth/session')
  assert.equal(withBasePath('/', ''), '/')
  assert.equal(withBasePath('/api/auth/session', '/test-admin'), '/test-admin/api/auth/session')
  assert.equal(
    withBasePath('/test-admin/api/auth/session', '/test-admin'),
    '/test-admin/api/auth/session'
  )
  assert.equal(withBasePath('/', '/test-admin'), '/test-admin')
  assert.equal(withBasePath('/?tab=1', '/test-admin'), '/test-admin?tab=1')
  assert.equal(withBasePath('/test-admin', '/test-admin'), '/test-admin')
  assert.equal(withBasePath('/test-admin-extra/orders', '/test-admin'), '/test-admin/test-admin-extra/orders')
  assert.equal(
    withBasePath('https://testmedusa.365d4u.com/app', '/test-admin'),
    'https://testmedusa.365d4u.com/app'
  )
  assert.equal(
    withBasePath('http://localhost:9000/app', '/test-admin'),
    'http://localhost:9000/app'
  )

  // stripBasePath boundary safety
  assert.equal(stripBasePath('/test-admin', '/test-admin'), '/')
  assert.equal(stripBasePath('/test-admin/', '/test-admin'), '/')
  assert.equal(stripBasePath('/test-admin/orders?q=1', '/test-admin'), '/orders?q=1')
  assert.equal(stripBasePath('/test-admin?tab=2', '/test-admin'), '/?tab=2')
  assert.equal(stripBasePath('/test-admin-v2/orders', '/test-admin'), '/test-admin-v2/orders')
  assert.equal(stripBasePath('/orders', '/test-admin'), '/orders')

  // Runtime NEXT_PUBLIC_BASE_PATH integration: cookie Path=/test-admin & sanitizeReturnTo
  const prevBasePath = process.env.NEXT_PUBLIC_BASE_PATH
  process.env.NEXT_PUBLIC_BASE_PATH = '/test-admin/'
  try {
    assert.equal(getAdminBasePath(), '/test-admin')
    assert.equal(getAdminCookiePath(), '/test-admin')

    const sidCookie = buildStaffIamSidCookieHeader('sid_subpath', {
      secure: true,
      maxAgeSeconds: 3600,
    })
    assert.match(sidCookie, /^d4u_console_iam_sid=sid_subpath;.*Path=\/test-admin;.*Secure$/)

    const txCookie = buildConsoleIamTxCookieHeader('tx_subpath', { secure: true })
    assert.match(txCookie, /^d4u_console_iam_tx=tx_subpath;.*Path=\/test-admin;/)

    const authCookie = buildAuthCookieHeader('jwt_subpath', { secure: true })
    assert.match(authCookie, /^d4u_admin_token=jwt_subpath;.*Path=\/test-admin;/)

    const clearedAll = buildClearAllAuthCookieHeaders({ secure: true })
    assert.equal(clearedAll.length, 3)
    for (const c of clearedAll) {
      assert.match(c, /Path=\/test-admin;.*Max-Age=0/)
    }

    // sanitizeReturnTo strips basePath (even repeated) and blocks basePath-prefixed /login and /api
    assert.equal(sanitizeReturnTo('/test-admin/orders?q=abc'), '/orders?q=abc')
    assert.equal(sanitizeReturnTo('/test-admin/test-admin/orders'), '/orders')
    assert.equal(sanitizeReturnTo('/test-admin'), '/')
    assert.equal(sanitizeReturnTo('/test-admin/login'), '/')
    assert.equal(sanitizeReturnTo('/test-admin/api/auth/session'), '/')
    assert.equal(sanitizeReturnTo('/%74est-admin/login'), '/')
    assert.equal(withBasePath(sanitizeReturnTo('/test-admin/orders')), '/test-admin/orders')
  } finally {
    if (prevBasePath === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH
    else process.env.NEXT_PUBLIC_BASE_PATH = prevBasePath
  }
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
  assert.equal(translateOutboxStatus('dead_letter', 'zh-CN'), '推送异常')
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
  assert.equal(translateOutboxStatus('dead_letter', 'en'), 'Delivery Error')
  assert.equal(translateLegacyStatus('completed', 'en'), 'Completed')
  assert.equal(translateArtifactKind('cad_3d_render', 'en'), '3D CAD Render')
  assert.equal(translatePaymentTrancheStatus('captured', 'en'), 'Captured')
})

test('WooCommerce fee-only bills show charges without counting tax or shipping twice', () => {
  const order = normalizeLegacyWpOrder({ id: 7, items: [
    { type: 'fee', name: 'Deposit', metadata: { _fee_amount: '45.00' } },
    { type: 'fee', name: 'Adjustment', metadata: { _line_total: '-5.00', _fee_amount: '9.00' } },
    { type: 'tax', name: 'Tax' },
  ] })
  assert.deepEqual(order.lineItems.map(x => [x.name, x.isFee, x.total]),
    [['Deposit', true, '45.00'], ['Adjustment', true, '-5.00']])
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
