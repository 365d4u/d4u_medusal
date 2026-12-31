// Run after astro build with Node's --experimental-strip-types --import ../web/tests/ts-resolve-hook.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { handleTrackingEventsPost } from '../../web/src/lib/tracking/bff.ts'
import { parseStoreTrackingEvent } from '../../../packages/contracts/src/tracking.ts'

const origin = 'https://www.365d4u.com'
const dist = join(import.meta.dirname, '../dist')
const placement = 'floating_contact_widget'

for (const access of ['guest', 'order_required', 'eligible']) {
  test('Message Us through the LP island, Pixel and tracking BFF for ' + access, async t => {
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
    t.after(() => browser.close())
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    // Serve only local build assets. All API calls, pixels and navigation stay in the fixture.
    await page.route('**/*', route => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/lp/custom-pendant/') return route.fulfill({ path: join(dist, pathname, 'index.html') })
      if (pathname.startsWith('/lp/_astro/')) return route.fulfill({ path: join(dist, pathname) })
      return route.abort()
    })
    await page.addInitScript(access => {
      window.pixels = []
      window.events = []
      window.fbq = (...args) => window.pixels.push(args)
      document.addEventListener('click', e => e.preventDefault(), true)
      window.fetch = async (url, options) => {
        if (url === '/account/api/auth/session') {
          window.probed = true
          return Response.json(access === 'guest' ? { authenticated: false } : {
            authenticated: true, customer: { id: 'example', live_chat_eligible: access === 'eligible' },
          })
        }
        if (url === '/api/tracking/events') window.events.push(JSON.parse(options.body))
        return new Response(null, { status: 204 })
      }
    }, access)
    await page.goto(origin + '/lp/custom-pendant/')
    await page.waitForFunction(() => window.probed)
    const open = () => page.getByTestId('lp-message-us-trigger').click()
    await open()
    await page.getByTestId('lp-message-us-more-options').click()
    await open()
    const chat = page.getByTestId('lp-message-us-channel-live-chat')
    const login = page.getByTestId('lp-message-us-signin-live-chat')
    assert.equal(await login.count(), Number(access === 'guest'))
    assert.equal(await chat.count(), Number(access === 'eligible'))
    if (access === 'guest') await login.click()
    if (access === 'eligible') await chat.click()
    const { events, pixels } = await page.evaluate(() => ({ events: window.events, pixels: window.pixels }))
    const expected = [{ action: 'widget_open' }, { action: 'more_options' }, { action: 'widget_open' }]
    if (access === 'eligible') expected.push({ channel: 'live_chat' })
    assert.equal(events.length, expected.length)
    assert.equal(pixels.length, expected.length)
    for (const [i, fields] of expected.entries()) {
      const event = events[i]
      const metadata = { placement, page_type: 'landing_page', ...fields }
      assert.deepEqual(event.metadata, metadata)
      assert.equal(event.event_name, fields.channel ? 'contact' : 'open_contact_widget')
      assert.deepEqual(pixels[i], [fields.channel ? 'track' : 'trackCustom',
        fields.channel ? 'Contact' : 'OpenContactWidget', metadata, { eventID: event.event_id }])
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
  })
}
