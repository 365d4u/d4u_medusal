import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  REVALIDATE_INTERNAL_HEADERS,
  handleInternalRevalidatePost,
  isAllowedRevalidateTag,
} from '../src/lib/revalidate-internal.ts'
import {
  CLARITY_CSP_ALLOWLIST,
  GA4_CSP_ALLOWLIST,
  GOOGLE_ADS_CSP_ALLOWLIST,
  GTM_CSP_ALLOWLIST,
  PINTEREST_CSP_ALLOWLIST,
  PINTEREST_SCRIPT_URL,
  TIKTOK_CSP_ALLOWLIST,
  buildAnalyticsCspDirectives,
  buildStoreTrackingEventPayload,
  captureAttribution,
  createClarityAdapter,
  createEmptyStoreTrackingPublicConfig,
  createGa4Adapter,
  createGoogleAdsTagAdapter,
  createGtmRestrictedAdapter,
  createMetaPixelAdapter,
  createPinterestTagAdapter,
  createTikTokPixelAdapter,
  enforcePrivacyNavigationBoundary,
  fetchStoreTrackingConfig,
  handleStoreTrackingConfigGet,
  isGtmRestrictedBlockedPath,
  mapWebEventToGoogleAds,
  mapWebEventToPinterest,
  parseStoreTrackingEvent,
  resetClarityRuntimeForTests,
  resetGa4RuntimeForTests,
  resetGoogleAdsRuntimeForTests,
  resetGtmRestrictedRuntimeForTests,
  resetMetaPixelStateForTests,
  resetPinterestRuntimeForTests,
  resetRuntimeTrackingConfigForTests,
  resetTikTokRuntimeForTests,
  sanitizeSiteVerifications,
  setRuntimeTrackingConfig,
  setTrackingAdaptersForTests,
  track,
  trackConfirmedPurchases,
  trackPageView,
} from '../src/lib/tracking/index.ts'

function createCookieJar() {
  const values = new Map<string, string>()
  return {
    values,
    isSecureContext: () => true,
    readCookieHeader: () =>
      Array.from(values, ([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; '),
    writeCookie(cookie: string) {
      const [key, value] = cookie.split(';')[0].split('=')
      if (/Max-Age=0\b/i.test(cookie)) values.delete(key)
      else values.set(key, decodeURIComponent(value))
    },
  }
}

function createFakeDom(pathname = '/', search = '') {
  const scripts: Array<{ src: string; attrs: Record<string, string>; referrerPolicy: string }> = []
  const location = {
    origin: 'https://www.365d4u.com',
    href: `https://www.365d4u.com${pathname}${search}`,
    pathname,
    search,
    hash: '',
    replaced: '' as string,
    replace(url: string) {
      this.replaced = url
    },
  }
  const storage = new Map<string, string>()
  const fakeStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v)
    },
    removeItem: (k: string) => {
      storage.delete(k)
    },
    clear: () => storage.clear(),
    key: () => null,
    length: 0,
  } as Storage
  const doc = {
    referrer: '',
    title: '365D4U Store',
    cookie: '',
    querySelector(selector: string) {
      return (
        scripts.find((s) => {
          if (selector.includes('src^=')) {
            const m = /src\^="([^"]+)"/.exec(selector)
            return m ? s.src.startsWith(m[1]) : false
          }
          return Object.entries(s.attrs).some(
            ([k, v]) => selector === `script[${k}="${v}"]` || selector === `script[${k}]`
          )
        }) ?? null
      )
    },
    querySelectorAll() {
      return []
    },
    createElement(tag: string) {
      assert.equal(tag, 'script')
      const el = {
        async: false,
        referrerPolicy: '',
        src: '',
        attrs: {} as Record<string, string>,
        setAttribute(k: string, v: string) {
          this.attrs[k] = v
        },
      }
      return el
    },
    head: {
      appendChild(node: { src: string; attrs: Record<string, string>; referrerPolicy: string }) {
        scripts.push(node)
        return node
      },
    },
  } as unknown as Document
  const win = {
    location,
    localStorage: fakeStorage,
    sessionStorage: fakeStorage,
  } as Record<string, unknown>
  return { win, doc, scripts, location, storage }
}

beforeEach(() => {
  resetRuntimeTrackingConfigForTests()
  resetPinterestRuntimeForTests()
  resetGoogleAdsRuntimeForTests()
  resetTikTokRuntimeForTests()
  resetGtmRestrictedRuntimeForTests()
  resetMetaPixelStateForTests()
  resetGa4RuntimeForTests()
  resetClarityRuntimeForTests()
  delete process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID
  delete process.env.NEXT_PUBLIC_META_PIXEL_ID
  delete process.env.NEXT_PUBLIC_PINTEREST_TAG_ID
  delete process.env.NEXT_PUBLIC_GOOGLE_ADS_CONVERSION_ID
  delete process.env.NEXT_PUBLIC_TIKTOK_PIXEL_ID
  delete process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID
  delete process.env.NEXT_PUBLIC_GTM_CONTAINER_ID
})

test('Attribution captures epik (URL + _epik cookie fallback), platform, ad_account_id, ad_id & numeric utm_content fallback', () => {
  const cookies = createCookieJar()
  const urlCaptured = captureAttribution({
    pathname: '/shop',
    search:
      '?utm_source=pinterest&epik=dj0yJnU9cGluX2NsaWNrXzEyMzQ1&platform=pinterest&ad_account_id=549761234567&utm_content=9876543210123456',
    cookies,
  })

  assert.equal(urlCaptured.hasCampaignSignal, true)
  assert.equal(urlCaptured.snapshot.last_touch?.epik, 'dj0yJnU9cGluX2NsaWNrXzEyMzQ1')
  assert.equal(urlCaptured.snapshot.last_touch?.platform, 'pinterest')
  assert.equal(urlCaptured.snapshot.last_touch?.ad_account_id, '549761234567')
  // Numeric utm_content auto-populates ad_id when explicit ad_id is absent
  assert.equal(urlCaptured.snapshot.last_touch?.ad_id, '9876543210123456')

  // Verify persisted into _d4u_attr and forwarded via buildStoreTrackingEventPayload
  assert.ok(cookies.values.get('_d4u_attr')?.includes('dj0yJnU9cGluX2NsaWNrXzEyMzQ1'))
  const { win, doc } = createFakeDom('/product/ring')
  Object.assign(globalThis, { window: win, document: doc })
  setTrackingAdaptersForTests([])
  const dispatched = track(
    {
      event_name: 'view_item',
      items: [{ item_id: 'var_001', quantity: 1, price_cents: 19900 }],
      metadata: { product_id: 'prod_001', page_type: 'pdp_standard' },
      currency: 'USD',
      value_cents: 19900,
    },
    { attributionSnapshot: urlCaptured.snapshot }
  )!
  const wire = parseStoreTrackingEvent(buildStoreTrackingEventPayload(dispatched))
  assert.equal(wire.attribution.last_touch?.epik, 'dj0yJnU9cGluX2NsaWNrXzEyMzQ1')
  assert.equal(wire.attribution.last_touch?.platform, 'pinterest')
  assert.equal(wire.attribution.last_touch?.ad_account_id, '549761234567')
  assert.equal(wire.attribution.last_touch?.ad_id, '9876543210123456')

  // Fallback to _epik cookie when URL has no epik param
  const cookies2 = createCookieJar()
  cookies2.values.set('_epik', 'dj0yJnU9Y29va2llX2VwaWtfOTk')
  const cookieFallback = captureAttribution({
    pathname: '/shop',
    search: '?utm_source=pinterest&ad_id=11223344',
    cookies: cookies2,
  })
  assert.equal(cookieFallback.snapshot.last_touch?.epik, 'dj0yJnU9Y29va2llX2VwaWtfOTk')
  assert.equal(cookieFallback.snapshot.last_touch?.ad_id, '11223344')
})

test('GtmRestrictedAdapter hard-blocks checkout/pay/payit/account/auth/preview/invoices/payment-cards/share-collection/track even when enabled', () => {
  const blockedPaths = [
    '/checkout',
    '/checkout/success',
    '/pay/secret-token-123',
    '/payit/card-token',
    '/account',
    '/account/orders',
    '/auth/callback',
    '/reset-password',
    '/preview/landing',
    '/account/preview-orders/view1',
    '/invoices/inv_123',
    '/payment-cards/pc_123',
    '/share-collection/abc',
    '/track/order_123',
    '/%70ay/encoded-token',
  ]

  for (const blocked of blockedPaths) {
    assert.equal(isGtmRestrictedBlockedPath(blocked), true, `Expected blocked: ${blocked}`)
    const { win, doc, scripts } = createFakeDom(blocked)
    Object.assign(globalThis, { window: win, document: doc })
    const gtm = createGtmRestrictedAdapter(
      { enabled: true, containerId: 'GTM-TEST1234' },
      { getWindow: () => win, getDocument: () => doc }
    )
    assert.equal(gtm.isEnabled(), true)
    gtm.track({
      event_id: 'web_gtm_block_' + blocked.replace(/[^a-z0-9]/gi, '_'),
      event_name: 'page_view',
      event_time: new Date().toISOString(),
      source: 'web',
      items: [],
      attribution: {},
      metadata: { page_type: 'content' },
      properties: { path: blocked },
    })
    assert.equal(scripts.length, 0, `GTM injected script on blocked route: ${blocked}`)
    assert.equal(win.dataLayer, undefined, `GTM touched dataLayer on blocked route: ${blocked}`)
  }

  // Allowed public page loads GTM and pushes to dataLayer
  const pub = createFakeDom('/product/gold-chain')
  Object.assign(globalThis, { window: pub.win, document: pub.doc })
  const gtmPublic = createGtmRestrictedAdapter(
    { enabled: true, containerId: 'GTM-TEST1234' },
    { getWindow: () => pub.win, getDocument: () => pub.doc }
  )
  gtmPublic.track({
    event_id: 'web_gtm_pub_1',
    event_name: 'page_view',
    event_time: new Date().toISOString(),
    source: 'web',
    items: [],
    attribution: {},
    metadata: { page_type: 'pdp' },
    properties: { path: '/product/gold-chain' },
  })
  assert.equal(pub.scripts.length, 1)
  assert.equal(pub.scripts[0].src, 'https://www.googletagmanager.com/gtm.js?id=GTM-TEST1234')
  assert.equal(pub.scripts[0].referrerPolicy, 'no-referrer')
  assert.ok(Array.isArray(pub.win.dataLayer) && pub.win.dataLayer.length >= 2)

  // Navigating from GTM-active public page into /checkout triggers hard privacy boundary reload
  pub.location.href = 'https://www.365d4u.com/checkout'
  pub.location.pathname = '/checkout'
  const reloaded = enforcePrivacyNavigationBoundary('/checkout', '', {
    win: pub.win as never,
    doc: pub.doc,
  })
  assert.equal(reloaded, true)
  assert.equal(pub.location.replaced, 'https://www.365d4u.com/checkout')
})

test('PinterestTagAdapter maps events (begin_checkout omits value), deduplicates purchases, and stays silent on preview/payment routes', () => {
  // Pure mapping assertions
  assert.deepEqual(
    mapWebEventToPinterest({
      event_id: 'web_pv_1',
      event_name: 'page_view',
      items: [],
      metadata: {},
      properties: {},
    }),
    { event: 'pagevisit', data: { event_id: 'web_pv_1' } }
  )
  assert.equal(
    mapWebEventToPinterest({
      event_id: 'web_vi_1',
      event_name: 'view_item',
      items: [{ item_id: 'var_1', quantity: 1, price_cents: 5000 }],
      metadata: { product_id: 'prod_1' },
      properties: {},
      currency: 'USD',
      value_cents: 5000,
    })?.event,
    'pagevisit'
  )
  assert.deepEqual(
    mapWebEventToPinterest({
      event_id: 'web_s_1',
      event_name: 'search',
      items: [],
      metadata: { search_term: 'cuban chain' },
      properties: {},
    }),
    { event: 'search', data: { event_id: 'web_s_1', search_query: 'cuban chain' } }
  )
  assert.equal(
    mapWebEventToPinterest({
      event_id: 'web_atc_1',
      event_name: 'add_to_cart',
      items: [{ item_id: 'var_1', quantity: 2, price_cents: 12000 }],
      metadata: {},
      properties: {},
      currency: 'USD',
      value_cents: 24000,
    })?.event,
    'addtocart'
  )
  const beginCheckout = mapWebEventToPinterest({
    event_id: 'web_bc_1',
    event_name: 'begin_checkout',
    items: [{ item_id: 'var_1', quantity: 2, price_cents: 12000 }],
    metadata: {},
    properties: {},
    currency: 'USD',
    value_cents: 24000,
  })!
  assert.equal(beginCheckout.event, 'checkout')
  assert.equal('value' in beginCheckout.data, false)
  assert.equal('currency' in beginCheckout.data, false)

  assert.deepEqual(
    mapWebEventToPinterest({
      event_id: 'web_lead_1',
      event_name: 'contact',
      items: [],
      metadata: { channel: 'whatsapp', placement: 'pdp_custom_cta' },
      properties: {},
    }),
    { event: 'lead', data: { event_id: 'web_lead_1', lead_type: 'whatsapp' } }
  )
  assert.deepEqual(
    mapWebEventToPinterest({
      event_id: 'cust_reg_1',
      event_name: 'complete_registration',
    }),
    { event: 'signup', data: { event_id: 'cust_reg_1' } }
  )

  // Runtime config enables Pinterest on public pages
  const cfg = createEmptyStoreTrackingPublicConfig()
  cfg.version = 2
  cfg.channels.pinterest = { enabled: true, tag_id: '2612345678901', enhanced_match_enabled: true }
  setRuntimeTrackingConfig(cfg)

  // Preview route => zero script injection, zero calls
  const preview = createFakeDom('/preview/landing')
  Object.assign(globalThis, { window: preview.win, document: preview.doc })
  const pinAdapter = createPinterestTagAdapter()
  setTrackingAdaptersForTests([pinAdapter])
  trackPageView({ pathname: '/preview/landing', navigationId: 'prev_1' })
  assert.equal(preview.scripts.length, 0)
  assert.equal(preview.win.pintrk, undefined)

  // Public storefront => loads https://s.pinimg.com/ct/core.js and fires pintrk
  const pub = createFakeDom('/product/ring')
  Object.assign(globalThis, { window: pub.win, document: pub.doc })
  trackPageView({ pathname: '/product/ring', navigationId: 'pub_pin_1' })
  assert.equal(pub.scripts.length, 1)
  assert.equal(pub.scripts[0].src, PINTEREST_SCRIPT_URL)
  const pintrk = pub.win.pintrk as { queue: unknown[][] }
  assert.ok(pintrk.queue.some((c) => c[0] === 'load' && c[1] === '2612345678901'))
  assert.ok(pintrk.queue.some((c) => c[0] === 'track' && c[1] === 'pagevisit'))

  // Confirmed purchase on /checkout/success fires checkout with receipt event_id once (deduped)
  const success = createFakeDom('/checkout/success')
  Object.assign(globalThis, { window: success.win, document: success.doc })
  const signals = [
    { event_id: 'std_pay_ord_001', currency: 'USD', value_cents: 45000, content_ids: ['var_ring'] },
  ]
  trackConfirmedPurchases(signals, false)
  trackConfirmedPurchases(signals, false)
  const successPintrk = success.win.pintrk as { queue: unknown[][] }
  const checkoutCalls = successPintrk.queue.filter(
    (c) => c[0] === 'track' && c[1] === 'checkout'
  )
  assert.equal(checkoutCalls.length, 1)
  assert.deepEqual(checkoutCalls[0][2], {
    event_id: 'std_pay_ord_001',
    value: 450,
    currency: 'USD',
    order_quantity: 1,
    line_items: [{ product_id: 'var_ring', product_quantity: 1 }],
  })
})

test('GoogleAdsTagAdapter reuses gtag.js, sets enhanced conversions, maps labels, and stays silent on preview routes', () => {
  const mapped = mapWebEventToGoogleAds(
    {
      event_id: 'web_atc_gads_1',
      event_name: 'add_to_cart',
      currency: 'USD',
      value_cents: 19900,
      metadata: {},
    },
    { conversionId: 'AW-1234567890', labels: { add_to_cart: 'AbCdEf123' } }
  )
  assert.deepEqual(mapped, {
    send_to: 'AW-1234567890/AbCdEf123',
    event_id: 'web_atc_gads_1',
    transaction_id: 'web_atc_gads_1',
    currency: 'USD',
    value: 199,
  })

  const cfg = createEmptyStoreTrackingPublicConfig()
  cfg.version = 3
  cfg.channels.google_ads = {
    enabled: true,
    conversion_id: 'AW-1234567890',
    enhanced_conversions_enabled: true,
    labels: { purchase: 'PurLbl1', lead: 'LeadLbl1' },
  }
  setRuntimeTrackingConfig(cfg)

  // Preview route: zero network scripts or gtag calls
  const preview = createFakeDom('/account/preview-orders/view1')
  Object.assign(globalThis, { window: preview.win, document: preview.doc })
  const gads = createGoogleAdsTagAdapter()
  setTrackingAdaptersForTests([gads])
  track({
    event_name: 'contact',
    metadata: { channel: 'whatsapp', placement: 'pdp_custom_cta' },
  })
  assert.equal(preview.scripts.length, 0)
  assert.equal(preview.win.gtag, undefined)

  // When GA4 already loaded gtag.js, GoogleAds reuses it without injecting a 2nd script
  const pub = createFakeDom('/checkout/success')
  const gtagCalls: unknown[][] = []
  pub.win.gtag = (...args: unknown[]) => {
    gtagCalls.push(args)
  }
  Object.assign(globalThis, { window: pub.win, document: pub.doc })
  trackConfirmedPurchases(
    [{ event_id: 'std_pay_gads_99', currency: 'USD', value_cents: 32500, content_ids: ['var_1'] }],
    false
  )
  assert.equal(pub.scripts.length, 0)
  assert.ok(
    gtagCalls.some(
      (c) =>
        c[0] === 'config' &&
        c[1] === 'AW-1234567890' &&
        (c[2] as Record<string, unknown>)?.allow_enhanced_conversions === true
    )
  )
  assert.ok(
    gtagCalls.some(
      (c) =>
        c[0] === 'event' &&
        c[1] === 'conversion' &&
        (c[2] as Record<string, unknown>)?.send_to === 'AW-1234567890/PurLbl1' &&
        (c[2] as Record<string, unknown>)?.transaction_id === 'std_pay_gads_99' &&
        (c[2] as Record<string, unknown>)?.value === 325
    )
  )
})

test('TikTokPixelAdapter loads official script on public pages and blocks sensitive/preview routes', () => {
  const cfg = createEmptyStoreTrackingPublicConfig()
  cfg.channels.tiktok = { enabled: true, pixel_id: 'C1234567890ABC' }
  setRuntimeTrackingConfig(cfg)

  const pub = createFakeDom('/shop')
  Object.assign(globalThis, { window: pub.win, document: pub.doc })
  const tt = createTikTokPixelAdapter()
  setTrackingAdaptersForTests([tt])
  track({
    event_name: 'add_to_cart',
    items: [{ item_id: 'var_tt_1', quantity: 1, price_cents: 9900 }],
    currency: 'USD',
    value_cents: 9900,
  })
  assert.equal(pub.scripts.length, 1)
  assert.equal(
    pub.scripts[0].src,
    'https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=C1234567890ABC&lib=ttq'
  )
  const queue = (pub.win.ttq as { _i: Record<string, unknown[][]> })._i['C1234567890ABC']
  assert.ok(queue.some((c) => c[0] === 'track' && c[1] === 'AddToCart'))

  // Sensitive payment route stays silent
  const pay = createFakeDom('/pay/secret')
  Object.assign(globalThis, { window: pay.win, document: pay.doc })
  tt.track({
    event_id: 'web_tt_pay',
    event_name: 'page_view',
    event_time: new Date().toISOString(),
    source: 'web',
    items: [],
    attribution: {},
    metadata: { page_type: 'payment_card' },
    properties: {},
  })
  assert.equal(pay.scripts.length, 0)
})

test('/api/store/tracking/config BFF proxies with tracking-config tag, degrades gracefully, and sanitizes site_verifications', async () => {
  let capturedUrl = ''
  let capturedInit: Record<string, unknown> | undefined
  const okRes = await handleStoreTrackingConfigGet({
    env: {
      MEDUSA_BACKEND_URL: 'https://api.example.test',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_123',
    },
    fetchImpl: (async (url, init) => {
      capturedUrl = String(url)
      capturedInit = init as Record<string, unknown>
      return Response.json({
        version: 4,
        updated_at: '2026-12-27T10:00:00.000Z',
        environment: 'production',
        channels: {
          ga4: { enabled: true, measurement_id: 'G-RUNTIME123' },
          pinterest: { enabled: true, tag_id: '2612345678901', enhanced_match_enabled: false },
        },
        site_verifications: [
          { name: 'p:domain_verify', content: 'pin_verify_ok_123' },
          { name: 'evil-tag', content: '<script>alert(1)</script>' },
        ],
      })
    }) as typeof fetch,
  })

  assert.equal(okRes.status, 200)
  assert.equal(capturedUrl, 'https://api.example.test/store/tracking/config')
  assert.deepEqual(capturedInit?.next, { revalidate: 60, tags: ['tracking-config'] })
  assert.match(okRes.headers.get('cache-control') ?? '', /max-age=60/)
  const okBody = await okRes.json()
  assert.equal(okBody.channels.ga4.measurement_id, 'G-RUNTIME123')
  assert.deepEqual(okBody.site_verifications, [
    { name: 'p:domain_verify', content: 'pin_verify_ok_123' },
  ])

  // Graceful degradation when backend is unreachable
  const degradedRes = await handleStoreTrackingConfigGet({
    env: {
      MEDUSA_BACKEND_URL: 'https://api.example.test',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_123',
    },
    fetchImpl: (async () => {
      throw new Error('ECONNREFUSED')
    }) as typeof fetch,
  })
  assert.equal(degradedRes.status, 200)
  const degradedBody = await degradedRes.json()
  assert.equal(degradedBody.version, 0)
  assert.equal(degradedBody.channels.ga4.enabled, false)
  assert.equal(degradedBody.channels.pinterest.enabled, false)
  assert.deepEqual(degradedBody.site_verifications, [])

  // Graceful degradation on HTTP 500
  const fallback500 = await fetchStoreTrackingConfig({
    env: { MEDUSA_BACKEND_URL: 'https://api.example.test', MEDUSA_PUBLISHABLE_KEY: 'pk_test_123' },
    fetchImpl: (async () => new Response('boom', { status: 500 })) as typeof fetch,
  })
  assert.equal(fallback500.channels.meta.enabled, false)

  // Strict site verification sanitizer rejects XSS / duplicates / unknown names
  assert.deepEqual(
    sanitizeSiteVerifications([
      { name: 'google-site-verification', content: 'abc_123-XYZ' },
      { name: 'google-site-verification', content: 'dup_ignored' },
      { name: 'facebook-domain-verification', content: '"><script>alert(1)</script>' },
      { name: 'custom-tag', content: 'validcontent' },
    ]),
    [{ name: 'google-site-verification', content: 'abc_123-XYZ' }]
  )
})

test('HMAC internal revalidate allowlist permits tracking-config tag', async () => {
  assert.equal(isAllowedRevalidateTag('tracking-config'), true)

  const secret = 'test-revalidate-secret-123456'
  const body = JSON.stringify({ tags: ['tracking-config'] })
  const now = 1_700_000_000_000
  const sig = createHmac('sha256', secret).update(`${now}.${body}`).digest('hex')
  const revalidatedTags: string[] = []

  const res = await handleInternalRevalidatePost(
    new Request('https://www.365d4u.com/api/internal/revalidate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [REVALIDATE_INTERNAL_HEADERS.secret]: secret,
        [REVALIDATE_INTERNAL_HEADERS.timestamp]: String(now),
        [REVALIDATE_INTERNAL_HEADERS.signature]: sig,
      },
      body,
    }),
    {
      env: { STOREFRONT_REVALIDATE_INTERNAL_SECRET: secret },
      nowMs: () => now,
      revalidateTagFn: (tag) => revalidatedTags.push(tag),
      revalidatePathFn: () => {},
    }
  )

  assert.equal(res.status, 200)
  assert.deepEqual(revalidatedTags, ['tracking-config'])
})

test('DB runtime config overrides legacy env vars, falls back smoothly when unconfigured, and updates CSP directives', () => {
  process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID = 'G-ENVFALLBACK'
  process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID = 'zxe8g3qxm1'
  process.env.NEXT_PUBLIC_META_PIXEL_ID = '1111111111111111'

  const cfg = createEmptyStoreTrackingPublicConfig()
  cfg.version = 5
  cfg.channels.ga4 = { enabled: true, measurement_id: 'G-DBOVERRIDE' }
  cfg.channels.meta = { enabled: false, pixel_id: '2222222222222222', advanced_matching_enabled: false }
  cfg.channels.pinterest = { enabled: true, tag_id: '2612345678901', enhanced_match_enabled: false }
  cfg.channels.google_ads = {
    enabled: true,
    conversion_id: 'AW-1234567890',
    enhanced_conversions_enabled: false,
    labels: {},
  }
  cfg.channels.tiktok = { enabled: true, pixel_id: 'C1234567890ABC' }
  cfg.channels.gtm_restricted = { enabled: true, container_id: 'GTM-ABCD1234' }
  setRuntimeTrackingConfig(cfg)

  const pub = createFakeDom('/shop')
  Object.assign(globalThis, { window: pub.win, document: pub.doc })

  // GA4 uses DB override; Meta explicitly disabled in DB overrides env; Clarity unconfigured in DB falls back to env!
  assert.equal(createGa4Adapter().isEnabled(), true)
  assert.equal(createMetaPixelAdapter().isEnabled(), false)
  assert.equal(createClarityAdapter().isEnabled(), true)

  const csp = buildAnalyticsCspDirectives(undefined, cfg)
  for (const origin of [
    ...GA4_CSP_ALLOWLIST.scriptSrc,
    ...CLARITY_CSP_ALLOWLIST.scriptSrc,
    ...PINTEREST_CSP_ALLOWLIST.scriptSrc,
    ...GOOGLE_ADS_CSP_ALLOWLIST.scriptSrc,
    ...TIKTOK_CSP_ALLOWLIST.scriptSrc,
    ...GTM_CSP_ALLOWLIST.scriptSrc,
  ]) {
    assert.ok(csp.scriptSrc.includes(origin), `Missing CSP scriptSrc: ${origin}`)
  }
  assert.equal(csp.scriptSrc.includes('https://connect.facebook.net'), false)
})
