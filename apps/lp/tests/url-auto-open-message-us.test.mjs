// Run after astro build with Node's --experimental-strip-types --import ../web/tests/ts-resolve-hook.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { chromium } from 'playwright'
import {
  cleanLpContactUrlTrigger,
  isLpAutoOpenContactExcludedPath,
  parseLpContactUrlTrigger,
  shouldAutoOpenLpMessageUs,
} from '../src/kit/contact-url-trigger.ts'

const origin = 'https://www.365d4u.com'
const dist = join(import.meta.dirname, '../dist')

test('LP URL trigger pure helpers parse, clean, preserve attribution, and exclude forbidden paths', () => {
  const qRes = parseLpContactUrlTrigger({
    pathname: '/lp/custom-pendant/',
    search: '?contact=1&utm_source=ig_test&fbclid=fb123&gclid=g456&epik=ep789',
    hash: '#reviews',
  })
  assert.equal(qRes.triggered, true)
  assert.equal(
    qRes.cleanedUrl,
    '/lp/custom-pendant/?utm_source=ig_test&fbclid=fb123&gclid=g456&epik=ep789#reviews',
  )

  const hRes = parseLpContactUrlTrigger({
    pathname: '/lp/custom-pendant/',
    search: '?utm_source=ig_test',
    hash: '#open-contact',
  })
  assert.equal(hRes.triggered, true)
  assert.equal(hRes.cleanedUrl, '/lp/custom-pendant/?utm_source=ig_test')

  const bothRes = parseLpContactUrlTrigger({
    pathname: '/lp/custom-pendant/',
    search: '?contact=1&utm_source=ig_test',
    hash: '#OPEN-CONTACT',
  })
  assert.equal(bothRes.triggered, true)
  assert.equal(bothRes.cleanedUrl, '/lp/custom-pendant/?utm_source=ig_test')

  const replaced = []
  cleanLpContactUrlTrigger({
    location: {
      pathname: '/lp/custom-pendant/',
      search: '?contact=1&utm_source=ig_test',
      hash: '',
    },
    history: {
      state: { k: 1 },
      replaceState(state, unused, url) {
        replaced.push({ state, unused, url })
      },
    },
  })
  assert.deepEqual(replaced, [
    { state: { k: 1 }, unused: '', url: '/lp/custom-pendant/?utm_source=ig_test' },
  ])

  for (const excluded of ['/sms-consent', '/lp/_catalog', '/lp/_catalog/', '/_catalog', '/404', '/lp/404']) {
    assert.equal(isLpAutoOpenContactExcludedPath(excluded), true, `Should exclude ${excluded}`)
    assert.equal(
      shouldAutoOpenLpMessageUs({
        floatingEnabled: true,
        slug: 'custom-pendant',
        location: { pathname: excluded, search: '?contact=1', hash: '' },
      }),
      false,
    )
  }

  assert.equal(
    shouldAutoOpenLpMessageUs({
      floatingEnabled: true,
      slug: '_catalog',
      location: { pathname: '/lp/custom-pendant/', search: '?contact=1', hash: '' },
    }),
    false,
  )
  assert.equal(
    shouldAutoOpenLpMessageUs({
      floatingEnabled: false,
      slug: 'custom-pendant',
      location: { pathname: '/lp/custom-pendant/', search: '?contact=1', hash: '' },
    }),
    false,
  )
  assert.equal(
    shouldAutoOpenLpMessageUs({
      floatingEnabled: true,
      slug: 'custom-pendant',
      location: { pathname: '/lp/custom-pendant/', search: '?contact=1', hash: '' },
    }),
    true,
  )
})

test('LP island auto-opens on ?contact=1, cleans URL silently, skips open_contact_widget, and keeps channel + manual tracking', async t => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)

  await page.route('**/*', route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/lp/custom-pendant/') return route.fulfill({ path: join(dist, pathname, 'index.html') })
    if (pathname.startsWith('/lp/_astro/')) return route.fulfill({ path: join(dist, pathname) })
    return route.abort()
  })
  await page.addInitScript(() => {
    window.pixels = []
    window.events = []
    window.fbq = (...args) => window.pixels.push(args)
    document.addEventListener('click', e => e.preventDefault(), true)
    window.fetch = async (url, options) => {
      if (url === '/account/api/auth/session') {
        return Response.json({ authenticated: false })
      }
      if (url === '/api/tracking/events') window.events.push(JSON.parse(options.body))
      return new Response(null, { status: 204 })
    }
  })

  await page.goto(origin + '/lp/custom-pendant/?contact=1&utm_source=ig_test&fbclid=fb123#reviews')
  await page.getByTestId('lp-message-us-panel').waitFor({ state: 'visible' })

  const afterAutoOpen = await page.evaluate(() => ({
    href: window.location.pathname + window.location.search + window.location.hash,
    events: window.events,
    pixels: window.pixels,
  }))
  assert.equal(afterAutoOpen.href, '/lp/custom-pendant/?utm_source=ig_test&fbclid=fb123#reviews')
  assert.equal(afterAutoOpen.events.length, 0, 'Auto-open must skip open_contact_widget')
  assert.equal(afterAutoOpen.pixels.length, 0, 'Auto-open must skip Meta OpenContactWidget')

  // Clicking a channel inside the auto-opened menu still tracks Contact normally
  await page.getByTestId('lp-message-us-channel-whatsapp').click()
  // Panel closes on channel click; manually reopening MUST track open_contact_widget normally
  await page.getByTestId('lp-message-us-trigger').click()
  await page.getByTestId('lp-message-us-panel').waitFor({ state: 'visible' })

  const afterClicks = await page.evaluate(() => ({
    events: window.events,
    pixels: window.pixels,
  }))
  assert.equal(afterClicks.events.length, 2)
  assert.equal(afterClicks.events[0].event_name, 'contact')
  assert.equal(afterClicks.events[0].metadata.channel, 'whatsapp')
  assert.equal(afterClicks.events[1].event_name, 'open_contact_widget')
  assert.equal(afterClicks.events[1].metadata.action, 'widget_open')
  assert.equal(afterClicks.pixels[0][1], 'Contact')
  assert.equal(afterClicks.pixels[1][1], 'OpenContactWidget')
})

test('LP island auto-opens on #open-contact, cleans only hash, and skips open_contact_widget', async t => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)

  await page.route('**/*', route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/lp/custom-pendant/') return route.fulfill({ path: join(dist, pathname, 'index.html') })
    if (pathname.startsWith('/lp/_astro/')) return route.fulfill({ path: join(dist, pathname) })
    return route.abort()
  })
  await page.addInitScript(() => {
    window.events = []
    window.fetch = async (url, options) => {
      if (url === '/account/api/auth/session') return Response.json({ authenticated: false })
      if (url === '/api/tracking/events') window.events.push(JSON.parse(options.body))
      return new Response(null, { status: 204 })
    }
  })

  await page.goto(origin + '/lp/custom-pendant/?utm_source=ig_test#open-contact')
  await page.getByTestId('lp-message-us-panel').waitFor({ state: 'visible' })

  const state = await page.evaluate(() => ({
    href: window.location.pathname + window.location.search + window.location.hash,
    events: window.events,
  }))
  assert.equal(state.href, '/lp/custom-pendant/?utm_source=ig_test')
  assert.equal(state.events.length, 0)
})
