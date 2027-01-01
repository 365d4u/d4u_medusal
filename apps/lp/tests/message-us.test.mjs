// Run after astro build with Node's --experimental-strip-types --import ../web/tests/ts-resolve-hook.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { handleTrackingEventsPost } from '../../web/src/lib/tracking/bff.ts'
import { handleTrackingBehaviorPost } from '../../web/src/lib/tracking/behavior-bff.ts'
import { parseStoreTrackingEvent } from '../../../packages/contracts/src/tracking.ts'
import { parseSiteBehaviorIngestRequest } from '../../../packages/contracts/src/inquiry-tracking.ts'

const origin = 'https://www.365d4u.com'
const dist = join(import.meta.dirname, '../dist')
const placement = 'floating_contact_widget'

const APPLE_MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const IPHONE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const ANDROID_CHROME_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.104 Mobile Safari/537.36'
const WINDOWS_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

async function configureDeviceEmulation(page, device) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setUserAgentOverride', {
    userAgent: device.userAgent,
    platform: device.platform,
    ...(device.userAgentMetadata ? { userAgentMetadata: device.userAgentMetadata } : {}),
  })
  if (typeof device.maxTouchPoints === 'number') {
    await page.addInitScript(points => {
      Object.defineProperty(Navigator.prototype, 'maxTouchPoints', {
        get: () => points,
        configurable: true,
      })
    }, device.maxTouchPoints)
  }
}

for (const access of ['guest', 'order_required', 'eligible']) {
  test('Message Us through the LP island, Pixel, GA4, behavior and tracking BFF for ' + access, async t => {
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
    t.after(() => browser.close())
    const context = await browser.newContext({ userAgent: APPLE_MAC_UA })
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    await configureDeviceEmulation(page, {
      userAgent: APPLE_MAC_UA,
      platform: 'MacIntel',
      userAgentMetadata: {
        platform: 'macOS',
        platformVersion: '15.0.0',
        architecture: 'arm',
        model: '',
        mobile: false,
      },
    })
    // Serve only local build assets. All API calls, pixels and navigation stay in the fixture.
    await page.route('**/*', route => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/lp/custom-pendant/') return route.fulfill({ path: join(dist, pathname, 'index.html') })
      if (pathname.startsWith('/lp/_astro/')) return route.fulfill({ path: join(dist, pathname) })
      return route.abort()
    })
    await page.addInitScript(access => {
      window.pixels = []
      window.ga4 = []
      window.events = []
      window.behaviors = []
      window.fbq = (...args) => window.pixels.push(args)
      window.gtag = (...args) => window.ga4.push(args)
      document.addEventListener('click', e => e.preventDefault(), true)
      window.fetch = async (url, options) => {
        if (url === '/account/api/auth/session') {
          window.probed = true
          return Response.json(access === 'guest' ? { authenticated: false } : {
            authenticated: true, customer: { id: 'example', live_chat_eligible: access === 'eligible' },
          })
        }
        if (url === '/api/tracking/events') window.events.push(JSON.parse(options.body))
        if (url === '/api/tracking/behavior') window.behaviors.push(JSON.parse(options.body))
        return new Response(null, { status: 204 })
      }
    }, access)
    await page.goto(origin + '/lp/custom-pendant/')
    await page.waitForFunction(() => window.probed)
    const open = () => page.getByTestId('lp-message-us-trigger').click()
    await open()

    // Verify iMessage (imessage: protocol, no "iMessage / SMS") and Email (mailto:support@365d4u.com)
    const smsLink = page.getByTestId('lp-message-us-channel-sms')
    assert.equal(await smsLink.getAttribute('href'), 'imessage:+19298727151')
    const smsText = (await smsLink.textContent()) || ''
    assert.match(smsText, /iMessage/)
    assert.doesNotMatch(smsText, /iMessage\s*\/\s*SMS/)
    assert.match(smsText, /\+1 \(929\) 872-7151/)

    const emailLink = page.getByTestId('lp-message-us-channel-email')
    assert.equal(await emailLink.getAttribute('href'), 'mailto:support@365d4u.com')
    const emailText = (await emailLink.textContent()) || ''
    assert.match(emailText, /Email/)
    assert.match(emailText, /support@365d4u\.com/)

    // Click Email, reopen and click iMessage, reopen and click More options, then check auth/guest row
    await emailLink.click()
    await open()
    await page.getByTestId('lp-message-us-channel-sms').click()
    await open()
    await page.getByTestId('lp-message-us-more-options').click()
    await open()
    const chat = page.getByTestId('lp-message-us-channel-live-chat')
    const login = page.getByTestId('lp-message-us-signin-live-chat')
    assert.equal(await login.count(), Number(access === 'guest'))
    assert.equal(await chat.count(), Number(access === 'eligible'))
    if (access === 'guest') await login.click()
    if (access === 'eligible') await chat.click()
    const { events, pixels, ga4, behaviors } = await page.evaluate(() => ({
      events: window.events,
      pixels: window.pixels,
      ga4: window.ga4,
      behaviors: window.behaviors,
    }))
    const expected = [
      { action: 'widget_open' },
      { channel: 'email' },
      { action: 'widget_open' },
      { channel: 'sms' },
      { action: 'widget_open' },
      { action: 'more_options' },
      { action: 'widget_open' },
    ]
    if (access === 'eligible') expected.push({ channel: 'live_chat' })
    assert.equal(events.length, expected.length)
    assert.equal(pixels.length, expected.length)
    assert.equal(ga4.length, expected.length)
    for (const [i, fields] of expected.entries()) {
      const event = events[i]
      const metadata = { placement, page_type: 'landing_page', ...fields }
      assert.deepEqual(event.metadata, metadata)
      assert.equal(event.event_name, fields.channel ? 'contact' : 'open_contact_widget')
      assert.deepEqual(pixels[i], [fields.channel ? 'track' : 'trackCustom',
        fields.channel ? 'Contact' : 'OpenContactWidget', metadata, { eventID: event.event_id }])
      assert.deepEqual(ga4[i], ['event', event.event_name, { event_id: event.event_id, ...metadata }])
      parseStoreTrackingEvent(event)
      const request = new Request(origin + '/api/tracking/events', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(event),
      })
      const response = await handleTrackingEventsPost(request, {
        env: { APP_ORIGIN: origin, MEDUSA_BACKEND_URL: 'http://medusa.local:9000', MEDUSA_PUBLISHABLE_KEY: 'pk_local' },
        fetchImpl: async (_, init) => {
          assert.deepEqual(JSON.parse(init.body).metadata, metadata)
          return Response.json({ event_id: event.event_id, queued: true }, { status: 202 })
        },
      })
      assert.equal(response.status, 202)
    }

    // Verify LP behavior reporting (email -> contact_other/email/email, imessage -> inquiry_click/sms/direct_chat) passes strict BFF & contract validation with zero 400
    assert.ok(behaviors.length >= 2, 'LP must emit behavior payloads for email and iMessage clicks')
    const flattenedBehaviors = behaviors.flatMap(b => b.events ?? [])
    assert.ok(flattenedBehaviors.some(e => e.event_name === 'contact_other' && e.channel === 'email' && e.target_type === 'email'))
    assert.ok(flattenedBehaviors.some(e => e.event_name === 'inquiry_click' && e.channel === 'sms' && e.target_type === 'direct_chat'))
    for (const payload of behaviors) {
      parseSiteBehaviorIngestRequest(payload)
      const bReq = new Request(origin + '/api/tracking/behavior', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(payload),
      })
      const bRes = await handleTrackingBehaviorPost(bReq, {
        env: {
          APP_ORIGIN: origin,
          MEDUSA_BACKEND_URL: 'http://medusa.local:9000',
          MEDUSA_PUBLISHABLE_KEY: 'pk_local',
          BUSINESS_ENVIRONMENT: 'production',
        },
        fetchImpl: async () => Response.json({ accepted: 1 }, { status: 202 }),
      })
      assert.equal(bRes.status, 202)
    }
  })
}

const LP_DEVICE_CASES = [
  {
    name: 'iPhone Safari shows iMessage',
    viewport: { width: 393, height: 852 },
    userAgent: IPHONE_SAFARI_UA,
    platform: 'iPhone',
    maxTouchPoints: 5,
    userAgentMetadata: {
      platform: 'iOS',
      platformVersion: '18.1',
      architecture: '',
      model: 'iPhone',
      mobile: true,
    },
    expectIMessage: true,
  },
  {
    name: 'iPadOS 13+ desktop mode shows iMessage',
    viewport: { width: 1024, height: 768 },
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    platform: 'MacIntel',
    maxTouchPoints: 5,
    expectIMessage: true,
  },
  {
    name: 'Android Chrome hides iMessage and opens with WhatsApp',
    viewport: { width: 393, height: 852 },
    userAgent: ANDROID_CHROME_UA,
    platform: 'Linux armv81',
    maxTouchPoints: 5,
    userAgentMetadata: {
      platform: 'Android',
      platformVersion: '14',
      architecture: '',
      model: 'Pixel 8',
      mobile: true,
    },
    expectIMessage: false,
  },
  {
    name: 'Windows Chrome hides iMessage and opens with WhatsApp',
    viewport: { width: 1440, height: 900 },
    userAgent: WINDOWS_CHROME_UA,
    platform: 'Win32',
    maxTouchPoints: 0,
    userAgentMetadata: {
      platform: 'Windows',
      platformVersion: '15.0.0',
      architecture: 'x86',
      model: '',
      mobile: false,
    },
    expectIMessage: false,
  },
]

for (const tc of LP_DEVICE_CASES) {
  test('Item 1190 LP Message Us Apple device gate: ' + tc.name, async t => {
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
    t.after(() => browser.close())
    const context = await browser.newContext({
      viewport: tc.viewport,
      userAgent: tc.userAgent,
    })
    const page = await context.newPage()
    page.setDefaultTimeout(5000)

    const consoleErrors = []
    const pageErrors = []
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', err => pageErrors.push(String(err)))

    await configureDeviceEmulation(page, tc)
    await page.route('**/*', route => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/lp/custom-pendant/') return route.fulfill({ path: join(dist, pathname, 'index.html') })
      if (pathname.startsWith('/lp/_astro/')) return route.fulfill({ path: join(dist, pathname) })
      return route.abort()
    })
    await page.addInitScript(() => {
      window.fetch = async url => {
        if (url === '/account/api/auth/session') {
          window.probed = true
          return Response.json({ authenticated: false })
        }
        return new Response(null, { status: 204 })
      }
    })

    await page.goto(origin + '/lp/custom-pendant/')
    await page.waitForFunction(() => window.probed)
    await page.getByTestId('lp-message-us-trigger').click()
    await page.getByTestId('lp-message-us-panel').waitFor({ state: 'visible' })

    const smsCount = await page.getByTestId('lp-message-us-channel-sms').count()
    const imessageHrefCount = await page.locator('[data-testid="lp-message-us-panel"] a[href^="imessage:"]').count()
    const channelIds = await page
      .locator('[data-testid="lp-message-us-panel"] a[data-d4u-channel]')
      .evaluateAll(nodes => nodes.map(n => n.getAttribute('data-d4u-channel')))

    if (tc.expectIMessage) {
      assert.equal(smsCount, 1)
      assert.equal(imessageHrefCount, 1)
      assert.equal(await page.getByTestId('lp-message-us-channel-sms').getAttribute('href'), 'imessage:+19298727151')
      assert.deepEqual(channelIds, ['sms', 'whatsapp', 'phone', 'email'])
    } else {
      assert.equal(smsCount, 0)
      assert.equal(imessageHrefCount, 0)
      assert.deepEqual(channelIds, ['whatsapp', 'phone', 'email'])
    }

    // SMS Opt-in & Consent compliance link must remain visible across all devices
    const consentLink = page.locator('[data-testid="lp-message-us-panel"] a[href="/sms-consent"]')
    assert.equal(await consentLink.count(), 1)
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(
      consoleErrors.filter(text => /hydrat|mismatch|react/i.test(text)),
      [],
      'Zero React hydration warnings or errors allowed'
    )
  })
}
