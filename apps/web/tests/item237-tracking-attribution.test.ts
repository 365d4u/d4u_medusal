import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  parseStoreTrackingAttribution,
  parseStoreTrackingEvent,
  SERVER_TRACKING_EVENTS,
  TOUCH_LIMITS,
} from '../../../packages/contracts/src/tracking.ts'
import {
  AID_COOKIE_MAX_AGE_SECONDS,
  AID_COOKIE_NAME,
  ATTR_COOKIE_MAX_AGE_SECONDS,
  ATTR_COOKIE_NAME,
  captureAttribution,
  ensureAnonymousId,
  getAttributionSnapshot,
  resetAttributionSyncCacheForTests,
  syncAttributionToBackend,
  type CookieStoreAdapter,
} from '../src/lib/tracking/attribution.ts'
import {
  buildStoreTrackingEventPayload,
  createClarityAdapter,
  createDebugConsoleAdapter,
  createFirstPartyStoreAdapter,
  createGa4Adapter,
  createMetaPixelAdapter,
  createPostHogAdapter,
  createZernioWebAdapter,
} from '../src/lib/tracking/adapters.ts'
import {
  getRegisteredTrackingAdapters,
  registerTrackingAdapter,
  resetTrackingDispatcherForTests,
  setTrackingAdaptersForTests,
  track,
} from '../src/lib/tracking/dispatcher.ts'
import {
  trackAddToCart,
  trackAddToWishlist,
  trackBeginCheckout,
  trackLead,
  trackPageView,
  trackPaymentCardViewed,
  trackSearch,
  trackViewItem,
} from '../src/lib/tracking/events.ts'
import {
  handleTrackingAttributionPost,
  handleTrackingEventsPost,
} from '../src/lib/tracking/bff.ts'
import { ACCESS_COOKIE_NAME } from '../src/lib/bff-auth.ts'
import type { DispatchedWebEvent, WebTrackingAdapter } from '../src/lib/tracking/types.ts'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const WEB_ROOT = resolve(__dirname, '..')

function createMemoryCookieStore(options: {
  initial?: Record<string, string>
  secure?: boolean
} = {}): CookieStoreAdapter & {
  jar: Map<string, string>
  writes: string[]
} {
  const jar = new Map<string, string>(Object.entries(options.initial ?? {}))
  const writes: string[] = []
  return {
    jar,
    writes,
    readCookieHeader() {
      return [...jar.entries()]
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join('; ')
    },
    writeCookie(cookieString: string) {
      writes.push(cookieString)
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
      return options.secure ?? true
    },
  }
}

describe('Item 237 Wave 2B: First-Party Attribution Cookie Engine', () => {
  beforeEach(() => {
    resetAttributionSyncCacheForTests()
  })

  it('mints persistent _d4u_aid (400d) and _d4u_attr (90d) with SameSite=Lax and Secure on HTTPS', () => {
    const cookies = createMemoryCookieStore({ secure: true })

    const first = captureAttribution({
      pathname: '/shop',
      search:
        '?utm_source=ig&utm_medium=paid_social&utm_campaign=summer_drop&utm_content=reel_1&utm_term=cuban&fbclid=fb_test_123&gclid=gc_1&gbraid=gb_1&wbraid=wb_1&ttclid=tt_1&ad_id=ad_999&adset_id=adset_777&campaign_id=camp_555',
      referrer: 'https://l.instagram.com/landing?ref=secret#hash',
      origin: 'https://www.365d4u.com',
      nowIso: '2026-12-15T10:00:00.000Z',
      cookies,
    })

    assert.equal(first.changed, true)
    assert.equal(first.hasCampaignSignal, true)
    assert.equal(first.isPrivateRoute, false)
    assert.ok(first.snapshot.anonymous_id)
    assert.equal(cookies.jar.get(AID_COOKIE_NAME), first.snapshot.anonymous_id)
    assert.ok(cookies.jar.get(ATTR_COOKIE_NAME))

    const aidWrite = cookies.writes.find((w) => w.startsWith(`${AID_COOKIE_NAME}=`))
    const attrWrite = cookies.writes.find((w) => w.startsWith(`${ATTR_COOKIE_NAME}=`))
    assert.ok(aidWrite)
    assert.ok(attrWrite)
    assert.match(aidWrite, new RegExp(`Max-Age=${AID_COOKIE_MAX_AGE_SECONDS}`))
    assert.match(aidWrite, /SameSite=Lax/)
    assert.match(aidWrite, /; Secure\b/)
    assert.match(attrWrite, new RegExp(`Max-Age=${ATTR_COOKIE_MAX_AGE_SECONDS}`))
    assert.match(attrWrite, /SameSite=Lax/)
    assert.match(attrWrite, /; Secure\b/)

    const touch = first.snapshot.first_touch
    assert.ok(touch)
    assert.equal(touch.utm_source, 'ig')
    assert.equal(touch.utm_medium, 'paid_social')
    assert.equal(touch.utm_campaign, 'summer_drop')
    assert.equal(touch.utm_content, 'reel_1')
    assert.equal(touch.utm_term, 'cuban')
    assert.equal(touch.fbclid, 'fb_test_123')
    assert.equal(touch.gclid, 'gc_1')
    assert.equal(touch.gbraid, 'gb_1')
    assert.equal(touch.wbraid, 'wb_1')
    assert.equal(touch.ttclid, 'tt_1')
    assert.equal(touch.ad_id, 'ad_999')
    assert.equal(touch.adset_id, 'adset_777')
    assert.equal(touch.campaign_id, 'camp_555')
    assert.equal(touch.landing_page, '/shop')
    // Referrer strips query string & hash fragment
    assert.equal(touch.referrer, 'https://l.instagram.com/landing')
    assert.equal(touch.captured_at, '2026-12-15T10:00:00.000Z')
    // Never fabricates _fbp/_fbc/_ttp when absent
    assert.equal(touch.fbp, undefined)
    assert.equal(touch.fbc, undefined)
    assert.equal(touch.ttp, undefined)
    assert.deepEqual(first.snapshot.last_touch, first.snapshot.first_touch)

    // Snapshot is 100% accepted by Wave 1 contract validator
    const validated = parseStoreTrackingAttribution(first.snapshot)
    assert.equal(validated.anonymous_id, first.snapshot.anonymous_id)
  })

  it('omits Secure attribute on local HTTP and reads existing _fbp/_fbc/_ttp cookies without fabricating', () => {
    const cookies = createMemoryCookieStore({
      secure: false,
      initial: {
        _fbp: 'fb.1.1700000000.123456',
        _fbc: 'fb.1.1700000000.fb_click_xyz',
      },
    })

    const res = captureAttribution({
      pathname: '/product/cuban-chain',
      search: '?utm_source=meta&ad_id=ad_101',
      origin: 'http://localhost:3001',
      nowIso: '2026-12-15T10:05:00.000Z',
      cookies,
    })

    const aidWrite = cookies.writes.find((w) => w.startsWith(`${AID_COOKIE_NAME}=`))
    assert.ok(aidWrite)
    assert.doesNotMatch(aidWrite, /; Secure\b/)
    assert.equal(res.snapshot.first_touch?.fbp, 'fb.1.1700000000.123456')
    assert.equal(res.snapshot.first_touch?.fbc, 'fb.1.1700000000.fb_click_xyz')
    assert.equal(res.snapshot.first_touch?.ttp, undefined)
  })

  it('preserves first_touch forever while rolling last_touch on new campaign/referrer signals', () => {
    const cookies = createMemoryCookieStore({ secure: true })

    // 1. Initial landing from IG ad
    const first = captureAttribution({
      pathname: '/shop',
      search: '?utm_source=ig&fbclid=fb_first&ad_id=ad_first',
      nowIso: '2026-12-15T10:00:00.000Z',
      cookies,
    })

    // 2. Internal navigation (no params, same-origin referrer) -> unchanged
    const internal = captureAttribution({
      pathname: '/product/iced-pendant',
      search: '',
      referrer: 'https://www.365d4u.com/shop',
      origin: 'https://www.365d4u.com',
      nowIso: '2026-12-15T10:02:00.000Z',
      cookies,
    })
    assert.equal(internal.changed, false)
    assert.equal(internal.snapshot.anonymous_id, first.snapshot.anonymous_id)
    assert.equal(internal.snapshot.first_touch?.ad_id, 'ad_first')
    assert.equal(internal.snapshot.last_touch?.ad_id, 'ad_first')

    // 3. Subsequent arrival with Google click ID -> updates last_touch ONLY
    const second = captureAttribution({
      pathname: '/product/iced-pendant',
      search: '?utm_source=google&gclid=gc_second&ad_id=ad_second',
      origin: 'https://www.365d4u.com',
      nowIso: '2026-12-15T11:00:00.000Z',
      cookies,
    })
    assert.equal(second.changed, true)
    assert.equal(second.snapshot.anonymous_id, first.snapshot.anonymous_id)
    assert.equal(second.snapshot.first_touch?.utm_source, 'ig')
    assert.equal(second.snapshot.first_touch?.fbclid, 'fb_first')
    assert.equal(second.snapshot.first_touch?.ad_id, 'ad_first')
    assert.equal(second.snapshot.last_touch?.utm_source, 'google')
    assert.equal(second.snapshot.last_touch?.gclid, 'gc_second')
    assert.equal(second.snapshot.last_touch?.ad_id, 'ad_second')
    assert.equal(second.snapshot.last_touch?.landing_page, '/product/iced-pendant')

    // 4. Subsequent arrival with external referrer (even TikTok /@handle) -> degrades safely to origin & updates last_touch ONLY
    const third = captureAttribution({
      pathname: '/ready-to-ship',
      search: '',
      referrer: 'https://www.tiktok.com/@custom365d?is_from_webapp=1',
      origin: 'https://www.365d4u.com',
      nowIso: '2026-12-15T12:00:00.000Z',
      cookies,
    })
    assert.equal(third.changed, true)
    assert.equal(third.snapshot.first_touch?.ad_id, 'ad_first')
    assert.equal(third.snapshot.last_touch?.referrer, 'https://www.tiktok.com/')
    // Ensure degraded referrer passes Wave 1 backend validator cleanly
    assert.equal(
      parseStoreTrackingAttribution(third.snapshot).last_touch?.referrer,
      'https://www.tiktok.com/'
    )
  })

  it('sanitizes overlong parameters, strips control chars, rejects emails/secrets/PANs, and never captures private routes', () => {
    const cookies = createMemoryCookieStore({ secure: true })
    const longSource = 'x'.repeat(500)
    const longFbclid = 'f'.repeat(900)

    const res = captureAttribution({
      pathname: '/shop',
      search: `?utm_source=${longSource}&utm_campaign=user@example.com&utm_content=sk_live_secret999&utm_term=4111111111111111&fbclid=${longFbclid}&ad_id=ad_ok%00%0a123`,
      nowIso: '2026-12-15T10:00:00.000Z',
      cookies,
    })

    assert.equal(res.snapshot.first_touch?.utm_source?.length, TOUCH_LIMITS.utm_source)
    assert.equal(res.snapshot.first_touch?.fbclid?.length, TOUCH_LIMITS.fbclid)
    assert.equal(res.snapshot.first_touch?.ad_id, 'ad_ok123')
    // Unsafe values dropped cleanly
    assert.equal(res.snapshot.first_touch?.utm_campaign, undefined)
    assert.equal(res.snapshot.first_touch?.utm_content, undefined)
    assert.equal(res.snapshot.first_touch?.utm_term, undefined)

    // Private routes (especially /pay/[token]) must NEVER overwrite attribution
    const payVisit = captureAttribution({
      pathname: '/pay/secret_payment_token_xyz',
      search: '?utm_source=hijack&ad_id=hijack_ad',
      nowIso: '2026-12-15T13:00:00.000Z',
      cookies,
    })
    assert.equal(payVisit.isPrivateRoute, true)
    assert.equal(payVisit.changed, false)
    assert.equal(payVisit.snapshot.first_touch?.ad_id, 'ad_ok123')
    assert.equal(payVisit.snapshot.last_touch?.ad_id, 'ad_ok123')
  })

  it('syncAttributionToBackend deduplicates identical snapshots, supports cart binding, and falls back on 401 CART_OWNERSHIP_CONFLICT', async () => {
    const cookies = createMemoryCookieStore({ secure: true })
    const captured = captureAttribution({
      pathname: '/shop',
      search: '?utm_source=ig&ad_id=ad_999',
      nowIso: '2026-12-15T10:00:00.000Z',
      cookies,
    })

    const calls: Array<{ url: string; body: Record<string, unknown>; keepalive?: boolean }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      calls.push({
        url,
        body: JSON.parse(String(init?.body ?? '{}')),
        keepalive: init?.keepalive,
      })
      if (url === '/api/tracking/attribution' && calls.length === 2) {
        return new Response(JSON.stringify({ code: 'CART_OWNERSHIP_CONFLICT' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(
        JSON.stringify({
          entity_type: url.includes('cart') ? 'cart' : 'session',
          entity_id: 'ent_1',
          source_locked: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    // 1. Session sync succeeds
    const r1 = await syncAttributionToBackend({
      snapshot: captured.snapshot,
      fetchImpl: mockFetch,
      cookies,
    })
    assert.equal(r1?.entity_id, 'ent_1')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/api/tracking/attribution')
    assert.equal(calls[0].keepalive, true)

    // 2. Identical session sync is deduplicated (0 extra fetches)
    const r2 = await syncAttributionToBackend({
      snapshot: captured.snapshot,
      fetchImpl: mockFetch,
      cookies,
    })
    assert.equal(r2, null)
    assert.equal(calls.length, 1)

    // 3. Cart sync triggers 401 on /api/tracking/attribution -> retries once on /account/api/tracking/attribution
    const r3 = await syncAttributionToBackend({
      cartId: 'cart_01',
      snapshot: captured.snapshot,
      fetchImpl: mockFetch,
      cookies,
    })
    assert.ok(r3)
    assert.equal(calls.length, 3)
    assert.equal(calls[1].url, '/api/tracking/attribution')
    assert.equal(calls[1].body.cart_id, 'cart_01')
    assert.equal(calls[2].url, '/account/api/tracking/attribution')
    assert.equal(calls[2].body.cart_id, 'cart_01')
  })
})

describe('Item 237 Wave 2B: Unified track() Dispatcher & Pluggable Adapters', () => {
  beforeEach(() => {
    resetTrackingDispatcherForTests()
  })

  it('generates unique event_id, attaches snapshot, and isolates throwing/rejecting adapters', async () => {
    const received: DispatchedWebEvent[] = []
    const syncBroken: WebTrackingAdapter = {
      name: 'sync_broken',
      isEnabled: () => true,
      track() {
        throw new Error('sync boom')
      },
    }
    const asyncBroken: WebTrackingAdapter = {
      name: 'async_broken',
      isEnabled: () => true,
      async track() {
        throw new Error('async boom')
      },
    }
    const healthy: WebTrackingAdapter = {
      name: 'healthy',
      isEnabled: () => true,
      track(ev) {
        received.push(ev)
      },
    }
    setTrackingAdaptersForTests([syncBroken, asyncBroken, healthy])

    const e1 = track(
      { event_name: 'view_item', metadata: { product_id: 'prod_1' } },
      { attributionSnapshot: { anonymous_id: 'anon-1234-5678' } }
    )
    const e2 = track(
      { event_name: 'view_item', metadata: { product_id: 'prod_2' } },
      { attributionSnapshot: { anonymous_id: 'anon-1234-5678' } }
    )

    assert.ok(e1 && e2)
    assert.notEqual(e1.event_id, e2.event_id)
    assert.equal(e1.source, 'web')
    assert.equal(e1.attribution.anonymous_id, 'anon-1234-5678')
    assert.equal(received.length, 2)
  })

  it('blocks all 4 server-authoritative events and reserved server event_id prefixes client-side', () => {
    const received: DispatchedWebEvent[] = []
    setTrackingAdaptersForTests([
      {
        name: 'spy',
        isEnabled: () => true,
        track: (ev) => {
          received.push(ev)
        },
      },
    ])

    for (const forbidden of SERVER_TRACKING_EVENTS) {
      const result = track({
        event_name: forbidden as unknown as 'lead',
      })
      assert.equal(result, null, `expected ${forbidden} to be rejected`)
    }

    for (const reservedId of [
      'std_pay_123',
      'cst_pay_456',
      'inv_pay_789',
      'cust_reg_abc',
      'ref_def',
    ]) {
      const result = track({
        event_name: 'lead',
        event_id: reservedId,
      })
      assert.equal(result, null, `expected reserved event_id ${reservedId} to be rejected`)
    }

    assert.equal(received.length, 0)
  })

  it('keeps ZernioWebAdapter and reserved future adapters disabled by default with zero external requests', async () => {
    let fetchCalls = 0
    const mockFetch: typeof fetch = async () => {
      fetchCalls += 1
      return new Response('{}', { status: 200 })
    }

    const zernioDefault = createZernioWebAdapter({
      env: { NEXT_PUBLIC_ZERNIO_WEB_ENABLED: 'false' },
      fetchImpl: mockFetch,
    })
    assert.equal(zernioDefault.isEnabled(), false)

    const ga4 = createGa4Adapter()
    const meta = createMetaPixelAdapter()
    const clarity = createClarityAdapter()
    const posthog = createPostHogAdapter()
    assert.equal(ga4.isEnabled(), false)
    assert.equal(meta.isEnabled(), false)
    assert.equal(clarity.isEnabled(), false)
    assert.equal(posthog.isEnabled(), false)

    setTrackingAdaptersForTests([zernioDefault, ga4, meta, clarity, posthog])
    track({ event_name: 'add_to_cart', metadata: { variant_id: 'var_1' } })

    // Even direct invocation of disabled adapter makes 0 external requests
    await zernioDefault.track({
      event_id: 'web_11111111-1111-4111-8111-111111111111',
      event_name: 'lead',
      event_time: '2026-12-15T10:00:00.000Z',
      source: 'web',
      items: [],
      attribution: {},
      metadata: {},
      properties: {},
    })

    assert.equal(fetchCalls, 0)

    // Registering a custom plugin works seamlessly via registerTrackingAdapter
    const customCalls: string[] = []
    const unregister = registerTrackingAdapter({
      name: 'posthog',
      isEnabled: () => true,
      track: (ev) => {
        customCalls.push(ev.event_name)
      },
    })
    assert.ok(getRegisteredTrackingAdapters().some((a) => a.name === 'posthog'))
    track({ event_name: 'lead', metadata: { page_type: 'contact' } })
    assert.deepEqual(customCalls, ['lead'])
    unregister()
  })

  it('FirstPartyStoreAdapter skips page_view by default, forwards high-value events, and DebugConsoleAdapter respects env flags', async () => {
    const posted: Array<{ url: string; payload: Record<string, unknown> }> = []
    const storeAdapter = createFirstPartyStoreAdapter({
      env: { NEXT_PUBLIC_TRACKING_SEND_PAGE_VIEW: 'false' },
      fetchImpl: async (input, init) => {
        posted.push({
          url: String(input),
          payload: JSON.parse(String(init?.body ?? '{}')),
        })
        return new Response(JSON.stringify({ event_id: 'ok', queued: true }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    })

    const debugLogs: unknown[][] = []
    const debugProd = createDebugConsoleAdapter({
      env: { NODE_ENV: 'production', NEXT_PUBLIC_TRACKING_DEBUG: 'false' },
      logger: { debug: (...args: unknown[]) => debugLogs.push(args) },
    })
    const debugDev = createDebugConsoleAdapter({
      env: { NODE_ENV: 'development' },
      logger: { debug: (...args: unknown[]) => debugLogs.push(args) },
    })
    assert.equal(debugProd.isEnabled(), false)
    assert.equal(debugDev.isEnabled(), true)

    setTrackingAdaptersForTests([storeAdapter, debugProd, debugDev])

    trackPageView({ pathname: '/shop' })
    trackLead({ leadType: 'newsletter', channel: 'email' })

    // Allow microtasks to flush
    await new Promise((r) => setTimeout(r, 10))

    assert.equal(posted.length, 1)
    assert.equal(posted[0].url, '/api/tracking/events')
    assert.equal(posted[0].payload.event_name, 'lead')
    // Must pass Wave 1 backend validation cleanly
    const parsed = parseStoreTrackingEvent(posted[0].payload)
    assert.equal(parsed.event_name, 'lead')
    assert.equal(debugLogs.length, 2)
  })
})

describe('Item 237 Wave 2B: All 8 Storefront Events Payload Mapping & Deduplication', () => {
  let dispatched: DispatchedWebEvent[]

  beforeEach(() => {
    dispatched = []
    setTrackingAdaptersForTests([
      {
        name: 'collector',
        isEnabled: () => true,
        track: (ev) => {
          dispatched.push(ev)
        },
      },
    ])
  })

  it('maps all 8 core storefront events to valid Wave 1 StoreTrackingEventRequest payloads and deduplicates rapid repeats', () => {
    let clock = 1_765_800_000_000
    const opts = {
      nowMs: () => clock,
      attributionSnapshot: {
        anonymous_id: 'anon-uuid-0001',
        first_touch: { utm_source: 'ig', ad_id: 'ad_999', landing_page: '/shop' },
      },
    }

    // 1. page_view (deduped on same path)
    const pv1 = trackPageView({ pathname: '/shop' }, opts)
    const pv2 = trackPageView({ pathname: '/shop' }, opts)
    assert.ok(pv1)
    assert.equal(pv2, null)

    // 2. view_item (custom quote)
    const vi = trackViewItem(
      {
        productId: 'prod_custom_1',
        handle: 'custom-name-pendant',
        title: 'Custom Iced Name Pendant',
        isCustomQuote: true,
        priceCents: 120_000,
        depositCents: 30_000,
        estimatedPriceLabel: '$1,200 - $2,500',
        currency: 'USD',
      },
      opts
    )
    assert.ok(vi)
    assert.equal(vi.metadata.product_id, 'prod_custom_1')
    assert.equal(vi.metadata.page_type, 'pdp_custom')
    assert.equal(vi.properties.is_custom, true)
    assert.equal(vi.properties.deposit_cents, 30_000)

    // 3. search (deduplicated across form submit + results page mount regardless of case/spacing)
    const s1 = trackSearch({ query: '  Cuban   Chain ', pageType: 'header_search' }, opts)
    const s2 = trackSearch({ query: 'cuban chain', pageType: 'search_results' }, opts)
    assert.ok(s1)
    assert.equal(s1.metadata.search_term, 'Cuban Chain')
    assert.equal(s2, null)

    // 4. add_to_wishlist
    const wl = trackAddToWishlist(
      {
        productId: 'prod_std_1',
        variantId: 'var_std_1',
        sku: 'CUB-12MM-20',
        priceCents: 45_000,
      },
      opts
    )
    assert.ok(wl)
    assert.equal(wl.metadata.product_id, 'prod_std_1')

    // 5. lead
    const lead = trackLead(
      { leadType: 'custom_inquiry', channel: 'custom_quote_cta', productId: 'prod_custom_1' },
      opts
    )
    assert.ok(lead)
    assert.equal(lead.metadata.product_id, 'prod_custom_1')

    // 6. add_to_cart
    const atc = trackAddToCart(
      {
        cartId: 'cart_123',
        productId: 'prod_std_1',
        variantId: 'var_std_1',
        sku: 'CUB-12MM-20',
        quantity: 2,
        unitPriceCents: 45_000,
        currency: 'USD',
      },
      opts
    )
    assert.ok(atc)
    assert.equal(atc.items[0].price_cents, 45_000)
    assert.equal(atc.items[0].quantity, 2)
    assert.equal(atc.value_cents, 90_000)

    // 7. begin_checkout
    const bc = trackBeginCheckout(
      {
        cartId: 'cart_123',
        items: [{ item_id: 'var_std_1', sku: 'CUB-12MM-20', quantity: 2, price_cents: 45_000 }],
        totalCents: 90_000,
        currency: 'USD',
      },
      opts
    )
    assert.ok(bc)
    assert.equal(bc.metadata.page_type, 'checkout')

    // 8. payment_card_viewed (both custom & invoice variants, zero raw token or email)
    const pcvCustom = trackPaymentCardViewed(
      {
        kind: 'custom',
        cardRef: 'PC-2026-0099',
        amountCents: 50_000,
        currency: 'USD',
        items: [{ item_id: 'co_01', quantity: 1, price_cents: 50_000 }],
      },
      opts
    )
    const pcvInvoice = trackPaymentCardViewed(
      {
        kind: 'invoice',
        cardRef: 'inv_01',
        amountCents: 85_000,
        currency: 'USD',
        items: [{ item_id: 'inv_01_item_1', quantity: 1, price_cents: 85_000 }],
      },
      opts
    )
    assert.ok(pcvCustom && pcvInvoice)
    assert.equal(pcvCustom.metadata.page_type, 'payment_card_custom')
    assert.equal(pcvCustom.metadata.payment_card_id, 'PC-2026-0099')
    assert.equal(pcvInvoice.metadata.page_type, 'payment_card_invoice')
    assert.equal(pcvInvoice.metadata.payment_card_id, 'inv_01')

    // All 9 dispatched events must produce 100% Wave 1 valid wire payloads
    assert.equal(dispatched.length, 9)
    for (const ev of dispatched) {
      const wire = buildStoreTrackingEventPayload(ev)
      assert.ok(wire, `expected valid wire payload for ${ev.event_name}`)
      const parsed = parseStoreTrackingEvent(wire)
      assert.equal(parsed.event_name, ev.event_name)
      assert.equal(parsed.source, 'web')
      assert.equal(JSON.stringify(wire).includes('@'), false)
    }

    // After dedup window expires, search can fire again
    clock += 6_000
    const s3 = trackSearch({ query: 'cuban chain', pageType: 'search_results' }, opts)
    assert.ok(s3)
  })
})

describe('Item 237 Wave 2B: Next.js BFF Tracking Routes Security & Forwarding', () => {
  const TEST_ENV = {
    NODE_ENV: 'test',
    MEDUSA_BACKEND_URL: 'http://medusa.local:9000',
    MEDUSA_PUBLISHABLE_KEY: 'pk_test_123',
    APP_ORIGIN: 'https://www.365d4u.com',
  }

  it('POST /api/tracking/attribution enforces CSRF, forwards publishable key + optional customer auth to Medusa', async () => {
    // Rejects cross-origin
    const crossOriginReq = new Request('https://www.365d4u.com/api/tracking/attribution', {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ anonymous_id: 'anon_12345678' }),
    })
    const crossRes = await handleTrackingAttributionPost(crossOriginReq, { env: TEST_ENV })
    assert.equal(crossRes.status, 403)

    // Forwards authenticated customer request when access cookie is present
    let capturedUrl = ''
    let capturedHeaders: Record<string, string> = {}
    let capturedBody: Record<string, unknown> = {}

    const okReq = new Request('https://www.365d4u.com/api/tracking/attribution', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        'User-Agent': 'D4UTestBrowser/1.0',
        Cookie: `${ACCESS_COOKIE_NAME}=cust_jwt_abc`,
      },
      body: JSON.stringify({
        cart_id: 'cart_01',
        anonymous_id: 'anon_12345678',
        first_touch: {
          utm_source: 'ig',
          ad_id: 'ad_999',
          landing_page: '/shop',
          captured_at: '2026-12-15T10:00:00.000Z',
        },
      }),
    })

    const res = await handleTrackingAttributionPost(okReq, {
      env: TEST_ENV,
      fetchImpl: async (input, init) => {
        capturedUrl = String(input)
        capturedHeaders = Object.fromEntries(
          new Headers(init?.headers as HeadersInit).entries()
        )
        capturedBody = JSON.parse(String(init?.body ?? '{}'))
        return new Response(
          JSON.stringify({ entity_type: 'cart', entity_id: 'cart_01', source_locked: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      },
    })

    assert.equal(res.status, 200)
    assert.equal(capturedUrl, 'http://medusa.local:9000/store/tracking/attribution')
    assert.equal(capturedHeaders['x-publishable-api-key'], 'pk_test_123')
    assert.equal(capturedHeaders['authorization'], 'Bearer cust_jwt_abc')
    assert.equal(capturedHeaders['user-agent'], 'D4UTestBrowser/1.0')
    assert.equal(capturedBody.cart_id, 'cart_01')
  })

  it('POST /api/tracking/events blocks all 4 server-authoritative events & reserved event_id prefixes at BFF', async () => {
    let upstreamCalled = 0
    const mockFetch: typeof fetch = async () => {
      upstreamCalled += 1
      return new Response('{}', { status: 202 })
    }

    for (const forbiddenEvent of SERVER_TRACKING_EVENTS) {
      const req = new Request('https://www.365d4u.com/api/tracking/events', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          event_id: 'web_11111111-1111-4111-8111-111111111111',
          event_name: forbiddenEvent,
          source: 'web',
        }),
      })
      const res = await handleTrackingEventsPost(req, { env: TEST_ENV, fetchImpl: mockFetch })
      assert.equal(res.status, 403)
      const json = (await res.json()) as { code: string }
      assert.equal(json.code, 'SERVER_ONLY_EVENT_REJECTED')
    }

    const reservedIdReq = new Request('https://www.365d4u.com/api/tracking/events', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        event_id: 'std_pay_forged_123',
        event_name: 'add_to_cart',
        source: 'web',
      }),
    })
    const reservedRes = await handleTrackingEventsPost(reservedIdReq, {
      env: TEST_ENV,
      fetchImpl: mockFetch,
    })
    assert.equal(reservedRes.status, 403)
    assert.equal(upstreamCalled, 0)
  })

  it('POST /api/tracking/events forwards strictly validated 7-field Store payload and UA to Medusa', async () => {
    let upstreamUrl = ''
    let upstreamBody: Record<string, unknown> = {}
    let upstreamHeaders: Record<string, string> = {}

    const req = new Request('https://www.365d4u.com/api/tracking/events', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 TestAgent',
      },
      body: JSON.stringify({
        event_id: 'web_22222222-2222-4222-8222-222222222222',
        event_name: 'add_to_cart',
        source: 'web',
        event_time: '2026-12-15T10:30:00.000Z',
        items: [{ item_id: 'var_1', sku: 'SKU-1', quantity: 1, price_cents: 25000 }],
        metadata: { product_id: 'prod_1', variant_id: 'var_1', page_type: 'pdp' },
        attribution: { anonymous_id: 'anon_12345678' },
      }),
    })

    const res = await handleTrackingEventsPost(req, {
      env: TEST_ENV,
      fetchImpl: async (input, init) => {
        upstreamUrl = String(input)
        upstreamHeaders = Object.fromEntries(
          new Headers(init?.headers as HeadersInit).entries()
        )
        upstreamBody = JSON.parse(String(init?.body ?? '{}'))
        return new Response(
          JSON.stringify({
            event_id: 'web_22222222-2222-4222-8222-222222222222',
            queued: true,
          }),
          { status: 202, headers: { 'Content-Type': 'application/json' } }
        )
      },
    })

    assert.equal(res.status, 202)
    assert.equal(upstreamUrl, 'http://medusa.local:9000/store/tracking/events')
    assert.equal(upstreamHeaders['x-publishable-api-key'], 'pk_test_123')
    assert.equal(upstreamHeaders['user-agent'], 'Mozilla/5.0 TestAgent')
    // Must NOT smuggle server-only fields like value_cents/order_type into upstream body
    assert.equal('value_cents' in upstreamBody, false)
    assert.equal('order_type' in upstreamBody, false)
    // Verify Medusa's own validator accepts the forwarded body cleanly
    const medusaParsed = parseStoreTrackingEvent(upstreamBody)
    assert.equal(medusaParsed.event_name, 'add_to_cart')
  })
})

describe('Item 237 Wave 2B: Anti-Vendor-Lock-In Static Guardrails', () => {
  function collectSourceFiles(dir: string): string[] {
    const out: string[] = []
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      const st = statSync(full)
      if (st.isDirectory()) {
        out.push(...collectSourceFiles(full))
      } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry)) {
        out.push(full)
      }
    }
    return out
  }

  it('never depends on @zernio/tracking in package.json and contains zero zernio/gtag/fbq hardcoding in src/app or src/components', () => {
    const pkg = JSON.parse(readFileSync(join(WEB_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    assert.equal(pkg.dependencies?.['@zernio/tracking'], undefined)
    assert.equal(pkg.devDependencies?.['@zernio/tracking'], undefined)

    const businessFiles = [
      ...collectSourceFiles(join(WEB_ROOT, 'src/app')),
      ...collectSourceFiles(join(WEB_ROOT, 'src/components')),
    ]
    assert.ok(businessFiles.length > 20)

    for (const file of businessFiles) {
      const content = readFileSync(file, 'utf8')
      assert.doesNotMatch(
        content,
        /\b(?:zernio|gtag|fbq)\b/i,
        `Forbidden vendor reference found in ${file}`
      )
    }
  })

  it('ensureAnonymousId and getAttributionSnapshot remain safe on SSR (no window/document)', () => {
    assert.equal(ensureAnonymousId(), null)
    assert.deepEqual(getAttributionSnapshot(), {})
  })
})
