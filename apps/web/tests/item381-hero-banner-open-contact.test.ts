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
import {
  FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR,
  FLOATING_CONTACT_TRIGGER_HASH,
  FLOATING_CONTACT_TRIGGER_HREF,
  isOpenFloatingContactHref,
  resolveFloatingContactTriggerFallbackHref,
} from '../src/lib/floating-contact-bus.ts'
import { toSafeInternalHref } from '../src/lib/media-url.ts'
import { projectHomepageSettings } from '../src/lib/storefront-api.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

function makePublicSettings(
  overrides: { floatingEnabled?: boolean; crispEnabled?: boolean } = {}
): ContactChannelsPublicSettings {
  const base = buildFallbackContactChannelsResponse()
  const crispEnabled = overrides.crispEnabled ?? false
  const floatingEnabled = overrides.floatingEnabled ?? true
  return {
    schema_version: 1,
    crisp_enabled: crispEnabled,
    channels: base.channels,
    surfaces: filterSurfacesByAvailability(
      {
        floating_enabled: floatingEnabled,
        quick: ['sms', 'whatsapp', 'phone'],
        header: ['email', 'sms', 'phone'],
        footer_social: ['instagram', 'tiktok', 'facebook', 'youtube'],
        contact: ['sms', 'whatsapp', 'phone', 'email', 'instagram'],
        custom365d: ['email', 'sms', 'whatsapp', 'phone'],
      },
      base.channels,
      crispEnabled
    ),
    support: base.support,
  }
}

describe('Item 381 Unit: Hero banner Contact Us widget trigger href matching, sanitization & source guards', () => {
  it('matches canonical /contact#open-contact and #open-contact alias while rejecting non-matching or unsafe hrefs', () => {
    assert.equal(FLOATING_CONTACT_TRIGGER_HASH, '#open-contact')
    assert.equal(FLOATING_CONTACT_TRIGGER_HREF, '/contact#open-contact')

    for (const matching of [
      '/contact#open-contact',
      '/contact/#open-contact',
      '/contact?source=hero#open-contact',
      '/contact#OPEN-CONTACT',
      '  /contact#open-contact  ',
      '#open-contact',
      '#OPEN-CONTACT',
    ]) {
      assert.equal(
        isOpenFloatingContactHref(matching),
        true,
        `Expected trigger match for ${matching}`
      )
    }

    for (const nonMatching of [
      '/contact',
      '/contact#other',
      '/contact-us#open-contact',
      '/shop#open-contact',
      '/shop',
      '/custom365d',
      '/product-category/high-custom',
      'https://365d4u.com/contact#open-contact',
      'https://evil.example/contact#open-contact',
      '//evil.example/contact#open-contact',
      'javascript:alert(1)',
      '',
      null,
      undefined,
    ]) {
      assert.equal(
        isOpenFloatingContactHref(nonMatching),
        false,
        `Expected non-match for ${String(nonMatching)}`
      )
    }

    // Fallback link href keeps canonical /contact#open-contact intact and maps #open-contact alias to /contact
    assert.equal(
      resolveFloatingContactTriggerFallbackHref('/contact#open-contact'),
      '/contact#open-contact'
    )
    assert.equal(
      resolveFloatingContactTriggerFallbackHref('#open-contact'),
      '/contact'
    )
    assert.equal(
      resolveFloatingContactTriggerFallbackHref('/custom365d'),
      '/custom365d'
    )
  })

  it('preserves /contact#open-contact and #open-contact verbatim through toSafeInternalHref and projectHomepageSettings', () => {
    assert.equal(
      toSafeInternalHref('/contact#open-contact', '/shop'),
      '/contact#open-contact'
    )
    assert.equal(
      toSafeInternalHref('/contact/#open-contact', '/shop'),
      '/contact#open-contact'
    )
    assert.equal(
      toSafeInternalHref('https://www.365d4u.com/contact#open-contact', '/shop'),
      '/contact#open-contact'
    )
    assert.equal(
      toSafeInternalHref('#open-contact', '/shop'),
      '#open-contact'
    )

    const projected = projectHomepageSettings({
      data: {
        slides: [
          {
            pc_image_url: 'https://img.365d4u.com/c365/2026/12/ig-notice-pc.webp',
            mobile_image_url: 'https://img.365d4u.com/c365/2026/12/ig-notice-mb.webp',
            link_url: '/contact#open-contact',
            alt: 'TO OUR Custom365D Clients — Instagram update notice',
          },
          {
            pc_image_url: 'https://img.365d4u.com/c365/2026/12/alias-pc.webp',
            mobile_image_url: 'https://img.365d4u.com/c365/2026/12/alias-mb.webp',
            link_url: '#open-contact',
            alt: 'Quick Contact Banner',
          },
          {
            pc_image_url: 'https://img.365d4u.com/c365/2026/12/custom-pc.webp',
            mobile_image_url: 'https://img.365d4u.com/c365/2026/12/custom-mb.webp',
            link_url: '/product-category/high-custom',
            alt: 'Custom Fine Jewelry',
          },
        ],
      },
    })

    assert.equal(projected.slides.length, 3)
    assert.equal(projected.slides[0]?.href, '/contact#open-contact')
    assert.equal(projected.slides[1]?.href, '#open-contact')
    assert.equal(projected.slides[2]?.href, '/product-category/high-custom')
  })

  it('enforces zero backdrop-blur, zero Contact/Lead tracking in HeroBanner, and preserves Hero LCP & external-trigger attributes', () => {
    const heroSrc = readFileSync(
      path.join(SRC_ROOT, 'components/storefront/HeroBanner.tsx'),
      'utf8'
    )
    const busSrc = readFileSync(
      path.join(SRC_ROOT, 'lib/floating-contact-bus.ts'),
      'utf8'
    )

    for (const [label, src] of [
      ['HeroBanner.tsx', heroSrc],
      ['floating-contact-bus.ts', busSrc],
    ] as const) {
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${label} must contain zero backdrop-blur or backdrop-filter`
      )
    }

    // Item 364 Meta Pixel parity: opening the widget from HeroBanner must NEVER call trackContact/trackLead
    assert.equal(heroSrc.includes('trackContact'), false)
    assert.equal(heroSrc.includes('trackLead'), false)

    // External trigger wiring & LCP markup preserved
    assert.ok(heroSrc.includes('openFloatingContactWidget'))
    assert.ok(heroSrc.includes('FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR'))
    assert.ok(heroSrc.includes("source: 'hero_banner'"))
    assert.ok(heroSrc.includes("fetchPriority={idx === 0 ? 'high' : 'auto'}"))
  })
})

describe('Item 381 E2E: Production Next.js & Playwright Chromium Hero Banner -> Floating Contact Widget', () => {
  const host = '127.0.0.1'
  let medusa: Server
  let nextProc: ChildProcess | null = null
  let browser: Browser
  let origin = ''
  let currentPublicSettings: ContactChannelsPublicSettings = makePublicSettings({
    floatingEnabled: true,
  })

  before(async () => {
    assert.ok(
      existsSync(path.join(WEB_ROOT, '.next/BUILD_ID')),
      'Run `npm run build` in apps/web before running Item 381 E2E tests'
    )

    medusa = createServer((req, res) => {
      const url = new URL(req.url || '/', `http://${host}`)

      if (url.pathname === '/store/contact-channels') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(currentPublicSettings))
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
                id: 'ig-notice-slide',
                pc_image_url:
                  'https://img.365d4u.com/c365/2026/12/ig-notice-pc.webp',
                mobile_image_url:
                  'https://img.365d4u.com/c365/2026/12/ig-notice-mb.webp',
                click_action: 'contact_menu',
                link_url: '/contact#open-contact',
                alt: 'TO OUR Custom365D Clients — Open Contact Us',
              },
              {
                id: 'brand-story-slide',
                pc_image_url:
                  'https://img.365d4u.com/c365/2026/12/brand-story-pc.webp',
                mobile_image_url:
                  'https://img.365d4u.com/c365/2026/12/brand-story-mb.webp',
                click_action: 'link',
                link_url: '/custom365d',
                alt: 'Custom365D Brand Story',
              },
              {
                id: 'alias-contact-slide',
                pc_image_url:
                  'https://img.365d4u.com/c365/2026/12/alias-contact-pc.webp',
                mobile_image_url:
                  'https://img.365d4u.com/c365/2026/12/alias-contact-mb.webp',
                click_action: 'contact_menu',
                link_url: '#open-contact',
                alt: 'Quick Contact Alias Slide',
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
                    pc_image_url:
                      'https://img.365d4u.com/c365/2026/12/ig-notice-pc.webp',
                    mobile_image_url:
                      'https://img.365d4u.com/c365/2026/12/ig-notice-mb.webp',
                    link_url: '/contact#open-contact',
                    alt: 'TO OUR Custom365D Clients — Open Contact Us',
                  },
                  {
                    pc_image_url:
                      'https://img.365d4u.com/c365/2026/12/brand-story-pc.webp',
                    mobile_image_url:
                      'https://img.365d4u.com/c365/2026/12/brand-story-mb.webp',
                    link_url: '/custom365d',
                    alt: 'Custom365D Brand Story',
                  },
                  {
                    pc_image_url:
                      'https://img.365d4u.com/c365/2026/12/alias-contact-pc.webp',
                    mobile_image_url:
                      'https://img.365d4u.com/c365/2026/12/alias-contact-mb.webp',
                    link_url: '#open-contact',
                    alt: 'Quick Contact Alias Slide',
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
          res.end(JSON.stringify({ data: { reviews: [] } }))
          return
        }
      }

      if (url.pathname === '/store/catalog/context') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            region_id: 'reg_381',
            sales_channel_id: 'sc_381',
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
        MEDUSA_PUBLISHABLE_KEY: 'pk_item381_e2e',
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

  async function setupPage(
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
    page.setDefaultTimeout(8000)

    const errors: string[] = []
    const trackingEvents: Array<Record<string, unknown>> = []

    page.on('pageerror', (err) => errors.push(`pageerror:${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console:${msg.text()}`)
    })

    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (u.origin === origin) {
        if (
          u.pathname === '/api/tracking/events' &&
          route.request().method() === 'POST'
        ) {
          try {
            const payload = JSON.parse(
              route.request().postData() || '{}'
            ) as Record<string, unknown>
            trackingEvents.push(payload)
          } catch {
            // ignore
          }
          return route.fulfill({ status: 202, json: { ok: true } })
        }
        if (u.pathname === '/api/tracking/behavior') {
          return route.fulfill({ status: 202, json: { ok: true } })
        }
        if (u.pathname.startsWith('/account/api/')) {
          return route.fulfill({
            json: { authenticated: false, cart: null, items: [] },
          })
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

    return { page, errors, trackingEvents }
  }

  async function activateHeroSlide(
    page: import('playwright').Page,
    slideNumber: number
  ) {
    const dot = page.locator(
      `section[aria-label="Featured Banner"] button[aria-label="Slide ${slideNumber}"]`
    )
    await dot.click()
    await page.waitForFunction(
      (expectedIdx) => {
        const sec = document.querySelector('section[aria-label="Featured Banner"]')
        if (!sec || sec.getAttribute('data-hero-active-index') !== String(expectedIdx)) {
          return false
        }
        const slide = sec.querySelector(`[data-hero-slide-index="${expectedIdx}"]`)
        if (!slide) return false
        const rect = slide.getBoundingClientRect()
        return Math.abs(rect.x) < 2 && rect.width > 0
      },
      slideNumber - 1
    )
  }

  it('Desktop (1440x900): clicking /contact#open-contact hero slide stays on /, opens Contact Us widget with focus, emits 0 Contact/Lead events, and Escape restores focus', async (t: TestContext) => {
    currentPublicSettings = makePublicSettings({ floatingEnabled: true })
    const { page, errors, trackingEvents } = await setupPage(t, {
      width: 1440,
      height: 900,
    })

    await page.goto('/', { waitUntil: 'networkidle' })
    await page.getByTestId('floating-contact-trigger').waitFor({ state: 'visible' })

    // Slide 1 is /contact#open-contact directly from /store/homepage-banners
    const heroLink = page.locator(
      'section[aria-label="Featured Banner"] a[href="/contact#open-contact"]'
    )
    await heroLink.waitFor({ state: 'visible' })
    assert.equal(
      await heroLink.getAttribute(FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR),
      'true'
    )
    assert.equal(await heroLink.getAttribute('aria-haspopup'), 'dialog')

    // Widget starts closed
    assert.equal(
      await page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false'
    )

    // Click hero slide -> stays on '/', opens floating contact panel
    await heroLink.click()
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    assert.equal(new URL(page.url()).pathname, '/')
    assert.equal(
      await page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'true'
    )

    // Accessible focus moves into the opened panel on the first channel row
    await page.waitForFunction(() => {
      const panel = document.querySelector('[data-testid="floating-contact-panel"]')
      const active = document.activeElement
      return Boolean(
        panel &&
          active &&
          panel.contains(active) &&
          active.getAttribute('data-contact-channel-action') === 'true'
      )
    })

    // Zero Contact / Lead conversion events fired merely from opening via hero banner
    await page.waitForTimeout(150)
    const conversionEventsOnOpen = trackingEvents.filter(
      (ev) => ev.event_name === 'contact' || ev.event_name === 'lead'
    )
    assert.equal(
      conversionEventsOnOpen.length,
      0,
      `Opening floating contact widget from hero banner must emit 0 Contact/Lead events, got: ${JSON.stringify(conversionEventsOnOpen)}`
    )

    // Clicking the hero slide again while panel is already open keeps panel open (external trigger guard)
    await heroLink.click()
    await page.waitForTimeout(100)
    assert.equal(
      await page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'true'
    )

    // Prevent outbound protocol navigation and verify clicking an actual channel inside the widget fires 1 Contact event
    await page.evaluate(() => {
      document.addEventListener(
        'click',
        (event) => {
          const a = (event.target as Element | null)?.closest('a')
          if (!a) return
          const href = a.getAttribute('href') ?? ''
          if (/^(mailto:|sms:|tel:|https?:\/\/)/.test(href)) {
            event.preventDefault()
          }
        },
        false
      )
    })
    await page.getByTestId('floating-contact-channel-whatsapp').click()
    await page.waitForTimeout(120)
    const contactEventsAfterChannelClick = trackingEvents.filter(
      (ev) => ev.event_name === 'contact'
    )
    assert.equal(contactEventsAfterChannelClick.length, 1)

    // Escape closes the widget and restores focus cleanly to the hero slide link
    await page.keyboard.press('Escape')
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'hidden' })
    await page.waitForFunction(() => {
      const heroA = document.querySelector(
        'section[aria-label="Featured Banner"] a[href="/contact#open-contact"]'
      )
      return Boolean(heroA && document.activeElement === heroA)
    })

    // Drag across hero banner with mouse -> suppressed (does NOT open widget)
    const box = await heroLink.boundingBox()
    assert.ok(box)
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5, {
      steps: 6,
    })
    await page.mouse.up()
    await page.waitForTimeout(120)
    assert.equal(
      await page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false',
      'Dragging across hero banner must not open floating contact widget'
    )

    // Slide 3 (#open-contact alias) also opens the widget and exposes /contact fallback href
    await activateHeroSlide(page, 3)
    const aliasLink = page.locator(
      'section[aria-label="Featured Banner"] a[href="/contact"]'
    )
    await aliasLink.waitFor({ state: 'visible' })
    await aliasLink.click()
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    assert.equal(new URL(page.url()).pathname, '/')

    assert.deepEqual(errors, [])
  })

  it('Mobile (390x844): tapping /contact#open-contact routes to centered MobileBottomTabBar sheet (keeping FloatingContactWidget closed), emits 1 mobile_chat_drawer open event & 0 Contact events, restores focus on Escape, and swipe suppresses click', async (t: TestContext) => {
    currentPublicSettings = makePublicSettings({ floatingEnabled: true })
    const { page, errors, trackingEvents } = await setupPage(
      t,
      { width: 390, height: 844 },
      { mobile: true }
    )

    await page.goto('/', { waitUntil: 'networkidle' })
    // On mobile (< 768px) TabBar pages, the centered Message tab owns Message Us;
    // tapping Slide 1 (/contact#open-contact) must open the centered mobile sheet, not the desktop right-aligned card.
    await page.getByTestId('mobile-tab-message').waitFor({ state: 'visible' })

    // Slide 1 is /contact#open-contact directly from /store/homepage-banners
    const heroLink = page.locator(
      'section[aria-label="Featured Banner"] a[href="/contact#open-contact"]'
    )
    await heroLink.waitFor({ state: 'visible' })

    // Horizontal swipe on mobile advances from Slide 1 to Slide 2 and does NOT open either contact menu even if a trailing click fires
    await page.evaluate(() => {
      const section = document.querySelector('section[aria-label="Featured Banner"]')
      const link = section?.querySelector('a[href="/contact#open-contact"]')
      if (!section || !link) throw new Error('Hero elements missing')
      const makeTouch = (x: number, y: number) =>
        new Touch({
          identifier: 1,
          target: link,
          clientX: x,
          clientY: y,
          pageX: x,
          pageY: y,
        })
      const tStart = makeTouch(320, 200)
      const tEnd = makeTouch(120, 204)
      link.dispatchEvent(
        new TouchEvent('touchstart', {
          bubbles: true,
          cancelable: true,
          touches: [tStart],
          targetTouches: [tStart],
          changedTouches: [tStart],
        })
      )
      link.dispatchEvent(
        new TouchEvent('touchend', {
          bubbles: true,
          cancelable: true,
          touches: [],
          targetTouches: [],
          changedTouches: [tEnd],
        })
      )
      // Simulate trailing synthetic click after swipe
      link.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          button: 0,
          detail: 1,
        })
      )
    })

    await page.waitForTimeout(120)
    assert.equal(new URL(page.url()).pathname, '/')
    assert.equal(
      await page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false',
      'Carousel swipe must NOT open floating contact widget'
    )
    assert.equal(
      await page.getByTestId('mobile-message-guest-sheet').count(),
      0,
      'Carousel swipe must NOT open mobile bottom sheet'
    )
    assert.equal(
      await page
        .locator('section[aria-label="Featured Banner"] button[aria-label="Slide 2"]')
        .getAttribute('aria-selected'),
      'true',
      'Swipe left from Slide 1 must advance carousel to Slide 2'
    )

    // Switch back to Slide 1 and perform a clean mobile tap -> opens centered mobile sheet with scrim + pointer, keeping desktop floating widget closed
    await activateHeroSlide(page, 1)
    await heroLink.tap()
    const sheet = page.getByTestId('mobile-message-guest-sheet')
    await sheet.waitFor({ state: 'visible' })
    await page.getByTestId('mobile-message-sheet-backdrop').waitFor({ state: 'visible' })
    await page.getByTestId('mobile-message-sheet-pointer').waitFor({ state: 'visible' })
    assert.equal(new URL(page.url()).pathname, '/')
    assert.equal(
      await page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false',
      'Desktop FloatingContactWidget must stay closed on mobile TabBar routes'
    )
    assert.equal(await page.getByTestId('floating-contact-panel').count(), 0)
    assert.equal(
      await page.getByTestId('mobile-bottom-tabbar').getAttribute('data-message-open'),
      'true'
    )

    const sheetBox = await sheet.boundingBox()
    assert.ok(sheetBox)
    assert.ok(
      sheetBox.x >= 0 && sheetBox.x + sheetBox.width <= 390,
      'Mobile sheet must fit inside 390px viewport'
    )
    const centerDelta = Math.abs(sheetBox.x + sheetBox.width / 2 - 195)
    assert.ok(
      centerDelta <= 4,
      `Mobile sheet must be centered in 390px viewport, centerDelta=${centerDelta}`
    )

    await page.waitForTimeout(150)
    assert.equal(
      trackingEvents.filter((ev) => ev.event_name === 'contact' || ev.event_name === 'lead')
        .length,
      0,
      'Mobile hero banner open must emit 0 Contact/Lead events'
    )
    const openWidgetEvents = trackingEvents.filter(
      (ev) => ev.event_name === 'open_contact_widget'
    )
    assert.equal(
      openWidgetEvents.length,
      1,
      `Expected exactly 1 open_contact_widget event on mobile hero tap, got: ${JSON.stringify(openWidgetEvents)}`
    )
    const openMeta = openWidgetEvents[0]?.metadata as Record<string, unknown> | undefined
    assert.equal(openMeta?.placement, 'mobile_chat_drawer')
    assert.equal(openMeta?.action, 'widget_open')

    // Escape closes mobile sheet and restores focus cleanly to the HeroBanner link
    await page.keyboard.press('Escape')
    await sheet.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => {
      const heroA = document.querySelector(
        'section[aria-label="Featured Banner"] a[href="/contact#open-contact"]'
      )
      return Boolean(heroA && document.activeElement === heroA)
    })

    assert.deepEqual(errors, [])
  })

  it('Normal hero slide navigates normally without opening the floating contact widget', async (t: TestContext) => {
    currentPublicSettings = makePublicSettings({ floatingEnabled: true })
    const { page, errors } = await setupPage(t, { width: 1440, height: 900 })

    await page.goto('/', { waitUntil: 'networkidle' })
    await page.getByTestId('floating-contact-trigger').waitFor({ state: 'visible' })

    // Advance from Slide 1 -> Slide 2 (/custom365d) using Next slide arrow
    const nextBtn = page.locator(
      'section[aria-label="Featured Banner"] button[aria-label="Next slide"]'
    )
    await nextBtn.click()
    await page.waitForFunction(() => {
      const slide = document.querySelector('[data-hero-slide-index="1"]')
      if (!slide) return false
      const rect = slide.getBoundingClientRect()
      return Math.abs(rect.x) < 2 && rect.width > 0
    })
    const normalSlideLink = page.locator(
      'section[aria-label="Featured Banner"] a[href="/custom365d"]'
    )
    await normalSlideLink.waitFor({ state: 'visible' })
    assert.equal(
      await normalSlideLink.getAttribute(FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR),
      null
    )

    await Promise.all([
      page.waitForURL('**/custom365d'),
      normalSlideLink.click(),
    ])
    assert.equal(new URL(page.url()).pathname, '/custom365d')
    assert.equal(
      await page.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false'
    )
    assert.deepEqual(errors, [])
  })

  it('Graceful fallback when floating_enabled === false: clicking /contact#open-contact navigates straight to /contact', async (t: TestContext) => {
    currentPublicSettings = makePublicSettings({ floatingEnabled: false })
    const { page, errors } = await setupPage(t, { width: 1440, height: 900 })

    await page.goto('/', { waitUntil: 'networkidle' })
    await page.waitForTimeout(150)

    // Floating widget is disabled and unmounted
    assert.equal(await page.getByTestId('floating-contact-widget').count(), 0)

    const heroLink = page.locator(
      'section[aria-label="Featured Banner"] a[href="/contact#open-contact"]'
    )
    await heroLink.waitFor({ state: 'visible' })

    await Promise.all([
      page.waitForURL('**/contact**'),
      heroLink.click(),
    ])
    assert.equal(new URL(page.url()).pathname, '/contact')
    await page.getByRole('heading', { name: 'Message Us' }).waitFor({
      state: 'visible',
    })

    // Also confirm #open-contact alias (Slide 3) navigates cleanly to /contact when floating_enabled === false
    await page.goto('/', { waitUntil: 'networkidle' })
    await activateHeroSlide(page, 3)
    const aliasLink = page.locator(
      'section[aria-label="Featured Banner"] a[href="/contact"]'
    )
    await aliasLink.waitFor({ state: 'visible' })
    await Promise.all([
      page.waitForURL('**/contact'),
      aliasLink.click(),
    ])
    assert.equal(new URL(page.url()).pathname, '/contact')
    assert.deepEqual(errors, [])
  })
})
