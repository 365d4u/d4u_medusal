import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import nextConfig from '../next.config.ts'
import {
  loginWithGoogleIdToken,
  logoutAccount,
  verifyAccountOtp,
} from '../src/lib/account-api.ts'
import {
  GOOGLE_AUTH_ALLOWED_FIELDS,
  handleBffGoogleLogin,
  handlePublicAuthIssue,
} from '../src/lib/bff-auth.ts'
import {
  ANALYTICS_CSP_ALLOWLIST,
  CLARITY_CSP_ALLOWLIST,
  GA4_CSP_ALLOWLIST,
  GA4_REDACTED_PAY_PATH,
  captureAttribution,
  centsToGa4Amount,
  createClarityAdapter,
  createGa4Adapter,
  getBindableAnonymousIdForAuth,
  getRegisteredTrackingAdapters,
  isSensitivePrivacyRoute,
  mapWebEventToGa4,
  readPublicTrackingEnv,
  resetAttributionSyncCacheForTests,
  resetClarityRuntimeForTests,
  resetDocumentNavigationStateForTests,
  resetGa4RuntimeForTests,
  resetPendingSearchNavigationForTests,
  resetTrackingDispatcherForTests,
  sanitizeGa4PageLocation,
  setTrackingAdaptersForTests,
  track,
  trackAddToCart,
  trackAddToWishlist,
  trackBeginCheckout,
  trackLead,
  trackPageView,
  trackPaymentCardViewed,
  trackSearch,
  trackViewItem,
  type ClarityFunction,
  type CookieStoreAdapter,
  type DispatchedWebEvent,
} from '../src/lib/tracking/index.ts'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const WEB_ROOT = resolve(__dirname, '..')

interface FakeScriptElement {
  tagName: 'SCRIPT'
  async: boolean
  src: string
  attrs: Record<string, string>
  setAttribute(name: string, value: string): void
  getAttribute(name: string): string | null
}

function createFakeBrowserEnv(initialUrl = 'https://www.365d4u.com/', title = '365D4U Store') {
  const scripts: FakeScriptElement[] = []
  let currentUrl = new URL(initialUrl)

  const doc = {
    title,
    head: {
      appendChild(node: FakeScriptElement) {
        scripts.push(node)
        return node
      },
    },
    documentElement: {
      appendChild(node: FakeScriptElement) {
        scripts.push(node)
        return node
      },
    },
    createElement(tag: string): FakeScriptElement {
      assert.equal(tag.toLowerCase(), 'script')
      const attrs: Record<string, string> = {}
      return {
        tagName: 'SCRIPT',
        async: false,
        src: '',
        attrs,
        setAttribute(name: string, value: string) {
          attrs[name] = value
        },
        getAttribute(name: string) {
          return attrs[name] ?? null
        },
      }
    },
    querySelector(selector: string): FakeScriptElement | null {
      const match = /^script\[([a-z0-9_-]+)="([^"]+)"\]$/i.exec(selector)
      if (!match) return null
      const [, attr, val] = match
      return scripts.find((s) => s.attrs[attr] === val) ?? null
    },
  }

  const win: {
    dataLayer?: unknown[]
    gtag?: (...args: unknown[]) => void
    clarity?: ClarityFunction
    location: {
      href: string
      origin: string
      pathname: string
      search: string
    }
    setUrl(nextUrl: string): void
  } = {
    location: {
      get href() {
        return currentUrl.href
      },
      get origin() {
        return currentUrl.origin
      },
      get pathname() {
        return currentUrl.pathname
      },
      get search() {
        return currentUrl.search
      },
    },
    setUrl(nextUrl: string) {
      currentUrl = new URL(nextUrl, currentUrl.origin)
    },
  }

  return {
    win,
    doc: doc as unknown as Document,
    scripts,
    readDataLayerCalls(): unknown[][] {
      return (win.dataLayer ?? []).map((entry) =>
        Array.from(entry as ArrayLike<unknown>)
      )
    },
    readClarityCalls(): unknown[][] {
      return (win.clarity?.q ?? []).map((entry) =>
        Array.from(entry as ArrayLike<unknown>)
      )
    },
  }
}

function createMemoryCookieStore(
  initial: Record<string, string> = {}
): CookieStoreAdapter & { jar: Map<string, string> } {
  const jar = new Map<string, string>(Object.entries(initial))
  return {
    jar,
    readCookieHeader() {
      return [...jar.entries()]
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join('; ')
    },
    writeCookie(cookieString: string) {
      const firstPart = cookieString.split(';', 1)[0] ?? ''
      const eqIdx = firstPart.indexOf('=')
      if (eqIdx <= 0) return
      const name = firstPart.slice(0, eqIdx).trim()
      const rawVal = firstPart.slice(eqIdx + 1).trim()
      if (/Max-Age=0\b/i.test(cookieString)) {
        jar.delete(name)
        return
      }
      jar.set(name, decodeURIComponent(rawVal))
    },
    isSecureContext() {
      return true
    },
  }
}

describe('Direct GA4 + Microsoft Clarity Analytics (Zero Zernio Lock-In)', () => {
  beforeEach(() => {
    resetAttributionSyncCacheForTests()
    resetDocumentNavigationStateForTests()
    resetTrackingDispatcherForTests()
    resetPendingSearchNavigationForTests()
  })

  it('keeps Ga4Adapter and ClarityAdapter strictly disabled by default with 0 scripts, 0 global calls, and 0 external requests', () => {
    const browser = createFakeBrowserEnv('https://www.365d4u.com/shop')
    const emptyEnv = {
      NODE_ENV: 'test',
      NEXT_PUBLIC_GA4_MEASUREMENT_ID: '',
      NEXT_PUBLIC_CLARITY_PROJECT_ID: '',
    }

    const ga4Off = createGa4Adapter(
      { env: emptyEnv },
      { getWindow: () => browser.win, getDocument: () => browser.doc }
    )
    const clarityOff = createClarityAdapter(
      { env: emptyEnv },
      { getWindow: () => browser.win, getDocument: () => browser.doc }
    )

    assert.equal(ga4Off.isEnabled(), false)
    assert.equal(clarityOff.isEnabled(), false)

    // Invalid / injection-like IDs also stay strictly disabled.
    assert.equal(
      createGa4Adapter({ measurementId: 'javascript:alert(1)' }).isEnabled(),
      false
    )
    assert.equal(
      createClarityAdapter({ projectId: 'bad/id?x=1' }).isEnabled(),
      false
    )

    // Default dispatcher registers both adapters in dormant state when env vars are unset.
    const defaultAdapters = getRegisteredTrackingAdapters()
    const defaultGa4 = defaultAdapters.find((a) => a.name === 'ga4')
    const defaultClarity = defaultAdapters.find((a) => a.name === 'clarity')
    assert.ok(defaultGa4)
    assert.ok(defaultClarity)
    if (!process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID) {
      assert.equal(defaultGa4.isEnabled(), false)
    }
    if (!process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID) {
      assert.equal(defaultClarity.isEnabled(), false)
    }

    setTrackingAdaptersForTests([ga4Off, clarityOff])
    const now = Date.now()
    const opts = { nowMs: () => now, attributionSnapshot: {} }

    trackPageView({ pathname: '/shop' }, opts)
    trackViewItem(
      {
        productId: 'prod_1',
        handle: 'cuban-chain',
        title: '14K Cuban Chain',
        isCustomQuote: false,
        variantId: 'var_1',
        priceCents: 45_000,
      },
      opts
    )
    trackSearch({ query: 'moissanite' }, opts)
    trackAddToWishlist({ productId: 'prod_1', priceCents: 45_000 }, opts)
    trackLead({ leadType: 'custom_inquiry', channel: 'whatsapp' }, opts)
    trackAddToCart({ variantId: 'var_1', quantity: 1, unitPriceCents: 45_000 }, opts)
    trackBeginCheckout(
      { cartId: 'cart_1', items: [{ item_id: 'var_1', quantity: 1, price_cents: 45_000 }], totalCents: 45_000 },
      opts
    )
    trackPaymentCardViewed({ kind: 'custom', cardRef: 'card_1', amountCents: 20_000 }, opts)

    assert.equal(browser.scripts.length, 0)
    assert.equal(browser.win.gtag, undefined)
    assert.equal(browser.win.dataLayer, undefined)
    assert.equal(browser.win.clarity, undefined)
  })

  it('uses static process.env.NEXT_PUBLIC_* reads in tracking env modules without dynamic env indexing', () => {
    const snap = readPublicTrackingEnv({
      NODE_ENV: 'production',
      NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-ABCD1234',
      NEXT_PUBLIC_GA4_DEBUG_MODE: 'true',
      NEXT_PUBLIC_CLARITY_PROJECT_ID: 'clarity_proj_99',
    })
    assert.equal(snap.ga4MeasurementId, 'G-ABCD1234')
    assert.equal(snap.ga4DebugMode, 'true')
    assert.equal(snap.clarityProjectId, 'clarity_proj_99')

    for (const rel of [
      'src/lib/tracking/adapters.ts',
      'src/lib/tracking/ga4.ts',
      'src/lib/tracking/clarity.ts',
    ]) {
      const src = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.doesNotMatch(
        src,
        /process\.env\[/,
        `Dynamic process.env[...] access forbidden in ${rel}`
      )
    }
  })

  it('GA4 adapter injects gtag.js once, disables auto page_view, maps all 8 ecommerce events, converts cents cleanly, and redacts /pay/* & PII', () => {
    const browser = createFakeBrowserEnv(
      'https://www.365d4u.com/shop?utm_source=ig&gclid=gcl_9988&email=leak@example.com&token=secret_q&phone=202-555-0142',
      'Shop Fine Jewelry | 365D4U'
    )
    resetGa4RuntimeForTests(browser.win)

    const ga4 = createGa4Adapter(
      {
        env: {
          NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-TEST9988',
          NEXT_PUBLIC_GA4_DEBUG_MODE: 'true',
        },
      },
      { getWindow: () => browser.win, getDocument: () => browser.doc }
    )
    assert.equal(ga4.isEnabled(), true)

    setTrackingAdaptersForTests([ga4])
    const t0 = Date.now()

    // 1. page_view on public route with sensitive query params stripped
    trackPageView({ pathname: '/shop' }, { nowMs: () => t0, attributionSnapshot: {} })

    // 2a. view_item (standard priced product)
    browser.win.setUrl('https://www.365d4u.com/product/cuban-chain')
    trackViewItem(
      {
        productId: 'prod_std',
        handle: 'cuban-chain',
        title: '14K Gold Cuban Chain',
        isCustomQuote: false,
        variantId: 'var_std_1',
        sku: 'SKU-CUBAN-14K',
        priceCents: 129_950,
        currency: 'usd',
      },
      { nowMs: () => t0 + 100, attributionSnapshot: {} }
    )

    // 2b. view_item (valid $0.00 standard product retains price: 0 & value: 0)
    trackViewItem(
      {
        productId: 'prod_free',
        handle: 'ring-sizer-kit',
        title: 'Complimentary Ring Sizer',
        isCustomQuote: false,
        variantId: 'var_free_0',
        priceCents: 0,
      },
      { nowMs: () => t0 + 200, attributionSnapshot: {} }
    )

    // 2c. view_item (deposit-only custom quote WITHOUT estimate omits price & value)
    trackViewItem(
      {
        productId: 'prod_custom_dep',
        handle: 'custom-pendant',
        title: 'Bespoke Diamond Pendant',
        isCustomQuote: true,
        variantId: 'var_custom_1',
        depositCents: 15_000,
      },
      { nowMs: () => t0 + 300, attributionSnapshot: {} }
    )

    // 3. search
    browser.win.setUrl('https://www.365d4u.com/search?q=tennis+bracelet')
    trackSearch({ query: 'tennis bracelet' }, { nowMs: () => t0 + 400, attributionSnapshot: {} })

    // 4. add_to_wishlist
    trackAddToWishlist(
      {
        productId: 'prod_custom_dep',
        title: 'Bespoke Diamond Pendant',
        variantId: 'var_custom_1',
        isCustomQuote: true,
        depositCents: 15_000,
      },
      { nowMs: () => t0 + 500, attributionSnapshot: {} }
    )

    // 5. lead -> mapped to GA4 `generate_lead`
    trackLead(
      {
        leadType: 'custom_inquiry',
        channel: 'whatsapp',
        productId: 'prod_custom_dep',
        pageType: 'pdp_custom',
      },
      { nowMs: () => t0 + 600, attributionSnapshot: {} }
    )

    // 6. add_to_cart
    trackAddToCart(
      {
        variantId: 'var_std_1',
        productId: 'prod_std',
        sku: 'SKU-CUBAN-14K',
        quantity: 2,
        unitPriceCents: 45_025,
        cartId: 'cart_123',
      },
      { nowMs: () => t0 + 700, attributionSnapshot: {} }
    )

    // 7. begin_checkout
    browser.win.setUrl('https://www.365d4u.com/checkout?email=buyer@example.com')
    trackBeginCheckout(
      {
        cartId: 'cart_123',
        items: [{ item_id: 'var_std_1', sku: 'SKU-CUBAN-14K', quantity: 2, price_cents: 45_025 }],
        totalCents: 90_050,
      },
      { nowMs: () => t0 + 800, attributionSnapshot: {} }
    )

    // 8. /pay/<secret-token> page_view + payment_card_viewed -> 100% redacted to /pay/[redacted]
    browser.win.setUrl(
      'https://www.365d4u.com/pay/tok_ultra_secret_987654?token=raw_tok&key=k_priv&email=vip@example.com'
    )
    trackPageView(
      { pathname: '/pay/tok_ultra_secret_987654', navigationId: 'nav_pay_1' },
      { nowMs: () => t0 + 900, attributionSnapshot: {} }
    )
    trackPaymentCardViewed(
      {
        kind: 'custom',
        cardRef: 'card_public_ref_01',
        cardNo: 'PC-2026-001',
        amountCents: 50_000,
        currency: 'USD',
      },
      { nowMs: () => t0 + 1000, attributionSnapshot: {} }
    )

    // Single script injection only
    assert.equal(browser.scripts.length, 1)
    assert.equal(browser.scripts[0].async, true)
    assert.equal(
      browser.scripts[0].src,
      'https://www.googletagmanager.com/gtag/js?id=G-TEST9988'
    )

    const calls = browser.readDataLayerCalls()
    const jsCalls = calls.filter((c) => c[0] === 'js')
    const configCalls = calls.filter((c) => c[0] === 'config')
    const eventCalls = calls.filter((c) => c[0] === 'event')

    assert.equal(jsCalls.length, 1)
    assert.equal(configCalls.length, 1)
    assert.equal(configCalls[0][1], 'G-TEST9988')
    const cfgObj = configCalls[0][2] as Record<string, unknown>
    assert.equal(cfgObj.send_page_view, false)
    assert.equal(cfgObj.debug_mode, true)
    assert.equal(cfgObj.anonymize_ip, true)

    // Verify all 11 dispatched events produced GA4 events
    assert.equal(eventCalls.length, 11)

    // 1. page_view on /shop stripped email/token/phone while preserving utm_source + gclid
    assert.equal(eventCalls[0][1], 'page_view')
    const shopPv = eventCalls[0][2] as Record<string, unknown>
    assert.equal(shopPv.page_path, '/shop')
    assert.equal(
      shopPv.page_location,
      'https://www.365d4u.com/shop?utm_source=ig&gclid=gcl_9988'
    )

    // 2a. view_item standard
    assert.equal(eventCalls[1][1], 'view_item')
    const stdView = eventCalls[1][2] as Record<string, unknown>
    assert.equal(stdView.currency, 'USD')
    assert.equal(stdView.value, 1299.5)
    assert.equal(stdView.pricing_mode, 'standard')
    const stdItems = stdView.items as Array<Record<string, unknown>>
    assert.equal(stdItems[0].item_id, 'var_std_1')
    assert.equal(stdItems[0].item_name, '14K Gold Cuban Chain')
    assert.equal(stdItems[0].item_variant, 'SKU-CUBAN-14K')
    assert.equal(stdItems[0].price, 1299.5)

    // 2b. view_item valid $0.00 standard retains price: 0 and value: 0
    assert.equal(eventCalls[2][1], 'view_item')
    const zeroView = eventCalls[2][2] as Record<string, unknown>
    assert.equal(zeroView.value, 0)
    assert.equal((zeroView.items as Array<Record<string, unknown>>)[0].price, 0)

    // 2c. view_item deposit-only custom quote omits price and value completely
    assert.equal(eventCalls[3][1], 'view_item')
    const customView = eventCalls[3][2] as Record<string, unknown>
    assert.equal('value' in customView, false)
    assert.equal(customView.pricing_mode, 'custom_quote')
    assert.equal('price' in (customView.items as Array<Record<string, unknown>>)[0], false)

    // 3. search
    assert.equal(eventCalls[4][1], 'search')
    assert.equal((eventCalls[4][2] as Record<string, unknown>).search_term, 'tennis bracelet')

    // 4. add_to_wishlist (deposit-only custom quote omits price/value)
    assert.equal(eventCalls[5][1], 'add_to_wishlist')
    const wlParams = eventCalls[5][2] as Record<string, unknown>
    assert.equal('value' in wlParams, false)
    assert.equal('price' in (wlParams.items as Array<Record<string, unknown>>)[0], false)

    // 5. lead -> generate_lead
    assert.equal(eventCalls[6][1], 'generate_lead')
    const leadParams = eventCalls[6][2] as Record<string, unknown>
    assert.equal(leadParams.lead_type, 'custom_inquiry')
    assert.equal(leadParams.method, 'whatsapp')
    assert.equal(leadParams.item_id, 'prod_custom_dep')

    // 6. add_to_cart
    assert.equal(eventCalls[7][1], 'add_to_cart')
    const atcParams = eventCalls[7][2] as Record<string, unknown>
    assert.equal(atcParams.value, 900.5)
    assert.equal((atcParams.items as Array<Record<string, unknown>>)[0].price, 450.25)
    assert.equal((atcParams.items as Array<Record<string, unknown>>)[0].quantity, 2)

    // 7. begin_checkout
    assert.equal(eventCalls[8][1], 'begin_checkout')
    const chkParams = eventCalls[8][2] as Record<string, unknown>
    assert.equal(chkParams.value, 900.5)
    assert.equal(chkParams.page_location, 'https://www.365d4u.com/checkout')

    // 8a. /pay/<secret-token> page_view
    assert.equal(eventCalls[9][1], 'page_view')
    const payPv = eventCalls[9][2] as Record<string, unknown>
    assert.equal(payPv.page_path, GA4_REDACTED_PAY_PATH)
    assert.equal(payPv.page_location, 'https://www.365d4u.com/pay/[redacted]')

    // 8b. payment_card_viewed
    assert.equal(eventCalls[10][1], 'payment_card_viewed')
    const payCard = eventCalls[10][2] as Record<string, unknown>
    assert.equal(payCard.page_path, GA4_REDACTED_PAY_PATH)
    assert.equal(payCard.page_location, 'https://www.365d4u.com/pay/[redacted]')
    assert.equal(payCard.card_kind, 'custom')
    assert.equal(payCard.payment_card_id, 'card_public_ref_01')
    assert.equal(payCard.value, 500)

    // Zero PII or secret tokens anywhere in all GA4 calls!
    const serialized = JSON.stringify(calls)
    for (const forbidden of [
      'tok_ultra_secret_987654',
      'raw_tok',
      'k_priv',
      'vip@example.com',
      'leak@example.com',
      'buyer@example.com',
      'secret_q',
      '202-555-0142',
    ]) {
      assert.equal(
        serialized.includes(forbidden),
        false,
        `Forbidden secret/PII leaked into GA4 calls: ${forbidden}`
      )
    }

    // Direct landing on /pay/<secret-token> also redacts initial gtag('config', ...) location!
    const payBrowser = createFakeBrowserEnv(
      'https://www.365d4u.com/pay/direct_secret_token_555?token=abc&email=user@test.com'
    )
    const ga4Pay = createGa4Adapter(
      { measurementId: 'G-PAYTEST1' },
      { getWindow: () => payBrowser.win, getDocument: () => payBrowser.doc }
    )
    setTrackingAdaptersForTests([ga4Pay])
    trackPageView({ pathname: '/pay/direct_secret_token_555', navigationId: 'nav_direct_pay' })
    const payCallsJson = JSON.stringify(payBrowser.readDataLayerCalls())
    assert.equal(payCallsJson.includes('direct_secret_token_555'), false)
    assert.equal(payCallsJson.includes('user@test.com'), false)
    assert.match(payCallsJson, /\/pay\/\[redacted\]/)

    // Helper sanity checks
    assert.equal(centsToGa4Amount(0), 0)
    assert.equal(centsToGa4Amount(undefined), undefined)
    assert.equal(centsToGa4Amount(-100), undefined)
    assert.equal(
      sanitizeGa4PageLocation('https://www.365d4u.com/payit/legacy_tok_77?email=a@b.com').page_location,
      'https://www.365d4u.com/pay/[redacted]'
    )
    assert.equal(
      mapWebEventToGa4({
        event_id: 'web_server_blocked',
        event_name: 'purchase' as unknown as DispatchedWebEvent['event_name'],
        event_time: new Date().toISOString(),
        source: 'web',
        items: [],
        attribution: {},
        metadata: {},
        properties: {},
      }),
      null
    )
  })

  it('Clarity adapter blocks script injection on direct /pay/*, /payit/*, /account/*, and /checkout* landings, while loading once on public routes and silencing sensitive SPA transitions', () => {
    // 1. Direct landing on every sensitive route -> strictly 0 script injection & 0 clarity calls
    const sensitiveUrls = [
      'https://www.365d4u.com/pay',
      'https://www.365d4u.com/pay/secret_token_abc',
      'https://www.365d4u.com/payit/legacy_token_xyz',
      'https://www.365d4u.com/account',
      'https://www.365d4u.com/account/login',
      'https://www.365d4u.com/account/profile',
      'https://www.365d4u.com/checkout',
      'https://www.365d4u.com/checkout/order-pay/inv_123',
    ]

    for (const url of sensitiveUrls) {
      const parsed = new URL(url)
      assert.equal(isSensitivePrivacyRoute(parsed.pathname), true, `Expected sensitive: ${url}`)
      const b = createFakeBrowserEnv(url)
      resetClarityRuntimeForTests(b.win)
      const clarity = createClarityAdapter(
        { env: { NEXT_PUBLIC_CLARITY_PROJECT_ID: 'cl_proj_secure' } },
        { getWindow: () => b.win, getDocument: () => b.doc }
      )
      assert.equal(clarity.isEnabled(), true)
      setTrackingAdaptersForTests([clarity])
      trackPageView(
        { pathname: parsed.pathname, navigationId: `nav_${parsed.pathname}` },
        { attributionSnapshot: {} }
      )
      trackPaymentCardViewed(
        { kind: 'custom', cardRef: 'card_1', amountCents: 10_000 },
        { attributionSnapshot: {} }
      )
      trackBeginCheckout(
        { cartId: 'cart_1', items: [{ item_id: 'v1', quantity: 1, price_cents: 1000 }] },
        { attributionSnapshot: {} }
      )
      assert.equal(b.scripts.length, 0, `Clarity script must NOT inject on ${url}`)
      assert.equal(b.win.clarity, undefined, `window.clarity must NOT initialize on ${url}`)
    }

    // 2. Public route browsing loads Clarity script ONCE and emits non-sensitive tags & events
    const publicBrowser = createFakeBrowserEnv('https://www.365d4u.com/')
    resetClarityRuntimeForTests(publicBrowser.win)
    const clarityPublic = createClarityAdapter(
      { env: { NEXT_PUBLIC_CLARITY_PROJECT_ID: 'cl_proj_live' } },
      { getWindow: () => publicBrowser.win, getDocument: () => publicBrowser.doc }
    )
    setTrackingAdaptersForTests([clarityPublic])

    const t0 = Date.now()
    trackPageView({ pathname: '/', navigationId: 'n1' }, { nowMs: () => t0, attributionSnapshot: {} })

    publicBrowser.win.setUrl('https://www.365d4u.com/timeline')
    trackPageView({ pathname: '/timeline', navigationId: 'n2' }, { nowMs: () => t0 + 10, attributionSnapshot: {} })

    publicBrowser.win.setUrl('https://www.365d4u.com/product/bespoke-pendant')
    trackViewItem(
      {
        productId: 'prod_custom_1',
        handle: 'bespoke-pendant',
        title: 'Bespoke Pendant',
        isCustomQuote: true,
        depositCents: 15_000,
      },
      { nowMs: () => t0 + 20, attributionSnapshot: {} }
    )
    trackAddToCart(
      {
        variantId: 'var_1',
        productId: 'prod_std_1',
        quantity: 1,
        unitPriceCents: 29_900,
        cartId: 'cart_secret_id_99',
      },
      { nowMs: () => t0 + 30, attributionSnapshot: {} }
    )
    trackSearch(
      { query: 'John Doe custom ring' },
      { nowMs: () => t0 + 40, attributionSnapshot: {} }
    )
    trackLead(
      { leadType: 'custom_inquiry', channel: 'whatsapp' },
      { nowMs: () => t0 + 50, attributionSnapshot: {} }
    )

    assert.equal(publicBrowser.scripts.length, 1)
    assert.equal(
      publicBrowser.scripts[0].src,
      'https://www.clarity.ms/tag/cl_proj_live'
    )

    const callsBeforeSensitiveNav = publicBrowser.readClarityCalls()
    assert.ok(
      callsBeforeSensitiveNav.some(
        (c) => c[0] === 'set' && c[1] === 'page_type' && c[2] === 'home'
      )
    )
    assert.ok(
      callsBeforeSensitiveNav.some(
        (c) => c[0] === 'set' && c[1] === 'page_type' && c[2] === 'timeline'
      )
    )
    assert.ok(
      callsBeforeSensitiveNav.some(
        (c) => c[0] === 'set' && c[1] === 'pricing_mode' && c[2] === 'custom_quote'
      )
    )
    assert.ok(
      callsBeforeSensitiveNav.some(
        (c) => c[0] === 'set' && c[1] === 'cart_activity' && c[2] === 'added_to_cart'
      )
    )
    assert.ok(callsBeforeSensitiveNav.some((c) => c[0] === 'event' && c[1] === 'view_item'))
    assert.ok(callsBeforeSensitiveNav.some((c) => c[0] === 'event' && c[1] === 'add_to_cart'))
    assert.ok(callsBeforeSensitiveNav.some((c) => c[0] === 'event' && c[1] === 'search'))
    assert.ok(callsBeforeSensitiveNav.some((c) => c[0] === 'event' && c[1] === 'lead'))

    // Never calls `identify` and never leaks cart_id or raw search text to Clarity
    assert.equal(
      callsBeforeSensitiveNav.some((c) => c[0] === 'identify'),
      false
    )
    const publicJson = JSON.stringify(callsBeforeSensitiveNav)
    assert.equal(publicJson.includes('cart_secret_id_99'), false)
    assert.equal(publicJson.includes('John Doe'), false)

    // 3. SPA navigation from public PDP into /checkout, /account/profile, /pay/secret -> ZERO new Clarity calls!
    const countBefore = callsBeforeSensitiveNav.length
    publicBrowser.win.setUrl('https://www.365d4u.com/checkout')
    trackPageView({ pathname: '/checkout', navigationId: 'n3' }, { nowMs: () => t0 + 100, attributionSnapshot: {} })
    trackBeginCheckout(
      { cartId: 'cart_secret_id_99', items: [{ item_id: 'var_1', quantity: 1, price_cents: 29_900 }], totalCents: 29_900 },
      { nowMs: () => t0 + 110, attributionSnapshot: {} }
    )

    publicBrowser.win.setUrl('https://www.365d4u.com/account/profile')
    trackPageView({ pathname: '/account/profile', navigationId: 'n4' }, { nowMs: () => t0 + 120, attributionSnapshot: {} })

    publicBrowser.win.setUrl('https://www.365d4u.com/pay/secret_token_999')
    trackPageView({ pathname: '/pay/secret_token_999', navigationId: 'n5' }, { nowMs: () => t0 + 130, attributionSnapshot: {} })
    trackPaymentCardViewed(
      { kind: 'invoice', cardRef: 'ord_inv_999', amountCents: 29_900 },
      { nowMs: () => t0 + 140, attributionSnapshot: {} }
    )

    assert.equal(publicBrowser.readClarityCalls().length, countBefore)
    assert.equal(publicBrowser.scripts.length, 1)
  })

  it('applies data-clarity-mask="true" on sensitive layout/form components and keeps zero gtag/clarity SDK hardcoding in app & components', () => {
    const maskedFiles = [
      'src/components/layout/StorefrontChrome.tsx',
      'src/components/layout/PageContainer.tsx',
      'src/components/account/LoginAtelierShell.tsx',
      'src/components/account/AccountShell.tsx',
      'src/components/checkout/CheckoutPageClient.tsx',
      'src/components/CardCheckoutClient.tsx',
      'src/components/InvoiceCheckoutClient.tsx',
    ]
    for (const rel of maskedFiles) {
      const src = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.match(
        src,
        /data-clarity-mask|maskSensitiveContent/,
        `Expected Clarity privacy masking in ${rel}`
      )
    }

    const collectSourceFiles = (dir: string): string[] => {
      const out: string[] = []
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry)
        const st = statSync(full)
        if (st.isDirectory()) out.push(...collectSourceFiles(full))
        else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry)) out.push(full)
      }
      return out
    }
    for (const file of [
      ...collectSourceFiles(join(WEB_ROOT, 'src/app')),
      ...collectSourceFiles(join(WEB_ROOT, 'src/components')),
    ]) {
      const src = readFileSync(file, 'utf8')
      assert.doesNotMatch(src, /\bgtag\s*\(/i, `Hardcoded gtag() call forbidden in ${file}`)
      assert.doesNotMatch(src, /\bclarity\s*\(/i, `Hardcoded clarity() call forbidden in ${file}`)
      assert.doesNotMatch(src, /googletagmanager\.com/i, `Hardcoded GA4 URL forbidden in ${file}`)
      assert.doesNotMatch(src, /clarity\.ms/i, `Hardcoded Clarity URL forbidden in ${file}`)
    }
  })

  it('account-api.ts and BFF auth routes optionally pass bindable anonymous_id on OTP verify & Google login while respecting post-logout isolation', async () => {
    const memCookies = createMemoryCookieStore()
    const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
    const sessionStore = new Map<string, string>()

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        get cookie() {
          return memCookies.readCookieHeader()
        },
        set cookie(val: string) {
          memCookies.writeCookie(val)
        },
      },
    })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { protocol: 'https:', origin: 'https://www.365d4u.com', pathname: '/shop', search: '' },
        sessionStorage: {
          getItem: (k: string) => sessionStore.get(k) ?? null,
          setItem: (k: string, v: string) => { sessionStore.set(k, v) },
          removeItem: (k: string) => { sessionStore.delete(k) },
        },
        localStorage: {
          getItem: () => null,
          setItem: () => {},
          removeItem: () => {},
        },
        dispatchEvent: () => true,
      },
    })

    try {
      // 1. Before any tracking cookie exists -> anonymous_id omitted cleanly, auth succeeds
      assert.equal(getBindableAnonymousIdForAuth(), undefined)
      const calls: Array<{ url: string; body: Record<string, unknown> }> = []
      const makeAuthFetch = (customerId: string): typeof fetch =>
        async (input, init) => {
          const url = String(input)
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          calls.push({ url, body })
          if (url === '/account/api/tracking/attribution') {
            return Response.json({
              entity_type: 'customer',
              entity_id: body.customer_id,
              source_locked: false,
            })
          }
          if (url === '/account/api/auth/logout') {
            return Response.json({ ok: true, local_cleared: true, remote_revoked: true })
          }
          return Response.json({ authenticated: true, customer: { id: customerId } })
        }

      await verifyAccountOtp(
        { email: 'fresh@example.com', code: '123456', device_label: 'Chrome (Desktop)' },
        makeAuthFetch('cus_fresh')
      )
      const firstOtpCall = calls.find((c) => c.url === '/account/api/auth/otp/verify')
      assert.ok(firstOtpCall)
      assert.equal('anonymous_id' in firstOtpCall.body, false)

      // 2. Capture first-party ad attribution -> valid anonymous_id is passed on OTP & Google login
      resetAttributionSyncCacheForTests()
      const capA = captureAttribution({
        pathname: '/shop',
        search: '?utm_source=ig&ad_id=ad_reg_A',
        origin: 'https://www.365d4u.com',
      })
      const aidA = capA.snapshot.anonymous_id
      assert.ok(aidA)

      calls.length = 0
      await verifyAccountOtp(
        { email: 'alice@example.com', code: '654321' },
        makeAuthFetch('cus_alice')
      )
      const otpWithAid = calls.find((c) => c.url === '/account/api/auth/otp/verify')
      assert.ok(otpWithAid)
      assert.equal(otpWithAid.body.anonymous_id, aidA)

      calls.length = 0
      await loginWithGoogleIdToken(
        { id_token: 'google_tok_alice', challenge_token: 'c'.repeat(43) },
        makeAuthFetch('cus_alice')
      )
      const googleWithAid = calls.find((c) => c.url === '/account/api/auth/google')
      assert.ok(googleWithAid)
      assert.equal(googleWithAid.body.anonymous_id, aidA)

      // 3. Logout -> post-logout isolation: next user B MUST NOT receive Alice's old anonymous_id
      await logoutAccount({}, makeAuthFetch('cus_alice'))
      assert.equal(getBindableAnonymousIdForAuth(), undefined)

      calls.length = 0
      await verifyAccountOtp(
        { email: 'bob@example.com', code: '111222' },
        makeAuthFetch('cus_bob')
      )
      const bobOtp = calls.find((c) => c.url === '/account/api/auth/otp/verify')
      assert.ok(bobOtp)
      assert.equal('anonymous_id' in bobOtp.body, false)

      calls.length = 0
      await loginWithGoogleIdToken(
        { id_token: 'google_tok_bob' },
        makeAuthFetch('cus_bob')
      )
      const bobGoogle = calls.find((c) => c.url === '/account/api/auth/google')
      assert.ok(bobGoogle)
      assert.equal('anonymous_id' in bobGoogle.body, false)

      // 4. Logout + fresh post-logout campaign C -> sends fresh rotated anonymous_id (not Alice's!)
      await logoutAccount({}, makeAuthFetch('cus_bob'))
      const capC = captureAttribution({
        pathname: '/shop',
        search: '?utm_source=tiktok&ad_id=ad_reg_C',
        origin: 'https://www.365d4u.com',
      })
      const aidC = capC.snapshot.anonymous_id
      assert.ok(aidC)
      assert.notEqual(aidC, aidA)

      calls.length = 0
      await loginWithGoogleIdToken(
        { id_token: 'google_tok_carol' },
        makeAuthFetch('cus_carol')
      )
      const carolGoogle = calls.find((c) => c.url === '/account/api/auth/google')
      assert.ok(carolGoogle)
      assert.equal(carolGoogle.body.anonymous_id, aidC)
    } finally {
      if (origWindow) Object.defineProperty(globalThis, 'window', origWindow)
      else delete (globalThis as Record<string, unknown>).window
      if (origDocument) Object.defineProperty(globalThis, 'document', origDocument)
      else delete (globalThis as Record<string, unknown>).document
    }

    // 5. BFF route allowlist & non-blocking forwarding checks
    assert.ok(GOOGLE_AUTH_ALLOWED_FIELDS.includes('anonymous_id'))
    const otpRouteSrc = readFileSync(
      join(WEB_ROOT, 'src/app/account/api/auth/otp/verify/route.ts'),
      'utf8'
    )
    assert.match(otpRouteSrc, /['"]anonymous_id['"]/)
    assert.match(otpRouteSrc, /handlePublicAuthIssue/)

    const bffEnv = {
      NODE_ENV: 'test',
      MEDUSA_BACKEND_URL: 'http://medusa.local:9000',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_auth',
      APP_ORIGIN: 'https://www.365d4u.com',
    }
    const upstreamBodies: Record<string, unknown>[] = []
    const mockUpstreamFetch: typeof fetch = async (_url, init) => {
      upstreamBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      return Response.json({
        access_token: 'at_123',
        refresh_token: 'rt_123',
        expires_in: 900,
        refresh_expires_at: new Date(Date.now() + 3600_000).toISOString(),
        customer: { id: 'cus_1', email: 'test@example.com' },
      })
    }

    // Valid anonymous_id forwarded upstream by handleBffGoogleLogin
    const validGoogleReq = new Request('https://www.365d4u.com/account/api/auth/google', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id_token: 'google_tok_1',
        anonymous_id: 'aid_valid_12345678',
      }),
    })
    const validRes = await handleBffGoogleLogin(validGoogleReq, {
      env: bffEnv,
      fetchImpl: mockUpstreamFetch,
    })
    assert.equal(validRes.status, 200)
    assert.equal(upstreamBodies[0].anonymous_id, 'aid_valid_12345678')

    // Invalid anonymous_id silently stripped by handlePublicAuthIssue without blocking auth
    const invalidAnonOtpReq = new Request('https://www.365d4u.com/account/api/auth/otp/verify', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: 'test@example.com',
        code: '123456',
        anonymous_id: 'bad@email.com',
      }),
    })
    const strippedRes = await handlePublicAuthIssue(
      invalidAnonOtpReq,
      '/store/account/auth/otp/verify',
      ['email', 'code', 'anonymous_id'],
      { env: bffEnv, fetchImpl: mockUpstreamFetch }
    )
    assert.equal(strippedRes.status, 200)
    assert.equal('anonymous_id' in upstreamBodies[1], false)
  })

  it('validates minimal CSP allowlist (no wildcard *), next.config.ts /pay/* no-referrer preservation, and .env.example defaults', async () => {
    // 1. Minimal CSP allowlist contains exact GA4 + Clarity origins and zero bare wildcards
    const allCspEntries = [
      ...GA4_CSP_ALLOWLIST.scriptSrc,
      ...GA4_CSP_ALLOWLIST.connectSrc,
      ...GA4_CSP_ALLOWLIST.imgSrc,
      ...CLARITY_CSP_ALLOWLIST.scriptSrc,
      ...CLARITY_CSP_ALLOWLIST.connectSrc,
      ...CLARITY_CSP_ALLOWLIST.imgSrc,
      ...ANALYTICS_CSP_ALLOWLIST.scriptSrc,
      ...ANALYTICS_CSP_ALLOWLIST.connectSrc,
      ...ANALYTICS_CSP_ALLOWLIST.imgSrc,
    ]
    for (const entry of allCspEntries) {
      assert.notEqual(entry.trim(), '*', 'CSP allowlist must never contain bare wildcard *')
      assert.match(entry, /^https:\/\//, `CSP entry must use HTTPS: ${entry}`)
    }
    assert.ok(ANALYTICS_CSP_ALLOWLIST.scriptSrc.includes('https://www.googletagmanager.com'))
    assert.ok(ANALYTICS_CSP_ALLOWLIST.scriptSrc.includes('https://www.clarity.ms'))
    assert.ok(ANALYTICS_CSP_ALLOWLIST.connectSrc.includes('https://www.google-analytics.com'))
    assert.ok(ANALYTICS_CSP_ALLOWLIST.connectSrc.includes('https://*.google-analytics.com'))
    assert.ok(ANALYTICS_CSP_ALLOWLIST.connectSrc.includes('https://*.analytics.google.com'))
    assert.ok(ANALYTICS_CSP_ALLOWLIST.connectSrc.includes('https://*.clarity.ms'))

    // 2. next.config.ts preserves strict /pay/* Referrer-Policy: no-referrer and never introduces CSP '*'
    const rules = await nextConfig.headers!()
    const bySource = new Map(
      rules.map((r) => [r.source, new Map(r.headers.map((h) => [h.key, h.value]))])
    )
    for (const paySource of ['/pay', '/pay/:path*', '/payit/:path*', '/checkout/order-pay/:path*']) {
      const hdrs = bySource.get(paySource)
      assert.ok(hdrs, `Missing header rule for ${paySource}`)
      assert.equal(hdrs.get('Referrer-Policy'), 'no-referrer')
      assert.equal(hdrs.get('Cache-Control'), 'private, no-store')
      assert.equal(hdrs.get('X-Content-Type-Options'), 'nosniff')
      assert.equal(hdrs.get('X-Robots-Tag'), 'noindex, nofollow')
    }
    for (const rule of rules) {
      const csp = rule.headers.find(
        (h) => h.key.toLowerCase() === 'content-security-policy'
      )?.value
      if (csp) {
        assert.equal(
          /(?:^|\s)\*(?:\s|;|$)/.test(csp),
          false,
          `Wildcard * forbidden in CSP for ${rule.source}`
        )
      }
    }

    // 3. .env.example documents GA4 & Clarity env vars disabled by default
    const envExample = readFileSync(join(WEB_ROOT, '.env.example'), 'utf8')
    assert.match(envExample, /^NEXT_PUBLIC_GA4_MEASUREMENT_ID=\s*$/m)
    assert.match(envExample, /^NEXT_PUBLIC_GA4_DEBUG_MODE=false\s*$/m)
    assert.match(envExample, /^NEXT_PUBLIC_CLARITY_PROJECT_ID=\s*$/m)
  })
})
