import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { mergeArrivalAttribution, parseAttributionV1 } from '../src/lib/attribution.ts'
import { buildForwardedClientHeaders, handleBffGoogleLogin, handlePublicAuthIssue, visitorHeaders } from '../src/lib/bff-auth.ts'
import { proxyInvoicePayment } from '../src/lib/invoice-bff.ts'
import { handleTrackingEventsPost } from '../src/lib/tracking/bff.ts'
import {
  buildStoreTrackingEventPayload, buildSyncRequestPayload, createFirstPartyStoreAdapter, createMetaPixelAdapter,
  mapWebEventToGa4, resetAttributionSyncCacheForTests, resetMetaPixelStateForTests, setTrackingAdaptersForTests,
  track, trackContact, trackOpenContactWidget,
} from '../src/lib/tracking/index.ts'

const origin = 'https://www.365d4u.com'
const env = { APP_ORIGIN:origin, MEDUSA_BACKEND_URL:'http://medusa.local:9000', MEDUSA_PUBLISHABLE_KEY:'pk_local' }
const location = {origin,pathname:'/shop',search:'',hash:''}
const win = {location,fbq:undefined as {queue:unknown[][]}|undefined}
const placement = 'floating_contact_widget'
const headers = {origin,'content-type':'application/json','user-agent':'Visitor/1',
  'x-forwarded-for':'127.0.0.1, ::1, bad, 192.0.2.40','x-real-ip':'127.0.0.1'}
function post(body:unknown) {
  return new Request(origin+'/api/tracking/events',{method:'POST',headers,body:JSON.stringify(body)})
}

beforeEach(()=>{
  process.env.NEXT_PUBLIC_META_PIXEL_ID = '1'.repeat(16)
  resetAttributionSyncCacheForTests()
  resetMetaPixelStateForTests()
  win.fbq = undefined
  Reflect.deleteProperty(win,'d4uPixel')
  location.pathname = '/shop'
  location.search = ''
  Object.assign(globalThis,{window:win,document:{cookie:'',referrer:'',createElement:()=>({}),head:{appendChild(){}}}})
  setTrackingAdaptersForTests([createMetaPixelAdapter()])
})

test('both widget actions share Pixel and Store IDs, GA4 maps separately and all five Contacts remain standard',()=>{
  const ids = new Set<string>()
  for (const action of ['widget_open','more_options','widget_open'] as const) {
    const event = trackOpenContactWidget(action)!
    const wire = buildStoreTrackingEventPayload(event)!
    assert.ok(wire.attribution?.anonymous_id)
    assert.equal(wire.event_name,'open_contact_widget')
    assert.deepEqual(wire.metadata,{placement,action})
    assert.deepEqual(win.fbq!.queue.at(-1),['trackCustom','OpenContactWidget',{placement,action},{eventID:wire.event_id}])
    ids.add(event.event_id)
    const ga = mapWebEventToGa4(event)!
    assert.equal(ga.name,'open_contact_widget')
    assert.equal(ga.params.action,action)
    assert.equal(ga.params.placement,placement)
    assert.ok('page_path' in ga.params)
  }
  assert.equal(ids.size,3)
  for (const channel of ['sms','whatsapp','phone','email','live_chat'] as const) {
    const event = trackContact({channel,placement})!
    const wire = buildStoreTrackingEventPayload(event)!
    assert.deepEqual(win.fbq!.queue.at(-1),['track','Contact',
      {channel,placement,content_category:channel,content_name:placement},{eventID:wire.event_id}])
    assert.equal(mapWebEventToGa4(event)?.name,'contact')
  }
})

test('malformed actions and both preview routes cannot fan out to any tracking adapter',()=>{
  const sent:string[] = []
  setTrackingAdaptersForTests(['ga4','meta_pixel','first_party_store'].map(name=>({
    name,isEnabled:()=>true,track:()=>{sent.push(name)},
  })))
  for (const metadata of [{placement,action:'close'},{placement:'pdp',action:'widget_open'},{placement,action:'more_options',channel:'sms'}])
    assert.equal(track({event_name:'open_contact_widget',metadata}),null)
  assert.equal(track({event_name:'contact',metadata:{placement,channel:'email',action:'widget_open'}}),null)
  for (const suffix of ['', '/'+ 'a'.repeat(43)+'/custom-orders/order_a']) {
    location.pathname = '/account/preview-orders'+suffix
    assert.equal(trackOpenContactWidget('widget_open'),null)
    assert.equal(trackOpenContactWidget('more_options'),null)
  }
  assert.deepEqual(sent,[])
})

test('keepalive failure reuses ID through beacon and BFF, with sensitive query protection',async()=>{
  const event = trackOpenContactWidget('more_options')!
  const attempts:RequestInit[] = []
  const beacons:Blob[] = []
  Object.defineProperty(navigator,'sendBeacon',{configurable:true,value:(_url:string,b:Blob)=>{beacons.push(b);return true}})
  const adapter = createFirstPartyStoreAdapter({fetchImpl:async (_url,init)=>{
    attempts.push(init!)
    throw new Error('unloading')
  }})
  await adapter.track(event)
  assert.equal(attempts[0].keepalive,true)
  assert.equal(await beacons[0].text(),attempts[0].body)
  const wire = JSON.parse(await beacons[0].text())
  assert.equal(wire.event_id,event.event_id)
  const forwarded:RequestInit[] = []
  const options = {env,fetchImpl:async (url:unknown,init?:RequestInit)=>{
    assert.equal(url,env.MEDUSA_BACKEND_URL+'/store/tracking/events')
    forwarded.push(init!)
    return Response.json({event_id:event.event_id,queued:true},{status:202})
  }}
  assert.equal((await handleTrackingEventsPost(post({...wire,metadata:{placement,action:'dismiss'}}),options)).status,400)
  assert.equal((await handleTrackingEventsPost(post(wire),options)).status,202)
  assert.equal(forwarded.length,1)
  const upstream = JSON.parse(String(forwarded[0].body))
  assert.deepEqual(upstream.metadata,{placement,action:'more_options'})
  assert.equal(upstream.event_id,event.event_id)
  assert.equal(upstream.page_url,origin+'/shop')
  assert.equal(new Headers(forwarded[0].headers).get('x-forwarded-for'),'192.0.2.40')
  assert.equal(new Headers(forwarded[0].headers).get('user-agent'),'Visitor/1')
  location.search = '?email=buyer@example.com'
  await adapter.track(event)
  assert.equal(beacons.length,1)
})

test('registration and anonymous invoice BFF forward genuine visitor context without leaking cookies',async()=>{
  const calls:RequestInit[] = []
  const options = {env,fetchImpl:async (_url:unknown,init?:RequestInit)=>{
    calls.push(init!)
    return Response.json({code:'fixture'},{status:400})
  }}
  await handlePublicAuthIssue(post({code:'123456'}),'/store/account/auth/otp/verify',['code'],options)
  await handleBffGoogleLogin(post({id_token:'token'}),options)
  const invoice = post({ip_address:'203.0.113.4'})
  invoice.headers.set('cookie','private=secret')
  invoice.headers.set('authorization','Bearer secret')
  await proxyInvoicePayment(invoice,'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-',options)
  assert.equal(calls.length,3)
  for (const call of calls) {
    const sent = new Headers(call.headers)
    assert.equal(sent.get('x-forwarded-for'),'192.0.2.40')
    assert.equal(sent.get('user-agent'),'Visitor/1')
    assert.equal(sent.get('authorization'),null)
    assert.equal(sent.get('cookie'),null)
  }
  for (const ua of ['node','undici','node-fetch/2']) {
    const req = new Request(origin,{headers:{'user-agent':ua,'x-forwarded-for':'127.0.0.1, ::1, ::ffff:127.0.0.1',
      'cf-connecting-ip':'192.0.2.44'}})
    assert.deepEqual(visitorHeaders(req,{}),{})
    assert.deepEqual(buildForwardedClientHeaders(req,{},{}),{Accept:'application/json'})
    assert.deepEqual(visitorHeaders(req,{TRUST_CF_CONNECTING_IP:'true'}),{'x-forwarded-for':'192.0.2.44'})
  }
  assert.equal(buildSyncRequestPayload({},'cart_direct')?.payload.cart_id,'cart_direct')
})

test('legacy cart capture and reparse keep the entire mixed-case fbclid through 512 characters',()=>{
  for (const length of [256,257,512]) {
    const fbclid = 'Az_7.b-X'.repeat(64).slice(0,length)
    const result = mergeArrivalAttribution(null,'/shop',new URLSearchParams({fbclid}))
    assert.equal(result?.last_touch?.fbclid,fbclid)
    assert.equal(parseAttributionV1(result).first_touch?.fbclid,fbclid)
  }
  assert.equal(mergeArrivalAttribution(null,'/shop',new URLSearchParams({fbclid:'A'.repeat(513)}))?.last_touch?.fbclid,undefined)
})
