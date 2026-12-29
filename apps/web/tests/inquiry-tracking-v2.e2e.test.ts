import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import path from 'node:path'
import { after, before, describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import {
  parseSiteBehaviorIngestRequest,
  type SiteBehaviorEvent,
} from '../../../packages/contracts/src/inquiry-tracking.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

function readReqBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      data += chunk
    })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

describe('Item 951 Stage 2: Real Chromium Playwright E2E for Site Behavior v2.0 (Cases 01, 05, 09, 10)', () => {
  const host = '127.0.0.1'
  const receivedBehavior: SiteBehaviorEvent[] = []
  const receivedLegacyEvents: Array<Record<string, unknown>> = []

  const medusa = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? '/'
    const pathname = url.split('?', 1)[0] ?? '/'

    if (req.method === 'POST' && pathname === '/store/tracking/behavior') {
      const raw = await readReqBody(req)
      try {
        const parsed = parseSiteBehaviorIngestRequest(JSON.parse(raw))
        receivedBehavior.push(...parsed)
        res
          .writeHead(202, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ accepted: parsed.length }))
      } catch {
        res
          .writeHead(400, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ code: 'INVALID_BEHAVIOR' }))
      }
      return
    }

    if (req.method === 'POST' && pathname === '/store/tracking/events') {
      const raw = await readReqBody(req)
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>
        receivedLegacyEvents.push(parsed)
        res.writeHead(202, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            event_id: String(parsed.event_id ?? 'evt_mock'),
            queued: true,
          })
        )
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 'INVALID' }))
      }
      return
    }

    if (req.method === 'POST' && pathname === '/store/tracking/attribution') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          entity_type: 'session',
          entity_id: 'sess_e2e',
          source_locked: false,
        })
      )
      return
    }

    if (pathname === '/store/legacy' && url.includes('action=homepage_settings')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          data: {
            livestream: {
              enabled: true,
              label: 'Watch Live',
              url: 'https://www.tiktok.com/@365d4u/live',
            },
          },
        })
      )
      return
    }

    if (pathname === '/store/product-categories') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          product_categories: [
            {
              id: 'cat_hc',
              name: 'Custom',
              handle: 'high-custom',
              parent_category_id: null,
              category_children: [
                {
                  id: 'cat_pendant',
                  name: 'Pendant',
                  handle: 'pendant',
                  parent_category_id: 'cat_hc',
                },
              ],
            },
            {
              id: 'cat_pendant',
              name: 'Pendant',
              handle: 'pendant',
              parent_category_id: 'cat_hc',
              parent_category: { id: 'cat_hc', name: 'Custom', handle: 'high-custom' },
            },
          ],
          count: 2,
        })
      )
      return
    }

    if (pathname === '/store/catalog/context') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          region_id: 'reg_e2e_usd',
          sales_channel_id: 'sc_e2e',
          currency_code: 'usd',
        })
      )
      return
    }

    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({}))
  })

  let browser: Browser
  let nextProc: ChildProcess | undefined
  let origin: string

  before(async () => {
    medusa.listen(0, host)
    await once(medusa, 'listening')
    const addr = medusa.address()
    assert.ok(addr && typeof addr !== 'string')
    const backend = `http://${host}:${addr.port}`

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      BUSINESS_ENVIRONMENT: 'test',
      NEXT_PUBLIC_BUSINESS_ENVIRONMENT: 'test',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
      NEXT_TELEMETRY_DISABLED: '1',
      APP_ORIGIN: `http://${host}`,
      NEXT_PUBLIC_SITE_URL: `http://${host}`,
      MEDUSA_BACKEND_URL: backend,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backend,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item951',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item951',
      STOREFRONT_COOKIE_SECRET: 'local-item951-e2e-cookie-secret',
      GOOGLE_OAUTH_CLIENT_ID: '',
      NEXT_PUBLIC_GOOGLE_CLIENT_ID: '',
    }

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    if (!existsSync(path.join(WEB_ROOT, '.next/BUILD_ID'))) {
      await promisify(execFile)(process.execPath, [cli, 'build'], { cwd: WEB_ROOT, env })
    }

    nextProc = spawn(process.execPath, [cli, 'start', '-H', host, '-p', '0'], {
      cwd: WEB_ROOT,
      env,
    })

    origin = await new Promise<string>((resolve, reject) => {
      let log = ''
      const fail = () => {
        clearTimeout(timeout)
        reject(new Error(`Next.js server failed to start:\n${log}`))
      }
      const timeout = setTimeout(fail, 25_000)
      nextProc!.once('error', fail)
      nextProc!.once('exit', fail)
      nextProc!.stderr?.on('data', (chunk) => {
        log += chunk
      })
      nextProc!.stdout?.on('data', (chunk) => {
        log += chunk
        const url = log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
        if (url && log.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(url)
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
    viewport = { width: 1280, height: 800 }
  ): Promise<{ page: Page; gaCalls: unknown[][]; fbqCalls: unknown[][] }> {
    const context = await browser.newContext({ baseURL: origin, viewport })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    const gaCalls: unknown[][] = []
    const fbqCalls: unknown[][] = []
    await page.addInitScript(() => {
      const w = window as unknown as {
        __gaCalls?: unknown[][]
        __fbqCalls?: unknown[][]
        gtag?: (...args: unknown[]) => void
        fbq?: (...args: unknown[]) => void
      }
      w.__gaCalls = []
      w.__fbqCalls = []
      w.gtag = (...args: unknown[]) => {
        w.__gaCalls?.push(args)
      }
      w.fbq = (...args: unknown[]) => {
        w.__fbqCalls?.push(args)
      }
    })
    t.after(async () => {
      await context.close()
    })
    return { page, gaCalls, fbqCalls }
  }

  async function waitForBehavior(
    predicate: (events: SiteBehaviorEvent[]) => boolean,
    timeoutMs = 5_000
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (predicate(receivedBehavior)) return
      await new Promise((r) => setTimeout(r, 80))
    }
    assert.fail(
      `Timed out waiting for behavior events. Collected:\n${JSON.stringify(receivedBehavior, null, 2)}`
    )
  }

  it('Cases 01, 05, 09, 10: verifies /custom365d ad arrival, module_view, livestream vs social vs WhatsApp/SMS, cross-page next_page, zero PII, zero GA4/Meta inquiry_click duplication', async (t) => {
    receivedBehavior.length = 0
    receivedLegacyEvents.length = 0
    const { page } = await openPage(t, { width: 1280, height: 760 })

    // 1. Land on /custom365d from Ad A (20001)
    await page.goto('/custom365d?ad_account_id=10001&ad_id=20001&utm_source=ig&utm_medium=paid&utm_campaign=custom365d', {
      waitUntil: 'domcontentloaded',
    })

    // Wait for initial page_view AND first_screen module_view (>= 1s foreground visibility)
    await waitForBehavior(
      (evs) =>
        evs.some((e) => e.event_name === 'page_view' && e.page_path === '/custom365d') &&
        evs.some((e) => e.event_name === 'module_view' && e.component_id === 'first_screen')
    )

    const initialPageView = receivedBehavior.find(
      (e) => e.event_name === 'page_view' && e.page_path === '/custom365d'
    )!
    assert.equal(initialPageView.landing_page, '/custom365d')
    assert.equal(initialPageView.ad_account_id, '10001')
    assert.equal(initialPageView.ad_id, '20001')
    assert.equal(initialPageView.visit_kind, 'ad')
    assert.equal(initialPageView.sequence, 1)

    // 2. Case 01 + 09: Click livestream widget (StatementVideo), footer Instagram profile, floating contact panel open, then SMS & WhatsApp!
    // Wait for StatementVideo livestream link to render
    const liveAnchor = page.locator('aside[data-statement-video="true"] a[href*="tiktok.com"]').first()
    await liveAnchor.waitFor({ state: 'visible' })
    await liveAnchor.evaluate((el) => {
      el.addEventListener('click', (ev) => ev.preventDefault(), { once: true })
      ;(el as HTMLAnchorElement).click()
    })

    await waitForBehavior((evs) =>
      evs.some((e) => e.event_name === 'contact_other' && e.target_type === 'live_stream')
    )

    // Scroll to footer and click Instagram profile (MUST be social_profile, NEVER direct_chat)
    const igFooterAnchor = page.locator('footer a[href*="instagram.com"]').first()
    await igFooterAnchor.scrollIntoViewIfNeeded()
    await igFooterAnchor.evaluate((el) => {
      el.addEventListener('click', (ev) => ev.preventDefault(), { once: true })
      ;(el as HTMLAnchorElement).click()
    })
    await waitForBehavior((evs) =>
      evs.some(
        (e) =>
          e.event_name === 'contact_other' &&
          e.channel === 'instagram' &&
          e.target_type === 'social_profile'
      )
    )
    // Footer scroll should also trigger site_footer module_view after 1s
    await waitForBehavior((evs) =>
      evs.some((e) => e.event_name === 'module_view' && e.component_id === 'site_footer')
    )

    // Open FloatingContactWidget panel -> contact_other with action='open_panel', target_type='panel_open'
    const floatingTrigger = page.getByTestId('floating-contact-trigger')
    await floatingTrigger.click()
    await waitForBehavior((evs) =>
      evs.some(
        (e) =>
          e.event_name === 'contact_other' &&
          e.action === 'open_panel' &&
          e.target_type === 'panel_open'
      )
    )

    // Click SMS and WhatsApp quick contacts -> inquiry_click with target_type='direct_chat'
    await page.evaluate(() => window.scrollTo(0, 0))
    const smsLink = page.locator('main a[href^="sms:"]').first()
    await smsLink.evaluate((el) => {
      el.addEventListener('click', (ev) => ev.preventDefault(), { once: true })
      ;(el as HTMLAnchorElement).click()
    })
    const waLink = page.locator('main a[href*="wa.me"]').first()
    await waLink.evaluate((el) => {
      el.addEventListener('click', (ev) => ev.preventDefault(), { once: true })
      ;(el as HTMLAnchorElement).click()
    })
    await waitForBehavior(
      (evs) =>
        evs.some((e) => e.event_name === 'inquiry_click' && e.channel === 'sms' && e.target_type === 'direct_chat') &&
        evs.some((e) => e.event_name === 'inquiry_click' && e.channel === 'whatsapp' && e.target_type === 'direct_chat')
    )

    // Verify ONLY SMS and WhatsApp are inquiry_click (2 clicks total; live_stream, social_profile, panel_open are contact_other!)
    const inquiryClicks = receivedBehavior.filter((e) => e.event_name === 'inquiry_click')
    assert.equal(inquiryClicks.length, 2)
    assert.deepEqual(
      inquiryClicks.map((e) => e.channel).sort(),
      ['sms', 'whatsapp']
    )

    // 3. Case 05: Reload /custom365d must NOT emit next_page
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForBehavior(
      (evs) => evs.filter((e) => e.event_name === 'page_view' && e.page_path === '/custom365d').length >= 2
    )
    assert.equal(receivedBehavior.filter((e) => e.event_name === 'next_page').length, 0)

    // 4. Case 05: Navigate cross-page to /contact via SPA link -> emits page_view + next_page ONCE while keeping frozen Ad A!
    const contactLink = page.locator('footer a[href="/contact"]').first()
    await contactLink.scrollIntoViewIfNeeded()
    await contactLink.click()
    await page.waitForURL('**/contact')
    await waitForBehavior(
      (evs) =>
        evs.some((e) => e.event_name === 'page_view' && e.page_path === '/contact') &&
        evs.some((e) => e.event_name === 'next_page' && e.page_path === '/contact')
    )
    const nextPageEv = receivedBehavior.find((e) => e.event_name === 'next_page')!
    assert.equal(nextPageEv.session_id, initialPageView.session_id)
    assert.equal(nextPageEv.landing_page, '/custom365d')
    assert.equal(nextPageEv.page_path, '/contact')
    assert.equal(nextPageEv.ad_account_id, '10001')
    assert.equal(nextPageEv.ad_id, '20001')

    // 5. Case 10: Verify ZERO PII in all behavior payloads AND zero inquiry_click sent to GA4/Meta
    const serialized = JSON.stringify(receivedBehavior)
    assert.doesNotMatch(serialized, /9298727151|6173097363|support@365d4u|https:\/\/|wa\.me|tiktok\.com|instagram\.com/)
    for (const ev of receivedBehavior) {
      assert.equal(ev.environment, 'test')
      assert.equal(ev.session_id, initialPageView.session_id)
    }

    // Sequences must be strictly increasing across the entire visit
    const sequences = receivedBehavior.map((e) => e.sequence!)
    for (let i = 1; i < sequences.length; i++) {
      assert.ok(sequences[i] > sequences[i - 1], `Expected strictly increasing sequences: ${JSON.stringify(sequences)}`)
    }

    // Verify GA4/Meta never received inquiry_click
    const { gaCalls, fbqCalls } = await page.evaluate(() => {
      const w = window as unknown as { __gaCalls?: unknown[][]; __fbqCalls?: unknown[][] }
      return { gaCalls: w.__gaCalls ?? [], fbqCalls: w.__fbqCalls ?? [] }
    })
    assert.equal(
      gaCalls.some((call) => JSON.stringify(call).includes('inquiry_click')),
      false
    )
    assert.equal(
      fbqCalls.some((call) => JSON.stringify(call).includes('inquiry_click')),
      false
    )
    assert.equal(
      receivedLegacyEvents.some((e) => e.event_name === 'inquiry_click'),
      false
    )
  })

  it('Sensitive routes (/sms-consent, /checkout, /pay, /payit, /account) trigger ZERO /api/tracking/behavior requests in Chromium', async (t) => {
    receivedBehavior.length = 0
    const { page } = await openPage(t)

    for (const route of ['/sms-consent', '/checkout', '/pay/test-token', '/payit/test-token', '/account']) {
      await page.goto(route, { waitUntil: 'domcontentloaded' })
      await page.waitForTimeout(1200)
    }

    // Clicking a TrackedContactLink on /sms-consent must also send ZERO behavior events
    await page.goto('/sms-consent', { waitUntil: 'domcontentloaded' })
    const smsConsentLink = page.locator('main a[href^="sms:"], main a[href^="mailto:"]').first()
    if ((await smsConsentLink.count()) > 0) {
      await smsConsentLink.evaluate((el) => {
        el.addEventListener('click', (ev) => ev.preventDefault(), { once: true })
        ;(el as HTMLAnchorElement).click()
      })
      await page.waitForTimeout(400)
    }

    assert.deepEqual(receivedBehavior, [])
  })
})
