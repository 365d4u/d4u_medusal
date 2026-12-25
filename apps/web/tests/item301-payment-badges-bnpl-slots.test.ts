import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { join, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { chromium, type Browser, type Page } from 'playwright'
import {
  ENABLED_BNPL_METHODS,
  FOOTER_PAYMENT_BADGES,
  getActiveFooterPaymentBadges,
} from '../src/lib/payment-methods-registry.ts'
import {
  isInvoiceOceanProvider,
  resolveInvoicePaymentMethods,
  type PublicInvoiceView,
} from '../src/lib/invoice-api.ts'
import { installmentIds, installmentMethod } from '../src/lib/installments.ts'
import { parseStorefrontCheckoutAttemptView } from '../src/lib/cart-checkout-bff.ts'
import { SITE_UI_ASSETS } from '../src/lib/site-assets.ts'

const WEB_ROOT = resolve(import.meta.dirname, '..')
const REPO_ROOT = resolve(WEB_ROOT, '../..')
const HOST = '127.0.0.1'
const SHOP_HOST = 'shop.example.test'

const INVOICE_TOKEN_ACTIVE = 'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-'
const INVOICE_TOKEN_BNPL = 'inv_4abq.dlltXvAz9fcGwy6rU7fxZTE-'
const CARD_TOKEN = 'tok_item301_card_selector_0001'

// Minimal valid 100x64-aspect 1x1 PNG (or small valid PNG) for deterministic offline Playwright badge verification
const MOCK_PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
)

const EXPECTED_ACTIVE_13_ALTS = [
  'PayPal',
  'Apple Pay',
  'VISA',
  'Mastercard',
  'Maestro',
  'JCB',
  'American Express',
  'Diners Club International',
  'Discover',
  'Klarna',
  'UnionPay Debit Card',
  'SSL Secure',
  'Secure Checkout',
] as const

const EXPECTED_ACTIVE_13_FILES = [
  'paypal.png',
  'apple-pay.png',
  'visa.png',
  'mastercard.png',
  'maestro.png',
  'jcb.png',
  'amex.png',
  'diners-club.png',
  'discover.png',
  'klarna.png',
  'debit-card.png',
  'ssl-secure.png',
  'secure-checkout.png',
] as const

async function listen(server: Server): Promise<number> {
  server.listen(0, HOST)
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return address.port
}

describe('Item 301 Unit: Footer artwork and production checkout compatibility', () => {
  it('defaults to 13 active footer badges in canonical order including Klarna', () => {
    assert.deepEqual(ENABLED_BNPL_METHODS, {
      klarna: true,
    })

    assert.equal(FOOTER_PAYMENT_BADGES.length, 13)
    assert.equal(FOOTER_PAYMENT_BADGES[9].id, 'klarna')
    assert.equal(FOOTER_PAYMENT_BADGES[9].alt, 'Klarna')
    assert.equal(FOOTER_PAYMENT_BADGES[9].enabled, true)

    const active = getActiveFooterPaymentBadges()
    assert.equal(active.length, 13)
    assert.deepEqual(
      active.map((b) => b.alt),
      [...EXPECTED_ACTIVE_13_ALTS]
    )
    assert.deepEqual(
      active.map((b) => b.src.split('/').pop()),
      [...EXPECTED_ACTIVE_13_FILES]
    )
    // Verify UnionPay Debit Card alt is fixed on debit-card.png
    const unionPay = active.find((b) => b.id === 'unionpay-debit')
    assert.ok(unionPay)
    assert.equal(unionPay.alt, 'UnionPay Debit Card')
    assert.equal(unionPay.src, SITE_UI_ASSETS.paymentBadges.debitCard)
    assert.equal(
      active.some((b) => /afterpay/i.test(`${b.id} ${b.alt} ${b.src}`)),
      false
    )
  })

  it('activates Klarna in slot #10 cleanly when enabled override is flipped', () => {
    const withKlarna = getActiveFooterPaymentBadges({ klarna: true })
    assert.equal(withKlarna.length, 13)
    assert.equal(withKlarna[8].id, 'discover')
    assert.equal(withKlarna[9].id, 'klarna')
    assert.equal(withKlarna[9].alt, 'Klarna')
    assert.equal(withKlarna[9].src, SITE_UI_ASSETS.paymentBadges.klarna)
    assert.equal(withKlarna[10].id, 'unionpay-debit')

    assert.equal(getActiveFooterPaymentBadges({ klarna: false }).length, 12)
    assert.equal(getActiveFooterPaymentBadges().length, 13)
  })

  it('keeps footer configuration independent of checkout and invoice payment selection', () => {
    for (const file of [
      'components/PaymentMethodSelector.tsx',
      'components/InvoiceCheckoutClient.tsx',
      'components/checkout/CheckoutForm.tsx',
      'components/checkout/CheckoutPageClient.tsx',
      'components/checkout/InstallmentBadge.tsx',
      'lib/invoice-api.ts',
      'lib/cart-checkout-bff.ts',
    ]) {
      assert.doesNotMatch(readFileSync(join(WEB_ROOT, 'src', file), 'utf8'), /payment-methods-registry|ENABLED_BNPL_METHODS/)
    }
  })

  it('retains hosted Apple Pay and the live backend and market restrictions on installments', () => {
    const baseInvoice: PublicInvoiceView = {
      id: 'ord_item301_1',
      display_id: 301001,
      created_at: '2026-12-20T02:00:00.000Z',
      amount: 650,
      currency_code: 'usd',
      status: 'unpaid',
      email: 'client@example.com',
      items: [{ title: '18K Cuban Pendant', quantity: 1, unit_price: 650 }],
      payment_choice: { provider_id: 'pp_paypal_paypal', version: 0 },
      ocean_allowed: true,
      payment_methods: [
        { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
        { id: 'pp_oceanpayment_oceanpayment', label: 'Credit or Debit Card', enabled: true },
        { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay', enabled: true },
      ],
      payment_config: { ocean_sandbox: true, applepay_enabled: true },
      payment_path: `/pay/${INVOICE_TOKEN_ACTIVE}`,
    }

    const activeMethods = resolveInvoicePaymentMethods(baseInvoice, false)
    assert.equal(activeMethods.length, 2)
    assert.deepEqual(activeMethods.map(m => m.id), ['pp_paypal_paypal', 'pp_oceanpayment_oceanpayment'])
    const hosted = resolveInvoicePaymentMethods({
      ...baseInvoice,
      payment_config: { ...baseInvoice.payment_config, applepay_hosted: true },
    }, false)
    assert.ok(!hosted.some(m => m.id === 'pp_oceanpayment-applepay_oceanpayment' && m.available))
    assert.equal(isInvoiceOceanProvider('pp_oceanpayment_oceanpayment'), true)

    // Backend eligibility, billing market and currency must all agree.
    const bnplInvoice: PublicInvoiceView = {
      ...baseInvoice,
      amount: 450,
      ocean_allowed: true,
      payment_methods: [
        { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
        { id: 'pp_oceanpayment_oceanpayment', label: 'Credit or Debit Card', enabled: true },
        { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna', enabled: true },
        { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Cash App Afterpay', enabled: true },
      ],
    }

    const bnplMethods = resolveInvoicePaymentMethods(bnplInvoice, false)
    assert.equal(bnplMethods.length, 4)
    const plans = (invoice: PublicInvoiceView, country = 'US') =>
      resolveInvoicePaymentMethods(invoice, false, country)
        .filter(m => m.available && installmentMethod(m.id))
        .map(m => m.id)
    assert.deepEqual(plans(bnplInvoice), installmentIds)
    assert.deepEqual(plans({ ...bnplInvoice, ocean_allowed: false }), installmentIds)
    const legacy = { ...bnplInvoice, ocean_allowed: false, payment_config: { ...bnplInvoice.payment_config, legacy_installments: true } }
    assert.deepEqual(plans(legacy), installmentIds)
    assert.deepEqual(plans(legacy, 'CA'), [])
    assert.equal(resolveInvoicePaymentMethods(legacy, false, 'US')
      .find(m => m.id === 'pp_oceanpayment_oceanpayment')?.available, true)
    assert.deepEqual(plans(bnplInvoice, 'CA'), [])
    assert.deepEqual(plans({ ...bnplInvoice, currency_code: 'cad' }), [])
    for (const id of installmentIds) assert.equal(isInvoiceOceanProvider(id), true)
  })

  it('accepts both installment redirects and hosted Apple Pay in the cart BFF', () => {
    const parse = (provider_id: string, action: unknown) => parseStorefrontCheckoutAttemptView({
      attempt_ref: 'chk_test', state: 'awaiting_provider', safe_to_retry: false,
      provider_id, cart_id: 'cart_test', cart_revision: 'rev', amount: '19.99',
      currency_code: 'usd', expires_at: '2026-12-20T05:00:00.000Z', action,
    }).action
    for (const provider of installmentIds) {
      const method = provider.includes('klarna') ? 'Klarna' : 'Afterpay'
      const action = { kind: 'ocean_redirect', method, sandbox: false, approval_url: 'https://secure.oceanpayment.com/continue' }
      assert.deepEqual(parse(provider, action), action)
      assert.throws(() => parse(provider, { ...action, sandbox: true }))
      assert.throws(() => parse(provider, { ...action, approval_url: 'https://elsewhere.invalid' }))
    }
    const apple = 'pp_oceanpayment-applepay_oceanpayment'
    const hosted = { kind: 'ocean_hosted', method: 'ApplePay', sandbox: false, fields: { methods: 'ApplePay' } }
    assert.deepEqual(parse(apple, hosted), hosted)
    assert.throws(() => parse(apple, { ...hosted, method: 'Credit Card' }))
  })

  it('documents the integration and enforces solid surfaces across Item 301 source files', () => {
    const doc = readFileSync(
      join(REPO_ROOT, 'docs/oceanpayment-bnpl-extension-slot.md'),
      'utf8'
    )
    assert.match(doc, /pp_oceanpayment-klarna_oceanpayment/)
    assert.match(doc, /pp_oceanpayment-afterpay_oceanpayment/)
    assert.match(doc, /oceanpayment_klarana/)
    assert.match(doc, /oceanpayment_afterpay/)
    assert.match(doc, /\$1000/)

    const item301Files = [
      'src/lib/site-assets.ts',
      'src/lib/payment-methods-registry.ts',
      'src/components/layout/SiteFooter.tsx',
      'src/components/PaymentMethodSelector.tsx',
      'src/components/InvoiceCheckoutClient.tsx',
      'src/lib/invoice-api.ts',
    ]
    for (const rel of item301Files) {
      const content = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.doesNotMatch(
        content,
        /backdrop-(?:blur|filter)/i,
        `${rel} must use solid surfaces`
      )
    }
  })
})

describe('Item 301 Playwright Chromium E2E: Footer 13 badges & /pay/[token] payment selector', () => {
  let medusa: Server | undefined
  let nextProc: ChildProcess | undefined
  let workspace: string | undefined
  let browser: Browser | undefined
  let origin = ''

  let currentInvoice: PublicInvoiceView = {
    id: 'ord_item301_active',
    display_id: 301010,
    created_at: '2026-12-20T02:00:00.000Z',
    amount: 650,
    currency_code: 'usd',
    status: 'unpaid',
    email: 'buyer@example.com',
    items: [
      {
        title: 'Custom 18K Moissanite Pendant',
        quantity: 1,
        unit_price: 650,
      },
    ],
    shipping_address: {
      first_name: 'Evelyn',
      last_name: 'Sterling',
      address_1: '725 Fifth Ave',
      city: 'New York',
      province: 'NY',
      postal_code: '10022',
      country_code: 'us',
      phone: '+12125550194',
    },
    payment_choice: {
      provider_id: 'pp_paypal_paypal',
      version: 0,
    },
    ocean_allowed: true,
    payment_methods: [
      { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
      { id: 'pp_oceanpayment_oceanpayment', label: 'Credit or Debit Card', enabled: true },
      { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay', enabled: true },
    ],
    payment_config: { ocean_sandbox: true, applepay_enabled: true },
    payment_path: `/pay/${INVOICE_TOKEN_ACTIVE}`,
  }

  let bnplInvoice: PublicInvoiceView = {
    ...currentInvoice,
    id: 'ord_item301_bnpl',
    display_id: 301011,
    amount: 450,
    ocean_allowed: true,
    items: [{ title: 'Custom Diamond Cuban Chain', quantity: 1, unit_price: 450 }],
    payment_methods: [
      { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
      { id: 'pp_oceanpayment_oceanpayment', label: 'Credit or Debit Card', enabled: true },
      { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay', enabled: true },
      { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna', enabled: true },
      { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Cash App Afterpay', enabled: true },
    ],
    payment_config: { ocean_sandbox: true, applepay_enabled: true, applepay_hosted: true },
    payment_path: `/pay/${INVOICE_TOKEN_BNPL}`,
  }

  const mockCardPayload = {
    card_no: 'CPC-301-001',
    status:'open',
    effective_status: 'open',
    expires_at: '2027-01-20T00:00:00.000Z',
    currency_code: 'usd',
    total_amount_cents: 45000,
    ocean_over_limit: false,
    ocean_exempt: false,
    items: [
      {
        custom_order_id: 'co_301_1',
        order_no: 'CO-301-1',
        title: 'Custom Iced Nameplate Pendant',
        amount_cents: 45000,
        suggested_amount_cents: 45000,
        allow_customer_deselect: false,
      },
    ],
  }

  before(async () => {
    medusa = createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Accept, x-publishable-api-key, x-invoice-key'
      )
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end()
        return
      }
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}

      if (req.url === `/store/invoices/by-token/${INVOICE_TOKEN_ACTIVE}` && req.method === 'GET') {
        res.end(JSON.stringify({ invoice: currentInvoice }))
        return
      }
      if (
        req.url === `/store/invoices/by-token/${INVOICE_TOKEN_ACTIVE}/method` &&
        req.method === 'POST'
      ) {
        currentInvoice = {
          ...currentInvoice,
          payment_choice: {
            provider_id: String(body.provider_id || 'pp_paypal_paypal'),
            version: currentInvoice.payment_choice.version + 1,
          },
        }
        res.end(JSON.stringify({ invoice: currentInvoice }))
        return
      }
      if (req.url === `/store/invoices/by-token/${INVOICE_TOKEN_BNPL}` && req.method === 'GET') {
        res.end(JSON.stringify({ invoice: bnplInvoice }))
        return
      }
      if (
        req.url === `/store/invoices/by-token/${INVOICE_TOKEN_BNPL}/method` &&
        req.method === 'POST'
      ) {
        bnplInvoice = {
          ...bnplInvoice,
          payment_choice: {
            provider_id: String(body.provider_id || 'pp_paypal_paypal'),
            version: bnplInvoice.payment_choice.version + 1,
          },
        }
        res.end(JSON.stringify({ invoice: bnplInvoice }))
        return
      }
      if (req.url === `/store/payment-cards/${CARD_TOKEN}` && req.method === 'GET') {
        res.end(JSON.stringify(mockCardPayload))
        return
      }
      res.writeHead(404).end('{}')
    })

    const backendUrl = `http://${HOST}:${await listen(medusa)}`
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      TRUST_CF_CONNECTING_IP: 'false',
      APP_ORIGIN: `https://${SHOP_HOST}`,
      NEXT_PUBLIC_SITE_URL: `https://${SHOP_HOST}`,
      MEDUSA_BACKEND_URL: backendUrl,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backendUrl,
      MEDUSA_PUBLISHABLE_KEY: 'pk_item301_test',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_item301_test',
    }
    const nextCli = join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM301_USE_BUILD !== '1') {
      workspace = await mkdtemp(join(WEB_ROOT, '.item301-'))
      cwd = join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(resolve(WEB_ROOT, '../../packages'), join(workspace, 'packages'), 'dir')
      for (const file of [
        'src',
        'public',
        'package.json',
        'next.config.ts',
        'postcss.config.mjs',
        'tsconfig.json',
      ]) {
        await cp(join(WEB_ROOT, file), join(cwd, file), { recursive: true })
      }
      const build = spawn(process.execPath, [nextCli, 'build'], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      for (const s of [build.stdout, build.stderr]) {
        s?.on('data', (chunk) => {
          out += chunk
        })
      }
      assert.equal((await once(build, 'close'))[0], 0, out.slice(-4000))
    }

    const probe = createServer()
    const port = await listen(probe)
    origin = `http://${HOST}:${port}`
    await new Promise<void>((resolveClose) => probe.close(() => resolveClose()))

    nextProc = spawn(process.execPath, [nextCli, 'start', '-H', HOST, '-p', String(port)], {
      cwd,
      env,
    })
    await new Promise<void>((resolveReady, rejectReady) => {
      let out = ''
      const timer = setTimeout(() => rejectReady(new Error(out)), 20_000)
      nextProc!.once('exit', () => {
        clearTimeout(timer)
        rejectReady(new Error(out))
      })
      nextProc!.once('error', rejectReady)
      nextProc!.stderr?.on('data', (d) => {
        out += d
      })
      nextProc!.stdout?.on('data', (d) => {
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
    if (nextProc?.pid && nextProc.exitCode == null && nextProc.signalCode == null) {
      const exited = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      const force = setTimeout(() => nextProc?.kill('SIGKILL'), 5000)
      await exited
      clearTimeout(force)
    }
    medusa?.closeAllConnections()
    medusa?.close()
    if (workspace) await rm(workspace, { recursive: true, force: true })
  })

  async function stubCdnBadges(page: Page) {
    await page.route('https://img.3654u.top/c365/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        headers: { 'cache-control': 'public, max-age=31536000, immutable' },
        body: MOCK_PNG_1X1,
      })
    })
    if (process.env.ITEM301_USE_BUILD === '1') {
      await page.route(`**/store/payment-cards/${CARD_TOKEN}`, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify(mockCardPayload),
        })
      })
    }
  }

  it('renders exact 13 active R2 badges in SiteFooter on desktop & 390px mobile with Klarna and 0 overflow', async () => {
    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    await stubCdnBadges(page)
    await page.goto(`${origin}/about`, { waitUntil: 'networkidle' })
    const badges = page.getByTestId('footer-payment-badges')
    await badges.scrollIntoViewIfNeeded()
    await badges.locator('img').evaluateAll(async images => {
      await Promise.all(images.map(image => (image as HTMLImageElement).decode()))
    })

    const desktopResult = await page.evaluate(() => {
      const container = document.querySelector('[data-testid="footer-payment-badges"]')
      const imgs = Array.from(container?.querySelectorAll('img') ?? [])
      return {
        alts: imgs.map((img) => img.getAttribute('alt') || ''),
        files: imgs.map((img) => (img.getAttribute('src') || '').split('/').pop() || ''),
        allLoaded: imgs.every((img) => img.complete && img.naturalWidth > 0),
        heights: imgs.map((img) => Math.round(img.getBoundingClientRect().height)),
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      }
    })

    assert.equal(desktopResult.alts.length, 13)
    assert.deepEqual(desktopResult.alts, [...EXPECTED_ACTIVE_13_ALTS])
    assert.deepEqual(desktopResult.files, [...EXPECTED_ACTIVE_13_FILES])
    assert.equal(desktopResult.allLoaded, true)
    assert.equal(new Set(desktopResult.heights).size, 1, 'All footer badges must share uniform rendered height')
    assert.equal(desktopResult.overflowX, false)
    assert.equal(
      desktopResult.alts.some((a) => /afterpay/i.test(a)),
      false
    )

    // 390px mobile viewport check
    await page.setViewportSize({ width: 390, height: 844 })
    const mobileResult = await page.evaluate(() => {
      const container = document.querySelector('[data-testid="footer-payment-badges"]')
      const imgs = Array.from(container?.querySelectorAll('img') ?? [])
      const rect = container?.getBoundingClientRect()
      return {
        count: imgs.length,
        heights: imgs.map((img) => Math.round(img.getBoundingClientRect().height)),
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        rightWithinViewport: rect ? rect.right <= window.innerWidth + 1 : false,
      }
    })
    assert.equal(mobileResult.count, 13)
    assert.equal(new Set(mobileResult.heights).size, 1)
    assert.equal(mobileResult.overflowX, false)
    assert.equal(mobileResult.rightWithinViewport, true)

    await context.close()
  })

  it('retains production invoice artwork, eligible installment options and the custom card selector', async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    await stubCdnBadges(page)

    await page.addInitScript('window.ApplePaySession = { canMakePayments: () => true }')
    // The expanded card option displays the full set of card brands.
    await page.route('**/vendor/oceanpayment-*.js', route => route.fulfill({
      contentType: 'application/javascript',
      body: `window.Oceanpayment = { init() {
        const frame = document.createElement('iframe')
        frame.id = 'oceanpayment-iframe-card'
        frame.srcdoc = '<!doctype html><body>Local card form</body>'
        document.getElementById('oceanpayment-element').replaceChildren(frame)
      } }`,
    }))
    await page.goto(`${origin}/pay/${INVOICE_TOKEN_ACTIVE}`, { waitUntil: 'networkidle' })
    assert.equal(await page.locator('footer').count(), 1)
    assert.equal(await page.getByTestId('invoice-total-due').innerText(), '$650.00')
    for (const id of installmentIds) assert.equal(await page.getByTestId('invoice-method-' + id).count(), 0)
    const card = page.getByRole('radio', { name: 'Debit or Credit Card Payment' })
    await card.check()
    await page.getByRole('button', { name: 'Pay for order' }).waitFor()
    assert.ok(await card.isChecked())
    const badges = page.locator('#invoice-ocean-panel img')
    assert.deepEqual(await badges.evaluateAll(images => images.map(img => img.getAttribute('alt'))), [
      'VISA', 'Mastercard', 'Maestro', 'American', 'Electron', 'JCB', 'Diners', 'Discover', 'UnionPay',
    ])
    await badges.evaluateAll(images => Promise.all(images.map(img => (img as HTMLImageElement).decode())))

    // 2. Eligible BNPL-enabled backend payload
    await page.goto(`${origin}/pay/${INVOICE_TOKEN_BNPL}`, { waitUntil: 'networkidle' })
    const klarnaBtn = page.locator(
      '[data-testid="invoice-method-pp_oceanpayment-klarna_oceanpayment"]'
    )
    const afterpayBtn = page.locator(
      '[data-testid="invoice-method-pp_oceanpayment-afterpay_oceanpayment"]'
    )
    const eligibleCardBtn = page.locator(
      '[data-testid="invoice-method-pp_oceanpayment_oceanpayment"]'
    )
    await klarnaBtn.waitFor()
    await afterpayBtn.waitFor()

    assert.equal(await eligibleCardBtn.isDisabled(), false)
    assert.equal(await klarnaBtn.isDisabled(), false)
    assert.equal(await afterpayBtn.isDisabled(), false)
    for (const [button, name] of [[klarnaBtn, 'Klarna'], [afterpayBtn, 'Afterpay']] as const) {
      await button.check()
      await page.getByText(`Continue with ${name} to view your payment options.`, { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Pay for order' }).waitFor()
      assert.ok(await button.isChecked())
    }

    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 })
      for (const [provider, asset] of [
        ['pp_paypal_paypal', '/brand/checkout/paypal.svg'],
        ['pp_oceanpayment_oceanpayment', '/brand/checkout/VISA.png'],
        ['pp_oceanpayment-applepay_oceanpayment', '/brand/checkout/applepay.svg'],
        ['pp_oceanpayment-klarna_oceanpayment', '/brand/klarna.svg'],
        ['pp_oceanpayment-afterpay_oceanpayment', '/brand/checkout/cash.svg'],
      ]) {
        const option = page.locator('label').filter({ has: page.getByTestId('invoice-method-' + provider) })
        const logo = option.locator(`img[src="${asset}"]`)
        await logo.scrollIntoViewIfNeeded()
        assert.equal(await logo.isVisible(), true)
        await logo.evaluate(image => (image as HTMLImageElement).decode())
        const rowBounds = (await option.boundingBox())!
        const logoBounds = (await logo.boundingBox())!
        assert.ok(logoBounds.x >= rowBounds.x && logoBounds.x + logoBounds.width <= rowBounds.x + rowBounds.width)
      }
    }

    // 3. The custom payment card aligns 1:1 with /payit payment block styling and keeps its supported methods.
    await page.goto(`${origin}/pay/${CARD_TOKEN}`, { waitUntil: 'networkidle' })
    const selectorCardRadio = page.getByRole('radio', { name: 'Debit or Credit Card Payment' })
    await selectorCardRadio.waitFor()
    assert.equal(await page.locator('text=Klarna').count(), 0)
    assert.equal(await page.locator('text=Afterpay').count(), 0)
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      for (const [provider, asset] of [
        ['paypal_ppcp', '/brand/checkout/paypal.svg'],
        ['ocean_card', '/brand/checkout/VISA.png'],
        ['ocean_applepay', '/brand/checkout/applepay.svg'],
      ] as const) {
        const option = page.locator('label').filter({ has: page.getByTestId('card-payment-method-' + provider) })
        const logo = option.locator(`img[src="${asset}"]`)
        assert.equal(await logo.isVisible(), true)
        await logo.evaluate(image => (image as HTMLImageElement).decode())
      }
    }

    await context.close()
  })

  it('checks cancellation on browser Back and PayPal return before another payment can start', async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    await stubCdnBadges(page)
    const paymentPage = `${origin}/pay/${CARD_TOKEN}`
    const approvalPage = 'https://www.sandbox.paypal.com/checkoutnow?token=local-test'
    const refs = ['rt_' + 'A'.repeat(43), 'rt_' + 'B'.repeat(43)]
    const attempts: string[] = []
    const returnChecks: unknown[] = []
    let status = 'pending'
    await page.route(approvalPage, route => route.fulfill({ contentType: 'text/html', body: '<h1>PayPal test checkout</h1>' }))
    await page.route(`**/store/payment-cards/${CARD_TOKEN}/payment-intents`, async route => {
      if (route.request().method() === 'OPTIONS') return route.fallback()
      const ref = refs[attempts.length]
      attempts.push(route.request().postDataJSON().idempotency_key)
      await route.fulfill({ json: {
        id: 'test-intent-' + attempts.length, return_ref: ref, status: 'pending_gateway',
        payment_provider: 'paypal_ppcp', session: { approval_url: approvalPage },
      }, headers: { 'access-control-allow-origin': '*' } })
    })
    await page.route('**/store/payment-cards/returns/confirm', async route => {
      if (route.request().method() === 'OPTIONS') return route.fallback()
      returnChecks.push(route.request().postDataJSON())
      await route.fulfill({ json: { status, safe_to_retry:status === 'cancelled',can_request_cancel:true,
        status_classification: status === 'pending' ? 'in_flight_or_authorized' : 'cancelled',
        intent_id:'test-intent-'+attempts.length }, headers: { 'access-control-allow-origin': '*' } })
    })
    await page.route('**/payment-intents/test-intent-1/status',async route=>{
      if (route.request().method()==='OPTIONS') return route.fallback()
      assert.deepEqual(route.request().postDataJSON(),{cancelled:true})
      await route.fulfill({json:{status:'cancelled',safe_to_retry:true,intent_id:'test-intent-1'},
        headers:{'access-control-allow-origin':'*'}})
    })

    const fillCardContact = async () => {
      await page.fill('#card-email', 'payer@example.com')
      await page.fill('#card-shipping-first-name', 'Evelyn')
      await page.fill('#card-shipping-last-name', 'Sterling')
      await page.fill('#card-shipping-address-1', '725 Fifth Avenue')
      await page.fill('#card-shipping-city', 'New York')
      await page.selectOption('#card-shipping-province', 'NY')
      await page.fill('#card-shipping-postal-code', '10022')
      await page.fill('#card-shipping-phone', '+12125550194')
    }

    await page.goto(paymentPage)
    const pay = page.getByRole('button', { name: 'Pay $450.00 Securely' })
    const cardMethod = page.getByRole('radio', { name: 'Debit or Credit Card Payment' })
    assert.equal(await pay.isDisabled(), false)
    await pay.click()
    await page.waitForFunction(() => document.activeElement?.id === 'card-email')
    assert.equal(attempts.length, 0)
    await fillCardContact()
    assert.equal(await pay.isDisabled(), false)
    await pay.click()
    await page.waitForURL(approvalPage)
    await page.goBack()
    await page.locator('[data-testid="card-pay-button"]:enabled').waitFor()
    assert.equal(await page.getByText('Payment Confirmation Pending').count(), 0)
    assert.equal(await pay.isDisabled(), false)
    assert.equal(await cardMethod.isDisabled(), false)
    assert.deepEqual(returnChecks, [{ return_ref: refs[0] }])

    assert.equal(attempts.length, 1)
    assert.ok(await page.evaluate(token => sessionStorage.getItem('d4u_card_handoff:' + token), CARD_TOKEN))
    status = 'cancelled'
    await page.reload()
    await cardMethod.click()
    assert.deepEqual(returnChecks, [{ return_ref: refs[0] }, { return_ref: refs[0] }])
    assert.equal(await cardMethod.isChecked(), true)
    await page.getByRole('radio', { name: 'PayPal' }).click()
    await fillCardContact()
    await pay.click()
    await page.waitForURL(approvalPage)
    assert.equal(new Set(attempts).size, 2)

    await page.goto(`${origin}/pay/return?ref=${refs[1]}&target=card&cancelled=1&token=local-test`)
    await page.waitForURL(paymentPage)
    await cardMethod.click()
    assert.equal(await cardMethod.isChecked(), true)
    assert.deepEqual(returnChecks.at(-1), { return_ref: refs[1] })
    await context.close()
  })
})
