import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { POST } from '../src/api/webhooks/tracking/crm-inquiry/route'
import { trackingDispatcher } from '../src/lib/tracking/dispatcher'
import { ZernioTrackingAdapter } from '../src/lib/tracking/zernio'
import { workerReaders } from '../src/lib/tracking/worker-readers'
import { trackingSchema } from '../src/modules/tracking/schema-v1'
import { trackingChannelSchema } from '../src/modules/tracking/schema-v2'
import { mergeAttribution, type TrackingDatabase } from '../src/modules/tracking/service'
import { accountSchemaV7 } from '../src/modules/customer-account/schema-v7'
import { Migration20261223010000 } from '../src/modules/customer-account/migrations/Migration20261223010000'
import { Migration20261223051700 } from '../src/modules/customer-account/migrations/Migration20261223051700'
import { Migration20261223052300 } from '../src/modules/customer-account/migrations/Migration20261223052300'

const secret = 'test-only-hmac-key'
const now = Date.now()
const base = {eventId:'evt-1',eventType:'inquiry.contacted',dedupKey:'crm_contact_47',
  occurredAt:new Date(now-1000).toISOString(),workspaceId:'9',crmCustomerId:'47',conversationId:'14',channel:'live_chat'}
const lead = {...base,eventId:'evt-2',eventType:'inquiry.qualified',dedupKey:'crm_lead_47',
  valueCents:12345,currency:'usd',qualificationSource:'agent',qualificationReason:'lifecycle:Price'}
const sensitive = /test-only-hmac-key|alice@|15551234567|private-message|lifecycle:Price|api-secret/

async function call(db:TrackingDatabase, patch:Record<string,unknown>={}, options:{
  timestamp?:string;signature?:string;header?:string;raw?:string;tamper?:boolean
}={}) {
  const body = {...base,...patch}
  const raw = Buffer.from(options.raw ?? JSON.stringify(body,null,2))
  const stamp = options.timestamp ?? String(Math.floor(Date.now()/1000))
  const headers:Record<string,string> = {'X-D4U-Timestamp':stamp,'X-D4U-Event-Id':options.header ?? body.eventId,
    'X-D4U-Signature':options.signature ?? 'sha256='+createHmac('sha256',secret).update(stamp+'.').update(raw).digest('hex')}
  let status = 200, data:any
  await POST({scope:{resolve:()=>({db})},get:(key:string)=>headers[key],
    rawBody:options.tamper ? Buffer.concat([raw,Buffer.from(' ')]) : raw,
    body:{...body,dedupKey:'unsigned'}} as any,
  {status(code:number){status=code;return this},json(value:unknown){data=value}} as any)
  assert.doesNotMatch(JSON.stringify(data),sensitive)
  return {status,data}
}

function environment(t:TestContext) {
  const env = process.env
  t.after(()=>{process.env=env})
  process.env = {...env,MEDUSA_TRACKING_WEBHOOK_SECRET:secret,TRACKING_DELIVERY_ENGINE:'legacy',
    META_CAPI_ENABLED:'true',META_PIXEL_ID:'12345',META_CAPI_MODE:'test',META_CAPI_ACCESS_TOKEN:'api-secret',
    META_CAPI_TEST_EVENT_CODE:'test',PINTEREST_CAPI_ENABLED:'true',PINTEREST_CAPI_MODE:'test',
    PINTEREST_AD_ACCOUNT_ID:'12345',PINTEREST_CAPI_ACCESS_TOKEN:'api-secret',
    ANALYTICS_GA4_MP_ENABLED:'true',ANALYTICS_GA4_MP_MODE:'test',ANALYTICS_GA4_MEASUREMENT_ID:'G-TEST944',
    GA4_MP_API_SECRET:'api-secret',ANALYTICS_STOREFRONT_ORIGIN:'https://www.365d4u.com'}
}

async function setup(t:TestContext) {
  environment(t)
  const pg = new PGlite()
  t.after(()=>pg.close())
  for (const sql of [...trackingSchema,...trackingChannelSchema]) await pg.query(sql)
  const meta:any[] = [], pin:any[] = [], ga:any[] = []
  t.mock.method(globalThis,'fetch',async (url:string,init:RequestInit)=>{
    const body = JSON.parse(String(init.body))
    if (url.includes('google-analytics.com')) ga.push(body)
    else if (url.includes('facebook.com')) meta.push(body.data[0])
    else if (url.includes('pinterest.com')) pin.push(body.data[0])
    else throw new Error('Unexpected destination')
    return Response.json({events_received:1,num_events_processed:1,validationMessages:[]})
  })
  const rows = async ()=>(await pg.query<any>('SELECT * FROM d4u_tracking_outbox_event ORDER BY created_at')).rows
  const dispatch = ()=>trackingDispatcher(pg,workerReaders(pg)).dispatch()
  return {pg,meta,pin,ga,rows,dispatch}
}

test('requires the configured key, signed raw bytes, fresh seconds and matching event ID',async t=>{
  environment(t)
  let queries=0
  const db = {async query(){queries++;throw new Error('alice@example.test')}}
  delete process.env.MEDUSA_TRACKING_WEBHOOK_SECRET
  assert.equal((await call(db)).status,401)
  process.env.MEDUSA_TRACKING_WEBHOOK_SECRET=secret
  const stamp = Math.floor(Date.now()/1000)
  for (const options of [{signature:''},{signature:'sha256=ab'},{signature:'sha256='+'0'.repeat(64)},
    {timestamp:String(stamp-301)},{timestamp:String(stamp+305)},{timestamp:stamp+'.0'},{tamper:true}])
    assert.equal((await call(db,{},options)).status,401)
  for (const options of [{header:''},{header:'evt-2'},{raw:'{'}])
    assert.equal((await call(db,{},options)).status,400)
  for (const patch of [{email:'alice@example.test'},{attribution:{phone:'+15551234567'}},
    {attribution:{fbp:'+15551234567'}},{attribution:{utmTerm:'15551234567'}},{attribution:{landingPage:'/contact/15551234567'}},
    {firstTouchAttribution:{email:'alice@example.test'}},{attribution:{utmTerm:'alice@example.test'}},{conversationId:14}])
    assert.equal((await call(db,patch)).status,400)
  assert.equal(queries,0)
  assert.equal((await call(db)).status,503)
})

test('excludes the entire consent touch, including identifiers, before attribution inheritance',async t=>{
  const {pg,rows,dispatch,meta,ga} = await setup(t)
  const privateTouch = {anonymousId:'consent-user',fbp:'consent-cookie',utmSource:'consent-campaign'}
  for (const landingPage of ['/sms-consent','https://www.365d4u.com/sms-consent/form?email=alice@example.test',
    '/sms%2Dconsent%2Fstep#fragment','/shop/../sms-consent/']) {
    for (const key of ['attribution','firstTouchAttribution'])
      assert.deepEqual(await call(pg,{[key]:{...privateTouch,landingPage}}),
        {status:200,data:{ok:true,ignored:true,reason:'sms_consent_excluded'}})
  }
  assert.deepEqual(await rows(),[])
  await mergeAttribution(pg,{entity_type:'session',entity_id:'visitor'},
    {anonymous_id:'visitor',last_touch:{fbp:'consent-cookie',landing_page:'/sms-consent'}})
  const good = {anonymousId:'visitor',landingPage:'/sms-consent-extra',fbp:'good-cookie'}
  const bad = {...privateTouch,landingPage:'/sms-consent'}
  await call(pg,{attribution:bad,firstTouchAttribution:good})
  await call(pg,{...lead,attribution:good,firstTouchAttribution:bad})
  assert.deepEqual(await dispatch(),{processed:2})
  assert.equal(meta.length,2)
  assert.ok(meta.every(e=>e.user_data.fbp==='good-cookie'))
  assert.doesNotMatch(JSON.stringify([await rows(),meta,ga]),/consent-user|consent-cookie|consent-campaign/)
})

test('anonymous CRM events use a stable pseudonymous match and never relay plaintext',async t=>{
  const {pg,rows,dispatch,meta,ga} = await setup(t)
  assert.equal((await call(pg,{valueCents:0,currency:'USD'})).status,200)
  assert.equal((await call(pg,{...lead,currency:null})).status,200)
  await dispatch()
  assert.equal(ga[0].client_id,ga[1].client_id)
  assert.deepEqual(meta[0].user_data.external_id,meta[1].user_data.external_id)
  assert.match(meta[0].user_data.external_id[0],/^[0-9a-f]{64}$/)
  assert.deepEqual(meta[0].custom_data,{})
  assert.deepEqual(meta[1].custom_data,{currency:'USD',value:123.45})
  const relay = new ZernioTrackingAdapter()
  for (const row of await rows()) {
    const result = await relay.deliver(row.payload_json,{email:'alice@example.test'})
    assert.equal(result.status,'not_supported_by_platform')
    assert.doesNotMatch(JSON.stringify(result),sensitive)
  }
})

test('legacy fan-out maps both stages once, with safe amounts, verified email and merged browser attribution',async t=>{
  const {pg,rows,dispatch,meta,pin,ga} = await setup(t)
  for (const sql of accountSchemaV7) await pg.query(sql)
  for (const Migration of [Migration20261223010000,Migration20261223051700,Migration20261223052300]) {
    const migration = new Migration(null!,null!)
    await migration.up()
    for (const sql of migration.getQueries()) await pg.exec(String(sql))
  }
  await pg.exec(`CREATE VIEW customer AS SELECT 'cus_1'::text AS id,'alice@example.test' AS email,true AS has_account,
    '+15551234567' AS phone,NULL::timestamptz AS deleted_at,NULL::jsonb AS metadata;
    INSERT INTO d4u_customer_profile(customer_no,crm_id) VALUES ('CUS001','47');
    INSERT INTO d4u_customer_identity(id,customer_no,medusa_customer_id,email_normalized,verified_at)
      VALUES ('CID_'||repeat('A',32),'CUS001','cus_1','alice@example.test',now())`)
  await mergeAttribution(pg,{entity_type:'customer',entity_id:'cus_1',customer_id:'cus_1'},
    {first_touch:{utm_source:'search'},last_touch:{ga_client_id:'111.222',ga_session_id:'1234',gclid:'saved',fbp:'browser'}})
  const click = 'fb.1.'+(now-5000)+'.click1234'
  const source = {medusaCustomerId:'cus_1',messageId:'private-message',
    firstTouchAttribution:{adId:'first'},attribution:{anonymousId:'visitor',fbclid:'click1234',fbc:click,
      campaignId:'campaign',adId:'last',utmSource:'meta',utmCampaign:'jewelry',landingPage:'/rings?email=alice@example.test'}}
  for (const event of [base,lead]) {
    assert.deepEqual(await call(pg,{...event,...source}),{status:200,data:{ok:true}})
    assert.deepEqual(await call(pg,{...event,eventId:'retry'}),{status:200,data:{ok:true,deduplicated:true}})
  }
  const saved = await rows()
  assert.deepEqual(saved.map(r=>[r.event_name,r.event_id]),[['crm_inquiry_contacted',base.dedupKey],['crm_inquiry_qualified',lead.dedupKey]])
  const {first_touch,last_touch,anonymous_id} = saved[0].payload_json.attribution
  assert.equal(anonymous_id,'visitor')
  assert.deepEqual(first_touch,{utm_source:'search',ad_id:'first'})
  assert.deepEqual(last_touch,{ga_client_id:'111.222',ga_session_id:'1234',gclid:'saved',fbp:'browser',
    fbclid:'click1234',fbc:click,campaign_id:'campaign',ad_id:'last',utm_source:'meta',utm_campaign:'jewelry',landing_page:'/rings'})
  assert.deepEqual(await dispatch(),{processed:2})
  assert.equal((await call(pg,lead)).data.deduplicated,true)
  assert.deepEqual(await dispatch(),{processed:0})
  assert.deepEqual(meta.map(e=>[e.event_name,e.event_id,e.action_source]),
    [['Contact',base.dedupKey,'website'],['Lead',lead.dedupKey,'website']])
  assert.deepEqual(meta[0].custom_data,{})
  assert.deepEqual(meta[1].custom_data,{currency:'USD',value:123.45})
  assert.equal(meta[1].user_data.fbc,click)
  assert.deepEqual(meta[1].user_data.em,[createHash('sha256').update('alice@example.test').digest('hex')])
  assert.equal(meta[1].user_data.ph,undefined)
  assert.deepEqual(pin.map(e=>e.event_name),['lead'])
  assert.deepEqual(ga.map(e=>e.events[0].name),['contact','generate_lead'])
  assert.equal(ga[0].client_id,'111.222')
  assert.deepEqual(ga[1].events[0].params,{channel:'live_chat',qualification_source:'agent',
    currency:'USD',value:123.45,engagement_time_msec:1,session_id:1234})
  const logs = (await pg.query('SELECT * FROM d4u_tracking_delivery_log')).rows
  assert.doesNotMatch(JSON.stringify([saved,logs,meta,ga,pin]),sensitive)

  // An account which loses verification before the job runs must not fall
  // back to the general customer reader or its unverified phone.
  await call(pg,{medusaCustomerId:'cus_1',crmCustomerId:'99',dedupKey:'crm_contact_99'})
  await call(pg,{...source,dedupKey:'before-revocation'})
  await pg.query('UPDATE d4u_customer_identity SET verified_at=NULL')
  await call(pg,{medusaCustomerId:'cus_1',dedupKey:'unverified'})
  await pg.query("UPDATE d4u_customer_identity SET verified_at=now(),status='conflict'")
  await call(pg,{medusaCustomerId:'cus_1',dedupKey:'conflict'})
  await dispatch()
  assert.equal(meta.length,6)
  for (const event of meta.slice(2)) assert.ok(!event.user_data.em && !event.user_data.ph)
  for (const event of [meta[2],...meta.slice(4)]) assert.equal(event.user_data.fbp,undefined)
})
