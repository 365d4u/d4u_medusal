import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import { after, before, describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import {
  buildFallbackContactChannelsResponse,
  filterSurfacesByAvailability,
  type ContactChannelsPublicSettings,
} from '../src/lib/contact-channels.ts'
import {
  HERO_AUTOPLAY_INTERVAL_MS,
  HERO_SWIPE_THRESHOLD_PX,
  composeHomepageHeroSlides,
  resolveHeroSwipeDirection,
} from '../src/lib/hero-slides.ts'
import type { HeroSlide } from '../src/lib/storefront-api.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')
const PUBLIC_ROOT = path.join(WEB_ROOT, 'public')

const CHRISTMAS_GIVEAWAY_HERO_SLIDE_ID = 'christmas-giveaway-party-2026'
const CHRISTMAS_GIVEAWAY_HERO_ASSETS = {
  desktop: '/images/hero-christmas-giveaway-desktop.webp',
  mobile: '/images/hero-christmas-giveaway-mobile.webp',
} as const

const LIVE_RECONNECT_DESKTOP_URL =
  'https://img.3654u.top/c365/r2/3e19688d-635b-4dea-bb17-ae5487b4d808/2026/12/custom365d-reconnect-banner-desktop-20261221.webp'
const LIVE_RECONNECT_MOBILE_URL =
  'https://img.3654u.top/c365/r2/3e19688d-635b-4dea-bb17-ae5487b4d808/2026/12/custom365d-reconnect-banner-mobile-20261221.webp'
const REVIEW_VIDEO = 'https://img.3654u.top/c365/item420-review.mov'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

function readWebpDimensions(filePath: string): { width: number; height: number } {
  const buf = readFileSync(filePath)
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', `${filePath} must be RIFF`)
  assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', `${filePath} must be WEBP`)
  const chunk = buf.subarray(12, 16).toString('ascii')
  if (chunk === 'VP8 ') {
    // Lossy VP8 bitstream frame header starts at offset 20 (3-byte tag, 3-byte sync 9d 01 2a, 2-byte w, 2-byte h)
    assert.equal(buf[23], 0x9d)
    assert.equal(buf[24], 0x01)
    assert.equal(buf[25], 0x2a)
    return {
      width: buf.readUInt16LE(26) & 0x3fff,
      height: buf.readUInt16LE(28) & 0x3fff,
    }
  }
  if (chunk === 'VP8X') {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
    return { width, height }
  }
  throw new Error(`Unsupported WebP chunk ${chunk} in ${filePath}`)
}

function makePublicSettings(): ContactChannelsPublicSettings {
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

describe('Item 447 Unit: Hero Christmas Giveaway WebP assets, slide composition, swipe thresholds & source guards', () => {
  it('bundles crisp lightweight 2000x888 desktop and 1200x1200 mobile WebP assets in public/images/', () => {
    const desktopPath = path.join(
      PUBLIC_ROOT,
      CHRISTMAS_GIVEAWAY_HERO_ASSETS.desktop.replace(/^\//, '')
    )
    const mobilePath = path.join(
      PUBLIC_ROOT,
      CHRISTMAS_GIVEAWAY_HERO_ASSETS.mobile.replace(/^\//, '')
    )

    assert.ok(existsSync(desktopPath), `Missing desktop WebP at ${desktopPath}`)
    assert.ok(existsSync(mobilePath), `Missing mobile WebP at ${mobilePath}`)

    const desktopDims = readWebpDimensions(desktopPath)
    const mobileDims = readWebpDimensions(mobilePath)
    assert.deepEqual(desktopDims, { width: 2000, height: 888 })
    assert.deepEqual(mobileDims, { width: 1200, height: 1200 })

    const desktopSize = statSync(desktopPath).size
    const mobileSize = statSync(mobilePath).size
    assert.ok(
      desktopSize > 20_000 && desktopSize < 240_000,
      `Desktop WebP size ${desktopSize} bytes should be crisp and lightweight`
    )
    assert.ok(
      mobileSize > 20_000 && mobileSize < 200_000,
      `Mobile WebP size ${mobileSize} bytes should be crisp and lightweight`
    )
  })

  it('preserves ordered CMS hero slides without hardcoded injection and filters live-sale slides', () => {
    const campaignSlide: HeroSlide = {
      id: CHRISTMAS_GIVEAWAY_HERO_SLIDE_ID,
      desktopImage: CHRISTMAS_GIVEAWAY_HERO_ASSETS.desktop,
      mobileImage: CHRISTMAS_GIVEAWAY_HERO_ASSETS.mobile,
      desktopVideo: null,
      mobileVideo: null,
      clickAction: 'link',
      href: '/shop',
      alt: 'Christmas Giveaway Party — 5 LIVE shows, 9 giveaways in EVERY LIVE, extra gifts and NEW ICE waiting on 365D4U',
      eyebrow: '',
      title: '',
      subtitle: '',
      ctaLabel: '',
    }
    const liveSlide: HeroSlide = {
      id: 'slide-1',
      desktopImage: LIVE_RECONNECT_DESKTOP_URL,
      mobileImage: LIVE_RECONNECT_MOBILE_URL,
      desktopVideo: null,
      mobileVideo: null,
      clickAction: 'contact_menu',
      href: '/contact#open-contact',
      alt: 'To Our Custom365D Clients — Reconnect via Chat at 365d4u.com',
      eyebrow: 'NOTICE',
      title: 'To Our Custom365D Clients',
      subtitle: 'Reconnect via chat',
      ctaLabel: 'Contact Us',
    }

    const composed = composeHomepageHeroSlides([campaignSlide, liveSlide])
    assert.equal(composed.length, 2)
    assert.equal(composed[0]?.id, CHRISTMAS_GIVEAWAY_HERO_SLIDE_ID)
    assert.equal(composed[0]?.desktopImage, '/images/hero-christmas-giveaway-desktop.webp')
    assert.equal(composed[0]?.mobileImage, '/images/hero-christmas-giveaway-mobile.webp')
    assert.equal(composed[0]?.href, '/shop')
    assert.equal(composed[1]?.id, 'slide-1')
    assert.equal(composed[1]?.href, '/contact#open-contact')
    assert.equal(composed[1]?.desktopImage, LIVE_RECONNECT_DESKTOP_URL)
    assert.equal(composed[1]?.mobileImage, LIVE_RECONNECT_MOBILE_URL)

    // Empty CMS stays empty (no hardcoded slide injection)
    assert.deepEqual(composeHomepageHeroSlides([]), [])

    // Live sale filter continues to select only showDuringLiveSale slides
    const liveSaleSlide: HeroSlide = {
      ...liveSlide,
      id: 'live-only',
      showDuringLiveSale: true,
    }
    const duringLive = composeHomepageHeroSlides([liveSlide, liveSaleSlide], {
      hasLiveSaleProducts: true,
    })
    assert.deepEqual(
      duringLive.map((s) => s.id),
      ['live-only']
    )
  })

  it('enforces 6000ms autoplay interval and >= 40px horizontal swipe threshold without hijacking vertical scroll', () => {
    assert.equal(HERO_AUTOPLAY_INTERVAL_MS, 6000)
    assert.equal(HERO_SWIPE_THRESHOLD_PX, 40)

    assert.equal(resolveHeroSwipeDirection(-40, 0), 'next')
    assert.equal(resolveHeroSwipeDirection(-120, 18), 'next')
    assert.equal(resolveHeroSwipeDirection(40, 0), 'prev')
    assert.equal(resolveHeroSwipeDirection(96, -15), 'prev')

    // Below 40px threshold -> ignore
    assert.equal(resolveHeroSwipeDirection(-39, 0), null)
    assert.equal(resolveHeroSwipeDirection(25, 4), null)

    // Vertical scroll gestures (|dy| >= |dx|) -> never switch slides
    assert.equal(resolveHeroSwipeDirection(-45, 45), null)
    assert.equal(resolveHeroSwipeDirection(-45, -90), null)
    assert.equal(resolveHeroSwipeDirection(50, 120), null)
  })

  it('enforces zero backdrop-blur, pure monochrome carousel tokens, visibilitychange pause, and safe next.config.ts imports', () => {
    const heroSrc = readFileSync(
      path.join(SRC_ROOT, 'components/storefront/HeroBanner.tsx'),
      'utf8'
    )
    const slidesSrc = readFileSync(path.join(SRC_ROOT, 'lib/hero-slides.ts'), 'utf8')
    const pageSrc = readFileSync(path.join(SRC_ROOT, 'app/page.tsx'), 'utf8')
    const nextConfigSrc = readFileSync(path.join(WEB_ROOT, 'next.config.ts'), 'utf8')

    for (const [label, src] of [
      ['HeroBanner.tsx', heroSrc],
      ['hero-slides.ts', slidesSrc],
      ['page.tsx', pageSrc],
    ] as const) {
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${label} must contain zero backdrop-blur or backdrop-filter`
      )
    }

    assert.ok(heroSrc.includes('translate3d('))
    assert.ok(heroSrc.includes('duration-500 ease-out'))
    assert.ok(heroSrc.includes('prefersReducedMotion'))
    assert.ok(heroSrc.includes('visibilitychange'))
    assert.ok(heroSrc.includes('document.hidden'))
    assert.ok(heroSrc.includes('aspect-square md:aspect-[2000/888]'))
    assert.ok(heroSrc.includes('bg-[#0B0B0B]'))
    assert.ok(heroSrc.includes('bg-[#D4D0C8]'))
    assert.ok(heroSrc.includes('w-5'))
    assert.ok(heroSrc.includes('h-1.5'))
    assert.ok(heroSrc.includes('min-h-[28px]'))
    assert.ok(heroSrc.includes('hidden md:flex'))
    assert.ok(heroSrc.includes('border-[#E5E2DC]'))
    assert.ok(heroSrc.includes("fetchPriority={idx === 0 ? 'high' : 'auto'}"))
    assert.ok(heroSrc.includes("loading={idx === 0 ? 'eager' : 'lazy'}"))

    // deploy-production.yml packages only preview-orders-path.ts & site-assets.ts & invoice-routes.mjs alongside next.config.ts
    assert.equal(nextConfigSrc.includes('hero-slides'), false)
  })
})

describe('Item 447 E2E: Production Next.js & Playwright Homepage Hero Rolling Carousel', () => {
  const host = '127.0.0.1'
  let medusa: Server
  let nextProc: ChildProcess | null = null
  let browser: Browser
  let origin = ''

  before(async () => {
    assert.ok(
      existsSync(path.join(WEB_ROOT, '.next/BUILD_ID')),
      'Run `npm run build` in apps/web before running Item 447 E2E tests'
    )

    medusa = createServer((req, res) => {
      const url = new URL(req.url || '/', `http://${host}`)

      if (url.pathname === '/store/contact-channels') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(makePublicSettings()))
        return
      }

      if (url.pathname === '/store/homepage-banners') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        res.end(
          JSON.stringify({
            slides: [
              {
                id: CHRISTMAS_GIVEAWAY_HERO_SLIDE_ID,
                pc_image_url: CHRISTMAS_GIVEAWAY_HERO_ASSETS.desktop,
                mobile_image_url: CHRISTMAS_GIVEAWAY_HERO_ASSETS.mobile,
                click_action: 'link',
                link_url: '/shop',
                alt: 'Christmas Giveaway Party — 5 LIVE shows, 9 giveaways in EVERY LIVE, extra gifts and NEW ICE waiting on 365D4U',
              },
              {
                id: 'slide-reconnect',
                pc_image_url: LIVE_RECONNECT_DESKTOP_URL,
                mobile_image_url: LIVE_RECONNECT_MOBILE_URL,
                click_action: 'contact_menu',
                link_url: '/contact#open-contact',
                alt: 'To Our Custom365D Clients — Reconnect via Chat at 365d4u.com',
              },
            ],
            server_now: new Date().toISOString(),
            next_change_at: null,
            is_live_sale: false,
          })
        )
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
                crisp_enabled: false,
                slides: [
                  {
                    pc_image_url: LIVE_RECONNECT_DESKTOP_URL,
                    mobile_image_url: LIVE_RECONNECT_MOBILE_URL,
                    link_url: '/contact#open-contact',
                    alt: 'To Our Custom365D Clients — Reconnect via Chat at 365d4u.com',
                  },
                ],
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
          res.end(JSON.stringify({ data: { reviews: [{
            id: 'review-420',
            reviewer_name: 'Test Client',
            content: 'The custom chain arrived in perfect condition and fits beautifully.',
            media: [{ type: 'video', url: REVIEW_VIDEO, preview_url: 'https://img.3654u.top/c365/review.jpg' }],
          }] } }))
          return
        }
      }

      if (url.pathname === '/store/catalog/context') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            region_id: 'reg_447',
            sales_channel_id: 'sc_447',
            currency_code: 'usd',
          })
        )
        return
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
        MEDUSA_PUBLISHABLE_KEY: 'pk_item447_e2e',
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
    if (
      nextProc?.pid &&
      nextProc.exitCode === null &&
      nextProc.signalCode === null
    ) {
      const stopped = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      const force = setTimeout(() => nextProc?.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(force)
    }
    medusa.closeAllConnections()
    medusa.close()
  })

  async function openPage(
    t: TestContext,
    viewport: { width: number; height: number },
    options: { mobile?: boolean } = {}
  ) {
    const mobile = options.mobile ?? viewport.width < 768
    const context = await browser.newContext({
      baseURL: origin,
      viewport,
      isMobile: mobile,
      hasTouch: mobile,
    })
    t.after(() => context.close())
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)

    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(`pageerror:${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console:${msg.text()}`)
    })

    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (u.origin === origin) {
        if (u.pathname === '/_next/image') {
          return route.fulfill({ contentType: 'image/png', body: TINY_PNG })
        }
        if (u.pathname.startsWith('/account/api/')) {
          return route.fulfill({
            json: { authenticated: false, cart: null, items: [] },
          })
        }
        if (u.pathname === '/api/tracking/events') {
          return route.fulfill({ status: 202, json: { ok: true } })
        }
        return route.continue()
      }
      if (/\.(webp|png|jpe?g|gif|svg)$/i.test(u.pathname)) {
        return route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
      }
      return route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    })

    return { page, errors }
  }

  for (const width of [390, 1440]) {
    it(`Item 420: ${width}px preloads only the matching Hero and defers review footage until visible`, async t => {
      const { page } = await openPage(t, { width, height: 600 })
      const requests: string[] = []
      page.on('request', request => requests.push(request.url()))
      const response = await page.goto('/', { waitUntil: 'networkidle' })
      assert.ok(response && response.ok())
      const html = await response.text()
      const head = html.split('</head>')[0]
      const hints = (head.match(/<link\b[^>]*>/g) ?? []).filter(tag =>
        tag.includes('rel="preload"') && tag.includes('as="image"'))
      assert.equal(hints.length, 2)
      assert.ok(hints.every(tag => tag.includes('hero-christmas-giveaway-') && /fetchpriority="high"/i.test(tag)))
      assert.doesNotMatch(response.headers().link ?? '', /payment-badges|setting-\d+|reconnect-banner/)
      const expected = width < 768 ? CHRISTMAS_GIVEAWAY_HERO_ASSETS.mobile : CHRISTMAS_GIVEAWAY_HERO_ASSETS.desktop
      const active = await page.locator('head link[rel="preload"][as="image"]').evaluateAll(links =>
        (links as HTMLLinkElement[]).filter(link => matchMedia(link.media).matches).map(link => new URL(link.href).pathname))
      assert.deepEqual(active, [expected])
      assert.deepEqual(requests.filter(url => url.includes('hero-christmas-giveaway-')), [origin + expected])
      assert.equal(requests.some(url => url.includes('reconnect-banner-')), false)
      assert.equal(requests.filter(url => url.endsWith('/shop/api/daily-shipments')).length, width < 768 ? 0 : 1)
      assert.equal(await page.locator('img[fetchpriority="high"]').count(), 1)
      const images = page.locator('footer img, [aria-label="Setting Craftsmanship Styles"] img')
      assert.equal(await images.count(), 13 + 32)
      assert.ok(await images.evaluateAll(nodes => (nodes as HTMLImageElement[]).every(img =>
        img.loading === 'lazy' && img.decoding === 'async' && img.hasAttribute('width') && img.hasAttribute('height'))))
      const icon = page.locator('[aria-label="Setting Craftsmanship Styles"] img').first()
      assert.match(await icon.getAttribute('sizes') ?? '', /86px, 65px/)
      assert.match(await icon.getAttribute('srcset') ?? '', /96w/)

      const videos = html.match(/<video\b[^>]*>/g) ?? []
      assert.ok(videos.length > 0)
      assert.ok(videos.every(tag => tag.includes('preload="none"') && !/\ssrc=/.test(tag)))
      const review = page.locator('[data-customer-says-card] video')
      assert.equal(await review.getAttribute('src'), null)
      assert.equal(requests.includes(REVIEW_VIDEO), false)
      const nextImage = page.waitForRequest(width < 768 ? LIVE_RECONNECT_MOBILE_URL : LIVE_RECONNECT_DESKTOP_URL)
      await page.locator('[aria-label="Slide 2"]').click()
      await nextImage
      assert.equal(await page.locator('[data-hero-slide-index="1"] img').getAttribute('loading'), 'lazy')
      const fetchVideo = page.waitForRequest(REVIEW_VIDEO)
      await review.scrollIntoViewIfNeeded()
      await fetchVideo
      assert.equal(await review.getAttribute('src'), REVIEW_VIDEO)
      await page.locator('[data-review-media-trigger]').click()
      assert.equal(await page.locator('[data-review-lightbox] video').getAttribute('src'), REVIEW_VIDEO)
    })
  }

  async function waitForSlideSettled(page: Page, slideIdx: number) {
    await page.waitForFunction(
      (idx) => {
        const sec = document.querySelector('section[aria-label="Featured Banner"]')
        if (!sec || sec.getAttribute('data-hero-active-index') !== String(idx)) {
          return false
        }
        const slide = sec.querySelector(`[data-hero-slide-index="${idx}"]`)
        if (!slide) return false
        const rect = slide.getBoundingClientRect()
        return Math.abs(rect.x) < 2 && rect.width > 0
      },
      slideIdx
    )
  }

  it('Desktop (1440x900): renders Christmas Giveaway Party as Slide 1 and Custom365D Clients as Slide 2, rolls via dots & chevrons, preserves Slide 2 contact trigger, and enforces zero backdrop-blur', async (t: TestContext) => {
    const { page, errors } = await openPage(t, { width: 1440, height: 900 })
    await page.goto('/', { waitUntil: 'networkidle' })

    const hero = page.locator('section[aria-label="Featured Banner"]')
    await hero.waitFor({ state: 'visible' })
    assert.equal(await hero.getAttribute('data-hero-slide-count'), '2')
    assert.equal(await hero.getAttribute('data-hero-active-index'), '0')

    // Slide 1 (Christmas Giveaway Party) renders first & visible with exact 2000x888 WebP and high-priority LCP
    const slide1Metrics = await page.evaluate(() => {
      const sec = document.querySelector('section[aria-label="Featured Banner"]')!
      const slide0 = sec.querySelector('[data-hero-slide-index="0"]')!
      const slide1 = sec.querySelector('[data-hero-slide-index="1"]')!
      const img0 = slide0.querySelector('img')!
      const link0 = slide0.querySelector('a')!
      const link1 = slide1.querySelector('a')!
      const viewportBox = sec.querySelector('[data-hero-track="true"]')!.parentElement!.getBoundingClientRect()
      const slide0Rect = slide0.getBoundingClientRect()
      return {
        slide0Id: slide0.getAttribute('data-hero-slide'),
        slide0Active: slide0.getAttribute('data-active'),
        slide1Active: slide1.getAttribute('data-active'),
        img0Src: img0.getAttribute('src'),
        img0NaturalWidth: img0.naturalWidth,
        img0NaturalHeight: img0.naturalHeight,
        img0FetchPriority: img0.getAttribute('fetchpriority'),
        img0Loading: img0.getAttribute('loading'),
        link0Href: link0.getAttribute('href'),
        link0AriaLabel: link0.getAttribute('aria-label'),
        link1Href: link1.getAttribute('href'),
        viewportRatio: viewportBox.width / viewportBox.height,
        slide0X: slide0Rect.x,
        slide0Width: slide0Rect.width,
        overlayButtonsInsideSlide0: slide0.querySelectorAll('button').length,
      }
    })

    assert.equal(slide1Metrics.slide0Id, CHRISTMAS_GIVEAWAY_HERO_SLIDE_ID)
    assert.equal(slide1Metrics.slide0Active, 'true')
    assert.equal(slide1Metrics.slide1Active, 'false')
    assert.equal(slide1Metrics.img0Src, '/images/hero-christmas-giveaway-desktop.webp')
    assert.equal(slide1Metrics.img0NaturalWidth, 2000)
    assert.equal(slide1Metrics.img0NaturalHeight, 888)
    assert.equal(slide1Metrics.img0FetchPriority, 'high')
    assert.equal(slide1Metrics.img0Loading, 'eager')
    assert.equal(slide1Metrics.link0Href, '/shop')
    assert.ok(slide1Metrics.link0AriaLabel?.includes('Christmas Giveaway Party'))
    assert.equal(slide1Metrics.link1Href, '/contact#open-contact')
    assert.ok(Math.abs(slide1Metrics.viewportRatio - 2000 / 888) < 0.02)
    assert.ok(Math.abs(slide1Metrics.slide0X) < 1)
    assert.equal(slide1Metrics.overlayButtonsInsideSlide0, 0)

    // Zero backdrop-filter anywhere inside HeroBanner
    const backdropValues = await hero.evaluate((el) => {
      const nodes = [el, ...el.querySelectorAll('*')]
      return nodes
        .map((n) => {
          const s = getComputedStyle(n)
          return {
            tag: n.tagName,
            bf: s.backdropFilter || 'none',
            wbf:
              (s as CSSStyleDeclaration & { webkitBackdropFilter?: string })
                .webkitBackdropFilter || 'none',
          }
        })
        .filter((item) => item.bf !== 'none' || item.wbf !== 'none')
    })
    assert.deepEqual(backdropValues, [])

    // Hovering hero pauses autoplay and reveals solid pure-white desktop chevron arrows
    await hero.hover()
    assert.equal(await hero.getAttribute('data-hero-autoplay-paused'), 'true')
    const nextArrow = hero.locator('button[aria-label="Next slide"]')
    const prevArrow = hero.locator('button[aria-label="Previous slide"]')
    const arrowStyle = await nextArrow.evaluate((el) => {
      const s = getComputedStyle(el)
      return { display: s.display, bg: s.backgroundColor }
    })
    assert.equal(arrowStyle.display, 'flex')
    assert.equal(arrowStyle.bg, 'rgb(255, 255, 255)')

    // Click pagination dot 2 -> rolls smoothly to Slide 2 (Custom365D Clients)
    await hero.locator('button[aria-label="Slide 2"]').click()
    await waitForSlideSettled(page, 1)
    assert.equal(
      await hero.locator('button[aria-label="Slide 2"]').getAttribute('aria-selected'),
      'true'
    )
    assert.equal(
      await hero.locator('button[aria-label="Slide 1"]').getAttribute('aria-selected'),
      'false'
    )

    // Existing Slide 2 click interaction opens Floating Contact Widget cleanly without leaving /
    const slide2Link = hero.locator('a[href="/contact#open-contact"]')
    await slide2Link.click()
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    assert.equal(new URL(page.url()).pathname, '/')
    await page.keyboard.press('Escape')
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'hidden' })

    // Prev arrow returns smoothly to Slide 1; Next arrow rolls to Slide 2; Dot 1 returns to Slide 1
    await prevArrow.click()
    await waitForSlideSettled(page, 0)
    await nextArrow.click()
    await waitForSlideSettled(page, 1)
    await hero.locator('button[aria-label="Slide 1"]').click()
    await waitForSlideSettled(page, 0)

    // Clicking Slide 1 navigates cleanly to /shop
    await Promise.all([
      page.waitForURL('**/shop'),
      hero.locator('a[href="/shop"]').click(),
    ])
    assert.equal(new URL(page.url()).pathname, '/shop')
    assert.deepEqual(errors, [])
  })

  it('Mobile (393x852): serves 1200x1200 mobile WebP, hides desktop arrows, swipes smoothly between Slide 1 & Slide 2 without hijacking vertical scroll, and keeps Slide 2 contact trigger working', async (t: TestContext) => {
    const { page, errors } = await openPage(
      t,
      { width: 393, height: 852 },
      { mobile: true }
    )
    await page.goto('/', { waitUntil: 'networkidle' })

    const hero = page.locator('section[aria-label="Featured Banner"]')
    await hero.waitFor({ state: 'visible' })

    const mobileMetrics = await page.evaluate(() => {
      const sec = document.querySelector('section[aria-label="Featured Banner"]')!
      const img0 = sec.querySelector('[data-hero-slide-index="0"] img') as HTMLImageElement
      const viewportBox = sec.querySelector('[data-hero-track="true"]')!.parentElement!.getBoundingClientRect()
      const nextBtn = sec.querySelector('button[aria-label="Next slide"]')!
      const dot0 = sec.querySelector('button[aria-label="Slide 1"]')!.getBoundingClientRect()
      return {
        currentSrc: img0.currentSrc,
        naturalWidth: img0.naturalWidth,
        naturalHeight: img0.naturalHeight,
        viewportWidth: viewportBox.width,
        viewportHeight: viewportBox.height,
        nextArrowDisplay: getComputedStyle(nextBtn).display,
        dotHeight: dot0.height,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }
    })

    assert.ok(
      mobileMetrics.currentSrc.endsWith('/images/hero-christmas-giveaway-mobile.webp'),
      `Expected mobile WebP, got ${mobileMetrics.currentSrc}`
    )
    assert.equal(mobileMetrics.naturalWidth, 1200)
    assert.equal(mobileMetrics.naturalHeight, 1200)
    assert.ok(Math.abs(mobileMetrics.viewportWidth - mobileMetrics.viewportHeight) <= 1)
    assert.equal(mobileMetrics.nextArrowDisplay, 'none')
    assert.ok(mobileMetrics.dotHeight >= 28)
    assert.ok(mobileMetrics.scrollWidth <= mobileMetrics.innerWidth + 1)

    const dispatchSwipe = async (x1: number, y1: number, x2: number, y2: number) => {
      await page.evaluate(
        ([sx, sy, ex, ey]) => {
          const target = document.querySelector('section[aria-label="Featured Banner"]')!
          const makeTouch = (x: number, y: number) =>
            new Touch({
              identifier: 1,
              target,
              clientX: x,
              clientY: y,
              pageX: x,
              pageY: y,
            })
          const tStart = makeTouch(sx, sy)
          const tEnd = makeTouch(ex, ey)
          target.dispatchEvent(
            new TouchEvent('touchstart', {
              bubbles: true,
              cancelable: true,
              touches: [tStart],
              targetTouches: [tStart],
              changedTouches: [tStart],
            })
          )
          target.dispatchEvent(
            new TouchEvent('touchend', {
              bubbles: true,
              cancelable: true,
              touches: [],
              targetTouches: [],
              changedTouches: [tEnd],
            })
          )
        },
        [x1, y1, x2, y2] as const
      )
    }

    // Vertical scroll gesture must NOT switch slides
    await dispatchSwipe(200, 320, 185, 140)
    await page.waitForTimeout(100)
    assert.equal(await hero.getAttribute('data-hero-active-index'), '0')

    // Swipe left (>= 40px) rolls smoothly from Slide 1 -> Slide 2
    await dispatchSwipe(310, 220, 140, 224)
    await waitForSlideSettled(page, 1)
    assert.equal(
      await hero.locator('button[aria-label="Slide 2"]').getAttribute('aria-selected'),
      'true'
    )

    // Swipe right (>= 40px) rolls smoothly back from Slide 2 -> Slide 1
    await dispatchSwipe(120, 220, 290, 224)
    await waitForSlideSettled(page, 0)
    assert.equal(
      await hero.locator('button[aria-label="Slide 1"]').getAttribute('aria-selected'),
      'true'
    )

    // Roll to Slide 2 via swipe left and verify existing Slide 2 tap opens centered mobile TabBar sheet (not desktop floating card)
    await dispatchSwipe(310, 220, 140, 224)
    await waitForSlideSettled(page, 1)
    await hero.locator('a[href="/contact#open-contact"]').tap()
    await page.getByTestId('mobile-message-guest-sheet').waitFor({ state: 'visible' })
    assert.equal(
      await page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false'
    )
    assert.equal(await page.getByTestId('floating-contact-panel').count(), 0)
    assert.equal(new URL(page.url()).pathname, '/')

    assert.deepEqual(errors, [])
  })

  it('Auto-advances smoothly after 6000ms when pointer is outside hero and tab is visible', async (t: TestContext) => {
    const { page, errors } = await openPage(t, { width: 1440, height: 900 })
    await page.goto('/', { waitUntil: 'networkidle' })
    await page.mouse.move(10, 880)

    const hero = page.locator('section[aria-label="Featured Banner"]')
    assert.equal(await hero.getAttribute('data-hero-active-index'), '0')
    assert.equal(await hero.getAttribute('data-hero-autoplay-paused'), 'false')

    await page.waitForFunction(
      () =>
        document
          .querySelector('section[aria-label="Featured Banner"]')
          ?.getAttribute('data-hero-active-index') === '1',
      undefined,
      { timeout: 8500 }
    )
    await waitForSlideSettled(page, 1)
    assert.deepEqual(errors, [])
  })
})
