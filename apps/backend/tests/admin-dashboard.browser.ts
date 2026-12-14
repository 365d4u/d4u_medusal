// After medusa build: node --require ts-node/register --test tests/admin-dashboard.browser.ts
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { after, before, test, type TestContext } from 'node:test'
import { chromium, type Browser } from 'playwright'
import { STAFF_PAGES } from '../src/lib/staff-access'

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
  const session = {
    signedIn: true, access: 200, superAdmin: false, finance: false,
    pages: ['orders', 'custom-orders'],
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
    const reply = (json: unknown, status = 200) => route.fulfill({ json, status })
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
      case '/admin/users/me': return session.signedIn
        ? reply({ user: { id: 'usr', email: 'staff@admin.invalid' } }) : reply({}, 401)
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
      case '/admin/staff-access/me': return session.access === 200 ? reply({
        grant: { enabled: true, super_admin: session.superAdmin, pages: session.pages },
        pages: STAFF_PAGES, auth_provider: 'staff-iam', iam_profile: { subject: 'sub', display_name: 'Test' },
      }) : reply(session.access === 503 ? { code: 'IAM_UNAVAILABLE' } : {}, session.access)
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
    await page.goto(origin + '/app/' + path)
  }
  return { page, visit, session, requests }
}

test('native sign-in and StaffBoundary 401 both preserve app basename and return path', async t => {
  const { page, visit, session } = await dashboard(t)
  for (const signedIn of [false, true]) {
    session.signedIn = signedIn
    session.access = 401
    for (const path of ['order-center?order_id=A', 'custom-orders', 'staff-access']) {
      await visit(path)
      const button = page.locator('[data-iam-start-url]')
      await button.waitFor()
      assert.equal(new URL(page.url()).pathname, '/app/login')
      const start = new URL((await button.getAttribute('data-iam-start-url'))!, origin)
      assert.equal(start.searchParams.get('returnTo'), '/app/' + path)
    }
  }
})

test('staff routes enforce grants, preserve drafts on 503, and keep role-specific tabs', async t => {
  const { page, visit, session, requests } = await dashboard(t)
  await page.context().addCookies([{ name: 'lng', value: 'zhCN', url: origin }])
  for (const path of ['store-settings', 'reviews', 'product-reviews', 'email-log']) {
    await visit(path)
    await page.getByTestId('staff-boundary-page-denied').waitFor()
    assert.ok(!requests.some(url => /^\/admin\/(store-management|email-management)/.test(url.pathname)))
  }
  await visit('staff-access')
  await page.getByTestId('staff-boundary-page-denied').waitFor()
  assert.ok(!requests.some(url => url.pathname === '/admin/staff-access'))
  await page.getByRole('link', { name: /前往/ }).click()
  await page.getByRole('tab', { name: /客服建单/ }).waitFor()
  assert.equal(new URL(page.url()).pathname, '/app/custom-orders')
  assert.equal(await page.getByRole('tab', { name: /财务退款/ }).count(), 0)
  session.finance = true
  await visit('custom-orders')
  await page.getByRole('tab', { name: /财务退款/ }).waitFor()
  session.access = 403
  await visit('order-center')
  await page.getByTestId('staff-boundary-forbidden').getByRole('button', { name: '安全退出' }).waitFor()
  await page.getByTestId('admin-lang-en').click()
  await page.getByRole('button', { name: 'Sign Out', exact: true }).waitFor()
  await page.getByTestId('admin-lang-zhCN').click()
  session.access = 200
  await visit('order-center')
  const input = page.getByLabel('多编号别名检索')
  await input.fill('draft')
  assert.equal(await page.getByRole('button', { name: /单事件受控重放/ }).count(), 0)
  session.access = 503
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const modal = page.getByRole('dialog', { name: '认证服务暂时不可用' })
  await modal.waitFor()
  await modal.getByTestId('admin-lang-en').click()
  const englishModal = page.getByRole('dialog', { name: 'Authentication service temporarily unavailable' })
  await englishModal.getByRole('button', { name: 'Check Again' }).waitFor()
  await englishModal.getByTestId('admin-lang-zhCN').click()
  session.access = 200
  await modal.getByRole('button', { name: '重新检测' }).click()
  await modal.waitFor({ state: 'detached' })
  assert.equal(await input.inputValue(), 'draft')
  session.superAdmin = true
  await visit('staff-access')
  await page.getByTestId('staff-access-editor').waitFor()
  await visit('staff-home')
  await page.getByRole('button', { name: /单事件受控重放/ }).click()
  await page.locator('#oc-replay-event-id').waitFor()
  assert.equal(new URL(page.url()).pathname, '/app/order-center')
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
  await page.getByTestId('admin-lang-en').click()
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
  await page.getByTestId('admin-lang-zhCN').click()
  await page.getByRole('tab', { name: /统一订单中心/ }).click()
  await page.getByLabel('多编号别名检索').waitFor()
  // The active Medusa menu item retains the query string.
  const paths = await page.locator('nav a').evaluateAll(links =>
    links.map(link => (link as HTMLAnchorElement).pathname)
  )
  assert.equal(paths.filter(path => path === '/app/order-center').length, 1)
  assert.ok(paths.includes('/app/orders'))
  for (const alias of ['invoices', 'legacy-orders', 'order-management', 'staff-home', 'billing']) {
    assert.ok(!paths.includes('/app/' + alias))
  }
})

type Locale = 'en' | 'zhCN'
type DashboardPage = Awaited<ReturnType<typeof dashboard>>['page']

async function checkLanguage(page: DashboardPage, language: Locale) {
  const zh = language === 'zhCN'
  await page.getByTestId('admin-lang-' + language).and(page.locator('[aria-pressed=true]')).waitFor()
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
    assert.equal(await feishuBtn.locator('[data-testid="feishu-logo-svg"]').isVisible(), true)
    await checkLanguage(page, language)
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

test('built custom workspaces and native navigation switch together without reloading', async t => {
  const { page, visit, session } = await dashboard(t, true)
  session.superAdmin = session.finance = true
  const routes = [
    ['order-center', 'Order Center', '统一订单中心'],
    ['custom-orders', 'Custom Orders Workbench', '定制工作台'],
    ['staff-access', 'Staff Access', '员工权限管理'],
    ['store-settings', 'Store Settings', '店铺设置'],
    ['reviews', 'Store Reviews', '店铺评价'],
    ['product-reviews', 'Product Comments', '商品评价'],
    ['email-log', 'Email Log & Templates', '邮件日志与模板'],
  ]
  for (const [path, enTitle, zhTitle] of routes) {
    await visit(path)
    const check = async (language: Locale) => {
      const zh = language === 'zhCN'
      await page.getByRole('heading', { name: zh ? zhTitle : enTitle, exact: true }).first().waitFor()
      const menu = await page.locator('nav a').allInnerTexts()
      for (const label of zh
        ? ['统一订单中心', '定制订单', '员工权限', '店铺设置', '店铺评价', '商品评价', '邮件日志', '订单', '产品', '客户']
        : ['Order Center', 'Custom Orders', 'Staff Access', 'Store Settings', 'Store Reviews', 'Product Comments', 'Email Log', 'Orders', 'Products', 'Customers']
      ) assert.ok(menu.includes(label), path + ' missing ' + label)
      await page.getByRole('link', { name: zh ? '设置' : 'Settings', exact: true }).waitFor()
      await checkLanguage(page, language)
    }
    await check('en')
    if (path === 'custom-orders') {
      await page.getByRole('tab', { name: 'Finance Refunds & Outbox' }).click()
      await page.getByText('Independent Outbox Domain Event Delivery Monitor').waitFor()
    }
    if (path === 'store-settings') await page.getByRole('tab', { name: 'Website Content' }).click()
    if (path === 'email-log') await page.getByRole('tab', { name: 'Email Templates' }).click()
    const timeOrigin = await page.evaluate(() => performance.timeOrigin)
    await page.getByTestId('admin-lang-zhCN').click()
    await check('zhCN')
    assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin)
    if (path === 'custom-orders') await page.getByText('独立 Outbox 领域事件投递监控').waitFor()
    if (path === 'store-settings') await page.getByRole('heading', { name: '首页设置' }).waitFor()
    if (path === 'email-log') {
      await page.getByRole('heading', { name: '发票与付款链接' }).waitFor()
      assert.equal(await page.locator('fieldset input').inputValue(), 'Invoice #{{ORDER_ID}}')
    }
    await page.reload()
    await check('zhCN')
    await page.getByTestId('admin-lang-en').click()
    await check('en')
    await page.reload()
    await check('en')
  }
})

test('native lists retain translations and Profile and the shortcut share language in both directions', async t => {
  const { page, visit } = await dashboard(t, true)
  await visit('order-center')
  await page.getByTestId('admin-lang-zhCN').click()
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
    await visit('settings/profile/edit')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('combobox').click()
    await page.getByRole('option', { name: zh ? 'English' : '简体中文', exact: true }).click()
    await dialog.getByRole('button', { name: zh ? '保存' : 'Save', exact: true }).click()
    await page.waitForURL(origin + '/app/settings/profile')
    await visit('order-center')
    await checkLanguage(page, zh ? 'en' : 'zhCN')
  }
})

test('legacy Chinese preferences are migrated before native language detection', async t => {
  const { page, visit } = await dashboard(t, true)
  await page.context().addCookies([{ name: 'lng', value: 'zh-CN', url: origin }])
  await visit('login')
  await page.getByRole('button', { name: '使用飞书登录' }).waitFor()
  assert.equal(await page.title(), '欢迎使用 365d4u Store')
  await checkLanguage(page, 'zhCN')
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
