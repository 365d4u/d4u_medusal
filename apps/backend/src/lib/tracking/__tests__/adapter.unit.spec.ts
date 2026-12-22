import { createHash } from 'node:crypto'
import { META_FBC_MAX_AGE_MS, type StandardTrackingEvent } from '../../../shared/contracts'
import { ZernioTrackingAdapter, zernioConfig } from '../zernio'

const testEnv = {ANALYTICS_ZERNIO_ENABLED:'true',ANALYTICS_ZERNIO_MODE:'test',ANALYTICS_ZERNIO_API_KEY:'private-key',
  ANALYTICS_ZERNIO_PROFILE_ID:'profile',ANALYTICS_ZERNIO_TEST_CODE:'secret-code'}
const event: StandardTrackingEvent = {
  event_id:'cst_pay_tranche',event_name:'custom_payment_received',source:'server',value_cents:12345,currency:'USD',
  event_time:'2026-01-01T08:00:00+08:00',order_type:'custom',payment_stage:'custom_installment',
  items:[{item_id:'ring',sku:'R01',quantity:2,price_cents:6172},{item_id:'box',quantity:1}],metadata:{custom_order_id:'co_id'},
  attribution:{anonymous_id:'anon',zernio_visitor_id:'v-id',first_touch:{fbclid:'FbClick_1',fbp:'browser',utm_campaign:'first'},
    last_touch:{gclid:'gclick',fbc:'fb.1.1767225600000.FbClick_1',ttclid:'tt-click',utm_campaign:'last',landing_page:'/rings?private=abc'}},
}
const identity = {email:' Buyer@Example.test ',phone:'+1 (212) 555-0111',externalId:'cus_123'}
function setup(env: NodeJS.ProcessEnv, payload: unknown = {}, status=200, retryAfter='120',now=()=>Date.parse('2026-01-03T00:00:00Z')) {
  const calls: {url:string; init:RequestInit; body:any}[] = []
  const adapter = new ZernioTrackingAdapter(zernioConfig(env),async (url,init)=>{
    calls.push({url:String(url),init:init!,body:init?.body == null ? undefined : JSON.parse(String(init.body))})
    return Response.json(payload,{status,headers:{'Retry-After':retryAfter}})
  },now)
  return {adapter,calls}
}

test('dry run and invalid modes never send',async ()=>{
  const {adapter,calls} = setup({})
  const result = await adapter.deliver(event,identity)
  expect(result.status).toBe('skipped_dry_run')
  expect(calls).toHaveLength(0)
  expect(JSON.stringify(result)).not.toMatch(/example.test|5550111|cus_123|browser|v-id/)
  for (const env of [{ANALYTICS_ZERNIO_TEST_CODE:' '},{ANALYTICS_ZERNIO_API_KEY:''},{ANALYTICS_ZERNIO_PROFILE_ID:''},
    {ANALYTICS_ZERNIO_ENABLED:'1'},{ANALYTICS_ZERNIO_MODE:'produciton'},{ANALYTICS_ZERNIO_DESTINATION_IDS:'[]'},
    {ANALYTICS_ZERNIO_API_BASE_URL:'http://invalid.test'}]) {
    const blocked = setup({...testEnv,...env})
    expect((await blocked.adapter.deliver(event)).status).toBe('failed')
    expect(blocked.calls).toHaveLength(0)
  }
})
test('test mode sends exactly the v2 fields and hashes identities and click IDs in previews',async ()=>{
  const {adapter,calls} = setup({...testEnv,ANALYTICS_ZERNIO_DESTINATION_IDS:'acct:101, other:202',
    ANALYTICS_STOREFRONT_ORIGIN:'https://store.test/'})
  const result = await adapter.deliver(event,identity)
  expect(result.status).toBe('sent')
  expect(calls[0]).toMatchObject({url:'https://api.zernio.com/v2/tracking/events',
    init:{method:'POST',headers:{'Idempotency-Key':event.event_id,Authorization:'Bearer private-key'}}})
  expect(calls[0].body).toEqual({testCode:'secret-code',profileId:'profile',
    destinations:[{accountId:'acct',destinationId:'101'},{accountId:'other',destinationId:'202'}],events:[{
      eventId:event.event_id,eventName:'Purchase',eventTime:1767225600,actionSource:'web',
      value:123.45,currency:'USD',sourceUrl:'https://store.test/rings',campaign:{name:'last'},
      items:[{id:'R01',quantity:2,price:61.72},{id:'box',quantity:1}],
      user:{email:'buyer@example.test',phone:'12125550111',externalId:'cus_123',visitorId:'v-id',
        clickIds:{fbp:'browser',gclid:'gclick',fbc:'fb.1.1767225600000.FbClick_1',ttclid:'tt-click'}},
    }]})
  const digest = (s:string)=>createHash('sha256').update(s).digest('hex')
  expect(result.request.body).toMatchObject({testCode:'[redacted]',events:[{user:{
    email:digest('buyer@example.test'),phone:digest('12125550111'),externalId:digest('cus_123'),visitorId:digest('v-id'),
    clickIds:{fbp:digest('browser'),gclid:digest('gclick'),fbc:digest('fb.1.1767225600000.FbClick_1'),ttclid:digest('tt-click')},
  }}]})
  expect(JSON.stringify(result)).not.toMatch(/secret-code|private-key|example.test|5550111|cus_123|browser|gclick|meta-click|tt-click|v-id/)
})
test.each(['view_item','add_to_cart','begin_checkout','add_to_wishlist','purchase'] as const)(
  '%s sends the same product content IDs and item references even when optional SKUs are dropped',async event_name=>{
    const {adapter,calls} = setup(testEnv)
    const purchase = event_name==='purchase'
    await adapter.deliver({...event,event_name,source:purchase?'server':'web',
      order_type:purchase?'standard':null,payment_stage:purchase?'standard_full':null,
      metadata:{product_id:'prod_42'},items:[
        {item_id:'variant_42',sku:'WP-1',quantity:2,price_cents:5999},
        {item_id:'variant_43',quantity:1},
        {item_id:'secret_bad',sku:'buyer@example.test',quantity:1},
      ]},identity)
    expect(calls[0].body.events[0]).toMatchObject({
      platformData:{content_type:'product',content_ids:['variant_42','variant_43']},
      items:[{id:'variant_42',quantity:2,price:59.99},{id:'variant_43',quantity:1}],
    })
    expect(JSON.stringify(calls[0].body.events[0].items)).not.toMatch(/secret|WP-|buyer/)
  })

test('custom views preserve the parent ID and invoice purchases preserve their separate SKU',async ()=>{
  const {adapter,calls} = setup(testEnv)
  await adapter.deliver({...event,event_name:'view_item',source:'web',order_type:null,payment_stage:null,
    metadata:{product_id:'prod_design',page_type:'pdp_custom'},items:[{item_id:'prod_design',quantity:1}]},identity)
  expect(calls[0].body.events[0].platformData).toEqual({content_type:'product',content_ids:['prod_design']})
  await adapter.deliver({...event,event_name:'purchase',order_type:'invoice',payment_stage:'invoice_full'},identity)
  expect(calls[1].body.events[0].items[0].id).toBe('R01')
})

test('profile routing omits destinations and uses the original click time for app events',async ()=>{
  for (const ids of [undefined,'  ']) {
    const {adapter,calls} = setup({...testEnv,ANALYTICS_ZERNIO_DESTINATION_IDS:ids,ANALYTICS_ZERNIO_API_BASE_URL:'https://proxy.test/api/'})
    await adapter.deliver({...event,event_name:'lead',source:'app',items:[],value_cents:null,currency:null,
      attribution:{anonymous_id:'anon',first_touch:{fbclid:'FbClick_1',captured_at:'2025-12-31T23:59:59.987Z',landing_page:'https://store.test/path#private',utm_campaign:'first'}}})
    expect(calls[0].url).toBe('https://proxy.test/api/v2/tracking/events')
    expect(calls[0].body).toEqual({testCode:'secret-code',profileId:'profile',events:[{
      eventId:event.event_id,eventName:'Lead',eventTime:1767225600,actionSource:'app',
      sourceUrl:'https://store.test/path',campaign:{name:'first'},
      user:{externalId:'anon',clickIds:{fbc:'fb.1.1767225599987.FbClick_1'}},
    }]})
  }
})
test('app events without a landing page still omit sourceUrl',async ()=>{
  const {adapter,calls} = setup({...testEnv,ANALYTICS_STOREFRONT_ORIGIN:'https://store.test'})
  await adapter.deliver({...event,event_name:'lead',source:'app',attribution:{}})
  expect(calls[0].body.events[0].actionSource).toBe('app')
  expect(calls[0].body.events[0]).not.toHaveProperty('sourceUrl')
})
test.each([
  ['purchase','/checkout'],['custom_payment_received','/tracking/meta-payment'],
  ['complete_registration','/account/login'],['contact','/contact'],['lead','/contact'],
  ['add_payment_info','/checkout'],['begin_checkout','/checkout'],['add_to_cart','/shop'],
  ['page_view','/shop'],['view_item','/shop'],['search','/shop'],['add_to_wishlist','/shop'],
] as const)('%s without a landing page uses a fixed storefront URL',async (event_name,path)=>{
  const {adapter,calls} = setup({...testEnv,ANALYTICS_STOREFRONT_ORIGIN:'https://store.test/'})
  const standard = event_name==='purchase'
  const custom = event_name==='custom_payment_received'
  const result = await adapter.deliver({...event,event_name,metadata:{},attribution:{},
    source:standard || custom || event_name==='complete_registration' ? 'server' : 'web',
    order_type:standard ? 'standard' : custom ? 'custom' : null,
    payment_stage:standard ? 'standard_full' : custom ? 'custom_final' : null},identity)
  expect(result.status).toBe('sent')
  const expected = {actionSource:'web',sourceUrl:'https://store.test'+path}
  expect(calls[0].body.events[0]).toMatchObject(expected)
  expect(result.request.body).toMatchObject({events:[expected]})
})
test('production Contact falls back on the allowed origin for unsafe pages and omits empty click IDs',async ()=>{
  const {adapter,calls} = setup({...testEnv,NODE_ENV:'production',ANALYTICS_ZERNIO_MODE:'production',
    ANALYTICS_ZERNIO_ALLOWED_PROD_HOSTS:'store.test',ANALYTICS_STOREFRONT_ORIGIN:'https://store.test/'})
  for (const landing_page of ['//other.test/path','http://store.test/path','/pay/private','/payit/1/private?token=x',
    '/invoices/abc','/buyer%40example.test','https://user@store.test/path','https://store.test/checkout/token',
    'https://localhost/path','https://backend.internal/path','https://store.test.evil.test/path']) {
    await adapter.deliver({...event,event_name:'contact',source:'web',attribution:{anonymous_id:'anon',last_touch:{landing_page}}})
    const wire = calls.at(-1)!.body.events[0]
    expect(wire.sourceUrl).toBe('https://store.test/contact')
    expect(wire.user).toEqual({externalId:'anon'})
  }
})
test('a standard purchase keeps the clean public landing page in preference to checkout',async ()=>{
  const {adapter,calls} = setup({...testEnv,ANALYTICS_STOREFRONT_ORIGIN:'https://store.test'})
  for (const landing_page of ['/rings?token=private','https://store.test/rings#private']) {
    await adapter.deliver({...event,event_name:'purchase',order_type:'standard',payment_stage:'standard_full',
      metadata:{},attribution:{first_touch:{landing_page}}},identity)
    expect(calls.at(-1)!.body.events[0].sourceUrl).toBe('https://store.test/rings')
  }
})
test('malformed destination configuration fails closed before sending',async ()=>{
  for (const ids of ['a,b','a:','a:b:c','a:b,','["a"]','[{','[{"accountId":"acct","destinationId":123}]',
    '[{"accountId":"acct","destinationId":"123","extra":true}]']) {
    const {adapter,calls} = setup({...testEnv,ANALYTICS_ZERNIO_DESTINATION_IDS:ids})
    expect((await adapter.deliver(event)).error).toMatch(/ANALYTICS_ZERNIO_DESTINATION_IDS.*accountId:destinationId/)
    expect(calls).toHaveLength(0)
  }
})
test('production requires an exact HTTPS storefront host, production process, credentials and explicit enablement',async ()=>{
  const env = {...testEnv,NODE_ENV:'production',ANALYTICS_ZERNIO_MODE:'production',
    ANALYTICS_STOREFRONT_ORIGIN:'https://www.365d4u.com',ANALYTICS_ZERNIO_DESTINATION_IDS:'[{"accountId":"acct","destinationId":"101"}]'}
  for (const invalid of [{BUSINESS_ENVIRONMENT:'test'},{BUSINESS_ENVIRONMENT:'staging'},{BUSINESS_ENVIRONMENT:''},
    {NODE_ENV:'test'},{ANALYTICS_STOREFRONT_ORIGIN:'https://www.365d4u.com.evil.test'},
    {ANALYTICS_STOREFRONT_ORIGIN:'https://testmedusa.365d4u.com'},{ANALYTICS_ZERNIO_ENABLED:'false'}]) {
    const blocked = setup({...env,...invalid})
    expect((await blocked.adapter.deliver(event)).status).toBe('failed')
    expect(blocked.calls).toHaveLength(0)
  }
  const {adapter,calls} = setup(env)
  await adapter.deliver(event)
  expect(calls[0].body.testCode).toBeUndefined()
  expect(calls[0].body.destinations).toEqual([{accountId:'acct',destinationId:'101'}])
  expect((await setup({...env,BUSINESS_ENVIRONMENT:'production'}).adapter.deliver(event)).status).toBe('sent')
})
test('Retry-After seconds and HTTP dates cannot hold a tracking event for more than an hour',async ()=>{
  for (const header of ['999999999999','9'.repeat(350),new Date(Date.now()+86400000).toUTCString()]) {
    const {adapter} = setup(testEnv,{},429,header)
    expect(await adapter.deliver(event)).toMatchObject({status:'failed',retry:true,retryAfterMs:3_600_000})
  }
})
test('202 records queued destinations and flags missing forwarding rules without retrying',async ()=>{
  const queued = await setup(testEnv,{destinations:[],queuedDestinations:2},202).adapter.deliver(event)
  expect(queued).toMatchObject({status:'sent',response:{destinations:0,queuedDestinations:2}})
  for (const warning of ['no_destination',{code:'no_destination',message:'secret-code'}]) {
    const empty = await setup(testEnv,{destinations:[],queuedDestinations:0,warnings:[warning]},202).adapter.deliver(event)
    expect(empty).toMatchObject({status:'failed',retry:false,response:{queuedDestinations:0,warnings:['no_destination']}})
    expect(JSON.stringify(empty)).not.toContain('secret-code')
  }
})
test('temporary failures honor Retry-After while key reuse is terminal',async ()=>{
  for (const status of [408,409,429,503]) {
    const payload = status === 409 ? {error:{code:'idempotency_conflict'}} : {}
    expect(await setup(testEnv,payload,status).adapter.deliver(event)).toMatchObject({status:'failed',retry:true,retryAfterMs:120000})
  }
  const reused = await setup(testEnv,{code:'idempotency_key_reused'},422).adapter.deliver(event)
  expect(reused).toMatchObject({status:'failed',retry:false})
  expect(reused.retryAfterMs).toBeUndefined()
})
test('partial errors are retryable and redact echoed click IDs and credentials',async ()=>{
  for (const payload of [{destinations:[{eventsFailed:1,platform:'meta',failures:[{message:'invalid pixel private-key secret-code gclick tt-click'}]}]},
    {failures:[{reason:'invalid pixel'}]}]) {
    const result = await setup(testEnv,payload).adapter.deliver(event)
    expect(result).toMatchObject({status:'partial_failed',retry:true})
    expect(result.error).toContain('invalid pixel')
    expect(JSON.stringify(result)).not.toMatch(/private-key|secret-code|gclick|tt-click/)
  }
})
test('refunds encode profile and event IDs without a body and stop on unsupported or missing events',async ()=>{
  const refund = {...event,attribution:{},event_id:'ref_1',event_name:'order_refunded' as const,metadata:{original_event_id:'std_pay/1'}}
  const unsupported = {status:'not_supported'}
  for (const [status,payload] of [[200,{destinations:[unsupported,unsupported]}],
    [404,{}],[422,{error:{code:'platform_not_supported'}}]] as const) {
    const {adapter,calls} = setup({...testEnv,ANALYTICS_ZERNIO_PROFILE_ID:'one & two'},payload,status)
    const result = await adapter.deliver(refund)
    expect(result).toMatchObject({status:'not_supported_by_platform',retry:false})
    expect(calls[0]).toMatchObject({url:'https://api.zernio.com/v2/tracking/events/std_pay%2F1?profileId=one%20%26%20two',
      init:{method:'DELETE',headers:{'Idempotency-Key':'ref_1'}}})
    expect(calls[0].init.body).toBeUndefined()
    expect(result.request).not.toHaveProperty('body')
  }
  const failed = await setup(testEnv,{destinations:[unsupported,{status:'failed'}]}).adapter.deliver(refund)
  expect(failed).toMatchObject({status:'partial_failed',retry:true})
  const mixed = await setup(testEnv,{destinations:[unsupported,{status:'retracted'}]}).adapter.deliver(refund)
  expect(mixed.status).toBe('sent')
})

test('Contact uses flat v2 platformData, server hints and hashed user previews',async ()=>{
  const {adapter,calls} = setup(testEnv)
  const metadata = {channel:'whatsapp',placement:'pdp_custom_quote',product_id:'prod_1',product_handle:'ring'}
  const last_touch = {fbclid:'freshClick',captured_at:'2026-01-01T00:00:00.123Z',
    client_ip_address:'192.0.2.1',client_user_agent:'TestBrowser'}
  const person = {firstName:'Name',lastName:'Surname',city:'Paris',country:'fr',state:'IDF',zip:'75001'}
  const result = await adapter.deliver({...event,event_name:'contact',metadata:{...metadata,private:'not-for-meta'},
    attribution:{last_touch}},person)
  const wire = calls[0].body.events[0]
  expect(wire.eventName).toBe('Contact')
  expect(wire.sourceUrl).toBe('https://www.365d4u.com/contact')
  expect(wire.eventId).toBe(event.event_id)
  expect(wire.platformData).toEqual(metadata)
  expect(wire.user).toMatchObject({...person,ipAddress:'192.0.2.1',userAgent:'TestBrowser'})
  expect(JSON.stringify(result)).not.toMatch(/192\.0\.2|TestBrowser|Surname|Paris|not-for-meta/)
  await adapter.deliver({...event,event_name:'contact',metadata:{...metadata,placement:'user@example.test',
    product_id:'2125551234',product_handle:'secret?token=abc'}})
  expect(calls[1].body.events[0].platformData).toEqual({channel:'whatsapp'})
})

test('click time survives later conversions and a stale fbc never overrides a new fbclid',async ()=>{
  const {adapter,calls} = setup(testEnv)
  const last_touch = {fbclid:'IwY2xjawAbCdEf123-_XYZ',captured_at:'2026-01-01T00:00:00.123Z'}
  for (const event_name of ['contact','lead','add_to_cart','purchase'] as const) {
    await adapter.deliver({...event,event_name,event_time:'2026-01-03T00:00:00Z',
      attribution:{anonymous_id:'anon',first_touch:{fbc:'fb.1.1767225500111.oldClick'},last_touch}})
    expect(calls.at(-1)!.body.events[0].user.clickIds.fbc).toBe('fb.1.1767225600123.IwY2xjawAbCdEf123-_XYZ')
  }
  await adapter.deliver({...event,attribution:{anonymous_id:'anon',last_touch:{...last_touch,fbc:'fb.1.1767225600101.IwY2xjawAbCdEf123-_XYZ'}}})
  expect(calls.at(-1)!.body.events[0].user.clickIds.fbc).toBe('fb.1.1767225600101.IwY2xjawAbCdEf123-_XYZ')
  for (const invalid of [{fbclid:last_touch.fbclid},{...last_touch,captured_at:'bad'},
    {...last_touch,fbc:'fb.1.1767225600101.wrongClick'},{...last_touch,fbclid:'UnDeFiNeD'},
    {...last_touch,fbc:'fb.1.1767225600.'+last_touch.fbclid},{...last_touch,captured_at:'2026-01-01T00:10:00Z'}]) {
    const result = await adapter.deliver({...event,attribution:{...event.attribution,last_touch:invalid}},identity)
    expect(result.status).toBe('sent')
    expect(calls.at(-1)!.body.events[0].user).toEqual({email:'buyer@example.test',phone:'12125550111',
      externalId:'cus_123',visitorId:'v-id',clickIds:{fbp:'browser'}})
  }
})

test('Lead parameters and ecommerce values reach the v2 wire with their browser IDs', async ()=>{
  const {adapter,calls} = setup(testEnv)
  const metadata = {lead_type:'product_question',placement:'qa_modal',product_id:'prod_a'}
  await adapter.deliver({...event,event_name:'lead',metadata})
  expect(calls[0].body.events[0]).toMatchObject({eventName:'Lead',platformData:metadata})
  const names = {add_to_cart:'AddToCart',begin_checkout:'InitiateCheckout',add_payment_info:'AddPaymentInfo'}
  for (const event_name of Object.keys(names) as (keyof typeof names)[]) {
    const event_id = 'web_' + event_name
    await adapter.deliver({...event,event_name,event_id,currency:'USD',value_cents:3250})
    expect(calls.at(-1)!.body.events[0]).toMatchObject({eventName:names[event_name],eventId:event_id,value:32.5,currency:'USD'})
  }
})

test('invoice purchases require payer email and never inherit recipient identifiers or sensitive URLs',async ()=>{
  const {adapter,calls} = setup(testEnv)
  const invoice = {...event,event_name:'purchase',event_id:'inv_pay_test',order_type:'invoice',payment_stage:'invoice_full'} as const
  expect((await adapter.deliver(invoice)).status).toBe('failed')
  expect(calls).toHaveLength(0)
  for (const landing_page of [undefined,'/pay/private','/payit/1/private','/rings?ref=private']) {
    await adapter.deliver({...invoice,attribution:{anonymous_id:'recipient',zernio_visitor_id:'old',
      last_touch:{landing_page,fbp:'old',fbclid:'old'}}},{email:'Payer@Example.test'})
    const wire = calls.at(-1)!.body.events[0]
    expect(wire.sourceUrl).toBe('https://www.365d4u.com/tracking/meta-payment')
    expect(wire.user).toEqual({email:'payer@example.test'})
  }
})

test('invoice and verified card purchases suppress even public recipient pages on the configured origin',async ()=>{
  const {adapter,calls} = setup({...testEnv,ANALYTICS_STOREFRONT_ORIGIN:'https://store.test/'})
  for (const landing_page of [undefined,'/recipient','https://store.test/owner?token=private','/payit/1/private']) {
    const attribution = {first_touch:{landing_page}}
    await adapter.deliver({...event,event_name:'purchase',order_type:'invoice',payment_stage:'invoice_full',attribution},identity)
    await adapter.deliver({...event,metadata:{payment_card_id:'card'},attribution},{...identity,verifiedCardPayer:true})
  }
  expect(calls).toHaveLength(8)
  for (const {body} of calls) expect(body.events[0]).toMatchObject({
    eventName:'Purchase',actionSource:'web',sourceUrl:'https://store.test/tracking/meta-payment'})
})

test('isolated AddPaymentInfo sends the page UUID only as externalId and hashes it in previews',async ()=>{
  const {adapter,calls} = setup({...testEnv,ANALYTICS_STOREFRONT_ORIGIN:'https://store.test'})
  const anonymous_id = '9ad87b1b-1978-44f6-a0d8-b58e8e944732'
  const result = await adapter.deliver({...event,event_name:'add_payment_info',source:'web',
    event_id:'web_payment',metadata:{page_type:'payment_card_custom'},items:[],attribution:{anonymous_id,first_touch:{landing_page:'/owner'}},
    client:{client_ip_address:'192.0.2.1',client_user_agent:'TestBrowser'}})
  const wire = calls[0].body.events[0]
  expect(wire.sourceUrl).toBe('https://store.test/tracking/meta-payment')
  expect(wire.user).toEqual({ipAddress:'192.0.2.1',userAgent:'TestBrowser',externalId:anonymous_id})
  expect(result.request.body).toMatchObject({events:[{user:{externalId:createHash('sha256').update(anonymous_id).digest('hex')}}]})
  expect(JSON.stringify(result)).not.toContain(anonymous_id)
  expect(JSON.stringify(result)).not.toMatch(/192\.0\.2|TestBrowser/)
})

test('a retry crossing the 90 day boundary drops only fbc at send time',async ()=>{
  let now = Date.parse(event.event_time)+META_FBC_MAX_AGE_MS-1
  const {adapter,calls} = setup(testEnv,{},503,'120',()=>now)
  expect(await adapter.deliver(event)).toMatchObject({retry:true})
  now++
  await adapter.deliver(event)
  const {fbc,...remaining} = calls[0].body.events[0].user.clickIds
  expect(fbc).toBe(event.attribution.last_touch?.fbc)
  expect(calls[1].body.events[0].user.clickIds).toEqual(remaining)
  expect(calls[1].body.events[0].user.externalId).toBe('anon')
})

test('privacy views and web events without an identity key are terminal with no POST or PII',async ()=>{
  const {adapter,calls} = setup(testEnv)
  expect(await adapter.deliver({...event,event_name:'payment_card_viewed'},identity)).toEqual({
    status:'not_supported_by_platform',retry:false,request:{},response:{code:'payment_card_viewed'}})
  for (const event_name of ['purchase','add_payment_info','contact','lead'] as const) {
    for (const attribution of [{},{zernio_visitor_id:'visitor',last_touch:event.attribution.last_touch}]) {
      const skipped = await adapter.deliver({...event,event_name,attribution,
        client:{client_ip_address:'192.0.2.1',client_user_agent:'Private'}},{email:'invalid',phone:'-',externalId:' ',city:' '})
      expect(skipped).toEqual({status:'not_supported_by_platform',retry:false,request:{},response:{code:'missing_meta_user_match_key'}})
    }
  }
  expect(calls).toHaveLength(0)
})

test('each Meta identity field permits a web POST and payment bindings remain fail-closed',async ()=>{
  const {adapter,calls} = setup(testEnv)
  const card = {...event,attribution:{},metadata:{payment_card_id:'card'}}
  for (const payer of [{},{verifiedCardPayer:true as const,email:'invalid',city:'Paris'}])
    expect(await adapter.deliver(card,payer)).toMatchObject({status:'failed',retry:true,error:'Card payer unavailable'})
  expect(await adapter.deliver({...event,event_name:'purchase',payment_stage:'invoice_full'},
    {email:'invalid',phone:'12345678'})).toMatchObject({status:'failed',retry:true,error:'Invoice payer unavailable'})
  expect(calls).toHaveLength(0)
  for (const fields of [{email:'payer@example.test'},{phone:'1234567890'},{externalId:'visitor'},
    {city:'Chicago'},{firstName:'A'},{lastName:'B'},{zip:'60601'},{state:'IL'},{country:'us'}])
    expect((await adapter.deliver({...event,source:'web',event_name:'contact',attribution:{}},fields)).status).toBe('sent')
  expect(calls).toHaveLength(9)
})

test('production widget sends flat action data, exact ID, no test code and no synthetic hints',async ()=>{
  const {adapter,calls} = setup({...testEnv,NODE_ENV:'production',ANALYTICS_ZERNIO_MODE:'production',
    ANALYTICS_STOREFRONT_ORIGIN:'https://www.365d4u.com'})
  const metadata = {placement:'floating_contact_widget',action:'more_options'}
  const input = {...event,event_name:'open_contact_widget' as const,event_id:'web_widget',source:'web' as const,
    order_type:null,payment_stage:null,currency:null,value_cents:null,items:[],metadata,attribution:{anonymous_id:'visitor'},
    client:{client_ip_address:'127.0.0.1',client_user_agent:'undici'}}
  expect((await adapter.deliver({...input,metadata:{...metadata,action:'bad'}})).status).toBe('not_supported_by_platform')
  expect((await adapter.deliver(input)).status).toBe('sent')
  expect(calls).toHaveLength(1)
  expect(calls[0].body).toEqual({profileId:'profile',events:[{
    eventId:'web_widget',eventName:'OpenContactWidget',eventTime:1767225600,actionSource:'web',
    sourceUrl:'https://www.365d4u.com/contact',platformData:metadata,user:{externalId:'visitor'},
  }]})
})

test('shared-link receipts never take callback or recipient device data even when the payer has no hints',async ()=>{
  const {adapter,calls} = setup(testEnv)
  for (const invoice of [true,false]) {
    const receipt = invoice ? {...event,event_name:'purchase',order_type:'invoice',payment_stage:'invoice_full'} as const
      : {...event,metadata:{payment_card_id:'card'}}
    const input = {...receipt,client:{client_ip_address:'192.0.2.44',client_user_agent:'Webhook'}}
    const payer = {email:'payer@example.test',externalId:'owner',...(!invoice && {verifiedCardPayer:true as const})}
    await adapter.deliver(input,payer)
    expect(calls.at(-1)!.body.events[0].user).toEqual({email:'payer@example.test'})
    await adapter.deliver(input,{...payer,payerClient:{client_user_agent:'Payer'}})
    expect(calls.at(-1)!.body.events[0].user).toEqual({email:'payer@example.test',userAgent:'Payer'})
  }
})
