import { createHash, randomBytes } from 'node:crypto'
import type { TrackingPayload } from '../../../modules/tracking/service'
import { MetaCapiTrackingAdapter, PinterestCapiTrackingAdapter } from '../capi'
import { openTracking, sealTracking } from '../envelope'
import { credentials, parseSecrets, secretStatus, storeConfig } from '../channels'
import { directAdapter, runtimeAdapters } from '../runtime'
import { purchaseEventId } from '../authoritative'

const original = process.env
beforeEach(()=>{process.env = {NODE_ENV:'test',TRACKING_CONFIG_ENCRYPTION_KEY:randomBytes(32).toString('hex')}})
afterEach(()=>{process.env = original})
const fixture:TrackingPayload = {
  event_name:'purchase',event_id:purchaseEventId('standard','pay_1'),event_time:new Date().toISOString(),source:'server',
  order_type:'standard',payment_stage:'standard_full',currency:'USD',value_cents:12345,
  metadata:{},order_id:'order_1',external_id:'CUS123',items:[{item_id:'variant_x',quantity:1}],
  attribution:{last_touch:{epik:'pin-click',fbp:'fb-browser',fbclid:'Abcd1234',captured_at:new Date().toISOString()}},
  client:{client_ip_address:'192.0.2.4',client_user_agent:'Browser'},
}
const identity = {email:' BUYER@Example.test ',phone:'+1 (206) 555-0123',externalId:'cus_unstable'}
const hash = (value:string)=>[createHash('sha256').update(value).digest('hex')]
const config = {enabled:true,mode:'test' as const,pixelId:'123456',accessToken:'private-token',adAccountId:'45678',testEventCode:'CODE'}
const prod = {NODE_ENV:'production',BUSINESS_ENVIRONMENT:'production',ANALYTICS_STOREFRONT_ORIGIN:'https://www.365d4u.com'}

test('envelopes are randomized, bound to their channel and never silently fall back after tampering',()=>{
  const secret = {access_token:'sensitive-key'}
  const encrypted = sealTracking('channel:meta',secret)
  expect(encrypted).toMatch(/^v1:[\w-]+:[\w-]+:[\w-]+$/)
  expect(encrypted).not.toEqual(sealTracking('channel:meta',secret))
  expect(openTracking('channel:meta',encrypted)).toEqual(secret)
  expect(()=>openTracking('channel:ga4',encrypted)).toThrow()
  expect(()=>openTracking('channel:meta',encrypted+'x')).toThrow()
  expect(secretStatus('meta',secret)).toEqual({has_secret:true,secret_hint:'••••-key'})
  expect(()=>parseSecrets('pinterest',secret)).toThrow()
  expect(()=>parseSecrets('google_ads',{developer_token:'token'})).toThrow()
  expect(()=>parseSecrets('ga4',{api_secret:'secret',other:'x'})).toThrow()
  delete process.env.TRACKING_CONFIG_ENCRYPTION_KEY
  expect(()=>sealTracking('channel:meta',secret)).toThrow()
  process.env.STAFF_IAM_SESSION_SECRET = randomBytes(32).toString('hex')
  expect(openTracking('test',sealTracking('test',secret))).toEqual(secret)
})

test('public projection, environment fallback, scoped relay and database precedence',()=>{
  const row = {channel:'meta' as const,public_config_json:{enabled:true,pixel_id:'123456'},mode:'test' as const,
    delivery_engine:'direct' as const,test_event_code:'private-code',secret_config_enc:sealTracking('channel:meta',{access_token:'db-token'}),
    version:4,updated_at:new Date()}
  const env = {META_PIXEL_ID:'654321',META_CAPI_ACCESS_TOKEN:'env-token',ANALYTICS_ZERNIO_ENABLED:'true'}
  expect(credentials('meta',row,env).access_token).toBe('db-token')
  expect(credentials('meta',undefined,env).access_token).toBe('env-token')
  const result = storeConfig({meta:row},env)
  expect(result.channels.meta).toEqual({enabled:true,pixel_id:'123456',advanced_matching_enabled:false})
  expect(result.channels.ga4.enabled).toBe(false)
  expect(JSON.stringify(result)).not.toMatch(/secret|token|private-code|v1:/)
  expect(storeConfig({meta:{...row,public_config_json:{access_token:'bad'}}},env).channels.meta.enabled).toBe(false)
  expect(runtimeAdapters({meta:row},env).map(a=>a.name)).toEqual(['meta_capi'])
  expect(runtimeAdapters({meta:{...row,delivery_engine:'zernio'}},env).map(a=>a.name)).toEqual(['zernio'])
  expect(runtimeAdapters({meta:{...row,mode:'disabled'}},env)).toEqual([])
})

test('Meta and Pinterest normalize matches, preserve receipts across retries, and return counts only',async()=>{
  const calls:any[] = []
  const send:typeof fetch = async (url,init)=>{
    calls.push({url:new URL(String(url)),headers:init?.headers,body:JSON.parse(String(init?.body))})
    return Response.json({events_received:1,num_events_processed:1,message:'buyer@example.test private-token'})
  }
  const meta = new MetaCapiTrackingAdapter(config,send)
  const pin = new PinterestCapiTrackingAdapter(config,send)
  for (const adapter of [meta,pin]) {
    const result = await adapter.deliver(fixture,identity)
    expect(result.status).toBe('sent')
    expect(JSON.stringify(result)).not.toMatch(/buyer|private-token|192\.0|pin-click|CODE|CUS123|Browser/)
    await adapter.deliver(fixture,identity)
    expect((await adapter.deliver({...fixture,event_name:'order_refunded'})).response).toEqual({reason:'refund_not_supported'})
  }
  expect(calls).toHaveLength(4)
  const [metaCall,,pinCall] = calls
  expect(metaCall.url.href).toBe('https://graph.facebook.com/v21.0/123456/events?access_token=private-token')
  expect(metaCall.body.test_event_code).toBe('CODE')
  expect(pinCall.url.href).toBe('https://api.pinterest.com/v5/ad_accounts/45678/events?test=true')
  expect(pinCall.headers.Authorization).toBe('Bearer private-token')
  for (const {body} of calls) expect(body.data[0]).toMatchObject({event_id:'std_pay_pay_1',
    user_data:{em:hash('buyer@example.test'),ph:hash('12065550123'),external_id:hash('CUS123'),...fixture.client},
    custom_data:{currency:'USD',order_id:'order_1',content_ids:['variant_x']}})
  expect(metaCall.body.data[0]).toMatchObject({event_name:'Purchase',action_source:'website',
    user_data:{fbp:'fb-browser',fbc:expect.stringContaining('Abcd1234')},custom_data:{value:123.45}})
  expect(pinCall.body.data[0]).toMatchObject({event_name:'checkout',action_source:'web',
    user_data:{click_id:'pin-click'},custom_data:{value:'123.45'}})
  for (const order_type of ['custom','invoice'] as const) {
    const event_id = purchaseEventId(order_type,'tr_123')
    await meta.deliver({...fixture,order_type,event_id,metadata:{payment_card_id:'card'},
      event_name:order_type==='custom' ? 'custom_payment_received' : 'purchase'},{...identity,verifiedCardPayer:true})
    const wire = calls.at(-1).body.data[0]
    expect(wire.event_id).toBe(order_type==='custom' ? 'cst_pay_tr_123' : 'inv_pay_tr_123')
    expect(wire.user_data).toEqual({em:hash('buyer@example.test'),ph:hash('12065550123')})
  }
})

test('all production gates fail closed, as do disabled, dry run, and missing test code',async()=>{
  const send = jest.fn(async()=>Response.json({events_received:1,num_events_processed:1}))
  for (const Adapter of [MetaCapiTrackingAdapter,PinterestCapiTrackingAdapter]) {
    for (const env of [{...prod,NODE_ENV:'test'},{...prod,BUSINESS_ENVIRONMENT:'test'},
      {...prod,ANALYTICS_STOREFRONT_ORIGIN:'http://www.365d4u.com'},{...prod,ANALYTICS_STOREFRONT_ORIGIN:'https://example.test'}])
      expect((await new Adapter({...config,env,mode:'production'},send).deliver(fixture)).status).toBe('failed')
    for (const mode of ['disabled','dry_run'] as const) await new Adapter({...config,mode},send).deliver(fixture)
  }
  await new MetaCapiTrackingAdapter({...config,testEventCode:null},send).deliver(fixture)
  expect(send).not.toHaveBeenCalled()
  for (const Adapter of [MetaCapiTrackingAdapter,PinterestCapiTrackingAdapter])
    expect((await new Adapter({...config,env:prod,mode:'production'},send).deliver(fixture)).status).toBe('sent')
  expect(send).toHaveBeenCalledTimes(2)
})

test('GA4 debug uses only the runtime stream and secret, including synthetic lead',async()=>{
  const send = jest.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({validationMessages:[]}))
  try {
    const adapter = directAdapter('ga4',{ga4:{channel:'ga4',mode:'production',delivery_engine:'direct',version:1,
      updated_at:new Date(),test_event_code:null,public_config_json:{enabled:true,measurement_id:'G-DB123'},
      secret_config_enc:sealTracking('channel:ga4',{api_secret:'db-test'})}},true,{...prod,GA4_MP_API_SECRET:'env-test'})
    const result = await adapter.deliver({...fixture,event_name:'lead'})
    expect(result.status).toBe('sent')
    expect(send.mock.calls[0][0]).toBe('https://www.google-analytics.com/debug/mp/collect?measurement_id=G-DB123&api_secret=db-test')
    expect(JSON.stringify(result)).not.toMatch(/db-test|env-test/)
  } finally { send.mockRestore() }
})

test('event mappings exclude private views and unverified card owners',async()=>{
  const meta = new MetaCapiTrackingAdapter({...config,mode:'dry_run'})
  const pin = new PinterestCapiTrackingAdapter({...config,mode:'dry_run'})
  for (const [event_name,facebook,pinterest] of [
    ['view_item','ViewContent','page_visit'],['search','Search','search'],['add_to_cart','AddToCart','add_to_cart'],
    ['begin_checkout','InitiateCheckout',undefined],['add_payment_info','AddPaymentInfo',undefined],
    ['lead','Lead','lead'],['contact','Contact','lead'],['open_contact_widget','OpenContactWidget',undefined],
    ['crm_inquiry_contacted','Contact',undefined],['crm_inquiry_qualified','Lead','lead'],
    ['complete_registration','CompleteRegistration','signup'],['payment_card_viewed',undefined,undefined],
  ] as const) {
    const event = {...fixture,event_name}
    expect((await meta.deliver(event)).request.event_name).toBe(facebook)
    expect((await pin.deliver(event)).request.event_name).toBe(pinterest)
  }
  const unverified = await new MetaCapiTrackingAdapter(config,async()=>{throw Error('unexpected')})
    .deliver({...fixture,event_name:'custom_payment_received',order_type:'custom',event_id:'cst_pay_tr_1',
      metadata:{payment_card_id:'card'}},identity)
  expect(unverified.response).toEqual({reason:'unverified_card_payer'})
})

test('a bad envelope never falls back to an environment token or suppresses a healthy sibling',async()=>{
  const meta = {channel:'meta' as const,public_config_json:{enabled:true,pixel_id:'123456'},mode:'test' as const,
    delivery_engine:'direct' as const,test_event_code:'private-code',secret_config_enc:'invalid',version:4,updated_at:new Date()}
  const adapters = runtimeAdapters({meta,pinterest:{...meta,channel:'pinterest',mode:'dry_run',secret_config_enc:null,
    public_config_json:{enabled:true,tag_id:'123456'}}},{META_CAPI_ACCESS_TOKEN:'env-token'})
  expect(adapters.map(a=>a.name)).toEqual(['meta_capi','pinterest_capi'])
  expect((await adapters[0].deliver(fixture,identity)).error).toBe('Tracking key unavailable')
  expect((await adapters[1].deliver(fixture,identity)).status).toBe('skipped_dry_run')
})

test('Meta CAPI delivers web Contact for email and sms with matching event_id and custom_data channel/placement',async()=>{
  const calls:any[] = []
  const send:typeof fetch = async (_url,init)=>{
    calls.push(JSON.parse(String(init?.body)))
    return Response.json({events_received:1})
  }
  const meta = new MetaCapiTrackingAdapter(config,send)
  for (const channel of ['email','sms'] as const) {
    const event_id = `web_contact_${channel}_dedup_1`
    const res = await meta.deliver({
      event_name:'contact',event_id,event_time:new Date().toISOString(),source:'web',
      order_type:null,payment_stage:null,currency:null,value_cents:null,items:[],
      page_url:'https://www.365d4u.com/shop',
      metadata:{channel,placement:'floating_contact_widget',page_type:'floating_contact_widget'},
      attribution:{anonymous_id:'anon_visitor_1',last_touch:{fbp:'fb.1.1700000000000.123456',fbclid:'Abcd1234',captured_at:new Date().toISOString()}},
      client:{client_ip_address:'192.0.2.4',client_user_agent:'Browser'},
    },{})
    expect(res.status).toBe('sent')
    const wire = calls.at(-1).data[0]
    expect(wire).toMatchObject({
      event_name:'Contact',
      event_id,
      action_source:'website',
      event_source_url:'https://www.365d4u.com/shop',
      user_data:{external_id:hash('anon_visitor_1'),fbp:'fb.1.1700000000000.123456',client_ip_address:'192.0.2.4',client_user_agent:'Browser'},
      custom_data:{content_category:channel,channel,placement:'floating_contact_widget',content_name:'floating_contact_widget'},
    })
  }
})
