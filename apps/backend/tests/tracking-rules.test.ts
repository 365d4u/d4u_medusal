import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { managementDb } from '../src/lib/store-management'
import { trackingSchema } from '../src/modules/tracking/schema-v1'
import { trackingChannelSchema } from '../src/modules/tracking/schema-v2'
import { noteAuditActor } from '../src/modules/staff-iam/audit-actor'
import { GET as list, PUT as save } from '../src/api/admin/tracking/rules/route'
import { GET as schema } from '../src/api/admin/tracking/schema/route'
import { GET as audit } from '../src/api/admin/tracking/audit/route'
import { POST as validate } from '../src/api/admin/tracking/rules/validate/route'
import { POST as preview } from '../src/api/admin/tracking/rules/preview/route'
import { POST as publish } from '../src/api/admin/tracking/rules/publish/route'
import { POST as rollback } from '../src/api/admin/tracking/rules/rollback/route'
import { GET as config } from '../src/api/store/tracking/config/route'
import { POST as event } from '../src/api/store/tracking/events/route'
import { TRACKING_RESTRICTED_PATHS, SERVER_TRACKING_EVENTS } from '../src/shared/contracts'

const rule = {
  id:'intent',enabled:true,name:'Private staff label',description:'Internal memo',
  trigger:{type:'click',track_id:'lp_primary_cta'},
  scope:{surfaces:['lp'],path_patterns:['/lp/pendant*'],exclude_paths:['/lp/pendant-old'],
    ad_match:{ad_ids:['ad7','ad8'],utm_campaigns:['spring']}},
  emit:{event_name:'pendant_click',targets:['first_party'],params:{ad:'{{ad_id}}',cta:'{{track_id}}',literal:true}},
}
const confirmed = {confirm_production:true}
const url = 'https://www.365d4u.com/lp/pendant?ad_id=ad7&utm_campaign=spring'
const receipt = {rule_id:rule.id,source:'web',event_id:'unique-click',event_name:rule.emit.event_name,page_url:url}
const routes = {list,save,schema,audit,validate,preview,publish,rollback,config,event}

async function fixture(t:TestContext) {
  const env = process.env
  process.env = {...env,DATABASE_URL:'postgres://rules-fixture',STOREFRONT_REVALIDATE_URL:'https://test.invalid/refresh',
    ANALYTICS_STOREFRONT_ORIGIN:'https://www.365d4u.com',STOREFRONT_REVALIDATE_INTERNAL_SECRET:'test-only',
    NEXT_PUBLIC_META_PIXEL_ID:'',META_PIXEL_ID:''}
  const db = new PGlite()
  t.after(async()=>{process.env = env; await db.close()})
  const query = db.query.bind(db)
  t.mock.method(managementDb(),'query',query)
  t.mock.method(managementDb(),'connect',async()=>({query,release(){}}))
  await db.exec(`CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb NOT NULL,
    created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
    CREATE UNIQUE INDEX live ON d4u_content_record(key) WHERE deleted_at IS NULL;
    CREATE FUNCTION d4u_invoice_actor_name(text) RETURNS text LANGUAGE sql AS 'SELECT $1';`)
  for (const sql of [...trackingSchema,...trackingChannelSchema]) await db.query(sql)
  const refreshes:string[] = []
  t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
    refreshes.push(...JSON.parse(String(init.body)).tags)
    return Response.json({})
  })
  async function call(action:keyof typeof routes,body:unknown={},pages=['tracking-manage'],ai=false) {
    const method = ['list','schema','audit','config'].includes(action) ? 'GET' : action==='save' ? 'PUT' : 'POST'
    const suffix = ['schema','audit'].includes(action) ? action : ['list','save'].includes(action) ? 'rules' : 'rules/'+action
    const req:any = {method,originalUrl:'/admin/tracking/'+suffix,body,query:action==='audit' ? body : {},
      headers:ai ? {'x-d4u-actor-mode':'ai'} : {},get(){},scope:{resolve:()=>({db})},
      auth_context:{actor_type:'user',actor_id:'user_1'},staff_grant:{enabled:true,pages}}
    noteAuditActor(req,{user_id:'user_1',open_id:'staff-private'} as any)
    let status=200, data:any
    const res:any = {status(n:number){status=n;return this},json(value:unknown){data=value},setHeader(){}}
    await routes[action](req,res)
    return {status,data}
  }
  return {db,call,refreshes,revision:(await call('list')).data.revision}
}

test('rules RBAC, strict 400 rejection, validation and ad-scoped draft preview without writes',async t=>{
  const {db,call,revision} = await fixture(t)
  for (const action of ['schema','list','audit','preview','validate','publish','rollback','save'] as const) {
    const body = action==='preview' ? {url} : {}
    assert.equal((await call(action,body,['products'])).status,403)
    assert.equal((await call(action,body,['tracking'])).status,['publish','rollback','save'].includes(action) ? 403 : 200)
  }
  assert.equal((await call('publish',confirmed,undefined,true)).status,403)
  assert.equal((await call('rollback',confirmed,undefined,true)).status,403)
  const schemaPayload = (await call('schema')).data
  assert.equal(schemaPayload.components.length,18)
  assert(schemaPayload.trigger_types.includes('page_depth'))
  const nextPageRule = {
    id:'next-page',enabled:true,name:'Second distinct page',
    trigger:{type:'page_depth',min_pages:2,once_per_session:true},
    scope:{surfaces:['web'],path_patterns:['/custom365d','/product-category/high-custom*']},
    emit:{event_name:'next_page',targets:['ga4','meta','first_party'],params:{path:'{{page_path}}'}},
  }
  assert.equal((await call('preview',{url:'https://www.365d4u.com/custom365d',rules:[nextPageRule]})).data.matched.length,1)
  assert.equal((await call('save',{rules:[rule]})).status,400)
  for (const patch of [
    ...TRACKING_RESTRICTED_PATHS.map(p=>({scope:{path_patterns:[p+'*']}})),
    ...SERVER_TRACKING_EVENTS.map(event_name=>({emit:{event_name}})),
    {emit:{...rule.emit,params:{email_address:'bad'}}},{emit:{...rule.emit,script:'alert(1)'}},
  ]) {
    const rules = [{...rule,...patch}]
    assert.equal((await call('save',{expected_revision:revision,rules})).status,400)
    assert.equal((await call('validate',{rules})).data.valid,false)
  }
  assert.equal((await db.query('SELECT * FROM d4u_content_record')).rows.length,0)
  await call('save',{expected_revision:revision,upsert:rule})
  assert.equal((await call('validate')).data.valid,true)
  const preview = (await call('preview',{url})).data
  assert.deepEqual(preview.matched[0].event.params,{ad:'ad7',cta:'lp_primary_cta',literal:true})
  for (const [input,reason] of [[{ad_id:'wrong'},'ad_id'],[{utm_campaign:'winter'},'utm_campaign'],
    [{url:'/lp/pendant-old'},'exclude_paths'],[{url:'/lp/rings'},'path'],[{url:'/'},'surface']] as const)
    assert.equal((await call('preview',{url,...input})).data.unmatched[0].reason,reason)
  assert.equal((await call('preview',{path:'/lp/pendant',query:{ad_id:'ad8'},ad_match:{utm_campaign:'spring'}})).data.matched.length,1)
  assert.equal((await call('preview',{url:'/sms-consent'})).status,400)
})

test('locked draft, public projection, 20-version history, rollback and post-commit invalidation',async t=>{
  const {db,call,revision,refreshes} = await fixture(t)
  assert.match(revision,/^[a-f0-9]{64}$/)
  const disabled = {...rule,id:'disabled',enabled:false}
  const saved = await call('save',{expected_revision:revision,rules:[rule,disabled]})
  assert.equal(saved.status,200)
  assert.equal(saved.data.revision,(await call('list')).data.revision)
  assert.equal((await call('save',{expected_revision:revision,remove:'intent'})).status,409)
  assert.equal((await call('publish',{})).status,400)
  assert.equal((await call('publish',{...confirmed,expected_revision:revision})).status,409)
  assert.deepEqual((await call('config')).data.rules,[])
  assert.deepEqual(refreshes,[])
  const first = (await call('publish',{...confirmed,note:'private note'})).data
  assert.equal(first.published.version,1)
  assert.equal(first.history[0].rule_count,2)
  assert(!('rules' in first.history[0]))
  assert.deepEqual(refreshes,['tracking-config'])
  const visible = (await call('config')).data
  assert.equal(visible.rules_version,1)
  assert.deepEqual(visible.rules.map((r:any)=>r.id),['intent'])
  assert.doesNotMatch(JSON.stringify(visible),/private|staff|memo|published_by|draft|history|disabled/i)
  const removed = await call('save',{expected_revision:first.revision,remove:'intent'})
  assert.equal(removed.data.draft.rules.length,1)
  assert.equal((await call('config')).data.rules.length,1)
  await call('publish',confirmed)
  assert.equal((await call('config')).data.rules.length,0)
  assert.equal((await call('rollback',{})).status,400)
  const previous = (await call('rollback',confirmed)).data
  assert.equal(previous.published.version,3)
  assert.equal(previous.draft.rules.length,1)
  assert.equal((await call('config')).data.rules.length,1)
  const restored = await call('rollback',{...confirmed,target_version:1,restore_draft:true})
  assert.equal(restored.data.draft.rules.length,2)
  assert.equal(refreshes.length,4)
  assert.equal((await db.query("SELECT * FROM d4u_content_record WHERE key LIKE 'admin-event:%'")).rows.length,6)
  for (let n=0;n<17;n++) await call('publish',confirmed)
  assert.equal((await call('list')).data.history.length,20)
  assert.equal((await call('rollback',{...confirmed,target_version:1})).status,400)
})

test('first-party reports bind to a live rule, scope, target and exact safe params, with no adapter fan-out',async t=>{
  const {db,call,revision} = await fixture(t)
  const gaOnly = {...rule,id:'gaonly',emit:{...rule.emit,targets:['ga4']}}
  await call('save',{expected_revision:revision,rules:[rule,gaOnly,{...rule,id:'off',enabled:false}]})
  assert.equal((await call('event',receipt)).status,400)
  await call('publish',confirmed)
  for (const patch of [{rule_id:'off'},{rule_id:'gaonly'},{rule_id:'missing'},{event_name:'purchase'},{event_name:'other'},
    {params:{email:'a@example.com'}},{params:{ad:'incorrect'}},{query:{password:'not-safe'}},{query:{ad_id:'ad8'}},{event_id:'std_pay_forged'},
    {page_url:url.replace('ad7','bad')},{page_url:url.replace('www.365d4u.com','evil.invalid')},
    {page_url:url.replace('/lp/pendant','/sms-consent')},{metadata:{token:'bad'}}])
    assert.equal((await call('event',{...receipt,...patch})).status,400,JSON.stringify(patch))
  const result = await call('event',{...receipt,page_url:url+'&token=never-store',params:{ad:'ad7',literal:true}})
  assert.deepEqual(result,{status:202,data:{event_id:'unique-click',queued:true}})
  assert.equal((await call('event',receipt)).data.queued,false)
  const {rows} = await db.query<any>('SELECT * FROM d4u_tracking_outbox_event')
  assert.equal(rows.length,1)
  assert.equal(rows[0].status,'sent')
  assert.equal(rows[0].next_retry_at,null)
  assert.equal(rows[0].payload_json.params.cta,'lp_primary_cta')
  assert.doesNotMatch(JSON.stringify(rows[0].payload_json),/never-store|user_1|token|utm_campaign/)
  assert.equal((await call('audit')).data.warnings.some((w:any)=>w.code==='NO_FIRST_PARTY_EVENTS'),false)
})

test('audit reports conflicts, disabled targets, duplicate delivery, failure rates and missing reports in-window',async t=>{
  const {db,call,revision} = await fixture(t)
  const custom = {...rule,id:'custom',trigger:{type:'click',track_id:'lp_new_button'},emit:{...rule.emit,targets:['meta']}}
  await call('save',{expected_revision:revision,rules:[rule,{...rule,id:'other'},custom]})
  await call('publish',confirmed)
  await db.exec(`INSERT INTO d4u_tracking_outbox_event (id,event_id,event_name,source,entity_type,entity_id,payload_json,created_at)
    SELECT n::text,n::text,'lead','web','session','visitor','{}',now()-n*interval '1 hour' FROM unnest(ARRAY[1,2,30]) n;
    INSERT INTO d4u_tracking_delivery_log (id,outbox_event_id,event_id,adapter,mode,status,request_summary_json,response_summary_json,duration_ms)
    SELECT n::text,'1','1','meta_capi','production',CASE WHEN n=3 THEN 'failed' ELSE 'sent' END,'{}','{}',20
    FROM generate_series(1,3) n`)
  const report = (await call('audit')).data
  assert.equal(report.hours,24)
  assert.equal(report.metrics.outbox,2)
  assert.equal(report.metrics.success_rate,2/3)
  assert.equal(report.metrics.failure_rate,1/3)
  assert.equal(report.metrics.duplicates,1)
  assert.equal(report.metrics.missing_deliveries,1)
  for (const code of ['UNREGISTERED_TRACK_ID','DUPLICATE_EVENT','TRIGGER_CONFLICT','CHANNEL_DISABLED',
    'DELIVERY_FAILURES','MISSING_DELIVERIES','DUPLICATE_DELIVERIES','NO_FIRST_PARTY_EVENTS'])
    assert(report.warnings.some((w:any)=>w.code===code),code)
  assert.equal((await call('audit',{hours:'48'})).data.metrics.outbox,3)
})
