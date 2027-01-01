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
  CONTACT_CHANNELS_API_PATH,
  buildFallbackContactChannelsResponse,
} from '../src/lib/contact-channels.ts'
import {
  DEFAULT_PRIMARY_SMS_CONTACT,
  SMS_PIN_COOKIE_NAME,
  SMS_ROTATION_API_PATH,
  SMS_ROTATION_SESSION_STORAGE_KEY,
  SMS_SEED_COOKIE_NAME,
  buildSmsPinSetCookieHeader,
  extractSmsRotationFromHomepageSettings,
  generateUniformSmsSeed,
  isSmsRotationClientExcludedRoute,
  isValidSmsSeed,
  parsePublicSmsRotationConfig,
  readDocumentCookieValue,
  resolveStickySmsNumber,
  shouldSetSmsSeedForRequest,
  type PublicSmsRotationConfig,
} from '../src/lib/sms-rotation.ts'
import {
  fetchSmsRotationConfig,
  projectHomepageSettings,
} from '../src/lib/storefront-api.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

const THREE_NUMBERS: PublicSmsRotationConfig = {
  enabled: true,
  cookie_days: 30,
  numbers: [
    { id: 'sms_1', phone: '+19298727151', display: '+1 (929) 872-7151' },
    { id: 'sms_2', phone: '+16173097363', display: '+1 (617) 309-7363' },
    { id: 'sms_3', phone: '+12125550199', display: '+1 (212) 555-0199' },
  ],
}

describe('Item 367 Unit: Sticky-Cookie SMS Rotation Resolver, Distribution & Sanitization', () => {
  it('distributes uniformly 1:1:1 across 3 numbers via deterministic seed sweep and crypto seeds', () => {
    const exactCounts = new Map<string, number>()
    for (let seed = 0; seed < 3000; seed++) {
      const resolved = resolveStickySmsNumber({
        config: THREE_NUMBERS,
        pinCookie: null,
        seedCookie: String(seed),
      })
      assert.equal(resolved.isRotated, true)
      assert.equal(resolved.shouldUpdatePin, true)
      assert.equal(resolved.cookieDays, 30)
      assert.equal(resolved.href, `sms:${resolved.phone}`)
      exactCounts.set(resolved.id, (exactCounts.get(resolved.id) ?? 0) + 1)
    }
    assert.equal(exactCounts.get('sms_1'), 1000)
    assert.equal(exactCounts.get('sms_2'), 1000)
    assert.equal(exactCounts.get('sms_3'), 1000)

    const sampleCounts = new Map<string, number>()
    const draws = 9000
    for (let i = 0; i < draws; i++) {
      const seed = generateUniformSmsSeed()
      assert.ok(Number.isInteger(seed) && seed >= 0 && seed < 1_000_000)
      assert.equal(isValidSmsSeed(String(seed)), true)
      const resolved = resolveStickySmsNumber({
        config: THREE_NUMBERS,
        seedCookie: String(seed),
      })
      sampleCounts.set(resolved.id, (sampleCounts.get(resolved.id) ?? 0) + 1)
    }
    for (const id of ['sms_1', 'sms_2', 'sms_3']) {
      const ratio = (sampleCounts.get(id) ?? 0) / draws
      assert.ok(
        ratio > 0.3 && ratio < 0.367,
        `Expected ~33.3% uniform ratio for ${id}, got ${(ratio * 100).toFixed(2)}%`
      )
    }
  })

  it('pins visitors strictly to _d4u_sms_pin across refreshes, additions, and list reordering', () => {
    // Visitor pinned to sms_2 even though seed=0 would select index 0
    const initial = resolveStickySmsNumber({
      config: THREE_NUMBERS,
      pinCookie: 'sms_2',
      seedCookie: '0',
    })
    assert.equal(initial.id, 'sms_2')
    assert.equal(initial.phone, '+16173097363')
    assert.equal(initial.display, '+1 (617) 309-7363')
    assert.equal(initial.href, 'imessage:+16173097363')
    assert.equal(initial.isRotated, true)
    assert.equal(initial.shouldUpdatePin, false)

    // Ops adds a 4th number AND reorders the array -> visitor STILL stays on sms_2!
    const expandedReordered: PublicSmsRotationConfig = {
      enabled: true,
      cookie_days: 45,
      numbers: [
        { id: 'sms_4', phone: '+13105550144', display: '+1 (310) 555-0144' },
        THREE_NUMBERS.numbers[2],
        THREE_NUMBERS.numbers[0],
        THREE_NUMBERS.numbers[1],
      ],
    }
    const afterChange = resolveStickySmsNumber({
      config: expandedReordered,
      pinCookie: 'sms_2',
      seedCookie: '0',
    })
    assert.equal(afterChange.id, 'sms_2')
    assert.equal(afterChange.href, 'imessage:+16173097363')
    assert.equal(afterChange.shouldUpdatePin, false)
    assert.equal(afterChange.cookieDays, 45)
  })

  it('re-pins seamlessly when the previously pinned number is disabled or removed', () => {
    const withoutSms2: PublicSmsRotationConfig = {
      enabled: true,
      cookie_days: 14,
      numbers: [THREE_NUMBERS.numbers[0], THREE_NUMBERS.numbers[2]],
    }
    const reassigned = resolveStickySmsNumber({
      config: withoutSms2,
      pinCookie: 'sms_2',
      seedCookie: '5', // 5 % 2 = 1 -> sms_3
    })
    assert.equal(reassigned.id, 'sms_3')
    assert.equal(reassigned.phone, '+12125550199')
    assert.equal(reassigned.display, '+1 (212) 555-0199')
    assert.equal(reassigned.href, 'imessage:+12125550199')
    assert.equal(reassigned.isRotated, true)
    assert.equal(reassigned.shouldUpdatePin, true)
    assert.equal(reassigned.cookieDays, 14)

    // Falls back to randomIndex when seed cookie is missing/invalid
    const randomFallback = resolveStickySmsNumber({
      config: withoutSms2,
      pinCookie: 'sms_removed',
      seedCookie: 'invalid',
      randomIndex: () => 0,
    })
    assert.equal(randomFallback.id, 'sms_1')
    assert.equal(randomFallback.shouldUpdatePin, true)
  })

  it('falls back cleanly to default primary when config is null, disabled, or empty', () => {
    for (const config of [
      null,
      undefined,
      { enabled: false, cookie_days: 30, numbers: THREE_NUMBERS.numbers },
      { enabled: true, cookie_days: 30, numbers: [] },
    ]) {
      const resolved = resolveStickySmsNumber({
        config,
        pinCookie: 'sms_2',
        seedCookie: '1',
      })
      assert.equal(resolved.id, DEFAULT_PRIMARY_SMS_CONTACT.id)
      assert.equal(resolved.phone, '+19298727151')
      assert.equal(resolved.display, '+1 (929) 872-7151')
      assert.equal(resolved.href, 'imessage:+19298727151')
      assert.equal(resolved.isRotated, false)
      assert.equal(resolved.shouldUpdatePin, false)
    }
  })

  it('sanitizes public configs, strips labels & disabled rows, and integrates with storefront-api', async () => {
    const parsed = parsePublicSmsRotationConfig({
      enabled: true,
      cookie_days: 999,
      numbers: [
        { id: 'sms_1', phone: '+1 (929) 872-7151', label: '内部机1', enabled: true },
        { id: 'sms_2', phone: '+16173097363', label: '已停用', enabled: false },
        { id: 'sms_3', phone: '+19298727151', label: 'Duplicate phone', enabled: true },
        { id: 'sms_4', phone: '+44 7911 123456', display: '+44 7911 123456', label: 'UK', enabled: true },
      ],
    })
    assert.deepEqual(parsed, {
      enabled: true,
      cookie_days: 365,
      numbers: [
        { id: 'sms_1', phone: '+19298727151', display: '+1 (929) 872-7151' },
        { id: 'sms_4', phone: '+447911123456', display: '+44 7911 123456' },
      ],
    })
    assert.equal(JSON.stringify(parsed).includes('内部机1'), false)
    assert.equal(JSON.stringify(parsed).includes('6173097363'), false)

    // projectHomepageSettings exposes smsRotation with zero extra backend calls
    const projected = projectHomepageSettings({
      status: 200,
      data: {
        top_ads: [{ text: 'Free shipping' }],
        sms_rotation: {
          enabled: true,
          cookie_days: 30,
          numbers: [{ id: 'sms_1', phone: '+19298727151', display: '+1 (929) 872-7151' }],
        },
      },
    })
    assert.deepEqual(projected.smsRotation, {
      enabled: true,
      cookie_days: 30,
      numbers: [{ id: 'sms_1', phone: '+19298727151', display: '+1 (929) 872-7151' }],
    })
    assert.equal(projectHomepageSettings({ data: {} }).smsRotation, null)
    assert.equal(
      extractSmsRotationFromHomepageSettings({
        sms_rotation: THREE_NUMBERS,
        data: {},
      }),
      null
    )

    const fetched = await fetchSmsRotationConfig({
      env: {
        MEDUSA_BACKEND_URL: 'http://medusa.local:9000',
        MEDUSA_PUBLISHABLE_KEY: 'pk_test',
      },
      fetchImpl: async () =>
        Response.json({
          status: 200,
          data: { sms_rotation: THREE_NUMBERS },
        }),
    })
    assert.deepEqual(fetched, THREE_NUMBERS)
  })

  it('enforces middleware route guards, cookie parsing/building, and zero backdrop-blur / zero cookies() static guards', () => {
    for (const allowed of [
      ['/', 'GET'],
      ['/shop', 'GET'],
      ['/contact', 'HEAD'],
      ['/custom365d', 'GET'],
      ['/faqs', 'GET'],
      ['/product/cuban-chain', 'GET'],
      ['/product-category/high-custom', 'GET'],
    ] as const) {
      assert.equal(
        shouldSetSmsSeedForRequest(allowed[0], allowed[1]),
        true,
        `Expected ${allowed[1]} ${allowed[0]} to allow seed cookie`
      )
    }

    for (const blocked of [
      ['/', 'POST'],
      ['/shop', 'PUT'],
      ['/_next/static/chunks/main.js', 'GET'],
      ['/api/tracking/events', 'GET'],
      ['/shop/api/sms-rotation', 'GET'],
      ['/account/api/auth/session', 'GET'],
      ['/pay/inv_123.token', 'GET'],
      ['/pay/callback', 'GET'],
      ['/pay/return', 'GET'],
      ['/payit/100/secret', 'GET'],
      ['/checkout', 'GET'],
      ['/checkout/success', 'GET'],
      ['/checkout/callback', 'GET'],
      ['/checkout/return', 'GET'],
      ['/account/checkout-resume', 'GET'],
      ['/tracking/meta-payment', 'GET'],
      ['/favicon.ico', 'GET'],
      ['/robots.txt', 'GET'],
      ['/sitemap.xml', 'GET'],
      ['/images/banner.webp', 'GET'],
    ] as const) {
      assert.equal(
        shouldSetSmsSeedForRequest(blocked[0], blocked[1]),
        false,
        `Expected ${blocked[1]} ${blocked[0]} to skip seed cookie`
      )
    }

    assert.equal(isSmsRotationClientExcludedRoute('/pay/inv_1.abc'), true)
    assert.equal(isSmsRotationClientExcludedRoute('/payit/100/key'), true)
    assert.equal(isSmsRotationClientExcludedRoute('/checkout'), true)
    assert.equal(isSmsRotationClientExcludedRoute('/checkout/success'), true)
    assert.equal(isSmsRotationClientExcludedRoute('/checkout/callback'), true)
    assert.equal(isSmsRotationClientExcludedRoute('/checkout/return'), true)
    assert.equal(isSmsRotationClientExcludedRoute('/account/checkout-resume'), true)
    assert.equal(isSmsRotationClientExcludedRoute('/tracking/meta-payment'), true)
    assert.equal(isSmsRotationClientExcludedRoute('/contact'), false)
    assert.equal(isSmsRotationClientExcludedRoute('/'), false)

    assert.equal(
      readDocumentCookieValue('a=1; _d4u_sms_pin=sms_2; _d4u_sms_seed=42', SMS_PIN_COOKIE_NAME),
      'sms_2'
    )
    assert.equal(
      readDocumentCookieValue('a=1; _d4u_sms_pin=sms_2; _d4u_sms_seed=42', SMS_SEED_COOKIE_NAME),
      '42'
    )
    assert.equal(
      buildSmsPinSetCookieHeader('sms_2', 30, false),
      '_d4u_sms_pin=sms_2; Path=/; Max-Age=2592000; SameSite=Lax'
    )
    assert.equal(
      buildSmsPinSetCookieHeader('sms_2', 30, true),
      '_d4u_sms_pin=sms_2; Path=/; Max-Age=2592000; SameSite=Lax; Secure'
    )

    // Visual & static-SSG source guards
    for (const rel of [
      'components/contact/SmsContactProvider.tsx',
      'components/storefront/ContactChannelMenuPanel.tsx',
      'components/layout/SiteHeader.tsx',
      'app/contact/page.tsx',
      'app/custom365d/page.tsx',
      'app/faqs/page.tsx',
      'app/custom-jewelry-process/page.tsx',
      'app/trade-in-program-for-returning-customers/page.tsx',
    ]) {
      const src = readFileSync(path.join(SRC_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-(?:blur|filter)/i.test(src),
        false,
        `${rel} must not contain backdrop-blur or backdrop-filter`
      )
    }

    for (const rel of [
      'app/layout.tsx',
      'app/contact/page.tsx',
      'app/custom365d/page.tsx',
      'app/faqs/page.tsx',
      'app/custom-jewelry-process/page.tsx',
      'app/trade-in-program-for-returning-customers/page.tsx',
    ]) {
      const src = readFileSync(path.join(SRC_ROOT, rel), 'utf8')
      assert.equal(
        /\bcookies\s*\(|\bheaders\s*\(|force-dynamic/.test(src),
        false,
        `${rel} must stay static SSG (no cookies()/headers()/force-dynamic)`
      )
    }
  })
})

describe('Item 367 E2E: Middleware Seed Cookie, Sticky Rotation, Zero Hydration Errors & Meta Contact Tracking', () => {
  const host = '127.0.0.1'
  let medusa: Server
  let nextProc: ChildProcess | null = null
  let browser: Browser
  let origin = ''
  let upstreamHomepageCalls = 0
  let currentSmsRotation: Record<string, unknown> = {
    enabled: true,
    cookie_days: 30,
    numbers: [
      { id: 'sms_1', phone: '+19298727151', display: '+1 (929) 872-7151', label: '客服1号机', enabled: true },
      { id: 'sms_2', phone: '+16173097363', display: '+1 (617) 309-7363', label: '客服2号机', enabled: true },
      { id: 'sms_3', phone: '+12125550199', display: '+1 (212) 555-0199', label: '客服3号机', enabled: true },
      { id: 'sms_4', phone: '+13105550144', display: '+1 (310) 555-0144', label: '停用4号机', enabled: false },
    ],
  }

  before(async () => {
    assert.ok(
      existsSync(path.join(WEB_ROOT, '.next/BUILD_ID')),
      'Run `npm run build` in apps/web before running Item 367 E2E tests'
    )

    medusa = createServer((req, res) => {
      const url = new URL(req.url || '/', `http://${host}`)
      if (url.pathname === '/store/contact-channels') {
        upstreamHomepageCalls += 1
        const base = buildFallbackContactChannelsResponse()
        const rawNumbers = Array.isArray(currentSmsRotation.numbers)
          ? (currentSmsRotation.numbers as Array<{
              id: string
              phone: string
              display: string
              enabled?: boolean
            }>)
          : []
        const activeNumbers = rawNumbers
          .filter((row) => row.enabled !== false)
          .map(({ id, phone, display }) => ({ id, phone, display }))
        res.writeHead(200, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        res.end(
          JSON.stringify({
            schema_version: 1,
            crisp_enabled: false,
            channels: {
              ...base.channels,
              sms: {
                public_label: 'iMessage / SMS',
                cookie_days: Number(currentSmsRotation.cookie_days) || 30,
                numbers: activeNumbers,
              },
            },
            surfaces: base.surfaces,
            support: base.support,
          })
        )
        return
      }
      if (url.pathname === '/store/legacy' && url.searchParams.get('action') === 'homepage_settings') {
        upstreamHomepageCalls += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            status: 200,
            msg: 'success',
            data: {
              crisp_enabled: false,
              top_ads: [{ text: 'Insured worldwide express shipping' }],
              sms_rotation: currentSmsRotation,
            },
          })
        )
        return
      }
      if (url.pathname === '/store/legacy' && url.searchParams.get('action') === 'top_ads') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ status: 200, data: { top_ads: [] } }))
        return
      }
      if (url.pathname === '/store/legacy' && url.searchParams.get('action') === 'category_tree_all') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify([]))
        return
      }
      if (url.pathname === '/store/legacy' && url.searchParams.get('action') === 'feishu_daily_shipments') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ items: [] }))
        return
      }
      if (url.pathname === '/store/invoices/legacy') {
        const number = url.searchParams.get('number')
        const key = url.searchParams.get('key')
        if (number === '100' && key === 'valid_key') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ token: 'inv_100.ABCDEFGHIJKLMNOPQRSTUVWX' }))
          return
        }
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ message: 'Not found' }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ products: [], items: [], reviews: [] }))
    })
    medusa.listen(0, host)
    await once(medusa, 'listening')
    const medusaAddr = medusa.address()
    assert.ok(medusaAddr && typeof medusaAddr !== 'string')
    const medusaUrl = `http://${host}:${medusaAddr.port}`

    const nextBin = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    nextProc = spawn(process.execPath, [nextBin, 'start', '-H', host, '-p', '0'], {
      cwd: WEB_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: medusaUrl,
        MEDUSA_PUBLISHABLE_KEY: 'pk_item367_test',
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

  it('middleware sets zero-network _d4u_sms_seed, respects HTTPS Secure flag, preserves /payit, and /shop/api/sms-rotation sanitizes output', async () => {
    const callsBefore = upstreamHomepageCalls

    // 1. First GET /contact (static page!) sets _d4u_sms_seed with zero upstream network calls!
    const res1 = await fetch(`${origin}/contact`, { redirect: 'manual' })
    assert.equal(res1.status, 200)
    assert.equal(upstreamHomepageCalls, callsBefore, 'Middleware must NOT make network calls to set seed')
    const setCookies1 = res1.headers.getSetCookie()
    const seedHeader1 = setCookies1.find((c) => c.startsWith(`${SMS_SEED_COOKIE_NAME}=`))
    assert.ok(seedHeader1, 'Expected _d4u_sms_seed Set-Cookie on first GET /contact')
    assert.match(seedHeader1, /^_d4u_sms_seed=\d{1,6};/i)
    assert.match(seedHeader1, /;\s*Path=\//i)
    assert.match(seedHeader1, /;\s*Max-Age=2592000\b/i)
    assert.match(seedHeader1, /;\s*SameSite=Lax\b/i)
    assert.equal(/;\s*Secure\b/i.test(seedHeader1), false)
    assert.equal(/;\s*HttpOnly\b/i.test(seedHeader1), false)

    // 2. Second GET /contact carrying valid _d4u_sms_seed does NOT re-set cookie
    const res2 = await fetch(`${origin}/contact`, {
      headers: { cookie: '_d4u_sms_seed=12345' },
      redirect: 'manual',
    })
    assert.equal(res2.status, 200)
    assert.equal(
      res2.headers.getSetCookie().some((c) => c.startsWith(`${SMS_SEED_COOKIE_NAME}=`)),
      false,
      'Valid existing seed cookie must not be overwritten'
    )

    // 3. Invalid seed cookie gets regenerated, and X-Forwarded-Proto: https adds Secure
    const res3 = await fetch(`${origin}/contact`, {
      headers: {
        cookie: '_d4u_sms_seed=invalid_seed',
        'x-forwarded-proto': 'https',
      },
      redirect: 'manual',
    })
    const seedHeader3 = res3.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${SMS_SEED_COOKIE_NAME}=`))
    assert.ok(seedHeader3)
    assert.match(seedHeader3, /; Secure/i)

    // 4. /payit/:number/:key rewrite still works cleanly and does NOT emit _d4u_sms_seed!
    const payitRes = await fetch(`${origin}/payit/100/valid_key`, { redirect: 'manual' })
    assert.equal(
      payitRes.headers.getSetCookie().some((c) => c.startsWith(`${SMS_SEED_COOKIE_NAME}=`)),
      false,
      '/payit must never set _d4u_sms_seed'
    )
    assert.notEqual(payitRes.status, 500)

    // 5. /shop/api/sms-rotation returns strict no-store headers and strips internal labels & disabled entries
    const apiRes = await fetch(`${origin}${SMS_ROTATION_API_PATH}`)
    assert.equal(apiRes.status, 200)
    assert.equal(apiRes.headers.get('cache-control'), 'no-store, max-age=0')
    assert.equal(apiRes.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(apiRes.headers.getSetCookie().length, 0)
    const apiBody = (await apiRes.json()) as PublicSmsRotationConfig
    assert.deepEqual(apiBody, THREE_NUMBERS)
    assert.equal(JSON.stringify(apiBody).includes('客服'), false)
    assert.equal(JSON.stringify(apiBody).includes('3105550144'), false)
  })

  it('pins rotated SMS number across pages/reloads with 0 hydration errors, re-pins when disabled, and preserves Meta Contact tracking', async (t: TestContext) => {
    const context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    t.after(() => context.close())

    // Pre-seed _d4u_sms_seed=1 so 1 % 3 = 1 -> sms_2 (+1 (617) 309-7363) deterministically
    await context.addCookies([
      {
        name: SMS_SEED_COOKIE_NAME,
        value: '1',
        url: origin,
      },
    ])

    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    const errors: string[] = []
    const trackingPosts: Array<Record<string, unknown>> = []

    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
    })

    // Stub Meta Pixel fbq & intercept first-party tracking posts cleanly
    await page.addInitScript(() => {
      const calls: unknown[][] = []
      ;(window as unknown as Record<string, unknown>).__testFbqCalls = calls
      ;(window as unknown as Record<string, unknown>).fbq = (...args: unknown[]) => {
        calls.push(args)
      }
    })

    let overrideSmsApiResponse: PublicSmsRotationConfig | null = null
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin === origin) {
        if (url.pathname === CONTACT_CHANNELS_API_PATH && overrideSmsApiResponse) {
          const base = buildFallbackContactChannelsResponse()
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'Cache-Control': 'no-store, max-age=0' },
            body: JSON.stringify({
              ...base,
              channels: {
                ...base.channels,
                sms: {
                  public_label: 'iMessage / SMS',
                  cookie_days: overrideSmsApiResponse.cookie_days,
                  numbers: overrideSmsApiResponse.numbers,
                },
              },
            }),
          })
        }
        if (url.pathname === SMS_ROTATION_API_PATH && overrideSmsApiResponse) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(overrideSmsApiResponse),
          })
        }
        if (url.pathname === '/api/tracking/events') {
          try {
            trackingPosts.push(JSON.parse(route.request().postData() || '{}'))
          } catch {
            // ignore
          }
          return route.fulfill({ status: 202, json: { ok: true } })
        }
        if (url.pathname.startsWith('/account/api/')) {
          return route.fulfill({ json: { authenticated: false, cart: null, items: [] } })
        }
        return route.continue()
      }
      return route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
      })
    })

    // 1. Visit /contact -> zero hydration errors, updates to pinned sms_2 (+1 (617) 309-7363), sets _d4u_sms_pin=sms_2
    await page.goto('/contact', { waitUntil: 'networkidle' })
    await page.waitForFunction(() =>
      Boolean(document.querySelector('main a[href="imessage:+16173097363"]'))
    )
    const contactSmsText = await page.locator('main a[href="imessage:+16173097363"]').textContent()
    assert.match(contactSmsText || '', /\+1 \(617\) 309-7363/)

    const cookiesAfterFirstVisit = await context.cookies(origin)
    const pinCookie = cookiesAfterFirstVisit.find((c) => c.name === SMS_PIN_COOKIE_NAME)
    assert.equal(pinCookie?.value, 'sms_2')

    // 2. Open Floating Contact Widget -> shows sms_2 (+1 (617) 309-7363) AND clicking fires Contact tracking!
    await page.getByTestId('floating-contact-trigger').click()
    const widgetSms = page.getByTestId('floating-contact-channel-sms')
    await widgetSms.waitFor()
    assert.equal(await widgetSms.getAttribute('href'), 'imessage:+16173097363')
    assert.match((await widgetSms.textContent()) || '', /\+1 \(617\) 309-7363/)

    // Prevent native imessage: navigation while still letting React's onClick handler fire TrackedContactLink!
    await page.evaluate(() => {
      document.addEventListener(
        'click',
        (event) => {
          const anchor = (event.target as Element | null)?.closest('a[href^="imessage:"]')
          if (anchor) event.preventDefault()
        },
        false
      )
    })
    await widgetSms.click()
    await page.waitForTimeout(150)
    const contactEvent = trackingPosts.find(
      (ev) => ev.event_name === 'contact' && (ev.metadata as Record<string, unknown>)?.channel === 'sms'
    )
    assert.ok(contactEvent, 'Clicking rotated iMessage link must preserve TrackedContactLink contact tracking')

    // 3. Hover Header Contact button -> opens popover and shows rotated sms_2 href!
    await page.locator('header button[aria-label="Contact 365D4U"]').hover()
    await page.locator('header a[href="imessage:+16173097363"]').waitFor()

    // 4. Add a 4th number AND reorder config, clear sessionStorage cache, navigate to /custom365d -> STILL pinned to sms_2!
    overrideSmsApiResponse = {
      enabled: true,
      cookie_days: 30,
      numbers: [
        { id: 'sms_5', phone: '+14155550100', display: '+1 (415) 555-0100' },
        THREE_NUMBERS.numbers[2],
        THREE_NUMBERS.numbers[0],
        THREE_NUMBERS.numbers[1],
      ],
    }
    await page.evaluate((key) => window.sessionStorage.removeItem(key), SMS_ROTATION_SESSION_STORAGE_KEY)
    await page.goto('/custom365d', { waitUntil: 'networkidle' })
    await page.waitForFunction(() =>
      document.querySelectorAll('main a[href="imessage:+16173097363"]').length === 1
    )
    assert.equal(await page.locator('main details').count(), 0)
    const pinned = page.locator('main #contact a[href="imessage:+16173097363"]')
    assert.match((await pinned.textContent()) || '', /\+1 \(617\) 309-7363/)

    // 5. Disable/remove sms_2 from config -> clear sessionStorage cache & reload -> seamlessly re-pins to active number!
    overrideSmsApiResponse = {
      enabled: true,
      cookie_days: 30,
      numbers: [THREE_NUMBERS.numbers[0], THREE_NUMBERS.numbers[2]], // seed=1 -> 1 % 2 = 1 -> sms_3!
    }
    await page.evaluate((key) => window.sessionStorage.removeItem(key), SMS_ROTATION_SESSION_STORAGE_KEY)
    await page.reload({ waitUntil: 'networkidle' })
    await page.waitForFunction(() =>
      document.querySelectorAll('main a[href="imessage:+12125550199"]').length === 1
    )
    const cookiesAfterFailover = await context.cookies(origin)
    assert.equal(
      cookiesAfterFailover.find((c) => c.name === SMS_PIN_COOKIE_NAME)?.value,
      'sms_3',
      'Disabling pinned number must seamlessly re-pin visitor to an active number'
    )

    assert.deepEqual(errors, [], `Expected 0 console/page/hydration errors, got: ${errors.join('; ')}`)
  })
})
