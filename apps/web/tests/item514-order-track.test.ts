import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { join, resolve } from 'node:path'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'

import nextConfig from '../next.config.ts'
import robots from '../src/app/robots.ts'
import { shouldShowFloatingContact } from '../src/content/pages/contact-config.ts'
import {
  isCrispExcludedRoute,
  shouldProbeCustomerSessionForCrisp,
} from '../src/lib/crisp.ts'
import { shouldShowMobileBottomTabBar } from '../src/lib/mobile-tabbar.ts'
import {
  ORDER_TRACK_DESCRIPTION,
  ORDER_TRACK_METADATA,
  ORDER_TRACK_SIGN_IN_HREF,
  ORDER_TRACK_TITLE,
  formatTrackMilestoneDate,
  isOrderTrackPath,
  isValidOrderProgressToken,
  orderGalleriesWithFocus,
  resolveOrderProgressTrack,
  sanitizeTrackResponse,
  selectDistinctHeaderPreview,
} from '../src/lib/order-progress-track.ts'
import { DEFAULT_BRAND_OG_IMAGE_URL } from '../src/lib/seo-metadata.ts'
import { shouldSetSmsSeedForRequest } from '../src/lib/sms-rotation.ts'
import { isPrivateTrackingPage } from '../src/lib/tracking/attribution.ts'
import { isSensitivePrivacyRoute } from '../src/lib/tracking/clarity.ts'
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

const WEB_ROOT = resolve(import.meta.dirname, '..')
const HOST = '127.0.0.1'

const ACTIVE_TOKEN = `pt_${'A'.repeat(43)}`
const EMPTY_GALLERIES_TOKEN = `pt_${'E'.repeat(43)}`
const EXPIRED_TOKEN = `pt_${'X'.repeat(43)}`
const NOT_FOUND_TOKEN = `pt_${'N'.repeat(43)}`
const INVALID_TOKEN = 'invalid-short-token'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

const ACTIVE_ORDER_PAYLOAD = {
  status: 'active' as const,
  focus_stage: 'casting' as const,
  expires_at: '2027-03-23T00:00:00.000Z',
  order: {
    order_no: 'CD260401001',
    title: 'Custom ring',
    status: 'Making casting mold',
    current_stage: 'production' as const,
    stage_updates: {
      sketch: '2026-12-01',
      cad: '2026-12-05T14:30:00.000Z',
      production: '2026-12-12',
    },
    preview_url: 'https://img.3654u.top/track/ring-hero.jpg',
    galleries: [
      {
        kind: 'sketch' as const,
        media: [{ type: 'image' as const, url: 'https://img.3654u.top/track/sketch-1.jpg' }],
      },
      {
        kind: 'cad' as const,
        media: [
          { type: 'image' as const, url: 'https://img.3654u.top/track/cad-full.webp' },
          { type: 'image' as const, url: 'https://img.3654u.top/track/cad-crop.webp' },
        ],
      },
      {
        kind: 'wax' as const,
        media: [{ type: 'image' as const, url: 'https://img.3654u.top/track/wax-1.jpg' }],
      },
      {
        kind: 'casting' as const,
        media: [{ type: 'video' as const, url: 'https://img.3654u.top/track/casting-1.mp4' }],
      },
    ],
  },
}

async function listen(server: Server): Promise<number> {
  server.listen(0, HOST)
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  return addr.port
}

describe('Item 514 Step 2: Order Progress Track unit, security & privacy contract', () => {
  it('validates pt_ tokens strictly and short-circuits invalid tokens without calling backend', async () => {
    assert.equal(isValidOrderProgressToken(ACTIVE_TOKEN), true)
    assert.equal(isValidOrderProgressToken(`pt_${'aA0_-'.repeat(8)}abc`), true)

    for (const bad of [
      '',
      'expired',
      'pt_short',
      `pt_${'A'.repeat(42)}`,
      `pt_${'A'.repeat(44)}`,
      `tok_${'A'.repeat(43)}`,
      `pt_${'A'.repeat(42)}/`,
      `pt_${'A'.repeat(42)}+`,
      null,
      undefined,
    ]) {
      assert.equal(isValidOrderProgressToken(bad), false, `expected invalid: ${String(bad)}`)
    }

    let fetchCalls = 0
    const result = await resolveOrderProgressTrack(INVALID_TOKEN, {
      env: {
        MEDUSA_BACKEND_URL: 'https://api.example.test',
        MEDUSA_PUBLISHABLE_KEY: 'pk_test',
      },
      fetchImpl: async () => {
        fetchCalls += 1
        throw new Error('should not call backend')
      },
    })
    assert.deepEqual(result, { kind: 'expired', reason: 'invalid_format' })
    assert.equal(fetchCalls, 0)
  })

  it('calls POST /store/track/resolve anonymously with x-publishable-api-key and strips non-whitelist PII', async () => {
    let seenMethod = ''
    let seenUrl = ''
    let seenHeaders: Headers | null = null
    let seenBody = ''
    let seenCache: RequestCache | undefined

    const activeRes = await resolveOrderProgressTrack(ACTIVE_TOKEN, {
      env: {
        MEDUSA_BACKEND_URL: 'https://api.example.test/',
        MEDUSA_PUBLISHABLE_KEY: 'pk_track_unit',
      },
      fetchImpl: async (input, init) => {
        seenUrl = String(input)
        seenMethod = init?.method ?? ''
        seenHeaders = new Headers(init?.headers)
        seenBody = String(init?.body ?? '')
        seenCache = init?.cache
        return Response.json({
          ...ACTIVE_ORDER_PAYLOAD,
          order: {
            ...ACTIVE_ORDER_PAYLOAD.order,
            // Tainted extra fields must never survive sanitization.
            customer_email: 'secret@example.com',
            customer_name: 'Jane Secret',
            shipping_address: '123 Secret St',
            total_cents: 999999,
            tracking_number: '1Z999AA10123456784',
            galleries: [
              ...ACTIVE_ORDER_PAYLOAD.order.galleries,
              {
                kind: 'polish',
                media: [{ type: 'image', url: 'https://img.3654u.top/track/hidden-polish.jpg' }],
              },
              {
                kind: 'sketch',
                media: [
                  { type: 'image', url: 'https://evil.example/leak.jpg' },
                  { type: 'image', url: 'https://img.365d4u.cn/private.jpg' },
                ],
              },
            ],
          },
        })
      },
    })

    assert.equal(seenUrl, 'https://api.example.test/store/track/resolve')
    assert.equal(seenMethod, 'POST')
    assert.equal(seenCache, 'no-store')
    assert.equal(seenHeaders!.get('x-publishable-api-key'), 'pk_track_unit')
    assert.equal(seenHeaders!.get('cookie'), null)
    assert.equal(seenHeaders!.get('authorization'), null)
    assert.deepEqual(JSON.parse(seenBody), { token: ACTIVE_TOKEN })

    assert.equal(activeRes.kind, 'active')
    const serialized = JSON.stringify(activeRes.data)
    for (const forbidden of [
      'secret@example.com',
      'Jane Secret',
      '123 Secret St',
      '999999',
      '1Z999AA10123456784',
      'hidden-polish.jpg',
      'evil.example',
      'img.365d4u.cn',
    ]) {
      assert.equal(serialized.includes(forbidden), false, `must strip ${forbidden}`)
    }

    const expiredRes = await resolveOrderProgressTrack(EXPIRED_TOKEN, {
      env: { MEDUSA_BACKEND_URL: 'https://api.example.test', MEDUSA_PUBLISHABLE_KEY: 'pk_test' },
      fetchImpl: async () => Response.json({ status: 'expired' }, { status: 200 }),
    })
    assert.deepEqual(expiredRes, { kind: 'expired', reason: 'expired' })

    const notFoundRes = await resolveOrderProgressTrack(NOT_FOUND_TOKEN, {
      env: { MEDUSA_BACKEND_URL: 'https://api.example.test', MEDUSA_PUBLISHABLE_KEY: 'pk_test' },
      fetchImpl: async () => Response.json({ status: 'not_found' }, { status: 404 }),
    })
    assert.deepEqual(notFoundRes, { kind: 'expired', reason: 'not_found' })

    const unavailableRes = await resolveOrderProgressTrack(ACTIVE_TOKEN, {
      env: { MEDUSA_BACKEND_URL: 'https://api.example.test', MEDUSA_PUBLISHABLE_KEY: 'pk_test' },
      fetchImpl: async () => Response.json({ code: 'PROGRESS_UNAVAILABLE' }, { status: 503 }),
    })
    assert.deepEqual(unavailableRes, { kind: 'unavailable' })

    assert.equal(sanitizeTrackResponse({ status: 'unknown' }), null)
  })

  it('promotes non-empty focus_stage gallery first with Latest Update and deduplicates preview_url', () => {
    const promotedCasting = orderGalleriesWithFocus(ACTIVE_ORDER_PAYLOAD.order.galleries, 'casting')
    assert.deepEqual(
      promotedCasting.map((g) => [g.kind, g.label, g.isLatestUpdate]),
      [
        ['casting', 'Silver Mold & Casting', true],
        ['sketch', '2D Design', false],
        ['cad', '3D Design', false],
        ['wax', 'Wax Mold', false],
      ]
    )

    const promotedCad = orderGalleriesWithFocus(ACTIVE_ORDER_PAYLOAD.order.galleries, 'cad')
    assert.equal(promotedCad[0]?.kind, 'cad')
    assert.equal(promotedCad[0]?.isLatestUpdate, true)

    const nonGalleryFocus = orderGalleriesWithFocus(ACTIVE_ORDER_PAYLOAD.order.galleries, 'polish')
    assert.equal(nonGalleryFocus.some((g) => g.isLatestUpdate), false)
    assert.deepEqual(
      nonGalleryFocus.map((g) => g.kind),
      ['sketch', 'cad', 'wax', 'casting']
    )

    assert.equal(
      selectDistinctHeaderPreview(ACTIVE_ORDER_PAYLOAD.order),
      'https://img.3654u.top/track/ring-hero.jpg'
    )
    assert.equal(
      selectDistinctHeaderPreview({
        preview_url: 'https://img.3654u.top/track/sketch-1.jpg',
        galleries: ACTIVE_ORDER_PAYLOAD.order.galleries,
      }),
      null
    )
    assert.equal(formatTrackMilestoneDate('2026-12-01'), 'Dec 1, 2026')
    assert.equal(formatTrackMilestoneDate('2026-12-05T14:30:00.000Z'), 'Dec 5, 2026')
  })

  it('enforces brand-only OG metadata, next.config security headers, robots, and zero-tracking/cookie isolation', async () => {
    assert.deepEqual(ORDER_TRACK_METADATA.title, { absolute: ORDER_TRACK_TITLE })
    assert.equal(ORDER_TRACK_METADATA.description, ORDER_TRACK_DESCRIPTION)
    assert.deepEqual(ORDER_TRACK_METADATA.robots, { index: false, follow: false })
    assert.equal(ORDER_TRACK_METADATA.referrer, 'no-referrer')
    const ogImages = ORDER_TRACK_METADATA.openGraph?.images
    assert.ok(Array.isArray(ogImages) && ogImages.length === 1)
    assert.equal((ogImages[0] as { url: string }).url, DEFAULT_BRAND_OG_IMAGE_URL)

    const headerRules = await nextConfig.headers!()
    const trackRule = headerRules.find((rule) => rule.source === '/track/:path*')
    assert.ok(trackRule, 'next.config.ts must declare /track/:path* headers')
    const headerMap = Object.fromEntries(trackRule.headers.map((h) => [h.key, h.value]))
    assert.equal(headerMap['Referrer-Policy'], 'no-referrer')
    assert.equal(headerMap['Cache-Control'], 'private, no-store, max-age=0')
    assert.equal(headerMap['X-Robots-Tag'], 'noindex, nofollow')
    assert.equal(headerMap['X-Content-Type-Options'], 'nosniff')

    const robotsConfig = robots()
    const rules = Array.isArray(robotsConfig.rules) ? robotsConfig.rules : [robotsConfig.rules]
    assert.ok(
      rules.some((rule) => Array.isArray(rule.disallow) && rule.disallow.includes('/track')),
      'robots.ts must disallow /track'
    )

    const samplePath = `/track/${ACTIVE_TOKEN}`
    assert.equal(isOrderTrackPath(samplePath), true)
    assert.equal(isOrderTrackPath('/track/expired'), true)
    assert.equal(isOrderTrackPath('/tracking'), false)
    assert.equal(isCrispExcludedRoute(samplePath), true)
    assert.equal(shouldProbeCustomerSessionForCrisp(samplePath), false)
    assert.equal(shouldSetSmsSeedForRequest(samplePath, 'GET'), false)
    assert.equal(isSensitivePrivacyRoute(samplePath), true)
    assert.equal(isPrivateTrackingPage(samplePath), true)
    assert.equal(shouldShowFloatingContact(samplePath), false)
    assert.equal(shouldShowMobileBottomTabBar(samplePath), false)

    const trackedEvents: DispatchedWebEvent[] = []
    const spyAdapter: WebTrackingAdapter = {
      name: 'debug_console',
      isEnabled: () => true,
      track: (ev) => {
        trackedEvents.push(ev)
      },
    }
    setTrackingAdaptersForTests([spyAdapter])
    const writtenCookies: string[] = []
    processDocumentNavigation(
      {
        pathname: samplePath,
        search: '?utm_source=sms&fbclid=fb123',
        referrer: 'https://s.365d4u.com/p/Ab12Cd34',
        origin: 'https://www.365d4u.com',
        cookies: {
          readCookieHeader: () => '',
          writeCookie: (val) => writtenCookies.push(val),
          isSecureContext: () => true,
        },
      },
      createDocumentNavigationState()
    )
    assert.equal(trackedEvents.length, 0)
    assert.equal(writtenCookies.length, 0)
    assert.equal(track({ event_name: 'page_view', properties: { page_path: samplePath } }), null)
    resetTrackingDispatcherForTests()
  })

  it('keeps zero backdrop-blur, backdrop-filter, Crisp UUIDs, or technical jargon in track UI sources', () => {
    const files = [
      'src/app/track/[token]/page.tsx',
      'src/app/track/expired/page.tsx',
      'src/components/track/OrderTrackView.tsx',
      'src/components/track/OrderTrackExpiredView.tsx',
      'src/lib/order-progress-track.ts',
    ]
    const forbiddenCode = new RegExp(
      [
        'backdrop' + '-(blur|filter)',
        '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',
        '\\bcrisp\\b',
      ].join('|'),
      'i'
    )
    for (const rel of files) {
      const content = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.doesNotMatch(content, forbiddenCode, `${rel} must not contain forbidden tokens`)
    }
    const uiFiles = [
      'src/components/track/OrderTrackView.tsx',
      'src/components/track/OrderTrackExpiredView.tsx',
    ]
    const forbiddenJargon = /\b(?:R2|BFF|Cloudflare|Staging|Medusa|Token)\b/
    for (const rel of uiFiles) {
      const content = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.doesNotMatch(content, forbiddenJargon, `${rel} must not expose technical jargon`)
    }
  })
})

describe('Item 514 Step 2: /track/[token] & /track/expired Playwright E2E', () => {
  let medusaServer: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let workspace: string | null = null
  let origin = ''
  let context: BrowserContext | null = null
  let page: Page | null = null
  const resolveCalls: Array<{ token: unknown; publishableKey: string | null; cookie: string | null }> = []

  before(async () => {
    medusaServer = createServer(async (req, res) => {
      const url = req.url || '/'
      const method = req.method || 'GET'
      let raw = ''
      for await (const chunk of req) raw += chunk

      res.setHeader('Content-Type', 'application/json')
      if (url === '/store/track/resolve' && method === 'POST') {
        const parsed = raw ? (JSON.parse(raw) as { token?: unknown }) : {}
        resolveCalls.push({
          token: parsed.token,
          publishableKey: (req.headers['x-publishable-api-key'] as string | undefined) ?? null,
          cookie: (req.headers['cookie'] as string | undefined) ?? null,
        })
        if (parsed.token === ACTIVE_TOKEN) {
          res.writeHead(200).end(JSON.stringify(ACTIVE_ORDER_PAYLOAD))
          return
        }
        if (parsed.token === EMPTY_GALLERIES_TOKEN) {
          res.writeHead(200).end(
            JSON.stringify({
              ...ACTIVE_ORDER_PAYLOAD,
              focus_stage: 'sketch',
              order: {
                ...ACTIVE_ORDER_PAYLOAD.order,
                preview_url: null,
                galleries: [],
              },
            })
          )
          return
        }
        if (parsed.token === EXPIRED_TOKEN) {
          res.writeHead(200).end(JSON.stringify({ status: 'expired' }))
          return
        }
        if (parsed.token === NOT_FOUND_TOKEN) {
          res.writeHead(404).end(JSON.stringify({ status: 'not_found' }))
          return
        }
        res.writeHead(400).end(JSON.stringify({ code: 'INVALID_REQUEST' }))
        return
      }
      res.writeHead(404).end('{}')
    })

    const backend = `http://${HOST}:${await listen(medusaServer)}`
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      APP_ORIGIN: 'https://www.365d4u.com',
      NEXT_PUBLIC_SITE_URL: 'https://www.365d4u.com',
      MEDUSA_BACKEND_URL: backend,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backend,
      MEDUSA_PUBLISHABLE_KEY: 'pk_item514_test',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_item514_test',
    }
    const cli = join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM514_USE_BUILD !== '1') {
      workspace = await mkdtemp(join(WEB_ROOT, '.item514-'))
      cwd = join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(resolve(WEB_ROOT, '../../packages'), join(workspace, 'packages'), 'dir')
      for (const file of ['src', 'public', 'package.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json']) {
        await cp(join(WEB_ROOT, file), join(cwd, file), { recursive: true })
      }
      const build = spawn(process.execPath, [cli, 'build'], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      for (const s of [build.stdout, build.stderr]) s.on('data', (c) => { out += c })
      assert.equal((await once(build, 'close'))[0], 0, out.slice(-4000))
    }

    const probe = createServer()
    const port = await listen(probe)
    origin = `http://${HOST}:${port}`
    await new Promise<void>((r) => probe.close(() => r()))

    nextProc = spawn(process.execPath, [cli, 'start', '-H', HOST, '-p', String(port)], { cwd, env })
    await new Promise<void>((resolveReady, rejectReady) => {
      let out = ''
      const timer = setTimeout(() => rejectReady(new Error(out)), 20000)
      nextProc!.once('exit', () => { clearTimeout(timer); rejectReady(new Error(out)) })
      nextProc!.stderr!.on('data', (d) => { out += d })
      nextProc!.stdout!.on('data', (d) => {
        out += d
        if (out.includes('Ready in')) {
          clearTimeout(timer)
          resolveReady()
        }
      })
    })
    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    if (nextProc?.pid && nextProc.exitCode == null) {
      const done = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      await done
    }
    medusaServer?.closeAllConnections()
    medusaServer?.close()
    if (workspace) await rm(workspace, { recursive: true, force: true })
  })

  beforeEach(async () => {
    resolveCalls.length = 0
    context = await browser!.newContext({
      baseURL: origin,
      hasTouch: true,
      reducedMotion: 'reduce',
      viewport: { width: 390, height: 844 },
    })
    page = await context.newPage()
    page.setDefaultTimeout(7000)
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.hostname === 'img.3654u.top') {
        if (url.pathname.endsWith('.mp4')) {
          return route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.alloc(0) })
        }
        return route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
      }
      if (url.origin !== origin) return route.abort()
      return route.continue()
    })
  })

  afterEach(async () => {
    await context?.close()
    context = null
    page = null
  })

  it('renders active progress page with 6 steps, focused Latest Update gallery, image zoom, video modal, security headers, brand-only OG, zero PII/cookies, and zero overflow on 390x844 & 1280x800', async () => {
    const response = await page!.goto(`/track/${ACTIVE_TOKEN}`, { waitUntil: 'networkidle' })
    assert.ok(response)
    assert.equal(response.status(), 200)

    // Security headers & zero Set-Cookie
    const headers = await response.allHeaders()
    assert.equal(headers['referrer-policy'], 'no-referrer')
    assert.equal(headers['cache-control'], 'private, no-store, max-age=0')
    assert.equal(headers['x-robots-tag'], 'noindex, nofollow')
    assert.equal(headers['x-content-type-options'], 'nosniff')
    assert.equal(headers['set-cookie'], undefined)

    // Verify anonymous backend call
    assert.equal(resolveCalls.length, 1)
    assert.equal(resolveCalls[0]!.token, ACTIVE_TOKEN)
    assert.equal(resolveCalls[0]!.publishableKey, 'pk_item514_test')
    assert.equal(resolveCalls[0]!.cookie, null)

    // Zero browser cookies created
    assert.deepEqual(await context!.cookies(), [])

    // Privacy & generic brand OG metadata
    assert.equal(await page!.title(), ORDER_TRACK_TITLE)
    const meta = await page!.evaluate(() => ({
      robots: document.querySelector('meta[name="robots"]')?.getAttribute('content'),
      referrer: document.querySelector('meta[name="referrer"]')?.getAttribute('content'),
      ogTitle: document.querySelector('meta[property="og:title"]')?.getAttribute('content'),
      ogImage: document.querySelector('meta[property="og:image"]')?.getAttribute('content'),
      ogUrl: document.querySelector('meta[property="og:url"]')?.getAttribute('content'),
      twitterImage: document.querySelector('meta[name="twitter:image"]')?.getAttribute('content'),
    }))
    assert.equal(meta.robots, 'noindex, nofollow')
    assert.equal(meta.referrer, 'no-referrer')
    assert.equal(meta.ogTitle, ORDER_TRACK_TITLE)
    assert.equal(meta.ogImage, DEFAULT_BRAND_OG_IMAGE_URL)
    assert.equal(meta.twitterImage, DEFAULT_BRAND_OG_IMAGE_URL)
    assert.equal(meta.ogTitle?.includes('CD260401001'), false)
    assert.equal(meta.ogUrl?.includes(ACTIVE_TOKEN), false)

    // Header card content
    await page!.getByTestId('track-order-header').waitFor({ state: 'visible' })
    const headerText = await page!.getByTestId('track-order-header').innerText()
    assert.ok(headerText.includes('CUSTOM ORDER PROGRESS'))
    assert.ok(headerText.includes('Making casting mold'))
    assert.ok(headerText.includes('Custom ring'))
    assert.ok(headerText.includes('Order No.'))
    assert.ok(headerText.includes('CD260401001'))

    // 6-step progress stepper
    const steps = await page!.locator('[data-testid="track-progress-stepper"] ol > li').evaluateAll((nodes) =>
      nodes.map((el) => ({
        stage: el.getAttribute('data-stage'),
        state: el.getAttribute('data-state'),
        ariaCurrent: el.getAttribute('aria-current'),
        text: el.textContent?.trim() ?? '',
      }))
    )
    assert.deepEqual(
      steps.map((s) => s.stage),
      ['sketch', 'cad', 'production', 'ready', 'shipping', 'delivered']
    )
    assert.equal(steps[0]!.state, 'completed')
    assert.ok(steps[0]!.text.includes('Sketch') && steps[0]!.text.includes('Dec 1, 2026'))
    assert.equal(steps[1]!.state, 'completed')
    assert.ok(steps[1]!.text.includes('3D Design') && steps[1]!.text.includes('Dec 5, 2026'))
    assert.equal(steps[2]!.state, 'active')
    assert.equal(steps[2]!.ariaCurrent, 'step')
    assert.ok(steps[2]!.text.includes('Production') && steps[2]!.text.includes('Dec 12, 2026'))
    assert.ok(steps[3]!.text.includes('Ready to Ship'))
    assert.ok(steps[4]!.text.includes('Shipping'))
    assert.ok(steps[5]!.text.includes('Delivered'))

    // 4 galleries with focus_stage ('casting') promoted first + Latest Update badge
    const galleryOrder = await page!
      .locator('[data-testid="track-studio-galleries"] [data-gallery-kind]')
      .evaluateAll((nodes) => nodes.map((el) => el.getAttribute('data-gallery-kind')))
    assert.deepEqual(galleryOrder, ['casting', 'sketch', 'cad', 'wax'])
    assert.equal(await page!.getByTestId('track-latest-update-badge').innerText(), 'Latest Update')

    // Click CAD image -> full-screen zoom dialog opens with object-contain image
    await page!.getByRole('button', { name: 'Open 3D Design · 1' }).click()
    const dialog = page!.getByRole('dialog')
    await dialog.waitFor({ state: 'visible' })
    const zoomedImgSrc = await dialog.locator('img').getAttribute('src')
    assert.equal(zoomedImgSrc, 'https://img.3654u.top/track/cad-full.webp')
    await dialog.getByRole('button', { name: 'Close preview' }).click()
    await dialog.waitFor({ state: 'hidden' })

    // Click Silver Mold & Casting video -> video playback modal opens with controls/playsInline/preload="none"
    await page!.getByRole('button', { name: 'Open Silver Mold & Casting · 1' }).click()
    await dialog.waitFor({ state: 'visible' })
    const videoProps = await dialog.locator('video').evaluate((el) => {
      const video = el as HTMLVideoElement
      return {
        src: video.getAttribute('src'),
        controls: video.hasAttribute('controls'),
        playsInline: video.hasAttribute('playsinline'),
        preload: video.getAttribute('preload'),
      }
    })
    assert.deepEqual(videoProps, {
      src: 'https://img.3654u.top/track/casting-1.mp4',
      controls: true,
      playsInline: true,
      preload: 'none',
    })
    await dialog.getByRole('button', { name: 'Close preview' }).click()
    await dialog.waitFor({ state: 'hidden' })

    // Bottom guidance card CTA & concierge support
    const signInCta = page!.getByTestId('track-signin-cta')
    assert.equal(await signInCta.innerText(), 'Sign in with your order email')
    assert.equal(await signInCta.getAttribute('href'), ORDER_TRACK_SIGN_IN_HREF)
    const ctaText = await page!.getByTestId('track-account-cta').innerText()
    assert.ok(ctaText.includes('Need adjustments or have questions?'))
    assert.ok(ctaText.includes('support@365d4u.com'))

    // Mobile 390x844 layout & zero backdrop-filter check
    const mobileAudit = await page!.evaluate(() => {
      const all = Array.from(document.querySelectorAll('main, main *'))
      const hasBlur = all.some((el) => {
        const s = getComputedStyle(el)
        const bf = s.backdropFilter || 'none'
        const wbf = (s as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter || 'none'
        return bf !== 'none' || wbf !== 'none'
      })
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        hasBlur,
      }
    })
    assert.equal(mobileAudit.overflowX, false, 'mobile 390x844 must have zero horizontal overflow')
    assert.equal(mobileAudit.hasBlur, false, 'mobile 390x844 must have zero backdrop-filter')

    // Desktop 1280x800 layout check
    await page!.setViewportSize({ width: 1280, height: 800 })
    const desktopOverflow = await page!.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    )
    assert.equal(desktopOverflow, false, 'desktop 1280x800 must have zero horizontal overflow')
  })

  it('shows gentle empty gallery copy when no studio previews have been uploaded yet', async () => {
    const response = await page!.goto(`/track/${EMPTY_GALLERIES_TOKEN}`, { waitUntil: 'networkidle' })
    assert.equal(response?.status(), 200)
    const emptyText = await page!.getByTestId('track-galleries-empty').innerText()
    assert.equal(
      emptyText.trim(),
      'Studio previews will appear here as each crafting stage completes.'
    )
  })

  it('renders friendly expired view with /account/login CTA for expired, not_found, invalid tokens, and /track/expired', async () => {
    const cases: Array<{ path: string; expectBackendCall: boolean }> = [
      { path: `/track/${EXPIRED_TOKEN}`, expectBackendCall: true },
      { path: `/track/${NOT_FOUND_TOKEN}`, expectBackendCall: true },
      { path: `/track/${INVALID_TOKEN}`, expectBackendCall: false },
      { path: '/track/expired', expectBackendCall: false },
    ]

    for (const tc of cases) {
      resolveCalls.length = 0
      await page!.setViewportSize({ width: 390, height: 844 })
      const response = await page!.goto(tc.path, { waitUntil: 'networkidle' })
      assert.ok(response, `response missing for ${tc.path}`)
      assert.equal(response.status(), 200, `expected 200 for ${tc.path}`)

      const headers = await response.allHeaders()
      assert.equal(headers['referrer-policy'], 'no-referrer')
      assert.equal(headers['cache-control'], 'private, no-store, max-age=0')
      assert.equal(headers['x-robots-tag'], 'noindex, nofollow')
      assert.equal(headers['x-content-type-options'], 'nosniff')
      assert.equal(headers['set-cookie'], undefined)

      assert.equal(
        resolveCalls.length,
        tc.expectBackendCall ? 1 : 0,
        `unexpected backend call count for ${tc.path}`
      )

      const view = page!.getByTestId('track-expired-view')
      await view.waitFor({ state: 'visible' })
      const text = await view.innerText()
      assert.ok(text.includes('This progress link has expired'), `${tc.path}: missing expired heading`)
      assert.ok(text.includes('support@365d4u.com'), `${tc.path}: missing support email`)

      const cta = page!.getByTestId('track-expired-signin-cta')
      assert.equal(await cta.innerText(), 'Sign in with your order email')
      assert.equal(await cta.getAttribute('href'), ORDER_TRACK_SIGN_IN_HREF)

      const mobileOverflow = await page!.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
      assert.equal(mobileOverflow, false, `${tc.path}: mobile 390x844 overflow`)

      await page!.setViewportSize({ width: 1280, height: 800 })
      const desktopOverflow = await page!.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
      assert.equal(desktopOverflow, false, `${tc.path}: desktop 1280x800 overflow`)
    }
  })
})
