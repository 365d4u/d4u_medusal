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

async function dashboard(t: TestContext) {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.setDefaultTimeout(10000)
  const errors: Error[] = []
  const requests: URL[] = []
  const session = {
    signedIn: true, access: 200, superAdmin: false, finance: false,
    pages: ['orders', 'custom-orders'],
  }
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
    switch (path) {
      case '/admin/feature-flags': return reply({ feature_flags: [] })
      case '/admin/users/me': return session.signedIn
        ? reply({ user: { id: 'usr', email: 'staff@admin.invalid' } }) : reply({}, 401)
      case '/admin/stores': return reply({ stores: [{ id: 'store', name: 'Test', supported_currencies: [] }] })
      case '/auth/staff/iam/config': return reply({ enabled: true, start_path: '/auth/staff/iam/start' })
      case '/admin/staff-access/me': return session.access === 200 ? reply({
        grant: { enabled: true, super_admin: session.superAdmin, pages: session.pages },
        pages: STAFF_PAGES, auth_provider: 'staff-iam', iam_profile: { subject: 'sub', display_name: 'Test' },
      }) : reply(session.access === 503 ? { code: 'IAM_UNAVAILABLE' } : {}, session.access)
      case '/admin/staff-access': return reply({
        self: 'usr', users: [], identities: [], automatic: false, iam_enabled: true, iam_identities: [], pages: STAFF_PAGES,
      })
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
  session.access = 200
  await visit('order-center')
  const input = page.getByLabel('多编号别名检索')
  await input.fill('draft')
  assert.equal(await page.getByRole('button', { name: /单事件受控重放/ }).count(), 0)
  session.access = 503
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const modal = page.getByRole('dialog', { name: '认证服务暂时不可用' })
  await modal.waitFor()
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
