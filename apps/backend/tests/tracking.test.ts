import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { trackingSchema } from '../src/modules/tracking/schema-v1'
import TrackingService, { attribution, mergeAttribution, enqueue, type TrackingDatabase } from '../src/modules/tracking/service'
import { registration } from '../src/lib/tracking/authoritative'
import { projectNativeOrder } from '../src/lib/tracking/native'
import { TrackingDispatcher } from '../src/lib/tracking/dispatcher'
import { ZernioTrackingAdapter, zernioConfig } from '../src/lib/tracking/zernio'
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
import type { Row } from '../src/modules/customization/store'
import { SERVER_TRACKING_EVENTS, parseStoreTrackingEvent } from '../src/shared/contracts'

async function setup(t: TestContext, pg = new PGlite()) {
  t.after(()=>pg.close())
  for (const sql of trackingSchema) await pg.query(sql)
  return pg
}
const rows = async (db: TrackingDatabase) => (await db.query('SELECT * FROM d4u_tracking_outbox_event ORDER BY created_at')).rows

test('custom workflows publish each posted allocation and refund once and preserve the CRM source across assisted checkout',async t=>{
  const {pg,rt,draft,pay,card,settle,failOn} = await fixture()
  await setup(t,pg)
  const transaction = rt.transaction
  rt.transaction = async run=>{
    const callbacks: (()=>Promise<unknown>)[] = []
    const result = await transaction(tx=>run({...tx,afterCommit:fn=>callbacks.push(()=>fn(pg))}))
    for (const work of callbacks) await work()
    return result
  }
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
  const refund = await refundOrder(rt,cmd)
  await refundOrder(rt,cmd)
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

test('OTP and Google record only first registration after successful session issuance',async t=>{
  const pg = await setup(t,(await fixture()).pg)
  const f = await accountFixture(pg,'local-only')
  const posted: Promise<boolean>[] = []
  const service = accountService({...f.deps,onRegistered:id=>{
    const promise = registration(pg,id)
    posted.push(promise)
    return promise
  }})
  const email = 'otp@account.test'
  for (let i=0;i<2;i++) {
    await service.requestOtp({email},'fixture')
    await service.verifyOtp({email,code:f.messages.at(-1)!.code})
    await pg.query("UPDATE d4u_customer_auth_otp SET created_at=now()-interval '2 minutes'")
    await service.google({id_token:'first'})
  }
  assert.deepEqual(await Promise.all(posted),[true,true])
  for (const row of await rows(pg)) {
    assert.equal(row.event_name,'complete_registration')
    assert.equal(row.event_id,'cust_reg_'+row.entity_id)
    assert.equal(await registration(pg,row.entity_id),false)
  }
})

test('cart inheritance, terminal native captures, invoice payments and successful refunds are idempotent',async t=>{
  const pg = await setup(t)
  const first = {utm_source:'original',gclid:'abc'}
  await mergeAttribution(pg,{entity_type:'cart',entity_id:'cart'},{first_touch:first})
  const payment = {id:'pay',currency_code:'usd',captured_at:'',captures:[{amount:'20.10'},{amount:'10.00'}],
    refunds:['pending','failed','succeeded'].map(status=>({id:status,status,amount:1,created_at:'2026-12-01'}))}
  const order = {id:'order',currency_code:'usd',items:[{id:'line',variant_sku:'SKU',quantity:2,unit_price:15.05}],
    payment_collections:[{payments:[payment]}]}
  await projectNativeOrder(pg,order,'cart')
  assert.equal((await rows(pg)).length,0)
  assert.deepEqual((await attribution(pg,'order','order')).first_touch_json,first)
  payment.captured_at='2026-12-01'
  for (let i=0;i<2;i++) {
    await projectNativeOrder(pg,order,'cart')
    await projectNativeOrder(pg,{...order,id:'invoice',metadata:{is_invoice:true},
      payment_collections:[{payments:[{...payment,id:'inv',refunds:[]}]}]})
    await projectNativeOrder(pg,{...order,id:'anchor',metadata:{custom_order_id:'custom'}})
  }
  const results = await rows(pg)
  assert.deepEqual(results.map(r=>r.event_id),['std_pay_pay','ref_succeeded','inv_pay_inv'])
  assert.equal(results[0].payload_json.value_cents,3010)
  assert.equal(results[0].payload_json.items[0].price_cents,1505)
  assert.equal(results[1].payload_json.metadata.original_event_id,'std_pay_pay')
  assert.equal(results[2].payment_stage,'invoice_full')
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
  assert.equal((await call(storeAttribution,{body:{anonymous_id:'session_a',first_touch:{ad_id:'42',utm_source:'ad'}}})).status,200)
  assert.equal((await call(storeAttribution,{...customer,body:{customer_id:'buyer',anonymous_id:'session_a'}})).status,200)
  assert.equal((await attribution(pg,'customer','buyer')).first_ad_id,'42')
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
  assert.equal((await call(attributions,{...staff,query:{entity_type:'customer',ad_id:'42',utm_source:'ad'}})).data.count,1)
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

test('dispatcher persists partial failure, honors Retry-After, stops unsupported refunds and serializes replay',async t=>{
  const pg = await setup(t)
  const target = {entity_type:'session' as const,entity_id:'s'}
  const event = parseStoreTrackingEvent({event_id:'client',event_name:'lead',source:'web'})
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
  assert.match(row.last_error,/bad pixel/)
  await worker.replay(row.id)
  assert.ok(new Date((await rows(pg))[0].next_retry_at).getTime()-Date.now()>115000)
  assert.equal((await worker.dispatch()).processed,0)
  assert.equal(await worker.replay(row.id),undefined)
  await pg.query("UPDATE d4u_tracking_outbox_event SET next_retry_at=now() WHERE id=$1",[row.id])
  await Promise.all([worker.replay(row.id),worker.replay(row.id)])
  assert.equal((await rows(pg))[0].status,'sent')
  assert.equal(await worker.replay(row.id),undefined)
  assert.deepEqual(calls,['client','client','client'])
  await enqueue(pg,target,{...event,source:'server',event_id:'ref_1',event_name:'order_refunded',metadata:{original_event_id:'std_pay_1'}})
  await worker.dispatch()
  assert.equal((await worker.dispatch()).processed,0)
  const last = (await rows(pg))[1]
  assert.equal(last.next_retry_at,null)
  assert.equal(await worker.replay(last.id),undefined)
  assert.equal((await pg.query<Row>("SELECT status FROM d4u_tracking_delivery_log WHERE event_id='ref_1'")).rows[0].status,
    'not_supported_by_platform')
})
