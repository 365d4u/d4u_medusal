import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { after, before, describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import {
  CONTACT_CHANNELS,
  FLOATING_CONTACT_CHANNELS,
  SITE_CONTACT_CONFIG,
  getFloatingContactLayoutMode,
  isFloatingContactListingPath,
  isFloatingContactProductPath,
  shouldShowFloatingContact,
} from '../src/content/pages/brand.ts'
import {
  DAILY_SHIPMENTS_API_PATH,
  DAILY_SHIPMENTS_UPSTREAM_PATH,
} from '../src/lib/daily-shipments.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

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

function collectSourceFiles(dir: string): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      results.push(...collectSourceFiles(full))
    } else if (/\.(ts|tsx|js|jsx|mjs|css)$/.test(entry)) {
      results.push(full)
    }
  }
  return results
}

describe('Item 244: Static single contact config, routing silence matrix & source guards', () => {
  it('exposes exact authoritative channel numbers, hrefs, and TCPA opt-in config', () => {
    assert.equal(SITE_CONTACT_CONFIG.imessageSms.displayValue, '+1 (213) 929-9329')
    assert.equal(SITE_CONTACT_CONFIG.imessageSms.href, 'sms:+12139299329')
    assert.equal(SITE_CONTACT_CONFIG.imessageSms.e164, '+12139299329')

    assert.equal(SITE_CONTACT_CONFIG.whatsapp.displayValue, '+1 (617) 309-7363')
    assert.equal(SITE_CONTACT_CONFIG.whatsapp.href, 'https://wa.me/16173097363')
    assert.equal(SITE_CONTACT_CONFIG.whatsapp.e164, '+16173097363')
    assert.equal(SITE_CONTACT_CONFIG.whatsapp.external, true)

    assert.equal(SITE_CONTACT_CONFIG.call.displayValue, '+1 (617) 309-7891')
    assert.equal(SITE_CONTACT_CONFIG.call.href, 'tel:+16173097891')
    assert.equal(SITE_CONTACT_CONFIG.call.e164, '+16173097891')

    assert.equal(SITE_CONTACT_CONFIG.smsConsent.href, '/sms-consent')
    assert.equal(SITE_CONTACT_CONFIG.smsConsent.label, 'SMS Opt-In & Consent')
    assert.equal(
      SITE_CONTACT_CONFIG.smsConsent.tcpaNotice,
      'Message & data rates may apply. Reply STOP to opt out, HELP for help.'
    )

    assert.equal(SITE_CONTACT_CONFIG.email.displayValue, 'support@custom365d.com')
    assert.equal(SITE_CONTACT_CONFIG.email.href, 'mailto:support@custom365d.com')

    assert.equal(SITE_CONTACT_CONFIG.instagram.displayValue, '@custom365d')
    assert.equal(SITE_CONTACT_CONFIG.instagram.href, 'https://instagram.com/custom365d')

    // Floating widget channels ordered: iMessage/SMS, WhatsApp, Call Us
    assert.deepEqual(
      FLOATING_CONTACT_CHANNELS.map((c) => c.href),
      ['sms:+12139299329', 'https://wa.me/16173097363', 'tel:+16173097891']
    )

    // brand.ts CONTACT_CHANNELS derived from the same single source of truth
    const byId = new Map(CONTACT_CHANNELS.map((c) => [c.id, c]))
    assert.equal(byId.get('sms')?.href, 'sms:+12139299329')
    assert.equal(byId.get('sms')?.value, '+1 (213) 929-9329')
    assert.equal(byId.get('whatsapp')?.href, 'https://wa.me/16173097363')
    assert.equal(byId.get('whatsapp')?.value, '+1 (617) 309-7363')
    assert.equal(byId.get('phone')?.href, 'tel:+16173097891')
    assert.equal(byId.get('phone')?.value, '+1 (617) 309-7891')
    assert.equal(byId.get('email')?.href, 'mailto:support@custom365d.com')
    assert.equal(byId.get('instagram')?.href, 'https://instagram.com/custom365d')
  })

  it('enforces silent route hiding and layout mode classification across storefront routes', () => {
    const silentRoutes = [
      '/checkout',
      '/checkout/order-pay/123',
      '/checkout/return?session=abc',
      '/pay',
      '/pay/tok_1',
      '/pay/inv_abc.def',
      '/payit/legacy-token',
      '/account',
      '/account/login',
      '/account/custom-orders',
      '/cart',
      '/cart?step=1',
      '',
    ]
    for (const route of silentRoutes) {
      assert.equal(
        shouldShowFloatingContact(route),
        false,
        `Floating contact must be hidden on ${route || '(empty)'}`
      )
      assert.equal(getFloatingContactLayoutMode(route), 'hidden')
    }
    assert.equal(shouldShowFloatingContact(null), false)
    assert.equal(shouldShowFloatingContact(undefined), false)

    const listingRoutes = [
      '/shop',
      '/shop?sort=newest',
      '/product-category/chain',
      '/product-category/ready-to-ship/chains',
      '/ready-to-ship',
      '/full-custom',
      '/semi-custom',
      '/search',
      '/search?q=cuban',
    ]
    for (const route of listingRoutes) {
      assert.equal(shouldShowFloatingContact(route), true, `Should show on ${route}`)
      assert.equal(isFloatingContactListingPath(route), true)
      assert.equal(isFloatingContactProductPath(route), false)
      assert.equal(getFloatingContactLayoutMode(route), 'listing')
    }

    const pdpRoutes = [
      '/product/test-chain',
      '/product/2mm-custom-name-tennis-chain?color=gold',
    ]
    for (const route of pdpRoutes) {
      assert.equal(shouldShowFloatingContact(route), true, `Should show on ${route}`)
      assert.equal(isFloatingContactProductPath(route), true)
      assert.equal(isFloatingContactListingPath(route), false)
      assert.equal(getFloatingContactLayoutMode(route), 'pdp')
    }

    const defaultRoutes = [
      '/',
      '/timeline',
      '/customer-says',
      '/about',
      '/faqs',
      '/contact',
      '/blog',
      '/sms-consent',
    ]
    for (const route of defaultRoutes) {
      assert.equal(shouldShowFloatingContact(route), true, `Should show on ${route}`)
      assert.equal(getFloatingContactLayoutMode(route), 'default')
    }
  })

  it('enforces zero backdrop-blur and zero legacy sms:+16173097363 across all apps/web/src files', () => {
    const guardedWidgetFiles = [
      'src/content/pages/contact-config.ts',
      'src/components/storefront/FloatingContactWidget.tsx',
    ]
    for (const rel of guardedWidgetFiles) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-blur/i.test(src),
        false,
        `${rel} must never introduce backdrop-blur`
      )
    }

    const allSrcFiles = collectSourceFiles(SRC_ROOT)
    assert.ok(allSrcFiles.length > 50)
    for (const file of allSrcFiles) {
      const src = readFileSync(file, 'utf8')
      const rel = path.relative(WEB_ROOT, file)
      assert.equal(
        src.includes('sms:+16173097363'),
        false,
        `Legacy SMS href sms:+16173097363 found in ${rel}`
      )
      assert.equal(
        /WhatsApp\s*\/\s*SMS\s*(?:at\s*)?\(?(\+1[\s-]?)?617-309-7363/i.test(src),
        false,
        `Stale combined WhatsApp / SMS 617-309-7363 copy found in ${rel}`
      )
    }
  })
})

describe('Item 244: Production Next.js & Playwright Chromium floating contact regression', () => {
  const host = '127.0.0.1'
  const baseNowMs = Date.UTC(2026, 11, 15, 16, 0, 0)
  const validImgBase = 'https://media.example.invalid/item244'

  const syntheticShipments = Array.from({ length: 5 }, (_, idx) => {
    const num = String(idx + 1).padStart(3, '0')
    return {
      record_id: `rec_item244_${num}`,
      fields: {
        产品编号: [{ text: `ORDER-${num}` }],
        邮箱: { value: [{ text: `client${num}@example.test` }] },
        时间: baseNowMs - (idx + 1) * 1_800_000,
        每日出货素材: [
          { type: 'image', media_url: `${validImgBase}/order-${num}.jpg` },
        ],
      },
    }
  })

  const canonicalProductDetail = {
    product: {
      id: 'prod_item244_1',
      handle: 'test-chain',
      title: '2mm Custom Name Tennis Chain',
      subtitle: 'Hand-set VVS Moissanite',
      description: [
        'Hand-set VVS moissanite custom name tennis chain crafted in solid sterling silver or 14K gold with precision box clasp and insured worldwide shipping.',
        'Each link is individually inspected under studio magnification and paired with GRA-verified VVS moissanite stones for continuous light dispersion.',
        'Every commission includes 2D design sketches, 3D CAD wax rendering confirmation, weekly studio production updates, and diamond tester verification video prior to insured dispatch.',
        'Backed by our 1.5-year free atelier warranty covering stone tightness, clasp alignment, and professional ultrasonic refinishing.',
      ].join('\n\n'),
      from_price: '290.00',
      requires_quote: false,
      sales_channel_id: 'sc_item244',
      region_id: 'reg_item244_usd',
      currency_code: 'usd',
      is_ready_to_ship: true,
      thumbnail: `${validImgBase}/pdp-1.jpg`,
      images: [`${validImgBase}/pdp-1.jpg`, `${validImgBase}/pdp-2.jpg`],
      categories: [{ id: 'cat_chains', handle: 'chain', name: 'Chains' }],
      tags: [],
      options: [
        { id: 'opt_mat', title: 'Material', values: ['S925 Silver'] },
        { id: 'opt_len', title: 'Length', values: ['18 inch'] },
      ],
      variants: [
        {
          id: 'var_item244_1',
          title: 'S925 Silver / 18 inch',
          sku: 'WP-244001',
          price: '290.00',
          compare_at_price: '340.00',
          in_stock: true,
          options: [
            { option_id: 'opt_mat', value: 'S925 Silver' },
            { option_id: 'opt_len', value: '18 inch' },
          ],
        },
      ],
    },
    region: {
      id: 'reg_item244_usd',
      currency_code: 'usd',
    },
  }

  const medusa = createServer((req, res) => {
    const url = req.url ?? '/'
    const pathname = url.split('?', 1)[0] ?? '/'
    if (url === DAILY_SHIPMENTS_UPSTREAM_PATH || pathname === DAILY_SHIPMENTS_UPSTREAM_PATH) {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ data: { data: { items: syntheticShipments } } }))
      return
    }
    if (pathname === '/store/catalog/context') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          region_id: 'reg_item244_usd',
          sales_channel_id: 'sc_item244',
          currency_code: 'usd',
        })
      )
      return
    }
    if (pathname === '/store/catalog/products/test-chain') {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(canonicalProductDetail))
      return
    }
    if (pathname === '/store/catalog/products' || pathname.startsWith('/store/products')) {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(
          JSON.stringify({
            products: [canonicalProductDetail.product],
            count: 1,
            region: canonicalProductDetail.region,
          })
        )
      return
    }
    if (pathname.startsWith('/store/product-categories')) {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ product_categories: [], count: 0 }))
      return
    }
    if (pathname.startsWith('/store/payment-cards/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          card_no: 'CARD-TEST-244',
          status: 'pending',
          currency_code: 'usd',
          total_amount_cents: 10000,
          remaining_amount_cents: 10000,
          orders: [],
          payment_methods: [],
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
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item244',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item244',
      STOREFRONT_COOKIE_SECRET: 'local-item244-browser-tests-cookie-secret-only',
      GOOGLE_OAUTH_CLIENT_ID: '',
      NEXT_PUBLIC_GOOGLE_CLIENT_ID: '',
    }

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM244_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item244-'))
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
        const url = log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
        if (url && log.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(url)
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
    if (workspace) await rm(workspace, { recursive: true, force: true })
  })

  async function openPage(
    t: TestContext,
    viewport: { width: number; height: number },
    options: { mobile?: boolean; useFakeClock?: boolean } = {}
  ): Promise<Page> {
    const mobile = options.mobile ?? viewport.width < 768
    const page = await browser.newPage({
      baseURL: origin,
      viewport,
      isMobile: mobile,
      hasTouch: mobile,
    })
    page.setDefaultTimeout(8000)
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
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin === origin) {
        if (url.pathname === '/account/api/cart') {
          return route.fulfill({ json: { cart: null } })
        }
        if (
          url.pathname === '/account/api/profile' ||
          url.pathname === '/account/api/auth/session' ||
          url.pathname === '/account/api/addresses' ||
          url.pathname === '/account/api/wishlist'
        ) {
          return route.fulfill({
            json: { authenticated: false, customer: null, addresses: [], items: [] },
          })
        }
        if (
          url.pathname.startsWith('/api/tracking') ||
          url.pathname.startsWith('/account/api/tracking')
        ) {
          return route.fulfill({ json: { ok: true, accepted: 0 } })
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
        return route.continue()
      }
      if (url.pathname.startsWith('/store/payment-cards/')) {
        return route.fulfill({
          json: {
            card_no: 'CARD-TEST-244',
            status: 'pending',
            currency_code: 'usd',
            total_amount_cents: 10000,
            remaining_amount_cents: 10000,
            orders: [],
            payment_methods: [],
          },
        })
      }
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#f3f2ee"/></svg>',
      })
    })
    if (options.useFakeClock) {
      await page.clock.install({ time: new Date(baseNowMs) })
    }
    return page
  }

  async function assertZeroOverflow(page: Page, label: string) {
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    assert.ok(
      overflow.scrollWidth <= overflow.innerWidth + 1,
      `Horizontal overflow on ${label}: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`
    )
  }

  it('renders collapsed on desktop home, expands with all 3 channels + Opt-in link, never overlaps DailyShipmentsToast, and supports Esc & outside-click focus return', async (t) => {
    const page = await openPage(
      t,
      { width: 1440, height: 900 },
      { mobile: false, useFakeClock: true }
    )

    const shipmentsResp = page.waitForResponse(origin + DAILY_SHIPMENTS_API_PATH)
    await page.goto('/')
    await shipmentsResp
    await page.clock.fastForward(2600)

    const toastCard = page.getByTestId('daily-shipments-toast-card')
    await toastCard.waitFor()

    const widget = page.getByTestId('floating-contact-widget')
    const trigger = page.getByTestId('floating-contact-trigger')
    await trigger.waitFor()

    // Collapsed by default
    assert.equal(await widget.getAttribute('data-open'), 'false')
    assert.equal(await page.getByTestId('floating-contact-panel').count(), 0)

    const toastBox = await toastCard.boundingBox()
    const collapsedTriggerBox = await trigger.boundingBox()
    assert.ok(toastBox && collapsedTriggerBox)
    assert.equal(
      boxesIntersect(toastBox, collapsedTriggerBox),
      false,
      'Collapsed floating contact trigger must not overlap DailyShipmentsToast'
    )

    // Expand panel
    await trigger.click()
    const panel = page.getByTestId('floating-contact-panel')
    await panel.waitFor()
    assert.equal(await widget.getAttribute('data-open'), 'true')

    // Auto-focus moved to close button
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-close'
    )

    // Verify all 3 channels + Opt-in link & TCPA disclosure
    const smsLink = page.getByTestId('floating-contact-channel-sms')
    const waLink = page.getByTestId('floating-contact-channel-whatsapp')
    const callLink = page.getByTestId('floating-contact-channel-phone')
    const consentLink = page.getByTestId('floating-contact-sms-consent')
    const tcpaNotice = page.getByTestId('floating-contact-tcpa-notice')

    assert.equal(await smsLink.getAttribute('href'), 'sms:+12139299329')
    assert.match((await smsLink.textContent()) ?? '', /iMessage \/ SMS/)
    assert.match((await smsLink.textContent()) ?? '', /\+1 \(213\) 929-9329/)

    assert.equal(await waLink.getAttribute('href'), 'https://wa.me/16173097363')
    assert.equal(await waLink.getAttribute('target'), '_blank')
    assert.match((await waLink.textContent()) ?? '', /WhatsApp/)
    assert.match((await waLink.textContent()) ?? '', /\+1 \(617\) 309-7363/)

    assert.equal(await callLink.getAttribute('href'), 'tel:+16173097891')
    assert.match((await callLink.textContent()) ?? '', /Call Us/)
    assert.match((await callLink.textContent()) ?? '', /\+1 \(617\) 309-7891/)

    assert.equal(await consentLink.getAttribute('href'), '/sms-consent')
    assert.match((await consentLink.textContent()) ?? '', /SMS Opt-In & Consent/)
    assert.equal(
      (await tcpaNotice.textContent())?.trim(),
      'Message & data rates may apply. Reply STOP to opt out, HELP for help.'
    )

    // Zero backdrop-blur verified in live computed styles
    const backdropFilters = await page.evaluate(() => {
      const p = document.querySelector('[data-testid="floating-contact-panel"]')
      const b = document.querySelector('[data-testid="floating-contact-trigger"]')
      return {
        panel: p ? getComputedStyle(p).backdropFilter : 'missing',
        trigger: b ? getComputedStyle(b).backdropFilter : 'missing',
      }
    })
    assert.equal(backdropFilters.panel, 'none')
    assert.equal(backdropFilters.trigger, 'none')

    // Zero coordinate overlap between expanded contact card & bottom-left DailyShipmentsToast
    const panelBox = await panel.boundingBox()
    assert.ok(panelBox)
    assert.equal(
      boxesIntersect(toastBox, panelBox),
      false,
      `Expanded contact panel ${JSON.stringify(panelBox)} must not overlap DailyShipmentsToast ${JSON.stringify(toastBox)}`
    )
    await assertZeroOverflow(page, 'desktop / expanded')

    if (process.env.ITEM244_LOG_COORDS === '1') {
      console.log(
        '[ITEM244_COORDS] desktop /',
        JSON.stringify({ toastBox, collapsedTriggerBox, panelBox })
      )
    }

    // Optional visual verification screenshot when ITEM244_SCREENSHOT_PATH is provided
    if (process.env.ITEM244_SCREENSHOT_PATH) {
      await mkdir(path.dirname(process.env.ITEM244_SCREENSHOT_PATH), {
        recursive: true,
      })
      await page.screenshot({
        path: process.env.ITEM244_SCREENSHOT_PATH,
        fullPage: false,
      })
    }

    // Esc closes contact panel, keeps DailyShipmentsToast open, and restores focus to trigger
    await page.keyboard.press('Escape')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
    assert.equal(await toastCard.isVisible(), true)
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-trigger'
    )

    // Click outside closes panel and restores focus to trigger
    await trigger.click()
    await panel.waitFor()
    await page.mouse.click(120, 260)
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-trigger'
    )

    // Clicking SMS Opt-In & Consent navigates to /sms-consent and collapses widget
    await trigger.click()
    await panel.waitFor()
    await Promise.all([
      page.waitForURL('**/sms-consent'),
      consentLink.click(),
    ])
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
  })

  it('maintains zero overlap with bottom-center Filter & Sort pill on mobile /shop at 360x800 and 390x844', async (t) => {
    for (const vp of [
      { width: 360, height: 800 },
      { width: 390, height: 844 },
    ]) {
      const page = await openPage(t, vp, { mobile: true })
      await page.goto('/shop')

      const filterBtn = page.locator('[data-waterfall-floating-filter="true"]')
      const trigger = page.getByTestId('floating-contact-trigger')
      await filterBtn.waitFor()
      await trigger.waitFor()

      const filterBox = await filterBtn.boundingBox()
      const triggerBox = await trigger.boundingBox()
      assert.ok(filterBox && triggerBox)

      assert.equal(
        boxesIntersect(triggerBox, filterBox),
        false,
        `Mobile ${vp.width}x${vp.height} /shop trigger ${JSON.stringify(triggerBox)} overlapped Filter & Sort ${JSON.stringify(filterBox)}`
      )
      assert.ok(
        triggerBox.y + triggerBox.height <= filterBox.y,
        `Mobile ${vp.width}x${vp.height} /shop trigger bottom (${triggerBox.y + triggerBox.height}) should clear Filter & Sort top (${filterBox.y})`
      )

      // Expanded panel also clears Filter & Sort pill and fits viewport with zero overflow
      await trigger.click()
      const panel = page.getByTestId('floating-contact-panel')
      await panel.waitFor()
      const panelBox = await panel.boundingBox()
      assert.ok(panelBox)
      assert.equal(
        boxesIntersect(panelBox, filterBox),
        false,
        `Mobile ${vp.width}x${vp.height} /shop expanded panel overlapped Filter & Sort`
      )
      if (process.env.ITEM244_LOG_COORDS === '1') {
        console.log(
          `[ITEM244_COORDS] mobile ${vp.width}x${vp.height} /shop`,
          JSON.stringify({ filterBox, triggerBox, panelBox })
        )
      }
      await assertZeroOverflow(page, `mobile ${vp.width}x${vp.height} /shop`)
    }
  })

  it('lifts cleanly above the mobile PDP sticky bar on /product/test-chain at 390x844 with zero overlap', async (t) => {
    const page = await openPage(t, { width: 390, height: 844 }, { mobile: true })
    await page.goto('/product/test-chain')

    const trigger = page.getByTestId('floating-contact-trigger')
    await trigger.waitFor()

    // Ensure enough scroll room below the buy box so scrolling past the primary CTA
    // activates the mobile sticky purchase bar before reaching the footer
    await page.evaluate(() => {
      const footer = document.querySelector('footer')
      if (footer) {
        const spacer = document.createElement('div')
        spacer.style.height = '1400px'
        footer.parentElement?.insertBefore(spacer, footer)
      }
      const addToBagBtn = Array.from(document.querySelectorAll('button')).find(
        (btn) => /add to bag/i.test(btn.textContent ?? '')
      )
      const targetY = addToBagBtn
        ? Math.ceil(addToBagBtn.getBoundingClientRect().bottom + window.scrollY + 120)
        : 900
      window.scrollTo(0, targetY)
      window.dispatchEvent(new Event('scroll'))
    })
    const stickyBar = page.locator(
      '[data-pdp-sticky-bar="true"][data-pdp-sticky-visible="true"]'
    )
    await stickyBar.waitFor()
    // Wait for slide transition to settle
    await page.waitForTimeout(350)

    const stickyBox = await stickyBar.boundingBox()
    const triggerBox = await trigger.boundingBox()
    assert.ok(stickyBox && triggerBox)

    assert.equal(
      boxesIntersect(triggerBox, stickyBox),
      false,
      `Mobile PDP trigger ${JSON.stringify(triggerBox)} overlapped sticky bar ${JSON.stringify(stickyBox)}`
    )
    assert.ok(
      triggerBox.y + triggerBox.height <= stickyBox.y,
      `Mobile PDP trigger bottom (${triggerBox.y + triggerBox.height}) must sit above sticky bar top (${stickyBox.y})`
    )

    if (process.env.ITEM244_LOG_COORDS === '1') {
      console.log(
        '[ITEM244_COORDS] mobile 390x844 /product/test-chain',
        JSON.stringify({ stickyBox, triggerBox })
      )
    }

    await assertZeroOverflow(page, 'mobile 390x844 /product/test-chain')
  })

  it('strictly omits the floating contact widget on /checkout, /cart, /account/login, and /pay/test-token', async (t) => {
    const silentRoutes = ['/checkout', '/cart', '/account/login', '/pay/test-token']

    for (const vp of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      const page = await openPage(t, vp, { mobile: vp.width < 768 })
      for (const route of silentRoutes) {
        await page.goto(route)
        assert.equal(
          await page.getByTestId('floating-contact-widget').count(),
          0,
          `Floating contact widget must not render on ${route} at ${vp.width}x${vp.height}`
        )
      }
    }
  })

  it('displays unified numbers on /contact and updates SiteHeader SMS/Phone links to single source of truth', async (t) => {
    const page = await openPage(t, { width: 1440, height: 900 }, { mobile: false })
    await page.goto('/contact')

    const bodyText = (await page.locator('main').textContent()) ?? ''
    assert.match(bodyText, /\+1 \(213\) 929-9329/)
    assert.match(bodyText, /\+1 \(617\) 309-7363/)
    assert.match(bodyText, /\+1 \(617\) 309-7891/)
    assert.match(bodyText, /support@custom365d\.com/)
    assert.match(bodyText, /@custom365d/)

    assert.ok((await page.locator('a[href="sms:+12139299329"]').count()) >= 1)
    assert.ok((await page.locator('a[href="https://wa.me/16173097363"]').count()) >= 1)
    assert.ok((await page.locator('a[href="tel:+16173097891"]').count()) >= 1)
    assert.ok((await page.locator('a[href="/sms-consent"]').count()) >= 1)
    assert.equal(await page.locator('a[href="sms:+16173097363"]').count(), 0)

    // Open SiteHeader contact dropdown via hover and verify unified SMS & Call links
    const headerContactBtn = page.locator('header button[aria-label="Contact 365D4U"]')
    await headerContactBtn.hover()
    await page.locator('header a[href="sms:+12139299329"]').waitFor()
    assert.equal(
      await page.locator('header a[href="sms:+12139299329"]').count(),
      1
    )
    assert.equal(
      await page.locator('header a[href="tel:+16173097891"]').count(),
      1
    )
    assert.equal(
      await page.locator('header a[href="sms:+16173097363"]').count(),
      0
    )

    await assertZeroOverflow(page, 'desktop /contact')
  })
})
