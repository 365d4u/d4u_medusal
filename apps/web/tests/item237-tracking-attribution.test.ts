import { describe, it, beforeEach, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import * as installments from '../src/lib/installments.ts'
import * as contactConfig from '../src/content/pages/contact-config.ts'

import {
  parseStoreTrackingAttribution,
  parseStoreTrackingEvent,
  SERVER_TRACKING_EVENTS,
  TOUCH_LIMITS,
} from '../../../packages/contracts/src/tracking.ts'
import {
  captureBrowserAttribution,
  mergeArrivalAttribution,
  readBrowserAttribution,
} from '../src/lib/attribution.ts'
import * as cartApi from '../src/lib/cart-api.ts'
import * as checkoutValidation from '../src/lib/checkout-validation.ts'
import { createUseCheckoutValidation } from '../src/components/checkout/useCheckoutValidation.ts'
import {
  buildUnifiedCheckoutHarnessImports,
  expandHarnessElement,
} from './unified-harness-imports.ts'
import * as storeApi from '../src/lib/store-api.ts'
import * as formatUtil from '../src/lib/format.ts'
import { projectStorefrontCart } from '../src/lib/cart-checkout-bff.ts'
import {
  AID_COOKIE_MAX_AGE_SECONDS,
  AID_COOKIE_NAME,
  ATTR_COOKIE_MAX_AGE_SECONDS,
  ATTR_COOKIE_NAME,
  ATTR_ISO_COOKIE_NAME,
  BIND_COOKIE_NAME,
  GA_COOKIE_NAME,
  MAX_ATTR_COOKIE_ENCODED_BYTES,
  bindCustomerAttributionOnAuth,
  buildSyncRequestPayload,
  captureAttribution,
  clearCustomerAttributionSyncCache,
  cookieEntryEncodedByteLength,
  ensureAnonymousId,
  getAttributionSnapshot,
  getBindableAnonymousIdForAuth,
  markCustomerAttributionLoggedOut,
  mergeFirstPartyAttribution,
  parseGaClientIdFromCookie,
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
  generateWebEventId,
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
import {
  META_FBC_MAX_AGE_MS,
  boundMetaFbc,
  freshMetaFbc,
  isMetaClickId,
  isMetaFbc,
  metaFbc,
  type DispatchedWebEvent,
  type WebTrackingAdapter,
} from '../src/lib/tracking/types.ts'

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

  it('keeps rotated anonymous IDs and web event IDs valid when a random UUID fails trackingId', (t) => {
    const rejected = '537cba3c-8257-41f6-be43-36211896950f'
    assert.throws(() => parseStoreTrackingAttribution({ anonymous_id: rejected }))
    t.mock.method(globalThis.crypto, 'randomUUID', () => rejected)
    const cookies = createMemoryCookieStore({ initial: { [AID_COOKIE_NAME]: 'expired_visitor' } })
    const { snapshot } = captureAttribution({ pathname: '/shop', search: '?utm_source=new', cookies })
    const id = parseStoreTrackingAttribution(snapshot).anonymous_id
    assert.ok(id)
    assert.notEqual(id, 'expired_visitor')
    assert.equal(getBindableAnonymousIdForAuth(cookies), id)
    const event_id = generateWebEventId()
    assert.equal(parseStoreTrackingEvent({ event_id, event_name: 'view_item', source: 'web' }).event_id, event_id)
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
    assert.equal(touch.fbc, 'fb.1.' + Date.parse(nowIso) + '.fb_test_123')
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
        search: '?utm_source=ig&fbclid=fb_test_A1&ad_id=ad_A',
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
    assert.equal(snapAfterA.last_touch?.fbclid, 'fb_test_A1')
    assert.equal(snapAfterA.last_touch?.referrer, 'https://l.instagram.com/reel/123')
    assert.equal(syncedPayloads.length, 1)

    // 2. React StrictMode duplicate effect re-run on same URL -> no-op
    processDocumentNavigation(
      {
        pathname: '/shop',
        search: '?utm_source=ig&fbclid=fb_test_A1&ad_id=ad_A',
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
    assert.equal(snapAfterProduct.last_touch?.fbclid, 'fb_test_A1')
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
        search: '?utm_source=ig&fbclid=fb_test_A1&ad_id=ad_A',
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

    const freshFbcTs = Date.now() - 60_000
    const freshFbcCookie = `fb.1.${freshFbcTs}.IwAR0_abc-123`
    const cookies = createMemoryCookieStore({
      secure: true,
      initial: {
        _fbp: 'fb.1.1700000000123.1234567890',
        _fbc: freshFbcCookie,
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
    assert.equal(reread.first_touch?.fbc, freshFbcCookie)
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

      // Logout isolates previous customer's consumed ad and MUST NOT bind attribution
      calls.length = 0
      await logoutAccount({}, makeAuthFetch('cus_A'))
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(calls.some((c) => c.url.includes('/tracking/attribution')), false)

      // Account switch to cus_B WITHOUT any new post-logout campaign MUST NOT inherit cus_A's old ad!
      calls.length = 0
      await loginWithAccountPassword({ email: 'b@example.com', password: 'Password123!' }, makeAuthFetch('cus_B'))
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(calls.filter((c) => c.url === '/account/api/tracking/attribution').length, 0)

      // When a brand-new post-logout campaign arrives before each subsequent auth flow,
      // password, reset, and Google each bind cleanly to that fresh campaign with a rotated anonymous_id.
      const flows: Array<{ adId: string; customerId: string; run: () => Promise<unknown> }> = [
        {
          adId: 'ad_login_pw_2',
          customerId: 'cus_B2',
          run: () => loginWithAccountPassword({ email: 'b2@example.com', password: 'Password123!' }, makeAuthFetch('cus_B2')),
        },
        {
          adId: 'ad_login_reset_3',
          customerId: 'cus_C',
          run: () => resetAccountPassword({ email: 'c@example.com', code: '654321', new_password: 'Password123!' }, makeAuthFetch('cus_C')),
        },
        {
          adId: 'ad_login_google_4',
          customerId: 'cus_D',
          run: () => loginWithGoogleIdToken({ id_token: 'tok_google' }, makeAuthFetch('cus_D')),
        },
      ]
      for (const flow of flows) {
        await logoutAccount({}, makeAuthFetch(flow.customerId))
        captureAttribution({
          pathname: '/shop',
          search: `?utm_source=tiktok&ad_id=${flow.adId}`,
          origin: 'https://www.365d4u.com',
          cookies: memCookies,
        })
        calls.length = 0
        await flow.run()
        await new Promise((r) => setTimeout(r, 10))
        const bindCalls = calls.filter((c) => c.url === '/account/api/tracking/attribution')
        assert.equal(bindCalls.length, 1)
        assert.equal(bindCalls[0].body.customer_id, flow.customerId)
        assert.equal((bindCalls[0].body.first_touch as Record<string, unknown>)?.ad_id, flow.adId)
        assert.notEqual(bindCalls[0].body.anonymous_id, bindA.body.anonymous_id)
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
    assert.ok(trackLead({ leadType: 'product_question', placement: 'qa_modal' }, opts))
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

describe('Item 237 Wave 2B R2: Remaining 3 P1 & 4 Web P2 Regressions', () => {
  beforeEach(() => {
    resetAttributionSyncCacheForTests()
    resetTrackingDispatcherForTests()
    resetPendingSearchNavigationForTests()
    resetDocumentNavigationStateForTests()
  })

  it('R2 P1-1: TikTok -> /shop?utm_source=ig&ad_id=A -> same-doc &sort=price preserves last_touch, referrer, captured_at & 1 sync; TrackingProvider uses Suspense + useSearchParams', async () => {
    const cookies = createMemoryCookieStore({ secure: true })
    const docState = createDocumentNavigationState()
    const syncPayloads: Record<string, unknown>[] = []
    const fetchImpl: typeof fetch = async (_u, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      syncPayloads.push(body)
      return Response.json({
        entity_type: 'session',
        entity_id: body.anonymous_id,
        source_locked: false,
      })
    }

    const t1 = new Date(Date.now() - 10_000).toISOString()
    processDocumentNavigation(
      {
        pathname: '/shop',
        search: '?utm_source=ig&ad_id=ad_same_A',
        referrer: 'https://www.tiktok.com/@custom365d',
        origin: 'https://www.365d4u.com',
        nowIso: t1,
        cookies,
        fetchImpl,
      },
      docState
    )
    const snap1 = getAttributionSnapshot(cookies)
    assert.equal(snap1.last_touch?.ad_id, 'ad_same_A')
    assert.equal(snap1.last_touch?.referrer, 'https://www.tiktok.com/@custom365d')
    assert.equal(snap1.last_touch?.captured_at, t1)
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(syncPayloads.length, 1)

    // Same-document SPA navigation keeping identical ad params + adding non-ad `&sort=price`
    const t2 = new Date(Date.now() - 2_000).toISOString()
    processDocumentNavigation(
      {
        pathname: '/shop',
        search: '?utm_source=ig&ad_id=ad_same_A&sort=price',
        referrer: 'https://www.tiktok.com/@custom365d',
        origin: 'https://www.365d4u.com',
        nowIso: t2,
        cookies,
        fetchImpl,
      },
      docState
    )
    const snap2 = getAttributionSnapshot(cookies)
    assert.equal(snap2.last_touch?.ad_id, 'ad_same_A')
    assert.equal(snap2.last_touch?.referrer, 'https://www.tiktok.com/@custom365d')
    assert.equal(snap2.last_touch?.captured_at, t1)
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(syncPayloads.length, 1)

    // Verify TrackingProvider subscribes via dedicated Suspense + useSearchParams child
    const providerSrc = readFileSync(
      join(WEB_ROOT, 'src/components/tracking/TrackingProvider.tsx'),
      'utf8'
    )
    assert.match(providerSrc, /\bSuspense\b/)
    assert.match(providerSrc, /\buseSearchParams\b/)
  })

  it('R2 P1-2: deduplicates serial & concurrent same-customer login, isolates A->B without new ad, binds new ad C to B, and ignores late A response', async () => {
    const cookies = createMemoryCookieStore({ secure: true })
    captureAttribution({
      pathname: '/shop',
      search: '?utm_source=ig&ad_id=ad_A_only',
      origin: 'https://www.365d4u.com',
      cookies,
    })

    let releaseConcurrent!: () => void
    const concurrentGate = new Promise<void>((r) => {
      releaseConcurrent = r
    })
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    const slowFetch: typeof fetch = async (input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      calls.push({ url: String(input), body })
      await concurrentGate
      return Response.json({
        entity_type: 'customer',
        entity_id: body.customer_id,
        source_locked: false,
      })
    }

    // 1. Concurrent duplicate logins for same cus_A -> coalesced to 1 request
    const p1 = bindCustomerAttributionOnAuth('cus_A', { fetchImpl: slowFetch, cookies })
    const p2 = bindCustomerAttributionOnAuth('cus_A', { fetchImpl: slowFetch, cookies })
    releaseConcurrent()
    await Promise.all([p1, p2])
    assert.equal(calls.length, 1)

    // 2. Serial duplicate login for same cus_A -> still 1 request total
    await bindCustomerAttributionOnAuth('cus_A', { fetchImpl: slowFetch, cookies })
    assert.equal(calls.length, 1)
    const aidA = calls[0].body.anonymous_id

    // 3. Logout -> NO new ad -> login cus_B -> 0 requests (NEVER leaks ad_A_only to cus_B!)
    markCustomerAttributionLoggedOut()
    const fastFetch: typeof fetch = async (input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      calls.push({ url: String(input), body })
      return Response.json({
        entity_type: 'customer',
        entity_id: body.customer_id,
        source_locked: false,
      })
    }
    const resNoAd = await bindCustomerAttributionOnAuth('cus_B', { fetchImpl: fastFetch, cookies })
    assert.equal(resNoAd, null)
    assert.equal(calls.length, 1)

    // 4. Logout -> fresh campaign C -> login cus_B -> binds C with rotated anonymous_id, and serial retry dedups
    markCustomerAttributionLoggedOut()
    captureAttribution({
      pathname: '/shop',
      search: '?utm_source=tiktok&ad_id=ad_C_fresh',
      origin: 'https://www.365d4u.com',
      cookies,
    })
    const resC = await bindCustomerAttributionOnAuth('cus_B', { fetchImpl: fastFetch, cookies })
    assert.equal(resC?.entity_id, 'cus_B')
    assert.equal(calls.length, 2)
    assert.equal((calls[1].body.first_touch as Record<string, unknown>)?.ad_id, 'ad_C_fresh')
    assert.equal((calls[1].body.last_touch as Record<string, unknown>)?.ad_id, 'ad_C_fresh')
    assert.notEqual(calls[1].body.anonymous_id, aidA)

    // Serial duplicate login as cus_B stays deduplicated (still 2 calls total)
    await bindCustomerAttributionOnAuth('cus_B', { fetchImpl: fastFetch, cookies })
    assert.equal(calls.length, 2)

    // 5. Late-returning request for cus_X after logout does NOT pollute cache
    resetAttributionSyncCacheForTests()
    const cookies2 = createMemoryCookieStore({ secure: true })
    captureAttribution({
      pathname: '/shop',
      search: '?utm_source=ig&ad_id=ad_late_1',
      origin: 'https://www.365d4u.com',
      cookies: cookies2,
    })
    let releaseLate!: () => void
    const lateGate = new Promise<void>((r) => {
      releaseLate = r
    })
    let lateCalls = 0
    const lateFetch: typeof fetch = async (_u, init) => {
      lateCalls += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (lateCalls === 1) await lateGate
      return Response.json({
        entity_type: 'customer',
        entity_id: body.customer_id,
        source_locked: false,
      })
    }
    const pLate = bindCustomerAttributionOnAuth('cus_X', { fetchImpl: lateFetch, cookies: cookies2 })
    // Logout happens BEFORE pLate resolves
    markCustomerAttributionLoggedOut()
    releaseLate()
    await pLate
    // After logout + fresh ad, cus_X re-authenticating MUST NOT be blocked by stale late cache
    captureAttribution({
      pathname: '/shop',
      search: '?utm_source=google&ad_id=ad_late_2',
      origin: 'https://www.365d4u.com',
      cookies: cookies2,
    })
    const resAfterLate = await bindCustomerAttributionOnAuth('cus_X', {
      fetchImpl: lateFetch,
      cookies: cookies2,
    })
    assert.equal(resAfterLate?.entity_id, 'cus_X')
    assert.equal(lateCalls, 2)
  })

  it('R2 P1-3: strips NANP & Unicode-dash phone variants in tracking search_term, utm_content, AND legacy lib/attribution.ts while keeping ad_id exempt', () => {
    const cookies = createMemoryCookieStore({ secure: true })
    const variants = [
      'ring (202) 5550142',
      'chain 202 5550142',
      'pendant 202\u2011555\u20110142',
      'grillz (202) 555-0142',
      'watch 2025550142',
      'bracelet +44 20 7946 0958',
    ]

    for (const v of variants) {
      const ev = trackSearch({ query: v, pageType: 'search_bar' }, { nowMs: () => Date.now() + Math.random() * 1000 })
      assert.ok(ev, `expected search event for ${v}`)
      const serialized = JSON.stringify({ metadata: ev.metadata, properties: ev.properties })
      assert.equal(serialized.includes('5550142'), false, `leaked in search: ${v} -> ${serialized}`)
      assert.equal(serialized.includes('555-0142'), false, `leaked in search: ${v} -> ${serialized}`)
      assert.equal(serialized.includes('555\u20110142'), false, `leaked in search: ${v} -> ${serialized}`)
      assert.equal(serialized.includes('7946'), false, `leaked intl in search: ${v} -> ${serialized}`)
    }

    // Tracking attribution utm_content scrubbing + Luhn-valid 18-digit ad_id exempt
    captureAttribution({
      pathname: '/shop',
      search: `?utm_source=ig&utm_content=${encodeURIComponent('ring (202) 5550142 202\u2011555\u20110142')}&ad_id=120214567890123455`,
      origin: 'https://www.365d4u.com',
      cookies,
    })
    const snap = getAttributionSnapshot(cookies)
    assert.equal(snap.first_touch?.ad_id, '120214567890123455')
    assert.equal(snap.first_touch?.utm_content, 'ring')

    // Legacy apps/web/src/lib/attribution.ts mergeArrivalAttribution & readBrowserAttribution
    const legacyParams = new URLSearchParams(
      `utm_source=ig&utm_content=${encodeURIComponent('ring (202) 5550142 202 5550142 202\u2011555\u20110142')}&fbclid=120214567890123455`
    )
    const merged = mergeArrivalAttribution(null, '/shop', legacyParams)
    assert.ok(merged)
    assert.equal(merged.first_touch?.utm_content, 'ring')
    assert.equal(merged.first_touch?.fbclid, '120214567890123455')

    const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        sessionStorage: {
          getItem: () =>
            JSON.stringify({
              first_touch: {
                utm_source: 'ig',
                utm_content: 'vip (202) 5550142',
                utm_term: '202\u2011555\u20110142',
                fbclid: '120214567890123455',
                landing_path: '/shop',
                captured_at: new Date().toISOString(),
              },
            }),
          setItem: () => {},
          removeItem: () => {},
        },
      },
    })
    try {
      const readBack = readBrowserAttribution()
      assert.equal(readBack?.first_touch?.utm_content, 'vip')
      assert.equal(readBack?.first_touch?.utm_term, undefined)
      assert.equal(readBack?.first_touch?.fbclid, '120214567890123455')
    } finally {
      if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
      else delete (globalThis as Record<string, unknown>).window
    }
  })

  it('R2 P2-4: preserves newer in-memory last_touch on cookie over-budget or silent write drop, and stabilizes anonymous_id on throwing custom adapters', async () => {
    // 1. Pre-existing ~3,094-byte cookie (first_touch A) -> visit B -> cookie stays <=3200 with A,
    //    AND immediate getAttributionSnapshot, trackAddToCart & syncAttributionToBackend ALL see A + B.
    const rawPreexisting = JSON.stringify({
      f: {
        utm_source: 'meta',
        utm_campaign: '钻'.repeat(256),
        fbclid: 'f'.repeat(512),
        ad_id: 'ad_heavy_A',
        landing_page: '/shop',
      },
    })
    const preBytes = cookieEntryEncodedByteLength(ATTR_COOKIE_NAME, rawPreexisting)
    assert.ok(preBytes <= MAX_ATTR_COOKIE_ENCODED_BYTES && preBytes > 2800)

    const cookiesOver = createMemoryCookieStore({
      initial: { [ATTR_COOKIE_NAME]: rawPreexisting },
      secure: true,
    })
    const resB = captureAttribution({
      pathname: '/shop',
      search: '?utm_source=y&ad_id=ad_second_B&utm_campaign=fall_2026',
      origin: 'https://www.365d4u.com',
      cookies: cookiesOver,
    })
    assert.equal(resB.changed, true)
    assert.equal(resB.snapshot.first_touch?.ad_id, 'ad_heavy_A')
    assert.equal(resB.snapshot.last_touch?.ad_id, 'ad_second_B')
    assert.ok(
      cookieEntryEncodedByteLength(ATTR_COOKIE_NAME, cookiesOver.jar.get(ATTR_COOKIE_NAME) ?? '') <=
        MAX_ATTR_COOKIE_ENCODED_BYTES
    )

    // Immediate read-back sees BOTH immutable A and newer B!
    const snapImmediate = getAttributionSnapshot(cookiesOver)
    assert.equal(snapImmediate.first_touch?.ad_id, 'ad_heavy_A')
    assert.equal(snapImmediate.last_touch?.ad_id, 'ad_second_B')

    // trackAddToCart & syncAttributionToBackend see the EXACT same consistent snapshot
    const cartSyncBodies: Record<string, unknown>[] = []
    const addEv = trackAddToCart(
      { cartId: 'cart_mem_1', productId: 'p1', variantId: 'v1', quantity: 1, unitPriceCents: 10_000 },
      { attributionSnapshot: getAttributionSnapshot(cookiesOver) }
    )
    assert.equal(addEv?.attribution.first_touch?.ad_id, 'ad_heavy_A')
    assert.equal(addEv?.attribution.last_touch?.ad_id, 'ad_second_B')
    await syncAttributionToBackend({
      cartId: 'cart_mem_1',
      cookies: cookiesOver,
      fetchImpl: async (_u, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        cartSyncBodies.push(body)
        return Response.json({ entity_type: 'cart', entity_id: 'cart_mem_1', source_locked: false })
      },
    })
    assert.equal((cartSyncBodies[0]?.first_touch as Record<string, unknown>)?.ad_id, 'ad_heavy_A')
    assert.equal((cartSyncBodies[0]?.last_touch as Record<string, unknown>)?.ad_id, 'ad_second_B')

    // 2. Silent write drop on normal cookie: read-back detects mismatch and serves newer in-memory snapshot
    const baseCookies = createMemoryCookieStore({ secure: true })
    captureAttribution({
      pathname: '/shop',
      search: '?utm_source=ig&ad_id=ad_old_1',
      origin: 'https://www.365d4u.com',
      cookies: baseCookies,
    })
    const silentDropAdapter: CookieStoreAdapter = {
      readCookieHeader: () => baseCookies.readCookieHeader(),
      writeCookie: () => {
        // Silently drops every write!
      },
      isSecureContext: () => true,
    }
    captureAttribution({
      pathname: '/shop',
      search: '?utm_source=tiktok&ad_id=ad_new_2',
      origin: 'https://www.365d4u.com',
      cookies: silentDropAdapter,
    })
    const afterSilentDrop = getAttributionSnapshot(silentDropAdapter)
    assert.equal(afterSilentDrop.first_touch?.ad_id, 'ad_old_1')
    assert.equal(afterSilentDrop.last_touch?.ad_id, 'ad_new_2')

    // 3. Custom throwing CookieStoreAdapter reuses a stable anonymous_id across consecutive public paths
    const throwingAdapter: CookieStoreAdapter = {
      readCookieHeader() {
        throw new Error('SecurityError: cookie read blocked')
      },
      writeCookie() {
        throw new Error('SecurityError: cookie write blocked')
      },
      isSecureContext: () => true,
    }
    const c1 = captureAttribution({ pathname: '/shop', search: '?utm_source=ig&ad_id=ad_t1', cookies: throwingAdapter })
    const c2 = captureAttribution({ pathname: '/product/cuban', search: '', cookies: throwingAdapter })
    assert.ok(c1.snapshot.anonymous_id)
    assert.equal(c2.snapshot.anonymous_id, c1.snapshot.anonymous_id)
    assert.equal(getAttributionSnapshot(throwingAdapter).anonymous_id, c1.snapshot.anonymous_id)
  })

  it('R2 P2-6: FirstPartyStoreAdapter forwards adjacent distinct payment pages (A -> repeat A -> B = 2 forwards) without token leakage', async () => {
    const cookies = createMemoryCookieStore({ secure: true })
    captureAttribution({
      pathname: '/shop',
      search: '?utm_source=ig&ad_id=ad_device_leak_check',
      origin: 'https://www.365d4u.com',
      cookies,
    })

    const forwardedBodies: Record<string, unknown>[] = []
    const storeAdapter = createFirstPartyStoreAdapter({
      env: { NEXT_PUBLIC_TRACKING_SEND_PAGE_VIEW: 'true' },
      fetchImpl: async (_u, init) => {
        forwardedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
        return Response.json({ event_id: 'ok', queued: false }, { status: 202 })
      },
    })
    setTrackingAdaptersForTests([storeAdapter])

    const docState = createDocumentNavigationState()
    // Payment page A -> repeat A -> Payment page B
    processDocumentNavigation(
      { pathname: '/pay/secret_tok_alpha', search: '', cookies },
      docState
    )
    processDocumentNavigation(
      { pathname: '/pay/secret_tok_alpha', search: '', cookies },
      docState
    )
    processDocumentNavigation(
      { pathname: '/pay/secret_tok_beta', search: '', cookies },
      docState
    )
    await new Promise((r) => setTimeout(r, 15))

    assert.equal(forwardedBodies.length, 2)
    for (const body of forwardedBodies) {
      assert.equal(body.event_name, 'page_view')
      assert.equal((body.metadata as Record<string, unknown>)?.page_type, 'payment_card')
      assert.equal('attribution' in body, false)
      assert.equal(JSON.stringify(body).includes('secret_tok_alpha'), false)
      assert.equal(JSON.stringify(body).includes('secret_tok_beta'), false)
    }
  })

  it('R2 P2-7: binds pending search handoff to target navigation, invalidates on unrelated routes, and handles consecutive A/B submits', () => {
    const received: DispatchedWebEvent[] = []
    setTrackingAdaptersForTests([
      { name: 'spy', isEnabled: () => true, track: (ev) => { received.push(ev) } },
    ])
    const cookies = createMemoryCookieStore({ secure: true })
    const docState = createDocumentNavigationState()

    // 1. Submit A -> user navigates to unrelated route /product/ring -> pending search A is invalidated
    trackSearch({ query: 'Cuban Link', pageType: 'header_search', fromFormSubmit: true })
    processDocumentNavigation({ pathname: '/product/ring', search: '', cookies }, docState)
    assert.equal(consumePendingSearchNavigation('Cuban Link', '/search'), false)

    // 2. Consecutive submits A then B -> both matched accurately without clobbering
    trackSearch({ query: 'Tennis Chain', pageType: 'header_search', fromFormSubmit: true })
    trackSearch({ query: 'Iced Pendant', pageType: 'header_search', fromFormSubmit: true })
    assert.equal(consumePendingSearchNavigation('Tennis Chain', '/search'), true)
    assert.equal(consumePendingSearchNavigation('Iced Pendant', '/search'), true)
    assert.equal(consumePendingSearchNavigation('Iced Pendant', '/search'), false)

    // 3. Direct landing with no prior submit returns false
    assert.equal(consumePendingSearchNavigation('Diamond Watch', '/shop'), false)
  })

  it('R2 P2-8: CheckoutPageClient emits begin_checkout once for confirmed guest/bound member, defers on transient failure until retry bind succeeds, and suppresses on conflict/503', async (t: TestContext) => {
    const addr = {
      first_name: 'A',
      last_name: 'B',
      address_1: 'Road',
      city: 'Town',
      province: 'NY',
      postal_code: '10022',
      country_code: 'US',
      phone: '2125550194',
    }
    const makeBag = (id: string) =>
      projectStorefrontCart({
        id,
        email: 'buyer@example.test',
        currency_code: 'usd',
        total: 100,
        shipping_address: addr,
        items: [{ id: 'line', variant_id: 'variant_1', title: 'Ring', quantity: 1, unit_price: 100, total: 100 }],
        shipping_methods: [{ id: 'method', shipping_option_id: 'ship', name: 'Post', amount: 0 }],
      })
    const localBag = makeBag('cart_local')
    const memberBag = makeBag('cart_member')

    function mountComponent(name: string, modules: Record<string, unknown>) {
      const source = readFileSync(join(WEB_ROOT, 'src/components', name + '.tsx'), 'utf8')
      const { outputText } = ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
          jsxFactory: 'element',
          jsxFragmentFactory: 'fragment',
        },
      })
      let index = 0
      const slots: any[] = []
      const effects: (() => void)[] = []
      const memo = (create: () => unknown, deps: unknown[]) => {
        const i = index++
        if (!slots[i] || deps.some((v, j) => slots[i].deps[j] !== v)) {
          slots[i] = { deps, value: create() }
        }
        return slots[i].value
      }
      const hooks = {
        createContext: () => ({ Provider: 'Provider' }),
        useState(initial: unknown) {
          const i = index++
          if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
          return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }]
        },
        useRef: (current: unknown) => memo(() => ({ current }), []),
        useMemo: memo,
        useCallback: (fn: unknown, deps: unknown[]) => memo(() => fn, deps),
        useEffect(run: () => void | (() => void), deps: unknown[]) {
          const i = index
          const old = slots[i]
          memo(() => effects.push(() => { old?.cleanup?.(); slots[i].cleanup = run() }), deps)
        },
      }
      const unmount = () => {
        for (const slot of slots) {
          const fn = slot?.cleanup
          if (typeof fn === 'function') {
            slot.cleanup = undefined
            fn()
          }
        }
      }
      t.after(unmount)
      const imports: Record<string, unknown> = {
        react: hooks,
        '@/content/pages/contact-config': contactConfig,
        '@/lib/installments': installments,
        '@/lib/checkout-validation': checkoutValidation,
        './useCheckoutValidation': { useCheckoutValidation: createUseCheckoutValidation(hooks as any) },
        './CheckoutValidationUI': {
          CheckoutFieldErrorText: 'CheckoutFieldErrorText',
          CheckoutMobileStickyBar: 'CheckoutMobileStickyBar',
          CheckoutValidationSummaryBanner: 'CheckoutValidationSummaryBanner',
        },
        '@/lib/checkout-draft': { restoreCheckoutDraft: async () => null, saveCheckoutDraft: async () => true },
        './CheckoutLayout': { checkoutUI: {} },
        '@/lib/store-api': storeApi,
        '@/lib/format': formatUtil,
        '@/lib/countries': { COUNTRY_OPTIONS: [] },
        '@/lib/attribution': { isPrivateAttributionPath: () => true, readBrowserAttribution: () => null },
        ...modules,
      }
      const exports: Record<string, Function> = {}
      const element = (type: any, props: any, ...children: any[]) =>
        expandHarnessElement(type, props, ...children)
      Object.assign(imports, buildUnifiedCheckoutHarnessImports(hooks, imports, element))
      new Function('require', 'exports', 'element', 'fragment', 'document', outputText)(
        (key: string) => imports[key] ?? {},
        exports,
        element,
        'fragment', Object.assign(new EventTarget(), { getElementById: () => null })
      )
      return Object.assign(
        () => {
          index = 0
          const tree = exports[name.split('/').at(-1)!]({})
          for (const run of effects.splice(0)) run()
          return tree
        },
        { unmount }
      )
    }

    function findNode(tree: any, matches: (node: any) => boolean): any {
      if (!tree || typeof tree !== 'object') return
      if (!Array.isArray(tree) && matches(tree)) return tree
      for (const child of Array.isArray(tree) ? tree : tree.children ?? []) {
        const res = findNode(child, matches)
        if (res) return res
      }
    }

    async function runScenario(opts: {
      fetchAccountAddresses: () => Promise<{ addresses: unknown[] }>
      bindCartToAccount: () => Promise<{ cart: typeof memberBag }>
      clickPayAfterMount?: boolean
    }) {
      const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
      const tab = Object.assign(new EventTarget(), {
        location: { pathname: '/checkout' },
        localStorage: { setItem: () => {}, getItem: () => null, removeItem: () => {} },
      })
      Object.defineProperty(globalThis, 'window', { configurable: true, value: tab })
      let renderProvider: ReturnType<typeof mountComponent> | undefined
      let renderCheckout: ReturnType<typeof mountComponent> | undefined
      try {
        renderProvider = mountComponent('cart/CartProvider', {
          'next/navigation': { usePathname: () => '/checkout' },
          '@/lib/cart-api': { ...cartApi, fetchCart: async () => ({ cart: localBag }) },
        })
        const ctx = () => renderProvider!().props.value
        ctx()

        const syncedCartIds: string[] = []
        const beginCheckoutCartIds: string[] = []
        const router = { replace() {}, push() {} }
        renderCheckout = mountComponent('checkout/CheckoutPageClient', {
          '@/components/cart/CartProvider': { useCart: ctx },
          'next/navigation': { useRouter: () => router, useSearchParams: () => new URLSearchParams() },
          '@/lib/account-api': {
            fetchAccountSession: async () => ({ authenticated: false }),
            fetchAccountAddresses: opts.fetchAccountAddresses,
            createAccountAddress: async () => ({ address: { id: 'new', ...addr } }),
          },
          '@/lib/cart-api': {
            ...cartApi,
            fetchCheckoutStatus: async () => { throw new Error('No saved checkout attempt') },
            fetchCheckoutPaymentMethods: async () => ({ methods: [{ id: 'pp_paypal_paypal', enabled: true }], ocean: {} }),
            saveCheckoutAddress: async () => ({
              cart: localBag,
              shipping_options: [{ id: 'ship', name: 'Post', amount: '0.00', currency_code: 'usd', is_free: true }],
            }),
            bindCartToAccount: opts.bindCartToAccount,
            prepareCheckoutPayment: async () => {},
            createCheckoutPayment: async () => ({ state: 'completed', order: { id: 'ord_1' } }),
          },
          '@/lib/tracking': {
            syncAttributionToBackend: async (input: { cartId?: string }) => {
              if (input.cartId) syncedCartIds.push(input.cartId)
              return null
            },
            trackBeginCheckout: (input: { cartId?: string }) => {
              if (input.cartId) beginCheckoutCartIds.push(input.cartId)
              return null
            },
          },
        })

        for (let i = 0; i < 4; i++) {
          renderCheckout()
          await tick()
        }

        const beforePaySyncs = [...syncedCartIds]
        const beforePayEvents = [...beginCheckoutCartIds]

        if (opts.clickPayAfterMount) {
          const payBtn = findNode(renderCheckout(), (n) => n.props['data-testid'] === 'checkout-pay-button')
          assert.ok(payBtn, 'expected pay button')
          const form = findNode(renderCheckout(), n => n.props.id === payBtn.props.form)
          await form.props.onSubmit({ preventDefault() {}, nativeEvent: { submitter: payBtn.props } })
          await tick()
          renderCheckout()
          await tick()
        }

        return {
          beforePaySyncs,
          beforePayEvents,
          syncedCartIds,
          beginCheckoutCartIds,
        }
      } finally {
        renderCheckout?.unmount()
        renderProvider?.unmount()
        if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
        else delete (globalThis as Record<string, unknown>).window
      }
    }

    // Scenario A: Confirmed guest (401 UNAUTHENTICATED) -> emits once for cart_local
    const guestRes = await runScenario({
      fetchAccountAddresses: async () => { throw new storeApi.StoreApiError(401, 'UNAUTHORIZED', 'guest') },
      bindCartToAccount: async () => ({ cart: localBag }),
    })
    assert.deepEqual(guestRes.syncedCartIds, ['cart_local'])
    assert.deepEqual(guestRes.beginCheckoutCartIds, ['cart_local'])

    // Scenario B: Signed-in member, mount-time bind merges cart_local -> cart_member -> emits ONCE for cart_member ONLY
    const mergeRes = await runScenario({
      fetchAccountAddresses: async () => ({ addresses: [] }),
      bindCartToAccount: async () => ({ cart: memberBag }),
    })
    assert.deepEqual(mergeRes.syncedCartIds, ['cart_member'])
    assert.deepEqual(mergeRes.beginCheckoutCartIds, ['cart_member'])

    // Scenario C: Mount-time bind transient failure -> 0 calls on mount -> payment-time retry succeeds -> emits ONCE for cart_member
    let bindAttempt = 0
    const retryRes = await runScenario({
      fetchAccountAddresses: async () => ({ addresses: [] }),
      bindCartToAccount: async () => {
        if (++bindAttempt === 1) throw new Error('temporarily unavailable')
        return { cart: memberBag }
      },
      clickPayAfterMount: true,
    })
    assert.deepEqual(retryRes.beforePaySyncs, [])
    assert.deepEqual(retryRes.beforePayEvents, [])
    assert.deepEqual(retryRes.syncedCartIds, ['cart_member'])
    assert.deepEqual(retryRes.beginCheckoutCartIds, ['cart_member'])

    // Scenario D: Ownership conflict -> 0 premature emissions
    const conflictRes = await runScenario({
      fetchAccountAddresses: async () => ({ addresses: [] }),
      bindCartToAccount: async () => {
        throw new storeApi.StoreApiError(409, 'CART_OWNERSHIP_CONFLICT', 'conflict')
      },
    })
    assert.deepEqual(conflictRes.syncedCartIds, [])
    assert.deepEqual(conflictRes.beginCheckoutCartIds, [])

    // Scenario E: Account addresses 503 (unknown identity) -> 0 premature emissions
    const err503Res = await runScenario({
      fetchAccountAddresses: async () => {
        throw new storeApi.StoreApiError(503, 'UPSTREAM_UNAVAILABLE', '503')
      },
      bindCartToAccount: async () => ({ cart: memberBag }),
    })
    assert.deepEqual(err503Res.syncedCartIds, [])
    assert.deepEqual(err503Res.beginCheckoutCartIds, [])
  })
})

describe('Item 237 Wave 2B R3: Final 2 P1 & 6 P2 Regressions', () => {
  beforeEach(() => {
    resetAttributionSyncCacheForTests()
    resetTrackingDispatcherForTests()
    resetPendingSearchNavigationForTests()
    resetDocumentNavigationStateForTests()
  })

  it('R3 P1-1: isolates session, cart, customer & business events after logout, and syncs post-logout ad C as C/C under Store merge semantics regardless of arrival order', async () => {
    type StoredRow = {
      first_touch?: Record<string, unknown>
      last_touch?: Record<string, unknown>
    }
    type MergeRecord = {
      entityType: 'session' | 'customer' | 'cart'
      entityId: string
      anonymousId?: string
      mergedFirstAd?: string
      mergedLastAd?: string
    }

    // Mirrors apps/backend/src/lib/tracking/store-http.ts#storeAttribution merge semantics:
    // non-session targets look up `session(anonymous_id)` and prioritize `session.first_touch_json ?? input.first_touch`.
    function createStoreMergeHarness(options: { delaySessionSync?: boolean } = {}) {
      const db = new Map<string, StoredRow>()
      const mergeLog: MergeRecord[] = []
      let releaseDelayedSession: (() => void) | null = null
      const delayedSessionGate = new Promise<void>((r) => {
        releaseDelayedSession = r
      })
      let delayedSessionUsed = false

      const fetchImpl: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          cart_id?: string
          customer_id?: string
          anonymous_id?: string
          first_touch?: Record<string, unknown>
          last_touch?: Record<string, unknown>
        }
        const parsed = parseStoreTrackingAttribution(body)
        const entityType: 'session' | 'customer' | 'cart' = parsed.cart_id
          ? 'cart'
          : parsed.customer_id
            ? 'customer'
            : 'session'
        const entityId = (parsed.cart_id ?? parsed.customer_id ?? parsed.anonymous_id)!

        if (entityType === 'session' && options.delaySessionSync && !delayedSessionUsed) {
          delayedSessionUsed = true
          await delayedSessionGate
        }

        const sessionRow =
          entityType !== 'session' && parsed.anonymous_id
            ? db.get(`session:${parsed.anonymous_id}`)
            : undefined
        const mergedFirst = (sessionRow?.first_touch ?? parsed.first_touch) as
          | Record<string, unknown>
          | undefined
        const mergedLast = (parsed.last_touch ?? sessionRow?.last_touch) as
          | Record<string, unknown>
          | undefined

        const existing = db.get(`${entityType}:${entityId}`)
        db.set(`${entityType}:${entityId}`, {
          first_touch: existing?.first_touch ?? mergedFirst,
          last_touch: mergedLast ?? existing?.last_touch,
        })
        mergeLog.push({
          entityType,
          entityId,
          anonymousId: parsed.anonymous_id ?? undefined,
          mergedFirstAd: mergedFirst?.ad_id as string | undefined,
          mergedLastAd: mergedLast?.ad_id as string | undefined,
        })

        return Response.json({
          entity_type: entityType,
          entity_id: entityId,
          source_locked: false,
        })
      }

      return { fetchImpl, mergeLog, releaseDelayedSession: () => releaseDelayedSession?.() }
    }

    // --- Case 1: A logs in -> A logs out -> NO new ad -> B login, B cart sync & events carry ZERO A ---
    {
      const cookies = createMemoryCookieStore({ secure: true })
      const docState = createDocumentNavigationState()
      const store = createStoreMergeHarness()

      processDocumentNavigation(
        {
          pathname: '/shop',
          search: '?utm_source=ig&ad_id=ad_A_iso',
          origin: 'https://www.365d4u.com',
          cookies,
          fetchImpl: store.fetchImpl,
        },
        docState
      )
      await new Promise((r) => setTimeout(r, 10))
      await bindCustomerAttributionOnAuth('cus_A', { fetchImpl: store.fetchImpl, cookies })
      const countAfterA = store.mergeLog.length
      assert.equal(countAfterA, 2) // session A/A + customer A/A

      markCustomerAttributionLoggedOut()

      // No new ad: customer B login, B cart sync, and business events MUST carry ZERO A attribution
      assert.equal(await bindCustomerAttributionOnAuth('cus_B', { fetchImpl: store.fetchImpl, cookies }), null)
      assert.equal(await syncAttributionToBackend({ cartId: 'cart_B_no_ad', fetchImpl: store.fetchImpl, cookies }), null)
      assert.equal(store.mergeLog.length, countAfterA)
      assert.deepEqual(getAttributionSnapshot(cookies), {})

      const addEv = trackAddToCart(
        { cartId: 'cart_B_no_ad', productId: 'p1', variantId: 'v1', quantity: 1, unitPriceCents: 10_000 },
        { attributionSnapshot: getAttributionSnapshot(cookies) }
      )
      assert.deepEqual(addEv?.attribution, {})
    }

    // --- Case 2: A logs in -> A logs out -> Ad C auto-session sync completes FIRST -> B logs in -> B cart sync ---
    // Every merge input for session, customer B, and cart B MUST be C/C with rotated anonymous_id!
    {
      resetAttributionSyncCacheForTests()
      const cookies = createMemoryCookieStore({ secure: true })
      const docState = createDocumentNavigationState()
      const store = createStoreMergeHarness()

      processDocumentNavigation(
        {
          pathname: '/shop',
          search: '?utm_source=ig&ad_id=ad_A_first',
          origin: 'https://www.365d4u.com',
          cookies,
          fetchImpl: store.fetchImpl,
        },
        docState
      )
      await new Promise((r) => setTimeout(r, 10))
      await bindCustomerAttributionOnAuth('cus_A', { fetchImpl: store.fetchImpl, cookies })
      const oldAid = store.mergeLog[0].anonymousId

      markCustomerAttributionLoggedOut()

      // New campaign C arrives via processDocumentNavigation -> auto-session sync runs FIRST
      processDocumentNavigation(
        {
          pathname: '/shop',
          search: '?utm_source=tiktok&ad_id=ad_C_fresh',
          origin: 'https://www.365d4u.com',
          cookies,
          fetchImpl: store.fetchImpl,
        },
        docState
      )
      await new Promise((r) => setTimeout(r, 15))

      // Login B + sync B's cart AFTER auto-session sync finished
      await bindCustomerAttributionOnAuth('cus_B', { fetchImpl: store.fetchImpl, cookies })
      await syncAttributionToBackend({ cartId: 'cart_B_fresh', fetchImpl: store.fetchImpl, cookies })

      const postLogoutEntries = store.mergeLog.slice(2)
      assert.equal(postLogoutEntries.length, 3)
      const [sessC, custB, cartB] = postLogoutEntries
      assert.equal(sessC.entityType, 'session')
      assert.notEqual(sessC.anonymousId, oldAid)
      assert.equal(sessC.mergedFirstAd, 'ad_C_fresh')
      assert.equal(sessC.mergedLastAd, 'ad_C_fresh')

      assert.equal(custB.entityType, 'customer')
      assert.equal(custB.entityId, 'cus_B')
      assert.equal(custB.anonymousId, sessC.anonymousId)
      assert.equal(custB.mergedFirstAd, 'ad_C_fresh')
      assert.equal(custB.mergedLastAd, 'ad_C_fresh')

      assert.equal(cartB.entityType, 'cart')
      assert.equal(cartB.entityId, 'cart_B_fresh')
      assert.equal(cartB.anonymousId, sessC.anonymousId)
      assert.equal(cartB.mergedFirstAd, 'ad_C_fresh')
      assert.equal(cartB.mergedLastAd, 'ad_C_fresh')

      // Device history cookie _d4u_attr STILL preserves immutable device first_touch = A
      const rawCookieAttr = cookies.jar.get(ATTR_COOKIE_NAME) ?? ''
      assert.ok(rawCookieAttr.includes('ad_A_first'))
    }

    // --- Case 3: Late-arriving auto-session sync (B logs in BEFORE C auto-session sync resolves) ---
    {
      resetAttributionSyncCacheForTests()
      const cookies = createMemoryCookieStore({ secure: true })
      const docState = createDocumentNavigationState()
      const store = createStoreMergeHarness({ delaySessionSync: true })

      // Seed A directly then log out
      captureAttribution({
        pathname: '/shop',
        search: '?utm_source=ig&ad_id=ad_A_late',
        origin: 'https://www.365d4u.com',
        cookies,
      })
      await bindCustomerAttributionOnAuth('cus_A', { fetchImpl: store.fetchImpl, cookies })
      markCustomerAttributionLoggedOut()

      // Auto-session sync for C is delayed in flight
      processDocumentNavigation(
        {
          pathname: '/shop',
          search: '?utm_source=tiktok&ad_id=ad_C_late',
          origin: 'https://www.365d4u.com',
          cookies,
          fetchImpl: store.fetchImpl,
        },
        docState
      )
      // B logs in & syncs cart BEFORE the delayed session sync resolves
      await bindCustomerAttributionOnAuth('cus_B', { fetchImpl: store.fetchImpl, cookies })
      await syncAttributionToBackend({ cartId: 'cart_B_late', fetchImpl: store.fetchImpl, cookies })
      store.releaseDelayedSession()
      await new Promise((r) => setTimeout(r, 15))

      const cEntries = store.mergeLog.filter((m) => m.entityId !== 'cus_A')
      assert.equal(cEntries.length, 3)
      for (const entry of cEntries) {
        assert.equal(entry.mergedFirstAd, 'ad_C_late')
        assert.equal(entry.mergedLastAd, 'ad_C_late')
      }
    }
  })

  it('R3 P1-2: strips attached extensions (202-555-0142x123) and multi-space NANP ((202)  555 0142) on FIRST write, read-back, AND both BFF outbound bodies', async () => {
    // UUIDs and ISO timestamps can legitimately contain "555". Check the exact free-text
    // values at each boundary, including the first writes before any read-back scrubbing.
    const anonymousId = 'abc555de-1234-4123-8123-123456789001'
    const rawInputs = [
      'ring 202-555-0142x123',
      'ring (202)  555 0142',
      'ring (202) 555-0142 ext. 1234',
    ]

    const baseNow = Date.now()
    for (let idx = 0; idx < rawInputs.length; idx++) {
      const sample = rawInputs[idx]
      const cStore = createMemoryCookieStore({
        secure: true,
        initial: { [AID_COOKIE_NAME]: anonymousId, [BIND_COOKIE_NAME]: anonymousId },
      })
      captureAttribution({
        pathname: '/shop',
        search: `?utm_source=ig&utm_content=${encodeURIComponent(sample)}`,
        origin: 'https://www.365d4u.com',
        cookies: cStore,
      })
      // 1. Assert FIRST WRITTEN raw cookie value (before any read-back!) is already scrubbed
      const firstWrittenCookie = cStore.writes.find((w) => w.startsWith(`${ATTR_COOKIE_NAME}=`)) ?? ''
      assert.ok(firstWrittenCookie, `expected _d4u_attr write for ${sample}`)
      const rawValue = firstWrittenCookie.slice(ATTR_COOKIE_NAME.length + 1).split(';', 1)[0]
      const compact = JSON.parse(decodeURIComponent(rawValue))
      assert.equal(compact.f.utm_content, 'ring', sample)
      assert.equal((compact.s === 1 ? compact.f : compact.l).utm_content, 'ring', sample)
      assert.equal(getAttributionSnapshot(cStore).first_touch?.utm_content, 'ring')

      // 2. Assert FIRST WRITTEN legacy sessionStorage value is already scrubbed
      const storedWrites: string[] = []
      const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          sessionStorage: {
            getItem: () => null,
            setItem: (_k: string, v: string) => { storedWrites.push(v) },
            removeItem: () => {},
          },
        },
      })
      try {
        captureBrowserAttribution('/shop', `?utm_source=ig&utm_content=${encodeURIComponent(sample)}`)
      } finally {
        if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
        else delete (globalThis as Record<string, unknown>).window
      }
      assert.equal(storedWrites.length, 1)
      const legacy = JSON.parse(storedWrites[0])
      assert.equal(legacy.first_touch.utm_content, 'ring', sample)
      assert.equal(legacy.last_touch.utm_content, 'ring', sample)

      // 3. Assert search event AND both BFF outbound bodies strip all phone/extension tokens
      const searchEv = trackSearch(
        { query: sample, pageType: 'search_bar' },
        { nowMs: () => baseNow + idx * 5_000 }
      )
      assert.ok(searchEv)
      assert.equal(searchEv.metadata.search_term, 'ring')

      const env = {
        NODE_ENV: 'test',
        MEDUSA_BACKEND_URL: 'http://medusa.local:9000',
        MEDUSA_PUBLISHABLE_KEY: 'pk_test_p12',
        APP_ORIGIN: 'https://www.365d4u.com',
      }
      let outboundEventBody = ''
      const evWire = buildStoreTrackingEventPayload(searchEv)!
      const evRes = await handleTrackingEventsPost(
        new Request('https://www.365d4u.com/api/tracking/events', {
          method: 'POST',
          headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
          body: JSON.stringify(evWire),
        }),
        {
          env,
          fetchImpl: async (_u, init) => {
            outboundEventBody = String(init?.body ?? '')
            return Response.json({ event_id: evWire.event_id, queued: false }, { status: 202 })
          },
        }
      )
      assert.equal(evRes.status, 202)
      assert.equal(JSON.parse(outboundEventBody).metadata.search_term, 'ring', sample)

      let outboundAttrBody = ''
      const snap = getAttributionSnapshot(cStore)
      const attrRes = await handleTrackingAttributionPost(
        new Request('https://www.365d4u.com/api/tracking/attribution', {
          method: 'POST',
          headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
          body: JSON.stringify(snap),
        }),
        {
          env,
          fetchImpl: async (_u, init) => {
            outboundAttrBody = String(init?.body ?? '')
            return Response.json({ entity_type: 'session', entity_id: snap.anonymous_id, source_locked: false })
          },
        }
      )
      assert.equal(attrRes.status, 200)
      const outbound = JSON.parse(outboundAttrBody)
      assert.equal(outbound.anonymous_id, anonymousId)
      assert.equal(outbound.first_touch.utm_content, 'ring', sample)
      assert.equal(outbound.last_touch.utm_content, 'ring', sample)
    }
  })

  it('R3 P2-3: preserves pre-trim canonical query signal in same document so trimmed 256-CJK utm_content + &sort=price does NOT re-trigger touch/sync', async () => {
    const cookies = createMemoryCookieStore({ secure: true })
    const docState = createDocumentNavigationState()
    const syncCalls: Record<string, unknown>[] = []
    const fetchImpl: typeof fetch = async (_u, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      syncCalls.push(body)
      return Response.json({ entity_type: 'session', entity_id: body.anonymous_id, source_locked: false })
    }

    const longContent = '钻'.repeat(256)
    const t1 = new Date(Date.now() - 10_000).toISOString()
    processDocumentNavigation(
      {
        pathname: '/shop',
        search: `?utm_source=ig&ad_id=ad_trim_A&utm_content=${encodeURIComponent(longContent)}`,
        referrer: 'https://www.tiktok.com/@custom365d',
        origin: 'https://www.365d4u.com',
        nowIso: t1,
        cookies,
        fetchImpl,
      },
      docState
    )
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(syncCalls.length, 1)
    const snap1 = getAttributionSnapshot(cookies)
    assert.equal(snap1.first_touch?.ad_id, 'ad_trim_A')
    assert.equal(snap1.last_touch?.captured_at, t1)
    assert.equal(snap1.last_touch?.referrer, 'https://www.tiktok.com/@custom365d')

    // 1 second later: same ad params + `&sort=price` -> MUST NOT re-trigger sync or bump captured_at
    const t2 = new Date(Date.now() - 9_000).toISOString()
    processDocumentNavigation(
      {
        pathname: '/shop',
        search: `?utm_source=ig&ad_id=ad_trim_A&utm_content=${encodeURIComponent(longContent)}&sort=price`,
        referrer: 'https://www.tiktok.com/@custom365d',
        origin: 'https://www.365d4u.com',
        nowIso: t2,
        cookies,
        fetchImpl,
      },
      docState
    )
    await new Promise((r) => setTimeout(r, 10))
    const snap2 = getAttributionSnapshot(cookies)
    assert.equal(syncCalls.length, 1)
    assert.equal(snap2.last_touch?.captured_at, t1)
    assert.equal(snap2.last_touch?.referrer, 'https://www.tiktok.com/@custom365d')
  })

  it('R3 P2-4: TrackingProvider ignores hash-only popstate so subsequent normal campaign B is NOT marked as history traversal', async (t: TestContext) => {
    const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
    const loc = { pathname: '/shop', search: '?utm_source=ig&ad_id=ad_hash_A', hash: '', origin: 'https://www.365d4u.com', protocol: 'https:' }
    const winTarget = Object.assign(new EventTarget(), { location: loc })
    Object.defineProperty(globalThis, 'window', { configurable: true, value: winTarget })
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { referrer: '', cookie: '' } })

    const calls: Array<{ pathname: string; search: string; isHistoryTraversal?: boolean }> = []
    let currentPathname = '/shop'
    let currentSearch = 'utm_source=ig&ad_id=ad_hash_A'

    try {
      const source = readFileSync(join(WEB_ROOT, 'src/components/tracking/TrackingProvider.tsx'), 'utf8')
      const { outputText } = ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
          jsxFactory: 'element',
          jsxFragmentFactory: 'fragment',
        },
      })
      let index = 0
      const slots: any[] = []
      const effects: (() => void)[] = []
      const memo = (create: () => unknown, deps: unknown[]) => {
        const i = index++
        if (!slots[i] || deps.some((v, j) => slots[i].deps[j] !== v)) {
          slots[i] = { deps, value: create() }
        }
        return slots[i].value
      }
      const hooks = {
        Suspense: ({ children }: { children: unknown }) => children,
        useRef: (current: unknown) => memo(() => ({ current }), []),
        useEffect(run: () => void | (() => void), deps: unknown[]) {
          const i = index
          const old = slots[i]
          memo(() => effects.push(() => { old?.cleanup?.(); slots[i].cleanup = run() }), deps)
        },
      }
      const exports: Record<string, Function> = {}
      const element = (type: any, props: any, ...children: any[]) =>
        typeof type === 'function' ? type({ ...(props ?? {}), children }) : { type, props, children }
      new Function('require', 'exports', 'element', 'fragment', outputText)(
        (key: string) => {
          if (key === 'react') return hooks
          if (key === 'next/navigation') {
            return {
              usePathname: () => currentPathname,
              useSearchParams: () => new URLSearchParams(currentSearch),
            }
          }
          if (key === '@/lib/tracking') {
            return {
              processDocumentNavigation: (input: { pathname: string; search: string; isHistoryTraversal?: boolean }) => {
                calls.push({ pathname: input.pathname, search: input.search, isHistoryTraversal: input.isHistoryTraversal })
              },
            }
          }
          return {}
        },
        exports,
        element,
        'fragment'
      )
      const render = () => {
        index = 0
        exports.TrackingProvider({})
        for (const run of effects.splice(0)) run()
      }

      // 1. Land on ad A
      render()
      assert.equal(calls.length, 1)
      assert.equal(calls[0].isHistoryTraversal, false)

      // 2. Jump to #reviews then Back (hash-only popstate: pathname + search unchanged)
      loc.hash = '#reviews'
      loc.hash = ''
      winTarget.dispatchEvent(new Event('popstate'))

      // 3. Normal navigation to ad B -> MUST have isHistoryTraversal === false!
      currentSearch = 'utm_source=tiktok&ad_id=ad_hash_B'
      loc.search = `?${currentSearch}`
      render()
      assert.equal(calls.length, 2)
      assert.equal(calls[1].search, '?utm_source=tiktok&ad_id=ad_hash_B')
      assert.equal(calls[1].isHistoryTraversal, false)

      // 4. Genuine browser Back to ad A -> MUST have isHistoryTraversal === true!
      currentSearch = 'utm_source=ig&ad_id=ad_hash_A'
      loc.search = `?${currentSearch}`
      winTarget.dispatchEvent(new Event('popstate'))
      render()
      assert.equal(calls.length, 3)
      assert.equal(calls[2].isHistoryTraversal, true)

      for (const slot of slots) slot?.cleanup?.()
    } finally {
      if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
      else delete (globalThis as Record<string, unknown>).window
      if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc)
      else delete (globalThis as Record<string, unknown>).document
    }
  })

  it('R3 P2-5: legacy lib/attribution.ts preserves 12-digit utm_id=123456789012 via structured ID validation while rejecting contact info', () => {
    const merged = mergeArrivalAttribution(
      null,
      '/shop',
      new URLSearchParams('utm_source=ig&utm_id=123456789012&fbclid=123456789012')
    )
    assert.equal(merged?.first_touch?.utm_id, '123456789012')
    assert.equal(merged?.first_touch?.fbclid, '123456789012')

    // Rejects emails / parenthesized phones / international +phone in utm_id
    for (const bad of ['user@example.com', '(202) 555-0142', '+12025550142']) {
      const badMerged = mergeArrivalAttribution(
        null,
        '/shop',
        new URLSearchParams(`utm_source=ig&utm_id=${encodeURIComponent(bad)}`)
      )
      assert.equal(badMerged?.first_touch?.utm_id, undefined, `should reject contact in utm_id: ${bad}`)
    }

    const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        sessionStorage: {
          getItem: () =>
            JSON.stringify({
              first_touch: {
                utm_source: 'ig',
                utm_id: '123456789012',
                fbclid: '123456789012',
                landing_path: '/shop',
                captured_at: new Date().toISOString(),
              },
            }),
          setItem: () => {},
          removeItem: () => {},
        },
      },
    })
    try {
      const readBack = readBrowserAttribution()
      assert.equal(readBack?.first_touch?.utm_id, '123456789012')
      assert.equal(readBack?.first_touch?.fbclid, '123456789012')
    } finally {
      if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
      else delete (globalThis as Record<string, unknown>).window
    }
  })

  it('R3 P2-6: default browser path (no custom cookies arg) reuses one stable anonymous_id across captures, events, and sync when document.cookie throws or silently drops writes', async () => {
    for (const mode of ['throws', 'silent_drop'] as const) {
      resetAttributionSyncCacheForTests()
      const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
      const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          location: { protocol: 'https:', pathname: '/shop', search: '', origin: 'https://www.365d4u.com' },
          sessionStorage: {
            _m: new Map<string, string>(),
            getItem(k: string) { return this._m.get(k) ?? null },
            setItem(k: string, v: string) { this._m.set(k, v) },
            removeItem(k: string) { this._m.delete(k) },
          },
        },
      })
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value:
          mode === 'throws'
            ? {
                get cookie() { throw new Error('SecurityError') },
                set cookie(_v: string) { throw new Error('SecurityError') },
              }
            : {
                get cookie() { return '' },
                set cookie(_v: string) { /* silently drop */ },
              },
      })

      try {
        const c1 = captureAttribution({ pathname: '/shop', search: '?utm_source=ig&ad_id=ad_def_1' })
        const c2 = captureAttribution({ pathname: '/product/cuban', search: '' })
        const snap = getAttributionSnapshot()
        const ev = trackAddToCart({
          cartId: `cart_def_${mode}`,
          productId: 'p1',
          variantId: 'v1',
          quantity: 1,
          unitPriceCents: 12_000,
        })
        let syncedAid: string | undefined
        await syncAttributionToBackend({
          cartId: `cart_def_${mode}`,
          fetchImpl: async (_u, init) => {
            const body = JSON.parse(String(init?.body ?? '{}')) as { anonymous_id?: string; cart_id?: string }
            syncedAid = body.anonymous_id
            return Response.json({ entity_type: 'cart', entity_id: body.cart_id, source_locked: false })
          },
        })

        assert.ok(c1.snapshot.anonymous_id, `expected anonymous_id in mode=${mode}`)
        assert.equal(c2.snapshot.anonymous_id, c1.snapshot.anonymous_id)
        assert.equal(snap.anonymous_id, c1.snapshot.anonymous_id)
        assert.equal(snap.first_touch?.ad_id, 'ad_def_1')
        assert.equal(ev?.attribution.anonymous_id, c1.snapshot.anonymous_id)
        assert.equal(syncedAid, c1.snapshot.anonymous_id)
      } finally {
        if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
        else delete (globalThis as Record<string, unknown>).window
        if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc)
        else delete (globalThis as Record<string, unknown>).document
      }
    }
  })

  it('R3 P2-7: purges superseded older search submission when newer submission lands AND clears queue on bare /shop or /search without ?q=', () => {
    const cookies = createMemoryCookieStore({ secure: true })
    const docState = createDocumentNavigationState()

    // 1. Submit ring, then submit chain -> chain lands & is consumed -> superseded ring is purged
    trackSearch({ query: 'ring', pageType: 'header_search', fromFormSubmit: true, targetPath: '/search' })
    trackSearch({ query: 'chain', pageType: 'header_search', fromFormSubmit: true, targetPath: '/search' })
    assert.equal(consumePendingSearchNavigation('chain', '/search'), true)
    // Later independent direct /search?q=ring MUST NOT be suppressed!
    assert.equal(consumePendingSearchNavigation('ring', '/search'), false)

    // 2. Submit watch -> navigate to bare /shop (NO ?q=) -> queue is cleared -> direct /search?q=watch is NOT suppressed
    trackSearch({ query: 'watch', pageType: 'header_search', fromFormSubmit: true, targetPath: '/search' })
    processDocumentNavigation({ pathname: '/shop', search: '', cookies }, docState)
    assert.equal(consumePendingSearchNavigation('watch', '/search'), false)

    // 3. Submit pendant -> navigate to /search?q=pendant (WITH ?q=) -> queue is preserved & consumed cleanly
    trackSearch({ query: 'pendant', pageType: 'header_search', fromFormSubmit: true, targetPath: '/search' })
    processDocumentNavigation({ pathname: '/search', search: '?q=pendant', cookies }, docState)
    assert.equal(consumePendingSearchNavigation('pendant', '/search'), true)
  })

  it('R3 P2-8: confirmed guest with cached cart_local and mount refreshCart() 503 defers telemetry and emits ONCE for cart_guest_refreshed upon recovery', async (t: TestContext) => {
    const addr = { first_name: 'A', last_name: 'B', address_1: 'Road', city: 'Town', province: 'NY', postal_code: '10022', country_code: 'US', phone: '2125550194' }
    const makeBag = (id: string) =>
      projectStorefrontCart({
        id,
        email: 'guest@example.test',
        currency_code: 'usd',
        total: 100,
        shipping_address: addr,
        items: [{ id: 'line', variant_id: 'variant_1', title: 'Ring', quantity: 1, unit_price: 100, total: 100 }],
        shipping_methods: [{ id: 'method', shipping_option_id: 'ship', name: 'Post', amount: 0 }],
      })
    const cachedBag = makeBag('cart_local')
    const refreshedBag = makeBag('cart_guest_refreshed')

    function mountComponent(name: string, modules: Record<string, unknown>) {
      const source = readFileSync(join(WEB_ROOT, 'src/components', name + '.tsx'), 'utf8')
      const { outputText } = ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
          jsxFactory: 'element',
          jsxFragmentFactory: 'fragment',
        },
      })
      let index = 0
      const slots: any[] = []
      const effects: (() => void)[] = []
      const memo = (create: () => unknown, deps: unknown[]) => {
        const i = index++
        if (!slots[i] || deps.some((v, j) => slots[i].deps[j] !== v)) {
          slots[i] = { deps, value: create() }
        }
        return slots[i].value
      }
      const hooks = {
        createContext: () => ({ Provider: 'Provider' }),
        useState(initial: unknown) {
          const i = index++
          if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
          return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }]
        },
        useRef: (current: unknown) => memo(() => ({ current }), []),
        useMemo: memo,
        useCallback: (fn: unknown, deps: unknown[]) => memo(() => fn, deps),
        useEffect(run: () => void | (() => void), deps: unknown[]) {
          const i = index
          const old = slots[i]
          memo(() => effects.push(() => { old?.cleanup?.(); slots[i].cleanup = run() }), deps)
        },
      }
      const unmount = () => {
        for (const slot of slots) {
          const fn = slot?.cleanup
          if (typeof fn === 'function') {
            slot.cleanup = undefined
            fn()
          }
        }
      }
      t.after(unmount)
      const imports: Record<string, unknown> = {
        react: hooks,
        '@/content/pages/contact-config': contactConfig,
        '@/lib/installments': installments,
        '@/lib/checkout-validation': checkoutValidation,
        './useCheckoutValidation': { useCheckoutValidation: createUseCheckoutValidation(hooks as any) },
        './CheckoutValidationUI': {
          CheckoutFieldErrorText: 'CheckoutFieldErrorText',
          CheckoutMobileStickyBar: 'CheckoutMobileStickyBar',
          CheckoutValidationSummaryBanner: 'CheckoutValidationSummaryBanner',
        },
        '@/lib/checkout-draft': { restoreCheckoutDraft: async () => null, saveCheckoutDraft: async () => true },
        './CheckoutLayout': { checkoutUI: {} },
        '@/lib/store-api': storeApi,
        '@/lib/format': formatUtil,
        '@/lib/countries': { COUNTRY_OPTIONS: [] },
        '@/lib/attribution': { isPrivateAttributionPath: () => true, readBrowserAttribution: () => null },
        ...modules,
      }
      const exports: Record<string, Function> = {}
      const element = (type: any, props: any, ...children: any[]) =>
        expandHarnessElement(type, props, ...children)
      Object.assign(imports, buildUnifiedCheckoutHarnessImports(hooks, imports, element))
      new Function('require', 'exports', 'element', 'fragment', 'document', outputText)(
        (key: string) => imports[key] ?? {},
        exports,
        element,
        'fragment', Object.assign(new EventTarget(), { getElementById: () => null })
      )
      return Object.assign(
        () => {
          index = 0
          const tree = exports[name.split('/').at(-1)!]({})
          for (const run of effects.splice(0)) run()
          return tree
        },
        { unmount }
      )
    }

    const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const tab = Object.assign(new EventTarget(), {
      location: { pathname: '/checkout' },
      localStorage: { setItem: () => {}, getItem: () => null, removeItem: () => {} },
    })
    Object.defineProperty(globalThis, 'window', { configurable: true, value: tab })
    let renderProvider: ReturnType<typeof mountComponent> | undefined
    let renderCheckout: ReturnType<typeof mountComponent> | undefined
    try {
      let fetchCartAttempt = 0
      renderProvider = mountComponent('cart/CartProvider', {
        'next/navigation': { usePathname: () => '/checkout' },
        '@/lib/cart-api': {
          ...cartApi,
          fetchCart: async () => {
            fetchCartAttempt += 1
            if (fetchCartAttempt === 1) return { cart: cachedBag } // pre-loaded cache before entering checkout
            if (fetchCartAttempt === 2) throw new storeApi.StoreApiError(503, 'UPSTREAM_UNAVAILABLE', '503')
            return { cart: refreshedBag }
          },
        },
      })
      const ctx = () => renderProvider!().props.value
      // Pre-load cached cart_local
      ctx()
      await tick()
      assert.equal(ctx().cart?.id, 'cart_local')

      const syncedCartIds: string[] = []
      const beginCheckoutCartIds: string[] = []
      renderCheckout = mountComponent('checkout/CheckoutPageClient', {
        '@/components/cart/CartProvider': { useCart: ctx },
        'next/navigation': { useRouter: () => ({ replace: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams() },
        '@/lib/account-api': {
          fetchAccountSession: async () => ({ authenticated: false }),
          fetchAccountAddresses: async () => { throw new storeApi.StoreApiError(401, 'UNAUTHORIZED', 'guest') },
          createAccountAddress: async () => ({ address: { id: 'new', ...addr } }),
        },
        '@/lib/cart-api': {
          ...cartApi,
          fetchCheckoutStatus: async () => { throw new Error('No saved checkout attempt') },
          fetchCheckoutPaymentMethods: async () => ({ methods: [{ id: 'pp_paypal_paypal', enabled: true }], ocean: {} }),
          fetchCheckoutShippingOptions: async () => ({ shipping_options: [{ id: 'ship', name: 'Post', amount: '0.00', currency_code: 'usd' }] }),
          bindCartToAccount: async () => ({ cart: cachedBag }),
        },
        '@/lib/tracking': {
          syncAttributionToBackend: async (input: { cartId?: string }) => {
            if (input.cartId) syncedCartIds.push(input.cartId)
            return null
          },
          trackBeginCheckout: (input: { cartId?: string }) => {
            if (input.cartId) beginCheckoutCartIds.push(input.cartId)
            return null
          },
        },
      })

      // Mount /checkout -> refreshCart() hits 503 (attempt #2), cached cart_local stays visible,
      // MUST NOT prematurely emit telemetry for stale cart_local!
      for (let i = 0; i < 4; i++) {
        renderCheckout()
        await tick()
      }
      assert.equal(ctx().cart?.id, 'cart_local')
      assert.deepEqual(syncedCartIds, [])
      assert.deepEqual(beginCheckoutCartIds, [])

      // Recovery: subsequent refreshCart() succeeds (attempt #3) with cart_guest_refreshed -> emits ONCE!
      await ctx().refreshCart()
      for (let i = 0; i < 3; i++) {
        renderCheckout()
        await tick()
      }
      assert.equal(ctx().cart?.id, 'cart_guest_refreshed')
      assert.deepEqual(syncedCartIds, ['cart_guest_refreshed'])
      assert.deepEqual(beginCheckoutCartIds, ['cart_guest_refreshed'])
    } finally {
      renderCheckout?.unmount()
      renderProvider?.unmount()
      if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
      else delete (globalThis as Record<string, unknown>).window
    }
  })
})

it('retains entire mixed-case Meta clicks through the cookie budget and reads late SDK cookies', () => {
  const cookies = createMemoryCookieStore({initial:{_fbc:'fb.1.1767225600123.stale_old_click'}})
  const nowIso = '2026-01-03T00:00:01.123Z'
  const nowMs = Date.parse(nowIso)
  const id = 'IwY2xjawAbCdEf123-_XYZ'.padEnd(512,'x')
  const expected = 'fb.1.' + nowMs + '.' + id
  const search = new URLSearchParams({fbclid:id,gclid:'a'.repeat(512),ttclid:'b'.repeat(512),
    wbraid:'w'.repeat(512),gbraid:'g'.repeat(512),utm_content:'c'.repeat(256)})
  const {snapshot} = captureAttribution({pathname:'/shop',search:'?'+search,cookies,nowIso})
  assert.equal(snapshot.last_touch?.fbclid,id)
  assert.equal(snapshot.last_touch?.fbc,expected)
  assert.ok(encodeURIComponent(cookies.jar.get(ATTR_COOKIE_NAME)!).length <= MAX_ATTR_COOKIE_ENCODED_BYTES)
  cookies.jar.set('_fbp','fb.1.1767225600123.123456789')
  cookies.jar.set('_fbc','fb.1.1767225600123.'+id)
  const later = getAttributionSnapshot(cookies, nowMs)
  assert.equal(later.last_touch?.fbp,cookies.jar.get('_fbp'))
  assert.equal(later.last_touch?.fbc,expected)
  assert.equal(parseStoreTrackingAttribution(later).last_touch?.fbclid,id)
  const invalid = captureAttribution({pathname:'/shop',search:'?fbclid='+id+'X',cookies:createMemoryCookieStore(),nowIso})
  assert.equal(invalid.snapshot.last_touch?.fbclid,undefined)
  assert.equal(invalid.snapshot.last_touch?.fbc,undefined)
})

it('keeps the original click time across updated campaign tags and stale cookies on later visits', () => {
  const cookies = createMemoryCookieStore({initial:{_fbc:'fb.1.1767225600123.stale_old_click'}})
  const id = 'IwY2xjawAbCdEf123-_XYZ'
  const capture = (search: string, day: number) => captureAttribution({
    pathname:'/shop',search,cookies,nowIso:'2026-01-0'+day+'T00:00:01.123Z',
  }).snapshot.last_touch
  const first = capture('?fbclid='+id,2)
  assert.equal(capture('?fbclid='+id+'&utm_source=paid',3)?.fbc,first?.fbc)
  const nonMeta = capture('?utm_source=search',4)
  assert.equal(nonMeta?.fbc,first?.fbc)
  assert.equal(nonMeta?.fbclid,undefined, 'Must never copy raw fbclid onto a later non-Meta campaign')
  assert.equal(capture('?fbclid=NewClickId_123',5)?.fbc,'fb.1.'+Date.parse('2026-01-05T00:00:01.123Z')+'.NewClickId_123')
})

describe('Item 415 Wave 2: Meta fbc freshness, pairing isolation, and non-revival alignment with Wave 1 contracts', () => {
  beforeEach(() => {
    resetAttributionSyncCacheForTests()
    resetTrackingDispatcherForTests()
  })

  it('re-exports Wave 1 Meta click helpers from tracking/types.ts', () => {
    assert.equal(META_FBC_MAX_AGE_MS, 90 * 24 * 60 * 60 * 1000)
    assert.equal(isMetaClickId('Ab_12345678901_x'), true)
    assert.equal(isMetaClickId('short'), false)
    assert.equal(isMetaClickId('undefined'), false)
    assert.equal(isMetaFbc('fb.1.1797839000000.Ab_12345678901_x'), true)
    assert.equal(typeof metaFbc, 'function')
    assert.equal(typeof boundMetaFbc, 'function')
    assert.equal(typeof freshMetaFbc, 'function')
  })

  it('isolates a genuine new URL fbclid from an unrelated stored _fbc cookie and preserves original time on repeat visits', () => {
    const t1 = Date.parse('2026-12-10T10:00:00.000Z')
    const t2 = Date.parse('2026-12-12T10:00:00.000Z')
    const t3 = Date.parse('2026-12-14T10:00:00.000Z')
    const cookies = createMemoryCookieStore({
      secure: true,
      initial: {
        _fbp: 'fb.1.1796000000000.987654321',
        _fbc: `fb.1.${t1}.UnrelatedOldClick_1`,
      },
    })

    // Genuine new URL fbclid is isolated from UnrelatedOldClick_1
    const first = captureAttribution({
      pathname: '/shop',
      search: '?fbclid=GenuineNewClick_2&utm_source=meta',
      nowIso: new Date(t2).toISOString(),
      cookies,
    })
    assert.equal(first.snapshot.last_touch?.fbclid, 'GenuineNewClick_2')
    assert.equal(first.snapshot.last_touch?.fbc, `fb.1.${t2}.GenuineNewClick_2`)
    assert.equal(first.snapshot.last_touch?.fbp, 'fb.1.1796000000000.987654321')

    // Repeat visit of the exact same fbclid preserves original observation time t2
    const repeat = captureAttribution({
      pathname: '/shop',
      search: '?fbclid=GenuineNewClick_2&utm_source=meta&utm_campaign=retarget',
      nowIso: new Date(t3).toISOString(),
      cookies,
    })
    assert.equal(repeat.snapshot.last_touch?.fbclid, 'GenuineNewClick_2')
    assert.equal(repeat.snapshot.last_touch?.fbc, `fb.1.${t2}.GenuineNewClick_2`)
  })

  it('never injects an older retained raw fbclid over a newer valid _fbc cookie in snapshot() or carry-forward', () => {
    const t1 = Date.parse('2026-12-10T10:00:00.000Z')
    const t2 = Date.parse('2026-12-15T10:00:00.000Z')
    const t3 = Date.parse('2026-12-16T10:00:00.000Z')
    const cookies = createMemoryCookieStore({
      secure: true,
      initial: { _fbp: 'fb.1.1796000000000.111222333' },
    })

    captureAttribution({
      pathname: '/shop',
      search: '?fbclid=OlderClick_1111&utm_source=meta',
      nowIso: new Date(t1).toISOString(),
      cookies,
    })

    // Later SDK sets a newer valid _fbc cookie with a different suffix
    const newerCookie = `fb.1.${t2}.NewerClick_2222`
    cookies.jar.set('_fbc', newerCookie)

    // getAttributionSnapshot() must prefer newerCookie and MUST NOT keep OlderClick_1111
    const snap = getAttributionSnapshot(cookies, t3)
    assert.equal(snap.last_touch?.fbc, newerCookie)
    assert.equal(snap.last_touch?.fbclid, undefined)
    assert.equal(snap.last_touch?.fbp, 'fb.1.1796000000000.111222333')

    // Subsequent non-Meta campaign carry-forward also picks newerCookie and never injects OlderClick_1111
    const nextCampaign = captureAttribution({
      pathname: '/shop',
      search: '?utm_source=google&utm_campaign=brand',
      nowIso: new Date(t3).toISOString(),
      cookies,
    })
    assert.equal(nextCampaign.snapshot.last_touch?.fbc, newerCookie)
    assert.equal(nextCampaign.snapshot.last_touch?.fbclid, undefined)
    assert.equal(nextCampaign.snapshot.last_touch?.utm_source, 'google')
    assert.equal(nextCampaign.snapshot.last_touch?.fbp, 'fb.1.1796000000000.111222333')

    // A -> B -> old bookmarked A must preserve B even after the SDK cookie disappears.
    const replay = captureAttribution({
      pathname: '/shop',
      search: '?utm_source=bookmark&fbclid=OlderClick_1111',
      nowIso: new Date(t3 + 1000).toISOString(),
      cookies,
    })
    assert.equal(replay.snapshot.last_touch?.fbc, newerCookie)
    assert.equal(replay.snapshot.last_touch?.fbclid, undefined)
    cookies.jar.delete('_fbc')
    assert.equal(getAttributionSnapshot(cookies, t3 + 2000).last_touch?.fbc, newerCookie)
  })

  it('enforces 90-day freshness and drops expired/inconsistent fbc & fbclid without removing fbp, unrelated attribution, or the event', () => {
    const clickMs = Date.parse('2026-09-01T00:00:00.000Z')
    const justUnder90d = clickMs + META_FBC_MAX_AGE_MS - 1_000
    const exact90d = clickMs + META_FBC_MAX_AGE_MS
    const over90d = clickMs + META_FBC_MAX_AGE_MS + 24 * 60 * 60 * 1000
    const cookies = createMemoryCookieStore({
      secure: true,
      initial: { _fbp: 'fb.1.1788000000000.555666777' },
    })

    captureAttribution({
      pathname: '/shop',
      search: '?fbclid=AgedClick_90dTest&utm_source=meta&ad_id=ad_90d',
      nowIso: new Date(clickMs).toISOString(),
      cookies,
    })

    // Just under 90d -> kept
    const freshSnap = getAttributionSnapshot(cookies, justUnder90d)
    assert.equal(freshSnap.last_touch?.fbc, `fb.1.${clickMs}.AgedClick_90dTest`)
    assert.equal(freshSnap.last_touch?.fbp, 'fb.1.1788000000000.555666777')

    // Exactly 90d -> dropped cleanly, fbp & unrelated attribution preserved, NEVER re-dated
    const atBoundary = getAttributionSnapshot(cookies, exact90d)
    assert.equal(atBoundary.first_touch?.fbc, undefined)
    assert.equal(atBoundary.first_touch?.fbclid, undefined)
    assert.equal(atBoundary.last_touch?.fbc, undefined)
    assert.equal(atBoundary.last_touch?.fbclid, undefined)
    assert.equal(atBoundary.last_touch?.fbp, 'fb.1.1788000000000.555666777')
    assert.equal(atBoundary.last_touch?.utm_source, 'meta')
    assert.equal(atBoundary.last_touch?.ad_id, 'ad_90d')

    // Expired _fbc cookie (> 90d) on carry-forward is dropped without dropping fbp or new campaign
    cookies.jar.set('_fbc', `fb.1.${clickMs}.AgedClick_90dTest`)
    const afterExpiry = captureAttribution({
      pathname: '/shop',
      search: '?utm_source=email&utm_campaign=vip',
      nowIso: new Date(over90d).toISOString(),
      cookies,
    })
    assert.equal(afterExpiry.snapshot.last_touch?.fbc, undefined)
    assert.equal(afterExpiry.snapshot.last_touch?.fbclid, undefined)
    assert.equal(afterExpiry.snapshot.last_touch?.fbp, 'fb.1.1788000000000.555666777')
    assert.equal(afterExpiry.snapshot.last_touch?.utm_source, 'email')

    // Inconsistent { fbclid, fbc } pair on last_touch drops Meta click and NEVER revives older first_touch click
    const nowMs = Date.now()
    const validFirstFbc = `fb.1.${nowMs - 60_000}.FirstValid_1234`
    const mixedSync = buildSyncRequestPayload(
      {
        anonymous_id: 'anon_mixed_test_1',
        first_touch: {
          utm_source: 'meta',
          fbclid: 'FirstValid_1234',
          fbc: validFirstFbc,
          fbp: 'fb.1.1790000000000.123',
        },
        last_touch: {
          utm_source: 'meta',
          fbclid: 'ConflictA_1234',
          fbc: `fb.1.${nowMs - 10_000}.ConflictB_1234`,
          fbp: 'fb.1.1790000000000.123',
        },
      },
      null,
      null,
      { nowMs }
    )
    assert.ok(mixedSync)
    assert.equal(mixedSync.payload.last_touch?.fbc, undefined)
    assert.equal(mixedSync.payload.last_touch?.fbclid, undefined)
    assert.equal(mixedSync.payload.first_touch?.fbc, undefined)
    assert.equal(mixedSync.payload.first_touch?.fbclid, undefined)
    assert.equal(mixedSync.payload.last_touch?.fbp, 'fb.1.1790000000000.123')
    assert.equal(mixedSync.payload.last_touch?.utm_source, 'meta')

    // mergeFirstPartyAttribution with expired incoming cookie also drops fbc cleanly
    const merged = mergeFirstPartyAttribution(
      { first_touch: { utm_source: 'ig', captured_at: new Date(clickMs).toISOString() }, last_touch: { utm_source: 'ig', captured_at: new Date(clickMs).toISOString() } },
      {
        touch: { utm_source: 'newsletter', fbc: `fb.1.${clickMs}.AgedClick_90dTest`, fbp: 'fb.1.1788000000000.555666777', captured_at: new Date(over90d).toISOString() },
        hasCampaignSignal: true,
        isPrivateRoute: false,
        nowMs: over90d,
      }
    )
    assert.equal(merged.next.last_touch?.fbc, undefined)
    assert.equal(merged.next.last_touch?.fbp, 'fb.1.1788000000000.555666777')
    assert.equal(merged.next.last_touch?.utm_source, 'newsletter')

    // buildStoreTrackingEventPayload drops expired 91d fbc while keeping fbp and the event itself
    const expiredEv = trackAddToCart(
      { variantId: 'var_exp_1', quantity: 1, unitPriceCents: 15000 },
      {
        attributionSnapshot: {
          anonymous_id: 'anon_exp_event_1',
          last_touch: {
            utm_source: 'meta',
            fbp: 'fb.1.1790000000000.777',
            fbc: `fb.1.${Date.now() - META_FBC_MAX_AGE_MS - 60_000}.ExpiredClick_91d`,
            fbclid: 'ExpiredClick_91d',
          },
        },
      }
    )!
    const wire = buildStoreTrackingEventPayload(expiredEv)!
    assert.equal(wire.event_name, 'add_to_cart')
    assert.equal(wire.attribution?.anonymous_id, 'anon_exp_event_1')
    assert.equal(wire.attribution?.last_touch?.fbp, 'fb.1.1790000000000.777')
    assert.equal(wire.attribution?.last_touch?.fbc, undefined)
    assert.equal(wire.attribution?.last_touch?.fbclid, undefined)
  })
})

describe('Item 402 Wave 2: surgical _ga client_id attribution forwarding (zero migrations)', () => {
  beforeEach(() => {
    resetAttributionSyncCacheForTests()
    resetTrackingDispatcherForTests()
    resetDocumentNavigationStateForTests()
  })

  it('parses valid _ga cookies strictly with isGaClientId and rejects malformed values', () => {
    assert.equal(parseGaClientIdFromCookie('GA1.1.123456789.1767225600'), '123456789.1767225600')
    assert.equal(
      parseGaClientIdFromCookie('  GA1.2.12345678901234567890.1767225600  '),
      '12345678901234567890.1767225600'
    )
    assert.equal(parseGaClientIdFromCookie('GA1.1.abc.1767225600'), undefined)
    assert.equal(parseGaClientIdFromCookie('GA1.1.123456789'), undefined)
    assert.equal(parseGaClientIdFromCookie('123456789.1767225600'), undefined)
    assert.equal(parseGaClientIdFromCookie('GA1.1.123456789012345678901.1767225600'), undefined)
    assert.equal(parseGaClientIdFromCookie('GA1.1.123.456.789'), undefined)
    assert.equal(parseGaClientIdFromCookie(''), undefined)
    assert.equal(parseGaClientIdFromCookie(null), undefined)
  })

  it('enriches outgoing last_touch with ga_client_id while preserving first_touch, campaign params, and never guessing ga_session_id', async () => {
    const cookies = createMemoryCookieStore({
      secure: true,
      initial: { [GA_COOKIE_NAME]: 'GA1.1.123456789.1767225600' },
    })

    const firstVisit = captureAttribution({
      pathname: '/shop',
      search: '?utm_source=google&utm_medium=cpc&utm_campaign=rings_q4',
      nowIso: '2026-12-20T10:00:00.000Z',
      cookies,
    })
    const secondVisit = captureAttribution({
      pathname: '/product/diamond-ring',
      search: '?utm_source=meta&utm_campaign=retargeting_q4&fbclid=IwAR_test_ga4',
      nowIso: '2026-12-21T10:00:00.000Z',
      cookies,
    })
    assert.equal(firstVisit.changed, true)
    assert.equal(secondVisit.changed, true)

    // Snapshot / cookie jar itself never stores ga_client_id
    assert.equal(secondVisit.snapshot.first_touch?.ga_client_id, undefined)
    assert.equal(secondVisit.snapshot.last_touch?.ga_client_id, undefined)

    const postedBodies: Array<Record<string, unknown>> = []
    const fetchImpl: typeof fetch = async (_u, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      postedBodies.push(body)
      return Response.json({
        entity_type: body.cart_id ? 'cart' : 'session',
        entity_id: body.cart_id ?? body.anonymous_id,
        source_locked: false,
      })
    }

    const gaEnv = { NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-5XQ68B4WML' }
    await syncAttributionToBackend({
      cartId: 'cart_ga_01',
      pathname: '/product/diamond-ring',
      cookies,
      env: gaEnv,
      fetchImpl,
    })

    assert.equal(postedBodies.length, 1)
    const sent = postedBodies[0]
    // Must pass shared contract validator cleanly
    const validated = parseStoreTrackingAttribution(sent)
    assert.equal(validated.cart_id, 'cart_ga_01')
    assert.equal(validated.first_touch?.utm_source, 'google')
    assert.equal(validated.first_touch?.utm_campaign, 'rings_q4')
    assert.equal(validated.first_touch?.ga_client_id, undefined)
    assert.equal(validated.last_touch?.utm_source, 'meta')
    assert.equal(validated.last_touch?.utm_campaign, 'retargeting_q4')
    assert.equal(validated.last_touch?.fbclid, 'IwAR_test_ga4')
    assert.equal(validated.last_touch?.captured_at, '2026-12-21T10:00:00.000Z')
    assert.equal(validated.last_touch?.ga_client_id, '123456789.1767225600')
    // NEVER guess ga_session_id from the second segment of _ga!
    assert.equal(validated.last_touch?.ga_session_id, undefined)

    // Deduplicates identical repeat sync (fingerprint includes ga_client_id)
    await syncAttributionToBackend({
      cartId: 'cart_ga_01',
      pathname: '/checkout',
      cookies,
      env: gaEnv,
      fetchImpl,
    })
    assert.equal(postedBodies.length, 1)

    // Explicit authoritative gaSessionId passes isGaSessionId; malformed one is omitted
    const withSession = buildSyncRequestPayload(secondVisit.snapshot, 'cart_ga_02', null, {
      cookies,
      pathname: '/checkout',
      env: gaEnv,
      gaSessionId: '1767225650',
    })
    assert.equal(withSession?.payload.last_touch?.ga_client_id, '123456789.1767225600')
    assert.equal(withSession?.payload.last_touch?.ga_session_id, '1767225650')

    const withBadSession = buildSyncRequestPayload(secondVisit.snapshot, 'cart_ga_03', null, {
      cookies,
      pathname: '/checkout',
      env: gaEnv,
      gaSessionId: '0',
    })
    assert.equal(withBadSession?.payload.last_touch?.ga_client_id, '123456789.1767225600')
    assert.equal(withBadSession?.payload.last_touch?.ga_session_id, undefined)

    // BFF round-trip validation accepts the enriched cart payload cleanly
    const bffRes = await handleTrackingAttributionPost(
      new Request('https://www.365d4u.com/api/tracking/attribution', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://www.365d4u.com',
        },
        body: JSON.stringify(sent),
      }),
      {
        env: {
          APP_ORIGIN: 'https://www.365d4u.com',
          MEDUSA_BACKEND_URL: 'https://api.365d4u.com',
          NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_ga4_mp',
        },
        fetchImpl: async (_url, init) => {
          const forwarded = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          assert.equal(
            (forwarded.last_touch as Record<string, unknown>)?.ga_client_id,
            '123456789.1767225600'
          )
          return Response.json({
            entity_type: 'cart',
            entity_id: 'cart_ga_01',
            source_locked: false,
          })
        },
      }
    )
    assert.equal(bffRes.status, 200)
  })

  it('re-syncs cart when _ga arrives late at /checkout and omits malformed _ga cookies cleanly', async () => {
    const cookies = createMemoryCookieStore({ secure: true })
    captureAttribution({
      pathname: '/shop',
      search: '?utm_source=google&utm_campaign=pendants',
      nowIso: '2026-12-21T08:00:00.000Z',
      cookies,
    })

    const sentPayloads: Array<Record<string, unknown>> = []
    const fetchImpl: typeof fetch = async (_u, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      sentPayloads.push(body)
      return Response.json({ entity_type: 'cart', entity_id: body.cart_id, source_locked: false })
    }
    const gaEnv = { NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-5XQ68B4WML' }

    // 1. Sync with malformed _ga -> omitted cleanly, valid payload still syncs
    cookies.jar.set(GA_COOKIE_NAME, 'GA1.1.not_numeric.bad')
    await syncAttributionToBackend({
      cartId: 'cart_late_ga',
      pathname: '/product/pendant',
      cookies,
      env: gaEnv,
      fetchImpl,
    })
    assert.equal(sentPayloads.length, 1)
    assert.equal((sentPayloads[0].last_touch as Record<string, unknown>)?.ga_client_id, undefined)

    // 2. Real _ga arrives before /checkout -> fingerprint changes -> sends enriched same-touch update
    cookies.jar.set(GA_COOKIE_NAME, 'GA1.1.987654321.1767229999')
    await syncAttributionToBackend({
      cartId: 'cart_late_ga',
      pathname: '/checkout',
      cookies,
      env: gaEnv,
      fetchImpl,
    })
    assert.equal(sentPayloads.length, 2)
    assert.equal(
      (sentPayloads[1].last_touch as Record<string, unknown>)?.ga_client_id,
      '987654321.1767229999'
    )
    assert.equal((sentPayloads[1].last_touch as Record<string, unknown>)?.utm_campaign, 'pendants')
    assert.equal((sentPayloads[1].first_touch as Record<string, unknown>)?.ga_client_id, undefined)
  })

  it('never joins _ga to a revoked anonymous ID after logout, marker expiry or cross-tab rotation', async () => {
    const cookies = createMemoryCookieStore({ initial: { [GA_COOKIE_NAME]: 'GA1.1.1234.5678' } })
    const { snapshot } = captureAttribution({ pathname: '/shop', search: '?utm_source=first', cookies })
    const sent: Array<ReturnType<typeof parseStoreTrackingAttribution>> = []
    const sync = {
      cookies, cartId: 'cart_next', pathname: '/checkout', gaEnabled: true,
      fetchImpl: (async (_url, init) => {
        const body = parseStoreTrackingAttribution(JSON.parse(String(init?.body)))
        sent.push(body)
        return Response.json({ entity_type: 'cart', entity_id: body.cart_id, source_locked: false })
      }) satisfies typeof fetch,
    }
    markCustomerAttributionLoggedOut(cookies)
    await syncAttributionToBackend({ ...sync, snapshot })
    assert.equal(sent.length, 0)

    // A later tab has neither the 90-day isolation marker nor a live bind.
    // The 400-day device ID and the Google cookie can both still exist.
    resetAttributionSyncCacheForTests()
    cookies.jar.delete(ATTR_ISO_COOKIE_NAME)
    cookies.jar.delete(ATTR_COOKIE_NAME)
    assert.equal(cookies.jar.get(AID_COOKIE_NAME), snapshot.anonymous_id)
    assert.equal(cookies.jar.has(BIND_COOKIE_NAME), false)
    assert.deepEqual(captureAttribution({ pathname: '/shop', search: '', cookies }).snapshot, {})
    await syncAttributionToBackend(sync)
    await syncAttributionToBackend({ ...sync, snapshot })
    assert.equal(sent.length, 0)
    assert.equal(buildSyncRequestPayload(snapshot, sync.cartId, null, sync)?.payload.last_touch?.ga_client_id, undefined)

    const fresh = captureAttribution({ pathname: '/shop', search: '?utm_source=second', cookies })
    assert.notEqual(fresh.snapshot.anonymous_id, snapshot.anonymous_id)
    await syncAttributionToBackend({ ...sync, snapshot })
    assert.equal(sent.length, 0)
    await syncAttributionToBackend(sync)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].anonymous_id, fresh.snapshot.anonymous_id)
    assert.equal(sent[0].first_touch?.utm_source, 'second')
    assert.equal(sent[0].last_touch?.ga_client_id, '1234.5678')
  })

  it('enforces zero ga_client_id leakage when GA is disabled, opt-out/consent revoked, on /pay* or /payit* routes, during logout isolation, or in vendor events', () => {
    const cookies = createMemoryCookieStore({
      secure: true,
      initial: { [GA_COOKIE_NAME]: 'GA1.1.123456789.1767225600' },
    })
    const { snapshot } = captureAttribution({
      pathname: '/shop',
      search: '?utm_source=google&utm_campaign=rings',
      cookies,
    })
    const gaEnv = { NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-5XQ68B4WML' }

    // 1. GA disabled (unset env, invalid measurement ID, gaEnabled: false, or consent denied)
    for (const opts of [
      { env: {}, pathname: '/shop' },
      { env: { NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'bad-id' }, pathname: '/shop' },
      { env: gaEnv, gaEnabled: false, pathname: '/shop' },
      { env: gaEnv, analyticsConsent: false, pathname: '/shop' },
    ]) {
      const built = buildSyncRequestPayload(snapshot, 'cart_off', null, { cookies, ...opts })
      assert.equal(built?.payload.last_touch?.ga_client_id, undefined)
      assert.equal(built?.payload.first_touch?.ga_client_id, undefined)
    }

    // 1b. Standard Google ga-disable-<ID> opt-out blocks _ga enrichment
    const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { pathname: '/shop' },
        'ga-disable-G-5XQ68B4WML': true,
      },
    })
    try {
      const optOutBuilt = buildSyncRequestPayload(snapshot, 'cart_opt_out', null, {
        cookies,
        env: gaEnv,
      })
      assert.equal(optOutBuilt?.payload.last_touch?.ga_client_id, undefined)
    } finally {
      if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
      else delete (globalThis as Record<string, unknown>).window
    }

    // 2. Payment-link & private routes (/pay*, /payit*, /checkout/order-pay*, /invoices*, /payment-cards*, /account*)
    for (const blockedPath of [
      '/pay',
      '/pay/tok_secret_123',
      '/payit',
      '/payit/tok_secret_456',
      '/checkout/order-pay/ord_1',
      '/invoices/inv_1',
      '/payment-cards/pc_1',
      '/account/custom-orders/co_1',
      '/share-collection/sc_1',
    ]) {
      const built = buildSyncRequestPayload(snapshot, 'cart_priv', null, {
        cookies,
        env: gaEnv,
        pathname: blockedPath,
      })
      assert.equal(
        built?.payload.last_touch?.ga_client_id,
        undefined,
        `ga_client_id must never leak on ${blockedPath}`
      )
      assert.equal(built?.payload.first_touch?.ga_client_id, undefined)
    }

    // 3. Customer bind with live authority receives the current browser ID
    const custBuilt = buildSyncRequestPayload(snapshot, null, 'cus_123', {
      cookies,
      env: gaEnv,
      pathname: '/shop',
    })
    assert.equal(custBuilt?.payload.last_touch?.ga_client_id, '123456789.1767225600')

    // 4. Logout isolation (_d4u_attr_iso=1 or markCustomerAttributionLoggedOut) blocks _ga enrichment
    markCustomerAttributionLoggedOut(cookies)
    const isoBuilt = buildSyncRequestPayload(snapshot, 'cart_iso', null, {
      cookies,
      env: gaEnv,
      pathname: '/shop',
    })
    assert.equal(isoBuilt?.payload.last_touch?.ga_client_id, undefined)

    // 5. Unrelated vendor events carry zero ga_client_id, and browser GA4 never emits purchase
    resetAttributionSyncCacheForTests()
    const freshCookies = createMemoryCookieStore({
      secure: true,
      initial: { [GA_COOKIE_NAME]: 'GA1.1.123456789.1767225600' },
    })
    const freshSnap = captureAttribution({
      pathname: '/shop',
      search: '?utm_source=google',
      cookies: freshCookies,
    }).snapshot
    const addEv = trackAddToCart(
      { cartId: 'cart_ev_1', productId: 'prod_1', variantId: 'var_1', quantity: 1, unitPriceCents: 12000 },
      { attributionSnapshot: freshSnap }
    )
    assert.ok(addEv)
    assert.equal(addEv.attribution.last_touch?.ga_client_id, undefined)
    const storeWire = buildStoreTrackingEventPayload(addEv)
    assert.equal(storeWire?.attribution?.last_touch?.ga_client_id, undefined)
    assert.equal(JSON.stringify(storeWire).includes('123456789.1767225600'), false)
    assert.equal(track({ event_name: 'purchase' as never }), null)
  })
})

it('Store sync and dispatch reject stale, malformed and repeated clicks atomically without losing other keys',()=>{
  resetAttributionSyncCacheForTests()
  const now = Date.now()
  const original = now-META_FBC_MAX_AGE_MS
  const captured_at = new Date(now).toISOString()
  const id = 'Repeated_1234'
  const old = {fbclid:id,fbc:'fb.1.'+original+'.'+id}
  const recent = {fbclid:'Other_123',fbc:'fb.1.'+(now-1000)+'.Other_123'}
  for (const [first_touch,candidate] of [[old,{fbclid:id,captured_at}],[old,{fbclid:id,fbc:'fb.1.'+now+'.'+id}],
    [recent,old],[recent,{fbclid:id,fbc:'fb.1.1700000000.'+id,captured_at}],
    [recent,{fbclid:'undefined',fbc:recent.fbc,captured_at}],[recent,{...old,fbc:'fb.1.'+(now+600000)+'.'+id}]] as const) {
    const snapshot = {anonymous_id:'anonymous_415',first_touch,last_touch:{...candidate,fbp:'browser',utm_source:'sale'}}
    const event = trackAddToCart({variantId:'v_415',quantity:1,unitPriceCents:100},{attributionSnapshot:snapshot})!
    for (const wire of [buildSyncRequestPayload(snapshot,null,null,{nowMs:now})?.payload,buildStoreTrackingEventPayload(event)?.attribution]) {
      assert.equal(wire?.last_touch?.fbp,'browser')
      assert.equal(wire?.last_touch?.utm_source,'sale')
      assert.equal(wire?.last_touch?.fbclid,undefined)
      assert.equal(wire?.last_touch?.fbc,undefined)
      assert.equal(wire?.first_touch?.fbc,undefined)
      assert.equal(wire?.first_touch?.fbclid,undefined)
    }
  }
  for (const withCookie of [true,false]) {
    const cookies = createMemoryCookieStore()
    captureAttribution({pathname:'/shop',search:'?fbclid='+id,nowIso:new Date(original).toISOString(),cookies})
    if (withCookie) cookies.jar.set('_fbc',old.fbc)
    const replay = captureAttribution({pathname:'/shop',search:'?utm_source=new&fbclid='+id,nowIso:captured_at,cookies})
    assert.equal(replay.snapshot.last_touch?.fbc,undefined)
    assert.equal(replay.snapshot.last_touch?.fbclid,undefined)
  }
})

it('rejects ambiguous and sensitive ad parameters at capture and does not rebind a mismatched device',()=>{
  resetAttributionSyncCacheForTests()
  for (const search of ['?fbclid=Valid_123&fbclid=evil','?fbclid=13105550192','?gclid=202-555-0142','?utm_source='+'x'.repeat(43)]) {
    const {snapshot} = captureAttribution({pathname:'/shop',search,cookies:createMemoryCookieStore()})
    assert.equal(snapshot.last_touch?.fbclid,undefined)
    assert.equal(snapshot.last_touch?.gclid,undefined)
    assert.equal(snapshot.last_touch?.utm_source,undefined)
  }
  const cookies = createMemoryCookieStore({initial:{[AID_COOKIE_NAME]:'old_device',[BIND_COOKIE_NAME]:'other_device'}})
  assert.deepEqual(captureAttribution({pathname:'/shop',search:'',cookies}).snapshot,{})
  assert.equal(cookies.jar.get(BIND_COOKIE_NAME),'other_device')
})
