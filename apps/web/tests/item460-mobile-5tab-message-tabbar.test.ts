import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import { after, before, describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import {
  buildFallbackContactChannelsResponse,
  filterSurfacesByAvailability,
  type ContactChannelsPublicSettings,
} from '../src/lib/contact-channels.ts'
import {
  MOBILE_TABBAR_BAG_HREF,
  MOBILE_TABBAR_GOOGLE_LOGIN_HREF,
  MOBILE_TABBAR_HIDDEN_PREFIXES,
  MOBILE_TABBAR_HOME_HREF,
  MOBILE_TABBAR_ITEMS,
  MOBILE_TABBAR_ME_HREF,
  MOBILE_TABBAR_MESSAGE_HREF,
  MOBILE_TABBAR_ORDERS_HREF,
  MOBILE_TABBAR_PRODUCTS_HREF,
  getActiveMobileTabId,
  normalizeMobileTabPathname,
  resolveActiveTab,
  resolveMobileBottomTabBarVisibility,
  shouldHideFloatingContactOnMobile,
  shouldHideOrderHelpOnMobile,
  shouldHideStatementVideoOnMobile,
  shouldShowMobileBottomTabBar,
  shouldSimplifyMobileHeader,
} from '../src/lib/mobile-tabbar.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

function makePublicSettings(
  overrides: {
    crispEnabled?: boolean
    quick?: Array<'live_chat' | 'sms' | 'whatsapp' | 'phone' | 'email'>
  } = {}
): ContactChannelsPublicSettings {
  const base = buildFallbackContactChannelsResponse()
  const crispEnabled = overrides.crispEnabled ?? false
  const quick = overrides.quick ?? ['sms', 'whatsapp', 'phone', 'email']
  return {
    schema_version: 1,
    crisp_enabled: crispEnabled,
    channels: base.channels,
    surfaces: filterSurfacesByAvailability(
      {
        floating_enabled: true,
        quick,
        header: ['email', 'sms', 'phone'],
        footer_social: ['instagram', 'tiktok', 'facebook', 'youtube'],
        contact: ['sms', 'whatsapp', 'phone', 'email', 'instagram'],
        custom365d: ['email', 'sms', 'whatsapp', 'phone'],
      },
      base.channels,
      crispEnabled
    ),
    support: base.support,
  }
}

describe('Item 460 Unit: 5-Tab Route Visibility, Active Tab Resolution, Declutter Predicates & Source Guards', () => {
  it('defines exact 5 symmetric tabs and single-line configurable Orders destination', () => {
    assert.deepEqual(
      MOBILE_TABBAR_ITEMS.map((item) => item.id),
      ['home', 'bag', 'message', 'orders', 'me']
    )
    assert.deepEqual(
      MOBILE_TABBAR_ITEMS.map((item) => item.label),
      ['Home', 'Bag', 'Message', 'Products', 'Me']
    )
    assert.equal(MOBILE_TABBAR_HOME_HREF, '/')
    assert.equal(MOBILE_TABBAR_BAG_HREF, '/cart')
    assert.equal(MOBILE_TABBAR_ITEMS[1]?.href, '/cart')
    assert.equal(MOBILE_TABBAR_MESSAGE_HREF, '/account/chat-history')
    assert.equal(MOBILE_TABBAR_ORDERS_HREF, '/account/products')
    assert.equal(MOBILE_TABBAR_PRODUCTS_HREF, '/account/products')
    assert.equal(MOBILE_TABBAR_ME_HREF, '/account')
    assert.equal(
      MOBILE_TABBAR_GOOGLE_LOGIN_HREF,
      '/account/login?next=%2Faccount%2Fchat-history'
    )
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/product'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/checkout'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/pay'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/payit'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/account/login'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/account/preview-orders'))
  })

  it('auto-hides on PDP, checkout/pay/payit, login, checkout-resume, preview-orders, tracking, and _not-found while showing on storefront & account pages', () => {
    for (const shown of [
      '/',
      '/shop',
      '/product-category/high-custom',
      '/product-category/ready-to-ship',
      '/ready-to-ship',
      '/search',
      '/cart',
      '/about',
      '/contact',
      '/faqs',
      '/custom365d',
      '/customer-says',
      '/timeline',
      '/account',
      '/account/',
      '/account/orders',
      '/account/custom-orders',
      '/account/custom-orders/co_123',
      '/account/products',
      '/account/chat-history',
      '/account/wishlist',
      '/account/addresses',
      '/account/profile',
    ]) {
      assert.equal(
        shouldShowMobileBottomTabBar(shown),
        true,
        `Expected TabBar visible on ${shown}`
      )
    }

    for (const hidden of [
      '',
      null,
      undefined,
      '/product',
      '/product/moissanite-cross',
      '/PRODUCT/MOISSANITE-CROSS/',
      '/checkout',
      '/checkout/',
      '/checkout/success',
      '/checkout/return',
      '/checkout/callback',
      '/pay',
      '/pay/tok_abc',
      '/pay/tok_abc/thank-you',
      '/payit',
      '/payit/100/secret',
      '/account/login',
      '/account/login/',
      '/account/checkout-resume',
      '/account/preview-orders',
      '/account/preview-orders/VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV',
      '/account/preview-orders/VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV/custom-orders/co_1',
      '/tracking',
      '/tracking/meta-payment',
      '/_not-found',
    ]) {
      assert.equal(
        shouldShowMobileBottomTabBar(hidden),
        false,
        `Expected TabBar hidden on ${String(hidden)}`
      )
    }

    // Dual-source fallback protection against static 404 on hidden prefixes
    assert.equal(
      resolveMobileBottomTabBarVisibility('/_not-found', '/pay/invalid'),
      false
    )
    assert.equal(
      resolveMobileBottomTabBarVisibility('/_not-found', '/product/missing'),
      false
    )
    assert.equal(
      resolveMobileBottomTabBarVisibility(
        '/_not-found',
        '/account/preview-orders/expired'
      ),
      false
    )
    assert.equal(resolveMobileBottomTabBarVisibility('/', '/'), true)
    assert.equal(normalizeMobileTabPathname(' //Shop/?sort=price '), '/shop')
  })

  it('resolves active tab and mobile declutter predicates accurately without breaking preview isolation', () => {
    assert.equal(getActiveMobileTabId('/'), 'home')
    assert.equal(getActiveMobileTabId('/cart'), 'bag')
    assert.equal(resolveActiveTab('/cart/'), 'bag')
    assert.equal(getActiveMobileTabId('/shop', { bagOpen: true }), 'bag')
    assert.equal(
      getActiveMobileTabId('/', { messageMenuOpen: true }),
      'message'
    )
    assert.equal(resolveActiveTab('/account/chat-history'), 'message')
    assert.equal(resolveActiveTab('/account/orders'), 'orders')
    assert.equal(resolveActiveTab('/account/custom-orders/co_1'), 'orders')
    assert.equal(resolveActiveTab('/account/custom-orders/studio/D4U-2026-01'), 'orders')
    assert.equal(resolveActiveTab('/account/products'), 'orders')
    assert.equal(resolveActiveTab('/account'), 'me')
    assert.equal(resolveActiveTab('/account/wishlist'), 'me')
    assert.equal(resolveActiveTab('/account/addresses'), 'me')
    assert.equal(resolveActiveTab('/account/profile'), 'me')
    assert.equal(getActiveMobileTabId('/shop'), null)
    assert.equal(getActiveMobileTabId('/product/ring'), null)

    // Declutter predicates
    assert.equal(shouldHideFloatingContactOnMobile('/'), true)
    assert.equal(shouldHideFloatingContactOnMobile('/product/ring'), false)
    assert.equal(shouldHideOrderHelpOnMobile('/'), true)
    assert.equal(shouldHideOrderHelpOnMobile('/product/ring'), false)

    assert.equal(shouldSimplifyMobileHeader('/', undefined, false), true)
    assert.equal(shouldSimplifyMobileHeader('/account/orders', undefined, true), false)
    assert.equal(shouldSimplifyMobileHeader('/product/ring', undefined, false), false)
    assert.equal(
      shouldSimplifyMobileHeader('/account/preview-orders/abc', undefined, false),
      false
    )

    assert.equal(shouldHideStatementVideoOnMobile('/account'), true)
    assert.equal(shouldHideStatementVideoOnMobile('/account/orders'), true)
    assert.equal(shouldHideStatementVideoOnMobile('/account/chat-history'), true)
    assert.equal(shouldHideStatementVideoOnMobile('/cart'), true)
    assert.equal(shouldHideStatementVideoOnMobile('/'), false)
    assert.equal(shouldHideStatementVideoOnMobile('/shop'), false)
  })

  it('enforces zero backdrop-blur/filter, zero HttpOnly jargon, zero Crisp UUID literals, and SSG-safe layout', () => {
    const filesToCheck = [
      'lib/mobile-tabbar.ts',
      'components/layout/MobileBottomTabBar.tsx',
      'components/layout/MobileMessageGuestSheet.tsx',
      'components/layout/StorefrontChrome.tsx',
      'components/layout/SiteHeader.tsx',
      'components/layout/SiteFooter.tsx',
      'components/storefront/FloatingContactWidget.tsx',
      'components/storefront/StatementVideo.tsx',
      'components/catalog/WaterfallFloatingFilterClient.tsx',
      'components/cart/CartPageClient.tsx',
      'components/cart/CartDrawer.tsx',
      'components/account/AccountShell.tsx',
      'components/account/AccountChatHistory.tsx',
      'components/account/AccountProductsClient.tsx',
      'components/account/AccountOverviewClient.tsx',
    ]

    const uuidRegex =
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

    for (const rel of filesToCheck) {
      const src = readFileSync(path.join(SRC_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${rel} must contain zero backdrop-blur / backdrop-filter`
      )
      assert.equal(
        /HttpOnly/i.test(src),
        false,
        `${rel} must not mention internal HttpOnly jargon`
      )
      assert.equal(
        uuidRegex.test(src) && !rel.includes('StatementVideo'),
        false,
        `${rel} must not contain raw UUID literals`
      )
    }

    // Zero eager auth probes in SiteHeader & SiteFooter
    for (const rel of [
      'components/layout/SiteHeader.tsx',
      'components/layout/SiteFooter.tsx',
    ]) {
      const src = readFileSync(path.join(SRC_ROOT, rel), 'utf8')
      assert.equal(src.includes('/account/api/auth/session'), false)
      assert.equal(src.includes('fetchAccountSession'), false)
    }

    // CartDrawer sits cleanly above MobileBottomTabBar (z-60 > z-48 > z-44) with safe-area footer spacing
    const cartDrawerSrc = readFileSync(
      path.join(SRC_ROOT, 'components/cart/CartDrawer.tsx'),
      'utf8'
    )
    assert.ok(cartDrawerSrc.includes('!z-[60]'))
    assert.ok(cartDrawerSrc.includes('env(safe-area-inset-bottom)'))

    // Root layout remains static SSG
    const layoutSrc = readFileSync(path.join(SRC_ROOT, 'app/layout.tsx'), 'utf8')
    assert.equal(/\bcookies\s*\(|\bheaders\s*\(|force-dynamic/.test(layoutSrc), false)
  })
})

describe('Item 460 E2E: Production Next.js & Playwright 5-Tab Option C + Guest Layout 3 + Declutter', () => {
  const host = '127.0.0.1'
  let medusa: Server
  let nextProc: ChildProcess | null = null
  let browser: Browser
  let origin = ''
  let currentPublicSettings: ContactChannelsPublicSettings = makePublicSettings({
    crispEnabled: false,
    quick: ['sms', 'whatsapp', 'phone', 'email'],
  })

  before(async () => {
    assert.ok(
      existsSync(path.join(WEB_ROOT, '.next/BUILD_ID')),
      'Run `npm run build` in apps/web before running Item 460 E2E tests'
    )

    medusa = createServer((req, res) => {
      const url = new URL(req.url || '/', `http://${host}`)

      if (url.pathname === '/store/contact-channels') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(currentPublicSettings))
        return
      }

      if (url.pathname === '/store/legacy') {
        const action = url.searchParams.get('action')
        if (action === 'homepage_settings') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              status: 200,
              data: {
                crisp_enabled: false,
                slides: [
                  {
                    pc_image_url:
                      'https://img.365d4u.com/c365/2026/12/reconnect-pc.webp',
                    mobile_image_url:
                      'https://img.365d4u.com/c365/2026/12/reconnect-mb.webp',
                    link_url: '/contact#open-contact',
                    alt: 'To Our Custom365D Clients',
                  },
                ],
                categories: [],
                videos: [],
                collections: [],
                hot_tags: [],
              },
            })
          )
          return
        }
        if (action === 'top_ads') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              status: 200,
              data: {
                top_ads: [
                  {
                    text: 'Worldwide Insured Shipping · 1.5 Years Free Warranty',
                    link_url: '/shipping-policy',
                  },
                ],
              },
            })
          )
          return
        }
        if (action === 'category_tree_all') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify([]))
          return
        }
        if (action === 'feishu_daily_shipments') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ data: { data: { items: [] } } }))
          return
        }
        if (action === 'reviews') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ data: { reviews: [] } }))
          return
        }
      }

      if (url.pathname === '/store/catalog/context') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            region_id: 'reg_460',
            sales_channel_id: 'sc_460',
            currency_code: 'usd',
          })
        )
        return
      }

      if (url.pathname === '/store/catalog/products/test-diamond-chain') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            product: {
              id: 'prod_460',
              handle: 'test-diamond-chain',
              title: '14K VVS Moissanite Cuban Chain',
              subtitle: 'Ready to Ship',
              description: 'Hand-set VVS moissanite Cuban link chain.',
              from_price: '499.00',
              requires_quote: false,
              sales_channel_id: 'sc_460',
              region_id: 'reg_460',
              currency_code: 'usd',
              is_ready_to_ship: true,
              thumbnail: 'https://img.365d4u.com/c365/2026/12/cuban.webp',
              images: ['https://img.365d4u.com/c365/2026/12/cuban.webp'],
              categories: [{ id: 'cat_rts', handle: 'ready-to-ship', name: 'Ready To Ship' }],
              tags: [],
              options: [],
              variants: [
                {
                  id: 'var_460',
                  title: '20 inch',
                  sku: 'D4U-460',
                  calculated_price: '499.00',
                  inventory_quantity: 5,
                  manage_inventory: false,
                  allow_backorder: true,
                },
              ],
            },
            region: { id: 'reg_460', currency_code: 'usd' },
          })
        )
        return
      }

      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ products: [], count: 0, items: [], reviews: [] }))
    })

    medusa.listen(0, host)
    await once(medusa, 'listening')
    const addr = medusa.address()
    assert.ok(addr && typeof addr !== 'string')
    const medusaUrl = `http://${host}:${addr.port}`

    const nextBin = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    nextProc = spawn(process.execPath, [nextBin, 'start', '-H', host, '-p', '0'], {
      cwd: WEB_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        MEDUSA_BACKEND_URL: medusaUrl,
        MEDUSA_PUBLISHABLE_KEY: 'pk_item460_e2e',
      },
    })

    origin = await new Promise<string>((resolve, reject) => {
      let log = ''
      const fail = () => {
        clearTimeout(timeout)
        reject(new Error(`next start failed:\n${log}`))
      }
      const timeout = setTimeout(fail, 25_000)
      nextProc!.once('error', fail)
      nextProc!.once('exit', fail)
      nextProc!.stderr?.on('data', (chunk) => {
        log += chunk
      })
      nextProc!.stdout?.on('data', (chunk) => {
        log += chunk
        const match = log.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (match && log.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(match[0])
        }
      })
    })

    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    if (
      nextProc?.pid &&
      nextProc.exitCode === null &&
      nextProc.signalCode === null
    ) {
      const stopped = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      const force = setTimeout(() => nextProc?.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(force)
    }
    medusa.closeAllConnections()
    medusa.close()
  })

  async function setupSessionPage(
    t: TestContext,
    viewport: { width: number; height: number },
    options: {
      mobile?: boolean
      authenticated?: boolean
      cartItemCount?: number
    } = {}
  ) {
    const mobile = options.mobile ?? viewport.width < 768
    const state = {
      authenticated: options.authenticated ?? false,
      customer: {
        id: 'cus_item460',
        email: 'alex@example.com',
        first_name: 'Alex',
        last_name: 'Rivera',
        phone: null,
        has_password: true,
        linked_providers: [] as string[],
        active_session_count: 1,
        custom_orders_summary: {
          active_count: 1,
          pending_review_count: 0,
          unpaid_balance_cents: 0,
          unpaid_balances_by_currency: [],
        },
      },
      sessionProbes: 0,
      otpRequests: [] as Array<Record<string, unknown>>,
      otpVerifications: [] as Array<Record<string, unknown>>,
      passwordLogins: [] as Array<Record<string, unknown>>,
      trackingEvents: [] as Array<Record<string, unknown>>,
      errors: [] as string[],
    }

    const context = await browser.newContext({
      baseURL: origin,
      viewport,
      isMobile: mobile,
      hasTouch: mobile,
    })
    t.after(() => context.close())
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)

    page.on('pageerror', (err) => state.errors.push(`pageerror:${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') state.errors.push(`console:${msg.text()}`)
    })

    const cartCount = options.cartItemCount ?? 0
    const mockCart =
      cartCount > 0
        ? {
            id: 'cart_460',
            currency_code: 'usd',
            item_count: cartCount,
            item_subtotal: '289.00',
            pre_discount_subtotal: '289.00',
            discount_total: '0.00',
            shipping_total: '0.00',
            tax_total: '0.00',
            total: '289.00',
            free_intl_shipping_remaining: '0.00',
            promotions: [],
            shipping_methods: [],
            items: [
              {
                id: 'line_460',
                product_id: 'prod_460',
                product_handle: 'test-diamond-chain',
                product_title: '1.4" Moissanite Cross',
                variant_id: 'var_460',
                variant_title: '18K White Gold',
                variant_sku: 'D4U-CROSS',
                quantity: cartCount,
                unit_price: '144.50',
                line_total: '289.00',
                thumbnail: null,
              },
            ],
          }
        : null

    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (u.origin === origin) {
        if (
          u.pathname === '/api/tracking/events' &&
          route.request().method() === 'POST'
        ) {
          try {
            state.trackingEvents.push(
              JSON.parse(route.request().postData() || '{}') as Record<
                string,
                unknown
              >
            )
          } catch {
            // ignore
          }
          return route.fulfill({ status: 202, json: { ok: true } })
        }
        if (
          u.pathname === '/api/tracking/attribution' &&
          route.request().method() === 'POST'
        ) {
          return route.fulfill({ status: 202, json: { ok: true } })
        }
        if (u.pathname === '/account/api/auth/session') {
          state.sessionProbes += 1
          return route.fulfill({
            json: state.authenticated
              ? { authenticated: true, customer: state.customer }
              : { authenticated: false, customer: null },
          })
        }
        if (
          u.pathname === '/account/api/auth/otp/request' &&
          route.request().method() === 'POST'
        ) {
          const body = JSON.parse(route.request().postData() || '{}') as Record<
            string,
            unknown
          >
          state.otpRequests.push(body)
          return route.fulfill({
            json: {
              ok: true,
              purpose: 'login',
              cooldown_seconds: 60,
              expires_in_seconds: 600,
            },
          })
        }
        if (
          u.pathname === '/account/api/auth/otp/verify' &&
          route.request().method() === 'POST'
        ) {
          const body = JSON.parse(route.request().postData() || '{}') as Record<
            string,
            unknown
          >
          state.otpVerifications.push(body)
          state.authenticated = true
          state.customer = {
            ...state.customer,
            email: String(body.email || state.customer.email),
          }
          return route.fulfill({
            json: { authenticated: true, customer: state.customer },
          })
        }
        if (
          u.pathname === '/account/api/auth/password/login' &&
          route.request().method() === 'POST'
        ) {
          const body = JSON.parse(route.request().postData() || '{}') as Record<
            string,
            unknown
          >
          state.passwordLogins.push(body)
          state.authenticated = true
          return route.fulfill({
            json: { authenticated: true, customer: state.customer },
          })
        }
        if (u.pathname === '/account/api/cart') {
          return route.fulfill({ json: { cart: mockCart } })
        }
        if (u.pathname === '/account/api/cart/bind') {
          return route.fulfill({ json: { cart: mockCart } })
        }
        if (u.pathname === '/account/api/chat-history') {
          const igKey = 'thread_ig_alex_jewelry_20261222_00001'
          const waKey = 'thread_wa_concierge_vip_20261222_0002'
          const requestedThread = u.searchParams.get('thread')
          const selected = requestedThread === waKey ? waKey : igKey
          return route.fulfill({
            json: {
              selected,
              threads: [
                {
                  key: igKey,
                  channel: 'instagram',
                  instagram_handle: 'alex_jewelry',
                  last_at: '2026-12-21T16:30:00.000Z',
                },
                {
                  key: waKey,
                  channel: 'whatsapp',
                  last_at: '2026-12-20T14:15:00.000Z',
                },
              ],
              messages:
                selected === waKey
                  ? [
                      {
                        side: 'customer',
                        text: 'Can I confirm insured shipping for my custom order?',
                        at: '2026-12-20T14:10:00.000Z',
                      },
                      {
                        side: 'staff',
                        text: 'Yes! Your order ships via insured DHL Express once final QC passes.',
                        at: '2026-12-20T14:15:00.000Z',
                      },
                    ]
                  : [
                      {
                        side: 'customer',
                        text: 'Hi! Checking on my custom pendant CAD preview.',
                        at: '2026-12-21T16:28:00.000Z',
                      },
                      {
                        side: 'staff',
                        text: 'Your CAD preview is ready for review inside your account!',
                        at: '2026-12-21T16:30:00.000Z',
                      },
                    ],
              earlier: null,
            },
          })
        }
        if (u.pathname === '/account/api/studio-orders') {
          return route.fulfill({
            json: {
              orders: [
                {
                  order_no: 'D4U-2026-0842',
                  title: 'Custom 14K VVS Moissanite Pendant',
                  status: 'In Production',
                  preview_url: null,
                  total_cents: 145000,
                  paid_cents: 50000,
                },
              ],
            },
          })
        }
        if (u.pathname.startsWith('/account/api/')) {
          return route.fulfill({
            json: {
              orders: [],
              custom_orders: [],
              items: [],
              ids: [],
              addresses: [],
              requests: [],
              payment_requests: [],
              methods: [],
              pagination: { total: 0, limit: 5, offset: 0, has_more: false },
              summary: {
                total_orders: 0,
                active_orders: 0,
                unpaid_balances: [],
              },
              count: 0,
            },
          })
        }
        return route.continue()
      }
      if (/\.(webp|png|jpe?g|gif|svg)$/i.test(u.pathname)) {
        return route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
      }
      return route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    })

    return { page, state }
  }

  it('Mobile 390x844 Home & Bag -> /cart: renders Option C 5-tab bar with gold-ringed Message medallion, 0 blur, simplified top header, 0 legacy floating trigger/OrderHelp, 0 idle session probes, Bag navigates cleanly to /cart with active highlight & unobstructed Checkout CTA', async (t: TestContext) => {
    currentPublicSettings = makePublicSettings({
      crispEnabled: false,
      quick: ['sms', 'whatsapp', 'phone', 'email'],
    })
    const { page, state } = await setupSessionPage(
      t,
      { width: 390, height: 844 },
      { mobile: true, authenticated: false, cartItemCount: 2 }
    )

    await page.goto('/', { waitUntil: 'networkidle' })

    const tabBar = page.getByTestId('mobile-bottom-tabbar')
    const dock = page.getByTestId('mobile-bottom-tabbar-dock')
    const medallion = page.getByTestId('mobile-tab-message-medallion')
    const goldDot = page.getByTestId('mobile-tab-message-gold-dot')
    const bagBadge = page.getByTestId('mobile-tab-bag-badge')

    await tabBar.waitFor({ state: 'visible' })
    await dock.waitFor({ state: 'visible' })
    await medallion.waitFor({ state: 'visible' })
    await goldDot.waitFor({ state: 'visible' })
    await bagBadge.waitFor({ state: 'visible' })

    assert.equal(await tabBar.getAttribute('data-variant'), 'option-c')
    assert.equal((await bagBadge.textContent())?.trim(), '2')
    assert.equal(
      await page.getByTestId('mobile-tab-home').getAttribute('data-active'),
      'true'
    )
    assert.equal(
      await page.getByTestId('mobile-tab-bag').getAttribute('href'),
      '/cart'
    )
    assert.equal(
      await page.getByTestId('mobile-tab-orders').getAttribute('href'),
      '/account/products'
    )
    assert.equal(
      (await page.getByTestId('mobile-tab-orders').textContent())?.trim(),
      'Products'
    )
    assert.equal(
      await page.getByTestId('mobile-tab-me').getAttribute('href'),
      '/account'
    )

    // Zero idle /account/api/auth/session probes on public page load
    assert.equal(
      state.sessionProbes,
      0,
      'Public page load must perform 0 /account/api/auth/session probes'
    )

    // Visual & zero-blur metrics
    const metrics = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="mobile-bottom-tabbar"]')!
      const dockEl = document.querySelector('[data-testid="mobile-bottom-tabbar-dock"]')!
      const med = document.querySelector('[data-testid="mobile-tab-message-medallion"]')!
      const headerAcc = document.querySelector('[data-testid="header-account-link"]')
      const headerCart = document.querySelector('[data-testid="header-cart-button"]')
      const legacyTrigger = document.querySelector('[data-testid="floating-contact-trigger"]')
      const orderHelp = document.querySelector('[data-testid="order-help"]')
      const nodes = [bar, ...Array.from(bar.querySelectorAll('*'))]
      const blurs = nodes.filter((el) => {
        const s = getComputedStyle(el)
        const bf = s.backdropFilter || 'none'
        const wbf =
          (s as CSSStyleDeclaration & { webkitBackdropFilter?: string })
            .webkitBackdropFilter || 'none'
        return bf !== 'none' || wbf !== 'none'
      })
      const barStyle = getComputedStyle(bar)
      const dockStyle = getComputedStyle(dockEl)
      const medStyle = getComputedStyle(med)
      const medRect = med.getBoundingClientRect()
      return {
        blurCount: blurs.length,
        barBg: barStyle.backgroundColor,
        dockBg: dockStyle.backgroundColor,
        dockBorderColor: dockStyle.borderTopColor,
        medBg: medStyle.backgroundColor,
        medBorderColor: medStyle.borderTopColor,
        medBoxShadow: medStyle.boxShadow,
        medWidth: Math.round(medRect.width),
        medHeight: Math.round(medRect.height),
        headerAccDisplay: headerAcc ? getComputedStyle(headerAcc).display : 'missing',
        headerCartDisplay: headerCart ? getComputedStyle(headerCart).display : 'missing',
        legacyTriggerDisplay: legacyTrigger
          ? getComputedStyle(legacyTrigger).display
          : 'missing',
        orderHelpCount: orderHelp ? 1 : 0,
        scrollOverflow: document.documentElement.scrollWidth - window.innerWidth,
      }
    })

    assert.equal(metrics.blurCount, 0, 'Option C TabBar must have 0 backdrop-filter')
    assert.equal(metrics.barBg, 'rgb(255, 255, 255)')
    assert.equal(metrics.dockBg, 'rgb(255, 255, 255)')
    assert.equal(metrics.dockBorderColor, 'rgb(229, 226, 220)')
    assert.equal(metrics.medBg, 'rgb(11, 11, 11)')
    assert.equal(metrics.medBorderColor, 'rgb(255, 255, 255)')
    assert.ok(
      metrics.medBoxShadow.includes('rgb(197, 160, 89)'),
      `Expected champagne gold ring #C5A059 in box-shadow, got ${metrics.medBoxShadow}`
    )
    assert.ok(metrics.medWidth >= 44 && metrics.medWidth <= 46)
    assert.ok(metrics.medHeight >= 44 && metrics.medHeight <= 46)
    assert.equal(metrics.headerAccDisplay, 'none', 'Duplicate mobile header account icon must be hidden')
    assert.equal(metrics.headerCartDisplay, 'none', 'Duplicate mobile header bag icon must be hidden')
    assert.equal(metrics.legacyTriggerDisplay, 'none', 'Legacy bottom-right FloatingContact trigger must be hidden on mobile TabBar pages')
    assert.equal(metrics.orderHelpCount, 0, 'Redundant Find my order card must be hidden on mobile TabBar pages')
    assert.ok(metrics.scrollOverflow <= 1)

    // Footer bottom clearance ensures Privacy / Terms sits cleanly above TabBar at max scroll
    await page.evaluate(() =>
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: 'instant',
      })
    )
    const privacyLink = page
      .locator('footer')
      .getByRole('link', { name: 'Privacy', exact: true })
    const privacyBox = await privacyLink.boundingBox()
    const tabBarBox = await tabBar.boundingBox()
    assert.ok(privacyBox && tabBarBox)
    assert.ok(
      privacyBox.y + privacyBox.height <= tabBarBox.y,
      `Footer Privacy link bottom (${privacyBox.y + privacyBox.height}) must sit cleanly above TabBar top (${tabBarBox.y})`
    )

    // Tapping Home while already on / smoothly scrolls back to top
    await page.getByTestId('mobile-tab-home').click()
    await page.waitForFunction(() => window.scrollY < 40)

    // Bag tab navigates directly to /cart (no conflicting desktop side drawer), keeps 5-tab bar active on Bag, and renders Proceed to Checkout cleanly unobstructed
    await Promise.all([
      page.waitForURL('**/cart'),
      page.getByTestId('mobile-tab-bag').click(),
    ])
    assert.equal(new URL(page.url()).pathname, '/cart')
    assert.equal(await page.getByTestId('cart-drawer').count(), 0)
    assert.equal(await page.locator('[data-statement-video="true"]').count(), 0)
    await tabBar.waitFor({ state: 'visible' })
    assert.equal(
      await page.getByTestId('mobile-tab-bag').getAttribute('data-active'),
      'true'
    )
    assert.equal(
      await page.getByTestId('mobile-tab-home').getAttribute('data-active'),
      'false'
    )
    await page.getByTestId('cart-line-item').waitFor({ state: 'visible' })
    const proceedBtn = page.getByTestId('cart-proceed-checkout')
    await proceedBtn.waitFor({ state: 'visible' })
    await proceedBtn.evaluate((el) =>
      el.scrollIntoView({ block: 'end', behavior: 'instant' })
    )
    const cartClearance = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="cart-proceed-checkout"]')!
      const bar = document.querySelector('[data-testid="mobile-bottom-tabbar"]')!
      const btnRect = btn.getBoundingClientRect()
      const barRect = bar.getBoundingClientRect()
      const hitEl = document.elementFromPoint(
        btnRect.left + btnRect.width / 2,
        btnRect.top + btnRect.height / 2
      )
      return {
        btnBottom: btnRect.bottom,
        barTop: barRect.top,
        hitInsideBtn: Boolean(hitEl && btn.contains(hitEl)),
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      }
    })
    assert.ok(
      cartClearance.btnBottom <= cartClearance.barTop,
      `Proceed to Checkout bottom (${cartClearance.btnBottom}) must sit above TabBar top (${cartClearance.barTop})`
    )
    assert.equal(
      cartClearance.hitInsideBtn,
      true,
      'Proceed to Checkout button must be directly clickable and unobstructed by TabBar'
    )
    assert.ok(cartClearance.overflowX <= 1)

    // Tapping Bag while already on /cart scrolls smoothly back to top
    await page.evaluate(() =>
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: 'instant',
      })
    )
    await page.getByTestId('mobile-tab-bag').click()
    await page.waitForFunction(() => window.scrollY < 40)

    assert.deepEqual(state.errors, [])
  })

  it('Mobile 390x844 Guest Message Layout 2: opens Contact us + direct email sign-in sheet (no dual tabs), fires OpenContactWidget + Contact tracking, honors Item 419 Email Support, and completes 2-step in-place OTP login -> /account/chat-history', async (t: TestContext) => {
    currentPublicSettings = makePublicSettings({
      crispEnabled: false,
      quick: ['sms', 'whatsapp', 'phone', 'email'],
    })
    const { page, state } = await setupSessionPage(
      t,
      { width: 390, height: 844 },
      { mobile: true, authenticated: false }
    )

    await page.goto('/', { waitUntil: 'networkidle' })
    await page.getByTestId('mobile-tab-message').click()

    const sheet = page.getByTestId('mobile-message-guest-sheet')
    const backdrop = page.getByTestId('mobile-message-sheet-backdrop')
    const pointer = page.getByTestId('mobile-message-sheet-pointer')
    await sheet.waitFor({ state: 'visible' })
    await backdrop.waitFor({ state: 'visible' })
    await pointer.waitFor({ state: 'visible' })

    // Center medallion morphs to close X icon; Layout 2 omits segmented tab bar and shows email input immediately
    await page.getByTestId('mobile-tab-message-close-icon').waitFor({ state: 'visible' })
    assert.equal(await sheet.getAttribute('data-layout'), 'layout-2')
    assert.equal(await sheet.getAttribute('data-auth-step'), 'email')
    assert.equal(await page.getByTestId('mobile-message-sheet-tabs').count(), 0)
    assert.equal((await sheet.locator('h2').textContent())?.trim(), 'Contact us')
    await page.getByTestId('mobile-message-email-input').waitFor({ state: 'visible' })
    assert.equal(
      (await page.getByTestId('mobile-message-email-continue').textContent())?.trim(),
      'Send Code'
    )
    assert.equal(
      await page.getByTestId('mobile-message-google-link').getAttribute('href'),
      '/account/login?next=%2Faccount%2Fchat-history'
    )

    // Zero backdrop-filter on scrim or popup card
    const sheetBlurCount = await page.evaluate(() => {
      const els = [
        document.querySelector('[data-testid="mobile-message-sheet-backdrop"]'),
        document.querySelector('[data-testid="mobile-message-guest-sheet"]'),
        ...Array.from(
          document.querySelectorAll('[data-testid="mobile-message-guest-sheet"] *')
        ),
      ].filter((el): el is Element => Boolean(el))
      return els.filter((el) => {
        const s = getComputedStyle(el)
        return (s.backdropFilter || 'none') !== 'none'
      }).length
    })
    assert.equal(sheetBlurCount, 0)

    // Item 455 contract: exactly 1 open_contact_widget (widget_open), 0 contact events on open
    await page.waitForTimeout(150)
    const openEvents = state.trackingEvents.filter(
      (ev) => ev.event_name === 'open_contact_widget'
    )
    assert.equal(openEvents.length, 1)
    assert.deepEqual(openEvents[0]?.metadata, {
      placement: 'floating_contact_widget',
      action: 'widget_open',
    })
    assert.equal(
      state.trackingEvents.filter((ev) => ev.event_name === 'contact').length,
      0
    )

    // Item 419 parity: all 4 quick channels including Email Support render in exact order
    const channelIds = await page
      .locator('[data-testid="mobile-message-contact-panel"] [data-contact-channel-action="true"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-contact-channel-id')))
    assert.deepEqual(channelIds, ['sms', 'whatsapp', 'phone', 'email'])

    // Prevent outbound protocol navigation and verify clicking WhatsApp emits 1 Contact event
    await page.evaluate(() => {
      document.addEventListener(
        'click',
        (event) => {
          const a = (event.target as Element | null)?.closest('a')
          if (!a) return
          const href = a.getAttribute('href') ?? ''
          if (/^(mailto:|sms:|tel:|https?:\/\/)/.test(href)) {
            event.preventDefault()
          }
        },
        false
      )
    })
    await page.getByTestId('mobile-message-channel-whatsapp').click()
    await page.waitForTimeout(120)
    const contactEvents = state.trackingEvents.filter(
      (ev) => ev.event_name === 'contact'
    )
    assert.equal(contactEvents.length, 1)
    assert.equal(
      (contactEvents[0]?.metadata as Record<string, unknown>)?.channel,
      'whatsapp'
    )
    assert.equal(
      (contactEvents[0]?.metadata as Record<string, unknown>)?.placement,
      'floating_contact_widget'
    )

    // Verify More contact options link fires OpenContactWidget (action: 'more_options')
    const moreOptionsLink = page.getByTestId('mobile-message-more-options')
    assert.equal(await moreOptionsLink.getAttribute('href'), '/contact')
    await page.evaluate(() => {
      const a = document.querySelector('[data-testid="mobile-message-more-options"]')
      a?.addEventListener('click', (e) => e.preventDefault(), { once: true })
    })
    await moreOptionsLink.click()
    await page.waitForTimeout(120)
    const moreEvents = state.trackingEvents.filter(
      (ev) =>
        ev.event_name === 'open_contact_widget' &&
        (ev.metadata as Record<string, unknown>)?.action === 'more_options'
    )
    assert.equal(moreEvents.length, 1)
    assert.deepEqual(moreEvents[0]?.metadata, {
      placement: 'floating_contact_widget',
      action: 'more_options',
    })

    // Re-open guest sheet (fires second widget_open), enter email directly in Layout 2 lower warm-stone card
    await page.getByTestId('mobile-tab-message').click()
    await sheet.waitFor({ state: 'visible' })
    await page.waitForTimeout(100)
    const openCountBeforeOtp = state.trackingEvents.filter(
      (ev) => ev.event_name === 'open_contact_widget'
    ).length
    assert.equal(openCountBeforeOtp, 3)

    // Step 1: Enter email and click Send Code -> stays on '/', calls /account/api/auth/otp/request -> switches in-place to 6-digit OTP step
    await page.getByTestId('mobile-message-email-input').fill('alex@example.com')
    await page.getByTestId('mobile-message-email-continue').click()
    await page.getByTestId('mobile-message-otp-input').waitFor({ state: 'visible' })
    assert.equal(new URL(page.url()).pathname, '/')
    assert.equal(await sheet.getAttribute('data-auth-step'), 'otp')
    assert.equal(state.otpRequests.length, 1)
    assert.equal(state.otpRequests[0]?.email, 'alex@example.com')
    assert.match(
      (await page.getByTestId('mobile-message-resend-countdown').textContent()) ?? '',
      /Resend in \d+s/
    )
    assert.equal(
      state.trackingEvents.filter((ev) => ev.event_name === 'open_contact_widget')
        .length,
      openCountBeforeOtp
    )

    // Verify password switch & back to OTP
    await page.getByTestId('mobile-message-otp-use-password').click()
    await page.getByTestId('mobile-message-password-input').waitFor({ state: 'visible' })
    assert.equal(await sheet.getAttribute('data-auth-step'), 'password')
    await page.getByTestId('mobile-message-password-use-otp').click()
    await page.getByTestId('mobile-message-otp-input').waitFor({ state: 'visible' })

    // Step 2: Enter 6-digit code & Verify & Open Messages -> navigates directly to /account/chat-history
    await page.getByTestId('mobile-message-otp-input').fill('482910')
    await Promise.all([
      page.waitForURL('**/account/chat-history'),
      page.getByTestId('mobile-message-verify-otp').click(),
    ])
    assert.equal(new URL(page.url()).pathname, '/account/chat-history')
    assert.equal(state.otpVerifications.length, 1)
    assert.equal(state.otpVerifications[0]?.code, '482910')
    assert.equal(await page.getByTestId('mobile-message-guest-sheet').count(), 0)
    await page
      .getByRole('heading', { name: 'Chat History' })
      .waitFor({ state: 'visible' })
    assert.deepEqual(state.errors, [])
  })

  it('Mobile 390x844 Logged-In Message -> Real /account/chat-history (including live session transition without reload), auto-hide routes, and Desktop 1440x900 100% unchanged (CartDrawer preserved)', async (t: TestContext) => {
    const { page, state } = await setupSessionPage(
      t,
      { width: 390, height: 844 },
      { mobile: true, authenticated: false, cartItemCount: 1 }
    )

    // 0. Start as guest on /, open guest Message menu once (proving stale guest cache cannot stick), close it, then become authenticated externally (e.g. login / focus) and tap Message -> MUST go straight to /account/chat-history without showing guest sheet!
    await page.goto('/', { waitUntil: 'networkidle' })
    await page.getByTestId('mobile-tab-message').click()
    await page.getByTestId('mobile-message-guest-sheet').waitFor({ state: 'visible' })
    await page.getByTestId('mobile-message-sheet-close').click()
    await page.getByTestId('mobile-message-guest-sheet').waitFor({ state: 'hidden' })

    state.authenticated = true
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await Promise.all([
      page.waitForURL('**/account/chat-history'),
      page.getByTestId('mobile-tab-message').click(),
    ])
    assert.equal(new URL(page.url()).pathname, '/account/chat-history')
    assert.equal(await page.getByTestId('mobile-message-guest-sheet').count(), 0)
    assert.equal(
      await page.getByTestId('mobile-tab-message').getAttribute('data-active'),
      'true'
    )
    await page.getByRole('heading', { name: 'Chat History' }).waitFor({ state: 'visible' })
    await page
      .getByText('Your CAD preview is ready for review inside your account!')
      .waitFor({ state: 'visible' })

    // Item 460 v4: Mobile (< 768px) /account/chat-history hides redundant AccountShell member card + horizontal tabs,
    // shows compact header + Refresh + Contact us button, keeps last message & archive footer strictly above 5-tab bar, and 0 backdrop-blur
    assert.equal(
      await page.getByTestId('account-mobile-chrome').isVisible(),
      false,
      'Mobile /account/chat-history must hide redundant top member card and account tab bar'
    )
    await page.getByTestId('mobile-chat-header-subtitle').waitFor({ state: 'visible' })
    await page.getByTestId('mobile-chat-refresh-button').waitFor({ state: 'visible' })
    await page.getByTestId('mobile-chat-contact-trigger').waitFor({ state: 'visible' })

    const mobileChatMetrics = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="account-chat-history-root"]')!
      const bar = document.querySelector('[data-testid="mobile-bottom-tabbar"]')!
      const msgs = Array.from(document.querySelectorAll('[data-testid="chat-history-message"]'))
      const lastMsg = msgs[msgs.length - 1]!
      const endNote = document.querySelector('[data-testid="mobile-chat-end-note"]')!
      const blurNodes = [root, ...Array.from(root.querySelectorAll('*'))].filter((el) => {
        const s = getComputedStyle(el)
        return (s.backdropFilter || 'none') !== 'none'
      })
      return {
        blurCount: blurNodes.length,
        lastMsgBottom: Math.round(lastMsg.getBoundingClientRect().bottom),
        endNoteBottom: Math.round(endNote.getBoundingClientRect().bottom),
        tabBarTop: Math.round(bar.getBoundingClientRect().top),
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      }
    })
    assert.equal(mobileChatMetrics.blurCount, 0, 'Mobile Chat History must have 0 backdrop-filter')
    assert.ok(
      mobileChatMetrics.lastMsgBottom <= mobileChatMetrics.tabBarTop,
      `Last chat message bottom (${mobileChatMetrics.lastMsgBottom}) must sit cleanly above 5-tab bar top (${mobileChatMetrics.tabBarTop})`
    )
    assert.ok(
      mobileChatMetrics.endNoteBottom <= mobileChatMetrics.tabBarTop,
      `End archive note bottom (${mobileChatMetrics.endNoteBottom}) must sit cleanly above 5-tab bar top (${mobileChatMetrics.tabBarTop})`
    )
    assert.ok(mobileChatMetrics.overflowX <= 1)

    // Clicking header Contact us pill opens solid live contact channels sheet with 0 blur & Item 455 tracking
    const widgetOpensBeforeChatContact = state.trackingEvents.filter(
      (ev) => ev.event_name === 'open_contact_widget'
    ).length
    await page.getByTestId('mobile-chat-contact-trigger').click()
    await page.getByTestId('mobile-chat-contact-sheet').waitFor({ state: 'visible' })
    await page.waitForTimeout(120)
    const chatContactChannels = await page
      .locator('[data-testid="mobile-chat-contact-panel"] [data-contact-channel-action="true"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-contact-channel-id')))
    assert.deepEqual(chatContactChannels, ['sms', 'whatsapp', 'phone', 'email'])
    const chatContactBlurCount = await page.evaluate(() => {
      const sheet = document.querySelector('[data-testid="mobile-chat-contact-sheet"]')
      const scrim = document.querySelector('[data-testid="mobile-chat-contact-backdrop"]')
      const nodes = [scrim, sheet, ...(sheet ? Array.from(sheet.querySelectorAll('*')) : [])].filter(
        (el): el is Element => Boolean(el)
      )
      return nodes.filter((el) => (getComputedStyle(el).backdropFilter || 'none') !== 'none').length
    })
    assert.equal(chatContactBlurCount, 0)
    assert.equal(
      state.trackingEvents.filter((ev) => ev.event_name === 'open_contact_widget').length,
      widgetOpensBeforeChatContact + 1
    )
    await page.getByTestId('mobile-chat-contact-close').click()
    await page.getByTestId('mobile-chat-contact-sheet').waitFor({ state: 'hidden' })

    // Switch chat channel inside real Chat History page
    await page.getByRole('button', { name: 'WhatsApp', exact: true }).click()
    await page
      .getByText('Yes! Your order ships via insured DHL Express once final QC passes.')
      .waitFor({ state: 'visible' })
    // Tapping Message while already on /account/chat-history scrolls to top without popping guest Contact sheet
    await page.getByTestId('mobile-tab-message').click()
    assert.equal(await page.getByTestId('mobile-message-guest-sheet').count(), 0)

    // 1. Logged-in /account (Tab 5 Me) on mobile: dedicated minimal Personal Center with zero duplicate Chat History / Products / KPI cards
    await page.goto('/account', { waitUntil: 'networkidle' })
    await page.getByTestId('mobile-bottom-tabbar').waitFor({ state: 'visible' })
    assert.equal(
      await page.getByTestId('mobile-tab-me').getAttribute('data-active'),
      'true'
    )
    assert.equal(
      await page.getByTestId('account-mobile-chrome').isVisible(),
      false,
      'Mobile /account Me home uses native vertical Personal Center without redundant top chrome/horizontal tabs'
    )
    await page.getByTestId('mobile-me-personal-center').waitFor({ state: 'visible' })
    await page.getByTestId('mobile-me-identity-card').waitFor({ state: 'visible' })
    await page.getByTestId('mobile-me-settings-menu').waitFor({ state: 'visible' })
    await page.getByTestId('mobile-me-signout-button').waitFor({ state: 'visible' })

    const mobileMeMetrics = await page.evaluate(() => {
      const meRoot = document.querySelector('[data-testid="mobile-me-personal-center"]')!
      const menuLinks = Array.from(
        meRoot.querySelectorAll('[data-testid="mobile-me-settings-menu"] a')
      ).map((a) => ({
        href: a.getAttribute('href'),
        text: a.textContent?.trim() || '',
      }))
      const signOutBtn = document.querySelector('[data-testid="mobile-me-signout-button"]')!
      const bar = document.querySelector('[data-testid="mobile-bottom-tabbar"]')!
      const visibleText = (document.querySelector('main') as HTMLElement | null)?.innerText || ''
      const blurs = [meRoot, ...Array.from(meRoot.querySelectorAll('*'))].filter(
        (el) => (getComputedStyle(el).backdropFilter || 'none') !== 'none'
      )
      return {
        menuHrefs: menuLinks.map((m) => m.href),
        hasTotalOrders: /TOTAL ORDERS/i.test(visibleText),
        hasPendingApprovals: /PENDING APPROVALS/i.test(visibleText),
        hasPaymentSummary: /PAYMENT SUMMARY/i.test(visibleText),
        hasReviewOrders: /Review Orders/i.test(visibleText),
        hasChatHistory: /Chat History/i.test(visibleText),
        hasProducts: /\bProducts\b/i.test(visibleText),
        signOutBottom: Math.round(signOutBtn.getBoundingClientRect().bottom),
        tabBarTop: Math.round(bar.getBoundingClientRect().top),
        blurCount: blurs.length,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      }
    })
    assert.deepEqual(mobileMeMetrics.menuHrefs, [
      '/account/wishlist',
      '/account/addresses',
      '/account/profile',
    ])
    assert.equal(mobileMeMetrics.hasTotalOrders, false)
    assert.equal(mobileMeMetrics.hasPendingApprovals, false)
    assert.equal(mobileMeMetrics.hasPaymentSummary, false)
    assert.equal(mobileMeMetrics.hasReviewOrders, false)
    assert.equal(mobileMeMetrics.hasChatHistory, false)
    assert.equal(mobileMeMetrics.hasProducts, false)
    assert.equal(mobileMeMetrics.blurCount, 0)
    assert.ok(
      mobileMeMetrics.signOutBottom <= mobileMeMetrics.tabBarTop,
      `Mobile Me Sign out bottom (${mobileMeMetrics.signOutBottom}) must sit cleanly above 5-tab bar (${mobileMeMetrics.tabBarTop})`
    )
    assert.ok(mobileMeMetrics.overflowX <= 1)
    assert.equal(await page.locator('[data-statement-video="true"]').count(), 0)
    assert.equal(await page.getByTestId('order-help').count(), 0)

    // 1b. Mobile subpage (/account/wishlist): keeps Personal Center chrome with ONLY personal tabs (hides Products & Chat History)
    await Promise.all([
      page.waitForURL('**/account/wishlist'),
      page.getByTestId('mobile-me-link-wishlist').click(),
    ])
    await page.getByTestId('account-mobile-chrome').waitFor({ state: 'visible' })
    const subpageNavVisibility = await page.evaluate(() => {
      const nav = document.querySelector('[data-testid="account-mobile-chrome"] nav')!
      return Array.from(nav.querySelectorAll('a')).map((a) => ({
        key: a.getAttribute('data-account-mobile-nav-key'),
        visible: getComputedStyle(a).display !== 'none',
        text: (a as HTMLElement).innerText.trim(),
      }))
    })
    assert.deepEqual(
      subpageNavVisibility.filter((i) => i.visible).map((i) => i.key),
      ['overview', 'wishlist', 'addresses', 'profile']
    )
    assert.equal(
      subpageNavVisibility.find((i) => i.key === 'products')?.visible,
      false
    )
    assert.equal(
      subpageNavVisibility.find((i) => i.key === 'chat-history')?.visible,
      false
    )

    // 1c. Mobile Tab 4 (Products -> /account/products): standalone clean viewport without redundant member card/tabs
    await Promise.all([
      page.waitForURL('**/account/products'),
      page.getByTestId('mobile-tab-orders').click(),
    ])
    assert.equal(new URL(page.url()).pathname, '/account/products')
    assert.equal(
      await page.getByTestId('mobile-tab-orders').getAttribute('data-active'),
      'true'
    )
    assert.equal(
      await page.getByTestId('mobile-tab-me').getAttribute('data-active'),
      'false'
    )
    assert.equal(
      await page.getByTestId('account-mobile-chrome').isVisible(),
      false,
      'Mobile /account/products must hide redundant Personal Center top chrome'
    )
    await page.getByRole('heading', { name: 'Products' }).waitFor({ state: 'visible' })
    await page.getByTestId('mobile-products-subtitle').waitFor({ state: 'visible' })
    await page.getByTestId('mobile-products-refresh-button').waitFor({ state: 'visible' })
    await page.getByTestId('studio-product-card').first().waitFor({ state: 'visible' })

    await Promise.all([
      page.waitForURL('**/account/chat-history'),
      page.getByTestId('mobile-tab-message').click(),
    ])
    assert.equal(new URL(page.url()).pathname, '/account/chat-history')
    assert.equal(await page.getByTestId('mobile-message-guest-sheet').count(), 0)
    assert.equal(
      await page.getByTestId('mobile-tab-message').getAttribute('data-active'),
      'true'
    )

    // 2. Auto-hide routes on mobile: /product/* keeps header icons + FloatingContactWidget and omits TabBar
    await page.goto('/product/test-diamond-chain', { waitUntil: 'networkidle' })
    assert.equal(await page.getByTestId('mobile-bottom-tabbar').count(), 0)
    await page.getByTestId('floating-contact-trigger').waitFor({ state: 'visible' })
    assert.equal(await page.getByTestId('header-account-link').isVisible(), true)
    assert.equal(await page.getByTestId('header-cart-button').isVisible(), true)

    await page.goto('/checkout', { waitUntil: 'networkidle' })
    assert.equal(await page.getByTestId('mobile-bottom-tabbar').count(), 0)

    // 3. Desktop 1440x900 remains 100% unchanged (TabBar hidden, header icons + CartDrawer + FloatingContactWidget + OrderHelp visible, and /account + /account/chat-history retain full 6-item left AccountSidebar & Overview KPI cards)
    const { page: desktopPage, state: desktopState } = await setupSessionPage(
      t,
      { width: 1440, height: 900 },
      { mobile: false, authenticated: true, cartItemCount: 2 }
    )
    await desktopPage.goto('/', { waitUntil: 'networkidle' })
    assert.equal(await desktopPage.getByTestId('mobile-bottom-tabbar').isVisible(), false)
    assert.equal(await desktopPage.getByTestId('header-account-link').isVisible(), true)
    assert.equal(await desktopPage.getByTestId('header-cart-button').isVisible(), true)
    await desktopPage.getByTestId('header-cart-button').click()
    await desktopPage.getByTestId('cart-drawer').waitFor({ state: 'visible' })
    await desktopPage.keyboard.press('Escape')
    await desktopPage.getByTestId('floating-contact-trigger').waitFor({ state: 'visible' })
    await desktopPage.getByTestId('order-help').waitFor({ state: 'visible' })
    assert.equal(desktopState.sessionProbes, 0)

    await desktopPage.goto('/account', { waitUntil: 'networkidle' })
    const desktopSidebarNav = desktopPage.getByRole('navigation', {
      name: 'Account navigation',
    })
    await desktopSidebarNav.waitFor({ state: 'visible' })
    const desktopSidebarLabels = await desktopSidebarNav
      .locator('a')
      .evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.trim()))
    assert.deepEqual(desktopSidebarLabels, [
      'Overview',
      'Products',
      'Chat History',
      'Saved Items',
      'Address Book',
      'Profile & Security',
    ])
    assert.equal(
      await desktopPage.getByTestId('mobile-me-personal-center').isVisible(),
      false
    )
    await desktopPage.getByTestId('overview-total-orders').waitFor({ state: 'visible' })

    await desktopPage.goto('/account/chat-history', { waitUntil: 'networkidle' })
    await desktopSidebarNav.waitFor({ state: 'visible' })
    assert.equal(
      await desktopPage.getByTestId('mobile-chat-contact-trigger').isVisible(),
      false
    )
    await desktopPage.getByRole('heading', { name: 'Chat History' }).waitFor({ state: 'visible' })
    await desktopPage
      .getByText('Your CAD preview is ready for review inside your account!')
      .waitFor({ state: 'visible' })

    assert.deepEqual(state.errors, [])
    assert.deepEqual(desktopState.errors, [])
  })
})
