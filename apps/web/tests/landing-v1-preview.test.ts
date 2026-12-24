import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  LANDING_PREVIEW_HEADERS,
  type CatalogProductSummary,
  type CatalogSelectionItem,
  type LandingPreviewSnapshotResponse,
} from '../../../packages/contracts/src/landing.ts'
import nextConfig from '../next.config.ts'
import robots from '../src/app/robots.ts'
import { isCrispExcludedRoute, shouldProbeCustomerSessionForCrisp } from '../src/lib/crisp.ts'
import {
  buildAdminLandingHandoffUrl,
  buildLandingPreviewSessionCookie,
  extractLandingPreviewCookieValue,
  handleLandingPreviewExchangePost,
  handleLandingPreviewSnapshotGet,
  parseLandingWaterfallQuery,
  validateLandingExchangeOrigin,
  LANDING_PREVIEW_COOKIE_NAME,
} from '../src/lib/landing-preview-bff.ts'
import {
  buildLandingPreviewApiUrl,
  buildStoryStripEntries,
  computeNextPollBackoffMs,
  consumeLandingReturnState,
  formatUnavailableItemReason,
  getAdjacentStoryPosterUrls,
  isCatalogProductSummary,
  LANDING_PREVIEW_POLL_INTERVAL_MS,
  mapLandingSummaryToWaterfallCard,
  pollLandingPreviewOnce,
  resolveLandingProductPriceView,
  resolveStoryPlayerMedia,
  resolveStoryPosterUrl,
  resolveStoryVideoUrl,
  saveLandingReturnState,
  stepStoryPlayerIndex,
} from '../src/lib/landing-preview-client.ts'
import { shouldShowMobileBottomTabBar } from '../src/lib/mobile-tabbar.ts'
import {
  buildLandingPreviewCsp,
  isLandingPreviewApiPath,
  isLandingPreviewPath,
  isStorefrontPreviewPath,
} from '../src/lib/preview-orders-path.ts'
import { shouldSetSmsSeedForRequest } from '../src/lib/sms-rotation.ts'
import {
  handleTrackingAttributionPost,
  handleTrackingEventsPost,
} from '../src/lib/tracking/bff.ts'
import {
  resetTrackingDispatcherForTests,
  setTrackingAdaptersForTests,
  track,
} from '../src/lib/tracking/dispatcher.ts'
import {
  createDocumentNavigationState,
  processDocumentNavigation,
} from '../src/lib/tracking/navigation.ts'
import type { DispatchedWebEvent, WebTrackingAdapter } from '../src/lib/tracking/types.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(THIS_DIR, '..')
const VALID_43_CODE = 'C'.repeat(43)
const VALID_43_TOKEN = 'T'.repeat(43)

function makeSummary(overrides: Partial<CatalogProductSummary> = {}): CatalogProductSummary {
  return {
    id: 'prod_ring_1',
    handle: 'moissanite-signet-ring',
    title: 'Moissanite Signet Ring',
    subtitle: 'Hand-set VVS stones',
    href: '/product/moissanite-signet-ring',
    image: 'https://img.365d4u.com/c365/medusa/ring-1.webp',
    image_width: 800,
    image_height: 1000,
    hover_image: 'https://img.365d4u.com/c365/medusa/ring-1-hover.webp',
    cover_video_url: 'https://img.365d4u.com/c365/medusa/ring-1.mp4',
    cover_video_width: 720,
    cover_video_height: 960,
    detail_video_url: null,
    detail_video_width: null,
    detail_video_height: null,
    media: [
      {
        type: 'image',
        url: 'https://img.365d4u.com/c365/medusa/ring-1.webp',
      },
    ],
    categories: [{ id: 'cat_rings', handle: 'rings', name: 'Rings' }],
    tags: [{ id: 'tag_vvs', value: 'VVS' }],
    collections: [],
    currency_code: 'USD',
    price_cents: 29900,
    compare_at_price_cents: 35900,
    has_from_prefix: false,
    in_stock: true,
    is_ready_to_ship: true,
    requires_quote: false,
    custom_pricing: null,
    availability_status: 'available',
    unavailable_reason: null,
    ...overrides,
  }
}

function makeSnapshot(
  overrides: Partial<LandingPreviewSnapshotResponse> = {}
): LandingPreviewSnapshotResponse {
  const prod = makeSummary()
  return {
    draft: {
      draft_id: 'drf_summer_01',
      site_key: 'www',
      page_key: 'summer-rings',
      created_by: 'staff_1',
      created_by_name: 'Alice',
      updated_by: 'staff_1',
      updated_by_name: 'Alice',
      revision: 1,
      product_revision: 1,
      schema_version: 1,
      preview_url: 'https://www.365d4u.com/preview/landing/drf_summer_01',
      expires_at: new Date(Date.now() + 20 * 3600 * 1000).toISOString(),
      revoked_at: null,
      data_as_of: new Date().toISOString(),
      status: 'active',
    },
    title: 'Summer Rings Edit',
    description: 'Curated VVS rings.',
    config: {
      site_key: 'www',
      region: { id: 'reg_us', name: 'United States' },
      currency_code: 'USD',
      locale: 'en',
      storefront_url: 'https://www.365d4u.com',
      frontend_version: '1',
      navigation: { links: [], announcements: [] },
      brand: { colors: {}, fonts: {} },
      components: [] as unknown as LandingPreviewSnapshotResponse['config']['components'],
    },
    etag: '"1:1"',
    data_as_of: new Date().toISOString(),
    stale: false,
    stale_over_60s: false,
    stale_reason: null,
    blocks: [
      { type: 'stories', title: 'Featured Stories', items: [prod] },
      {
        type: 'waterfall',
        title: 'More Pieces',
        products: [makeSummary({ id: 'prod_ring_2', handle: 'iced-band' })],
        total_count: 1,
        page: 1,
        limit: 24,
        excluded_ids: ['prod_ring_1'],
        filters: {
          categories: [{ id: 'cat_rings', handle: 'rings', name: 'Rings' }],
          tags: [{ id: 'tag_vvs', value: 'VVS' }],
          sorts: ['featured', 'date', 'price_asc', 'price_desc'],
        },
        enable_filters: true,
        sort: 'featured',
      },
    ],
    ...overrides,
  }
}

describe('Landing V1 M3: Dual-layer tracking hard interception & anti-indexing/caching', () => {
  it('hard-intercepts /api/tracking/events & /api/tracking/attribution with 202 PREVIEW_IGNORED, zero forwarding, and zero cookies', async () => {
    let upstreamCalls = 0
    const mockFetch: typeof fetch = async () => {
      upstreamCalls += 1
      return new Response(JSON.stringify({ event_id: 'should_never_run', queued: true }), {
        status: 200,
      })
    }
    const env = {
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://www.365d4u.com',
      MEDUSA_BACKEND_URL: 'https://api.365d4u.com',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_123',
    }

    const baseEventBody = {
      event_id: 'web_test_preview_1',
      event_name: 'page_view',
      source: 'web',
      event_time: new Date().toISOString(),
    }

    // 1. Trigger via Referer /preview/landing/... + preview cookie
    const evByReferer = await handleTrackingEventsPost(
      new Request('https://www.365d4u.com/api/tracking/events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://www.365d4u.com',
          Referer: 'https://www.365d4u.com/preview/landing/drf_123',
          Cookie: `${LANDING_PREVIEW_COOKIE_NAME}=${VALID_43_TOKEN}`,
        },
        body: JSON.stringify(baseEventBody),
      }),
      { fetchImpl: mockFetch, env }
    )
    assert.equal(evByReferer.status, 202)
    assert.deepEqual(await evByReferer.json(), {
      ok: true,
      ignored: true,
      code: 'PREVIEW_IGNORED',
    })
    assert.equal(evByReferer.headers.get('set-cookie'), null)

    // 2. Trigger via x-d4u-preview-mode: 1 header
    const evByHeader = await handleTrackingEventsPost(
      new Request('https://www.365d4u.com/api/tracking/events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://www.365d4u.com',
          'x-d4u-preview-mode': '1',
        },
        body: JSON.stringify(baseEventBody),
      }),
      { fetchImpl: mockFetch, env }
    )
    assert.equal(evByHeader.status, 202)
    assert.equal((await evByHeader.json()).code, 'PREVIEW_IGNORED')
    assert.equal(evByHeader.headers.get('set-cookie'), null)

    // 3. Trigger via page_url in body
    const evByPageUrl = await handleTrackingEventsPost(
      new Request('https://www.365d4u.com/api/tracking/events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://www.365d4u.com',
        },
        body: JSON.stringify({
          ...baseEventBody,
          page_url: 'https://www.365d4u.com/preview/landing/drf_123',
        }),
      }),
      { fetchImpl: mockFetch, env }
    )
    assert.equal(evByPageUrl.status, 202)
    assert.equal((await evByPageUrl.json()).code, 'PREVIEW_IGNORED')

    // 4. Trigger /api/tracking/attribution via first_touch.landing_page
    const attrByFirstTouch = await handleTrackingAttributionPost(
      new Request('https://www.365d4u.com/api/tracking/attribution', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://www.365d4u.com',
        },
        body: JSON.stringify({
          anonymous_id: 'anon_test_123456',
          first_touch: { landing_page: '/preview/landing/drf_123' },
        }),
      }),
      { fetchImpl: mockFetch, env }
    )
    assert.equal(attrByFirstTouch.status, 202)
    assert.deepEqual(await attrByFirstTouch.json(), {
      ok: true,
      ignored: true,
      code: 'PREVIEW_IGNORED',
    })
    assert.equal(attrByFirstTouch.headers.get('set-cookie'), null)

    // 5. Trigger /api/tracking/attribution via last_touch.landing_page on /account/preview-orders
    const attrByLastTouch = await handleTrackingAttributionPost(
      new Request('https://www.365d4u.com/api/tracking/attribution', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://www.365d4u.com',
        },
        body: JSON.stringify({
          anonymous_id: 'anon_test_123456',
          last_touch: { landing_page: '/account/preview-orders/view123' },
        }),
      }),
      { fetchImpl: mockFetch, env }
    )
    assert.equal(attrByLastTouch.status, 202)
    assert.equal((await attrByLastTouch.json()).code, 'PREVIEW_IGNORED')

    // Zero upstream forwarding across all 5 requests
    assert.equal(upstreamCalls, 0)
  })

  it('isolates /preview/landing across path predicates, middleware, StorefrontProviders, robots.ts, next.config.ts, and client trackers', async () => {
    assert.equal(isLandingPreviewPath('/preview/landing'), true)
    assert.equal(isLandingPreviewPath('/preview/landing/drf_123'), true)
    assert.equal(isLandingPreviewPath('/preview/landing/api/exchange'), true)
    assert.equal(isLandingPreviewPath('/preview/landing-other'), false)
    assert.equal(isLandingPreviewApiPath('/preview/landing/api/drf_123'), true)
    assert.equal(isStorefrontPreviewPath('/preview/landing/drf_123'), true)

    assert.equal(isCrispExcludedRoute('/preview/landing/drf_123'), true)
    assert.equal(shouldProbeCustomerSessionForCrisp('/preview/landing/drf_123'), false)
    assert.equal(shouldSetSmsSeedForRequest('/preview/landing/drf_123', 'GET'), false)
    assert.equal(shouldShowMobileBottomTabBar('/preview/landing/drf_123'), false)

    // Client tracking navigation + dispatcher drop everything on /preview/landing/*
    const tracked: DispatchedWebEvent[] = []
    const spy: WebTrackingAdapter = {
      name: 'ga4',
      isEnabled: () => true,
      track: (ev) => {
        tracked.push(ev)
      },
    }
    setTrackingAdaptersForTests([spy])
    const writtenCookies: string[] = []
    const navState = createDocumentNavigationState()
    processDocumentNavigation(
      {
        pathname: '/preview/landing/drf_123',
        search: '?utm_source=meta&fbclid=abc123',
        referrer: 'https://madmin.365d4u.com/preview/landing/drf_123',
        origin: 'https://www.365d4u.com',
        cookies: {
          readCookieHeader: () => '',
          writeCookie: (val) => writtenCookies.push(val),
          isSecureContext: () => true,
        },
      },
      navState
    )
    const directEv = track({
      event_name: 'page_view',
      properties: { page_path: '/preview/landing/drf_123' },
    })
    assert.equal(directEv, null)
    assert.equal(tracked.length, 0)
    assert.equal(writtenCookies.length, 0)
    resetTrackingDispatcherForTests()

    // robots.ts disallows /preview/landing
    const robotsCfg = robots()
    const rules = Array.isArray(robotsCfg.rules) ? robotsCfg.rules : [robotsCfg.rules]
    const disallows = rules.flatMap((r) =>
      Array.isArray(r.disallow) ? r.disallow : r.disallow ? [r.disallow] : []
    )
    assert.ok(disallows.includes('/preview/landing'))

    // next.config.ts headers for /preview/landing/:path*
    const headersList = await nextConfig.headers!()
    const landingRule = headersList.find((r) => r.source === '/preview/landing/:path*')
    assert.ok(landingRule, 'Missing /preview/landing/:path* headers rule in next.config.ts')
    const headerMap = new Map(landingRule.headers.map((h) => [h.key, h.value]))
    assert.equal(headerMap.get('Cache-Control'), 'private, no-store')
    assert.equal(headerMap.get('Referrer-Policy'), 'no-referrer')
    assert.equal(headerMap.get('X-Robots-Tag'), 'noindex, nofollow')
    const csp = headerMap.get('Content-Security-Policy') || ''
    assert.ok(csp.includes("frame-ancestors 'none'"))
    assert.equal(csp.includes('img.365d4u.cn'), false)
    assert.equal(csp, buildLandingPreviewCsp())

    // middleware.ts returns immediately for isLandingPreviewPath before SMS/marketing cookies
    const middlewareSrc = readFileSync(path.join(WEB_ROOT, 'src/middleware.ts'), 'utf8')
    const middlewareBody = middlewareSrc.slice(
      middlewareSrc.indexOf('export async function middleware(')
    )
    const landingIdx = middlewareBody.indexOf('if (isLandingPreviewPath(pathname))')
    const smsIdx = middlewareBody.indexOf('attachSmsSeedCookieIfNeeded(')
    assert.ok(landingIdx > 0 && landingIdx < smsIdx)

    // StorefrontProviders skips TrackingProvider/Crisp/Cart for isStorefrontPreviewPath (which includes /preview/landing)
    const providersSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/layout/StorefrontProviders.tsx'),
      'utf8'
    )
    assert.ok(providersSrc.includes('if (isStorefrontPreviewPath(pathname))'))
  })
})

describe('Landing V1 M3: Protected Exchange & Snapshot BFF', () => {
  it('normalizes configured admin paths and only falls back to Referer when Origin is absent', () => {
    const env = { NODE_ENV: 'production', ADMIN_CONSOLE_URL: 'https://admin.example.com/app/' }
    assert.equal(buildAdminLandingHandoffUrl('draft', env), 'https://admin.example.com/app/preview/landing/draft')
    const request = new Request('https://www.365d4u.com/preview/landing/api/exchange', {
      method: 'POST',
      headers: { Referer: 'https://admin.example.com/app/preview/landing/draft' },
    })
    assert.deepEqual(validateLandingExchangeOrigin(request, env), { ok: true, origin: 'https://admin.example.com' })
  })

  it('rejects opaque, malformed and third-party origins despite trusted Referer or spoofed proxy headers', async () => {
    for (const origin of ['null', '', 'invalid', 'https://evil.example.com', 'https://madmin.365d4u.com.evil.example.com',
      'https://evil.example.com@madmin.365d4u.com', 'https://madmin.365d4u.com/app', 'https://madmin.365d4u.com, https://evil.example.com']) {
      const response = await handleLandingPreviewExchangePost(
        new Request('http://127.0.0.1:3001/preview/landing/api/exchange', {
          method: 'POST',
          headers: {
            Origin: origin,
            Referer: 'https://madmin.365d4u.com/',
            'X-Forwarded-Host': 'evil.example.com',
            'X-Forwarded-Proto': 'https',
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: `code=${VALID_43_CODE}`,
        }),
        { env: { NODE_ENV: 'production' } }
      )
      assert.equal(response.status, 403, origin)
      assert.equal((await response.json()).code, 'FORBIDDEN_ORIGIN')
      assert.equal(response.headers.get('set-cookie'), null)
    }
  })

  it('matches backend waterfall pagination boundaries', () => {
    const parse = (value: string) => parseLandingWaterfallQuery(new URLSearchParams(value)).ok
    assert.equal(parse('waterfall_page=100000&waterfall_limit=48'), true)
    assert.equal(parse('waterfall_page=100001'), false)
    assert.equal(parse('waterfall_page=0'), false)
    assert.equal(parse('waterfall_limit=3'), false)
    assert.equal(parse('waterfall_limit=49'), false)
  })

  it('exchanges code from trusted admin origin via form POST -> 303 redirect + HttpOnly SameSite=Strict cookie with zero URL credentials', async () => {
    const captured: { headers: Headers | null } = { headers: null }
    const mockFetch: typeof fetch = async (input, init) => {
      assert.equal(
        String(input),
        'https://api.365d4u.com/store/internal/landing-preview/exchange'
      )
      captured.headers = new Headers(init?.headers)
      return new Response(
        JSON.stringify({
          draft_id: 'drf_summer_01',
          preview_token: VALID_43_TOKEN,
          expires_at: new Date(Date.now() + 300_000).toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const env = {
      NODE_ENV: 'production',
      ADMIN_CONSOLE_URL: 'https://madmin.365d4u.com/app',
      MEDUSA_BACKEND_URL: 'https://api.365d4u.com',
      MEDUSA_PUBLISHABLE_KEY: 'pk_live_123',
      LANDING_PREVIEW_INTERNAL_SECRET: 'secret_landing_xyz',
    }

    // Untrusted origin rejected 403
    const forbidden = await handleLandingPreviewExchangePost(
      new Request('https://www.365d4u.com/preview/landing/api/exchange', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'https://evil.example.com',
        },
        body: `code=${VALID_43_CODE}`,
      }),
      { fetchImpl: mockFetch, env }
    )
    assert.equal(forbidden.status, 403)

    // Trusted form POST succeeds with 303 + clean Location + HttpOnly Secure SameSite=Strict cookie
    assert.equal(buildAdminLandingHandoffUrl('drf_summer_01', env), 'https://madmin.365d4u.com/app/preview/landing/drf_summer_01')
    const okForm = await handleLandingPreviewExchangePost(
      new Request('http://127.0.0.1:3001/preview/landing/api/exchange', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'https://madmin.365d4u.com',
          'x-forwarded-host': 'www.365d4u.com',
          'x-forwarded-proto': 'https',
        },
        body: `code=${VALID_43_CODE}`,
      }),
      { fetchImpl: mockFetch, env }
    )
    assert.equal(okForm.status, 303)
    assert.equal(okForm.headers.get('location'), '/preview/landing/drf_summer_01')
    assert.equal(okForm.headers.get('location')?.includes(VALID_43_CODE), false)
    assert.equal(okForm.headers.get('location')?.includes(VALID_43_TOKEN), false)
    const setCookie = okForm.headers.get('set-cookie') || ''
    assert.ok(setCookie.includes(`${LANDING_PREVIEW_COOKIE_NAME}=${VALID_43_TOKEN}`))
    assert.ok(setCookie.includes('HttpOnly'))
    assert.ok(setCookie.includes('SameSite=Strict'))
    assert.ok(setCookie.includes('Secure'))
    assert.ok(setCookie.includes('Path=/preview/landing'))
    assert.equal(captured.headers?.get('x-publishable-api-key'), 'pk_live_123')
    assert.equal(
      captured.headers?.get(LANDING_PREVIEW_HEADERS.internal),
      'secret_landing_xyz'
    )
  })

  it('proxies GET /preview/landing/api/[id] with If-None-Match, 304 cookie renewal, and 410 cookie clearing', async () => {
    const env = {
      NODE_ENV: 'production',
      MEDUSA_BACKEND_URL: 'https://api.365d4u.com',
      MEDUSA_PUBLISHABLE_KEY: 'pk_live_123',
      LANDING_PREVIEW_INTERNAL_SECRET: '  ',
      STOREFRONT_PREVIEW_INTERNAL_SECRET: '  fallback_secret_456  ',
    }

    let seenUrl = ''
    let seenInm = ''
    const renewedIso = new Date(Date.now() + 280_000).toISOString()

    // 304 Not Modified renews cookie & emits security headers
    const res304 = await handleLandingPreviewSnapshotGet(
      new Request(
        'https://www.365d4u.com/preview/landing/api/drf_summer_01?waterfall_page=2&waterfall_limit=24&waterfall_sort=price_asc&waterfall_category_id=cat_rings',
        {
          method: 'GET',
          headers: {
            Cookie: `${LANDING_PREVIEW_COOKIE_NAME}=${VALID_43_TOKEN}`,
            'If-None-Match': '"1:1"',
            'x-forwarded-proto': 'https',
          },
        }
      ),
      'drf_summer_01',
      {
        env,
        fetchImpl: async (input, init) => {
          seenUrl = String(input)
          const h = new Headers(init?.headers)
          seenInm = h.get('If-None-Match') || ''
          assert.equal(h.get('x-publishable-api-key'), 'pk_live_123')
          assert.equal(h.get('X-D4U-Landing-Preview-Session'), VALID_43_TOKEN)
          assert.equal(h.get('X-D4U-Landing-Preview-Internal-Secret'), 'fallback_secret_456')
          return new Response(null, {
            status: 304,
            headers: {
              ETag: '"1:1"',
              [LANDING_PREVIEW_HEADERS.expires]: renewedIso,
            },
          })
        },
      }
    )

    assert.equal(res304.status, 304)
    assert.equal(res304.headers.get('ETag'), '"1:1"')
    assert.equal(res304.headers.get('X-D4U-Landing-Session-Expires-At'), renewedIso)
    assert.ok(seenUrl.includes('waterfall_page=2'))
    assert.ok(seenUrl.includes('waterfall_sort=price_asc'))
    assert.ok(seenUrl.includes('waterfall_category_id=cat_rings'))
    assert.equal(seenInm, '"1:1"')
    assert.equal(res304.headers.get('cache-control'), 'private, no-store')
    assert.equal(res304.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(res304.headers.get('x-robots-tag'), 'noindex, nofollow')
    assert.ok(
      (res304.headers.get('set-cookie') || '').includes(
        `${LANDING_PREVIEW_COOKIE_NAME}=${VALID_43_TOKEN}`
      )
    )

    // 410 Gone clears cookie immediately
    const res410 = await handleLandingPreviewSnapshotGet(
      new Request('https://www.365d4u.com/preview/landing/api/drf_summer_01', {
        method: 'GET',
        headers: {
          Cookie: `${LANDING_PREVIEW_COOKIE_NAME}=${VALID_43_TOKEN}`,
          'x-forwarded-proto': 'https',
        },
      }),
      'drf_summer_01',
      {
        env,
        fetchImpl: async () =>
          new Response(JSON.stringify({ code: 'DRAFT_GONE' }), { status: 410 }),
      }
    )
    assert.equal(res410.status, 410)
    assert.equal((await res410.json()).code, 'DRAFT_GONE')
    assert.ok((res410.headers.get('set-cookie') || '').includes('Max-Age=0'))
    assert.equal(
      extractLandingPreviewCookieValue(`foo=1; ${LANDING_PREVIEW_COOKIE_NAME}=${VALID_43_TOKEN}`),
      VALID_43_TOKEN
    )
    assert.equal(
      buildAdminLandingHandoffUrl('drf_summer_01', {
        ADMIN_CONSOLE_URL: 'https://madmin.365d4u.com',
      }),
      'https://madmin.365d4u.com/preview/landing/drf_summer_01'
    )
    assert.ok(
      buildLandingPreviewSessionCookie(VALID_43_TOKEN, renewedIso, { secure: true }).includes(
        'SameSite=Strict'
      )
    )
  })
})

describe('Landing V1 M3: Stories Player, Price Guardrails, 2s Polling & Return State', () => {
  it('enforces honest pricing guardrails: never shows $0, never labels deposit as full price, hides price & CTA on stale_over_60s', () => {
    // 1. Standard price with compare-at & from prefix
    const std = resolveLandingProductPriceView(
      makeSummary({ price_cents: 29900, compare_at_price_cents: 39900, has_from_prefix: true })
    )
    assert.equal(std.kind, 'standard')
    assert.equal(std.primaryLabel, 'From $299.00')
    assert.equal(std.compareAtLabel, '$399.00')
    assert.equal(std.showCta, true)

    // 2. Missing / 0 price NEVER shows $0
    for (const badPrice of [null, 0, -500]) {
      const missing = resolveLandingProductPriceView(
        makeSummary({ price_cents: badPrice, compare_at_price_cents: null })
      )
      assert.equal(missing.kind, 'missing_price')
      assert.equal(missing.primaryLabel.includes('$0'), false)
      const card = mapLandingSummaryToWaterfallCard(
        makeSummary({ price_cents: badPrice })
      )
      assert.equal(card.price, null)
    }

    // 3. Custom deposit-only NEVER labels deposit as full price
    const depositOnly = resolveLandingProductPriceView(
      makeSummary({
        requires_quote: true,
        price_cents: null,
        custom_pricing: {
          pricing_mode: 'custom_quote',
          currency_code: 'USD',
          deposit_cents: 10000,
          estimated_total_min_cents: null,
          estimated_total_max_cents: null,
          estimated_price_note: null,
          self_serve_deposit_enabled: true,
        },
      })
    )
    assert.equal(depositOnly.kind, 'custom_quote')
    assert.ok(depositOnly.primaryLabel.toLowerCase().includes('deposit'))
    assert.ok(depositOnly.secondaryLabel?.includes('定金'))

    // 3b. Custom estimate range + deposit preserves estimate label & secondary deposit note
    const customRange = resolveLandingProductPriceView(
      makeSummary({
        requires_quote: true,
        price_cents: null,
        custom_pricing: {
          pricing_mode: 'custom_quote',
          currency_code: 'USD',
          deposit_cents: 10000,
          estimated_total_min_cents: 80000,
          estimated_total_max_cents: 120000,
          estimated_price_note: null,
          self_serve_deposit_enabled: true,
        },
      })
    )
    assert.equal(customRange.kind, 'custom_quote')
    assert.ok(customRange.primaryLabel.includes('800'))
    assert.ok(customRange.secondaryLabel?.toLowerCase().includes('deposit'))

    // 4. stale_over_60s hides price & CTA completely
    const staleView = resolveLandingProductPriceView(makeSummary({ price_cents: 29900 }), {
      staleOver60s: true,
    })
    assert.equal(staleView.kind, 'stale_hidden')
    assert.equal(staleView.showCta, false)
    assert.equal(staleView.primaryLabel.includes('$'), false)

    const staleCard = mapLandingSummaryToWaterfallCard(makeSummary({ price_cents: 29900 }), {
      hidePrice: true,
    })
    assert.equal(staleCard.price, null)
    assert.equal(staleCard.compareAtPrice, null)
  })

  it('preserves Stories order, flags unavailable items explicitly without fake products, and handles video->image fallback & player navigation', () => {
    const items: CatalogSelectionItem[] = [
      makeSummary({ id: 'p_1', handle: 'chain-one', title: 'Cuban Link 12mm' }),
      {
        handle: 'archived-pendant',
        availability_status: 'unpublished',
        unavailable_reason: 'Product is unpublished',
      },
      makeSummary({
        id: 'p_3',
        handle: 'custom-ring',
        title: 'Custom Crest Ring',
        image: 'https://img.365d4u.com/c365/medusa/custom-ring.webp',
        cover_video_url: null,
        detail_video_url: null,
        requires_quote: true,
        price_cents: null,
      }),
    ]

    assert.equal(isCatalogProductSummary(items[0]!), true)
    assert.equal(isCatalogProductSummary(items[1]!), false)
    assert.ok(
      formatUnavailableItemReason(
        items[1] as Exclude<CatalogSelectionItem, CatalogProductSummary>
      ).includes('下架')
    )

    // Preserves exact selection order and marks unavailable item explicitly
    const { entries, playable } = buildStoryStripEntries(items)
    assert.equal(entries.length, 3)
    assert.equal(entries[0]?.kind, 'playable')
    assert.equal(entries[0]?.order, 0)
    assert.equal(entries[1]?.kind, 'unavailable')
    assert.equal(entries[1]?.order, 1)
    if (entries[1]?.kind === 'unavailable') {
      assert.equal(entries[1].identifier, 'archived-pendant')
      assert.ok(entries[1].reason.includes('下架'))
    }
    assert.equal(entries[2]?.kind, 'playable')
    assert.equal(entries[2]?.order, 2)
    assert.equal(playable.length, 2)

    // Video story plays video initially, and falls back to high-res product image on video error
    const firstMediaOk = resolveStoryPlayerMedia(playable[0]!, {})
    assert.equal(firstMediaOk.mode, 'video')
    assert.equal(firstMediaOk.videoUrl, 'https://img.365d4u.com/c365/medusa/ring-1.mp4')
    assert.equal(firstMediaOk.posterUrl, 'https://img.365d4u.com/c365/medusa/ring-1.webp')

    const firstMediaAfterError = resolveStoryPlayerMedia(playable[0]!, {
      [firstMediaOk.videoKey!]: true,
    })
    assert.equal(firstMediaAfterError.mode, 'image')
    assert.equal(
      firstMediaAfterError.posterUrl,
      'https://img.365d4u.com/c365/medusa/ring-1.webp'
    )

    // Image-only story starts directly in image mode
    const secondMedia = resolveStoryPlayerMedia(playable[1]!, {})
    assert.equal(secondMedia.mode, 'image')
    assert.equal(
      secondMedia.posterUrl,
      'https://img.365d4u.com/c365/medusa/custom-ring.webp'
    )

    // Step navigation (prev/next/close at end) & adjacent poster preload
    assert.deepEqual(stepStoryPlayerIndex(0, 2, 'prev'), { nextIndex: 0, shouldClose: false })
    assert.deepEqual(stepStoryPlayerIndex(0, 2, 'next'), { nextIndex: 1, shouldClose: false })
    assert.deepEqual(stepStoryPlayerIndex(1, 2, 'next'), { nextIndex: 1, shouldClose: true })
    assert.deepEqual(getAdjacentStoryPosterUrls(playable, 0), [
      'https://img.365d4u.com/c365/medusa/custom-ring.webp',
    ])

    // Verify modal & stories component contracts (visibilitychange pause, onError fallback, full-page CTA)
    const modalSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/landing/LandingStoryPlayerModal.tsx'),
      'utf8'
    )
    assert.ok(modalSrc.includes('visibilitychange'))
    assert.ok(modalSrc.includes('onError'))
    assert.ok(modalSrc.includes('data-testid="story-pause-button"'))
    assert.ok(modalSrc.includes('data-testid="story-mute-button"'))
    assert.ok(modalSrc.includes('data-testid="story-close-button"'))
    assert.ok(modalSrc.includes('data-testid="story-product-cta"'))
    assert.ok(modalSrc.includes('onBeforeNavigate?.(currentStory)'))

    const stripSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/landing/LandingStoriesSection.tsx'),
      'utf8'
    )
    assert.ok(stripSrc.includes('该指定商品当前不可用'))
    assert.ok(stripSrc.includes('data-testid="landing-story-unavailable-card"'))

    assert.equal(
      resolveStoryVideoUrl(makeSummary()),
      'https://img.365d4u.com/c365/medusa/ring-1.mp4'
    )
    assert.equal(
      resolveStoryPosterUrl(makeSummary()),
      'https://img.365d4u.com/c365/medusa/ring-1.webp'
    )
  })

  it('handles 2s conditional polling (304 no-redraw, 200 revision bump, 409 retry, 410 immediate revoke) and return-state restoration', async () => {
    let lastInm: string | null = null
    let lastPreviewHeader: string | null = null

    // 304 Not Modified
    const r304 = await pollLandingPreviewOnce({
      draftId: 'drf_summer_01',
      etag: '"1:1"',
      query: { waterfall_page: 1, waterfall_sort: 'featured' },
      fetchImpl: async (_url, init) => {
        const h = new Headers(init?.headers)
        lastInm = h.get('If-None-Match')
        lastPreviewHeader = h.get('x-d4u-preview-mode')
        return new Response(null, { status: 304 })
      },
    })
    assert.deepEqual(r304, { kind: 'not_modified' })
    assert.equal(lastInm, '"1:1"')
    assert.equal(lastPreviewHeader, '1')

    // 200 Updated with revision 2
    const snapV2 = makeSnapshot({
      etag: '"2:1"',
      draft: { ...makeSnapshot().draft, revision: 2 },
    })
    const r200 = await pollLandingPreviewOnce({
      draftId: 'drf_summer_01',
      etag: '"1:1"',
      fetchImpl: async () =>
        new Response(JSON.stringify(snapV2), {
          status: 200,
          headers: { 'Content-Type': 'application/json', ETag: '"2:1"' },
        }),
    })
    assert.equal(r200.kind, 'updated')
    if (r200.kind === 'updated') {
      assert.equal(r200.snapshot.draft.revision, 2)
      assert.equal(r200.snapshot.etag, '"2:1"')
    }

    // 409 SNAPSHOT_CHANGED triggers immediate retry without If-None-Match
    let calls409 = 0
    const r409 = await pollLandingPreviewOnce({
      draftId: 'drf_summer_01',
      etag: '"1:1"',
      fetchImpl: async (_url, init) => {
        calls409 += 1
        const h = new Headers(init?.headers)
        if (calls409 === 1) {
          assert.equal(h.get('If-None-Match'), '"1:1"')
          return new Response(JSON.stringify({ code: 'SNAPSHOT_CHANGED' }), { status: 409 })
        }
        assert.equal(h.get('If-None-Match'), null)
        return new Response(JSON.stringify(snapV2), { status: 200 })
      },
    })
    assert.equal(calls409, 2)
    assert.equal(r409.kind, 'updated')

    // 410 Revoked immediately signals blocked teardown
    const r410 = await pollLandingPreviewOnce({
      draftId: 'drf_summer_01',
      etag: '"2:1"',
      fetchImpl: async () =>
        new Response(JSON.stringify({ code: 'DRAFT_GONE' }), { status: 410 }),
    })
    assert.deepEqual(r410, { kind: 'blocked', status: 410, code: 'DRAFT_GONE' })

    // Backoff schedule
    assert.equal(computeNextPollBackoffMs(0), LANDING_PREVIEW_POLL_INTERVAL_MS)
    assert.equal(computeNextPollBackoffMs(1), 4_000)
    assert.equal(computeNextPollBackoffMs(2), 8_000)
    assert.equal(computeNextPollBackoffMs(5), 15_000)

    // API URL builder
    assert.equal(
      buildLandingPreviewApiUrl('drf_summer_01', {
        waterfall_page: 2,
        waterfall_limit: 24,
        waterfall_sort: 'price_desc',
        waterfall_category_id: 'cat_rings',
        waterfall_tag_id: 'tag_vvs',
      }),
      '/preview/landing/api/drf_summer_01?waterfall_page=2&waterfall_limit=24&waterfall_sort=price_desc&waterfall_category_id=cat_rings&waterfall_tag_id=tag_vvs'
    )

    // Return-state persistence & one-shot restore
    const mem = new Map<string, string>()
    const mockStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v)
      },
      removeItem: (k: string) => {
        mem.delete(k)
      },
    }
    const savedOk = saveLandingReturnState(
      {
        draft_id: 'drf_summer_01',
        filter: { category_id: 'cat_rings', tag_id: 'tag_vvs' },
        sort: 'price_asc',
        loadedPages: 3,
        scrollY: 1420,
        anchorProductId: 'prod_ring_2',
        savedAt: 1_700_000_000_000,
      },
      mockStorage
    )
    assert.equal(savedOk, true)

    // Mismatched draft_id does not consume state
    assert.equal(
      consumeLandingReturnState('drf_other', {
        storage: mockStorage,
        nowMs: 1_700_000_005_000,
      }),
      null
    )

    // Matching draft_id consumes and returns exact restored state
    const restored = consumeLandingReturnState('drf_summer_01', {
      storage: mockStorage,
      nowMs: 1_700_000_005_000,
    })
    assert.deepEqual(restored, {
      draft_id: 'drf_summer_01',
      filter: { category_id: 'cat_rings', tag_id: 'tag_vvs' },
      sort: 'price_asc',
      loadedPages: 3,
      scrollY: 1420,
      anchorProductId: 'prod_ring_2',
      savedAt: 1_700_000_000_000,
    })
    // Second read returns null (consumed)
    assert.equal(
      consumeLandingReturnState('drf_summer_01', {
        storage: mockStorage,
        nowMs: 1_700_000_005_000,
      }),
      null
    )
  })

  it('enforces 365D4U brand redlines: zero backdrop-blur and zero technical jargon in landing UI files', () => {
    const uiFiles = [
      'src/components/landing/LandingPreviewClient.tsx',
      'src/components/landing/LandingStoriesSection.tsx',
      'src/components/landing/LandingStoryPlayerModal.tsx',
      'src/app/preview/landing/[id]/page.tsx',
    ]
    for (const rel of uiFiles) {
      const content = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(content),
        false,
        `Forbidden backdrop-blur found in ${rel}`
      )
      // Ensure visible Chinese/UI copy does not leak technical jargon
      for (const forbiddenTerm of ['BFF', 'Redis', 'Outbox']) {
        assert.equal(
          content.includes(forbiddenTerm),
          false,
          `Technical term ${forbiddenTerm} found in ${rel}`
        )
      }
    }
  })
})
