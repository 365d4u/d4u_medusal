import { disabledRefund, historicalRefund } from './historical-refund-fixture'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { openTracking } from '../src/lib/tracking/envelope'
import { createHash, randomBytes } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { trackingChannelSchema } from '../src/modules/tracking/schema-v2'
import { trackingSchema } from '../src/modules/tracking/schema-v1'
import TrackingService, { attribution, mergeAttribution, enqueue, publicEvent, type TrackingDatabase } from '../src/modules/tracking/service'
import { customReceipt, purchaseEventId, registration } from '../src/lib/tracking/authoritative'
import { paidCardReceipt } from '../src/modules/customization/queries'
import { getCard } from '../src/modules/customization/store'
import { capturePublicIntent } from '../src/lib/customization-http'
import { checkoutPurchaseSummary } from '../src/lib/storefront-checkout-http'
import { capturedPurchases, projectNativeOrder } from '../src/lib/tracking/native'
import { freezePaymentContact } from '../src/modules/payment-shared/payment-contact'
import { nativeReadFixture } from './order-center-fixture'
import { dispatcher, TrackingDispatcher } from '../src/lib/tracking/dispatcher'
import { ZernioTrackingAdapter, zernioConfig } from '../src/lib/tracking/zernio'
import { POST as verifyOtp } from '../src/api/store/account/auth/otp/verify/route'
import { POST as google } from '../src/api/store/account/auth/google/route'
import { POST as cardIntent } from '../src/api/store/payment-cards/[token]/payment-intents/route'
import { trackingClient } from '../src/lib/tracking/client'
import { limitTrackingIp } from '../src/lib/tracking/store-http'
import { metaPhone } from '../src/lib/tracking/phone'
import { POST as storeEvent } from '../src/api/store/tracking/events/route'
import { POST as storeAttribution } from '../src/api/store/tracking/attribution/route'
import { GET as events } from '../src/api/admin/tracking/events/route'
import { GET as detail } from '../src/api/admin/tracking/events/[id]/route'
import { POST as replay } from '../src/api/admin/tracking/events/[id]/replay/route'
import { POST as dispatch } from '../src/api/admin/tracking/dispatch/route'
import { GET as overview } from '../src/api/admin/tracking/overview/route'
import { GET as attributions } from '../src/api/admin/tracking/attributions/route'
import { refundOrder } from '../src/workflows/customization/refunds'
import { accountService } from '../src/modules/customer-account/account'
import { accountFixture } from './account-fixture'
import { finance, fixture } from './customization-fixture'
import { protocolFixture } from './custom-gateway-fixture'
import { createPaymentIntent, confirmCustomWebhook } from '../src/workflows/customization/intents'
import type { Row } from '../src/modules/customization/store'
import { SERVER_TRACKING_EVENTS, parseStoreTrackingEvent } from '../src/shared/contracts'

async function setup(t: TestContext, pg = new PGlite()) {
  const key = process.env.TRACKING_CONFIG_ENCRYPTION_KEY
  process.env.TRACKING_CONFIG_ENCRYPTION_KEY = randomBytes(32).toString('hex')
  t.after(()=>{
    if (key) process.env.TRACKING_CONFIG_ENCRYPTION_KEY = key
    else delete process.env.TRACKING_CONFIG_ENCRYPTION_KEY
    return pg.close()
  })
  for (const sql of [...trackingSchema,...trackingChannelSchema]) await pg.query(sql)
  return pg
}
const rows = async (db: TrackingDatabase) => (await db.query('SELECT * FROM d4u_tracking_outbox_event ORDER BY created_at')).rows

test('LP widget actions and live chat pass store HTTP validation and queue separately',async t=>{
  const pg = await setup(t)
  const call = http(pg)
  for (const action of ['widget_open','more_options','live_chat']) {
    const contact = action==='live_chat'
    const body = {event_id:'lp_'+action,event_time:new Date().toISOString(),source:'web',
      page_url:'https://www.365d4u.com/lp/rings/',event_name:contact ? 'contact' : 'open_contact_widget',
      metadata:{placement:'floating_contact_widget',page_type:'landing_page',...(contact ? {channel:action} : {action})}}
    assert.deepEqual(await call(storeEvent,{body}),{status:202,data:{event_id:body.event_id,queued:true}})
  }
  assert.equal((await rows(pg)).length,3)
})

async function trackedFixture(t: TestContext) {
  const context = await fixture()
  const {pg,rt} = context
  await setup(t,pg)
  const transaction = rt.transaction
  rt.transaction = async run=>{
    const callbacks: (()=>Promise<unknown>)[] = []
    const result = await transaction(tx=>run({...tx,afterCommit:fn=>callbacks.push(()=>fn(pg,rt))}))
    for (const work of callbacks) await work()
    return result
  }
  return context
}

test('custom workflows publish each posted allocation and refund once and preserve the CRM source across assisted checkout',async t=>{
  const {pg,rt,draft,pay,card,settle,failOn} = await trackedFixture(t)
  const source = {utm_source:'crm',ad_id:'original'}
  const order = await draft({crm_contact_id:'crm_1',attribution:{first_touch:source},sku:'RING'})
  const issued = await card([{custom_order_id:order.id,amount_cents:10000}],{
    attribution:{first_touch:{utm_source:'payer'},last_touch:{fbclid:'other'}}})
  await settle(issued.access_token,'deposit')
  const middle = await pay(order.id,25000,'second')
  await pay(order.id,25000,'second')
  await pay(order.id,118500,'last')
  const cmd = {actor:finance,id:order.id,body:{tranche_id:middle.tranche_id,amount_cents:1000,
    reason:'Adjustment',offline_reference:'audited',idempotency_key:'refund'}}
  await assert.rejects(refundOrder(rt,cmd),disabledRefund)
  const refund=await historicalRefund(rt,1000,{order:order.id,tranche:middle.tranche_id})
  for(let n=0;n<2;n++) await customReceipt(pg,order,{payment_id:middle.tranche_id,refund_id:refund.id,
    value_cents:1000,payment_stage:'refund',time:refund.completed_at})
  const failed = await draft()
  failOn(failed.id)
  await assert.rejects(pay(failed.id,500,'rollback'))
  const results = await rows(pg)
  assert.equal(results.length,4)
  assert.deepEqual(results.map(r=>[r.payment_stage,Number(r.value_cents)]),
    [['custom_deposit',10000],['custom_installment',25000],['custom_final',118500],['refund',1000]])
  for (const row of results) {
    assert.deepEqual(row.payload_json.attribution.first_touch,source)
    assert.equal(row.payload_json.attribution.crm_contact_id,'crm_1')
    assert.equal(row.payload_json.items[0].sku,'RING')
    assert.equal(row.payload_json.metadata.custom_order_no,order.order_no)
    assert.doesNotMatch(JSON.stringify(row),/access_token|@example|other|audited/)
  }
  assert.equal(results[0].payload_json.metadata.payment_card_id,issued.id)
  assert.equal(results[1].event_id,'cst_pay_'+middle.tranche_id)
  assert.equal(results[3].event_id,'ref_'+refund.id)
  assert.equal(results[3].payload_json.metadata.original_event_id,results[1].event_id)
})

test('one combined card view joins both receipts while each order keeps its own locked source',async t=>{
  const {pg,draft,card,settle} = await trackedFixture(t)
  const customer = {entity_type:'customer' as const,entity_id:'cus_a',customer_id:'cus_a'}
  const first = {utm_source:'meta',fbclid:'fb_a'}
  const last = {utm_source:'search',gclid:'google_a'}
  await mergeAttribution(pg,customer,{first_touch:first,last_touch:last,anonymous_id:'anon_a'})
  const a = await draft({sku:'RING',crm_contact_id:'crm_a'})
  const explicit = {utm_source:'tiktok',ttclid:'tt_b'}
  const b = await draft({sku:'PENDANT',crm_contact_id:'crm_b',attribution:{first_touch:explicit}})
  const inherited = await attribution(pg,'custom_order',a.id)
  assert.equal(inherited.source_locked,true)
  assert.equal(inherited.anonymous_id,'anon_a')
  assert.deepEqual(inherited.first_touch_json,first)
  assert.deepEqual(inherited.last_touch_json,last)
  await mergeAttribution(pg,customer,{last_touch:{utm_source:'later_visit'}})
  const issued = await card([{custom_order_id:a.id,amount_cents:12345},{custom_order_id:b.id,amount_cents:6789}],
    {attribution:{first_touch:{utm_source:'payer'},last_touch:{fbclid:'payer_click'}}})
  const call = http(pg)
  const body = {event_name:'payment_card_viewed',event_id:'card_view',source:'web',metadata:{payment_card_id:issued.card_no}}
  assert.deepEqual(await call(storeEvent,{body}),{status:202,data:{event_id:'card_view',queued:true}})
  for (const metadata of [{card_token:issued.access_token},{payment_card_id:issued.access_token},{payment_card_no:issued.access_token}])
    assert.equal((await call(storeEvent,{body:{...body,event_id:'private',metadata}})).status,400)
  const receipt = await settle(issued.access_token,'combined')
  await settle(issued.access_token,'combined')
  const [view,...results] = await rows(pg)
  assert.equal(view.event_name,'payment_card_viewed')
  assert.deepEqual(view.payload_json.metadata,{payment_card_id:issued.id,payment_card_no:issued.card_no})
  assert.ok(!JSON.stringify([view,...results]).includes(issued.access_token))
  assert.equal(results.length,2)
  const persisted = await getCard(pg,issued.id)
  const signals = paidCardReceipt({...persisted,paid_at:new Date().toISOString()})?.tracking_purchases
  assert.equal(signals?.length,2)
  assert.equal(paidCardReceipt({...persisted,paid_at:'2000-01-01'})?.tracking_purchases,undefined)
  assert.equal(paidCardReceipt({...persisted,status:'processing'}),null)
  assert.equal(receipt.total_charged_cents,19134)
  assert.equal(results.reduce((sum,r)=>sum+r.payload_json.value_cents,0),receipt.total_charged_cents)
  for (const expected of [
    {order:a,sku:'RING',amount:12345,crm:'crm_a',first,last},
    {order:b,sku:'PENDANT',amount:6789,crm:'crm_b',first:explicit,last:explicit},
  ]) {
    const row = results.find(r=>r.entity_id===expected.order.id)!
    const payment = receipt.receipts.find((r:Row)=>r.order.id===expected.order.id)
    assert.equal(row.event_id,'cst_pay_'+payment.tranche_id)
    assert.deepEqual(signals?.find(s=>s.event_id===row.event_id),{
      event_id:row.event_id,value_cents:row.payload_json.value_cents,currency:'USD',content_ids:[expected.sku],
    })
    assert.equal(row.event_name,'custom_payment_received')
    assert.equal(row.payment_stage,'custom_deposit')
    assert.equal(Number(row.value_cents),expected.amount)
    const {metadata,items,attribution:source} = row.payload_json
    assert.equal(metadata.custom_order_id,expected.order.id)
    assert.equal(metadata.payment_card_id,view.payload_json.metadata.payment_card_id)
    assert.equal(metadata.payment_card_no,view.payload_json.metadata.payment_card_no)
    assert.equal(items[0].sku,expected.sku)
    assert.equal(items[0].price_cents,expected.amount)
    assert.equal(source.crm_contact_id,expected.crm)
    assert.deepEqual(source.first_touch,expected.first)
    assert.deepEqual(source.last_touch,expected.last)
    assert.doesNotMatch(JSON.stringify(row),/later_visit|payer/)
  }
})

test('a receipt can inherit customer attribution that arrived after draft creation',async t=>{
  const {pg,draft,pay} = await trackedFixture(t)
  const order = await draft()
  assert.equal(await attribution(pg,'custom_order',order.id),undefined)
  const first = {utm_source:'search',gclid:'google'}
  await mergeAttribution(pg,{entity_type:'customer',entity_id:'cus_a'},{first_touch:first})
  await pay(order.id,3000,'deposit')
  assert.deepEqual((await rows(pg))[0].payload_json.attribution.first_touch,first)
  assert.equal((await attribution(pg,'custom_order',order.id)).source_locked,true)
})

test('OTP and Google record only first registration after successful session issuance',async t=>{
  const pg = await setup(t,(await fixture()).pg)
  const f = await accountFixture(pg,'local-only')
  const posted: Promise<boolean>[] = []
  const deps = {...f.deps,onRegistered:((id,method,client)=>{
    const promise = registration(pg,id,method,client)
    posted.push(promise)
    return promise
  }) satisfies NonNullable<typeof f.deps.onRegistered>}
  const service = accountService(deps)
  const request = http(pg)
  const scope = {resolve:(key:string)=>{assert.equal(key,'accountDependencies');return deps}}
  const headers = {'x-forwarded-for':'127.0.0.1, ::1, 192.0.2.83','user-agent':'Signup browser'}
  const email = 'otp@account.test'
  for (let i=0;i<2;i++) {
    await service.requestOtp({email},'fixture')
    assert.equal((await request(verifyOtp,{scope,headers,body:{email,code:f.messages.at(-1)!.code}})).status,200)
    await pg.query("UPDATE d4u_customer_auth_otp SET created_at=now()-interval '2 minutes'")
    assert.equal((await request(google,{scope,headers,body:{id_token:'first'}})).status,200)
  }
  assert.deepEqual(await Promise.all(posted),[true,true])
  const registrations = await rows(pg)
  assert.deepEqual(registrations.map(row=>row.payload_json.metadata),[{method:'email_otp'},{method:'google'}])
  const calls = mockZernio(t)
  const query = {graph:async()=>({data:[]})}
  await dispatcher({resolve:(key:string)=>key==='tracking' ? {db:pg} : query} as any).dispatch()
  assert.equal(calls.length,2)
  for (const wire of calls) {
    assert.equal(wire.eventName,'CompleteRegistration')
    assert.equal(wire.user.ipAddress,'192.0.2.83')
    assert.equal(wire.user.userAgent,'Signup browser')
  }
  for (const row of registrations) {
    assert.doesNotMatch(JSON.stringify(publicEvent(row as any)),/Signup browser|192\.0\.2\.83/)
    assert.equal(row.event_name,'complete_registration')
    assert.equal(row.event_id,'cust_reg_'+row.entity_id)
    assert.equal(await registration(pg,row.entity_id),false)
  }
})

test('a failed session copy still issues credentials and attempts the registration projection',async t=>{
  const {pg} = await fixture() // Deliberately missing the tracking schema.
  t.after(()=>pg.close())
  const f = await accountFixture(pg,'local-only')
  const warn = t.mock.method(console,'warn',()=>{})
  let posted!: (id:string)=>void
  const projected = new Promise<string>(resolve=>{posted=resolve})
  const service = accountService({...f.deps,onRegistered:async id=>posted(id)})
  const session = await service.google({id_token:'first',anonymous_id:'private_visitor'})
  assert.ok(session.access_token)
  assert.equal(await projected,session.customer.id)
  assert.deepEqual(warn.mock.calls.map(c=>c.arguments),[['Registration attribution inheritance failed']])
})

test('cart inheritance, terminal native captures, invoice payments and successful refunds are idempotent',async t=>{
  const pg = await setup(t)
  const first = {utm_source:'original',gclid:'abc'}
  await mergeAttribution(pg,{entity_type:'cart',entity_id:'cart'},{first_touch:first})
  const payment = {id:'pay',currency_code:'USD',captured_at:'',captures:[{amount:'20.10'},{amount:'10.00'}],
    refunds:['pending','failed','succeeded'].map(status=>({id:status,status,amount:1,created_at:'2026-12-01'}))}
  const order = {id:'order',currency_code:'usd',items:[{id:'line',variant_id:'variant_1',variant_sku:'SKU',quantity:2,unit_price:15.05}],
    payment_collections:[{payments:[payment]}]}
  await projectNativeOrder(pg,order,'cart')
  assert.equal((await rows(pg)).length,0)
  assert.deepEqual((await attribution(pg,'order','order')).first_touch_json,first)
  assert.deepEqual(capturedPurchases(order,'standard'),[])
  payment.captured_at='2026-12-01'
  await projectNativeOrder(pg,{...order,currency_code:'eur'})
  assert.equal((await rows(pg)).length,0)
  const invoiceId = 'order_invoice'
  const view = {event_id:'invoice_view',event_name:'payment_card_viewed',source:'app',metadata:{payment_card_id:invoiceId}}
  assert.deepEqual(await http(pg)(storeEvent,{body:view}),{status:202,data:{event_id:view.event_id,queued:true}})
  for (let i=0;i<2;i++) {
    await projectNativeOrder(pg,order,'cart')
    await projectNativeOrder(pg,{...order,id:invoiceId,display_id:9001,metadata:{is_invoice:true},
      payment_collections:[{payments:[{...payment,id:'inv',refunds:[]}]}]})
    await projectNativeOrder(pg,{...order,id:'anchor',metadata:{custom_order_id:'custom'}})
  }
  const [viewed,...results] = await rows(pg)
  assert.deepEqual(results.map(r=>r.event_id),['std_pay_pay','ref_succeeded','inv_pay_inv'])
  assert.equal(results[0].payload_json.value_cents,3010)
  assert.equal(results[0].payload_json.items[0].price_cents,1505)
  assert.equal(results[0].payload_json.items[0].item_id,'variant_1')
  assert.equal(results[1].payload_json.metadata.original_event_id,'std_pay_pay')
  assert.equal(results[2].payment_stage,'invoice_full')
  assert.equal(results[2].payload_json.invoice_no,'9001')
  assert.equal(results[2].payload_json.order_id,invoiceId)
  assert.equal(results[2].payload_json.payment_id,'inv')
  assert.equal(results[0].payload_json.payment_id,'pay')
  payment.captured_at='2000-01-01'
  assert.deepEqual(capturedPurchases(order,'standard'),[])
  payment.captured_at=new Date().toISOString()
  assert.deepEqual(capturedPurchases({...order,currency_code:'eur'},'standard'),[])
  assert.deepEqual(capturedPurchases(order,'standard'),[
    {event_id:results[0].event_id,value_cents:results[0].payload_json.value_cents,currency:'USD',content_ids:['variant_1'],captured_at:payment.captured_at},
  ])
  payment.id='inv'
  assert.deepEqual(capturedPurchases(order,'invoice'),[
    {event_id:results[2].event_id,value_cents:results[2].payload_json.value_cents,currency:'USD',content_ids:['SKU']},
  ])
  assert.deepEqual(viewed.payload_json.metadata,view.metadata)
  assert.deepEqual(results[2].payload_json.metadata,{order_id:invoiceId,payment_card_id:invoiceId})
  assert.deepEqual(results[0].payload_json.metadata,{order_id:order.id})
})

function http(db: TrackingDatabase) {
  const service = Object.defineProperty(new TrackingService(),'db',{value:db})
  const scope = {resolve:(key:string)=>key==='tracking' ? service : {graph:async()=>({data:[{
    customer_id:'owner',customer:{has_account:true},sales_channel_id:'channel',email:'buyer@example.test',phone:'12125550111'}]})}}
  return async (handler:Function, options: Row={})=>{
    const req = {scope,body:{},query:{},params:{},publishable_key_context:{sales_channel_ids:['channel']},...options}
    let status = 200, data: any
    await handler(req,{setHeader(){},status(n:number){status=n;return this},json(body:unknown){data=body}})
    return {status,data}
  }
}

function productionTracking(t: TestContext) {
  const original = {...process.env}
  t.after(()=>{process.env=original})
  for (const key of Object.keys(process.env)) if (key.startsWith('ANALYTICS_')) delete process.env[key]
  Object.assign(process.env,{NODE_ENV:'production',BUSINESS_ENVIRONMENT:'production',
    ANALYTICS_STOREFRONT_ORIGIN:'https://www.365d4u.com',ANALYTICS_ZERNIO_MODE:'production',
    ANALYTICS_ZERNIO_ENABLED:'true',ANALYTICS_ZERNIO_PROFILE_ID:'profile',ANALYTICS_ZERNIO_API_KEY:'zernio-private'})
}

const gaProduction = {ANALYTICS_GA4_MP_ENABLED:'true',ANALYTICS_GA4_MP_MODE:'production',
  ANALYTICS_GA4_MEASUREMENT_ID:'G-STREAM402',ANALYTICS_GA4_API_SECRET:'ga-private'}

test('overview preserves legacy fields and reports the configuration and delegation of each adapter',async t=>{
  productionTracking(t)
  const call = http(await setup(t))
  const staff = {auth_context:{actor_type:'user',actor_id:'staff'},method:'GET',originalUrl:'/admin/tracking/overview',
    staff_grant:{enabled:true,pages:['tracking']}}
  const read = async ()=>{
    const {status,data} = await call(overview,staff)
    assert.equal(status,200)
    assert.doesNotMatch(JSON.stringify(data),/ga-private|zernio-private|invalid-private/)
    return data
  }
  const {adapter_cards,browser_tracking_note,...legacy} = await read()
  assert.deepEqual(legacy,{mode:'production',enabled_adapters:['zernio'],test_code_configured:false,
    success_rate_24h:null,counts:{pending:0,sent:0,partial_failed:0,failed:0,skipped_dry_run:0},
    warnings:['Production mode can send real conversions.']})
  assert.match(browser_tracking_note,/storefront/)
  const [relay,ga,direct] = adapter_cards
  assert.deepEqual(relay,{key:'zernio',status:'active',mode:'production',enabled:true,implemented:true,
    covers:['meta_capi_relay'],missing_env:[],note:relay.note})
  assert.match(relay.note,/Meta/)
  assert.deepEqual(ga,{key:'ga4_mp',status:'unconfigured',mode:'dry_run',implemented:true,enabled:false,
    supported_events:['purchase','sign_up','refund','contact','generate_lead'],missing_env:['ANALYTICS_GA4_MEASUREMENT_ID','ANALYTICS_GA4_API_SECRET','ANALYTICS_GA4_MP_ENABLED']})
  assert.deepEqual(direct,{key:'meta_capi',status:'delegated',delegated_to:'zernio',implemented:false,
    enabled:false,note:direct.note})
  assert.match(direct.note,/disabled/)

  Object.assign(process.env,gaProduction)
  const live = await read()
  assert.deepEqual(live.enabled_adapters,['zernio','ga4_mp'])
  assert.deepEqual(live.adapter_cards[1],{...ga,status:'active',mode:'production',enabled:true,
    measurement_id:'G-STREAM402',missing_env:[]})
  process.env.ANALYTICS_ZERNIO_MODE='dry_run'
  assert.equal((await read()).mode,'production')
  process.env.ANALYTICS_GA4_MP_ENABLED='false'
  assert.deepEqual((await read()).adapter_cards[1],{...live.adapter_cards[1],status:'disabled',enabled:false,
    missing_env:['ANALYTICS_GA4_MP_ENABLED']})
  Object.assign(process.env,gaProduction,{ANALYTICS_GA4_MP_MODE:'test'})
  assert.equal((await read()).adapter_cards[1].status,'test')
  process.env.ANALYTICS_GA4_MEASUREMENT_ID='invalid-private'
  const invalid = (await read()).adapter_cards[1]
  assert.equal(invalid.status,'unconfigured')
  assert.equal(invalid.measurement_id,undefined)
  assert.deepEqual(invalid.missing_env,['ANALYTICS_GA4_MEASUREMENT_ID'])
  Object.assign(process.env,gaProduction,{ANALYTICS_ZERNIO_MODE:'production',BUSINESS_ENVIRONMENT:'test'})
  assert.deepEqual((await read()).adapter_cards.map((c:Row)=>c.status),['disabled','unconfigured','delegated'])
})

test('purchase retries deliver only to the failed destination and store no GA credentials or payer hints',async t=>{
  productionTracking(t)
  Object.assign(process.env,gaProduction)
  const pg = await setup(t)
  const call = http(pg)
  const hints = {ga_client_id:'123456789.1767225600',ga_session_id:'1767225650'}
  assert.equal((await call(storeAttribution,{body:{cart_id:'cart',first_touch:hints,last_touch:hints},
    auth_context:{actor_type:'customer',actor_id:'owner'},ip:'192.0.2.1'})).status,200)
  const order = async (id:string)=>projectNativeOrder(pg,{id,customer_id:'owner',currency_code:'usd',
    items:[{id:'ordli_1',variant_id:'variant_1',variant_sku:'WP-1',unit_price:'12.50',quantity:1}],
    payment_collections:[{payments:[{id,currency_code:'usd',captured_at:new Date().toISOString(),
      captures:[{amount:'12.50'}],refunds:[]}]}]},'cart')
  await order('first')
  for (const event_name of ['contact','add_to_cart']) {
    await enqueue(pg,{entity_type:'session',entity_id:'one'},parseStoreTrackingEvent({event_id:'web_'+event_name,
      event_name,source:'web',attribution:{anonymous_id:'one'},metadata:{channel:'whatsapp',placement:'pdp'}}))
  }
  const ga: Row[] = [], zernio: string[] = []
  t.mock.method(globalThis,'fetch',async (url:unknown,init:RequestInit)=>{
    const body = JSON.parse(String(init.body))
    if (String(url).startsWith('https://www.google-analytics.com/mp/collect?')) {
      ga.push(body)
      return ga.length===1 ? new Response('ga-private',{status:503}) : new Response(null,{status:204})
    }
    const id = body.events[0].eventId
    if (id.startsWith('std_pay_')) {
      assert.deepEqual(body.events[0].platformData,{content_ids:['variant_1'],content_type:'product'})
      assert.deepEqual(body.events[0].items,[{id:'variant_1',quantity:1,price:12.5}])
    }
    zernio.push(id)
    return id==='std_pay_second' && zernio.filter(s=>s===id).length===1
      ? Response.json({},{status:503}) : Response.json({queuedDestinations:1},{status:202})
  })
  const query = {graph:async()=>({data:[{email:'private@example.test',phone:'12025550123',billing_address:{city:'Seattle'}}]})}
  const scope = {resolve:(key:string)=>key==='tracking' ? {db:pg} : query} as any
  const worker = dispatcher(scope)
  assert.equal((await worker.dispatch()).processed,3)
  const first = (await rows(pg)).find(row=>row.entity_id==='first')!
  assert.equal(first.status,'partial_failed')
  assert.equal(first.retry_count,1)
  assert.equal(first.last_error,'GA4 HTTP 503')
  assert.deepEqual(zernio.slice().sort(),['std_pay_first','web_add_to_cart','web_contact'])
  assert.equal(ga.length,1)
  assert.equal(ga[0].client_id,hints.ga_client_id)
  assert.equal(ga[0].events[0].params.session_id,Number(hints.ga_session_id))
  assert.equal(ga[0].events[0].params.transaction_id,'std_pay_first')
  assert.doesNotMatch(JSON.stringify(publicEvent(first as any)),/ga_client_id|ga_session_id|192\.0\.2\.1/)
  await pg.query('UPDATE d4u_tracking_outbox_event SET next_retry_at=now() WHERE id=$1',[first.id])
  assert.equal((await worker.dispatch()).processed,1)
  assert.equal(ga.length,2)
  assert.deepEqual(ga[1],ga[0])
  assert.equal(zernio.length,3)
  await order('second')
  await worker.dispatch()
  const second = (await rows(pg)).find(row=>row.entity_id==='second')!
  assert.equal(second.status,'partial_failed')
  await worker.replay(second.id)
  assert.equal(ga.length,3)
  assert.deepEqual(zernio.slice(3),['std_pay_second','std_pay_second'])

  process.env.ANALYTICS_GA4_MP_ENABLED='false'
  await order('third')
  await dispatcher(scope).dispatch()
  assert.equal(ga.length,3)
  assert.equal(zernio.at(-1),'std_pay_third')
  const outbox = await rows(pg)
  assert.ok(outbox.every(r=>r.status==='sent' && r.dispatched_at))
  const logs = (await pg.query<Row>('SELECT * FROM d4u_tracking_delivery_log')).rows
  assert.deepEqual(logs.map(l=>[l.event_id,l.adapter,l.status].join('/')).sort(),[
    'std_pay_first/ga4_mp/failed','std_pay_first/ga4_mp/sent','std_pay_first/zernio/sent',
    'std_pay_second/ga4_mp/sent','std_pay_second/zernio/failed','std_pay_second/zernio/sent',
    'std_pay_third/zernio/sent','web_add_to_cart/zernio/sent','web_contact/zernio/sent',
  ])
  assert.doesNotMatch(JSON.stringify([outbox,logs]),/ga-private|zernio-private|api_secret/)
  assert.doesNotMatch(JSON.stringify([ga,logs]),/@example|12025550123|Seattle|192\.0\.2\.1|owner/)
  assert.doesNotMatch(JSON.stringify(logs),/123456789\.1767225600|1767225650/)
})

test('GA retries sign-up automatically and refund by replay without repeating Zernio POST or DELETE',async t=>{
  productionTracking(t)
  Object.assign(process.env,gaProduction)
  const pg = await setup(t)
  const hints = {ga_client_id:'123.456',ga_session_id:'1767225650'}
  await mergeAttribution(pg,{entity_type:'customer',entity_id:'cus_test'},{last_touch:hints})
  await registration(pg,'cus_test','google')
  await projectNativeOrder(pg,{id:'order_test',currency_code:'usd',items:[],customer_id:'cus_test',
    payment_collections:[{payments:[{id:'pay_123',currency_code:'usd',captured_at:new Date().toISOString(),
      captures:[{amount:30}],refunds:[{id:'adjust',status:'succeeded',amount:'3.25',created_at:new Date().toISOString()}]}]}]},
    undefined,{refundOnly:true})
  const ga: Row[] = [], zernio: string[] = []
  t.mock.method(globalThis,'fetch',async (url: string,init: RequestInit)=>{
    if (url.startsWith('https://www.google-analytics.com/mp/collect?')) {
      const body = JSON.parse(String(init.body))
      ga.push(body)
      const first = ga.filter(b=>b.events[0].name===body.events[0].name).length===1
      return new Response(null,{status:first ? 503 : 204})
    }
    zernio.push(init.method+' '+new URL(url).pathname)
    if (init.method==='DELETE') {
      assert.equal(init.body,undefined)
      return new Response(null,{status:204})
    }
    assert.equal(JSON.parse(String(init.body)).events[0].eventName,'CompleteRegistration')
    return Response.json({queuedDestinations:1},{status:202})
  })
  const query = {graph:async()=>({data:[{email:'private@example.test',phone:'12025550123'}]})}
  const worker = dispatcher({resolve:(key:string)=>key==='tracking' ? {db:pg} : query} as any)
  assert.deepEqual(await worker.dispatch(),{processed:2})
  const [signup,refund] = await rows(pg)
  assert.equal(signup.status,'partial_failed')
  assert.equal(refund.status,'partial_failed')
  await pg.query('UPDATE d4u_tracking_outbox_event SET next_retry_at=now() WHERE id=$1',[signup.id])
  assert.deepEqual(await worker.dispatch(),{processed:1})
  assert.deepEqual(await worker.replay(refund.id),{event_id:'ref_adjust',processed:1})
  assert.deepEqual(zernio,['POST /v2/tracking/events','DELETE /v2/tracking/events/std_pay_pay_123'])
  assert.equal(ga.length,4)
  assert.deepEqual(ga.slice(2),ga.slice(0,2))
  assert.equal(ga[0].client_id,hints.ga_client_id)
  assert.deepEqual(ga[0].events,[{name:'sign_up',params:{method:'google',session_id:1767225650,engagement_time_msec:1}}])
  assert.deepEqual(ga[1].events,[{name:'refund',params:{transaction_id:'std_pay_pay_123',currency:'USD',value:3.25,order_source:'standard',engagement_time_msec:1,session_id:1767225650}}])
  assert.ok((await rows(pg)).every(r=>r.status==='sent'))
  const logs = (await pg.query<Row>('SELECT * FROM d4u_tracking_delivery_log')).rows
  for (const row of [signup,refund]) {
    assert.deepEqual(logs.filter(l=>l.outbox_event_id===row.id).map(l=>l.adapter+'/'+l.status).sort(),
      ['ga4_mp/failed','ga4_mp/sent','zernio/sent'])
  }
  assert.doesNotMatch(JSON.stringify(ga),/cus_test|user_id|private|@example|12025550123/)
  assert.doesNotMatch(JSON.stringify(logs),/123\.456|1767225650|private|@example|12025550123|api_secret/)
})

test('GA-only dispatch previews sign-up and custom card receipts, leaving manual tranches and refunds for Zernio',async t=>{
  productionTracking(t)
  Object.assign(process.env,gaProduction,{ANALYTICS_ZERNIO_ENABLED:'false',ANALYTICS_GA4_MP_MODE:'dry_run'})
  const {pg,rt,draft,card,settle,pay} = await trackedFixture(t)
  const order = await draft({sku:'RING'})
  const issued = await card([{custom_order_id:order.id,amount_cents:10000}])
  const deposit = await settle(issued.access_token,'deposit')
  const manual = await pay(order.id,25000,'manual')
  await registration(pg,'cus_test')
  for (const tranche_id of [deposit.receipts[0].tranche_id,manual.tranche_id]) {
    const r=await historicalRefund(rt,1010,{order:order.id,tranche:tranche_id})
    await customReceipt(pg,order,{payment_id:tranche_id,refund_id:r.id,value_cents:1010,payment_stage:'refund',
      card_id:tranche_id===manual.tranche_id?undefined:issued.id,time:r.completed_at})
  }
  const send = t.mock.method(globalThis,'fetch',async()=>{throw new Error('No network')})
  const scope = {resolve:(key:string)=>key==='tracking' ? {db:pg} : {graph:async()=>({data:[]})}} as any
  const worker = dispatcher(scope)
  assert.deepEqual(await worker.dispatch(),{processed:3})
  assert.deepEqual(await worker.dispatch(),{processed:0})
  const all = await rows(pg)
  assert.deepEqual(all.map(r=>r.status),['skipped_dry_run','pending','skipped_dry_run','skipped_dry_run','pending'])
  assert.equal(all[3].payload_json.metadata.payment_card_id,issued.id)
  assert.equal(all[4].payload_json.metadata.payment_card_id,undefined)
  const logs = (await pg.query<Row>('SELECT * FROM d4u_tracking_delivery_log ORDER BY created_at')).rows
  assert.equal(logs.length,3)
  assert.ok(logs.every(l=>l.adapter==='ga4_mp' && l.status==='skipped_dry_run'))
  const [wire,signup,refund] = logs.map(log=>log.request_summary_json.body.events[0])
  assert.equal(wire.name,'purchase')
  assert.equal(wire.params.transaction_id,all[0].event_id)
  assert.equal(wire.params.value,100)
  assert.equal(wire.params.order_source,'custom_card')
  assert.equal(wire.params.payment_method,'paypal')
  assert.equal(wire.params.payment_type,'paypal')
  assert.equal(wire.params.payment_stage,'custom_deposit')
  assert.deepEqual(signup,{name:'sign_up',params:{method:'unknown',engagement_time_msec:1}})
  assert.deepEqual(refund,{name:'refund',params:{transaction_id:wire.params.transaction_id,currency:'USD',value:10.1,order_source:'custom_card',payment_method:'paypal',payment_type:'paypal',engagement_time_msec:1}})
  assert.doesNotMatch(JSON.stringify(logs),/ga-private|RING|api_secret|@example/)
  process.env.ANALYTICS_ZERNIO_MODE='dry_run'
  assert.deepEqual(await dispatcher(scope).dispatch(),{processed:2})
  const {rows:reversals} = await pg.query<Row>('SELECT * FROM d4u_tracking_delivery_log WHERE event_id=$1 ORDER BY adapter',[all[4].event_id])
  assert.deepEqual(reversals.map(l=>[l.adapter,l.status,l.request_summary_json.method]),[
    ['ga4_mp','not_supported_by_platform',undefined],['zernio','skipped_dry_run','DELETE'],
  ])
  assert.equal((await rows(pg))[4].status,'skipped_dry_run')
  assert.equal(await worker.replay(all[4].id),undefined)
  assert.deepEqual(await dispatcher(scope).replay(all[4].id),{event_id:all[4].event_id,processed:1})
  const {rows:afterReplay} = await pg.query<Row>('SELECT adapter FROM d4u_tracking_delivery_log WHERE event_id=$1 ORDER BY adapter',[all[4].event_id])
  assert.deepEqual(afterReplay.map(l=>l.adapter),['ga4_mp','zernio','zernio'])
  assert.equal(send.mock.callCount(),0)
})

test('card lookup outages keep the original view and never expose lookup details',async t=>{
  const pg = await setup(t) // No customization table.
  const warn = t.mock.method(console,'warn',()=>{})
  const body = {event_id:'view',source:'app',event_name:'payment_card_viewed',metadata:{payment_card_id:'PC-123'}}
  assert.deepEqual(await http(pg)(storeEvent,{body}),{status:202,data:{event_id:'view',queued:true}})
  assert.deepEqual((await rows(pg))[0].payload_json.metadata,body.metadata)
  assert.deepEqual(warn.mock.calls.map(c=>c.arguments),[['Payment card tracking lookup failed']])
})

test('Store rejects forged conversions, protected targets and reserved keys. Admin permissions, preview, replay and filters use persisted data',async t=>{
  const pg = await setup(t)
  const call = http(pg)
  const original = {...process.env}
  t.after(()=>{process.env=original})
  Object.assign(process.env,{ANALYTICS_ZERNIO_MODE:'dry_run',ANALYTICS_ZERNIO_ENABLED:'false',
    ANALYTICS_ZERNIO_API_KEY:'private-key',ANALYTICS_ZERNIO_TEST_CODE:'secret-code',ANALYTICS_STORE_OUTBOX_EVENTS:'lead'})
  const send = t.mock.method(globalThis,'fetch',async()=>{throw new Error('No network')})
  const base = {event_name:'lead',event_id:'client',source:'app'}
  for (const event_name of SERVER_TRACKING_EVENTS)
    assert.equal((await call(storeEvent,{body:{...base,event_name}})).status,400)
  for (const extra of [{event_id:'ref_123'},{metadata:{api_key:'secret'}},{source:'server'}])
    assert.equal((await call(storeEvent,{body:{...base,...extra}})).status,400)
  const customer = {auth_context:{actor_type:'customer',actor_id:'buyer'}}
  for (const body of [{customer_id:'victim'},{cart_id:'cart'}])
    assert.equal((await call(storeAttribution,{body,...customer})).status,403)
  assert.equal((await call(storeAttribution,{body:{order_id:'x',anonymous_id:'a'}})).status,400)
  const ad_id = '420123456789012347'
  assert.equal((await call(storeAttribution,{body:{anonymous_id:'session_a',first_touch:{ad_id,utm_source:'ad'}}})).status,200)
  assert.equal((await call(storeAttribution,{...customer,body:{customer_id:'buyer',anonymous_id:'session_a'}})).status,200)
  assert.equal((await attribution(pg,'customer','buyer')).first_ad_id,ad_id)
  for (const queued of [true,false])
    assert.equal((await call(storeEvent,{...customer,body:base})).data.queued,queued)
  const staff = {auth_context:{actor_type:'user',actor_id:'staff'},method:'GET',originalUrl:'/admin/tracking/events',
    staff_grant:{enabled:true,pages:['tracking']}}
  const admin = {...staff,staff_grant:{...staff.staff_grant,super_admin:true}}
  for (const handler of [overview,events,attributions,detail,dispatch,replay]) {
    assert.equal((await call(handler)).status,401)
    assert.equal((await call(handler,{...staff,staff_grant:{enabled:true,pages:[]}})).status,403)
  }
  assert.equal((await call(dispatch,{...staff,method:'POST'})).status,403)
  assert.equal((await call(dispatch,{...admin,method:'POST'})).data.processed,1)
  const page = await call(events,{...staff,query:{status:'skipped_dry_run',event_name:'lead',q:'cli'}})
  assert.equal(page.data.count,1)
  const params = {id:page.data.events[0].id}
  assert.ok(page.data.events[0].dispatched_at)
  assert.equal((await call(attributions,{...staff,query:{entity_type:'customer',ad_id,utm_source:'ad'}})).data.count,1)
  const summary = (await call(overview,admin)).data
  assert.equal(summary.counts.skipped_dry_run,1)
  assert.equal(summary.success_rate_24h,null)
  assert.equal(summary.test_code_configured,true)
  assert.doesNotMatch(JSON.stringify(summary),/secret-code|private-key/)
  assert.equal((await call(replay,{...admin,params,method:'POST'})).data.event_id,'client')
  const view = (await call(detail,{...staff,params})).data
  assert.equal(view.deliveries.length,2)
  assert.equal(view.deliveries[0].request_summary_json.body.events[0].eventName,'Lead')
  assert.match(view.deliveries[0].request_summary_json.body.events[0].user.email,/^[a-f0-9]{64}$/)
  assert.doesNotMatch(JSON.stringify(view),/private-key|secret-code|example.test|12125550111|lease_token/)
  assert.equal(send.mock.callCount(),0)
})

test('server conversions take priority, retries are capped and failures have no dispatch timestamp',async t=>{
  const pg = await setup(t)
  const target = {entity_type:'session' as const,entity_id:'s'}
  const lead = parseStoreTrackingEvent({event_id:'older',event_name:'lead',source:'app'})
  await enqueue(pg,target,lead)
  await pg.query("UPDATE d4u_tracking_outbox_event SET next_retry_at=now()-interval '1 hour'")
  await registration(pg,'cus_123')
  const attempts: string[] = []
  const worker = new TrackingDispatcher(pg,[{name:'ga4_mp',enabled:true,mode:'test',async deliver(event) {
    attempts.push(event.event_id)
    return event.source==='server'
      ? {status:'failed',request:{},retry:true,httpStatus:429,retryAfterMs:Number.MAX_SAFE_INTEGER}
      : {status:'failed',request:{},retry:false}
  }}])
  assert.equal((await worker.dispatch(1)).processed,1)
  assert.deepEqual(attempts,['cust_reg_cus_123'])
  const retry = (await rows(pg)).find(row=>row.source==='server')!
  assert.equal(retry.status,'failed')
  assert.equal(retry.dispatched_at,null)
  assert.equal(retry.lease_token,null)
  assert.equal(new Date(retry.next_retry_at).getTime()-new Date(retry.updated_at).getTime(),3_600_000)
  assert.equal(await worker.replay(retry.id),undefined)
  assert.equal((await worker.dispatch()).processed,1)
  assert.deepEqual(attempts,['cust_reg_cus_123','older'])
  const terminal = (await rows(pg)).find(row=>row.source==='app')!
  assert.equal(terminal.status,'failed')
  assert.equal(terminal.next_retry_at,null)
  assert.equal(terminal.dispatched_at,null)
})

test('standard purchases and registration enrich identities at delivery and hash previews',async t=>{
  const pg = await setup(t)
  const original = {...process.env}
  t.after(()=>{process.env=original})
  Object.assign(process.env,{ANALYTICS_ZERNIO_MODE:'dry_run',ANALYTICS_ZERNIO_ENABLED:'false'})
  const orders = ['order','fallback','known']
  for (const id of orders) {
    await projectNativeOrder(pg,{id,currency_code:'usd',customer_id:'cus_'+id,
      items:[],payment_collections:[{payments:[{id,currency_code:'usd',captured_at:'2026-01-01',
        captures:[{amount:1}],refunds:[]}]}]})
  }
  await registration(pg,'cus_registered')
  const lookedUp: string[] = []
  const query = {graph:async ({entity,filters}:Row)=>{
    if (entity==='customer') return {data:[{
      first_name:'Buyer',addresses:[{is_default_billing:true,city:'London',phone:'202-555-0001'}],
      email:filters.id==='cus_fallback' ? ' ' : 'buyer@example.test',phone:filters.id==='cus_known' ? '+1 555 0123' : ' '}]}
    lookedUp.push(filters.id)
    return {data:[{email:'order@example.test',billing_address:{phone:'+1 555 0456',city:'Paris',country_code:'FR'}}]}
  }}
  const worker = dispatcher({resolve:(key:string)=>key==='tracking' ? {db:pg} : query} as any)
  assert.equal((await worker.dispatch()).processed,4)
  assert.deepEqual(lookedUp.sort(),['fallback','known','order'])
  const logs = (await pg.query<Row>('SELECT event_id,request_summary_json FROM d4u_tracking_delivery_log')).rows
  assert.equal(logs.length,4)
  const digest = (s:string)=>createHash('sha256').update(s).digest('hex')
  for (const log of logs) {
    const user = log.request_summary_json.body.events[0].user
    assert.equal(user.email,digest(log.event_id==='std_pay_fallback' ? 'order@example.test' : 'buyer@example.test'))
    assert.equal(user.firstName,digest('Buyer'))
    if (log.event_id==='cust_reg_cus_registered') {
      assert.equal(user.city,digest('London'))
      assert.equal(user.phone,digest('2025550001'))
      continue
    }
    assert.equal(user.city,digest('Paris'))
    assert.equal(user.country,digest('fr'))
    assert.equal(user.phone,digest(log.event_id==='std_pay_known' ? '15550123' : '15550456'))
  }
  assert.doesNotMatch(JSON.stringify([logs,await rows(pg)]),/example.test|15550123|15550456/)
})

function mockZernio(t: TestContext) {
  const original = {...process.env}
  t.after(()=>{process.env=original})
  Object.assign(process.env,{ANALYTICS_ZERNIO_MODE:'test',ANALYTICS_ZERNIO_ENABLED:'true',
    ANALYTICS_ZERNIO_TEST_CODE:'test',ANALYTICS_ZERNIO_PROFILE_ID:'profile',ANALYTICS_ZERNIO_API_KEY:'fixture',
    ANALYTICS_ZERNIO_DESTINATION_IDS:'',ANALYTICS_STOREFRONT_ORIGIN:'https://store.test'})
  const calls: Row[] = []
  t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
    calls.push(JSON.parse(String(init.body)).events[0])
    return Response.json({queuedDestinations:1},{status:202})
  })
  return calls
}

test('dispatcher supplies storefront source URLs for server and Store events without landing pages',async t=>{
  const pg = await setup(t)
  const calls = mockZernio(t)
  const call = http(pg)
  await registration(pg,'cus_registered')
  await projectNativeOrder(pg,{id:'order',currency_code:'usd',customer_id:'cus_buyer',items:[],
    payment_collections:[{payments:[{id:'paid',currency_code:'usd',captured_at:new Date().toISOString(),
      captures:[{amount:12}],refunds:[]}]}]})
  const paths = {contact:'/contact',lead:'/contact',add_to_cart:'/shop',begin_checkout:'/checkout',add_payment_info:'/checkout'}
  for (const event_name of Object.keys(paths)) {
    const body = {event_name,event_id:'web_'+event_name,source:'web',attribution:{anonymous_id:'visitor'},
      metadata:event_name==='contact' ? {channel:'whatsapp',placement:'pdp'} : {}}
    assert.equal((await call(storeEvent,{body})).data.queued,true)
  }
  const query = {graph:async()=>({data:[{email:'buyer@example.test'}]})}
  const worker = dispatcher({resolve:(key:string)=>key==='tracking' ? {db:pg} : query} as any)
  const expected = new Map([['cust_reg_cus_registered','/account/login'],['std_pay_paid','/checkout']])
  for (const [name,path] of Object.entries(paths)) expected.set('web_'+name,path)
  assert.equal((await worker.dispatch()).processed,expected.size)
  assert.equal(calls.length,expected.size)
  for (const wire of calls) {
    assert.equal(wire.actionSource,'web')
    assert.equal(wire.sourceUrl,'https://store.test'+expected.get(wire.eventId))
    assert.ok(expected.delete(wire.eventId))
  }
})

test('invoice dispatch verifies the winning frozen payer, holds mismatches and retries outages without PII',async t=>{
  const {pg} = await trackedFixture(t)
  await nativeReadFixture(pg)
  const calls = mockZernio(t)
  const address = {first_name:'Pat',last_name:'Payer',phone:'+1 (202) 555-0123',address_1:'Private street',
    city:'Seattle',province:'WA',postal_code:'98101',country_code:'US'}
  const graphs = new Map<string,Row>()
  for (const id of ['empty','recipient','mismatch','multiple','wrong_session','transient']) {
    const payment = {id:'pay_'+id,currency_code:'usd',amount:12,captured_at:new Date().toISOString(),
      payment_session_id:'session_'+id,provider_id:'provider',captures:[{amount:12}],refunds:[]}
    const order = {id,metadata:{is_invoice:true},currency_code:'usd',total:12,items:[],
      customer_id:id==='recipient' ? 'cus_owner' : null,email:id==='recipient' ? 'owner@example.test' : null,
      billing_address:{first_name:'Owner',city:'Boston'},payment_collections:[{id:'pc_'+id,payments:[payment]}]}
    const freeze = (ua:string,email='Payer@Example.test')=>freezePaymentContact(pg,{
      payerClient:{client_ip_address:'192.0.2.40',client_user_agent:ua},session_id:payment.payment_session_id,collection_id:'pc_'+id,provider_id:'provider',
      target_type:'invoice',target_id:id==='wrong_session' ? 'other' : id,payment_version:'0',
      owner_email:order.email,customer_id:order.customer_id,email,
      billing_address:address,shipping_address:address,amount:12,currency_code:'usd'})
    await freeze('Invoice browser')
    await freeze('Later device')
    await assert.rejects(freeze('Later device','changed@example.test'),/SESSION_CONTACT_CONFLICT/)
    if (order.customer_id) await mergeAttribution(pg,{entity_type:'customer',entity_id:order.customer_id},{
      anonymous_id:'owner',last_touch:{fbp:'ownerCookie',client_ip_address:'192.0.2.191',client_user_agent:'Owner'} as Row})
    await projectNativeOrder(pg,order)
    if (id==='mismatch') payment.id='pay_unrelated'
    if (id==='multiple') order.payment_collections[0].payments.push({...payment,id:'pay_extra'})
    graphs.set(id,order)
  }
  let unavailable = true
  const query = {graph:async ({entity,filters}:Row)=>{
    assert.equal(entity,'order')
    if (filters.id==='transient' && unavailable) throw new Error('PII: outage@example.test')
    return {data:[graphs.get(filters.id)]}
  }}
  const worker = dispatcher({resolve:(key:string)=>key==='tracking' ? {db:pg} : query} as any)
  assert.equal((await worker.dispatch()).processed,6)
  assert.deepEqual(calls.map(w=>w.eventId).sort(),['inv_pay_pay_empty','inv_pay_pay_recipient'])
  const results = await rows(pg)
  for (const row of results.filter(r=>['mismatch','multiple','wrong_session'].includes(r.entity_id))) {
    assert.equal(row.status,'failed')
    assert.equal(row.last_error,'Invoice payer binding conflict')
    assert.equal(row.next_retry_at,null)
  }
  const transient = results.find(r=>r.entity_id==='transient')!
  assert.equal(transient.status,'failed')
  assert.equal(transient.retry_count,1)
  assert.ok(transient.next_retry_at)
  unavailable=false
  await pg.query('UPDATE d4u_tracking_outbox_event SET next_retry_at=now() WHERE id=$1',[transient.id])
  assert.equal((await worker.dispatch()).processed,1)
  assert.equal(calls[2].eventId,'inv_pay_pay_transient')
  for (const wire of calls) {
    assert.equal(wire.sourceUrl,'https://store.test/tracking/meta-payment')
    assert.deepEqual(wire.user,{email:'payer@example.test',phone:'12025550123',firstName:'Pat',lastName:'Payer',
      city:'Seattle',state:'WA',zip:'98101',country:'us',ipAddress:'192.0.2.40',userAgent:'Invoice browser'})
  }
  const logs = (await pg.query<Row>('SELECT * FROM d4u_tracking_delivery_log')).rows
  assert.equal(logs.length,7)
  assert.doesNotMatch(JSON.stringify([logs,results,await rows(pg)]),/@example|12025550123|555-0123|Private street|Seattle|98101|Invoice browser|192\.0\.2\.40/)
  assert.equal(logs.find(l=>l.status==='sent')!.request_summary_json.body.events[0].user.email,
    createHash('sha256').update('payer@example.test').digest('hex'))
})

test('generated tranche UUIDs always retain the same custom Purchase ID even with checksum-like digit runs',()=>{
  const id = 'tr_abc40000-0000-4000-8001-abcdefabcdef'
  assert.equal(purchaseEventId('custom',id),'cst_pay_'+id)
  assert.throws(()=>purchaseEventId('custom',id+'extra'),/Invalid text/)
  assert.throws(()=>purchaseEventId('invoice',id),/Invalid text/)
})

test('custom card Purchase uses the winning frozen billing identity, never owner data or a conflicting payer',async t=>{
  const {pg,rt,draft,card} = await trackedFixture(t)
  const psp = protocolFixture()
  rt.intentGateway = psp.gateway
  const address = {first_name:'Recipient',last_name:'Lee',address_1:'1 Ship St',phone:'2065552101',
    country_code:'us',province:'WA',city:'Seattle',postal_code:'98101'}
  for (const state of ['valid','mismatch','missing']) {
    const order = await draft({attribution:{anonymous_id:'owner-id',first_touch:{fbp:'owner-cookie',landing_page:'/owner'}}})
    const issued = await card([{custom_order_id:order.id,amount_cents:1500}])
    const response = await http(pg)(cardIntent,{method:'POST',params:{token:issued.access_token},ip:'127.0.0.1',
      scope:{resolve:()=>rt},headers:{'x-forwarded-for':'127.0.0.1, 192.0.2.33','user-agent':'Card browser'},
      body:{payment_provider:'ocean_card',ocean_card_mode:'embedded',idempotency_key:state,terms_accepted:true,
        contact_version:1,email:'payer@example.test',shipping_address:address,same_address:false,
        billing_address:{...address,first_name:'Pat',phone:'2065552123',city:'Boston',province:'MA',postal_code:'02110'}}})
    assert.equal(response.status,201,JSON.stringify(response.data))
    const i = response.data
    assert.doesNotMatch(JSON.stringify(i),/Card browser|192\.0\.2\.33|payer_client/)
    await confirmCustomWebhook(rt,'ocean',i.intent_no,psp.oceanNotice(i.session!.fields,'op-'+state))
    if (state==='mismatch') await pg.query("UPDATE d4u_payment_contact SET target_id='other' WHERE session_id=$1",[i.intent_no])
    if (state==='missing') await pg.query('DELETE FROM d4u_payment_contact WHERE session_id=$1',[i.intent_no])
  }
  const calls = mockZernio(t)
  const worker = dispatcher({resolve:(key:string)=>{assert.equal(key,'tracking');return {db:pg}}} as any)
  assert.equal((await worker.dispatch()).processed,3)
  assert.equal(calls.length,1)
  assert.equal(calls[0].eventName,'Purchase')
  assert.equal(calls[0].sourceUrl,'https://store.test/tracking/meta-payment')
  assert.deepEqual(calls[0].user,{email:'payer@example.test',phone:'12065552123',firstName:'Pat',lastName:'Lee',
    city:'Boston',state:'MA',zip:'02110',country:'us',ipAddress:'192.0.2.33',userAgent:'Card browser'})
  const results = await rows(pg)
  assert.equal(results.filter(r=>r.status==='failed' && r.last_error==='Card payer binding conflict').length,2)
  const logs = (await pg.query('SELECT * FROM d4u_tracking_delivery_log')).rows
  assert.doesNotMatch(JSON.stringify([logs,results]),/payer@example|2065552123|1 Ship St|Boston|02110|Card browser|192\.0\.2\.33/)
})

test('private payment submissions keep only a page UUID and request context, never account or prior attribution',async t=>{
  const pg = await setup(t)
  const calls = mockZernio(t)
  const id = '6e85b549-467c-4d20-873c-e5161ef82d2d'
  const call = http({query:(sql,params)=>{
    assert.doesNotMatch(sql,/d4u_attribution_record/)
    return pg.query(sql,params)
  }})
  const headers = {'x-real-ip':'192.0.2.17','user-agent':'Browser'}
  const auth_context = {actor_type:'customer',actor_id:'owner'}
  for (const page_type of ['payment_card_invoice','payment_card_custom']) {
    const body = {event_name:'add_payment_info',event_id:'web_'+page_type,source:'web',metadata:{page_type},
      attribution:{anonymous_id:id,zernio_visitor_id:'old',first_touch:{fbp:'old'},last_touch:{fbclid:'old'}}}
    for (const attribution of [{anonymous_id:'user123'},{anonymous_id:'a'.repeat(43)},{anonymous_id:id,email:'a@example.test'}])
      assert.equal((await call(storeEvent,{headers,body:{...body,attribution}})).status,400)
    assert.equal((await call(storeEvent,{headers,auth_context,body})).data.queued,true)
  }
  for (const row of await rows(pg)) {
    assert.equal(row.customer_id,null)
    assert.equal(row.entity_type,'session')
    assert.deepEqual(row.payload_json.attribution,{anonymous_id:id})
  }
  const worker = dispatcher({resolve:()=>({db:pg})} as any)
  assert.equal((await worker.dispatch()).processed,2)
  assert.equal(calls.length,2)
  for (const wire of calls) {
    assert.equal(wire.sourceUrl,'https://store.test/tracking/meta-payment')
    assert.deepEqual(wire.user,{externalId:id,ipAddress:'192.0.2.17',userAgent:'Browser'})
  }
  const logs = (await pg.query('SELECT * FROM d4u_tracking_delivery_log')).rows
  assert.ok(!JSON.stringify(logs).includes(id))
})

test('dispatcher persists partial failure, honors Retry-After, stops unsupported refunds and serializes replay',async t=>{
  const pg = await setup(t)
  const target = {entity_type:'session' as const,entity_id:'s'}
  const event = parseStoreTrackingEvent({event_id:'client',event_name:'lead',source:'web',attribution:{anonymous_id:'session_anon'}})
  await enqueue(pg,target,event)
  const calls: string[] = []
  const adapter = new ZernioTrackingAdapter(zernioConfig({ANALYTICS_ZERNIO_MODE:'test',ANALYTICS_ZERNIO_ENABLED:'true',
    ANALYTICS_ZERNIO_TEST_CODE:'code',ANALYTICS_ZERNIO_PROFILE_ID:'profile',ANALYTICS_ZERNIO_API_KEY:'private'}),async (_,init)=>{
    calls.push(new Headers(init?.headers).get('Idempotency-Key')!)
    if (init?.method==='DELETE') return Response.json({code:'not_supported'},{status:422})
    if (calls.length===1) return Response.json({destinations:[{eventsFailed:1,failures:[{reason:'bad pixel'}]}]})
    if (calls.length===2) return Response.json({},{status:429,headers:{'Retry-After':'120'}})
    return Response.json({destinations:[{eventsFailed:0}]})
  })
  const worker = new TrackingDispatcher(pg,[adapter])
  assert.equal((await worker.dispatch()).processed,1)
  const [row] = await rows(pg)
  assert.equal(row.status,'partial_failed')
  assert.equal(row.dispatched_at,null)
  assert.match(row.last_error,/bad pixel/)
  await worker.replay(row.id)
  assert.ok(new Date((await rows(pg))[0].next_retry_at).getTime()-Date.now()>115000)
  assert.equal((await worker.dispatch()).processed,0)
  assert.equal(await worker.replay(row.id),undefined)
  await pg.query("UPDATE d4u_tracking_outbox_event SET next_retry_at=now() WHERE id=$1",[row.id])
  await Promise.all([worker.replay(row.id),worker.replay(row.id)])
  assert.equal((await rows(pg))[0].status,'sent')
  assert.ok((await rows(pg))[0].dispatched_at)
  assert.equal(await worker.replay(row.id),undefined)
  assert.deepEqual(calls,['client','client','client'])
  await enqueue(pg,target,{...event,attribution:{},source:'server',event_id:'ref_1',event_name:'order_refunded',metadata:{original_event_id:'std_pay_1'}})
  await worker.dispatch()
  assert.equal((await worker.dispatch()).processed,0)
  const last = (await rows(pg))[1]
  assert.equal(last.next_retry_at,null)
  assert.equal(await worker.replay(last.id),undefined)
  assert.equal((await pg.query<Row>("SELECT status FROM d4u_tracking_delivery_log WHERE event_id='ref_1'")).rows[0].status,
    'not_supported_by_platform')
})

test('Contact keeps controlled metadata, captures server context and isolates payment views',async t=>{
  const pg = await setup(t)
  const call = http(pg)
  const headers = {'x-forwarded-for':'invalid, , 2001:db8::1, 192.0.2.1','x-real-ip':'192.0.2.2',
    'user-agent':'browser/'.padEnd(600,'a')}
  const source = {anonymous_id:'visitor',first_touch:{fbclid:'first'}}
  await call(storeAttribution,{body:source,headers})
  const saved = await attribution(pg,'session','visitor')
  assert.doesNotMatch(JSON.stringify(saved),/2001:db8|browser\//)
  const hints = openTracking('device',(saved.last_touch_json as Row).client_enc)
  assert.equal(hints.client_ip_address,'2001:db8::1')
  assert.equal(hints.client_user_agent.length,512)
  const metadata = {channel:'whatsapp',placement:'pdp_custom_quote',product_id:'prod_1',product_handle:'ring'}
  const body = {event_name:'contact',event_id:'web_contact',source:'web',metadata,attribution:source}
  assert.equal((await call(storeEvent,{headers:{...headers,'x-forwarded-for':'bad'},body})).data.queued,true)
  assert.equal((await call(storeEvent,{headers,body:{...body,event_id:'view',event_name:'payment_card_viewed',
    metadata:{payment_card_id:'order_a'}}})).data.queued,true)
  assert.equal((await call(storeEvent,{headers,body:{...body,event_id:'payment',event_name:'add_payment_info',attribution:{},
    currency:'usd',value_cents:1234,metadata:{page_type:'payment_card_invoice'}}})).data.queued,true)
  const [contact,view,payment] = await rows(pg)
  assert.deepEqual(payment.payload_json.attribution,{})
  assert.equal(payment.payload_json.value_cents,1234)
  assert.equal(payment.payload_json.currency,'USD')
  assert.deepEqual(contact.payload_json.metadata,metadata)
  assert.doesNotMatch(JSON.stringify([contact,payment]),/192\.0\.2|2001:db8|browser\//)
  assert.equal(openTracking('device',contact.payload_json.client.client_enc).client_ip_address,'192.0.2.2')
  assert.equal(openTracking('device',payment.payload_json.client.client_enc).client_ip_address,'2001:db8::1')
  assert.equal(payment.customer_id,null)
  assert.equal(view.payload_json.client,undefined)
  assert.doesNotMatch(JSON.stringify([publicEvent(contact as any),publicEvent(payment as any)]),/client_ip_address|client_user_agent/)
  assert.deepEqual(view.payload_json.attribution,{})
  assert.equal((await call(storeEvent,{body:{...body,attribution:{last_touch:{client_ip_address:'192.0.2.2'}}}})).status,400)
})

test('a direct customer capture and replay return the exact recent tranche Purchase, never the order total',async t=>{
  const {pg,rt,draft} = await trackedFixture(t)
  rt.intentGateway = protocolFixture().gateway
  const order = await draft({sku:'RING'})
  const actor = {type:'customer' as const,id:'cus_a'}
  const intent = await createPaymentIntent(rt,{id:order.id,actor,ip:'192.0.2.1',
    body:{payment_provider:'paypal_ppcp',amount_cents:1500,idempotency_key:'direct'}})
  const capture = (customer=actor)=>capturePublicIntent(rt,{actor:customer,id:intent.id,body:{order_id:order.id}}) as Promise<Row>
  await assert.rejects(capture({...actor,id:'another'}),{httpStatus:404})
  const result = await capture()
  const [event] = await rows(pg)
  assert.equal(event.event_id,'cst_pay_'+result.tranche_id)
  assert.deepEqual(result.tracking_purchases,[{event_id:event.event_id,currency:'USD',value_cents:1500,
    captured_at:event.payload_json.event_time,content_ids:['RING']}])
  assert.deepEqual(await capture(),result)
  assert.equal((await rows(pg)).length,1)
  for (const age of [48*60,-6]) {
    await pg.query("UPDATE d4u_custom_payment_tranche SET paid_at=now()-$1::int * interval '1 minute' WHERE id=$2",
      [age,result.tranche_id])
    const replay = await capture()
    assert.equal(replay.tranche_id,result.tranche_id)
    assert.equal(replay.tracking_purchases,undefined)
  }
})

test('checkout receipt cookie trims only content IDs before giving up on an oversized signal',()=>{
  const signal = {event_id:'std_pay_one',currency:'USD',value_cents:1750,captured_at:new Date().toISOString(),content_ids:['SKU']}
  const exact = {...signal,content_ids:['SKU'.padEnd(1500-JSON.stringify([signal]).length+3,'x')]}
  assert.equal(JSON.stringify([exact]).length,1500)
  assert.deepEqual(checkoutPurchaseSummary([exact]),[exact])
  const large = {...signal,content_ids:Array.from({length:300},(_,i)=>'SKU_'+i)}
  const second = {...signal,event_id:'std_pay_two'}
  assert.deepEqual(checkoutPurchaseSummary([large,second]),[{...signal,content_ids:[]},{...second,content_ids:[]}])
  assert.equal(large.content_ids.length,300)
  assert.deepEqual(checkoutPurchaseSummary(Array.from({length:40},(_,i)=>({...signal,event_id:'std_pay_'+i}))),[])
})

test('Store carries only the intervening dated click through a new campaign and respects a newer SDK cookie',async t=>{
  const pg = await setup(t)
  const call = http(pg)
  const anonymous_id = 'session_meta'
  const first_touch = {fbclid:'FirstClick',captured_at:'2026-01-01T00:00:00.000Z'}
  const click = {fbp:'browser',fbclid:'SecondClick',captured_at:'2026-01-02T00:00:00.000Z'}
  const campaign = {utm_source:'search',captured_at:'2026-01-03T00:00:00.000Z'}
  for (const last_touch of [click,campaign])
    assert.equal((await call(storeAttribution,{body:{anonymous_id,first_touch,last_touch}})).status,200)
  const fbc = 'fb.1.1767484800000.ThirdClick'
  for (const [index,last_touch] of [campaign,{fbc,captured_at:'2026-01-04T00:00:00.000Z'},first_touch].entries()) {
    const body = {event_id:'click_'+index,event_name:'add_to_cart',source:'web',attribution:{anonymous_id,last_touch}}
    assert.equal((await call(storeEvent,{body})).data.queued,true)
  }
  const [retained,newer,delayed] = await rows(pg)
  assert.deepEqual(retained.payload_json.attribution.last_touch,{...campaign,fbp:'browser',fbc:'fb.1.1767312000000.SecondClick'})
  assert.deepEqual(newer.payload_json.attribution.last_touch,{fbc,fbp:'browser',captured_at:'2026-01-04T00:00:00.000Z'})
  assert.deepEqual(delayed.payload_json.attribution.last_touch,{fbp:'browser',captured_at:first_touch.captured_at,fbc:'fb.1.1767312000000.SecondClick'})
  assert.equal((await call(storeAttribution,{auth_context:{actor_type:'customer',actor_id:'owner'},
    body:{anonymous_id,cart_id:'cart',last_touch:campaign}})).status,200)
  assert.equal((await attribution(pg,'cart','cart')).fbc,'fb.1.1767312000000.SecondClick')
})

test('Item 455 selects genuine visitor hints and normalizes only unambiguous phone prefixes',()=>{
  for (const ua of ['undici','Node','node-fetch/1.0','Node.js/24']) {
    assert.deepEqual(trackingClient({headers:{'x-forwarded-for':'127.0.0.2, ::1, ::ffff:127.0.0.1','user-agent':ua},ip:'::1'}),{})
  }
  assert.deepEqual(trackingClient({headers:{'x-forwarded-for':'bad, ::1, 2001:db8::1, 192.0.2.2','user-agent':'Browser'},ip:'127.0.0.1'}),
    {client_ip_address:'2001:db8::1',client_user_agent:'Browser'})
  for (const [input,country,output] of [
    ['(206) 555-0123','us','12065550123'],['4165550100','CA','14165550100'],['1 416 555 0100','ca','14165550100'],
    ['+44 20 7946 0958','us','442079460958'],['00442079460958','GB','442079460958'],['020 7946 0958','gb','442079460958'],
    ['06 12 34 56 78','fr','33612345678'],['0412 345 678','au','61412345678'],['2065550123','xx','2065550123'],
    ['12345','us',undefined],['+1 206 555 0101 ext 99','us',undefined],['a'.repeat(64),'us',undefined],
  ]) assert.equal(metaPhone(input,country),output)
})

test('Item 455 Store queues each floating click once and relays its exact flat metadata and ID',async t=>{
  const pg = await setup(t)
  const calls = mockZernio(t)
  const call = http(pg)
  const headers = {'x-forwarded-for':'::1, 192.0.2.3','user-agent':'Widget browser'}
  const actions = ['widget_open','more_options']
  for (const action of actions) {
    const metadata = {placement:'floating_contact_widget',action}
    const body = {event_name:'open_contact_widget',source:'web',event_id:'web_'+action,metadata,attribution:{anonymous_id:'visitor'}}
    for (const invalid of [{...metadata,action:'dismiss'},{...metadata,channel:'email'}])
      assert.equal((await call(storeEvent,{body:{...body,metadata:invalid},headers})).status,400)
    for (const queued of [true,false]) assert.deepEqual(await call(storeEvent,{body,headers}),
      {status:202,data:{event_id:body.event_id,queued}})
  }
  assert.equal((await dispatcher({resolve:()=>({db:pg})} as any).dispatch()).processed,2)
  assert.equal(calls.length,2)
  for (const action of actions) {
    const event = calls.find(e=>e.eventId==='web_'+action)!
    assert.equal(event.eventName,'OpenContactWidget')
    assert.equal(event.actionSource,'web')
    assert.equal(event.sourceUrl,'https://store.test/contact')
    assert.deepEqual(event.platformData,{placement:'floating_contact_widget',action})
    assert.deepEqual(event.user,{externalId:'visitor',ipAddress:'192.0.2.3',userAgent:'Widget browser'})
  }
})

test('Item 455 direct cart sync without campaign preserves hints through the native Purchase',async t=>{
  const pg = await setup(t)
  const calls = mockZernio(t)
  const result = await http(pg)(storeAttribution,{body:{cart_id:'cart_direct'},auth_context:{actor_type:'customer',actor_id:'owner'},
    headers:{'x-forwarded-for':'127.0.0.1, 192.0.2.82','user-agent':'Cart browser'}})
  assert.equal(result.status,200)
  const direct = await attribution(pg,'cart','cart_direct')
  assert.deepEqual(openTracking('device',(direct.last_touch_json as Row).client_enc),{client_ip_address:'192.0.2.82',client_user_agent:'Cart browser'})
  const campaign = {utm_source:'paid',captured_at:new Date().toISOString()}
  await mergeAttribution(pg,{entity_type:'cart',entity_id:'other'},{last_touch:campaign})
  await http(pg)(storeAttribution,{body:{cart_id:'other'},auth_context:{actor_type:'customer',actor_id:'owner'},
    headers:{'x-forwarded-for':'192.0.2.82','user-agent':'Cart browser'}})
  const updated = await attribution(pg,'cart','other')
  assert.equal(updated.last_utm_source,'paid')
  assert.deepEqual(openTracking('device',(updated.last_touch_json as Row).client_enc),
    openTracking('device',(direct.last_touch_json as Row).client_enc))
  assert.deepEqual(updated.last_touch_json,{...campaign,client_enc:(updated.last_touch_json as Row).client_enc})
  await projectNativeOrder(pg,{id:'order_direct',customer_id:'owner',currency_code:'usd',items:[],
    payment_collections:[{payments:[{id:'paid',currency_code:'usd',captured_at:new Date().toISOString(),
      captures:[{amount:12}],refunds:[]}]}]},'cart_direct')
  const query = {graph:async()=>({data:[{email:'user@example.test'}]})}
  await dispatcher({resolve:(key:string)=>key==='tracking' ? {db:pg} : query} as any).dispatch()
  assert.equal(calls[0].eventName,'Purchase')
  assert.equal(calls[0].user.ipAddress,'192.0.2.82')
  assert.equal(calls[0].user.userAgent,'Cart browser')
})

test('Item 455 legacy V1 mixed-case fbclid survives order projection and relay with original millisecond timestamp',async t=>{
  const pg = await setup(t)
  const calls = mockZernio(t)
  const captured_at = new Date(Date.now()-1000).toISOString()
  for (const length of [257,512]) {
    const fbclid = 'Az_7.b-X'.repeat(64).slice(0,length)
    await projectNativeOrder(pg,{id:'order_'+length,customer_id:'buyer',currency_code:'usd',items:[],
      metadata:{d4u_attribution_v1:{first_touch:{fbclid,captured_at,landing_path:'/shop'}}},
      payment_collections:[{payments:[{id:'pay_'+length,currency_code:'usd',captured_at:new Date().toISOString(),
        captures:[{amount:12}],refunds:[]}]}]})
  }
  const query = {graph:async()=>({data:[]})}
  await dispatcher({resolve:(key:string)=>key==='tracking' ? {db:pg} : query} as any).dispatch()
  assert.equal(calls.length,2)
  for (const length of [257,512]) {
    const wire = calls.find(e=>e.eventId==='std_pay_pay_'+length)!
    assert.equal(wire.user.clickIds.fbc,'fb.1.'+Date.parse(captured_at)+'.'+'Az_7.b-X'.repeat(64).slice(0,length))
  }
})

test('v3 Store and Outbox keep a sanitized same-origin page, preserve floating Contact IDs, and isolate payment URLs',async t=>{
  const pg = await setup(t)
  const calls = mockZernio(t)
  const call = http(pg)
  const origin = 'https://store.test'
  const page_url = origin+'/product/ring?token=secret&utm_medium=paid&email=a@example.test#hash'
  const attribution = {anonymous_id:'visitor',first_touch:{landing_page:'/first'},last_touch:{landing_page:'/last'}}
  const metadata = {placement:'floating_contact_widget',product_id:'prod_ring',pricing_mode:'custom_quote',page_type:'product'}
  const base = {source:'web',page_url,attribution,event_name:'contact'}
  for (const channel of ['sms','whatsapp','phone','copy_contact']) {
    const body = {...base,event_id:'web_'+channel,metadata:{...metadata,channel}}
    assert.equal((await call(storeEvent,{body})).data.queued,true)
    assert.equal((await call(storeEvent,{body})).data.queued,false)
  }
  const open = {...base,event_id:'web_open',event_name:'open_contact_widget',metadata:{...metadata,
    action:'widget_open',placement:'mobile_chat_drawer'}}
  assert.equal((await call(storeEvent,{body:open})).data.queued,true)
  for (const [event_id,url] of [['web_cross','https://other.test/'],['web_private',origin+'/checkout/t']])
    assert.equal((await call(storeEvent,{body:{...open,event_id,page_url:url}})).data.queued,true)
  assert.equal((await call(storeEvent,{body:{...base,event_name:'add_payment_info',event_id:'web_pay',
    metadata:{page_type:'payment_card_custom'},attribution:{anonymous_id:'6e85b549-467c-4d20-873c-e5161ef82d2d'},
    currency:'USD',value_cents:100}})).data.queued,true)
  const records = await rows(pg)
  assert.equal(records.length,8)
  assert.doesNotMatch(JSON.stringify(records),/secret|@example|other\.test|checkout\/t/)
  assert.equal((await dispatcher({resolve:()=>({db:pg})} as any).dispatch()).processed,8)
  for (const channel of ['sms','whatsapp','phone','copy_contact']) {
    const wire = calls.find(c=>c.eventId==='web_'+channel)!
    assert.equal(wire.eventName,'Contact')
    assert.equal(wire.sourceUrl,origin+'/product/ring?utm_medium=paid')
    assert.equal(wire.platformData.placement,metadata.placement)
    assert.equal(wire.platformData.channel,channel)
    assert.equal(wire.platformData.product_id,'prod_ring')
    assert.deepEqual(wire.platformData.content_ids,['prod_ring'])
  }
  assert.equal(calls.find(c=>c.eventId==='web_open')?.platformData.product_id,'prod_ring')
  for (const id of ['web_cross','web_private']) assert.equal(calls.find(c=>c.eventId===id)?.sourceUrl,origin+'/last')
  assert.equal(calls.find(c=>c.eventId==='web_pay')?.sourceUrl,origin+'/tracking/meta-payment')
})

test('v3 native receipts preserve exact cents, applied coupons and normalized payment providers only once',async t=>{
  const pg = await setup(t)
  const payment = {id:'pay_one',provider_id:'pp_oceanpayment_oceanpayment',data:{binding:{method:'ApplePay'}},
    currency_code:'usd',captured_at:new Date().toISOString(),captures:[{amount:55}],refunds:[]}
  const order = {id:'ord_one',currency_code:'usd',shipping_total:'1.25',tax_total:'0.00',
    items:[{id:'line',quantity:1,unit_price:50,adjustments:[{code:'SAVE-10'}]}],payment_collections:[{payments:[payment]}]}
  await projectNativeOrder(pg,order)
  await projectNativeOrder(pg,{...order,id:'ord_two',metadata:{is_invoice:true},payment_collections:[{payments:[
    {...payment,id:'pay_two',provider_id:'pp_paypal_paypal',data:undefined},
    {...payment,id:'pay_three',provider_id:'pp_oceanpayment-klarna_oceanpayment',data:undefined}]}]})
  const [single,...split] = await rows(pg)
  assert.deepEqual(single.payload_json.metadata,{order_id:'ord_one',coupon:'SAVE-10',shipping_cents:'125',
    tax_cents:'0',payment_method:'apple_pay'})
  assert.deepEqual(split.map(r=>r.payload_json.metadata.payment_method).sort(),['klarna','paypal'])
  for (const row of split) {
    assert.equal(row.order_type,'invoice')
    assert.equal(row.payload_json.metadata.shipping_cents,undefined)
    assert.equal(row.payload_json.metadata.tax_cents,undefined)
  }
  await projectNativeOrder(pg,{...order,payment_collections:[{payments:[{...payment,
    refunds:[{id:'ref_std_1',status:'succeeded',amount:10,created_at:new Date().toISOString()}]}]}]},undefined,{refundOnly:true})
  await projectNativeOrder(pg,{...order,id:'ord_two',metadata:{is_invoice:true},payment_collections:[{payments:[
    {...payment,id:'pay_two',provider_id:'pp_paypal_paypal',data:undefined,
      refunds:[{id:'ref_inv_1',status:'succeeded',amount:12,created_at:new Date().toISOString()}]}]}]},undefined,{refundOnly:true})
  const refunds = (await rows(pg)).filter(r=>r.event_name==='order_refunded')
  assert.deepEqual(refunds.map(r=>[r.order_type,r.payload_json.metadata.payment_method]),
    [['standard','apple_pay'],['invoice','paypal']])
})

test('customer login retains GA hints only on the claimed public session and matching touch',async t=>{
  const pg = await setup(t)
  const call = http(pg)
  const anonymous_id = 'ga_session'
  const touch = {utm_adset:'studio',captured_at:'2026-01-01T00:00:00.000Z'}
  const last_touch = {...touch,ga_client_id:'123.456',ga_session_id:'1767225650'}
  assert.equal((await call(storeAttribution,{body:{anonymous_id,last_touch}})).status,200)
  const bind = async (customer_id:string,last_touch:typeof touch)=>{
    assert.equal((await call(storeAttribution,{auth_context:{actor_type:'customer',actor_id:customer_id},
      body:{customer_id,anonymous_id,last_touch}})).status,200)
    return (await attribution(pg,'customer',customer_id)).last_touch_json
  }
  assert.deepEqual(await bind('owner',touch),last_touch)
  assert.deepEqual(await bind('other',touch),touch)
  const later = {...touch,captured_at:'2026-01-02T00:00:00.000Z'}
  assert.deepEqual(await bind('owner',later),later)
})

test('preview headers and paths short circuit both tracking endpoints before any database access',async t=>{
  const pg = await setup(t)
  const ignored:any={ status(code){this.code=code;return this},json(data){this.data=data} }
  await limitTrackingIp({headers:{'x-d4u-preview-mode':'1'}} as any,ignored,()=>assert.fail('preview reached rate limiter'))
  assert.equal(ignored.data.code,'PREVIEW_IGNORED')
  for (const handler of [storeAttribution,storeEvent]) {
    for (const path of ['/preview/landing/ld_1','https://www.365d4u.com/account/preview-orders?x=1','%2Fpreview%2Flanding%2Ftest']) {
      for (const [headers,body] of [
        [{'x-d4u-preview-mode':'1'},{}],[{referer:path},{}],[{},{page_url:path}],
        [{},{first_touch:{landing_page:path}}],[{},{last_touch:{landing_page:path}}],
        [{},{attribution:{first_touch:{landing_page:path}}}],[{},{attribution:{last_touch:{landing_page:path}}}],
      ]) {
        const res:any={ status(code){this.code=code;return this},json(data){this.data=data} }
        await handler({headers,body,scope:{resolve:()=>assert.fail('tracking accessed')}} as any,res)
        assert.equal(res.code,202)
        assert.deepEqual(res.data,{ ignored:true, queued:false, code:'PREVIEW_IGNORED' })
      }
    }
  }
  assert.equal((await rows(pg)).length,0)
  assert.equal((await pg.query('SELECT * FROM d4u_attribution_record')).rows.length,0)
})

test('Store ad fields reach attribution columns and the order payload without touching payment links',async t=>{
  const pg = await setup(t)
  const call = http(pg)
  const fields = {epik:'pin-1',platform:'pinterest',ad_account_id:'567',ad_id:'123456789012345'}
  const anonymous_id = 'pin-visitor'
  const body = {event_name:'view_item',event_id:'view-pin',source:'web',
    attribution:{anonymous_id,platform:'pinterest',ad_account_id:'567',last_touch:{epik:'pin-1',utm_content:fields.ad_id}}}
  assert.equal((await call(storeEvent,{body})).data.queued,true)
  const session = await attribution(pg,'session',anonymous_id)
  for (const [key,value] of Object.entries(fields)) assert.equal(session[key as keyof typeof fields],value)
  await call(storeAttribution,{body:{cart_id:'cart',anonymous_id},auth_context:{actor_type:'customer',actor_id:'owner'}})
  await projectNativeOrder(pg,{id:'order',currency_code:'usd',items:[],payment_collections:[{payments:[
    {id:'pay',currency_code:'usd',captures:[{amount:1}],captured_at:new Date().toISOString(),refunds:[]}]}]},'cart')
  assert.deepEqual((await rows(pg))[1].payload_json.attribution.last_touch,{...fields,utm_content:fields.ad_id})
})

test('receipt dimensions use the committed order customer and expose neither mailbox nor contact details',async t=>{
  const pg = await setup(t)
  const db = {async query(sql:string,args?:unknown[]) {
    if (sql.includes('AS sources')) return {rows:[{sources:true}]}
    if (sql.includes('FROM public.d4u_order_source')) return {rows:[{customer_no:'CUS0001'}]}
    if (sql.includes('AS ready')) return {rows:[{ready:true}]}
    if (sql.includes('WITH RECURSIVE seed')) {
      assert.equal(args?.[0],'CUS0001')
      return {rows:[{root_customer_no:'CUS0002',active_emails:['buyer@example.test']}]}
    }
    if (sql.includes('SELECT crm_id FROM')) return {rows:[{crm_id:'crm_2'}]}
    return pg.query(sql,args)
  }} as TrackingDatabase
  await projectNativeOrder(db,{id:'order_guest',currency_code:'usd',items:[],payment_collections:[{payments:[
    {id:'pay_guest',currency_code:'usd',captures:[{amount:20}],captured_at:new Date().toISOString(),refunds:[]}]}]})
  const [event] = await rows(pg)
  assert.equal(event.payload_json.external_id,'CUS0002')
  assert.equal(event.payload_json.crm_customer_id,'crm_2')
  assert.doesNotMatch(JSON.stringify(event),/buyer@example|active_emails/)
})

test('an engine switch during partial retry cannot redeliver a successful channel',async t=>{
  const pg = await setup(t)
  const event = parseStoreTrackingEvent({event_id:'switch',event_name:'lead',source:'web'})
  await enqueue(pg,{entity_type:'session',entity_id:'session'},event)
  const common = {mode:'test' as const,enabled:true}
  const sent = {status:'sent' as const,request:{}}
  const worker = new TrackingDispatcher(pg,[
    {...common,name:'zernio',async deliver(){return sent}},
    {...common,name:'pinterest_capi',async deliver(){return {status:'failed',request:{},retry:true}}},
  ])
  await worker.dispatch()
  const [partial] = await rows(pg)
  assert.equal(partial.status,'partial_failed')
  let duplicate = false
  const retry = new TrackingDispatcher(pg,[
    {...common,name:'meta_capi',async deliver(){duplicate=true;return sent}},
    {...common,name:'pinterest_capi',async deliver(){return sent}},
  ])
  assert.deepEqual(await retry.replay(partial.id),{event_id:'switch',processed:1})
  assert.equal(duplicate,false)
  assert.equal((await rows(pg))[0].status,'sent')
})
