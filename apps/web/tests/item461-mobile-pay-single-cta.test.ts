import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { join, resolve } from 'node:path'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { chromium, type Browser, type Page } from 'playwright'

const WEB_ROOT = resolve(import.meta.dirname, '..')
const HOST = '127.0.0.1'
const SHOP = 'shop.example.test'

const CARD_TOKEN = 'tok_item461_afterpay_100'
const INVOICE_TOKEN = 'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-'
const PAYIT_KEY = 'wc_order_F2ab7F2ab71Zz'

const NON_SANDBOX_CARD_POLICY = {
  ocean_sandbox: false,
  ocean_threshold_cents: 100000,
  ocean_currency: 'usd',
  applepay_enabled: true,
  applepay_hosted: true,
  installment_currencies: ['usd'],
  installment_countries: ['US'],
  ocean_embedded: { enabled: true, applepay_enabled: true, sandbox: false },
  methods: {
    paypal_ppcp: { enabled: true },
    ocean_card: { enabled: true },
    ocean_applepay: { enabled: true },
    klarna: { enabled: true },
    afterpay: { enabled: true },
  },
}

async function listen(server: Server): Promise<number> {
  server.listen(0, HOST)
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  return addr.port
}

async function assertSingleVisiblePayCta(
  page: Page,
  opts: {
    prefix: 'card' | 'invoice' | 'checkout'
    expectedLabel: string
    mobile: boolean
    checkAriaCount?: boolean
  }
) {
  const { prefix, expectedLabel, mobile, checkAriaCount = true } = opts
  const inlineBtn = page.getByTestId(`${prefix}-pay-button`)
  const mobileBar = page.getByTestId(`${prefix}-mobile-sticky-bar`)
  const mobileBtn = page.getByTestId(`${prefix}-mobile-pay-button`)

  assert.equal(await inlineBtn.count(), 1, `${prefix}: inline button should stay mounted`)
  assert.equal(await mobileBar.count(), 1, `${prefix}: mobile bar should stay mounted`)
  assert.equal(await mobileBtn.count(), 1, `${prefix}: mobile button should stay mounted`)

  assert.equal(
    await inlineBtn.isVisible(),
    !mobile,
    `${prefix}: inline button visibility mismatch (mobile=${mobile})`
  )
  assert.equal(
    await mobileBar.isVisible(),
    mobile,
    `${prefix}: mobile sticky bar visibility mismatch (mobile=${mobile})`
  )
  assert.equal(
    await mobileBtn.isVisible(),
    mobile,
    `${prefix}: mobile button visibility mismatch (mobile=${mobile})`
  )

  const activeBtn = mobile ? mobileBtn : inlineBtn
  assert.equal((await activeBtn.innerText()).trim(), expectedLabel)

  const metrics = await page.evaluate((p) => {
    const visibleSubmitButtons = Array.from(
      document.querySelectorAll(
        `[data-testid="${p}-pay-button"], [data-testid="${p}-mobile-pay-button"]`
      )
    ).filter((el) => {
      const style = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        rect.width > 0 &&
        rect.height > 0
      )
    })
    const bar = document.querySelector(`[data-testid="${p}-mobile-sticky-bar"]`) as HTMLElement | null
    const barStyle = bar ? getComputedStyle(bar) : null
    const barRect = bar ? bar.getBoundingClientRect() : null
    const btn = document.querySelector(`[data-testid="${p}-mobile-pay-button"]`) as HTMLElement | null
    const btnRect = btn ? btn.getBoundingClientRect() : null
    let hitInsideMobileBtn = false
    if (btn && btnRect && btnRect.width > 0 && btnRect.height > 0) {
      const hit = document.elementFromPoint(
        btnRect.left + btnRect.width / 2,
        btnRect.top + btnRect.height / 2
      )
      hitInsideMobileBtn = Boolean(hit && (hit === btn || btn.contains(hit)))
    }
    return {
      visibleSubmitCount: visibleSubmitButtons.length,
      visibleSubmitIds: visibleSubmitButtons.map((el) => el.getAttribute('data-testid')),
      backdropFilter: barStyle?.backdropFilter ?? 'none',
      webkitBackdropFilter:
        (barStyle as (CSSStyleDeclaration & { webkitBackdropFilter?: string }) | null)
          ?.webkitBackdropFilter ?? 'none',
      barBottomDelta: barRect ? Math.abs(barRect.bottom - window.innerHeight) : null,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      hitInsideMobileBtn,
    }
  }, prefix)

  assert.equal(
    metrics.visibleSubmitCount,
    1,
    `${prefix}: expected exactly 1 visible submit CTA, got ${JSON.stringify(metrics.visibleSubmitIds)}`
  )
  assert.deepEqual(metrics.visibleSubmitIds, [
    mobile ? `${prefix}-mobile-pay-button` : `${prefix}-pay-button`,
  ])
  assert.equal(metrics.overflowX, false, `${prefix}: horizontal overflow detected`)

  if (mobile) {
    assert.equal(metrics.backdropFilter, 'none', `${prefix}: backdropFilter must be none`)
    assert.ok(
      metrics.webkitBackdropFilter === 'none' || metrics.webkitBackdropFilter === '',
      `${prefix}: webkitBackdropFilter must be none, got ${metrics.webkitBackdropFilter}`
    )
    assert.ok(
      metrics.barBottomDelta !== null && metrics.barBottomDelta <= 1,
      `${prefix}: sticky bar must be anchored to viewport bottom (delta=${metrics.barBottomDelta})`
    )
    assert.equal(
      metrics.hitInsideMobileBtn,
      true,
      `${prefix}: mobile pay button must be unobstructed and hit-testable`
    )
  }

  if (checkAriaCount) {
    assert.equal(
      await page.getByRole('button', { name: expectedLabel }).count(),
      1,
      `${prefix}: accessible role button count for "${expectedLabel}" must be exactly 1`
    )
  }
}

describe('Item 461: Mutual exclusion of inline & mobile sticky Pay CTA across /pay card, /pay invoice (/payit), and /checkout', () => {
  let nextProc: ChildProcess | undefined
  let workspace: string | undefined
  let medusaServer: Server
  let origin = ''
  let browser: Browser
  let page: Page

  let currentCard: Record<string, unknown> = {}
  let currentInvoice: Record<string, unknown> = {}
  let invoiceSessionReply: Record<string, unknown> | null = null

  before(async () => {
    medusaServer = createServer(async (req, res) => {
      const url = req.url || '/'
      const method = req.method || 'GET'
      let raw = ''
      for await (const chunk of req) raw += chunk

      res.setHeader('Content-Type', 'application/json')
      if (url === '/store/invoices/200005' && method === 'GET') {
        res.end(JSON.stringify({ invoice: { payment_path: `/pay/${INVOICE_TOKEN}` } }))
        return
      }
      if (url === `/store/invoices/by-token/${INVOICE_TOKEN}` && method === 'GET') {
        res.end(JSON.stringify({ invoice: currentInvoice }))
        return
      }
      if (url === `/store/invoices/by-token/${INVOICE_TOKEN}/method` && method === 'POST') {
        const body = raw ? (JSON.parse(raw) as { provider_id?: string }) : {}
        const prevChoice = (currentInvoice.payment_choice as { version?: number } | undefined) ?? {}
        currentInvoice = {
          ...currentInvoice,
          payment_choice: {
            provider_id: body.provider_id ?? 'pp_oceanpayment-klarna_oceanpayment',
            version: (prevChoice.version ?? 1) + 1,
          },
        }
        res.end(JSON.stringify({ invoice: currentInvoice }))
        return
      }
      if (url === `/store/invoices/by-token/${INVOICE_TOKEN}/payment` && method === 'POST') {
        if (invoiceSessionReply) {
          res.end(JSON.stringify(invoiceSessionReply))
          return
        }
      }
      if (url === `/store/payment-cards/${CARD_TOKEN}` && method === 'GET') {
        res.end(JSON.stringify(currentCard))
        return
      }
      res.writeHead(404).end('{}')
    })

    const backend = `http://${HOST}:${await listen(medusaServer)}`
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      TRUST_CF_CONNECTING_IP: 'false',
      APP_ORIGIN: 'https://' + SHOP,
      NEXT_PUBLIC_SITE_URL: 'https://' + SHOP,
      MEDUSA_BACKEND_URL: backend,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backend,
      MEDUSA_PUBLISHABLE_KEY: 'pk_item461_test',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_item461_test',
    }
    const cli = join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM461_USE_BUILD !== '1') {
      workspace = await mkdtemp(join(WEB_ROOT, '.item461-'))
      cwd = join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(resolve(WEB_ROOT, '../../packages'), join(workspace, 'packages'), 'dir')
      for (const file of ['src', 'public', 'package.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json']) {
        await cp(join(WEB_ROOT, file), join(cwd, file), { recursive: true })
      }
      const build = spawn(process.execPath, [cli, 'build'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      for (const s of [build.stdout, build.stderr]) s.on('data', (c) => { out += c })
      assert.equal((await once(build, 'close'))[0], 0, out.slice(-4000))
    }

    const probe = createServer()
    const port = await listen(probe)
    origin = `http://${HOST}:${port}`
    await new Promise<void>((r) => probe.close(() => r()))

    nextProc = spawn(process.execPath, [cli, 'start', '-H', HOST, '-p', String(port)], { cwd, env })
    await new Promise<void>((resolveReady, rejectReady) => {
      let out = ''
      const timer = setTimeout(() => rejectReady(new Error(out)), 20000)
      nextProc!.once('exit', () => { clearTimeout(timer); rejectReady(new Error(out)) })
      nextProc!.stderr!.on('data', (d) => { out += d })
      nextProc!.stdout!.on('data', (d) => {
        out += d
        if (out.includes('Ready in')) {
          clearTimeout(timer)
          resolveReady()
        }
      })
    })
    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    if (nextProc?.pid && nextProc.exitCode == null) {
      const done = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      await done
    }
    medusaServer?.closeAllConnections()
    medusaServer?.close()
    if (workspace) await rm(workspace, { recursive: true, force: true })
  })

  beforeEach(async () => {
    invoiceSessionReply = null
    page = await browser.newPage({
      baseURL: origin,
      hasTouch: true,
      reducedMotion: 'reduce',
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: { 'X-Real-IP': '203.0.113.45' },
    })
    page.setDefaultTimeout(7000)
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.pathname === `/store/payment-cards/${CARD_TOKEN}`) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify(currentCard),
        })
      }
      if (url.origin !== origin) return route.abort()
      if (url.pathname.startsWith('/vendor/oceanpayment-')) {
        return route.fulfill({
          contentType: 'application/javascript',
          body: `window.onePageApplePay = window.Oceanpayment = {
            init() {
              const el = document.getElementById('oceanpayment-element');
              if (!el) return;
              const frame = document.createElement('iframe');
              frame.id = 'oceanpayment-iframe-card';
              frame.srcdoc = '<input aria-label="Test card" />';
              el.replaceChildren(frame);
            },
            checkout() {}
          };`,
        })
      }
      return route.continue()
    })
  })

  afterEach(async () => {
    await page?.close()
  })

  it('/pay/[token] payment card (Afterpay $100.00): strictly 1 visible Pay CTA across 390/768/1023 vs 1024/1280 and scroll positions, with zero backdrop-filter', async () => {
    currentCard = {
      card_no: 'CC-461-AFTERPAY',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'a***@example.com',
      currency_code: 'usd',
      total_amount_cents: 10000,
      suggested_total_cents: 10000,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      ocean_over_limit: false,
      ocean_exempt: false,
      payment_policy: NON_SANDBOX_CARD_POLICY,
      items: [
        {
          item_type: 'custom_order',
          target_type: 'custom_draft',
          item_kind: 'new_draft_deposit',
          custom_order_id: 'co_461_1',
          custom_order_no: 'CO-2026-4610',
          label: 'Custom Bespoke Design Deposit',
          amount_cents: 10000,
          suggested_amount_cents: 10000,
          allow_customer_deselect: false,
          allow_amount_edit: false,
        },
      ],
      receipt: null,
    }

    await page.goto(`/pay/${CARD_TOKEN}`)
    await page.getByTestId('card-open-checkout').waitFor()
    const afterpayRadio = page.getByTestId('card-payment-method-afterpay')
    await afterpayRadio.waitFor()
    await afterpayRadio.click()

    await page
      .getByText('Continue with Afterpay to view your payment options.', { exact: true })
      .waitFor()
    await page.getByText(/By proceeding with your purchase/).waitFor()

    for (const [width, height, mobile] of [
      [390, 844, true],
      [768, 1024, true],
      [1023, 844, true],
      [1024, 900, false],
      [1280, 900, false],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.evaluate(() => window.scrollTo(0, 0))
      await assertSingleVisiblePayCta(page, {
        prefix: 'card',
        expectedLabel: 'Pay $100.00 Securely',
        mobile,
      })

      await page.locator('#card-terms').scrollIntoViewIfNeeded()
      await assertSingleVisiblePayCta(page, {
        prefix: 'card',
        expectedLabel: 'Pay $100.00 Securely',
        mobile,
      })

      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      await assertSingleVisiblePayCta(page, {
        prefix: 'card',
        expectedLabel: 'Pay $100.00 Securely',
        mobile,
      })
    }

    // Verify every selectable channel maintains strict mutual exclusion at 390px and 1280px
    for (const channel of ['paypal_ppcp', 'ocean_card', 'ocean_applepay', 'klarna', 'afterpay'] as const) {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByTestId(`card-payment-method-${channel}`).click()
      await assertSingleVisiblePayCta(page, {
        prefix: 'card',
        expectedLabel: 'Pay $100.00 Securely',
        mobile: true,
      })
      await page.setViewportSize({ width: 1280, height: 900 })
      await assertSingleVisiblePayCta(page, {
        prefix: 'card',
        expectedLabel: 'Pay $100.00 Securely',
        mobile: false,
      })
    }

    // The unified pending panel also suppresses the mobile Pay bar.
    // sticky bar unmounts and inline button drops max-lg:hidden so it remains visible & disabled.
    const approvalPage = 'https://www.sandbox.paypal.com/checkoutnow?token=item461-fallback'
    const returnRef = 'rt_' + 'F'.repeat(43)
    await page.route(approvalPage, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<h1>PayPal stub</h1>' })
    )
    await page.route(`**/store/payment-cards/${CARD_TOKEN}/payment-intents`, (route) => {
      if (route.request().method() === 'OPTIONS') return route.fallback()
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({
          id: 'intent_461_fallback',
          return_ref: returnRef,
          status: 'pending_gateway',
          payment_provider: 'paypal_ppcp',
          session: { approval_url: approvalPage },
        }),
      })
    })
    await page.route('**/store/payment-cards/returns/confirm', (route) => {
      if (route.request().method() === 'OPTIONS') return route.fallback()
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ status: 'pending' }),
      })
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByTestId('card-payment-method-paypal_ppcp').click()
    await page.fill('#card-email', 'payer@example.com')
    await page.fill('#card-shipping-first-name', 'Alex')
    await page.fill('#card-shipping-last-name', 'Morgan')
    await page.fill('#card-shipping-address-1', '725 Fifth Avenue')
    await page.fill('#card-shipping-city', 'New York')
    await page.selectOption('#card-shipping-province', 'NY')
    await page.fill('#card-shipping-postal-code', '10022')
    await page.fill('#card-shipping-phone', '+12125550194')
    await page.getByTestId('card-mobile-pay-button').click()
    await page.waitForURL(approvalPage)
    await page.goBack()
    await page.getByText('Payment Confirmation Pending').waitFor()
    assert.equal(await page.getByTestId('card-mobile-sticky-bar').count(), 0)
    assert.equal(await page.getByTestId('card-pay-button').isVisible(), true)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), true)
    assert.equal(await page.getByRole('button',{ name:'Check Payment Status' }).count(), 1)
  })

  it('/pay/inv_... unified invoice (Klarna) & /payit/[number]/[key]: strictly 1 visible Pay CTA across breakpoints, plus Apple Pay active fallback on mobile', async () => {
    currentInvoice = {
      display_id: 200005,
      id: 'order_461',
      status: 'unpaid',
      payment_path: `/pay/${INVOICE_TOKEN}`,
      amount: 650,
      currency_code: 'usd',
      email: 'alex.morgan@example.com',
      shipping_address: {
        first_name: 'Alex',
        last_name: 'Morgan',
        address_1: '725 Fifth Avenue',
        address_2: '',
        city: 'New York',
        province: 'NY',
        postal_code: '10022',
        country_code: 'us',
        phone: '+1 212 555 0194',
      },
      billing_address: null,
      items: [{ title: 'Custom VVS Moissanite Cuban Ring', quantity: 1, unit_price: 650 }],
      payment_choice: { provider_id: 'pp_oceanpayment-klarna_oceanpayment', version: 1 },
      ocean_allowed: true,
      payment_config: { ocean_sandbox: false, applepay_enabled: true, applepay_hosted: false },
      payment_methods: [
        { id: 'pp_paypal_paypal', enabled: true, label: 'PayPal' },
        { id: 'pp_oceanpayment_oceanpayment', enabled: true, label: 'Debit or Credit Card Payment' },
        { id: 'pp_oceanpayment-applepay_oceanpayment', enabled: true, label: 'Apple Pay' },
        { id: 'pp_oceanpayment-klarna_oceanpayment', enabled: true, label: 'Klarna' },
        { id: 'pp_oceanpayment-afterpay_oceanpayment', enabled: true, label: 'Afterpay' },
      ],
    }

    for (const path of [`/pay/${INVOICE_TOKEN}`, `/payit/200005/${PAYIT_KEY}`]) {
      await page.goto(path)
      await page.getByTestId('invoice-unpaid-checkout').waitFor()
      await page
        .getByText('Continue with Klarna to view your payment options.', { exact: true })
        .waitFor()
      await page.getByText(/By proceeding with your purchase/).waitFor()

      for (const [width, height, mobile] of [
        [390, 844, true],
        [768, 1024, true],
        [1023, 844, true],
        [1024, 900, false],
        [1280, 900, false],
      ] as const) {
        await page.setViewportSize({ width, height })
        await page.locator('#invoice-terms').scrollIntoViewIfNeeded()
        await assertSingleVisiblePayCta(page, {
          prefix: 'invoice',
          expectedLabel: 'Pay for order',
          mobile,
        })
      }
    }

    // Active embedded Apple Pay unmounts the sticky bar and restores the inline button on mobile
    await page.addInitScript('window.ApplePaySession = { canMakePayments: () => true }')
    invoiceSessionReply = {
      session: {
        id: 'sess_applepay_461',
        provider_id: 'pp_oceanpayment-applepay_oceanpayment',
        data: {
          sandbox: false,
          mode: 'embedded',
          method: 'ApplePay',
          fields: { order_number: '200005' },
        },
      },
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/pay/${INVOICE_TOKEN}`)
    await page.getByTestId('invoice-method-pp_oceanpayment-applepay_oceanpayment').click()
    await page.getByTestId('invoice-mobile-pay-button').click()
    await page.getByTestId('ocean-embedded-panel').waitFor()
    assert.equal(await page.getByTestId('invoice-mobile-sticky-bar').count(), 0)
    assert.equal(await page.getByTestId('invoice-pay-button').isVisible(), true)
  })

  it('/checkout: strictly 1 visible Pay CTA across 390/640/768/1023 vs 1024/1280, preserves Return to Cart & Express PayPal, and keeps 10rem bottom padding on 640-1023px', async () => {
    const cart = {
      id: 'cart_461',
      cart_revision: 'rev1',
      currency_code: 'usd',
      email: 'alex.morgan@example.com',
      shipping_address: {
        first_name: 'Alex',
        last_name: 'Morgan',
        address_1: '725 Fifth Avenue',
        address_2: '',
        city: 'New York',
        province: 'NY',
        postal_code: '10022',
        country_code: 'us',
        phone: '+1 212 555 0194',
      },
      billing_address: null,
      item_count: 1,
      promotions: [],
      items: [
        {
          id: 'l1',
          product_title: '14K Gold VVS Moissanite Cuban Link Chain',
          variant_title: '20 in · 10mm',
          quantity: 1,
          line_total: '100.00',
          unit_price: '100.00',
        },
      ],
      shipping_methods: [{ shipping_option_id: 'standard' }],
      item_subtotal: '100.00',
      total: '100.00',
      shipping_total: '0.00',
      discount_total: '0.00',
      tax_total: '0.00',
    }
    await page.route('**/account/api/**', (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/account/api/cart') return route.fulfill({ json: { cart } })
      if (path === '/account/api/addresses') return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
      if (path === '/account/api/checkout/payment-methods') {
        return route.fulfill({
          json: {
            methods: [
              { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
              { id: 'pp_oceanpayment_oceanpayment', label: 'Debit or Credit Card Payment', enabled: true },
              { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna', enabled: true },
              { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Afterpay', enabled: true },
            ],
            ocean_sandbox: false,
            ocean: { enabled: true, threshold: 1000 },
          },
        })
      }
      return route.fulfill({ json: { cart, shipping_options: [] } })
    })

    await page.goto('/checkout')
    await page.getByTestId('checkout-mobile-pay-button').waitFor()
    await page.getByTestId('payment-method-pp_oceanpayment-afterpay_oceanpayment').click()

    for (const [width, height, mobile] of [
      [390, 844, true],
      [640, 900, true],
      [768, 1024, true],
      [1023, 844, true],
      [1024, 900, false],
      [1280, 900, false],
    ] as const) {
      await page.setViewportSize({ width, height })
      const returnToCart = page.getByRole('link', { name: /Return to Cart/ })
      await returnToCart.scrollIntoViewIfNeeded()
      assert.equal(await returnToCart.isVisible(), true)
      assert.equal(await page.locator('#express-paypal').count(), 1)

      await assertSingleVisiblePayCta(page, {
        prefix: 'checkout',
        expectedLabel: mobile ? 'Continue to Afterpay · $100.00' : 'Continue to Afterpay',
        mobile,
        // Inline checkout button has an explicit aria-label with amount (`Place order · $100.00`),
        // so check ARIA count strictly on mobile where visible text equals accessible name.
        checkAriaCount: mobile,
      })

      // Verify inner content wrapper keeps 10rem (160px) bottom padding at 390/640/768/1023px
      // (not overridden by PageContainer's sm:py-12) and resets to 0px at >=1024px.
      const paddingBottom = await page.evaluate(() => {
        const inner = document.querySelector('main.checkout-form > div.space-y-8')
        return inner ? getComputedStyle(inner).paddingBottom : null
      })
      assert.equal(
        paddingBottom,
        mobile ? '160px' : '0px',
        `/checkout inner paddingBottom at ${width}px must be ${mobile ? '160px' : '0px'}, got ${paddingBottom}`
      )
    }
  })

  it('/checkout bottom CTA layout: full-width flush alignment & below-CTA Return to Cart on 1024/1440 across all 5 methods, zero phantom gap & unobstructed mobile bar on 390/768', async () => {
    const cart = {
      id: 'cart_cta_layout',
      cart_revision: 'rev1',
      currency_code: 'usd',
      email: 'alex.morgan@example.com',
      shipping_address: {
        first_name: 'Alex',
        last_name: 'Morgan',
        address_1: '725 Fifth Avenue',
        address_2: '',
        city: 'New York',
        province: 'NY',
        postal_code: '10022',
        country_code: 'us',
        phone: '+1 212 555 0194',
      },
      billing_address: null,
      item_count: 1,
      promotions: [],
      items: [
        {
          id: 'l1',
          product_title: '14K Gold VVS Moissanite Cuban Link Chain',
          variant_title: '20 in · 10mm',
          quantity: 1,
          line_total: '450.00',
          unit_price: '450.00',
        },
      ],
      shipping_methods: [{ shipping_option_id: 'standard' }],
      item_subtotal: '450.00',
      total: '450.00',
      shipping_total: '0.00',
      discount_total: '0.00',
      tax_total: '0.00',
    }
    await page.route('**/account/api/**', (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/account/api/cart') return route.fulfill({ json: { cart } })
      if (path === '/account/api/addresses') return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
      if (path === '/account/api/checkout/payment-methods') {
        return route.fulfill({
          json: {
            methods: [
              { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
              { id: 'pp_oceanpayment_oceanpayment', label: 'Debit or Credit Card Payment', enabled: true },
              { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay', enabled: true },
              { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna', enabled: true },
              { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Afterpay', enabled: true },
            ],
            applepay_enabled: true,
            applepay_hosted: true,
            ocean_sandbox: false,
            ocean: { enabled: true, threshold: 1000 },
          },
        })
      }
      return route.fulfill({ json: { cart, shipping_options: [] } })
    })

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/checkout')
    await page.getByTestId('checkout-pay-button').waitFor()

    const methodExpectations = [
      ['pp_paypal_paypal', 'Proceed to PayPal'],
      ['pp_oceanpayment_oceanpayment', 'Pay Securely'],
      ['pp_oceanpayment-applepay_oceanpayment', 'Continue with Apple Pay'],
      ['pp_oceanpayment-klarna_oceanpayment', 'Continue to Klarna'],
      ['pp_oceanpayment-afterpay_oceanpayment', 'Continue to Afterpay'],
    ] as const

    for (const [width, height] of [
      [1440, 900],
      [1024, 768],
    ] as const) {
      await page.setViewportSize({ width, height })
      for (const [providerId, expectedLabel] of methodExpectations) {
        await page.getByTestId(`payment-method-${providerId}`).click()
        if (providerId === 'pp_oceanpayment_oceanpayment') {
          await page.locator('#oceanpayment-iframe-card').waitFor()
          await page.waitForFunction(
            () =>
              document.querySelector('[data-testid="checkout-pay-button"]')?.textContent?.trim() ===
              'Pay Securely'
          )
        }
        await assertSingleVisiblePayCta(page, {
          prefix: 'checkout',
          expectedLabel,
          mobile: false,
          checkAriaCount: false,
        })

        const layout = await page.evaluate(() => {
          const methods = document.querySelector('[data-testid="checkout-payment-methods"]')?.getBoundingClientRect()
          const payBtn = document.querySelector('[data-testid="checkout-pay-button"]')?.getBoundingClientRect()
          const returnLink = document.querySelector('[data-testid="checkout-return-to-cart"]')?.getBoundingClientRect()
          const main = document.querySelector('main.checkout-form')
          const footer = document.querySelector('footer')?.getBoundingClientRect()
          const mainPaddingBottom = main ? parseFloat(getComputedStyle(main).paddingBottom) : 0
          return { methods, payBtn, returnLink, footer, mainPaddingBottom }
        })
        assert.ok(layout.methods && layout.payBtn && layout.returnLink && layout.footer)
        assert.ok(
          Math.abs(layout.payBtn.left - layout.methods.left) <= 1,
          `${width}px ${providerId}: payBtn left (${layout.payBtn.left}) must align with payment methods left (${layout.methods.left})`
        )
        assert.ok(
          Math.abs(layout.payBtn.right - layout.methods.right) <= 1,
          `${width}px ${providerId}: payBtn right (${layout.payBtn.right}) must align with payment methods right (${layout.methods.right})`
        )
        assert.ok(
          Math.abs(layout.payBtn.width - layout.methods.width) <= 1,
          `${width}px ${providerId}: payBtn width (${layout.payBtn.width}) must match payment methods width (${layout.methods.width})`
        )
        assert.ok(
          layout.payBtn.height >= 52,
          `${width}px ${providerId}: payBtn height (${layout.payBtn.height}) must be >= 52px`
        )
        assert.ok(
          layout.returnLink.top >= layout.payBtn.bottom + 8,
          `${width}px ${providerId}: Return to Cart (${layout.returnLink.top}) must sit cleanly below primary CTA (${layout.payBtn.bottom})`
        )
        const payCenter = layout.payBtn.left + layout.payBtn.width / 2
        const returnCenter = layout.returnLink.left + layout.returnLink.width / 2
        assert.ok(
          Math.abs(returnCenter - payCenter) <= 2,
          `${width}px ${providerId}: Return to Cart must be centered under primary CTA`
        )
        assert.ok(
          layout.mainPaddingBottom >= 80,
          `${width}px ${providerId}: main bottom padding (${layout.mainPaddingBottom}px) must provide generous footer breathing room`
        )
        assert.ok(
          layout.footer.top - layout.returnLink.bottom >= 80,
          `${width}px ${providerId}: Return to Cart must have >= 80px breathing room above footer (got ${layout.footer.top - layout.returnLink.bottom}px)`
        )
      }
    }

    await page.getByTestId('payment-method-pp_paypal_paypal').click()
    for (const [width, height] of [
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height })
      await assertSingleVisiblePayCta(page, {
        prefix: 'checkout',
        expectedLabel: 'Proceed to PayPal · $450.00',
        mobile: true,
      })

      await page.getByTestId('checkout-return-to-cart').scrollIntoViewIfNeeded()
      const mobileLayout = await page.evaluate(() => {
        const methods = document.querySelector('[data-testid="checkout-payment-methods"]')?.getBoundingClientRect()
        const actions = document.querySelector('[data-testid="checkout-cta-actions"]')?.getBoundingClientRect()
        const returnLink = document.querySelector('[data-testid="checkout-return-to-cart"]')?.getBoundingClientRect()
        const bar = document.querySelector('[data-testid="checkout-mobile-sticky-bar"]')?.getBoundingClientRect()
        return { methods, actions, returnLink, bar }
      })
      assert.ok(mobileLayout.methods && mobileLayout.actions && mobileLayout.returnLink && mobileLayout.bar)
      assert.ok(
        mobileLayout.actions.height <= mobileLayout.returnLink.height + 12,
        `${width}px: hidden desktop CTA must not leave phantom height in actions container (actions=${mobileLayout.actions.height}, link=${mobileLayout.returnLink.height})`
      )
      assert.ok(
        mobileLayout.returnLink.top - mobileLayout.actions.top <= 12,
        `${width}px: Return to Cart must sit at top of actions container without hidden-button gap`
      )
      const methodsCenter = mobileLayout.methods.left + mobileLayout.methods.width / 2
      const returnCenter = mobileLayout.returnLink.left + mobileLayout.returnLink.width / 2
      assert.ok(
        Math.abs(returnCenter - methodsCenter) <= 2,
        `${width}px: Return to Cart must stay horizontally centered`
      )
      assert.ok(
        mobileLayout.returnLink.bottom < mobileLayout.bar.top,
        `${width}px: Return to Cart must stay unobstructed above mobile sticky bar`
      )
    }
  })
})
