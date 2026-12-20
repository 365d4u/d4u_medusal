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
  CARD_NETWORK_BADGES,
  CARD_NETWORK_LABELS,
  CARD_NETWORK_SUMMARY,
  ENABLED_BNPL_METHODS,
  FOOTER_PAYMENT_BADGES,
  getActiveFooterPaymentBadges,
  isBnplProviderEnabledByFlag,
  isOceanCardLimitProvider,
  isReservedBnplProvider,
  RESERVED_BNPL_PROVIDER_IDS,
  resolvePaymentMethodDisplay,
} from '../src/lib/payment-methods-registry.ts'
import {
  isInvoiceBnplProvider,
  isInvoiceOceanProvider,
  resolveInvoicePaymentMethods,
  type PublicInvoiceView,
} from '../src/lib/invoice-api.ts'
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

const EXPECTED_ACTIVE_12_ALTS = [
  'PayPal',
  'Apple Pay',
  'VISA',
  'Mastercard',
  'Maestro',
  'JCB',
  'American Express',
  'Diners Club International',
  'Discover',
  'UnionPay Debit Card',
  'SSL Secure',
  'Secure Checkout',
] as const

const EXPECTED_ACTIVE_12_FILES = [
  'paypal.png',
  'apple-pay.png',
  'visa.png',
  'mastercard.png',
  'maestro.png',
  'jcb.png',
  'amex.png',
  'diners-club.png',
  'discover.png',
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

describe('Item 301 Unit: Centralized payment badge registry & BNPL extension slots', () => {
  it('defaults to 12 active footer badges in canonical order with Klarna & Afterpay hidden', () => {
    assert.deepEqual(ENABLED_BNPL_METHODS, {
      klarna: false,
      afterpay: false,
    })

    assert.equal(FOOTER_PAYMENT_BADGES.length, 13)
    assert.equal(FOOTER_PAYMENT_BADGES[9].id, 'klarna')
    assert.equal(FOOTER_PAYMENT_BADGES[9].alt, 'Klarna')
    assert.equal(FOOTER_PAYMENT_BADGES[9].enabled, false)
    assert.equal(FOOTER_PAYMENT_BADGES[9].reserved, true)

    const active = getActiveFooterPaymentBadges()
    assert.equal(active.length, 12)
    assert.deepEqual(
      active.map((b) => b.alt),
      [...EXPECTED_ACTIVE_12_ALTS]
    )
    assert.deepEqual(
      active.map((b) => b.src.split('/').pop()),
      [...EXPECTED_ACTIVE_12_FILES]
    )
    // Verify UnionPay Debit Card alt is fixed on debit-card.png
    const unionPay = active.find((b) => b.id === 'unionpay-debit')
    assert.ok(unionPay)
    assert.equal(unionPay.alt, 'UnionPay Debit Card')
    assert.equal(unionPay.src, SITE_UI_ASSETS.paymentBadges.debitCard)
    // Zero Klarna / Afterpay exposed by default
    assert.equal(
      active.some((b) => /klarna|afterpay/i.test(`${b.id} ${b.alt} ${b.src}`)),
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

    assert.equal(
      isBnplProviderEnabledByFlag('pp_oceanpayment-klarna_oceanpayment'),
      false
    )
    assert.equal(
      isBnplProviderEnabledByFlag('pp_oceanpayment-klarna_oceanpayment', {
        klarna: true,
      }),
      true
    )
    assert.equal(
      isBnplProviderEnabledByFlag('pp_oceanpayment-afterpay_oceanpayment', {
        afterpay: true,
      }),
      true
    )
  })

  it('exposes complete 8 card-network metadata and resolves active + reserved BNPL providers', () => {
    assert.deepEqual(CARD_NETWORK_LABELS, [
      'Visa',
      'Mastercard',
      'Maestro',
      'JCB',
      'American Express',
      'Diners Club',
      'Discover',
      'UnionPay',
    ])
    assert.equal(
      CARD_NETWORK_SUMMARY,
      'Visa, Mastercard, Maestro, JCB, AMEX, Diners Club, Discover & UnionPay'
    )
    assert.equal(CARD_NETWORK_BADGES.length, 8)
    assert.equal(new Set(CARD_NETWORK_BADGES.map((b) => b.src)).size, 8)

    const paypal = resolvePaymentMethodDisplay('pp_paypal_paypal')
    assert.equal(paypal.defaultLabel, 'PayPal')
    assert.match(paypal.subtitle, /Pay in Full or Pay Later/)
    assert.equal(paypal.badges.length, 1)
    assert.equal(paypal.badges[0].src, SITE_UI_ASSETS.paymentBadges.paypal)
    assert.equal(paypal.subjectToOceanCardLimit, false)

    const applePay = resolvePaymentMethodDisplay('pp_oceanpayment-applepay_oceanpayment')
    assert.equal(applePay.defaultLabel, 'Apple Pay')
    assert.equal(applePay.badges.length, 1)
    assert.equal(applePay.badges[0].src, SITE_UI_ASSETS.paymentBadges.applePay)
    assert.equal(applePay.subjectToOceanCardLimit, true)

    const card = resolvePaymentMethodDisplay('pp_oceanpayment_oceanpayment')
    assert.equal(card.defaultLabel, 'Credit or Debit Card')
    assert.ok(card.subtitle.includes(CARD_NETWORK_SUMMARY))
    assert.ok(card.hostedSubtitle?.includes(CARD_NETWORK_SUMMARY))
    assert.equal(card.badges.length, 8)
    assert.equal(card.subjectToOceanCardLimit, true)

    // Reserved BNPL slots: exempt from $1000 Ocean card cap!
    assert.deepEqual(RESERVED_BNPL_PROVIDER_IDS, [
      'pp_oceanpayment-klarna_oceanpayment',
      'pp_oceanpayment-afterpay_oceanpayment',
    ])
    const klarna = resolvePaymentMethodDisplay('pp_oceanpayment-klarna_oceanpayment')
    assert.equal(klarna.defaultLabel, 'Klarna')
    assert.match(klarna.subtitle, /Buy now, pay later/i)
    assert.equal(klarna.isBnpl, true)
    assert.equal(klarna.reservedSlot, true)
    assert.equal(klarna.subjectToOceanCardLimit, false)
    assert.equal(klarna.badges.length, 1)
    assert.equal(klarna.badges[0].src, SITE_UI_ASSETS.paymentBadges.klarna)

    const afterpay = resolvePaymentMethodDisplay('pp_oceanpayment-afterpay_oceanpayment')
    assert.equal(afterpay.defaultLabel, 'Cash App Afterpay')
    assert.match(afterpay.subtitle, /Pay in 4/i)
    assert.equal(afterpay.isBnpl, true)
    assert.equal(afterpay.reservedSlot, true)
    assert.equal(afterpay.subjectToOceanCardLimit, false)
    assert.equal(afterpay.brandPillLabel, 'Afterpay')

    assert.equal(isReservedBnplProvider('pp_oceanpayment-klarna_oceanpayment'), true)
    assert.equal(isReservedBnplProvider('pp_oceanpayment-afterpay_oceanpayment'), true)
    assert.equal(isReservedBnplProvider('pp_oceanpayment_oceanpayment'), false)
    assert.equal(isOceanCardLimitProvider('pp_oceanpayment_oceanpayment'), true)
    assert.equal(isOceanCardLimitProvider('pp_oceanpayment-applepay_oceanpayment'), true)
    assert.equal(isOceanCardLimitProvider('pp_oceanpayment-klarna_oceanpayment'), false)
    assert.equal(isOceanCardLimitProvider('pp_oceanpayment-afterpay_oceanpayment'), false)
  })

  it('resolves invoice payment methods with 8-network card metadata and automatic future BNPL slot support', () => {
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
    assert.equal(activeMethods.some((m) => m.isBnpl), false)
    const cardMethod = activeMethods.find((m) => m.id === 'pp_oceanpayment_oceanpayment')
    assert.ok(cardMethod)
    assert.ok(cardMethod.subtitle.includes(CARD_NETWORK_SUMMARY))
    assert.equal(cardMethod.badges.length, 8)
    assert.equal(isInvoiceOceanProvider('pp_oceanpayment_oceanpayment'), true)
    assert.equal(isInvoiceBnplProvider('pp_oceanpayment_oceanpayment'), false)

    // Future backend returning Klarna + Afterpay on a >= $1000 invoice (ocean_allowed = false)
    const futureBnplInvoice: PublicInvoiceView = {
      ...baseInvoice,
      amount: 1450,
      ocean_allowed: false,
      payment_methods: [
        { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
        { id: 'pp_oceanpayment_oceanpayment', label: 'Credit or Debit Card', enabled: true },
        { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna', enabled: true },
        { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Cash App Afterpay', enabled: true },
      ],
    }

    const futureMethods = resolveInvoicePaymentMethods(futureBnplInvoice, false)
    assert.equal(futureMethods.length, 4)
    assert.equal(
      futureMethods.find((m) => m.id === 'pp_oceanpayment_oceanpayment')?.available,
      false
    )
    const klarnaOption = futureMethods.find(
      (m) => m.id === 'pp_oceanpayment-klarna_oceanpayment'
    )
    const afterpayOption = futureMethods.find(
      (m) => m.id === 'pp_oceanpayment-afterpay_oceanpayment'
    )
    assert.ok(klarnaOption)
    assert.equal(klarnaOption.available, true)
    assert.equal(klarnaOption.isBnpl, true)
    assert.equal(klarnaOption.badges[0]?.src, SITE_UI_ASSETS.paymentBadges.klarna)
    assert.ok(afterpayOption)
    assert.equal(afterpayOption.available, true)
    assert.equal(afterpayOption.isBnpl, true)
    assert.equal(afterpayOption.brandPillLabel, 'Afterpay')
    assert.equal(isInvoiceBnplProvider('pp_oceanpayment-klarna_oceanpayment'), true)
    assert.equal(isInvoiceOceanProvider('pp_oceanpayment-klarna_oceanpayment'), false)
  })

  it('ships colleague handoff guide and maintains zero backdrop-blur across Item 301 source files', () => {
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
        /backdrop-blur|backdrop-filter/i,
        `${rel} must not use backdrop-blur or backdrop-filter`
      )
    }
  })
})

describe('Item 301 Playwright Chromium E2E: Footer 12 badges & /pay/[token] payment selector', () => {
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
    amount: 1450,
    ocean_allowed: false,
    items: [{ title: 'Custom Diamond Cuban Chain', quantity: 1, unit_price: 1450 }],
    payment_methods: [
      { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
      { id: 'pp_oceanpayment_oceanpayment', label: 'Credit or Debit Card', enabled: true },
      { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna', enabled: true },
      { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Cash App Afterpay', enabled: true },
    ],
    payment_path: `/pay/${INVOICE_TOKEN_BNPL}`,
  }

  const mockCardPayload = {
    card_no: 'CPC-301-001',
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

  it('renders exact 12 active R2 badges in SiteFooter on desktop & 390px mobile with 0 Klarna/Afterpay and 0 overflow', async () => {
    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    await stubCdnBadges(page)
    await page.goto(`${origin}/about`, { waitUntil: 'networkidle' })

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

    assert.equal(desktopResult.alts.length, 12)
    assert.deepEqual(desktopResult.alts, [...EXPECTED_ACTIVE_12_ALTS])
    assert.deepEqual(desktopResult.files, [...EXPECTED_ACTIVE_12_FILES])
    assert.equal(desktopResult.allLoaded, true)
    assert.equal(new Set(desktopResult.heights).size, 1, 'All footer badges must share uniform rendered height')
    assert.equal(desktopResult.overflowX, false)
    assert.equal(
      desktopResult.alts.some((a) => /klarna|afterpay/i.test(a)),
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
    assert.equal(mobileResult.count, 12)
    assert.equal(new Set(mobileResult.heights).size, 1)
    assert.equal(mobileResult.overflowX, false)
    assert.equal(mobileResult.rightWithinViewport, true)

    await context.close()
  })

  it('renders upgraded 8-card-network info & mini-badges on /pay/[token] and automatically displays future BNPL slots when enabled by backend', async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    await stubCdnBadges(page)

    // 1. Default active invoice (PayPal + Credit Card, 0 BNPL)
    await page.goto(`${origin}/pay/${INVOICE_TOKEN_ACTIVE}`, { waitUntil: 'networkidle' })
    await page.locator('[data-testid="invoice-method-pp_oceanpayment_oceanpayment"]').waitFor()

    const activeState = await page.evaluate(() => {
      const cardBtn = document.querySelector(
        '[data-testid="invoice-method-pp_oceanpayment_oceanpayment"]'
      )
      const cardImgs = Array.from(
        document.querySelectorAll<HTMLImageElement>(
          '[data-testid="invoice-method-badges-pp_oceanpayment_oceanpayment"] img'
        )
      )
      return {
        cardText: cardBtn?.textContent || '',
        cardBadgeAlts: cardImgs.map((img) => img.getAttribute('alt') || ''),
        cardBadgesLoaded: cardImgs.every((img) => img.complete && img.naturalWidth > 0),
        hasKlarna: Boolean(
          document.querySelector('[data-testid="invoice-method-pp_oceanpayment-klarna_oceanpayment"]')
        ),
        hasAfterpay: Boolean(
          document.querySelector('[data-testid="invoice-method-pp_oceanpayment-afterpay_oceanpayment"]')
        ),
      }
    })

    assert.ok(activeState.cardText.includes(CARD_NETWORK_SUMMARY))
    assert.equal(activeState.cardBadgeAlts.length, 8)
    assert.deepEqual(activeState.cardBadgeAlts, [
      'VISA',
      'Mastercard',
      'Maestro',
      'JCB',
      'American Express',
      'Diners Club International',
      'Discover',
      'UnionPay Debit Card',
    ])
    assert.equal(activeState.cardBadgesLoaded, true)
    assert.equal(activeState.hasKlarna, false)
    assert.equal(activeState.hasAfterpay, false)

    // Switch payment method to Credit Card to verify flow remains intact
    await page.locator('[data-testid="invoice-method-pp_oceanpayment_oceanpayment"]').click()
    await page
      .locator('[data-testid="invoice-method-pp_oceanpayment_oceanpayment"][aria-checked="true"]')
      .waitFor()
    const btnText = await page.locator('[data-testid="invoice-pay-button"]').textContent()
    assert.match(btnText || '', /Continue to Card Payment · \$650\.00/)

    // 2. Future BNPL-enabled backend payload (over $1000 card limit)
    await page.goto(`${origin}/pay/${INVOICE_TOKEN_BNPL}`, { waitUntil: 'networkidle' })
    const klarnaBtn = page.locator(
      '[data-testid="invoice-method-pp_oceanpayment-klarna_oceanpayment"]'
    )
    const afterpayBtn = page.locator(
      '[data-testid="invoice-method-pp_oceanpayment-afterpay_oceanpayment"]'
    )
    const disabledCardBtn = page.locator(
      '[data-testid="invoice-method-pp_oceanpayment_oceanpayment"]'
    )
    await klarnaBtn.waitFor()
    await afterpayBtn.waitFor()

    assert.equal(await disabledCardBtn.isDisabled(), true)
    assert.equal(await klarnaBtn.isDisabled(), false)
    assert.equal(await afterpayBtn.isDisabled(), false)
    assert.match((await klarnaBtn.textContent()) || '', /Buy now, pay later/i)
    assert.match((await afterpayBtn.textContent()) || '', /Pay in 4/i)

    // 3. PaymentMethodSelector on custom payment card route (/pay/[cardToken])
    await page.goto(`${origin}/pay/${CARD_TOKEN}`, { waitUntil: 'networkidle' })
    const selectorCard = page.locator('[data-testid="payment-selector-ocean_card"]')
    await selectorCard.waitFor()
    const selectorText = (await selectorCard.textContent()) || ''
    assert.ok(selectorText.includes(CARD_NETWORK_SUMMARY))
    const selectorBadgeCount = await page
      .locator('[data-testid="payment-selector-badges-ocean_card"] img')
      .count()
    assert.equal(selectorBadgeCount, 8)
    assert.equal(await page.locator('text=Klarna').count(), 0)
    assert.equal(await page.locator('text=Afterpay').count(), 0)

    await context.close()
  })
})
