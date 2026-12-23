import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as tick } from 'node:timers/promises'
import { DEFAULT_CONTACT_CHANNELS_VIEW } from '../src/lib/contact-channels.ts'
import { mergeArrivalAttribution, parseAttributionV1 } from '../src/lib/attribution.ts'
import { contactCopyListener } from '../src/lib/tracking/contact-copy.ts'
import { readGaIds } from '../src/lib/tracking/ga4.ts'
import {
  buildAnalyticsCspDirectives, buildStoreTrackingEventPayload, buildSyncRequestPayload, captureAttribution,
  CLARITY_CSP_ALLOWLIST, CONTACT_PLACEMENTS, createDocumentNavigationState, createMetaPixelAdapter,
  getAttributionSnapshot, isSensitivePrivacyRoute, mapWebEventToGa4, markCustomerAttributionLoggedOut,
  parseGaSessionIdFromCookie, parseStoreTrackingEvent, processDocumentNavigation, registerProductContext,
  resetAttributionSyncCacheForTests, resetMetaPixelStateForTests, setTrackingAdaptersForTests, trackContact,
  trackingPageUrl, trackChatHistoryAuthClick, trackOpenContactWidget, trackProductInteraction, type DispatchedWebEvent,
} from '../src/lib/tracking/index.ts'

const origin = 'https://www.365d4u.com'
const product = { item_id: 'prod_ring', item_name: 'Gold Ring', page_type: 'product', pricing_mode: 'custom_quote' } as const
const location = { origin, pathname: '/product/ring', search: '', hash: '' }
const env = { NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-5XQ68B4WML' }
const sent: DispatchedWebEvent[] = []
function jar() {
  const values = new Map<string,string>()
  return {
    values,
    isSecureContext: () => true,
    readCookieHeader: () => Array.from(values, ([k,v]) => k + '=' + encodeURIComponent(v)).join('; '),
    writeCookie(cookie: string) {
      const [key, value] = cookie.split(';')[0].split('=')
      if (/Max-Age=0\b/i.test(cookie)) values.delete(key)
      else values.set(key, decodeURIComponent(value))
    },
  }
}

beforeEach(() => {
  location.pathname = '/product/ring'
  location.search = ''
  sent.length = 0
  Object.assign(globalThis, { window: { location }, document: {
    cookie: '', referrer: '', createElement: () => ({}), head: { appendChild() {} },
  } })
  resetAttributionSyncCacheForTests()
  resetMetaPixelStateForTests()
  setTrackingAdaptersForTests([{ name: 'ga4', isEnabled: () => true, track(event) { sent.push(event) } }])
})

test('chat history auth is silent on preview and private routes', () => {
  for (const path of ['/preview/landing', '/account/preview-orders', '/pay/private', '/account/chat-history']) {
    location.pathname = path
    assert.equal(trackChatHistoryAuthClick('google'), null)
  }
  assert.deepEqual(sent, [])
})

test('PDP contact and open inherit through all placements, including the unchanged desktop conversion keys', t => {
  process.env.NEXT_PUBLIC_META_PIXEL_ID = '1'.repeat(16)
  setTrackingAdaptersForTests([createMetaPixelAdapter()])
  const cleanup = registerProductContext(product)
  t.after(cleanup)
  for (const placement of CONTACT_PLACEMENTS) {
    for (const event of [trackOpenContactWidget('widget_open', placement),
      ...(['sms','whatsapp','phone','social'] as const).map(channel => trackContact({ placement, channel }))]) {
      assert.ok(event)
      const wire = parseStoreTrackingEvent(buildStoreTrackingEventPayload(event))
      const ga = mapWebEventToGa4(event)!
      assert.equal(ga.params.placement, placement)
      assert.equal(ga.params.event_id, wire.event_id)
      assert.equal(ga.params.channel ?? ga.params.action, event.metadata.channel ?? event.metadata.action)
      for (const [k,v] of Object.entries(product)) assert.equal(ga.params[k], v)
      assert.equal(wire.metadata.product_id, product.item_id)
      assert.equal(wire.page_url, origin + location.pathname)
    }
  }
  for (const channel of ['sms','whatsapp','phone'] as const) {
    const event = trackContact({ placement:'floating_contact_widget', channel })!
    const pixel = (window as unknown as { fbq: {queue: unknown[][]} }).fbq.queue.at(-1)!
    assert.equal(pixel[1], 'Contact')
    assert.deepEqual(pixel[3], { eventID: buildStoreTrackingEventPayload(event)?.event_id })
    assert.deepEqual(pixel[2], { channel, placement:'floating_contact_widget', content_category:channel,
      content_name:'floating_contact_widget', content_ids:[product.item_id], product_id:product.item_id })
  }
  location.pathname = '/shop'
  assert.equal(trackOpenContactWidget('widget_open')?.metadata.product_id, undefined)
  cleanup()
  location.pathname = '/product/ring'
  assert.equal(trackContact({ channel:'phone', placement:'contact_page' })?.metadata.product_id, undefined)
})

test('copy matches only displayed contacts, never reads form or private selections, and deduplicates', () => {
  let selected = 'unrelated text'
  let editable = false
  let reads = 0
  class Target {
    closest(selector: string) {
      return selector === '[data-contact-placement]' || (editable && selector.includes('input')) ? this : null
    }
    getAttribute() { return 'header_footer' }
  }
  const target = new Target()
  Object.assign(globalThis, { Element: Target })
  Object.assign(window, { getSelection: () => {
    reads++
    return { rangeCount:1, getRangeAt: () => ({commonAncestorContainer:target}), toString: () => selected }
  } })
  const copy = contactCopyListener({ ...DEFAULT_CONTACT_CHANNELS_VIEW, email: {
    address: 'store@example.test', publicLabel:'Email', href:'mailto:store@example.test',
  } })
  const run = () => copy({ target } as unknown as ClipboardEvent)
  run()
  selected = 'store@example.test'
  editable = true
  run()
  editable = false
  for (const path of ['/pay/test','/checkout','/account','/payit/x','/reset-password']) {
    location.pathname = path
    run()
  }
  assert.equal(reads, 1)
  assert.equal(sent.length, 0)
  location.pathname = '/shop'
  run()
  run()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].metadata.channel, 'copy_contact')
  assert.equal(sent[0].metadata.placement, 'header_footer')
  assert.doesNotMatch(JSON.stringify(sent), /store@example|unrelated/)
})

test('page URL strips private keys, secrets, private paths and cross-origin hints', () => {
  location.search = '?utm_adset=studio&token=x&email=buyer@example.test&category=gold&q=unsafe'
  const event = trackOpenContactWidget('widget_open')!
  assert.equal(buildStoreTrackingEventPayload(event)?.page_url, origin+'/product/ring?utm_adset=studio&category=gold')
  assert.equal(trackingPageUrl(origin+'/shop?utm_source='+ 's'.repeat(43)+'&page=1&page=2'), origin+'/shop')
  for (const path of ['/account/login','/pay','/payit/x','/checkout/return','/reset-password/x','/auth/callback',
    '/checkout-extra','/%70ay/x','/shop/%252Fpay','/share-collection/key','/user%40example.com']) {
    location.pathname = path
    assert.equal(buildStoreTrackingEventPayload(event)?.page_url, undefined)
  }
  for (const url of ['http://www.365d4u.com/shop','https://other.test/shop','https://a:b@www.365d4u.com/shop'])
    assert.equal(trackingPageUrl(url, origin), undefined)
})

test('PDP micro events reach only GA4 and gallery fires once per mounted product view', () => {
  const deliveries: string[] = []
  setTrackingAdaptersForTests(['ga4','meta_pixel','first_party_store','zernio_web','debug_console'].map(name => ({
    name, isEnabled: () => true, track(event) { deliveries.push(name); sent.push(event) },
  })))
  const clear = registerProductContext(product)
  trackProductInteraction({ event:'get_price_click' })
  trackProductInteraction({ event:'watch_video_click' })
  for (const action of ['reviews','how-to-start','comments','faq','qa'] as const)
    trackProductInteraction({ event:'pdp_tab_switch',action })
  trackProductInteraction({ event:'pdp_gallery_interact',action:'swipe' })
  trackProductInteraction({ event:'pdp_gallery_interact',action:'zoom' })
  const clearNext = registerProductContext({ ...product, item_id:'variant_next', pricing_mode:'standard' })
  clear()
  trackProductInteraction({ event:'pdp_gallery_interact',action:'zoom' })
  clearNext()
  assert.deepEqual(deliveries, Array(9).fill('ga4'))
  const mapped = sent.map(e => mapWebEventToGa4(e)!)
  assert.deepEqual(mapped.map(e => e.params.action ?? e.name), [
    'get_price_click','watch_video_click','reviews','how-to-start','comments','faq','qa','swipe','zoom',
  ])
  assert.ok(mapped.every(e => e.params.page_type === 'product' && e.params.item_name === product.item_name))
  assert.equal(mapped[0].params.placement, 'pdp_custom_cta')
  assert.equal(mapped.at(-1)?.params.item_id, 'variant_next')
  assert.ok(sent.every(e => !buildStoreTrackingEventPayload(e)))
})

test('GS1 and GS2, adset and revocation apply to session, cart and signed-in customer', () => {
  const cookies = jar()
  const params = new URLSearchParams({ utm_adset:'rings' })
  const { snapshot } = captureAttribution({ pathname:'/shop',search:params.toString(),cookies })
  assert.equal(snapshot.last_touch?.utm_adset, 'rings')
  assert.equal(parseAttributionV1(mergeArrivalAttribution(null,'/shop',params)).last_touch?.utm_adset,'rings')
  cookies.values.set('_ga','GA1.1.123.456')
  for (const raw of ['GS1.1.1234.2.3','GS2.1.s1234$o2$g1','GS2.1.o3$s1234$g1']) {
    cookies.values.set('_ga_5XQ68B4WML',raw)
    for (const [cart,customer] of [['cart',null],[null,'customer'],[null,null]]) {
      const payload = buildSyncRequestPayload(snapshot, cart, customer, { cookies, env })!.payload
      assert.equal(payload.last_touch?.ga_session_id,'1234')
      assert.equal(payload.last_touch?.ga_client_id,'123.456')
    }
  }
  const privateSync = buildSyncRequestPayload(snapshot,null,'customer',{cookies,env,pathname:'/account/login'})
  assert.equal(privateSync?.payload.last_touch?.ga_session_id, undefined)
  assert.equal(privateSync?.payload.last_touch?.ga_client_id, undefined)
  for (const bad of ['GS1.1.0.1','GS2.1.sNaN$o5','GS2.1.s9999999999999999','GS2.1.s123x'])
    assert.equal(parseGaSessionIdFromCookie(bad),undefined)
  markCustomerAttributionLoggedOut(cookies)
  assert.equal(buildSyncRequestPayload(snapshot,null,'customer',{cookies,env})?.payload.last_touch?.ga_session_id,undefined)
})

test('gtag get fills missing IDs once after page_view and never restores a revoked binding', async () => {
  Object.assign(process.env, env)
  for (const revoke of [false,true]) {
    resetAttributionSyncCacheForTests()
    const cookies = jar()
    const sentBodies: Record<string,any>[] = []
    const state = createDocumentNavigationState()
    const input = { pathname:location.pathname, search:'?utm_adset=gold', cookies,
      fetchImpl: (async (_url,init) => {
        const body = JSON.parse(String(init?.body))
        sentBodies.push(body)
        return Response.json({ entity_type:'session',entity_id:body.anonymous_id,source_locked:false })
      }) as typeof fetch }
    const calls: string[] = []
    Object.assign(window,{gtag:(op:string,id:string,field:string,cb:(v:unknown)=>void) => {
      assert.equal(op,'get')
      assert.equal(id,env.NEXT_PUBLIC_GA4_MEASUREMENT_ID)
      calls.push(field)
      cb(field==='client_id' ? '123.456' : 789)
    }})
    processDocumentNavigation(input,state)
    processDocumentNavigation(input,state)
    if (revoke) markCustomerAttributionLoggedOut(cookies)
    await tick()
    assert.equal(sentBodies.length,revoke ? 1 : 2)
    if (!revoke) {
      assert.deepEqual(calls.sort(),['client_id','session_id'])
      assert.equal(sentBodies[1].last_touch.ga_session_id,'789')
      assert.equal(sentBodies[1].last_touch.ga_client_id,'123.456')
      const cart = buildSyncRequestPayload(getAttributionSnapshot(cookies),'cart',null,{cookies,env})
      assert.equal(cart?.payload.last_touch?.ga_session_id,'789')
    }
  }
  assert.deepEqual(await readGaIds('invalid'),{})
})

test('production web build enables Clarity CSP origins and keeps privacy routes excluded', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/deploy-production.yml',import.meta.url),'utf8')
  assert.match(workflow,/working-directory: apps\/web\s+env:[\s\S]*?NEXT_PUBLIC_CLARITY_PROJECT_ID: zxe8g3qxm1/)
  assert.deepEqual(buildAnalyticsCspDirectives({NEXT_PUBLIC_CLARITY_PROJECT_ID:'zxe8g3qxm1'}),CLARITY_CSP_ALLOWLIST)
  for (const path of ['/account/login','/pay/t','/payit/t','/checkout/return']) assert.ok(isSensitivePrivacyRoute(path))
})

test('direct first visit falls back to late cookies when the gtag callback times out', async () => {
  Object.assign(process.env, env)
  Object.assign(window, { gtag: () => {} })
  const cookies = jar()
  const requests: Record<string, any>[] = []
  const state = createDocumentNavigationState()
  const input = { pathname: location.pathname, search: '', cookies,
    fetchImpl: (async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      requests.push(body)
      return Response.json({ entity_type:'session', entity_id:body.anonymous_id, source_locked:false })
    }) as typeof fetch }
  processDocumentNavigation(input, state)
  await tick()
  assert.equal(requests.length, 1)
  cookies.values.set('_ga', 'GA1.1.246.801')
  cookies.values.set('_ga_5XQ68B4WML', 'GS2.1.s1357$o1')
  await new Promise(resolve => setTimeout(resolve, 1350))
  processDocumentNavigation(input, state)
  await tick()
  assert.equal(requests.length, 2)
  assert.equal(requests[1].last_touch.ga_client_id, '246.801')
  assert.equal(requests[1].last_touch.ga_session_id, '1357')
})
