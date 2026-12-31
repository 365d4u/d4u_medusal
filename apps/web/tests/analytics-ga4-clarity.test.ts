import { describe, it, beforeEach, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import * as contactConfig from '../src/content/pages/contact-config.ts'
import * as contactChannelsLib from '../src/lib/contact-channels.ts'
import * as mobileTabbar from '../src/lib/mobile-tabbar.ts'

import nextConfig from '../next.config.ts'
import {
  buildLandingPreviewCsp,
  buildStorefrontPreviewCsp,
  resolveAllowedPreviewParentOrigins,
} from '../src/lib/preview-orders-path.ts'
import * as siteAssets from '../src/lib/site-assets.ts'
import * as siteHeaderLayout from '../src/lib/site-header-layout.ts'
import * as paymentMethodsRegistry from '../src/lib/payment-methods-registry.ts'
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
  AID_COOKIE_NAME,
  ANALYTICS_CSP_DIRECTIVES,
  ATTR_COOKIE_NAME,
  ATTR_ISO_COOKIE_NAME,
  BIND_COOKIE_NAME,
  CLARITY_CSP_ALLOWLIST,
  GA4_CSP_ALLOWLIST,
  GA4_REDACTED_ACCOUNT_ORDER_PATH,
  GA4_REDACTED_CUSTOM_ORDER_PATH,
  GA4_REDACTED_PAYIT_PATH,
  GA4_REDACTED_PAY_PATH,
  GA4_REDACTED_SHARE_COLLECTION_PATH,
  buildAnalyticsCspDirectives,
  buildStoreTrackingEventPayload,
  captureAttribution,
  centsToGa4Amount,
  consumePendingSearchNavigation,
  createClarityAdapter,
  createFirstPartyStoreAdapter,
  createGtmRestrictedAdapter,
  createMetaPixelAdapter,
  createZernioWebAdapter,
  createDocumentNavigationState,
  createGa4Adapter,
  enforcePrivacyNavigationBoundary,
  getBindableAnonymousIdForAuth,
  getRegisteredTrackingAdapters,
  hasSensitiveQueryParams,
  hasSensitiveReferrer,
  installPrivacyNavigationBoundaryGuard,
  registerGuardedLinkClick,
  isClarityActiveInDocument,
  isSensitiveNavigationTarget,
  isSensitivePrivacyRoute,
  isSensitiveQueryValue,
  isSensitiveTrackingValue,
  isValidAnonymousId,
  isValidClarityProjectId,
  isValidGa4MeasurementId,
  mapWebEventToGa4,
  navigateRespectingPrivacyBoundary,
  parseAnonymousId,
  processDocumentNavigation,
  readPublicTrackingEnv,
  resetAttributionSyncCacheForTests,
  resetClarityRuntimeForTests,
  resetDocumentNavigationStateForTests,
  resetGa4RuntimeForTests,
  resetPendingSearchNavigationForTests,
  resetTrackingDispatcherForTests,
  resolveSafeGa4PageTitle,
  sanitizeGa4PageLocation,
  sanitizeGa4Referrer,
  sanitizeSafePaymentCardRef,
  setTrackingAdaptersForTests,
  stopClaritySession,
  track,
  trackAddToCart,
  trackAddToWishlist,
  trackBeginCheckout,
  trackLead,
  trackContact,
  CHAT_HISTORY_AUTH, registerProductContext, trackChatHistoryAuthClick, trackOpenContactWidget,
  trackNewsletterSignup,
  trackPageView,
  trackPaymentCardViewed,
  trackSearch,
  trackViewItem,
  willTriggerHardPrivacyNavigation,
  type ClarityFunction,
  type CookieStoreAdapter,
  type DispatchedWebEvent,
} from '../src/lib/tracking/index.ts'
import { trackTempGuestSignInMetaContact } from '../src/lib/tracking/temp-guest-signin-meta.ts'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const WEB_ROOT = resolve(__dirname, '..')

interface FakeScriptElement {
  tagName: 'SCRIPT'
  async: boolean
  src: string
  referrerPolicy: string
  attrs: Record<string, string>
  setAttribute(name: string, value: string): void
  getAttribute(name: string): string | null
  remove(): void
}

function createFakeBrowserEnv(
  initialUrl = 'https://www.365d4u.com/',
  title = '365D4U Store',
  initialReferrer = ''
) {
  const scripts: FakeScriptElement[] = []
  const clickListeners: Array<(ev: Event) => void> = []
  const assignedUrls: string[] = []
  const replacedUrls: string[] = []
  let currentUrl = new URL(initialUrl)
  let currentTitle = title
  let currentReferrer = initialReferrer

  const removeScript = (node: FakeScriptElement) => {
    const idx = scripts.indexOf(node)
    if (idx >= 0) scripts.splice(idx, 1)
  }

  const doc = {
    get title() {
      return currentTitle
    },
    set title(val: string) {
      currentTitle = val
    },
    get referrer() {
      return currentReferrer
    },
    set referrer(val: string) {
      currentReferrer = val
    },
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
      const el: FakeScriptElement = {
        tagName: 'SCRIPT',
        async: false,
        src: '',
        referrerPolicy: '',
        attrs,
        setAttribute(name: string, value: string) {
          attrs[name] = value
        },
        getAttribute(name: string) {
          return attrs[name] ?? null
        },
        remove() {
          removeScript(el)
        },
      }
      return el
    },
    querySelector(selector: string): FakeScriptElement | null {
      const exactMatch = /^script\[([a-z0-9_-]+)="([^"]+)"\]$/i.exec(selector)
      if (exactMatch) {
        const [, attr, val] = exactMatch
        return scripts.find((s) => s.attrs[attr] === val) ?? null
      }
      const attrOnlyMatch = /^script\[([a-z0-9_-]+)\]$/i.exec(selector)
      if (attrOnlyMatch) {
        const [, attr] = attrOnlyMatch
        return scripts.find((s) => attr in s.attrs) ?? null
      }
      return null
    },
    querySelectorAll(selector: string): FakeScriptElement[] {
      const attrOnlyMatch = /^script\[([a-z0-9_-]+)\]$/i.exec(selector)
      if (attrOnlyMatch) {
        const [, attr] = attrOnlyMatch
        return scripts.filter((s) => attr in s.attrs)
      }
      return []
    },
    addEventListener(type: string, listener: (ev: Event) => void) {
      if (type === 'click') clickListeners.push(listener)
    },
    removeEventListener(type: string, listener: (ev: Event) => void) {
      if (type === 'click') {
        const idx = clickListeners.indexOf(listener)
        if (idx >= 0) clickListeners.splice(idx, 1)
      }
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
      assign(url: string): void
      replace(url: string): void
    }
    setUrl(nextUrl: string): void
    setTitle(nextTitle: string): void
    setReferrer(nextReferrer: string): void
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
      assign(url: string) {
        assignedUrls.push(url)
      },
      replace(url: string) {
        replacedUrls.push(url)
      },
    },
    setUrl(nextUrl: string) {
      currentUrl = new URL(nextUrl, currentUrl.origin)
    },
    setTitle(nextTitle: string) {
      currentTitle = nextTitle
    },
    setReferrer(nextReferrer: string) {
      currentReferrer = nextReferrer
    },
  }

  return {
    win,
    doc: doc as unknown as Document,
    scripts,
    clickListeners,
    assignedUrls,
    replacedUrls,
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

  it('keeps Ga4Adapter and ClarityAdapter strictly disabled by default and enforces strict ID regexes & trim policy (P2-A12)', () => {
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

    // P2-A12: Reject placeholder/malformed GA4 & Clarity IDs with 0 script loading
    for (const badGa4 of [
      '',
      '   ',
      'G---',
      'G-123',
      'G-TEST_1234',
      'G-TEST-1234',
      'G-XXXXXXXXXX_EXTRA_LONG_INVALID_ID',
      'UA-123456-1',
      'javascript:alert(1)',
    ]) {
      assert.equal(isValidGa4MeasurementId(badGa4), false, `Expected invalid GA4 ID: ${badGa4}`)
      const adapter = createGa4Adapter(
        { measurementId: badGa4 },
        { getWindow: () => browser.win, getDocument: () => browser.doc }
      )
      assert.equal(adapter.isEnabled(), false)
    }

    for (const badClarity of [
      '',
      '   ',
      '----',
      '------',
      'abc12',
      'cl_proj_123',
      'your-clarity-id',
      'bad/id?x=1',
      'a'.repeat(21),
    ]) {
      assert.equal(
        isValidClarityProjectId(badClarity),
        false,
        `Expected invalid Clarity ID: ${badClarity}`
      )
      const adapter = createClarityAdapter(
        { projectId: badClarity },
        { getWindow: () => browser.win, getDocument: () => browser.doc }
      )
      assert.equal(adapter.isEnabled(), false)
    }

    // Valid alphanumeric IDs with leading/trailing whitespace trim cleanly
    assert.equal(isValidGa4MeasurementId('  G-TEST9988  '), true)
    assert.equal(isValidClarityProjectId('  m9k8p7q6r5  '), true)

    // Default dispatcher registers both adapters in dormant state when env vars are unset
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
    for (const event_name of ['view_cart', 'remove_from_cart', 'add_shipping_info'] as const) {
      track({ event_name, items: [{ item_id: 'var_1', quantity: 1 }] }, opts)
    }
    trackPaymentCardViewed({ kind: 'custom', cardRef: 'PC-2026-001', amountCents: 20_000 }, opts)

    assert.equal(browser.scripts.length, 0)
    assert.equal(browser.win.gtag, undefined)
    assert.equal(browser.win.dataLayer, undefined)
    assert.equal(browser.win.clarity, undefined)
  })

  it('Item 455 sends each widget action through gtag with sanitized page context', () => {
    const browser = createFakeBrowserEnv('https://www.365d4u.com/shop?email=buyer@example.test',
      'Shop', 'https://www.365d4u.com/pay/secret-token')
    setTrackingAdaptersForTests([createGa4Adapter({measurementId:'G-WIDGET455'}, {
      getWindow: () => browser.win, getDocument: () => browser.doc,
    })])
    trackOpenContactWidget('widget_open')
    trackOpenContactWidget('more_options')
    const calls = browser.readDataLayerCalls().filter(c => c[0] === 'event')
    assert.deepEqual(calls.map(([,name,raw]) => {
      const params = raw as Record<string, unknown>
      return [name, params.placement, params.action, params.page_path]
    }), ['widget_open','more_options'].map(action => ['open_contact_widget','floating_contact_widget',action,'/shop']))
    assert.doesNotMatch(JSON.stringify(calls), /@|secret-token/)
  })

  const chatPlacements = [
    'mobile_chat_drawer', 'floating_contact_widget', 'pdp_custom_cta', 'high_custom_story_player',
  ] as const
  const chatClicks = [
    { placement: 'mobile_chat_drawer', action: 'send_code', method: 'email_otp' },
    { placement: 'mobile_chat_drawer', action: 'google', method: 'google' },
    { placement: 'mobile_chat_drawer', action: 'password', method: 'password' },
    ...chatPlacements.flatMap(placement => [
      { placement, action: 'order_support_sign_in', method: 'login_page' },
      { placement, action: 'open_order_support_chat', method: 'in_app_drawer' },
    ] as const),
    { placement: 'order_help_modal', action: 'chat_history_link', method: 'chat_history_page' },
  ] as const

  function installGuestPixel(t: TestContext, browser: ReturnType<typeof createFakeBrowserEnv>) {
    const pixelId = '123456789012345'
    const original = process.env.NEXT_PUBLIC_META_PIXEL_ID
    process.env.NEXT_PUBLIC_META_PIXEL_ID = pixelId
    t.after(() => {
      if (original === undefined) delete process.env.NEXT_PUBLIC_META_PIXEL_ID
      else process.env.NEXT_PUBLIC_META_PIXEL_ID = original
    })
    const fbq = t.mock.fn((..._args: unknown[]) => {})
    Object.assign(browser.win, { fbq, d4uPixel: pixelId })
    for (const [key, value] of Object.entries({ window: browser.win, document: browser.doc })) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, { configurable: true, value })
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, key, previous)
        else Reflect.deleteProperty(globalThis, key)
      })
    }
    return fbq
  }

  for (const [href, click] of [
    ['/account/chat-history', { placement: 'order_help_modal', action: 'chat_history_link', method: 'chat_history_page' }],
    ['/account/login?next=%2Faccount%2Fmessages', {
      placement: 'floating_contact_widget', action: 'order_support_sign_in', method: 'login_page',
    }],
    ['/account/login?next=%2Faccount%2Fmessages', {
      placement: 'pdp_custom_cta', action: 'order_support_sign_in', method: 'login_page',
    }],
    ['/account/login?next=%2Faccount%2Fchat-history', CHAT_HISTORY_AUTH.google],
  ] as const) {
    it(`queues ${click.placement} ${click.action} synchronously before the privacy guard assigns ${href}`, t => {
      const browser = createFakeBrowserEnv()
      const { win, doc } = browser
      const capture = new EventTarget()
      Object.assign(win, {
        addEventListener: capture.addEventListener.bind(capture),
        removeEventListener: capture.removeEventListener.bind(capture),
      })
      const fbq = installGuestPixel(t, browser)
      if (click.placement === 'pdp_custom_cta') {
        fbq.mock.mockImplementation(() => { throw new Error('Pixel blocked during navigation') })
      }
      setTrackingAdaptersForTests([createGa4Adapter({ measurementId: 'G-TESTAUTH01' }, {
        getWindow: () => win, getDocument: () => doc,
      })])
      trackOpenContactWidget('widget_open')
      assert.equal(typeof win.gtag, 'function')
      win.dataLayer!.length = 0
      t.after(installPrivacyNavigationBoundaryGuard({ win, doc }))
      const anchor = { getAttribute: (key: string) => key === 'href' ? href : null } as HTMLAnchorElement
      const cleanup = registerGuardedLinkClick(anchor, () => {
        const emitted = trackChatHistoryAuthClick(click)
        if (emitted && click.action === 'order_support_sign_in') {
          trackTempGuestSignInMetaContact({ eventId: emitted.event_id, placement: click.placement })
        }
      })
      assert.ok(cleanup)
      const atAssign: unknown[] = []
      win.location.assign = url => {
        const expected = win.location.pathname === '/' && click.action === 'order_support_sign_in' ? 1 : 0
        assert.equal(fbq.mock.callCount(), expected, 'synchronous before location.assign')
        win.setUrl(url)
        atAssign.push(browser.readDataLayerCalls())
      }
      const stopped = t.mock.fn()
      for (const source of ['/sms-consent', '/account/messages', '/']) {
        win.setUrl(source)
        const event = Object.assign(new Event('click'), {
          button: 0, composedPath: () => [anchor], stopPropagation: stopped,
        })
        capture.dispatchEvent(event)
        Object.defineProperty(event, 'target', { value: { closest: () => anchor } })
        browser.clickListeners[0](event)
        assert.equal(win.location.pathname, href.split('?')[0])
      }
      cleanup()
      assert.equal(stopped.mock.callCount(), 3)
      assert.deepEqual(atAssign, [[], [], [['event', 'chat_history_auth_click', {
        ...click, page_path: '/', page_location: 'https://www.365d4u.com/',
        page_title: '365D4U Store', page_referrer: '',
      }]]])
    })
  }

  it('sends only the guest Contact and GA4 auth event across repeated capture and click callbacks', t => {
    const browser = createFakeBrowserEnv()
    const fbq = installGuestPixel(t, browser)
    const http = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 202 }))
    const excluded = [createFirstPartyStoreAdapter(), createGtmRestrictedAdapter(), createClarityAdapter(), createMetaPixelAdapter()]
    const spies = excluded.map(adapter => t.mock.method(adapter, 'track'))
    setTrackingAdaptersForTests([
      createGa4Adapter({ measurementId: 'G-TESTAUTH01' }, {
        getWindow: () => browser.win, getDocument: () => browser.doc,
      }), ...excluded,
    ])
    const capture = new EventTarget()
    Object.assign(browser.win, {
      addEventListener: capture.addEventListener.bind(capture),
      removeEventListener: capture.removeEventListener.bind(capture),
    })
    for (const placement of chatPlacements) {
      const anchor = {} as HTMLAnchorElement
      const emittedIds: string[] = []
      const onClick = () => {
        const emitted = trackChatHistoryAuthClick({ placement, action: 'order_support_sign_in', method: 'login_page' })
        if (!emitted) return
        emittedIds.push(emitted.event_id)
        trackTempGuestSignInMetaContact({ eventId: emitted.event_id, placement })
      }
      const cleanup = registerGuardedLinkClick(anchor, onClick)
      for (let i = 0; i < 2; i++) {
        capture.dispatchEvent(Object.assign(new Event('click'), { button: 0, composedPath: () => [anchor] }))
        assert.equal(emittedIds.length, 1)
        onClick()
      }
      cleanup?.()
      assert.equal(emittedIds.length, 1)
      assert.deepEqual(fbq.mock.calls.at(-1)?.arguments, ['track', 'Contact', {
        channel: 'copy_contact', placement, content_name: `${placement}:guest_live_chat_signin`,
        content_category: 'guest_live_chat_signin',
      }, { eventID: emittedIds[0] }])
    }
    assert.equal(fbq.mock.callCount(), chatPlacements.length)
    const events = browser.readDataLayerCalls().filter(c => c[0] === 'event')
    assert.deepEqual(events.map(c => c[1]), chatPlacements.map(() => 'chat_history_auth_click'))
    for (const spy of spies) assert.equal(spy.mock.callCount(), 0)
    assert.equal(http.mock.callCount(), 0, 'no /api/tracking/events, /api/tracking/behavior or /tracking/meta-payment')
  })

  it('keeps GA4 independent of the TEMP switch and rejects invalid or unavailable Pixel calls', t => {
    const browser = createFakeBrowserEnv()
    const fbq = installGuestPixel(t, browser)
    setTrackingAdaptersForTests([createGa4Adapter({ measurementId: 'G-TESTAUTH01' }, {
      getWindow: () => browser.win, getDocument: () => browser.doc,
    })])
    const placement = 'floating_contact_widget'
    const emitted = trackChatHistoryAuthClick({ placement, action: 'order_support_sign_in', method: 'login_page' })
    assert.ok(emitted)
    const input = { placement, eventId: emitted.event_id } as const
    assert.equal(trackTempGuestSignInMetaContact({ ...input, enabled: false }), false)
    assert.equal(trackTempGuestSignInMetaContact({ ...input, eventId: ' ' }), false)
    assert.equal(trackTempGuestSignInMetaContact({ ...input, placement: 'order_help_modal' as never }), false)
    assert.equal(fbq.mock.callCount(), 0)
    fbq.mock.mockImplementation(() => { throw new Error('blocked') })
    assert.equal(trackTempGuestSignInMetaContact(input), false)
    assert.equal(fbq.mock.callCount(), 1)
    assert.deepEqual(browser.readDataLayerCalls().filter(c => c[0] === 'event').map(c => c[1]), ['chat_history_auth_click'])
  })

  it('sends only exact chat click triples to GA4 and skips all other adapters before enablement', t => {
    const browser = createFakeBrowserEnv('https://www.365d4u.com/product/ring?email=buyer@example.test&token=private-key',
      'Ring', 'https://www.365d4u.com/pay/private-key')
    const fbq = t.mock.fn()
    Object.assign(browser.win, { fbq })
    for (const [key, value] of Object.entries({ window: browser.win, document: browser.doc })) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, { configurable: true, value })
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, key, previous)
        else Reflect.deleteProperty(globalThis, key)
      })
    }
    const http = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 202 }))
    const excluded = [
      createMetaPixelAdapter(), createFirstPartyStoreAdapter(), createGtmRestrictedAdapter(),
      createClarityAdapter(), createZernioWebAdapter(),
    ]
    const spies = excluded.map(adapter => ({
      name: adapter.name,
      enabled: t.mock.method(adapter, 'isEnabled'),
      send: t.mock.method(adapter, 'track'),
    }))
    setTrackingAdaptersForTests([
      createGa4Adapter({ measurementId: 'G-TESTAUTH01' }, {
        getWindow: () => browser.win, getDocument: () => browser.doc,
      }),
      ...excluded,
    ])
    const product = { item_id: 'prod_ring', item_name: 'Ring', pricing_mode: 'standard', page_type: 'product' } as const
    t.after(registerProductContext(product))
    const secrets = { email: 'buyer@example.test', password: 'Secret123!', otp: '645321', token: 'private-key' }
    for (const click of chatClicks) {
      const event = trackChatHistoryAuthClick(Object.assign({}, click, secrets))
      assert.ok(event)
      assert.deepEqual(event.attribution, {})
      assert.equal(buildStoreTrackingEventPayload(event), null)
      assert.doesNotMatch(JSON.stringify(event), /@|private-key|Secret123|645321/)
    }
    const calls = browser.readDataLayerCalls()
    assert.doesNotMatch(JSON.stringify(calls), /@|private-key|Secret123|645321/)
    assert.deepEqual(calls.filter(c => c[0] === 'event').map(c => c.slice(1)), chatClicks.map(click =>
      ['chat_history_auth_click', {
        ...product, ...click, page_path: '/product/ring',
        page_location: 'https://www.365d4u.com/product/ring', page_title: 'Ring', page_referrer: '',
      }]
    ))
    for (const { name, enabled, send } of spies) {
      assert.equal(enabled.mock.callCount(), 0, name)
      assert.equal(send.mock.callCount(), 0, name)
    }
    assert.equal(fbq.mock.callCount(), 0)
    assert.equal(http.mock.callCount(), 0, 'no /tracking/meta-payment or first-party Outbox HTTP')
  })

  it('rejects cross-placement, mismatched and unknown values at both tracking boundaries', () => {
    setTrackingAdaptersForTests([])
    const event = trackChatHistoryAuthClick('send_code')
    assert.ok(event)
    for (const placement of [...chatPlacements, 'order_help_modal', 'unknown']) {
      for (const action of new Set([...chatClicks.map(c => c.action), 'unknown'])) {
        for (const method of new Set([...chatClicks.map(c => c.method), 'unknown'])) {
          if (chatClicks.some(c => c.placement === placement && c.action === action && c.method === method)) continue
          const properties = { placement, action, method }
          assert.equal(trackChatHistoryAuthClick(properties as never), null)
          assert.equal(mapWebEventToGa4({ ...event, properties }), null)
        }
      }
    }
  })

  it('deduplicates chat clicks by placement and action for exactly two seconds', () => {
    const sent: unknown[] = []
    setTrackingAdaptersForTests([{ name: 'ga4', isEnabled: () => true, track(event) { sent.push(event.properties) } }])
    const click = (index: number, ms: number) => track({
      event_name: 'chat_history_auth_click', properties: chatClicks[index],
      dedup_key: String(ms), dedup_window_ms: 1,
    } as never, { nowMs: () => ms })
    assert.ok(click(3, 0))
    assert.equal(click(3, 1999), null)
    assert.ok(click(4, 1999))
    assert.ok(click(5, 1999))
    assert.ok(click(3, 2000))
    assert.deepEqual(sent, [chatClicks[3], chatClicks[4], chatClicks[5], chatClicks[3]])
    assert.ok(trackChatHistoryAuthClick('google'))
    assert.ok(trackChatHistoryAuthClick('password'))
  })

  it('blocks chat clicks on sensitive and preview paths before dispatch and in direct GA4 mapping', t => {
    const browser = createFakeBrowserEnv()
    const adapter = createGa4Adapter({ measurementId: 'G-TESTAUTH01' }, {
      getWindow: () => browser.win, getDocument: () => browser.doc,
    })
    setTrackingAdaptersForTests([])
    const event = trackChatHistoryAuthClick('google')
    assert.ok(event)
    setTrackingAdaptersForTests([adapter])
    const fbq = installGuestPixel(t, browser)
    for (const path of [
      '/sms-consent', '/sms-consent/opt-in', '/preview/landing/x', '/preview/orders/1',
      '/account/preview-orders/1', '/preview/category/rings', '/account/messages', '/track/CD123',
      '/pay/tok', '/payit/1/tok', '/checkout', '/auth/callback',
    ]) {
      browser.win.setUrl(path)
      const placement = 'floating_contact_widget'
      assert.equal(trackChatHistoryAuthClick({ placement, action: 'order_support_sign_in', method: 'login_page' }), null, path)
      assert.equal(trackTempGuestSignInMetaContact({ placement, eventId: event.event_id }), false, path)
      assert.equal(fbq.mock.callCount(), 0, path)
      assert.equal(trackChatHistoryAuthClick('google'), null, path)
      assert.equal(mapWebEventToGa4(event, { href: browser.win.location.href }), null, path)
      adapter.track(event)
    }
    assert.deepEqual(browser.readDataLayerCalls().filter(c => c[0] === 'event'), [])
    browser.win.setUrl('/shop')
    assert.ok(trackChatHistoryAuthClick('google'))
    assert.equal(browser.readDataLayerCalls().filter(c => c[0] === 'event').length, 1)
  })

  it('routes cart funnel events exclusively to GA4 with isolated attribution and sanitized page context', () => {
    const browser = createFakeBrowserEnv('https://www.365d4u.com/cart?email=buyer@example.test&utm_source=shop',
      'Shopping bag', 'https://www.365d4u.com/pay/secret-token')
    const unexpected: string[] = []
    setTrackingAdaptersForTests([
      createGa4Adapter({ measurementId: 'G-FUNNEL433' }, {
        getWindow: () => browser.win, getDocument: () => browser.doc,
      }),
      ...['meta_pixel', 'first_party_store', 'clarity', 'zernio_web', 'debug_console', 'posthog'].map(name => ({
        name, isEnabled: () => true, track() { unexpected.push(name) },
      })),
    ])
    const names = ['view_cart', 'remove_from_cart', 'add_shipping_info'] as const
    for (const event_name of names) {
      if (event_name === 'add_shipping_info') {
        browser.win.setUrl('/checkout?code=private&utm_source=private')
        browser.win.setTitle('Checkout for buyer@example.test')
      }
      const event = track({
        event_name, currency: 'usd', value_cents: 999_999,
        items: [{ item_id: 'v1', item_name: 'Ring', quantity: 2, price_cents: 1234 }],
        properties: { shipping_tier: '123 Private Road', email: 'buyer@example.test' },
      }, { attributionSnapshot: { anonymous_id: 'private-id' } })
      assert.ok(event)
      assert.deepEqual(event.attribution, {})
      assert.equal(buildStoreTrackingEventPayload(event), null)
    }
    assert.deepEqual(unexpected, [])
    const calls = browser.readDataLayerCalls().filter(c => c[0] === 'event')
    assert.deepEqual(calls.map(c => c[1]), names)
    for (const [, name, raw] of calls) {
      const params = raw as Record<string, unknown>
      assert.equal(params.currency, 'USD')
      assert.equal(params.value, 24.68)
      assert.equal(params.page_referrer, '')
      if (name === 'add_shipping_info') {
        assert.equal(params.page_location, 'https://www.365d4u.com/checkout')
        assert.equal(params.page_title, 'Checkout')
        assert.equal(params.shipping_tier, 'Free shipping')
      } else {
        assert.equal(params.page_location, 'https://www.365d4u.com/cart?utm_source=shop')
        assert.ok(!('shipping_tier' in params))
      }
    }
    assert.doesNotMatch(JSON.stringify(browser.readDataLayerCalls()), /@|private|secret-token/i)
  })

  it('uses static process.env.NEXT_PUBLIC_* reads in tracking env modules without dynamic env indexing', () => {
    const snap = readPublicTrackingEnv({
      NODE_ENV: 'production',
      NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-ABCD1234',
      NEXT_PUBLIC_GA4_DEBUG_MODE: 'true',
      NEXT_PUBLIC_CLARITY_PROJECT_ID: 'm9k8p7q6r5',
    })
    assert.equal(snap.ga4MeasurementId, 'G-ABCD1234')
    assert.equal(snap.ga4DebugMode, 'true')
    assert.equal(snap.clarityProjectId, 'm9k8p7q6r5')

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

  it('P0-A1 + P1-A3: GA4 explicitly passes safe page_referrer & page_title on config + every event, sets script referrerPolicy=no-referrer, enforces strict query allowlist, and redacts private dynamic segments', () => {
    // Case 1: Full-page arrival from `/about?code=synthetic` -> `/pay/review-placeholder`
    const payBrowser = createFakeBrowserEnv(
      'https://www.365d4u.com/pay/review-placeholder?token=raw_tok&email=sample@example.invalid',
      'Payment for sample@example.invalid',
      'https://www.365d4u.com/about?code=synthetic'
    )
    resetGa4RuntimeForTests(payBrowser.win)

    const ga4Pay = createGa4Adapter(
      { env: { NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-PAYTEST1' } },
      { getWindow: () => payBrowser.win, getDocument: () => payBrowser.doc }
    )
    setTrackingAdaptersForTests([ga4Pay])
    trackPageView({ pathname: '/pay/review-placeholder', navigationId: 'p0_a1_pay' })
    trackPaymentCardViewed({
      kind: 'custom',
      cardRef: 'PC-2026-009',
      amountCents: 25_000,
    })

    assert.equal(payBrowser.scripts.length, 1)
    assert.equal(payBrowser.scripts[0].referrerPolicy, 'no-referrer')
    assert.equal(payBrowser.scripts[0].getAttribute('referrerpolicy'), 'no-referrer')

    const payCalls = payBrowser.readDataLayerCalls()
    const payConfig = payCalls.find((c) => c[0] === 'config')![2] as Record<string, unknown>
    const payEvents = payCalls.filter((c) => c[0] === 'event')
    assert.equal(payConfig.send_page_view, false)
    assert.equal(payConfig.page_path, GA4_REDACTED_PAY_PATH)
    assert.equal(payConfig.page_location, 'https://www.365d4u.com/pay/[redacted]')
    assert.equal(payConfig.page_referrer, '')
    assert.equal(payConfig.page_title, 'Payment')

    for (const ev of payEvents) {
      const params = ev[2] as Record<string, unknown>
      assert.equal(params.page_referrer, '')
      assert.equal(params.page_title, 'Payment')
      assert.equal(params.page_path, GA4_REDACTED_PAY_PATH)
    }

    const serializedPay = JSON.stringify(payCalls)
    assert.equal(serializedPay.includes('synthetic'), false)
    assert.equal(serializedPay.includes('review-placeholder'), false)
    assert.equal(serializedPay.includes('sample@example.invalid'), false)
    assert.equal(serializedPay.includes('raw_tok'), false)

    // Case 2: `/search?q=sample%40example.invalid` with email in document.title
    const searchBrowser = createFakeBrowserEnv(
      'https://www.365d4u.com/search?q=sample%40example.invalid&utm_source=ig',
      'Search: sample@example.invalid | 365D4U',
      'https://www.365d4u.com/about?code=synthetic'
    )
    resetGa4RuntimeForTests(searchBrowser.win)
    const ga4Search = createGa4Adapter(
      { measurementId: 'G-SRCHTEST1' },
      { getWindow: () => searchBrowser.win, getDocument: () => searchBrowser.doc }
    )
    setTrackingAdaptersForTests([ga4Search])
    trackPageView({ pathname: '/search', navigationId: 'p0_a1_search' })
    trackSearch({ query: 'sample@example.invalid' })

    const searchCalls = searchBrowser.readDataLayerCalls()
    const searchConfig = searchCalls.find((c) => c[0] === 'config')![2] as Record<string, unknown>
    const searchEvents = searchCalls.filter((c) => c[0] === 'event')
    assert.equal(searchConfig.page_title, 'Search')
    assert.equal(searchConfig.page_referrer, 'https://www.365d4u.com/about')
    assert.equal(searchConfig.page_location, 'https://www.365d4u.com/search?utm_source=ig')
    assert.equal(searchEvents.length, 2)
    for (const ev of searchEvents) {
      const params = ev[2] as Record<string, unknown>
      assert.equal(params.page_title, 'Search')
      assert.equal('page_referrer' in params, true)
    }
    const serializedSearch = JSON.stringify(searchCalls)
    assert.equal(serializedSearch.includes('sample@example.invalid'), false)
    assert.equal(serializedSearch.includes('sample%40example.invalid'), false)
    assert.equal(serializedSearch.includes('synthetic'), false)

    // Case 3 (P1-A3): `/about?next=%2Faccount%2Flogin%3Fcode%3Dsynthetic` & `/account/custom-orders/demo-order`
    const nextParamBrowser = createFakeBrowserEnv(
      'https://www.365d4u.com/about?next=%2Faccount%2Flogin%3Fcode%3Dsynthetic&utm_source=ig&utm_source=dup&sort=price_asc&page=2&category=chains&unknown_param=dropme',
      'About | 365D4U',
      'https://www.google.com/search?q=secret@email.com&token=abc'
    )
    resetGa4RuntimeForTests(nextParamBrowser.win)
    const ga4About = createGa4Adapter(
      { measurementId: 'G-ABOUT123' },
      { getWindow: () => nextParamBrowser.win, getDocument: () => nextParamBrowser.doc }
    )
    setTrackingAdaptersForTests([ga4About])
    trackPageView({ pathname: '/about', navigationId: 'p1_a3_about' })

    const aboutCalls = nextParamBrowser.readDataLayerCalls()
    const aboutCfg = aboutCalls.find((c) => c[0] === 'config')![2] as Record<string, unknown>
    const aboutPv = aboutCalls.find((c) => c[0] === 'event')![2] as Record<string, unknown>
    const expectedAboutLoc =
      'https://www.365d4u.com/about?utm_source=ig&sort=price_asc&page=2&category=chains'
    assert.equal(aboutCfg.page_location, expectedAboutLoc)
    assert.equal(aboutPv.page_location, expectedAboutLoc)
    assert.equal(aboutCfg.page_referrer, 'https://www.google.com')
    assert.equal(aboutPv.page_referrer, 'https://www.google.com')
    assert.equal(JSON.stringify(aboutCalls).includes('synthetic'), false)
    assert.equal(JSON.stringify(aboutCalls).includes('dropme'), false)
    assert.equal(JSON.stringify(aboutCalls).includes('secret@email.com'), false)

    // Custom order detail & account order detail & payit & share-collection templating
    const orderBrowser = createFakeBrowserEnv(
      'https://www.365d4u.com/account/custom-orders/demo-order?tab=timeline',
      'Order demo-order | 365D4U'
    )
    resetGa4RuntimeForTests(orderBrowser.win)
    const ga4Order = createGa4Adapter(
      { measurementId: 'G-ORDER123' },
      { getWindow: () => orderBrowser.win, getDocument: () => orderBrowser.doc }
    )
    setTrackingAdaptersForTests([ga4Order])
    trackPageView({ pathname: '/account/custom-orders/demo-order', navigationId: 'p1_a3_co' })
    const orderCalls = orderBrowser.readDataLayerCalls()
    const orderCfg = orderCalls.find((c) => c[0] === 'config')![2] as Record<string, unknown>
    const orderPv = orderCalls.find((c) => c[0] === 'event')![2] as Record<string, unknown>
    assert.equal(orderCfg.page_path, GA4_REDACTED_CUSTOM_ORDER_PATH)
    assert.equal(orderCfg.page_location, 'https://www.365d4u.com/account/custom-orders/[redacted]')
    assert.equal(orderCfg.page_title, 'Account')
    assert.equal(orderCfg.page_referrer, '')
    assert.equal(orderPv.page_path, GA4_REDACTED_CUSTOM_ORDER_PATH)
    assert.equal(JSON.stringify(orderCalls).includes('demo-order'), false)

    // P1-A3 (R2): Whitelisted `category` and `utm_content` MUST reject private paths,
    // nested redirects, sensitive key=value pairs, and phone numbers in config, page_view, AND subsequent events
    const badCatBrowser = createFakeBrowserEnv(
      'https://www.365d4u.com/shop?category=%2Fpay%2Freview-placeholder',
      'Shop | 365D4U'
    )
    resetGa4RuntimeForTests(badCatBrowser.win)
    setTrackingAdaptersForTests([
      createGa4Adapter(
        { measurementId: 'G-CATTEST1' },
        { getWindow: () => badCatBrowser.win, getDocument: () => badCatBrowser.doc }
      ),
    ])
    trackPageView({ pathname: '/shop', navigationId: 'p1_a3_bad_cat' })
    trackViewItem({
      productId: 'prod_cat_1',
      handle: 'chain-1',
      title: 'Gold Chain',
      isCustomQuote: false,
      priceCents: 10_000,
    })
    const badCatSerialized = JSON.stringify(badCatBrowser.readDataLayerCalls())
    assert.equal(badCatSerialized.includes('review-placeholder'), false)
    assert.equal(badCatSerialized.includes('/pay/'), false)
    assert.equal(badCatSerialized.includes('%2Fpay'), false)

    const badUtmBrowser = createFakeBrowserEnv(
      'https://www.365d4u.com/about?utm_content=%2Faccount%2Flogin%3Fcode%3Dsynthetic&utm_term=202-555-0142',
      'About | 365D4U'
    )
    resetGa4RuntimeForTests(badUtmBrowser.win)
    setTrackingAdaptersForTests([
      createGa4Adapter(
        { measurementId: 'G-UTMTEST1' },
        { getWindow: () => badUtmBrowser.win, getDocument: () => badUtmBrowser.doc }
      ),
    ])
    trackPageView({ pathname: '/about', navigationId: 'p1_a3_bad_utm' })
    trackContact({ placement: 'contact_page', channel: 'email' })
    const badUtmSerialized = JSON.stringify(badUtmBrowser.readDataLayerCalls())
    assert.equal(badUtmSerialized.includes('synthetic'), false)
    assert.equal(badUtmSerialized.includes('account'), false)
    assert.equal(badUtmSerialized.includes('%2Faccount'), false)
    assert.equal(badUtmSerialized.includes('202-555-0142'), false)

    // P1-A3 (R3): Relative private path without leading slash (`account/custom-orders/demo-order`),
    // `nonce=synthetic`, and GA4 `search_term` with `/account/login?code=synthetic`
    assert.equal(isSensitiveTrackingValue('account/custom-orders/demo-order'), true)
    assert.equal(isSensitiveTrackingValue('nonce=synthetic'), true)
    assert.equal(isSensitiveTrackingValue('challenge=synthetic'), true)
    assert.equal(isSensitiveTrackingValue('/account/login?code=synthetic'), true)
    assert.equal(isSensitiveTrackingValue('cuban chain'), false)

    const relAccountBrowser = createFakeBrowserEnv(
      'https://www.365d4u.com/about?utm_content=account%2Fcustom-orders%2Fdemo-order&utm_campaign=nonce%3Dsynthetic',
      'About | 365D4U'
    )
    resetGa4RuntimeForTests(relAccountBrowser.win)
    setTrackingAdaptersForTests([
      createGa4Adapter(
        { measurementId: 'G-RELACC1' },
        { getWindow: () => relAccountBrowser.win, getDocument: () => relAccountBrowser.doc }
      ),
    ])
    trackPageView({ pathname: '/about', navigationId: 'p1_a3_r3_rel' })
    trackNewsletterSignup()
    const relSerialized = JSON.stringify(relAccountBrowser.readDataLayerCalls())
    assert.equal(relSerialized.includes('account'), false)
    assert.equal(relSerialized.includes('custom-orders'), false)
    assert.equal(relSerialized.includes('demo-order'), false)
    assert.equal(relSerialized.includes('nonce'), false)
    assert.equal(relSerialized.includes('synthetic'), false)

    const sensitiveSearchTermBrowser = createFakeBrowserEnv(
      'https://www.365d4u.com/search?q=%2Faccount%2Flogin%3Fcode%3Dsynthetic',
      'Search: /account/login?code=synthetic | 365D4U'
    )
    resetGa4RuntimeForTests(sensitiveSearchTermBrowser.win)
    setTrackingAdaptersForTests([
      createGa4Adapter(
        { measurementId: 'G-SRCHSEC1' },
        { getWindow: () => sensitiveSearchTermBrowser.win, getDocument: () => sensitiveSearchTermBrowser.doc }
      ),
    ])
    trackPageView({ pathname: '/search', navigationId: 'p1_a3_r3_search_pv' })
    trackSearch({ query: '/account/login?code=synthetic', pageType: 'search_results' })
    const sensSearchCalls = sensitiveSearchTermBrowser.readDataLayerCalls()
    const sensSearchEvents = sensSearchCalls.filter((c) => c[0] === 'event' && c[1] === 'search')
    assert.equal(sensSearchEvents.length, 1)
    const sensSearchParams = sensSearchEvents[0][2] as Record<string, unknown>
    assert.equal('search_term' in sensSearchParams, false)
    assert.equal(sensSearchParams.search_term_redacted, true)
    assert.equal(sensSearchParams.page_title, 'Search')
    const sensSearchSerialized = JSON.stringify(sensSearchCalls)
    assert.equal(sensSearchSerialized.includes('account'), false)
    assert.equal(sensSearchSerialized.includes('synthetic'), false)
    assert.equal(sensSearchSerialized.includes('%2Faccount'), false)

    assert.equal(
      sanitizeGa4PageLocation('https://www.365d4u.com/shop?category=chains/cuban').page_location,
      'https://www.365d4u.com/shop?category=chains%2Fcuban'
    )
    assert.equal(
      sanitizeGa4PageLocation('https://www.365d4u.com/account/orders/ord_secret_123').page_path,
      GA4_REDACTED_ACCOUNT_ORDER_PATH
    )
    assert.equal(
      sanitizeGa4PageLocation('https://www.365d4u.com/payit/legacy_tok_77?email=a@b.com').page_path,
      GA4_REDACTED_PAYIT_PATH
    )
    assert.equal(
      sanitizeGa4PageLocation('https://www.365d4u.com/share-collection?token=example').page_location,
      `https://www.365d4u.com${GA4_REDACTED_SHARE_COLLECTION_PATH}`
    )
    assert.equal(
      resolveSafeGa4PageTitle('/shop', 'Search results for a@b.com', { hasSearchQuery: true }),
      'Search'
    )
    assert.equal(
      sanitizeGa4Referrer('https://www.365d4u.com/pay/secret_tok', {
        currentOrigin: 'https://www.365d4u.com',
      }),
      ''
    )
  })

  it('P1-A6 + P2-A10: maps all 8 GA4 ecommerce events, computes begin_checkout value strictly from items subtotal, rejects opaque tokens in payment_card_viewed, and enforces page_type enum', () => {
    const browser = createFakeBrowserEnv('https://www.365d4u.com/shop', 'Shop | 365D4U')
    resetGa4RuntimeForTests(browser.win)

    const ga4 = createGa4Adapter(
      {
        env: {
          NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-ECOM9988',
          NEXT_PUBLIC_GA4_DEBUG_MODE: 'true',
        },
      },
      { getWindow: () => browser.win, getDocument: () => browser.doc }
    )
    setTrackingAdaptersForTests([ga4])
    const t0 = Date.now()

    // Standard view_item, $0.00 standard, deposit-only custom quote
    trackViewItem(
      {
        productId: 'prod_std',
        handle: 'cuban-chain',
        title: '14K Gold Cuban Chain',
        isCustomQuote: false,
        variantId: 'var_std_1',
        sku: 'SKU-CUBAN-14K',
        priceCents: 129_950,
      },
      { nowMs: () => t0, attributionSnapshot: {} }
    )
    trackViewItem(
      {
        productId: 'prod_free',
        handle: 'ring-sizer',
        title: 'Free Ring Sizer',
        isCustomQuote: false,
        variantId: 'var_free_0',
        priceCents: 0,
      },
      { nowMs: () => t0 + 10, attributionSnapshot: {} }
    )
    trackViewItem(
      {
        productId: 'prod_custom',
        handle: 'bespoke-pendant',
        title: 'Bespoke Pendant',
        isCustomQuote: true,
        variantId: 'var_custom_1',
        depositCents: 15_000,
      },
      { nowMs: () => t0 + 20, attributionSnapshot: {} }
    )
    trackAddToWishlist(
      { productId: 'prod_custom', variantId: 'var_custom_1', isCustomQuote: true, depositCents: 15_000 },
      { nowMs: () => t0 + 30, attributionSnapshot: {} }
    )
    trackLead(
      { leadType: 'custom_inquiry', channel: 'whatsapp', productId: 'prod_custom', pageType: 'pdp_custom' },
      { nowMs: () => t0 + 40, attributionSnapshot: {} }
    )
    trackAddToCart(
      { variantId: 'var_std_1', productId: 'prod_std', sku: 'SKU-CUBAN-14K', quantity: 2, unitPriceCents: 45_025 },
      { nowMs: () => t0 + 50, attributionSnapshot: {} }
    )

    // P1-A6: begin_checkout cases (shipping/tax, discounted unit price, zero price, missing price)
    // 1) 2 x $50 item + $12 shipping/tax = totalCents 11200 -> GA4 value MUST be 100!
    trackBeginCheckout(
      {
        cartId: 'cart_ship_tax',
        items: [{ item_id: 'v_1', quantity: 2, price_cents: 5_000 }],
        totalCents: 11_200,
      },
      { nowMs: () => t0 + 60, attributionSnapshot: {} }
    )
    // 2) Discounted unit prices + shipping -> GA4 value equals sum of discounted items
    trackBeginCheckout(
      {
        cartId: 'cart_discount',
        items: [
          { item_id: 'v_1', quantity: 2, price_cents: 4_000 },
          { item_id: 'v_2', quantity: 1, price_cents: 1_550 },
        ],
        totalCents: 10_750,
      },
      { nowMs: () => t0 + 70, attributionSnapshot: {} }
    )
    // 3) Valid $0.00 item with $15 shipping -> GA4 value === 0
    trackBeginCheckout(
      {
        cartId: 'cart_zero',
        items: [{ item_id: 'v_free', quantity: 1, price_cents: 0 }],
        totalCents: 1_500,
      },
      { nowMs: () => t0 + 80, attributionSnapshot: {} }
    )
    // 4) Missing unit price -> GA4 value MUST be omitted even when totalCents is passed
    trackBeginCheckout(
      {
        cartId: 'cart_missing_price',
        items: [{ item_id: 'v_custom', quantity: 1 }],
        totalCents: 11_200,
      },
      { nowMs: () => t0 + 90, attributionSnapshot: {} }
    )

    // P2-A10: payment_card_viewed rejects 43-char opaque tokens in cardRef, item_id, AND sku (item_variant),
    // as well as rt_/pc_/inv_ prefixes
    const opaque43 = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde'
    const opaqueZ43 = 'Z'.repeat(43)
    trackPaymentCardViewed(
      {
        kind: 'custom',
        cardRef: opaque43,
        amountCents: 50_000,
        items: [
          { item_id: 'inv_secret_token_999', sku: opaqueZ43, quantity: 1, price_cents: 50_000 },
          { item_id: 'example', sku: opaqueZ43, quantity: 1, price_cents: 50_000 },
        ],
      },
      { nowMs: () => t0 + 100, attributionSnapshot: {} }
    )
    trackPaymentCardViewed(
      { kind: 'invoice', cardRef: 'rt_secret_ref', amountCents: 30_000 },
      { nowMs: () => t0 + 110, attributionSnapshot: {} }
    )
    trackPaymentCardViewed(
      { kind: 'custom', cardRef: 'PC-2026-001', amountCents: 40_000 },
      { nowMs: () => t0 + 120, attributionSnapshot: {} }
    )

    // P2-A10: unknown dynamic page_type is dropped
    trackPageView(
      { pathname: '/shop', pageType: 'example-order-123', navigationId: 'bad_pt_ga4' },
      { nowMs: () => t0 + 130, attributionSnapshot: {} }
    )

    const eventCalls = browser.readDataLayerCalls().filter((c) => c[0] === 'event')
    assert.equal(eventCalls.length, 14)

    // Verify view_item standard / $0 / deposit-only custom
    assert.equal((eventCalls[0][2] as Record<string, unknown>).value, 1299.5)
    assert.equal((eventCalls[1][2] as Record<string, unknown>).value, 0)
    assert.equal('value' in (eventCalls[2][2] as Record<string, unknown>), false)
    assert.equal('value' in (eventCalls[3][2] as Record<string, unknown>), false)
    assert.equal(eventCalls[4][1], 'generate_lead')
    assert.equal((eventCalls[5][2] as Record<string, unknown>).value, 900.5)

    // Verify begin_checkout (P1-A6)
    const chkShipTax = eventCalls[6][2] as Record<string, unknown>
    assert.equal(chkShipTax.value, 100)
    const chkDiscount = eventCalls[7][2] as Record<string, unknown>
    assert.equal(chkDiscount.value, 95.5)
    const chkZero = eventCalls[8][2] as Record<string, unknown>
    assert.equal(chkZero.value, 0)
    const chkMissing = eventCalls[9][2] as Record<string, unknown>
    assert.equal('value' in chkMissing, false)

    // Verify payment_card_viewed (P2-A10: cardRef, item_id, AND sku/item_variant all screened/omitted)
    const payOpaque = eventCalls[10][2] as Record<string, unknown>
    assert.equal('payment_card_id' in payOpaque, false)
    const payOpaqueSerialized = JSON.stringify(payOpaque)
    assert.equal(payOpaqueSerialized.includes(opaque43), false)
    assert.equal(payOpaqueSerialized.includes(opaqueZ43), false)
    assert.equal(payOpaqueSerialized.includes('inv_secret_token_999'), false)
    const payItems = payOpaque.items as Array<Record<string, unknown>>
    assert.equal(payItems.length, 1)
    assert.equal(payItems[0].item_id, 'example')
    assert.equal('item_variant' in payItems[0], false)
    assert.equal(payOpaque.value, 500)
    assert.equal(payOpaque.card_kind, 'custom')

    const payPrefix = eventCalls[11][2] as Record<string, unknown>
    assert.equal('payment_card_id' in payPrefix, false)
    assert.equal(payPrefix.value, 300)

    const payPublic = eventCalls[12][2] as Record<string, unknown>
    assert.equal(payPublic.payment_card_id, 'PC-2026-001')
    assert.equal(payPublic.value, 400)

    // Unknown page_type omitted
    const unknownPtPv = eventCalls[13][2] as Record<string, unknown>
    assert.equal('page_type' in unknownPtPv, false)

    // Helper checks
    assert.equal(sanitizeSafePaymentCardRef(opaque43), undefined)
    assert.equal(sanitizeSafePaymentCardRef('pc_secret123'), undefined)
    assert.equal(sanitizeSafePaymentCardRef('inv_secret123'), undefined)
    assert.equal(sanitizeSafePaymentCardRef('rt_secret123'), undefined)
    assert.equal(sanitizeSafePaymentCardRef('PC-2026-042'), 'PC-2026-042')
    assert.equal(centsToGa4Amount(0), 0)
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

    // P2-R14: Same-page subsequent events retain current navigation's referrer rather than using current page as referrer
    const r14Browser = createFakeBrowserEnv(
      'https://www.365d4u.com/shop',
      'Shop | 365D4U',
      'https://first.example/campaign'
    )
    resetGa4RuntimeForTests(r14Browser.win)
    setTrackingAdaptersForTests([
      createGa4Adapter(
        { measurementId: 'G-R14TEST1' },
        { getWindow: () => r14Browser.win, getDocument: () => r14Browser.doc }
      ),
    ])
    const r14t = t0 + 10_000
    trackPageView({ pathname: '/shop', navigationId: 'r14_shop' }, { nowMs: () => r14t, attributionSnapshot: {} })
    trackViewItem(
      { productId: 'p_r14', handle: 'cuban', title: 'Cuban', isCustomQuote: false, priceCents: 10_000 },
      { nowMs: () => r14t + 10, attributionSnapshot: {} }
    )
    trackAddToCart(
      { variantId: 'v_r14', quantity: 1, unitPriceCents: 10_000 },
      { nowMs: () => r14t + 20, attributionSnapshot: {} }
    )
    r14Browser.win.setUrl('https://www.365d4u.com/collection')
    trackPageView({ pathname: '/collection', navigationId: 'r14_col' }, { nowMs: () => r14t + 30, attributionSnapshot: {} })
    trackAddToCart(
      { variantId: 'v_r14_2', quantity: 1, unitPriceCents: 20_000 },
      { nowMs: () => r14t + 40, attributionSnapshot: {} }
    )
    r14Browser.win.setUrl('https://www.365d4u.com/pay/review-placeholder')
    trackPageView({ pathname: '/pay/review-placeholder', navigationId: 'r14_pay' }, { nowMs: () => r14t + 50, attributionSnapshot: {} })

    const r14Events = r14Browser.readDataLayerCalls().filter((c) => c[0] === 'event')
    assert.equal(r14Events.length, 6)
    assert.equal((r14Events[0][2] as Record<string, unknown>).page_referrer, 'https://first.example')
    assert.equal((r14Events[1][2] as Record<string, unknown>).page_referrer, 'https://first.example')
    assert.equal((r14Events[2][2] as Record<string, unknown>).page_referrer, 'https://first.example')
    assert.equal((r14Events[3][2] as Record<string, unknown>).page_referrer, 'https://www.365d4u.com/shop')
    assert.equal((r14Events[4][2] as Record<string, unknown>).page_referrer, 'https://www.365d4u.com/shop')
    assert.equal((r14Events[5][2] as Record<string, unknown>).page_referrer, '')
  })

  it('P0-A2 + P1-A7 + P2-A10: Clarity blocks /share-collection & sensitive queries/referrers with no override switch, sets referrerPolicy=no-referrer, stops recording + forces hard nav on sensitive transitions, and enforces public page_type enum', () => {
    // 1. Direct landings on all sensitive routes & sensitive query strings -> 0 script, 0 calls
    const blockedDirectCases: Array<{ url: string; referrer?: string }> = [
      { url: 'https://www.365d4u.com/pay' },
      { url: 'https://www.365d4u.com/pay/secret_token_abc' },
      { url: 'https://www.365d4u.com/payit/legacy_token_xyz' },
      { url: 'https://www.365d4u.com/account' },
      { url: 'https://www.365d4u.com/account/login' },
      { url: 'https://www.365d4u.com/account/profile' },
      { url: 'https://www.365d4u.com/checkout' },
      { url: 'https://www.365d4u.com/checkout/order-pay/inv_123' },
      { url: 'https://www.365d4u.com/share-collection?token=example' },
      { url: 'https://www.365d4u.com/share-collection' },
      { url: 'https://www.365d4u.com/about?email=sample%40example.invalid' },
      { url: 'https://www.365d4u.com/about?code=synthetic' },
      { url: 'https://www.365d4u.com/about?next=%2Faccount%2Flogin%3Fcode%3Dsynthetic' },
      { url: 'https://www.365d4u.com/search?q=202-555-0142' },
      { url: 'https://www.365d4u.com/search?q=%2Fpay%2Freview-placeholder' },
      { url: 'https://www.365d4u.com/about?next=%2Fpay%2Freview-placeholder' },
      { url: 'https://www.365d4u.com/shop', referrer: 'https://www.365d4u.com/pay/secret_tok' },
      { url: 'https://www.365d4u.com/shop', referrer: 'https://www.365d4u.com/about?email=sample@example.invalid' },
      { url: 'https://www.365d4u.com/shop', referrer: 'https://www.365d4u.com/search?q=202-555-0142' },
      { url: 'https://www.365d4u.com/shop', referrer: 'https://www.365d4u.com/about?next=%2Fpay%2Freview-placeholder' },
    ]

    assert.equal(isSensitivePrivacyRoute('/share-collection'), true)
    assert.equal(hasSensitiveQueryParams('?email=sample%40example.invalid'), true)
    assert.equal(hasSensitiveQueryParams('?q=202-555-0142'), true)
    assert.equal(hasSensitiveQueryParams('?q=%2Fpay%2Freview-placeholder'), true)
    assert.equal(hasSensitiveQueryParams('?next=%2Fpay%2Freview-placeholder'), true)
    assert.equal(isSensitiveQueryValue('/pay/review-placeholder'), true)
    assert.equal(isSensitiveNavigationTarget('/search?q=sample%40example.invalid', 'https://www.365d4u.com'), true)
    assert.equal(isSensitiveNavigationTarget('/search?q=cuban%20chain', 'https://www.365d4u.com'), false)
    assert.equal(hasSensitiveReferrer('https://www.365d4u.com/account/login'), true)

    for (const c of blockedDirectCases) {
      const parsed = new URL(c.url)
      const b = createFakeBrowserEnv(c.url, '365D4U', c.referrer ?? '')
      resetClarityRuntimeForTests(b.win)
      // P1-A7: Even if someone forces legacy override env/config via `as any`, MUST stay blocked!
      const clarity = createClarityAdapter(
        {
          env: {
            NEXT_PUBLIC_CLARITY_PROJECT_ID: 'm9k8p7q6r5',
            NEXT_PUBLIC_CLARITY_ALLOW_SENSITIVE_ROUTES: 'true',
          },
          ...({ allowSensitiveRoutes: true } as Record<string, unknown>),
        },
        { getWindow: () => b.win, getDocument: () => b.doc }
      )
      assert.equal(clarity.isEnabled(), true)
      setTrackingAdaptersForTests([clarity])
      trackPageView(
        { pathname: parsed.pathname, navigationId: `direct_${c.url}` },
        { attributionSnapshot: {} }
      )
      assert.equal(b.scripts.length, 0, `Clarity script MUST NOT inject on ${c.url}`)
      assert.equal(b.win.clarity, undefined, `window.clarity MUST NOT initialize on ${c.url}`)
    }

    // 2. Public route loads Clarity ONCE with referrerPolicy=no-referrer & drops unknown page_type (P2-A10)
    const pub = createFakeBrowserEnv('https://www.365d4u.com/about', 'About | 365D4U')
    resetClarityRuntimeForTests(pub.win)
    const clarityPub = createClarityAdapter(
      { env: { NEXT_PUBLIC_CLARITY_PROJECT_ID: 'm9k8p7q6r5' } },
      { getWindow: () => pub.win, getDocument: () => pub.doc }
    )
    setTrackingAdaptersForTests([clarityPub])
    const t0 = Date.now()
    trackPageView({ pathname: '/about', navigationId: 'pub_1' }, { nowMs: () => t0, attributionSnapshot: {} })
    trackPageView(
      { pathname: '/shop', pageType: 'example-order-123', navigationId: 'pub_bad_pt' },
      { nowMs: () => t0 + 10, attributionSnapshot: {} }
    )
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

    assert.equal(pub.scripts.length, 1)
    assert.equal(pub.scripts[0].src, 'https://www.clarity.ms/tag/m9k8p7q6r5')
    assert.equal(pub.scripts[0].referrerPolicy, 'no-referrer')
    assert.equal(pub.scripts[0].getAttribute('referrerpolicy'), 'no-referrer')
    assert.equal(isClarityActiveInDocument(pub.win, pub.doc), true)

    const pubCalls = pub.readClarityCalls()
    assert.equal(
      pubCalls.some((c) => JSON.stringify(c).includes('example-order-123')),
      false,
      'Unknown dynamic page_type must NOT be sent to Clarity'
    )
    assert.ok(pubCalls.some((c) => c[0] === 'set' && c[1] === 'pricing_mode' && c[2] === 'custom_quote'))

    // 3. Clicking link from public page -> `/account` intercepts SPA & performs hard location.assign + clarity stop/consent(false)
    const uninstall = installPrivacyNavigationBoundaryGuard({ win: pub.win, doc: pub.doc })
    assert.equal(pub.clickListeners.length, 1)
    let prevented = false
    let stoppedProp = false
    const fakeAnchor = {
      getAttribute(name: string) {
        if (name === 'href') return '/account'
        return null
      },
      hasAttribute() {
        return false
      },
    }
    const fakeClick = {
      defaultPrevented: false,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      target: {
        closest(sel: string) {
          return sel === 'a[href]' ? fakeAnchor : null
        },
      },
      preventDefault() {
        prevented = true
      },
      stopPropagation() {
        stoppedProp = true
      },
    } as unknown as Event
    pub.clickListeners[0](fakeClick)
    uninstall()

    assert.equal(prevented, true)
    assert.equal(stoppedProp, true)
    assert.deepEqual(pub.assignedUrls, ['https://www.365d4u.com/account'])
    assert.equal(pub.scripts.length, 0, 'Clarity script tag must be removed on boundary stop')
    const afterStopCalls = pub.readClarityCalls()
    assert.ok(afterStopCalls.some((c) => c[0] === 'stop'))
    assert.ok(afterStopCalls.some((c) => c[0] === 'consent' && c[1] === false))

    // Late-arriving async script / subsequent events remain latched stopped!
    const lenAfterStop = afterStopCalls.length
    pub.win.setUrl('https://www.365d4u.com/pay/review-placeholder')
    trackPageView({ pathname: '/pay/review-placeholder', navigationId: 'after_stop_pay' }, { nowMs: () => t0 + 100 })
    // Even if a late public event fires on the stopped document, Clarity does NOT re-inject!
    pub.win.setUrl('https://www.365d4u.com/shop')
    trackPageView({ pathname: '/shop', navigationId: 'after_stop_pub' }, { nowMs: () => t0 + 200 })
    assert.equal(pub.scripts.length, 0)
    assert.equal(pub.readClarityCalls().length >= lenAfterStop, true)

    // 4. Browser Back (`popstate`) / programmatic SPA into `/pay/review-placeholder` enforces hard location.replace
    const backBrowser = createFakeBrowserEnv('https://www.365d4u.com/shop', 'Shop')
    resetClarityRuntimeForTests(backBrowser.win)
    const clarityBack = createClarityAdapter(
      { projectId: 'm9k8p7q6r5' },
      { getWindow: () => backBrowser.win, getDocument: () => backBrowser.doc }
    )
    setTrackingAdaptersForTests([clarityBack])
    trackPageView({ pathname: '/shop', navigationId: 'back_pub' })
    assert.equal(isClarityActiveInDocument(backBrowser.win, backBrowser.doc), true)

    backBrowser.win.setUrl('https://www.365d4u.com/pay/review-placeholder')
    const triggeredHardNav = enforcePrivacyNavigationBoundary(
      '/pay/review-placeholder',
      '',
      { win: backBrowser.win, doc: backBrowser.doc }
    )
    assert.equal(triggeredHardNav, true)
    assert.deepEqual(backBrowser.replacedUrls, ['https://www.365d4u.com/pay/review-placeholder'])
    assert.ok(backBrowser.readClarityCalls().some((c) => c[0] === 'stop'))
    assert.ok(backBrowser.readClarityCalls().some((c) => c[0] === 'consent' && c[1] === false))

    // Direct stopClaritySession helper sanity check
    assert.equal(stopClaritySession(backBrowser.win, backBrowser.doc), true)

    // 5. P0-A2 + P1-R13: Programmatic navigation ordering (Search submit & PDP wishlist -> login)
    // Assert stop + consent(false) happen BEFORE location.assign, router.push is NEVER called
    // (old doc URL NEVER becomes sensitive), AND cross-document sensitive search emits EXACTLY 1 GA4 search!
    const progBrowser = createFakeBrowserEnv('https://www.365d4u.com/about', 'About | 365D4U')
    resetClarityRuntimeForTests(progBrowser.win)
    resetGa4RuntimeForTests(progBrowser.win)
    const timeline: string[] = []
    const origAssign = progBrowser.win.location.assign
    progBrowser.win.location.assign = (url: string) => {
      timeline.push(`assign:${url}`)
      origAssign(url)
    }

    const ga4Prog = createGa4Adapter(
      { measurementId: 'G-PROG1234' },
      { getWindow: () => progBrowser.win, getDocument: () => progBrowser.doc }
    )
    const clarityProg = createClarityAdapter(
      { projectId: 'm9k8p7q6r5' },
      { getWindow: () => progBrowser.win, getDocument: () => progBrowser.doc }
    )
    setTrackingAdaptersForTests([ga4Prog, clarityProg])
    trackPageView({ pathname: '/about', navigationId: 'prog_about' }, { attributionSnapshot: {} })

    // Wrap clarity function to record exact chronological call sequence
    const rawClarity = progBrowser.win.clarity!
    progBrowser.win.clarity = ((...args: unknown[]) => {
      timeline.push(`clarity:${args.join(':')}`)
      rawClarity(...args)
    }) as ClarityFunction
    progBrowser.win.clarity.q = rawClarity.q

    let spaPushCalls = 0
    const sensitiveSearchHref = '/search?q=sample%40example.invalid'
    assert.equal(
      willTriggerHardPrivacyNavigation(sensitiveSearchHref, {
        win: progBrowser.win,
        doc: progBrowser.doc,
      }),
      true
    )

    // Simulate SiteHeader sensitive search submit: skips old-doc trackSearch, calls navigateRespectingPrivacyBoundary
    const mode = navigateRespectingPrivacyBoundary(
      sensitiveSearchHref,
      () => {
        spaPushCalls += 1
        timeline.push('router.push')
      },
      { win: progBrowser.win, doc: progBrowser.doc }
    )
    assert.equal(mode, 'hard')
    assert.equal(spaPushCalls, 0, 'router.push MUST NOT run on hard privacy boundary')
    assert.equal(
      progBrowser.win.location.href,
      'https://www.365d4u.com/about',
      'Old document URL MUST NEVER mutate to sensitive search URL'
    )
    assert.deepEqual(timeline, [
      'clarity:stop',
      'clarity:consent:false',
      'assign:https://www.365d4u.com/search?q=sample%40example.invalid',
    ])
    // Old document emitted ZERO `search` events into GA4!
    assert.equal(
      progBrowser.readDataLayerCalls().filter((c) => c[0] === 'event' && c[1] === 'search').length,
      0
    )

    // Fresh results document loads `/search?q=sample%40example.invalid` (0 Clarity, exactly 1 GA4 search)
    const resultsBrowser = createFakeBrowserEnv(
      'https://www.365d4u.com/search?q=sample%40example.invalid',
      'Search: sample@example.invalid',
      'https://www.365d4u.com/about'
    )
    resetGa4RuntimeForTests(resultsBrowser.win)
    resetClarityRuntimeForTests(resultsBrowser.win)
    setTrackingAdaptersForTests([
      createGa4Adapter(
        { measurementId: 'G-PROG1234' },
        { getWindow: () => resultsBrowser.win, getDocument: () => resultsBrowser.doc }
      ),
      createClarityAdapter(
        { projectId: 'm9k8p7q6r5' },
        { getWindow: () => resultsBrowser.win, getDocument: () => resultsBrowser.doc }
      ),
    ])
    trackPageView({ pathname: '/search', navigationId: 'res_pv' }, { attributionSnapshot: {} })
    // CatalogSearchTracker mounts on results doc: no stale handoff -> fires 1 sanitized search
    assert.equal(consumePendingSearchNavigation('sample@example.invalid', '/search'), false)
    trackSearch({ query: 'sample@example.invalid', pageType: 'search_results' }, { attributionSnapshot: {} })
    assert.equal(resultsBrowser.scripts.filter((s) => s.src.includes('clarity.ms')).length, 0)
    const resultSearchEvents = resultsBrowser
      .readDataLayerCalls()
      .filter((c) => c[0] === 'event' && c[1] === 'search')
    assert.equal(resultSearchEvents.length, 1)

    // Normal non-sensitive search stays in SPA and emits EXACTLY 1 search total (submit + consumed handoff)
    const spaBrowser = createFakeBrowserEnv('https://www.365d4u.com/about', 'About | 365D4U')
    resetGa4RuntimeForTests(spaBrowser.win)
    resetClarityRuntimeForTests(spaBrowser.win)
    setTrackingAdaptersForTests([
      createGa4Adapter(
        { measurementId: 'G-SPATEST1' },
        { getWindow: () => spaBrowser.win, getDocument: () => spaBrowser.doc }
      ),
      createClarityAdapter(
        { projectId: 'm9k8p7q6r5' },
        { getWindow: () => spaBrowser.win, getDocument: () => spaBrowser.doc }
      ),
    ])
    trackPageView({ pathname: '/about', navigationId: 'spa_about' }, { attributionSnapshot: {} })
    assert.equal(
      willTriggerHardPrivacyNavigation('/search?q=cuban%20chain', {
        win: spaBrowser.win,
        doc: spaBrowser.doc,
      }),
      false
    )
    trackSearch(
      { query: 'cuban chain', pageType: 'header_search', fromFormSubmit: true, targetPath: '/search' },
      { attributionSnapshot: {} }
    )
    let normalSpaNav = 0
    const normalMode = navigateRespectingPrivacyBoundary(
      '/search?q=cuban%20chain',
      () => { normalSpaNav += 1 },
      { win: spaBrowser.win, doc: spaBrowser.doc }
    )
    assert.equal(normalMode, 'spa')
    assert.equal(normalSpaNav, 1)
    assert.equal(consumePendingSearchNavigation('cuban chain', '/search'), true)
    assert.equal(
      spaBrowser.readDataLayerCalls().filter((c) => c[0] === 'event' && c[1] === 'search').length,
      1
    )

    // PDP wishlist 401 redirect to `/account/login?next=...` stops Clarity BEFORE location.assign and never calls router.push
    const pdpTimeline: string[] = []
    const pdpBrowser = createFakeBrowserEnv('https://www.365d4u.com/product/cuban-chain', 'Cuban Chain')
    resetClarityRuntimeForTests(pdpBrowser.win)
    pdpBrowser.win.location.assign = (url: string) => { pdpTimeline.push(`assign:${url}`) }
    setTrackingAdaptersForTests([
      createClarityAdapter(
        { projectId: 'm9k8p7q6r5' },
        { getWindow: () => pdpBrowser.win, getDocument: () => pdpBrowser.doc }
      ),
    ])
    trackPageView({ pathname: '/product/cuban-chain', navigationId: 'pdp_pv' }, { attributionSnapshot: {} })
    const rawPdpClarity = pdpBrowser.win.clarity!
    pdpBrowser.win.clarity = ((...args: unknown[]) => {
      pdpTimeline.push(`clarity:${args.join(':')}`)
      rawPdpClarity(...args)
    }) as ClarityFunction
    let pdpSpaPush = 0
    const pdpMode = navigateRespectingPrivacyBoundary(
      '/account/login?next=%2Fproduct%2Fcuban-chain%3Fwishlist%3Dpending',
      () => { pdpSpaPush += 1 },
      { win: pdpBrowser.win, doc: pdpBrowser.doc }
    )
    assert.equal(pdpMode, 'hard')
    assert.equal(pdpSpaPush, 0)
    assert.deepEqual(pdpTimeline, [
      'clarity:stop',
      'clarity:consent:false',
      'assign:https://www.365d4u.com/account/login?next=%2Fproduct%2Fcuban-chain%3Fwishlist%3Dpending',
    ])

    // Item 247: feedback direct-login redirects (Write a Review / Ask a Question / Reply) also enforce hard privacy boundary
    const fbBrowser = createFakeBrowserEnv('https://www.365d4u.com/product/cuban-chain', 'Cuban Chain')
    const fbTimeline: string[] = []
    fbBrowser.win.location.assign = (url: string) => {
      fbTimeline.push(`assign:${url}`)
      fbBrowser.assignedUrls.push(url)
    }
    resetClarityRuntimeForTests(fbBrowser.win)
    setTrackingAdaptersForTests([
      createClarityAdapter(
        { projectId: 'm9k8p7q6r5' },
        { getWindow: () => fbBrowser.win, getDocument: () => fbBrowser.doc }
      ),
    ])
    trackPageView({ pathname: '/product/cuban-chain', navigationId: 'fb_pv' }, { attributionSnapshot: {} })
    const rawFbClarity = fbBrowser.win.clarity!
    fbBrowser.win.clarity = ((...args: unknown[]) => {
      fbTimeline.push(`clarity:${args.join(':')}`)
      rawFbClarity(...args)
    }) as ClarityFunction
    let fbSpaPush = 0
    const fbMode = navigateRespectingPrivacyBoundary(
      '/account/login?next=%2Fproduct%2Fcuban-chain%3Fopen%3Dreply%26replyTo%3Dqa_existing_1',
      () => { fbSpaPush += 1 },
      { win: fbBrowser.win, doc: fbBrowser.doc }
    )
    assert.equal(fbMode, 'hard')
    assert.equal(fbSpaPush, 0)
    assert.deepEqual(fbTimeline, [
      'clarity:stop',
      'clarity:consent:false',
      'assign:https://www.365d4u.com/account/login?next=%2Fproduct%2Fcuban-chain%3Fopen%3Dreply%26replyTo%3Dqa_existing_1',
    ])
  })

  it('P2-A9: renders data-clarity-mask="true" in actual DOM for newsletter/footer/forms/modals/sensitive routes and keeps zero gtag/clarity SDK calls in app & components', () => {
    const loadTsxModule = <T,>(relPath: string, mocks: Record<string, unknown> = {}): T => {
      const source = readFileSync(join(WEB_ROOT, relPath), 'utf8')
      const { outputText } = ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
        },
      })
      const mod = { exports: {} as T }
      const req = (spec: string) => {
        if (spec === 'react') return React
        if (spec in mocks) return mocks[spec]
        throw new Error(`Unexpected import ${spec} in ${relPath}`)
      }
      new Function('require', 'module', 'exports', 'React', outputText)(
        req,
        mod,
        mod.exports,
        React
      )
      return mod.exports
    }

    const { NewsletterForm } = loadTsxModule<{
      NewsletterForm: React.ComponentType<{ variant?: 'dark' | 'light' }>
    }>('src/components/layout/NewsletterForm.tsx', {
      '@/lib/tracking': { trackLead },
    })

    const { PageContainer } = loadTsxModule<{
      PageContainer: React.ComponentType<{
        maskSensitiveContent?: boolean
        children: React.ReactNode
      }>
    }>('src/components/layout/PageContainer.tsx')

    const { SiteFooter } = loadTsxModule<{
      SiteFooter: React.ComponentType
    }>('src/components/layout/SiteFooter.tsx', {
      'next/link': {
        default: ({ href, children, prefetch: _prefetch, ...rest }: Record<string, unknown>) =>
          React.createElement('a', { href: String(href), ...rest }, children as React.ReactNode),
      },
      'next/navigation': {
        usePathname: () => '/',
      },
      '@/lib/mobile-tabbar': mobileTabbar,
      '@/content/pages/contact-config': contactConfig,
      '@/components/contact/ContactChannelsProvider': {
        useContactChannels: () => contactChannelsLib.DEFAULT_CONTACT_CHANNELS_VIEW,
      },
      '@/lib/site-assets': siteAssets,
      '@/lib/site-header-layout': siteHeaderLayout,
      '@/lib/payment-methods-registry': paymentMethodsRegistry,
      '@/components/payments/PaymentBrandBadges': loadTsxModule('src/components/payments/PaymentBrandBadges.tsx'),
      '@/components/layout/NewsletterForm': { NewsletterForm },
      '@/components/tracking/TrackedContactLink': loadTsxModule('src/components/tracking/TrackedContactLink.tsx', {
        '@/lib/tracking': { trackContact },
      }),
    })

    const { AskQuestionModal, WriteStoreReviewModal } = loadTsxModule<{
      AskQuestionModal: React.ComponentType<Record<string, unknown>>
      WriteStoreReviewModal: React.ComponentType<Record<string, unknown>>
    }>('src/components/pdp/ProductReviewsQaModals.tsx', {
      'next/link': {
        default: ({ children, href, ...rest }: Record<string, unknown>) =>
          React.createElement('a', { href, ...rest }, children as React.ReactNode),
      },
      '@radix-ui/react-dialog': {
        Root: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
          open ? React.createElement('div', { 'data-dialog-root': 'true' }, children) : null,
        Portal: ({ children }: { children: React.ReactNode }) =>
          React.createElement(React.Fragment, null, children),
        Overlay: (props: Record<string, unknown>) => React.createElement('div', props),
        Content: ({ children, ...rest }: Record<string, unknown>) =>
          React.createElement('div', rest, children as React.ReactNode),
        Title: ({ children, ...rest }: Record<string, unknown>) =>
          React.createElement('h2', rest, children as React.ReactNode),
        Description: ({ children, ...rest }: Record<string, unknown>) =>
          React.createElement('p', rest, children as React.ReactNode),
        Close: ({ children }: { children: React.ReactNode }) =>
          React.createElement(React.Fragment, null, children),
      },
      'lucide-react': new Proxy(
        {},
        {
          get: () => (props: Record<string, unknown>) =>
            React.createElement('svg', props),
        }
      ),
      '@/components/storefront/SafeMediaImage': {
        SafeMediaImage: (props: Record<string, unknown>) => React.createElement('img', props),
      },
      '@/components/reviews/MediaUploadHelper': {
        ReviewMediaUploadError: class ReviewMediaUploadError extends Error {},
        uploadReviewMediaFile: async () => ({}),
      },
      '@/lib/tracking': { trackLead },
      '@/lib/pdp-reviews-qa': {
        buildFeedbackLoginHref: (fallback: string) =>
          `/account/login?next=${encodeURIComponent(fallback)}`,
        clearSavedFeedbackDraft: () => {},
        mapFeedbackSubmissionError: () => '',
        mapMediaUploadError: () => '',
        readFeedbackDraftForAccount: () => null,
        resolveFeedbackSubmissionReceipt: () => ({
          status: 'pending',
          requiresApproval: true,
          title: 'Submitted',
          notice: 'Pending moderation',
        }),
        saveFeedbackDraft: () => true,
        validateQaSubmission: () => null,
        validateStoreReviewSubmission: () => null,
      },
    })

    // 1. Real rendered DOM assertions via react-dom/server
    const darkNewsletterHtml = renderToStaticMarkup(
      React.createElement(NewsletterForm, { variant: 'dark' })
    )
    assert.match(
      darkNewsletterHtml,
      /<div[^>]*data-clarity-mask="true"[^>]*>[\s\S]*id="newsletter-email-dark"/
    )

    const lightNewsletterHtml = renderToStaticMarkup(
      React.createElement(NewsletterForm, { variant: 'light' })
    )
    assert.match(
      lightNewsletterHtml,
      /<div[^>]*data-clarity-mask="true"[^>]*>[\s\S]*id="newsletter-email-light"/
    )

    const footerHtml = renderToStaticMarkup(React.createElement(SiteFooter))
    assert.match(footerHtml, /href="mailto:support@365d4u\.com"[^>]*>support@365d4u\.com<\/a>/)
    assert.match(
      footerHtml,
      /<div[^>]*data-clarity-mask="true"[^>]*>[\s\S]*id="newsletter-email-dark"/
    )

    const qaModalHtml = renderToStaticMarkup(
      React.createElement(AskQuestionModal, {
        open: true,
        onOpenChange: () => {},
        lifecycleKey: 'qa-clarity-1',
        sessionEpoch: 0,
        authState: 'authenticated',
        accountKey: 'id:cust_1',
        onRetryAuth: () => {},
        loginFallbackPath: '/product/cuban-chain',
        productId: 'prod_1',
        replyTarget: null,
        prefill: { name: 'Jordan', email: 'jordan@example.com' },
        onSubmitted: () => {},
      })
    )
    assert.match(
      qaModalHtml,
      /data-pdp-qa-modal="true"[^>]*data-clarity-mask="true"[\s\S]*<form[^>]*data-clarity-mask="true"[\s\S]*id="pdp-qa-content"/
    )

    const reviewModalHtml = renderToStaticMarkup(
      React.createElement(WriteStoreReviewModal, {
        open: true,
        onOpenChange: () => {},
        lifecycleKey: 'review-clarity-1',
        sessionEpoch: 0,
        authState: 'authenticated',
        accountKey: 'id:cust_1',
        onRetryAuth: () => {},
        loginFallbackPath: '/customer-says',
        prefill: { name: 'Jordan', email: 'jordan@example.com' },
        onSubmitted: () => {},
      })
    )
    assert.match(
      reviewModalHtml,
      /data-pdp-write-review-modal="true"[^>]*data-clarity-mask="true"[\s\S]*<form[^>]*data-clarity-mask="true"[\s\S]*id="pdp-review-content"/
    )

    // Item 247 (P2-4): feedback direct-login transitions MUST directly invoke navigateRespectingPrivacyBoundary with zero fallback router.push bypass
    for (const relPath of [
      'src/components/pdp/ProductDiscussionClient.tsx',
      'src/components/reviews/CustomerReviewsClient.tsx',
    ]) {
      const src = readFileSync(join(WEB_ROOT, relPath), 'utf8')
      // Guest reviews now open in place. A direct login redirect still requires the boundary.
      if (relPath.includes('CustomerReviewsClient') && !src.includes('loginHref')) {
        assert.match(src, /cached\.status === 'unauthenticated'\) \{\s*openGuestReviewModal\(\)/)
        assert.doesNotMatch(src, /router\.(push|replace)\((?!\s*buildReviewsHref\()/)
        continue
      }
      assert.match(
        src,
        /navigateRespectingPrivacyBoundary\(\s*loginHref\s*,\s*\(\s*href\s*\)\s*=>\s*router\.push\(\s*href\s*\)\s*\)/,
        `${relPath} must directly call navigateRespectingPrivacyBoundary(loginHref, (href) => router.push(href))`
      )
      assert.equal(
        /typeof\s+navigateRespectingPrivacyBoundary/.test(src),
        false,
        `${relPath} must not keep a redundant typeof navigateRespectingPrivacyBoundary fallback branch`
      )
    }

    const maskedContainerHtml = renderToStaticMarkup(
      React.createElement(PageContainer, {
        maskSensitiveContent: true,
        children: React.createElement('input', { id: 'checkout-email', type: 'email' }),
      })
    )
    assert.match(
      maskedContainerHtml,
      /<main[^>]*data-clarity-mask="true"[^>]*>[\s\S]*id="checkout-email"/
    )

    const sharePageSrc = readFileSync(join(WEB_ROOT, 'src/app/share-collection/page.tsx'), 'utf8')
    assert.match(sharePageSrc, /<main[^>]*data-clarity-mask="true"/)

    // 2. Anti-lock-in check: zero hardcoded gtag() / clarity() / vendor URLs in src/app & src/components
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

  it('P1-A5 + P2-A11: enforces cross-tab shared logout isolation cookie across same-tab explicit override, new tab, existing second tab, Google 409 resubmit, restricted storage, and aligns anonymous_id validation with shared contract trackingId', async () => {
    const memCookies = createMemoryCookieStore()
    const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
    const sessionStore = new Map<string, string>()

    const installBrowser = (options: { throwStorage?: boolean } = {}) => {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: {
          get cookie() {
            if (options.throwStorage) throw new Error('cookie blocked')
            return memCookies.readCookieHeader()
          },
          set cookie(val: string) {
            if (options.throwStorage) throw new Error('cookie write blocked')
            memCookies.writeCookie(val)
          },
        },
      })
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          location: { protocol: 'https:', origin: 'https://www.365d4u.com', pathname: '/shop', search: '' },
          sessionStorage: {
            getItem: (k: string) => {
              if (options.throwStorage) throw new Error('sessionStorage blocked')
              return sessionStore.get(k) ?? null
            },
            setItem: (k: string, v: string) => {
              if (options.throwStorage) throw new Error('sessionStorage blocked')
              sessionStore.set(k, v)
            },
            removeItem: (k: string) => {
              if (options.throwStorage) throw new Error('sessionStorage blocked')
              sessionStore.delete(k)
            },
          },
          localStorage: {
            getItem: () => null,
            setItem: () => {},
            removeItem: () => {},
          },
          dispatchEvent: () => true,
        },
      })
    }

    installBrowser()

    try {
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

      // 1. Alice arrives via Ad A, gets anonymous_id, logs in -> OTP & Google pass aidA
      const capA = captureAttribution({
        pathname: '/shop',
        search: '?utm_source=ig&ad_id=ad_reg_A',
        origin: 'https://www.365d4u.com',
      })
      const aidA = capA.snapshot.anonymous_id!
      assert.ok(aidA)
      const originalAttrCookie = memCookies.jar.get(ATTR_COOKIE_NAME)
      assert.ok(originalAttrCookie)

      calls.length = 0
      await verifyAccountOtp({ email: 'alice@example.com', code: '654321' }, makeAuthFetch('cus_alice'))
      assert.equal(calls.find((c) => c.url === '/account/api/auth/otp/verify')?.body.anonymous_id, aidA)

      // 2. Alice logs out -> sets shared cross-tab `_d4u_attr_iso=1` cookie while preserving `_d4u_attr`
      await logoutAccount({}, makeAuthFetch('cus_alice'))
      assert.equal(memCookies.jar.get(ATTR_ISO_COOKIE_NAME), '1')
      assert.equal(memCookies.jar.get(ATTR_COOKIE_NAME), originalAttrCookie)

      // 2a. Same tab: EVEN IF caller explicitly passes Alice's stale aidA, OTP & Google MUST omit it!
      calls.length = 0
      await verifyAccountOtp(
        { email: 'bob@example.com', code: '111222', anonymous_id: aidA },
        makeAuthFetch('cus_bob')
      )
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/otp/verify')!.body, false)

      calls.length = 0
      await loginWithGoogleIdToken(
        { id_token: 'google_tok_bob', code: '111222', anonymous_id: aidA },
        makeAuthFetch('cus_bob')
      )
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/google')!.body, false)

      // 2b. Brand-new tab: clear in-memory state + sessionStorage, KEEP shared device cookies!
      resetAttributionSyncCacheForTests()
      sessionStore.clear()
      assert.equal(memCookies.jar.get(ATTR_ISO_COOKIE_NAME), '1')
      assert.equal(getBindableAnonymousIdForAuth(), undefined)

      calls.length = 0
      await verifyAccountOtp(
        { email: 'bob_newtab@example.com', code: '222333' },
        makeAuthFetch('cus_bob_newtab')
      )
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/otp/verify')!.body, false)

      calls.length = 0
      await loginWithGoogleIdToken(
        { id_token: 'google_tok_bob_newtab' },
        makeAuthFetch('cus_bob_newtab')
      )
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/google')!.body, false)

      // 2c. Google 409 second-step resubmit (with 6-digit OTP code) in new tab also omits old aidA
      calls.length = 0
      await loginWithGoogleIdToken(
        { id_token: 'google_tok_bob_newtab', challenge_token: 'c'.repeat(43), code: '333444' },
        makeAuthFetch('cus_bob_newtab')
      )
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/google')!.body, false)

      // 2d. Existing second tab that already had stale active state before Tab 1 logged out:
      // Simulate Tab 2 with pre-logout memory, while cookie jar has `_d4u_attr_iso=1` from Tab 1.
      memCookies.jar.delete(ATTR_ISO_COOKIE_NAME)
      captureAttribution({ pathname: '/shop', search: '?utm_source=fb&ad_id=ad_tab2', origin: 'https://www.365d4u.com' })
      // Now Tab 1 logs out by setting `_d4u_attr_iso=1` directly in shared cookies (Tab 2 memory untouched!)
      memCookies.jar.set(ATTR_ISO_COOKIE_NAME, '1')
      assert.equal(getBindableAnonymousIdForAuth(), undefined)
      calls.length = 0
      await verifyAccountOtp({ email: 'tab2@example.com', code: '444555' }, makeAuthFetch('cus_tab2'))
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/otp/verify')!.body, false)

      // 2e. Restricted storage (cookie & sessionStorage throw) -> auth still succeeds, omits anonymous_id
      installBrowser({ throwStorage: true })
      calls.length = 0
      await verifyAccountOtp({ email: 'restricted@example.com', code: '555666' }, makeAuthFetch('cus_restricted'))
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/otp/verify')!.body, false)
      await loginWithGoogleIdToken({ id_token: 'tok_restricted' }, makeAuthFetch('cus_restricted'))
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/google')!.body, false)
      installBrowser({ throwStorage: false })

      // 3. Fresh post-logout campaign C arrives -> rotates anonymous_id, writes `_d4u_bind`, clears `_d4u_attr_iso`
      const capC = captureAttribution({
        pathname: '/shop',
        search: '?utm_source=tiktok&ad_id=ad_reg_C',
        origin: 'https://www.365d4u.com',
      })
      const aidC = capC.snapshot.anonymous_id!
      assert.ok(aidC)
      assert.notEqual(aidC, aidA)
      assert.equal(memCookies.jar.has(ATTR_ISO_COOKIE_NAME), false)
      assert.equal(memCookies.jar.get(BIND_COOKIE_NAME), aidC)

      calls.length = 0
      await loginWithGoogleIdToken({ id_token: 'google_tok_carol' }, makeAuthFetch('cus_carol'))
      assert.equal(calls.find((c) => c.url === '/account/api/auth/google')?.body.anonymous_id, aidC)

      // 3b. P1-A5 R2 Scenario 1 (Two-round rotation):
      // Tab A holds postLogoutSnapshot=X; Tab B logs out and rotates shared `_d4u_bind`/`_d4u_aid` to Y.
      // New Tab C sees Y, while Tab A MUST NOT send stale X on OTP or Google login!
      const staleAidX = aidC
      const rotatedAidY = 'aid_tabB_rotated_Y_9999'
      memCookies.jar.set(AID_COOKIE_NAME, rotatedAidY)
      memCookies.jar.set(BIND_COOKIE_NAME, rotatedAidY)
      memCookies.jar.delete(ATTR_ISO_COOKIE_NAME)

      // Tab A still has stale local postLogoutSnapshot = staleAidX -> mismatch -> MUST NOT send X!
      calls.length = 0
      await verifyAccountOtp({ email: 'tabA_stale@example.com', code: '777888' }, makeAuthFetch('cus_tabA'))
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/otp/verify')!.body, false)

      // Reset Tab A memory/sessionStorage to simulate brand-new Tab C -> Tab C cleanly sees Y!
      resetAttributionSyncCacheForTests()
      sessionStore.clear()
      assert.equal(getBindableAnonymousIdForAuth(), rotatedAidY)

      // 3c. P1-A5 R2 Scenario 2 (Hot memory + subsequent cookie/sessionStorage read throws):
      // Warm Tab A memory with Y, another tab logs out, then Tab A storage reads throw -> MUST NOT fall back to hot Y!
      captureAttribution({ pathname: '/shop', search: '', origin: 'https://www.365d4u.com' })
      memCookies.jar.delete(BIND_COOKIE_NAME)
      memCookies.jar.set(ATTR_ISO_COOKIE_NAME, '1')
      installBrowser({ throwStorage: true })
      calls.length = 0
      await verifyAccountOtp({ email: 'hot_throw@example.com', code: '888999' }, makeAuthFetch('cus_hot'))
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/otp/verify')!.body, false)
      await loginWithGoogleIdToken({ id_token: 'tok_hot_throw' }, makeAuthFetch('cus_hot'))
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/google')!.body, false)
      installBrowser({ throwStorage: false })

      // 3d. P1-A5 R3 Scenarios (90-day attribution, isolation & bind cookies expire while 400-day `_d4u_aid=X` remains):
      // Verify ALL 4 rows across OTP, Google, AND post-login attribution sync:
      // (1) Direct login after 90d expiry -> omit X, 0 bind sync
      resetAttributionSyncCacheForTests()
      sessionStore.clear()
      memCookies.jar.clear()
      memCookies.jar.set(AID_COOKIE_NAME, staleAidX) // 400-day cookie still alive; 90-day cookies expired!
      assert.equal(getBindableAnonymousIdForAuth(), undefined)

      calls.length = 0
      await verifyAccountOtp(
        { email: 'expired90@example.com', code: '121212', anonymous_id: staleAidX },
        makeAuthFetch('cus_exp90_1')
      )
      await new Promise((r) => setTimeout(r, 10))
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/otp/verify')!.body, false)
      assert.equal(calls.filter((c) => c.url === '/account/api/tracking/attribution').length, 0)

      calls.length = 0
      await loginWithGoogleIdToken(
        { id_token: 'tok_exp90_1', anonymous_id: staleAidX },
        makeAuthFetch('cus_exp90_1b')
      )
      await new Promise((r) => setTimeout(r, 10))
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/google')!.body, false)
      assert.equal(calls.filter((c) => c.url === '/account/api/tracking/attribution').length, 0)

      // (2) Visit plain `/shop` (no new campaign) via real `processDocumentNavigation`, then implicit OTP & Google login ->
      // MUST NOT re-mint `_d4u_bind` for old X; OTP, Google, & post-login sync MUST omit X!
      resetAttributionSyncCacheForTests()
      sessionStore.clear()
      memCookies.jar.clear()
      memCookies.jar.set(AID_COOKIE_NAME, staleAidX)
      processDocumentNavigation(
        { pathname: '/shop', search: '', origin: 'https://www.365d4u.com' },
        createDocumentNavigationState()
      )
      assert.equal(memCookies.jar.has(BIND_COOKIE_NAME), false, 'Plain /shop visit MUST NOT re-grant _d4u_bind for expired X')
      assert.equal(getBindableAnonymousIdForAuth(), undefined)

      calls.length = 0
      await verifyAccountOtp({ email: 'exp90_shop@example.com', code: '131313' }, makeAuthFetch('cus_exp90_2'))
      await new Promise((r) => setTimeout(r, 10))
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/otp/verify')!.body, false)
      assert.equal(calls.filter((c) => c.url === '/account/api/tracking/attribution').length, 0)

      calls.length = 0
      await loginWithGoogleIdToken({ id_token: 'tok_exp90_2' }, makeAuthFetch('cus_exp90_2b'))
      await new Promise((r) => setTimeout(r, 10))
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/google')!.body, false)
      assert.equal(calls.filter((c) => c.url === '/account/api/tracking/attribution').length, 0)

      // (3) Visit plain `/shop` via `processDocumentNavigation`, then explicit `anonymous_id: X` -> MUST still omit X!
      calls.length = 0
      await verifyAccountOtp(
        { email: 'exp90_shop_exp@example.com', code: '141414', anonymous_id: staleAidX },
        makeAuthFetch('cus_exp90_3')
      )
      await new Promise((r) => setTimeout(r, 10))
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/otp/verify')!.body, false)
      assert.equal(calls.filter((c) => c.url === '/account/api/tracking/attribution').length, 0)

      calls.length = 0
      await loginWithGoogleIdToken(
        { id_token: 'tok_exp90_3', anonymous_id: staleAidX },
        makeAuthFetch('cus_exp90_3b')
      )
      await new Promise((r) => setTimeout(r, 10))
      assert.equal('anonymous_id' in calls.find((c) => c.url === '/account/api/auth/google')!.body, false)
      assert.equal(calls.filter((c) => c.url === '/account/api/tracking/attribution').length, 0)

      // (4) Visit `/shop?utm_source=new` via `processDocumentNavigation` -> rotates to fresh Y !== X,
      // writes `_d4u_aid=Y` and `_d4u_bind=Y`; OTP, Google, AND post-login attribution sync ALL use fresh Y (NEVER old X)!
      resetAttributionSyncCacheForTests()
      sessionStore.clear()
      memCookies.jar.clear()
      memCookies.jar.set(AID_COOKIE_NAME, staleAidX)
      processDocumentNavigation(
        {
          pathname: '/shop',
          search: '?utm_source=new',
          origin: 'https://www.365d4u.com',
          fetchImpl: makeAuthFetch('session_new'),
        },
        createDocumentNavigationState()
      )
      const freshAidY = memCookies.jar.get(BIND_COOKIE_NAME)
      assert.ok(freshAidY, 'New campaign arrival must mint fresh _d4u_bind=Y')
      assert.notEqual(freshAidY, staleAidX, 'Fresh Y MUST differ from expired old X')
      assert.equal(memCookies.jar.get(AID_COOKIE_NAME), freshAidY, '_d4u_aid must rotate to fresh Y')
      assert.equal(getBindableAnonymousIdForAuth(), freshAidY)

      calls.length = 0
      await verifyAccountOtp({ email: 'exp90_new@example.com', code: '151515' }, makeAuthFetch('cus_exp90_4'))
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(calls.find((c) => c.url === '/account/api/auth/otp/verify')!.body.anonymous_id, freshAidY)
      const sync4 = calls.find((c) => c.url === '/account/api/tracking/attribution')
      assert.ok(sync4)
      assert.equal(sync4.body.anonymous_id, freshAidY)
      assert.notEqual(sync4.body.anonymous_id, staleAidX)

      calls.length = 0
      await loginWithGoogleIdToken({ id_token: 'tok_exp90_4' }, makeAuthFetch('cus_exp90_4'))
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(calls.find((c) => c.url === '/account/api/auth/google')!.body.anonymous_id, freshAidY)
    } finally {
      if (origWindow) Object.defineProperty(globalThis, 'window', origWindow)
      else delete (globalThis as Record<string, unknown>).window
      if (origDocument) Object.defineProperty(globalThis, 'document', origDocument)
      else delete (globalThis as Record<string, unknown>).document
    }

    // 4. P2-A11: Unified anonymous_id validation (raw value handed directly to shared `trackingId`, no pre-trim!)
    assert.equal(isValidAnonymousId('aid_123'), true) // 7 chars
    assert.equal(isValidAnonymousId('a'.repeat(129)), true) // 129 chars
    assert.equal(isValidAnonymousId('a'.repeat(200)), true) // 200 chars boundary
    assert.equal(isValidAnonymousId('a'.repeat(201)), false) // > 200 chars rejected
    assert.equal(parseAnonymousId('a'.repeat(200) + ' '), null) // 200 chars + space = 201 -> rejected before trim!
    assert.equal(parseAnonymousId('\tfixture'), null) // leading control tab -> rejected before trim!
    assert.equal(parseAnonymousId(' fixture '), 'fixture') // matches shared contract `trackingId` 1:1
    assert.equal(isValidAnonymousId(' fixture '), false) // persisted cookie IDs must already be normalized
    assert.equal(parseAnonymousId(''), null)
    assert.equal(parseAnonymousId(12345), null)
    assert.equal(parseAnonymousId('bad@email.com'), null)
    assert.equal(parseAnonymousId('sk_live_1234567890abcdef'), null)

    // BFF routes forward valid boundary lengths (7, 129, 200) and silently drop invalid types/lengths without blocking auth
    assert.ok(GOOGLE_AUTH_ALLOWED_FIELDS.includes('anonymous_id'))
    const otpRouteSrc = readFileSync(
      join(WEB_ROOT, 'src/app/account/api/auth/otp/verify/route.ts'),
      'utf8'
    )
    assert.match(otpRouteSrc, /['"]anonymous_id['"]/)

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

    for (const validAid of ['aid_123', 'a'.repeat(129), 'b'.repeat(200)]) {
      const req = new Request('https://www.365d4u.com/account/api/auth/google', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_token: 'google_tok_1', anonymous_id: validAid }),
      })
      const res = await handleBffGoogleLogin(req, { env: bffEnv, fetchImpl: mockUpstreamFetch })
      assert.equal(res.status, 200)
      assert.equal(upstreamBodies[upstreamBodies.length - 1].anonymous_id, validAid)
    }

    for (const invalidAid of [
      '',
      '   ',
      'a'.repeat(200) + ' ',
      '\tfixture',
      'c'.repeat(201),
      99999,
      null,
      { bad: 1 },
      'bad@email.com',
      'sk_live_secret123456',
    ]) {
      const otpReq = new Request('https://www.365d4u.com/account/api/auth/otp/verify', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'test@example.com', code: '123456', anonymous_id: invalidAid }),
      })
      const otpRes = await handlePublicAuthIssue(
        otpReq,
        '/store/account/auth/otp/verify',
        ['email', 'code', 'anonymous_id'],
        { env: bffEnv, fetchImpl: mockUpstreamFetch }
      )
      assert.equal(otpRes.status, 200, `Invalid anonymous_id ${JSON.stringify(invalidAid)} must NOT block OTP login`)
      assert.equal('anonymous_id' in upstreamBodies[upstreamBodies.length - 1], false)

      const googleReq = new Request('https://www.365d4u.com/account/api/auth/google', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_token: 'google_tok_1', anonymous_id: invalidAid }),
      })
      const googleRes = await handleBffGoogleLogin(googleReq, {
        env: bffEnv,
        fetchImpl: mockUpstreamFetch,
      })
      assert.equal(googleRes.status, 200, `Invalid anonymous_id ${JSON.stringify(invalidAid)} must NOT block Google login`)
      assert.equal('anonymous_id' in upstreamBodies[upstreamBodies.length - 1], false)
    }
  })

  it('P1-A8 + P2-A8 + P1-A4: validates intentionally narrowed incremental edge CSP contract (omitting broad *.google.com by least-privilege), next.config.ts security headers, and GA4 Enhanced Measurement rollout docs', async () => {
    // 1. Intentionally narrowed least-privilege incremental GA4 & Clarity CSP origins
    // (broad `*.google.com` is omitted here and only added in edge base CSP if Signals/regional probing is enabled)
    assert.deepEqual(GA4_CSP_ALLOWLIST, {
      scriptSrc: ['https://www.googletagmanager.com'],
      connectSrc: [
        'https://www.google-analytics.com',
        'https://*.google-analytics.com',
        'https://*.analytics.google.com',
        'https://www.googletagmanager.com',
      ],
      imgSrc: [
        'https://www.google-analytics.com',
        'https://*.google-analytics.com',
        'https://www.googletagmanager.com',
      ],
    })
    assert.deepEqual(CLARITY_CSP_ALLOWLIST, {
      scriptSrc: ['https://www.clarity.ms', 'https://scripts.clarity.ms'],
      connectSrc: ['https://www.clarity.ms', 'https://*.clarity.ms'],
      imgSrc: ['https://c.clarity.ms'],
    })

    for (const entry of [
      ...ANALYTICS_CSP_DIRECTIVES.scriptSrc,
      ...ANALYTICS_CSP_DIRECTIVES.connectSrc,
      ...ANALYTICS_CSP_DIRECTIVES.imgSrc,
    ]) {
      assert.notEqual(entry.trim(), '*')
      assert.match(entry, /^https:\/\//)
      assert.equal(entry.includes('bing.com'), false)
    }

    // 2. Dynamic edge CSP builder returns EMPTY sets when adapters are disabled or given invalid placeholders
    assert.deepEqual(buildAnalyticsCspDirectives({}), {
      scriptSrc: [],
      connectSrc: [],
      imgSrc: [],
    })
    assert.deepEqual(
      buildAnalyticsCspDirectives({
        NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G---',
        NEXT_PUBLIC_CLARITY_PROJECT_ID: '----',
      }),
      { scriptSrc: [], connectSrc: [], imgSrc: [] }
    )
    assert.deepEqual(
      buildAnalyticsCspDirectives({ NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-TEST9988' }),
      {
        scriptSrc: [...GA4_CSP_ALLOWLIST.scriptSrc],
        connectSrc: [...GA4_CSP_ALLOWLIST.connectSrc],
        imgSrc: [...GA4_CSP_ALLOWLIST.imgSrc],
      }
    )
    assert.deepEqual(
      buildAnalyticsCspDirectives({ NEXT_PUBLIC_CLARITY_PROJECT_ID: 'm9k8p7q6r5' }),
      {
        scriptSrc: [...CLARITY_CSP_ALLOWLIST.scriptSrc],
        connectSrc: [...CLARITY_CSP_ALLOWLIST.connectSrc],
        imgSrc: [...CLARITY_CSP_ALLOWLIST.imgSrc],
      }
    )
    assert.deepEqual(
      buildAnalyticsCspDirectives({
        NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-TEST9988',
        NEXT_PUBLIC_CLARITY_PROJECT_ID: 'm9k8p7q6r5',
      }),
      ANALYTICS_CSP_DIRECTIVES
    )

    // 3. next.config.ts delegates global CSP to edge layer (0 conflicting Next CSP headers)
    // and strictly preserves /pay/* no-referrer, /account/login GIS headers, and /share-collection headers
    const rules = await nextConfig.headers!()
    const bySource = new Map(
      rules.map((r) => [r.source, new Map(r.headers.map((h) => [h.key, h.value]))])
    )
    // Item 445 & Landing V1 isolate only the preview routes. The edge still owns global CSP.
    const landingCsp = buildLandingPreviewCsp()
    const previewCsp = buildStorefrontPreviewCsp(resolveAllowedPreviewParentOrigins())
    assert.deepEqual(
      rules.flatMap(r => r.headers.filter(h => h.key.toLowerCase() === 'content-security-policy')
        .map(h => [r.source, h.value])),
      [['/preview/landing', landingCsp], ['/preview/landing/:path*', landingCsp],
        ['/preview/category', landingCsp], ['/preview/category/:path*', landingCsp],
        ['/account/preview-orders', previewCsp], ['/account/preview-orders/:path*', previewCsp],
        ['/account/preview-orders/:view/api/chat-history/media', "default-src 'none'; media-src 'self'; sandbox"]]
    )
    for (const paySource of ['/pay', '/pay/:path*', '/payit/:path*', '/checkout/order-pay/:path*']) {
      const hdrs = bySource.get(paySource)
      assert.ok(hdrs, `Missing header rule for ${paySource}`)
      assert.equal(hdrs.get('Referrer-Policy'), 'no-referrer')
      assert.equal(hdrs.get('Cache-Control'), 'private, no-store')
      assert.equal(hdrs.get('X-Content-Type-Options'), 'nosniff')
      assert.equal(hdrs.get('X-Robots-Tag'), 'noindex, nofollow')
    }
    assert.equal(bySource.get('/account/login')?.get('Referrer-Policy'), 'no-referrer-when-downgrade')
    assert.equal(bySource.get('/account/login')?.get('Cross-Origin-Opener-Policy'), 'same-origin-allow-popups')
    assert.equal(bySource.get('/share-collection')?.get('Referrer-Policy'), 'no-referrer')
    assert.equal(bySource.get('/share-collection')?.get('X-Robots-Tag'), 'noindex, nofollow')

    // 4. .env.example and ga4.ts document default-off values AND GA4 Enhanced Measurement checklist (P1-A4)
    const envExample = readFileSync(join(WEB_ROOT, '.env.example'), 'utf8')
    assert.match(envExample, /^NEXT_PUBLIC_GA4_MEASUREMENT_ID=\s*$/m)
    assert.match(envExample, /^NEXT_PUBLIC_GA4_DEBUG_MODE=false\s*$/m)
    assert.match(envExample, /^NEXT_PUBLIC_CLARITY_PROJECT_ID=\s*$/m)
    assert.match(envExample, /Page changes based on browser history events/)
    assert.match(envExample, /Enhanced Measurement/)
    assert.equal(envExample.includes('NEXT_PUBLIC_CLARITY_ALLOW_SENSITIVE_ROUTES'), false)

    const ga4Src = readFileSync(join(WEB_ROOT, 'src/lib/tracking/ga4.ts'), 'utf8')
    assert.match(ga4Src, /Page changes based on browser history events/)
  })
})
