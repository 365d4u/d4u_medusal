import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { join, resolve } from 'node:path'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { chromium, type Browser, type Page } from 'playwright'
import {
  buildCardPaymentAttemptFingerprint,
  createCardPaymentIntent,
  describeStoreError,
  resolveCardEmbeddedCapabilities,
  StoreApiError,
  validateCardPaymentContact,
  type PaymentCardPolicy,
  type PaymentCardReceipt,
  type PublicCustomOrderCardItem,
  type PublicPaymentCard,
} from '../src/lib/store-api.ts'

const WEB_ROOT = resolve(import.meta.dirname, '..')
const HOST = '127.0.0.1'
const SHOP_HOST = 'shop.example.test'

const BASE_CONTACT = validateCardPaymentContact(
  {
    email: 'payer.385@example.test',
    same_address: true,
    shipping_address: {
      first_name: 'Evelyn',
      last_name: 'Sterling',
      address_1: '725 Fifth Avenue',
      address_2: 'Suite 1400',
      city: 'New York',
      province: 'NY',
      postal_code: '10022',
      country_code: 'US',
      phone: '+12125550194',
    },
    billing_address: {
      first_name: '',
      last_name: '',
      address_1: '',
      address_2: '',
      city: '',
      province: '',
      postal_code: '',
      country_code: 'US',
      phone: '',
    },
  },
  'ocean_card'
).normalized!

const EMBEDDED_FIVE_CHANNEL_POLICY: PaymentCardPolicy = {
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
    sandbox: true,
  },
  applepay_hosted: true,
  ocean_sandbox: false,
  ocean: { enabled: true, threshold: 1000, currency: 'usd' },
  installment_currencies: ['USD'],
  installment_countries: ['US'],
}

const HOSTED_ONLY_POLICY: PaymentCardPolicy = {
  methods: {
    paypal_ppcp: { enabled: true },
    ocean_card: { enabled: true },
    ocean_applepay: { enabled: true },
    klarna: { enabled: true },
    afterpay: { enabled: true },
  },
  applepay_hosted: true,
  ocean_sandbox: false,
  ocean: { enabled: true, threshold: 1000, currency: 'usd' },
  installment_currencies: ['USD'],
  installment_countries: ['US'],
}

describe('Item 385 Unit Tests: embedded capabilities, payload allowlist, fingerprint & visual invariants', () => {
  it('resolves ocean_embedded capabilities conservatively and never enables iframes without explicit policy', () => {
    assert.deepEqual(resolveCardEmbeddedCapabilities({ policy: null }), {
      cardEnabled: false,
      applePayEnabled: false,
      sandbox: true,
    })
    assert.deepEqual(
      resolveCardEmbeddedCapabilities({ policy: HOSTED_ONLY_POLICY }),
      { cardEnabled: false, applePayEnabled: false, sandbox: false }
    )
    assert.deepEqual(
      resolveCardEmbeddedCapabilities({
        policy: {
          ...HOSTED_ONLY_POLICY,
          ocean_embedded: { enabled: false, applepay_enabled: false, sandbox: true },
        },
      }),
      { cardEnabled: false, applePayEnabled: false, sandbox: true }
    )
    assert.deepEqual(
      resolveCardEmbeddedCapabilities({
        policy: EMBEDDED_FIVE_CHANNEL_POLICY,
        oceanBlocked: false,
        applePaySupported: false,
      }),
      { cardEnabled: true, applePayEnabled: false, sandbox: true }
    )
    assert.deepEqual(
      resolveCardEmbeddedCapabilities({
        policy: EMBEDDED_FIVE_CHANNEL_POLICY,
        oceanBlocked: false,
        applePaySupported: true,
      }),
      { cardEnabled: true, applePayEnabled: true, sandbox: true }
    )
    assert.deepEqual(
      resolveCardEmbeddedCapabilities({
        policy: EMBEDDED_FIVE_CHANNEL_POLICY,
        oceanBlocked: true,
        applePaySupported: true,
      }),
      { cardEnabled: false, applePayEnabled: false, sandbox: true }
    )
  })

  it('keeps Hosted fingerprints byte-identical and separates embedded fingerprints without raw PII', () => {
    const legacyHosted = buildCardPaymentAttemptFingerprint({
      cardNo: 'CC-385-FP',
      cardToken: 'tok_secret_385',
      provider: 'ocean_card',
      selectedOrderIds: ['co_2', 'co_1'],
      contact: BASE_CONTACT,
    })
    const explicitHosted = buildCardPaymentAttemptFingerprint({
      cardNo: 'CC-385-FP',
      cardToken: 'tok_secret_385',
      provider: 'ocean_card',
      oceanMode: 'hosted',
      selectedOrderIds: ['co_1', 'co_2'],
      contact: BASE_CONTACT,
    })
    const embedded = buildCardPaymentAttemptFingerprint({
      cardNo: 'CC-385-FP',
      cardToken: 'tok_secret_385',
      provider: 'ocean_card',
      oceanMode: 'embedded',
      selectedOrderIds: ['co_1', 'co_2'],
      contact: BASE_CONTACT,
    })

    assert.equal(explicitHosted, legacyHosted)
    assert.notEqual(embedded, legacyHosted)
    assert.doesNotMatch(embedded, /payer\.385|Evelyn|Fifth Avenue|tok_secret_385/i)
    assert.equal(JSON.parse(embedded).ocean_mode, 'embedded')
    assert.equal('ocean_mode' in JSON.parse(legacyHosted), false)
  })

  it('serializes matched ocean_*_mode and terms_accepted in createCardPaymentIntent and rejects mismatched or unconsented embedded opt-ins', async () => {
    const sentBodies: Record<string, unknown>[] = []
    const mockFetch: typeof fetch = async (_input, init) => {
      sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      return new Response(
        JSON.stringify({
          id: 'pi_385_unit',
          intent_no: 'd4u_ci_385_unit',
          status: 'pending_gateway',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'ocean_card',
          expires_at: '2099-01-01T00:00:00.000Z',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    }

    // 1. Hosted call omits ocean_card_mode and ocean_applepay_mode
    await createCardPaymentIntent(
      'tok_385_hosted',
      {
        payment_provider: 'ocean_card',
        idempotency_key: 'idem_hosted_1',
        contact_version: 1,
        email: BASE_CONTACT.email,
        same_address: true,
        shipping_address: BASE_CONTACT.shipping_address,
        terms_accepted: true,
      },
      mockFetch
    )
    assert.equal('ocean_card_mode' in sentBodies[0], false)
    assert.equal('ocean_applepay_mode' in sentBodies[0], false)
    assert.equal(sentBodies[0].terms_accepted, true)

    // 2. Embedded card opt-in sends only ocean_card_mode + terms_accepted
    await createCardPaymentIntent(
      'tok_385_card',
      {
        payment_provider: 'ocean_card',
        ocean_card_mode: 'embedded',
        terms_accepted: true,
        idempotency_key: 'idem_card_1',
        contact_version: 1,
        email: BASE_CONTACT.email,
        same_address: true,
        shipping_address: BASE_CONTACT.shipping_address,
      },
      mockFetch
    )
    assert.equal(sentBodies[1].ocean_card_mode, 'embedded')
    assert.equal('ocean_applepay_mode' in sentBodies[1], false)
    assert.equal(sentBodies[1].terms_accepted, true)
    assert.equal(sentBodies[1].contact_version, 1)

    // 3. Embedded Apple Pay opt-in sends only ocean_applepay_mode + terms_accepted
    await createCardPaymentIntent(
      'tok_385_apple',
      {
        payment_provider: 'ocean_applepay',
        ocean_applepay_mode: 'embedded',
        terms_accepted: true,
        idempotency_key: 'idem_apple_1',
        contact_version: 1,
        email: BASE_CONTACT.email,
        same_address: true,
        shipping_address: BASE_CONTACT.shipping_address,
      },
      mockFetch
    )
    assert.equal(sentBodies[2].ocean_applepay_mode, 'embedded')
    assert.equal('ocean_card_mode' in sentBodies[2], false)
    assert.equal(sentBodies[2].terms_accepted, true)

    // 4. Reject mismatched provider/mode & missing terms_accepted on embedded
    await assert.rejects(
      () =>
        createCardPaymentIntent(
          'tok_385_bad_1',
          {
            payment_provider: 'paypal_ppcp',
            ocean_card_mode: 'embedded',
            terms_accepted: true,
            idempotency_key: 'idem_bad_1',
            contact_version: 1,
            email: BASE_CONTACT.email,
            same_address: true,
            shipping_address: BASE_CONTACT.shipping_address,
          },
          mockFetch
        ),
      (err: unknown) => err instanceof StoreApiError && err.code === 'INVALID_INTENT'
    )
    await assert.rejects(
      () =>
        createCardPaymentIntent(
          'tok_385_bad_2',
          {
            payment_provider: 'ocean_card',
            ocean_card_mode: 'embedded',
            idempotency_key: 'idem_bad_2',
            contact_version: 1,
            email: BASE_CONTACT.email,
            same_address: true,
            shipping_address: BASE_CONTACT.shipping_address,
          },
          mockFetch
        ),
      (err: unknown) => err instanceof StoreApiError && err.code === 'INVALID_INTENT'
    )
  })

  it('maps PAYMENT_FAILED and UNVERIFIED_PAYMENT to customer-safe copy and preserves source invariants', () => {
    assert.match(
      describeStoreError(new StoreApiError(409, 'PAYMENT_FAILED', 'Raw gateway trace'), {
        phase: 'capture',
      }),
      /declined/i
    )
    assert.doesNotMatch(
      describeStoreError(new StoreApiError(409, 'PAYMENT_FAILED', 'Raw gateway trace'), {
        phase: 'capture',
      }),
      /Raw gateway trace/
    )
    assert.match(
      describeStoreError(
        new StoreApiError(422, 'UNVERIFIED_PAYMENT', 'Unverified'),
        { phase: 'capture' }
      ),
      /do not submit a second payment/i
    )

    for (const rel of [
      'src/lib/store-api.ts',
      'src/components/PaymentMethodSelector.tsx',
      'src/components/CardCheckoutClient.tsx',
    ]) {
      const src = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.doesNotMatch(src, /backdrop-blur|backdrop-filter/i, `${rel} must use solid surfaces`)
    }
    const selectorSrc = readFileSync(
      join(WEB_ROOT, 'src/components/PaymentMethodSelector.tsx'),
      'utf8'
    )
    // Non-checkout mode for OrderDetailClient remains preserved
    assert.match(selectorSrc, /aria-pressed=\{isSelected\}/)
    assert.match(selectorSrc, /rounded-xl border p-4/)
    // Checkout mode uses native radiogroup + OrderPay.module.css
    assert.match(selectorSrc, /role=\{checkout \? 'radiogroup' : undefined\}/)
    assert.match(selectorSrc, /styles\.option/)
  })
})

async function listen(server: Server) {
  server.listen(0, HOST)
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return address.port
}

interface MockState {
  cards: Map<string, PublicPaymentCard>
  intentCalls: Array<{ token: string; body: Record<string, unknown> }>
  intentReplies: Map<string, Array<{ status: number; body: Record<string, unknown> }>>
  statusCalls: Array<{ token: string; intentId: string; rawBody: string }>
  statusReplies: Map<string, Array<{ status: number; body: Record<string, unknown> }>>
  returnCalls: Array<Record<string, unknown>>
  returnReplies: Map<string, { status: number; body: Record<string, unknown> }>
}

describe('Item 385 Playwright Chromium E2E: Part A /payit visual parity & Part B embedded Oceanpayment Card + Apple Pay', () => {
  const state: MockState = {
    cards: new Map(),
    intentCalls: [],
    intentReplies: new Map(),
    statusCalls: [],
    statusReplies: new Map(),
    returnCalls: [],
    returnReplies: new Map(),
  }

  const medusa = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Accept, x-publishable-api-key'
    )
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }

    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    const pathname = new URL(req.url ?? '/', `http://${HOST}`).pathname

    if (pathname === '/store/tracking/events' && req.method === 'POST') {
      res.writeHead(202).end(JSON.stringify({ event_id: body.event_id ?? 'evt_1', queued: true }))
      return
    }

    const cardGetMatch = pathname.match(/^\/store\/payment-cards\/([^/]+)$/)
    if (cardGetMatch && req.method === 'GET') {
      assert.equal(req.headers.authorization, undefined, 'Payment card GET must never send customer Authorization')
      assert.equal(req.headers.cookie, undefined, 'Payment card GET must never send customer Cookie')
      const card = state.cards.get(decodeURIComponent(cardGetMatch[1]))
      if (!card) {
        res.writeHead(404).end(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }))
        return
      }
      res.writeHead(200).end(JSON.stringify(card))
      return
    }

    const intentMatch = pathname.match(/^\/store\/payment-cards\/([^/]+)\/payment-intents$/)
    if (intentMatch && req.method === 'POST') {
      assert.equal(req.headers.authorization, undefined, 'Payment card intent POST must never send customer Authorization')
      assert.equal(req.headers.cookie, undefined, 'Payment card intent POST must never send customer Cookie')
      const tok = decodeURIComponent(intentMatch[1])
      state.intentCalls.push({ token: tok, body })
      const queue = state.intentReplies.get(tok)
      const reply = queue && queue.length > 1 ? queue.shift()! : queue?.[0]
      if (!reply) {
        res.writeHead(500).end(JSON.stringify({ code: 'NO_MOCK', message: 'No mock intent reply' }))
        return
      }
      res.writeHead(reply.status).end(JSON.stringify(reply.body))
      return
    }

    const statusMatch = pathname.match(
      /^\/store\/payment-cards\/([^/]+)\/payment-intents\/([^/]+)\/status$/
    )
    if (statusMatch && req.method === 'POST') {
      const tok = decodeURIComponent(statusMatch[1])
      const intentId = decodeURIComponent(statusMatch[2])
      assert.equal('provider_token' in body || 'payer_id' in body,false)
      state.statusCalls.push({ token: tok, intentId, rawBody: raw })
      const queue = state.statusReplies.get(intentId)
      const reply = queue && queue.length > 1 ? queue.shift()! : queue?.[0]
      if (!reply) {
        res.writeHead(500).end(JSON.stringify({ code: 'NO_MOCK', message: 'No mock capture reply' }))
        return
      }
      res.writeHead(reply.status).end(JSON.stringify(reply.body))
      return
    }

    if (pathname === '/store/payment-cards/returns/confirm' && req.method === 'POST') {
      state.returnCalls.push(body)
      const ref = String(body.return_ref ?? '')
      const reply = state.returnReplies.get(ref)
      if (!reply) {
        res.writeHead(404).end(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }))
        return
      }
      res.writeHead(reply.status).end(JSON.stringify(reply.body))
      return
    }

    res.writeHead(404).end('{}')
  })

  let nextProc: ChildProcess | undefined
  let workspace: string | undefined
  let browser: Browser | undefined
  let page: Page
  let origin = ''
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  const authProbes: string[] = []

  const DEPOSIT_ITEM: PublicCustomOrderCardItem = {
    item_type: 'custom_order',
    target_type: 'custom_draft',
    item_kind: 'new_draft_deposit',
    custom_order_id: 'co_385_deposit_01',
    custom_order_no: 'CO_550e8400-e29b-41d4-a716-446655440385',
    label: 'Bespoke Cushion Halo Ring',
    amount_cents: 10000,
    suggested_amount_cents: 10000,
    allow_customer_deselect: false,
    allow_amount_edit: false,
  }

  function makeCard(
    cardNo: string,
    overrides: Partial<PublicPaymentCard> = {}
  ): PublicPaymentCard {
    return {
      card_no: cardNo,
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'o***@example.test',
      currency_code: 'usd',
      total_amount_cents: 10000,
      suggested_total_cents: 10000,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      ocean_over_limit: false,
      ocean_exempt: false,
      payment_policy: EMBEDDED_FIVE_CHANNEL_POLICY,
      items: [DEPOSIT_ITEM],
      receipt: null,
      ...overrides,
    }
  }

  function makeReceipt(paymentMethod = 'credit_card', eventId = 'cst_pay_tr_385_001'): PaymentCardReceipt {
    return {
      tracking_purchases: [
        {
          event_id: eventId,
          currency: 'USD',
          value_cents: 10000,
          content_ids: ['CUSTOM-JEWELRY-GENERIC'],
        },
      ],
      amount_cents: 10000,
      currency_code: 'usd',
      payment_method: paymentMethod,
      masked_customer_email: 'o***@example.test',
      paid_at: '2026-12-21T13:23:18.240Z',
      items: [
        {
          order_no: DEPOSIT_ITEM.custom_order_no,
          title: DEPOSIT_ITEM.label!,
          amount_cents: 10000,
        },
      ],
    }
  }

  async function fillContact(
    overrides: Partial<{
      email: string
      firstName: string
      lastName: string
      address1: string
      city: string
      province: string
      postalCode: string
      phone: string
    }> = {}
  ) {
    await page.fill('#card-email', overrides.email ?? 'payer.385@example.test')
    await page.fill('#card-shipping-first-name', overrides.firstName ?? 'Evelyn')
    await page.fill('#card-shipping-last-name', overrides.lastName ?? 'Sterling')
    await page.fill('#card-shipping-address-1', overrides.address1 ?? '725 Fifth Avenue')
    await page.fill('#card-shipping-city', overrides.city ?? 'New York')
    await page.selectOption('#card-shipping-province', overrides.province ?? 'NY')
    await page.fill('#card-shipping-postal-code', overrides.postalCode ?? '10022')
    await page.fill('#card-shipping-phone', overrides.phone ?? '+12125550194')
  }

  before(async () => {
    const backendUrl = `http://${HOST}:${await listen(medusa)}`
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
      APP_ORIGIN: `https://${SHOP_HOST}`,
      NEXT_PUBLIC_SITE_URL: `https://${SHOP_HOST}`,
      NEXT_PUBLIC_META_PIXEL_ID: '123456789012345',
      MEDUSA_BACKEND_URL: backendUrl,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backendUrl,
      MEDUSA_PUBLISHABLE_KEY: 'pk_item385_test',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_item385_test',
    }
    const cli = join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM385_USE_BUILD !== '1') {
      workspace = await mkdtemp(join(WEB_ROOT, '.item385-'))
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
      const build = spawn(process.execPath, [cli, 'build'], {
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

    env.APP_ORIGIN = origin
    env.STOREFRONT_COOKIE_SECRET = 'item464-local-test-cookie-secret-only'
    nextProc = spawn(process.execPath, [cli, 'start', '-H', HOST, '-p', String(port)], {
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
    await new Promise<void>((resolveClose) => medusa.close(() => resolveClose()))
    if (workspace) {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  beforeEach(async () => {
    state.cards.clear()
    state.intentCalls.length = 0
    state.intentReplies.clear()
    state.statusCalls.length = 0
    state.statusReplies.clear()
    state.returnCalls.length = 0
    state.returnReplies.clear()
    consoleErrors.length = 0
    pageErrors.length = 0
    authProbes.length = 0

    page = await browser!.newPage({
      baseURL: origin,
      viewport: { width: 1440, height: 960 },
    })
    page.setDefaultTimeout(7000)
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return
      const text = msg.text()
      // Ignore Chromium's automatic network log for intentionally mocked 409/422 API error tests
      if (/Failed to load resource: the server responded with a status of (409|422)/.test(text)) {
        return
      }
      // Chromium logs the deliberately rate-limited status request as a console error.
      if (msg.location().url.endsWith('/payment-intents/pi_471_manual/status') &&
          /^Failed to load resource: the server responded with a status of 429\b/.test(text)) return
      consoleErrors.push(text)
    })
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/account/api/auth/session') {
        authProbes.push(req.url())
      }
    })

    // Stub Oceanpayment pinned local vendor scripts + external CDN images cleanly (zero net::ERR_FAILED)
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/vendor/oceanpayment-applepay-')) {
        await route.fulfill({
          contentType: 'application/javascript',
          body: `
            window.__applePayInits = window.__applePayInits || [];
            window.__applePayCheckouts = window.__applePayCheckouts || [];
            window.onePageApplePay = {
              init(sandbox, opts) {
                window.__applePayInits.push({ sandbox, opts });
                const el = document.getElementById('oceanpayment-applepayelement');
                if (el) el.innerHTML = '<button id="mock-applepay-btn" type="button">Apple Pay Wallet</button>';
              },
              checkout(fields) {
                window.__applePayCheckouts.push(fields);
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
                window.__oceanLastSandbox = sandbox;
                const node = document.getElementById('oceanpayment-element');
                if (node) {
                  node.dataset.cardStyle = cssUrl || '';
                  node.innerHTML = '<iframe id="oceanpayment-iframe-card" width="100%" height="140" srcdoc="<!doctype html><html><body style=margin:0;font-family:sans-serif;padding:8px><input placeholder=Card style=width:100%;height:38px;box-sizing:border-box /></body></html>"></iframe>';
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
      if (url.hostname === 'connect.facebook.net' && url.pathname.endsWith('/fbevents.js')) {
        await route.fulfill({
          contentType: 'application/javascript',
          body: `
            window.__purchaseIds = [];
            fbq.callMethod = (method, name, data, options) => {
              if (method === 'track' && name === 'Purchase') window.__purchaseIds.push(options.eventID);
            };
            for (const args of fbq.queue) fbq.callMethod(...args);
          `,
        })
        return
      }
      if (url.origin !== origin && url.hostname !== HOST) {
        if (url.hostname === 'test-secure.oceanpayment.com' || url.hostname === 'secure.oceanpayment.com') {
          await route.continue()
          return
        }
        if (route.request().resourceType() === 'image') {
          await route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
          })
          return
        }
        if (route.request().resourceType() === 'script') {
          await route.fulfill({ status: 200, contentType: 'application/javascript', body: '' })
          return
        }
        await route.fulfill({ status: 204, body: '' })
        return
      }
      await route.continue()
    })
  })

  afterEach(async () => {
    await page?.close()
    // CardCheckoutClient performs a read-only same-origin session check solely to prefill
    // a signed-in shopper's own email input; /store/payment-cards/* stays 100% token-only (asserted above).
    assert.ok(authProbes.length <= 4, `Unexpected repeated /account/api/auth/session probes: ${authProbes.length}`)
    assert.deepEqual(pageErrors, [], 'Zero uncaught page errors allowed')
    assert.deepEqual(consoleErrors, [], 'Zero console errors allowed')
  })

  it('Part A: matches /payit Payment block 1:1 (native radiogroup, exact labels, zero subtitles, 9-brand strip swap, over-limit styling)', async () => {
    const token = 'tok_385_parta_01'
    state.cards.set(token, makeCard('CC-385-PARTA'))

    await page.goto(`/pay/${token}`)
    const radioGroup = page.locator('#card-payment-methods [role="radiogroup"][aria-label="Payment method"]')
    await radioGroup.waitFor()

    // 1. Native <input type="radio"> controls in exact canonical order
    const radios = radioGroup.locator('input[type="radio"][name="card_payment_method"]')
    assert.equal(await radios.count(), 5)
    const testIds = await radios.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))
    assert.deepEqual(testIds, [
      'card-payment-method-paypal_ppcp',
      'card-payment-method-ocean_card',
      'card-payment-method-ocean_applepay',
      'card-payment-method-klarna',
      'card-payment-method-afterpay',
    ])

    // 2. Single-line centered labels with exact /payit titles & ZERO subtitles
    const labelTexts = await radioGroup.locator('label').evaluateAll((els) =>
      els.map((el) => el.textContent?.trim() ?? '')
    )
    assert.deepEqual(labelTexts, [
      'PayPal',
      'Debit or Credit Card Payment',
      'Apple Pay',
      'Pay with Klarna',
      'Afterpay',
    ])
    const bodyText = await radioGroup.innerText()
    assert.doesNotMatch(bodyText, /Pay in full or Pay in 4/i)
    assert.doesNotMatch(bodyText, /Visa, Mastercard, and American Express/i)
    assert.doesNotMatch(bodyText, /Pay securely with Apple Pay/i)
    assert.doesNotMatch(bodyText, /4 interest-free payments/i)
    assert.match(bodyText, /Pay via PayPal\./)

    // 3. Unselected Card row shows 3 compact logos on right
    const cardLabel = radioGroup.locator('label').filter({ has: page.getByTestId('card-payment-method-ocean_card') })
    assert.equal(await cardLabel.locator('img').count(), 3)

    // 4. Selecting Card hides the 3 right-side logos and pre-mounts the empty card iframe immediately (0 intents created!)
    await page.getByTestId('card-payment-method-ocean_card').click()
    assert.equal(await page.getByTestId('card-payment-method-ocean_card').isChecked(), true)
    assert.equal(await cardLabel.locator('img').count(), 0, 'Compact 3-logo right badge must hide when Card selected')
    const cardDetail = page.locator('#card-ocean-panel')
    await cardDetail.waitFor()
    assert.equal(await cardDetail.locator('img').count(), 9, 'Selected Card detail must show all 9 card brands')
    await page.locator('#oceanpayment-iframe-card').waitFor()
    assert.equal(await page.getByTestId('ocean-embedded-panel').count(), 1, 'Pre-mounts empty card frame immediately')
    assert.equal(state.intentCalls.length, 0, 'Pre-mounting card frame must fire ZERO intent calls')
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)
    // Clicking Pay with blank form gates submission, keeps iframe mounted, and focuses #card-email
    await page.getByTestId('card-pay-button').click()
    await page.waitForFunction(() => document.activeElement?.id === 'card-email')
    assert.equal(await page.getByTestId('ocean-embedded-panel').count(), 1, 'Card frame must stay mounted on local validation error')
    assert.equal(state.intentCalls.length, 0)

    // Item 471. A callback before checkout is local validation only.
    await page.evaluate(() => {
      ;(window as unknown as {oceanpaymentCallBack?:(result:unknown)=>void}).oceanpaymentCallBack?.({msg:'invalid CVV private-value'})
    })
    await page.getByText(/Please check your card number/).waitFor()
    assert.equal(await page.getByText(/private-value/).count(),0)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(),false)
    assert.equal(state.statusCalls.length,0)
    assert.equal(state.intentCalls.length,0)
    // 5. Switching back to PayPal restores the 3 compact card logos on Card row
    await page.getByTestId('card-payment-method-paypal_ppcp').click()
    assert.equal(await cardLabel.locator('img').count(), 3)
    assert.equal(await page.locator('#card-ocean-panel').count(), 0)

    // 6. Over-limit card uses /payit styles.notice (no boxed Alert, no Recommended pill) & <small>Over Card Limit</small>
    const overLimitToken = 'tok_385_overlimit_01'
    state.cards.set(
      overLimitToken,
      makeCard('CC-385-OVERLIMIT', {
        total_amount_cents: 150000,
        suggested_total_cents: 150000,
        ocean_over_limit: true,
        items: [{ ...DEPOSIT_ITEM, amount_cents: 150000, suggested_amount_cents: 150000 }],
      })
    )
    await page.goto(`/pay/${overLimitToken}`)
    await page.getByTestId('card-payment-method-ocean_card').waitFor()
    assert.equal(await page.getByTestId('card-payment-method-ocean_card').isDisabled(), true)
    assert.equal(await page.getByTestId('card-payment-method-ocean_applepay').isDisabled(), true)
    assert.equal(await page.getByText('Single-Transaction Card Limit Reached').count(), 0)
    assert.equal(await page.getByText('Recommended', { exact: true }).count(), 0)
    assert.match(
      await page.locator('#card-payment-methods').innerText(),
      /Credit Card and Apple Pay are unavailable for this order total/
    )
    assert.equal(
      await page.locator('#card-payment-methods label small', { hasText: 'Over Card Limit' }).count(),
      2
    )
  })

  it('Part B1: missing ocean_embedded capability stays Hosted with zero iframe/CardResources, and Hosted fallback works when server downgrades', async () => {
    const legacyToken = 'tok_385_hosted_legacy'
    state.cards.set(
      legacyToken,
      makeCard('CC-385-LEGACY', { payment_policy: HOSTED_ONLY_POLICY })
    )
    let hostedPostBody = ''
    await page.route('https://secure.oceanpayment.com/gateway/service/pay', async (route) => {
      hostedPostBody = route.request().postData() ?? ''
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Hosted Card Page</h1>' })
    })
    state.intentReplies.set(legacyToken, [
      {
        status: 201,
        body: {
          id: 'pi_385_hosted_1',
          intent_no: 'd4u_ci_385_hosted_1',
          return_ref: 'rt_385hosted00000000000000000000000000000001',
          status: 'pending_gateway',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'ocean_card',
          expires_at: '2099-01-01T00:00:00.000Z',
          session: {
            mode: 'hosted',
            method: 'Credit Card',
            sandbox: false,
            action_url: 'https://secure.oceanpayment.com/gateway/service/pay',
            fields: {
              methods: 'Credit Card',
              order_number: 'd4u_ci_385_hosted_1',
              signValue: 'sig_hosted_1',
            },
          },
        },
      },
    ])

    await page.goto(`/pay/${legacyToken}`)
    await page.getByTestId('card-payment-method-ocean_card').click()
    await fillContact()
    assert.equal(await page.getByTestId('ocean-embedded-panel').count(), 0)
    assert.equal(await page.locator('link[rel="preconnect"][href*="oceanpayment.com"]').count(), 0)
    assert.match(
      await page.locator('#card-ocean-panel').innerText(),
      /Continue to our secure card payment page to enter your card details\./
    )
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)
    const draft = page.waitForRequest(req => req.url().endsWith('/pay/api/checkout-draft'))
    await page.getByTestId('card-pay-button').click()
    await page.waitForURL('https://secure.oceanpayment.com/gateway/service/pay')
    const saved = (await draft).postDataJSON()
    assert.deepEqual(Object.keys(saved.contact).sort(), ['email', 'sameAddress', 'shipping'])
    assert.doesNotMatch(JSON.stringify(saved), /signValue|sig_hosted|order_number|session|fields|cvv|expiry|card_number/i)
    assert.ok((await page.context().cookies()).some(c => c.name.includes('checkout_draft') && c.httpOnly && c.secure))
    assert.match(hostedPostBody, /order_number=d4u_ci_385_hosted_1/)
    assert.equal('ocean_card_mode' in state.intentCalls[0].body, false)

    // Server downgrading embedded opt-in to Hosted (e.g. missing publicKey) also seamlessly redirects!
    const fallbackToken = 'tok_385_hosted_downgrade'
    state.cards.set(fallbackToken, makeCard('CC-385-FALLBACK'))
    state.intentReplies.set(fallbackToken, [
      {
        status: 201,
        body: {
          id: 'pi_385_downgrade_1',
          intent_no: 'd4u_ci_385_downgrade_1',
          return_ref: 'rt_385down0000000000000000000000000000000001',
          status: 'pending_gateway',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'ocean_card',
          expires_at: '2099-01-01T00:00:00.000Z',
          session: {
            mode: 'hosted',
            method: 'Credit Card',
            sandbox: false,
            action_url: 'https://secure.oceanpayment.com/gateway/service/pay',
            fields: {
              methods: 'Credit Card',
              order_number: 'd4u_ci_385_downgrade_1',
              signValue: 'sig_downgrade_1',
            },
          },
        },
      },
    ])
    await page.goto(`/pay/${fallbackToken}`)
    assert.equal(await page.inputValue('#card-email'), '')
    assert.equal(await page.inputValue('#card-shipping-phone'), '')
    // Item 498 P1-5: opening Card B must neither read nor destroy Card A's HttpOnly cookie,
    // and Web Storage must hold zero plaintext PII.
    assert.ok((await page.context().cookies()).some(c => c.name.includes('checkout_draft') && c.httpOnly && c.secure))
    assert.doesNotMatch(
      await page.evaluate(() => JSON.stringify(Object.entries(sessionStorage))),
      /payer|Seattle|Casey|555/i
    )
    await page.getByTestId('card-payment-method-ocean_card').click()
    await fillContact()
    await page.locator('#oceanpayment-iframe-card').waitFor()
    await page.waitForFunction(
      () => !(document.querySelector('[data-testid="card-pay-button"]') as HTMLButtonElement)?.disabled
    )
    await page.getByTestId('card-pay-button').click()
    await page.waitForURL('https://secure.oceanpayment.com/gateway/service/pay')
    assert.equal(state.intentCalls[1].body.ocean_card_mode, 'embedded')
    assert.equal(state.intentCalls[1].body.terms_accepted, true)
  })

  it('Part B2: preloads CardResources without creating intents, mounts embedded card iframe, guards double-clicks, verifies direct completion via read-only status, and deduplicates Meta Purchase', async () => {
    const token = 'tok_385_embedded_ok'
    state.cards.set(token, makeCard('CC-385-OK'))
    state.intentReplies.set(token, [
      {
        status: 201,
        body: {
          id: 'pi_385_ok_1',
          intent_no: 'd4u_ci_385_ok_1',
          return_ref: 'rt_385ok000000000000000000000000000000000001',
          status: 'pending_gateway',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'ocean_card',
          expires_at: '2099-01-01T00:00:00.000Z',
          session: {
            mode: 'embedded',
            method: 'Credit Card',
            sandbox: true,
            fields: {
              key: 'pub_key_385',
              methods: 'Credit Card',
              order_number: 'd4u_ci_385_ok_1',
              order_amount: '100.00',
              order_currency: 'USD',
              signValue: 'sig_emb_1',
            },
          },
        },
      },
    ])
    state.statusReplies.set('pi_385_ok_1', [
      {
        status: 200,
        body: { status: 'settled', receipt: makeReceipt('credit_card', 'cst_pay_tr_385_ok_1') },
      },
    ])

    await page.goto(`/pay/${token}`)
    // CardResources preconnects immediately when Card channel is available, with zero intents created
    await page.locator('link[rel="preconnect"][href="https://test-secure.oceanpayment.com"]').waitFor({ state: 'attached' })
    assert.equal(state.intentCalls.length, 0, 'Must never create an intent on mount')
    await fillContact()
    assert.equal(state.intentCalls.length, 0, 'Must never create an intent on contact entry')

    // Select Credit Card -> iframe mounts immediately with zero intent created
    await page.getByTestId('card-payment-method-ocean_card').click()
    await page.locator('#oceanpayment-iframe-card').waitFor()
    assert.equal(state.intentCalls.length, 0)
    const pay = page.getByTestId('card-pay-button')
    await page.waitForFunction(
      () => !(document.querySelector('[data-testid="card-pay-button"]') as HTMLButtonElement)?.disabled
    )

    // Double-click guard: fire two synchronous clicks -> only 1 intent & 1 checkout call
    await pay.evaluate((el) => {
      ;(el as HTMLButtonElement).click()
      ;(el as HTMLButtonElement).click()
    })
    await page.waitForFunction(() => ((window as unknown as Record<string, unknown[]>).__oceanCheckouts ?? []).length === 1)
    assert.equal(state.intentCalls.length, 1)
    assert.equal(state.intentCalls[0].body.ocean_card_mode, 'embedded')
    assert.equal(state.intentCalls[0].body.terms_accepted, true)
    assert.equal(state.intentCalls[0].body.contact_version, 1)
    assert.equal(await pay.isDisabled(), true)
    assert.match(await pay.innerText(), /Processing Secure Payment/)

    // Trigger direct SDK completion callback -> verifies via read-only status -> settled receipt!
    await page.evaluate(() => {
      ;(window as unknown as { oceanpaymentCallBack?: (r: unknown) => void }).oceanpaymentCallBack?.(
        '<response><payment_status>1</payment_status></response>'
      )
    })
    await page.getByTestId('card-paid-receipt').waitFor()
    assert.equal(state.statusCalls.length, 1)
    assert.equal(state.statusCalls[0].intentId, 'pi_385_ok_1')
    assert.equal(JSON.parse(state.statusCalls[0].rawBody).sdk_event, 'completion')

    // Meta Pixel Purchase emitted ONCE via isolated /tracking/meta-payment iframe & deduplicated by receipt event_id
    await page.waitForFunction(() => localStorage.getItem('d4u.purchase.cst_pay_tr_385_ok_1') === '1')
    assert.equal(await page.locator('iframe[src="/tracking/meta-payment"]').count(), 1)
    const pixel = page.frame({ url: /\/tracking\/meta-payment$/ })
    assert.ok(pixel)
    assert.deepEqual(await pixel.evaluate(() => (window as unknown as { __purchaseIds: string[] }).__purchaseIds),
      ['cst_pay_tr_385_ok_1'])
    assert.equal(
      await page.evaluate(() => typeof (window as unknown as { fbq?: unknown }).fbq),
      'undefined',
      'Token-bearing /pay page must never load third-party fbq directly in parent window'
    )
  })

  it('Part B3: verifies XML decline via status, resets cardEpoch & rotates idempotency key on verified decline, and ignores spoofed XML 0 when capture settles', async () => {
    const token = 'tok_385_decline_retry'
    state.cards.set(token, makeCard('CC-385-DECLINE'))
    state.intentReplies.set(token, [
      {
        status: 201,
        body: {
          id: 'pi_385_dec_1',
          intent_no: 'd4u_ci_385_dec_1',
          return_ref: 'rt_385dec10000000000000000000000000000000001',
          status: 'pending_gateway',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'ocean_card',
          expires_at: '2099-01-01T00:00:00.000Z',
          session: {
            mode: 'embedded',
            method: 'Credit Card',
            sandbox: true,
            fields: {
              key: 'pub_key_385',
              methods: 'Credit Card',
              order_number: 'd4u_ci_385_dec_1',
              order_amount: '100.00',
              order_currency: 'USD',
              signValue: 'sig_dec_1',
            },
          },
        },
      },
      {
        status: 201,
        body: {
          id: 'pi_385_dec_2',
          intent_no: 'd4u_ci_385_dec_2',
          return_ref: 'rt_385dec20000000000000000000000000000000002',
          status: 'pending_gateway',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'ocean_card',
          expires_at: '2099-01-01T00:00:00.000Z',
          session: {
            mode: 'embedded',
            method: 'Credit Card',
            sandbox: true,
            fields: {
              key: 'pub_key_385',
              methods: 'Credit Card',
              order_number: 'd4u_ci_385_dec_2',
              order_amount: '100.00',
              order_currency: 'USD',
              signValue: 'sig_dec_2',
            },
          },
        },
      },
    ])
    state.statusReplies.set('pi_385_dec_1', [
      { status: 200, body: { status:'cancelled', intent_id:'pi_385_dec_1',safe_to_retry:true } },
    ])
    state.statusReplies.set('pi_385_dec_2', [
      { status: 200, body: { status: 'settled', receipt: makeReceipt('credit_card', 'cst_pay_tr_385_dec_2') } },
    ])

    await page.goto(`/pay/${token}`)
    await page.getByTestId('card-payment-method-ocean_card').click()
    await fillContact()
    await page.locator('#oceanpayment-iframe-card').waitFor()
    await page.waitForFunction(
      () => !(document.querySelector('[data-testid="card-pay-button"]') as HTMLButtonElement)?.disabled
    )
    const initBefore = await page.evaluate(() => (window as unknown as { __oceanInitCount: number }).__oceanInitCount)

    await page.getByTestId('card-pay-button').click()
    await page.waitForFunction(() => ((window as unknown as Record<string, unknown[]>).__oceanCheckouts ?? []).length === 1)

    // XML status=0 triggers status verification with a confirmed decline
    await page.evaluate(() => {
      ;(window as unknown as { oceanpaymentCallBack?: (r: unknown) => void }).oceanpaymentCallBack?.(
        '<response><payment_status>0</payment_status><payment_details>RAW_SECRET_DECLINE</payment_details></response>'
      )
    })
    const errEl = page.locator('#card-error-message')
    await errEl.waitFor()
    const errText = await errEl.innerText()
    assert.match(errText, /Payment was declined/i)
    assert.doesNotMatch(errText, /RAW_SECRET_DECLINE|internal code 51/i)
    // Frame epoch incremented & remounted cleanly!
    await page.waitForFunction(
      (prev) => (window as unknown as { __oceanInitCount: number }).__oceanInitCount > prev,
      initBefore
    )
    await page.waitForFunction(
      () => !(document.querySelector('[data-testid="card-pay-button"]') as HTMLButtonElement)?.disabled
    )

    // Second Pay uses a brand-new idempotency key; spoofed XML status=0 STILL settles when status returns 200!
    await page.getByTestId('card-pay-button').click()
    await page.waitForFunction(() => ((window as unknown as Record<string, unknown[]>).__oceanCheckouts ?? []).length === 2)
    assert.notEqual(
      state.intentCalls[1].body.idempotency_key,
      state.intentCalls[0].body.idempotency_key,
      'Verified decline MUST rotate idempotency key on retry'
    )
    await page.evaluate(() => {
      ;(window as unknown as { oceanpaymentCallBack?: (r: unknown) => void }).oceanpaymentCallBack?.(
        '<response><payment_status>0</payment_status><payment_details>SPOOFED_DECLINE</payment_details></response>'
      )
    })
    await page.getByTestId('card-paid-receipt').waitFor()
    assert.equal(state.statusCalls.length, 2)
  })

  it('Part B4: preserves handoff on PAYMENT_PENDING & UNVERIFIED_PAYMENT, recovers via Check Payment Status, and enforces UNALLOCATED_NEEDS_REFUND lock', async () => {
    const token = 'tok_385_pending_01'
    state.cards.set(token, makeCard('CC-385-PENDING'))
    state.intentReplies.set(token, [
      {
        status: 201,
        body: {
          id: 'pi_385_pend_1',
          intent_no: 'd4u_ci_385_pend_1',
          return_ref: 'rt_385pend0000000000000000000000000000000001',
          status: 'pending_gateway',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'ocean_card',
          expires_at: '2099-01-01T00:00:00.000Z',
          session: {
            mode: 'embedded',
            method: 'Credit Card',
            sandbox: true,
            fields: {
              key: 'pub_key_385',
              methods: 'Credit Card',
              order_number: 'd4u_ci_385_pend_1',
              order_amount: '100.00',
              order_currency: 'USD',
              signValue: 'sig_pend_1',
            },
          },
        },
      },
    ])
    state.statusReplies.set('pi_385_pend_1', [
      { status: 200, body: { status:'pending',safe_to_retry:false } },
      { status: 422, body: { code: 'UNVERIFIED_PAYMENT', message: 'Provider signature pending' } },
      { status: 200, body: { status: 'settled', receipt: makeReceipt('credit_card', 'cst_pay_tr_385_pend_1') } },
    ])

    await page.goto(`/pay/${token}`)
    await page.getByTestId('card-payment-method-ocean_card').click()
    await fillContact()
    await page.locator('#oceanpayment-iframe-card').waitFor()
    await page.waitForFunction(
      () => !(document.querySelector('[data-testid="card-pay-button"]') as HTMLButtonElement)?.disabled
    )
    await page.getByTestId('card-pay-button').click()
    await page.waitForFunction(() => ((window as unknown as Record<string, unknown[]>).__oceanCheckouts ?? []).length === 1)

    await page.evaluate(() => {
      ;(window as unknown as { oceanpaymentCallBack?: (r: unknown) => void }).oceanpaymentCallBack?.({msg:'invalid CVV private-value'})
    })
    await page.getByTestId('card-pending-verification').waitFor()
    assert.equal(JSON.parse(state.statusCalls[0].rawBody).sdk_event,'validation')
    assert.doesNotMatch(state.statusCalls[0].rawBody,/CVV|private-value|provider_token|payer_id|cancelled/)
    await page.getByText(/We need to confirm whether/).waitFor()
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), true)
    assert.ok(
      await page.evaluate((tok) => Boolean(sessionStorage.getItem('d4u_card_handoff:' + tok)), token),
      'Handoff must stay persisted while payment verification is pending'
    )

    // First Check Payment Status hits 422 UNVERIFIED_PAYMENT -> stays locked without unlocking duplicate Pay
    await page.getByTestId('card-verify-payment-button').click()
    await page.waitForFunction(() => true)
    await page.getByText(/do not submit a second payment/i).waitFor()
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), true)
    assert.equal(state.intentCalls.length, 1, 'Must never create a second intent')

    // Second Check Payment Status settles cleanly!
    await page.getByTestId('card-verify-payment-button').click()
    await page.getByTestId('card-paid-receipt').waitFor()
    assert.equal(state.statusCalls.length, 3)
    assert.deepEqual(state.statusCalls.slice(1).map(c=>JSON.parse(c.rawBody)),[{},{}])

    // UNALLOCATED_NEEDS_REFUND review lock persists across reload
    const reviewToken = 'tok_385_unallocated_01'
    state.cards.set(reviewToken, makeCard('CC-385-UNALLOC'))
    state.intentReplies.set(reviewToken, [
      {
        status: 201,
        body: {
          id: 'pi_385_unalloc_1',
          intent_no: 'd4u_ci_385_unalloc_1',
          return_ref: 'rt_385unalloc0000000000000000000000000000001',
          status: 'pending_gateway',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'ocean_card',
          expires_at: '2099-01-01T00:00:00.000Z',
          session: {
            mode: 'embedded',
            method: 'Credit Card',
            sandbox: true,
            fields: {
              key: 'pub_key_385',
              methods: 'Credit Card',
              order_number: 'd4u_ci_385_unalloc_1',
              order_amount: '100.00',
              order_currency: 'USD',
              signValue: 'sig_unalloc_1',
            },
          },
        },
      },
    ])
    state.statusReplies.set('pi_385_unalloc_1', [
      { status: 200, body: { status:'unallocated_needs_refund',safe_to_retry:false } },
    ])
    state.returnReplies.set('rt_385unalloc0000000000000000000000000000001', {
      status: 200,
      body: { status: 'unallocated_needs_refund' },
    })
    await page.goto(`/pay/${reviewToken}`)
    await page.getByTestId('card-payment-method-ocean_card').click()
    await fillContact()
    await page.locator('#oceanpayment-iframe-card').waitFor()
    await page.waitForFunction(
      () => !(document.querySelector('[data-testid="card-pay-button"]') as HTMLButtonElement)?.disabled
    )
    await page.getByTestId('card-pay-button').click()
    await page.waitForFunction(() => ((window as unknown as Record<string, unknown[]>).__oceanCheckouts ?? []).length === 1)
    await page.evaluate(() => {
      ;(window as unknown as { oceanpaymentCallBack?: (r: unknown) => void }).oceanpaymentCallBack?.({})
    })
    await page.getByTestId('card-unallocated-capture').waitFor()
    await page.reload()
    await page.getByTestId('card-unallocated-capture').waitFor()
  })

  it('Part B5: handles sandbox drift safely without claiming payment, and supports 3DS pay_url handoff + return reload', async () => {
    // 1. Sandbox drift: card advertised sandbox=true, intent returned sandbox=false
    const driftToken = 'tok_385_drift_01'
    state.cards.set(driftToken, makeCard('CC-385-DRIFT'))
    state.intentReplies.set(driftToken, [
      {
        status: 201,
        body: {
          id: 'pi_385_drift_1',
          intent_no: 'd4u_ci_385_drift_1',
          return_ref: 'rt_385drift000000000000000000000000000000001',
          status: 'pending_gateway',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'ocean_card',
          expires_at: '2099-01-01T00:00:00.000Z',
          session: {
            mode: 'embedded',
            method: 'Credit Card',
            sandbox: false,
            fields: {
              key: 'pub_live',
              methods: 'Credit Card',
              order_number: 'd4u_ci_385_drift_1',
              order_amount: '100.00',
              order_currency: 'USD',
              signValue: 'sig_drift',
            },
          },
        },
      },
    ])
    await page.goto(`/pay/${driftToken}`)
    await page.getByTestId('card-payment-method-ocean_card').click()
    await fillContact()
    await page.locator('#oceanpayment-iframe-card').waitFor()
    await page.waitForFunction(
      () => !(document.querySelector('[data-testid="card-pay-button"]') as HTMLButtonElement)?.disabled
    )
    await page.getByTestId('card-pay-button').click()
    await page.locator('#card-error-message').waitFor()
    assert.match(await page.locator('#card-error-message').innerText(), /configuration changed/i)
    assert.equal(
      await page.evaluate(() => ((window as unknown as Record<string, unknown[]>).__oceanCheckouts ?? []).length),
      0,
      'Must NEVER call sdk.checkout on sandbox drift'
    )

    // 2. 3DS redirect via allowlisted pay_url preserves handoff before navigating
    const tdsToken = 'tok_385_3ds_01'
    const tdsRef = 'rt_385tds00000000000000000000000000000000001'
    const tdsUrl = 'https://test-secure.oceanpayment.com/3ds/challenge?id=385'
    state.cards.set(tdsToken, makeCard('CC-385-3DS'))
    state.intentReplies.set(tdsToken, [
      {
        status: 201,
        body: {
          id: 'pi_385_3ds_1',
          intent_no: 'd4u_ci_385_3ds_1',
          return_ref: tdsRef,
          status: 'pending_gateway',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'ocean_card',
          expires_at: '2099-01-01T00:00:00.000Z',
          session: {
            mode: 'embedded',
            method: 'Credit Card',
            sandbox: true,
            fields: {
              key: 'pub_3ds',
              methods: 'Credit Card',
              order_number: 'd4u_ci_385_3ds_1',
              order_amount: '100.00',
              order_currency: 'USD',
              signValue: 'sig_3ds',
            },
          },
        },
      },
    ])
    state.returnReplies.set(tdsRef, { status: 200, body: { status: 'pending', status_classification: 'in_flight_or_authorized' } })
    await page.route(tdsUrl, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>3DS Challenge</h1>' })
    )

    await page.goto(`/pay/${tdsToken}`)
    await page.getByTestId('card-payment-method-ocean_card').click()
    await fillContact()
    await page.locator('#oceanpayment-iframe-card').waitFor()
    await page.waitForFunction(
      () => !(document.querySelector('[data-testid="card-pay-button"]') as HTMLButtonElement)?.disabled
    )
    await page.getByTestId('card-pay-button').click()
    await page.waitForFunction(() => ((window as unknown as Record<string, unknown[]>).__oceanCheckouts ?? []).length === 1)
    assert.equal(
      await page.evaluate((tok) => JSON.parse(sessionStorage.getItem('d4u_card_handoff:' + tok)!).verificationOnly, tdsToken),
      true,
      'A refresh before the SDK response must verify without requesting cancellation'
    )
    await page.evaluate((url) => {
      ;(window as unknown as { oceanpaymentCallBack?: (r: unknown) => void }).oceanpaymentCallBack?.(
        `<response><pay_url>${url}</pay_url></response>`
      )
    }, tdsUrl)
    await page.waitForURL(tdsUrl)

    // Returning to card link verifies saved handoff via stateless return confirm
    await page.goto(`/pay/${tdsToken}`)
    await page.getByText(/bank or payment provider is still confirming/i).waitFor()
    assert.equal(state.returnCalls.length, 1)
    assert.deepEqual(state.returnCalls[0], { return_ref: tdsRef })
  })

  async function enableWallet() {
    await page.addInitScript('window.ApplePaySession = { canMakePayments: function() { return true; } };')
  }

  function walletReply() {
    return {
      status: 201,
      body: {
        id: 'pi_385_apple_1',
        intent_no: 'd4u_ci_385_apple_1',
        return_ref: 'rt_385apple000000000000000000000000000000001',
        status: 'pending_gateway',
        amount_cents: 10000,
        currency_code: 'usd',
        payment_provider: 'ocean_applepay',
        expires_at: '2099-01-01T00:00:00.000Z',
        session: {
          mode: 'embedded',
          method: 'ApplePay',
          sandbox: true,
          fields: {
            terminal: 'term_apple_1',
            methods: 'ApplePay',
            order_number: 'd4u_ci_385_apple_1',
            order_amount: '100.00',
            order_currency: 'USD',
            billing_country: 'US',
            billing_address: '725 Fifth Avenue',
            signValue: 'sig_apple_1',
          },
        },
      },
    }
  }

  it('Item 471 restores a cross-device lock and requires verified cancellation plus a fresh open card', async () => {
    const token = 'tok_471_cross_device'
    const intent_id = 'pi_471_cross'
    const attempt = {intent_id,method:'klarna' as const,status:'pending_gateway',status_classification:'in_flight_or_authorized',safe_to_retry:false,can_request_cancel:true}
    state.cards.set(token,makeCard('CC-471',{pending_attempt:attempt}))
    state.statusReplies.set(intent_id,[
      {status:200,body:{...attempt,status:'pending',can_request_cancel:false}},
      {status:200,body:{...attempt,status:'pending'}},
      {status:200,body:{status:'cancelled',safe_to_retry:true,intent_id}},
    ])
    await page.goto(`/pay/${token}`)
    const cancel = page.getByTestId('card-cancel-payment-button')
    const check = page.getByTestId('card-verify-payment-button')
    await cancel.waitFor()
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(),true)
    await cancel.click()
    await cancel.waitFor({state:'hidden'})
    await check.click()
    await cancel.waitFor()
    await Promise.all([page.waitForResponse(r=>r.url().endsWith('/'+token)),cancel.click()])
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(),true)
    state.cards.set(token,makeCard('CC-471'))
    await check.click()
    await check.waitFor({state:'hidden'})
    assert.equal(await page.getByTestId('card-payment-method-paypal_ppcp').isDisabled(),false)
    assert.deepEqual(state.statusCalls.map(c=>JSON.parse(c.rawBody)),[{cancelled:true},{},{cancelled:true},{}])
    assert.equal(state.intentCalls.length,0)
  })

  it('Item 471 stops after manual review and honours a rate-limited lookup across pageshow', async () => {
    const token='tok_471_manual'
    const intent_id='pi_471_manual'
    state.cards.set(token,makeCard('CC-471-REVIEW',{pending_attempt:{
      intent_id,status:'pending_gateway',status_classification:'in_flight_or_authorized',method:'ocean_card',safe_to_retry:false,can_request_cancel:false,
    }}))
    state.statusReplies.set(intent_id,[{status:429,body:{code:'RATE_LIMITED',message:'Try later'}}])
    await page.goto(`/pay/${token}`)
    const verify=page.getByTestId('card-verify-payment-button')
    const response=page.waitForResponse(r=>r.url().endsWith('/pi_471_manual/status') && r.request().method()==='POST')
    await verify.click()
    assert.equal((await response).status(),429)
    await page.getByText(/do not submit a second payment/i).waitFor()
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
    assert.equal(await verify.isDisabled(),true)
    assert.equal(state.statusCalls.length,1)
    state.cards.set(token,makeCard('CC-471-REVIEW',{pending_attempt:{
      intent_id,status:'pending_gateway',method:'ocean_card',safe_to_retry:false,can_request_cancel:false,manual_review:true,
    }}))
    await page.reload()
    await page.getByText('We need to check your payment').waitFor()
    assert.equal(await verify.count(),0)
    assert.equal(await page.getByTestId('card-cancel-payment-button').count(),0)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(),true)
    assert.equal(state.intentCalls.length,0)
  })

  it('Part B6: embeds Apple Pay wallet ONLY after server embedded session, handles second-Pay reveal, edit invalidation, sheet close & post-submit verification', async () => {
    await enableWallet()
    const token = 'tok_385_applepay_emb'
    state.cards.set(token, makeCard('CC-385-APPLE'))
    const appleReply = walletReply()
    const {signValue,...unsigned}=appleReply.body.session.fields
    const preview={...appleReply,body:{...appleReply.body,session:{...appleReply.body.session,deferred:true,fields:unsigned}}}
    let signatures=0
    await page.route('**/payment-intents/pi_385_apple_1/dispatch',async route=>{
      if (route.request().method()==='OPTIONS') return route.fallback()
      assert.deepEqual(route.request().postDataJSON(),{return_ref:appleReply.body.return_ref})
      signatures++
      await route.fulfill({json:{signValue},headers:{'access-control-allow-origin':'*'}})
    })
    state.intentReplies.set(token, [preview, preview, preview])
    state.statusReplies.set('pi_385_apple_1', [
      { status: 200, body: { status: 'settled', receipt: makeReceipt('apple_pay', 'cst_pay_tr_385_apple_1') } },
    ])

    await page.goto(`/pay/${token}`)
    await page.getByTestId('card-payment-method-ocean_applepay').click()
    await fillContact()
    // Before Pay: NO wallet panel mounted!
    assert.equal(await page.locator('#oceanpayment-applepayelement').count(), 0)
    assert.match(
      await page.locator('#card-payment-methods').innerText(),
      /Pay with Apple Pay on a compatible Apple device\./
    )

    // First Pay sends ocean_applepay_mode='embedded' & mounts Apple Pay wallet panel
    await page.getByTestId('card-pay-button').click()
    await page.locator('#oceanpayment-applepayelement #mock-applepay-btn').waitFor()
    assert.equal(state.intentCalls.length, 1)
    assert.equal(state.intentCalls[0].body.ocean_applepay_mode, 'embedded')
    assert.equal(state.intentCalls[0].body.defer_wallet,true)
    assert.equal(signatures,0)
    assert.equal('ocean_card_mode' in state.intentCalls[0].body, false)
    assert.equal(state.intentCalls[0].body.terms_accepted, true)

    // Second Pay click reveals existing panel without creating another intent
    await page.getByTestId('card-pay-button').click()
    await page.waitForTimeout(150)
    assert.equal(state.intentCalls.length, 1)

    // Closing Apple Pay sheet before opApplepay() unmounts panel cleanly & allows retry
    await page.evaluate(() => {
      ;(window as unknown as { oceanpaymentApplePayCallBack?: (r: unknown) => void }).oceanpaymentApplePayCallBack?.({
        code: 3,
      })
    })
    await page.locator('#card-error-message').waitFor()
    assert.match(await page.locator('#card-error-message').innerText(), /Apple Pay sheet was closed/i)
    assert.equal(await page.locator('#oceanpayment-applepayelement').count(), 0)

    // Pay again -> mounts wallet panel; editing address invalidates unsubmitted wallet panel
    await page.getByTestId('card-pay-button').click()
    await page.locator('#oceanpayment-applepayelement #mock-applepay-btn').waitFor()
    await page.fill('#card-shipping-city', 'Brooklyn')
    assert.equal(await page.locator('#oceanpayment-applepayelement').count(), 0)

    // Pay again -> authorize via code 2 -> complete -> verifies status -> settled receipt!
    await page.getByTestId('card-pay-button').click()
    await page.locator('#oceanpayment-applepayelement #mock-applepay-btn').waitFor()
    await page.evaluate(() => {
      const cb = (window as unknown as { oceanpaymentApplePayCallBack?: (r: unknown) => void })
        .oceanpaymentApplePayCallBack
      cb?.({ code: 2 })
      cb?.({ code: 2 })
    })
    await page.waitForFunction(() =>
      (window as unknown as {__applePayCheckouts:{signValue:string}[]}).__applePayCheckouts[0]?.signValue === 'sig_apple_1')
    assert.equal(signatures,1)
    await page.evaluate(()=>{
      ;(window as unknown as {oceanpaymentApplePayCallBack:(r:unknown)=>void}).oceanpaymentApplePayCallBack(
        '<response><payment_status>1</payment_status></response>')
    })
    await page.getByTestId('card-paid-receipt').waitFor()
    assert.equal(state.statusCalls.length, 1)
    assert.equal(JSON.parse(state.statusCalls[0].rawBody).sdk_event,'completion')
  })

  it('rejects a mismatched signed order, amount, currency, missing return handle or wallet environment before SDK dispatch', async () => {
    await enableWallet()
    const token = 'tok_385_binding'
    state.cards.set(token, makeCard('CC-385-BINDING'))
    const replies = Array.from({ length: 5 }, walletReply)
    replies[0].body.session.fields.order_number = 'another_order'
    replies[1].body.session.fields.order_amount = '101.00'
    replies[2].body.session.fields.order_currency = 'CAD'
    replies[3].body.return_ref = ''
    replies[4].body.session.sandbox = false
    state.intentReplies.set(token, [...replies])
    await page.goto(`/pay/${token}`)
    await page.getByTestId('card-payment-method-ocean_applepay').click()
    await fillContact()
    for (const reply of replies) {
      await page.getByTestId('card-pay-button').click()
      await page.locator('#card-error-message').waitFor()
      assert.match(await page.locator('#card-error-message').innerText(),
        reply.body.session.sandbox ? /unable to verify/i : /configuration changed/i)
      assert.equal(await page.locator('#oceanpayment-applepayelement').count(), 0)
    }
    assert.equal(state.intentCalls.length, replies.length)
    assert.equal(new Set(state.intentCalls.map(call => call.body.idempotency_key)).size, 1)
    assert.equal(state.statusCalls.length, 0)
  })

  it('keeps a post-authorization Apple Pay close locked through duplicate callbacks and a pending reload without cancelling', async () => {
    await enableWallet()
    const token = 'tok_385_wallet_close'
    state.cards.set(token, makeCard('CC-385-CLOSE'))
    const reply = walletReply()
    state.intentReplies.set(token, [reply])
    state.statusReplies.set(reply.body.id, [
      { status: 409, body: { code: 'PAYMENT_PENDING', message: 'Pending' } },
    ])
    state.returnReplies.set(reply.body.return_ref, { status: 200, body: { status: 'pending', status_classification: 'in_flight_or_authorized' } })
    await page.goto(`/pay/${token}`)
    await page.getByTestId('card-payment-method-ocean_applepay').click()
    await fillContact()
    await page.getByTestId('card-pay-button').click()
    await page.locator('#mock-applepay-btn').waitFor()
    const submissions = await page.evaluate(() => {
      const sdk = window as unknown as {
        oceanpaymentApplePayCallBack: (r: unknown) => void
        __applePayCheckouts: unknown[]
      }
      const cb = sdk.oceanpaymentApplePayCallBack
      cb({ code: 2 })
      cb({ code: 3 })
      cb({ code: 2 })
      return sdk.__applePayCheckouts.length
    })
    assert.equal(submissions, 1)
    await page.getByTestId('card-pending-verification').waitFor()
    assert.equal(state.statusCalls.length, 1)
    assert.equal(state.statusCalls[0].intentId, reply.body.id)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), true)
    await page.reload()
    await page.getByText(/bank or payment provider is still confirming/i).waitFor()
    assert.deepEqual(state.returnCalls, [{ return_ref: reply.body.return_ref }])
    assert.equal(state.intentCalls.length, 1)
    assert.equal(await page.getByTestId('card-payment-method-paypal_ppcp').isDisabled(), true)
    assert.ok(await page.evaluate(tok => sessionStorage.getItem('d4u_card_handoff:' + tok), token))
  })

  it('invalidates a late session on account change and verifies a submitted card while clearing payer details', async () => {
    const token = 'tok_385_changed_account'
    state.cards.set(token, makeCard('CC-385-ACCOUNT'))
    const { body } = walletReply()
    state.intentReplies.set(token, [{
      status: 201,
      body: {
        ...body, payment_provider: 'ocean_card',
        session: {
          ...body.session, method: 'Credit Card',
          fields: { ...body.session.fields, key: 'public', methods: 'Credit Card' },
        },
      },
    }])
    state.statusReplies.set(body.id, [
      { status: 409, body: { code: 'SESSION_NOT_READY', message: 'Pending' } },
    ])
    const changeAccount = (eventId: string) => page.evaluate(eventId => {
      window.dispatchEvent(new CustomEvent('d4u-session-changed', {
        detail: { senderId: 'account-tab', eventId },
      }))
    }, eventId)
    const resume = Promise.withResolvers<void>()
    await page.route('**/payment-intents', async route => {
      if (route.request().method() === 'POST') {
        await resume.promise
      }
      await route.continue()
    })
    await page.goto(`/pay/${token}`)
    await page.getByTestId('card-payment-method-ocean_card').click()
    await fillContact()
    const started = page.waitForRequest(r =>
      r.method() === 'POST' && r.url().endsWith('/payment-intents'))
    await page.getByTestId('card-pay-button').click()
    await started
    const responded = page.waitForResponse(r =>
      r.request().method() === 'POST' && r.url().endsWith('/payment-intents'))
    const initBeforeSwitch = await page.evaluate(
      () => (window as unknown as { __oceanInitCount: number }).__oceanInitCount
    )
    await changeAccount('before-submit')
    resume.resolve()
    await responded
    await page.waitForFunction(() => (document.querySelector('#card-email') as HTMLInputElement).value === '')
    assert.equal(await page.inputValue('#card-shipping-address-1'), '')
    // Account switch increments cardEpoch so a fresh clean card frame mounts and zero late checkouts fire!
    await page.waitForFunction(
      (prev) => (window as unknown as { __oceanInitCount: number }).__oceanInitCount > prev,
      initBeforeSwitch
    )
    assert.equal(await page.evaluate(() =>
      (window as unknown as { __oceanCheckouts: unknown[] }).__oceanCheckouts.length), 0)

    await fillContact()
    await page.getByTestId('card-pay-button').click()
    await page.waitForFunction(() =>
      (window as unknown as { __oceanCheckouts: unknown[] }).__oceanCheckouts.length === 1)
    await changeAccount('after-submit')
    await page.getByTestId('card-pending-verification').waitFor()
    assert.equal(await page.inputValue('#card-email'), '')
    assert.equal(await page.inputValue('#card-shipping-first-name'), '')
    assert.equal(state.statusCalls.length, 1)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), true)
  })
})
