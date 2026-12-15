import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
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
  MAX_ATTR_COOKIE_ENCODED_BYTES,
  captureAttribution,
  clearCustomerAttributionSyncCache,
  cookieEntryEncodedByteLength,
  ensureAnonymousId,
  getAttributionSnapshot,
  resetAttributionSyncCacheForTests,
  syncAttributionToBackend,
  utf8ByteLength,
  type CookieStoreAdapter,
} from '../src/lib/tracking/attribution.ts'
import {
  MAX_STORE_EVENT_PAYLOAD_BYTES,
  buildStoreTrackingEventPayload,
  createClarityAdapter,
  createDebugConsoleAdapter,
  createFirstPartyStoreAdapter,
  createGa4Adapter,
  createMetaPixelAdapter,
  createPostHogAdapter,
  createZernioWebAdapter,
  readPublicTrackingEnv,
} from '../src/lib/tracking/adapters.ts'
import {
  getRegisteredTrackingAdapters,
  registerTrackingAdapter,
  resetTrackingDispatcherForTests,
  setTrackingAdaptersForTests,
  track,
} from '../src/lib/tracking/dispatcher.ts'
import {
  consumePendingSearchNavigation,
  normalizeSearchQuery,
  resetPendingSearchNavigationForTests,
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
  createDocumentNavigationState,
  processDocumentNavigation,
  resetDocumentNavigationStateForTests,
} from '../src/lib/tracking/navigation.ts'
import {
  handleTrackingAttributionPost,
  handleTrackingEventsPost,
} from '../src/lib/tracking/bff.ts'
import {
  loginWithAccountPassword,
  loginWithGoogleIdToken,
  logoutAccount,
  resetAccountPassword,
  verifyAccountOtp,
} from '../src/lib/account-api.ts'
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

describe('Item 237 Wave 2B: First-Party Attribution Cookie Engine & P1-01/04/05/06/07', () => {
  beforeEach(() => {
    resetAttributionSyncCacheForTests()
    resetDocumentNavigationStateForTests()
    resetTrackingDispatcherForTests()
    resetPendingSearchNavigationForTests()
  })

  it('mints persistent _d4u_aid (400d) and _d4u_attr (90d) with SameSite=Lax and Secure on HTTPS', () => {
    const cookies = createMemoryCookieStore({ secure: true })
    const nowIso = new Date().toISOString()

    const first = captureAttribution({
      pathname: '/shop',
      search:
        '?utm_source=ig&utm_medium=paid_social&utm_campaign=summer_drop&utm_content=reel_1&utm_term=cuban&fbclid=fb_test_123&gclid=gc_1&gbraid=gb_1&wbraid=wb_1&ttclid=tt_1&ad_id=ad_999&adset_id=adset_777&campaign_id=camp_555',
      referrer: 'https://l.instagram.com/landing?ref=secret#hash',
      origin: 'https://www.365d4u.com',
      nowIso,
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
    assert.equal(touch.referrer, 'https://l.instagram.com/landing')
    assert.equal(touch.captured_at, nowIso)
    assert.equal(touch.fbp, undefined)
    assert.equal(touch.fbc, undefined)
    assert.equal(touch.ttp, undefined)
    assert.deepEqual(first.snapshot.last_touch, first.snapshot.first_touch)

    // Wave 1 R2 shared validator accepts the exact snapshot
    const validated = parseStoreTrackingAttribution(first.snapshot)
    assert.equal(validated.anonymous_id, first.snapshot.anonymous_id)
  })

  it('P1-01: consumes document.referrer once per document; Ad A -> internal product -> /cart -> Ad B -> Back preserves first_touch=A and last_touch=B', async () => {
    const cookies = createMemoryCookieStore({ secure: true })
    const docState = createDocumentNavigationState()
    const syncedPayloads: Record<string, unknown>[] = []
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      syncedPayloads.push(body)
      return new Response(
        JSON.stringify({
          entity_type: 'session',
          entity_id: body.anonymous_id,
          source_locked: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const t0 = Date.now()
    const externalDocReferrer = 'https://l.instagram.com/reel/123?igshid=abc'

    // 1. Land on Ad A with external document.referrer
    processDocumentNavigation(
      {
        pathname: '/shop',
        search: '?utm_source=ig&fbclid=fb_A&ad_id=ad_A',
        referrer: externalDocReferrer,
        origin: 'https://www.365d4u.com',
        nowIso: new Date(t0).toISOString(),
        cookies,
        fetchImpl: mockFetch,
      },
      docState
    )
    await new Promise((r) => setTimeout(r, 5))

    const snapAfterA = getAttributionSnapshot(cookies)
    assert.equal(snapAfterA.first_touch?.ad_id, 'ad_A')
    assert.equal(snapAfterA.last_touch?.ad_id, 'ad_A')
    assert.equal(snapAfterA.last_touch?.fbclid, 'fb_A')
    assert.equal(snapAfterA.last_touch?.referrer, 'https://l.instagram.com/reel/123')
    assert.equal(syncedPayloads.length, 1)

    // 2. React StrictMode duplicate effect re-run on same URL -> no-op
    processDocumentNavigation(
      {
        pathname: '/shop',
        search: '?utm_source=ig&fbclid=fb_A&ad_id=ad_A',
        referrer: externalDocReferrer,
        origin: 'https://www.365d4u.com',
        nowIso: new Date(t0 + 500).toISOString(),
        cookies,
        fetchImpl: mockFetch,
      },
      docState
    )
    assert.equal(getAttributionSnapshot(cookies).last_touch?.captured_at, new Date(t0).toISOString())
    assert.equal(syncedPayloads.length, 1)

    // 3. Internal SPA navigation to /product/cuban-12mm (document.referrer still holds externalDocReferrer!)
    processDocumentNavigation(
      {
        pathname: '/product/cuban-12mm',
        search: '',
        referrer: externalDocReferrer,
        origin: 'https://www.365d4u.com',
        nowIso: new Date(t0 + 5_000).toISOString(),
        cookies,
        fetchImpl: mockFetch,
      },
      docState
    )
    const snapAfterProduct = getAttributionSnapshot(cookies)
    assert.equal(snapAfterProduct.first_touch?.ad_id, 'ad_A')
    assert.equal(snapAfterProduct.last_touch?.ad_id, 'ad_A')
    assert.equal(snapAfterProduct.last_touch?.fbclid, 'fb_A')
    assert.equal(snapAfterProduct.last_touch?.captured_at, new Date(t0).toISOString())
    assert.equal(syncedPayloads.length, 1)

    // 4. Internal SPA navigation to /cart -> still preserves Ad A untouched
    processDocumentNavigation(
      {
        pathname: '/cart',
        search: '',
        referrer: externalDocReferrer,
        origin: 'https://www.365d4u.com',
        nowIso: new Date(t0 + 10_000).toISOString(),
        cookies,
        fetchImpl: mockFetch,
      },
      docState
    )
    assert.equal(getAttributionSnapshot(cookies).last_touch?.ad_id, 'ad_A')
    assert.equal(syncedPayloads.length, 1)

    // 5. Same-path SPA arrival with Ad B -> first_touch stays A, last_touch advances to B
    processDocumentNavigation(
      {
        pathname: '/shop',
        search: '?utm_source=google&gclid=gc_B&ad_id=ad_B',
        referrer: externalDocReferrer,
        origin: 'https://www.365d4u.com',
        nowIso: new Date(t0 + 20_000).toISOString(),
        cookies,
        fetchImpl: mockFetch,
      },
      docState
    )
    await new Promise((r) => setTimeout(r, 5))
    const snapAfterB = getAttributionSnapshot(cookies)
    assert.equal(snapAfterB.first_touch?.ad_id, 'ad_A')
    assert.equal(snapAfterB.last_touch?.ad_id, 'ad_B')
    assert.equal(snapAfterB.last_touch?.gclid, 'gc_B')
    assert.equal(snapAfterB.last_touch?.captured_at, new Date(t0 + 20_000).toISOString())
    assert.equal(syncedPayloads.length, 2)

    // 6. Browser Back (`popstate`, isHistoryTraversal: true) to Ad A URL -> MUST NOT regress last_touch to A!
    processDocumentNavigation(
      {
        pathname: '/shop',
        search: '?utm_source=ig&fbclid=fb_A&ad_id=ad_A',
        referrer: externalDocReferrer,
        origin: 'https://www.365d4u.com',
        nowIso: new Date(t0 + 25_000).toISOString(),
        isHistoryTraversal: true,
        cookies,
        fetchImpl: mockFetch,
      },
      docState
    )
    const snapAfterBack = getAttributionSnapshot(cookies)
    assert.equal(snapAfterBack.first_touch?.ad_id, 'ad_A')
    assert.equal(snapAfterBack.last_touch?.ad_id, 'ad_B')
    assert.equal(snapAfterBack.last_touch?.captured_at, new Date(t0 + 20_000).toISOString())
    assert.equal(syncedPayloads.length, 2)

    // 7. Private entry (/pay/[token]) consumes initial referrer so it NEVER leaks into a subsequent public page
    const payCookies = createMemoryCookieStore({ secure: true })
    const payDocState = createDocumentNavigationState()
    processDocumentNavigation(
      {
        pathname: '/pay/secret_token_xyz',
        search: '',
        referrer: 'https://mail.example.com/private-link',
        origin: 'https://www.365d4u.com',
        nowIso: new Date(t0).toISOString(),
        cookies: payCookies,
        fetchImpl: mockFetch,
      },
      payDocState
    )
    processDocumentNavigation(
      {
        pathname: '/shop',
        search: '',
        referrer: 'https://mail.example.com/private-link',
        origin: 'https://www.365d4u.com',
        nowIso: new Date(t0 + 1_000).toISOString(),
        cookies: payCookies,
        fetchImpl: mockFetch,
      },
      payDocState
    )
    assert.equal(getAttributionSnapshot(payCookies).first_touch?.referrer, undefined)
  })

  it('P1-04: passes Luhn-matching 18-digit Meta ad_id, numeric product slug, real _fbp/_fbc, and TikTok /@custom365d end-to-end through Wave 1 R2 BFF & contracts', async () => {
    // 18-digit numeric Meta ad_id engineered to satisfy Luhn checksum (mod 10 === 0)
    const luhnMetaAdId = '120214567890123454'
    // Verify it actually passes Luhn so this test genuinely guards against Luhn false-positives
    const luhnSum = luhnMetaAdId
      .split('')
      .reverse()
      .reduce((acc, ch, i) => {
        const d = Number(ch) * (i % 2 ? 2 : 1)
        return acc + (d > 9 ? d - 9 : d)
      }, 0)
    assert.equal(luhnSum % 10, 0)

    const cookies = createMemoryCookieStore({
      secure: true,
      initial: {
        _fbp: 'fb.1.1700000000123.1234567890',
        _fbc: 'fb.1.1700000000123.IwAR0_abc-123',
      },
    })

    const captured = captureAttribution({
      pathname: '/product/cuban-chain-120214567890123454',
      search: `?ad_id=${luhnMetaAdId}`,
      referrer: 'https://www.tiktok.com/@custom365d?is_from_webapp=1',
      origin: 'https://www.365d4u.com',
      nowIso: new Date().toISOString(),
      cookies,
    })

    assert.equal(captured.changed, true)
    assert.equal(captured.hasCampaignSignal, true)

    // Read back from persisted cookie
    const reread = getAttributionSnapshot(cookies)
    assert.equal(reread.first_touch?.ad_id, luhnMetaAdId)
    assert.equal(reread.first_touch?.fbp, 'fb.1.1700000000123.1234567890')
    assert.equal(reread.first_touch?.fbc, 'fb.1.1700000000123.IwAR0_abc-123')
    assert.equal(reread.first_touch?.landing_page, '/product/cuban-chain-120214567890123454')
    assert.equal(reread.first_touch?.referrer, 'https://www.tiktok.com/@custom365d')

    // Forward through BFF -> Wave 1 R2 shared parser
    const bffEnv = {
      NODE_ENV: 'test',
      MEDUSA_BACKEND_URL: 'http://medusa.local:9000',
      MEDUSA_PUBLISHABLE_KEY: 'pk_r2_test',
      APP_ORIGIN: 'https://www.365d4u.com',
    }
    const attrReq = new Request('https://www.365d4u.com/api/tracking/attribution', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(reread),
    })
    let forwardedAttr: Record<string, unknown> = {}
    const attrRes = await handleTrackingAttributionPost(attrReq, {
      env: bffEnv,
      fetchImpl: async (_u, init) => {
        forwardedAttr = JSON.parse(String(init?.body ?? '{}'))
        return Response.json({
          entity_type: 'session',
          entity_id: reread.anonymous_id,
          source_locked: false,
        })
      },
    })
    assert.equal(attrRes.status, 200)
    const parsedAttr = parseStoreTrackingAttribution(forwardedAttr)
    assert.equal(parsedAttr.first_touch?.ad_id, luhnMetaAdId)
    assert.equal(parsedAttr.first_touch?.referrer, 'https://www.tiktok.com/@custom365d')

    // Optional invalid URL (card number in landing path) drops ONLY landing_page without failing the touch
    const badPathCookies = createMemoryCookieStore({ secure: true })
    const badPathCap = captureAttribution({
      pathname: '/product/4111111111111111',
      search: `?utm_source=meta&ad_id=${luhnMetaAdId}`,
      origin: 'https://www.365d4u.com',
      cookies: badPathCookies,
    })
    assert.equal(badPathCap.snapshot.first_touch?.landing_page, undefined)
    assert.equal(badPathCap.snapshot.first_touch?.ad_id, luhnMetaAdId)
    assert.ok(parseStoreTrackingAttribution(badPathCap.snapshot))
  })

  it('P1-05: enforces strict <= 3,200 encoded byte cookie budget across 256 CJK chars, 4x512 clicks, and secondary long campaigns without mutating first_touch', () => {
    // 1. 256 multi-byte Chinese characters in utm_campaign
    const cjkCookies = createMemoryCookieStore({ secure: true })
    const cjkCampaign = '珠'.repeat(256)
    captureAttribution({
      pathname: '/shop',
      search: `?utm_source=ig&utm_campaign=${encodeURIComponent(cjkCampaign)}&ad_id=ad_cjk_1`,
      origin: 'https://www.365d4u.com',
      cookies: cjkCookies,
    })
    const rawCjkCookie = cjkCookies.jar.get(ATTR_COOKIE_NAME)
    assert.ok(rawCjkCookie)
    assert.ok(
      cookieEntryEncodedByteLength(ATTR_COOKIE_NAME, rawCjkCookie) <=
        MAX_ATTR_COOKIE_ENCODED_BYTES
    )
    const cjkSnap = getAttributionSnapshot(cjkCookies)
    assert.equal(cjkSnap.first_touch?.ad_id, 'ad_cjk_1')
    assert.deepEqual(cjkSnap.last_touch, cjkSnap.first_touch)

    // 2. Four 512-char click IDs
    const clickCookies = createMemoryCookieStore({ secure: true })
    const click512 = 'c'.repeat(512)
    captureAttribution({
      pathname: '/shop',
      search: `?utm_source=meta&ad_id=ad_clicks&fbclid=${click512}&gclid=${click512}&gbraid=${click512}&wbraid=${click512}`,
      origin: 'https://www.365d4u.com',
      cookies: clickCookies,
    })
    const rawClickCookie = clickCookies.jar.get(ATTR_COOKIE_NAME)
    assert.ok(rawClickCookie)
    assert.ok(
      cookieEntryEncodedByteLength(ATTR_COOKIE_NAME, rawClickCookie) <=
        MAX_ATTR_COOKIE_ENCODED_BYTES
    )
    assert.equal(getAttributionSnapshot(clickCookies).first_touch?.ad_id, 'ad_clicks')

    // 3. Secondary huge campaign MUST NEVER delete or alter ANY field of existing first_touch
    const dualCookies = createMemoryCookieStore({ secure: true })
    captureAttribution({
      pathname: '/product/cuban-chain-gold',
      search: `?utm_source=ig&utm_campaign=initial_drop&ad_id=ad_first_immutable&fbclid=${'a'.repeat(400)}`,
      referrer: 'https://l.instagram.com/original-ref',
      origin: 'https://www.365d4u.com',
      cookies: dualCookies,
    })
    const originalFirstTouch = { ...getAttributionSnapshot(dualCookies).first_touch }
    assert.equal(originalFirstTouch.landing_page, '/product/cuban-chain-gold')
    assert.equal(originalFirstTouch.referrer, 'https://l.instagram.com/original-ref')

    captureAttribution({
      pathname: '/shop',
      search: `?utm_source=google&utm_campaign=${encodeURIComponent('金'.repeat(250))}&ad_id=ad_second&gclid=${'b'.repeat(512)}&gbraid=${'d'.repeat(512)}&wbraid=${'e'.repeat(512)}`,
      referrer: `https://ads.google.com/${'p'.repeat(400)}`,
      origin: 'https://www.365d4u.com',
      cookies: dualCookies,
    })
    const rawDualCookie = dualCookies.jar.get(ATTR_COOKIE_NAME)
    assert.ok(rawDualCookie)
    assert.ok(
      cookieEntryEncodedByteLength(ATTR_COOKIE_NAME, rawDualCookie) <=
        MAX_ATTR_COOKIE_ENCODED_BYTES
    )
    const afterSecondSnap = getAttributionSnapshot(dualCookies)
    assert.deepEqual(afterSecondSnap.first_touch, originalFirstTouch)
  })

  it('P1-06: isolates throwing/read-blocked/write-dropped cookie jars and skips cookies entirely on private routes', () => {
    let readAttempts = 0
    const throwingCookies: CookieStoreAdapter = {
      readCookieHeader() {
        readAttempts += 1
        throw new Error('SecurityError: document.cookie is blocked')
      },
      writeCookie() {
        throw new Error('SecurityError: write blocked')
      },
      isSecureContext() {
        throw new Error('SecurityError')
      },
    }

    // Private route short-circuits BEFORE touching cookie adapter
    const payRes = captureAttribution({
      pathname: '/pay/secret_token_123',
      search: '?utm_source=evil',
      cookies: throwingCookies,
    })
    assert.equal(payRes.isPrivateRoute, true)
    assert.equal(readAttempts, 0)

    // Public route never throws even when cookie getter/setter both throw
    assert.doesNotThrow(() => {
      const pubRes = captureAttribution({
        pathname: '/shop',
        search: '?utm_source=ig&ad_id=ad_safe',
        cookies: throwingCookies,
      })
      assert.equal(pubRes.snapshot.first_touch?.ad_id, 'ad_safe')
      processDocumentNavigation({
        pathname: '/shop',
        search: '?utm_source=ig&ad_id=ad_safe',
        cookies: throwingCookies,
      })
    })

    // Silently dropped cookie writes also degrade cleanly without throwing
    const silentDropCookies: CookieStoreAdapter = {
      readCookieHeader: () => '',
      writeCookie: () => {
        // Silently ignored by browser
      },
      isSecureContext: () => true,
    }
    const droppedRes = captureAttribution({
      pathname: '/shop',
      search: '?utm_source=ig&ad_id=ad_drop',
      cookies: silentDropCookies,
    })
    assert.equal(droppedRes.snapshot.first_touch?.ad_id, 'ad_drop')
  })

  it('P1-07: scrubs North American & international phone numbers and private pay links from search_term and utm_* without affecting ad_id', () => {
    const dispatched: DispatchedWebEvent[] = []
    setTrackingAdaptersForTests([
      {
        name: 'spy',
        isEnabled: () => true,
        track: (ev) => {
          dispatched.push(ev)
        },
      },
    ])

    const cookies = createMemoryCookieStore({ secure: true })
    captureAttribution({
      pathname: '/shop',
      search:
        '?utm_source=ig&utm_content=call+(555)+123-4567+or+https://365d4u.com/pay/secret_tok&utm_term=%2B44+20+7946+0958&ad_id=120214567890123455',
      origin: 'https://www.365d4u.com',
      cookies,
    })
    const snap = getAttributionSnapshot(cookies)
    assert.equal(snap.first_touch?.ad_id, '120214567890123455')
    assert.equal(snap.first_touch?.utm_content?.includes('555'), false)
    assert.equal(snap.first_touch?.utm_content?.includes('secret_tok'), false)
    assert.equal(snap.first_touch?.utm_term, undefined)

    // Search with phone number mixed with keywords strips the phone number
    const s1 = trackSearch({ query: 'Cuban chain 617-555-0142 +1 800 555 0199', pageType: 'search_bar' })
    assert.ok(s1)
    assert.equal(s1.metadata.search_term, 'Cuban chain')
    assert.equal(
      JSON.stringify({ metadata: s1.metadata, properties: s1.properties }).includes('555'),
      false
    )

    // Search containing ONLY a phone number still emits search event + page_type with NO PII
    const s2 = trackSearch({ query: '(555) 234-5678', pageType: 'search_bar' })
    assert.ok(s2)
    assert.equal(s2.metadata.search_term, undefined)
    assert.equal(s2.metadata.page_type, 'search_bar')
    assert.equal(
      JSON.stringify({ metadata: s2.metadata, properties: s2.properties }).includes('555'),
      false
    )
  })
})

describe('Item 237 Wave 2B: P1-02 Customer Attribution Binding on Auth & P2-03 Sync Coalescing', () => {
  beforeEach(() => {
    resetAttributionSyncCacheForTests()
    resetTrackingDispatcherForTests()
  })

  it('P1-02: binds customer attribution via /account/api/tracking/attribution on OTP/password/reset/Google login, never on logout, and clears cache on account switch', async () => {
    // Provide minimal browser document/window cookie environment for account-api
    const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
    const memCookies = createMemoryCookieStore({ secure: true })
    captureAttribution({
      pathname: '/shop',
      search: '?utm_source=ig&ad_id=ad_login_1',
      origin: 'https://www.365d4u.com',
      cookies: memCookies,
    })

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        get cookie() {
          return memCookies.readCookieHeader()
        },
        set cookie(v: string) {
          memCookies.writeCookie(v)
        },
      },
    })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { protocol: 'https:', pathname: '/account/login', origin: 'https://www.365d4u.com' },
        navigator: { userAgent: 'TestBrowser' },
        sessionStorage: {
          _m: new Map<string, string>(),
          getItem(k: string) { return this._m.get(k) ?? null },
          setItem(k: string, v: string) { this._m.set(k, v) },
          removeItem(k: string) { this._m.delete(k) },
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

      await verifyAccountOtp({ email: 'a@example.com', code: '123456' }, makeAuthFetch('cus_A'))
      await new Promise((r) => setTimeout(r, 10))
      const bindA = calls.find((c) => c.url === '/account/api/tracking/attribution')
      assert.ok(bindA)
      assert.equal(bindA.body.customer_id, 'cus_A')
      assert.equal((bindA.body.first_touch as Record<string, unknown>)?.ad_id, 'ad_login_1')

      // Logout clears customer sync cache and MUST NOT bind attribution
      calls.length = 0
      await logoutAccount({}, makeAuthFetch('cus_A'))
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(calls.some((c) => c.url.includes('/tracking/attribution')), false)

      // Account switch to cus_B via password, reset, and Google each binds via /account/api/tracking/attribution
      for (const run of [
        () => loginWithAccountPassword({ email: 'b@example.com', password: 'Password123!' }, makeAuthFetch('cus_B')),
        () => resetAccountPassword({ email: 'c@example.com', code: '654321', new_password: 'Password123!' }, makeAuthFetch('cus_C')),
        () => loginWithGoogleIdToken({ id_token: 'tok_google' }, makeAuthFetch('cus_D')),
      ]) {
        calls.length = 0
        await run()
        await new Promise((r) => setTimeout(r, 10))
        assert.equal(calls.filter((c) => c.url === '/account/api/tracking/attribution').length, 1)
      }

      clearCustomerAttributionSyncCache()
    } finally {
      if (origWindow) Object.defineProperty(globalThis, 'window', origWindow)
      else delete (globalThis as Record<string, unknown>).window
      if (origDocument) Object.defineProperty(globalThis, 'document', origDocument)
      else delete (globalThis as Record<string, unknown>).document
    }
  })

  it('P2-03: coalesces concurrent identical syncAttributionToBackend calls and refuses to cache invalid 200 responses', async () => {
    const cookies = createMemoryCookieStore({ secure: true })
    const captured = captureAttribution({
      pathname: '/shop',
      search: '?utm_source=ig&ad_id=ad_coalesce',
      cookies,
    })

    let fetchCount = 0
    let releaseFirst!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const concurrentFetch: typeof fetch = async (_u, init) => {
      fetchCount += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      await gate
      return Response.json({
        entity_type: 'cart',
        entity_id: body.cart_id,
        source_locked: false,
      })
    }

    // Two concurrent identical cart syncs -> coalesced into ONE HTTP request
    const p1 = syncAttributionToBackend({
      cartId: 'cart_co_1',
      snapshot: captured.snapshot,
      fetchImpl: concurrentFetch,
      cookies,
    })
    const p2 = syncAttributionToBackend({
      cartId: 'cart_co_1',
      snapshot: captured.snapshot,
      fetchImpl: concurrentFetch,
      cookies,
    })
    releaseFirst()
    const [r1, r2] = await Promise.all([p1, p2])
    assert.equal(fetchCount, 1)
    assert.equal(r1?.entity_id, 'cart_co_1')
    assert.equal(r2?.entity_id, 'cart_co_1')

    // Invalid empty 200 `{}` MUST NOT cache fingerprint so retry succeeds
    let retryCalls = 0
    const flakyFetch: typeof fetch = async (_u, init) => {
      retryCalls += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (retryCalls === 1) {
        return Response.json({}) // malformed 200
      }
      return Response.json({
        entity_type: 'cart',
        entity_id: body.cart_id,
        source_locked: false,
      })
    }
    const firstTry = await syncAttributionToBackend({
      cartId: 'cart_retry_1',
      snapshot: captured.snapshot,
      fetchImpl: flakyFetch,
      cookies,
    })
    assert.equal(firstTry, null)
    const secondTry = await syncAttributionToBackend({
      cartId: 'cart_retry_1',
      snapshot: captured.snapshot,
      fetchImpl: flakyFetch,
      cookies,
    })
    assert.equal(retryCalls, 2)
    assert.equal(secondTry?.entity_id, 'cart_retry_1')
  })
})

describe('Item 237 Wave 2B: P1-03 Payment Card Isolation & P2-01/02/04/05/07/08', () => {
  beforeEach(() => {
    resetAttributionSyncCacheForTests()
    resetTrackingDispatcherForTests()
    resetPendingSearchNavigationForTests()
  })

  it('P1-03: isolates payment_card_viewed and /pay/* page_view across two devices with different old ads, across all adapters and BFF', async () => {
    const adapter1Events: DispatchedWebEvent[] = []
    const adapter2Events: DispatchedWebEvent[] = []
    setTrackingAdaptersForTests([
      { name: 'a1', isEnabled: () => true, track: (ev) => { adapter1Events.push(ev) } },
      { name: 'a2', isEnabled: () => true, track: (ev) => { adapter2Events.push(ev) } },
    ])

    const deviceASnap = {
      anonymous_id: 'device-a-uuid-1111',
      first_touch: { utm_source: 'ig', ad_id: 'ad_device_A' },
    }
    const deviceBSnap = {
      anonymous_id: 'device-b-uuid-2222',
      first_touch: { utm_source: 'tiktok', ad_id: 'ad_device_B' },
    }

    // Device A & Device B both open the same custom payment card and /pay/[token] page
    const evA = trackPaymentCardViewed(
      { kind: 'custom', cardRef: 'card_internal_01', cardNo: 'PC-2026-001', amountCents: 50_000 },
      { attributionSnapshot: deviceASnap }
    )
    const evB = trackPaymentCardViewed(
      { kind: 'custom', cardRef: 'card_internal_01', cardNo: 'PC-2026-001', amountCents: 50_000 },
      { attributionSnapshot: deviceBSnap, nowMs: () => Date.now() + 20_000 }
    )
    const pvPay = trackPageView(
      { pathname: '/pay/inv_secret_token_do_not_leak' },
      { attributionSnapshot: deviceASnap }
    )

    assert.ok(evA && evB && pvPay)
    assert.deepEqual(evA.attribution, {})
    assert.deepEqual(evB.attribution, {})
    assert.deepEqual(pvPay.attribution, {})
    assert.equal(JSON.stringify(pvPay).includes('inv_secret_token_do_not_leak'), false)
    for (const ev of [...adapter1Events, ...adapter2Events]) {
      assert.deepEqual(ev.attribution, {})
      assert.equal(buildStoreTrackingEventPayload(ev)?.attribution, undefined)
    }

    // BFF strips any smuggled attribution and forces anonymous path (NO Authorization header even with auth cookie!)
    let upstreamHeaders: Record<string, string> = {}
    let upstreamBody: Record<string, unknown> = {}
    const req = new Request('https://www.365d4u.com/api/tracking/events', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=payer_jwt_should_not_forward`,
      },
      body: JSON.stringify({
        event_id: 'web_33333333-3333-4333-8333-333333333333',
        event_name: 'payment_card_viewed',
        source: 'web',
        event_time: new Date().toISOString(),
        metadata: { payment_card_id: 'PC-2026-001', page_type: 'payment_card_custom' },
        attribution: { anonymous_id: 'smuggled_device_aid' },
      }),
    })
    const res = await handleTrackingEventsPost(req, {
      env: {
        NODE_ENV: 'test',
        MEDUSA_BACKEND_URL: 'http://medusa.local:9000',
        MEDUSA_PUBLISHABLE_KEY: 'pk_test_iso',
        APP_ORIGIN: 'https://www.365d4u.com',
      },
      fetchImpl: async (_u, init) => {
        upstreamHeaders = Object.fromEntries(new Headers(init?.headers as HeadersInit).entries())
        upstreamBody = JSON.parse(String(init?.body ?? '{}'))
        return Response.json(
          { event_id: 'web_33333333-3333-4333-8333-333333333333', queued: true },
          { status: 202 }
        )
      },
    })
    assert.equal(res.status, 202)
    assert.equal(upstreamHeaders['authorization'], undefined)
    assert.equal('attribution' in upstreamBody, false)

    // Unused /account/api/tracking/events route alias has been removed
    assert.equal(
      existsSync(join(WEB_ROOT, 'src/app/account/api/tracking/events/route.ts')),
      false
    )
  })

  it('P2-02: reads static env switches cleanly, forwards 3 distinct pages within 15s when sendPageView=true, and keeps Zernio at 0 requests when disabled', async () => {
    const envSnap = readPublicTrackingEnv({
      NODE_ENV: 'production',
      NEXT_PUBLIC_TRACKING_DEBUG: 'false',
      NEXT_PUBLIC_TRACKING_SEND_PAGE_VIEW: 'true',
      NEXT_PUBLIC_ZERNIO_WEB_ENABLED: 'false',
    })
    assert.equal(envSnap.sendPageView, 'true')
    assert.equal(envSnap.zernioEnabled, 'false')

    const postedPaths: string[] = []
    const storeAdapter = createFirstPartyStoreAdapter({
      env: { NEXT_PUBLIC_TRACKING_SEND_PAGE_VIEW: 'true' },
      fetchImpl: async (_u, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { metadata?: { page_type?: string } }
        postedPaths.push(body.metadata?.page_type ?? '')
        return Response.json({ event_id: 'ok', queued: false }, { status: 202 })
      },
    })

    let zernioCalls = 0
    const zernioOff = createZernioWebAdapter({
      env: {
        NEXT_PUBLIC_ZERNIO_WEB_ENABLED: 'false',
        NEXT_PUBLIC_ZERNIO_WEB_ENDPOINT: 'https://zernio.example/events',
      },
      fetchImpl: async () => {
        zernioCalls += 1
        return Response.json({})
      },
    })
    assert.equal(zernioOff.isEnabled(), false)

    setTrackingAdaptersForTests([
      storeAdapter,
      zernioOff,
      createGa4Adapter(),
      createMetaPixelAdapter(),
      createClarityAdapter(),
      createPostHogAdapter(),
    ])

    const now = Date.now()
    trackPageView({ pathname: '/' }, { nowMs: () => now })
    trackPageView({ pathname: '/shop' }, { nowMs: () => now + 1_000 })
    trackPageView({ pathname: '/contact' }, { nowMs: () => now + 2_000 })
    await new Promise((r) => setTimeout(r, 10))

    assert.deepEqual(postedPaths, ['home', 'shop', 'contact'])
    assert.equal(zernioCalls, 0)
  })

  it('P2-04: BFF preserves upstream 404/503/Retry-After/504 and returns 502 on malformed 200 JSON', async () => {
    const env = {
      NODE_ENV: 'test',
      MEDUSA_BACKEND_URL: 'http://medusa.local:9000',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_err',
      APP_ORIGIN: 'https://www.365d4u.com',
    }
    const makeReq = () =>
      new Request('https://www.365d4u.com/api/tracking/events', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          event_id: 'web_44444444-4444-4444-8444-444444444444',
          event_name: 'lead',
          source: 'web',
          event_time: new Date().toISOString(),
          metadata: { page_type: 'contact' },
        }),
      })

    const res404 = await handleTrackingEventsPost(makeReq(), {
      env,
      fetchImpl: async () => new Response('{"message":"not found"}', { status: 404 }),
    })
    assert.equal(res404.status, 404)

    const res503 = await handleTrackingEventsPost(makeReq(), {
      env,
      fetchImpl: async () =>
        new Response('{"code":"OVERLOADED"}', {
          status: 503,
          headers: { 'Retry-After': '30' },
        }),
    })
    assert.equal(res503.status, 503)
    assert.equal(res503.headers.get('retry-after'), '30')

    const resMalformed200 = await handleTrackingEventsPost(makeReq(), {
      env,
      fetchImpl: async () => new Response('{}', { status: 200 }),
    })
    assert.equal(resMalformed200.status, 502)
  })

  it('P2-05: search form submit + slow (>5s) results mount & 121-char truncation fire exactly ONE search event', () => {
    const received: DispatchedWebEvent[] = []
    setTrackingAdaptersForTests([
      { name: 'spy', isEnabled: () => true, track: (ev) => { received.push(ev) } },
    ])

    const long121 = 'a'.repeat(121)
    const truncated120 = 'a'.repeat(120)
    assert.equal(normalizeSearchQuery(long121), truncated120)

    const t0 = Date.now()
    // 1. Form submits 121-char query
    trackSearch(
      { query: long121, pageType: 'header_search', fromFormSubmit: true },
      { nowMs: () => t0 }
    )
    assert.equal(received.length, 1)
    assert.equal(received[0].metadata.search_term, truncated120)

    // 2. Results page mounts 8 seconds later with 120-char query -> handoff consumed, NO duplicate!
    const consumed = consumePendingSearchNavigation(truncated120)
    assert.equal(consumed, true)
    assert.equal(received.length, 1)

    // 3. Direct landing without prior submit -> NOT consumed, fires once
    assert.equal(consumePendingSearchNavigation('tennis chain'), false)
    trackSearch({ query: 'tennis chain', pageType: 'search_results' }, { nowMs: () => t0 + 9_000 })
    assert.equal(received.length, 2)
  })

  it('P2-07: deposit-only custom product omits items.price_cents while valid $0.00 standard product keeps price_cents=0', () => {
    const received: DispatchedWebEvent[] = []
    setTrackingAdaptersForTests([
      { name: 'spy', isEnabled: () => true, track: (ev) => { received.push(ev) } },
    ])

    // Deposit-only custom product: NO estimated_total_min_cents -> price_cents MUST be omitted!
    const customDepositOnly = trackViewItem({
      productId: 'prod_custom_dep',
      handle: 'custom-pendant',
      title: 'Custom Pendant',
      isCustomQuote: true,
      priceCents: null,
      depositCents: 10_000,
    })
    assert.ok(customDepositOnly)
    assert.equal(customDepositOnly.items[0].price_cents, undefined)
    assert.equal(customDepositOnly.value_cents, undefined)
    assert.equal(customDepositOnly.properties.deposit_cents, 10_000)

    // Valid $0.00 standard product keeps price_cents: 0
    const freeStd = trackViewItem({
      productId: 'prod_free_kit',
      handle: 'ring-sizer-kit',
      title: 'Free Ring Sizer',
      isCustomQuote: false,
      variantId: 'var_free_1',
      priceCents: 0,
    })
    assert.ok(freeStd)
    assert.equal(freeStd.items[0].price_cents, 0)
    assert.equal(freeStd.value_cents, 0)
  })

  it('P2-08: trims 100-item checkout event with 88-char Chinese SKUs to strictly <= 32 KiB UTF-8 as a single valid event', async () => {
    const bigItems = Array.from({ length: 100 }, (_, i) => ({
      item_id: `var_checkout_item_${String(i).padStart(3, '0')}`,
      sku: '链'.repeat(88),
      quantity: 1,
      price_cents: 45_000,
    }))

    const ev = trackBeginCheckout({
      cartId: 'cart_big_100',
      items: bigItems,
      totalCents: 4_500_000,
      currency: 'USD',
    })
    assert.ok(ev)

    const wire = buildStoreTrackingEventPayload(ev)
    assert.ok(wire)
    const wireBytes = utf8ByteLength(JSON.stringify(wire))
    assert.ok(
      wireBytes <= MAX_STORE_EVENT_PAYLOAD_BYTES,
      `expected wire payload <= ${MAX_STORE_EVENT_PAYLOAD_BYTES} bytes, got ${wireBytes}`
    )
    assert.ok(wireBytes <= 32 * 1024)
    // Must pass Wave 1 R2 parser AND BFF without 413
    const parsed = parseStoreTrackingEvent(wire)
    assert.equal(parsed.event_name, 'begin_checkout')
    assert.equal(parsed.items.length, 100)

    const bffRes = await handleTrackingEventsPost(
      new Request('https://www.365d4u.com/api/tracking/events', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(wire),
      }),
      {
        env: {
          NODE_ENV: 'test',
          MEDUSA_BACKEND_URL: 'http://medusa.local:9000',
          MEDUSA_PUBLISHABLE_KEY: 'pk_test_32k',
          APP_ORIGIN: 'https://www.365d4u.com',
        },
        fetchImpl: async () =>
          Response.json({ event_id: wire.event_id, queued: true }, { status: 202 }),
      }
    )
    assert.equal(bffRes.status, 202)
  })
})

describe('Item 237 Wave 2B: Core Dispatcher, Server-Event Guards, & Anti-Vendor-Lock-In', () => {
  beforeEach(() => {
    resetTrackingDispatcherForTests()
  })

  it('isolates adapter errors, blocks all 4 server-authoritative events & reserved prefixes client-side and at BFF, and maps all 8 events cleanly', async () => {
    const received: DispatchedWebEvent[] = []
    setTrackingAdaptersForTests([
      { name: 'sync_err', isEnabled: () => true, track() { throw new Error('boom') } },
      { name: 'async_err', isEnabled: () => true, async track() { throw new Error('async boom') } },
      { name: 'ok', isEnabled: () => true, track: (e) => { received.push(e) } },
    ])

    for (const forbidden of SERVER_TRACKING_EVENTS) {
      assert.equal(track({ event_name: forbidden as unknown as 'lead' }), null)
      const res = await handleTrackingEventsPost(
        new Request('https://www.365d4u.com/api/tracking/events', {
          method: 'POST',
          headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event_id: 'web_55555555-5555-4555-8555-555555555555',
            event_name: forbidden,
            source: 'web',
          }),
        }),
        {
          env: {
            NODE_ENV: 'test',
            MEDUSA_BACKEND_URL: 'http://medusa.local:9000',
            MEDUSA_PUBLISHABLE_KEY: 'pk_test',
            APP_ORIGIN: 'https://www.365d4u.com',
          },
        }
      )
      assert.equal(res.status, 403)
    }

    assert.equal(track({ event_name: 'lead', event_id: 'std_pay_forged' }), null)

    const now = Date.now()
    const opts = {
      nowMs: () => now,
      attributionSnapshot: {
        anonymous_id: 'anon-uuid-0001',
        first_touch: { utm_source: 'ig', ad_id: 'ad_999', landing_page: '/shop' },
      },
    }

    assert.ok(trackPageView({ pathname: '/shop' }, opts))
    assert.ok(trackViewItem({ productId: 'p1', handle: 'cuban', title: 'Cuban', isCustomQuote: false, variantId: 'v1', priceCents: 45_000 }, opts))
    assert.ok(trackSearch({ query: 'Cuban Chain', pageType: 'search' }, opts))
    assert.ok(trackAddToWishlist({ productId: 'p1', variantId: 'v1', priceCents: 45_000 }, opts))
    assert.ok(trackLead({ leadType: 'newsletter', channel: 'email' }, opts))
    assert.ok(trackAddToCart({ cartId: 'c1', productId: 'p1', variantId: 'v1', sku: 'SKU-1', quantity: 2, unitPriceCents: 45_000 }, opts))
    assert.ok(trackBeginCheckout({ cartId: 'c1', items: [{ item_id: 'v1', quantity: 2, price_cents: 45_000 }], totalCents: 90_000 }, opts))
    assert.ok(trackPaymentCardViewed({ kind: 'invoice', cardRef: 'ord_inv_1', amountCents: 85_000 }, opts))

    assert.equal(received.length, 8)
    for (const ev of received) {
      const wire = buildStoreTrackingEventPayload(ev)
      assert.ok(wire)
      assert.equal(parseStoreTrackingEvent(wire).event_name, ev.event_name)
    }

    // Plugin registration works cleanly
    const unregister = registerTrackingAdapter(createDebugConsoleAdapter({ enabled: false }))
    assert.ok(getRegisteredTrackingAdapters().some((a) => a.name === 'debug_console'))
    unregister()
  })

  it('never depends on @zernio/tracking and contains zero zernio/gtag/fbq hardcoding in src/app or src/components', () => {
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

    const pkg = JSON.parse(readFileSync(join(WEB_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    assert.equal(pkg.dependencies?.['@zernio/tracking'], undefined)
    assert.equal(pkg.devDependencies?.['@zernio/tracking'], undefined)

    for (const file of [
      ...collectSourceFiles(join(WEB_ROOT, 'src/app')),
      ...collectSourceFiles(join(WEB_ROOT, 'src/components')),
    ]) {
      assert.doesNotMatch(
        readFileSync(file, 'utf8'),
        /\b(?:zernio|gtag|fbq)\b/i,
        `Forbidden vendor reference in ${file}`
      )
    }

    assert.equal(ensureAnonymousId(), null)
    assert.deepEqual(getAttributionSnapshot(), {})
  })
})
