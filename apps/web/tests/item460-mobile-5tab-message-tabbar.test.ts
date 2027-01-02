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

// Both storefront and preview now enter Chat History from unified Product Orders.
function unifiedOrder(id: string, order_no: string, mode: 'bespoke' | 'standard', jpy = false) {
  const amount = jpy ? '405' : '4050'
  return {
    id, order_no, fulfillment_mode: mode, title: 'Paid ring', status: 'active',
    created_at: '2026-12-01T00:00:00Z', currency_code: jpy ? 'jpy' : 'usd',
    minor_digits: jpy ? 0 : 2, payment_status: 'paid_in_full',
    product_total_cents: amount, grand_total_cents: amount, total_paid_cents: amount,
    balance_cents: '0', shipping_fee_cents: '0', adjustment_cents: '0',
    milestones: {}, paid_ratio_bps: 10000,
  }
}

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
      ['Home', 'Bag', 'Message Us', 'Orders', 'Me']
    )
    assert.equal(MOBILE_TABBAR_HOME_HREF, '/')
    assert.equal(MOBILE_TABBAR_BAG_HREF, '/cart')
    assert.equal(MOBILE_TABBAR_ITEMS[1]?.href, '/cart')
    assert.equal(MOBILE_TABBAR_MESSAGE_HREF, '/account/chat-history')
    assert.equal(MOBILE_TABBAR_ORDERS_HREF, '/account/orders')
    assert.equal(MOBILE_TABBAR_PRODUCTS_HREF, '/account/orders')
    assert.equal(MOBILE_TABBAR_ME_HREF, '/account')
    assert.equal(
      MOBILE_TABBAR_GOOGLE_LOGIN_HREF,
      '/account/login?next=%2Faccount%2Fchat-history'
    )
    assert.equal(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/product' as never), false)
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/checkout'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/pay'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/payit'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/preview'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/account/login'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/account/preview-orders'))
  })

  it('auto-hides on checkout/pay/payit, preview, login, checkout-resume, preview-orders, tracking, and _not-found while showing on storefront, PDP & account pages', () => {
    for (const shown of [
      '/',
      '/shop',
      '/product/moissanite-cross',
      '/PRODUCT/MOISSANITE-CROSS/',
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
      '/preview',
      '/preview/landing/drf_123',
      '/preview/category/cpd_123',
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
      resolveMobileBottomTabBarVisibility('/_not-found', '/preview/missing'),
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
    assert.equal(
      getActiveMobileTabId('/product/ring', { liveChatOpen: true }),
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
    assert.equal(shouldHideFloatingContactOnMobile('/product/ring'), true)
    assert.equal(shouldHideFloatingContactOnMobile('/checkout'), false)
    assert.equal(shouldHideOrderHelpOnMobile('/'), true)
    assert.equal(shouldHideOrderHelpOnMobile('/product/ring'), true)
    assert.equal(shouldHideOrderHelpOnMobile('/checkout'), false)

    assert.equal(shouldSimplifyMobileHeader('/', undefined, false), true)
    assert.equal(shouldSimplifyMobileHeader('/account/orders', undefined, true), false)
    assert.equal(shouldSimplifyMobileHeader('/product/ring', undefined, false), true)
    assert.equal(shouldSimplifyMobileHeader('/checkout', undefined, false), false)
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
      if (rel !== 'components/layout/MobileBottomTabBar.tsx') {
        assert.equal(
          /backdrop-blur|backdrop-filter/i.test(src),
          false,
          `${rel} must contain zero backdrop-blur / backdrop-filter`
        )
      }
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
      if (req.method === 'POST' && url.pathname === '/store/tracking/behavior') {
        req.resume()
        res.writeHead(202, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ignored: true }))
        return
      }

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
                  price: '499.00',
                  in_stock: true,
                  options: [],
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
        // next start -p 0 uses an ephemeral loopback port for the tracking BFF.
        APP_ORIGIN: `http://${host}`,
        ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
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
      orderCenterRequests: 0,
      unifiedOrdersRequests: 0,
      unifiedOrders: [unifiedOrder('pendant', 'D4U-2026-0842', 'bespoke')],
      chatMessagesCountOverride: null as null | number,
      sessionDelayMs: 0,
      sessionFailNext: false,
      cartBindDelayMs: 0,
      otpRateLimitNext: false,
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
        if (u.pathname === '/pay/api/checkout-draft' && route.request().method() === 'POST' &&
            route.request().postDataJSON().action === 'clear') {
          return route.fulfill({ json: { ok: true } })
        }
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
          if (state.sessionFailNext) {
            state.sessionFailNext = false
            return route.abort('failed')
          }
          const respond = () =>
            route.fulfill({
              json: state.authenticated
                ? { authenticated: true, customer: state.customer }
                : { authenticated: false, customer: null },
            })
          if (state.sessionDelayMs > 0) {
            setTimeout(() => void respond(), state.sessionDelayMs)
            return
          }
          return respond()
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
          if (state.otpRateLimitNext) {
            state.otpRateLimitNext = false
            return route.fulfill({
              status: 429,
              headers: { 'Retry-After': '49' },
              json: {
                code: 'RATE_LIMITED',
                message: 'Please wait before requesting another code.',
                retry_after_seconds: 49,
              },
            })
          }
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
          if (state.cartBindDelayMs > 0) {
            setTimeout(
              () => void route.fulfill({ json: { cart: mockCart } }),
              state.cartBindDelayMs
            )
            return
          }
          return route.fulfill({ json: { cart: mockCart } })
        }
        if (u.pathname === '/account/api/order-center/orders') {
          state.orderCenterRequests += 1
          return route.fulfill({
            json: {
              orders: [],
              count: 0,
              limit: 5,
              offset: 0,
              totals: [],
            },
          })
        }
        if (u.pathname === '/account/api/chat-history') {
          const igKey = 'thread_ig_alex_jewelry_20261222_00001'
          const waKey = 'thread_wa_concierge_vip_20261222_0002'
          const requestedThread = u.searchParams.get('thread')
          const selected = requestedThread === waKey ? waKey : igKey
          const manyMessages =
            state.chatMessagesCountOverride && state.chatMessagesCountOverride > 0
              ? Array.from({ length: state.chatMessagesCountOverride }, (_, idx) => ({
                  side: idx % 2 === 0 ? 'customer' : 'staff',
                  text: `Message #${idx + 1} regarding custom pendant detail`,
                  at: new Date(Date.UTC(2026, 11, 21, 10, idx)).toISOString(),
                }))
              : null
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
                manyMessages ??
                (selected === waKey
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
                    ]),
              earlier: null,
            },
          })
        }
        if (u.pathname === '/account/api/unified-orders') {
          state.unifiedOrdersRequests += 1
          const orders = state.unifiedOrders
          return route.fulfill({ json: { orders, count: orders.length, limit: 20, offset: 0 } })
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
    const onlineDot = page.getByTestId('mobile-tab-message-online-dot')
    const bagBadge = page.getByTestId('mobile-tab-bag-badge')

    await tabBar.waitFor({ state: 'visible' })
    await dock.waitFor({ state: 'visible' })
    await medallion.waitFor({ state: 'visible' })
    await onlineDot.waitFor({ state: 'visible' })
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
      '/account/orders'
    )
    assert.equal(
      (await page.getByTestId('mobile-tab-orders').textContent())?.trim(),
      'Orders'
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
        if (el === dockEl) return false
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
        dockBackdropFilter: dockStyle.backdropFilter || 'none',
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

    assert.equal(metrics.blurCount, 0, 'Only the floating pill <nav> dock may use backdrop-filter')
    assert.match(metrics.dockBackdropFilter, /blur\(12px\)/, 'Floating pill <nav> dock must apply blur(12px)')
    assert.equal(metrics.barBg, 'rgba(0, 0, 0, 0)')
    assert.match(metrics.dockBg, /^(?:rgba?\(255,\s*255,\s*255|oklab\(0\.99|oklab\(1\s)/, 'Floating pill <nav> dock must have white frosted background')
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

  it('tracks only valid Send Code attempts and one event per Google or Password click', async t => {
    const { page, state } = await setupSessionPage(t, { width: 390, height: 844 })
    await page.goto('/', { waitUntil: 'networkidle' })
    await page.getByTestId('mobile-tab-message').click()
    const email = page.getByTestId('mobile-message-email-input')
    const send = page.getByTestId('mobile-message-email-continue')
    const calls = () => page.evaluate(() =>
      ((window as Window & { dataLayer?: ArrayLike<unknown>[] }).dataLayer ?? []).map(row => Array.from(row))
    )
    const clicks = async () => (await calls()).filter(row => row[1] === 'chat_history_auth_click')
      .map(([, , raw]) => {
        const params = raw as Record<string, unknown>
        return [params.placement, params.action, params.method]
      })
    for (const value of ['', 'invalid']) {
      await email.fill(value)
      await send.click()
      assert.deepEqual(await clicks(), [])
      assert.equal(state.otpRequests.length, 0)
    }
    await email.fill('buyer@example.com')
    await send.click()
    await page.getByTestId('mobile-message-otp-input').waitFor()
    assert.equal(state.otpRequests.length, 1)
    await page.getByTestId('mobile-message-change-email').click()
    await page.getByTestId('mobile-message-switch-password').click()
    await page.getByTestId('mobile-message-password-input').fill('Secret123!')
    await page.getByTestId('mobile-message-change-email').click()
    const google = page.getByTestId('mobile-message-google-link')
    await google.evaluate(el => el.addEventListener('click', e => e.preventDefault(), { once: true }))
    await google.click()
    assert.doesNotMatch(JSON.stringify(await calls()), /buyer@example|Secret123!/)
    assert.doesNotMatch(JSON.stringify(state.trackingEvents), /chat_history_auth_click/)
    // GA4 is disabled by default. Build and run with NEXT_PUBLIC_GA4_MEASUREMENT_ID=G-TESTAUTH01.
    const enabled = process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID || (await calls()).some(row => row[0] === 'config')
    assert.deepEqual(await clicks(), enabled ? [
      ['mobile_chat_drawer', 'send_code', 'email_otp'],
      ['mobile_chat_drawer', 'password', 'password'],
      ['mobile_chat_drawer', 'google', 'google'],
    ] : [])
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
    assert.equal((await sheet.locator('h2').textContent())?.trim(), 'Message Us')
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
      placement: 'mobile_chat_drawer',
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
      'mobile_chat_drawer'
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
      placement: 'mobile_chat_drawer',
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

  it('Mobile 390x844 Logged-In Message -> Real /account/chat-history (including live session transition without reload), auto-hide routes, and Desktop 1440x900 Messages link (CartDrawer preserved)', async (t: TestContext) => {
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
        hasProductOrders: /\bProduct Orders\b/i.test(visibleText),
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
    assert.equal(mobileMeMetrics.hasProductOrders, false)
    assert.equal(mobileMeMetrics.blurCount, 0)
    assert.ok(
      mobileMeMetrics.signOutBottom <= mobileMeMetrics.tabBarTop,
      `Mobile Me Sign out bottom (${mobileMeMetrics.signOutBottom}) must sit cleanly above 5-tab bar (${mobileMeMetrics.tabBarTop})`
    )
    assert.ok(mobileMeMetrics.overflowX <= 1)
    assert.equal(await page.locator('[data-statement-video="true"]').count(), 0)
    assert.equal(await page.getByTestId('order-help').count(), 0)

    // 1b. Mobile subpage (/account/wishlist): hides redundant Personal Center top chrome on mobile (< 768px) since 5-tab bar owns navigation
    await Promise.all([
      page.waitForURL('**/account/wishlist'),
      page.getByTestId('mobile-me-link-wishlist').click(),
    ])
    assert.equal(
      await page.getByTestId('account-mobile-chrome').isVisible(),
      false,
      'Mobile /account/wishlist must hide redundant Personal Center top chrome'
    )
    assert.equal(
      await page.getByTestId('mobile-tab-me').getAttribute('data-active'),
      'true'
    )

    // The mobile Me page must not fetch desktop order summaries from either endpoint.
    assert.equal(state.unifiedOrdersRequests, 0)
    assert.equal(
      state.orderCenterRequests,
      0,
      'Mobile /account Me must not fetch hidden desktop /account/api/order-center/orders'
    )

    // 1c. Mobile Tab 4 (Orders -> /account/orders): standalone clean viewport without redundant member card/tabs
    await Promise.all([
      page.waitForURL('**/account/orders'),
      page.getByTestId('mobile-tab-orders').click(),
    ])
    assert.equal(new URL(page.url()).pathname, '/account/orders')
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
      'Mobile /account/orders must hide redundant Personal Center top chrome'
    )
    await page.getByRole('heading', { name: 'Product Orders' }).waitFor({ state: 'visible' })
    const ordersRoot = page.getByTestId('account-unified-orders-root')
    const refresh = ordersRoot.getByRole('button', { name: 'Refresh', exact: true })
    await ordersRoot.getByTestId('unified-order-card-D4U-2026-0842').waitFor({ state: 'visible' })
    const detailKeys = ['A', 'B'].map(letter => 'FS_' + letter.repeat(32))
    const paidOrder = unifiedOrder('local-piece', 'CC-80', 'standard')
    state.unifiedOrders = [...detailKeys.map(id => unifiedOrder(id, 'CD1', 'bespoke')), paidOrder]
    await refresh.click()
    for (const key of detailKeys) {
      const card = ordersRoot.getByTestId('unified-order-card-CD1').filter({
        has: page.getByTestId('toggle-unified-detail-' + key),
      })
      assert.equal(await card.getByRole('link').getAttribute('href'), '/account/orders/' + key)
      assert.match(await card.innerText(), /CD1/)
    }
    const paidCard = ordersRoot.getByTestId('unified-order-card-CC-80')
    assert.match(await paidCard.innerText(), /40\.50/)
    assert.equal(await paidCard.getByRole('link').getAttribute('href'), '/account/orders/local-piece')
    assert.equal(new URL(page.url()).pathname, '/account/orders')

    // Standard orders remain accessible without bespoke orders, including the empty state.
    state.unifiedOrders = [paidOrder]
    await refresh.click()
    await ordersRoot.getByTestId('unified-order-card-CD1').first().waitFor({ state: 'detached' })
    await paidCard.waitFor({ state: 'visible' })
    state.unifiedOrders = []
    await refresh.click()
    await ordersRoot.getByRole('heading', { name: 'No orders yet' }).waitFor({ state: 'visible' })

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
    // P1-6: Message tab exposes aria-current="page" and active visual indicator on /account/chat-history
    assert.equal(
      await page.getByTestId('mobile-tab-message').getAttribute('aria-current'),
      'page'
    )
    await page.getByTestId('mobile-tab-message-active-indicator').waitFor({ state: 'visible' })

    // 2. Mobile PDP (/product/*) renders Add to Bag CTA AND shows 5-tab bar while hiding duplicate header icons & floating contact trigger
    await page.goto('/product/test-diamond-chain', { waitUntil: 'networkidle' })
    await page.getByRole('heading', { name: '14K VVS Moissanite Cuban Chain' }).waitFor({ state: 'visible' })
    const addToBagBtn = page.getByRole('button', { name: /Add to Bag/i }).first()
    await addToBagBtn.waitFor({ state: 'visible' })
    assert.equal(await addToBagBtn.isEnabled(), true)
    await page.getByTestId('mobile-bottom-tabbar').waitFor({ state: 'visible' })
    assert.equal(await page.getByTestId('floating-contact-trigger').isVisible(), false)
    assert.equal(await page.getByTestId('header-account-link').isVisible(), false)
    assert.equal(await page.getByTestId('header-cart-button').isVisible(), false)

    await page.goto('/checkout', { waitUntil: 'networkidle' })
    assert.equal(await page.getByTestId('mobile-bottom-tabbar').count(), 0)

    // 3. Desktop (768px & 1440px) preserves account layout (TabBar hidden, 36px headings, baseline chat bubble colors, full 6-item sidebar & Overview KPI cards)
    const { page: desktopPage, state: desktopState } = await setupSessionPage(
      t,
      { width: 1440, height: 900 },
      { mobile: false, authenticated: true, cartItemCount: 2 }
    )
    await desktopPage.goto('/', { waitUntil: 'networkidle' })
    assert.equal(await desktopPage.getByTestId('mobile-bottom-tabbar').count(), 0)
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
    assert.equal(
      await desktopSidebarNav.getByRole('link', { name: 'Messages' }).getAttribute('href'),
      '/account/messages'
    )
    assert.deepEqual(desktopSidebarLabels, [
      'Overview',
      'Product Orders',
      'Messages',
      'Saved Items',
      'Address Book',
      'Profile & Security',
    ])
    assert.equal(
      await desktopPage.getByTestId('mobile-me-personal-center').isVisible(),
      false
    )
    await desktopPage.getByTestId('overview-total-orders').waitFor({ state: 'visible' })
    assert.ok(desktopState.unifiedOrdersRequests >= 1)
    assert.equal(desktopState.orderCenterRequests, 0)

    // P1-5: Verify 768px & 1440px exact 36px headings and desktop baseline Chat History bubble colors
    for (const width of [768, 1440]) {
      await desktopPage.setViewportSize({ width, height: 900 })
      await desktopPage.goto('/account/products', { waitUntil: 'networkidle' })
      const prodH1Size = await desktopPage
        .getByRole('heading', { name: 'Product Orders' })
        .evaluate((el) => getComputedStyle(el).fontSize)
      assert.equal(prodH1Size, '36px', `Products H1 at ${width}px must match baseline 36px`)

      await desktopPage.goto('/account/chat-history', { waitUntil: 'networkidle' })
      assert.equal(
        await desktopPage.getByTestId('mobile-chat-contact-trigger').isVisible(),
        false
      )
      const chatDesktopMetrics = await desktopPage.evaluate(() => {
        const h1 = document.querySelector('h1')!
        const customerBubble = document.querySelector(
          '[data-testid="chat-history-message"][data-side="customer"] > div:nth-child(2)'
        )!
        const supportBubble = document.querySelector(
          '[data-testid="chat-history-message"][data-side="staff"] > div:nth-child(2)'
        )!
        return {
          h1Size: getComputedStyle(h1).fontSize,
          customerBg: getComputedStyle(customerBubble).backgroundColor,
          supportBg: getComputedStyle(supportBubble).backgroundColor,
          supportBorderWidth: getComputedStyle(supportBubble).borderTopWidth,
        }
      })
      assert.equal(chatDesktopMetrics.h1Size, '36px')
      assert.equal(chatDesktopMetrics.customerBg, 'rgb(17, 17, 17)')
      assert.equal(chatDesktopMetrics.supportBg, 'rgb(244, 244, 244)')
      assert.equal(chatDesktopMetrics.supportBorderWidth, '0px')
    }

    assert.deepEqual(state.errors, [])
    assert.deepEqual(desktopState.errors, [])
  })

  it('P0-1 & P1-1/P1-2/P1-3/P1-6 + Short Landscape: privacy boundary 0 pushState under Clarity/d4uPixel, Clarity mask + password reset, OTP cooldown Already have a code?, async race isolation, desktop focus safety, and 667x375 chat clearance', async (t: TestContext) => {
    // 1. P0-1: Both Clarity & d4uPixel × (authenticated Message tap + guest password login) -> ZERO private pushState/replaceState before hard full-page stop+navigation
    for (const trackerKind of ['clarity', 'd4uPixel'] as const) {
      for (const loginPath of ['authenticated', 'guest_password'] as const) {
        const { page } = await setupSessionPage(
          t,
          { width: 390, height: 844 },
          { mobile: true, authenticated: loginPath === 'authenticated' }
        )
        await page.addInitScript((kind) => {
          const w = window as unknown as Record<string, unknown>
          const historyCalls: Array<{ fn: string; url: string }> = []
          const clarityCalls: unknown[][] = []
          w.__testHistoryCalls = historyCalls
          w.__testClarityCalls = clarityCalls

          const origPush = history.pushState.bind(history)
          const origReplace = history.replaceState.bind(history)
          history.pushState = function (s: unknown, u: string, url?: string | URL | null) {
            historyCalls.push({ fn: 'pushState', url: String(url ?? '') })
            return origPush(s, u, url)
          }
          history.replaceState = function (s: unknown, u: string, url?: string | URL | null) {
            historyCalls.push({ fn: 'replaceState', url: String(url ?? '') })
            return origReplace(s, u, url)
          }

          if (window.location.pathname === '/') {
            if (kind === 'clarity') {
              w.clarity = (...args: unknown[]) => {
                clarityCalls.push(args)
              }
            } else {
              w.d4uPixel = { loaded: true }
            }
          }
        }, trackerKind)

        await page.goto('/', { waitUntil: 'networkidle' })
        // Install live document marker BEFORE clicking Message: hard full-page navigation clears it
        await page.evaluate(() => {
          ;(window as unknown as Record<string, unknown>).__sameDocMarker = true
          // Record any private history call synchronously to sessionStorage so we can verify across full-page reload!
          sessionStorage.setItem('__p0_priv_hist', '[]')
          sessionStorage.setItem('__p0_clarity_calls', '[]')
          const w = window as unknown as Record<string, unknown>
          const origClarity = w.clarity as ((...args: unknown[]) => void) | undefined
          if (origClarity) {
            w.clarity = (...args: unknown[]) => {
              const cur = JSON.parse(sessionStorage.getItem('__p0_clarity_calls') || '[]')
              cur.push(args)
              sessionStorage.setItem('__p0_clarity_calls', JSON.stringify(cur))
              origClarity(...args)
            }
          }
          for (const fn of ['pushState', 'replaceState'] as const) {
            const prev = history[fn].bind(history)
            history[fn] = function (s: unknown, u: string, url?: string | URL | null) {
              const str = String(url ?? '')
              if (str.includes('/account/chat-history')) {
                const cur = JSON.parse(sessionStorage.getItem('__p0_priv_hist') || '[]')
                cur.push({ fn, url: str })
                sessionStorage.setItem('__p0_priv_hist', JSON.stringify(cur))
              }
              return prev(s, u, url)
            }
          }
        })

        if (loginPath === 'authenticated') {
          await Promise.all([
            page.waitForURL('**/account/chat-history', { waitUntil: 'load' }),
            page.getByTestId('mobile-tab-message').click(),
          ])
        } else {
          await page.getByTestId('mobile-tab-message').click()
          await page.getByTestId('mobile-message-email-input').fill('alex@example.com')
          await page.getByTestId('mobile-message-switch-password').click()
          await page.getByTestId('mobile-message-password-input').fill('StrongPass123!')
          await Promise.all([
            page.waitForURL('**/account/chat-history', { waitUntil: 'load' }),
            page.getByTestId('mobile-message-password-submit').click(),
          ])
        }
        await page.getByRole('heading', { name: 'Chat History' }).waitFor({ state: 'visible' })

        const boundaryResult = await page.evaluate(() => ({
          sameDocMarker: Boolean((window as unknown as Record<string, unknown>).__sameDocMarker),
          privateHistoryCalls: JSON.parse(sessionStorage.getItem('__p0_priv_hist') || '[]'),
          clarityCalls: JSON.parse(sessionStorage.getItem('__p0_clarity_calls') || '[]'),
        }))
        assert.equal(
          boundaryResult.sameDocMarker,
          false,
          `P0-1 (${trackerKind}/${loginPath}): must perform hard full-page reload when public tracker is active`
        )
        assert.deepEqual(
          boundaryResult.privateHistoryCalls,
          [],
          `P0-1 (${trackerKind}/${loginPath}): ZERO private pushState/replaceState allowed before hard navigation`
        )
        if (trackerKind === 'clarity') {
          assert.ok(
            boundaryResult.clarityCalls.some((c: unknown[]) => c[0] === 'stop'),
            `P0-1 (clarity/${loginPath}): clarity('stop') must fire before full-page navigation`
          )
          assert.ok(
            boundaryResult.clarityCalls.some(
              (c: unknown[]) => c[0] === 'consent' && c[1] === false
            ),
            `P0-1 (clarity/${loginPath}): clarity('consent', false) must fire before full-page navigation`
          )
        }
      }
    }

    // 2. P1-1 & P1-3: Clarity mask on auth panel, masked email summary, password reset on Change email, and 429 cooldown Already have a code? + switch-to-OTP
    const { page: guestPage, state: guestState } = await setupSessionPage(
      t,
      { width: 390, height: 844 },
      { mobile: true, authenticated: false }
    )
    await guestPage.goto('/', { waitUntil: 'networkidle' })
    assert.equal(
      await guestPage.getByTestId('mobile-tab-message').getAttribute('aria-current'),
      null
    )
    assert.equal(
      await guestPage.getByTestId('mobile-tab-message-active-indicator').count(),
      0
    )

    await guestPage.getByTestId('mobile-tab-message').click()
    await guestPage.getByTestId('mobile-message-guest-sheet').waitFor({ state: 'visible' })

    const maskPresent = await guestPage.evaluate(() => {
      const panel = document.querySelector('[data-testid="mobile-message-signin-panel"]')
      return Boolean(panel && panel.closest('[data-clarity-mask="true"]'))
    })
    assert.equal(maskPresent, true, 'P1-1: auth panel must be wrapped in data-clarity-mask="true"')

    // Password -> Show -> Change email -> new email -> Password resets to empty & type="password"
    await guestPage.getByTestId('mobile-message-email-input').fill('first@example.com')
    await guestPage.getByTestId('mobile-message-switch-password').click()
    await guestPage.getByTestId('mobile-message-password-input').fill('Secret123!')
    await guestPage.getByRole('button', { name: 'Show', exact: true }).click()
    assert.equal(
      await guestPage.getByTestId('mobile-message-password-input').getAttribute('type'),
      'text'
    )
    await guestPage.getByTestId('mobile-message-change-email').click()
    await guestPage.getByTestId('mobile-message-email-input').fill('second@example.com')
    await guestPage.getByTestId('mobile-message-switch-password').click()
    assert.equal(
      await guestPage.getByTestId('mobile-message-password-input').getAttribute('type'),
      'password'
    )
    assert.equal(
      await guestPage.getByTestId('mobile-message-password-input').inputValue(),
      ''
    )
    // Masked email displayed rather than full plaintext email
    const maskedEmailText =
      (await guestPage.getByTestId('mobile-message-masked-email').textContent())?.trim() ?? ''
    assert.equal(maskedEmailText.includes('second@example.com'), false)
    assert.match(maskedEmailText, /^se\*\*\*@example\.com$/)

    // P1-3: Send OTP -> close -> reopen -> 429 rate-limit -> Already have a code? enters OTP step & verifies;
    // also Password -> Use 6-digit email code during cooldown jumps straight to OTP with 0 blind resend!
    await guestPage.getByTestId('mobile-message-change-email').click()
    await guestPage.getByTestId('mobile-message-email-input').fill('cooldown@example.com')
    await guestPage.getByTestId('mobile-message-email-continue').click()
    await guestPage.getByTestId('mobile-message-otp-input').waitFor({ state: 'visible' })
    const otpInfoText =
      (await guestPage.getByTestId('mobile-message-auth-info').textContent()) ?? ''
    assert.equal(
      otpInfoText.includes('cooldown@example.com'),
      false,
      'P1-1: status text should not echo plaintext email'
    )
    // Switch to Password and back to OTP during cooldown -> 0 additional OTP requests!
    await guestPage.getByTestId('mobile-message-otp-use-password').click()
    await guestPage.getByTestId('mobile-message-password-use-otp').click()
    await guestPage.getByTestId('mobile-message-otp-input').waitFor({ state: 'visible' })
    assert.equal(guestState.otpRequests.length, 1)

    // Close and reopen -> fresh email hits 429 -> Already have a code? lets user enter existing 6-digit code
    await guestPage.getByTestId('mobile-message-sheet-close').click()
    await guestPage.getByTestId('mobile-message-guest-sheet').waitFor({ state: 'hidden' })
    guestState.otpRateLimitNext = true
    await guestPage.getByTestId('mobile-tab-message').click()
    await guestPage.getByTestId('mobile-message-email-input').fill('limited@example.com')
    await guestPage.getByTestId('mobile-message-email-continue').click()
    await guestPage.getByTestId('mobile-message-auth-error').waitFor({ state: 'visible' })
    await guestPage.getByTestId('mobile-message-already-have-code').click()
    await guestPage.getByTestId('mobile-message-otp-input').waitFor({ state: 'visible' })
    await guestPage.getByTestId('mobile-message-otp-input').fill('654321')
    await Promise.all([
      guestPage.waitForURL('**/account/chat-history'),
      guestPage.getByTestId('mobile-message-verify-otp').click(),
    ])
    assert.equal(guestState.otpVerifications.length, 1)
    assert.equal(guestState.otpVerifications[0]?.code, '654321')

    // 3. P1-2: Async race isolation (Message tap -> Bag -> /cart during delayed session check yields 0 popup & 0 open_contact_widget;
    //    network failure on Message tap does NOT open guest sheet and allows retry;
    //    delayed cart bind after login while user taps Bag -> /cart does NOT pull user back to /account/chat-history!)
    const { page: racePage, state: raceState } = await setupSessionPage(
      t,
      { width: 390, height: 844 },
      { mobile: true, authenticated: false, cartItemCount: 1 }
    )
    await racePage.goto('/', { waitUntil: 'networkidle' })
    // 3a. Network failure does NOT falsely show guest sheet and unlocks cleanly for retry
    raceState.sessionFailNext = true
    await racePage.getByTestId('mobile-tab-message').click()
    await racePage.waitForTimeout(200)
    assert.equal(await racePage.getByTestId('mobile-message-guest-sheet').count(), 0)
    assert.equal(
      raceState.trackingEvents.filter((e) => e.event_name === 'open_contact_widget').length,
      0
    )

    // 3b. Delayed check (400ms) cancelled when user immediately navigates to /cart via Bag
    raceState.sessionDelayMs = 400
    await racePage.getByTestId('mobile-tab-message').click()
    await Promise.all([
      racePage.waitForURL('**/cart'),
      racePage.getByTestId('mobile-tab-bag').click(),
    ])
    await racePage.waitForTimeout(550)
    assert.equal(new URL(racePage.url()).pathname, '/cart')
    assert.equal(await racePage.getByTestId('mobile-message-guest-sheet').count(), 0)
    assert.equal(
      raceState.trackingEvents.filter((e) => e.event_name === 'open_contact_widget').length,
      0
    )

    // 3c. Delayed cart bind (500ms) after password login while user navigates to /cart -> must NOT force-pull user back to /account/chat-history
    raceState.sessionDelayMs = 0
    raceState.cartBindDelayMs = 500
    await racePage.goto('/', { waitUntil: 'networkidle' })
    await racePage.getByTestId('mobile-tab-message').click()
    await racePage.getByTestId('mobile-message-email-input').fill('race@example.com')
    await racePage.getByTestId('mobile-message-switch-password').click()
    await racePage.getByTestId('mobile-message-password-input').fill('Pass1234!')
    await racePage.getByTestId('mobile-message-password-submit').click()
    await racePage.waitForTimeout(100)
    await Promise.all([
      racePage.waitForURL('**/cart'),
      racePage.getByTestId('mobile-tab-bag').click({ force: true }),
    ])
    await racePage.waitForTimeout(650)
    assert.equal(
      new URL(racePage.url()).pathname,
      '/cart',
      'P1-2: navigating to /cart during delayed cart bind must NOT force-pull user back to /account/chat-history'
    )

    // 3d. Desktop 1440x900 /customer-says Write a Review with delayed session probe + window focus must NOT abort review modal
    const { page: desktopReviewPage, state: desktopReviewState } = await setupSessionPage(
      t,
      { width: 1440, height: 900 },
      { mobile: false, authenticated: true }
    )
    desktopReviewState.sessionDelayMs = 400
    await desktopReviewPage.goto('/customer-says', { waitUntil: 'networkidle' })
    await desktopReviewPage.getByRole('button', { name: /Write a Review/i }).first().click()
    await desktopReviewPage.waitForTimeout(120)
    await desktopReviewPage.evaluate(() => window.dispatchEvent(new Event('focus')))
    await desktopReviewPage.getByRole('dialog').waitFor({ state: 'visible', timeout: 5000 })

    // 3e. P1-2 silent expiry: logged-in /account/products -> Home -> server silently expires (no local notify) -> FIRST Message tap immediately opens guest sheet
    const { page: silentExpirePage, state: silentExpireState } = await setupSessionPage(
      t,
      { width: 390, height: 844 },
      { mobile: true, authenticated: true }
    )
    await silentExpirePage.goto('/account/products', { waitUntil: 'networkidle' })
    await silentExpirePage.getByTestId('unified-order-card-D4U-2026-0842').waitFor({ state: 'visible' })
    await Promise.all([
      silentExpirePage.waitForURL((u) => u.pathname === '/'),
      silentExpirePage.getByTestId('mobile-tab-home').click(),
    ])
    silentExpireState.authenticated = false
    const openEventsBeforeExpireTap = silentExpireState.trackingEvents.filter(
      (e) => e.event_name === 'open_contact_widget'
    ).length
    await silentExpirePage.getByTestId('mobile-tab-message').click()
    await silentExpirePage
      .getByTestId('mobile-message-guest-sheet')
      .waitFor({ state: 'visible', timeout: 5000 })
    assert.equal(
      silentExpireState.trackingEvents.filter((e) => e.event_name === 'open_contact_widget').length,
      openEventsBeforeExpireTap + 1,
      'P1-2: silent session expiry must open guest sheet and fire OpenContactWidget on FIRST Message click'
    )

    // 3f. P1-2 silent account switch: logged-in /account -> Home -> server silently switches to another customer -> FIRST Message tap enters /account/chat-history respecting privacy boundary
    const { page: silentSwitchPage, state: silentSwitchState } = await setupSessionPage(
      t,
      { width: 390, height: 844 },
      { mobile: true, authenticated: true }
    )
    await silentSwitchPage.goto('/account', { waitUntil: 'networkidle' })
    await silentSwitchPage.getByTestId('mobile-me-personal-center').waitFor({ state: 'visible' })
    await Promise.all([
      silentSwitchPage.waitForURL((u) => u.pathname === '/'),
      silentSwitchPage.getByTestId('mobile-tab-home').click(),
    ])
    // Install active Clarity + privacy boundary history trap on Home before silent account switch
    await silentSwitchPage.evaluate(() => {
      ;(window as unknown as Record<string, unknown>).__sameDocBeforeSwitch = true
      sessionStorage.setItem('__p12_switch_hist', '[]')
      sessionStorage.setItem('__p12_switch_clarity', '[]')
      const w = window as unknown as Record<string, unknown>
      w.clarity = (...args: unknown[]) => {
        const cur = JSON.parse(sessionStorage.getItem('__p12_switch_clarity') || '[]')
        cur.push(args)
        sessionStorage.setItem('__p12_switch_clarity', JSON.stringify(cur))
      }
      for (const fn of ['pushState', 'replaceState'] as const) {
        const prev = history[fn].bind(history)
        history[fn] = function (s: unknown, u: string, url?: string | URL | null) {
          const str = String(url ?? '')
          if (str.includes('/account/chat-history')) {
            const cur = JSON.parse(sessionStorage.getItem('__p12_switch_hist') || '[]')
            cur.push({ fn, url: str })
            sessionStorage.setItem('__p12_switch_hist', JSON.stringify(cur))
          }
          return prev(s, u, url)
        }
      }
    })
    silentSwitchState.customer = {
      ...silentSwitchState.customer,
      id: 'cus_switched_460_r2',
      email: 'switched@example.com',
      first_name: 'Morgan',
      last_name: 'Lee',
    }
    await Promise.all([
      silentSwitchPage.waitForURL('**/account/chat-history', { waitUntil: 'load', timeout: 5000 }),
      silentSwitchPage.getByTestId('mobile-tab-message').click(),
    ])
    await silentSwitchPage.getByRole('heading', { name: 'Chat History' }).waitFor({ state: 'visible' })
    const switchBoundary = await silentSwitchPage.evaluate(() => ({
      sameDocSurvived: Boolean(
        (window as unknown as Record<string, unknown>).__sameDocBeforeSwitch
      ),
      privHist: JSON.parse(sessionStorage.getItem('__p12_switch_hist') || '[]'),
      clarityCalls: JSON.parse(sessionStorage.getItem('__p12_switch_clarity') || '[]'),
    }))
    assert.equal(switchBoundary.sameDocSurvived, false, 'P1-2+P0-1: silent account switch must hard-navigate across privacy boundary')
    assert.deepEqual(switchBoundary.privHist, [], 'P1-2+P0-1: 0 private pushState/replaceState on silent account switch')
    assert.ok(
      (switchBoundary.clarityCalls as unknown[][]).some((c) => c[0] === 'stop'),
      'P1-2+P0-1: Clarity must be stopped before hard nav on silent account switch'
    )

    // 4. Short landscape (667x375) /account/chat-history with BOTH 1 message and 35 messages:
    //    auto-scroll on mount AND manual scroll-to-bottom keep single-line last message top, bottom,
    //    text range, and (textTop + 2px) hit-test 100% inside visible transcript area above TabBar!
    for (const msgCount of [1, 35] as const) {
      const { page: landscapeChatPage, state: landscapeChatState } = await setupSessionPage(
        t,
        { width: 667, height: 375 },
        { mobile: true, authenticated: true }
      )
      landscapeChatState.chatMessagesCountOverride = msgCount
      await landscapeChatPage.goto('/account/chat-history', { waitUntil: 'networkidle' })
      await landscapeChatPage
        .getByText(`Message #${msgCount} regarding custom pendant detail`)
        .waitFor({ state: 'visible' })

      for (const phase of ['auto', 'manual'] as const) {
        const landscapeMetrics = await landscapeChatPage.evaluate((currentPhase) => {
          const box = document.querySelector('[data-testid="chat-history-transcript"]')!
          if (currentPhase === 'manual') {
            box.scrollTop = box.scrollHeight
          }
          const scrollRect = box.getBoundingClientRect()
          const msgs = Array.from(
            document.querySelectorAll('[data-testid="chat-history-message"]')
          )
          const lastMsg = msgs[msgs.length - 1]!
          const lastMsgRect = lastMsg.getBoundingClientRect()
          const barRect = document
            .querySelector('[data-testid="mobile-bottom-tabbar"]')!
            .getBoundingClientRect()
          const textParagraph = lastMsg.querySelector('p')!
          const range = document.createRange()
          range.selectNodeContents(textParagraph)
          const textRect = range.getBoundingClientRect()
          const hitEl = document.elementFromPoint(
            textRect.left + Math.min(20, textRect.width / 2),
            textRect.top + 2
          )
          return {
            windowScrollY: window.scrollY,
            scrollTopEdge: scrollRect.top,
            scrollBottomEdge: scrollRect.bottom,
            tabBarTop: barRect.top,
            lastMsgTop: lastMsgRect.top,
            lastMsgBottom: lastMsgRect.bottom,
            textTop: textRect.top,
            textBottom: textRect.bottom,
            hitInsideLastMsg: Boolean(hitEl && lastMsg.contains(hitEl)),
            hitTag: hitEl ? hitEl.tagName : null,
          }
        }, phase)

        const visibleBottom = Math.min(
          landscapeMetrics.scrollBottomEdge,
          landscapeMetrics.tabBarTop
        )
        assert.equal(landscapeMetrics.windowScrollY, 0)
        assert.ok(
          landscapeMetrics.lastMsgTop >= landscapeMetrics.scrollTopEdge,
          `667x375 (${msgCount} msgs, ${phase}) lastMsg.top (${landscapeMetrics.lastMsgTop}) must be >= scrollRect.top (${landscapeMetrics.scrollTopEdge})`
        )
        assert.ok(
          landscapeMetrics.lastMsgBottom <= visibleBottom,
          `667x375 (${msgCount} msgs, ${phase}) lastMsg.bottom (${landscapeMetrics.lastMsgBottom}) must be <= visibleBottom (${visibleBottom})`
        )
        assert.ok(
          landscapeMetrics.textTop >= landscapeMetrics.scrollTopEdge &&
            landscapeMetrics.textBottom <= visibleBottom,
          `667x375 (${msgCount} msgs, ${phase}) text range [${landscapeMetrics.textTop}, ${landscapeMetrics.textBottom}] must stay within [${landscapeMetrics.scrollTopEdge}, ${visibleBottom}]`
        )
        assert.equal(
          landscapeMetrics.hitInsideLastMsg,
          true,
          `667x375 (${msgCount} msgs, ${phase}) elementFromPoint(textTop + 2px) must hit inside last message (got ${landscapeMetrics.hitTag})`
        )
      }
    }
  })

  it('Staff preview renders read-only Live Chat and channel history without customer chrome or APIs', async (t: TestContext) => {
    const previewViewId = 'V'.repeat(43)
    const previewCode = 'C'.repeat(43)
    const previewChatPath = `/account/preview-orders/${previewViewId}/api/chat-history`
    const mediaKey = 'M'.repeat(43)
    const previewState = {
      realAccountRequests: [] as string[],
      previewOrdersRequests: 0,
      previewChatRequests: 0,
      partialHistory: false,
      mediaProbes: 0,
      errors: [] as string[],
    }
    const previewCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    t.after(() => previewCtx.close())
    const hostPage = await previewCtx.newPage()
    hostPage.on('pageerror', (err) => previewState.errors.push(`pageerror:${err.message}`))

    const previewOrigin = 'https://www.365d4u.com'
    await previewCtx.route('**/*', async (route) => {
      const u = new URL(route.request().url())
      if (u.pathname.includes('/v1/chat/')) {
        previewState.realAccountRequests.push(u.pathname)
        return route.abort()
      }
      if (u.origin === 'https://madmin.365d4u.com' && u.pathname === '/customers') {
        return route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html><body style="margin:0"><iframe id="preview-frame" src="${previewOrigin}/account/preview-orders" style="width:390px;height:844px;border:0"></iframe><script>
            window.addEventListener('message', (ev) => {
              if (ev.data && ev.data.type === 'd4u.storefront_preview.ready' && ev.data.nonce) {
                document.getElementById('preview-frame').contentWindow.postMessage({
                  type: 'd4u.storefront_preview.code',
                  nonce: ev.data.nonce,
                  code: '${previewCode}'
                }, '${previewOrigin}');
              }
            });
          </script></body></html>`,
        })
      }
      if (u.origin === previewOrigin) {
        if (u.pathname === '/account/preview-orders/exchange' && route.request().method() === 'POST') {
          return route.fulfill({
            status: 200,
            json: {
              view_id: previewViewId,
              expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
              authorized_order_kinds: ['standard', 'custom'],
              allowed_studio_orders: true,
              allowed_chat_history: true,
              customer_summary: {
                id: 'cus_preview_462',
                email: 'vip@example.com',
                first_name: 'VIP',
                last_name: 'Client',
              },
            },
          })
        }
        if (u.pathname === `/account/preview-orders/${previewViewId}/api/unified-orders`) {
          previewState.previewOrdersRequests += 1
          const orders = [
            unifiedOrder('pendant', 'D4U-2026-0842', 'bespoke'),
            unifiedOrder('local-ring', '#88', 'standard', true),
          ]
          return route.fulfill({ json: { orders, count: orders.length, limit: 20, offset: 0 } })
        }
        if (u.pathname === previewChatPath) {
          previewState.previewChatRequests += 1
          const at = '2026-12-21T16:30:00.000Z'
          assert.equal(route.request().method(), 'GET')
          const channel = u.searchParams.get('channel') ?? 'all'
          const earlier = u.searchParams.get('earlier')
          if (previewState.partialHistory) {
            return route.fulfill({ json: { channel, messages: [], earlier: null, partial: true } })
          }
          const messages = [
            { side: 'support', channel: 'instagram', at, text: 'Archive', attachment: 'image',
              media: [{ type: 'image', key: 'I'.repeat(43) }] },
            { side: 'customer', channel: 'live_chat', at, text: 'Preview only', attachment: 'video',
              media: [{ type: 'video', key: mediaKey }] },
          ]
          if (earlier) assert.equal(earlier, 'E'.repeat(43))
          return route.fulfill({ json: {
            channel,
            messages: earlier
              ? [{ side: 'support', channel: 'whatsapp', at, text: 'Older message', attachment: null, media: [] }]
              : messages.filter(m => channel === 'all' || m.channel === channel),
            earlier: !earlier && channel === 'all' ? 'E'.repeat(43) : null,
          } })
        }
        if (u.pathname === previewChatPath + '/media' && u.searchParams.get('key') === 'I'.repeat(43)) {
          return route.fulfill({ contentType: 'image/gif',
            body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64') })
        }
        if (u.pathname === previewChatPath + '/media' && u.searchParams.get('key') === mediaKey) {
          if (route.request().headers().range === 'bytes=0-0') previewState.mediaProbes += 1
          return route.fulfill({ status: 403, json: { code: 'READ_ONLY_PREVIEW_FORBIDDEN' } })
        }
        if (u.pathname.startsWith('/account/api/') || u.pathname.startsWith('/store/account/')) {
          previewState.realAccountRequests.push(u.pathname)
          return route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } })
        }
        // Proxy storefront HTML, RSC payloads, and static chunks from local production Next.js
        // so Chromium evaluates the real production https://madmin.365d4u.com -> https://www.365d4u.com CSP & handshake.
        const reqHeaders = new Headers()
        for (const [k, v] of Object.entries(route.request().headers())) {
          const lower = k.toLowerCase()
          if (lower === 'host' || lower === 'connection' || lower === 'content-length') continue
          reqHeaders.set(k, v)
        }
        const upstream = await fetch(`${origin}${u.pathname}${u.search}`, {
          method: route.request().method(),
          headers: reqHeaders,
        })
        const resHeaders: Record<string, string> = {}
        upstream.headers.forEach((v, k) => {
          const lower = k.toLowerCase()
          if (lower === 'content-encoding' || lower === 'transfer-encoding' || lower === 'content-length') return
          resHeaders[k] = v
        })
        return route.fulfill({
          status: upstream.status,
          headers: resHeaders,
          body: Buffer.from(await upstream.arrayBuffer()),
        })
      }
      return route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    })

    await hostPage.goto('https://madmin.365d4u.com/customers', { waitUntil: 'domcontentloaded' })
    const previewFrame = hostPage.frameLocator('#preview-frame')
    await previewFrame.getByTestId('unified-order-card-D4U-2026-0842').waitFor({ state: 'visible', timeout: 10_000 })
    assert.equal(await previewFrame.getByTestId('mobile-bottom-tabbar').count(), 0)
    assert.equal(await previewFrame.getByTestId('mobile-products-orders-links').count(), 0)
    assert.equal(await previewFrame.getByTestId('account-mobile-chrome').isVisible(), true)
    const previewNavLabels = await previewFrame
      .locator('[data-testid="account-mobile-chrome"] nav a')
      .evaluateAll((els) =>
        els
          .filter((el) => getComputedStyle(el).display !== 'none')
          .map((el) => (el as HTMLElement).innerText.trim())
      )
    assert.deepEqual(previewNavLabels, [
      'Overview',
      'Product Orders',
      'Messages',
      'Saved Items',
      'Address Book',
      'Profile & Security',
    ])
    const previewPaid = previewFrame.getByTestId('unified-order-card-#88')
    assert.match(await previewPaid.innerText(), /405(?!\.00)/)
    assert.equal(
      await previewPaid.getByRole('link').getAttribute('href'),
      `/account/preview-orders/${previewViewId}/orders/local-ring`
    )
    assert.deepEqual(previewState.realAccountRequests, [])
    assert.equal(previewState.previewOrdersRequests, 1)
    const previewMessagesLink = previewFrame
      .getByTestId('account-mobile-chrome')
      .getByRole('link', { name: 'Messages' })
    assert.equal(
      await previewMessagesLink.getAttribute('href'),
      `/account/preview-orders/${previewViewId}/messages`
    )
    await previewMessagesLink.click()
    await previewFrame.getByTestId('chat-transcript').getByText('Preview only').waitFor({ state: 'visible' })
    assert.equal(
      await previewFrame.locator('[data-testid="account-chat-history"] h1').textContent(),
      'Messages'
    )
    // Legacy /chat-history preview path stays 200 (zero 404 regression)
    const legacyRouteRes = await fetch(`${origin}/account/preview-orders/${previewViewId}/chat-history`)
    assert.equal(legacyRouteRes.status, 200)
    const legacyRouteHtml = await legacyRouteRes.text()
    assert.equal(legacyRouteHtml.includes('Preview page not found'), false)
    assert.equal(await previewFrame.getByTestId('account-mobile-chrome').isVisible(), true)
    assert.equal(await previewFrame.getByTestId('mobile-bottom-tabbar').count(), 0)
    assert.equal(await previewFrame.getByTestId('mobile-chat-contact-trigger').count(), 0)
    assert.equal(await previewFrame.getByTestId('mobile-chat-end-note').count(), 0)
    const chat = previewFrame.getByTestId('account-chat-history')
    assert.deepEqual(await chat.getByTestId('chat-message-channel').allTextContents(), ['Instagram'])
    assert.equal(await chat.locator('input,textarea,[contenteditable=true],form').count(), 0)
    assert.equal(await chat.getByRole('button', { name: /send|upload|edit|recall|reaction|reply/i }).count(), 0)
    assert.equal(await chat.getByTestId('chat-readonly-footer').innerText(), 'Read-only customer view')
    // A transient archive timeout must preserve the visible Instagram row and the earlier cursor.
    previewState.partialHistory = true
    await chat.getByTestId('chat-refresh-btn').click()
    await chat.getByText(/Some channel history is unavailable/).waitFor()
    assert.equal(await chat.getByText('Archive', { exact: true }).count(), 1)
    assert.equal(await chat.getByTestId('chat-empty-state').count(), 0)
    previewState.partialHistory = false
    await chat.getByTestId('chat-channel-filter-trigger').click()
    assert.equal(await chat.getByTestId('chat-channel-menu').getByRole('option').count(), 8)
    await chat.getByTestId('chat-channel-filter-trigger').click()
    await chat.getByTestId('chat-earlier-btn').press('Enter')
    await chat.getByText('Older message').waitFor()
    await chat.getByTestId('chat-media-photo-btn').click()
    await chat.getByTestId('chat-media-lightbox-img').waitFor({ state: 'visible' })
    assert.equal(await chat.getByTestId('chat-media-lightbox-img').getAttribute('src'), previewChatPath + '/media?key=' + 'I'.repeat(43))
    await chat.getByTestId('chat-media-lightbox-close').click()
    await chat.getByTestId('chat-channel-filter-trigger').click()
    await chat.getByTestId('chat-channel-live_chat').click()
    await chat.getByText('Preview only').waitFor()
    assert.equal(await chat.getByText('Archive').count(), 0)
    await chat.getByTestId('chat-refresh-btn').click()
    await chat.locator('[data-testid="chat-refresh-btn"]:enabled').waitFor()
    await chat.getByTestId('chat-media-video-play').click()
    await previewFrame.getByTestId('preview-session-expired').waitFor({ state: 'visible', timeout: 10_000 })
    assert.equal(await previewFrame.getByTestId('chat-transcript').count(), 0)
    assert.equal(await previewFrame.getByTestId('chat-media-video').count(), 0)
    assert.equal(previewState.previewChatRequests, 5)
    assert.equal(previewState.mediaProbes, 1)
    assert.deepEqual(previewState.realAccountRequests, [])
    assert.deepEqual(previewState.errors, [])
  })

  it('Mobile 390x844 Logged-In Live Chat Enabled: centered Message opens full-viewport solid drawer in-place without navigating, preserves guest sheet, avoids stacking on /account/messages, and blocks payment routes', async (t: TestContext) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      baseURL: origin,
    })
    t.after(() => context.close())
    const page = await context.newPage()

    let authenticated = true
    let liveChatEnabled = true
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(String(err)))

    await page.route('**/*', async (route) => {
      const reqUrl = route.request().url()
      const u = new URL(reqUrl)

      if (u.origin === 'https://chat.test.local') {
        if (u.pathname === '/v1/chat/bootstrap') {
          return route.fulfill({
            status: 503,
            headers: { 'access-control-allow-origin': origin },
            json: { code: 'CHAT_UNAVAILABLE' },
          })
        }
        if (u.pathname === '/v1/chat/messages') {
          return route.fulfill({
            status: 200,
            headers: { 'access-control-allow-origin': origin },
            json: {
              messages: [
                {
                  id: 'msg_mob_1',
                  channel: 'instagram',
                  direction: 'outbound',
                  senderRole: 'support',
                  senderDisplayName: '365D4U Support',
                  kind: 'text',
                  text: 'Welcome to 365D4U Support.',
                  attachments: [],
                  reactions: [],
                  context: null,
                  deliveryStatus: 'delivered',
                  occurredAt: '2026-12-26T10:00:00.000Z',
                  sequenceId: '1',
                },
              ],
              hasMore: false,
            },
          })
        }
        if (u.pathname === '/v1/chat/read') {
          return route.fulfill({
            status: 200,
            headers: { 'access-control-allow-origin': origin },
            json: { lastReadSequenceId: '1', unreadCount: 0 },
          })
        }
        if (u.pathname === '/v1/chat/stream') {
          return route.fulfill({
            status: 200,
            headers: {
              'content-type': 'text/event-stream',
              'access-control-allow-origin': origin,
            },
            body: ': ping\n\n',
          })
        }
        return route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': origin,
            'access-control-allow-headers': 'authorization, content-type, last-event-id',
            'access-control-allow-methods': 'GET, POST, OPTIONS',
          },
          body: '',
        })
      }

      if (u.origin === origin) {
        if (u.pathname === '/account/api/auth/session') {
          return route.fulfill({
            json: authenticated
              ? {
                  authenticated: true,
                  customer: {
                    id: 'cus_mob_live',
                    email: 'vip@example.com',
                    first_name: 'Alex',
                    last_name: 'VIP',
                  },
                }
              : { authenticated: false, customer: null },
          })
        }
        if (u.pathname === '/account/api/chat-session') {
          if (!authenticated) {
            return route.fulfill({ status: 401, json: { code: 'AUTH_REQUIRED' } })
          }
          if (!liveChatEnabled) {
            return route.fulfill({
              json: { enabled: false, token: null, expires_at: null, chat_api_base_url: null },
            })
          }
          return route.fulfill({
            json: {
              enabled: true,
              token: 'tok_mob_live_1',
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              chat_api_base_url: 'https://chat.test.local',
            },
          })
        }
        if (u.pathname === '/account/api/cart') {
          return route.fulfill({ json: { cart: null } })
        }
        return route.continue()
      }

      if (u.pathname.endsWith('.png') || u.pathname.endsWith('.webp')) {
        return route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
      }
      return route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    })

    // Signed-in customers choose Live Chat in the Message Us menu.
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByTestId('mobile-tab-message').waitFor({ state: 'visible' })
    await page.evaluate(() => {
      document.body.style.minHeight = '2000px'
      window.scrollTo({ top: 240, behavior: 'instant' })
    })
    const scrollBefore = await page.evaluate(() => window.scrollY)
    assert.ok(scrollBefore >= 200)

    await page.getByTestId('mobile-tab-message').click()
    await page.getByTestId('mobile-auth-message-channel-live-chat').click({ timeout: 5000 })
    const drawer = page.getByTestId('live-chat-desktop-drawer')
    await page.locator('[data-testid="live-chat-desktop-drawer"][data-motion-state="open"]').waitFor({ timeout: 10_000 })
    await page.getByTestId('omni-live-chat-drawer').waitFor({ state: 'visible' })

    await drawer.getByText('Welcome to 365D4U Support.').waitFor({ timeout: 5000 })

    // URL stays on '/' (NEVER redirected to /account/messages)
    assert.equal(new URL(page.url()).pathname, '/')
    assert.equal(
      await page.getByTestId('mobile-tab-message').getAttribute('data-active'),
      'true'
    )

    // Full-viewport opaque solid surface (0 backdrop-filter) + body scroll locked
    const drawerMetrics = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="live-chat-desktop-drawer"]')!
      const cs = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      return {
        bodyOverflow: document.body.style.overflow,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        bg: cs.backgroundColor,
        backdrop: cs.backdropFilter,
        zIndex: Number(cs.zIndex),
      }
    })
    assert.equal(drawerMetrics.bodyOverflow, 'hidden')
    assert.equal(drawerMetrics.width, 390)
    assert.ok(drawerMetrics.height >= 800)
    assert.equal(drawerMetrics.bg, 'rgb(255, 255, 255)')
    assert.equal(drawerMetrics.backdrop, 'none')
    assert.ok(drawerMetrics.zIndex >= 55)

    // Close drawer -> restores body scroll & keeps user at exact page and scroll position
    await page.getByTestId('live-chat-drawer-close').click()
    await drawer.waitFor({ state: 'hidden', timeout: 5_000 })
    assert.equal(new URL(page.url()).pathname, '/')
    assert.equal(await page.evaluate(() => document.body.style.overflow), '')
    const scrollAfter = await page.evaluate(() => window.scrollY)
    assert.ok(Math.abs(scrollAfter - scrollBefore) <= 5)

    // 2. Already on /account/messages -> tapping Message stays in place without stacking a duplicate drawer
    await page.addInitScript(() => {
      if (location.pathname !== '/account/messages') return
      Object.defineProperty(window, 'IntersectionObserver', { value: undefined })
      for (const key of ['localStorage', 'sessionStorage']) {
        Object.defineProperty(window, key, { get: () => { throw new DOMException('Blocked', 'SecurityError') } })
      }
    })
    const [read] = await Promise.all([
      page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/v1/chat/read'), { timeout: 7000 }),
      page.goto('/account/messages', { waitUntil: 'domcontentloaded' }),
    ])
    await page.getByTestId('omni-live-chat-page').waitFor({ state: 'visible', timeout: 10_000 })
    await page.getByText('Welcome to 365D4U Support.').waitFor({ timeout: 5000 })
    assert.deepEqual(read.postDataJSON(), { last_read_sequence_id: '1', client_platform: 'web' })
    await page.getByTestId('mobile-tab-message').click()
    assert.equal(await page.getByTestId('live-chat-desktop-drawer').count(), 0)
    assert.equal(new URL(page.url()).pathname, '/account/messages')

    // 3. Payment route /checkout -> drawer strictly never opens and TabBar stays hidden
    await page.goto('/checkout', { waitUntil: 'domcontentloaded' })
    assert.equal(await page.getByTestId('live-chat-desktop-drawer').count(), 0)
    assert.equal(await page.getByTestId('mobile-bottom-tabbar').count(), 0)

    // 4. Guest visitor on / -> tapping Message opens guest contact+sign-in sheet, NEVER live chat drawer
    authenticated = false
    liveChatEnabled = false
    await page.evaluate(() => window.localStorage.clear())
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByTestId('mobile-tab-message').waitFor({ state: 'visible' })
    await page.getByTestId('mobile-tab-message').click()
    await page.getByTestId('mobile-message-guest-sheet').waitFor({ state: 'visible', timeout: 10_000 })
    assert.equal(await page.getByTestId('live-chat-desktop-drawer').count(), 0)
    assert.deepEqual(errors, [])
  })

  it('Item 1166 E2E: unified Message Us event routing — mobile 375px routes hero/quote clicks to centered TabBar menu (keeping desktop widget closed), tracks once, falls back to FloatingContactWidget on /track/*, and auto-closes desktop panel on viewport shrink', async (t: TestContext) => {
    // 1. Mobile 375x812 Guest: HeroBanner & catalog_quote open centered MobileBottomTabBar sheet, desktop widget stays closed, open_contact_widget emits once
    const guestSession = await setupSessionPage(
      t,
      { width: 375, height: 812 },
      { mobile: true, authenticated: false }
    )
    await guestSession.page.goto('/', { waitUntil: 'networkidle' })
    await guestSession.page.getByTestId('mobile-tab-message').waitFor({ state: 'visible' })
    await guestSession.page.getByTestId('floating-contact-widget').waitFor({ state: 'attached' })

    // Trigger via catalog_quote custom event (exact bus contract used by ProductCard / EditorialShowcaseCard)
    const claimedGuest = await guestSession.page.evaluate(() => {
      const event = new CustomEvent('365d4u:floating-contact:open', {
        detail: { source: 'catalog_quote', clientX: 180, clientY: 420 },
        cancelable: true,
      })
      window.dispatchEvent(event)
      return event.defaultPrevented
    })
    assert.equal(claimedGuest, true)

    const guestSheet = guestSession.page.getByTestId('mobile-message-guest-sheet')
    await guestSheet.waitFor({ state: 'visible' })
    await guestSession.page.getByTestId('mobile-message-sheet-backdrop').waitFor({ state: 'visible' })
    await guestSession.page.getByTestId('mobile-message-sheet-pointer').waitFor({ state: 'visible' })
    assert.equal(
      await guestSession.page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false'
    )
    assert.equal(await guestSession.page.getByTestId('floating-contact-panel').count(), 0)

    const guestSheetBox = await guestSheet.boundingBox()
    assert.ok(guestSheetBox)
    assert.ok(
      Math.abs(guestSheetBox.x + guestSheetBox.width / 2 - 375 / 2) <= 4,
      `Expected centered guest sheet on 375px, got ${JSON.stringify(guestSheetBox)}`
    )

    await guestSession.page.waitForTimeout(150)
    const guestOpenTrackEvents = guestSession.state.trackingEvents.filter(
      (ev) => ev.event_name === 'open_contact_widget'
    )
    assert.equal(
      guestOpenTrackEvents.length,
      1,
      `Expected exactly 1 open_contact_widget event, got ${JSON.stringify(guestOpenTrackEvents)}`
    )
    assert.equal(
      (guestOpenTrackEvents[0]?.metadata as Record<string, unknown> | undefined)?.placement,
      'mobile_chat_drawer'
    )
    assert.equal(
      (guestOpenTrackEvents[0]?.metadata as Record<string, unknown> | undefined)?.action,
      'widget_open'
    )
    assert.deepEqual(guestSession.state.errors, [])

    // 1b. Mobile 375x812 Authenticated: catalog_quote with orderNo opens centered mobile-auth-message-panel with referenceOrderNo and resets on close
    const authSession = await setupSessionPage(
      t,
      { width: 375, height: 812 },
      { mobile: true, authenticated: true }
    )
    ;(authSession.state.customer as Record<string, unknown>).live_chat_eligible = false
    await authSession.page.goto('/', { waitUntil: 'networkidle' })
    await authSession.page.getByTestId('mobile-tab-message').waitFor({ state: 'visible' })
    const claimedAuth = await authSession.page.evaluate(() => {
      const event = new CustomEvent('365d4u:floating-contact:open', {
        detail: { source: 'catalog_quote', orderNo: 'D4U-2026-0842' },
        cancelable: true,
      })
      window.dispatchEvent(event)
      return event.defaultPrevented
    })
    assert.equal(claimedAuth, true)
    await authSession.page.getByTestId('mobile-auth-message-panel').waitFor({ state: 'visible' })
    await authSession.page.getByTestId('mobile-auth-message-backdrop').waitFor({ state: 'visible' })
    await authSession.page.getByTestId('mobile-auth-message-pointer').waitFor({ state: 'visible' })
    const authRefOrderText = await authSession.page
      .getByTestId('mobile-auth-message-reference-order')
      .textContent()
    assert.ok(authRefOrderText?.includes('D4U-2026-0842'))
    assert.equal(
      await authSession.page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false'
    )
    assert.equal(await authSession.page.getByTestId('floating-contact-panel').count(), 0)
    await authSession.page.waitForTimeout(150)
    const authOpenTrackEvents = authSession.state.trackingEvents.filter(
      (ev) => ev.event_name === 'open_contact_widget'
    )
    assert.equal(authOpenTrackEvents.length, 1)
    assert.equal(
      (authOpenTrackEvents[0]?.metadata as Record<string, unknown> | undefined)?.placement,
      'mobile_chat_drawer'
    )
    // Close via Escape and re-open manually -> referenceOrderNo must be cleared
    await authSession.page.keyboard.press('Escape')
    await authSession.page.getByTestId('mobile-auth-message-panel').waitFor({ state: 'hidden' })
    await authSession.page.getByTestId('mobile-tab-message').click()
    await authSession.page.getByTestId('mobile-auth-message-panel').waitFor({ state: 'visible' })
    assert.equal(await authSession.page.getByTestId('mobile-auth-message-reference-order').count(), 0)
    assert.deepEqual(authSession.state.errors, [])

    // 2. Mobile 375x812 on /track/* (TabBar hidden): FloatingContactWidget owns fallback and preserves orderNo
    await guestSession.page.goto('/track/test-mobile-fallback', { waitUntil: 'networkidle' })
    await guestSession.page.getByTestId('floating-contact-trigger').waitFor({ state: 'visible' })
    assert.equal(await guestSession.page.getByTestId('mobile-bottom-tabbar').count(), 0)

    const claimedTrack = await guestSession.page.evaluate(() => {
      const event = new CustomEvent('365d4u:floating-contact:open', {
        detail: { source: 'order_progress_track', orderNo: 'D4U-2026-0842' },
        cancelable: true,
      })
      window.dispatchEvent(event)
      return event.defaultPrevented
    })
    assert.equal(claimedTrack, true)
    await guestSession.page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    const refOrderText = await guestSession.page
      .getByTestId('floating-contact-reference-order')
      .textContent()
    assert.ok(refOrderText?.includes('D4U-2026-0842'))
    assert.equal(
      await guestSession.page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'true'
    )
    assert.deepEqual(guestSession.state.errors, [])

    // 3. Desktop 1440x900 -> open FloatingContactWidget, then shrink viewport to 393x852 -> desktop panel auto-closes
    const resizeSession = await setupSessionPage(
      t,
      { width: 1440, height: 900 },
      { mobile: false, authenticated: false }
    )
    await resizeSession.page.goto('/', { waitUntil: 'networkidle' })
    await resizeSession.page.getByTestId('floating-contact-trigger').click()
    await resizeSession.page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    assert.equal(
      await resizeSession.page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'true'
    )

    await resizeSession.page.setViewportSize({ width: 393, height: 852 })
    await resizeSession.page.getByTestId('mobile-bottom-tabbar').waitFor({ state: 'visible' })
    await resizeSession.page.getByTestId('floating-contact-panel').waitFor({ state: 'hidden' })
    assert.equal(
      await resizeSession.page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false'
    )
    assert.deepEqual(resizeSession.state.errors, [])
  })
})
