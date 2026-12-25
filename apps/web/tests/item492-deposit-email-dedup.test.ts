import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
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
import {
  buildDepositCheckoutPath,
  deriveDepositCardPolicy,
  fetchDepositCardPolicy,
  matchesMaskedEmail,
} from '../src/lib/deposit-checkout-policy.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const VALID_CARD_TOKEN = 'ITEM492ValidCardToken0123456789abcdefghijk_'
const VALID_DEVICE_ID = 'dev_492_1234567890abcdef1234567890ab'

async function allocateFreePort(): Promise<number> {
  const srv = createServer()
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const port = (srv.address() as AddressInfo).port
  await new Promise<void>((resolve) => srv.close(() => resolve()))
  return port
}

describe('Item 492 Wave A Unit: deposit-checkout-policy helpers', () => {
  it('validates and encodes direct deposit paths while rejecting traversal or unsafe handles', () => {
    assert.equal(
      buildDepositCheckoutPath('bespoke-diamond-lion-medallion'),
      '/pay/deposit/bespoke-diamond-lion-medallion'
    )
    assert.equal(
      buildDepositCheckoutPath('  ring_v2.0  '),
      '/pay/deposit/ring_v2.0'
    )
    assert.equal(buildDepositCheckoutPath(''), null)
    assert.equal(buildDepositCheckoutPath('.'), null)
    assert.equal(buildDepositCheckoutPath('..'), null)
    assert.equal(buildDepositCheckoutPath('../evil'), null)
    assert.equal(buildDepositCheckoutPath('foo/bar'), null)
    assert.equal(buildDepositCheckoutPath('bad handle?x=1'), null)
    assert.equal(buildDepositCheckoutPath('a'.repeat(181)), null)
  })

  it('matches masked customer emails case-insensitively without leaking full addresses', () => {
    assert.equal(matchesMaskedEmail('Alice@Example.com', 'a***@example.com'), true)
    assert.equal(matchesMaskedEmail('  buyer@365d4u.test ', 'b***@365d4u.test'), true)
    assert.equal(matchesMaskedEmail('other@example.com', 'a***@example.com'), false)
    assert.equal(matchesMaskedEmail('alice@other.com', 'a***@example.com'), false)
    assert.equal(matchesMaskedEmail(null, 'a***@example.com'), false)
    assert.equal(matchesMaskedEmail('alice@example.com', null), false)
    assert.equal(matchesMaskedEmail('invalid-email', 'i***@example.com'), false)
  })

  it('derives five-channel PaymentCardPolicy from /store/payment-policy and handles embedded vs hosted Apple Pay', () => {
    const derived = deriveDepositCardPolicy({
      methods: [
        { id: 'pp_paypal_paypal', enabled: true },
        { id: 'pp_oceanpayment_oceanpayment', enabled: true },
        { id: 'pp_oceanpayment-applepay_oceanpayment', enabled: true },
        { id: 'pp_oceanpayment-klarna_oceanpayment', enabled: true },
        { id: 'pp_oceanpayment-afterpay_oceanpayment', enabled: true },
      ],
      ocean: { enabled: true, threshold: 1000, currency: 'USD' },
      ocean_sandbox: false,
      applepay_enabled: true,
      ocean_embedded: { enabled: true, applepay_enabled: true, sandbox: false },
      applepay_hosted: false,
    })
    assert.ok(derived)
    assert.deepEqual(derived.methods, {
      paypal_ppcp: { enabled: true },
      ocean_card: { enabled: true },
      ocean_applepay: { enabled: true },
      klarna: { enabled: true },
      afterpay: { enabled: true },
    })
    assert.deepEqual(derived.ocean_embedded, {
      enabled: true,
      applepay_enabled: true,
      sandbox: false,
    })
    assert.equal(derived.ocean_sandbox, false)
    assert.equal(derived.applepay_hosted, false)
    assert.deepEqual(derived.ocean, { enabled: false, threshold: 1000, currency: 'usd' })

    const hostedApplePay = deriveDepositCardPolicy({
      methods: [
        { id: 'pp_paypal_paypal', enabled: true },
        { id: 'pp_oceanpayment-applepay_oceanpayment', enabled: true },
      ],
      ocean_sandbox: true,
      applepay_enabled: true,
      applepay_hosted: true,
    })
    assert.ok(hostedApplePay)
    assert.equal(hostedApplePay.ocean_embedded?.applepay_enabled, false)
    assert.equal(hostedApplePay.applepay_hosted, true)

    assert.equal(deriveDepositCardPolicy(null), null)
    assert.equal(deriveDepositCardPolicy({}), null)
  })

  it('fetches /store/payment-policy with publishable key, credentials omitted, and degrades cleanly on failure', async () => {
    let seenUrl = ''
    let seenInit: RequestInit | undefined
    const env = {
      MEDUSA_BACKEND_URL: 'https://api.365d4u.internal',
      MEDUSA_PUBLISHABLE_KEY: 'pk_492_unit',
    }
    const ok = await fetchDepositCardPolicy({
      env,
      fetchImpl: async (url, init) => {
        seenUrl = String(url)
        seenInit = init
        return new Response(
          JSON.stringify({
            methods: [
              { id: 'pp_paypal_paypal', enabled: true },
              { id: 'pp_oceanpayment_oceanpayment', enabled: true },
            ],
            ocean_sandbox: true,
            applepay_enabled: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      },
    })
    assert.equal(seenUrl, 'https://api.365d4u.internal/store/payment-policy')
    assert.equal(seenInit?.credentials, 'omit')
    assert.equal(new Headers(seenInit?.headers).get('x-publishable-api-key'), 'pk_492_unit')
    assert.equal(ok?.methods.paypal_ppcp.enabled, true)
    assert.equal(ok?.methods.ocean_card.enabled, true)

    const failed = await fetchDepositCardPolicy({
      env,
      fetchImpl: async () => new Response('boom', { status: 503 }),
    })
    assert.equal(failed, null)
  })
})

describe('Item 492 Wave A E2E: Guest 5-channel zero-dedup direct deposit & /pay/[token] logged-in email prefill', () => {
  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let page: Page | null = null
  let origin = ''
  let upstreamOrigin = ''
  let workspace = ''

  let depositCalls: Array<{ path: string; auth: string | null; body: Record<string, unknown> }> = []
  let intentCalls: Array<{ token: string; body: Record<string, unknown> }> = []
  let cardAmountOverrideCents: number | null = null
  let cardRequiresMatch = false
  let cardMaskedEmail = 'c***@365d4u.test'
  let sessionCustomerEmail = 'collector@365d4u.test'
  let returnOutcome: Record<string, unknown> | null = null

  const ELIGIBLE_PRODUCT = {
    id: 'prod_492_lion',
    sales_channel_id: 'sc_default',
    region_id: 'reg_usd',
    handle: 'bespoke-diamond-lion-medallion',
    title: 'Bespoke Diamond Lion Medallion',
    subtitle: 'Custom 3D CAD Sculpt · Hand-Set VVS Moissanite & Solid Gold',
    thumbnail: 'https://img.365d4u.com/item492-lion.svg',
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
      currency_code: 'usd',
      deposit_cents: 10000,
      estimated_total_min_cents: 95000,
      estimated_total_max_cents: 150000,
      estimated_price_note: 'Final quote depends on stone size and karat.',
      self_serve_deposit_enabled: true,
    },
    in_stock: false,
    sale: null,
    rating_avg: 5,
    review_count: 10,
    favorites_count: 42,
    category_handles: ['high-custom', 'pendant'],
    created_at: '2026-12-15T00:00:00.000Z',
  }

  const DISABLED_PRODUCT = {
    ...ELIGIBLE_PRODUCT,
    id: 'prod_492_disabled',
    handle: 'concierge-only-crest',
    title: 'Concierge Only Crest',
    custom_pricing: {
      ...ELIGIBLE_PRODUCT.custom_pricing,
      self_serve_deposit_enabled: false,
    },
  }

  async function readJson(req: import('node:http').IncomingMessage) {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    const text = Buffer.concat(chunks).toString('utf8')
    return text ? (JSON.parse(text) as Record<string, unknown>) : {}
  }

  before(async () => {
    const nextPort = await allocateFreePort()
    const expectedOrigin = `http://127.0.0.1:${nextPort}`

    upstream = createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Accept, x-publishable-api-key'
      )
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      if (req.method === 'OPTIONS') {
        res.statusCode = 204
        res.end()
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
        const handle = decodeURIComponent(url.pathname.slice('/store/catalog/products/'.length))
        const match = [ELIGIBLE_PRODUCT, DISABLED_PRODUCT].find((p) => p.handle === handle)
        if (!match) {
          res.statusCode = 404
          res.end(JSON.stringify({ message: 'Not found' }))
          return
        }
        res.end(
          JSON.stringify({
            region: { id: 'reg_usd', name: 'US', currency_code: 'usd', countries: [] },
            product: {
              ...match,
              description: '<p>Bespoke atelier piece.</p>',
              specifications: '<p>14K/18K solid gold.</p>',
              media: [{ type: 'image', url: match.thumbnail }],
              options: [],
              categories: [{ id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' }],
              tags: [],
              variants: [],
            },
          })
        )
        return
      }

      if (url.pathname === '/store/payment-policy' && req.method === 'GET') {
        res.end(
          JSON.stringify({
            methods: [
              { id: 'pp_paypal_paypal', enabled: true },
              { id: 'pp_oceanpayment_oceanpayment', enabled: true },
              { id: 'pp_oceanpayment-applepay_oceanpayment', enabled: true },
              { id: 'pp_oceanpayment-klarna_oceanpayment', enabled: true },
              { id: 'pp_oceanpayment-afterpay_oceanpayment', enabled: true },
            ],
            ocean: { enabled: true, threshold: 1000, currency: 'usd' },
            ocean_sandbox: false,
            applepay_enabled: true,
            ocean_embedded: { enabled: true, applepay_enabled: true, sandbox: false },
            applepay_hosted: false,
          })
        )
        return
      }

      if (url.pathname === '/store/account/profile' && req.method === 'GET') {
        if (req.headers.authorization !== 'Bearer at_item492_valid') {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Unauthorized' }))
          return
        }
        res.end(
          JSON.stringify({
            id: 'cus_492',
            email: sessionCustomerEmail,
            first_name: 'Alex',
            last_name: 'Collector',
            phone: null,
            has_password: true,
            linked_providers: [],
            active_session_count: 1,
          })
        )
        return
      }

      if (
        (url.pathname === '/store/guest-deposits' ||
          url.pathname === '/store/custom-orders/self-serve-deposit') &&
        req.method === 'POST'
      ) {
        const body = await readJson(req)
        const auth = req.headers.authorization ?? null
        depositCalls.push({ path: url.pathname, auth, body })
        if (url.pathname === '/store/guest-deposits') {
          assert.equal(auth, null)
          assert.match(String(req.headers['x-d4u-deposit-session']), /^[\w-]{43}$/)
          const rawEmail = String(body.email ?? 'guest@example.test').trim().toLowerCase()
          const at = rawEmail.lastIndexOf('@')
          cardMaskedEmail = `${rawEmail[0]}***${rawEmail.slice(at)}`
          cardRequiresMatch = true
        } else {
          assert.equal(auth, 'Bearer at_item492_valid')
          const at = sessionCustomerEmail.lastIndexOf('@')
          cardMaskedEmail = `${sessionCustomerEmail[0]}***${sessionCustomerEmail.slice(at)}`
          cardRequiresMatch = false
        }
        res.statusCode = 201
        res.end(
          JSON.stringify({
            draft_id: 'co_draft_492',
            draft_number: 'D4U-2026-492',
            card_id: 'cc_ss_492',
            card_token: VALID_CARD_TOKEN,
            card_no: 'PC-2026-492',
            pay_path: `/pay/${VALID_CARD_TOKEN}`,
            product_id: ELIGIBLE_PRODUCT.id,
            product_title: ELIGIBLE_PRODUCT.title,
            deposit_cents: cardAmountOverrideCents ?? 10000,
            estimated_total_cents: 95000,
            currency_code: 'usd',
            expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
            reused: false,
          })
        )
        return
      }

      const cardMatch = url.pathname.match(/^\/store\/payment-cards\/([^/]+)$/)
      if (cardMatch && req.method === 'GET') {
        assert.equal(req.headers.authorization, undefined, '/store/payment-cards GET must never send customer auth')
        assert.equal(req.headers.cookie, undefined, '/store/payment-cards GET must never send customer cookies')
        const amount = cardAmountOverrideCents ?? 10000
        res.end(
          JSON.stringify({
            id: 'cc_ss_492',
            card_no: 'PC-2026-492',
            status: 'open',
            effective_status: 'open',
            masked_customer_email: cardMaskedEmail,
            requires_matching_email: cardRequiresMatch,
            currency_code: 'usd',
            total_amount_cents: amount,
            suggested_total_cents: amount,
            expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
            ocean_over_limit: false,
            ocean_exempt: false,
            receipt: null,
            payment_policy: {
              methods: {
                paypal_ppcp: { enabled: true },
                ocean_card: { enabled: true },
                ocean_applepay: { enabled: true },
                klarna: { enabled: true },
                afterpay: { enabled: true },
              },
              ocean_embedded: {
                enabled: true,
                applepay_enabled: true,
                sandbox: false,
              },
              applepay_hosted: false,
              ocean_sandbox: false,
              ocean: { enabled: true, threshold: 1000, currency: 'usd' },
              installment_currencies: ['USD'],
              installment_countries: ['US'],
            },
            items: [
              {
                item_type: 'custom_order',
                target_type: 'custom_draft',
                custom_order_id: 'co_draft_492',
                custom_order_no: 'D4U-2026-492',
                item_kind: 'new_draft_deposit',
                label: ELIGIBLE_PRODUCT.title,
                amount_cents: amount,
                suggested_amount_cents: amount,
                allow_customer_deselect: false,
              },
            ],
          })
        )
        return
      }

      const intentMatch = url.pathname.match(/^\/store\/payment-cards\/([^/]+)\/payment-intents$/)
      if (intentMatch && req.method === 'POST') {
        assert.equal(req.headers.authorization, undefined, 'intent POST must never send customer auth')
        assert.equal(req.headers.cookie, undefined, 'intent POST must never send customer cookies')
        const body = await readJson(req)
        const tok = decodeURIComponent(intentMatch[1])
        intentCalls.push({ token: tok, body })
        const provider = String(body.payment_provider ?? 'paypal_ppcp')
        const intentId = `pi_492_${intentCalls.length}`
        const intentNo = `d4u_ci_492_${intentCalls.length}`
        const returnRef = `rt_item492_${String(intentCalls.length).padStart(32, '0')}`

        res.statusCode = 201
        if (provider === 'ocean_card') {
          res.end(
            JSON.stringify({
              id: intentId,
              intent_no: intentNo,
              return_ref: returnRef,
              status: 'pending_gateway',
              payment_provider: 'ocean_card',
              amount_cents: 10000,
              currency_code: 'usd',
              session: {
                mode: 'embedded',
                method: 'Credit Card',
                sandbox: false,
                fields: {
                  methods: 'Credit Card',
                  order_number: intentNo,
                  order_amount: '100.00',
                  order_currency: 'USD',
                  billing_email: String(body.email ?? ''),
                },
              },
            })
          )
          return
        }
        if (provider === 'ocean_applepay') {
          res.end(
            JSON.stringify({
              id: intentId,
              intent_no: intentNo,
              return_ref: returnRef,
              status: 'pending_gateway',
              payment_provider: 'ocean_applepay',
              amount_cents: 10000,
              currency_code: 'usd',
              session: {
                mode: 'embedded',
                method: 'ApplePay',
                sandbox: false,
                deferred: true,
                fields: {
                  methods: 'ApplePay',
                  order_number: intentNo,
                  order_amount: '100.00',
                  order_currency: 'USD',
                },
              },
            })
          )
          return
        }
        if (provider === 'klarna' || provider === 'afterpay') {
          res.end(
            JSON.stringify({
              id: intentId,
              intent_no: intentNo,
              return_ref: returnRef,
              status: 'pending_gateway',
              payment_provider: provider,
              amount_cents: 10000,
              currency_code: 'usd',
              session: {
                kind: 'ocean_redirect',
                approval_url: `https://secure.oceanpayment.com/gateway/service/pay?method=${provider}`,
              },
            })
          )
          return
        }
        res.end(
          JSON.stringify({
            id: intentId,
            intent_no: intentNo,
            return_ref: returnRef,
            status: 'pending_gateway',
            payment_provider: 'paypal_ppcp',
            amount_cents: 10000,
            currency_code: 'usd',
            session: {
              kind: 'paypal_redirect',
              approval_url: 'https://www.sandbox.paypal.com/checkoutnow?token=item492pp',
            },
          })
        )
        return
      }

      if (url.pathname === '/store/payment-cards/returns/confirm' && req.method === 'POST') {
        res.end(
          JSON.stringify(
            returnOutcome ?? {
              status: 'cancelled',
              safe_to_retry: true,
              intent_id: 'pi_492_1',
            }
          )
        )
        return
      }

      if (url.pathname === '/store/tracking/events' && req.method === 'POST') {
        res.statusCode = 202
        res.end(JSON.stringify({ event_id: 'evt_492', queued: false }))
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
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item492',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item492',
      STOREFRONT_COOKIE_SECRET: 'item492_test_secret_at_least_32_characters_long',
      APP_ORIGIN: expectedOrigin,
      NEXT_PUBLIC_SITE_URL: expectedOrigin,
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
    }

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM492_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item492-'))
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

  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  async function createFreshPage(options?: { applePaySupported?: boolean }) {
    await page?.close().catch(() => {})
    page = await browser!.newPage({
      baseURL: origin,
      viewport: { width: 1440, height: 960 },
    })
    page.setDefaultTimeout(10000)
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    if (options?.applePaySupported) {
      await page.addInitScript(
        'window.ApplePaySession = { canMakePayments: function() { return true; } };'
      )
    }
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/vendor/oceanpayment-applepay-')) {
        await route.fulfill({
          contentType: 'application/javascript',
          body: `
            window.__applePayInits = window.__applePayInits || [];
            window.onePageApplePay = {
              init(sandbox, opts) {
                window.__applePayInits.push({ sandbox, opts });
                const el = document.getElementById('oceanpayment-applepayelement');
                if (el) el.innerHTML = '<button id="mock-applepay-btn" type="button">Apple Pay Wallet</button>';
              },
              checkout(fields) {
                window.__applePayCheckouts = (window.__applePayCheckouts || []).concat([fields]);
              }
            };
          `,
        })
        return
      }
      if (url.pathname.startsWith('/vendor/oceanpayment-')) {
        await route.fulfill({
          contentType: 'application/javascript',
          body: `
            window.__oceanInitCount = window.__oceanInitCount || 0;
            window.__oceanCheckouts = window.__oceanCheckouts || [];
            window.Oceanpayment = {
              init(sandbox, cssUrl) {
                window.__oceanInitCount += 1;
                const node = document.getElementById('oceanpayment-element');
                if (node) {
                  node.innerHTML = '<iframe id="oceanpayment-iframe-card" width="100%" height="140" srcdoc="<!doctype html><html><body><input id=card-num placeholder=Card /></body></html>"></iframe>';
                }
              },
              checkout(fields) {
                window.__oceanCheckouts.push(fields);
              }
            };
          `,
        })
        return
      }
      if (
        url.hostname === 'www.sandbox.paypal.com' ||
        url.hostname === 'secure.oceanpayment.com' ||
        url.hostname === 'test-secure.oceanpayment.com'
      ) {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: `<!doctype html><html><body><h1>Gateway Mock ${url.hostname}${url.search}</h1></body></html>`,
        })
        return
      }
      if (url.origin === origin || url.origin === upstreamOrigin) {
        await route.continue()
        return
      }
      if (route.request().resourceType() === 'image') {
        await route.fulfill({
          status: 200,
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#111"/></svg>',
        })
        return
      }
      if (route.request().resourceType() === 'script') {
        await route.fulfill({ status: 200, contentType: 'application/javascript', body: '' })
        return
      }
      await route.fulfill({ status: 204, body: '' })
    })
    return page
  }

  async function setSignedInCookies(p: Page) {
    const host = new URL(origin).hostname
    await p.context().addCookies([
      {
        name: ACCESS_COOKIE_NAME,
        value: 'at_item492_valid',
        domain: host,
        path: '/account',
        httpOnly: true,
        sameSite: 'Lax',
      },
      {
        name: REFRESH_COOKIE_NAME,
        value: 'rt_item492_valid',
        domain: host,
        path: '/account',
        httpOnly: true,
        sameSite: 'Lax',
      },
      {
        name: DEVICE_ID_COOKIE_NAME,
        value: VALID_DEVICE_ID,
        domain: host,
        path: '/account',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])
  }

  async function fillContact(p: Page, emailValue = 'guest492@example.test') {
    await p.locator('#card-email').fill(emailValue)
    await p.locator('#card-shipping-first-name').fill('Evelyn')
    await p.locator('#card-shipping-last-name').fill('Sterling')
    await p.locator('#card-shipping-address-1').fill('725 Fifth Avenue')
    await p.locator('#card-shipping-city').fill('New York')
    await p.locator('#card-shipping-province').selectOption('NY')
    await p.locator('#card-shipping-postal-code').fill('10022')
    await p.locator('#card-shipping-phone').fill('+12125550194')
  }

  beforeEach(async () => {
    depositCalls = []
    intentCalls = []
    cardAmountOverrideCents = null
    cardRequiresMatch = false
    cardMaskedEmail = 'c***@365d4u.test'
    sessionCustomerEmail = 'collector@365d4u.test'
    returnOutcome = null
    pageErrors.length = 0
    consoleErrors.length = 0
    await createFreshPage()
  })

  it('guest direct deposit with Embedded Ocean Credit Card enters email ONCE, issues card lazily, updates URL to /pay/<token>, and submits SDK WITHOUT remounting iframe', async () => {
    const p = page!
    await p.goto('/pay/deposit/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(depositCalls.length, 0)

    // Select embedded Credit Card -> pre-mounts Ocean iframe once with 0 deposit/intent calls
    await p.getByTestId('card-payment-method-ocean_card').click()
    await p.locator('#oceanpayment-iframe-card').waitFor({ state: 'visible' })
    assert.equal(await p.evaluate(() => (window as unknown as { __oceanInitCount: number }).__oceanInitCount), 1)
    assert.equal(depositCalls.length, 0)
    assert.equal(intentCalls.length, 0)

    await fillContact(p, 'cardguest@example.test')
    await p.getByTestId('card-pay-button').click()

    // Wait for embedded SDK checkout dispatch
    await p.waitForFunction(
      () => ((window as unknown as { __oceanCheckouts?: unknown[] }).__oceanCheckouts?.length ?? 0) === 1
    )

    // URL transitioned smoothly to /pay/<token> AND iframe was NEVER remounted (initCount stayed 1!)
    assert.equal(new URL(p.url()).pathname, `/pay/${VALID_CARD_TOKEN}`)
    assert.equal(await p.evaluate(() => (window as unknown as { __oceanInitCount: number }).__oceanInitCount), 1)
    assert.equal(depositCalls.length, 1)
    assert.equal(depositCalls[0].path, '/store/guest-deposits')
    assert.equal(depositCalls[0].body.email, 'cardguest@example.test')
    assert.equal(intentCalls.length, 1)
    assert.equal(intentCalls[0].body.payment_provider, 'ocean_card')
    assert.equal(intentCalls[0].body.ocean_card_mode, 'embedded')
    assert.equal(intentCalls[0].body.email, 'cardguest@example.test')
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(consoleErrors, [])
  })

  it('guest direct deposit supports PayPal (+ Item 464 cancel return draft restore), Klarna, Afterpay, and embedded Apple Pay', async () => {
    // 1. PayPal + Item 464 return draft restore
    const p = page!
    await p.goto('/pay/deposit/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await fillContact(p, 'ppguest@example.test')
    await p.getByTestId('card-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'www.sandbox.paypal.com')
    assert.equal(depositCalls.length, 1)
    assert.equal(intentCalls[0].body.payment_provider, 'paypal_ppcp')

    // Returning to /pay/<token> after confirmed unpaid return restores Item 464 draft cleanly
    returnOutcome = { status: 'cancelled', safe_to_retry: true, intent_id: 'pi_492_1' }
    await p.goto(`/pay/${VALID_CARD_TOKEN}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.locator('#card-email').inputValue(), 'ppguest@example.test')
    assert.equal(await p.locator('#card-shipping-address-1').inputValue(), '725 Fifth Avenue')

    // 2. Klarna redirect
    await createFreshPage()
    await page!.goto('/pay/deposit/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await fillContact(page!, 'klarnaguest@example.test')
    await page!.getByTestId('card-payment-method-klarna').click()
    await page!.getByTestId('card-pay-button').click()
    await page!.waitForURL((u) => u.hostname === 'secure.oceanpayment.com' && u.search.includes('method=klarna'))
    assert.equal(intentCalls.at(-1)?.body.payment_provider, 'klarna')

    // 3. Afterpay redirect
    await createFreshPage()
    await page!.goto('/pay/deposit/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await fillContact(page!, 'afterpayguest@example.test')
    await page!.getByTestId('card-payment-method-afterpay').click()
    await page!.getByTestId('card-pay-button').click()
    await page!.waitForURL((u) => u.hostname === 'secure.oceanpayment.com' && u.search.includes('method=afterpay'))
    assert.equal(intentCalls.at(-1)?.body.payment_provider, 'afterpay')

    // 4. Embedded Apple Pay wallet flow
    await createFreshPage({ applePaySupported: true })
    await page!.goto('/pay/deposit/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await fillContact(page!, 'appleguest@example.test')
    await page!.getByTestId('card-payment-method-ocean_applepay').click()
    await page!.getByTestId('card-pay-button').click()
    await page!.locator('#mock-applepay-btn').waitFor({ state: 'visible' })
    assert.equal(new URL(page!.url()).pathname, `/pay/${VALID_CARD_TOKEN}`)
    assert.equal(intentCalls.at(-1)?.body.payment_provider, 'ocean_applepay')
    assert.equal(intentCalls.at(-1)?.body.ocean_applepay_mode, 'embedded')
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(consoleErrors, [])
  })

  it('guards against deposit price drift between preview and issued card and renders unavailable fallback for disabled custom handles', async () => {
    const p = page!

    // Disabled handle renders clean fallback without creating a deposit
    await p.goto('/pay/deposit/concierge-only-crest', { waitUntil: 'networkidle' })
    await p.getByTestId('deposit-checkout-unavailable').waitFor({ state: 'visible' })
    assert.equal(depositCalls.length, 0)

    // Price drift guard halts before creating an intent so customer sees updated total first
    cardAmountOverrideCents = 15000
    await p.goto('/pay/deposit/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await fillContact(p, 'drift@example.test')
    await p.getByTestId('card-pay-button').click()
    await p.locator('#card-error-message').waitFor({ state: 'visible' })
    assert.match(await p.locator('#card-error-message').innerText(), /deposit amount was updated/i)
    assert.equal(depositCalls.length, 1)
    assert.equal(intentCalls.length, 0, 'Must NOT charge before customer reviews drifted deposit total')
    assert.match(await p.getByTestId('card-summary-total').innerText(), /\$150\.00/)
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(consoleErrors, [])
  })

  it('/pay/[token] auto-prefills signed-in customer email, preserves manual edits, respects guest mask mismatch, and leaves guest visits empty', async () => {
    // 1. Guest visit to /pay/<token> leaves #card-email empty
    const guestPage = page!
    await guestPage.goto(`/pay/${VALID_CARD_TOKEN}`, { waitUntil: 'networkidle' })
    await guestPage.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await guestPage.locator('#card-email').inputValue(), '')

    // 2. Signed-in customer visit to /pay/<token> auto-prefills their own email & allows manual override
    await setSignedInCookies(guestPage)
    await guestPage.goto(`/pay/${VALID_CARD_TOKEN}`, { waitUntil: 'networkidle' })
    await guestPage.waitForFunction(
      () => (document.querySelector('#card-email') as HTMLInputElement | null)?.value === 'collector@365d4u.test'
    )
    assert.equal(await guestPage.locator('#card-email').inputValue(), 'collector@365d4u.test')

    // User edits email for proxy payment — never overwritten
    await guestPage.locator('#card-email').fill('partner@example.test')
    await guestPage.waitForTimeout(200)
    assert.equal(await guestPage.locator('#card-email').inputValue(), 'partner@example.test')

    // A saved correction on this token takes priority over the signed-in default.
    await guestPage.reload({ waitUntil: 'networkidle' })
    assert.equal(await guestPage.locator('#card-email').inputValue(), 'partner@example.test')

    // 3. Signed-in customer visiting a guest deposit card whose mask does NOT match leaves #card-email empty
    cardRequiresMatch = true
    cardMaskedEmail = 'o***@different.test'
    await guestPage.goto(`/pay/${VALID_CARD_TOKEN + 'fresh'}`, { waitUntil: 'networkidle' })
    await guestPage.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    await guestPage.waitForTimeout(250)
    assert.equal(await guestPage.locator('#card-email').inputValue(), '')

    // 4. Signed-in customer visiting a guest deposit card whose mask DOES match auto-prefills email
    cardMaskedEmail = 'c***@365d4u.test'
    await guestPage.goto(`/pay/${VALID_CARD_TOKEN + 'fresh'}`, { waitUntil: 'networkidle' })
    await guestPage.waitForFunction(
      () => (document.querySelector('#card-email') as HTMLInputElement | null)?.value === 'collector@365d4u.test'
    )
    assert.equal(await guestPage.locator('#card-email').inputValue(), 'collector@365d4u.test')
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(consoleErrors, [])
  })
})
