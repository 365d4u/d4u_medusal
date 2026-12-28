import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { join, resolve } from 'node:path'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { chromium, webkit, type Browser, type Page } from 'playwright'
import {
  CA_PROVINCES,
  computeVisibleErrors,
  createInitialValidationState,
  cycleNextErrorFieldId,
  formatRemainingFieldsMessage,
  formatSummaryBannerMessage,
  reduceValidationState,
  sanitizeCardFrameMessage,
  validateCheckoutAddress,
  validateCheckoutEmail,
  validateCheckoutPhone,
  validateCheckoutPostalCode,
} from '../src/lib/checkout-validation.ts'
import { createUseCheckoutValidation } from '../src/components/checkout/useCheckoutValidation.ts'

const WEB_ROOT = resolve(import.meta.dirname, '..')
const HOST = '127.0.0.1'
const SHOP = 'shop.example.test'

describe('Item 430 Unit: Shared validation core & 4-beat interaction cadence', () => {
  it('validates email rules including dots, domain labels, payer context, and Oceanpayment limits', () => {
    assert.equal(validateCheckoutEmail('  Alex.Morgan@Example.com  '), null)
    assert.equal(validateCheckoutEmail(''), 'Enter your email address.')
    assert.equal(
      validateCheckoutEmail('', { context: 'payer' }),
      "Enter the payer's email address."
    )
    for (const bad of [
      'alex@gmail',
      '.alex@example.com',
      'alex.@example.com',
      'a..b@example.com',
      'a@-bad.com',
      'a@b@c.com',
      'alex@example.com\n',
    ]) {
      assert.ok(validateCheckoutEmail(bad), `Expected invalid email: ${bad}`)
    }
    const fiftyOne = 'a'.repeat(40) + '@example.co' // 51 chars
    assert.equal(validateCheckoutEmail(fiftyOne, { ocean: false }), null)
    assert.equal(validateCheckoutEmail(fiftyOne, { ocean: true }), null)
    assert.equal(validateCheckoutEmail("o'neil@example.com", { ocean: true }), null)
    assert.match(validateCheckoutEmail('a'.repeat(90) + '@example.co', { ocean: true }) ?? '', /100 characters/)
  })

  it('validates SMS-reachable phone numbers by country and normalizes to E.164 while blocking extensions and fake numbers', async () => {
    const { normalizeCheckoutPhoneToE164 } = await import('../src/lib/checkout-validation.ts')
    for (const [good, cc, expectedE164] of [
      ['(310) 555-2345', 'US', '+13105552345'],
      ['3105552345', 'US', '+13105552345'],
      ['+1 (310) 555-2345', 'US', '+13105552345'],
      ['(416) 555-2345', 'CA', '+14165552345'],
      ['07911 123456', 'GB', '+447911123456'],
      ['+44 7911 123456', 'US', '+447911123456'],
      ['0412 345 678', 'AU', '+61412345678'],
      ['9123 4567', 'SG', '+6591234567'],
      ['9123 4567', 'HK', '+85291234567'],
      ['0151 23456789', 'DE', '+4915123456789'],
      ['+86 138 0013 8000', 'CN', '+8613800138000'],
    ] as const) {
      assert.equal(validateCheckoutPhone(good, { countryCode: cc }), null, `Expected valid phone: ${good} (${cc})`)
      assert.equal(normalizeCheckoutPhoneToE164(good, cc), expectedE164)
    }
    assert.equal(validateCheckoutPhone('   ', { countryCode: 'US' }), 'Enter your phone number.')
    for (const [bad, cc] of [
      ['abc', 'US'],
      ['123', 'US'],
      ['---', 'US'],
      ['555-12', 'US'],
      ['123456', 'US'],
      ['5552345', 'US'],
      ['123-456-7890', 'US'],
      ['012-345-6789', 'US'],
      ['000-000-0000', 'US'],
      ['(310) 555-0199', 'US'],
      ['+1 (310) 555-2345 ext. 12', 'US'],
      ['+44 7911 123456 x12', 'GB'],
      ['07911 123', 'GB'],
      ['123456789012345678901', 'US'],
      ['abc1234567', 'US'],
      ['+1 212 CALLNOW', 'US'],
      ['3105552345 💍', 'US'],
    ] as const) {
      assert.ok(validateCheckoutPhone(bad, { countryCode: cc }), `Expected invalid phone: ${bad} (${cc})`)
    }
    assert.ok(validateCheckoutPhone('+1 ' + '-'.repeat(45) + '3105552345', { ocean: true, countryCode: 'US' }))

    // Verify PhoneNumberInput helper behavior (international paste auto-detection & prefix stripping)
    const {
      detectDialCountryFromInternationalPhone,
      extractDisplayLocalPhone,
      phonePlaceholderForCountry,
    } = await import('../src/lib/phone-input.ts')
    assert.equal(detectDialCountryFromInternationalPhone('+44 7911 123456', 'US'), 'GB')
    assert.equal(detectDialCountryFromInternationalPhone('+61 412 345 678', 'US'), 'AU')
    assert.equal(extractDisplayLocalPhone('+44 7911 123456', 'GB'), '7911 123456')
    assert.equal(extractDisplayLocalPhone('+1 (310) 555-2345', 'US'), '(310) 555-2345')
    assert.equal(phonePlaceholderForCountry('US'), '(310) 555-2345')
    assert.equal(phonePlaceholderForCountry('GB'), '07911 123456')
  })

  it('validates US/CA/international postal codes and exports all 13 Canadian provinces', () => {
    assert.equal(Object.keys(CA_PROVINCES).length, 13)
    assert.equal(CA_PROVINCES.ON, 'Ontario')
    assert.equal(CA_PROVINCES.QC, 'Quebec')

    assert.equal(validateCheckoutPostalCode('10022', 'US', { required: true }), null)
    assert.equal(validateCheckoutPostalCode('10022-1234', 'US', { required: true }), null)
    assert.ok(validateCheckoutPostalCode('1002', 'US', { required: true }))
    assert.ok(validateCheckoutPostalCode('abcde', 'US', { required: true }))

    assert.equal(validateCheckoutPostalCode('M5V 3L9', 'CA', { required: true }), null)
    assert.equal(validateCheckoutPostalCode('m5v3l9', 'CA', { required: true }), null)
    assert.ok(validateCheckoutPostalCode('10022', 'CA', { required: true }))

    assert.equal(validateCheckoutPostalCode('', 'GB', { required: false }), null)
    assert.ok(validateCheckoutPostalCode('', 'GB', { required: true }))
    assert.equal(validateCheckoutPostalCode('W1S 4AG', 'GB', { required: true }), null)
    assert.ok(validateCheckoutPostalCode('$$$', 'GB', { required: false }))
  })

  it('validates addresses across US, CA, and international markets with region & Ocean constraints', () => {
    const baseUS = {
      country_code: 'US',
      first_name: 'Alex',
      last_name: 'Morgan',
      address_1: '725 Fifth Avenue',
      address_2: '',
      city: 'New York',
      province: 'NY',
      postal_code: '10022',
      phone: '+1 (310) 555-2345',
    }
    assert.deepEqual(validateCheckoutAddress(baseUS), {})
    assert.deepEqual(validateCheckoutAddress({ ...baseUS, first_name: '陈', last_name: "O'Brien" }, { ocean: true }), {})
    assert.deepEqual(validateCheckoutAddress({ ...baseUS, first_name: 'Jean-Luc', last_name: 'José Jr.' }), {})
    assert.equal(validateCheckoutEmail("o'brien@example.test", { ocean: true }), null)
    for (const badName of ['John123', '12345', 'Alex 💍', '<script>', 'https://evil.test', 'www.spam.com', "'''", '—+♥', 'A'.repeat(51)]) {
      assert.ok(validateCheckoutAddress({ ...baseUS, first_name: badName }).first_name, badName)
      assert.ok(validateCheckoutAddress({ ...baseUS, last_name: badName }).last_name, badName)
    }
    for (const badCity of ['12345', '---', 'NYC 🗽', '<tag>', 'C'.repeat(101)]) {
      assert.ok(validateCheckoutAddress({ ...baseUS, city: badCity }).city, badCity)
    }
    for (const badAddr of ['1 Main\nApt 2', '1 Main <tag>', '1 Main "q"', '1 Main 💍', '---', 'A'.repeat(251)]) {
      assert.ok(validateCheckoutAddress({ ...baseUS, address_1: badAddr }).address_1, badAddr)
    }
    for (const value of ["'''", '—+♥']) {
      for (const key of ['first_name', 'last_name', 'address_1', 'phone'] as const) {
        assert.ok(validateCheckoutAddress({ ...baseUS, [key]: value }, { ocean: true })[key])
      }
    }
    assert.ok(validateCheckoutAddress({ ...baseUS, first_name: "'" }, { ocean: true }).first_name)
    assert.ok(validateCheckoutAddress({ ...baseUS, address_1: '""' }, { ocean: true }).address_1)
    assert.deepEqual(
      validateCheckoutAddress({ ...baseUS, country_code: 'HK', province: '', postal_code: '' }),
      {}
    )
    assert.deepEqual(
      validateCheckoutAddress({ ...baseUS, country_code: 'AE', province: '', postal_code: '' }),
      {}
    )
    assert.ok(
      validateCheckoutAddress(baseUS, {
        allowedCountries: [{ iso_2: 'CA' }],
      }).country_code
    )
    assert.deepEqual(
      validateCheckoutAddress({
        ...baseUS,
        country_code: 'CA',
        province: 'ON',
        postal_code: 'M5V 3L9',
      }),
      {}
    )
    assert.ok(
      validateCheckoutAddress({
        ...baseUS,
        country_code: 'CA',
        province: '',
        postal_code: 'M5V 3L9',
      }).province
    )
    assert.deepEqual(
      validateCheckoutAddress(
        { ...baseUS, country_code: 'GB', province: '', postal_code: '' },
        { postalRequiredMode: 'us_ca' }
      ),
      {}
    )
    assert.ok(
      validateCheckoutAddress(
        { ...baseUS, country_code: 'GB', province: '', postal_code: '' },
        { postalRequiredMode: 'always', ocean: true }
      ).postal_code
    )
  })

  it('runs the 4-beat interaction state machine cleanly (pristine -> onBlur -> onSubmit -> onChange -> channel switch)', () => {
    const ordered = ['email', 'street', 'zip'] as const
    let state = createInitialValidationState()
    const rawAllMissing = {
      email: 'Enter your email address.',
      street: 'Enter your street address.',
      zip: 'Enter your ZIP code.',
    }

    // Beat 1: Pristine load shows 0 visible errors
    let view = computeVisibleErrors(state, rawAllMissing, ordered)
    assert.equal(view.visibleIssues.length, 0)
    assert.equal(view.allIssues.length, 3)

    // Beat 2a: Blurring an untouched empty input before submit does NOT flash red
    state = reduceValidationState(state, {
      type: 'blur',
      id: 'email',
      value: '',
      hasError: true,
    })
    assert.equal(computeVisibleErrors(state, rawAllMissing, ordered).visibleIssues.length, 0)

    // Beat 2b: Typing an invalid email & blurring flags ONLY email
    state = reduceValidationState(state, { type: 'change', id: 'email', stillInvalid: true })
    assert.equal(computeVisibleErrors(state, rawAllMissing, ordered).visibleIssues.length, 0)
    state = reduceValidationState(state, {
      type: 'blur',
      id: 'email',
      value: 'alex@gmail',
      hasError: true,
    })
    view = computeVisibleErrors(state, rawAllMissing, ordered)
    assert.deepEqual(view.visibleIssues.map((i) => i.id), ['email'])

    // Beat 3: Submit flags ALL invalid fields simultaneously
    state = reduceValidationState(state, {
      type: 'submit',
      errorIds: ['email', 'street', 'zip'],
    })
    assert.equal(state.hasSubmitted, true)
    view = computeVisibleErrors(state, rawAllMissing, ordered)
    assert.deepEqual(view.visibleIssues.map((i) => i.id), ['email', 'street', 'zip'])
    assert.equal(
      formatSummaryBannerMessage(view.visibleIssues.length),
      'Please complete 3 required fields to continue.'
    )
    assert.equal(
      formatRemainingFieldsMessage(view.visibleIssues.length),
      '3 required fields remaining'
    )
    assert.equal(cycleNextErrorFieldId(view.visibleIssues, 'email'), 'street')
    assert.equal(cycleNextErrorFieldId(view.visibleIssues, 'zip'), 'email')

    // Beat 4: Fixing email clears it immediately onChange & count drops 3 -> 2
    state = reduceValidationState(state, { type: 'change', id: 'email', stillInvalid: false })
    const rawTwoLeft = { street: rawAllMissing.street, zip: rawAllMissing.zip }
    view = computeVisibleErrors(state, rawTwoLeft, ordered)
    assert.deepEqual(view.visibleIssues.map((i) => i.id), ['street', 'zip'])

    // Re-evaluate the latest raw errors without waiting for another submit.
    assert.deepEqual(
      computeVisibleErrors(state, rawAllMissing, ordered).visibleIssues.map((i) => i.id),
      ['email', 'street', 'zip']
    )
  })

  it('sanitizes card frame messages and enforces zero backdrop-blur & clean C-end copy redlines across modified checkout files', () => {
    assert.equal(
      sanitizeCardFrameMessage('Please enter card number'),
      'Please complete your card number, expiry date, and security code.'
    )
    assert.equal(
      sanitizeCardFrameMessage('RAW_GATEWAY_51_DECLINE'),
      'Your card could not be authorized. Check your card details or try another payment method.'
    )

    const checkedFiles = [
      'src/lib/checkout-validation.ts',
      'src/components/checkout/useCheckoutValidation.ts',
      'src/components/checkout/CheckoutValidationUI.tsx',
      'src/components/checkout/OceanEmbeddedPanel.tsx',
      'src/components/checkout/CheckoutForm.tsx',
      'src/components/checkout/PaymentContactAddressForm.tsx',
      'src/components/checkout/CheckoutPageClient.tsx',
      'src/components/CardCheckoutClient.tsx',
      'src/components/InvoiceCheckoutClient.tsx',
      'src/components/invoice/OrderPay.module.css',
      'src/components/ui/Input.tsx',
    ]
    for (const rel of checkedFiles) {
      const src = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.equal(src.includes('backdrop-blur'), false, `Forbidden backdrop-blur in ${rel}`)
      assert.equal(src.includes('backdrop-filter'), false, `Forbidden backdrop-filter in ${rel}`)
      assert.doesNotMatch(src, /256-Bit|PCI Encrypted/i, `Unexpected payment badge in ${rel}`)
    }
    assert.equal(typeof createUseCheckoutValidation, 'function')

    // All three payment pages enforce unified maxLength limits sourced from @d4u/contracts
    const checkoutFormSrc = readFileSync(join(WEB_ROOT, 'src/components/checkout/CheckoutForm.tsx'), 'utf8')
    assert.ok(checkoutFormSrc.includes('maxLength={PAYMENT_ADDRESS_MAX_LENGTHS[key]}'))
    const unifiedFormSrc = readFileSync(join(WEB_ROOT, 'src/components/checkout/unified/UnifiedContactAddressForm.tsx'), 'utf8')
    assert.ok(unifiedFormSrc.includes('maxLength={PAYMENT_CONTACT_LIMITS.email}'))
    const paymentFormSrc = readFileSync(join(WEB_ROOT, 'src/components/checkout/PaymentContactAddressForm.tsx'), 'utf8')
    assert.ok(paymentFormSrc.includes('PAYMENT_ADDRESS_MAX_LENGTHS[key]'))
    assert.ok(paymentFormSrc.includes('PAYMENT_CONTACT_LIMITS.email'))

    // Item 894: All three payment pages wire OrderNotificationConsentField under Contact (default checked, optional, zero backdrop-blur)
    const consentFieldSrc = readFileSync(join(WEB_ROOT, 'src/components/checkout/OrderNotificationConsentField.tsx'), 'utf8')
    assert.equal(consentFieldSrc.includes('backdrop-blur'), false)
    assert.equal(consentFieldSrc.includes('fixed bottom-0'), false)
    assert.ok(consentFieldSrc.includes('ORDER_NOTIFICATION_CONSENT_COPY'))
    assert.ok(consentFieldSrc.includes('ORDER_NOTIFICATION_CONSENT_DISCLOSURE'))
    assert.ok(unifiedFormSrc.includes('<OrderNotificationConsentField'))
    assert.ok(paymentFormSrc.includes('<OrderNotificationConsentField'))
    for (const rel of [
      'src/components/checkout/CheckoutPageClient.tsx',
      'src/components/checkout/InvoiceCheckoutClient.tsx',
      'src/components/InvoiceCheckoutClient.tsx',
      'src/components/CardCheckoutClient.tsx',
    ]) {
      const src = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.ok(src.includes('useState(true)'), `Expected default checked consent state in ${rel}`)
      assert.ok(src.includes('orderNotificationConsent={orderNotificationConsent}'), `Expected consent prop in ${rel}`)
      assert.ok(src.includes('order_notification_consent: orderNotificationConsent'), `Expected consent payload forwarding in ${rel}`)
    }
  })

  it('Item 894: checkout draft preserves explicit user opt-out (orderNotificationConsent: false) across reloads', async () => {
    const { hasMeaningfulCheckoutDraft } = await import('../src/lib/checkout-draft.ts')
    const emptyAddress = {
      first_name: '',
      last_name: '',
      address_1: '',
      address_2: '',
      city: '',
      province: '',
      postal_code: '',
      country_code: 'US',
      phone: '',
    }
    assert.equal(
      hasMeaningfulCheckoutDraft({
        email: '',
        shipping: emptyAddress,
        sameAddress: true,
        orderNotificationConsent: true,
      }),
      false
    )
    assert.equal(
      hasMeaningfulCheckoutDraft({
        email: '',
        shipping: emptyAddress,
        sameAddress: true,
        orderNotificationConsent: false,
      }),
      true
    )

    // Real BFF save -> read round-trip preserving orderNotificationConsent: false
    const { handleCheckoutDraft } = await import('../src/lib/checkout-draft-bff.ts')
    const draftEnv = {
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://shop.365d4u.com',
      NEXT_PUBLIC_SITE_URL: 'https://shop.365d4u.com',
      STOREFRONT_COOKIE_SECRET: 'item894-test-secret-0123456789abcdef',
      MEDUSA_BACKEND_URL: 'https://backend.example.test',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test',
    }
    const saveRes = await handleCheckoutDraft(
      new Request('https://shop.365d4u.com/pay/api/checkout-draft', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://shop.365d4u.com',
        },
        body: JSON.stringify({
          action: 'save',
          kind: 'card',
          target: 'tok_item894_optout_01',
          contact: { email: '', shipping: emptyAddress, sameAddress: true },
          meta: { orderNotificationConsent: false },
        }),
      }),
      { env: draftEnv }
    )
    assert.equal(saveRes.status, 200)
    const saveBody = (await saveRes.json()) as { nonce: string }
    const setCookies: string[] = saveRes.headers.getSetCookie?.() ?? []
    const cookieHeader = setCookies.map((c: string) => c.split(';')[0]).join('; ')
    const readRes = await handleCheckoutDraft(
      new Request('https://shop.365d4u.com/pay/api/checkout-draft', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://shop.365d4u.com',
          cookie: cookieHeader,
        },
        body: JSON.stringify({
          action: 'read',
          kind: 'card',
          target: 'tok_item894_optout_01',
          nonce: saveBody.nonce,
        }),
      }),
      {
        env: draftEnv,
        fetchImpl: async () =>
          new Response(JSON.stringify({ status: 'open', effective_status: 'open', expires_at: null }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      }
    )
    assert.equal(readRes.status, 200)
    const readBody = (await readRes.json()) as { meta?: { orderNotificationConsent?: boolean } }
    assert.equal(readBody.meta?.orderNotificationConsent, false)
  })
})

async function listen(server: Server) {
  server.listen(0, HOST)
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  return addr.port
}

const INVOICE_TOKEN = 'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-'
const CARD_TOKEN = 'tok_item430_card_e2e_01'
const PAYIT_KEY = 'wc_order_F2ab7F2ab71Zz'

const FIVE_POLICY = {
  ocean_sandbox: true,
  ocean_threshold_cents: 100000,
  ocean_currency: 'usd',
  applepay_enabled: true,
  applepay_hosted: true,
  installment_currencies: ['usd'],
  installment_countries: ['US'],
  ocean_embedded: { enabled: true, applepay_enabled: false, sandbox: true },
  methods: {
    paypal_ppcp: { enabled: true },
    ocean_card: { enabled: true },
    ocean_applepay: { enabled: true },
    klarna: { enabled: true },
    afterpay: { enabled: true },
  },
}

describe('Item 430 Live Playwright E2E: /checkout, /pay/[token], and /payit/[number]/[key]', () => {
  let nextProc: ChildProcess | undefined
  let workspace: string | undefined
  let medusaServer: Server
  let origin = ''
  let browser: Browser
  let page: Page

  const backendCalls: { method: string; url: string }[] = []
  let currentInvoice: Record<string, unknown> = {}
  let currentCard: Record<string, unknown> = {}

  before(async () => {
    medusaServer = createServer(async (req, res) => {
      const url = req.url || '/'
      const method = req.method || 'GET'
      let raw = ''
      for await (const chunk of req) raw += chunk
      backendCalls.push({ method, url })

      res.setHeader('Content-Type', 'application/json')
      if (url === '/store/invoices/200005' && method === 'GET') {
        res.end(JSON.stringify({ invoice: { payment_path: `/pay/${INVOICE_TOKEN}` } }))
        return
      }
      if (url === `/store/invoices/by-token/${INVOICE_TOKEN}` && method === 'GET') {
        res.end(JSON.stringify({ invoice: currentInvoice }))
        return
      }
      if (url === `/store/payment-cards/${CARD_TOKEN}` && method === 'GET') {
        res.end(JSON.stringify(currentCard))
        return
      }
      if (url === `/store/invoices/by-token/${INVOICE_TOKEN}/payment` ||
          url === `/store/invoices/by-token/${INVOICE_TOKEN}/method` ||
          url === `/store/payment-cards/${CARD_TOKEN}/payment-intents`) {
        res.writeHead(500).end(JSON.stringify({ message: 'Should not be called while form invalid' }))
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
      MEDUSA_PUBLISHABLE_KEY: 'pk_item430_test',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_item430_test',
    }
    const cli = join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM430_USE_BUILD !== '1') {
      workspace = await mkdtemp(join(WEB_ROOT, '.item430-'))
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
    browser = await (process.env.ITEM430_BROWSER === 'webkit' ? webkit : chromium).launch()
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
    backendCalls.length = 0
    page = await browser.newPage({
      baseURL: origin,
      hasTouch: true,
      reducedMotion: 'reduce',
      viewport: { width: 1440, height: 960 },
      extraHTTPHeaders: { 'X-Real-IP': '203.0.113.45' },
    })
    page.setDefaultTimeout(7000)
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.pathname === `/store/payment-cards/${CARD_TOKEN}`) {
        backendCalls.push({ method: route.request().method(), url: url.pathname })
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(currentCard) })
      }
      if (url.pathname === `/store/payment-cards/${CARD_TOKEN}/payment-intents`) {
        backendCalls.push({ method: route.request().method(), url: url.pathname })
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Should not be called while invalid' }) })
      }
      if (url.origin !== origin) return route.abort()
      if (url.pathname.startsWith('/vendor/oceanpayment-')) {
        return route.fulfill({
          contentType: 'application/javascript',
          body: `window.Oceanpayment = {
            init() {
              const el = document.getElementById('oceanpayment-element');
              const frame = document.createElement('iframe');
              frame.id = 'oceanpayment-iframe-card';
              frame.srcdoc = '<input aria-label="Test card" />';
              el.replaceChildren(frame);
            },
            checkout() { window.__oceanSubmitted = (window.__oceanSubmitted || 0) + 1; }
          };`,
        })
      }
      return route.continue()
    })
  })

  afterEach(async () => {
    await page?.close()
  })

  async function openCheckout(bind?: Promise<void>) {
    const checkoutWrites: string[] = []
    const cart = {
      id: 'cart_430',
      cart_revision: 'rev1',
      currency_code: 'usd',
      email: '',
      shipping_address: null,
      billing_address: null,
      item_count: 2,
      promotions: [],
      items: [
        { id: 'l1', product_title: '14K Gold VVS Moissanite Cuban Link Chain', variant_title: '20 in · 10mm', quantity: 1, line_total: '1290.00', unit_price: '1290.00' },
        { id: 'l2', product_title: 'Custom Iced Out Initial Pendant', variant_title: '14K White Gold', quantity: 1, line_total: '550.00', unit_price: '550.00' },
      ],
      shipping_methods: [],
      item_subtotal: '1840.00',
      total: '1840.00',
      shipping_total: '0.00',
      discount_total: '0.00',
      tax_total: '0.00',
    }
    await page.route('**/account/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/account/api/cart') return route.fulfill({ json: { cart } })
      if (path === '/account/api/auth/session') return route.fulfill({ json: { authenticated: false, customer: null } })
      if (bind && path === '/account/api/addresses') return route.fulfill({ json: { addresses: [] } })
      if (bind && path === '/account/api/cart/bind') {
        await bind
        return route.fulfill({ json: { cart: { ...cart, cart_revision: 'rev2', email: 'member464@example.test' } } })
      }
      if (path === '/account/api/addresses') return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
      if (path === '/account/api/checkout/payment-methods') {
        return route.fulfill({
          json: {
            methods: [
              { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
              { id: 'pp_oceanpayment_oceanpayment', label: 'Debit or Credit Card Payment', enabled: true },
              { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna', enabled: true },
            ],
            ocean_sandbox: true,
            ocean: { enabled: true, threshold: 1000 },
          },
        })
      }
      checkoutWrites.push(path)
      return route.fulfill({ json: { cart, shipping_options: [] } })
    })

    await page.goto('/checkout')
    const pay = page.getByTestId('checkout-pay-button')
    await pay.waitFor()

    return { pay, checkoutWrites }
  }

  it('keeps the selected card and its contents on invalid Enter, Express PayPal and mobile Pay', async () => {
    const { checkoutWrites } = await openCheckout()
    const card = page.getByTestId('payment-method-pp_oceanpayment_oceanpayment')
    await card.click()
    const input = page.frameLocator('#oceanpayment-iframe-card').getByLabel('Test card')
    await input.fill('mock digits')
    const street = page.locator('#shipping-address-1')
    await street.press('Enter')
    await page.getByTestId('checkout-validation-summary').waitFor()
    assert.equal(await card.getAttribute('aria-checked'), 'true')
    assert.equal(await page.locator('#express-paypal').count(), 0)
    assert.equal(await card.getAttribute('aria-checked'), 'true')
    await page.setViewportSize({ width: 375, height: 568 })
    await page.getByTestId('checkout-pay-button').tap()
    assert.equal(await input.inputValue(), 'mock digits')
    assert.deepEqual(checkoutWrites, [])
    await changeAccount()
    await page.locator('#oceanpayment-iframe-card').waitFor({ state: 'detached' })
    // CartProvider waits for the peer's post-bind signal before hydrating.
    await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', {
      key: 'd4u_cart_signal_v1',
      newValue: JSON.stringify({ senderId: 'another-tab', eventId: 'cart-synced' }),
    })))
    await card.click()
    await page.waitForFunction(() => document.querySelector('iframe#oceanpayment-iframe-card'))
    assert.equal(await input.inputValue(), '')
  })

  async function changeAccount() {
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('d4u-session-changed', {
        detail: { senderId: 'another-tab', eventId: 'rotation' },
      }))
    })
  }

  for (const edit of ['untouched', 'typed', 'deleted']) {
    it('Item 464 handles late signed-in email on the same cart with input ' + edit, async () => {
      let release!: () => void
      const bind = new Promise<void>(resolve => { release = resolve })
      const bound = page.waitForResponse(r => r.url().endsWith('/account/api/cart/bind'))
      await openCheckout(bind)
      const input = page.locator('#checkout-email')
      assert.equal(await input.inputValue(), '')
      if (edit !== 'untouched') await input.fill('manual@example.test')
      if (edit === 'deleted') await input.fill('')
      release()
      await bound
      await page.waitForFunction(() => !!localStorage.getItem('d4u_cart_signal_v1'))
      await page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
      assert.equal(await input.inputValue(), edit === 'untouched' ? 'member464@example.test'
        : edit === 'typed' ? 'manual@example.test' : '')
    })
  }

  it('verifies /checkout 4-beat cadence, pre-mounted card frame, CA province dropdown, zero API calls on invalid submit, and mobile sticky dock', async () => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const { pay, checkoutWrites } = await openCheckout()
    // 1. Pristine load: 0 invalid attributes, 0 summary banners, clickable Pay CTA
    assert.equal(await page.locator('[aria-invalid="true"]').count(), 0)
    assert.equal(await page.getByTestId('checkout-validation-summary').count(), 0)
    assert.equal(await pay.isDisabled(), false)

    // 2. Pre-mounted Card frame without premature session creation
    await page.getByTestId('payment-method-pp_oceanpayment_oceanpayment').click()
    await page.locator('#oceanpayment-iframe-card').waitFor()
    const cardFrameHandle = await page.locator('#oceanpayment-iframe-card').elementHandle()
    assert.ok(cardFrameHandle)
    assert.deepEqual(checkoutWrites, [])

    // 3. onBlur: untouched empty email does NOT flash red; invalid email flags ONLY email
    await page.locator('#checkout-email').focus()
    await page.locator('#shipping-first-name').focus()
    assert.equal(await page.locator('#checkout-email-error').count(), 0)

    await page.fill('#checkout-email', 'alex.morgan@gmail')
    await page.locator('#checkout-email').press('Tab')
    await page.locator('#checkout-email-error').waitFor()
    assert.equal(await page.locator('[aria-invalid="true"]').count(), 1)

    // 4. Fill some fields, leave Street empty & ZIP invalid, click Pay -> all missing flagged + focus on #checkout-email + 0 payment API calls
    await page.fill('#shipping-first-name', 'Alex')
    await page.fill('#shipping-last-name', 'Morgan')
    await page.fill('#shipping-city', 'New York')
    await page.selectOption('#shipping-province', 'NY')
    await page.fill('#shipping-postal-code', '1002')
    await page.fill('#shipping-phone', '+1 (310) 555-2345')
    await pay.click()
    await page.waitForFunction(() => document.activeElement?.id === 'checkout-email')
    assert.ok(await page.getByTestId('checkout-validation-summary').isVisible())
    assert.ok(await page.locator('#shipping-address-1-error').isVisible())
    assert.ok(await page.locator('#shipping-postal-code-error').isVisible())
    // Card iframe stays mounted & connected (never wiped on local validation error!)
    assert.equal(await cardFrameHandle.evaluate((el) => el.isConnected), true)
    assert.equal(checkoutWrites.filter((p: string) => p.includes('/prepare') || p.includes('/payment')).length, 0)
    assert.equal(await page.evaluate(() => (window as unknown as { __oceanSubmitted?: number }).__oceanSubmitted ?? 0), 0)

    // Error + Focus retains crimson border (~rgb(185, 28, 28)), NOT black override!
    await page.waitForTimeout(450)
    const focusedBorderColor = await page.locator('#checkout-email').evaluate((el) => getComputedStyle(el).borderColor)
    assert.match(focusedBorderColor, /^rgb\(18[4-6], (2[7-9]|30), (2[7-9]|30)\)$/)

    if (process.env.ITEM430_CAPTURE_SCREENSHOTS === '1') {
      mkdirSync('/tmp/item-430-live-verify', { recursive: true })
      await page.screenshot({ path: '/tmp/item-430-live-verify/01-checkout-desktop-live.png' })
    }

    // 5. Fixing email clears error immediately onChange & decrements summary count
    const summaryBefore = await page.getByTestId('checkout-validation-summary').innerText()
    await page.fill('#checkout-email', 'alex.morgan@example.com')
    assert.equal(await page.locator('#checkout-email-error').count(), 0)
    const summaryAfter = await page.getByTestId('checkout-validation-summary').innerText()
    assert.notEqual(summaryBefore, summaryAfter)

    // 6. Canada selects 13-province dropdown on /checkout!
    await page.selectOption('#shipping-country', 'CA')
    assert.equal(await page.locator('select#shipping-province').count(), 1)
    await page.locator('#shipping-province-error').waitFor()
    await page.locator('#shipping-postal-code-error').waitFor()
    await page.selectOption('#shipping-province', 'ON')
    assert.equal(await page.locator('#shipping-province').inputValue(), 'ON')

    // 7. Mobile viewport (390x844): in-flow full-width Pay button (0 floating sticky dock), validation summary, zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 })
    await page.selectOption('#shipping-country', 'US')
    await page.fill('#checkout-email', 'alex.morgan@gmail')
    await page.fill('#shipping-postal-code', '1002')
    assert.equal(await page.getByTestId('checkout-mobile-sticky-bar').count(), 0)
    await page.getByTestId('checkout-pay-button').click()
    await page.waitForFunction(() => document.activeElement?.id === 'checkout-email')
    assert.equal(await page.getByTestId('checkout-pay-button').isVisible(), true)
    assert.ok(await page.getByTestId('checkout-validation-summary').isVisible())
    assert.ok(await page.getByTestId('checkout-validation-summary-bottom').isVisible())
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))

    if (process.env.ITEM430_CAPTURE_SCREENSHOTS === '1') {
      await page.waitForTimeout(450)
      await page.screenshot({ path: '/tmp/item-430-live-verify/02-checkout-mobile-live.png' })
    }
  })

  async function assertFocusedInViewport(id: string) {
    await page.waitForFunction((targetId) => {
      const active = document.activeElement
      if (!active || active.id !== targetId) return false
      const field = active.getBoundingClientRect()
      return field.top >= 0 && field.bottom <= window.innerHeight
    }, id)
  }

  it('cycles through shipping, separate billing and delivery on mobile without any floating sticky bar', async () => {
    const { checkoutWrites } = await openCheckout()
    await page.setViewportSize({ width: 375, height: 480 })
    await page.getByRole('checkbox', { name: /Use same address/ }).uncheck()
    assert.equal(await page.getByTestId('checkout-mobile-sticky-bar').count(), 0)
    await page.getByTestId('checkout-pay-button').tap()
    await assertFocusedInViewport('checkout-email')
    await page.getByTestId('checkout-validation-summary-bottom-jump').tap()
    await assertFocusedInViewport('checkout-email')
    assert.ok(await page.locator('#shipping-first-name-error').isVisible())
    assert.ok(await page.locator('#billing-first-name-error').isVisible())
    assert.deepEqual(checkoutWrites, [])
  })

  async function openCard() {
    currentCard = {
      card_no: 'CC-430-01',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'a***@example.com',
      currency_code: 'usd',
      total_amount_cents: 245000,
      suggested_total_cents: 245000,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      ocean_over_limit: false,
      ocean_exempt: true,
      payment_policy: FIVE_POLICY,
      items: [
        {
          item_type: 'custom_order',
          target_type: 'custom_order',
          item_kind: 'new_draft_deposit',
          custom_order_id: 'co_430_1',
          custom_order_no: 'CO-2026-4301',
          label: 'Custom Iced Out Pendant Deposit',
          amount_cents: 245000,
          suggested_amount_cents: 245000,
          allow_customer_deselect: true,
          allow_amount_edit: false,
        },
      ],
      receipt: null,
    }

    await page.goto(`/pay/${CARD_TOKEN}`)
    const pay = page.getByTestId('card-pay-button')
    await pay.waitFor()

    return pay
  }

  it('verifies /pay/[token] Custom Payment Card validation, channel-aware postal code, pre-mounted card frame, and zero login barrier', async () => {
    const pay = await openCard()
    // Pristine: 0 errors, clickable Pay
    assert.equal(await page.locator('[aria-invalid="true"]').count(), 0)
    assert.equal(await pay.isDisabled(), false)

    // Switch to Credit Card -> iframe pre-mounts immediately with 0 intent calls
    await page.getByTestId('card-payment-method-ocean_card').click()
    await page.locator('#oceanpayment-iframe-card').waitFor()
    const cardFrame = await page.locator('#oceanpayment-iframe-card').elementHandle()
    assert.ok(cardFrame)
    const input = page.frameLocator('#oceanpayment-iframe-card').getByLabel('Test card')
    await input.fill('mock digits')
    assert.equal(backendCalls.filter((c) => c.method === 'POST').length, 0)

    // Fill delivery record as UK, uncheck same billing, leave UK billing postal code blank (optional on Card)
    await page.fill('#card-email', 'sam.carter@icloud')
    await page.selectOption('#card-shipping-country', 'GB')
    await page.fill('#card-shipping-first-name', 'Alex')
    await page.fill('#card-shipping-last-name', 'Morgan')
    await page.fill('#card-shipping-address-1', '14 New Bond Street')
    await page.fill('#card-shipping-city', 'London')
    await page.fill('#card-shipping-postal-code', 'W1S 4AG')
    await page.fill('#card-shipping-phone', '+44 20 7946 0958')
    await page.getByTestId('card-same-billing-address').uncheck()
    await page.selectOption('#card-billing-country', 'GB')
    await page.fill('#card-billing-first-name', 'Sam')
    await page.fill('#card-billing-last-name', 'Carter')
    await page.fill('#card-billing-address-1', '22 Baker Street')
    await page.fill('#card-billing-city', 'London')
    await page.fill('#card-billing-phone', '+44 20 7946 0958')

    await pay.click()
    await page.waitForFunction(() => document.activeElement?.id === 'card-email')
    assert.ok(await page.getByTestId('card-validation-summary').isVisible())
    assert.ok(await page.locator('#card-email-error').isVisible())
    assert.equal(await page.locator('#card-billing-postal-code-error').count(), 0)
    assert.equal(await cardFrame.evaluate((el) => el.isConnected), true)
    assert.equal(backendCalls.filter((c) => c.method === 'POST').length, 0)

    if (process.env.ITEM430_CAPTURE_SCREENSHOTS === '1') {
      mkdirSync('/tmp/item-430-live-verify', { recursive: true })
      await page.waitForTimeout(450)
      await page.screenshot({ path: '/tmp/item-430-live-verify/03-pay-card-desktop-live.png' })
    }

    assert.equal(await input.inputValue(), 'mock digits')
    await page.getByTestId('card-same-billing-address').check()
    assert.equal(await page.locator('#card-billing-postal-code-error').count(), 0)
    await page.getByTestId('card-same-billing-address').uncheck()
    assert.equal(await page.locator('#card-billing-postal-code-error').count(), 0)
    // Channel switch from Card -> PayPal preserves existing email error with optional UK postal code
    await page.getByTestId('card-payment-method-paypal_ppcp').click()
    assert.ok(await page.locator('#card-email-error').isVisible())
    assert.equal(await page.locator('#card-billing-postal-code-error').count(), 0)
  })

  it('includes item selection in mobile navigation, clears them and restores them on edits', async () => {
    await openCard()
    await page.setViewportSize({ width: 375, height: 520 })
    const item = page.locator('#card-items input[type=checkbox]')
    assert.equal(await page.locator('input#card-terms').count(), 0)
    await item.uncheck()
    assert.equal(await page.getByTestId('card-mobile-sticky-bar').count(), 0)
    await page.getByTestId('card-pay-button').tap()
    await assertFocusedInViewport('card-email')
    assert.equal(await page.locator('#card-terms-error, #card-items-error').count(), 1)
    await item.check()
    assert.equal(await page.locator('#card-terms-error, #card-items-error').count(), 0)
    await item.uncheck()
    assert.equal(await page.locator('#card-terms-error, #card-items-error').count(), 1)
    assert.equal(backendCalls.filter(c => c.method === 'POST').length, 0)
  })

  async function openInvoice() {
    currentInvoice = {
      display_id: 200005,
      id: 'order_430',
      status: 'unpaid',
      payment_path: `/pay/${INVOICE_TOKEN}`,
      amount: 1280,
      currency_code: 'usd',
      email: 'jordan.chen@icloud.com',
      shipping_address: {
        first_name: 'Jordan',
        last_name: 'Chen',
        address_1: '725 Fifth Avenue',
        address_2: 'Suite 1400',
        city: 'New York',
        province: '',
        postal_code: '10022',
        country_code: 'us',
        phone: '555-12',
      },
      billing_address: null,
      items: [{ title: 'Custom VVS Moissanite Signet Ring', quantity: 1, unit_price: 1280 }],
      payment_choice: { provider_id: 'pp_oceanpayment_oceanpayment', version: 1 },
      ocean_allowed: true,
      payment_config: { ocean_sandbox: true, applepay_enabled: false },
      payment_methods: [
        { id: 'pp_paypal_paypal', enabled: true, label: 'PayPal' },
        { id: 'pp_oceanpayment_oceanpayment', enabled: true, label: 'Credit Card' },
      ],
    }

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/payit/200005/${PAYIT_KEY}`)
    const pay = page.getByTestId('invoice-pay-button')
    await pay.waitFor()
    await page.locator('#oceanpayment-iframe-card').waitFor()

    return pay
  }

  it('keeps private paths out of the pinned SDK init message on all three routes', async () => {
    // Exercise the actual locally pinned SDK. Only its cross-origin iframe is
    // simulated, with no external requests, currency, order or customer data.
    const referrers: string[] = []
    await page.route('**/vendor/oceanpayment-*.js', route => route.continue())
    await page.route('https://test-secure.oceanpayment.com/**', route => {
      referrers.push(route.request().headers().referer || '')
      return route.fulfill({
        contentType: 'text/html',
        body: '<body><output></output><script>addEventListener("message", e => document.querySelector("output").textContent += JSON.stringify(e.data))</script>',
      })
    })
    async function assertPrivateInit() {
      const body = page.frameLocator('#oceanpayment-iframe-card').locator('output')
      await body.filter({ hasText: 'methodType' }).waitFor()
      assert.deepEqual(JSON.parse(await body.innerText()), {
        methodType: 'init', cssUrl: origin + '/vendor/card-expiry-v1.css',
        language: 'en_US', backUrl: origin, showCardName: false,
      })
    }
    await openCard()
    await page.getByTestId('card-payment-method-ocean_card').click()
    await assertPrivateInit()
    await openInvoice()
    await assertPrivateInit()
    const { checkoutWrites } = await openCheckout()
    await page.getByTestId('payment-method-pp_oceanpayment_oceanpayment').click()
    await assertPrivateInit()
    assert.deepEqual(referrers, ['', '', ''])
    assert.deepEqual(checkoutWrites, [])
    assert.equal(backendCalls.filter(c => c.method === 'POST').length, 0)
  })

  it('requires no cart or address hydration and loads no Crisp client on either anonymous link', async () => {
    const unexpected: string[] = []
    const invoiceUnexpected: string[] = []
    let onInvoice = false
    page.on('request', req => {
      const url = new URL(req.url())
      if (/^\/account\/api\/(cart|addresses)/.test(url.pathname) ||
          url.hostname.endsWith('crisp.chat')) unexpected.push(url.pathname)
      if (onInvoice && /^\/account\/api\/(auth\/session|cart|addresses)/.test(url.pathname)) {
        invoiceUnexpected.push(url.pathname)
      }
    })
    await openCard()
    onInvoice = true
    await openInvoice()
    assert.deepEqual(unexpected, [])
    assert.deepEqual(invoiceUnexpected, [])
  })

  it('reconciles the invoice province, postal and billing errors across markets', async () => {
    await openInvoice()
    await page.locator('#invoice-shipping-phone').press('Enter')
    const same = page.getByRole('checkbox', { name: /Use same address/ })
    await same.uncheck()
    await page.locator('#invoice-billing-first-name-error').waitFor()
    await same.check()
    await same.uncheck()
    await page.locator('#invoice-billing-first-name-error').waitFor()
    const country = page.locator('#invoice-shipping-country')
    await country.selectOption('GB')
    assert.equal(await page.locator('#invoice-shipping-province-error').count(), 0)
    await country.selectOption('CA')
    await page.locator('#invoice-shipping-province-error').waitFor()
    await page.locator('#invoice-shipping-postal-code-error').waitFor()
    await country.selectOption('US')
    assert.equal(await page.locator('#invoice-shipping-postal-code-error').count(), 0)
    assert.equal(backendCalls.filter(c => c.method === 'POST').length, 0)
  })

  for (const gesture of ['click', 'tap'] as const) {
    it('validates on the first ' + gesture + ' near the Pay edge when a field blurs without a focus target', async () => {
      await openInvoice()
      if (gesture === 'click') await page.setViewportSize({ width: 1200, height: 850 })
      const pay = page.getByTestId('invoice-pay-button')
      await pay.waitFor()
      const phone = page.locator('#invoice-shipping-phone')
      await phone.fill('123')
      // A new inline error moves the button down further than this offset.
      await pay.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await page.evaluate(() => {
        document.addEventListener('mouseup', () => {
          document.body.dataset.shifted = String(!!document.querySelector('#invoice-shipping-phone-error'))
        }, { once: true, capture: true })
      })
      await pay[gesture]({ position: { x: 18, y: 4 } })
      assert.equal(await page.locator('body').getAttribute('data-shifted'), 'false')
      await page.getByTestId('invoice-validation-summary').waitFor()
      assert.equal(backendCalls.filter(c => c.method === 'POST').length, 0)
    })
  }

  it('verifies /payit/[number]/[key] partial prefill invoice validation on desktop & mobile with zero login barrier', async () => {
    const pay = await openInvoice()
    const input = page.frameLocator('#oceanpayment-iframe-card').getByLabel('Test card')
    await input.fill('mock digits')
    // Pristine load despite missing prefilled State & invalid Phone -> 0 red borders, Pay clickable, 0 sticky bar!
    assert.equal(await page.locator('[aria-invalid="true"]').count(), 0)
    assert.equal(await pay.isDisabled(), false)
    assert.equal(await page.getByTestId('invoice-mobile-sticky-bar').count(), 0)
    assert.equal(await pay.isVisible(), true)

    // Clicking in-flow Pay button triggers full validation -> flags State & Phone, focuses State, fires 0 POSTs
    await pay.click()
    await page.waitForFunction(() => document.activeElement?.id === 'invoice-shipping-province')
    assert.ok(await page.getByTestId('invoice-validation-summary').isVisible())
    assert.ok(await page.getByTestId('invoice-validation-summary-bottom').isVisible())
    assert.ok(await page.locator('#invoice-shipping-province-error').isVisible())
    assert.ok(await page.locator('#invoice-shipping-phone-error').isVisible())
    assert.equal(backendCalls.filter((c) => c.method === 'POST').length, 0)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))

    if (process.env.ITEM430_CAPTURE_SCREENSHOTS === '1') {
      mkdirSync('/tmp/item-430-live-verify', { recursive: true })
      await page.waitForTimeout(450)
      await page.screenshot({ path: '/tmp/item-430-live-verify/04-payit-mobile-live.png' })
    }

    assert.equal(await input.inputValue(), 'mock digits')
    // Fixing both clears errors & summary completely
    await page.selectOption('#invoice-shipping-province', 'NY')
    await page.fill('#invoice-shipping-phone', '+1 (310) 555-2345')
    assert.equal(await page.locator('[aria-invalid="true"]').count(), 0)
    assert.equal(await page.getByTestId('invoice-validation-summary').count(), 0)
    assert.equal(await page.getByTestId('invoice-validation-summary-bottom').count(), 0)
    await changeAccount()
    await page.waitForFunction(() => (document.getElementById('invoice-email') as HTMLInputElement).value === '')
    assert.equal(await input.inputValue(), '')
  })

  it('Item 894: shows optional default-checked order notification consent directly below Delivery Phone on all 3 pages and never disables Pay CTA on opt-out', async () => {
    // 1. /checkout
    await openCheckout()
    const checkoutConsent = page.locator('#checkout-order-notification-consent')
    await checkoutConsent.waitFor({ state: 'visible' })
    assert.equal(await checkoutConsent.isChecked(), true)
    assert.equal(await page.getByTestId('checkout-pay-button').isDisabled(), false)
    const checkoutPhoneBox = await page.locator('#shipping-phone').boundingBox()
    const checkoutConsentBox = await checkoutConsent.boundingBox()
    assert.ok(checkoutPhoneBox && checkoutConsentBox && checkoutConsentBox.y > checkoutPhoneBox.y)
    assert.ok(await page.locator('#checkout-order-notification-consent-disclosure').isVisible())
    await checkoutConsent.uncheck()
    assert.equal(await checkoutConsent.isChecked(), false)
    assert.equal(await page.getByTestId('checkout-pay-button').isDisabled(), false)

    // 2. /pay/[token]
    const cardPay = await openCard()
    const cardConsent = page.locator('#card-order-notification-consent')
    await cardConsent.waitFor({ state: 'visible' })
    assert.equal(await cardConsent.isChecked(), true)
    assert.equal(await cardPay.isDisabled(), false)
    const cardPhoneBox = await page.locator('#card-shipping-phone').boundingBox()
    const cardConsentBox = await cardConsent.boundingBox()
    assert.ok(cardPhoneBox && cardConsentBox && cardConsentBox.y > cardPhoneBox.y)
    assert.ok(await page.locator('#card-order-notification-consent-disclosure').isVisible())
    await cardConsent.uncheck()
    assert.equal(await cardConsent.isChecked(), false)
    assert.equal(await cardPay.isDisabled(), false)

    // 3. /payit/[number]/[key]
    const invoicePay = await openInvoice()
    const invoiceConsent = page.locator('#invoice-order-notification-consent')
    await invoiceConsent.waitFor({ state: 'visible' })
    assert.equal(await invoiceConsent.isChecked(), true)
    assert.equal(await invoicePay.isDisabled(), false)
    const invoicePhoneBox = await page.locator('#invoice-shipping-phone').boundingBox()
    const invoiceConsentBox = await invoiceConsent.boundingBox()
    assert.ok(invoicePhoneBox && invoiceConsentBox && invoiceConsentBox.y > invoicePhoneBox.y)
    assert.ok(await page.locator('#invoice-order-notification-consent-disclosure').isVisible())
    await invoiceConsent.uncheck()
    assert.equal(await invoiceConsent.isChecked(), false)
    assert.equal(await invoicePay.isDisabled(), false)
  })

  it('PhoneNumberInput links dial code to address country, supports manual override and international paste, and blocks invalid phones without disabling Pay CTA', async () => {
    await openCheckout()
    const countrySelect = page.locator('#shipping-country')
    const dialSelect = page.locator('#shipping-phone-country')
    const phoneInput = page.locator('#shipping-phone')
    const payBtn = page.getByTestId('checkout-pay-button')

    // Defaults to US (+1)
    assert.equal(await dialSelect.inputValue(), 'US')

    // Changing shipping country to CA updates dial code to CA automatically
    await countrySelect.selectOption('CA')
    assert.equal(await dialSelect.inputValue(), 'CA')

    // Pasting full UK international phone auto-detects GB (+44) and strips duplicate +44 from text box
    await phoneInput.fill('+44 7911 123456')
    assert.equal(await dialSelect.inputValue(), 'GB')
    assert.equal(await phoneInput.inputValue(), '7911 123456')

    // Switching country back to US does NOT clobber the explicit international UK phone
    await countrySelect.selectOption('US')
    assert.equal(await dialSelect.inputValue(), 'GB')

    // Manual dial switch to US + invalid 7-digit number shows field error on blur without disabling Pay CTA
    await phoneInput.fill('')
    await dialSelect.selectOption('US')
    await phoneInput.fill('5552345')
    await phoneInput.blur()
    await page.locator('#shipping-phone-error').waitFor({ state: 'visible' })
    assert.equal(await payBtn.isDisabled(), false)

    // Typing valid US number clears error immediately
    await phoneInput.fill('(310) 555-2345')
    assert.equal(await page.locator('#shipping-phone-error').count(), 0)
  })
})
