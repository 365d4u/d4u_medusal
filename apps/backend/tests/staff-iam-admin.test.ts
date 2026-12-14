import { after, before, describe, test } from 'node:test'
import { EventEmitter, once } from 'node:events'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium, type Browser, type Page, type Route } from 'playwright'
import {
  DEFAULT_LOGIN_PATH,
  DEFAULT_STAFF_RETURN_TO,
  buildIamStartUrl,
  buildLoginRedirectTarget,
  buildStaffAccessSubmitPayload,
  checkSelfLockoutGuard,
  classifyStaffAccessStatus,
  filterSafeIamApplications,
  formatIamIdentityDisplay,
  mapStaffAccessErrorMessage,
  performStaffIamLogout,
  resolveIamErrorMessage,
  sanitizeStaffReturnTo,
  sortIamIdentities,
  toSafeEndSessionUrl,
  toSafeHttpsUrl,
  type StaffAccessListResponse,
  type StaffIamIdentityRecord,
} from '../src/admin/lib/staff-iam'

function mockJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeIamIdentity(overrides: Partial<StaffIamIdentityRecord> = {}): StaffIamIdentityRecord {
  return {
    id: 'bind_01',
    issuer: 'https://iam.365d4u.com/api/auth',
    subject: 'iam-sub-001',
    display_name: '林小花',
    email: null,
    avatar_url: null,
    upstream_provider: 'feishu',
    upstream_subject: 'ou_feishu_001',
    user_id: null,
    last_login_at: '2026-12-14T10:00:00.000Z',
    grant: null,
    ...overrides,
  }
}

test('sanitizeStaffReturnTo & buildIamStartUrl strictly allowlist /app relative paths', () => {
  // Allowed /app relative paths
  assert.equal(sanitizeStaffReturnTo('/app'), '/app')
  assert.equal(sanitizeStaffReturnTo('/app/orders'), '/app/orders')
  assert.equal(sanitizeStaffReturnTo('/app/orders?tab=1'), '/app/orders?tab=1')
  assert.equal(sanitizeStaffReturnTo('/app/staff-access?filter=pending'), '/app/staff-access?filter=pending')

  // Rejected unsafe / external / traversal / login-loop / non-/app paths
  const rejected = [
    '',
    '   ',
    null,
    undefined,
    '//evil.com',
    '//evil.com/app/orders',
    'https://evil.com',
    'https://evil.com/app/orders',
    'http://evil.com/app/orders',
    'javascript:alert(1)',
    '\\evil',
    '/app/\\evil',
    '/orders',
    '/admin/orders',
    '/application/orders',
    '/app/../admin/orders',
    '/app//evil',
    '/app/orders%2f..%2fadmin',
    '/app/orders%5cevil',
    '/app/orders%0aSet-Cookie:x=1',
    '/app/orders\r\nX-Injected:1',
    '/app/orders with space',
    '/app/login',
    '/app/login?iam_error=access_denied',
  ]
  for (const value of rejected) {
    assert.equal(
      sanitizeStaffReturnTo(value),
      DEFAULT_STAFF_RETURN_TO,
      `Expected rejected returnTo for ${JSON.stringify(value)}`
    )
  }

  assert.equal(
    buildIamStartUrl('/auth/staff/iam/start', '/app/orders?tab=1'),
    '/auth/staff/iam/start?returnTo=%2Fapp%2Forders%3Ftab%3D1'
  )
  assert.equal(
    buildIamStartUrl('https://evil.com/start', '//evil.com'),
    '/auth/staff/iam/start?returnTo=%2Fapp%2Forders'
  )
  assert.equal(
    buildIamStartUrl('/auth/staff/iam/start', '/app/staff-access', { reauth: true }),
    '/auth/staff/iam/start?returnTo=%2Fapp%2Fstaff-access&reauth=1'
  )

  // 401 redirect target preserves safe returnTo and avoids /login loop
  assert.equal(
    buildLoginRedirectTarget('/orders', '?tab=1'),
    '/login?returnTo=%2Fapp%2Forders%3Ftab%3D1'
  )
  assert.equal(
    buildLoginRedirectTarget('/app/staff-access', '?page=2'),
    '/login?returnTo=%2Fapp%2Fstaff-access%3Fpage%3D2'
  )
  assert.equal(buildLoginRedirectTarget('/login', '?iam_error=access_denied'), '/login')
  assert.equal(buildLoginRedirectTarget('/app/login', ''), '/login')
})

test('resolveIamErrorMessage maps known iam_error codes and never reflects untrusted values', () => {
  assert.equal(resolveIamErrorMessage(null), null)
  assert.equal(resolveIamErrorMessage(''), null)
  assert.equal(resolveIamErrorMessage('   '), null)

  const denied = resolveIamErrorMessage('access_denied')
  assert.equal(denied?.code, 'access_denied')
  assert.match(denied!.message, /已取消或未通过 365D IAM 认证/)

  const invalidState = resolveIamErrorMessage('invalid_state')
  assert.equal(invalidState?.code, 'invalid_state')
  assert.match(invalidState!.message, /登录请求已过期或失效/)

  const pending = resolveIamErrorMessage('access_pending')
  assert.equal(pending?.code, 'access_pending')
  assert.equal(pending?.variant, 'warning')
  assert.match(pending!.message, /员工权限管理（Staff Access）/)

  const xssInputs = [
    '<script>alert(1)</script>',
    'INTERNAL_SQL_ERROR_SECRET_TOKEN',
    '"><img src=x onerror=alert(1)>',
    'unknown_code_12345',
  ]
  for (const raw of xssInputs) {
    const notice = resolveIamErrorMessage(raw)
    assert.equal(notice?.code, 'unknown')
    assert.equal(notice?.title.includes(raw), false)
    assert.equal(notice?.message.includes(raw), false)
    assert.doesNotMatch(notice!.message, /script|onerror|SECRET_TOKEN|unknown_code_12345/i)
  }
})

test('classifyStaffAccessStatus, URL validators, and application filter enforce strict boundaries', () => {
  assert.equal(classifyStaffAccessStatus(401), 'unauthorized')
  assert.equal(classifyStaffAccessStatus(403), 'forbidden')
  assert.equal(classifyStaffAccessStatus(503, 'IAM_UNAVAILABLE'), 'unavailable')
  assert.equal(classifyStaffAccessStatus(502), 'unavailable')
  assert.equal(classifyStaffAccessStatus(0), 'unavailable')

  assert.equal(toSafeHttpsUrl('https://crm.365d4u.com/dashboard'), 'https://crm.365d4u.com/dashboard')
  assert.equal(toSafeHttpsUrl('http://crm.365d4u.com/dashboard'), null)
  assert.equal(toSafeHttpsUrl('javascript:alert(1)'), null)
  assert.equal(toSafeHttpsUrl('https://user:pass@crm.365d4u.com/'), null)

  assert.equal(
    toSafeEndSessionUrl('https://iam.365d4u.com/api/auth/end?client_id=abc'),
    'https://iam.365d4u.com/api/auth/end?client_id=abc'
  )
  assert.equal(
    toSafeEndSessionUrl('http://127.0.0.1:4100/api/auth/end'),
    'http://127.0.0.1:4100/api/auth/end'
  )
  assert.equal(toSafeEndSessionUrl('http://evil.example/end'), null)
  assert.equal(toSafeEndSessionUrl('javascript:alert(1)'), null)

  const filtered = filterSafeIamApplications([
    {
      id: 'app_medusa',
      name: 'Medusa Admin',
      nameZh: '365D 电商后台',
      url: 'https://admin.365d4u.com/app',
      logoUrl: 'https://cdn.365d4u.com/logo.png',
      current: true,
    },
    {
      id: 'app_crm',
      name: 'CRM',
      nameZh: '客户管理 CRM',
      url: 'https://crm.365d4u.com/',
      logoUrl: 'http://insecure.invalid/logo.png',
      current: false,
    },
    {
      id: 'app_bad_http',
      name: 'Insecure',
      url: 'http://evil.invalid/',
      logoUrl: null,
      current: false,
    },
    {
      id: 'app_bad_js',
      name: 'XSS',
      url: 'javascript:alert(1)',
      logoUrl: null,
      current: false,
    },
  ])
  assert.equal(filtered.length, 2)
  assert.equal(filtered[0].id, 'app_medusa')
  assert.equal(filtered[0].current, true)
  assert.equal(filtered[1].id, 'app_crm')
  assert.equal(filtered[1].logoUrl, null)
})

test('performStaffIamLogout handles empty and non-empty end_session_url plus 403/503 errors', async () => {
  const calls: Array<{ url: string; method?: string; credentials?: RequestCredentials }> = []

  // 1. Non-empty valid end_session_url
  const withEndSession = await performStaffIamLogout('/auth/staff/iam/logout', async (input, init) => {
    calls.push({ url: String(input), method: init?.method, credentials: init?.credentials })
    return mockJsonResponse(200, {
      ok: true,
      end_session_url: 'https://iam.365d4u.com/api/auth/end?client_id=medusa&post_logout_redirect_uri=https%3A%2F%2Fadmin.365d4u.com%2Fapp%2Flogin',
    })
  })
  assert.equal(withEndSession.ok, true)
  assert.equal(
    withEndSession.endSessionUrl,
    'https://iam.365d4u.com/api/auth/end?client_id=medusa&post_logout_redirect_uri=https%3A%2F%2Fadmin.365d4u.com%2Fapp%2Flogin'
  )
  assert.equal(withEndSession.redirectUrl, withEndSession.endSessionUrl)
  assert.deepEqual(calls[0], {
    url: '/auth/staff/iam/logout',
    method: 'POST',
    credentials: 'include',
  })

  // 2. Empty / null end_session_url falls back to /app/login
  const withoutEndSession = await performStaffIamLogout('/auth/staff/iam/logout', async () =>
    mockJsonResponse(200, { ok: true, end_session_url: null })
  )
  assert.equal(withoutEndSession.ok, true)
  assert.equal(withoutEndSession.endSessionUrl, null)
  assert.equal(withoutEndSession.redirectUrl, DEFAULT_LOGIN_PATH)

  // 3. Unsafe end_session_url is ignored and falls back to /app/login
  const unsafeEndSession = await performStaffIamLogout('/auth/staff/iam/logout', async () =>
    mockJsonResponse(200, { ok: true, end_session_url: 'javascript:alert(1)' })
  )
  assert.equal(unsafeEndSession.ok, true)
  assert.equal(unsafeEndSession.endSessionUrl, null)
  assert.equal(unsafeEndSession.redirectUrl, DEFAULT_LOGIN_PATH)

  // 4. 403 and 503 report failure cleanly instead of pretending logout succeeded
  const forbidden = await performStaffIamLogout('/auth/staff/iam/logout', async () =>
    mockJsonResponse(403, { message: 'Forbidden' })
  )
  assert.equal(forbidden.ok, false)
  assert.equal(forbidden.status, 403)
  assert.match(forbidden.error || '', /403/)

  const unavailable = await performStaffIamLogout('/auth/staff/iam/logout', async () =>
    mockJsonResponse(503, { code: 'IAM_UNAVAILABLE' })
  )
  assert.equal(unavailable.ok, false)
  assert.equal(unavailable.status, 503)
  assert.match(unavailable.error || '', /503/)
})

test('staff-access helpers support null-email IAM staff, pending-first sorting, payloads, and self-lockout guard', () => {
  // Null email rendering never throws or prints "null"
  const noEmailDisplay = formatIamIdentityDisplay(
    makeIamIdentity({ display_name: '陈工', email: null, subject: 'sub_no_email' })
  )
  assert.equal(noEmailDisplay.name, '陈工')
  assert.equal(noEmailDisplay.emailLabel, '无邮箱')
  assert.equal(noEmailDisplay.hasEmail, false)

  // Pending identities always sort ahead of bound identities
  const sorted = sortIamIdentities([
    makeIamIdentity({ id: 'bound_new', user_id: 'usr_1', last_login_at: '2026-12-14T12:00:00.000Z' }),
    makeIamIdentity({ id: 'pending_old', user_id: null, last_login_at: '2026-12-14T08:00:00.000Z' }),
    makeIamIdentity({ id: 'pending_new', user_id: null, last_login_at: '2026-12-14T11:00:00.000Z' }),
  ])
  assert.deepEqual(
    sorted.map(i => i.id),
    ['pending_new', 'pending_old', 'bound_new']
  )

  // 1. IAM create SSO-only payload omits user_id & legacy identity
  const createResult = buildStaffAccessSubmitPayload({
    iamEnabled: true,
    selfUserId: 'usr_self',
    mode: 'iam_create',
    userId: '',
    iamBindingId: 'bind_pending_1',
    selectedIamIdentity: makeIamIdentity({ id: 'bind_pending_1', email: null, user_id: null }),
    enabled: true,
    superAdmin: false,
    pages: ['orders', 'custom-orders', 'orders'],
    customOrderRole: 'finance',
    createInvoices: true,
    managePaymentLimit: false,
    validPageIds: ['orders', 'custom-orders', 'invoices'],
  })
  assert.equal(createResult.ok, true)
  if (createResult.ok) {
    assert.deepEqual(createResult.payload, {
      iam_binding_id: 'bind_pending_1',
      enabled: true,
      super_admin: false,
      pages: ['orders', 'custom-orders'],
      custom_order_role: 'finance',
      create_invoices: true,
      manage_payment_limit: false,
    })
    assert.equal('user_id' in createResult.payload, false)
    assert.equal('identity' in createResult.payload, false)
  }

  // 2. IAM bind to existing Medusa user includes both iam_binding_id and user_id
  const bindResult = buildStaffAccessSubmitPayload({
    iamEnabled: true,
    selfUserId: 'usr_self',
    mode: 'iam_bind',
    userId: 'usr_existing',
    iamBindingId: 'bind_pending_1',
    selectedIamIdentity: makeIamIdentity({ id: 'bind_pending_1', user_id: null }),
    enabled: true,
    superAdmin: false,
    pages: ['invoices'],
    customOrderRole: 'supervisor',
    createInvoices: true,
    managePaymentLimit: true,
    validPageIds: ['orders', 'custom-orders', 'invoices'],
  })
  assert.equal(bindResult.ok, true)
  if (bindResult.ok) {
    assert.deepEqual(bindResult.payload, {
      iam_binding_id: 'bind_pending_1',
      user_id: 'usr_existing',
      enabled: true,
      super_admin: false,
      pages: ['invoices'],
      custom_order_role: 'supervisor',
      create_invoices: true,
      manage_payment_limit: true,
    })
  }

  // 3. Self-lockout guards: block self disable, self un-superadmin, and self IAM rebind
  const selfIdentity = makeIamIdentity({ id: 'bind_self', user_id: 'usr_self' })

  assert.equal(
    checkSelfLockoutGuard({
      selfUserId: 'usr_self',
      targetUserId: 'usr_self',
      enabled: false,
      superAdmin: true,
    }).blocked,
    true
  )
  assert.equal(
    checkSelfLockoutGuard({
      selfUserId: 'usr_self',
      targetUserId: 'usr_self',
      enabled: true,
      superAdmin: false,
    }).blocked,
    true
  )
  assert.equal(
    checkSelfLockoutGuard({
      selfUserId: 'usr_self',
      targetUserId: 'usr_other',
      selectedIamIdentity: selfIdentity,
      enabled: true,
      superAdmin: true,
    }).blocked,
    true
  )
  assert.equal(
    checkSelfLockoutGuard({
      selfUserId: 'usr_self',
      targetUserId: 'usr_self',
      selectedIamIdentity: selfIdentity,
      enabled: true,
      superAdmin: true,
    }).blocked,
    false
  )

  const selfDemoteSubmit = buildStaffAccessSubmitPayload({
    iamEnabled: true,
    selfUserId: 'usr_self',
    mode: 'user_edit',
    userId: 'usr_self',
    iamBindingId: '',
    enabled: true,
    superAdmin: false,
    pages: ['orders'],
    customOrderRole: 'admin',
    createInvoices: false,
    managePaymentLimit: false,
  })
  assert.equal(selfDemoteSubmit.ok, false)

  const selfRebindSubmit = buildStaffAccessSubmitPayload({
    iamEnabled: true,
    selfUserId: 'usr_self',
    mode: 'iam_bind',
    userId: 'usr_other',
    iamBindingId: 'bind_self',
    selectedIamIdentity: selfIdentity,
    enabled: true,
    superAdmin: true,
    pages: [],
    customOrderRole: 'admin',
    createInvoices: false,
    managePaymentLimit: false,
  })
  assert.equal(selfRebindSubmit.ok, false)

  assert.match(mapStaffAccessErrorMessage(403), /403/)
  assert.match(mapStaffAccessErrorMessage(503, { code: 'IAM_UNAVAILABLE' }), /503/)
})

describe('staff IAM admin UI in offline Chromium', () => {
  let browser: Browser
  let bundle: string

  before(async () => {
    const built = await build({
      stdin: {
        resolveDir: resolve(__dirname, '../src/admin'),
        loader: 'tsx',
        contents: `
          import { createRoot } from 'react-dom/client'
          import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom'
          import FeishuLogin from './widgets/feishu-login'
          import { StaffBoundary, useStaffAccess } from './lib/staff-boundary'
          import StaffAccessPage from './routes/staff-access/page'

          function LoginPage() {
            const loc = useLocation()
            return (
              <div data-testid="login-page" data-search={loc.search}>
                <h1>Login</h1>
                <FeishuLogin />
              </div>
            )
          }

          function ProtectedOrdersStub() {
            const access = useStaffAccess()
            return (
              <div data-testid="orders-stub">
                Orders OK ({access?.auth_provider || 'local'} / {access?.iam_profile?.display_name || 'none'})
              </div>
            )
          }

          createRoot(document.getElementById('root')).render(
            <BrowserRouter>
              <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route path="/app/login" element={<LoginPage />} />
                <Route
                  path="/app/orders"
                  element={
                    <StaffBoundary>
                      <ProtectedOrdersStub />
                    </StaffBoundary>
                  }
                />
                <Route
                  path="/app/staff-access"
                  element={
                    <StaffBoundary>
                      <StaffAccessPage />
                    </StaffBoundary>
                  }
                />
              </Routes>
            </BrowserRouter>
          )
        `,
      },
      bundle: true,
      write: false,
      jsx: 'automatic',
      minify: true,
      format: 'esm',
      loader: { '.css': 'empty' },
      define: { 'process.env.NODE_ENV': '"production"' },
    })
    bundle = built.outputFiles[0].text
    browser = await chromium.launch({
      channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
    })
  })

  after(async () => {
    await browser?.close()
  })

  async function mountApp(page: Page, initialPath: string) {
    page.setDefaultTimeout(15000)
    const arrivals = new EventEmitter()
    const pendingRoutes: Route[] = []
    const seenRequests: Array<{ method: string; path: string; search: string; body?: any }> = []
    const pageErrors: Error[] = []

    page.on('pageerror', err => pageErrors.push(err))
    await page.route('**/*', route => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin === 'https://admin.invalid' && (url.pathname.startsWith('/app/') || url.pathname === '/login')) {
        if (req.resourceType() === 'document') {
          return route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><html><body><div id="root"></div></body></html>',
          })
        }
      }
      if (
        url.origin === 'https://admin.invalid' &&
        (url.pathname.startsWith('/admin/') || url.pathname.startsWith('/auth/'))
      ) {
        let parsedBody: any = undefined
        if (req.postData()) {
          try {
            parsedBody = req.postDataJSON()
          } catch {
            parsedBody = req.postData()
          }
        }
        seenRequests.push({
          method: req.method(),
          path: url.pathname,
          search: url.search,
          body: parsedBody,
        })
        pendingRoutes.push(route)
        arrivals.emit('request')
        return
      }
      return route.abort()
    })

    const take = async (path: string, method?: string) => {
      const signal = AbortSignal.timeout(15000)
      let idx: number
      while (
        (idx = pendingRoutes.findIndex(r => {
          const u = new URL(r.request().url())
          return u.pathname === path && (!method || r.request().method() === method)
        })) === -1
      ) {
        await once(arrivals, 'request', { signal }).catch(() => {
          throw (
            pageErrors[0] ??
            new Error(
              `Timed out waiting for ${method || 'ANY'} ${path}. Seen: ${seenRequests
                .map(r => `${r.method} ${r.path}${r.search}`)
                .join(', ')}`
            )
          )
        })
      }
      return pendingRoutes.splice(idx, 1)[0]
    }

    const reply = async (path: string, json: unknown, status = 200, method?: string) => {
      const route = await take(path, method)
      await route.fulfill({ status, json })
      return route.request()
    }

    await page.goto(`https://admin.invalid${initialPath}`)
    await page.addScriptTag({ content: bundle, type: 'module' })
    return { take, reply, seenRequests, pageErrors }
  }

  test('login widget renders 365D IAM entry, safe iam_error mapping, password-disabled notice, and legacy fallback rules', async t => {
    // 1. IAM enabled + password disabled + access_pending + unsafe returnTo
    const page1 = await browser.newPage()
    t.after(() => page1.close())
    const m1 = await mountApp(
      page1,
      '/app/login?iam_error=access_pending&returnTo=%2F%2Fevil.com'
    )
    await m1.reply('/auth/staff/iam/config', {
      enabled: true,
      password_login_enabled: false,
      legacy_feishu_enabled: false,
      start_path: '/auth/staff/iam/start',
      logout_path: '/auth/staff/iam/logout',
    })
    const iamBtn = page1.getByRole('button', { name: /使用 365D IAM 登录/ })
    await iamBtn.waitFor()
    assert.equal(
      await iamBtn.getAttribute('data-iam-start-url'),
      '/auth/staff/iam/start?returnTo=%2Fapp%2Forders'
    )
    const alertText = await page1.getByRole('alert').innerText()
    assert.match(alertText, /员工权限管理（Staff Access）/)
    assert.match(await page1.getByTestId('staff-iam-password-disabled-notice').innerText(), /账号密码登录已关闭/)
    assert.equal(await page1.getByTestId('legacy-feishu-login-card').count(), 0)
    assert.deepEqual(m1.pageErrors, [])

    // 2. Unknown / XSS iam_error is never reflected, valid returnTo is preserved
    const page2 = await browser.newPage()
    t.after(() => page2.close())
    const m2 = await mountApp(
      page2,
      '/app/login?iam_error=%3Cscript%3Ealert(1)%3C%2Fscript%3E&returnTo=%2Fapp%2Forders%3Ftab%3D1'
    )
    await m2.reply('/auth/staff/iam/config', {
      enabled: true,
      password_login_enabled: true,
      legacy_feishu_enabled: false,
      start_path: '/auth/staff/iam/start',
      logout_path: '/auth/staff/iam/logout',
    })
    const iamBtn2 = page2.getByRole('button', { name: /使用 365D IAM 登录/ })
    await iamBtn2.waitFor()
    assert.equal(
      await iamBtn2.getAttribute('data-iam-start-url'),
      '/auth/staff/iam/start?returnTo=%2Fapp%2Forders%3Ftab%3D1'
    )
    const xssAlertText = await page2.getByRole('alert').innerText()
    assert.match(xssAlertText, /无法完成 365D IAM 统一登录/)
    assert.doesNotMatch(xssAlertText, /<script>|alert\(1\)/i)
    assert.equal(await page2.getByTestId('staff-iam-password-disabled-notice').count(), 0)
    assert.deepEqual(m2.pageErrors, [])

    // 3. IAM disabled + legacy_feishu_enabled=false shows NO legacy Feishu button
    const page3 = await browser.newPage()
    t.after(() => page3.close())
    const m3 = await mountApp(page3, '/app/login')
    await m3.reply('/auth/staff/iam/config', {
      enabled: false,
      password_login_enabled: true,
      legacy_feishu_enabled: false,
      start_path: '/auth/staff/iam/start',
      logout_path: '/auth/staff/iam/logout',
    })
    await page3.waitForTimeout(100)
    assert.equal(await page3.getByTestId('staff-iam-login-card').count(), 0)
    assert.equal(await page3.getByTestId('legacy-feishu-login-card').count(), 0)
    assert.deepEqual(m3.pageErrors, [])

    // 4. IAM disabled + legacy_feishu_enabled=true preserves Feishu login link
    const page4 = await browser.newPage()
    t.after(() => page4.close())
    const m4 = await mountApp(page4, '/app/login')
    await m4.reply('/auth/staff/iam/config', {
      enabled: false,
      password_login_enabled: true,
      legacy_feishu_enabled: true,
      start_path: '/auth/staff/iam/start',
      logout_path: '/auth/staff/iam/logout',
    })
    await page4.getByTestId('legacy-feishu-login-card').waitFor()
    assert.equal(
      await page4.getByRole('link', { name: 'Sign in with Feishu' }).getAttribute('href'),
      '/api/staff/feishu/start?target=admin'
    )
    assert.deepEqual(m4.pageErrors, [])
  })

  test('StaffBoundary differentiates 401 redirect, 403 unassigned with logout, and 503 session-preserving retry', async t => {
    // 1. 401 redirects to /login?returnTo=/app/orders?tab=1
    const page401 = await browser.newPage()
    t.after(() => page401.close())
    const m401 = await mountApp(page401, '/app/orders?tab=1')
    await m401.reply('/admin/staff-access/me', { message: 'Sign in with IAM' }, 401)
    await page401.getByTestId('login-page').waitFor()
    assert.equal(
      await page401.getByTestId('login-page').getAttribute('data-search'),
      '?returnTo=%2Fapp%2Forders%3Ftab%3D1'
    )
    assert.deepEqual(m401.pageErrors, [])

    // 2. 403 shows unassigned permission view with safe logout button & login link
    const page403 = await browser.newPage()
    t.after(() => page403.close())
    const m403 = await mountApp(page403, '/app/orders')
    await m403.reply('/admin/staff-access/me', { message: 'Forbidden' }, 403)
    const forbiddenCard = page403.getByTestId('staff-boundary-forbidden')
    await forbiddenCard.waitFor()
    assert.match(await forbiddenCard.innerText(), /你的账号暂未分配后台权限/)
    assert.equal(await page403.getByRole('link', { name: '返回登录页' }).getAttribute('href'), '/app/login')
    await page403.getByRole('button', { name: '安全退出' }).click()
    const logoutReq = await m403.reply('/auth/staff/iam/logout', { ok: true, end_session_url: null }, 200, 'POST')
    assert.equal(logoutReq.method(), 'POST')
    assert.deepEqual(m403.pageErrors, [])

    // 3. 503 IAM_UNAVAILABLE does NOT redirect to /login and recovers on one-click retry
    const page503 = await browser.newPage()
    t.after(() => page503.close())
    const m503 = await mountApp(page503, '/app/orders?tab=2')
    await m503.reply('/admin/staff-access/me', { code: 'IAM_UNAVAILABLE', message: 'IAM service unavailable' }, 503)
    const card503 = page503.getByTestId('staff-boundary-unavailable')
    await card503.waitFor()
    assert.match(await card503.innerText(), /认证服务暂时不可用（503），当前登录状态已保留/)
    assert.equal(new URL(page503.url()).pathname, '/app/orders')
    assert.equal(await page503.getByTestId('login-page').count(), 0)

    await page503.getByRole('button', { name: '重新检测' }).click()
    await m503.reply('/admin/staff-access/me', {
      grant: {
        enabled: true,
        super_admin: false,
        pages: ['orders'],
        create_invoices: false,
        manage_payment_limit: false,
      },
      auth_provider: 'staff-iam',
      iam_profile: {
        subject: 'sub_alice',
        display_name: 'Alice',
        email: null,
        avatar_url: null,
      },
      pages: [{ id: 'orders', label: 'Orders', paths: ['/orders'] }],
    })
    const ordersStub = page503.getByTestId('orders-stub')
    await ordersStub.waitFor()
    assert.match(await ordersStub.innerText(), /Orders OK \(staff-iam \/ Alice\)/)
    assert.deepEqual(m503.pageErrors, [])
  })

  test('staff-access page supports null-email IAM staff, SSO create, existing user bind, self-lockout guard, and on-demand app switcher', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountApp(page, '/app/staff-access')

    const mePayload = {
      grant: {
        enabled: true,
        super_admin: true,
        pages: ['orders', 'invoices', 'custom-orders'],
        create_invoices: true,
        manage_payment_limit: true,
        custom_order_role: 'admin',
      },
      auth_provider: 'staff-iam',
      iam_profile: {
        subject: 'sub_super_self',
        display_name: '张超管',
        email: null,
        avatar_url: null,
      },
      pages: [
        { id: 'orders', label: 'Orders', paths: ['/orders'] },
        { id: 'invoices', label: 'Invoices', paths: ['/billing'] },
        { id: 'custom-orders', label: 'Custom orders', paths: ['/custom-orders'] },
      ],
    }

    const initialList: StaffAccessListResponse = {
      iam_enabled: true,
      automatic: false,
      self: 'usr_self',
      pages: [
        { id: 'orders', label: 'Orders' },
        { id: 'invoices', label: 'Invoices' },
        { id: 'custom-orders', label: 'Custom orders' },
      ],
      users: [
        {
          id: 'usr_self',
          email: 'super@365d4u.com',
          first_name: '张超管',
          last_name: null,
          grant: {
            enabled: true,
            super_admin: true,
            pages: [],
            create_invoices: true,
            manage_payment_limit: true,
            custom_order_role: 'admin',
          },
        },
        {
          id: 'usr_existing',
          email: 'ops@365d4u.com',
          first_name: '老运营',
          last_name: null,
          grant: {
            enabled: true,
            super_admin: false,
            pages: ['orders'],
            create_invoices: false,
            manage_payment_limit: false,
            custom_order_role: 'staff',
          },
        },
      ],
      iam_identities: [
        makeIamIdentity({
          id: 'bind_self',
          subject: 'sub_super_self',
          display_name: '张超管',
          email: 'super@365d4u.com',
          user_id: 'usr_self',
          last_login_at: '2026-12-14T12:00:00.000Z',
          grant: {
            enabled: true,
            super_admin: true,
            pages: [],
            create_invoices: true,
            manage_payment_limit: true,
            custom_order_role: 'admin',
          },
        }),
        makeIamIdentity({
          id: 'bind_pending_no_email',
          subject: 'sub_no_email_01',
          display_name: '无邮箱员工',
          email: null,
          upstream_provider: 'feishu',
          upstream_subject: 'ou_feishu_999',
          user_id: null,
          last_login_at: '2026-12-14T11:30:00.000Z',
          grant: null,
        }),
      ],
      identities: [
        {
          identity: 'open:ou_legacy',
          user: { name: '历史飞书员工', open_id: 'ou_legacy' },
          binding: { user_id: 'usr_existing', enabled: true },
        },
      ],
    }

    await m.reply('/admin/staff-access/me', mePayload)
    await m.reply('/admin/staff-access', initialList)

    // Verify pending no-email row is rendered first and legacy Feishu section is collapsed
    const iamSection = page.getByTestId('staff-iam-identities-section')
    await iamSection.waitFor()
    const rows = iamSection.locator('tbody tr')
    assert.equal(await rows.count(), 2)
    const firstRowText = await rows.nth(0).innerText()
    assert.match(firstRowText, /待分配（未绑定账号）/)
    assert.match(firstRowText, /无邮箱员工/)
    assert.match(firstRowText, /无邮箱/)
    assert.match(firstRowText, /sub_no_email_01/)
    assert.match(firstRowText, /ou_feishu_999/)
    assert.equal(
      await page.getByTestId('legacy-feishu-history-section').locator('details').evaluate((el: HTMLDetailsElement) => el.open),
      false
    )

    // No include_applications call happens automatically on page load
    assert.equal(
      m.seenRequests.some(r => r.path === '/admin/staff-access/me' && r.search.includes('include_applications=true')),
      false
    )

    // 1. On-demand 365D app switcher loads applications only when clicked & filters non-HTTPS
    await page.getByRole('button', { name: '切换 365D 应用' }).click()
    const appReq = await m.reply('/admin/staff-access/me', {
      ...mePayload,
      applications: [
        { id: 'medusa', name: 'Medusa', nameZh: '电商后台', url: 'https://admin.365d4u.com/app', logoUrl: null, current: true },
        { id: 'crm', name: 'CRM', nameZh: '客户 CRM', url: 'https://crm.365d4u.com/', logoUrl: null, current: false },
        { id: 'evil', name: 'Evil', url: 'http://evil.invalid/', logoUrl: null, current: false },
      ],
    })
    assert.match(appReq.url(), /include_applications=true/)
    const appList = page.getByTestId('staff-iam-applications-list')
    await appList.waitFor()
    assert.match(await appList.innerText(), /电商后台/)
    assert.match(await appList.innerText(), /客户 CRM/)
    assert.doesNotMatch(await appList.innerText(), /Evil/)
    await page.keyboard.press('Escape')

    // 2. Create new passwordless SSO account for pending no-email IAM employee (omits user_id)
    await rows.nth(0).getByRole('button', { name: '新建账号并授权' }).click()
    await page.getByLabel(/Orders/).check()
    await page.getByLabel('定制订单角色').selectOption('finance')
    await page.getByTestId('staff-access-submit').click()

    const createReq = await m.take('/admin/staff-access', 'POST')
    const createBody = createReq.request().postDataJSON()
    assert.equal(createBody.iam_binding_id, 'bind_pending_no_email')
    assert.equal('user_id' in createBody, false)
    assert.deepEqual(createBody.pages, ['orders'])
    assert.equal(createBody.custom_order_role, 'finance')
    assert.equal(createBody.enabled, true)
    assert.equal(createBody.super_admin, false)

    await createReq.fulfill({
      status: 200,
      json: {
        user_id: 'usr_new_sso',
        grant: {
          enabled: true,
          super_admin: false,
          pages: ['orders'],
          custom_order_role: 'finance',
          create_invoices: false,
          manage_payment_limit: false,
        },
      },
    })
    await m.reply('/admin/staff-access', initialList)
    await page.getByTestId('staff-access-status').waitFor()

    // 3. Bind IAM employee to existing Medusa user (sends iam_binding_id + user_id + shows rebind warning)
    await rows.nth(0).getByRole('button', { name: '绑定已有账号' }).click()
    await page.getByTestId('staff-iam-rebind-notice').waitFor()
    assert.match(await page.getByTestId('staff-iam-rebind-notice').innerText(), /重绑将使该账号旧会话失效/)
    await page.getByLabel('目标 Medusa 员工账号').selectOption('usr_existing')
    await page.getByTestId('staff-access-submit').click()

    const bindReq = await m.take('/admin/staff-access', 'POST')
    const bindBody = bindReq.request().postDataJSON()
    assert.equal(bindBody.iam_binding_id, 'bind_pending_no_email')
    assert.equal(bindBody.user_id, 'usr_existing')
    await bindReq.fulfill({
      status: 200,
      json: {
        user_id: 'usr_existing',
        grant: initialList.users[1].grant,
      },
    })
    await m.reply('/admin/staff-access', initialList)

    // 4. Self-lockout guard disables target user rebind & enabled/super_admin toggles for current super admin
    await rows.nth(1).getByRole('button', { name: '查看 / 调整权限' }).click()
    await page.getByTestId('staff-access-self-guard').waitFor()
    assert.equal(await page.getByLabel('目标 Medusa 员工账号').isDisabled(), true)
    assert.equal(await page.getByLabel(/启用该账号后台访问/).isDisabled(), true)
    assert.equal(await page.getByLabel(/超级管理员（全部页面与员工权限管理）/).isDisabled(), true)

    // 5. Double-submit lock ensures rapid requestSubmit() fires only one POST, and 503 submit surfaces clear error
    await rows.nth(0).getByRole('button', { name: '新建账号并授权' }).click()
    const submitBtn = page.getByTestId('staff-access-submit')
    const postsBefore = m.seenRequests.filter(r => r.path === '/admin/staff-access' && r.method === 'POST').length
    await submitBtn.evaluate((el: HTMLButtonElement) => {
      el.form!.requestSubmit()
      el.form!.requestSubmit()
    })
    const singlePost = await m.take('/admin/staff-access', 'POST')
    assert.equal(await submitBtn.isDisabled(), true)
    await singlePost.fulfill({
      status: 503,
      json: { code: 'IAM_UNAVAILABLE', message: 'IAM service unavailable' },
    })
    await page.getByTestId('staff-access-error').waitFor()
    assert.match(await page.getByTestId('staff-access-error').innerText(), /503/)
    assert.equal(
      m.seenRequests.filter(r => r.path === '/admin/staff-access' && r.method === 'POST').length,
      postsBefore + 1
    )

    // 6. App switcher degrades gracefully on 503 without blocking the page
    await page.getByRole('button', { name: '切换 365D 应用' }).click()
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await m.reply('/admin/staff-access/me', { code: 'IAM_UNAVAILABLE' }, 503)
    await page.getByRole('button', { name: '重试加载' }).waitFor()
    assert.equal(await iamSection.isVisible(), true)
    await page.keyboard.press('Escape')

    // 7. Logout failure (403) surfaces inline error without breaking the page
    await page.getByRole('button', { name: '退出登录' }).click()
    await m.reply('/auth/staff/iam/logout', { message: 'Forbidden' }, 403, 'POST')
    const logoutAlert = page.getByTestId('staff-session-bar').getByRole('alert')
    await logoutAlert.waitFor()
    assert.match(await logoutAlert.innerText(), /403/)
    assert.deepEqual(m.pageErrors, [])
  })
})
