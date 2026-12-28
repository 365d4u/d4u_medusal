// Run only against a freshly migrated disposable database (see website-worker.md).
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {realpathSync} = require('node:fs')
const {createHash,createHmac,randomUUID} = require('node:crypto')
const {parseCronItems,runOnce} = require('graphile-worker')
const {websiteTasks} = require('../.medusa/server/src/worker/registry')
const {workerOptions,runnerPreset} = require('../.medusa/server/src/worker/runtime')
const {pdsCron} = require('../.medusa/server/src/lib/pds-media/tasks')
const {pdsStorage} = require('../.medusa/server/src/lib/pds-order-media-storage')
const {DIRECT_UPLOAD_CACHE_CONTROL} = require('../.medusa/server/src/shared/contracts')

test('isolated PG17 PDS Graphile pipeline',async t=>{
  const url = new URL(process.env.DATABASE_URL)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(+url.port>10000 && !url.password && !url.search && url.pathname==='/media_809')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const options = await workerOptions()
  const db = options.pgPool
  t.after(()=>db.end())
  const sql = async (query,args)=>(await db.query(query,args)).rows
  const [info] = await sql("SELECT current_setting('data_directory') dir,current_setting('server_version_num') ver")
  assert.equal(realpathSync(info.dir),realpathSync(process.env.PDS_MEDIA_TEST_PG_DIR))
  assert.equal(Math.floor(+info.ver/10000),17)
  assert.equal((await sql('SELECT * FROM d4u_order')).length,0)
  delete process.env.PDS_AUTO_SYNC_ENABLED
  delete process.env.TRACKING_DELIVERY_ENGINE
  assert.deepEqual(websiteTasks(db),{})
  assert.deepEqual(pdsCron(),[])
  process.env.TRACKING_DELIVERY_ENGINE='graphile_worker'
  assert.deepEqual(Object.keys(websiteTasks(db)),['tracking.deliver_outbox_event'])
  Object.assign(process.env,{PDS_AUTO_SYNC_ENABLED:'true',PDS_API_KEY:randomUUID(),
    MEDIA_PROCESSOR_HMAC_SECRET:randomUUID(),MEDIA_PROCESSOR_URL:'https://processor.test'})
  assert.equal(Object.keys(websiteTasks(db)).length,5)
  delete process.env.TRACKING_DELIVERY_ENGINE
  const tasks = websiteTasks(db)
  assert.equal(Object.keys(tasks).length,4)
  assert.equal(parseCronItems(pdsCron())[0].options.priority,80)
  const digest = (s,alg='sha256')=>createHash(alg).update(s).digest('hex')
  const files = [], jobs = new Map(), dirs = new Map(), searches = new Set()
  let filterWindow=false
  let polls=0,heads=0,submitError=0,requests=0
  const main = 'CD26DEC0983'
  const media = order=>sql('SELECT * FROM d4u_order_stage_media WHERE order_no=$1 ORDER BY id',[order])
  async function order(no,source,visible=true) {
    dirs.set(no,{name:no,parent_file_id:'root'})
    await sql(`INSERT INTO d4u_order(id,order_no,title,origin,fulfillment_mode)
      VALUES ($1,$1,'test','website_admin','bespoke')`,[no])
    if (source) await sql(`INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,
      gallery_kind,media_type,media_url,snapshot_at,is_visible)
      VALUES ($1,$1,$1,$2,$1,'sketch','image','https://img.3654u.top/test.jpg',now(),$3)`,[no,source,visible])
  }
  function add(no,id,tag='初稿',time='2026-12-26T02:00:00Z',drive='1070') {
    files.push({drive_id:drive,file_id:id,parent_file_id:no,name:tag+'_01.jpg',revision_id:'r1',
      created_at:time,updated_at:time,content_hash:digest(id,'sha1').toUpperCase()})
  }
  pdsStorage.head = async key=>{
    heads++
    return {ContentLength:100,ContentType:'image/webp',CacheControl:DIRECT_UPLOAD_CACHE_CONTROL,
      ChecksumSHA256:Buffer.from(key.split('/').pop().split('.')[0],'hex').toString('base64')}
  }
  global.fetch = async (url,init)=>{
    requests++
    const data = JSON.parse(init.body || '{}')
    if (url.hostname==='bj21063.api.aliyunfile.com') {
      assert.equal(init.headers.Authorization,'Bearer '+process.env.PDS_API_KEY)
      if (url.pathname.endsWith('/search')) {
        assert.equal(data.order_by,'updated_at ASC')
        const [,from] = data.query.match(/\(updated_at >= "([0-9-]+T[0-9:]+)" or created_at >= "\1"\)$/)
        searches.add(data.drive_id)
        const since = Date.parse(from+'Z')
        const matches = files.filter(f=>f.drive_id===data.drive_id &&
          (!filterWindow || Date.parse(f.updated_at)>=since || Date.parse(f.created_at)>=since))
          .sort((a,b)=>Date.parse(a.updated_at)-Date.parse(b.updated_at))
        const start=Number(data.marker), end=start+data.limit
        return Response.json({items:matches.slice(start,end),next_marker:end<matches.length?String(end):''})
      }
      if (url.pathname.endsWith('/get')) return Response.json(dirs.get(data.file_id) || files.find(f=>f.file_id===data.file_id))
      assert.ok(url.pathname.endsWith('/get_download_url'))
      assert.equal(data.expire_sec,900)
      return Response.json({url:'https://a.data.aliyunfile.com/'+data.file_id})
    }
    assert.equal(url.hostname,'processor.test')
    assert.ok(!init.headers.Authorization)
    const message = [init.headers['X-Timestamp'],init.method,url.pathname,init.body||''].join('\n')
    assert.equal(init.headers['X-Signature'],createHmac('sha256',process.env.MEDIA_PROCESSOR_HMAC_SECRET).update(message).digest('hex'))
    if (init.method==='POST') {
      if (submitError) { const status=submitError; submitError=0; return new Response(null,{status}) }
      const file = files.find(f=>data.download_url.endsWith('/'+f.file_id))
      if (file.file_id==='down') return new Response('private',{status:500})
      const job_id=randomUUID()
      const sha256=digest(file.content_hash)
      jobs.set(job_id,{invalid:file.file_id==='bad',slow:file.file_id==='slow',count:0,result:{sha256,r2_key:[data.key_prefix,data.stage,sha256.slice(0,2),sha256+'.webp'].join('/'),
        bytes:100,width:60,height:50,duration_ms:0}})
      return Response.json({ok:true,slot:1,job_id,status:'running'},{status:202})
    }
    polls++
    const job_id=url.pathname.split('/').pop(), job=jobs.get(job_id)
    if (job.invalid) return Response.json({ok:true,slot:1,job_id,status:'failed',code:'invalid_media'})
    return Response.json({ok:true,slot:1,job_id,status:job.slow || job.count++<2?'running':'completed',result:job.result})
  }
  async function cycle() {
    await tasks['pds.scan_recent']({}, {job:{attempts:1,max_attempts:10}})
    for (let i=0;i<50;i++) {
      const pending = await sql('SELECT * FROM graphile_worker.jobs')
      if (!pending.length) return
      for (const j of pending) {
        assert.equal(j.priority,80)
        if (j.task_identifier==='pds.process_file') assert.equal(j.queue_name,'pds_media_dispatch')
        if (j.attempts>1) assert.fail(JSON.stringify(j))
      }
      await sql('SELECT graphile_worker.reschedule_jobs($1,now())',[pending.map(j=>j.id)])
      await runOnce({...options,preset:runnerPreset(),taskList:tasks,noHandleSignals:true,concurrency:1})
    }
    assert.fail('queue did not drain')
  }
  await t.test('classifier stays aligned with offline rules',async()=>{
    const offline = await import('../../../scripts/pds-order-media/classifier.mjs')
    const local = require('../.medusa/server/src/lib/pds-media/classifier')
    for (const path of ['报价.jpg','3D打印文件/初稿_01.jpg','旧/首稿.jpg','首稿.jpg','CAD大型排石.jpg',
      '出蜡/IMG_1234.jpg','执模/视频.mp4','出货/IMG_1000.jpg','戒指_09.jpg','子目录/戒指_09.jpg',
      ...['初稿','改稿','修改稿','改2','第三稿','终稿'].map(tag=>tag+'_04.jpg')])
      assert.deepEqual(local.classify(main,path),offline.classify(main,path))
  })
  const dispatch = ()=>runOnce({...options,preset:runnerPreset(),noHandleSignals:true,concurrency:1,
    taskList:{'pds.process_file':tasks['pds.process_file']}})
  const queued = ()=>sql("SELECT * FROM graphile_worker.jobs WHERE task_identifier='pds.process_file' ORDER BY id")
  await t.test('real jobs defer 429 and full slots, poll repeatedly, commit once and overwrite four IDs',async()=>{
    await order(main)
    for (let i=0;i<4;i++) add(main,'file'+i)
    await tasks['pds.scan_recent']({}, {job:{attempts:1,max_attempts:10}})
    const original=await queued()
    assert.equal(original.length,4)
    submitError=429
    const start=Date.now()
    for (let i=0;i<original.length;i++) await dispatch()
    const [deferred]=await queued()
    assert.equal((await queued()).length,1)
    assert.equal(jobs.size,3)
    const checkDelay=(job,from)=>{
      assert.equal(job.attempts,0)
      assert.equal(job.max_attempts,10)
      assert.equal(job.last_error,null)
      assert.equal(job.locked_at,null)
      assert.ok(+job.run_at>=from+15000 && +job.run_at<=Date.now()+45000)
    }
    checkDelay(deferred,start)
    assert.ok(original.some(j=>j.key===deferred.key && j.id!==deferred.id))
    const previous=requests
    await sql('SELECT graphile_worker.reschedule_jobs($1,now())',[[deferred.id]])
    const full=Date.now()
    await dispatch()
    const next=await queued()
    assert.equal(requests,previous)
    assert.equal(next.length,1)
    assert.equal(next[0].key,deferred.key)
    assert.notEqual(next[0].id,deferred.id)
    checkDelay(next[0],full)
    await cycle()
    assert.equal((await queued()).length,0)
    assert.equal(polls,12)
    assert.ok(heads>=4)
    assert.equal(searches.size,2)
    const before=await media(main)
    assert.equal(before.length,4)
    await cycle()
    assert.equal(jobs.size,4)
    for (const f of files) f.content_hash=digest('changed'+f.file_id,'sha1').toUpperCase()
    await cycle()
    const after=await media(main)
    assert.deepEqual(after.map(r=>r.id),before.map(r=>r.id))
    assert.ok(after.every((r,i)=>r.media_url!==before[i].media_url))
    assert.equal((await sql("SELECT * FROM d4u_pds_media_file WHERE status='committed' AND pds_sha1=lower(pds_sha1)")).length,4)
  })
  await t.test('protected, hidden, legacy, croper and manual edits',async()=>{
    for (const [n,source,v] of [['TE1','website_admin',true],['TE2','croper',false],['TE3','legacy_shipping_media',true],['TE4','croper',true]]) {
      await order(n,source,v)
      add(n,'file-'+n)
    }
    const [old]=(await media(main))
    await sql("UPDATE d4u_order_stage_media SET media_url='https://img.3654u.top/manual.jpg' WHERE id=$1",[old.id])
    for (const f of files.filter(f=>f.parent_file_id===main)) f.content_hash=digest('again'+f.file_id,'sha1')
    await cycle()
    assert.equal((await media(main))[0].media_url,'https://img.3654u.top/manual.jpg')
    assert.deepEqual((await sql("SELECT status FROM d4u_pds_media_file WHERE order_no LIKE 'TE%' ORDER BY order_no")).map(r=>r.status),
      ['skipped_protected','needs_review','skipped_protected','committed'])
    assert.equal((await media('TE3'))[0].source_system,'legacy_shipping_media')
    assert.equal((await media('TE4'))[0].source_system,'pds_order_media')
  })
  await t.test('revision V2, time inversion and shipping rework',async()=>{
    add('TE4','second','改1','2026-12-26T03:00:00Z')
    await cycle()
    assert.deepEqual((await media('TE4')).map(r=>r.version_no).sort(),[1,2])
    add('TE4','early','改2','2026-12-26T01:00:00Z')
    dirs.set('daily',{name:'B每日出货-Daily finished products',parent_file_id:'root'})
    for(const n of ['CD26DEC1001','CD26DEC1002']) {
      await order(n)
      dirs.set(n,{name:n+(n==='CD26DEC1002'?'返修':''),parent_file_id:'daily'})
      add(n,'file-'+n,'出货',undefined,'1040')
    }
    await cycle()
    assert.equal((await media('TE4')).length,2)
    assert.equal((await media('CD26DEC1001'))[0].gallery_kind,'finished')
    assert.equal((await media('CD26DEC1002')).length,0)
    assert.equal((await sql("SELECT * FROM d4u_pds_media_file WHERE pds_file_id IN ('early','file-CD26DEC1002') AND status='needs_review'")).length,2)
    assert.equal((await sql('SELECT * FROM d4u_order_progress_queue')).length,0)
  })
  await t.test('terminal failure cannot strand siblings or cause partial croper replacement',async()=>{
    await order('TE5','croper')
    add('TE5','good')
    add('TE5','bad')
    await cycle()
    assert.deepEqual((await media('TE5')).map(r=>r.source_system),['croper'])
    assert.deepEqual((await sql("SELECT status FROM d4u_pds_media_file WHERE order_no='TE5' ORDER BY pds_file_id")).map(r=>r.status),
      ['failed','needs_review'])
  })
  await t.test('manual hide, delete or admin addition after scan prevents overwrite',async()=>{
    for (const n of ['TE6','TE7','TE8']) {
      await order(n)
      add(n,'file-'+n)
    }
    await cycle()
    for (const f of files.filter(f=>['TE6','TE7','TE8'].includes(f.parent_file_id))) f.content_hash=digest('new'+f.file_id,'sha1')
    await tasks['pds.scan_recent']({}, {job:{attempts:1,max_attempts:10}})
    await sql("UPDATE d4u_order_stage_media SET is_visible=false WHERE order_no='TE6'")
    await sql("DELETE FROM d4u_order_stage_media WHERE order_no='TE7'")
    await sql(`INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,
      gallery_kind,media_type,media_url,snapshot_at,is_visible)
      VALUES ('admin','TE8','TE8','website_admin','admin','sketch','image','https://img.3654u.top/test.jpg',now(),true)`)
    const before=await media('TE8')
    await cycle()
    assert.equal((await media('TE6'))[0].is_visible,false)
    assert.equal((await media('TE7')).length,0)
    assert.deepEqual(await media('TE8'),before)
    assert.equal((await sql('SELECT * FROM d4u_order_progress_queue')).length,0)
  })
  await t.test('poll cap stops stalled work after 35 attempts',async()=>{
    await order('TE9')
    add('TE9','slow')
    const start=polls
    await cycle()
    assert.equal(polls-start,35)
    assert.equal((await sql("SELECT last_error FROM d4u_pds_media_file WHERE pds_file_id='slow'"))[0].last_error,'poll_timeout')
    assert.equal((await media('TE9')).length,0)
  })
  await t.test('a capped pass keeps its watermark and a newer revision invalidates stale jobs',async()=>{
    await order('TE10')
    add('TE10','cap1')
    add('TE10','cap2')
    const [before]=await sql("SELECT last_scanned_at FROM d4u_pds_sync_state WHERE drive_id='1070'")
    process.env.PDS_AUTO_SYNC_MAX_FILES_PER_SCAN='1'
    await tasks['pds.scan_recent']({}, {job:{attempts:1,max_attempts:10}})
    const [state]=await sql("SELECT * FROM d4u_pds_sync_state WHERE drive_id='1070'")
    assert.equal(state.status,'capped')
    assert.deepEqual(state.last_scanned_at,before.last_scanned_at)
    const [old]=await sql("SELECT generation FROM d4u_pds_media_file WHERE pds_file_id='cap1'")
    files.find(f=>f.file_id==='cap1').content_hash=digest('new-cap1','sha1')
    delete process.env.PDS_AUTO_SYNC_MAX_FILES_PER_SCAN
    await tasks['pds.scan_recent']({}, {job:{attempts:1,max_attempts:10}})
    const count=jobs.size
    await tasks['pds.process_file']({drive:'1070',id:'cap1',generation:old.generation},{job:{attempts:1,max_attempts:10}})
    assert.equal(jobs.size,count)
    await cycle()
    assert.equal((await media('TE10')).length,2)
  })
  await t.test('a busy requeue preserves prior real failures',async()=>{
    await order('TE12')
    add('TE12','mixed')
    await tasks['pds.scan_recent']({}, {job:{attempts:1,max_attempts:10}})
    const [first]=await queued()
    submitError=500
    await dispatch()
    assert.equal((await queued())[0].attempts,1)
    await sql('SELECT graphile_worker.reschedule_jobs($1,now())',[[first.id]])
    submitError=429
    await dispatch()
    const [next]=await queued()
    assert.equal(next.attempts,0)
    assert.equal(next.max_attempts,9)
    await cycle()
    assert.equal((await media('TE12')).length,1)
  })
  await t.test('500 consumes real attempts and fails the pending row on attempt ten',async()=>{
    await order('TE11')
    add('TE11','down')
    await tasks['pds.scan_recent']({}, {job:{attempts:1,max_attempts:10}})
    const [first]=await queued()
    for (let attempt=1;attempt<=10;attempt++) {
      await sql('SELECT graphile_worker.reschedule_jobs($1,now())',[[first.id]])
      await dispatch()
      const [job]=await queued()
      assert.equal(job.id,first.id)
      assert.equal(job.attempts,attempt)
      assert.equal(job.last_error,'PDS task failed')
      const [row]=await sql("SELECT status,last_error FROM d4u_pds_media_file WHERE pds_file_id='down'")
      assert.deepEqual(row,attempt===10?{status:'failed',last_error:'remote_failed'}:{status:'pending',last_error:null})
    }
    assert.equal((await sql("SELECT * FROM graphile_worker.jobs WHERE task_identifier='pds.commit_stage'")).length,1)
  })
  await t.test('each drive catches up independently across old pages and identical timestamps',async()=>{
    files.length=0
    const existing=new Set((await queued()).map(j=>j.id))
    filterWindow=true
    process.env.PDS_AUTO_SYNC_MAX_FILES_PER_SCAN='100'
    process.env.PDS_AUTO_SYNC_LOOKBACK_MINUTES='90'
    const base=Date.now()-4*3600000
    await sql('UPDATE d4u_pds_sync_state SET last_scanned_at=$1',[new Date(base-60000)])
    await order('TE13')
    await order('CD26MAR0282')
    dirs.set('CD26MAR0282',{name:'CD26MAR0282',parent_file_id:'daily'})
    for (let i=204;i>=0;i--) {
      add('CD26MAR0282','ship'+i,'出货',new Date(base).toISOString(),'1040')
      add('TE13','draft'+i,'初稿',new Date(base+i*1000).toISOString())
    }
    const scan=()=>tasks['pds.scan_recent']({}, {job:{attempts:1,max_attempts:10}})
    const states=()=>sql('SELECT drive_id,status,last_scanned_at FROM d4u_pds_sync_state ORDER BY drive_id')
    const counts=async()=> (await sql(`SELECT drive_id,count(*)::int AS n FROM d4u_pds_media_file
      WHERE order_no IN ('TE13','CD26MAR0282') GROUP BY drive_id ORDER BY drive_id`)).map(r=>r.n)
    for (const n of [100,200]) {
      await scan()
      assert.deepEqual(await counts(),[n,n])
      assert.deepEqual(await states(),[
        {drive_id:'1040',status:'capped',last_scanned_at:new Date(base)},
        {drive_id:'1070',status:'capped',last_scanned_at:new Date(base+(n-1)*1000)}])
    }
    const start=Date.now()
    await scan()
    assert.deepEqual(await counts(),[205,205])
    assert.ok((await states()).every(r=>r.status==='idle' && +r.last_scanned_at>=start))
    const pending=(await queued()).filter(j=>!existing.has(j.id))
    assert.equal(pending.length,410)
    assert.deepEqual(new Set(pending.map(j=>j.key)),new Set(files.map(f=>'pds_process:'+f.drive_id+':'+f.file_id)))
  })
})
