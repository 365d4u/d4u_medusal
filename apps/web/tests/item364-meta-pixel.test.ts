import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import {
  createFirstPartyStoreAdapter, createMetaPixelAdapter, buildStoreTrackingEventPayload,
  track, trackPageView, trackViewItem, trackSearch, trackAddToCart, trackAddToWishlist,
  trackBeginCheckout, trackAddPaymentInfo, trackConfirmedPurchases, trackNewsletterSignup,
  trackContact, trackLead, mapWebEventToGa4, parseStoreTrackingEvent, setTrackingAdaptersForTests,
  type DispatchedWebEvent,
} from '../src/lib/tracking/index.ts'
import { handleTrackingEventsPost } from '../src/lib/tracking/bff.ts'
import { paymentPixelDocument } from '../src/lib/tracking/meta-payment.ts'

const configured = '1'.repeat(16)
const location = { pathname: '/shop', search: '', hash: '' }
const scripts: {src:string}[] = []
const stored = new Map<string,string>()
const win = {
  location, localStorage: { getItem: (key:string) => stored.get(key), setItem: (k:string,v:string) => stored.set(k,v) },
  fbq: undefined as undefined | {queue: unknown[][]},
}
const doc = { referrer: '', cookie: '', createElement: () => ({}), head: { appendChild: (script:{src:string}) => scripts.push(script) } }

beforeEach(() => {
  process.env.NEXT_PUBLIC_META_PIXEL_ID = configured
  win.fbq = undefined
  Reflect.deleteProperty(win, 'd4uPixel')
  scripts.length = 0
  stored.clear()
  Object.assign(globalThis, { window: win, document: doc })
  setTrackingAdaptersForTests([])
})

test('Pixel stays off without a valid public ID, including SSR and private URLs', () => {
  const pixel = createMetaPixelAdapter()
  Reflect.deleteProperty(globalThis, 'window')
  assert.equal(pixel.isEnabled(), false)
  Object.assign(globalThis, { window: win, document: doc })
  setTrackingAdaptersForTests([pixel])
  for (const id of ['', ' ', '1'.repeat(9), '2'.repeat(21), 'abcd12345678']) {
    process.env.NEXT_PUBLIC_META_PIXEL_ID = id
    assert.equal(pixel.isEnabled(), false)
    trackPageView({ pathname: '/', navigationId: 'disabled' + id })
    assert.equal(paymentPixelDocument().status, 404)
  }
  process.env.NEXT_PUBLIC_META_PIXEL_ID = ' ' + configured + ' '
  assert.equal(pixel.isEnabled(), true)
  for (const pathname of ['/pay/private', '/payit/1/key', '/pay/return', '/pay/callback',
    '/checkout/return', '/checkout/callback', '/reset-password', '/account/login']) {
    location.pathname = pathname
    trackPageView({ pathname, navigationId: pathname })
    trackContact({ channel: 'email', placement: 'header_contact' })
  }
  location.pathname = '/shop'
  location.search = '?q=buyer%40example.test'
  trackSearch({ query: 'buyer@example.test' })
  trackPageView({ pathname: '/shop', navigationId: 'private' })
  location.search = ''
  assert.equal(scripts.length, 0)
  assert.equal(win.fbq, undefined)
})

test('one SDK init, matched eventIDs, public params and GA4-only newsletter', () => {
  const events: DispatchedWebEvent[] = []
  const ga: string[] = []
  setTrackingAdaptersForTests([createMetaPixelAdapter(),
    { name:'observer', isEnabled:()=>true, track(event){events.push(event)} },
    { name:'ga4', isEnabled:()=>true, track(event){ga.push(mapWebEventToGa4(event)?.name ?? '')} },
  ])
  const product = { productId:'prod_1', handle:'ring', title:'Ring', isCustomQuote:false, priceCents:1500 }
  trackPageView({ pathname:'/shop' })
  trackViewItem(product)
  trackSearch({ query:'ring' })
  trackAddToWishlist(product)
  trackAddToCart({ variantId:'variant_1', quantity:2, unitPriceCents:1500 })
  trackBeginCheckout({ cartId:'cart_1', totalCents:3000, items:[{item_id:'variant_1',quantity:2}] })
  trackAddPaymentInfo({ amountCents:3000, currency:'usd' })
  trackContact({ channel:'whatsapp', placement:'pdp_custom_quote', productId:'prod_1', productHandle:'ring' })
  trackLead({ leadType:'product_question', placement:'qa_modal', productId:'prod_1' })
  trackNewsletterSignup()
  assert.equal(ga.at(-1),'newsletter_signup')
  assert.equal(ga[7],'contact')
  assert.equal(mapWebEventToGa4(events[7])?.params.item_id,'prod_1')
  assert.equal(track({ event_name: 'purchase' as 'lead' }),null)
  assert.deepEqual(scripts.map(s=>s.src),['https://connect.facebook.net/en_US/fbevents.js'])
  const q = win.fbq!.queue
  assert.deepEqual(q.filter(x=>x[0]==='init'),[['init',configured]])
  const calls = q.filter(x=>x[0]==='track')
  assert.deepEqual(calls.map(x=>x[1]),['PageView','ViewContent','Search','AddToWishlist','AddToCart',
    'InitiateCheckout','AddPaymentInfo','Contact','Lead'])
  for (const [i,event] of events.entries()) {
    const wire = buildStoreTrackingEventPayload(event)!
    assert.deepEqual(calls[i][3],{eventID:wire.event_id})
    assert.equal(parseStoreTrackingEvent(wire).event_id,event.event_id)
    if ([1,4,5,6].includes(i)) {
      assert.equal(wire.currency,'USD')
      assert.equal(wire.value_cents,i===1 ? 1500 : 3000)
      assert.equal((calls[i][2] as {value:number}).value,wire.value_cents! / 100)
    }
  }
  assert.deepEqual(calls[1][2], { content_ids:['prod_1'], content_type:'product', content_name:'Ring', value:15, currency:'USD' })
  assert.deepEqual(calls[2][2], { search_string:'ring' })
  assert.equal((calls[5][2] as {num_items:number}).num_items,2)
  assert.deepEqual(calls[7][2],{channel:'whatsapp',placement:'pdp_custom_quote',content_name:'pdp_custom_quote',
    content_category:'whatsapp',content_ids:['prod_1'],product_id:'prod_1'})
  assert.equal((calls[8][2] as {content_category:string}).content_category,'product_question')
})

test('confirmed server receipt IDs deduplicate across repeated renders and saved storage', () => {
  const signal = { event_id:'std_pay_pay_1',value_cents:4200,currency:'USD',content_ids:['ring'] }
  stored.set('d4u.purchase.inv_pay_pay_2','1')
  trackConfirmedPurchases([signal, {...signal,event_id:'inv_pay_pay_2'}, {...signal,event_id:'web_1'}, {...signal,value_cents:0}])
  trackConfirmedPurchases([signal])
  assert.deepEqual(win.fbq!.queue.filter(x=>x[1]==='Purchase'),[
    ['track','Purchase',{ value:42,currency:'USD',content_ids:['ring'],content_type:'product' },{eventID:signal.event_id}],
  ])
  assert.equal(stored.get('d4u.purchase.std_pay_pay_1'),'1')
})

test('contact POST survives transport failure via JSON beacon with the same ID, preserving BFF metadata', async () => {
  setTrackingAdaptersForTests([])
  const event = trackContact({ channel:'instagram',placement:'footer_social',productId:'prod_a',productHandle:'ring' })!
  let body = ''
  let beacon!: Blob
  Object.defineProperty(navigator,'sendBeacon',{configurable:true,value:(_url:string,data:Blob)=>{beacon=data;return true}})
  await createFirstPartyStoreAdapter({fetchImpl:async (_url,init)=>{
    assert.equal(init?.keepalive,true)
    body = String(init?.body)
    throw new Error('unload')
  }}).track(event)
  assert.equal(await beacon.text(),body)
  assert.equal(beacon.type,'application/json')
  const origin = 'https://www.365d4u.com'
  const payment = trackAddPaymentInfo({ amountCents:7250,currency:'USD',kind:'invoice' })!
  for (const input of [event,payment]) {
    const request = new Request(origin+'/api/tracking/events',{method:'POST',
      headers:{origin,'content-type':'application/json','x-forwarded-for':'192.0.2.1','user-agent':'Browser'},
      body:JSON.stringify(buildStoreTrackingEventPayload(input))})
    const res = await handleTrackingEventsPost(request,{
      env:{MEDUSA_BACKEND_URL:'http://medusa.local:9000',MEDUSA_PUBLISHABLE_KEY:'pk_local',APP_ORIGIN:origin},
      fetchImpl:async (_url,init)=>{
        const payload = JSON.parse(String(init?.body))
        assert.equal(payload.event_id,input.event_id)
        assert.deepEqual(payload.metadata,input.metadata)
        assert.equal(new Headers(init?.headers).get('user-agent'),'Browser')
        if (input === payment) {
          assert.equal(payload.attribution,undefined)
          assert.equal(payload.value_cents,7250)
          assert.equal(payload.currency,'USD')
        }
        return Response.json({event_id:input.event_id,queued:true},{status:202})
      },
    })
    assert.equal(res.status,202)
  }
})

test('sandboxed payment Pixel can queue value + eventID without reading the parent token or cookies', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const frameHtml = await paymentPixelDocument().text()
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.hostname === 'connect.facebook.net') return route.fulfill({body:'',contentType:'text/javascript'})
      return route.fulfill({contentType:'text/html',body:url.pathname==='/tracking/meta-payment' ? frameHtml :
        '<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" src="/tracking/meta-payment"></iframe>'})
    })
    await page.goto('https://store.test/pay/private-token')
    await page.evaluate(()=>document.querySelector('iframe')!.contentWindow!.postMessage({
      name:'AddPaymentInfo',id:'web_1',params:{value:12,currency:'USD',token:'never-send'},
    },'*'))
    const frame = page.frames()[1]
    await frame.waitForFunction(()=>!!(window as any).fbq,undefined,{timeout:3000})
    const result = await frame.evaluate(()=>{
      let parentReadable = false
      try { parentReadable = Boolean(parent.location.href) } catch {}
      return {parentReadable,referrer:document.referrer,queue:(window as any).fbq.queue.map((x:unknown[])=>Array.from(x))}
    })
    assert.equal(result.parentReadable,false)
    assert.equal(result.referrer,'')
    assert.deepEqual(result.queue.at(-1),['track','AddPaymentInfo',{value:12,currency:'USD'},{eventID:'web_1'}])
    assert.doesNotMatch(JSON.stringify(result),/private-token|never-send/)
  } finally { await browser.close() }
})
