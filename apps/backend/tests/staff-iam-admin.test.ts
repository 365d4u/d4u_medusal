import { after, before, describe, test } from 'node:test'
import { EventEmitter, once } from 'node:events'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium, type Browser, type Page, type Route } from 'playwright'
import {
  DEFAULT_IAM_CONFIG_TIMEOUT_MS,
  DEFAULT_LOGIN_PATH,
  DEFAULT_STAFF_RETURN_TO,
  buildIamStartUrl,
  buildLoginRedirectTarget,
  buildStaffAccessSubmitPayload,
  checkSelfLockoutGuard,
  classifyStaffAccessStatus,
  fetchStaffIamConfig,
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
  assert.equal(DEFAULT_STAFF_RETURN_TO, '/app/order-center')
  assert.equal(sanitizeStaffReturnTo('/app/custom-orders'), '/app/custom-orders')
  // Allowed /app relative paths
  assert.equal(sanitizeStaffReturnTo('/app'), '/app')
  assert.equal(sanitizeStaffReturnTo('/app?tab=1'), '/app?tab=1')
  assert.equal(sanitizeStaffReturnTo('/app#orders'), '/app#orders')
  assert.equal(buildLoginRedirectTarget('/', '?tab=1'), '/login?returnTo=%2Fapp%3Ftab%3D1')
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
    '/app/products/../customers',
    '/app/products/%2E./customers',
    '/app/login#orders',
    '/app/login/again',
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
    '/auth/staff/iam/start?returnTo=%2Fapp%2Forder-center'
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

test('legacy logout only reports success when DELETE confirms session termination', async () => {
  for (const status of [200, 204, 401, 404, 403, 500, 503, 'offline'] as const) {
    const calls: string[] = []
    const result = await performStaffIamLogout(undefined, async (input, init) => {
      calls.push(`${init?.method} ${input} ${init?.credentials}`)
      if (calls.length === 1) return mockJsonResponse(404, {})
      if (status === 'offline') throw new TypeError('offline')
      return new Response(null, { status })
    })
    assert.deepEqual(calls, ['POST /auth/staff/iam/logout include', 'DELETE /auth/session include'])
    assert.equal(result.ok, status !== 'offline' && [200, 204, 401, 404].includes(status))
    if (result.ok) assert.equal(result.redirectUrl, DEFAULT_LOGIN_PATH)
    else assert.match(result.error || '', /退出.*重试/)
  }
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

test('fetchStaffIamConfig enforces bounded timeout, aborts hung requests, and discards late responses', async () => {
  assert.equal(DEFAULT_IAM_CONFIG_TIMEOUT_MS, 8000)

  // 1. Signal-aware hung fetch is aborted promptly at timeoutMs
  let aborted = false
  let receivedSignal: AbortSignal | undefined
  const startedAt = Date.now()
  const timedOut = await fetchStaffIamConfig(
    (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        receivedSignal = init?.signal ?? undefined
        init?.signal?.addEventListener('abort', () => {
          aborted = true
          reject(new DOMException('Aborted', 'AbortError'))
        })
      }),
    { timeoutMs: 40 }
  )
  assert.equal(timedOut, null)
  assert.equal(aborted, true)
  assert.equal(receivedSignal?.aborted, true)
  assert.ok(Date.now() - startedAt < 1000)

  // 2. Even if fetch ignores AbortSignal and resolves late, timeout still returns null and discards late payload
  let lateResolved = false
  const late = await fetchStaffIamConfig(
    () =>
      new Promise<Response>(resolve => {
        setTimeout(() => {
          lateResolved = true
          resolve(mockJsonResponse(200, { enabled: true }))
        }, 120)
      }),
    { timeoutMs: 30 }
  )
  assert.equal(late, null)
  assert.equal(lateResolved, false)

  // 3. External AbortSignal aborts immediately
  const external = new AbortController()
  external.abort()
  let called = false
  const preAborted = await fetchStaffIamConfig(
    async () => {
      called = true
      return mockJsonResponse(200, { enabled: true })
    },
    { signal: external.signal, timeoutMs: 5000 }
  )
  assert.equal(preAborted, null)
  assert.equal(called, false)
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
          import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom'
          import FeishuLogin from './widgets/feishu-login'
          import ProfileIamAppsWidget from './widgets/profile-iam-apps'
          import { StaffBoundary, useStaffAccess } from './lib/staff-boundary'
          import StaffAccessPage from './routes/settings/staff-access/page'
          import StaffAccessRedirect from './routes/staff-access/page'
          import StaffHome from './routes/staff-home/page'
          import Reviews from './routes/reviews/page'

          function LoginPage() {
            const loc = useLocation()
            return (
              <div data-testid="login-page" data-search={loc.search}>
                <h1>Login</h1>
                <FeishuLogin />
              </div>
            )
          }

          function ProfilePage() {
            return (
              <div data-testid="profile-page">
                <h1>Profile</h1>
                <ProfileIamAppsWidget />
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
            <BrowserRouter basename="/app">
              <nav>
                {['order-center', 'reviews', 'staff-home', 'settings/staff-access', 'settings/profile', 'login'].map(path =>
                  <Link key={path} to={'/' + path}>{path}</Link>
                )}
              </nav>
              <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route path="/reviews" element={<Reviews />} />
                <Route path="/staff-home" element={<StaffHome />} />
                <Route path="/settings/profile" element={<ProfilePage />} />
                <Route
                  path="/order-center"
                  element={
                    <StaffBoundary>
                      <ProtectedOrdersStub />
                    </StaffBoundary>
                  }
                />
                <Route
                  path="/settings/staff-access"
                  element={<StaffAccessPage />}
                />
                <Route
                  path="/staff-access"
                  element={<StaffAccessRedirect />}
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

  test('login widget renders streamlined 365D IAM entry, official Feishu logo, safe iam_error mapping, and legacy fallback rules', async t => {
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
    const iamBtn = page1.getByRole('button', { name: /使用飞书登录/ })
    await iamBtn.waitFor()
    assert.equal(await page1.getByTestId('d4u-brand-mark').count(), 1)
    assert.equal(await page1.getByTestId('feishu-logo-svg').count(), 1)
    const feishuFills = await page1.getByTestId('feishu-logo-svg').locator('path').evaluateAll(
      nodes => nodes.map(node => node.getAttribute('fill'))
    )
    assert.deepEqual(feishuFills, ['#00D6B9', '#1456CC', '#3370FF'])
    assert.equal(await page1.locator('[data-d4u-login-shell="true"]').getAttribute('data-d4u-password-disabled'), 'true')
    assert.equal(
      await iamBtn.getAttribute('data-iam-start-url'),
      '/auth/staff/iam/start?returnTo=%2Fapp%2Forder-center'
    )
    const alertText = await page1.getByRole('alert').innerText()
    assert.match(alertText, /员工权限管理（Staff Access）/)
    const shellText = await page1.locator('[data-d4u-login-shell="true"]').innerText()
    assert.doesNotMatch(shellText, /员工工作台|Staff Console|飞书 SSO|Authorized staff only/i)
    assert.equal(await page1.getByTestId('staff-iam-password-disabled-notice').count(), 0)
    assert.equal(await page1.getByTestId('d4u-emergency-password-divider').count(), 0)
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
    const iamBtn2 = page2.getByRole('button', { name: /使用飞书登录/ })
    await iamBtn2.waitFor()
    assert.equal(await page2.locator('[data-d4u-login-shell="true"]').getAttribute('data-d4u-password-disabled'), null)
    assert.match(await page2.getByTestId('d4u-emergency-password-divider').innerText(), /管理员应急密码登录/)
    assert.equal(
      await iamBtn2.getAttribute('data-iam-start-url'),
      '/auth/staff/iam/start?returnTo=%2Fapp%2Forders%3Ftab%3D1'
    )
    const xssAlertText = await page2.getByRole('alert').innerText()
    assert.match(xssAlertText, /无法完成 365D IAM 统一登录/)
    assert.doesNotMatch(xssAlertText, /<script>|alert\(1\)/i)
    assert.equal(await page2.getByTestId('staff-iam-password-disabled-notice').count(), 0)
    assert.deepEqual(m2.pageErrors, [])

    // 3. IAM disabled + legacy_feishu_enabled=false shows brand mark with NO legacy Feishu button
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
    assert.equal(await page3.getByTestId('d4u-brand-mark').count(), 1)
    assert.equal(await page3.getByTestId('staff-iam-login-card').count(), 0)
    assert.equal(await page3.getByTestId('legacy-feishu-login-card').count(), 0)
    assert.deepEqual(m3.pageErrors, [])

    // 4. IAM disabled + legacy_feishu_enabled=true + password_login_enabled=true preserves Feishu login link and divider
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
    assert.equal(await page4.getByTestId('feishu-logo-svg').count(), 1)
    assert.equal(await page4.getByTestId('d4u-emergency-password-divider').count(), 1)
    assert.equal(await page4.locator('[data-d4u-login-shell="true"]').getAttribute('data-d4u-password-disabled'), null)
    assert.equal(
      await page4.getByRole('link', { name: '使用飞书登录' }).getAttribute('href'),
      '/api/staff/feishu/start?target=admin'
    )
    assert.deepEqual(m4.pageErrors, [])

    // 5. IAM disabled + legacy_feishu_enabled=true + password_login_enabled=false omits orphaned emergency divider
    const page5 = await browser.newPage()
    t.after(() => page5.close())
    const m5 = await mountApp(page5, '/app/login')
    await m5.reply('/auth/staff/iam/config', {
      enabled: false,
      password_login_enabled: false,
      legacy_feishu_enabled: true,
      start_path: '/auth/staff/iam/start',
      logout_path: '/auth/staff/iam/logout',
    })
    await page5.getByTestId('legacy-feishu-login-card').waitFor()
    assert.equal(await page5.getByTestId('feishu-logo-svg').count(), 1)
    assert.equal(await page5.getByTestId('d4u-emergency-password-divider').count(), 0)
    assert.equal(await page5.locator('[data-d4u-login-shell="true"]').getAttribute('data-d4u-password-disabled'), 'true')
    assert.deepEqual(m5.pageErrors, [])
  })

  test('StaffBoundary differentiates 401 redirect, 403 unassigned with logout, and 503 session-preserving retry', async t => {
    // 1. 401 redirects to /login?returnTo=/app/order-center?tab=1
    const page401 = await browser.newPage()
    t.after(() => page401.close())
    const m401 = await mountApp(page401, '/app/order-center?tab=1')
    await m401.reply('/admin/staff-access/me', { message: 'Sign in with IAM' }, 401)
    await page401.getByTestId('login-page').waitFor()
    assert.equal(
      await page401.getByTestId('login-page').getAttribute('data-search'),
      '?returnTo=%2Fapp%2Forder-center%3Ftab%3D1'
    )
    assert.deepEqual(m401.pageErrors, [])

    // 2. 403 shows unassigned permission view with safe logout button & login link
    const page403 = await browser.newPage()
    t.after(() => page403.close())
    const m403 = await mountApp(page403, '/app/order-center')
    await m403.reply('/admin/staff-access/me', { message: 'Forbidden' }, 403)
    const forbiddenCard = page403.getByTestId('staff-boundary-forbidden')
    await forbiddenCard.waitFor()
    assert.equal(await page403.getByTestId('admin-language-switch').count(), 0)
    assert.match(await forbiddenCard.innerText(), /你的账号暂未分配后台权限/)
    assert.equal(await page403.getByRole('link', { name: '返回登录页' }).getAttribute('href'), '/app/login')
    await page403.getByRole('button', { name: '安全退出' }).click()
    const logoutReq = await m403.reply('/auth/staff/iam/logout', { ok: true, end_session_url: null }, 200, 'POST')
    assert.equal(logoutReq.method(), 'POST')
    assert.deepEqual(m403.pageErrors, [])

    // 3. 503 IAM_UNAVAILABLE does NOT redirect to /login and recovers on one-click retry
    const page503 = await browser.newPage()
    t.after(() => page503.close())
    const m503 = await mountApp(page503, '/app/order-center?tab=2')
    await m503.reply('/admin/staff-access/me', { code: 'IAM_UNAVAILABLE', message: 'IAM service unavailable' }, 503)
    const card503 = page503.getByTestId('staff-boundary-unavailable')
    await card503.waitFor()
    assert.equal(await page503.getByTestId('admin-language-switch').count(), 0)
    assert.match(await card503.innerText(), /认证服务暂时不可用（503），当前登录状态已保留/)
    assert.equal(new URL(page503.url()).pathname, '/app/order-center')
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
      pages: [{ id: 'orders', label: 'Orders', paths: ['/order-center', '/orders'] }],
    })
    const ordersStub = page503.getByTestId('orders-stub')
    await ordersStub.waitFor()
    assert.match(await ordersStub.innerText(), /Orders OK \(staff-iam \/ Alice\)/)
    assert.deepEqual(m503.pageErrors, [])
  })

  test('staff access requires a boolean super_admin even with an incorrect page mapping', async t => {
    for (const path of ['/app/settings/staff-access', '/app/staff-access']) {
      for (const super_admin of [false, 'false', 1]) {
        const page = await browser.newPage()
        t.after(() => page.close())
        const app = await mountApp(page, path)
        await app.reply('/admin/staff-access/me', {
          grant: { enabled: true, super_admin, pages: ['staff-access'] },
          pages: [{ id: 'staff-access', label: 'Staff access', paths: ['/settings/staff-access', '/staff-access'] }],
        })
        await page.getByTestId('staff-boundary-page-denied').waitFor()
        assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
        assert.equal(new URL(page.url()).pathname, '/app/settings/staff-access')
        assert.ok(!app.seenRequests.some(request => request.path === '/admin/staff-access'))
      }
    }
  })

  function editorFixtures() {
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
        { id: 'orders', label: 'Orders', paths: ['/order-center', '/orders'] },
        { id: 'invoices', label: 'Invoices', paths: ['/order-center'] },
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
    return { initialList, mePayload }
  }

  const { initialList, mePayload } = editorFixtures()

  test('staff-access page supports null-email IAM staff, SSO create, existing user bind, self-lockout guard, and renders no session bar', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountApp(page, '/app/settings/staff-access')

    await m.reply('/admin/staff-access/me', mePayload)
    await m.reply('/admin/staff-access', initialList)

    // Verify pending no-email row is rendered first, no inline language switch, no StaffSessionBar, and legacy Feishu section is collapsed
    const iamSection = page.getByTestId('staff-iam-identities-section')
    await iamSection.waitFor()
    assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
    assert.equal(await page.getByTestId('staff-session-bar').count(), 0)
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

    // 1. Create new passwordless SSO account for pending no-email IAM employee (omits user_id)
    await rows.nth(0).getByRole('button', { name: '新建账号并授权' }).click()
    await page.getByLabel(/订单管理/).check()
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

    const newAccount = {
      id: 'usr_new_sso', first_name: '无邮箱员工', last_name: null, email: null,
      grant: { ...initialList.users[1].grant!, custom_order_role: 'finance' as const },
    }
    await createReq.fulfill({ json: { user_id: newAccount.id, grant: newAccount.grant } })
    const createdList = structuredClone(initialList)
    createdList.users.push(newAccount)
    const pending = createdList.iam_identities[1]
    pending.user_id = newAccount.id
    pending.grant = newAccount.grant
    await m.reply('/admin/staff-access', createdList)
    const status = page.getByTestId('staff-access-status')
    assert.match(await status.innerText(), /usr_new_sso/)
    assert.equal(await page.getByLabel('目标 365d4u Store 员工账号').inputValue(), newAccount.id)

    // 3. Bind IAM employee to existing Medusa user (sends iam_binding_id + user_id + shows rebind warning)
    const employeeRow = page.getByTestId('iam-identity-row-bind_pending_no_email')
    await employeeRow.getByRole('button', { name: '管理权限 / 改绑' }).click()
    await page.getByTestId('staff-iam-rebind-notice').waitFor()
    assert.match(await page.getByTestId('staff-iam-rebind-notice').innerText(), /重绑将使该账号旧会话失效/)
    await page.getByLabel('目标 365d4u Store 员工账号').selectOption('usr_existing')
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
    pending.user_id = 'usr_existing'
    pending.grant = initialList.users[1].grant
    await m.reply('/admin/staff-access', createdList)
    assert.match(await status.innerText(), /已保存 365D IAM 账号绑定/)
    assert.equal(await page.getByLabel('目标 365d4u Store 员工账号').inputValue(), 'usr_existing')

    // 4. Self-lockout guard disables target user rebind & enabled/super_admin toggles for current super admin
    await page.getByRole('button', { name: '查看 / 调整权限' }).click()
    await page.getByTestId('staff-access-self-guard').waitFor()
    assert.equal(await page.getByLabel('目标 365d4u Store 员工账号').isDisabled(), true)
    assert.equal(await page.getByLabel(/启用该账号后台访问/).isDisabled(), true)
    assert.equal(await page.getByLabel(/超级管理员（全部页面与员工权限管理）/).isDisabled(), true)

    // 5. Double-submit lock ensures rapid requestSubmit() fires only one POST, and 503 submit surfaces clear error
    await employeeRow.getByRole('button', { name: '管理权限 / 改绑' }).click()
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
    assert.deepEqual(m.pageErrors, [])
  })

  test('profile IAM workspace widget hides raw subject, loads apps on demand, handles 503/403, and hides for local accounts', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountApp(page, '/app/settings/profile')

    await m.reply('/admin/staff-access/me', mePayload)
    const widget = page.getByTestId('profile-iam-apps-widget')
    await widget.waitFor()
    const widgetText = await widget.innerText()
    assert.match(widgetText, /365D 统一身份与工作台/)
    assert.match(widgetText, /365D IAM/)
    assert.match(widgetText, /张超管/)
    assert.match(widgetText, /无邮箱/)
    assert.doesNotMatch(widgetText, /sub_super/)

    // No include_applications call happens automatically on page load
    assert.equal(
      m.seenRequests.some(r => r.path === '/admin/staff-access/me' && r.search.includes('include_applications=true')),
      false
    )

    // 1. On-demand 365D app switcher loads applications only when clicked & filters non-HTTPS
    await widget.getByRole('button', { name: '切换 365D 应用' }).click()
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

    // 2. App switcher degrades gracefully on 503 without blocking the page
    await widget.getByRole('button', { name: '切换 365D 应用' }).click()
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await m.reply('/admin/staff-access/me', { code: 'IAM_UNAVAILABLE' }, 503)
    await page.getByRole('button', { name: '重试加载' }).waitFor()
    assert.equal(await widget.isVisible(), true)
    await page.keyboard.press('Escape')

    // 3. Logout failure (403) surfaces inline error inside widget without breaking the page
    await widget.getByRole('button', { name: '安全退出' }).click()
    await m.reply('/auth/staff/iam/logout', { message: 'Forbidden' }, 403, 'POST')
    const logoutAlert = widget.getByRole('alert')
    await logoutAlert.waitFor()
    assert.match(await logoutAlert.innerText(), /403/)

    // 4. Switching to missing display_name/email still never exposes raw subject
    await focus(page)
    await m.reply('/admin/staff-access/me', {
      ...mePayload,
      iam_profile: { subject: 'sub_secret_opaque_id', display_name: '', email: null, avatar_url: null },
    })
    await widget.getByText('未命名员工').waitFor()
    assert.match(await widget.innerText(), /无邮箱/)
    assert.doesNotMatch(await widget.innerText(), /sub_secret_opaque_id/)

    // 5. Non-IAM local account hides the widget completely
    await focus(page)
    await m.reply('/admin/staff-access/me', { ...mePayload, auth_provider: 'emailpass', iam_profile: null })
    await widget.waitFor({ state: 'detached' })
    assert.deepEqual(m.pageErrors, [])
  })

  const mePath = '/admin/staff-access/me'
  const listPath = '/admin/staff-access'
  const focus = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')))

  const staff = {
    ...mePayload,
    grant: { ...mePayload.grant, super_admin: false, pages: ['orders', 'reviews'] },
    pages: [...mePayload.pages, { id: 'reviews', label: 'Reviews', paths: ['/reviews'] }],
  }
  const navigate = (page: Page, path: string) => page.locator('nav a[href="/app/' + path + '"]').click()

  async function mountOrders(page: Page) {
    const app = await mountApp(page, '/app/order-center')
    await page.getByTestId('staff-boundary-loading').waitFor()
    assert.equal(await page.getByTestId('orders-stub').count(), 0)
    await app.reply(mePath, staff, 200, 'GET')
    await page.getByTestId('orders-stub').waitFor()
    return app
  }

  for (const [status, json, expected] of [
    [401, {}, 'login-page'],
    [403, {}, 'staff-boundary-forbidden'],
    [200, { ...staff, grant: { ...staff.grant, pages: [] } }, 'staff-boundary-page-denied'],
    [200, { ...staff, grant: { ...staff.grant, enabled: false } }, 'staff-boundary-disabled'],
  ] as const) {
    test(`warm Reviews revalidation enforces ${expected} and drops the previous grant`, async t => {
      const page = await browser.newPage()
      t.after(() => page.close())
      const app = await mountOrders(page)
      await navigate(page, 'reviews')
      const check = await app.take(mePath, 'GET')
      assert.equal(await page.getByTestId('staff-boundary-loading').count(), 0)
      const reviews = page.getByRole('searchbox')
      assert.ok(await reviews.isVisible())
      await app.reply('/admin/store-management/reviews', { reviews: [], count: 0 })
      await check.fulfill({ status, json })
      await page.getByTestId(expected).waitFor()
      assert.equal(await reviews.count(), 0)
      if (status === 401) assert.equal(new URL(page.url()).pathname, '/app/login')
      await navigate(page, 'order-center')
      await app.take(mePath, 'GET')
      assert.ok(await page.getByTestId('staff-boundary-loading').isVisible())
      assert.equal(await page.getByTestId('orders-stub').count(), 0)
      assert.deepEqual(app.pageErrors, [])
    })
  }

  test('warm navigation waits for fresh grants on staff access and before redirecting staff home', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const app = await mountOrders(page)
    await navigate(page, 'settings/staff-access')
    const check = await app.take(mePath, 'GET')
    assert.ok(await page.getByTestId('staff-boundary-loading').isVisible())
    assert.equal(await page.getByTestId('staff-access-editor').count(), 0)
    await check.fulfill({ json: staff })
    await page.getByTestId('staff-boundary-page-denied').waitFor()
    assert.ok(!app.seenRequests.some(request => request.path === listPath))

    await navigate(page, 'staff-home')
    await page.getByTestId('staff-boundary-loading').waitFor()
    assert.equal(new URL(page.url()).pathname, '/app/staff-home')
    await app.reply(mePath, { ...staff, grant: { ...staff.grant, pages: [] } })
    await page.getByTestId('staff-boundary-no-pages').waitFor()
    assert.deepEqual(app.pageErrors, [])
  })

  test('SPA login and logout clear cached access even with a pending recheck', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const app = await mountOrders(page)
    await navigate(page, 'login')
    await app.reply('/auth/staff/iam/config', { enabled: true })
    await navigate(page, 'reviews')
    await page.getByTestId('staff-boundary-loading').waitFor()
    await app.reply(mePath, staff)
    await app.reply('/admin/store-management/reviews', { reviews: [], count: 0 })
    assert.equal(await page.getByTestId('staff-session-bar').count(), 0)

    // Navigate to a denied page whose BoundaryStateCard exposes 安全退出 while a focus recheck is in flight.
    await navigate(page, 'settings/staff-access')
    await app.reply(mePath, staff)
    const denied = page.getByTestId('staff-boundary-page-denied')
    await denied.waitFor()
    await focus(page)
    const pending = await app.take(mePath)
    await denied.getByRole('button', { name: '安全退出' }).click()
    // A failed logout keeps the SPA open so we can inspect the next mount.
    await app.reply('/auth/staff/iam/logout', {}, 403, 'POST')
    await denied.getByRole('alert').waitFor()
    await pending.fulfill({ json: { ...staff, iam_profile: { ...staff.iam_profile, display_name: 'Late' } } })
    await navigate(page, 'order-center')
    await page.getByTestId('staff-boundary-loading').waitFor()
    assert.equal(await page.getByTestId('orders-stub').count(), 0)
    assert.deepEqual(app.pageErrors, [])
  })

  async function mountEditor(page: Page) {
    const list = structuredClone(initialList)
    const first = list.iam_identities[1]
    const second = makeIamIdentity({ id: 'second', subject: 'subject-second' })
    list.iam_identities.push(second)
    const account = list.users[1]
    account.grant = {
      enabled: false, super_admin: false, pages: ['orders'], custom_order_role: 'finance',
      create_invoices: true, manage_payment_limit: true,
    }
    list.users.push({ ...account, id: 'unassigned', first_name: '未授权', grant: null })
    const m = await mountApp(page, '/app/settings/staff-access')
    await m.reply(mePath, mePayload)
    await m.reply(listPath, list)
    const editor = page.getByTestId('staff-access-editor')
    await editor.waitFor()
    return {
      ...m, list, first, second, account, editor,
      submit: page.getByTestId('staff-access-submit'),
      target: page.getByLabel('目标 365d4u Store 员工账号'),
      role: page.getByLabel('定制订单角色'),
      bind: page.getByTestId(`iam-identity-row-${first.id}`).getByRole('button', { name: '绑定已有账号' }),
    }
  }

  test('changing to a null grant, empty target or create mode resets every permission', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const { bind, target, account, role, editor, pageErrors } = await mountEditor(page)
    const values = () => editor.locator('input[type=checkbox]').evaluateAll(
      inputs => inputs.map(input => (input as HTMLInputElement).checked)
    )
    const defaults = async () => {
      assert.deepEqual(await values(), [true, false, false, false, false, false, false])
      assert.equal(await role.inputValue(), 'staff')
    }
    await bind.click()
    for (const destination of ['unassigned', '', 'create']) {
      await target.selectOption(account.id)
      assert.equal(await role.inputValue(), 'finance')
      assert.deepEqual(await values(), [false, false, true, false, false, true, true])
      await page.getByLabel(/超级管理员（全部页面/).check()
      if (destination === 'create') {
        await editor.getByRole('button', { name: '新建无密码 SSO 账号' }).click()
        await defaults()
        await editor.getByRole('button', { name: '绑定到既有 365d4u Store 账号' }).click()
        assert.equal(await target.inputValue(), '')
      } else {
        await target.selectOption(destination)
      }
      await defaults()
    }
    assert.deepEqual(pageErrors, [])
  })

  test('both delayed POST outcomes lock selection and fields, including the follow-up GET', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountEditor(page)
    await m.bind.click()
    await m.target.selectOption(m.account.id)
    const other = page.getByTestId('iam-identity-row-second').getByRole('button', { name: '绑定已有账号' })
    const assertLocked = async () => {
      assert.equal(await other.isDisabled(), true)
      assert.equal(await page.getByRole('button', { name: /刷新列表|刷新中/ }).isDisabled(), true)
      assert.equal(await m.editor.locator('input:enabled,select:enabled,button:enabled').count(), 0)
      assert.equal(await page.getByTestId('staff-medusa-users-section').locator('button:enabled').count(), 0)
      await other.evaluate((el: HTMLButtonElement) => el.click())
      await m.role.evaluate((el: HTMLSelectElement) => {
        el.value = 'admin'
        el.dispatchEvent(new Event('change', { bubbles: true }))
        el.form!.requestSubmit()
      })
      assert.match(await m.editor.innerText(), /sub_no_email_01/)
      assert.equal(await m.target.inputValue(), m.account.id)
      assert.equal(await m.role.inputValue(), 'finance')
    }
    await m.submit.click()
    const failed = await m.take(listPath, 'POST')
    await assertLocked()
    await failed.fulfill({ status: 503, json: {} })
    await page.getByTestId('staff-access-error').waitFor()
    assert.equal(await m.submit.isEnabled(), true)
    assert.equal(await m.target.inputValue(), m.account.id)
    await m.submit.click()
    const saved = await m.take(listPath, 'POST')
    await assertLocked()
    m.first.user_id = m.account.id
    m.first.grant = m.account.grant
    await saved.fulfill({ json: { user_id: m.account.id, grant: m.account.grant } })
    const refresh = await m.take(listPath, 'GET')
    await assertLocked()
    await refresh.fulfill({ json: m.list })
    await page.getByTestId('staff-access-status').waitFor()
    assert.equal(await m.target.inputValue(), m.account.id)
    await other.click()
    await m.target.selectOption('unassigned')
    assert.equal(await m.role.inputValue(), 'staff')
    assert.match(await m.editor.innerText(), /subject-second/)
    assert.equal(await page.getByTestId('staff-access-status').count(), 0)
    assert.equal(m.seenRequests.filter(r => r.method === 'POST').length, 2)
    assert.deepEqual(m.pageErrors, [])
  })

  test('refresh keeps unchanged drafts but invalidates changed bindings, grants and missing targets', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountEditor(page)
    const reload = async () => {
      await page.getByRole('button', { name: '刷新列表' }).click()
      await m.reply(listPath, m.list)
      await page.getByRole('button', { name: '刷新列表' }).waitFor()
    }
    const assertStale = async () => {
      await page.getByTestId('staff-access-stale').waitFor()
      assert.equal(await m.submit.isDisabled(), true)
      assert.equal(await m.editor.locator('form').count(), 0)
      assert.doesNotMatch(await m.editor.innerText(), /创建无密码 SSO 账号并保存权限/)
    }
    await m.role.selectOption('supervisor')
    m.first.last_login_at = null
    await reload()
    assert.equal(await m.role.inputValue(), 'supervisor')
    m.first.user_id = m.account.id
    m.first.grant = m.account.grant
    await reload()
    await assertStale()
    m.first.user_id = null
    m.first.grant = null
    await reload()
    await assertStale()
    m.first.user_id = m.account.id
    m.first.grant = m.account.grant
    await reload()
    await page.getByRole('button', { name: '载入最新状态' }).click()
    assert.equal(await m.target.inputValue(), m.account.id)
    assert.equal(await m.role.inputValue(), 'finance')
    m.account.grant!.custom_order_role = 'admin'
    await reload()
    await assertStale()
    await page.getByRole('button', { name: '载入最新状态' }).click()
    assert.equal(await m.role.inputValue(), 'admin')
    await m.target.selectOption('unassigned')
    m.list.users.pop()
    await reload()
    await assertStale()
    await page.getByRole('button', { name: '载入最新状态' }).click()
    m.list.iam_identities = [m.second]
    await reload()
    await assertStale()
    assert.equal(m.seenRequests.some(r => r.method === 'POST'), false)
    assert.deepEqual(m.pageErrors, [])
  })

  test('a late error json body cannot replace the latest successful focus refresh', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountApp(page, '/app/order-center')
    await m.reply(mePath, mePayload)
    const orders = page.getByTestId('orders-stub')
    await orders.waitFor()
    for (const status of [401, 403, 503]) {
      // Hold json() after reading the bytes, so aborting the older fetch cannot
      // prevent its continuation from running after the next response commits.
      await page.evaluate(() => {
        const original = Response.prototype.json
        Response.prototype.json = async function () {
          Response.prototype.json = original
          const body = await original.call(this)
          await new Promise<void>(resolve => {
            document.addEventListener('release-body', () => resolve(), { once: true })
            document.title = 'waiting-for-body'
          })
          return body
        }
      })
      await focus(page)
      await m.reply(mePath, { message: 'older error' }, status)
      await page.waitForFunction(() => document.title === 'waiting-for-body')
      await focus(page)
      const name = `latest-${status}`
      await m.reply(mePath, { ...mePayload, iam_profile: { ...mePayload.iam_profile, display_name: name } })
      await orders.filter({ hasText: name }).waitFor()
      await page.evaluate(async () => {
        document.title = ''
        document.dispatchEvent(new Event('release-body'))
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      })
      assert.equal(await orders.isVisible(), true)
      assert.equal(await page.getByTestId('staff-boundary-unavailable').count(), 0)
      assert.equal(new URL(page.url()).pathname, '/app/order-center')
    }
    assert.deepEqual(m.pageErrors, [])
  })

  test('a warm 503 blocks the page and keeps the same employee draft through retry', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountEditor(page)
    await m.role.selectOption('finance')
    await focus(page)
    await m.reply(mePath, { code: 'IAM_UNAVAILABLE' }, 503)
    const overlay = page.getByTestId('staff-boundary-unavailable')
    await overlay.waitFor()
    assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
    assert.equal(await page.locator('dialog:modal').count(), 1)
    assert.equal(await m.editor.count(), 1)
    await page.keyboard.press('Escape')
    await m.submit.evaluate((el: HTMLButtonElement) => el.focus())
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('dialog')), true)
    await overlay.getByRole('button', { name: '重新检测' }).click()
    await m.reply(mePath, mePayload)
    await overlay.waitFor({ state: 'detached' })
    assert.equal(await m.role.inputValue(), 'finance')
    assert.equal(m.seenRequests.filter(r => r.path === listPath).length, 1)
    assert.deepEqual(m.pageErrors, [])
  })

  test('switching subject closes open apps, discards cached and pending results and reloads self', async t => {
    // 1. Profile IAM widget resets open popover & discards stale pending app fetch on subject switch
    const profilePage = await browser.newPage()
    t.after(() => profilePage.close())
    const pm = await mountApp(profilePage, '/app/settings/profile')
    await pm.reply(mePath, mePayload)
    const widget = profilePage.getByTestId('profile-iam-apps-widget')
    await widget.waitFor()
    const switcher = widget.getByRole('button', { name: '切换 365D 应用' })
    const apps = profilePage.getByTestId('staff-iam-applications-list')
    const directory = (name: string) => [{ id: 'crm', name, url: 'https://crm.invalid/', current: false }]
    await switcher.click()
    await pm.reply(mePath, { ...mePayload, applications: directory('Demo 1') })
    await apps.filter({ hasText: 'Demo 1' }).waitFor()
    await profilePage.getByRole('button', { name: '刷新', exact: true }).click()
    const pending = await pm.take(mePath)
    assert.match(pending.request().url(), /include_applications=true/)
    await focus(profilePage)
    const next = { ...mePayload, iam_profile: { ...mePayload.iam_profile, subject: 'next', display_name: '新超管' } }
    await pm.reply(mePath, next)
    await widget.getByText('新超管').waitFor()
    assert.doesNotMatch(await widget.innerText(), /\bnext\b/)
    assert.equal(await profilePage.getByText('365D 工作台应用').count(), 0)
    await switcher.click()
    const req = await pm.reply(mePath, { ...next, applications: directory('Demo 2') })
    assert.match(req.url(), /include_applications=true/)
    await apps.filter({ hasText: 'Demo 2' }).waitFor()
    await pending.fulfill({ json: { ...mePayload, applications: directory('Old result') } })
    await profilePage.keyboard.press('Escape')
    await switcher.click()
    assert.equal(await apps.innerText(), 'Demo 2')
    assert.equal(pm.seenRequests.filter(r => r.search.includes('include_applications=true')).length, 3)
    assert.deepEqual(pm.pageErrors, [])

    // 2. Staff Access editor resets drafts and reloads self on subject switch
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountEditor(page)
    await m.role.selectOption('finance')
    await focus(page)
    await m.reply(mePath, next)
    await m.reply(listPath, { ...m.list, self: m.account.id })
    await page.waitForFunction(() => {
      const select = document.querySelector('select[aria-label="定制订单角色"]') as HTMLSelectElement | null
      return select?.value === 'staff'
    })
    assert.equal(await m.role.inputValue(), 'staff')
    assert.deepEqual(m.pageErrors, [])
  })

  test('login config errors are visible and retriable after both 503 and network failure', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountApp(page, '/app/login?returnTo=%2Fapp%3Ftab%3D1')
    const path = '/auth/staff/iam/config'
    const alert = page.getByRole('alert')
    await page.getByText('正在加载登录配置…').waitFor()
    assert.equal(await page.getByTestId('d4u-brand-mark').count(), 1)
    await m.reply(path, {}, 503)
    assert.match(await alert.innerText(), /无法加载/)
    assert.equal(await page.getByTestId('d4u-brand-mark').count(), 1)
    await alert.getByRole('button', { name: '重试' }).click()
    await (await m.take(path, 'GET')).abort()
    await alert.getByRole('button', { name: '重试' }).click()
    await m.reply(path, { enabled: true })
    const button = page.getByRole('button', { name: /使用飞书登录/ })
    assert.equal(await button.getAttribute('data-iam-start-url'), '/auth/staff/iam/start?returnTo=%2Fapp%3Ftab%3D1')
    assert.equal(await alert.count(), 0)
    assert.deepEqual(m.pageErrors, [])
  })

  test('local session logout stays on the page after failed DELETE and navigates only on confirmation', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountApp(page, '/app/settings/staff-access')
    await m.reply(mePath, {
      ...mePayload,
      grant: { ...mePayload.grant, super_admin: false, pages: ['orders'] },
      auth_provider: 'emailpass',
      iam_profile: null,
    })
    assert.equal(await page.getByTestId('staff-session-bar').count(), 0)
    const card = page.getByTestId('staff-boundary-page-denied')
    await card.waitFor()
    for (const status of [503, 403, 'offline', 401]) {
      await card.getByRole('button', { name: '安全退出' }).click()
      await m.reply('/auth/staff/iam/logout', {}, 404, 'POST')
      const session = await m.take('/auth/session', 'DELETE')
      if (typeof status === 'string') await session.abort()
      else await session.fulfill({ status, json: {} })
      if (status === 401) {
        await page.waitForURL('https://admin.invalid/app/login')
      } else {
        assert.match(await card.getByRole('alert').innerText(), /退出.*重试/)
        assert.equal(new URL(page.url()).pathname, '/app/settings/staff-access')
      }
    }
    assert.deepEqual(m.pageErrors, [])
  })

  test('a POST completed after switching login identity cannot refresh or rewrite the new editor', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountEditor(page)
    await m.bind.click()
    await m.target.selectOption(m.account.id)
    await m.submit.click()
    const post = await m.take(listPath, 'POST')
    await focus(page)
    await m.reply(mePath, {
      ...mePayload, iam_profile: { ...mePayload.iam_profile, subject: 'new', display_name: '新超管' },
    })
    await m.reply(listPath, { ...m.list, self: 'other' })
    await page.getByTestId('iam-identity-row-second').getByRole('button', { name: '绑定已有账号' }).click()
    await m.target.selectOption('unassigned')
    await post.fulfill({ json: { user_id: m.account.id, grant: m.account.grant } })
    await m.role.selectOption('supervisor')
    assert.match(await m.editor.innerText(), /subject-second/)
    assert.equal(await m.role.inputValue(), 'supervisor')
    assert.equal(await m.target.inputValue(), 'unassigned')
    assert.equal(await page.getByTestId('staff-access-status').count(), 0)
    assert.equal(m.seenRequests.filter(r => r.path === listPath && r.method === 'GET').length, 2)
    assert.deepEqual(m.pageErrors, [])
  })

  test('a failed GET after a successful save cannot leave the old creation form actionable', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountEditor(page)
    await m.submit.click()
    await m.reply(listPath, { user_id: m.account.id, grant: m.account.grant }, 200, 'POST')
    await m.reply(listPath, {}, 503, 'GET')
    const message = await page.getByTestId('staff-access-status').innerText()
    assert.match(message, /usr_existing/)
    assert.doesNotMatch(message, /已.*创建/)
    assert.equal(await m.editor.count(), 0)
    m.first.user_id = m.account.id
    m.first.grant = m.account.grant
    await page.getByRole('button', { name: '重新加载' }).click()
    await m.reply(listPath, m.list)
    await m.editor.waitFor()
    assert.match(await m.editor.innerText(), /subject-second/)
    assert.equal(m.seenRequests.filter(r => r.method === 'POST').length, 1)
    assert.deepEqual(m.pageErrors, [])
  })

  test('profile IAM widget isolates stale sign-out 503/200 responses across identity switches and unmounts', async t => {
    const accountA = mePayload
    const accountB = {
      ...mePayload,
      iam_profile: { subject: 'sub_account_b', display_name: '账号乙', email: 'b@admin.invalid', avatar_url: null },
    }
    const waitFrames = (page: Page) =>
      page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

    // 1. Switch A -> B while A's logout is in flight, then A fails with 503: B stays enabled and error-free
    const page1 = await browser.newPage()
    t.after(() => page1.close())
    const m1 = await mountApp(page1, '/app/settings/profile')
    await m1.reply(mePath, accountA)
    const widget1 = page1.getByTestId('profile-iam-apps-widget')
    await widget1.getByText('张超管').waitFor()
    await widget1.getByRole('button', { name: '安全退出' }).click()
    const logoutA503 = await m1.take('/auth/staff/iam/logout', 'POST')
    await widget1.getByRole('button', { name: '退出中…' }).waitFor()
    assert.equal(await widget1.getByRole('button', { name: '退出中…' }).isDisabled(), true)
    await focus(page1)
    await m1.reply(mePath, accountB)
    await widget1.getByText('账号乙').waitFor()
    const signOutBtnB = widget1.getByRole('button', { name: '安全退出' })
    await signOutBtnB.waitFor()
    assert.equal(await signOutBtnB.isDisabled(), false)
    await logoutA503.fulfill({ status: 503, json: { code: 'IAM_UNAVAILABLE' } })
    await waitFrames(page1)
    assert.equal(await widget1.getByRole('alert').count(), 0)
    assert.equal(await signOutBtnB.isDisabled(), false)
    assert.equal(new URL(page1.url()).pathname, '/app/settings/profile')
    assert.deepEqual(m1.pageErrors, [])

    // 2. Switch A -> B while A's logout is in flight, then A succeeds with 200: B is NOT navigated to /app/login
    const page2 = await browser.newPage()
    t.after(() => page2.close())
    const m2 = await mountApp(page2, '/app/settings/profile')
    await m2.reply(mePath, accountA)
    const widget2 = page2.getByTestId('profile-iam-apps-widget')
    await widget2.getByText('张超管').waitFor()
    await widget2.getByRole('button', { name: '安全退出' }).click()
    const logoutA200 = await m2.take('/auth/staff/iam/logout', 'POST')
    await focus(page2)
    await m2.reply(mePath, accountB)
    await widget2.getByText('账号乙').waitFor()
    await logoutA200.fulfill({ status: 200, json: { ok: true, end_session_url: null } })
    await waitFrames(page2)
    assert.equal(new URL(page2.url()).pathname, '/app/settings/profile')
    await widget2.getByText('账号乙').waitFor()
    assert.deepEqual(m2.pageErrors, [])

    // 3. Unmount widget by navigating away while A's logout is in flight, then A succeeds with 200: no late redirect
    const page3 = await browser.newPage()
    t.after(() => page3.close())
    const m3 = await mountApp(page3, '/app/settings/profile')
    await m3.reply(mePath, accountA)
    const widget3 = page3.getByTestId('profile-iam-apps-widget')
    await widget3.getByText('张超管').waitFor()
    await widget3.getByRole('button', { name: '安全退出' }).click()
    const logoutUnmount200 = await m3.take('/auth/staff/iam/logout', 'POST')
    await navigate(page3, 'reviews')
    await m3.reply(mePath, staff)
    await m3.reply('/admin/store-management/reviews', { reviews: [], count: 0 })
    assert.equal(await page3.getByTestId('profile-iam-apps-widget').count(), 0)
    await logoutUnmount200.fulfill({ status: 200, json: { ok: true, end_session_url: null } })
    await waitFrames(page3)
    assert.equal(new URL(page3.url()).pathname, '/app/reviews')
    assert.deepEqual(m3.pageErrors, [])
  })

  test('profile IAM widget aborts stale 404 fallback DELETE on switch/local/unmount while keeping same-identity 404 fallback', async t => {
    const accountA = mePayload
    const accountB = {
      ...mePayload,
      iam_profile: { subject: 'sub_account_b', display_name: '账号乙', email: 'b@admin.invalid', avatar_url: null },
    }
    const localAccount = { ...mePayload, auth_provider: 'emailpass', iam_profile: null }
    const countDeletes = (seen: Array<{ method: string; path: string }>) =>
      seen.filter(r => r.path === '/auth/session' && r.method === 'DELETE').length

    // 0. Direct unit check on performStaffIamLogout: stale isCurrent/signal prevents 404 fallback DELETE
    let unitDeletes = 0
    let active = true
    const unitStale = await performStaffIamLogout(
      '/auth/staff/iam/logout',
      (async (input: any, init?: any) => {
        if (String(input) === '/auth/session' && init?.method === 'DELETE') unitDeletes += 1
        active = false
        return mockJsonResponse(404, {})
      }) as typeof fetch,
      'zhCN',
      { isCurrent: () => active }
    )
    assert.equal(unitStale.ok, false)
    assert.equal(unitDeletes, 0)

    // 1. A -> B switch while A's POST is in flight, then POST returns 404 -> 0 DELETE /auth/session calls
    const page1 = await browser.newPage()
    t.after(() => page1.close())
    const m1 = await mountApp(page1, '/app/settings/profile')
    await m1.reply(mePath, accountA)
    const widget1 = page1.getByTestId('profile-iam-apps-widget')
    await widget1.getByText('张超管').waitFor()
    await widget1.getByRole('button', { name: '安全退出' }).click()
    const post1 = await m1.take('/auth/staff/iam/logout', 'POST')
    await focus(page1)
    await m1.reply(mePath, accountB)
    await widget1.getByText('账号乙').waitFor()
    await post1.fulfill({ status: 404, json: {} }).catch(() => {})
    await page1.waitForTimeout(120)
    assert.equal(countDeletes(m1.seenRequests), 0)
    assert.equal(new URL(page1.url()).pathname, '/app/settings/profile')
    assert.deepEqual(m1.pageErrors, [])

    // 2. A -> local account while A's POST is in flight, then POST returns 404 -> 0 DELETE /auth/session calls
    const page2 = await browser.newPage()
    t.after(() => page2.close())
    const m2 = await mountApp(page2, '/app/settings/profile')
    await m2.reply(mePath, accountA)
    const widget2 = page2.getByTestId('profile-iam-apps-widget')
    await widget2.getByText('张超管').waitFor()
    await widget2.getByRole('button', { name: '安全退出' }).click()
    const post2 = await m2.take('/auth/staff/iam/logout', 'POST')
    await focus(page2)
    await m2.reply(mePath, localAccount)
    await widget2.waitFor({ state: 'detached' })
    await post2.fulfill({ status: 404, json: {} }).catch(() => {})
    await page2.waitForTimeout(120)
    assert.equal(countDeletes(m2.seenRequests), 0)
    assert.equal(new URL(page2.url()).pathname, '/app/settings/profile')
    assert.deepEqual(m2.pageErrors, [])

    // 3. Unmount widget while A's POST is in flight, then POST returns 404 -> 0 DELETE /auth/session calls
    const page3 = await browser.newPage()
    t.after(() => page3.close())
    const m3 = await mountApp(page3, '/app/settings/profile')
    await m3.reply(mePath, accountA)
    const widget3 = page3.getByTestId('profile-iam-apps-widget')
    await widget3.getByText('张超管').waitFor()
    await widget3.getByRole('button', { name: '安全退出' }).click()
    const post3 = await m3.take('/auth/staff/iam/logout', 'POST')
    await navigate(page3, 'reviews')
    await m3.reply(mePath, staff)
    await m3.reply('/admin/store-management/reviews', { reviews: [], count: 0 })
    assert.equal(await page3.getByTestId('profile-iam-apps-widget').count(), 0)
    await post3.fulfill({ status: 404, json: {} }).catch(() => {})
    await page3.waitForTimeout(120)
    assert.equal(countDeletes(m3.seenRequests), 0)
    assert.equal(new URL(page3.url()).pathname, '/app/reviews')
    assert.deepEqual(m3.pageErrors, [])

    // 4. Same identity (still mounted, no switch) receiving 404 still falls back to DELETE /auth/session and navigates
    const page4 = await browser.newPage()
    t.after(() => page4.close())
    const m4 = await mountApp(page4, '/app/settings/profile')
    await m4.reply(mePath, accountA)
    const widget4 = page4.getByTestId('profile-iam-apps-widget')
    await widget4.getByText('张超管').waitFor()
    await widget4.getByRole('button', { name: '安全退出' }).click()
    await m4.reply('/auth/staff/iam/logout', {}, 404, 'POST')
    await m4.reply('/auth/session', { success: true }, 200, 'DELETE')
    await page4.waitForURL('https://admin.invalid/app/login')
    assert.equal(countDeletes(m4.seenRequests), 1)
    assert.deepEqual(m4.pageErrors, [])
  })

  test('profile IAM widget coalesces rapid focus storms into single-flight plus at most one trailing refresh across slow and fast latencies', async t => {
    // 1. Slow in-flight response (held across all 10 focus events)
    const page = await browser.newPage()
    t.after(() => page.close())
    const m = await mountApp(page, '/app/settings/profile')
    await m.reply(mePath, mePayload)
    const widget = page.getByTestId('profile-iam-apps-widget')
    await widget.getByText('张超管').waitFor()

    const countProfileRequests = () =>
      m.seenRequests.filter(r => r.path === mePath && !r.search.includes('include_applications=true')).length
    const before = countProfileRequests()

    await focus(page)
    const firstInFlight = await m.take(mePath, 'GET')
    await page.evaluate(async () => {
      for (let i = 0; i < 9; i++) {
        window.dispatchEvent(new Event('focus'))
        await new Promise(resolve => setTimeout(resolve, 15))
      }
    })
    assert.equal(countProfileRequests() - before, 1)

    await firstInFlight.fulfill({ json: mePayload })
    const trailing = await m.take(mePath, 'GET')
    await trailing.fulfill({
      json: {
        ...mePayload,
        iam_profile: { subject: 'sub_latest_focus', display_name: '最新焦点账号', email: 'latest@admin.invalid', avatar_url: null },
      },
    })
    await widget.getByText('最新焦点账号').waitFor()
    await page.waitForTimeout(200)
    assert.ok(countProfileRequests() - before <= 2, `Expected <= 2 focus requests, got ${countProfileRequests() - before}`)
    assert.equal(countProfileRequests() - before, 2)
    assert.deepEqual(m.pageErrors, [])

    // 2. Fast responses (10ms and 45ms) under 10 rapid focus events at 15ms intervals -> still <= 2 GETs, peak <= 1
    for (const delayMs of [10, 45]) {
      const fastPage = await browser.newPage()
      t.after(() => fastPage.close())
      const fm = await mountApp(fastPage, '/app/settings/profile')
      await fm.reply(mePath, mePayload)
      const fastWidget = fastPage.getByTestId('profile-iam-apps-widget')
      await fastWidget.getByText('张超管').waitFor()

      let activeInFlight = 0
      let peakInFlight = 0
      let stormCount = 0
      let latestIdentity = false
      const finalName = `快速焦点账号-${delayMs}`

      await fastPage.route(`https://admin.invalid${mePath}`, async route => {
        if (new URL(route.request().url()).search.includes('include_applications=true')) {
          return route.fallback()
        }
        stormCount += 1
        activeInFlight += 1
        peakInFlight = Math.max(peakInFlight, activeInFlight)
        const useLatest = latestIdentity
        await new Promise(resolve => setTimeout(resolve, delayMs))
        activeInFlight -= 1
        await route.fulfill({
          status: 200,
          json: useLatest
            ? {
                ...mePayload,
                iam_profile: {
                  subject: `sub_fast_${delayMs}`,
                  display_name: finalName,
                  email: 'fast@admin.invalid',
                  avatar_url: null,
                },
              }
            : mePayload,
        })
      })

      for (let i = 0; i < 10; i++) {
        if (i === 9) latestIdentity = true
        await focus(fastPage)
        if (i < 9) await fastPage.waitForTimeout(15)
      }

      await fastWidget.getByText(finalName).waitFor()
      await fastPage.waitForTimeout(220)
      assert.ok(stormCount <= 2, `Expected <= 2 focus GETs at ${delayMs}ms latency, got ${stormCount}`)
      assert.ok(peakInFlight <= 1, `Expected peak in-flight <= 1 at ${delayMs}ms latency, got ${peakInFlight}`)
      assert.deepEqual(fm.pageErrors, [])
    }
  })
})
