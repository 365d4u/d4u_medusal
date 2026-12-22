import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { after, before, describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import { sanitizeAccountNextPath } from '../src/lib/account-api.ts'
import {
  MOBILE_TABBAR_ACCOUNT_ROUTE,
  MOBILE_TABBAR_CHAT_HISTORY_ROUTE,
  MOBILE_TABBAR_HIDDEN_PREFIXES,
  MOBILE_TABBAR_HOME_ROUTE,
  MOBILE_TABBAR_ITEMS,
  MOBILE_TABBAR_ORDERS_ROUTE,
  getActiveMobileTabId,
  normalizeMobileTabPathname,
  resolveMobileBottomTabBarVisibility,
  shouldHideOrderHelpOnMobile,
  shouldHideStatementVideoOnMobile,
  shouldShowMobileBottomTabBar,
} from '../src/lib/mobile-tabbar.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

interface RectBox {
  x: number
  y: number
  width: number
  height: number
}

function boxesIntersect(a: RectBox, b: RectBox): boolean {
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  )
}

describe('Item 451: Mobile Bottom TabBar (Option B — Floating Solid Pill Dock) unit & source guards', () => {
  it('defines exact 4 tabs, C-end English labels, and canonical storefront/account hrefs', () => {
    assert.equal(MOBILE_TABBAR_HOME_ROUTE, '/')
    assert.equal(MOBILE_TABBAR_ORDERS_ROUTE, '/account/orders')
    assert.equal(MOBILE_TABBAR_CHAT_HISTORY_ROUTE, '/account/chat-history')
    assert.equal(MOBILE_TABBAR_ACCOUNT_ROUTE, '/account')

    assert.deepEqual(
      MOBILE_TABBAR_ITEMS.map((item) => ({
        id: item.id,
        label: item.label,
        href: item.href,
      })),
      [
        { id: 'home', label: 'Home', href: '/' },
        { id: 'orders', label: 'Orders', href: '/account/orders' },
        { id: 'messages', label: 'Messages', href: '/account/chat-history' },
        { id: 'me', label: 'Me', href: '/account' },
      ]
    )

    // Private account routes must disable speculative RSC prefetching
    assert.equal(MOBILE_TABBAR_ITEMS[1]?.prefetch, false)
    assert.equal(MOBILE_TABBAR_ITEMS[2]?.prefetch, false)
    assert.equal(MOBILE_TABBAR_ITEMS[3]?.prefetch, false)

    // Unauthenticated Chat History login redirect safely returns to /account/chat-history
    assert.equal(
      sanitizeAccountNextPath(MOBILE_TABBAR_CHAT_HISTORY_ROUTE),
      '/account/chat-history'
    )
    assert.equal(
      sanitizeAccountNextPath(MOBILE_TABBAR_ORDERS_ROUTE),
      '/account/orders'
    )
  })

  it('matches active tab state cleanly across home, orders, custom-orders, chat-history, account subpages, and public pages', () => {
    assert.equal(getActiveMobileTabId('/'), 'home')
    assert.equal(getActiveMobileTabId('/?utm_source=ig'), 'home')
    assert.equal(getActiveMobileTabId('/#top'), 'home')

    // Orders highlights both /account/orders* and /account/custom-orders*
    assert.equal(getActiveMobileTabId('/account/orders'), 'orders')
    assert.equal(getActiveMobileTabId('/account/orders/'), 'orders')
    assert.equal(getActiveMobileTabId('/account/orders?q=365'), 'orders')
    assert.equal(getActiveMobileTabId('/account/custom-orders'), 'orders')
    assert.equal(getActiveMobileTabId('/account/custom-orders/co_1'), 'orders')
    assert.equal(
      getActiveMobileTabId('/account/custom-orders/studio/CD26JAN1013'),
      'orders'
    )

    // Messages highlights exact Chat History route
    assert.equal(getActiveMobileTabId('/account/chat-history'), 'messages')
    assert.equal(getActiveMobileTabId('/account/chat-history/'), 'messages')

    // Me highlights /account overview and non-order/non-chat account subpages
    assert.equal(getActiveMobileTabId('/account'), 'me')
    assert.equal(getActiveMobileTabId('/account/'), 'me')
    assert.equal(getActiveMobileTabId('/account/wishlist'), 'me')
    assert.equal(getActiveMobileTabId('/account/addresses'), 'me')
    assert.equal(getActiveMobileTabId('/account/profile'), 'me')
    assert.equal(getActiveMobileTabId('/account/products'), 'me')

    // Other visible storefront browsing routes highlight none (no false active tab)
    for (const route of [
      '/shop',
      '/product-category/high-custom',
      '/customer-says',
      '/blog',
      '/about',
      '/faqs',
      '/contact',
      '/privacy-policy',
    ]) {
      assert.equal(
        getActiveMobileTabId(route),
        null,
        `Non-tab public route ${route} should have no active bottom tab`
      )
    }

    // Hidden routes never return an active tab
    for (const hiddenRoute of [
      '/product/x',
      '/checkout',
      '/pay/tok',
      '/payit/1/k',
      '/account/login',
      '/account/preview-orders/v1',
    ]) {
      assert.equal(getActiveMobileTabId(hiddenRoute), null)
    }
  })

  it('enforces exact auto-hide visibility rules across conversion, checkout, auth, preview, and browsing routes', () => {
    const hiddenRoutes = [
      '/product/x',
      '/product/2mm-custom-name-tennis-chain?color=gold',
      '/product',
      '/checkout',
      '/checkout/return?session=1',
      '/checkout/success',
      '/checkout/order-pay/123',
      '/pay',
      '/pay/tok',
      '/pay/tok/thank-you',
      '/pay/return',
      '/payit/1/k',
      '/payit/legacy-token/?q=1',
      '/account/login',
      '/account/login?next=/account/chat-history',
      '/account/forgot-password',
      '/account/reset-password',
      '/account/reset-password/tok_1',
      '/account/checkout-resume',
      '/account/preview-orders',
      '/account/preview-orders/v1',
      '/tracking/meta-payment',
      '/_not-found',
      '',
    ]

    for (const route of hiddenRoutes) {
      assert.equal(
        shouldShowMobileBottomTabBar(route),
        false,
        `TabBar MUST be hidden on ${route || '(empty)'}`
      )
    }
    assert.equal(shouldShowMobileBottomTabBar(null), false)
    assert.equal(shouldShowMobileBottomTabBar(undefined), false)

    const visibleRoutes = [
      '/',
      '/shop',
      '/shop?sort=newest',
      '/product-category/high-custom',
      '/product-category/ready-to-ship/chains',
      '/product-tag/moissanite',
      '/account',
      '/account/orders',
      '/account/custom-orders',
      '/account/custom-orders/co_1',
      '/account/chat-history',
      '/account/wishlist',
      '/account/addresses',
      '/account/profile',
      '/account/products',
      '/customer-says',
      '/blog',
      '/about',
      '/faqs',
      '/contact',
      '/privacy-policy',
      '/terms-conditions',
      '/shipping-policy',
      '/timeline',
    ]

    for (const route of visibleRoutes) {
      assert.equal(
        shouldShowMobileBottomTabBar(route),
        true,
        `TabBar MUST be visible on ${route}`
      )
    }

    // Dual-source visibility guard hides if either router or browser path is excluded
    assert.equal(resolveMobileBottomTabBarVisibility('/_not-found', '/account/preview-orders/v1'), false)
    assert.equal(resolveMobileBottomTabBarVisibility('/', '/pay/tok'), false)
    assert.equal(resolveMobileBottomTabBarVisibility('/checkout', '/'), false)
    assert.equal(resolveMobileBottomTabBarVisibility('/', '/'), true)
    assert.equal(resolveMobileBottomTabBarVisibility('/account/chat-history', '/account/chat-history'), true)
    assert.equal(normalizeMobileTabPathname('  /Account/Chat-History/?ref=1#top '), '/account/chat-history')

    // Key hidden prefixes registered explicitly
    for (const requiredPrefix of [
      '/product',
      '/checkout',
      '/pay',
      '/payit',
      '/account/login',
      '/account/forgot-password',
      '/account/reset-password',
      '/account/preview-orders',
    ]) {
      assert.ok(
        (MOBILE_TABBAR_HIDDEN_PREFIXES as readonly string[]).includes(requiredPrefix),
        `Missing required hidden prefix: ${requiredPrefix}`
      )
    }
  })

  it('enforces Option B solid monochrome guardrails, zero backdrop-blur, mobile-only md:hidden, and collision-safe wiring', () => {
    const guardedFiles = [
      'src/lib/mobile-tabbar.ts',
      'src/components/layout/MobileBottomTabBar.tsx',
      'src/components/layout/StorefrontChrome.tsx',
      'src/components/layout/SiteFooter.tsx',
      'src/components/storefront/FloatingContactWidget.tsx',
      'src/components/catalog/WaterfallFloatingFilterClient.tsx',
    ]

    for (const rel of guardedFiles) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${rel} must contain ZERO backdrop-blur or backdrop-filter`
      )
    }

    const tabBarSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/layout/MobileBottomTabBar.tsx'),
      'utf8'
    )
    assert.match(tabBarSrc, /\bmd:hidden\b/)
    assert.match(tabBarSrc, /\bz-40\b/)
    assert.match(tabBarSrc, /pointer-events-none/)
    assert.match(tabBarSrc, /pointer-events-auto/)
    assert.match(tabBarSrc, /env\(safe-area-inset-bottom/)
    assert.match(tabBarSrc, /rounded-full/)
    assert.match(tabBarSrc, /border-\[#E5E2DC\]/)
    assert.match(tabBarSrc, /bg-white/)
    assert.match(tabBarSrc, /bg-\[#F4F2EE\]/)
    assert.match(tabBarSrc, /text-\[#0B0B0B\]/)
    assert.match(tabBarSrc, /text-\[#7D7971\]/)
    assert.match(tabBarSrc, /min-h-\[48px\]/)
    assert.match(tabBarSrc, /grid-cols-4/)
    assert.match(tabBarSrc, /window\.scrollTo/)
    // Zero auth probes or cookie reads inside MobileBottomTabBar
    const strippedTabBar = tabBarSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    assert.doesNotMatch(strippedTabBar, /\/account\/api\/auth\/session|document\.cookie/i)

    const chromeSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/layout/StorefrontChrome.tsx'),
      'utf8'
    )
    assert.match(chromeSrc, /<MobileBottomTabBar \/>/)
    assert.match(chromeSrc, /<SiteFooter \/>/)

    const footerSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/layout/SiteFooter.tsx'),
      'utf8'
    )
    assert.match(footerSrc, /shouldShowMobileBottomTabBar/)
    assert.match(footerSrc, /env\(safe-area-inset-bottom/)
    assert.match(footerSrc, /md:pb-\[32px\]/)
    assert.match(footerSrc, /lg:pb-\[48px\]/)

    // Rule 1 & Rule 2 mobile declutter helpers (desktop >= 768px untouched)
    assert.equal(shouldHideOrderHelpOnMobile('/'), true)
    assert.equal(shouldHideOrderHelpOnMobile('/shop'), true)
    assert.equal(shouldHideOrderHelpOnMobile('/about'), true)
    assert.equal(shouldHideOrderHelpOnMobile('/product/test-chain'), false)
    assert.equal(shouldHideOrderHelpOnMobile('/checkout'), false)
    assert.equal(shouldHideOrderHelpOnMobile('/account/preview-orders/v1'), false)

    assert.equal(shouldHideStatementVideoOnMobile('/account'), true)
    assert.equal(shouldHideStatementVideoOnMobile('/account/orders'), true)
    assert.equal(shouldHideStatementVideoOnMobile('/account/chat-history'), true)
    assert.equal(shouldHideStatementVideoOnMobile('/account/wishlist'), true)
    assert.equal(shouldHideStatementVideoOnMobile('/account/login'), true)
    assert.equal(shouldHideStatementVideoOnMobile('/'), false)
    assert.equal(shouldHideStatementVideoOnMobile('/shop'), false)
    assert.equal(shouldHideStatementVideoOnMobile('/product/test-chain'), false)
    assert.equal(shouldHideStatementVideoOnMobile('/about'), false)

    const statementSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/storefront/StatementVideo.tsx'),
      'utf8'
    )
    assert.equal(/backdrop-blur|backdrop-filter/i.test(statementSrc), false)
    assert.match(statementSrc, /shouldHideStatementVideoOnMobile/)

    const floatingSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/storefront/FloatingContactWidget.tsx'),
      'utf8'
    )
    assert.match(floatingSrc, /shouldHideOrderHelpOnMobile/)
  })
})

describe('Item 451: Production Next.js & Playwright Chromium mobile TabBar verification', () => {
  const host = '127.0.0.1'
  const validImgBase = 'https://media.example.invalid/item451'

  const sampleProduct = {
    id: 'prod_item451_1',
    handle: 'test-chain',
    title: '2mm Custom Name Tennis Chain',
    subtitle: 'Hand-set VVS Moissanite',
    description:
      'Hand-set VVS moissanite custom name tennis chain crafted in solid sterling silver or 14K gold with insured worldwide delivery.',
    from_price: '290.00',
    requires_quote: false,
    sales_channel_id: 'sc_item451',
    region_id: 'reg_item451_usd',
    currency_code: 'usd',
    is_ready_to_ship: true,
    thumbnail: `${validImgBase}/chain-1.jpg`,
    images: [`${validImgBase}/chain-1.jpg`],
    categories: [{ id: 'cat_chains', handle: 'chain', name: 'Chains' }],
    tags: [],
    options: [{ id: 'opt_mat', title: 'Material', values: ['S925 Silver'] }],
    variants: [
      {
        id: 'var_item451_1',
        title: 'S925 Silver',
        sku: 'WP-451001',
        price: '290.00',
        compare_at_price: '340.00',
        in_stock: true,
        options: [{ option_id: 'opt_mat', value: 'S925 Silver' }],
      },
    ],
  }

  const medusa = createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?', 1)[0] ?? '/'
    if (pathname === '/store/catalog/context') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          region_id: 'reg_item451_usd',
          sales_channel_id: 'sc_item451',
          currency_code: 'usd',
        })
      )
      return
    }
    if (pathname === '/store/catalog/products/test-chain') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          product: sampleProduct,
          region: { id: 'reg_item451_usd', currency_code: 'usd' },
        })
      )
      return
    }
    if (pathname === '/store/catalog/products' || pathname.startsWith('/store/products')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          products: [sampleProduct],
          count: 1,
          region: { id: 'reg_item451_usd', currency_code: 'usd' },
        })
      )
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({}))
  })

  let browser: Browser
  let workspace: string | undefined
  let nextProc: ChildProcess | undefined
  let origin: string

  before(async () => {
    medusa.listen(0, host)
    await once(medusa, 'listening')
    const addr = medusa.address()
    assert.ok(addr && typeof addr !== 'string')
    const backend = `http://${host}:${addr.port}`
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      APP_ORIGIN: `http://${host}`,
      NEXT_PUBLIC_SITE_URL: `http://${host}`,
      MEDUSA_BACKEND_URL: backend,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backend,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item451',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item451',
      STOREFRONT_COOKIE_SECRET: 'local-item451-browser-tests-cookie-secret-only',
      GOOGLE_OAUTH_CLIENT_ID: '',
      NEXT_PUBLIC_GOOGLE_CLIENT_ID: '',
    }

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM451_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item451-'))
      cwd = path.join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(
        path.resolve(WEB_ROOT, '../../packages'),
        path.join(workspace, 'packages'),
        'dir'
      )
      for (const file of [
        'src',
        'public',
        'package.json',
        'next.config.ts',
        'postcss.config.mjs',
        'tsconfig.json',
      ]) {
        await cp(path.join(WEB_ROOT, file), path.join(cwd, file), {
          recursive: true,
        })
      }
      await promisify(execFile)(process.execPath, [cli, 'build'], { cwd, env })
    }

    nextProc = spawn(process.execPath, [cli, 'start', '-H', host, '-p', '0'], {
      cwd,
      env,
    })
    origin = await new Promise<string>((resolve, reject) => {
      let log = ''
      const fail = () => {
        clearTimeout(timeout)
        reject(new Error(log))
      }
      const timeout = setTimeout(fail, 25_000)
      nextProc!.once('error', fail)
      nextProc!.once('exit', fail)
      nextProc!.stderr?.on('data', (chunk) => {
        log += chunk
      })
      nextProc!.stdout?.on('data', (chunk) => {
        log += chunk
        const m = log.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (m) {
          clearTimeout(timeout)
          nextProc!.off('error', fail)
          nextProc!.off('exit', fail)
          resolve(m[0])
        }
      })
    })
    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    nextProc?.kill('SIGTERM')
    if (nextProc && nextProc.exitCode === null) {
      await once(nextProc, 'exit').catch(() => {})
    }
    medusa.close()
    if (workspace) {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  async function openPage(
    t: TestContext,
    viewport: { width: number; height: number },
    options: { mobile?: boolean; authenticated?: boolean } = {}
  ) {
    const mobile = options.mobile ?? false
    const authenticated = options.authenticated ?? false
    const page = await browser.newPage({
      baseURL: origin,
      viewport,
      isMobile: mobile,
      hasTouch: mobile,
      deviceScaleFactor: mobile ? 2 : 1,
    })
    page.setDefaultTimeout(10_000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(`console.error: ${msg.text()}`)
      }
    })
    t.after(async () => {
      await page.close()
      assert.deepEqual(errors, [])
    })

    const mockCustomer = {
      id: 'cus_item451_01',
      email: 'alex.atelier@example.test',
      first_name: 'Alex',
      last_name: 'Morgan',
      phone: '+1 212 555 0198',
      has_password: true,
      linked_providers: [],
      active_session_count: 1,
      custom_orders_summary: {
        active_count: 1,
        pending_review_count: 0,
        unpaid_balance_cents: 95000,
        unpaid_balances_by_currency: [
          { currency_code: 'usd', amount_cents: 95000 },
        ],
      },
    }

    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin === origin) {
        if (url.pathname === '/account/api/cart') {
          return route.fulfill({ json: { cart: null } })
        }
        if (url.pathname === '/account/api/auth/session') {
          return route.fulfill({
            json: authenticated
              ? { authenticated: true, customer: mockCustomer }
              : { authenticated: false, customer: null },
          })
        }
        if (url.pathname === '/account/api/order-center/orders') {
          return route.fulfill({
            json: {
              orders: [
                {
                  order_id: 'ord_451_001',
                  order_no: '365D-2601',
                  order_kind: 'custom',
                  source: 'customization',
                  order_status: 'active',
                  payment_status: 'partial',
                  refund_status: 'none',
                  fulfillment_status: 'production',
                  risk_status: 'clear',
                  currency_code: 'usd',
                  minor_digits: 2,
                  amounts: {
                    total_minor: 145000,
                    captured_minor: 50000,
                    refunded_minor: 0,
                    net_minor: 50000,
                    due_minor: 95000,
                    overpaid_minor: 0,
                  },
                  custom_stage: 3,
                  allowed_actions: ['pay'],
                  blocked_actions: {},
                  version: 'v1',
                  created_at: '2026-12-10T15:30:00.000Z',
                  updated_at: '2026-12-18T09:00:00.000Z',
                },
                {
                  order_id: 'ord_451_002',
                  order_no: '365D-2588',
                  order_kind: 'standard',
                  source: 'storefront',
                  order_status: 'completed',
                  payment_status: 'settled',
                  refund_status: 'none',
                  fulfillment_status: 'delivered',
                  risk_status: 'clear',
                  currency_code: 'usd',
                  minor_digits: 2,
                  amounts: {
                    total_minor: 29000,
                    captured_minor: 29000,
                    refunded_minor: 0,
                    net_minor: 29000,
                    due_minor: 0,
                    overpaid_minor: 0,
                  },
                  custom_stage: null,
                  allowed_actions: [],
                  blocked_actions: {},
                  version: 'v1',
                  created_at: '2026-11-28T10:15:00.000Z',
                  updated_at: '2026-12-03T16:40:00.000Z',
                },
              ],
              count: 2,
              limit: 20,
              offset: 0,
              totals: [
                {
                  currency_code: 'usd',
                  minor_digits: 2,
                  count: 2,
                  total_minor: 174000,
                  captured_minor: 79000,
                  refunded_minor: 0,
                  net_minor: 79000,
                  due_minor: 95000,
                  overpaid_minor: 0,
                },
              ],
              unpriced_count: 0,
            },
          })
        }
        if (url.pathname === '/account/api/chat-history') {
          return route.fulfill({
            json: {
              selected: 'wa_thread_1',
              earlier: null,
              threads: [
                {
                  key: 'wa_thread_1',
                  channel: 'whatsapp',
                  last_at: '2026-12-20T18:20:00.000Z',
                },
                {
                  key: 'ig_thread_1',
                  channel: 'instagram',
                  instagram_handle: 'alex.atelier',
                  last_at: '2026-12-12T11:05:00.000Z',
                },
              ],
              messages: [
                {
                  id: 'msg_1',
                  side: 'customer',
                  at: '2026-12-20T18:05:00.000Z',
                  text: 'Hi! Could I check the 3D CAD status for my 14K custom pendant?',
                },
                {
                  id: 'msg_2',
                  side: 'support',
                  at: '2026-12-20T18:12:00.000Z',
                  text: 'Your 3D CAD rendering is approved and your piece is now in Stage 3 setting with VVS stones.',
                },
                {
                  id: 'msg_3',
                  side: 'customer',
                  at: '2026-12-20T18:20:00.000Z',
                  text: 'Looks incredible — thank you!',
                },
              ],
            },
          })
        }
        if (url.pathname === '/account/api/wishlist') {
          return route.fulfill({ json: { items: [] } })
        }
        if (url.pathname === '/account/api/addresses') {
          return route.fulfill({ json: { addresses: [] } })
        }
        if (url.pathname === '/account/api/profile') {
          return route.fulfill({ json: { customer: mockCustomer } })
        }
        if (url.pathname === '/account/api/orders') {
          return route.fulfill({ json: { orders: [] } })
        }
        if (url.pathname === '/account/api/custom-orders') {
          return route.fulfill({ json: { orders: [] } })
        }
        if (url.pathname === '/account/api/payment-requests') {
          return route.fulfill({ json: { payment_requests: [] } })
        }
        if (url.pathname === '/account/api/studio-orders') {
          return route.fulfill({ json: { orders: [] } })
        }
        if (url.pathname.startsWith('/account/api/checkout/payment-methods')) {
          return route.fulfill({
            json: {
              methods: [],
              ocean: { threshold: 1000, enabled: true },
              applepay_enabled: false,
            },
          })
        }
        if (url.pathname.startsWith('/account/api/checkout')) {
          return route.fulfill({ json: { ok: true, cart: null, providers: [] } })
        }
        if (url.pathname === '/shop/api/reviews') {
          return route.fulfill({ json: { reviews: [], count: 0, summary: null } })
        }
        if (url.pathname === '/shop/api/discussion') {
          return route.fulfill({ json: { questions: [], count: 0 } })
        }
        if (url.pathname === '/shop/api/livestream') {
          return route.fulfill({ json: { link: null } })
        }
        if (url.pathname === '/shop/api/contact-channels') {
          return route.fulfill({
            json: {
              surfaces: {
                floating_enabled: true,
                quick: ['sms', 'whatsapp', 'phone'],
                footer_social: ['instagram'],
              },
              crisp_enabled: false,
              crisp_website_id: null,
            },
          })
        }
        if (
          url.pathname.startsWith('/api/tracking') ||
          url.pathname.startsWith('/account/api/tracking')
        ) {
          return route.fulfill({ json: { ok: true, accepted: 0 } })
        }
        return route.continue()
      }
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#f3f2ee"/></svg>',
      })
    })

    return page
  }

  async function assertZeroOverflow(page: Page, label: string) {
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    assert.ok(
      metrics.scrollWidth <= metrics.innerWidth + 1,
      `Horizontal overflow on ${label}: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`
    )
  }

  it('keeps TabBar completely hidden on desktop (1440x900) and renders Option B Floating Solid Pill Dock on mobile (393x852) with zero collisions and Rule 1 declutter', async (t) => {
    // 1. Desktop >= 768px: TabBar hidden via md:hidden; OrderHelp & StatementVideo stay 100% unchanged on desktop
    const desktopPage = await openPage(t, { width: 1440, height: 900 }, { mobile: false })
    await desktopPage.goto('/')
    const desktopTabBar = desktopPage.getByTestId('mobile-bottom-tabbar')
    assert.equal(await desktopTabBar.isVisible(), false)
    await desktopPage.getByTestId('order-help').waitFor({ state: 'visible' })
    await desktopPage.locator('[data-statement-video="true"]').waitFor({ state: 'visible' })
    await assertZeroOverflow(desktopPage, 'desktop /')

    // 2. Mobile 393x852 homepage: Floating Solid Pill Dock visible, Home active, OrderHelp hidden (Rule 1),
    //    Official update (left) & Contact FAB (right) cleanly above Pill Dock with zero overlap
    const mobilePage = await openPage(t, { width: 393, height: 852 }, { mobile: true })
    await mobilePage.goto('/', { waitUntil: 'networkidle' })

    const tabBar = mobilePage.getByTestId('mobile-bottom-tabbar')
    const pill = mobilePage.getByTestId('mobile-bottom-tabbar-pill')
    await pill.waitFor({ state: 'visible' })

    // Rule 1: redundant Find my order / OrderHelp is hidden on mobile when TabBar is visible
    assert.equal(await mobilePage.getByTestId('order-help').count(), 0)

    const styles = await pill.evaluate((el) => {
      const s = getComputedStyle(el)
      return {
        backgroundColor: s.backgroundColor,
        borderColor: s.borderColor,
        backdropFilter: s.backdropFilter || 'none',
        webkitBackdropFilter:
          (s as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter ||
          'none',
      }
    })
    assert.equal(styles.backgroundColor, 'rgb(255, 255, 255)')
    assert.equal(styles.backdropFilter, 'none')
    assert.equal(styles.webkitBackdropFilter, 'none')

    // Exact 4 tabs, labels, hrefs, and active state on `/`
    const tabs = await mobilePage.evaluate(() =>
      ['home', 'orders', 'messages', 'me'].map((id) => {
        const el = document.querySelector<HTMLAnchorElement>(`[data-testid="mobile-tab-${id}"]`)
        return {
          id,
          label: el?.innerText.trim(),
          href: el?.getAttribute('href'),
          active: el?.getAttribute('data-active'),
          ariaCurrent: el?.getAttribute('aria-current'),
          height: el ? el.getBoundingClientRect().height : 0,
        }
      })
    )
    assert.deepEqual(
      tabs.map(({ id, label, href, active, ariaCurrent }) => ({
        id,
        label,
        href,
        active,
        ariaCurrent,
      })),
      [
        { id: 'home', label: 'Home', href: '/', active: 'true', ariaCurrent: 'page' },
        { id: 'orders', label: 'Orders', href: '/account/orders', active: 'false', ariaCurrent: null },
        { id: 'messages', label: 'Messages', href: '/account/chat-history', active: 'false', ariaCurrent: null },
        { id: 'me', label: 'Me', href: '/account', active: 'false', ariaCurrent: null },
      ]
    )
    for (const tab of tabs) {
      assert.ok(tab.height >= 48, `Tab ${tab.id} touch height ${tab.height}px must be >= 48px`)
    }

    // Official update (left) & FloatingContactWidget trigger (right) sit strictly above Floating Solid Pill Dock
    const pillBox = await pill.boundingBox()
    const contactTrigger = mobilePage.getByTestId('floating-contact-trigger')
    const statementWidget = mobilePage.locator('[data-statement-video="true"]')
    await contactTrigger.waitFor({ state: 'visible' })
    await statementWidget.waitFor({ state: 'visible' })
    const triggerBox = await contactTrigger.boundingBox()
    const statementBox = await statementWidget.boundingBox()
    assert.ok(pillBox && triggerBox && statementBox)
    assert.equal(boxesIntersect(pillBox, triggerBox), false)
    assert.equal(boxesIntersect(pillBox, statementBox), false)
    assert.equal(boxesIntersect(statementBox, triggerBox), false)
    assert.ok(
      triggerBox.y + triggerBox.height <= pillBox.y,
      `Contact trigger bottom (${triggerBox.y + triggerBox.height}) must sit cleanly above Pill Dock top (${pillBox.y})`
    )
    assert.ok(
      statementBox.y + statementBox.height <= pillBox.y,
      `Official update bottom (${statementBox.y + statementBox.height}) must sit cleanly above Pill Dock top (${pillBox.y})`
    )

    // Scroll down then tap Home -> smooth scroll back to top
    await mobilePage.evaluate(() => window.scrollTo({ top: 600, behavior: 'instant' }))
    await mobilePage.waitForFunction(() => window.scrollY > 200)
    await mobilePage.getByTestId('mobile-tab-home').click()
    await mobilePage.waitForFunction(() => window.scrollY < 10)
    assert.equal(new URL(mobilePage.url()).pathname, '/')

    // Scroll to absolute bottom: Footer Privacy/Terms links sit cleanly ABOVE Pill Dock
    await mobilePage.evaluate(() =>
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
    )
    const privacyBox = await mobilePage
      .locator('footer')
      .getByRole('link', { name: 'Privacy', exact: true })
      .boundingBox()
    assert.ok(privacyBox)
    assert.ok(
      privacyBox.y + privacyBox.height <= pillBox.y,
      `Footer Privacy link bottom (${privacyBox.y + privacyBox.height}) must clear Pill Dock top (${pillBox.y})`
    )
    await assertZeroOverflow(mobilePage, 'mobile 393x852 /')
    assert.equal(await tabBar.isVisible(), true)
  })

  it('clears Filter & Sort + Contact FAB on mobile /shop, highlights Orders/Messages/Me on account pages, and auto-hides on PDP & checkout & login', async (t) => {
    // 1. /shop: TabBar visible (no active tab), Filter & Sort above TabBar, Contact FAB above Filter & Sort
    const shopPage = await openPage(t, { width: 393, height: 852 }, { mobile: true })
    await shopPage.goto('/shop', { waitUntil: 'networkidle' })
    const shopPill = shopPage.getByTestId('mobile-bottom-tabbar-pill')
    const filterBtn = shopPage.locator('[data-waterfall-floating-filter="true"]:visible')
    const contactBtn = shopPage.getByTestId('floating-contact-trigger')
    await Promise.all([
      shopPill.waitFor({ state: 'visible' }),
      filterBtn.waitFor({ state: 'visible' }),
      contactBtn.waitFor({ state: 'visible' }),
    ])
    const [shopPillBox, filterBox, contactBox] = await Promise.all([
      shopPill.boundingBox(),
      filterBtn.boundingBox(),
      contactBtn.boundingBox(),
    ])
    assert.ok(shopPillBox && filterBox && contactBox)
    assert.equal(boxesIntersect(filterBox, shopPillBox), false)
    assert.ok(filterBox.y + filterBox.height <= shopPillBox.y)
    assert.equal(boxesIntersect(contactBox, filterBox), false)
    assert.ok(contactBox.y + contactBox.height <= filterBox.y)
    assert.equal(await shopPage.getByTestId('mobile-tab-home').getAttribute('data-active'), 'false')
    await assertZeroOverflow(shopPage, 'mobile 393x852 /shop')

    // 2. Unauthenticated tap on Messages redirects to /account/login?next=/account/chat-history and hides TabBar
    await shopPage.getByTestId('mobile-tab-messages').click()
    await shopPage.waitForURL('**/account/login?next=%2Faccount%2Fchat-history')
    assert.equal(await shopPage.getByTestId('mobile-bottom-tabbar').count(), 0)

    // 3. Authenticated account pages: Orders -> Orders active, Chat History -> Messages active, Account -> Me active
    //    Rule 1 & Rule 2: BOTH Find my order AND Official update are hidden on mobile /account/*
    const authPage = await openPage(
      t,
      { width: 393, height: 852 },
      { mobile: true, authenticated: true }
    )
    await authPage.goto('/account/orders', { waitUntil: 'networkidle' })
    await authPage.getByTestId('mobile-bottom-tabbar-pill').waitFor({ state: 'visible' })
    assert.equal(await authPage.getByTestId('mobile-tab-orders').getAttribute('data-active'), 'true')
    assert.equal(await authPage.getByTestId('mobile-tab-me').getAttribute('data-active'), 'false')
    assert.equal(await authPage.getByTestId('mobile-tab-messages').getAttribute('data-active'), 'false')
    assert.equal(await authPage.getByTestId('order-help').count(), 0)
    assert.equal(await authPage.locator('[data-statement-video="true"]').count(), 0)
    await assertZeroOverflow(authPage, 'mobile 393x852 /account/orders')

    await authPage.getByTestId('mobile-tab-messages').click()
    await authPage.waitForURL('**/account/chat-history')
    await authPage.getByRole('heading', { name: 'Chat History' }).waitFor({ state: 'visible' })
    assert.equal(await authPage.getByTestId('mobile-tab-messages').getAttribute('data-active'), 'true')
    assert.equal(await authPage.getByTestId('mobile-tab-orders').getAttribute('data-active'), 'false')
    assert.equal(await authPage.getByTestId('mobile-tab-me').getAttribute('data-active'), 'false')
    assert.equal(await authPage.getByTestId('order-help').count(), 0)
    assert.equal(await authPage.locator('[data-statement-video="true"]').count(), 0)
    await assertZeroOverflow(authPage, 'mobile 393x852 /account/chat-history')

    await authPage.getByTestId('mobile-tab-me').click()
    await authPage.waitForURL('**/account')
    assert.equal(await authPage.getByTestId('mobile-tab-me').getAttribute('data-active'), 'true')
    assert.equal(await authPage.getByTestId('mobile-tab-orders').getAttribute('data-active'), 'false')
    assert.equal(await authPage.getByTestId('mobile-tab-messages').getAttribute('data-active'), 'false')
    assert.equal(await authPage.getByTestId('order-help').count(), 0)
    assert.equal(await authPage.locator('[data-statement-video="true"]').count(), 0)

    // Desktop >= 768px /account/orders still preserves Official update cleanly
    const desktopAccountPage = await openPage(
      t,
      { width: 1440, height: 900 },
      { mobile: false, authenticated: true }
    )
    await desktopAccountPage.goto('/account/orders', { waitUntil: 'networkidle' })
    await desktopAccountPage.locator('[data-statement-video="true"]').waitFor({ state: 'visible' })

    // 4. Auto-hidden on PDP (/product/test-chain) where sticky Add to Bag bar & OrderHelp remain active, and on /checkout
    await authPage.goto('/product/test-chain', { waitUntil: 'networkidle' })
    await authPage.getByRole('heading', { name: /2mm Custom Name Tennis Chain/i }).waitFor({ state: 'visible' })
    assert.equal(await authPage.getByTestId('mobile-bottom-tabbar').count(), 0)
    await authPage.getByTestId('order-help').waitFor({ state: 'visible' })
    await assertZeroOverflow(authPage, 'mobile 393x852 /product/test-chain')

    await authPage.goto('/checkout')
    assert.equal(await authPage.getByTestId('mobile-bottom-tabbar').count(), 0)

    // 5. Item 445 read-only preview (/account/preview-orders/*): TabBar hidden, zero tracking/chat/session requests
    const previewPage = await openPage(t, { width: 393, height: 852 }, { mobile: true })
    const forbiddenPreviewRequests: string[] = []
    previewPage.on('request', (req) => {
      const reqUrl = new URL(req.url())
      if (
        reqUrl.pathname.startsWith('/api/tracking') ||
        reqUrl.pathname.startsWith('/account/api/tracking') ||
        reqUrl.pathname === '/account/api/auth/session' ||
        reqUrl.pathname === '/account/api/cart' ||
        reqUrl.pathname === '/shop/api/livestream' ||
        reqUrl.pathname === '/shop/api/contact-channels' ||
        reqUrl.pathname === '/shop/api/runtime-config' ||
        reqUrl.hostname.includes('crisp.chat')
      ) {
        forbiddenPreviewRequests.push(req.url())
      }
    })
    await previewPage.goto('/account/preview-orders/invalid-view', { waitUntil: 'networkidle' })
    await previewPage.getByTestId('preview-session-expired').waitFor({ state: 'visible' })
    assert.equal(await previewPage.getByTestId('mobile-bottom-tabbar').count(), 0)
    assert.equal(await previewPage.getByTestId('order-help').count(), 0)
    assert.equal(await previewPage.getByTestId('floating-contact-trigger').count(), 0)
    assert.equal(await previewPage.locator('[data-statement-video="true"]').count(), 0)
    assert.deepEqual(forbiddenPreviewRequests, [])
  })
})
