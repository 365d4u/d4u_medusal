import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import { after, before, describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import {
  buildFallbackContactChannelsResponse,
  filterSurfacesByAvailability,
  type ContactChannelsPublicSettings,
} from '../src/lib/contact-channels.ts'
import { handleHomepageBannersGet } from '../src/lib/homepage-banners-route.ts'
import {
  HERO_REFRESH_THROTTLE_MS,
  MAX_HERO_TIMER_CHUNK_MS,
  composeHomepageHeroSlides,
  computeMonotonicTargetMs,
  computeNextTimerChunkMs,
  estimateServerNowMs,
  filterUnexpiredHeroSlides,
  shouldThrottleHeroCalibrationRefresh,
} from '../src/lib/hero-slides.ts'
import {
  fetchHomepageBanners,
  fetchHomepageData,
  projectHeroSlides,
  projectHomepageBanners,
  type HeroSlide,
} from '../src/lib/storefront-api.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_SRC = path.resolve(__dirname, '../src')

describe('Item 1095 Web: Remove hardcoded Christmas injection & support pure-image / none / contact_menu slides', () => {
  it('composeHomepageHeroSlides returns active CMS slides verbatim with zero Christmas injection', () => {
    // Empty stays empty (supports 0 -> 1 scheduled activation)
    assert.deepEqual(composeHomepageHeroSlides([]), [])

    const slideA: HeroSlide = {
      id: 'new-year-2027',
      desktopImage: 'https://img.3654u.top/c365/ny-pc.webp',
      mobileImage: 'https://img.3654u.top/c365/ny-mb.webp',
      desktopVideo: null,
      mobileVideo: null,
      clickAction: 'contact_menu',
      href: '/contact#open-contact',
      eyebrow: '',
      title: '',
      subtitle: '',
      ctaLabel: '',
    }
    const slideLive: HeroSlide = {
      ...slideA,
      id: 'live-only-banner',
      showDuringLiveSale: true,
    }

    const normal = composeHomepageHeroSlides([slideA, slideLive])
    assert.deepEqual(
      normal.map((s) => s.id),
      ['new-year-2027', 'live-only-banner']
    )

    const duringLive = composeHomepageHeroSlides([slideA, slideLive], {
      hasLiveSaleProducts: true,
    })
    assert.deepEqual(
      duringLive.map((s) => s.id),
      ['live-only-banner']
    )

    const heroSlidesSrc = readFileSync(path.join(WEB_SRC, 'lib/hero-slides.ts'), 'utf8')
    assert.equal(heroSlidesSrc.includes('CHRISTMAS_GIVEAWAY'), false)
    assert.equal(heroSlidesSrc.includes('hero-christmas-giveaway'), false)
  })

  it('projectHeroSlides preserves backend IDs and never injects default copy or /shop onto pure-image or none slides', () => {
    const slides = projectHeroSlides([
      {
        id: 'pure-image-slide',
        pc_image_url: 'https://img.3654u.top/c365/pure-pc.webp',
        mobile_image_url: 'https://img.3654u.top/c365/pure-mb.webp',
        click_action: 'none',
        starts_at: '2026-12-31T00:00:00.000Z',
        ends_at: '2027-01-03T15:59:00.000Z',
      },
      {
        id: 'contact-menu-slide',
        pc_image_url: 'https://img.3654u.top/c365/contact-pc.webp',
        click_action: 'contact_menu',
        link_url: null,
      },
      {
        id: 'link-slide',
        pc_image_url: '/images/hero-christmas-giveaway-desktop.webp',
        mobile_image_url: '/images/hero-christmas-giveaway-mobile.webp',
        click_action: 'link',
        link_url: '/product-category/high-custom',
        alt: 'New Year Custom Showcase',
      },
      {
        id: 'unsafe-host-dropped',
        pc_image_url: 'https://evil.example/banner.webp',
        click_action: 'link',
        link_url: '/shop',
      },
    ])

    assert.equal(slides.length, 3)

    // Slide 0: pure-image + click_action none -> empty copy, empty href (NO /shop!)
    assert.equal(slides[0]?.id, 'pure-image-slide')
    assert.equal(slides[0]?.clickAction, 'none')
    assert.equal(slides[0]?.href, '')
    assert.equal(slides[0]?.eyebrow, '')
    assert.equal(slides[0]?.title, '')
    assert.equal(slides[0]?.subtitle, '')
    assert.equal(slides[0]?.ctaLabel, '')
    assert.equal(slides[0]?.startsAt, '2026-12-31T00:00:00.000Z')
    assert.equal(slides[0]?.endsAt, '2027-01-03T15:59:00.000Z')

    // Slide 1: explicit click_action contact_menu with null link_url -> contact_menu + /contact#open-contact fallback
    assert.equal(slides[1]?.id, 'contact-menu-slide')
    assert.equal(slides[1]?.clickAction, 'contact_menu')
    assert.equal(slides[1]?.href, '/contact#open-contact')
    assert.equal(slides[1]?.mobileImage, 'https://img.3654u.top/c365/contact-pc.webp')

    // Slide 2: bundled local /images/... path + link
    assert.equal(slides[2]?.id, 'link-slide')
    assert.equal(slides[2]?.clickAction, 'link')
    assert.equal(slides[2]?.href, '/product-category/high-custom')
    assert.equal(slides[2]?.desktopImage, '/images/hero-christmas-giveaway-desktop.webp')
    assert.equal(slides[2]?.mobileImage, '/images/hero-christmas-giveaway-mobile.webp')
    assert.equal(slides[2]?.alt, 'New Year Custom Showcase')
  })
})

describe('Item 1095 Web: Dedicated GET /store/homepage-banners (noStore) & /api/homepage-banners route', () => {
  const testEnv = {
    MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
    MEDUSA_PUBLISHABLE_KEY: 'pk_item1095_test',
  }

  it('fetchHomepageData fetches /store/homepage-banners with cache: no-store and ignores stale homepage_settings slides', async () => {
    const seenCalls: Array<{
      url: string
      cache?: RequestCache
      revalidate?: number
      publishableKey?: string
    }> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const nextInit = init as RequestInit & { next?: { revalidate?: number } }
      const headers = (init?.headers ?? {}) as Record<string, string>
      seenCalls.push({
        url,
        cache: init?.cache,
        revalidate: nextInit?.next?.revalidate,
        publishableKey: headers['x-publishable-api-key'],
      })

      if (url.endsWith('/store/homepage-banners')) {
        return new Response(
          JSON.stringify({
            slides: [
              {
                id: 'scheduled-live-ny',
                pc_image_url: 'https://img.3654u.top/c365/ny-2027.webp',
                click_action: 'contact_menu',
                ends_at: '2027-01-04T00:00:00.000Z',
              },
            ],
            server_now: '2027-01-01T01:30:00.000Z',
            next_change_at: '2027-01-04T00:00:00.000Z',
            is_live_sale: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }

      if (url.includes('/store/legacy?action=homepage_settings')) {
        return new Response(
          JSON.stringify({
            data: {
              slides: [
                {
                  id: 'stale-legacy-slide',
                  pc_image_url: 'https://img.3654u.top/c365/stale.webp',
                  link_url: '/shop',
                },
              ],
              top_ads: [{ text: 'Fresh announcement', link_url: '/shop' }],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }

      return new Response(JSON.stringify({ products: [], count: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const data = await fetchHomepageData({ env: testEnv, fetchImpl: mockFetch })
    const bannerCall = seenCalls.find((c) => c.url.endsWith('/store/homepage-banners'))
    assert.ok(bannerCall, 'Must request dedicated /store/homepage-banners')
    assert.equal(bannerCall.cache, 'no-store')
    assert.equal(bannerCall.revalidate, undefined)
    assert.equal(bannerCall.publishableKey, 'pk_item1095_test')

    assert.equal(data.slides.length, 1)
    assert.equal(data.slides[0]?.id, 'scheduled-live-ny')
    assert.equal(data.bannerServerNow, '2027-01-01T01:30:00.000Z')
    assert.equal(data.bannerNextChangeAt, '2027-01-04T00:00:00.000Z')
    assert.equal(data.bannerIsLiveSale, false)
    // Sibling homepage_settings fields stay intact
    assert.equal(data.announcement.text, 'Fresh announcement')
  })

  it('GET /api/homepage-banners returns no-store JSON contract and degrades cleanly on upstream failure', async () => {
    const upstreamPayload = {
      slides: [
        {
          id: 'ny-banner',
          pc_image_url: 'https://img.3654u.top/c365/ny.webp',
          click_action: 'none',
        },
      ],
      server_now: '2026-12-31T16:00:00.000Z',
      next_change_at: '2027-01-01T01:30:00.000Z',
      is_live_sale: false,
    }

    const okRes = await handleHomepageBannersGet({
      env: testEnv,
      fetchImpl: async () =>
        new Response(JSON.stringify(upstreamPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    })
    assert.equal(okRes.status, 200)
    assert.match(okRes.headers.get('cache-control') ?? '', /no-store/)
    const okBody = (await okRes.json()) as Record<string, unknown>
    assert.deepEqual(okBody, upstreamPayload)

    // Projected client payload matches
    const projected = projectHomepageBanners(okBody)
    assert.equal(projected.slides[0]?.id, 'ny-banner')
    assert.equal(projected.serverNow, '2026-12-31T16:00:00.000Z')
    assert.equal(projected.nextChangeAt, '2027-01-01T01:30:00.000Z')

    // Upstream failure -> 503 with Cache-Control: no-store
    const failRes = await handleHomepageBannersGet({
      env: testEnv,
      fetchImpl: async () => new Response('down', { status: 503 }),
    })
    assert.equal(failRes.status, 503)
    assert.match(failRes.headers.get('cache-control') ?? '', /no-store/)

    // Empty slides (0 -> 1 waiting state) is preserved verbatim
    const emptyBanners = await fetchHomepageBanners({
      env: testEnv,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            slides: [],
            server_now: '2026-12-31T23:59:50.000Z',
            next_change_at: '2027-01-01T00:00:00.000Z',
            is_live_sale: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    })
    assert.ok(emptyBanners)
    assert.deepEqual(emptyBanners.slides, [])
    assert.equal(emptyBanners.nextChangeAt, '2027-01-01T00:00:00.000Z')
  })
})

describe('Item 1095 Web: Monotonic timer chunking, 0->1 mount, immediate local expiry & HeroBanner source guards', () => {
  it('computes monotonic target from server_now/next_change_at and splits >25-day waits to prevent 32-bit overflow', () => {
    const target = computeMonotonicTargetMs(
      '2026-12-31T00:00:00.000Z',
      '2027-02-15T00:00:00.000Z', // 46 days (> 24.85d 32-bit setTimeout cap)
      1000
    )
    assert.ok(target !== null)
    const firstChunk = computeNextTimerChunkMs(target!, 1000)
    assert.equal(firstChunk.delayMs, MAX_HERO_TIMER_CHUNK_MS)
    assert.equal(firstChunk.isFinal, false)

    const finalChunk = computeNextTimerChunkMs(target!, target! - 2500)
    assert.equal(finalChunk.delayMs, 2500)
    assert.equal(finalChunk.isFinal, true)

    assert.equal(computeMonotonicTargetMs('2026-12-31T00:00:00.000Z', null, 1000), null)
  })

  it('immediately hides expired slides locally on boundary and throttles non-boundary calibration refreshes', () => {
    const serverNowIso = '2026-12-31T23:59:50.000Z'
    const estimatedAtBoundary = estimateServerNowMs(serverNowIso, 500, 10_500)
    assert.equal(estimatedAtBoundary, Date.parse('2027-01-01T00:00:00.000Z'))

    const slides: HeroSlide[] = [
      {
        id: 'expiring-now',
        desktopImage: 'https://img.3654u.top/c365/a.webp',
        mobileImage: 'https://img.3654u.top/c365/a.webp',
        desktopVideo: null,
        mobileVideo: null,
        clickAction: 'none',
        href: '',
        endsAt: '2027-01-01T00:00:00.000Z',
        eyebrow: '',
        title: '',
        subtitle: '',
        ctaLabel: '',
      },
      {
        id: 'still-active',
        desktopImage: 'https://img.3654u.top/c365/b.webp',
        mobileImage: 'https://img.3654u.top/c365/b.webp',
        desktopVideo: null,
        mobileVideo: null,
        clickAction: 'link',
        href: '/shop',
        endsAt: '2027-01-05T00:00:00.000Z',
        eyebrow: '',
        title: '',
        subtitle: '',
        ctaLabel: '',
      },
      {
        id: 'indefinite',
        desktopImage: 'https://img.3654u.top/c365/c.webp',
        mobileImage: 'https://img.3654u.top/c365/c.webp',
        desktopVideo: null,
        mobileVideo: null,
        clickAction: 'contact_menu',
        href: '/contact#open-contact',
        endsAt: null,
        eyebrow: '',
        title: '',
        subtitle: '',
        ctaLabel: '',
      },
    ]

    const remaining = filterUnexpiredHeroSlides(slides, estimatedAtBoundary)
    assert.deepEqual(
      remaining.map((s) => s.id),
      ['still-active', 'indefinite']
    )

    assert.equal(shouldThrottleHeroCalibrationRefresh(null, 1000), false)
    assert.equal(
      shouldThrottleHeroCalibrationRefresh(1000, 1000 + HERO_REFRESH_THROTTLE_MS - 1),
      true
    )
    assert.equal(
      shouldThrottleHeroCalibrationRefresh(1000, 1000 + HERO_REFRESH_THROTTLE_MS),
      false
    )
  })

  it('HeroBanner mounts scheduling hooks before empty return (0->1), listens to visibilitychange/online, and keeps 0 backdrop-blur', () => {
    const heroSrc = readFileSync(
      path.join(WEB_SRC, 'components/storefront/HeroBanner.tsx'),
      'utf8'
    )
    const pageSrc = readFileSync(path.join(WEB_SRC, 'app/page.tsx'), 'utf8')

    // Timer effect MUST appear before `if (slideCount === 0) return null` so 0 -> 1 transitions work
    const timerIdx = heroSrc.indexOf('computeMonotonicTargetMs(')
    const emptyReturnIdx = heroSrc.indexOf('if (slideCount === 0) return null')
    assert.ok(timerIdx > 0 && emptyReturnIdx > timerIdx)

    assert.ok(heroSrc.includes("fetch('/api/homepage-banners'"))
    assert.ok(heroSrc.includes("cache: 'no-store'"))
    assert.ok(heroSrc.includes('filterUnexpiredHeroSlides'))
    assert.ok(heroSrc.includes('visibilitychange'))
    assert.ok(heroSrc.includes("'online'"))
    assert.ok(heroSrc.includes('openFloatingContactWidget'))
    assert.equal(/backdrop-blur|backdrop-filter/i.test(heroSrc), false)
    assert.equal(heroSrc.includes('trackContact'), false)
    assert.equal(heroSrc.includes('trackLead'), false)

    assert.ok(pageSrc.includes('initialServerNow'))
    assert.ok(pageSrc.includes('initialNextChangeAt'))
  })
})

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

function makePublicContactSettings(): ContactChannelsPublicSettings {
  const base = buildFallbackContactChannelsResponse()
  return {
    schema_version: 1,
    crisp_enabled: false,
    channels: base.channels,
    surfaces: filterSurfacesByAvailability(
      {
        floating_enabled: true,
        quick: ['sms', 'whatsapp', 'phone'],
        header: ['email', 'sms', 'phone'],
        footer_social: ['instagram', 'tiktok', 'facebook', 'youtube'],
        contact: ['sms', 'whatsapp', 'phone', 'email', 'instagram'],
        custom365d: ['email', 'sms', 'whatsapp', 'phone'],
      },
      base.channels,
      false
    ),
    support: base.support,
  }
}

describe('Item 1095 Web E2E: 0->1 scheduled arrival, immediate expiry, pure-image none & contact_menu trigger', () => {
  const WEB_ROOT = path.resolve(__dirname, '..')
  const host = '127.0.0.1'
  let medusa: Server
  let nextProc: ChildProcess | null = null
  let browser: Browser
  let origin = ''
  let bannerScenario: () => {
    slides: Record<string, unknown>[]
    server_now: string
    next_change_at: string | null
    is_live_sale: boolean
  } = () => ({
    slides: [],
    server_now: new Date().toISOString(),
    next_change_at: null,
    is_live_sale: false,
  })

  before(async () => {
    assert.ok(
      existsSync(path.join(WEB_ROOT, '.next/BUILD_ID')),
      'Run `npm run build` in apps/web before running Item 1095 E2E tests'
    )

    medusa = createServer((req, res) => {
      const url = new URL(req.url || '/', `http://${host}`)

      if (url.pathname === '/store/homepage-banners') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(bannerScenario()))
        return
      }

      if (url.pathname === '/store/contact-channels') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(makePublicContactSettings()))
        return
      }

      if (url.pathname === '/store/legacy') {
        const action = url.searchParams.get('action')
        if (action === 'homepage_settings') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              status: 200,
              data: {
                slides: [
                  {
                    id: 'stale-legacy-must-never-show',
                    pc_image_url: 'https://img.3654u.top/c365/stale.webp',
                    link_url: '/shop',
                  },
                ],
                top_ads: [],
                categories: [],
                videos: [],
                collections: [],
                hot_tags: [],
              },
            })
          )
          return
        }
        if (action === 'top_ads') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ status: 200, data: { top_ads: [] } }))
          return
        }
        if (action === 'category_tree_all') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify([]))
          return
        }
        if (action === 'feishu_daily_shipments') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ data: { data: { items: [] } } }))
          return
        }
        if (action === 'reviews') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ data: { reviews: [] } }))
          return
        }
      }

      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ products: [], count: 0, items: [], reviews: [] }))
    })

    medusa.listen(0, host)
    await once(medusa, 'listening')
    const addr = medusa.address()
    assert.ok(addr && typeof addr !== 'string')
    const medusaUrl = `http://${host}:${addr.port}`

    const nextBin = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    nextProc = spawn(process.execPath, [nextBin, 'start', '-H', host, '-p', '0'], {
      cwd: WEB_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        MEDUSA_BACKEND_URL: medusaUrl,
        MEDUSA_PUBLISHABLE_KEY: 'pk_item1095_e2e',
      },
    })

    origin = await new Promise<string>((resolve, reject) => {
      let log = ''
      const fail = () => {
        clearTimeout(timeout)
        reject(new Error(`next start failed:\n${log}`))
      }
      const timeout = setTimeout(fail, 25_000)
      nextProc!.once('error', fail)
      nextProc!.once('exit', fail)
      nextProc!.stderr?.on('data', (chunk) => {
        log += chunk
      })
      nextProc!.stdout?.on('data', (chunk) => {
        log += chunk
        const match = log.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (match && log.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(match[0])
        }
      })
    })

    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    if (nextProc?.pid && nextProc.exitCode === null && nextProc.signalCode === null) {
      const stopped = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      const force = setTimeout(() => nextProc?.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(force)
    }
    medusa.closeAllConnections()
    medusa.close()
  })

  it('transitions 0 -> 1 automatically on next_change_at, renders pure-image none & contact_menu without Christmas injection, and hides expired slides on time', async (t: TestContext) => {
    let callCount = 0
    bannerScenario = () => {
      callCount += 1
      const now = Date.now()
      if (callCount === 1) {
        // Initial SSR: 0 active banners, scheduled to appear in 650ms
        return {
          slides: [],
          server_now: new Date(now).toISOString(),
          next_change_at: new Date(now + 650).toISOString(),
          is_live_sale: false,
        }
      }
      if (callCount === 2) {
        // First scheduled refresh (0 -> 2): contact_menu slide + pure-image none slide, expiring in 1800ms
        return {
          slides: [
            {
              id: 'ny-contact-slide',
              pc_image_url: 'https://img.3654u.top/c365/ny-contact-pc.webp',
              mobile_image_url: 'https://img.3654u.top/c365/ny-contact-mb.webp',
              click_action: 'contact_menu',
              link_url: null,
              alt: 'New Year Custom Concierge',
              ends_at: new Date(now + 2400).toISOString(),
            },
            {
              id: 'ny-pure-display',
              pc_image_url: 'https://img.3654u.top/c365/ny-pure-pc.webp',
              click_action: 'none',
              link_url: null,
              ends_at: new Date(now + 2400).toISOString(),
            },
          ],
          server_now: new Date(now).toISOString(),
          next_change_at: new Date(now + 2400).toISOString(),
          is_live_sale: false,
        }
      }
      // After expiry: 0 active slides
      return {
        slides: [],
        server_now: new Date(now).toISOString(),
        next_change_at: null,
        is_live_sale: false,
      }
    }

    const context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    t.after(() => context.close())
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)

    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (u.origin === origin) {
        if (u.pathname.startsWith('/account/api/')) {
          return route.fulfill({ json: { authenticated: false, cart: null, items: [] } })
        }
        if (u.pathname.startsWith('/api/tracking/')) {
          return route.fulfill({ status: 202, json: { ok: true } })
        }
        return route.continue()
      }
      if (/\.(webp|png|jpe?g|gif|svg)$/i.test(u.pathname)) {
        return route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
      }
      return route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    })

    await page.goto('/', { waitUntil: 'domcontentloaded' })

    // Initially 0 banners (zero Christmas injection, zero stale legacy slides)
    assert.equal(await page.locator('section[aria-label="Featured Banner"]').count(), 0)

    // Automatically arrives (0 -> 2) via /api/homepage-banners when next_change_at fires!
    const hero = page.locator('section[aria-label="Featured Banner"]')
    await hero.waitFor({ state: 'visible', timeout: 5000 })
    assert.equal(await hero.getAttribute('data-hero-slide-count'), '2')

    // Slide 0 is contact_menu, Slide 1 is pure-image none (NO <a> link!)
    const slide0 = hero.locator('[data-hero-slide="ny-contact-slide"]')
    const slide1 = hero.locator('[data-hero-slide="ny-pure-display"]')
    assert.equal(await slide0.getAttribute('data-hero-click-action'), 'contact_menu')
    assert.equal(await slide1.getAttribute('data-hero-click-action'), 'none')
    assert.equal(await slide1.locator('a').count(), 0)

    // Clicking contact_menu slide opens Message Us floating contact panel on /
    await slide0.locator('a').click()
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    assert.equal(new URL(page.url()).pathname, '/')

    // Wait for expiry next_change_at -> hero disappears automatically
    await hero.waitFor({ state: 'detached', timeout: 5000 })
    assert.ok(callCount >= 3)
  })
})
