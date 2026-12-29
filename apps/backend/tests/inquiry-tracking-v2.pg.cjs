// Run from apps/backend. Only a fresh socket-only PG17 cluster is used.
require('ts-node/register')
const {test,before,beforeEach,after} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {mkdtempSync,rmSync} = require('node:fs')
const {Pool} = require('pg')
const {Migration20261228095100} = require('../src/modules/tracking/migrations/Migration20261228095100')
const {parseInquirySummaryQuery,parseSiteBehaviorIngestRequest,previewInquiryTracking,parseInquirySummaryResponse} =
  require('../src/shared/contracts/inquiry-tracking')
const {insertBehavior,inquirySettings} = require('../src/lib/tracking/behavior')
const {inquirySummary} = require('../src/lib/tracking/inquiry-summary')
const {POST} = require('../src/api/store/tracking/behavior/route')
const {GET} = require('../src/api/admin/tracking/inquiry-summary/route')

let root,db,started
const pg = (cmd,...args)=>execFileSync(cmd,args,{encoding:'utf8'})
const config = inquirySettings.parse({available_since:'2026-01-01'})
before(async()=>{
  assert.match(pg('initdb','--version'),/ 17\./)
  root = mkdtempSync('/tmp/inquiry-')
  pg('initdb','-D',root+'/db','-A','trust','-U','postgres','-E','UTF8','--locale=C')
  pg('pg_ctl','-D',root+'/db','-l',root+'/pg.log','-o',`-F -p 5432 -h '' -k ${root}`,'-w','start')
  started = true
  db = new Pool({host:root,port:5432,user:'postgres',database:'postgres'})
  for (let i=0;i<2;i++) {
    const m = new Migration20261228095100(null,null)
    await m.up()
    for (const sql of m.getQueries()) await db.query(String(sql))
  }
  assert.equal((await db.query("select indexname from pg_indexes where tablename='d4u_site_behavior_event'")).rowCount,7)
  process.env.BUSINESS_ENVIRONMENT='test'
  process.env.ANALYTICS_STOREFRONT_ORIGIN='https://site.test'
  process.env.D4U_INQUIRY_SETTINGS=JSON.stringify(config)
  delete process.env.D4U_INQUIRY_DISABLED
})
beforeEach(async()=>{await db.query('TRUNCATE public.d4u_site_behavior_event')})
after(async()=>{
  await db?.end()
  if (started) pg('pg_ctl','-D',root+'/db','-m','fast','-w','stop')
  if (root) rmSync(root,{recursive:true})
})

const range = {environment:'test',from:'2026-12-21',until:'2026-12-28',check:true}
const base = Date.parse('2026-12-21T00:00:00+08:00')
const day = 86400000
const A = {ad_account_id:'10001',ad_id:'20001'}
const B = {...A,ad_id:'20002'}
function visit(id,visitor=id,source=A,time=base) {
  let seq=0
  const record = (event_name,fields={})=>({
    environment:'test',event_key:id+'-'+(++seq),event_name,sequence:seq,
    occurred_at:new Date(time+(seq-1)*1000).toISOString(),session_id:id,anonymous_id:visitor,
    page_path:'/custom365d?ref=ignored',landing_page:'/custom365d',...source,...fields,
  })
  return {
    page:(fields)=>record('page_view',fields),
    module:component_id=>record('module_view',{component_id}),
    click:(fields)=>record('inquiry_click',{channel:'sms',target_type:'direct_chat',action:'click',component_id:'cta',...fields}),
  }
}
async function save(...rows) {
  while (rows.length) await insertBehavior(db,parseSiteBehaviorIngestRequest(rows.splice(0,25)),config)
}
async function read(filters={},options=config,now='2026-12-30T00:00:00.000Z') {
  const result = await inquirySummary(db,parseInquirySummaryQuery({...range,...filters}),options,now)
  const checked = parseInquirySummaryResponse(result)
  assert.deepEqual(checked,result)
  const totals = result.known ?? result.total
  assert.equal(Object.values(result.paths).reduce((a,b)=>a+b,0),totals.click_visitors)
  for (const key of ['visitors','click_visitors'])
    assert.equal(Object.values(result.revisit_groups).reduce((sum,x)=>sum+x[key],0),totals[key])
  assert.doesNotMatch(JSON.stringify(result),/"(?:session_id|anonymous_id|event_key)"|ref=ignored/)
  return result
}

test('01 only verified direct messages count',async()=>{
  const v = visit('one')
  await save(v.page(),v.click({action:'open_panel'}),v.click({action:'copy'}),
    ...['live_stream','social_profile','unknown','video','phone','email'].map(target_type=>v.click({target_type})),
    v.click(),v.click({channel:'whatsapp'}))
  const r = await read()
  assert.deepEqual([r.total.clicks,r.total.click_visitors],[2,1])
  assert.deepEqual(Object.values(r.other_actions),Array(8).fill(1))
  assert.equal(r.check.unknown_targets,1)
})
test('02 concurrent listeners, retries and repeated clicks',async()=>{
  const v = visit('two')
  const p = v.page(),c = v.click()
  await save(p,c,c)
  await Promise.all([save({...c,...B}),save(c)])
  await save(v.click())
  const r = await read()
  assert.deepEqual([r.total.clicks,r.total.click_visitors,r.check.duplicate_events],[2,1,3])
  assert.equal(r.groups[0].ad,A.ad_id)
})
test('03 cross-day, cross-ad, cross-channel unions and unfiltered denominators',async()=>{
  const a = visit('a','same'),b = visit('b','same',B,base+day)
  await save(a.page(),a.module('detail'),a.click(),a.click(),b.page(),b.click({channel:'whatsapp',component_id:'other'}))
  for (let i=0;i<39;i++) {
    const v = visit('user'+i,'user'+i,i<19?A:B)
    await save(v.page(),...(i<15?[v.module('details')]:[]))
  }
  const r = await read({account:A.ad_account_id,ads:[A.ad_id,B.ad_id]})
  assert.deepEqual(r.total,{visitors:40,continued_visitors:16,clicks:3,click_visitors:1})
  assert.equal(100*r.total.click_visitors/r.total.visitors,2.5)
  assert.deepEqual(r.groups.map(g=>[g.visitors,g.clicks,g.click_visitors]),[[20,2,1],[21,1,1]])
  assert.equal(r.paths.same_page,1)
  for (const group_by of ['channel','component']) {
    const filtered = await read({channel:'whatsapp',component:'other',group_by})
    assert.deepEqual([filtered.total.visitors,filtered.groups[0].visitors,filtered.total.clicks],[40,40,1])
  }
  assert.equal((await read({group_by:'account'})).groups[0].visitors,40)
  assert.equal((await read({group_by:'landing_page',landing_page:'/custom365d'})).groups[0].clicks,3)
})
test('04 frozen attribution, organic return, conflicting ad',async()=>{
  const a=visit('a','v'),b=visit('b','v',B,base+day),o=visit('organic','v',{visit_kind:'organic'},base+day*2)
  const detail = {page_path:'/products/pendant'}
  await save(a.page(),a.page(detail),a.click(detail),b.page(),o.page())
  const r = await read()
  assert.deepEqual(r.groups.map(g=>[g.ad,g.clicks]),[['20001',1],['20002',0],[null,0]])
  assert.equal(r.paths.cross_page,1)
  const c=visit('conflict')
  await save(c.page(),c.click(B))
  const partial=await read()
  assert.equal(partial.check.ad_conflicts,1)
  assert.equal(partial.total.clicks,null)
  assert.equal(partial.known.clicks,1)
})
test('05 exclusive paths before the first click, refresh and return',async()=>{
  const a=visit('screen'),b=visit('same'),c=visit('cross'),d=visit('missing'),e=visit('background')
  await save(a.page(),a.page(),a.module('first_screen'),a.click(),a.page({page_path:'/products/late'}),
    b.page(),b.module('details'),b.click(),c.page(),c.page({page_path:'/products/ring'}),c.page(),c.click(),
    d.page(),d.module('first_screen'),d.click({sequence:null}),e.page(),e.click())
  const r=await read()
  assert.deepEqual(r.paths,{first_screen:1,same_page:1,cross_page:1,unknown:2})
  assert.equal(r.total.continued_visitors,2)
  assert.equal(r.check.missing_paths,2)
})
test('06 prior click, prior browse, first identifiable, incomplete window and unkeyed actions',async()=>{
  const p=visit('prev','clicked',A,base-day),b=visit('b','browsed',A,base-day)
  await save(p.page(),p.click(),b.page())
  for (const id of ['clicked','browsed','fresh','unknown',null]) {
    const v=visit(id || 'unkeyed',id,A,id==='unknown'?base:base+day*2)
    await save(v.page(),v.click())
  }
  const r=await read({},inquirySettings.parse({available_since:new Date(base-89*day).toISOString()}))
  assert.deepEqual(Object.values(r.revisit_groups),Array(4).fill({visitors:1,click_visitors:1}))
  assert.deepEqual(r.unidentified_actions,{count:2,reason:'missing_anonymous_id'})
  assert.deepEqual([r.known.visitors,r.known.clicks,r.known.click_visitors],[4,5,4])
})
test('07 205 clicks, late 206, range and environment isolation',async()=>{
  const v=visit('main'),end=visit('end','boundary',A,base+7*day),prod=visit('prod')
  const before=visit('prior','prior',A,base-1000)
  await save(v.page(),...Array.from({length:205},()=>v.click()),end.page(),end.click(),
    prod.page({environment:'production'}),prod.click({environment:'production'}),before.page(),before.click())
  assert.equal((await read()).total.clicks,205)
  const late=v.click()
  await save(late)
  assert.equal((await read()).total.clicks,206)
  await save(late)
  assert.equal((await read()).total.clicks,206)
  const edge=visit('edge','edge',A,base+7*day-500)
  await save(edge.page(),edge.click())
  assert.equal((await read()).total.clicks,207)
  await db.query("UPDATE public.d4u_site_behavior_event SET created_at='2026-12-29T23:55:00Z' WHERE event_key=$1",[late.event_key])
  const pending=await read()
  assert.equal(pending.coverage.status,'provisional')
  assert.equal(pending.known.clicks,207)
})
test('08 empty interval, unknown coverage, outage, pending, auth and filters',async()=>{
  assert.equal((await read()).total.visitors,0)
  assert.equal((await read({},inquirySettings.parse({}))).total.visitors,null)
  assert.equal((await read({},inquirySettings.parse({available_since:'2026-12-25'}))).coverage.status,'partial')
  assert.equal((await read({},inquirySettings.parse({available_since:'2026-01-01',gaps:[{from:'2026-12-25',until:'2026-12-26'}]}))).total.clicks,null)
  assert.equal((await read({},config,'2026-12-27T16:05:00.000Z')).coverage.status,'provisional')
  const res={setHeader(){},status(n){this.n=n;return this},json(data){return data}}
  const req={originalUrl:'/admin/tracking/inquiry-summary',method:'GET',auth_context:{actor_type:'user',actor_id:'staff'},
    staff_grant:{enabled:true,pages:[]},scope:{resolve:()=>({db})},query:range}
  assert.equal((await GET(req,res)).code,'FORBIDDEN')
  assert.equal(res.n,403)
  req.staff_grant.pages=['tracking']
  assert.equal((await GET({...req,query:{...range,bad:'x'}},res)).code,'UNSUPPORTED_FILTER')
  assert.equal(res.n,400)
  assert.equal((await GET(req,res)).total.visitors,0)
  const originalUrl=req.originalUrl+'?from=2026-12-21&until=2026-12-28&environment=test&account=10001&ads[]=20001&ads[]=20002'
  assert.equal((await GET({...req,originalUrl},res)).total.visitors,0)
  assert.equal((await GET({...req,originalUrl:originalUrl+'&unexpected=value'},res)).code,'UNSUPPORTED_FILTER')
  assert.equal((await GET({...req,originalUrl:originalUrl+'&account=10002'},res)).code,'UNSUPPORTED_FILTER')
  assert.equal((await GET({...req,query:{...range,environment:'production'}},res)).code,'FORBIDDEN')
})
test('09 Instagram profile vs private message vs unknown vs stream',async()=>{
  const v=visit('nine')
  await save(v.page(),...['social_profile','direct_chat','unknown','live_stream'].map(target_type=>v.click({target_type,channel:'instagram'})))
  const r=await read()
  assert.deepEqual([r.total.clicks,r.other_actions.social_profile,r.other_actions.live_stream,r.check.unknown_targets],[1,1,1,1])
})
test('10 review-only 12-item manifest and a shared button',async()=>{
  const preview=previewInquiryTracking(require('../../../packages/cli/examples/inquiry-tracking-v2.json'))
  assert.deepEqual([preview.pages,preview.items.length,preview.delivery,preview.pii],[3,12,false,false])
  const v=visit('ten')
  const p=v.page(),c=v.click()
  const res={status(n){this.n=n;return this},json(data){return data}}
  const req={headers:{origin:'https://site.test'},body:{events:[p,c,{...c,...B}]},
    scope:{resolve:name=>{assert.equal(name,'tracking');return {db,enqueue:()=>assert.fail('delivery')}}}}
  assert.deepEqual(await POST(req,res),{accepted:3})
  assert.equal(res.n,202)
  const r=await read()
  assert.deepEqual([r.total.clicks,r.groups.length,r.check.duplicate_events],[1,1,1])
  const {rows}=await db.query('SELECT page_path FROM public.d4u_site_behavior_event')
  assert.deepEqual(rows,[{page_path:'/custom365d'},{page_path:'/custom365d'}])
})
