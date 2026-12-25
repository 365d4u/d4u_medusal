import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import {
  ACCESS_COOKIE_NAME,
  DEVICE_ID_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
} from '../src/lib/bff-auth.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const VALID_CARD_TOKEN = 'tok_waveb_unpaid_492_ABCDEFGHIJKL'
const VALID_INVOICE_TOKEN = 'inv_4b3b.dlltXvAz9fcGwy6rU7fxZTE-'
const VALID_PAYIT_KEY = 'wc_order_F2ab7F2ab71Zz'
const VALID_DEVICE_ID = 'dev_item492waveb_1234567890abcdef'

const STUDIO_PRODUCT = {
  id: 'prod_waveb_custom_1',
  sales_channel_id: 'sc_default',
  region_id: 'reg_usd',
  handle: 'bespoke-diamond-lion-medallion',
  title: 'Bespoke Diamond Lion Medallion',
  subtitle: '14K Solid Gold Custom Pendant',
  thumbnail: '/brand/365d4u-wordmark-black.svg',
  hover_image: null,
  video_url: null,
  video_width: null,
  video_height: null,
  currency_code: 'usd',
  from_price: null,
  compare_at_price: null,
  has_price_range: false,
  is_ready_to_ship: false,
  requires_quote: true,
  custom_pricing: {
    pricing_mode: 'custom_quote',
    deposit_cents: 10000,
    estimated_total_min_cents: 80000,
    estimated_total_max_cents: 120000,
    currency_code: 'usd',
    self_serve_deposit_enabled: true,
  },
  in_stock: false,
  sale: null,
  rating_avg: 5,
  review_count: 10,
  favorites_count: 12,
  category_handles: ['high-custom'],
  created_at: '2026-12-15T00:00:00.000Z',
}

const FULL_POLICY_METHODS = [
  { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
  { id: 'pp_oceanpayment_oceanpayment', label: 'Debit or Credit Card Payment', enabled: true },
  { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay', enabled: true },
  { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna', enabled: true },
  { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Afterpay', enabled: true },
]

const SAMPLE_ADDRESS = {
  first_name: 'Alex',
  last_name: 'Morgan',
  address_1: '725 Fifth Avenue',
  address_2: '',
  city: 'New York',
  province: 'NY',
  postal_code: '10022',
  country_code: 'us',
  phone: '+12125550194',
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? (JSON.parse(text) as Record<string, unknown>) : {}
}

describe('Item 492 Wave B E2E: Unified 3-page non-locking checkout, email auto-prefill, zero narrow floating CTA, and blocked bare /pay + internal custom-orders', () => {
  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let page: Page | null = null
  let workspace: string | null = null
  let origin = ''
  let upstreamOrigin = ''

  let sessionCustomerEmail = 'boss.buyer@365d4u.test'
  let cardPendingAttempt: Record<string, unknown> | null = null
  let cardIntentCalls: Array<Record<string, unknown>> = []
  let invoiceEmail = ''
  let invoicePaymentCalls: Array<Record<string, unknown>> = []
  let invoiceAuthHeadersSeen: Array<string | undefined> = []

  before(async () => {
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const nextPort = (probe.address() as AddressInfo).port
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    const expectedOrigin = `http://127.0.0.1:${nextPort}`

    upstream = createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader(
        'Access-Control-Allow-Headers',
        'content-type,x-publishable-api-key,idempotency-key,x-d4u-deposit-session'
      )
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
      if (req.method === 'OPTIONS') {
        res.statusCode = 204
        res.end()
        return
      }

      if (url.pathname === '/store/account/profile' && req.method === 'GET') {
        if (req.headers.authorization !== 'Bearer at_waveb_valid') {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Unauthorized' }))
          return
        }
        res.end(
          JSON.stringify({
            id: 'cus_waveb_1',
            email: sessionCustomerEmail,
            first_name: 'Boss',
            last_name: 'Buyer',
            phone: null,
            has_password: true,
            linked_providers: [],
            active_session_count: 1,
          })
        )
        return
      }

      if (url.pathname === '/store/payment-policy' && req.method === 'GET') {
        res.end(
          JSON.stringify({
            methods: FULL_POLICY_METHODS,
            ocean: { enabled: true, threshold: 1000, currency: 'usd' },
            ocean_sandbox: false,
            applepay_enabled: true,
            ocean_embedded: { enabled: true, applepay_enabled: true, sandbox: false },
            applepay_hosted: false,
          })
        )
        return
      }

      if (url.pathname === '/store/catalog/context') {
        res.end(
          JSON.stringify({
            region: { id: 'reg_usd', name: 'US', currency_code: 'usd', countries: [] },
            sales_channel_ids: ['sc_default'],
            default_sales_channel_id: 'sc_default',
          })
        )
        return
      }

      if (url.pathname.startsWith('/store/catalog/products/')) {
        res.end(
          JSON.stringify({
            region: { id: 'reg_usd', name: 'US', currency_code: 'usd', countries: [] },
            product: {
              ...STUDIO_PRODUCT,
              description: '<p>Bespoke atelier piece.</p>',
              specifications: '<p>14K/18K solid gold.</p>',
              media: [{ type: 'image', url: STUDIO_PRODUCT.thumbnail }],
              options: [],
              categories: [{ id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' }],
              tags: [],
              variants: [],
            },
          })
        )
        return
      }

      if (url.pathname === `/store/payment-cards/${VALID_CARD_TOKEN}` && req.method === 'GET') {
        assert.equal(req.headers.authorization, undefined, 'card GET must never send customer auth')
        assert.equal(req.headers.cookie, undefined, 'card GET must never send cookies')
        res.end(
          JSON.stringify({
            id: 'cc_waveb_1',
            card_no: 'PC-2026-492B',
            status: 'open',
            effective_status: 'open',
            masked_customer_email: 'b***@365d4u.test',
            requires_matching_email: false,
            currency_code: 'usd',
            total_amount_cents: 15000,
            suggested_total_cents: 15000,
            expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
            ocean_over_limit: false,
            ocean_exempt: false,
            receipt: null,
            pending_attempt: cardPendingAttempt,
            payment_policy: {
              methods: {
                paypal_ppcp: { enabled: true },
                ocean_card: { enabled: true },
                ocean_applepay: { enabled: true },
                klarna: { enabled: true },
                afterpay: { enabled: true },
              },
              ocean_embedded: { enabled: true, applepay_enabled: true, sandbox: false },
              applepay_hosted: false,
              ocean_sandbox: false,
              ocean: { enabled: true, threshold: 1000, currency: 'usd' },
              installment_currencies: ['USD'],
              installment_countries: ['US'],
            },
            items: [
              {
                item_type: 'custom_order',
                target_type: 'custom_order',
                custom_order_id: 'co_waveb_1',
                custom_order_no: 'CD-1024',
                item_kind: 'deposit',
                label: 'Bespoke Diamond Lion Medallion Deposit',
                amount_cents: 15000,
                suggested_amount_cents: 15000,
                allow_customer_deselect: false,
              },
            ],
          })
        )
        return
      }

      if (
        url.pathname === `/store/payment-cards/${VALID_CARD_TOKEN}/payment-intents` &&
        req.method === 'POST'
      ) {
        const body = await readJson(req)
        cardIntentCalls.push(body)
        const provider = String(body.payment_provider || 'paypal_ppcp')
        res.statusCode = 201
        res.end(
          JSON.stringify({
            id: `pi_waveb_${cardIntentCalls.length}`,
            intent_no: `PI-WAVEB-${cardIntentCalls.length}`,
            return_ref: `rt_waveb_${cardIntentCalls.length}_${'A'.repeat(30)}`,
            status: 'pending_gateway',
            payment_provider: provider,
            amount_cents: 15000,
            currency_code: 'usd',
            session:
              provider === 'paypal_ppcp'
                ? { approval_url: 'https://www.sandbox.paypal.com/checkoutnow?token=waveb-card' }
                : provider === 'klarna'
                  ? {
                      kind: 'ocean_redirect',
                      method: 'Klarna',
                      sandbox: false,
                      approval_url: 'https://secure.oceanpayment.com/gateway/service/pay?method=klarna',
                    }
                  : { mode: 'embedded', method: 'Credit Card', sandbox: false, fields: { order_number: 'waveb-card-1' } },
          })
        )
        return
      }

      if (url.pathname === '/store/invoices/200999' && req.method === 'GET') {
        res.end(
          JSON.stringify({
            invoice: {
              display_id: 200999,
              id: 'order_waveb_inv',
              status: 'unpaid',
              payment_path: `/pay/${VALID_INVOICE_TOKEN}`,
              amount: 280,
              currency_code: 'usd',
              email: invoiceEmail,
              shipping_address: null,
              billing_address: null,
              items: [{ title: 'Custom Concierge Balance Invoice', quantity: 1, unit_price: 280 }],
              payment_choice: { provider_id: 'pp_paypal_paypal', version: 1 },
              ocean_allowed: true,
              payment_config: { ocean_sandbox: false, applepay_enabled: true, applepay_hosted: false },
              payment_methods: FULL_POLICY_METHODS,
            },
          })
        )
        return
      }

      if (url.pathname === `/store/invoices/by-token/${VALID_INVOICE_TOKEN}` && req.method === 'GET') {
        invoiceAuthHeadersSeen.push(req.headers.authorization)
        res.end(
          JSON.stringify({
            invoice: {
              display_id: 200999,
              id: 'order_waveb_inv',
              status: 'unpaid',
              payment_path: `/pay/${VALID_INVOICE_TOKEN}`,
              amount: 280,
              currency_code: 'usd',
              email: invoiceEmail,
              shipping_address: null,
              billing_address: null,
              items: [{ title: 'Custom Concierge Balance Invoice', quantity: 1, unit_price: 280 }],
              payment_choice: { provider_id: 'pp_paypal_paypal', version: 1 },
              ocean_allowed: true,
              payment_config: { ocean_sandbox: false, applepay_enabled: true, applepay_hosted: false },
              payment_methods: FULL_POLICY_METHODS,
            },
          })
        )
        return
      }

      if (
        url.pathname === `/store/invoices/by-token/${VALID_INVOICE_TOKEN}/complete` &&
        req.method === 'POST'
      ) {
        invoiceAuthHeadersSeen.push(req.headers.authorization)
        res.end(
          JSON.stringify({
            invoice: {
              display_id: 200999,
              id: 'order_waveb_inv',
              status: 'unpaid',
              payment_path: `/pay/${VALID_INVOICE_TOKEN}`,
              amount: 280,
              currency_code: 'usd',
              email: invoiceEmail,
              shipping_address: null,
              billing_address: null,
              items: [{ title: 'Custom Concierge Balance Invoice', quantity: 1, unit_price: 280 }],
              payment_choice: { provider_id: 'pp_paypal_paypal', version: 1 },
              ocean_allowed: true,
              payment_config: { ocean_sandbox: false, applepay_enabled: true, applepay_hosted: false },
              payment_methods: FULL_POLICY_METHODS,
            },
          })
        )
        return
      }

      if (
        url.pathname === `/store/invoices/by-token/${VALID_INVOICE_TOKEN}/method` &&
        req.method === 'POST'
      ) {
        const body = await readJson(req)
        invoiceAuthHeadersSeen.push(req.headers.authorization)
        res.end(
          JSON.stringify({
            invoice: {
              display_id: 200999,
              id: 'order_waveb_inv',
              status: 'unpaid',
              payment_path: `/pay/${VALID_INVOICE_TOKEN}`,
              amount: 280,
              currency_code: 'usd',
              email: invoiceEmail,
              shipping_address: null,
              billing_address: null,
              items: [{ title: 'Custom Concierge Balance Invoice', quantity: 1, unit_price: 280 }],
              payment_choice: { provider_id: String(body.provider_id || 'pp_paypal_paypal'), version: 2 },
              ocean_allowed: true,
              payment_config: { ocean_sandbox: false, applepay_enabled: true, applepay_hosted: false },
              payment_methods: FULL_POLICY_METHODS,
            },
          })
        )
        return
      }

      if (
        url.pathname === `/store/invoices/by-token/${VALID_INVOICE_TOKEN}/payment` &&
        req.method === 'POST'
      ) {
        const body = await readJson(req)
        invoiceAuthHeadersSeen.push(req.headers.authorization)
        invoicePaymentCalls.push(body)
        const provider = String(body.provider_id || 'pp_paypal_paypal')
        res.end(
          JSON.stringify({
            payment_choice: { provider_id: provider, version: 3 },
            session: {
              id: `inv_sess_${invoicePaymentCalls.length}`,
              provider_id: provider,
              data:
                provider === 'pp_oceanpayment-klarna_oceanpayment'
                  ? {
                      mode: 'installment',
                      sandbox: false,
                      method: 'Klarna',
                      approval_url: 'https://secure.oceanpayment.com/gateway/service/pay?method=klarna-inv',
                    }
                  : { approval_url: 'https://www.sandbox.paypal.com/checkoutnow?token=waveb-inv' },
            },
          })
        )
        return
      }

      if (url.pathname === '/store/tracking/events' && req.method === 'POST') {
        res.statusCode = 202
        res.end(JSON.stringify({ event_id: 'evt_waveb', queued: false }))
        return
      }

      res.statusCode = 404
      res.end(JSON.stringify({ message: 'Not found' }))
    })

    await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', resolve))
    const upstreamPort = (upstream.address() as AddressInfo).port
    upstreamOrigin = `http://127.0.0.1:${upstreamPort}`

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      MEDUSA_BACKEND_URL: upstreamOrigin,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: upstreamOrigin,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_waveb',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_waveb',
      STOREFRONT_COOKIE_SECRET: 'item492_waveb_test_secret_at_least_32_chars',
      APP_ORIGIN: expectedOrigin,
      NEXT_PUBLIC_SITE_URL: expectedOrigin,
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
    }

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM492_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item492-waveb-'))
      cwd = path.join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(path.resolve(WEB_ROOT, '../../packages'), path.join(workspace, 'packages'), 'dir')
      for (const file of [
        'src',
        'public',
        'package.json',
        'next.config.ts',
        'postcss.config.mjs',
        'tsconfig.json',
      ]) {
        await cp(path.join(WEB_ROOT, file), path.join(cwd, file), { recursive: true })
      }
      await promisify(execFile)(process.execPath, [cli, 'build'], { cwd, env })
    }

    nextProc = spawn(
      process.execPath,
      [cli, 'start', '-H', '127.0.0.1', '-p', String(nextPort)],
      { cwd, env }
    )
    origin = await new Promise<string>((resolve, reject) => {
      let out = ''
      const timer = setTimeout(() => reject(new Error(out)), 25000)
      nextProc!.once('exit', () => {
        clearTimeout(timer)
        reject(new Error(out))
      })
      nextProc!.once('error', reject)
      nextProc!.stderr?.on('data', (d) => {
        out += d
      })
      nextProc!.stdout?.on('data', (d) => {
        out += d
        const match = out.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (match && out.includes('Ready in')) {
          clearTimeout(timer)
          resolve(match[0])
        }
      })
    })

    browser = await chromium.launch()
  })

  after(async () => {
    await page?.close().catch(() => {})
    await browser?.close().catch(() => {})
    if (nextProc?.pid && nextProc.exitCode == null && nextProc.signalCode == null) {
      const stopped = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      const force = setTimeout(() => nextProc?.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(force)
    }
    if (upstream) {
      await new Promise<void>((resolve) => upstream!.close(() => resolve()))
    }
    if (workspace) {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  async function createFreshPage(viewport = { width: 1280, height: 900 }) {
    await page?.close().catch(() => {})
    page = await browser!.newPage({
      baseURL: origin,
      viewport,
      extraHTTPHeaders: { 'X-Real-IP': '203.0.113.45' },
    })
    page.setDefaultTimeout(10000)
    await page.addInitScript('window.ApplePaySession = { canMakePayments: function() { return true; } };')
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (
        url.hostname === 'www.sandbox.paypal.com' ||
        url.hostname === 'secure.oceanpayment.com'
      ) {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: `<!doctype html><html><body><h1>Mock Gateway ${url.hostname}${url.search}</h1></body></html>`,
        })
        return
      }
      if (url.pathname.startsWith('/vendor/oceanpayment-')) {
        await route.fulfill({
          contentType: 'application/javascript',
          body: `
            window.Oceanpayment = {
              init() {
                const node = document.getElementById('oceanpayment-element');
                if (node) node.innerHTML = '<iframe id="oceanpayment-iframe-card" width="100%" height="140" srcdoc="<body>card</body>"></iframe>';
              },
              checkout() {}
            };
          `,
        })
        return
      }
      if (url.origin === origin || url.origin === upstreamOrigin) {
        await route.continue()
        return
      }
      await route.fulfill({ status: 204, body: '' })
    })
    return page
  }

  async function signInPage(p: Page) {
    const host = new URL(origin).hostname
    await p.context().addCookies([
      { name: ACCESS_COOKIE_NAME, value: 'at_waveb_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
      { name: REFRESH_COOKIE_NAME, value: 'rt_waveb_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
      { name: DEVICE_ID_COOKIE_NAME, value: VALID_DEVICE_ID, domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
    ])
  }

  async function assertCleanNarrowPaymentPage(p: Page, prefix: 'checkout' | 'card' | 'invoice') {
    await p.setViewportSize({ width: 390, height: 844 })
    const payBtn = p.getByTestId(`${prefix}-pay-button`)
    await payBtn.waitFor({ state: 'visible' })
    assert.equal(await p.getByTestId(`${prefix}-mobile-sticky-bar`).count(), 0)
    assert.equal(await p.getByTestId(`${prefix}-mobile-pay-button`).count(), 0)
    assert.equal(await p.getByTestId('floating-contact-widget').count(), 0)
    assert.equal(await p.getByTestId('mobile-bottom-tabbar').count(), 0)
    const position = await payBtn.evaluate((el) => getComputedStyle(el).position)
    assert.notEqual(position, 'fixed', `${prefix}-pay-button must be in-flow on narrow screens`)
    const mainText = await p.getByRole('main').innerText()
    assert.doesNotMatch(
      mainText,
      /We'll use this email to send you|checking out as a guest|Enter the address where you want your order delivered|Enter the billing address that matches|Enter the payer's email|Enter the delivery address for this payment record|We'll send your deposit receipt/i,
      `${prefix}: verbose form field helper copy must be removed`
    )
  }

  beforeEach(async () => {
    sessionCustomerEmail = 'boss.buyer@365d4u.test'
    cardPendingAttempt = null
    cardIntentCalls = []
    invoiceEmail = ''
    invoicePaymentCalls = []
    invoiceAuthHeadersSeen = []
    await createFreshPage()
  })

  it('blocks bare /pay and internal /account/custom-orders/* with 404 while preserving /account/custom-orders/studio/[orderNo] and /account/orders', async () => {
    for (const blockedPath of ['/pay', '/pay?foo=1', '/account/custom-orders', '/account/custom-orders/co_test_123']) {
      const res = await fetch(`${origin}${blockedPath}`, { redirect: 'manual' })
      assert.equal(res.status, 404, `${blockedPath} must return 404`)
      assert.equal(res.headers.get('location'), null, `${blockedPath} must NOT redirect`)
    }

    const p = page!
    await p.goto('/pay')
    await p.getByTestId('pay-link-not-found').waitFor({ state: 'visible' })
    assert.equal(await p.getByRole('link', { name: 'Return to Store' }).getAttribute('href'), '/')

    const studioRes = await fetch(`${origin}/account/custom-orders/studio/CD-1024`, { redirect: 'manual' })
    assert.equal(studioRes.status, 200, 'Products 6-stage detail route /account/custom-orders/studio/[orderNo] MUST remain 200')

    const ordersRes = await fetch(`${origin}/account/orders`, { redirect: 'manual' })
    assert.equal(ordersRes.status, 200, '/account/orders MUST remain 200')
  })

  it('keeps all methods usable after a missing-ref conflict and protects verified approvals', async () => {
    const p = page!
    await p.setViewportSize({ width: 375, height: 740 })
    await signInPage(p)
    const cart = {
      id: 'cart_conflict', cart_revision: 'rev_1', currency_code: 'usd', email: sessionCustomerEmail,
      shipping_address: SAMPLE_ADDRESS, billing_address: SAMPLE_ADDRESS, item_count: 1, promotions: [],
      items: [{ id: 'line', product_title: 'Ring', quantity: 1, unit_price: '99.00', line_total: '99.00' }],
      shipping_methods: [{ shipping_option_id: 'std_free' }], item_subtotal: '99.00', total: '99.00',
      shipping_total: '0.00', discount_total: '0.00', tax_total: '0.00',
    }
    let state = 'missing'
    const writes: string[] = []
    await p.route('**/account/api/**', route => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (path.endsWith('/auth/session')) return route.continue()
      if (path.endsWith('/cart') || path.endsWith('/cart/bind')) return route.fulfill({ json: { cart } })
      if (path.endsWith('/addresses')) return route.fulfill({ json: { addresses: [] } })
      if (path.endsWith('/payment-methods')) return route.fulfill({ json: {
        methods: FULL_POLICY_METHODS, applepay_enabled: true, applepay_hosted: false, ocean_sandbox: false, ocean: { enabled: true, threshold: 1000 },
      } })
      if (path.endsWith('/address')) return route.fulfill({ json: { cart,
        shipping_options: [{ id: 'std_free', name: 'Free shipping', amount: '0.00', is_free: true }],
      } })
      if (req.method() !== 'GET' && path.includes('/checkout/')) writes.push(path.split('/').at(-1)!)
      if (path.endsWith('/prepare')) return route.fulfill({ json: { prepared: true } })
      if (path.endsWith('/payment')) return route.fulfill({ status: 409, json: { code: 'CHECKOUT_ALREADY_IN_PROGRESS' } })
      if (path.endsWith('/status') && state !== 'missing') return route.fulfill({ json: {
        cart_id: cart.id, cart_revision: cart.cart_revision, attempt_ref: 'chk_original',
        provider_id: 'pp_oceanpayment-klarna_oceanpayment', state, safe_to_retry: false, klarna_approved: true, amount: '99.00', currency_code: 'usd',
      } })
      return route.fulfill({ status: 404, json: { code: 'CHECKOUT_SESSION_MISSING' } })
    })
    await p.goto('/checkout', { waitUntil: 'networkidle' })
    await p.getByTestId('payment-method-pp_paypal_paypal').click()
    const rejected = p.waitForResponse(r => r.url().endsWith('/checkout/payment') && r.status() === 409)
    await p.getByTestId('checkout-pay-button').click()
    await rejected
    await p.locator('[data-testid="checkout-pay-button"]:enabled').waitFor()
    assert.equal(await p.getByTestId('checkout-payment-recovery').count(), 0)
    assert.equal(await p.locator('a[href="/checkout/return"]').count(), 0)
    assert.equal(await p.locator('#express-paypal').count(), 0)
    for (const { id } of FULL_POLICY_METHODS)
      assert.equal(await p.getByTestId('payment-method-' + id).isDisabled(), false)
    await p.getByTestId('payment-method-pp_oceanpayment-klarna_oceanpayment').click()
    assert.equal(await p.getByTestId('checkout-pay-button').isDisabled(), false)
    assert.deepEqual(writes, ['prepare', 'payment'])
    state = 'verifying'
    await p.reload({ waitUntil: 'networkidle' })
    assert.equal(await p.getByTestId('checkout-pay-button').count(), 0)
    for (const { id } of FULL_POLICY_METHODS)
      assert.equal(await p.getByTestId('payment-method-' + id).isDisabled(), true)
    assert.deepEqual(writes, ['prepare', 'payment'])
  })

  it('uses the exact stateless return in a fresh browser, without a second payment or a cart mutation', async () => {
    const p = page!
    const rt = 'rt_' + 'a'.repeat(43)
    const calls: unknown[] = []
    let result: Record<string, unknown> = {}
    await p.route('**/account/api/**', route => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (path.endsWith('/return-confirm')) {
        assert.equal(req.method(), 'POST')
        assert.equal(req.headers().cookie, undefined)
        calls.push(req.postDataJSON())
        return route.fulfill({ json: { amount: '99.00', currency_code: 'usd', safe_to_retry: false, ...result } })
      }
      if (path.endsWith('/receipt')) return route.fulfill({ json: { order: { attempt_ref: 'chk_other' } } })
      return route.fulfill({ status: 404, json: { code: 'CHECKOUT_SESSION_MISSING' } })
    })
    result = { state: 'completed', order: { display_id: '8001', total: '99.00', currency_code: 'usd', status: 'pending' } }
    await p.goto('/checkout/return?ref=chk_499&rt=' + rt + '&token=PP499&PayerID=BUYER')
    await p.getByText('Order Confirmed', { exact: true }).waitFor()
    assert.match(await p.getByTestId('checkout-return-confirmed').innerText(), /8001/)
    assert.deepEqual(calls, [{ rt, provider_token: 'PP499' }])
    for (const approved of [{ klarna_approved: true }, { afterpay_approved: true }, { state: 'captured_order_pending' }]) {
      result = { state: 'verifying', ...approved }
      await p.goto('/checkout/return?rt=' + rt)
      await p.getByText('Payment Approved', { exact: true }).waitFor()
      await p.getByText('No further payment is needed.', { exact: true }).waitFor()
      assert.equal(await p.getByRole('link', { name: 'Return to Checkout', exact: true }).count(), 0)
      assert.equal(await p.getByTestId('checkout-return-loading').isVisible(), false)
    }
    for (const [state, label] of [['declined','Payment Declined'], ['expired','Checkout Session Expired']]) {
      result = { state, safe_to_retry: true }
      await p.goto('/checkout/return?ref=chk_499&rt=' + rt)
      for (let i = 0; i < 3; i++) {
        if (i) await p.reload()
        await p.getByText(label, { exact: true }).waitFor()
        await p.getByRole('link', { name: 'Return to Checkout' }).waitFor()
        assert.equal(await p.getByTestId('checkout-return-missing').count(), 0)
      }
    }
    result = { state: 'cancelled', safe_to_retry: true }
    await p.goto('/checkout/return?ref=chk_499&rt=' + rt)
    await p.waitForURL('**/checkout')
    assert.equal(await p.getByText('Payment Declined').count(), 0)
    await p.goto('/checkout/return?rt=' + rt + '&cancelled=1&token=PP499')
    await p.waitForURL('**/checkout')
    assert.deepEqual(calls.at(-1), { rt, cancelled: true })
  })

  it('passes explicit cancellation on a cross-browser payment card return', async () => {
    const p = page!
    const ref = 'rt_' + 'c'.repeat(43)
    const requests: unknown[] = []
    await p.route('**/store/payment-cards/returns/confirm', route => {
      requests.push(route.request().postDataJSON())
      return route.fulfill({ json: { status: 'cancelled', safe_to_retry: true } })
    })
    await p.goto('/pay/return?target=card&ref=' + ref + '&cancelled=1&token=PP499')
    await p.getByText('Payment Not Completed', { exact: true }).waitFor()
    await p.getByText(/haven’t been charged.*safely return/).waitFor()
    assert.deepEqual(requests, [{ return_ref: ref, cancelled: true }])
  })

  it('offers a direct checkout exit and read-only checks for a bare return with no browser session', async () => {
    const p = page!
    await p.setViewportSize({ width: 375, height: 740 })
    const requests: string[] = []
    await p.route('**/account/api/**', route => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (path.includes('/checkout/')) requests.push(req.method() + ' ' + path.split('/').at(-1))
      return route.fulfill({ status: 404, json: { code: 'CHECKOUT_SESSION_MISSING' } })
    })
    await p.goto('/checkout/return')
    const panel = p.getByTestId('checkout-return-missing')
    await panel.getByRole('button', { name: 'Check payment status' }).click()
    await panel.getByText(/still can’t verify/).waitFor()
    assert.deepEqual(requests, ['GET status', 'GET status'])
    await panel.locator('a[href="/checkout"]').click()
    await p.waitForURL('**/checkout')
  })

  it('returns to editable /checkout with return_ref instead of locking on awaiting_provider', async () => {
    const p = page!
    const ref = 'chk_original'
    const cart = {
      id: 'cart_return_ref', cart_revision: 'rev_1', currency_code: 'usd', email: sessionCustomerEmail,
      shipping_address: SAMPLE_ADDRESS, billing_address: SAMPLE_ADDRESS, item_count: 1, promotions: [],
      items: [{ id: 'line', product_title: 'Ring', quantity: 1, unit_price: '99.00', line_total: '99.00' }],
      shipping_methods: [{ shipping_option_id: 'std_free' }], item_subtotal: '99.00', total: '99.00',
      shipping_total: '0.00', discount_total: '0.00', tax_total: '0.00',
    }
    const writes: string[] = []
    const statusRefs: Array<string | null> = []
    await p.route('**/account/api/**', route => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.pathname.endsWith('/cart') || url.pathname.endsWith('/cart/bind')) return route.fulfill({ json: { cart } })
      if (url.pathname.endsWith('/addresses')) return route.fulfill({ json: { addresses: [] } })
      if (url.pathname.endsWith('/payment-methods')) return route.fulfill({ json: {
        methods: FULL_POLICY_METHODS, applepay_enabled: true, applepay_hosted: false, ocean_sandbox: false, ocean: { enabled: true, threshold: 1000 },
      } })
      if (req.method() !== 'GET') {
        writes.push(url.pathname + '?' + req.postDataJSON().ref)
        return route.fulfill({ status: 404, json: { code: 'CHECKOUT_SESSION_MISSING' } })
      }
      if (url.pathname.endsWith('/status')) {
        statusRefs.push(url.searchParams.get('ref'))
        return route.fulfill({ json: {
          state: 'awaiting_provider', attempt_ref: ref, cart_id: cart.id, provider_id: 'pp_paypal_paypal', safe_to_retry: false,
        } })
      }
      return route.fulfill({ status: 404, json: { code: 'CHECKOUT_SESSION_MISSING' } })
    })
    await p.goto('/checkout/return?ref=' + ref)
    await p.waitForURL((u) => u.pathname === '/checkout')
    await p.locator('[data-testid="checkout-pay-button"]:enabled').waitFor()
    await p.waitForFunction(() => !new URL(window.location.href).searchParams.has('return_ref'))
    assert.deepEqual(writes, ['/account/api/checkout/complete?' + ref])
    assert.ok(statusRefs.includes(ref))
    assert.equal(await p.getByText(/Verifying Payment Status|Payment Confirmation Pending/i).count(), 0)
    for (const { id } of FULL_POLICY_METHODS) {
      assert.equal(await p.getByTestId('payment-method-' + id).isDisabled(), false)
    }
  })

  it('never reposts on a missing return and only accepts a receipt for the exact ref', async () => {
    const p = page!
    await p.setViewportSize({ width: 375, height: 740 })
    let receiptRef = 'chk_other'
    const writes: string[] = []
    await p.route('**/account/api/**', route => {
      const req = route.request()
      const url = new URL(req.url())
      if (req.method() !== 'GET') writes.push(url.pathname)
      if (url.pathname.endsWith('/receipt')) return route.fulfill({ json: { order: {
        attempt_ref: receiptRef, id: 'order_r', display_id: '42', total: '99.00', currency_code: 'usd',
      } } })
      return route.fulfill({ status: 404, json: { code: 'CHECKOUT_SESSION_MISSING' } })
    })
    await p.goto('/checkout/return?ref=chk_original')
    const missing = p.getByTestId('checkout-return-missing')
    await missing.waitFor()
    assert.equal(await missing.locator('a[href="/checkout"]').count(), 1)
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    receiptRef = 'chk_original'
    await missing.getByRole('button', { name: 'Check payment status' }).click()
    await p.waitForURL('**/checkout/success')
    assert.deepEqual(writes, ['/account/api/checkout/complete'])
  })

  it('/checkout: auto-prefills signed-in email even with null cart.email & revision bump, stays unlocked after unpaid Klarna Back (no 409 lock), and renders 0 narrow floating bars', async () => {
    const p = page!
    await signInPage(p)
    const cart = {
      id: 'cart_waveb_1',
      cart_revision: 'rev_1',
      currency_code: 'usd',
      email: null as string | null,
      shipping_address: SAMPLE_ADDRESS,
      billing_address: SAMPLE_ADDRESS,
      item_count: 1,
      promotions: [],
      items: [{ id: 'li_1', product_title: '14K VVS Chain', quantity: 1, unit_price: '299.00', line_total: '299.00' }],
      shipping_methods: [{ shipping_option_id: 'std_free' }],
      item_subtotal: '299.00',
      total: '299.00',
      shipping_total: '0.00',
      discount_total: '0.00',
      tax_total: '0.00',
    }
    const paymentProviders: string[] = []
    let activeKlarna = false
    await p.route('**/account/api/**', (route) => {
      const reqPath = new URL(route.request().url()).pathname
      if (reqPath === '/account/api/auth/session') return route.continue()
      if (reqPath === '/account/api/cart') return route.fulfill({ json: { cart } })
      if (reqPath === '/account/api/cart/bind') return route.fulfill({ json: { cart: { ...cart, cart_revision: 'rev_2' } } })
      if (reqPath === '/account/api/addresses') return route.fulfill({ json: { addresses: [] } })
      if (reqPath === '/account/api/checkout/payment-methods') {
        return route.fulfill({
          json: {
            methods: FULL_POLICY_METHODS,
            applepay_enabled: true,
            applepay_hosted: false,
            ocean_sandbox: false,
            ocean: { enabled: true, threshold: 1000 },
          },
        })
      }
      if (reqPath === '/account/api/checkout/status') {
        if (!activeKlarna) return route.fulfill({ status: 404, json: {} })
        return route.fulfill({
          json: {
            attempt_ref: 'chk_waveb_klarna',
            cart_id: cart.id,
            cart_revision: 'rev_2',
            provider_id: 'pp_oceanpayment-klarna_oceanpayment',
            state: 'awaiting_provider',
            safe_to_retry: false,
            action: { kind: 'ocean_redirect', method: 'Klarna', sandbox: false, approval_url: 'https://secure.oceanpayment.com/klarna-wb' },
          },
        })
      }
      if (reqPath === '/account/api/checkout/cancel') {
        activeKlarna = false
        return route.fulfill({ json: { attempt_ref: 'chk_waveb_klarna', cart_id: cart.id,
          provider_id: 'pp_oceanpayment-klarna_oceanpayment', state: 'cancelled', safe_to_retry: true } })
      }
      if (reqPath === '/account/api/checkout/address') {
        return route.fulfill({
          json: {
            cart: { ...cart, cart_revision: 'rev_2', email: sessionCustomerEmail },
            shipping_options: [{ id: 'std_free', name: 'Free shipping', amount: '0.00', is_free: true }],
          },
        })
      }
      if (reqPath === '/account/api/checkout/prepare') return route.fulfill({ json: { prepared: true } })
      if (reqPath === '/account/api/checkout/payment') {
        const body = route.request().postDataJSON() as { provider_id: string }
        paymentProviders.push(body.provider_id)
        if (body.provider_id === 'pp_oceanpayment-klarna_oceanpayment') {
          activeKlarna = true
          return route.fulfill({
            json: {
              attempt_ref: 'chk_waveb_klarna',
              state: 'awaiting_provider',
              provider_id: body.provider_id,
              cart_id: cart.id,
              cart_revision: 'rev_2',
              action: { kind: 'ocean_redirect', method: 'Klarna', sandbox: false, approval_url: 'https://secure.oceanpayment.com/klarna-wb' },
            },
          })
        }
        return route.fulfill({
          json: {
            attempt_ref: 'chk_waveb_pp',
            state: 'awaiting_provider',
            provider_id: body.provider_id,
            cart_id: cart.id,
            cart_revision: 'rev_2',
            action: { kind: 'paypal_redirect', approval_url: 'https://www.sandbox.paypal.com/checkoutnow?token=waveb-chk' },
          },
        })
      }
      return route.fulfill({ status: 404, json: {} })
    })

    await p.goto('/checkout', { waitUntil: 'networkidle' })
    await p.waitForFunction(
      (expected) => (document.getElementById('checkout-email') as HTMLInputElement | null)?.value === expected,
      sessionCustomerEmail
    )

    const dialogs: string[] = []
    p.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss() })
    // Choose Klarna -> leave -> go Back unpaid -> zero deadlock banner, all 5 radios unlocked, 1-click switch to PayPal!
    await p.getByTestId('payment-method-pp_oceanpayment-klarna_oceanpayment').click()
    await p.getByTestId('checkout-pay-button').click()
    await p.waitForURL('https://secure.oceanpayment.com/klarna-wb')
    await p.goBack()
    await p.locator('[data-testid="checkout-pay-button"]:enabled').waitFor()
    assert.equal(await p.getByText(/We couldn’t confirm cancellation|We couldn't confirm cancellation/i).count(), 0)
    assert.equal(await p.getByText('Pending Klarna payment').count(), 0)
    for (const id of FULL_POLICY_METHODS.map((m) => m.id)) {
      assert.equal(await p.getByTestId(`payment-method-${id}`).isDisabled(), false, `${id} must remain unlocked`)
    }

    await assertCleanNarrowPaymentPage(p, 'checkout')

    // Switch straight to PayPal & pay
    await p.getByTestId('payment-method-pp_paypal_paypal').click()
    await p.getByTestId('checkout-pay-button').click()
    await p.waitForURL('https://www.sandbox.paypal.com/checkoutnow?token=waveb-chk')
    assert.deepEqual(dialogs, [])
    assert.deepEqual(paymentProviders, ['pp_oceanpayment-klarna_oceanpayment', 'pp_paypal_paypal'])
  })

  it('/pay/[token] & /pay/deposit/[handle]: unpaid pending_attempt (unapproved / signed_no_order) stays unlocked with signed-in email prefill and 0 narrow floating bars', async () => {
    const p = page!
    await signInPage(p)
    cardPendingAttempt = {
      intent_id: 'pi_old_unapproved',
      intent_no: 'PI-OLD-1',
      payment_provider: 'paypal_ppcp',
      status: 'pending_gateway',
      status_classification: 'unapproved',
      can_request_cancel: true,
      manual_review: false,
    }

    await p.goto(`/pay/${VALID_CARD_TOKEN}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.getByText('Payment Confirmation Pending').count(), 0)
    await p.waitForFunction(
      (expected) => (document.getElementById('card-email') as HTMLInputElement | null)?.value === expected,
      sessionCustomerEmail
    )
    for (const ch of ['paypal_ppcp', 'ocean_card', 'ocean_applepay', 'klarna', 'afterpay']) {
      assert.equal(await p.getByTestId(`card-payment-method-${ch}`).isDisabled(), false)
    }

    await assertCleanNarrowPaymentPage(p, 'card')

    // Fill address & switch directly to Klarna -> submits smoothly without any yellow lock
    await p.locator('#card-shipping-first-name').fill('Alex')
    await p.locator('#card-shipping-last-name').fill('Morgan')
    await p.locator('#card-shipping-address-1').fill('725 Fifth Avenue')
    await p.locator('#card-shipping-city').fill('New York')
    await p.locator('#card-shipping-province').selectOption('NY')
    await p.locator('#card-shipping-postal-code').fill('10022')
    await p.locator('#card-shipping-phone').fill('+12125550194')
    await p.getByTestId('card-payment-method-klarna').click()
    await p.getByTestId('card-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'secure.oceanpayment.com')
    assert.equal(cardIntentCalls.at(-1)?.payment_provider, 'klarna')

    // Direct deposit page also has 0 narrow floating bars
    await p.goto('/pay/deposit/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await assertCleanNarrowPaymentPage(p, 'card')
  })

  it('/payit/[id]/[token]: auto-prefills signed-in email when invoice email is blank (0 auth leaked to invoice API), keeps unpaid return & contact edits unlocked, and renders 0 narrow floating bars', async () => {
    const p = page!
    await signInPage(p)
    invoiceEmail = ''

    await p.goto(`/payit/200999/${VALID_PAYIT_KEY}?payment_return=1`, { waitUntil: 'networkidle' })
    await p.getByTestId('invoice-unpaid-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.getByText('Payment Confirmation Pending').count(), 0)
    assert.equal(await p.getByText('Payment Failed', { exact: true }).count(), 0)
    assert.equal(new URL(p.url()).searchParams.has('payment_return'), false)
    assert.equal(await p.getByText(/could not verify its contact details/i).count(), 0)
    await p.waitForFunction(
      (expected) => (document.getElementById('invoice-email') as HTMLInputElement | null)?.value === expected,
      sessionCustomerEmail
    )
    assert.ok(invoiceAuthHeadersSeen.every((h) => h === undefined), 'Invoice API must stay 100% token-only')

    await assertCleanNarrowPaymentPage(p, 'invoice')

    // Edit email + address + switch from PayPal to Klarna and pay directly -> ZERO deadlock red box
    await p.locator('#invoice-email').fill('updated.boss@365d4u.test')
    await p.locator('#invoice-shipping-first-name').fill('Alex')
    await p.locator('#invoice-shipping-last-name').fill('Morgan')
    await p.locator('#invoice-shipping-address-1').fill('725 Fifth Avenue')
    await p.locator('#invoice-shipping-city').fill('New York')
    await p.locator('#invoice-shipping-province').selectOption('NY')
    await p.locator('#invoice-shipping-postal-code').fill('10022')
    await p.locator('#invoice-shipping-phone').fill('+12125550194')
    await p.getByTestId('invoice-method-pp_oceanpayment-klarna_oceanpayment').click()
    assert.equal(await p.getByTestId('invoice-pay-button').isDisabled(), false)
    await p.getByTestId('invoice-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'secure.oceanpayment.com')
    assert.equal(invoicePaymentCalls.at(-1)?.email, 'updated.boss@365d4u.test')
    assert.equal(invoicePaymentCalls.at(-1)?.provider_id, 'pp_oceanpayment-klarna_oceanpayment')
    assert.ok(invoiceAuthHeadersSeen.every((h) => h === undefined))

    // Guest visit on email-less invoice leaves email blank (zero PII leak)
    await createFreshPage({ width: 390, height: 844 })
    await page!.goto(`/payit/200999/${VALID_PAYIT_KEY}`, { waitUntil: 'networkidle' })
    await page!.getByTestId('invoice-unpaid-checkout').waitFor({ state: 'visible' })
    assert.equal(await page!.locator('#invoice-email').inputValue(), '')
  })
})
