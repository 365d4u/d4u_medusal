import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as checkoutValidation from '../src/lib/checkout-validation.ts'
import { createUseCheckoutValidation } from '../src/components/checkout/useCheckoutValidation.ts'
import {
  createUseAccountEmailPrefill,
  createUseUnifiedCheckoutFlow,
  mergeCheckoutAddressWithDraft,
} from '../src/components/checkout/unified/useUnifiedCheckoutFlow.ts'
import { join } from 'node:path'
import ts from 'typescript'
import { chromium } from 'playwright'
import {
  AID_COOKIE_NAME, ATTR_ISO_COOKIE_NAME, BIND_COOKIE_NAME,
  captureAttribution, createClarityAdapter, createFirstPartyStoreAdapter, createMetaPixelAdapter, buildStoreTrackingEventPayload,
  createDebugConsoleAdapter, hasSensitiveQueryParams, hasSensitiveReferrer,
  markCustomerAttributionLoggedOut, resetAttributionSyncCacheForTests, resetClarityRuntimeForTests,
  resetMetaPixelStateForTests, trackPaymentCardViewed,
  track, trackPageView, trackViewItem, trackSearch, trackAddToCart, trackAddToWishlist,
  trackBeginCheckout, trackAddPaymentInfo, trackConfirmedPurchases, trackNewsletterSignup, trackProductReview,
  trackContact, trackLead, mapWebEventToGa4, parseStoreTrackingEvent, setTrackingAdaptersForTests,
  type DispatchedWebEvent,
} from '../src/lib/tracking/index.ts'
import { handleTrackingEventsPost } from '../src/lib/tracking/bff.ts'
import { paymentPixelDocument } from '../src/lib/tracking/meta-payment.ts'
import { isCombinedCardCaptureReceipt, isPaymentCardReceiptResponse, isSelfServeDepositReceipt, isSingleOrderCaptureReceipt } from '../src/lib/store-api.ts'

const configured = '1'.repeat(16)
const location = { pathname: '/shop', search: '', hash: '' }
const scripts: {src:string; onload?: () => void; onerror?: () => void}[] = []
const stored = new Map<string,string>()
const win = {
  location, localStorage: { getItem: (key:string) => stored.get(key), setItem: (k:string,v:string) => stored.set(k,v) },
  fbq: undefined as undefined | {queue: unknown[][]},
}
const doc = { referrer: '', cookie: '', createElement: () => ({}), head: { appendChild: (script:{src:string}) => scripts.push(script) } }

function finishPublicSdk() {
  const pixel = win.fbq!
  Object.assign(pixel, { callMethod: (...args: unknown[]) => pixel.queue.push(args) })
  scripts.at(-1)!.onload!()
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_META_PIXEL_ID = configured
  resetMetaPixelStateForTests()
  resetAttributionSyncCacheForTests()
  win.fbq = undefined
  Reflect.deleteProperty(win, 'd4uPixel')
  location.pathname = '/shop'
  location.search = ''
  location.hash = ''
  doc.referrer = ''
  doc.cookie = ''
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

test('one SDK init, matched eventIDs, public params and GA4-only newsletter and review events', () => {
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
  trackProductReview({ productId: 'prod_1', pageType: 'pdp_standard', rating: 5, hasMedia: true })
  assert.equal(ga.at(-1),'custom_comment')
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
  assert.equal(stored.size, 1)
  assert.equal(win.fbq!.queue.some(x => x[1] === 'Purchase'), false)
  finishPublicSdk()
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
          assert.match(payload.attribution.anonymous_id,/^[a-f0-9-]{36}$/)
          assert.equal(payload.value_cents,7250)
          assert.equal(payload.currency,'USD')
        }
        return Response.json({event_id:input.event_id,queued:true},{status:202})
      },
    })
    assert.equal(res.status,202)
  }
})

test('invoice and custom submissions use a fresh document UUID only in the first-party request',async t=>{
  const origin = 'https://www.365d4u.com'
  const ids = new Set<string>()
  const debug: unknown[] = [], frames: unknown[] = []
  let cookieReads = 0
  let ready: (e: Partial<MessageEvent>) => void
  Object.assign(win, {addEventListener: (_: string, fn: typeof ready) => { ready = fn }})
  t.after(()=>{Reflect.deleteProperty(win,'addEventListener'); location.pathname='/shop';Object.assign(globalThis,{document:doc})})
  for (const [kind,pathname] of [['invoice','/pay/inv_private'],['invoice','/payit/1/private'],['custom','/pay/private']] as const) {
    const component = kind==='invoice' ? 'InvoiceCheckoutClient' : 'CardCheckoutClient'
    const source = readFileSync(new URL('../src/components/'+component+'.tsx',import.meta.url),'utf8')
    assert.match(source,new RegExp("(?:trackAddPaymentInfo|safeTrackPaymentSubmit)\\?\\.\\(\\{\\s*kind: '"+kind+"'"))
    location.pathname=pathname
    const frame = {sandbox:{add(value:string){assert.equal(value,'allow-scripts')}},isConnected:true,
      contentWindow:{postMessage(message:unknown){frames.push(message)}},src:'',referrerPolicy:'',onload:()=>{}}
    Object.assign(globalThis,{document:{...doc,get cookie(){cookieReads++;return 'should-not-read'},
      createElement:(tag:string)=>{assert.equal(tag,'iframe');return frame},
      body:{appendChild(){ready({origin:'null',source:frame.contentWindow as unknown as Window,
        data:{type:'d4u.meta-payment.ready'}})}}}})
    const sent: string[] = [], credentials: (RequestCredentials | undefined)[] = []
    setTrackingAdaptersForTests([createFirstPartyStoreAdapter({fetchImpl:async (_url,init)=>{
      sent.push(String(init?.body))
      credentials.push(init?.credentials)
      return Response.json({queued:true},{status:202})
    }}),createDebugConsoleAdapter({enabled:true,logger:{debug:(...args:unknown[])=>debug.push(args)}}),createMetaPixelAdapter()])
    const submit = ()=>trackAddPaymentInfo({kind,amountCents:7250,currency:'USD'})!
    const first = submit(), retry = submit()
    assert.deepEqual(first.attribution,{})
    assert.deepEqual(retry.attribution,{})
    assert.notEqual(first.event_id,retry.event_id)
    assert.deepEqual(credentials,['omit','omit'])
    const payload = JSON.parse(sent[0])
    const id = payload.attribution.anonymous_id
    assert.match(id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.equal(ids.has(id),false)
    ids.add(id)
    assert.deepEqual(payload.attribution,{anonymous_id:id})
    assert.deepEqual(JSON.parse(sent[1]).attribution,{anonymous_id:id})
    assert.equal(frame.src,'/tracking/meta-payment')
    assert.equal(frame.referrerPolicy,'no-referrer')
    assert.deepEqual(frames.slice(-2),[first,retry].map(e=>({name:'AddPaymentInfo',id:e.event_id,params:{currency:'USD',value:72.5}})))
    frame.isConnected=false
    trackPaymentCardViewed({kind,cardRef:'PC-2026-01'})
    assert.equal(JSON.parse(sent[2]).attribution,undefined)
    // Random UUIDs can contain "fbc" in their hex digits. Check actual JSON keys.
    assert.doesNotMatch(sent.join(''),/private|cookie|"_?(?:fbp|fbc|fbclid)"\s*:|example\.test/)

    const forwarded: RequestInit[] = []
    const forward = async (attribution:unknown)=>handleTrackingEventsPost(new Request(origin+'/api/tracking/events',{
      method:'POST',headers:{origin,'content-type':'application/json','x-forwarded-for':'192.0.2.1',
        'user-agent':'Browser',cookie:'_d4u_aid=old; _fbp=old; _fbc=old; d4u_cust_at=private; d4u_cust_rt=private',authorization:'Bearer private'},
      body:JSON.stringify({...payload,attribution})}),{
      env:{MEDUSA_BACKEND_URL:'http://medusa.local:9000',MEDUSA_PUBLISHABLE_KEY:'pk_local',APP_ORIGIN:origin},
      fetchImpl:async (_url,init)=>{
        forwarded.push(init!)
        return Response.json({event_id:payload.event_id,queued:true},{status:202})
      }})
    for (const bad of [{anonymous_id:'visitor'},{anonymous_id:'a'.repeat(43)},{anonymous_id:id,email:'buyer@example.test'}])
      assert.equal((await forward(bad)).status,400)
    assert.equal((await forward({anonymous_id:id,last_touch:{fbp:'old',fbclid:'old'},zernio_visitor_id:'old'})).status,202)
    assert.equal(forwarded.length,1)
    assert.deepEqual(JSON.parse(String(forwarded[0].body)).attribution,{anonymous_id:id})
    const headers = new Headers(forwarded[0].headers)
    assert.equal(headers.get('authorization'),null)
    assert.equal(headers.get('cookie'),null)
    assert.equal(headers.get('x-forwarded-for'),'192.0.2.1')
    assert.equal(headers.get('user-agent'),'Browser')
  }
  assert.equal(cookieReads,0)
  assert.equal(stored.size,0)
  assert.equal(scripts.length,0)
  assert.equal(win.fbq,undefined)
  for (const id of ids) assert.ok(!JSON.stringify([frames,debug]).includes(id))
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

test('Item 415 Wave 2: isolated Purchase dedup waits for verified child ACK, releases in-flight on timeout/error for retry, and rejects spoofed ACKs', async (t) => {
  const listeners = new Set<(event: MessageEvent) => void>()
  const sessionStored = new Map<string, string>()
  const posted: Array<{ frameIndex: number; data: Record<string, unknown> }> = []
  const createdFrames: Array<{
    sandbox: { add: (v: string) => void }
    isConnected: boolean
    hidden: boolean
    src: string
    referrerPolicy: string
    onload?: () => void
    onerror?: () => void
    removed: boolean
    remove: () => void
    contentWindow: { postMessage: (data: unknown) => void }
  }> = []

  const payWin = {
    location: { pathname: '/pay/inv_ack_test', search: '', hash: '', origin: 'https://www.365d4u.com' },
    localStorage: {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => { stored.set(k, v) },
    },
    sessionStorage: {
      getItem: (k: string) => sessionStored.get(k) ?? null,
      setItem: (k: string, v: string) => { sessionStored.set(k, v) },
    },
    addEventListener: (type: string, fn: (event: MessageEvent) => void) => {
      if (type === 'message') listeners.add(fn)
    },
    removeEventListener: (type: string, fn: (event: MessageEvent) => void) => {
      if (type === 'message') listeners.delete(fn)
    },
  }
  const dispatchMsg = (event: Partial<MessageEvent>) => {
    for (const fn of [...listeners]) fn(event as MessageEvent)
  }
  const payDoc = {
    referrer: '',
    cookie: '',
    createElement: (tag: string) => {
      assert.equal(tag, 'iframe')
      const idx = createdFrames.length
      const frame = {
        sandbox: { add(v: string) { assert.equal(v, 'allow-scripts') } },
        isConnected: false,
        hidden: false,
        src: '',
        referrerPolicy: '',
        removed: false,
        remove() { frame.removed = true; frame.isConnected = false },
        contentWindow: {
          postMessage(data: unknown) {
            posted.push({ frameIndex: idx, data: data as Record<string, unknown> })
          },
        },
      }
      createdFrames.push(frame)
      return frame
    },
    body: {
      appendChild(node: typeof createdFrames[number]) {
        node.isConnected = true
      },
    },
  }

  Object.assign(globalThis, { window: payWin, document: payDoc })
  t.after(() => {
    resetMetaPixelStateForTests()
    Object.assign(globalThis, { window: win, document: doc })
  })

  const signal = {
    event_id: 'inv_pay_ack_001',
    value_cents: 8500,
    currency: 'USD',
    content_ids: ['SKU-ACK-1'],
    captured_at: '2026-12-21T12:00:00.000Z',
  }

  // 1. Before iframe loads or ACKs: NO premature localStorage/sessionStorage marker, and concurrent duplicate does not mount a second iframe
  trackConfirmedPurchases([signal], true, { ackTimeoutMs: 40 })
  trackConfirmedPurchases([signal], true, { ackTimeoutMs: 40 })
  assert.equal(createdFrames.length, 1)
  assert.equal(stored.get('d4u.purchase.inv_pay_ack_001'), undefined)
  assert.equal(sessionStored.get('d4u.purchase.inv_pay_ack_001'), undefined)
  assert.equal(posted.length, 0)

  // 2. Simulate navigation/blocked iframe timeout -> in-flight released, broken frame torn down, marker NEVER written
  await new Promise((r) => setTimeout(r, 70))
  assert.equal(stored.get('d4u.purchase.inv_pay_ack_001'), undefined)
  assert.equal(createdFrames[0].removed, true)

  // 3. Subsequent retry (e.g. /thank-you or reload) mounts a fresh iframe; frame.onerror releases lock cleanly
  trackConfirmedPurchases([signal], true, { ackTimeoutMs: 200 })
  assert.equal(createdFrames.length, 2)
  createdFrames[1].onerror?.()
  assert.equal(stored.get('d4u.purchase.inv_pay_ack_001'), undefined)
  assert.equal(createdFrames[1].removed, true)

  // 4. Third attempt: child signals ready -> parent sends Purchase with ackId -> spoofed ACKs ignored -> valid ACK persists marker
  trackConfirmedPurchases([signal], true, { ackTimeoutMs: 500 })
  assert.equal(createdFrames.length, 3)
  const activeFrame = createdFrames[2]
  activeFrame.onload?.()
  dispatchMsg({
    source: activeFrame.contentWindow as unknown as MessageEventSource,
    origin: 'https://other.test',
    data: { type: 'd4u.meta-payment.ready' },
  })
  dispatchMsg({
    source: createdFrames[0].contentWindow as unknown as MessageEventSource,
    origin: 'null',
    data: { type: 'd4u.meta-payment.ready' },
  })
  assert.equal(posted.length, 0)
  dispatchMsg({
    source: activeFrame.contentWindow as unknown as MessageEventSource,
    origin: 'null',
    data: { type: 'd4u.meta-payment.ready' },
  })
  activeFrame.onload?.()
  assert.equal(posted.length, 1)
  assert.equal(posted[0].frameIndex, 2)
  assert.equal(posted[0].data.name, 'Purchase')
  assert.equal(posted[0].data.id, 'inv_pay_ack_001')
  const ackId = String(posted[0].data.ackId)
  assert.match(ackId, /^ack_/)

  // Spoofed ACKs (wrong source, wrong ackId, wrong event id) must NEVER persist the marker
  dispatchMsg({
    source: {} as MessageEventSource,
    origin: 'null',
    data: { type: 'd4u.meta-payment.ack', ackId, id: 'inv_pay_ack_001', name: 'Purchase' },
  })
  dispatchMsg({
    source: activeFrame.contentWindow as unknown as MessageEventSource,
    origin: 'null',
    data: { type: 'd4u.meta-payment.ack', ackId: 'ack_wrong', id: 'inv_pay_ack_001', name: 'Purchase' },
  })
  dispatchMsg({
    source: activeFrame.contentWindow as unknown as MessageEventSource,
    origin: 'null',
    data: { type: 'd4u.meta-payment.ack', ackId, id: 'inv_pay_other', name: 'Purchase' },
  })
  assert.equal(stored.get('d4u.purchase.inv_pay_ack_001'), undefined)

  // Verified correlated ACK from frame.contentWindow persists dedup marker and blocks further repeats
  dispatchMsg({
    source: activeFrame.contentWindow as unknown as MessageEventSource,
    origin: 'null',
    data: { type: 'd4u.meta-payment.ack', ackId, id: 'inv_pay_ack_001', name: 'Purchase' },
  })
  assert.equal(stored.get('d4u.purchase.inv_pay_ack_001'), '1')
  trackConfirmedPurchases([signal], true)
  assert.equal(posted.length, 1)

  // 5. Public page (/checkout/success): throwing fbq does NOT persist dedup marker; retry after recovery succeeds with empty content_ids & captured_at
  resetMetaPixelStateForTests()
  Object.assign(globalThis, { window: win, document: doc })
  location.pathname = '/checkout/success'
  win.fbq = Object.assign(() => { throw new Error('blocked') }, { queue: [] as unknown[][] })
  const oversizedSignal = {
    event_id: 'std_pay_empty_ids_1',
    value_cents: 19900,
    currency: 'USD',
    content_ids: [] as string[],
    captured_at: '2026-12-21T14:30:00.000Z',
  }
  trackConfirmedPurchases([oversizedSignal], false)
  assert.equal(stored.get('d4u.purchase.std_pay_empty_ids_1'), undefined)

  win.fbq = undefined
  Reflect.deleteProperty(win, 'd4uPixel')
  trackConfirmedPurchases([oversizedSignal], false)
  assert.equal(stored.get('d4u.purchase.std_pay_empty_ids_1'), undefined)
  finishPublicSdk()
  assert.equal(stored.get('d4u.purchase.std_pay_empty_ids_1'), '1')
  assert.deepEqual(win.fbq!.queue.filter((x) => x[1] === 'Purchase'), [
    ['track', 'Purchase', { currency: 'USD', value: 199, content_ids: [], content_type: 'product' }, { eventID: 'std_pay_empty_ids_1' }],
  ])
})

test('Item 415 Wave 2: real Chromium sandboxed /tracking/meta-payment enforces CSP, signals ready, ACKs Purchase (incl. empty content_ids), and refuses invalid Purchase', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const docRes = paymentPixelDocument()
    const frameHtml = await docRes.text()
    const frameHeaders = Object.fromEntries(docRes.headers.entries())
    assert.equal(frameHeaders['content-security-policy'], "sandbox allow-scripts; frame-ancestors 'self'")
    assert.equal(frameHeaders['referrer-policy'], 'no-referrer')

    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.hostname === 'connect.facebook.net') {
        return route.fulfill({ body: 'fbq.callMethod = function(...args){ fbq.queue.push(args) }', contentType: 'text/javascript' })
      }
      if (url.pathname === '/tracking/meta-payment') {
        return route.fulfill({ status: 200, headers: frameHeaders, body: frameHtml })
      }
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><script>
          window.__events = [];
          window.addEventListener('message', function(e) {
            var iframe = document.querySelector('iframe');
            window.__events.push({
              matchedSource: e.source === iframe.contentWindow,
              origin: e.origin,
              data: e.data
            });
          });
        </script><iframe sandbox="allow-scripts" referrerpolicy="no-referrer" src="/tracking/meta-payment"></iframe>`,
      })
    })

    await page.goto('https://store.test/pay/private-token')
    await page.waitForFunction(() =>
      ((window as unknown as { __events: Array<{ data?: { type?: string } }> }).__events).some(
        (e) => e.data?.type === 'd4u.meta-payment.ready'
      )
    )

    // Send valid Purchase with empty content_ids (oversized checkout) + invalid Purchase (value: 0)
    await page.evaluate(() => {
      const target = document.querySelector('iframe')!.contentWindow!
      target.postMessage({
        name: 'Purchase',
        id: 'cst_pay_tr_valid_1',
        ackId: 'ack_good_1',
        params: { value: 125.5, currency: 'USD', content_ids: [] },
      }, '*')
      target.postMessage({
        name: 'Purchase',
        id: 'cst_pay_tr_zero_0',
        ackId: 'ack_bad_0',
        params: { value: 0, currency: 'USD', content_ids: [] },
      }, '*')
    })

    await page.waitForFunction(() =>
      ((window as unknown as { __events: Array<{ data?: { type?: string } }> }).__events).some(
        (e) => e.data?.type === 'd4u.meta-payment.ack'
      )
    )
    const events = await page.evaluate(
      () => (window as unknown as { __events: Array<{ matchedSource: boolean; origin: string; data: Record<string, unknown> }> }).__events
    )
    const readyEvt = events.find((e) => e.data?.type === 'd4u.meta-payment.ready')
    const ackEvts = events.filter((e) => e.data?.type === 'd4u.meta-payment.ack')
    assert.equal(readyEvt?.matchedSource, true)
    assert.equal(readyEvt?.origin, 'null')
    assert.equal(ackEvts.length, 1)
    assert.equal(ackEvts[0].matchedSource, true)
    assert.equal(ackEvts[0].origin, 'null')
    assert.deepEqual(ackEvts[0].data, {
      type: 'd4u.meta-payment.ack',
      ackId: 'ack_good_1',
      id: 'cst_pay_tr_valid_1',
      name: 'Purchase',
    })

    const frame = page.frames()[1]
    const frameState = await frame.evaluate(() => {
      let parentReadable = false
      try { parentReadable = Boolean(parent.location.href) } catch { /* expected */ }
      return {
        parentReadable,
        referrer: document.referrer,
        queue: (window as unknown as { fbq: { queue: unknown[][] } }).fbq.queue.map((x) => Array.from(x)),
      }
    })
    assert.equal(frameState.parentReadable, false)
    assert.equal(frameState.referrer, '')
    assert.deepEqual(frameState.queue.at(-1), [
      'track',
      'Purchase',
      { currency: 'USD', value: 125.5, content_ids: [], content_type: 'product' },
      { eventID: 'cst_pay_tr_valid_1' },
    ])
  } finally {
    await browser.close()
  }
})

test('Item 415 Wave 2: sensitive-query false-positive fix allows ?fbclid=Ab_12345678901_x while blocking real phone, email, token, and /pay/*', () => {
  // Validated ad/attribution params with 10+ digit substrings must NOT trigger phone PII false positives
  for (const allowedSearch of [
    '?fbclid=Ab_12345678901_x',
    '?gclid=Cj0KCQiA_12345678901_x',
    '?gbraid=0AAAAAD_12345678901',
    '?wbraid=CjkKCQiA_12345678901',
    '?ttclid=E_C_P_12345678901',
    '?msclkid=0123456789abcdef0123456789abcdef',
    '?utm_source=meta&utm_medium=cpc&utm_campaign=bf_12345678901_v2&utm_content=reel_12345678901&utm_term=ring_12345678901&utm_id=120214567890123456',
    '?_gl=1*1a2b3c*_ga*123456789.1767225600&gad_source=1&gad_campaignid=21474836471',
  ]) {
    assert.equal(hasSensitiveQueryParams(allowedSearch), false, `expected allowed query: ${allowedSearch}`)
  }
  assert.equal(hasSensitiveReferrer('https://www.365d4u.com/shop?fbclid=Ab_12345678901_x'), false)

  // Public Pixel AddToCart and Clarity succeed on ?fbclid=Ab_12345678901_x
  const clarityCalls: unknown[][] = []
  const clarityWin = {
    location: { pathname: '/product/ring', search: '?fbclid=Ab_12345678901_x', origin: 'https://www.365d4u.com' },
    clarity: undefined as undefined | ((...args: unknown[]) => void),
  }
  const clarityScripts: unknown[] = []
  const clarityDoc = {
    referrer: 'https://www.365d4u.com/shop?fbclid=Ab_12345678901_x',
    querySelector: () => null,
    createElement: () => ({ setAttribute() {} }),
    head: { appendChild: (s: unknown) => clarityScripts.push(s) },
  } as unknown as Document
  resetClarityRuntimeForTests(clarityWin)

  location.pathname = '/product/ring'
  location.search = '?fbclid=Ab_12345678901_x'
  doc.referrer = 'https://www.365d4u.com/shop?fbclid=Ab_12345678901_x'
  setTrackingAdaptersForTests([
    createMetaPixelAdapter(),
    createClarityAdapter(
      { projectId: 'm9k8p7q6r5' },
      { getWindow: () => clarityWin, getDocument: () => clarityDoc }
    ),
  ])
  trackAddToCart({ variantId: 'var_fbclid_1', productId: 'prod_fbclid_1', quantity: 1, unitPriceCents: 25000 })
  assert.equal(scripts.length, 1)
  assert.deepEqual(win.fbq!.queue.filter((x) => x[1] === 'AddToCart').length, 1)
  assert.equal(clarityScripts.length, 1)
  assert.ok(typeof clarityWin.clarity === 'function')
  assert.equal(clarityCalls.length, 0)

  // Genuine sensitive params, PII inside ad params, and private routes MUST stay 100% blocked for BOTH Pixel & Clarity
  for (const blockedCase of [
    ...['utm_source','utm_content','utm_id','_gl','gclid','fbclid'].flatMap(key =>
      ['13105550192','202-555-0142','%252B1%2520202%2520555%25200142','a%2540b.test',
        'token%253Dsynthetic','A'.repeat(43),'rt_'+'A'.repeat(43),'inv_1.'+'a'.repeat(24),'sk_live_example',
        'secret_token','%25252Fpay%25252Fprivate','%FF'].map(value=>({pathname:'/shop',search:'?'+key+'='+value}))),
    { pathname: '/shop', search: '?fbclid=Ab_12345678901_x&fbclid=evil' },
    { pathname: '/shop', search: '?gclid=good&%67CLID=evil' },
    { pathname: '/shop', search: '?phone=13105550192' },
    { pathname: '/shop', search: '?q=13105550192' },
    { pathname: '/shop', search: '?email=a@b.com' },
    { pathname: '/shop', search: '?token=secret' },
    { pathname: '/shop', search: '?fbclid=Ab_12345678901_x&phone=13105550192' },
    { pathname: '/shop', search: '?fbclid=a@b.com' },
    { pathname: '/shop', search: '?fbclid=sk_live_1234567890123' },
    { pathname: '/shop', search: '?utm_term=202-555-0142' },
    { pathname: '/shop', search: '?utm_content=%2Fpay%2Fsecret' },
    { pathname: '/pay/secret_tok', search: '' },
    { pathname: '/payit/1/secret_key', search: '' },
    { pathname: '/account/login', search: '' },
    { pathname: '/share-collection', search: '' },
    { pathname: '/checkout/return', search: '' },
  ]) {
    win.fbq = undefined
    Reflect.deleteProperty(win, 'd4uPixel')
    scripts.length = 0
    doc.referrer = ''
    location.pathname = blockedCase.pathname
    location.search = blockedCase.search

    const blockedClarityWin = {
      location: { pathname: blockedCase.pathname, search: blockedCase.search, origin: 'https://www.365d4u.com' },
      clarity: undefined as undefined | ((...args: unknown[]) => void),
    }
    const blockedClarityScripts: unknown[] = []
    const blockedClarityDoc = {
      referrer: '',
      querySelector: () => null,
      createElement: () => ({ setAttribute() {} }),
      head: { appendChild: (s: unknown) => blockedClarityScripts.push(s) },
    } as unknown as Document
    resetClarityRuntimeForTests(blockedClarityWin)

    setTrackingAdaptersForTests([
      createMetaPixelAdapter(),
      createClarityAdapter(
        { projectId: 'm9k8p7q6r5' },
        { getWindow: () => blockedClarityWin, getDocument: () => blockedClarityDoc }
      ),
    ])
    trackAddToCart({ variantId: 'var_blocked', productId: 'prod_blocked', quantity: 1, unitPriceCents: 1000 })
    assert.equal(scripts.length, 0, `Meta Pixel MUST stay blocked on ${blockedCase.pathname}${blockedCase.search}`)
    assert.equal(win.fbq, undefined, `fbq MUST stay undefined on ${blockedCase.pathname}${blockedCase.search}`)
    assert.equal(blockedClarityScripts.length, 0, `Clarity MUST stay blocked on ${blockedCase.pathname}${blockedCase.search}`)
    assert.equal(blockedClarityWin.clarity, undefined, `window.clarity MUST stay undefined on ${blockedCase.pathname}${blockedCase.search}`)
  }
})

test('Item 415 Wave 2: anonymous Contact and allowed Store events supply document-local UUIDv4 fallback without writing cookies or reviving revoked IDs', async (t) => {
  const uuidV4Re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  let cookieWrites = 0
  const makeDoc = (cookieHeader: string | (() => string)) => ({
    referrer: '',
    get cookie() {
      return typeof cookieHeader === 'function' ? cookieHeader() : cookieHeader
    },
    set cookie(_v: string) {
      cookieWrites += 1
    },
    createElement: () => ({}),
    head: { appendChild() {} },
  })

  t.after(() => {
    resetAttributionSyncCacheForTests()
    Object.assign(globalThis, { window: win, document: doc })
  })

  // 1. Private-page first entry (/account/login, 0 cookies, not revoked) -> stable document-local UUIDv4, 0 cookie writes
  location.pathname = '/account/login'
  const loginDoc1 = makeDoc('')
  Object.assign(globalThis, { window: win, document: loginDoc1 })
  const c1 = trackContact({ channel: 'email', placement: 'login_help' }, { attributionSnapshot: {} })!
  const c2 = trackContact({ channel: 'whatsapp', placement: 'login_help' }, { attributionSnapshot: {} })!
  const wire1 = buildStoreTrackingEventPayload(c1)!
  const wire2 = buildStoreTrackingEventPayload(c2)!
  assert.match(wire1.attribution?.anonymous_id ?? '', uuidV4Re)
  assert.equal(wire2.attribution?.anonymous_id, wire1.attribution?.anonymous_id)
  assert.equal(cookieWrites, 0)
  assert.equal(parseStoreTrackingEvent(wire1).attribution.anonymous_id, wire1.attribution?.anonymous_id)

  // New document (e.g. /checkout/success first entry) gets a distinct document-local UUIDv4
  location.pathname = '/checkout/success'
  const successDoc = makeDoc('')
  Object.assign(globalThis, { window: win, document: successDoc })
  const c3 = trackContact({ channel: 'email', placement: 'checkout_help' }, { attributionSnapshot: {} })!
  const wire3 = buildStoreTrackingEventPayload(c3)!
  assert.match(wire3.attribution?.anonymous_id ?? '', uuidV4Re)
  assert.notEqual(wire3.attribution?.anonymous_id, wire1.attribution?.anonymous_id)
  assert.equal(cookieWrites, 0)

  // 2. Cookie-restricted browser (document.cookie throws): contact, add_to_cart, begin_checkout, add_payment_info, lead all get UUIDv4
  location.pathname = '/shop'
  const throwingDoc = makeDoc(() => { throw new Error('SecurityError') })
  Object.assign(globalThis, { window: win, document: throwingDoc })
  const fallbackEvents = [
    trackContact({ channel: 'email', placement: 'footer_contact' }, { attributionSnapshot: {} })!,
    trackAddToCart({ variantId: 'var_fb_1', quantity: 1, unitPriceCents: 1000 }, { attributionSnapshot: {} })!,
    trackBeginCheckout({ cartId: 'cart_fb_1', items: [{ item_id: 'var_fb_1', quantity: 1 }], totalCents: 1000 }, { attributionSnapshot: {} })!,
    trackAddPaymentInfo({ amountCents: 1000, currency: 'USD' }, { attributionSnapshot: {} })!,
    trackLead({ leadType: 'product_question', placement: 'qa_modal' }, { attributionSnapshot: {} })!,
  ]
  const fallbackId = buildStoreTrackingEventPayload(fallbackEvents[0])?.attribution?.anonymous_id
  assert.match(fallbackId ?? '', uuidV4Re)
  for (const ev of fallbackEvents) {
    assert.equal(buildStoreTrackingEventPayload(ev)?.attribution?.anonymous_id, fallbackId)
  }

  // A same-document logout and new campaign may occur with no intervening
  // tracking event. A cookie-restricted browser must discard the old UUID.
  markCustomerAttributionLoggedOut()
  captureAttribution({ pathname: '/shop', search: '?utm_source=after_logout' })
  const nextId = buildStoreTrackingEventPayload(fallbackEvents[0])?.attribution?.anonymous_id
  assert.match(nextId ?? '', uuidV4Re)
  assert.notEqual(nextId, fallbackId)
  assert.equal(buildStoreTrackingEventPayload({
    ...fallbackEvents[0], attribution: { anonymous_id: fallbackId },
  })?.attribution, undefined)

  // 3. Revoked/post-logout state MUST NEVER revive an old ID or emit a fallback ID
  location.pathname = '/shop'
  const revokedDoc = makeDoc(`${AID_COOKIE_NAME}=old_customer_aid_123; ${ATTR_ISO_COOKIE_NAME}=1`)
  Object.assign(globalThis, { window: win, document: revokedDoc })
  const revokedContact = trackContact({ channel: 'email', placement: 'footer_contact' }, { attributionSnapshot: {} })!
  assert.equal(buildStoreTrackingEventPayload(revokedContact)?.attribution?.anonymous_id, undefined)

  const stale = {...revokedContact, attribution:{anonymous_id:'old_customer_aid_123',
    first_touch:{fbp:'owner'},zernio_visitor_id:'stale'}}
  assert.equal(buildStoreTrackingEventPayload(stale)?.attribution,undefined)
  const rotated = makeDoc(AID_COOKIE_NAME+'=new_session; '+BIND_COOKIE_NAME+'=new_session')
  Object.assign(globalThis,{document:rotated})
  assert.equal(buildStoreTrackingEventPayload(stale)?.attribution,undefined)

  // Unbound lingering _d4u_aid without _d4u_bind is also revoked
  const unboundDoc = makeDoc(`${AID_COOKIE_NAME}=lingering_400d_aid_999`)
  Object.assign(globalThis, { window: win, document: unboundDoc })
  const unboundContact = trackContact({ channel: 'email', placement: 'footer_contact' }, { attributionSnapshot: {} })!
  assert.equal(buildStoreTrackingEventPayload(unboundContact)?.attribution?.anonymous_id, undefined)

  // Same-tab markCustomerAttributionLoggedOut also blocks fallback
  const cleanDoc = makeDoc(`${BIND_COOKIE_NAME}=`)
  Object.assign(globalThis, { window: win, document: cleanDoc })
  markCustomerAttributionLoggedOut()
  const loggedOutContact = trackContact({ channel: 'email', placement: 'footer_contact' }, { attributionSnapshot: {} })!
  assert.equal(buildStoreTrackingEventPayload(loggedOutContact)?.attribution?.anonymous_id, undefined)
  assert.equal(buildStoreTrackingEventPayload(stale)?.attribution, undefined)
})

test('Item 415 Wave 2: InvoiceCheckoutClient suppresses Purchase on unloading redirect to /thank-you while preserving receipt & direct paid loads', async (t) => {
  const webRoot = join(import.meta.dirname, '..')
  const source = readFileSync(join(webRoot, 'src/components/InvoiceCheckoutClient.tsx'), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      jsxFactory: 'element',
      jsxFragmentFactory: 'fragment',
    },
  })

  function mountInvoice(props: { token: string; initialPaymentReturn?: boolean; receiptMode?: boolean }, opts: {
    invoiceResponse: Record<string, unknown>
    onTrackPurchase: (raw: unknown, isolated?: boolean) => void
    onReplace: (url: string) => void
  }) {
    let index = 0
    const slots: Array<{ deps?: unknown[]; value?: unknown; cleanup?: (() => void) | void }> = []
    const effects: Array<() => void> = []
    const memo = <T,>(create: () => T, deps: unknown[]): T => {
      const i = index++
      if (!slots[i] || deps.some((v, j) => slots[i].deps?.[j] !== v)) {
        slots[i] = { deps, value: create() }
      }
      return slots[i].value as T
    }
    const hooks = {
      useState<T>(initial: T | (() => T)) {
        const i = index++
        if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? (initial as () => T)() : initial }
        return [slots[i].value as T, (next: T | ((prev: T) => T)) => {
          slots[i].value = typeof next === 'function' ? (next as (prev: T) => T)(slots[i].value as T) : next
        }]
      },
      useRef: <T,>(current: T) => memo(() => ({ current }), []),
      useMemo: memo,
      useCallback: <T,>(fn: T, deps: unknown[]) => memo(() => fn, deps),
      useEffect(run: () => void | (() => void), deps: unknown[]) {
        const i = index
        const old = slots[i]
        memo(() => {
          effects.push(() => {
            if (typeof old?.cleanup === 'function') old.cleanup()
            slots[i].cleanup = run()
          })
          return true
        }, deps)
      },
    }
    const noop = () => null
    const imports: Record<string, unknown> = {
      react: hooks,
      'next/link': { default: noop },
      '@/components/checkout/OceanEmbeddedPanel': { CardResources: noop, OceanEmbeddedPanel: noop },
      './checkout/CheckoutLayout': { CheckoutTitle: noop, SameBillingAddress: noop, checkoutUI: {} },
      './checkout/CheckoutValidationUI': { CheckoutFieldErrorText: noop, CheckoutMobileStickyBar: noop, CheckoutValidationSummaryBanner: noop },
      './checkout/useCheckoutValidation': { useCheckoutValidation: createUseCheckoutValidation(hooks as any) },
      './checkout/PaymentContactAddressForm': { revealCheckoutControl: noop },
      './checkout/unified/useUnifiedCheckoutFlow': {
        useUnifiedCheckoutFlow: createUseUnifiedCheckoutFlow(hooks as any),
        useAccountEmailPrefill: createUseAccountEmailPrefill(hooks as any),
        mergeCheckoutAddressWithDraft,
      },
      './checkout/unified/UnifiedCheckoutLayout': {
        UnifiedCheckoutLayout: noop,
        UnifiedCheckoutLoadingState: noop,
        UnifiedCheckoutStatusCard: noop,
        UnifiedCheckoutSubmitArea: noop,
        UnifiedCheckoutTermsRow: noop,
      },
      './checkout/unified/UnifiedContactAddressForm': { UnifiedContactAddressForm: noop },
      './checkout/unified/UnifiedPaymentMethodSection': { UnifiedPaymentMethodSection: noop },
      '@/lib/account-api': { fetchAccountSession: async () => ({ authenticated: false, customer: null }) },
      '@/lib/checkout-validation': checkoutValidation,
      '@/components/invoice/InvoiceOrder': { InvoiceAddressFields: noop, InvoiceOrder: noop },
      '@/components/invoice/InvoiceReceipt': { InvoiceAlreadyPaid: noop, InvoiceReceipt: noop },
      '@/components/invoice/OrderPay.module.css': { default: {} },
      '@/lib/checkout-draft': { clearCheckoutDraft: noop },
      '@/lib/store-api': {
        submitHostedApplePay: noop,
        isAllowedPaypalEndpoint: () => true,
        StoreApiError: Error,
        subscribePaymentSessionChanges: () => () => {},
      },
      '@/lib/installments': { installmentMethod: () => null, installmentUrl: () => true },
      '@/components/checkout/InstallmentBadge': { InstallmentBadge: noop },
      '@/components/layout/PageContainer': { PageContainer: noop },
      '@/components/ui/Alert': { Alert: noop },
      '@/components/ui/Badge': { Badge: noop },
      '@/components/ui/Button': { Button: noop, ButtonLink: noop },
      '@/components/ui/Card': { Card: noop },
      '@/lib/invoice-api': {
        beginInvoicePaymentSession: async () => ({}),
        canPayInvoice: (s: string) => s === 'unpaid' || s === 'failed',
        completeInvoicePaymentByToken: async () => ({ invoice: opts.invoiceResponse }),
        describeInvoiceError: () => 'err',
        EMPTY_INVOICE_ADDRESS: { first_name: '', last_name: '', address_1: '', address_2: '', city: '', province: '', postal_code: '', country_code: 'US', phone: '' },
        fetchInvoiceByToken: async () => ({ invoice: opts.invoiceResponse }),
        formatInvoiceMajorMoney: () => '$100.00',
        invoiceAddressesDiffer: () => false,
        isInvoiceOceanProvider: () => false,
        isInvoiceOpenPaymentError: () => false,
        isInvoiceTerminalError: () => false,
        isInvoiceVersionConflictError: () => false,
        INVOICE_VERSION_NOTICE: '',
        SAVED_INVOICE_DETAILS_NOTICE: '',
        pickDefaultInvoiceProvider: () => null,
        resolveInvoicePaymentMethods: () => [],
        switchInvoicePaymentMethod: async () => ({ invoice: opts.invoiceResponse }),
        toInvoiceAddressForm: () => ({ first_name: '', last_name: '', address_1: '', address_2: '', city: '', province: '', postal_code: '', country_code: 'US', phone: '' }),
        validateInvoiceAddressFields: () => ({}),
        validateInvoiceEmail: () => null,
      },
      '@/lib/tracking': {
        trackAddPaymentInfo: noop,
        trackConfirmedPurchases: opts.onTrackPurchase,
        trackPaymentCardViewed: noop,
      },
      '@/content/pages/contact-config': { SITE_CONTACT_CONFIG: { email: { href: 'mailto:a@b.com', displayValue: 'a@b.com' } } },
    }
    const exports: Record<string, (p: unknown) => unknown> = {}
    new Function('require', 'exports', 'element', 'fragment', outputText)(
      (key: string) => imports[key] ?? {},
      exports,
      (type: unknown, p: unknown, ...children: unknown[]) => ({ type, props: p ?? {}, children }),
      'fragment'
    )
    const render = () => {
      index = 0
      exports.InvoiceCheckoutClient(props)
      for (const run of effects.splice(0)) run()
    }
    const unmount = () => {
      for (const slot of slots) {
        if (typeof slot?.cleanup === 'function') {
          const fn = slot.cleanup
          slot.cleanup = undefined
          fn()
        }
      }
    }
    t.after(unmount)
    return { render, unmount }
  }

  const paidInvoice = {
    id: 'order_inv_415',
    display_id: 415,
    created_at: '2026-12-21T12:00:00.000Z',
    amount: 100,
    currency_code: 'usd',
    status: 'paid',
    email: 'buyer@example.test',
    items: [],
    payment_choice: { provider_id: 'pp_paypal_paypal', version: 1 },
    ocean_allowed: true,
    payment_path: '/pay/tok_inv_415',
    tracking_purchases: [
      { event_id: 'inv_pay_pay_415', currency: 'USD', value_cents: 10000, content_ids: ['SKU-415'] },
    ],
  }

  const setupWindow = (pathname: string, search: string, onReplace: (u: string) => void) => {
    Object.assign(globalThis, {
      window: {
        location: { pathname, search, href: `https://www.365d4u.com${pathname}${search}`, replace: onReplace },
        history: { state: null, replaceState() {} },
        addEventListener() {},
        removeEventListener() {},
      },
      document: {
        referrer: '',
        cookie: '',
        visibilityState: 'visible',
        querySelector: () => null,
        getElementById: () => null,
        addEventListener() {},
        removeEventListener() {},
      },
    })
  }
  t.after(() => Object.assign(globalThis, { window: win, document: doc }))

  // Case 1: Newly paid invoice return (verify -> redirect to /thank-you) MUST NOT fire trackConfirmedPurchases on unloading page
  const redirectReplaced: string[] = []
  const redirectTracked: unknown[] = []
  setupWindow('/pay/tok_inv_415', '?payment_return=1', (u) => redirectReplaced.push(u))
  const m1 = mountInvoice({ token: 'tok_inv_415', initialPaymentReturn: true, receiptMode: false }, {
    invoiceResponse: paidInvoice,
    onTrackPurchase: (raw, iso) => redirectTracked.push([raw, iso]),
    onReplace: (u) => redirectReplaced.push(u),
  })
  m1.render()
  await new Promise((r) => setTimeout(r, 10))
  m1.render()
  m1.unmount()
  assert.deepEqual(redirectReplaced, ['/pay/tok_inv_415/thank-you'])
  assert.deepEqual(redirectTracked, [])

  // Case 2: Destination /pay/tok_inv_415/thank-you (receiptMode=true) fires trackConfirmedPurchases cleanly once
  const receiptReplaced: string[] = []
  const receiptTracked: unknown[] = []
  setupWindow('/pay/tok_inv_415/thank-you', '', (u) => receiptReplaced.push(u))
  const m2 = mountInvoice({ token: 'tok_inv_415', receiptMode: true }, {
    invoiceResponse: paidInvoice,
    onTrackPurchase: (raw, iso) => receiptTracked.push([raw, iso]),
    onReplace: (u) => receiptReplaced.push(u),
  })
  m2.render()
  await new Promise((r) => setTimeout(r, 10))
  m2.render()
  m2.unmount()
  assert.deepEqual(receiptReplaced, [])
  assert.deepEqual(receiptTracked, [[paidInvoice.tracking_purchases, true]])

  // Case 3: Direct load of already-paid /pay/tok_inv_415 (load, no redirect) preserves trackConfirmedPurchases
  const directReplaced: string[] = []
  const directTracked: unknown[] = []
  setupWindow('/pay/tok_inv_415', '', (u) => directReplaced.push(u))
  const m3 = mountInvoice({ token: 'tok_inv_415', receiptMode: false }, {
    invoiceResponse: paidInvoice,
    onTrackPurchase: (raw, iso) => directTracked.push([raw, iso]),
    onReplace: (u) => directReplaced.push(u),
  })
  m3.render()
  await new Promise((r) => setTimeout(r, 10))
  m3.render()
  m3.unmount()
  assert.deepEqual(directReplaced, [])
  assert.deepEqual(directTracked, [[paidInvoice.tracking_purchases, true]])

  // Denied navigation must not strand the terminal snapshot. A cancelled
  // navigation (replace returns normally, no pagehide) has a bounded fallback.
  for (const throws of [true, false]) {
    const tracked: unknown[] = []
    const replace = () => { if (throws) throw new Error('navigation denied') }
    setupWindow('/pay/tok_inv_415', '?payment_return=1', replace)
    const mounted = mountInvoice({token:'tok_inv_415',initialPaymentReturn:true}, {
      invoiceResponse:paidInvoice, onTrackPurchase:(raw,iso)=>tracked.push([raw,iso]), onReplace:replace,
    })
    mounted.render()
    await new Promise(r=>setTimeout(r,10))
    mounted.render()
    if (!throws) {
      assert.deepEqual(tracked,[])
      await new Promise(r=>setTimeout(r,3050))
    }
    mounted.unmount()
    assert.deepEqual(tracked,[[paidInvoice.tracking_purchases,true]])
  }
})

test('Item 415 Wave 2: PaymentReturnClient wires settled direct single-order tracking_purchases via isolated trackConfirmedPurchases without client derivation', async (t) => {
  const webRoot = join(import.meta.dirname, '..')
  const source = readFileSync(join(webRoot, 'src/components/PaymentReturnClient.tsx'), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      jsxFactory: 'element',
      jsxFragmentFactory: 'fragment',
    },
  })

  async function runReturnWithCapture(captureResponse: unknown) {
    let index = 0
    const slots: Array<{ deps?: unknown[]; value?: unknown; cleanup?: (() => void) | void }> = []
    const effects: Array<() => void> = []
    const tracked: Array<[unknown, boolean | undefined]> = []
    const memo = <T,>(create: () => T, deps: unknown[]): T => {
      const i = index++
      if (!slots[i] || deps.some((v, j) => slots[i].deps?.[j] !== v)) {
        slots[i] = { deps, value: create() }
      }
      return slots[i].value as T
    }
    const hooks = {
      useState<T>(initial: T | (() => T)) {
        const i = index++
        if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? (initial as () => T)() : initial }
        return [slots[i].value as T, (next: T | ((prev: T) => T)) => {
          slots[i].value = typeof next === 'function' ? (next as (prev: T) => T)(slots[i].value as T) : next
        }]
      },
      useRef: <T,>(current: T) => memo(() => ({ current }), []),
      useMemo: memo,
      useCallback: <T,>(fn: T, deps: unknown[]) => memo(() => fn, deps),
      useEffect(run: () => void | (() => void), deps: unknown[]) {
        const i = index
        const old = slots[i]
        memo(() => {
          effects.push(() => {
            if (typeof old?.cleanup === 'function') old.cleanup()
            slots[i].cleanup = run()
          })
          return true
        }, deps)
      },
    }
    const noop = () => null
    const imports: Record<string, unknown> = {
      react: hooks,
      'next/navigation': {
        useRouter: () => ({ replace: noop }),
        useSearchParams: () => new URLSearchParams('target=order&intent_id=pi_direct_1&order_id=co_direct_1'),
      },
      '@/lib/tracking': {
        trackConfirmedPurchases: (raw: unknown, isolated?: boolean) => tracked.push([raw, isolated]),
      },
      'lucide-react': { Truck: noop },
      '@/lib/format': { formatDateTime: () => '', formatMilestoneFundingLabel: () => '' },
      '@/lib/account-api': { captureBffOrderPaymentIntent: async () => captureResponse },
      '@/lib/checkout-draft': { clearCheckoutDraft: noop },
      '@/lib/storage': {
        clearOrderReturnResume: noop,
        ORDER_RETURN_LOGIN_PATH: '/account/login',
        prepareOrderReturnAuthAction: () => ({ loginHref: '/account/login', buttonLabel: 'Sign In', message: '' }),
        readOrderReturnResume: () => null,
      },
      '@/lib/store-api': {
        CANCELLED_NO_REF_RETURN_MESSAGE: '',
        CANCELLED_ORDER_RETURN_MESSAGE: '',
        captureCardPaymentIntent: async () => captureResponse,
        clearCapturedReviewLock: noop,
        clearCardPaymentHandoff: noop,
        clearPaymentAttempt: noop,
        clearPaymentContext: noop,
        describeStoreError: () => 'err',
        fetchPaymentCard: async () => null,
        formatPaymentMethodLabel: () => 'PayPal',
        formatShippingFeeBillBadge: () => '',
        formatShippingMethodTransition: () => '',
        isCombinedCardCaptureReceipt,
        isPaymentCardReceiptResponse,
        isSelfServeDepositReceipt,
        isSingleOrderCaptureReceipt,
        isShippingFeeBillItem: () => false,
        isShippingUpgrade: () => false,
        paymentTargetId: () => '',
        readCapturedReviewLock: () => null,
        resolvePaymentContext: () => ({
          target: 'order',
          intent_id: 'pi_direct_1',
          order_id: 'co_direct_1',
          amount_cents: 25000,
          currency_code: 'usd',
        }),
        runStatelessReturnCheck: async () => ({ kind: 'auth_required' }),
        saveCapturedReviewLock: noop,
        StoreApiError: Error,
      },
      '@/components/layout/PageContainer': { PageContainer: noop },
      '@/components/ui/Badge': { Badge: noop },
      '@/components/ui/Button': { Button: noop, ButtonLink: noop },
      '@/components/ui/Card': { Card: noop },
      '@/components/ui/MoneyText': { MoneyText: noop },
      './ComplianceAssurance': { ComplianceAssurance: noop },
      '@/content/pages/contact-config': { SITE_CONTACT_CONFIG: { email: { href: 'mailto:a@b.com', displayValue: 'a@b.com' } } },
    }
    const exports: Record<string, () => unknown> = {}
    new Function('require', 'exports', 'element', 'fragment', outputText)(
      (key: string) => imports[key] ?? {},
      exports,
      (type: unknown, p: unknown, ...children: unknown[]) => ({ type, props: p ?? {}, children }),
      'fragment'
    )
    const render = () => {
      index = 0
      exports.PaymentReturnClient()
      for (const run of effects.splice(0)) run()
    }
    t.after(() => {
      for (const slot of slots) {
        if (typeof slot?.cleanup === 'function') slot.cleanup()
      }
    })
    render()
    await new Promise((r) => setTimeout(r, 15))
    render()
    return tracked
  }

  const directSignals = [
    {
      event_id: 'cst_pay_tr_direct_415',
      value_cents: 25000,
      currency: 'USD',
      content_ids: ['CUSTOM-RING-415'],
      captured_at: '2026-12-21T15:00:00.000Z',
    },
  ]
  const directTracked = await runReturnWithCapture({
    tranche_id: 'tr_direct_415',
    order: { id: 'co_direct_1', order_no: 'CO-415', title: 'Custom Ring', currency_code: 'usd' },
    remaining_balance_cents: 0,
    is_fully_paid: true,
    highest_threshold_met_stage_no: 4,
    tracking_purchases: directSignals,
  })
  assert.deepEqual(directTracked, [[directSignals, true]])
  const combined = [directSignals[0],{...directSignals[0],event_id:'cst_pay_tr_also_415',content_ids:[]}]
  assert.deepEqual(await runReturnWithCapture({status:'settled',receipt:{tracking_purchases:combined,items:[]}}),[[combined,true]])

  // When backend omits tracking_purchases on direct receipt, client MUST NOT derive event_id or value
  const noSignalTracked = await runReturnWithCapture({
    tranche_id: 'tr_direct_none',
    order: { id: 'co_direct_1', order_no: 'CO-415', title: 'Custom Ring', currency_code: 'usd' },
    remaining_balance_cents: 0,
    is_fully_paid: true,
    highest_threshold_met_stage_no: 4,
  })
  assert.deepEqual(noSignalTracked, [])
})

test('Chromium runs the actual receipt parent and opaque CSP child, including port and window ACK, blocked SDK and retry',async ()=>{
  // Serve the application modules as ESM. Only the SDK and receipt host are fixtures.
  const modules = new Map<string,string>()
  for (const file of ['meta-pixel','attribution','clarity','types'].map(name=>'apps/web/src/lib/tracking/'+name)
    .concat(['packages/contracts/src/tracking','packages/contracts/src/invoice-token'])) {
    const source = readFileSync(join(import.meta.dirname,'../../..',file+'.ts'),'utf8')
    modules.set('/'+file,ts.transpileModule(source,{compilerOptions:{
      module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,
    }}).outputText)
  }
  const child = paymentPixelDocument()
  const headers = Object.fromEntries(child.headers)
  const html = await child.text()
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    const errors: string[] = []
    page.on('pageerror', error=>errors.push(error.message))
    let blocked = false
    let sdkLoads = 0
    let release = Promise.resolve()
    await page.route('**/*',async route=>{
      const url = new URL(route.request().url())
      if (url.hostname==='connect.facebook.net') {
        sdkLoads++
        await release
        if (blocked) return route.abort('blockedbyclient')
        return route.fulfill({contentType:'text/javascript',body:`
          window.tracks = []
          fbq.callMethod = (...args) => { if (args[0] === 'track') tracks.push(args) }
          for (const args of fbq.queue) fbq.callMethod(...args)
        `})
      }
      if (url.pathname==='/tracking/meta-payment') return route.fulfill({headers,body:html})
      const body = modules.get(url.pathname.replace(/\.ts$/,''))
      if (body) return route.fulfill({contentType:'text/javascript',body})
      return route.fulfill({contentType:'text/html',body:`<!doctype html><title>Receipt</title>
        <main>Payment confirmed</main><script type="module">
        import {trackConfirmedPurchases, createMetaPixelAdapter} from '/apps/web/src/lib/tracking/meta-pixel.ts'
        window.process = {env:{NEXT_PUBLIC_META_PIXEL_ID:'1111111111111111'}}
        window.messages = []
        window.addEventListener('message', e => messages.push([e.data.type,e.origin,e.source === document.querySelector('iframe')?.contentWindow]))
        window.purchase = (id, isolated, timeout) => trackConfirmedPurchases(
          [{event_id:id,value_cents:4200,currency:'USD',content_ids:[],captured_at:new Date().toISOString()}],
          isolated,{ackTimeoutMs:timeout})
        window.cart = () => createMetaPixelAdapter().track({event_id:'web_cart_415',event_name:'add_to_cart',
          items:[],metadata:{},currency:'USD',value_cents:100})
        </script>`})
    })
    const key = (id:string)=>'d4u.purchase.'+id
    const marker = (id:string)=>page.evaluate(k=>localStorage.getItem(k),key(id))
    const buy = (id:string,isolated=true,timeout=2000)=>page.evaluate(([event,iso,ms])=>{
      for(let i=0;i<2;i++) (window as any).purchase(event,iso,ms)
    },[id,isolated,timeout] as const)
    for (const port of [true,false]) {
      const id = port ? 'cst_pay_tr_port' : 'inv_pay_window'
      await page.goto('https://store.test/pay/private/thank-you')
      if (!port) await page.evaluate(()=>Object.defineProperty(window,'MessageChannel',{value:undefined}))
      let resume!: ()=>void
      release = new Promise<void>(resolve=>{resume=resolve})
      const requested = page.waitForRequest('https://connect.facebook.net/**')
      await buy(id)
      await requested
      assert.equal(await marker(id),null)
      resume()
      await page.waitForFunction(k=>localStorage.getItem(k)==='1',key(id))
      await buy(id)
      const messages = await page.evaluate(()=>(window as any).messages)
      assert.deepEqual(messages[0],['d4u.meta-payment.ready','null',true])
      // A port ACK does not appear as a second window message.
      assert.deepEqual(messages.slice(1),port ? [] : [['d4u.meta-payment.ack','null',true]])
      assert.equal(await page.evaluate(()=>typeof (window as any).fbq),'undefined')
      const tracks = await page.frames()[1].evaluate(()=>(window as any).tracks)
      assert.deepEqual(tracks,[['track','Purchase',{value:42,currency:'USD',content_ids:[],content_type:'product'},{eventID:id}]])
    }
    for (const iso of [true,false]) {
      const id = iso ? 'inv_pay_retry' : 'std_pay_retry'
      const url = 'https://store.test/'+(iso?'pay/private':'checkout/success')
      await page.goto(url)
      blocked = true
      const failed = page.waitForEvent('requestfailed', req=>req.url().startsWith('https://connect.facebook.net/'))
      await buy(id,iso,400)
      await failed
      await page.waitForFunction(()=>!document.querySelector('iframe') && !(window as any).fbq)
      assert.equal(await marker(id),null)
      blocked = false
      await page.goto(iso ? url+'/thank-you' : url)
      await buy(id,iso)
      await page.waitForFunction(k=>localStorage.getItem(k)==='1',key(id))
      const target = iso ? page.frames()[1] : page.mainFrame()
      assert.deepEqual(await target.evaluate(()=>(window as any).tracks.map((x:any[])=>x[3].eventID)),[id])
    }
    assert.equal(sdkLoads,6)
    // The public checkout must not drain a delayed Purchase against a different
    // SPA URL. Restoring the receipt after SDK startup can safely retry it.
    await page.goto('https://store.test/checkout/success')
    let resumePublic!: () => void
    release = new Promise<void>(resolve => { resumePublic = resolve })
    const requested = page.waitForRequest('https://connect.facebook.net/**')
    const publicId = 'std_pay_delayed_receipt'
    await buy(publicId, false)
    await requested
    assert.equal(await marker(publicId), null)
    await page.evaluate(() => history.pushState({}, '', '/account/login'))
    resumePublic()
    await page.waitForFunction(() => typeof (window as any).fbq?.callMethod === 'function')
    assert.equal(await marker(publicId), null)
    assert.deepEqual(await page.evaluate(() => (window as any).tracks), [])
    await page.evaluate(() => history.replaceState({}, '', '/checkout/success'))
    await buy(publicId, false)
    assert.equal(await marker(publicId), '1')
    assert.deepEqual(await page.evaluate(() => (window as any).tracks.map((x: any[]) => x[3].eventID)), [publicId])

    await page.goto('https://store.test/shop?fbclid=Ab_12345678901_x')
    await page.evaluate(()=>(window as any).cart())
    await page.waitForFunction(()=>(window as any).tracks?.length===1)
    assert.equal(await page.evaluate(()=>(window as any).tracks[0][1]),'AddToCart')
    assert.deepEqual(errors,[])
  } finally { await browser.close() }
})

test('Item 427 Wave 2: Meta Pixel aligns ViewContent, AddToCart, InitiateCheckout, AddToWishlist, and Purchase to variant IDs over SKU/product ID while handling custom views, unsafe refs, and empty receipts', () => {
  setTrackingAdaptersForTests([createMetaPixelAdapter()])

  // Distinct variant ID, SKU, and product ID across all standard catalog events
  trackViewItem({
    productId: 'prod_ring_427',
    variantId: 'variant_01RING_427_G',
    sku: 'SKU-RING-427-GOLD',
    handle: 'vvs-cuban-ring',
    title: 'VVS Cuban Ring',
    isCustomQuote: false,
    priceCents: 24900,
    currency: 'USD',
  })

  trackAddToWishlist({
    productId: 'prod_ring_427',
    variantId: 'variant_01RING_427_W',
    sku: 'SKU-RING-427-WHITE',
    handle: 'vvs-cuban-ring',
    title: 'VVS Cuban Ring',
    priceCents: 25900,
    currency: 'USD',
  })

  // Wishlist without variant falls back cleanly to productId
  trackAddToWishlist({
    productId: 'prod_no_var_427',
    sku: 'SKU-SHOULD-NOT-WIN-OVER-PROD',
    priceCents: 18000,
    currency: 'USD',
  })

  trackAddToCart({
    productId: 'prod_ring_427',
    variantId: 'variant_01RING_427_G',
    sku: 'SKU-RING-427-GOLD',
    quantity: 2,
    unitPriceCents: 24900,
    currency: 'USD',
  })

  // Multi-line checkout: variant IDs win over SKUs, quantities do not repeat IDs, num_items sums quantities
  trackBeginCheckout({
    cartId: 'cart_427_multi',
    totalCents: 74700,
    currency: 'USD',
    items: [
      { item_id: 'variant_01RING_427_G', sku: 'SKU-RING-427-GOLD', quantity: 2, price_cents: 24900 },
      { item_id: 'variant_01CHAIN_427_20', sku: 'SKU-CHAIN-427-20IN', quantity: 1, price_cents: 24900 },
    ],
  })

  // Custom quote view retains product ID (no variant ID, no SKU)
  trackViewItem({
    productId: 'prod_custom_427',
    handle: 'custom-name-pendant',
    title: 'Custom Name Pendant',
    isCustomQuote: true,
    priceCents: 120000,
    depositCents: 10000,
    currency: 'USD',
  })

  // Unsafe item_id falls back to safe SKU; when both unsafe, falls back to safe metadata.product_id; when all unsafe, yields []
  const adapter = createMetaPixelAdapter()
  adapter.track({
    event_id: 'web_427_unsafe_item_safe_sku',
    event_name: 'add_to_cart',
    event_time: new Date().toISOString(),
    source: 'web',
    items: [{ item_id: 'tok_secret_variant', sku: 'SKU-SAFE-FALLBACK', quantity: 1 }],
    attribution: {},
    metadata: { product_id: 'prod_fallback_427' },
    properties: {},
    currency: 'USD',
    value_cents: 9900,
  })
  adapter.track({
    event_id: 'web_427_both_unsafe_prod_fallback',
    event_name: 'add_to_cart',
    event_time: new Date().toISOString(),
    source: 'web',
    items: [{ item_id: 'tok_secret_variant', sku: 'secret_sku_123', quantity: 1 }],
    attribution: {},
    metadata: { product_id: 'prod_fallback_427' },
    properties: {},
    currency: 'USD',
    value_cents: 9900,
  })
  adapter.track({
    event_id: 'web_427_all_unsafe',
    event_name: 'add_to_cart',
    event_time: new Date().toISOString(),
    source: 'web',
    items: [{ item_id: 'a'.repeat(43), sku: '13105550192', quantity: 1 }],
    attribution: {},
    metadata: { product_id: 'tok_unsafe_prod' },
    properties: {},
    currency: 'USD',
    value_cents: 9900,
  })

  // Contact and Lead do NOT synthesize catalog variant matches
  trackContact({ channel: 'whatsapp', placement: 'pdp_custom_quote', productId: 'prod_custom_427', productHandle: 'custom-name-pendant' })
  trackLead({ leadType: 'custom_inquiry', channel: 'email', placement: 'custom_form', productId: 'prod_custom_427' })

  const trackCalls = win.fbq!.queue.filter((entry) => entry[0] === 'track')
  assert.deepEqual(
    trackCalls.map((entry) => [entry[1], entry[2]]),
    [
      ['ViewContent', { content_ids: ['variant_01RING_427_G'], content_type: 'product', currency: 'USD', value: 249, content_name: 'VVS Cuban Ring' }],
      ['AddToWishlist', { content_ids: ['variant_01RING_427_W'], content_type: 'product', currency: 'USD', value: 259 }],
      ['AddToWishlist', { content_ids: ['prod_no_var_427'], content_type: 'product', currency: 'USD', value: 180 }],
      ['AddToCart', { content_ids: ['variant_01RING_427_G'], content_type: 'product', currency: 'USD', value: 498 }],
      ['InitiateCheckout', { content_ids: ['variant_01RING_427_G', 'variant_01CHAIN_427_20'], content_type: 'product', currency: 'USD', value: 747, num_items: 3 }],
      ['ViewContent', { content_ids: ['prod_custom_427'], content_type: 'product', currency: 'USD', value: 1200, content_name: 'Custom Name Pendant' }],
      ['AddToCart', { content_ids: ['SKU-SAFE-FALLBACK'], content_type: 'product', currency: 'USD', value: 99 }],
      ['AddToCart', { content_ids: ['prod_fallback_427'], content_type: 'product', currency: 'USD', value: 99 }],
      ['AddToCart', { content_ids: [], content_type: 'product', currency: 'USD', value: 99 }],
      ['Contact', { content_category: 'whatsapp', channel: 'whatsapp', placement: 'pdp_custom_quote', content_name: 'pdp_custom_quote', content_ids: ['prod_custom_427'], product_id: 'prod_custom_427' }],
      ['Lead', { content_category: 'custom_inquiry', channel: 'email', placement: 'custom_form', content_name: 'custom_form', content_ids: ['prod_custom_427'], product_id: 'prod_custom_427' }],
    ]
  )

  // Confirmed Purchase receipts: standard variant IDs, custom receipt SKU/order ID verbatim, and empty receipt IDs
  location.pathname = '/checkout/success'
  trackConfirmedPurchases([
    { event_id: 'std_pay_427_var', value_cents: 49800, currency: 'USD', content_ids: ['variant_01RING_427_G', 'variant_01CHAIN_427_20', 'tok_drop_me'] },
    { event_id: 'cst_pay_427_custom', value_cents: 10000, currency: 'USD', content_ids: ['CUSTOM-JEWELRY-GENERIC'] },
    { event_id: 'std_pay_427_empty', value_cents: 74700, currency: 'USD', content_ids: [] },
  ])
  finishPublicSdk()
  const purchaseCalls = win.fbq!.queue.filter((entry) => entry[0] === 'track' && entry[1] === 'Purchase')
  assert.deepEqual(purchaseCalls, [
    ['track', 'Purchase', { currency: 'USD', value: 498, content_ids: ['variant_01RING_427_G', 'variant_01CHAIN_427_20'], content_type: 'product' }, { eventID: 'std_pay_427_var' }],
    ['track', 'Purchase', { currency: 'USD', value: 100, content_ids: ['CUSTOM-JEWELRY-GENERIC'], content_type: 'product' }, { eventID: 'cst_pay_427_custom' }],
    ['track', 'Purchase', { currency: 'USD', value: 747, content_ids: [], content_type: 'product' }, { eventID: 'std_pay_427_empty' }],
  ])
})
