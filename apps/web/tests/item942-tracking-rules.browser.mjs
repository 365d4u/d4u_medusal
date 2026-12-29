// Playwright end-to-end acceptance test for Item 942 Stage 2 declarative tracking rules engine.
// Runs against a built `apps/web` (`npm run build` first) on a local ephemeral loopback port.
// Usage: node --test tests/item942-tracking-rules.browser.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_DIR = path.resolve(__dirname, '..')

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function waitForServer(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: 'manual' })
      if (res.status < 500) return
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for Next.js server at ${url}`)
}

const TEST_RULES_CONFIG = {
  version: 9,
  rules_version: 3,
  updated_at: '2026-12-28T00:00:00.000Z',
  environment: 'production',
  channels: {
    ga4: { enabled: true, measurement_id: 'G-TEST942001' },
    google_ads: { enabled: false, conversion_id: null, enhanced_conversions_enabled: false, labels: {} },
    meta: { enabled: true, pixel_id: '123456789012345', advanced_matching_enabled: false },
    pinterest: { enabled: true, tag_id: '2612345678901', enhanced_match_enabled: false },
    tiktok: { enabled: false, pixel_id: null },
    clarity: { enabled: false, project_id: null },
    gtm_restricted: { enabled: false, container_id: null },
  },
  site_verifications: [],
  rules: [
    {
      id: 'rule-process-view',
      enabled: true,
      scope: {
        surfaces: ['web'],
        path_patterns: ['/custom365d', '/custom-jewelry-process'],
      },
      trigger: {
        type: 'view',
        track_id: 'custom_process_section',
        threshold: 0.5,
        min_ms: 3000,
        once_per_page: true,
      },
      emit: {
        event_name: 'process_view',
        targets: ['ga4', 'meta', 'first_party'],
        params: { section: '{{track_id}}', path: '{{page_path}}' },
      },
    },
    {
      id: 'rule-engaged-time',
      enabled: true,
      scope: { surfaces: ['web'] },
      trigger: {
        type: 'dwell',
        seconds: 30,
        once_per_session: true,
      },
      emit: {
        event_name: 'engaged_time',
        targets: ['ga4', 'meta', 'first_party'],
        params: { path: '{{page_path}}' },
      },
    },
    {
      id: 'rule-next-page',
      enabled: true,
      scope: { surfaces: ['web'] },
      trigger: {
        type: 'page_depth',
        min_pages: 2,
        once_per_session: true,
      },
      emit: {
        event_name: 'next_page',
        targets: ['ga4', 'meta', 'first_party'],
        params: { path: '{{page_path}}' },
      },
    },
    {
      id: 'rule-wa-click',
      enabled: true,
      scope: {
        surfaces: ['web'],
        path_patterns: ['/custom365d'],
        ad_match: { utm_campaigns: ['spring_942'], ad_ids: ['ad942'] },
      },
      trigger: {
        type: 'click',
        track_id: 'whatsapp_cta',
        once_per_page: true,
      },
      emit: {
        event_name: 'whatsapp_rule_click',
        targets: ['ga4', 'meta', 'pinterest', 'first_party'],
        params: {
          comp: '{{track_id}}',
          campaign: '{{utm_campaign}}',
          ad: '{{ad_id}}',
        },
      },
    },
  ],
}

test('Playwright E2E: process_view, whatsapp click, 30s engaged_time, next_page, and hard-block on /checkout & /sms-consent', async (t) => {
  const port = await findFreePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const nextBin = path.join(WEB_DIR, 'node_modules', '.bin', 'next')

  const serverProc = spawn(nextBin, ['start', '-H', '127.0.0.1', '-p', String(port)], {
    cwd: WEB_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      APP_ORIGIN: baseUrl,
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
      MEDUSA_BACKEND_URL: 'http://127.0.0.1:9',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  t.after(() => {
    serverProc.kill('SIGTERM')
  })

  await waitForServer(`${baseUrl}/custom365d`)

  const browser = await chromium.launch()
  t.after(async () => {
    await browser.close()
  })

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()

  const firstPartyRuleEvents = []
  let configFetchesOnRestricted = 0

  await page.route('**/*', async (route) => {
    const reqUrl = route.request().url()
    if (
      reqUrl.startsWith('https://www.googletagmanager.com/') ||
      reqUrl.startsWith('https://connect.facebook.net/') ||
      reqUrl.startsWith('https://s.pinimg.com/') ||
      reqUrl.startsWith('https://www.clarity.ms/') ||
      reqUrl.startsWith('https://analytics.tiktok.com/')
    ) {
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' })
    }
    if (reqUrl.startsWith(`${baseUrl}/api/store/tracking/config`)) {
      const ref = route.request().headers()['referer'] || ''
      if (ref.includes('/checkout') || ref.includes('/sms-consent')) {
        configFetchesOnRestricted += 1
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(TEST_RULES_CONFIG),
      })
    }
    if (reqUrl.startsWith(`${baseUrl}/api/tracking/events`) && route.request().method() === 'POST') {
      const body = route.request().postDataJSON()
      if (body && typeof body === 'object' && 'rule_id' in body) {
        firstPartyRuleEvents.push({
          referer: route.request().headers()['referer'] || '',
          body,
        })
      }
      return route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({ event_id: body?.event_id ?? 'evt', queued: true }),
      })
    }
    if (reqUrl.startsWith(`${baseUrl}/api/tracking/attribution`) && route.request().method() === 'POST') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ entity_type: 'session', entity_id: 's1', source_locked: false }),
      })
    }
    return route.continue()
  })

  await page.addInitScript(() => {
    window.__gtagCalls = []
    window.__fbqCalls = []
    window.__pintrkCalls = []
    window.gtag = (...args) => {
      window.__gtagCalls.push(args)
    }
    const fbq = (...args) => {
      window.__fbqCalls.push(args)
    }
    fbq.callMethod = fbq
    fbq.queue = []
    fbq.loaded = true
    fbq.version = '2.0'
    window.fbq = fbq
    window._fbq = fbq
    const pintrk = (...args) => {
      window.__pintrkCalls.push(args)
    }
    pintrk.queue = []
    pintrk.version = '3.0'
    window.pintrk = pintrk
  })

  await page.clock.install()

  // 1. Navigate to /custom365d with ad params
  await page.goto(`${baseUrl}/custom365d?utm_campaign=spring_942&ad_id=ad942`, {
    waitUntil: 'domcontentloaded',
  })
  await page.waitForSelector('[data-track-id="custom_process_section"]')
  await page.waitForSelector('[data-track-id="whatsapp_cta"]')
  // Let async /api/store/tracking/config fetch settle & bind rules
  await page.clock.runFor(500)

  // 2. Module view (process_view: 50% visible for 3s)
  await page.clock.runFor(3_100)

  let snap = await page.evaluate(() => ({
    gtag: window.__gtagCalls.filter((c) => c[0] === 'event').map((c) => ({ name: c[1], params: c[2] })),
    fbq: window.__fbqCalls.filter((c) => c[0] === 'trackCustom' || c[0] === 'track').map((c) => ({
      cmd: c[0], name: c[1], params: c[2], opts: c[3],
    })),
    pintrk: window.__pintrkCalls.filter((c) => c[0] === 'track').map((c) => ({ name: c[1], data: c[2] })),
  }))

  assert.equal(snap.gtag.filter((e) => e.name === 'process_view').length, 1, 'GA4 should receive process_view once')
  assert.equal(snap.fbq.filter((e) => e.cmd === 'trackCustom' && e.name === 'process_view').length, 1, 'Meta should receive trackCustom process_view once')
  assert.equal(firstPartyRuleEvents.filter((e) => e.body.event_name === 'process_view').length, 1, 'first_party should receive process_view once')
  assert.equal(snap.gtag.filter((e) => e.name === 'engaged_time').length, 0, 'engaged_time must not fire before 30s')
  assert.equal(snap.gtag.filter((e) => e.name === 'next_page').length, 0, 'next_page must not fire on first page')

  // 3. Component click (whatsapp_cta) — prevent opening external tab, click twice to assert once_per_page
  await page.evaluate(() => {
    const wa = document.querySelector('[data-track-id="whatsapp_cta"]')
    wa?.addEventListener('click', (e) => e.preventDefault())
  })
  await page.locator('[data-track-id="whatsapp_cta"]').first().click()
  await page.locator('[data-track-id="whatsapp_cta"]').first().click()
  await page.clock.runFor(200)

  snap = await page.evaluate(() => ({
    gtag: window.__gtagCalls.filter((c) => c[0] === 'event').map((c) => ({ name: c[1], params: c[2] })),
    fbq: window.__fbqCalls.filter((c) => c[0] === 'trackCustom' || c[0] === 'track').map((c) => ({
      cmd: c[0], name: c[1], params: c[2], opts: c[3],
    })),
    pintrk: window.__pintrkCalls.filter((c) => c[0] === 'track').map((c) => ({ name: c[1], data: c[2] })),
  }))

  const waGa = snap.gtag.filter((e) => e.name === 'whatsapp_rule_click')
  assert.equal(waGa.length, 1, 'whatsapp_rule_click should fire once (once_per_page)')
  assert.equal(waGa[0].params.campaign, 'spring_942')
  assert.equal(waGa[0].params.ad, 'ad942')
  assert.equal(waGa[0].params.comp, 'whatsapp_cta')
  assert.equal(snap.fbq.filter((e) => e.name === 'whatsapp_rule_click').length, 1)
  assert.equal(snap.pintrk.filter((e) => e.name === 'whatsapp_rule_click').length, 1)
  const waFp = firstPartyRuleEvents.filter((e) => e.body.event_name === 'whatsapp_rule_click')
  assert.equal(waFp.length, 1)
  assert.equal(waFp[0].body.rule_id, 'rule-wa-click')
  assert.equal('metadata' in waFp[0].body, false)
  assert.equal('items' in waFp[0].body, false)

  // 4. Accelerated 30s dwell (engaged_time)
  await page.clock.runFor(28_000)
  snap = await page.evaluate(() => ({
    gtag: window.__gtagCalls.filter((c) => c[0] === 'event').map((c) => ({ name: c[1], params: c[2] })),
    fbq: window.__fbqCalls.filter((c) => c[0] === 'trackCustom' || c[0] === 'track').map((c) => ({
      cmd: c[0], name: c[1], params: c[2], opts: c[3],
    })),
  }))
  assert.equal(snap.gtag.filter((e) => e.name === 'engaged_time').length, 1, 'GA4 should receive engaged_time once at 30s')
  assert.equal(snap.fbq.filter((e) => e.name === 'engaged_time').length, 1, 'Meta should receive engaged_time once at 30s')
  assert.equal(firstPartyRuleEvents.filter((e) => e.body.event_name === 'engaged_time').length, 1, 'first_party should receive engaged_time once at 30s')

  // 5. Same-path query change & real page reload must NOT trigger next_page
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/store/tracking/config')),
    page.goto(`${baseUrl}/custom365d?utm_campaign=spring_942&ad_id=ad942&sort=newest`, {
      waitUntil: 'domcontentloaded',
    }),
  ])
  await page.clock.runFor(500)
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/store/tracking/config')),
    page.reload({ waitUntil: 'domcontentloaded' }),
  ])
  await page.clock.runFor(500)
  assert.equal(firstPartyRuleEvents.filter((e) => e.body.event_name === 'next_page').length, 0, 'query-only change and reload must not trigger next_page')

  // 6. Navigate to a 2nd distinct public page -> triggers next_page ONCE across GA4, Meta, first_party
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/store/tracking/config')),
    page.goto(`${baseUrl}/custom-jewelry-process`, { waitUntil: 'domcontentloaded' }),
  ])
  await page.clock.runFor(500)

  snap = await page.evaluate(() => ({
    gtag: window.__gtagCalls.filter((c) => c[0] === 'event').map((c) => ({ name: c[1], params: c[2] })),
    fbq: window.__fbqCalls.filter((c) => c[0] === 'trackCustom' || c[0] === 'track').map((c) => ({
      cmd: c[0], name: c[1], params: c[2], opts: c[3],
    })),
  }))
  assert.equal(snap.gtag.filter((e) => e.name === 'next_page').length, 1, 'GA4 should receive next_page once on 2nd page')
  assert.equal(snap.fbq.filter((e) => e.name === 'next_page').length, 1, 'Meta should receive next_page once on 2nd page')
  assert.equal(firstPartyRuleEvents.filter((e) => e.body.event_name === 'next_page').length, 1, 'first_party should receive next_page once on 2nd page')

  // 7. Sensitive / restricted pages (/checkout & /sms-consent) must produce ZERO rule events
  for (const sensitivePath of ['/checkout', '/sms-consent']) {
    const beforeFpCount = firstPartyRuleEvents.length
    await page.goto(`${baseUrl}${sensitivePath}`, { waitUntil: 'domcontentloaded' })
    await page.clock.runFor(35_000)
    const sensitiveSnap = await page.evaluate(() => ({
      gtagRuleEvents: window.__gtagCalls.filter((c) => c[0] === 'event' && c[2]?.rule_id),
      fbqRuleEvents: window.__fbqCalls.filter(
        (c) =>
          (c[0] === 'trackCustom' || c[0] === 'track') &&
          typeof c[3]?.eventID === 'string' &&
          c[3].eventID.startsWith('rule_')
      ),
      pintrkRuleEvents: window.__pintrkCalls.filter(
        (c) => c[0] === 'track' && typeof c[2]?.event_id === 'string' && c[2].event_id.startsWith('rule_')
      ),
    }))
    assert.equal(sensitiveSnap.gtagRuleEvents.length, 0, `GA4 must emit 0 rule events on ${sensitivePath}`)
    assert.equal(sensitiveSnap.fbqRuleEvents.length, 0, `Meta must emit 0 rule events on ${sensitivePath}`)
    assert.equal(sensitiveSnap.pintrkRuleEvents.length, 0, `Pinterest must emit 0 rule events on ${sensitivePath}`)
    assert.equal(firstPartyRuleEvents.length, beforeFpCount, `first_party must emit 0 rule events on ${sensitivePath}`)
  }

  assert.equal(configFetchesOnRestricted, 0, 'Must not fetch tracking config from restricted pages')
})
