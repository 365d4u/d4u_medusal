// After medusa build: node --require ts-node/register --test tests/admin-dashboard.browser.ts
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { after, before, test, type TestContext } from 'node:test'
import { chromium, type Browser } from 'playwright'
import { allowsStaffRequest, STAFF_PAGES } from '../src/lib/staff-access'
import { formatCustomProductPricingDisplay, normalizeCustomProductPricingInput } from '../src/shared/contracts'

const root = resolve(__dirname, '../.medusa/server/public/admin')
const origin = 'https://admin.invalid'
const assets = resolve(root, 'assets')
let browser: Browser

before(async () => {
  assert.ok(existsSync(resolve(root, 'index.html')), 'Run medusa build first')
  browser = await chromium.launch({ channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome' })
})
after(async () => { await browser?.close() })

test('built Dashboard has no private Medusa imports or retired overrides', () => {
  for (const name of readdirSync(assets).filter(name => name.endsWith('.js'))) {
    assert.doesNotMatch(readFileSync(resolve(assets, name), 'utf8'),
      /@medusajs\/[^/'"\s]+\/dist\/|d4u-staff-page-access|d4u-product-workspace|\/app\/billing/, name)
  }
})

async function dashboard(t: TestContext, strictConsole = false) {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.setDefaultTimeout(10000)
  const errors: Error[] = []
  const requests: URL[] = []
  const apiCalls: Array<{ method: string; path: string; status: number }> = []
  const session = {
    signedIn: true, access: 200, grantEnabled: true, superAdmin: false, finance: false,
    pages: ['orders', 'custom-orders'],
    authProvider: 'staff-iam' as string | null,
    iamSubject: 'sub_internal_feishu_opaque_987654321',
    iamDisplayName: 'Test Staff',
    iamEmail: 'staff@admin.invalid' as string | null,
    iamApplications: [
      { id: 'medusa', name: '365d4u Store', nameZh: '电商后台', url: 'https://admin.365d4u.com/app', logoUrl: null, current: true },
      { id: 'crm', name: '365D CRM', nameZh: '客户 CRM', url: 'https://crm.365d4u.com/', logoUrl: null, current: false },
      { id: 'unsafe', name: 'Unsafe', url: 'http://unsafe.invalid/', logoUrl: null, current: false },
    ],
    appsStatus: 200,
    iamEnabled: true,
    legacyFeishuEnabled: false,
    passwordLoginEnabled: false,
    emailPassProvider: false,
    iamConfigDelayHang: false,
    iamConfigRequests: 0,
  }
  if (strictConsole) page.on('console', message => {
    if (message.type() === 'error') errors.push(new Error(message.text()))
  })
  page.on('pageerror', error => errors.push(error))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })

  // Serve the real HTML and every lazy chunk from disk. No network passthrough.
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (url.origin !== origin) return route.abort()
    if (route.request().resourceType() === 'document') {
      return route.fulfill({ path: resolve(root, 'index.html') })
    }
    if (path.startsWith('/app/assets/')) return route.fulfill({ path: root + path.slice(4) })
    requests.push(url)
    const reply = (json: unknown, status = 200) => {
      apiCalls.push({ method: route.request().method(), path, status })
      return route.fulfill({ json, status })
    }
    if (/^\/admin\/layouts\/[^/]+\/configuration$/.test(path)) return reply({ configuration: null })
    switch (path) {
      case '/cloud/auth': return reply({ enabled: false })
      case '/auth/user/providers': return reply({
        providers: session.emailPassProvider ? [{ id: 'emailpass', flow: 'credentials' }] : [],
      })
      case '/auth/mfa/factors': return reply({ mfa_factors: [] })
      case '/admin/layouts/configurations': return reply({ configurations: [], count: 0 })
      case '/admin/modules': return reply({ modules: [] })
      case '/admin/cloud/announcements': return reply({ announcements: [] })
      case '/admin/search-indexes': return reply({ search_indexes: [] })
      case '/admin/notifications':
      case '/admin/orders':
      case '/admin/products':
      case '/admin/customers':
      case '/admin/regions':
      case '/admin/product-types':
      case '/admin/product-tags':
      case '/admin/customer-groups':
      case '/admin/sales-channels':
        return reply({ [path.slice(7).replaceAll('-', '_')]: [], count: 0, offset: 0, limit: 20 })
      case '/admin/feature-flags': return reply({ feature_flags: [] })
      case '/admin/users/me': {
        if (!session.signedIn) return reply({}, 401)
        const method = route.request().method()
        if (method !== 'GET') {
          const grant = {
            enabled: session.grantEnabled,
            super_admin: session.superAdmin,
            pages: session.pages,
            create_invoices: false,
            manage_payment_limit: false,
          }
          if (!allowsStaffRequest(grant, method, path)) {
            return reply({ message: 'Forbidden' }, 403)
          }
        }
        return reply({ user: { id: 'usr', email: 'staff@admin.invalid' } })
      }
      case '/admin/stores': return reply({ stores: [{ id: 'store', name: 'Test', supported_currencies: [] }] })
      case '/auth/staff/iam/config': {
        session.iamConfigRequests += 1
        if (session.iamConfigDelayHang) {
          // Hold request open without fulfilling to verify client-side abort/timeout recovery.
          return
        }
        return reply({
          enabled: session.iamEnabled,
          password_login_enabled: session.passwordLoginEnabled,
          legacy_feishu_enabled: session.legacyFeishuEnabled,
          start_path: '/auth/staff/iam/start',
          logout_path: '/auth/staff/iam/logout',
        })
      }
      case '/auth/session': {
        if (route.request().method() === 'DELETE') {
          session.signedIn = false
          session.access = 401
          return reply({ success: true })
        }
        return reply({ user: { actor_id: 'usr' } })
      }
      case '/admin/staff-access/me': {
        const includeApps = url.searchParams.get('include_applications') === 'true'
        if (includeApps && session.appsStatus !== 200) {
          return reply(session.appsStatus === 503 ? { code: 'IAM_UNAVAILABLE' } : {}, session.appsStatus)
        }
        return session.access === 200 ? reply({
          grant: { enabled: session.grantEnabled, super_admin: session.superAdmin, pages: session.pages },
          pages: STAFF_PAGES,
          auth_provider: session.authProvider,
          iam_profile: session.authProvider === 'staff-iam'
            ? { subject: session.iamSubject, display_name: session.iamDisplayName, email: session.iamEmail, avatar_url: null }
            : null,
          ...(includeApps ? { applications: session.iamApplications } : {}),
        }) : reply(session.access === 503 ? { code: 'IAM_UNAVAILABLE' } : {}, session.access)
      }
      case '/admin/staff-access': return reply({
        self: 'usr', users: [], identities: [], automatic: false, iam_enabled: true, iam_identities: [], pages: STAFF_PAGES,
      })
      case '/admin/store-management/payments': return reply({ settings: { methods: [], ocean: { enabled: false, threshold: 0 } } })
      case '/admin/store-management/website': return reply({
        records: [{ key: 'homepage_settings', value: { title: 'Content' } }],
      })
      case '/admin/store-management/payment-connections': return reply({
        connections: { paypal: {}, ocean: {}, applepay: {} }, webhooks: {}, can_edit: false,
      })
      case '/admin/store-management/reviews':
      case '/admin/store-management/product-reviews': return reply({ reviews: [], count: 0 })
      case '/admin/email-management': return reply(url.searchParams.has('templates')
        ? { templates: [{ id: 'invoice', enabled: true, name: 'Invoice', subject: 'Invoice #{{ORDER_ID}}', html: '{{CONTENT}}' }] }
        : { emails: [], count: 0 })
      case '/admin/custom-orders/payment-intents': return reply({ payment_intents: [], count: 0 })
      case '/admin/custom-orders/outbox': return reply({ events: [], count: 0 })
      case '/admin/custom-orders/refunds': return reply({ refunds: [], count: 0 })
      case '/admin/custom-orders/context': return reply({
        actor: { role: session.finance ? 'finance' : 'staff', can_finance: session.finance },
        policies: [], ocean_policy: { enabled: false }, default_sku: 'demo',
      })
      case '/admin/order-center/orders': return reply({
        orders: [], count: 0, offset: 0, limit: 25, totals: [], unpriced_count: 0,
      })
      case '/admin/order-center/orders/A': return reply({ order: {
        order_id: 'A', order_no: 'NO-A', version: 'a'.repeat(64), source: 'storefront',
        order_kind: 'standard', order_status: 'active', payment_status: 'partial',
        refund_status: 'none', fulfillment_status: 'design', risk_status: 'clear',
        created_at: '2026-12-14T00:00:00Z', updated_at: '2026-12-14T00:00:00Z',
        currency_code: 'usd', minor_digits: 2, allowed_actions: [], blocked_actions: {},
        aliases: [], review_reasons: [], amounts: { total_minor: 100, captured_minor: 50,
          refunded_minor: 0, net_minor: 50, due_minor: 50, overpaid_minor: 0 },
      } })
      case '/admin/order-management': {
        const order = { id: 'legacy:42', display_id: 42, number: 42, status: 'paid' }
        return reply(url.searchParams.has('id') ? { order, legacy: true }
          : { orders: [order], methods: [], counts: { paid: 1 }, count: 1 })
      }
      default: return reply({ message: 'Forbidden' }, 403)
    }
  })
  const visit = async (path: string) => {
    requests.length = 0
    apiCalls.length = 0
    await page.goto(origin + '/app/' + path)
  }
  return { page, visit, session, requests, apiCalls, errors }
}

test('native sign-in and StaffBoundary 401 both preserve app basename and return path', async t => {
  const { page, visit, session } = await dashboard(t)
  for (const signedIn of [false, true]) {
    session.signedIn = signedIn
    session.access = 401
    for (const path of ['order-center?order_id=A', 'custom-orders', 'settings/staff-access']) {
      await visit(path)
      const button = page.locator('[data-iam-start-url]')
      await button.waitFor()
      assert.equal(new URL(page.url()).pathname, '/app/login')
      const start = new URL((await button.getAttribute('data-iam-start-url'))!, origin)
      assert.equal(start.searchParams.get('returnTo'), '/app/' + path)
    }
  }
})

test('menu navigation shows granted Reviews during a slow recheck and removes it on 403', async t => {
  const { page, visit, session, apiCalls } = await dashboard(t)
  session.pages = ['orders', 'reviews']
  await page.context().addCookies([{ name: 'lng', value: 'zhCN', url: origin }])
  await visit('order-center')
  await page.getByLabel('多编号别名检索').waitFor()
  const me = '/admin/staff-access/me'
  assert.ok(apiCalls.some(call => call.path === me && call.status === 200))

  // Record even a loading card that disappears between Playwright assertions.
  const flashes = await page.evaluateHandle(() => {
    const seen = { count: 0 }
    const selector = '[data-testid="staff-boundary-loading"]'
    new MutationObserver(records => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          if (node instanceof Element && (node.matches(selector) || node.querySelector(selector))) seen.count++
        }
      }
    }).observe(document.body, { childList: true, subtree: true })
    return seen
  })
  // Hold every recheck, including any superseding focus request, for at
  // least 500 ms and until the DOM has been inspected on slower machines.
  let release!: () => void
  const inspected = new Promise<void>(resolve => { release = resolve })
  await page.route(origin + me, async route => {
    if (page.url() !== origin + '/app/reviews') return route.fallback()
    await Promise.all([inspected, new Promise(resolve => setTimeout(resolve, 500))])
    await route.fulfill({ status: 403, json: {} })
  })
  const recheck = page.waitForRequest(req => req.url() === origin + me && page.url() === origin + '/app/reviews')
  await page.locator('nav a[href="/app/reviews"]').click()
  assert.equal((await recheck).method(), 'GET')
  const reviews = page.getByRole('heading', { name: '店铺评价', exact: true }).first()
  assert.ok(await reviews.isVisible())
  assert.equal(await page.getByTestId('staff-boundary-loading').count(), 0)
  release()
  await page.getByTestId('staff-boundary-forbidden').waitFor()
  assert.equal(await reviews.count(), 0)
  assert.equal((await flashes.jsonValue()).count, 0)
})

test('staff routes enforce grants, preserve drafts on 503, and keep role-specific tabs', async t => {
  const { page, visit, session, requests } = await dashboard(t)
  await page.context().addCookies([{ name: 'lng', value: 'zhCN', url: origin }])
  for (const path of [
    'settings/store-settings', 'store-settings',
    'reviews', 'product-reviews',
    'settings/email-log', 'email-log',
  ]) {
    await visit(path)
    await page.getByTestId('staff-boundary-page-denied').waitFor()
    assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
    assert.ok(!requests.some(url => /^\/admin\/(store-management|email-management)/.test(url.pathname)))
  }
  for (const path of ['settings/staff-access', 'staff-access']) {
    await visit(path)
    await page.getByTestId('staff-boundary-page-denied').waitFor()
    assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
    assert.equal(new URL(page.url()).pathname, '/app/settings/staff-access')
    assert.ok(!requests.some(url => url.pathname === '/admin/staff-access'))
  }
  await page.getByRole('link', { name: /前往/ }).click()
  await page.getByRole('tab', { name: /客服建单/ }).waitFor()
  assert.equal(new URL(page.url()).pathname, '/app/custom-orders')
  assert.equal(await page.getByRole('tab', { name: /财务退款/ }).count(), 0)
  session.finance = true
  await visit('custom-orders')
  await page.getByRole('tab', { name: /财务退款/ }).waitFor()

  // 403 / disabled / no-pages / 503 boundary states render zero inline language switches in both locales
  session.access = 403
  await visit('order-center')
  await page.getByTestId('staff-boundary-forbidden').getByRole('button', { name: '安全退出' }).waitFor()
  assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-en').click()
  await visit('order-center')
  await page.getByTestId('staff-boundary-forbidden').getByRole('button', { name: 'Sign Out', exact: true }).waitFor()
  assert.equal(await page.getByTestId('admin-language-switch').count(), 0)

  session.access = 200
  session.grantEnabled = false
  await visit('order-center')
  await page.getByTestId('staff-boundary-disabled').waitFor()
  assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
  session.grantEnabled = true

  session.pages = []
  await visit('staff-home')
  await page.getByTestId('staff-boundary-no-pages').waitFor()
  assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
  session.pages = ['orders', 'custom-orders']

  session.access = 503
  await visit('order-center')
  await page.getByTestId('staff-boundary-unavailable').getByRole('button', { name: 'Check Again' }).waitFor()
  assert.equal(await page.getByTestId('admin-language-switch').count(), 0)

  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-zhCN').click()
  session.access = 200
  await visit('order-center')
  const input = page.getByLabel('多编号别名检索')
  await input.fill('draft')
  assert.equal(await page.getByRole('button', { name: /单事件受控重放/ }).count(), 0)
  session.access = 503
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const modal = page.getByRole('dialog', { name: '认证服务暂时不可用' })
  await modal.waitFor()
  assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
  session.access = 200
  await modal.getByRole('button', { name: '重新检测' }).click()
  await modal.waitFor({ state: 'detached' })
  assert.equal(await input.inputValue(), 'draft')
  session.superAdmin = true
  await visit('settings/staff-access')
  await page.getByTestId('staff-access-editor').waitFor()
  assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
  await visit('staff-home')
  await page.getByRole('button', { name: /单事件受控重放/ }).click()
  await page.locator('#oc-replay-event-id').waitFor()
  assert.equal(new URL(page.url()).pathname, '/app/order-center')
  session.superAdmin = false
  session.pages = ['store-settings']
  await visit('staff-home')
  await page.getByRole('heading', { name: '店铺设置', exact: true }).first().waitFor()
  assert.equal(new URL(page.url()).pathname, '/app/settings/store-settings')
  session.pages = ['email-log']
  await visit('staff-home')
  await page.getByRole('heading', { name: '邮件日志与模板', exact: true }).first().waitFor()
  assert.equal(new URL(page.url()).pathname, '/app/settings/email-log')
})

test('Order Center supports deep links, invoice-only staff, hidden aliases and legacy PDFs', async t => {
  const { page, visit, session, requests } = await dashboard(t)
  await page.context().addCookies([{ name: 'lng', value: 'zhCN', url: origin }])
  session.pages = ['invoices']
  await visit('staff-home')
  await page.getByLabel('多编号别名检索').waitFor()
  assert.equal(new URL(page.url()).pathname, '/app/order-center')
  await visit('invoices')
  await page.getByText('未找到匹配的统一订单记录').waitFor()
  assert.ok(requests.some(url => url.pathname === '/admin/order-center/orders' && url.searchParams.get('order_kind') === 'invoice'))
  session.pages = ['orders']
  await visit('order-management?order_id=A&foo=1')
  await page.getByRole('dialog').getByText('NO-A', { exact: true }).first().waitFor()
  assert.equal(page.url(), origin + '/app/order-center?order_id=A&foo=1')
  await page.getByRole('dialog').press('Escape')
  assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-en').click()
  await visit('legacy-orders?id=42')
  const pdf = page.getByRole('link', { name: 'Download PDF' })
  await pdf.waitFor()
  assert.equal(await pdf.getAttribute('href'), '/admin/order-management/pdf?id=legacy%3A42')
  assert.equal(new URL(page.url()).searchParams.get('view'), 'legacy')
  await visit('order-center?id=legacy%3A42')
  await pdf.waitFor()
  for (const search of ['view=legacy', 'source=wordpress']) {
    await visit('order-center?' + search)
    await page.getByRole('checkbox', { name: 'Select 42' }).check()
    assert.equal(await page.getByRole('link', { name: /Export selected PDFs/ }).getAttribute('href'),
      '/admin/order-management/pdf?ids=legacy%3A42')
  }
  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-zhCN').click()
  await visit('order-center?view=legacy')
  await page.getByRole('tab', { name: /统一订单中心/ }).click()
  await page.getByLabel('多编号别名检索').waitFor()
  // The active Medusa menu item retains the query string.
  const paths = await page.locator('nav a').evaluateAll(links =>
    links.map(link => (link as HTMLAnchorElement).pathname)
  )
  assert.equal(paths.filter(path => path === '/app/order-center').length, 1)
  assert.ok(paths.includes('/app/orders'))
  for (const hidden of [
    'invoices', 'legacy-orders', 'order-management', 'staff-home', 'billing',
    'store-settings', 'staff-access', 'email-log',
    'settings/store-settings', 'settings/staff-access', 'settings/email-log',
  ]) {
    assert.ok(!paths.includes('/app/' + hidden), 'Main nav must not include /app/' + hidden)
  }
})

type Locale = 'en' | 'zhCN'
type DashboardPage = Awaited<ReturnType<typeof dashboard>>['page']

async function checkLanguage(page: DashboardPage, language: Locale, expectSwitch = false) {
  const zh = language === 'zhCN'
  if (expectSwitch) {
    await page.getByTestId('admin-lang-' + language).and(page.locator('[aria-pressed=true]')).waitFor()
  } else {
    assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
  }
  assert.equal(await page.evaluate(() => localStorage.getItem('lng')), language)
  assert.equal((await page.context().cookies(origin)).find(c => c.name === 'lng')?.value, language)
  const text = await page.locator('body').innerText()
  const attributes = await page.locator('[aria-label], [placeholder], [title]').evaluateAll(nodes =>
    nodes.flatMap(n => ['aria-label', 'placeholder', 'title'].map(k => n.getAttribute(k))).join(' ')
  )
  assert.doesNotMatch(text + attributes, /d4u\.|Medusa Store|Welcome to Medusa|365D4U Commerce/)
  // The switch always identifies each language in its own script.
  if (!zh) assert.doesNotMatch(text.replaceAll('中文', '') + attributes, /\p{Script=Han}/u)
  assert.match(await page.title(), /365d4u Store$/)
}

test('built sign-in translates immediately, hides Medusa branding, toggles emergency password mode, and persists languages', async t => {
  const { page, visit, session } = await dashboard(t, true)
  session.signedIn = false
  session.emailPassProvider = true
  session.passwordLoginEnabled = false
  await visit('login')

  async function inspectLoginLayout(expectPasswordVisible: boolean) {
    return page.evaluate(expected => {
      const shell = document.querySelector('[data-d4u-login-shell="true"]') as HTMLElement | null
      const wrap = shell?.parentElement as HTMLElement | null
      const card = wrap?.parentElement as HTMLElement | null
      const avatarBox = card?.children[0] as HTMLElement | null
      const nativeTitle = card?.children[1] as HTMLElement | null
      const form = wrap?.querySelector('form') as HTMLElement | null
      const forgot = card ? (Array.from(card.children).find(el => el.tagName === 'SPAN') as HTMLElement | undefined) : undefined
      const hasBackdropBlur = Array.from(document.querySelectorAll('*')).some(el => {
        const s = getComputedStyle(el)
        return (s.backdropFilter && s.backdropFilter !== 'none') ||
          ((s as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter &&
            (s as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter !== 'none')
      })
      return {
        expected,
        avatarHidden: avatarBox ? getComputedStyle(avatarBox).display === 'none' : false,
        nativeTitleHidden: nativeTitle ? getComputedStyle(nativeTitle).display === 'none' : false,
        formVisible: form ? getComputedStyle(form).display !== 'none' : false,
        forgotVisible: forgot ? getComputedStyle(forgot).display !== 'none' : false,
        cardWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
        hasBackdropBlur,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      }
    }, expectPasswordVisible)
  }

  async function check(language: Locale, expectPasswordVisible: boolean) {
    const zh = language === 'zhCN'
    const docTitle = zh ? '欢迎使用 365d4u Store' : 'Welcome to 365d4u Store'
    await page.getByRole('heading', { name: '365d4u Store', exact: true }).waitFor()
    assert.equal(await page.getByTestId('d4u-brand-mark').isVisible(), true)
    const feishuBtn = page.getByRole('button', { name: zh ? '使用飞书登录' : 'Sign in with Feishu' })
    await feishuBtn.waitFor()
    const feishuSvg = feishuBtn.locator('[data-testid="feishu-logo-svg"]')
    assert.equal(await feishuSvg.isVisible(), true)
    const feishuFills = await feishuSvg.locator('path').evaluateAll(
      nodes => nodes.map(node => node.getAttribute('fill'))
    )
    assert.deepEqual(feishuFills, ['#00D6B9', '#1456CC', '#3370FF'])
    const shellText = await page.locator('[data-d4u-login-shell="true"]').innerText()
    assert.doesNotMatch(shellText, /员工工作台|Staff Console|飞书 SSO|Authorized staff only/i)
    assert.equal(await page.getByTestId('staff-iam-password-disabled-notice').count(), 0)
    await checkLanguage(page, language, true)
    assert.equal(await page.title(), docTitle)
    const layout = await inspectLoginLayout(expectPasswordVisible)
    assert.equal(layout.avatarHidden, true, 'Medusa AvatarBox must be hidden')
    assert.equal(layout.nativeTitleHidden, true, 'Duplicate native login title must be hidden')
    assert.equal(layout.formVisible, expectPasswordVisible, 'Native password form visibility mismatch')
    assert.equal(layout.forgotVisible, expectPasswordVisible, 'Forgot password visibility mismatch')
    assert.equal(layout.hasBackdropBlur, false, 'backdrop-blur is forbidden')
    assert.equal(layout.overflowX, false, 'Login page must have zero horizontal overflow')
    assert.ok(layout.cardWidth > 320 && layout.cardWidth <= 420, `Unexpected card width: ${layout.cardWidth}`)
  }

  // 1. Production mode (password_login_enabled: false): clean Feishu-only card in EN & ZH
  await check('en', false)
  for (const language of ['zhCN', 'en'] as const) {
    await page.getByTestId('admin-lang-' + language).click()
    await check(language, false)
    await page.reload()
    await check(language, false)
  }

  // 2. Break-glass / dev mode (password_login_enabled: true): emergency password form visible & interactive
  session.passwordLoginEnabled = true
  await visit('login')
  await check('en', true)
  await page.getByTestId('d4u-emergency-password-divider').getByText('Emergency Password Sign-In', { exact: true }).waitFor()
  const emailInput = page.locator('form input[name="email"]')
  const passwordInput = page.locator('form input[name="password"]')
  await emailInput.fill('admin@365d4u.com')
  await passwordInput.fill('secret-pass')
  assert.equal(await emailInput.inputValue(), 'admin@365d4u.com')
  assert.equal(await passwordInput.inputValue(), 'secret-pass')

  await page.getByTestId('admin-lang-zhCN').click()
  await check('zhCN', true)
  await page.getByTestId('d4u-emergency-password-divider').getByText('管理员应急密码登录', { exact: true }).waitFor()

  // 3. Mobile viewport (390x844): zero horizontal overflow
  session.passwordLoginEnabled = false
  await page.setViewportSize({ width: 390, height: 844 })
  await visit('login')
  await check('zhCN', false)
})

test('built custom workspaces, settings sidebar, redirects, and centralized language switch work cleanly', async t => {
  const { page, visit, session } = await dashboard(t, true)
  session.superAdmin = session.finance = true

  const mainRoutes: Array<[string, string, string]> = [
    ['order-center', 'Order Center', '统一订单中心'],
    ['custom-orders', 'Custom Orders Workbench', '定制工作台'],
    ['reviews', 'Store Reviews', '店铺评价'],
    ['product-reviews', 'Product Comments', '商品评价'],
  ]
  const settingsRoutes: Array<[string, string, string]> = [
    ['settings/store-settings', 'Store Settings', '店铺设置'],
    ['settings/staff-access', 'Staff Access', '员工权限管理'],
    ['settings/email-log', 'Email Log & Templates', '邮件日志与模板'],
  ]

  // Legacy URLs silently redirect to /app/settings/* while preserving query and hash
  for (const [legacy, expected] of [
    ['store-settings?tab=website#hero', '/app/settings/store-settings?tab=website#hero'],
    ['staff-access?filter=pending#top', '/app/settings/staff-access?filter=pending#top'],
    ['email-log?state=failed#row', '/app/settings/email-log?state=failed#row'],
  ]) {
    await visit(legacy)
    await page.waitForURL(origin + expected)
    assert.equal(await page.getByTestId('admin-language-switch').count(), 0)
  }

  // Switch between en and zhCN exclusively from /app/settings/profile and verify every workspace + sidebar
  for (const language of ['en', 'zhCN'] as const) {
    const zh = language === 'zhCN'
    await visit('settings/profile')
    const widget = page.getByTestId('profile-language-widget')
    await widget.waitFor()
    const timeOrigin = await page.evaluate(() => performance.timeOrigin)
    await widget.getByTestId('admin-lang-' + language).click()
    await checkLanguage(page, language, true)
    assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin)
    await page.getByText(zh ? '简体中文' : 'English', { exact: true }).waitFor()

    for (const [path, enTitle, zhTitle] of mainRoutes) {
      await visit(path)
      await page.getByRole('heading', { name: zh ? zhTitle : enTitle, exact: true }).first().waitFor()
      const menu = await page.locator('nav a').allInnerTexts()
      for (const label of zh
        ? ['统一订单中心', '定制订单', '店铺评价', '商品评价', '订单', '产品', '客户']
        : ['Order Center', 'Custom Orders', 'Store Reviews', 'Product Comments', 'Orders', 'Products', 'Customers']
      ) assert.ok(menu.includes(label), path + ' missing ' + label)
      for (const movedLabel of zh
        ? ['员工权限', '店铺设置', '邮件日志']
        : ['Staff Access', 'Store Settings', 'Email Log']
      ) assert.ok(!menu.includes(movedLabel), path + ' should not show ' + movedLabel + ' in main nav')
      await page.getByRole('link', { name: zh ? '设置' : 'Settings', exact: true }).waitFor()
      assert.equal(await page.getByTestId('staff-session-bar').count(), 0, path + ' must not render StaffSessionBar')
      assert.doesNotMatch(await page.locator('body').innerText(), new RegExp(session.iamSubject), path + ' must not expose raw subject')
      await checkLanguage(page, language, false)
      if (path === 'custom-orders') {
        await page.getByRole('tab', { name: zh ? '财务退款 & Outbox 监控' : 'Finance Refunds & Outbox' }).click()
        await page.getByText(zh ? '独立 Outbox 领域事件投递监控' : 'Independent Outbox Domain Event Delivery Monitor').waitFor()
      }
    }

    for (const [path, enTitle, zhTitle] of settingsRoutes) {
      await visit(path)
      await page.getByRole('heading', { name: zh ? zhTitle : enTitle, exact: true }).first().waitFor()
      const settingsLinks = await page.locator('aside a').evaluateAll(links =>
        links.map(link => ({
          pathname: (link as HTMLAnchorElement).pathname,
          text: (link as HTMLAnchorElement).innerText.trim(),
        }))
      )
      for (const [expectedPath, expectedLabel] of zh
        ? [
            ['/app/settings/store-settings', '店铺设置'],
            ['/app/settings/staff-access', '员工权限'],
            ['/app/settings/email-log', '邮件日志'],
          ]
        : [
            ['/app/settings/store-settings', 'Store Settings'],
            ['/app/settings/staff-access', 'Staff Access'],
            ['/app/settings/email-log', 'Email Log'],
          ]
      ) {
        assert.ok(
          settingsLinks.some(item => item.pathname === expectedPath && item.text === expectedLabel),
          `${path} missing settings sidebar link ${expectedLabel} (${expectedPath})`
        )
      }
      assert.equal(await page.getByTestId('staff-session-bar').count(), 0, path + ' must not render StaffSessionBar')
      assert.doesNotMatch(await page.locator('body').innerText(), new RegExp(session.iamSubject), path + ' must not expose raw subject')
      await checkLanguage(page, language, false)
      if (path === 'settings/store-settings') {
        await page.getByRole('tab', { name: zh ? '网站内容' : 'Website Content' }).click()
        await page.getByRole('heading', { name: zh ? '首页设置' : 'Homepage Settings' }).waitFor()
      }
      if (path === 'settings/email-log') {
        await page.getByRole('tab', { name: zh ? '邮件模板' : 'Email Templates' }).click()
        await page.getByRole('heading', { name: zh ? '发票与付款链接' : 'Invoice / payment link' }).waitFor()
        assert.equal(await page.locator('fieldset input').inputValue(), 'Invoice #{{ORDER_ID}}')
      }
    }
  }
})

test('native lists retain translations and super-admin Profile widget and Edit dialog share language in both directions', async t => {
  const { page, visit, session, apiCalls } = await dashboard(t, true)
  session.superAdmin = true
  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-zhCN').click()
  await checkLanguage(page, 'zhCN', true)
  for (const current of ['zhCN', 'en'] as const) {
    const zh = current === 'zhCN'
    for (const [path, en, chinese] of [
      ['orders', 'Your orders will show up here.', '您的订单将显示在这里。'],
      ['products', 'Create your first product to start selling.', '创建您的第一个产品以开始销售。'],
      ['customers', 'Your customers will show up here.', '您的客户将显示在这里。'],
    ]) {
      await visit(path)
      await page.getByText(zh ? chinese : en, { exact: true }).waitFor()
      assert.doesNotMatch(await page.locator('body').innerText(), /d4u\./)
      assert.match(await page.title(), /365d4u Store$/)
    }
    await visit('settings/profile')
    await page.getByText(zh ? '管理您的个人资料详细信息。' : 'Manage your profile details.').waitFor()
    await page.getByText(zh ? '简体中文' : 'English', { exact: true }).waitFor()
    await checkLanguage(page, current, true)
    await visit('settings/profile/edit')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('combobox').click()
    await page.getByRole('option', { name: zh ? 'English' : '简体中文', exact: true }).click()
    await dialog.getByRole('button', { name: zh ? '保存' : 'Save', exact: true }).click()
    await page.waitForURL(origin + '/app/settings/profile')
    await dialog.waitFor({ state: 'detached' })
    assert.ok(apiCalls.some(c => c.method === 'POST' && c.path === '/admin/users/me' && c.status === 200))
    const nextLang = zh ? 'en' : 'zhCN'
    await page.getByTestId('profile-language-widget').getByTestId('admin-lang-' + nextLang).and(page.locator('[aria-pressed=true]')).waitFor()
    await page.getByText(zh ? 'English' : '简体中文', { exact: true }).waitFor()
    await page.reload()
    await checkLanguage(page, nextLang, true)
    await visit('order-center')
    await checkLanguage(page, nextLang, false)
  }
})

test('non-super-admin staff switches language via profile widget without POST write access and stays consistent after native 403', async t => {
  const { page, visit, session, apiCalls, errors } = await dashboard(t, false)
  session.superAdmin = false
  session.pages = ['store-settings']

  await visit('settings/profile')
  const widget = page.getByTestId('profile-language-widget')
  await widget.waitFor()

  // Widget switches both en -> zhCN and zhCN -> en -> zhCN without reloading or POST /admin/users/me
  const timeOrigin = await page.evaluate(() => performance.timeOrigin)
  for (const target of ['zhCN', 'en', 'zhCN'] as const) {
    const zh = target === 'zhCN'
    await widget.getByTestId('admin-lang-' + target).click()
    await checkLanguage(page, target, true)
    await page.getByText(zh ? '简体中文' : 'English', { exact: true }).waitFor()
  }
  assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin)
  assert.equal(apiCalls.some(c => c.method === 'POST' && c.path === '/admin/users/me'), false)

  // Persists across reload and across authorized business routes
  await page.reload()
  await checkLanguage(page, 'zhCN', true)
  await visit('settings/store-settings')
  await page.getByRole('heading', { name: '店铺设置', exact: true }).first().waitFor()
  await checkLanguage(page, 'zhCN', false)

  // Attempting native Edit Profile POST is rejected with 403 by allowsStaffRequest, leaving widget and storage consistent
  await visit('settings/profile/edit')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox').click()
  await page.getByRole('option', { name: 'English', exact: true }).click()
  const postDone = page.waitForResponse(
    res => new URL(res.url()).pathname === '/admin/users/me' && res.request().method() === 'POST'
  )
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  const postRes = await postDone
  assert.equal(postRes.status(), 403)
  assert.ok(apiCalls.some(c => c.method === 'POST' && c.path === '/admin/users/me' && c.status === 403))
  assert.equal(new URL(page.url()).pathname, '/app/settings/profile/edit')
  assert.equal(await page.evaluate(() => localStorage.getItem('lng')), 'zhCN')
  assert.equal((await page.context().cookies(origin)).find(c => c.name === 'lng')?.value, 'zhCN')
  await visit('settings/profile')
  await page.getByText('简体中文', { exact: true }).waitFor()
  await checkLanguage(page, 'zhCN', true)
  // Native Medusa mutation surfaces the 403 FetchError; assert only expected Forbidden errors occurred.
  for (const err of errors) {
    assert.match(err.message, /Forbidden/i)
  }
  errors.length = 0
})

test('legacy Chinese preferences are migrated before native language detection', async t => {
  const { page, visit } = await dashboard(t, true)
  await page.context().addCookies([{ name: 'lng', value: 'zh-CN', url: origin }])
  await visit('login')
  await page.getByRole('button', { name: '使用飞书登录' }).waitFor()
  assert.equal(await page.title(), '欢迎使用 365d4u Store')
  await checkLanguage(page, 'zhCN', true)
})

function srgbContrast(fgRgb: string, bgRgb: string): number {
  const parse = (rgb: string) => {
    const m = rgb.match(/\d+(?:\.\d+)?/g)
    assert.ok(m && m.length >= 3, `Invalid RGB color: ${rgb}`)
    return m.slice(0, 3).map(v => {
      const c = Number(v) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
  }
  const lum = ([r, g, b]: number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
  const l1 = lum(parse(fgRgb))
  const l2 = lum(parse(bgRgb))
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

test('built login recovers from hung config via timeout, keeps dark-mode form contrast, avoids long-password overlap, and hides orphaned dividers', async t => {
  const { page, visit, session } = await dashboard(t, true)
  session.signedIn = false
  session.emailPassProvider = true
  session.iamEnabled = true
  session.passwordLoginEnabled = true

  // 1. P2-1 & P2-2: Dark mode (html.dark) form contrast, long password right-padding, eye vertical centering & toggle (desktop + mobile)
  await visit('login?iam_error=access_denied')
  await page.locator('form input[name="password"]').waitFor()
  await page.evaluate(() => {
    document.documentElement.classList.add('dark')
    document.documentElement.style.colorScheme = 'dark'
  })

  // IAM alert keeps its own dark surface and readable text (not overwritten to dark text)
  const alertColors = await page.getByTestId('staff-iam-error-alert').evaluate(el => {
    const cs = getComputedStyle(el)
    return { color: cs.color, bg: cs.backgroundColor }
  })
  assert.ok(srgbContrast(alertColors.color, alertColors.bg) >= 4.5, `Alert contrast too low: ${JSON.stringify(alertColors)}`)

  const emailInput = page.locator('form input[name="email"]')
  const passwordInput = page.locator('form input[name="password"]')
  const eyeBtn = page.locator('form input[name="password"] + div > button')

  const darkInputStyles = await page.evaluate(() => {
    const email = document.querySelector('form input[name="email"]') as HTMLInputElement
    const pw = document.querySelector('form input[name="password"]') as HTMLInputElement
    const eye = document.querySelector('form input[name="password"] + div > button') as HTMLButtonElement
    return {
      emailCaret: getComputedStyle(email).caretColor,
      pwCaret: getComputedStyle(pw).caretColor,
      emailPlaceholder: getComputedStyle(email, '::placeholder').color,
      pwPlaceholder: getComputedStyle(pw, '::placeholder').color,
      eyeDefault: getComputedStyle(eye).color,
    }
  })
  const white = 'rgb(255, 255, 255)'
  assert.equal(darkInputStyles.emailCaret, 'rgb(17, 17, 17)')
  assert.equal(darkInputStyles.pwCaret, 'rgb(17, 17, 17)')
  assert.ok(srgbContrast(darkInputStyles.emailPlaceholder, white) >= 4.5, `Email placeholder contrast too low: ${darkInputStyles.emailPlaceholder}`)
  assert.ok(srgbContrast(darkInputStyles.pwPlaceholder, white) >= 4.5, `Password placeholder contrast too low: ${darkInputStyles.pwPlaceholder}`)
  assert.ok(srgbContrast(darkInputStyles.eyeDefault, white) >= 7, `Eye default contrast too low: ${darkInputStyles.eyeDefault}`)

  // Eye hover & keyboard focus-visible in dark mode
  await eyeBtn.hover()
  const eyeHoverColor = await eyeBtn.evaluate(el => getComputedStyle(el).color)
  assert.ok(srgbContrast(eyeHoverColor, white) >= 7, `Eye hover contrast too low: ${eyeHoverColor}`)
  await passwordInput.focus()
  await page.keyboard.press('Tab')
  const eyeFocusColor = await eyeBtn.evaluate(el => getComputedStyle(el).color)
  assert.ok(srgbContrast(eyeFocusColor, white) >= 7, `Eye focus-visible contrast too low: ${eyeFocusColor}`)

  // Invalid email field Hint contrast in dark mode
  await emailInput.fill('not-an-email')
  await page.locator('form button[type="submit"]').click()
  const hint = page.locator('form span.text-ui-fg-error')
  await hint.waitFor()
  const hintColor = await hint.evaluate(el => getComputedStyle(el).color)
  assert.ok(srgbContrast(hintColor, white) >= 4.5, `Validation hint contrast too low in dark mode: ${hintColor}`)

  // Long password right padding + eye toggle + vertical centering across desktop & narrow mobile
  const longPassword = 'P@ssw0rd_Long_Verification_1234567890_ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  await passwordInput.fill(longPassword)
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport)
    const sequence = ['password', 'text', 'password'] as const
    for (let i = 0; i < sequence.length; i++) {
      const expectedType = sequence[i]
      assert.equal(await passwordInput.getAttribute('type'), expectedType)
      const geometry = await page.evaluate(() => {
        const pw = document.querySelector('form input[name="password"]') as HTMLInputElement
        const wrap = pw.nextElementSibling as HTMLElement
        const btn = wrap.querySelector('button') as HTMLButtonElement
        const pwRect = pw.getBoundingClientRect()
        const wrapRect = wrap.getBoundingClientRect()
        const btnRect = btn.getBoundingClientRect()
        const pr = parseFloat(getComputedStyle(pw).paddingRight)
        return {
          paddingRight: pr,
          textRightEdge: pwRect.right - pr,
          wrapLeft: wrapRect.left,
          pwCenterY: (pwRect.top + pwRect.bottom) / 2,
          btnCenterY: (btnRect.top + btnRect.bottom) / 2,
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
        }
      })
      assert.ok(geometry.paddingRight >= 40, `paddingRight too small (${geometry.paddingRight}) at ${viewport.width}px / ${expectedType}`)
      assert.ok(geometry.textRightEdge <= geometry.wrapLeft + 0.5, `Password text overlaps eye container: ${JSON.stringify(geometry)}`)
      assert.ok(Math.abs(geometry.pwCenterY - geometry.btnCenterY) <= 1.5, `Eye button not vertically centered: ${JSON.stringify(geometry)}`)
      assert.equal(geometry.overflowX, false)
      if (i < sequence.length - 1) {
        await eyeBtn.click()
      }
    }
  }

  // 2. P2-3: Legacy Feishu with password disabled leaves no orphaned emergency divider; missing form also hides divider
  await page.setViewportSize({ width: 1440, height: 900 })
  session.iamEnabled = false
  session.legacyFeishuEnabled = true
  session.passwordLoginEnabled = false
  session.emailPassProvider = false
  await visit('login')
  await page.getByTestId('legacy-feishu-login-card').waitFor()
  assert.equal(await page.getByTestId('d4u-emergency-password-divider').count(), 0)

  session.iamEnabled = true
  session.legacyFeishuEnabled = false
  session.passwordLoginEnabled = true
  session.emailPassProvider = false
  await visit('login')
  await page.getByTestId('staff-iam-login-card').waitFor()
  assert.equal(
    await page.getByTestId('d4u-emergency-password-divider').evaluate(el => getComputedStyle(el).display),
    'none'
  )

  // 3. P1-1: Hung /auth/staff/iam/config times out automatically, restores ready password form + Retry, and Retry recovers
  session.emailPassProvider = true
  session.iamEnabled = true
  session.passwordLoginEnabled = false
  session.iamConfigDelayHang = true
  session.iamConfigRequests = 0
  await visit('login')
  await page.getByRole('status').waitFor()
  // During brief initial loading, native form exists in DOM and is temporarily hidden
  assert.equal(await page.locator('form').evaluate(el => getComputedStyle(el).display), 'none')
  // After 8s application timeout, Retry button & native password form + Reset link become visible automatically
  const retryBtn = page.getByRole('button', { name: 'Retry' })
  await retryBtn.waitFor({ timeout: 12000 })
  assert.equal(await page.locator('form').evaluate(el => getComputedStyle(el).display), 'flex')
  assert.equal(await page.getByRole('link', { name: 'Reset' }).isVisible(), true)

  // Clicking Retry with healthy IAM config recovers Feishu SSO and hides password form again
  session.iamConfigDelayHang = false
  await retryBtn.click()
  await page.getByRole('button', { name: 'Sign in with Feishu' }).waitFor()
  assert.ok(session.iamConfigRequests >= 2)
  assert.equal(await page.locator('form').evaluate(el => getComputedStyle(el).display), 'none')
})

test('profile IAM workspace card loads apps on demand without raw subject, hides for local sessions, and native sidebar logout calls DELETE /auth/session', async t => {
  const { page, visit, session, requests, apiCalls } = await dashboard(t, false)
  session.superAdmin = true

  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-zhCN').click()
  const iamCard = page.getByTestId('profile-iam-apps-widget')
  await iamCard.waitFor()
  const zhText = await iamCard.innerText()
  assert.match(zhText, /365D 统一身份与工作台/)
  assert.match(zhText, /365D IAM/)
  assert.match(zhText, /Test Staff/)
  assert.match(zhText, /staff@admin\.invalid/)
  assert.doesNotMatch(await page.locator('body').innerText(), new RegExp(session.iamSubject))
  assert.equal(
    requests.some(u => u.pathname === '/admin/staff-access/me' && u.searchParams.get('include_applications') === 'true'),
    false
  )

  // On-demand app switcher filters non-HTTPS URLs and supports 503 retry
  await iamCard.getByRole('button', { name: '切换 365D 应用' }).click()
  const appList = page.getByTestId('staff-iam-applications-list')
  await appList.waitFor()
  assert.match(await appList.innerText(), /电商后台/)
  assert.match(await appList.innerText(), /客户 CRM/)
  assert.doesNotMatch(await appList.innerText(), /Unsafe/)
  assert.ok(
    requests.some(u => u.pathname === '/admin/staff-access/me' && u.searchParams.get('include_applications') === 'true')
  )
  session.appsStatus = 503
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await page.getByRole('button', { name: '重试加载' }).waitFor()
  session.appsStatus = 200
  await page.getByRole('button', { name: '重试加载' }).click()
  await appList.waitFor()
  await page.keyboard.press('Escape')

  // Switch to English and verify clean translation
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-en').click()
  await iamCard.getByRole('heading', { name: '365D Unified Workspace', exact: true }).waitFor()
  await checkLanguage(page, 'en', true)

  // Non-IAM local sessions quietly hide the 365D IAM card
  session.authProvider = 'emailpass'
  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').waitFor()
  assert.equal(await page.getByTestId('profile-iam-apps-widget').count(), 0)

  // Native Medusa bottom-left user menu Logout triggers DELETE /auth/session and lands on /app/login
  session.authProvider = 'staff-iam'
  await visit('order-center')
  await page.getByRole('heading', { name: 'Order Center', exact: true }).first().waitFor()
  assert.equal(await page.getByTestId('staff-session-bar').count(), 0)
  await page.getByRole('button', { name: /staff@admin\.invalid/ }).click()
  await page.getByRole('menuitem', { name: 'Log out', exact: true }).click()
  await page.waitForURL(origin + '/app/login')
  assert.ok(apiCalls.some(c => c.method === 'DELETE' && c.path === '/auth/session' && c.status === 200))
})

test('profile IAM workspace card wraps long values on 390x844 mobile and aligns value column with native Profile card at 640px and 1280px', async t => {
  const { page, visit, session } = await dashboard(t, true)
  session.superAdmin = true
  session.iamDisplayName = 'SuperLongSpacelessEmployeeDisplayNameWithoutAnyBreak0123456789'
  session.iamEmail = 'employee.alias.team@department.example.invalid'

  await page.setViewportSize({ width: 390, height: 844 })
  await visit('settings/profile')
  const iamCard = page.getByTestId('profile-iam-apps-widget')
  await iamCard.waitFor()
  await iamCard.getByTestId('profile-iam-email').waitFor()

  const mobile = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="profile-iam-apps-widget"]') as HTMLElement
    const nameEl = card.querySelector('[data-testid="profile-iam-display-name"]') as HTMLElement
    const emailEl = card.querySelector('[data-testid="profile-iam-email"]') as HTMLElement
    // Inline the callback so tsx does not inject a Node-only __name helper into page.evaluate.
    const [nameTextRight,emailTextRight] = [nameEl,emailEl].map(el => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return Math.max(...Array.from(range.getClientRects(), r => r.right), el.getBoundingClientRect().right)
    })
    const cardRect = card.getBoundingClientRect()
    return {
      viewportWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      cardRight: cardRect.right,
      nameElRight: nameEl.getBoundingClientRect().right,
      nameTextRight,
      emailElRight: emailEl.getBoundingClientRect().right,
      emailTextRight,
    }
  })

  assert.ok(mobile.scrollWidth <= mobile.viewportWidth, `Horizontal overflow on 390px viewport: ${JSON.stringify(mobile)}`)
  assert.ok(mobile.cardRight <= mobile.viewportWidth + 0.5, `Card overflows viewport: ${JSON.stringify(mobile)}`)
  assert.ok(mobile.nameElRight <= mobile.cardRight + 0.5, `Display name box overflows card: ${JSON.stringify(mobile)}`)
  assert.ok(mobile.nameTextRight <= mobile.cardRight + 0.5, `Display name glyphs overflow card: ${JSON.stringify(mobile)}`)
  assert.ok(mobile.emailElRight <= mobile.cardRight + 0.5, `Email box overflows card: ${JSON.stringify(mobile)}`)
  assert.ok(mobile.emailTextRight <= mobile.cardRight + 0.5, `Email glyphs overflow card: ${JSON.stringify(mobile)}`)

  for (const viewport of [
    { width: 640, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport)
    await page.waitForTimeout(50)
    const desktop = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="profile-iam-apps-widget"]') as HTMLElement
      const nameEl = card.querySelector('[data-testid="profile-iam-display-name"]') as HTMLElement
      const emailEl = card.querySelector('[data-testid="profile-iam-email"]') as HTMLElement
      // Find the native Profile card's Email value cell ("staff@admin.invalid") outside our widget
      const nativeEmailEl = Array.from(document.querySelectorAll('main p, main span')).find(
        el => !card.contains(el) && el.textContent?.trim() === 'staff@admin.invalid'
      ) as HTMLElement | undefined
      const cardRect = card.getBoundingClientRect()
      return {
        viewportWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        cardRight: cardRect.right,
        nativeEmailLeft: nativeEmailEl ? nativeEmailEl.getBoundingClientRect().left : null,
        nameLeft: nameEl.getBoundingClientRect().left,
        emailLeft: emailEl.getBoundingClientRect().left,
        nameRight: nameEl.getBoundingClientRect().right,
        emailRight: emailEl.getBoundingClientRect().right,
      }
    })

    assert.notEqual(desktop.nativeEmailLeft, null, `Could not locate native Profile email cell at ${viewport.width}px`)
    assert.ok(
      Math.abs(desktop.nameLeft - desktop.nativeEmailLeft!) <= 1,
      `Name column x (${desktop.nameLeft}) drifts from native (${desktop.nativeEmailLeft}) at ${viewport.width}px`
    )
    assert.ok(
      Math.abs(desktop.emailLeft - desktop.nativeEmailLeft!) <= 1,
      `Email column x (${desktop.emailLeft}) drifts from native (${desktop.nativeEmailLeft}) at ${viewport.width}px`
    )
    assert.ok(desktop.nameRight <= desktop.cardRight + 0.5, `Name overflows card at ${viewport.width}px`)
    assert.ok(desktop.emailRight <= desktop.cardRight + 0.5, `Email overflows card at ${viewport.width}px`)
    assert.ok(desktop.scrollWidth <= desktop.viewportWidth, `Horizontal overflow at ${viewport.width}px`)
  }
})

test('product detail custom-product-pricing widget previews all 4 quote modes, validates bounds, saves exact cents, switches to standard, and translates cleanly', async t => {
  const { page, visit, session } = await dashboard(t, true)
  session.superAdmin = true
  session.pages = ['products', 'custom-orders']

  const productId = 'prod_bespoke_ring_01'
  let specRecord: Record<string, unknown> | null = null
  let currentSource: 'spec' | 'legacy_heuristic' | 'default_standard' = 'legacy_heuristic'
  const putPayloads: Array<Record<string, unknown>> = []

  await page.route(`${origin}/admin/**`, async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    const method = route.request().method()

    if (path === `/admin/products/${productId}` && method === 'GET') {
      return route.fulfill({
        status: 200,
        json: {
          product: {
            id: productId,
            title: 'Bespoke Oval Emerald Ring',
            handle: 'bespoke-oval-emerald-ring',
            subtitle: 'Handcrafted 18K Yellow Gold',
            description: 'Custom fine jewelry piece',
            status: 'published',
            is_giftcard: false,
            discountable: false,
            options: [],
            variants: [],
            images: [],
            tags: [],
            categories: [],
            sales_channels: [],
            metadata: {},
            created_at: '2026-12-01T00:00:00Z',
            updated_at: '2026-12-15T00:00:00Z',
          },
        },
      })
    }
    if (path === `/admin/products/${productId}/variants` && method === 'GET') {
      return route.fulfill({ status: 200, json: { variants: [], count: 0, offset: 0, limit: 20 } })
    }
    if (path === '/admin/store-management/product-attributes' && method === 'GET') {
      return route.fulfill({ status: 200, json: { attributes: {} } })
    }
    if (path === `/admin/custom-orders/product-specs/${productId}`) {
      if (method === 'GET') {
        const resolved = normalizeCustomProductPricingInput(
          specRecord ?? { pricing_mode: currentSource === 'legacy_heuristic' ? 'custom_quote' : 'standard' }
        )
        return route.fulfill({
          status: 200,
          json: {
            product_id: productId,
            spec: specRecord,
            resolved_pricing: resolved,
            display: resolved.pricing_mode === 'custom_quote' ? formatCustomProductPricingDisplay(resolved) : null,
            source: currentSource,
          },
        })
      }
      if (method === 'PUT') {
        const body = route.request().postDataJSON() as Record<string, unknown>
        putPayloads.push(body)
        const normalized = normalizeCustomProductPricingInput(body)
        specRecord = {
          ...normalized,
          product_id: productId,
          updated_by: 'usr',
          updated_at: '2026-12-15T08:30:00.000Z',
        }
        currentSource = 'spec'
        return route.fulfill({
          status: 200,
          json: {
            product_id: productId,
            spec: specRecord,
            display: normalized.pricing_mode === 'custom_quote' ? formatCustomProductPricingDisplay(normalized) : null,
          },
        })
      }
    }
    if (
      path === '/admin/shipping-profiles' ||
      path === '/admin/collections' ||
      path === '/admin/product-categories'
    ) {
      return route.fulfill({ status: 200, json: { [path.slice(7).replaceAll('-', '_')]: [], count: 0, offset: 0, limit: 20 } })
    }
    return route.fallback()
  })

  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-en').click()
  await checkLanguage(page, 'en', true)

  await visit(`products/${productId}`)
  const widget = page.getByTestId('custom-product-pricing-widget')
  await widget.waitFor()
  await widget.getByTestId('custom-pricing-source-badge').getByText('Legacy High-Custom Fallback').waitFor()
  await widget.getByTestId('custom-pricing-legacy-notice').waitFor()

  const depositInput = widget.getByTestId('custom-pricing-deposit-input')
  const minInput = widget.getByTestId('custom-pricing-min-input')
  const maxInput = widget.getByTestId('custom-pricing-max-input')
  const noteInput = widget.getByTestId('custom-pricing-note-input')
  const cardPreview = widget.getByTestId('custom-pricing-preview-card')
  const pdpPreview = widget.getByTestId('custom-pricing-preview-pdp')
  const saveBtn = widget.getByTestId('custom-pricing-save-btn')
  const resetBtn = widget.getByTestId('custom-pricing-reset-btn')

  // 1. Quote-only (all blank)
  assert.match(await cardPreview.innerText(), /Custom Quote/)
  assert.match(await cardPreview.innerText(), /Made to order · Request a quote/)

  // 2. Deposit-only
  await depositInput.fill('50')
  assert.match(await cardPreview.innerText(), /Custom Quote/)
  assert.match(await cardPreview.innerText(), /Start with \$50 deposit/)
  assert.match(await pdpPreview.innerText(), /Start with \$50 Deposit · 100% credited toward your final piece/)

  // 3. Single estimate (min only)
  await minInput.fill('1200')
  assert.match(await cardPreview.innerText(), /Est\. \$1,200/)
  assert.match(await cardPreview.innerText(), /\$50 deposit to start/)

  // 4. Range + deposit + note
  await depositInput.fill('100')
  await minInput.fill('950.50')
  await maxInput.fill('1500')
  await noteInput.fill('Final quote depends on stone size & gold karat')
  assert.match(await cardPreview.innerText(), /Est\. \$950\.50 – \$1,500/)
  assert.match(await cardPreview.innerText(), /\$100 deposit to start/)
  assert.match(await pdpPreview.innerText(), /Start with \$100 Deposit · 100% credited toward your final piece/)
  assert.match(await pdpPreview.innerText(), /Final quote depends on stone size & gold karat/)

  // 5. Invalid deposit > min blocks PUT submission
  await depositInput.fill('1000')
  await widget.getByTestId('custom-pricing-deposit-error').waitFor()
  await saveBtn.click()
  assert.equal(putPayloads.length, 0, 'PUT must be blocked when deposit > min')

  // Invalid min > max also blocks PUT
  await depositInput.fill('100')
  await minInput.fill('1600')
  await maxInput.fill('1500')
  await widget.getByTestId('custom-pricing-range-error').waitFor()
  await saveBtn.click()
  assert.equal(putPayloads.length, 0, 'PUT must be blocked when min > max')

  // Restore valid range + fractional cents & save
  await minInput.fill('950.50')
  await maxInput.fill('1500')
  await saveBtn.click()
  await widget.getByTestId('custom-pricing-source-badge').getByText('Explicit Spec').waitFor()
  await widget.getByTestId('custom-pricing-updated-at').waitFor()
  assert.equal(putPayloads.length, 1)
  assert.deepEqual(putPayloads[0], {
    pricing_mode: 'custom_quote',
    currency_code: 'usd',
    deposit_cents: 10000,
    estimated_total_min_cents: 95050,
    estimated_total_max_cents: 150000,
    estimated_price_note: 'Final quote depends on stone size & gold karat',
    self_serve_deposit_enabled: false,
  })

  // Reset restores saved values
  await depositInput.fill('250')
  await resetBtn.click()
  assert.equal(await depositInput.inputValue(), '100')

  // Check zero backdrop-blur & clean EN i18n
  const hasBackdropBlur = await page.evaluate(() =>
    Array.from(document.querySelectorAll('*')).some(el => {
      const s = getComputedStyle(el)
      return (s.backdropFilter && s.backdropFilter !== 'none') ||
        ((s as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter &&
          (s as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter !== 'none')
    })
  )
  assert.equal(hasBackdropBlur, false, 'backdrop-blur is forbidden')
  await checkLanguage(page, 'en', false)

  // Switch to zhCN and verify bilingual labels + switching back to standard
  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-zhCN').click()
  await visit(`products/${productId}`)
  await widget.waitFor()
  await widget.getByRole('heading', { name: '定制报价与启动定金', exact: true }).waitFor()
  await widget.getByTestId('custom-pricing-source-badge').getByText('已显式配置').waitFor()
  await checkLanguage(page, 'zhCN', false)

  await widget.getByTestId('custom-pricing-mode-standard').click()
  await widget.getByTestId('custom-pricing-standard-notice').waitFor()
  await saveBtn.click()
  await page.waitForFunction(
    () => document.querySelector('[data-testid="custom-pricing-save-btn"]')?.hasAttribute('disabled') === true
  )
  assert.equal(putPayloads.length, 2)
  assert.deepEqual(putPayloads[1], {
    pricing_mode: 'standard',
    currency_code: 'usd',
    deposit_cents: null,
    estimated_total_min_cents: null,
    estimated_total_max_cents: null,
    estimated_price_note: null,
    self_serve_deposit_enabled: false,
  })
})

test('product detail custom-product-pricing widget degrades gracefully on 403 read, 503 retry, and 403 write read-only boundary', async t => {
  const { page, visit, session } = await dashboard(t, false)
  session.superAdmin = false
  session.pages = ['products']

  const productId = 'prod_perm_check'
  let specGetStatus = 403
  let specPutStatus = 403
  let specGetCount = 0

  await page.route(`${origin}/admin/**`, async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    const method = route.request().method()

    if (path === `/admin/products/${productId}` && method === 'GET') {
      return route.fulfill({
        status: 200,
        json: {
          product: {
            id: productId,
            title: 'Permission Boundary Ring',
            handle: 'permission-boundary-ring',
            status: 'published',
            options: [],
            variants: [],
            images: [],
            tags: [],
            categories: [],
            sales_channels: [],
            metadata: {},
          },
        },
      })
    }
    if (path === `/admin/products/${productId}/variants` && method === 'GET') {
      return route.fulfill({ status: 200, json: { variants: [], count: 0, offset: 0, limit: 20 } })
    }
    if (path === '/admin/store-management/product-attributes' && method === 'GET') {
      return route.fulfill({ status: 200, json: { attributes: {} } })
    }
    if (path === `/admin/custom-orders/product-specs/${productId}`) {
      if (method === 'GET') {
        specGetCount += 1
        if (specGetStatus === 403) {
          return route.fulfill({ status: 403, json: { code: 'FORBIDDEN', message: 'Forbidden' } })
        }
        if (specGetStatus === 503) {
          return route.fulfill({ status: 503, json: { code: 'IAM_UNAVAILABLE', message: 'IAM Unavailable' } })
        }
        const resolved = normalizeCustomProductPricingInput({
          pricing_mode: 'custom_quote',
          deposit_cents: 10000,
          estimated_total_min_cents: 120000,
          estimated_total_max_cents: 120000,
        })
        return route.fulfill({
          status: 200,
          json: {
            product_id: productId,
            spec: { ...resolved, product_id: productId, updated_by: 'admin', updated_at: '2026-12-15T00:00:00Z' },
            resolved_pricing: resolved,
            display: formatCustomProductPricingDisplay(resolved),
            source: 'spec',
          },
        })
      }
      if (method === 'PUT' && specPutStatus === 403) {
        return route.fulfill({ status: 403, json: { code: 'FORBIDDEN', message: 'Read-only staff cannot edit specs' } })
      }
    }
    if (
      path === '/admin/shipping-profiles' ||
      path === '/admin/collections' ||
      path === '/admin/product-categories'
    ) {
      return route.fulfill({ status: 200, json: { [path.slice(7).replaceAll('-', '_')]: [], count: 0, offset: 0, limit: 20 } })
    }
    return route.fallback()
  })

  // 1. 403 on GET: renders graceful restricted notice with zero extra requests; native product heading still works
  await visit(`products/${productId}`)
  await page.getByTestId('custom-pricing-forbidden').waitFor()
  await page.getByRole('heading', { name: 'Permission Boundary Ring', exact: true }).first().waitFor()
  await page.waitForTimeout(150)
  assert.equal(specGetCount, 1, '403 read must not trigger retry loops or extra requests')

  // 2. 503 on GET: renders 503 notice with Retry button and recovers when 200
  specGetStatus = 503
  await visit(`products/${productId}`)
  await page.getByTestId('custom-pricing-unavailable-503').waitFor()
  specGetStatus = 200
  await page.getByTestId('custom-pricing-unavailable-503').getByRole('button').click()
  await page.getByTestId('custom-pricing-deposit-input').waitFor()
  assert.equal(await page.getByTestId('custom-pricing-deposit-input').inputValue(), '100')

  // 3. 403 on PUT: switches widget into read-only mode with clear 403 error alert
  await page.getByTestId('custom-pricing-deposit-input').fill('150')
  await page.getByTestId('custom-pricing-save-btn').click()
  await page.getByTestId('custom-pricing-readonly-badge').waitFor()
  await page.getByTestId('custom-pricing-error-alert').waitFor()
  assert.equal(await page.getByTestId('custom-pricing-save-btn').isDisabled(), true)
})

test('custom-orders Tab 1 Draft auto-fills deposit and single estimate from reference product, shows range hint, and preserves manual edits', async t => {
  const { page, visit, session } = await dashboard(t, true)
  session.superAdmin = true
  session.pages = ['products', 'custom-orders']

  const catalog = [
    { id: 'prod_range_01', title: 'Emerald Halo Custom Ring', handle: 'emerald-halo' },
    { id: 'prod_single_02', title: 'Solitaire Bespoke Pendant', handle: 'solitaire-pendant' },
    { id: 'prod_std_03', title: 'Classic Ready Chain', handle: 'classic-chain' },
  ]
  const specsById: Record<string, Record<string, unknown>> = {
    prod_range_01: {
      product_id: 'prod_range_01',
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: 10000,
      estimated_total_min_cents: 95000,
      estimated_total_max_cents: 150000,
      estimated_price_note: 'Final quote depends on stone size',
      self_serve_deposit_enabled: false,
      updated_by: 'admin',
      updated_at: '2026-12-15T00:00:00Z',
    },
    prod_single_02: {
      product_id: 'prod_single_02',
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: 15000,
      estimated_total_min_cents: 120000,
      estimated_total_max_cents: 120000,
      estimated_price_note: null,
      self_serve_deposit_enabled: false,
      updated_by: 'admin',
      updated_at: '2026-12-15T00:00:00Z',
    },
    prod_std_03: {
      product_id: 'prod_std_03',
      pricing_mode: 'standard',
      currency_code: 'usd',
      deposit_cents: null,
      estimated_total_min_cents: null,
      estimated_total_max_cents: null,
      estimated_price_note: null,
      self_serve_deposit_enabled: false,
      updated_by: 'admin',
      updated_at: '2026-12-15T00:00:00Z',
    },
  }
  const createdDraftBodies: Array<Record<string, unknown>> = []
  const storedOrders: Array<Record<string, unknown>> = []
  const orderDetailsById = new Map<string, Record<string, unknown>>()

  await page.route(`${origin}/admin/**`, async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    const method = route.request().method()

    if (path === '/admin/products' && method === 'GET') {
      return route.fulfill({
        status: 200,
        json: { products: catalog, count: catalog.length, offset: 0, limit: 20 },
      })
    }
    if (path === '/admin/custom-orders/product-specs' && method === 'GET') {
      return route.fulfill({ status: 200, json: { specs: specsById } })
    }
    if (path.startsWith('/admin/custom-orders/product-specs/') && method === 'GET') {
      const pid = decodeURIComponent(path.slice('/admin/custom-orders/product-specs/'.length))
      const raw = specsById[pid]
      if (!raw) return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'Not found' } })
      const resolved = normalizeCustomProductPricingInput(raw)
      return route.fulfill({
        status: 200,
        json: {
          product_id: pid,
          spec: raw,
          resolved_pricing: resolved,
          display: resolved.pricing_mode === 'custom_quote' ? formatCustomProductPricingDisplay(resolved) : null,
          source: 'spec',
        },
      })
    }
    if (path === '/admin/custom-orders' && method === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>
      createdDraftBodies.push(body)
      const seqNo = createdDraftBodies.length
      const orderId = `co_draft_ref_0${seqNo}`
      const totalCents = Number(body.estimated_product_total_cents)
      const shippingCents = Number(body.shipping_fee_cents ?? 0)
      const grandTotal = totalCents + shippingCents
      const orderRecord: Record<string, unknown> = {
        id: orderId,
        order_no: `CO-2026-009${seqNo}`,
        bundle_group_no: null,
        medusa_order_id: null,
        customer_id: 'cus_vip_01',
        customer_email: body.customer_email,
        title: body.title,
        status: 'draft',
        current_stage: 1,
        stage_started: false,
        product_id: body.sku === 'SKU-PRESET-RING' ? 'prod_range_01' : 'prod_generic',
        variant_id: 'var_generic',
        sku: typeof body.sku === 'string' && body.sku ? body.sku : 'D4U-CUSTOM-JEWELRY',
        product_classification: 'physical_custom_jewelry',
        requires_shipping: true,
        is_billable_digital_good: false,
        currency_code: 'usd',
        product_total_cents: totalCents,
        shipping_fee_cents: shippingCents,
        paid_total_cents: 0,
        refunded_total_cents: 0,
        threshold_policy_code: 'POLICY_B',
        spec_json: body.specs ?? null,
        staff_id: 'usr',
        version: 1,
        promoted_at: null,
        cancelled_at: null,
        cancellation_summary_json: null,
        created_at: `2026-12-15T08:4${seqNo}:00Z`,
        updated_at: `2026-12-15T08:4${seqNo}:00Z`,
      }
      storedOrders.unshift(orderRecord)
      orderDetailsById.set(orderId, {
        order: orderRecord,
        progress: {
          custom_order_id: orderId,
          total_paid_cents: 0,
          grand_total_cents: grandTotal,
          remaining_balance_cents: grandTotal,
          overpaid_cents: 0,
          paid_ratio_bps: 0,
          paid_percentage: 0,
          is_fully_paid: false,
          is_promoted_from_draft: false,
          current_unlocked_stage: 0,
          current_stage_locked_by_repricing: false,
          next_stage_no: 1,
          next_stage_shortfall_cents: 30000,
          can_auto_unlock_next_stage: false,
          highest_threshold_met_stage_no: 0,
          stages: [],
        },
        cancellation_preview: {
          custom_order_id: orderId,
          total_paid_cents: 0,
          highest_started_stage_no: 0,
          highest_started_stage_code: 'not_started',
          highest_started_stage_threshold_cents: 0,
          reference_consumed_cents: 0,
          reference_refundable_cents: 0,
          approved_refund_cents: 0,
          final_retained_cents: 0,
          is_finance_override: false,
        },
        artifacts: [],
        quote_revisions: [],
        stage_overrides: [],
        payments: [],
      })
      // Mirror real Wave 1 workflow (workflows/customization/orders.ts:31-50):
      // - Generic fallback SKU has no product spec -> backend does NOT echo intended_deposit_cents.
      // - Physical SKU with configured spec -> backend returns that SKU's spec deposit (10000), ignoring request body.
      if (body.sku === 'SKU-PRESET-RING') {
        const skuPricing = normalizeCustomProductPricingInput(specsById.prod_range_01)
        return route.fulfill({
          status: 201,
          json: { ...orderRecord, custom_pricing: skuPricing, intended_deposit_cents: skuPricing.deposit_cents },
        })
      }
      return route.fulfill({ status: 201, json: orderRecord })
    }
    if (path === '/admin/custom-orders' && method === 'GET') {
      const statusFilter = url.searchParams.get('status')
      const matches = statusFilter ? storedOrders.filter(o => o.status === statusFilter) : storedOrders
      return route.fulfill({ status: 200, json: { orders: matches, count: matches.length, limit: 100, offset: 0 } })
    }
    if (path.startsWith('/admin/custom-orders/co_') && method === 'GET') {
      const oid = path.slice('/admin/custom-orders/'.length)
      const detail = orderDetailsById.get(oid)
      if (detail) return route.fulfill({ status: 200, json: detail })
    }
    if (path === '/admin/payment-cards' && method === 'GET') {
      return route.fulfill({ status: 200, json: { payment_cards: [], count: 0, limit: 10, offset: 0 } })
    }
    return route.fallback()
  })

  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-en').click()
  await visit('custom-orders')

  await page.getByRole('button', { name: 'New Custom Draft' }).click()
  const refSelect = page.getByTestId('draft-reference-product-select')
  const priceInput = page.getByTestId('draft-price-input')
  const depositInput = page.getByTestId('draft-deposit-input')

  // 1. Selecting single-estimate product auto-fills both deposit ($150.00) and estimated total ($1200.00)
  await refSelect.click()
  await page.getByRole('option', { name: /Solitaire Bespoke Pendant/ }).click()
  await page.getByTestId('draft-estimate-autofilled-hint').waitFor()
  assert.equal(await depositInput.inputValue(), '150.00')
  assert.equal(await priceInput.inputValue(), '1200.00')

  // 2. Switching to range product while untouched updates deposit ($100.00), clears single total (no guessing!), shows range hint & lower-bound button
  await refSelect.click()
  await page.getByRole('option', { name: /Emerald Halo Custom Ring/ }).click()
  const rangeHint = page.getByTestId('draft-reference-range-hint')
  await rangeHint.waitFor()
  assert.match(await rangeHint.innerText(), /Est\. \$950 – \$1,500/)
  assert.equal(await depositInput.inputValue(), '100.00')
  assert.equal(await priceInput.inputValue(), '')
  await page.getByTestId('draft-ref-price-note').waitFor()

  // One-click lower bound button fills $950.00
  await page.getByTestId('draft-use-range-min-btn').click()
  assert.equal(await priceInput.inputValue(), '950.00')

  // 3. Manual staff edits are NEVER overwritten when switching reference products
  await priceInput.fill('1380.00')
  await depositInput.fill('220.00')
  await refSelect.click()
  await page.getByRole('option', { name: /Solitaire Bespoke Pendant/ }).click()
  await page.getByTestId('draft-reference-single-hint').waitFor()
  await page.getByTestId('draft-reference-deposit-hint').waitFor()
  assert.equal(await priceInput.inputValue(), '1380.00')
  assert.equal(await depositInput.inputValue(), '220.00')

  // 4a. Submit Draft with generic SKU: Wave 1 backend does NOT echo intended_deposit_cents, yet frontend pre-fills payable charge with local $220.00
  await page.locator('#draft-email').fill('vip@example.com')
  await page.locator('#draft-title').fill('Custom Bespoke Pendant for VIP')
  await page.getByRole('button', { name: 'Create Draft & Add to Payable List' }).click()
  await page.waitForFunction(() => !document.querySelector('[data-testid="draft-reference-product-section"]'))
  assert.equal(createdDraftBodies.length, 1)
  assert.equal(createdDraftBodies[0].estimated_product_total_cents, 138000)
  assert.deepEqual(createdDraftBodies[0].specs, { reference_product_id: 'prod_single_02' })
  await page.getByText('CO-2026-0091', { exact: true }).first().waitFor()
  assert.equal(await page.locator('input[inputmode="decimal"]').first().inputValue(), '220.00')

  // 4b. Submit Draft with physical SKU and blank deposit: Wave 1 backend returns SKU spec deposit (10000), frontend pre-fills payable charge with $100.00
  await page.getByRole('button', { name: 'New Custom Draft' }).click()
  await page.locator('#draft-email').fill('vip@example.com')
  await page.locator('#draft-title').fill('Physical SKU Ring Draft')
  await page.getByTestId('draft-price-input').fill('1100.00')
  await page.locator('#draft-sku').fill('SKU-PRESET-RING')
  await page.getByRole('button', { name: 'Create Draft & Add to Payable List' }).click()
  await page.waitForFunction(() => !document.querySelector('[data-testid="draft-reference-product-section"]'))
  await page.getByText('CO-2026-0092', { exact: true }).first().waitFor()
  assert.equal(await page.locator('input[inputmode="decimal"]').first().inputValue(), '100.00')

  // 5. Verify zhCN bilingual localization on Draft dropdown summaries and range hint (zero English leakage)
  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-zhCN').click()
  await visit('custom-orders')
  await page.getByRole('button', { name: '新建定制草稿' }).click()
  await page.getByTestId('draft-reference-product-select').click()
  const zhOption = page.getByRole('option', { name: /Emerald Halo Custom Ring/ })
  const zhOptionText = await zhOption.innerText()
  assert.match(zhOptionText, /预估 \$950 – \$1,500 · 定金 \$100/)
  assert.doesNotMatch(zhOptionText, /Est\.|deposit to start/i)
  await zhOption.click()
  const zhRangeHintText = await page.getByTestId('draft-reference-range-hint').innerText()
  assert.match(zhRangeHintText, /参考预估区间：\$950 – \$1,500/)
  assert.doesNotMatch(zhRangeHintText, /Est\./)
  await checkLanguage(page, 'zhCN', false)
})

test('custom-orders Tab 1 blocks stale/404 reference drafts, guards non-USD currency mismatch, avoids 503 catalog retry loops, and clarifies bound ID in 403 fallback', async t => {
  const { page, visit, session } = await dashboard(t, false)
  session.superAdmin = false
  session.pages = ['products', 'custom-orders']

  const catalog = [
    { id: 'prod_single_a', title: 'Single USD Pendant', handle: 'single-usd' },
    { id: 'prod_range_b', title: 'Range USD Ring', handle: 'range-usd' },
    { id: 'prod_eur_c', title: 'Paris EUR Bespoke Ring', handle: 'eur-ring' },
  ]
  const specsById: Record<string, Record<string, unknown>> = {
    prod_single_a: {
      product_id: 'prod_single_a',
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: 15000,
      estimated_total_min_cents: 120000,
      estimated_total_max_cents: 120000,
      estimated_price_note: null,
      self_serve_deposit_enabled: false,
      updated_by: 'admin',
      updated_at: '2026-12-15T00:00:00Z',
    },
    prod_range_b: {
      product_id: 'prod_range_b',
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: 10000,
      estimated_total_min_cents: 95000,
      estimated_total_max_cents: 150000,
      estimated_price_note: null,
      self_serve_deposit_enabled: false,
      updated_by: 'admin',
      updated_at: '2026-12-15T00:00:00Z',
    },
    prod_eur_c: {
      product_id: 'prod_eur_c',
      pricing_mode: 'custom_quote',
      currency_code: 'eur',
      deposit_cents: 15000,
      estimated_total_min_cents: 120000,
      estimated_total_max_cents: 120000,
      estimated_price_note: 'EUR atelier estimate',
      self_serve_deposit_enabled: false,
      updated_by: 'admin',
      updated_at: '2026-12-15T00:00:00Z',
    },
  }

  let catalogStatus = 503
  let catalogGetCount = 0
  let holdRangeB = false
  let releaseRangeB: () => void = () => {}
  const createdDraftBodies: Array<Record<string, unknown>> = []

  await page.route(`${origin}/admin/**`, async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    const method = route.request().method()

    if (path === '/admin/products' && method === 'GET') {
      catalogGetCount += 1
      if (catalogStatus !== 200) {
        return route.fulfill({
          status: catalogStatus,
          json: { code: catalogStatus === 403 ? 'FORBIDDEN' : 'SERVICE_UNAVAILABLE', message: `HTTP ${catalogStatus}` },
        })
      }
      return route.fulfill({ status: 200, json: { products: catalog, count: catalog.length, offset: 0, limit: 20 } })
    }
    if (path === '/admin/custom-orders/product-specs' && method === 'GET') {
      return route.fulfill({ status: 200, json: { specs: specsById } })
    }
    if (path.startsWith('/admin/custom-orders/product-specs/') && method === 'GET') {
      const pid = decodeURIComponent(path.slice('/admin/custom-orders/product-specs/'.length))
      if (pid === 'prod_range_b' && holdRangeB) {
        await new Promise<void>(resolve => { releaseRangeB = resolve })
      }
      const raw = specsById[pid]
      if (!raw) return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'Product spec not found' } })
      const resolved = normalizeCustomProductPricingInput(raw)
      return route.fulfill({
        status: 200,
        json: {
          product_id: pid,
          spec: raw,
          resolved_pricing: resolved,
          display: resolved.pricing_mode === 'custom_quote' ? formatCustomProductPricingDisplay(resolved) : null,
          source: 'spec',
        },
      })
    }
    if (path === '/admin/custom-orders' && method === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>
      createdDraftBodies.push(body)
      return route.fulfill({
        status: 201,
        json: {
          id: 'co_clean_01',
          order_no: 'CO-2026-0101',
          bundle_group_no: null,
          medusa_order_id: null,
          customer_id: 'cus_01',
          customer_email: body.customer_email,
          title: body.title,
          status: 'draft',
          current_stage: 1,
          stage_started: false,
          product_id: 'prod_generic',
          variant_id: 'var_generic',
          sku: 'D4U-CUSTOM-JEWELRY',
          product_classification: 'physical_custom_jewelry',
          requires_shipping: true,
          is_billable_digital_good: false,
          currency_code: 'usd',
          product_total_cents: body.estimated_product_total_cents,
          shipping_fee_cents: body.shipping_fee_cents ?? 0,
          paid_total_cents: 0,
          refunded_total_cents: 0,
          threshold_policy_code: 'POLICY_B',
          spec_json: body.specs ?? null,
          staff_id: 'usr',
          version: 1,
          promoted_at: null,
          cancelled_at: null,
          cancellation_summary_json: null,
          created_at: '2026-12-15T09:00:00Z',
          updated_at: '2026-12-15T09:00:00Z',
        },
      })
    }
    if (path === '/admin/custom-orders' && method === 'GET') {
      return route.fulfill({ status: 200, json: { orders: [], count: 0, limit: 100, offset: 0 } })
    }
    if (path === '/admin/payment-cards' && method === 'GET') {
      return route.fulfill({ status: 200, json: { payment_cards: [], count: 0, limit: 10, offset: 0 } })
    }
    return route.fallback()
  })

  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-en').click()
  await visit('custom-orders')

  // 1. P1-3: 503 on initial catalog load fires strictly ONCE (zero infinite retry loop) and supports manual Retry
  await page.getByRole('button', { name: 'New Custom Draft' }).click()
  await page.getByTestId('draft-ref-catalog-error').waitFor()
  await page.waitForTimeout(450)
  assert.equal(catalogGetCount, 1, '503 catalog error must not enter an automatic retry loop')
  // Manual retry succeeds when catalog recovers
  catalogStatus = 200
  await page.getByTestId('draft-ref-catalog-retry-btn').click()
  await page.getByTestId('draft-ref-catalog-error').waitFor({ state: 'detached' })
  assert.equal(catalogGetCount, 2)

  const refSelect = page.getByTestId('draft-reference-product-select')
  const searchInput = page.getByTestId('draft-ref-search-input')
  const lookupBtn = page.getByTestId('draft-ref-lookup-id-btn')
  const priceInput = page.getByTestId('draft-price-input')
  const depositInput = page.getByTestId('draft-deposit-input')

  // 2. P1-1: Switching A -> B (pending) immediately clears A's auto-filled amounts and blocks submitting B while loading
  await page.locator('#draft-email').fill('vip@example.com')
  await page.locator('#draft-title').fill('Guard Test Draft')
  await refSelect.click()
  await page.getByRole('option', { name: /Single USD Pendant/ }).click()
  await page.getByTestId('draft-estimate-autofilled-hint').waitFor()
  assert.equal(await priceInput.inputValue(), '1200.00')
  assert.equal(await depositInput.inputValue(), '150.00')

  holdRangeB = true
  await refSelect.click()
  await page.getByRole('option', { name: /Range USD Ring/ }).click()
  // Immediately cleared before B resolves!
  assert.equal(await priceInput.inputValue(), '')
  assert.equal(await depositInput.inputValue(), '')
  assert.match(await page.getByTestId('draft-bound-ref-product').innerText(), /prod_range_b/)
  // Even if staff fills a manual total while B is still loading, submit is blocked
  await priceInput.fill('1100.00')
  await page.getByRole('button', { name: 'Create Draft & Add to Payable List' }).click()
  await page.waitForTimeout(100)
  assert.equal(createdDraftBodies.length, 0, 'Must block draft submit while reference product is loading')
  releaseRangeB()
  holdRangeB = false
  await page.getByTestId('draft-reference-range-hint').waitFor()

  // 3. P1-1 (404 case): Lookup missing ID clears auto-filled values, preserves manual price, blocks submit until cleared
  await page.getByTestId('draft-ref-clear-btn').click()
  await priceInput.fill('')
  await refSelect.click()
  await page.getByRole('option', { name: /Single USD Pendant/ }).click()
  await page.getByTestId('draft-estimate-autofilled-hint').waitFor()
  assert.equal(await priceInput.inputValue(), '1200.00')
  assert.equal(await depositInput.inputValue(), '150.00')

  await searchInput.fill('prod_missing_404')
  await lookupBtn.click()
  await page.getByTestId('draft-ref-spec-error').waitFor()
  assert.equal(await priceInput.inputValue(), '')
  assert.equal(await depositInput.inputValue(), '')
  assert.match(await page.getByTestId('draft-bound-ref-product').innerText(), /prod_missing_404/)
  await priceInput.fill('999.00')
  await page.getByRole('button', { name: 'Create Draft & Add to Payable List' }).click()
  await page.waitForTimeout(100)
  assert.equal(createdDraftBodies.length, 0, 'Must block draft submit when reference product failed with 404')

  // Clearing unconfirmed reference allows submit with manual price and NO reference_product_id
  await page.getByTestId('draft-ref-clear-btn').click()
  assert.equal(await searchInput.inputValue(), '')
  assert.equal(await priceInput.inputValue(), '999.00')
  await page.getByRole('button', { name: 'Create Draft & Add to Payable List' }).click()
  await page.waitForFunction(() => !document.querySelector('[data-testid="draft-reference-product-section"]'))
  assert.equal(createdDraftBodies.length, 1)
  assert.equal(createdDraftBodies[0].estimated_product_total_cents, 99900)
  assert.equal(createdDraftBodies[0].specs, undefined)

  // 4. P1-2: EUR non-USD reference product MUST NOT auto-fill USD draft or expose one-click apply buttons
  await page.getByRole('button', { name: 'New Custom Draft', exact: true }).click()
  await refSelect.click()
  await page.getByRole('option', { name: /Paris EUR Bespoke Ring/ }).click()
  const mismatchBanner = page.getByTestId('draft-ref-currency-mismatch')
  await mismatchBanner.waitFor()
  const mismatchText = await mismatchBanner.innerText()
  assert.match(mismatchText, /\bEUR\b/)
  assert.match(mismatchText, /\bUSD\b/)
  assert.equal(await priceInput.inputValue(), '')
  assert.equal(await depositInput.inputValue(), '')
  assert.equal(await page.getByTestId('draft-use-range-min-btn').count(), 0)
  assert.equal(await page.getByTestId('draft-apply-single-estimate-btn').count(), 0)
  assert.equal(await page.getByTestId('draft-apply-ref-deposit-btn').count(), 0)

  // 5. P2-2: Catalog 403 fallback shows clear bound reference badge and Clear synchronously resets direct-ID input
  catalogStatus = 403
  await visit('custom-orders')
  await page.getByRole('button', { name: 'New Custom Draft' }).click()
  await page.getByTestId('draft-ref-search-input').fill('prod_single_a')
  await page.getByTestId('draft-ref-lookup-id-btn').click()
  const boundBadge = page.getByTestId('draft-bound-ref-product')
  await boundBadge.getByText('Bound reference: prod_single_a').waitFor()
  assert.equal(await page.getByTestId('draft-price-input').inputValue(), '1200.00')

  // Typing another ID without clicking Load ID does not hide which ID is actually bound
  await page.getByTestId('draft-ref-search-input').fill('prod_other_unloaded')
  assert.match(await boundBadge.innerText(), /Bound reference: prod_single_a/)

  // Clicking Clear removes bound ID, resets direct-ID input, and clears auto-filled amounts
  await page.getByTestId('draft-ref-clear-btn').click()
  assert.equal(await page.getByTestId('draft-bound-ref-product').count(), 0)
  assert.equal(await page.getByTestId('draft-ref-search-input').inputValue(), '')
  assert.equal(await page.getByTestId('draft-price-input').inputValue(), '')
  assert.equal(await page.getByTestId('draft-deposit-input').inputValue(), '')

  // 6. P2-1: zhCN 503 IAM_UNAVAILABLE on both catalog and direct ID lookup shows localized Chinese (no English 'IAM service unavailable')
  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-zhCN').click()
  catalogStatus = 503
  await page.route(`${origin}/admin/products*`, route =>
    route.fulfill({ status: 503, json: { code: 'IAM_UNAVAILABLE', message: 'IAM service unavailable' } })
  )
  await page.route(`${origin}/admin/custom-orders/product-specs/prod_iam_503`, route =>
    route.fulfill({ status: 503, json: { code: 'IAM_UNAVAILABLE', message: 'IAM service unavailable' } })
  )
  await visit('custom-orders')
  await page.getByRole('button', { name: '新建定制草稿', exact: true }).click()
  const zhCatalogErr = await page.getByTestId('draft-ref-catalog-error').innerText()
  assert.match(zhCatalogErr, /503/)
  assert.doesNotMatch(zhCatalogErr, /IAM service unavailable/i)
  await page.getByTestId('draft-ref-search-input').fill('prod_iam_503')
  await page.getByTestId('draft-ref-lookup-id-btn').click()
  const zhSpecErr = await page.getByTestId('draft-ref-spec-error').innerText()
  assert.match(zhSpecErr, /503/)
  assert.doesNotMatch(zhSpecErr, /IAM service unavailable/i)
})

test('product detail custom-product-pricing widget displays EUR currency labels accurately and isolates saving state across SPA product switches', async t => {
  const { page, visit, session } = await dashboard(t, true)
  session.superAdmin = true
  session.pages = ['products', 'custom-orders']

  const productsById: Record<string, Record<string, unknown>> = {
    prod_eur_ring: {
      id: 'prod_eur_ring',
      title: 'Paris Atelier EUR Ring',
      handle: 'paris-atelier-eur-ring',
      status: 'published',
      options: [],
      variants: [],
      images: [],
      tags: [],
      categories: [],
      sales_channels: [],
      metadata: {},
    },
    prod_save_b: {
      id: 'prod_save_b',
      title: 'Kyoto Atelier USD Bracelet',
      handle: 'kyoto-atelier-usd-bracelet',
      status: 'published',
      options: [],
      variants: [],
      images: [],
      tags: [],
      categories: [],
      sales_channels: [],
      metadata: {},
    },
  }
  const specsById: Record<string, Record<string, unknown>> = {
    prod_eur_ring: {
      product_id: 'prod_eur_ring',
      pricing_mode: 'custom_quote',
      currency_code: 'eur',
      deposit_cents: 10000,
      estimated_total_min_cents: 95000,
      estimated_total_max_cents: 150000,
      estimated_price_note: 'Paris atelier quote',
      self_serve_deposit_enabled: false,
      updated_by: 'usr',
      updated_at: '2026-12-15T08:00:00Z',
    },
    prod_save_b: {
      product_id: 'prod_save_b',
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: 5000,
      estimated_total_min_cents: 80000,
      estimated_total_max_cents: 80000,
      estimated_price_note: null,
      self_serve_deposit_enabled: false,
      updated_by: 'usr',
      updated_at: '2026-12-15T08:00:00Z',
    },
  }

  let holdNextEurPut = true
  let releaseEurPut: () => void = () => {}
  const eurPutPayloads: Array<Record<string, unknown>> = []
  const bPutPayloads: Array<Record<string, unknown>> = []
  let eurGetCount = 0

  await page.route(`${origin}/admin/**`, async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    const method = route.request().method()

    if (path === '/admin/products' && method === 'GET') {
      const list = Object.values(productsById)
      return route.fulfill({ status: 200, json: { products: list, count: list.length, offset: 0, limit: 20 } })
    }
    if (path.startsWith('/admin/products/') && !path.endsWith('/variants') && method === 'GET') {
      const pid = path.slice('/admin/products/'.length)
      if (productsById[pid]) return route.fulfill({ status: 200, json: { product: productsById[pid] } })
    }
    if (path.endsWith('/variants') && method === 'GET') {
      return route.fulfill({ status: 200, json: { variants: [], count: 0, offset: 0, limit: 20 } })
    }
    if (path === '/admin/store-management/product-attributes' && method === 'GET') {
      return route.fulfill({ status: 200, json: { attributes: {} } })
    }
    if (path.startsWith('/admin/custom-orders/product-specs/')) {
      const pid = decodeURIComponent(path.slice('/admin/custom-orders/product-specs/'.length))
      if (method === 'GET' && specsById[pid]) {
        if (pid === 'prod_eur_ring') eurGetCount += 1
        const resolved = normalizeCustomProductPricingInput(specsById[pid])
        return route.fulfill({
          status: 200,
          json: {
            product_id: pid,
            spec: specsById[pid],
            resolved_pricing: resolved,
            display: formatCustomProductPricingDisplay(resolved),
            source: 'spec',
          },
        })
      }
      if (method === 'PUT' && pid === 'prod_eur_ring') {
        const body = route.request().postDataJSON() as Record<string, unknown>
        eurPutPayloads.push(body)
        if (holdNextEurPut) {
          holdNextEurPut = false
          await new Promise<void>(resolve => { releaseEurPut = resolve })
        }
        const normalized = normalizeCustomProductPricingInput(body)
        specsById[pid] = { ...normalized, product_id: pid, updated_by: 'usr', updated_at: '2026-12-15T09:10:00Z' }
        return route.fulfill({
          status: 200,
          json: { product_id: pid, spec: specsById[pid], display: formatCustomProductPricingDisplay(normalized) },
        })
      }
      if (method === 'PUT' && pid === 'prod_save_b') {
        const body = route.request().postDataJSON() as Record<string, unknown>
        bPutPayloads.push(body)
        const normalized = normalizeCustomProductPricingInput(body)
        specsById[pid] = { ...normalized, product_id: pid, updated_by: 'usr', updated_at: '2026-12-15T09:11:00Z' }
        return route.fulfill({
          status: 200,
          json: { product_id: pid, spec: specsById[pid], display: formatCustomProductPricingDisplay(normalized) },
        })
      }
    }
    if (
      path === '/admin/shipping-profiles' ||
      path === '/admin/collections' ||
      path === '/admin/product-categories'
    ) {
      return route.fulfill({ status: 200, json: { [path.slice(7).replaceAll('-', '_')]: [], count: 0, offset: 0, limit: 20 } })
    }
    return route.fallback()
  })

  await visit('settings/profile')
  await page.getByTestId('profile-language-widget').getByTestId('admin-lang-en').click()

  // 1. P1-2 & P2-2: EUR spec displays EUR badge, EUR labels, EUR guidance examples (never USD/$), EUR preview
  await visit('products/prod_eur_ring')
  const widget = page.getByTestId('custom-product-pricing-widget')
  await widget.waitFor()
  assert.match(await widget.getByTestId('custom-pricing-currency-badge').innerText(), /Currency: EUR/)
  await widget.getByTestId('custom-pricing-non-usd-notice').waitFor()
  const widgetText = await widget.innerText()
  assert.match(widgetText, /Starting Deposit \(EUR, Optional\)/)
  assert.match(widgetText, /Estimated Total \(EUR, Optional\)/)
  assert.match(widgetText, /€950 – €1,500/)
  assert.match(widgetText, /€1,200/)
  assert.doesNotMatch(widgetText, /\(USD|\$950|\$1,200/)
  assert.match(await widget.getByTestId('custom-pricing-preview-card').innerText(), /Est\. €950 – €1,500/)

  // 2. R3 P1: A (100 -> 120.29, PUT delayed) -> B (B also edits & saves!) -> A (before A PUT finishes) -> release A PUT -> edit note only -> second PUT keeps 12029 cents!
  const eurGetsBeforeSave = eurGetCount
  await widget.getByTestId('custom-pricing-deposit-input').fill('120.29')
  await widget.getByTestId('custom-pricing-save-btn').click()
  await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="custom-pricing-save-btn"]')?.textContent?.includes('Saving')))
  assert.equal(eurPutPayloads.length, 1)
  assert.equal(eurPutPayloads[0].currency_code, 'eur')
  assert.equal(eurPutPayloads[0].deposit_cents, 12029)

  // Navigate directly from A -> B in-app without unmounting ProductDetail (same CustomProductPricingWidget instance)
  await page.evaluate(() => {
    window.history.pushState({}, '', '/app/products/prod_save_b')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await page.waitForURL(`${origin}/app/products/prod_save_b`)

  const widgetB = page.getByTestId('custom-product-pricing-widget')
  await widgetB.waitFor()
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="custom-pricing-deposit-input"]') as HTMLInputElement | null)?.value === '50'
  )
  // Product B is immediately editable AND can save independently while Product A's PUT is still in-flight
  const depositB = widgetB.getByTestId('custom-pricing-deposit-input')
  const saveBtnB = widgetB.getByTestId('custom-pricing-save-btn')
  assert.equal(await depositB.isDisabled(), false, 'Product B deposit input must be immediately editable')
  assert.doesNotMatch(await saveBtnB.innerText(), /Saving/)
  await depositB.fill('75')
  await saveBtnB.click()
  await page.waitForFunction(
    () => document.querySelector('[data-testid="custom-pricing-save-btn"]')?.hasAttribute('disabled') === true
  )
  assert.equal(bPutPayloads.length, 1)
  assert.equal(bPutPayloads[0].deposit_cents, 7500)

  // Return to Product A BEFORE A's first PUT finishes: must stay locked in saving state with ZERO pre-commit GET
  await page.evaluate(() => {
    window.history.pushState({}, '', '/app/products/prod_eur_ring')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await page.waitForURL(`${origin}/app/products/prod_eur_ring`)
  await page.getByTestId('custom-pricing-saving-badge').waitFor()
  assert.equal(await page.getByTestId('custom-pricing-deposit-input').count(), 0, 'Must not expose stale pre-PUT inputs while A save is in-flight')
  assert.equal(eurGetCount, eurGetsBeforeSave, 'Must not fire a pre-commit GET for A while A PUT is in-flight')

  // Release A's delayed PUT: A unlocks with committed 120.29 baseline (never stale 100!)
  releaseEurPut()
  await page.getByTestId('custom-pricing-deposit-input').waitFor()
  assert.equal(await page.getByTestId('custom-pricing-deposit-input').inputValue(), '120.29')

  // Edit ONLY the note and save again: second PUT must keep deposit_cents === 12029 (no regression to 10000!)
  await page.getByTestId('custom-pricing-note-input').fill('Updated note after A-B-A re-entry')
  await page.getByTestId('custom-pricing-save-btn').click()
  await page.waitForFunction(
    () => document.querySelector('[data-testid="custom-pricing-save-btn"]')?.hasAttribute('disabled') === true
  )
  assert.equal(eurPutPayloads.length, 2)
  assert.equal(eurPutPayloads[1].deposit_cents, 12029)
  assert.equal(eurPutPayloads[1].estimated_price_note, 'Updated note after A-B-A re-entry')
  assert.equal(specsById.prod_eur_ring.deposit_cents, 12029)
})
