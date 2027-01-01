// Run against the actual release JS. Never use a developer's database or
// analytics settings; the temporary PG17 server only accepts a private socket.
const {test,before,after} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync,spawn} = require('node:child_process')
const {mkdtempSync,rmSync} = require('node:fs')
const {join} = require('node:path')
const {once} = require('node:events')
const {setTimeout:wait} = require('node:timers/promises')
const {ModulesSdkUtils} = require('@medusajs/framework/utils')
const {Client} = require('pg')
const {run} = require('graphile-worker')
const {Migration20261227090000} = require('../.medusa/server/src/modules/tracking/migrations/Migration20261227090000')
const {Migration20261215100000} = require('../.medusa/server/src/modules/tracking/migrations/Migration20261215100000')
const {enqueue} = require('../.medusa/server/src/modules/tracking/service')
const {TrackingDispatcher,dispatcher} = require('../.medusa/server/src/lib/tracking/dispatcher')
const {parseStoreTrackingEvent} = require('../.medusa/server/src/shared/contracts')
const {replay} = require('../.medusa/server/src/lib/tracking/admin-http')
const {websiteTasks} = require('../.medusa/server/src/worker/registry')
const scheduled = scope => dispatcher(scope).dispatch(25,true)
const trackingTasks = db => Object.keys(websiteTasks(db)).filter(k => k.startsWith('tracking.'))
const {workerOptions,runnerPreset} = require('../.medusa/server/src/worker/runtime')
const {enqueueWebsiteJob} = require('../.medusa/server/src/worker/enqueue')

let root,started,db,options
const scope = {resolve:()=>({db})}
const pg = (command,...args)=>execFileSync(command,args,{encoding:'utf8'})
before(async ()=>{
  assert.match(pg('initdb','--version'),/ 17\./)
  root = mkdtempSync('/tmp/website-worker-')
  pg('initdb','-D',root+'/db','-A','trust','-U','postgres','-E','UTF8','--locale=C')
  pg('pg_ctl','-D',root+'/db','-l',root+'/postgres.log','-o',`-F -p 5432 -h '' -k ${root}`,'-w','start')
  started = true
  process.env = {PATH:process.env.PATH,NODE_ENV:'test',BUSINESS_ENVIRONMENT:'test',
    DATABASE_URL:'postgresql://postgres@localhost/postgres?host='+root,
    ANALYTICS_ZERNIO_ENABLED:'false',ANALYTICS_ZERNIO_MODE:'dry_run'}
  options = await workerOptions()
  db = options.pgPool
  const migration = new Migration20261215100000(null,null)
  await migration.up()
  for (const sql of migration.getQueries()) await db.query(String(sql))
  for (let pass=0;pass<2;pass++) {
    const upgrade = new Migration20261227090000(null,null)
    assert.equal(upgrade.isTransactional(),true)
    await upgrade.up()
    for (const sql of upgrade.getQueries()) await db.query(String(sql))
  }
})
after(async ()=>{
  await db?.end()
  if (started) pg('pg_ctl','-D',root+'/db','-m','fast','-w','stop')
  if (root) rmSync(root,{recursive:true})
})

const event = event_id=>parseStoreTrackingEvent({event_id,event_name:'lead',source:'web',attribution:{anonymous_id:'visitor'}})
const insert = (key,connection=db)=>enqueue(connection,{entity_type:'session',entity_id:'visitor'},event(key))
const row = async key=>(await db.query('SELECT * FROM d4u_tracking_outbox_event WHERE event_id=$1',[key])).rows[0]
const jobs = async ()=>(await db.query('SELECT * FROM graphile_worker.jobs ORDER BY id')).rows
const logs = async key=>(await db.query('SELECT adapter,status,http_status FROM d4u_tracking_delivery_log WHERE event_id=$1 ORDER BY created_at',[key])).rows
const mock = deliver=>new TrackingDispatcher(db,[{name:'zernio',enabled:true,mode:'test',deliver}])
const sent = {status:'sent',request:{},httpStatus:200}
const failed = (httpStatus,retry=true)=>({status:'failed',request:{},httpStatus,retry,error:'HTTP '+httpStatus})
async function until(check,timeout=8000) {
  const end = Date.now()+timeout
  do {
    if (await check()) return
    await wait(30)
  } while (Date.now()<end)
  assert.fail('Timed out waiting for '+check)
}
async function running(dispatcher,work) {
  const runner = await run({...options,preset:runnerPreset(),taskList:websiteTasks(db,dispatcher),noHandleSignals:true,pollInterval:50})
  try { await work() } finally { await runner.stop() }
}

test('Medusa migrates tracking from an empty PG17 database in one batch and skips a second run',async ()=>{
  // Keep the worker fixtures above out of the migration runner's database.
  await db.query('CREATE DATABASE tracking_migrations')
  const database = {clientUrl:'postgresql://postgres@localhost/tracking_migrations',
    driverOptions:{connection:{host:root,ssl:false}}}
  const migrate = ModulesSdkUtils.buildMigrationScript({moduleName:'tracking',
    pathToMigrations:join(__dirname,'../.medusa/server/src/modules/tracking/migrations')})
  const applied = await migrate({options:{database}})
  assert.deepEqual(applied.map(m=>m.name),['Migration20261215100000','Migration20261227090000','Migration20261228095100'])
  assert.deepEqual(await migrate({options:{database}}),[])

  const client = new Client({host:root,user:'postgres',database:'tracking_migrations'})
  await client.connect()
  try {
    await client.query('SELECT channel FROM d4u_tracking_channel_config LIMIT 0')
    await client.query('SELECT event_key FROM d4u_site_behavior_event LIMIT 0')
    await client.query('SELECT epik,platform,ad_account_id,ad_id FROM d4u_attribution_record LIMIT 0')
    const indexes = ['epik','platform','ad_account_id','ad_id'].map(key=>'idx_attribution_record_'+key)
    const {rowCount} = await client.query(`SELECT 1 FROM pg_indexes WHERE schemaname='public'
      AND tablename='d4u_attribution_record' AND indexname=ANY($1)`,[indexes])
    assert.equal(rowCount,indexes.length)
  } finally { await client.end() }
})

test('default legacy enqueue, dispatch and replay work without Graphile; opt-in fails atomically before migration',async ()=>{
  assert.equal(options.concurrency,5)
  assert.equal(options.pollInterval,2000)
  assert.deepEqual(trackingTasks(db),[])
  await insert('legacy')
  await scheduled(scope)
  const saved = await row('legacy')
  assert.equal(saved.status,'skipped_dry_run')
  await dispatcher(scope).replay(saved.id)
  assert.equal((await logs('legacy')).length,2)
  process.env.TRACKING_DELIVERY_ENGINE='graphile_worker'
  await assert.rejects(insert('unmigrated'),{code:'3F000'})
  assert.equal(await row('unmigrated'),undefined)
  await assert.rejects(dispatcher(scope).replay(saved.id),{code:'3F000'})
  assert.equal((await row('legacy')).status,'skipped_dry_run')
  await assert.rejects(run({...options,preset:runnerPreset(),taskList:websiteTasks(db)}),/worker:migrate/)
  assert.equal((await db.query("SELECT to_regnamespace('graphile_worker') AS schema")).rows[0].schema,null)
  for (let i=0;i<2;i++) pg(process.execPath,'.medusa/server/src/worker/migrate.js')
})

test('caller transaction rolls back or commits both writes and duplicate event IDs never replace jobs',async ()=>{
  const tx = await db.connect()
  try {
    for (const end of ['ROLLBACK','COMMIT']) {
      await tx.query('BEGIN')
      assert.equal(await insert('atomic',tx),true)
      assert.equal((await tx.query('SELECT id FROM graphile_worker.jobs')).rows.length,1)
      assert.equal(await row('atomic'),undefined)
      assert.deepEqual(await jobs(),[])
      await tx.query(end)
    }
  } finally { tx.release() }
  assert.equal(await insert('atomic'),false)
  const saved = await row('atomic')
  const [job] = await jobs()
  assert.equal(job.key,'tracking_outbox:'+saved.id)
  assert.equal(job.task_identifier,'tracking.deliver_outbox_event')
  assert.equal(job.queue_name,'tracking:store')
  assert.equal(job.priority,50)
  assert.equal(job.revision,0)
  assert.equal(job.max_attempts,7)
  assert.deepEqual((await db.query('SELECT payload FROM graphile_worker._private_jobs')).rows,[{payload:{outbox_event_id:saved.id}}])
})

test('compiled worker runs dry-run, responds to SIGTERM and leaves no runnable jobs',async t=>{
  const child = spawn(process.execPath,['.medusa/server/src/worker/index.js'],{stdio:['ignore','pipe','pipe']})
  const closed = once(child,'close')
  t.after(()=>{ if (child.exitCode===null) child.kill() })
  let output = ''
  child.stdout.on('data',chunk=>output+=chunk)
  child.stderr.on('data',chunk=>output+=chunk)
  await until(async()=>!(await jobs()).length)
  child.kill('SIGTERM')
  assert.deepEqual(await closed,[0,null])
  assert.match(output,/"stopped"/)
  assert.doesNotMatch(output,/visitor|atomic|postgresql/)
  assert.deepEqual(await logs('atomic'),[{adapter:'zernio',status:'skipped_dry_run',http_status:null}])
})

test('real runner retries 503 with exponential backoff, while a sweep preserves the job',async ()=>{
  let calls = 0
  await insert('transient')
  await running(mock(async()=>++calls===1 ? failed(503) : sent),async()=>{
    await until(async()=> (await jobs()).some(j=>j.attempts===1 && !j.locked_at))
    const [job] = await jobs()
    assert.ok(job.run_at-job.created_at>=2600)
    assert.equal(job.last_error,'Tracking delivery failed')
    assert.equal((await row('transient')).retry_count,1)
    assert.equal((await row('transient')).last_error,'HTTP 503')
    await db.query("UPDATE d4u_tracking_outbox_event SET updated_at=now()-interval '5 minutes' WHERE event_id='transient'")
    await scheduled(scope)
    assert.deepEqual(await jobs(),[job])
    await until(async()=>!(await jobs()).length)
  })
  assert.equal(calls,2)
  assert.equal((await row('transient')).status,'sent')
  assert.deepEqual((await logs('transient')).map(l=>l.http_status),[503,200])
})

test('non-retryable and exhausted failures terminate with no further job or sweep',async ()=>{
  await insert('permanent')
  await insert('exhausted')
  await db.query("UPDATE d4u_tracking_outbox_event SET max_retries=1 WHERE event_id='exhausted'")
  await running(mock(async e=>e.event_id==='permanent' ? failed(400,false) : failed(503)),async()=>{
    await until(async()=>!(await jobs()).length)
  })
  for (const [key,status,count] of [['permanent',400,1],['exhausted',503,2]]) {
    const saved = await row(key)
    assert.equal(saved.status,'failed')
    assert.equal(saved.next_retry_at,null)
    assert.equal(saved.lease_token,null)
    assert.equal(saved.retry_count,count-1)
    assert.deepEqual(await logs(key),Array(count).fill({adapter:'zernio',status:'failed',http_status:status}))
  }
  assert.deepEqual(await dispatcher(scope).dispatch(),{processed:0})
})

test('admin replay replaces delayed work immediately and only one concurrent request wins',async ()=>{
  const {id} = await row('permanent')
  await enqueueWebsiteJob(db,'tracking.deliver_outbox_event',{outbox_event_id:id},{
    jobKey:'tracking_outbox:'+id,runAt:new Date(Date.now()+3600000)})
  async function request() {
    const req = {scope,params:{id},method:'POST',body:{},originalUrl:'/admin/tracking/events/'+id+'/replay',
      staff_grant:{enabled:true,super_admin:true,pages:['tracking']},auth_context:{actor_type:'user',actor_id:'admin'}}
    let code=200
    return replay(req,{setHeader(){},status(n){code=n;return this},json(data){return {code,data}}})
  }
  const results = await Promise.all([request(),request()])
  assert.deepEqual(results.map(r=>r.code).sort(),[200,409])
  assert.deepEqual(results.find(r=>r.code===200).data,{event_id:'permanent',processed:1})
  const [job] = await jobs()
  assert.equal(job.revision,1)
  assert.ok(job.run_at<=new Date())
  assert.equal((await row('permanent')).status,'pending')
  await running(mock(async()=>sent),async()=>until(async()=>!(await jobs()).length,2000))
  assert.deepEqual((await logs('permanent')).map(l=>l.http_status),[400,200])
})

test('concurrent sweeps recover only stale orphans and concurrent deliveries send just once',async ()=>{
  process.env.TRACKING_DELIVERY_ENGINE='legacy'
  await insert('orphan')
  process.env.TRACKING_DELIVERY_ENGINE='graphile_worker'
  await scheduled(scope)
  assert.deepEqual(await jobs(),[])
  await db.query("UPDATE d4u_tracking_outbox_event SET updated_at=now()-interval '5 minutes' WHERE event_id='orphan'")
  await Promise.all([scheduled(scope),scheduled(scope)])
  const tasks = await jobs()
  assert.equal(tasks.length,1)
  assert.equal(tasks[0].revision,0)
  await scheduled(scope)
  assert.deepEqual(await jobs(),tasks)
  const {id} = await row('orphan')
  let calls = 0
  const worker = mock(async()=>{calls++;await wait(100);return sent})
  await Promise.all([worker.deliverJob(id,1,7),worker.deliverJob(id,1,7)])
  await running(worker,async()=>until(async()=>!(await jobs()).length))
  assert.equal(calls,1)
  assert.deepEqual(await logs('orphan'),[{adapter:'zernio',status:'sent',http_status:200}])
})

test('a permanent rejection is not resent when another destination retries after a timeout',async ()=>{
  let rejected=0, retried=0
  const worker = new TrackingDispatcher(db,[
    {name:'zernio',enabled:true,mode:'test',async deliver(){ rejected++; return failed(400,false) }},
    {name:'ga4_mp',enabled:true,mode:'test',async deliver(){
      if (++retried===1) throw new Error('timeout with private@example.test')
      return sent
    }},
  ])
  await insert('mixed')
  await running(worker,async()=>until(async()=>!(await jobs()).length))
  assert.equal(rejected,1)
  assert.equal(retried,2)
  const saved = await row('mixed')
  assert.equal(saved.status,'partial_failed')
  assert.equal(saved.next_retry_at,null)
  assert.equal(saved.last_error,'HTTP 400')
  assert.deepEqual((await logs('mixed')).map(l=>l.status),['failed','failed','sent'])
  assert.equal((await db.query("SELECT count(*)::int AS n FROM d4u_tracking_delivery_log WHERE error_message LIKE '%@%'")).rows[0].n,0)
})

test('a 429 defers to Retry-After without another request or a duplicate job',async ()=>{
  let calls = 0
  await insert('throttled')
  await running(mock(async()=>++calls===1 ? {...failed(429),retryAfterMs:4100} : sent),async()=>{
    await until(async()=> (await jobs()).some(j=>j.attempts===1 && !j.locked_at))
    const {next_retry_at} = await row('throttled')
    await until(async()=> (await jobs()).some(j=>j.attempts===0 && j.run_at>=next_retry_at))
    assert.equal((await jobs()).length,1)
    assert.equal(calls,1)
    await until(async()=>!(await jobs()).length)
    assert.ok(Date.now()>=next_retry_at.getTime())
  })
  assert.equal(calls,2)
  assert.deepEqual((await logs('throttled')).map(l=>l.http_status),[429,200])
})

test('SIGINT drains an in-flight delivery before closing the shared pool',async t=>{
  await insert('drain')
  const lock = await db.connect()
  let child,closed
  try {
    await lock.query('BEGIN')
    await lock.query('LOCK TABLE d4u_tracking_delivery_log IN ACCESS EXCLUSIVE MODE')
    child = spawn(process.execPath,['.medusa/server/src/worker/index.js'])
    closed = once(child,'close')
    t.after(()=>{ if (child.exitCode===null) child.kill() })
    let output = ''
    child.stdout.on('data',chunk=>output+=chunk)
    await until(async()=>!!(await row('drain')).lease_token)
    child.kill('SIGINT')
    await until(()=>output.includes('"draining"'))
    assert.equal(child.exitCode,null)
  } finally {
    await lock.query('ROLLBACK')
    lock.release()
  }
  assert.deepEqual(await closed,[0,null])
  assert.equal((await row('drain')).status,'skipped_dry_run')
  assert.deepEqual(await jobs(),[])
})

test('PG17 channel mutations, IAM audit, gated tests and hot Graphile configuration',async t=>{
  const {randomBytes,createHmac} = require('node:crypto')
  const {Migration20261223054600} = require('../.medusa/server/src/modules/staff-iam/migrations/Migration20261223054600')
  const {noteAuditActor} = require('../.medusa/server/src/modules/staff-iam/audit-actor')
  const {channels,updateChannel,updateSecret,testEvent,storeTrackingConfig} = require('../.medusa/server/src/lib/tracking/channel-http')
  const migration = new Migration20261223054600(null,null)
  await migration.up()
  for (const sql of migration.getQueries()) await db.query(String(sql))
  await db.query('CREATE TABLE d4u_content_record (key text, payload jsonb, deleted_at timestamptz)')
  const requests = [], refreshes = []
  const origin = 'https://store.test/revalidate'
  Object.assign(process.env,{TRACKING_CONFIG_ENCRYPTION_KEY:randomBytes(32).toString('hex'),
    STOREFRONT_REVALIDATE_URL:origin,STOREFRONT_REVALIDATE_INTERNAL_SECRET:randomBytes(32).toString('hex')})
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if (url===origin) {
      const ts = init.headers['X-D4U-Revalidate-Timestamp']
      const sig = createHmac('sha256',process.env.STOREFRONT_REVALIDATE_INTERNAL_SECRET).update(ts+'.'+init.body).digest('hex')
      refreshes.push({valid:init.headers['X-D4U-Revalidate-Signature']===sig,...JSON.parse(init.body)})
      return Response.json({})
    }
    requests.push({url:new URL(url),...JSON.parse(init.body)})
    return Response.json({events_received:1,message:'sensitive-key'})
  })
  async function call(handler,body={},options={}) {
    const method = handler===channels || handler===storeTrackingConfig ? 'GET' : handler===testEvent ? 'POST' : 'PUT'
    const path = '/admin/tracking/channels'+(method==='GET' ? '' : '/meta'+(handler===testEvent ? '/test-event' : handler===updateSecret ? '/secret' : ''))
    const req = {scope,method,originalUrl:path,secure:true,body,params:{channel:'meta'},headers:{},get(){},
      auth_context:{actor_type:'user',actor_id:'staff'},staff_grant:{enabled:true,pages:['tracking-manage']},...options}
    noteAuditActor(req,{user_id:'staff',open_id:'open-staff'})
    let status=200,data
    const headers={}
    await handler(req,{setHeader(k,v){headers[k]=v},status(n){status=n;return this},json(value){data=value}})
    return {status,data,headers}
  }
  const ai = {headers:{'x-d4u-actor-mode':'ai'}}
  const read = {staff_grant:{enabled:true,pages:['tracking']}}
  const input = {public_config:{enabled:true,pixel_id:'123456789'},test_event_code:'TEST999',expected_version:0,mode:'production'}
  const secret = {access_token:'sensitive-key'}
  assert.equal((await call(updateChannel,input,read)).status,403)
  assert.equal((await call(updateChannel,input,ai)).data.code,'AI_PRODUCTION_MODE_FORBIDDEN')
  assert.equal((await call(updateSecret,secret,ai)).data.code,'AI_SECRET_WRITE_FORBIDDEN')
  assert.equal((await call(updateSecret,secret,{secure:false})).data.code,'HTTPS_REQUIRED')
  assert.equal((await call(updateSecret,{api_secret:'invalid'})).status,400)
  const writes = await Promise.all([call(updateChannel,input),call(updateChannel,input)])
  assert.deepEqual(writes.map(w=>w.status).sort(),[200,409])
  assert.equal(writes.find(w=>w.status===200).data.production_gates.node_env,false)
  assert.deepEqual((await call(updateSecret,secret)).data,{has_secret:true,secret_hint:'••••-key'})
  const {rows:[stored]} = await db.query('SELECT * FROM d4u_tracking_channel_config')
  assert.match(stored.secret_config_enc,/^v1:/)
  assert.doesNotMatch(JSON.stringify(stored),/sensitive-key/)
  const {data,headers} = await call(storeTrackingConfig)
  assert.equal(headers['Cache-Control'],'public, max-age=60, stale-while-revalidate=300')
  assert.equal(data.channels.meta.pixel_id,'123456789')
  assert.doesNotMatch(JSON.stringify(data),/TEST999|sensitive|secret|open-staff|test_event_code|v1:/)
  assert.equal((await call(testEvent,{event:'lead'})).data.status,'sent')
  assert.equal(requests[0].data[0].event_name,'Lead')
  const worker = dispatcher(scope)
  await insert('gated')
  await running(worker,async()=>until(async()=>!(await jobs()).length))
  assert.equal((await row('gated')).status,'failed')
  assert.equal(requests.length,1)
  assert.equal((await call(updateChannel,{...input,mode:'test',expected_version:2},ai)).data.version,3)
  await insert('runtime')
  await running(worker,async()=>until(async()=>!(await jobs()).length))
  assert.equal(requests.length,2)
  assert.ok(requests.every(r=>r.test_event_code==='TEST999' && r.url.searchParams.get('access_token')==='sensitive-key'))
  const state = (await call(channels,{},read)).data
  assert.equal(state.channels.length,8)
  assert.equal(state.channels.find(c=>c.channel==='meta').stats_24h.sent>=1,true)
  assert.doesNotMatch(JSON.stringify(state),/sensitive-key/)
  const audit = (await db.query('SELECT * FROM d4u_staff_audit_log ORDER BY occurred_at')).rows
  assert.equal(audit.length,3)
  assert.ok(audit.every(a=>a.actor_open_id==='open-staff'))
  assert.equal(audit[2].safe_summary_json.actor_mode,'ai_assisted')
  assert.doesNotMatch(JSON.stringify(audit),/sensitive-key|TEST999|v1:/)
  assert.deepEqual(refreshes,Array(3).fill({valid:true,tags:['tracking-config'],paths:[]}))
  assert.deepEqual((await call(updateSecret,{clear:true})).data,{has_secret:false,secret_hint:null})
})

test('concurrent CRM replays enqueue one Graphile job and GA-only workers claim it once',async ()=>{
  const {enqueueCrmInquiry} = require('../.medusa/server/src/lib/tracking/crm-inquiry')
  const body = {eventType:'inquiry.qualified',eventId:'evt',crmCustomerId:'19',workspaceId:'7',
    dedupKey:'crm_lead_19',occurredAt:new Date().toISOString(),conversationId:'12',channel:'live_chat'}
  const results = await Promise.all([1,2,3].map(n=>enqueueCrmInquiry(db,{...body,eventId:'evt'+n})))
  assert.equal(results.filter(r=>r.deduplicated).length,2)
  const saved = await row(body.dedupKey)
  const queued = (await jobs()).filter(j=>j.key==='tracking_outbox:'+saved.id)
  assert.equal(queued.length,1)
  assert.match(queued[0].queue_name,/^tracking:server_[01]$/)
  const delivered = []
  const worker = new TrackingDispatcher(db,[{name:'ga4_mp',enabled:true,mode:'test',subscription:'ga4_conversions',
    async deliver(event){delivered.push(event.event_id);return sent}}])
  await running(worker,async()=>until(async()=>(await row(body.dedupKey)).status==='sent'))
  assert.deepEqual(await enqueueCrmInquiry(db,body),{ok:true,deduplicated:true})
  assert.deepEqual(delivered,[body.dedupKey])
  assert.equal((await logs(body.dedupKey)).length,1)
})
