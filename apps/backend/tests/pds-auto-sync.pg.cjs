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
  const pipelineTasks=()=>Object.keys(websiteTasks(db)).filter(name=>name.startsWith('pds.') || name.startsWith('tracking.'))
  assert.deepEqual(pipelineTasks(),[])
  assert.deepEqual(pdsCron(),[])
  process.env.TRACKING_DELIVERY_ENGINE='graphile_worker'
  assert.deepEqual(pipelineTasks(),['tracking.deliver_outbox_event','tracking.repair_outbox'])
  Object.assign(process.env,{PDS_AUTO_SYNC_ENABLED:'true',PDS_API_KEY:randomUUID(),
    MEDIA_PROCESSOR_HMAC_SECRET:randomUUID(),MEDIA_PROCESSOR_URL:'https://processor.test'})
  assert.equal(pipelineTasks().length,6)
  delete process.env.TRACKING_DELIVERY_ENGINE
  const tasks = websiteTasks(db)
  assert.equal(pipelineTasks().length,4)
  assert.equal(parseCronItems(pdsCron())[0].options.priority,80)
  const digest = (s,alg='sha256')=>createHash(alg).update(s).digest('hex')
  const files = [], jobs = new Map(), dirs = new Map(), searches = new Set()
  const forbidden = new Map(), downloads = []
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
    return {ContentLength:100,ContentType:key.endsWith('.mp4')?'video/mp4':'image/webp',CacheControl:DIRECT_UPLOAD_CACHE_CONTROL,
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
      downloads.push(data.file_id)
      if (forbidden.has(data.file_id)) return Response.json({code:forbidden.get(data.file_id),url:'private'},{status:403})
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
      const sha256=digest(file.outputAlias ?? file.content_hash)
      jobs.set(job_id,{invalid:file.file_id==='bad',slow:file.file_id==='slow',count:0,result:{sha256,r2_key:[data.key_prefix,data.stage,sha256.slice(0,2),sha256+(file.name.endsWith('.mp4')?'.mp4':'.webp')].join('/'),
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
      await sql("UPDATE d4u_order SET fulfillment_mode='standard' WHERE id=$1",[n])
      add(n,'file-'+n)
    }
    const [old]=(await media(main))
    await sql("UPDATE d4u_order_stage_media SET media_url='https://img.3654u.top/manual.jpg' WHERE id=$1",[old.id])
    for (const f of files.filter(f=>f.parent_file_id===main)) f.content_hash=digest('again'+f.file_id,'sha1')
    await cycle()
    assert.equal((await media(main)).find(m=>m.id===old.id).media_url,'https://img.3654u.top/manual.jpg')
    assert.deepEqual((await sql("SELECT status FROM d4u_pds_media_file WHERE order_no LIKE 'TE%' ORDER BY order_no")).map(r=>r.status),
      ['committed','committed','skipped_protected','committed'])
    assert.deepEqual((await media('TE1')).filter(m=>m.version_no===1).map(r=>r.source_system),['website_admin'])
    assert.deepEqual((await media('TE2')).map(r=>r.is_visible).sort(),[false,true])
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
    assert.equal((await media('TE4')).length,3)
    assert.equal((await media('CD26DEC1001'))[0].gallery_kind,'finished')
    assert.equal((await media('CD26DEC1002')).length,1)
    assert.equal((await sql("SELECT * FROM d4u_pds_media_file WHERE pds_file_id IN ('early','file-CD26DEC1002') AND status='committed'")).length,2)
    assert.equal((await sql('SELECT * FROM d4u_order_progress_queue')).length,0)
  })
  await t.test('unchanged skipped standard receipts are reconsidered once when seen again',async()=>{
    const no='CD26DEC1667'
    await order(no)
    await sql("UPDATE d4u_order SET fulfillment_mode='standard',is_test=true WHERE id=$1",[no])
    add(no,'flat1')
    add(no,'flat2')
    const receipts=()=>sql("SELECT status,last_error FROM d4u_pds_media_file WHERE order_no=$1",[no])
    await cycle()
    assert.deepEqual(await receipts(),Array(2).fill({status:'skipped_ineligible',last_error:'stage_guard'}))
    await sql("UPDATE d4u_order SET is_test=false WHERE id=$1",[no])
    await cycle()
    const published=await media(no)
    assert.deepEqual(published.map(m=>[m.gallery_kind,m.source_system]),Array(2).fill(['sketch','pds_order_media']))
    assert.deepEqual(await receipts(),Array(2).fill({status:'committed',last_error:null}))
    await cycle()
    assert.deepEqual(await media(no),published)
    assert.deepEqual(await sql('SELECT * FROM d4u_order_progress_queue'),[])
  })
  await t.test('terminal failure cannot strand siblings or cause partial croper replacement',async()=>{
    await order('TE5','croper')
    add('TE5','good')
    add('TE5','bad')
    await cycle()
    assert.deepEqual((await media('TE5')).map(r=>r.source_system).sort(),['croper','pds_order_media'])
    assert.deepEqual((await sql("SELECT status FROM d4u_pds_media_file WHERE order_no='TE5' ORDER BY pds_file_id")).map(r=>r.status),
      ['failed','committed'])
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
    assert.equal((await media('TE6')).find(m=>m.version_no===1).is_visible,false)
    assert.deepEqual((await media('TE7')).map(m=>m.version_no),[2])
    assert.deepEqual((await media('TE8')).filter(m=>m.version_no===1),before)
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
  const runTask=(name,payload={})=>tasks['pds.'+name](payload,{job:{attempts:1,max_attempts:10}})
  const receipt=async id=>(await sql('SELECT * FROM d4u_pds_media_file WHERE pds_file_id=$1',[id]))[0]
  await t.test('historical factory files skip dispatch, polling and HEAD without blocking a safe sibling',async()=>{
    const no='CD26AUG0517'
    await order(no)
    const before=[requests,heads]
    for (const [status,name,task] of [
      ['pending','CD25JUL601牙套-预估成本.jpg','process_file'],
      ['processing','CD26AUG0517预估重量图.png','poll_file'],
      ['processed','CD25APR103-P-实验室钻石预估 改.jpg','commit_stage'],
    ]) {
      const id='historical-'+status
      await sql(`INSERT INTO d4u_pds_media_file(drive_id,pds_file_id,order_no,stage_bucket,
        pds_sha1,original_name,media_kind,status) VALUES('1070',$1,$2,'sketch',$3,$4,'image',$5)`,
        [id,no,digest(id,'sha1'),name,status])
      await runTask(task,task==='commit_stage'?{order_no:no,stage_bucket:'sketch'}:
        {drive:'1070',id,generation:(await receipt(id)).generation})
      const row=await receipt(id)
      assert.deepEqual([row.status,row.last_error],['skipped_ineligible','internal_factory_file'])
    }
    assert.deepEqual([requests,heads],before)
    assert.deepEqual(await media(no),[])
    add(no,'safe-sibling',no+'吊坠')
    add(no,'blocked-sibling',no+'预估重量')
    await cycle()
    assert.equal(await receipt('blocked-sibling'),undefined)
    assert.equal((await receipt('safe-sibling')).status,'committed')
    assert.equal((await media(no)).length,1)
    files.splice(-2)
  })
  const moveStart=files.length
  await t.test('CD26DEC1633 deleted PDS pair advances together and leaves admin V1 intact',async()=>{
    const no='CD26DEC1633'
    await order(no)
    for (const id of ['deleted-front','deleted-side']) add(no,id,'初稿','2026-12-29T20:50:00+08:00')
    const pair=files.slice(moveStart)
    await cycle()
    const old=await media(no)
    assert.deepEqual(old.map(m=>[m.version_no,m.source_system]),Array(2).fill([1,'pds_order_media']))
    await sql('DELETE FROM d4u_order_stage_media WHERE order_no=$1',[no])
    const adminHash=digest('manual-version')
    await sql(`INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,
      gallery_kind,media_type,media_url,snapshot_at,is_visible,created_at,updated_at)
      VALUES ('manual-v1',$1,$1,'website_admin','manual-v1','sketch','image',$2,now(),true,
        '2026-12-30 11:55+08','2026-12-30 11:55+08')`,
      [no,'https://img.3654u.top/c365/order-media/sketch/'+adminHash.slice(0,2)+'/'+adminHash+'.jpg'])
    const manual=await media(no)
    for (const f of pair) {
      const original=await receipt(f.file_id)
      assert.ok(old.some(m=>m.id===original.stage_media_id))
      Object.assign(f,{revision_id:'r2',updated_at:'2026-12-30T19:40:00+08:00',content_hash:digest(f.file_id+'r2','sha1')})
    }
    await runTask('scan_recent')
    for (const f of pair) assert.equal((await receipt(f.file_id)).status,'pending')
    await cycle()
    const after=await media(no)
    assert.deepEqual(after.filter(m=>m.version_no===1),manual)
    assert.equal(after.length,3)
    for (const f of pair) {
      const r=await receipt(f.file_id)
      const row=after.find(m=>m.id===r.stage_media_id)
      assert.deepEqual([r.status,r.last_error,row.version_no,row.source_system,row.media_url],
        ['committed',null,2,'pds_order_media',r.committed_url])
      assert.ok(!old.some(m=>m.id===row.id))
    }
    // Even after deleting the new receipt, a conversion matching admin V1 cannot be inserted.
    await sql('DELETE FROM d4u_order_stage_media WHERE id=$1',[(await receipt(pair[0].file_id)).stage_media_id])
    const retained=await media(no)
    Object.assign(pair[0],{revision_id:'r3',updated_at:'2026-12-30T21:00:00+08:00',
      content_hash:digest('alt-source','sha1'),outputAlias:'manual-version'})
    await cycle()
    assert.deepEqual(await media(no),retained)
    assert.equal((await receipt(pair[0].file_id)).last_error,'skipped_protected_admin_stage')
    assert.deepEqual(await sql('SELECT * FROM d4u_order_progress_queue'),[])
  })
  files.splice(moveStart)
  await t.test('deleted receipts at or below one hour and hidden late edits advance together',async()=>{
    const no='TE1633'
    await order(no)
    for (const id of ['early-edit','exact-edit','hidden-edit']) add(no,id)
    await cycle()
    const hidden=(await receipt('hidden-edit')).stage_media_id
    await sql('DELETE FROM d4u_order_stage_media WHERE order_no=$1 AND id<>$2',[no,hidden])
    await sql('UPDATE d4u_order_stage_media SET is_visible=false WHERE id=$1',[hidden])
    const before=await media(no)
    for (const [i,f] of files.slice(moveStart).entries()) {
      Object.assign(f,{revision_id:'r2',updated_at:['2026-12-26T02:59:59Z','2026-12-26T03:00:00Z','2026-12-26T03:00:01Z'][i],
        content_hash:digest(f.file_id+'r2','sha1')})
    }
    await cycle()
    for (const id of ['early-edit','exact-edit','hidden-edit']) {
      const r=await receipt(id)
      assert.deepEqual([r.status,r.last_error],['committed',null])
      assert.equal(downloads.filter(d=>d===id).length,2)
    }
    assert.deepEqual((await media(no)).filter(m=>m.version_no===1),before)
    assert.equal((await media(no)).filter(m=>m.version_no===2).length,3)
  })
  files.splice(moveStart)
  await t.test('CD26DEC1586 replay is read-only then idempotent, preserves hidden admin V1 and groups four views',async()=>{
    const no='CD26DEC1586'
    await order(no)
    const hash=digest('hidden')
    await sql(`INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,
      gallery_kind,media_type,media_url,snapshot_at,is_visible,created_at,updated_at)
      SELECT 'admin'||i,$1,$1,'website_admin','admin'||i,'sketch','image',
        'https://img.3654u.top/c365/order-media/sketch/'||$2||'.jpg',now(),i<>1,
        '2026-12-26 18:28+08','2026-12-26 18:29+08' FROM generate_series(1,4) i`,[no,hash.slice(0,2)+'/'+hash])
    const before=await media(no)
    add(no,'boundary','初稿','2026-12-26T19:29:00+08:00')
    files.at(-1).outputAlias='hidden'
    await cycle()
    assert.equal((await receipt('boundary')).last_error,'skipped_protected_admin_stage')
    assert.deepEqual(await media(no),before)
    for (let i=27;i<=31;i++) {
      add(no,'new'+i,'初稿','2026-12-29T19:22:'+i+'+08:00')
      const f=files.at(-1)
      if (i===27) f.name='CD26NOV0719实验室石重成本预估.jpg'
      await sql(`INSERT INTO d4u_pds_media_file(drive_id,pds_file_id,order_no,stage_bucket,pds_revision_id,
        pds_sha1,original_name,source_created_at,source_updated_at,media_kind,status,last_error)
        VALUES('1070',$1,$2,'sketch','r1',$3,$4,$5,$5,'image','skipped_protected','skipped_protected_admin_stage')`,
        [f.file_id,no,f.content_hash.toLowerCase(),f.name,f.updated_at])
    }
    const replay=(...args)=>JSON.parse(require('node:child_process').execFileSync(process.execPath,
      ['.medusa/server/src/lib/pds-media/replay.js',...args],{encoding:'utf8'})).count
    const prior=await receipt('new28')
    assert.equal(replay('--dry-run','--order-no',no),4)
    assert.deepEqual(await receipt('new28'),prior)
    assert.equal((await receipt('new27')).status,'skipped_protected')
    assert.equal((await queued()).length,0)
    assert.equal(replay('--apply','--order-no',no),4)
    assert.equal(replay('--apply','--order-no',no),0)
    assert.equal((await queued()).length,4)
    assert.equal((await receipt('new28')).status,'pending')
    assert.equal((await receipt('new27')).status,'skipped_ineligible')
    assert.equal((await receipt('new27')).last_error,'internal_factory_file')
    await cycle()
    const after=await media(no)
    assert.deepEqual(after.filter(m=>m.version_no===1),before)
    assert.equal(after.filter(m=>m.version_no===2).length,4)
    assert.equal(after.length,8)
    add(no,'duplicate-hidden','初稿','2026-12-30T19:22:28+08:00')
    files.at(-1).outputAlias='hidden'
    await cycle()
    assert.equal((await receipt('duplicate-hidden')).last_error,'skipped_protected_admin_stage')
    assert.deepEqual(await media(no),after)
    assert.equal(replay('--dry-run','--all'),0)
    assert.deepEqual(await sql('SELECT * FROM d4u_order_progress_queue'),[])
  })
  files.splice(moveStart)
  await t.test('concurrent independent worker transactions serialize and join the same new admin batch',async()=>{
    const no='CD26DEC1586'
    const {commitVerified}=require('../.medusa/server/src/lib/pds-media/commit')
    const {websiteTransaction}=require('../.medusa/server/src/worker/enqueue')
    const before=await media(no)
    await Promise.all([3,0,1,2].map(i=>websiteTransaction(db,async tx=>{
      const id='concurrent'+i, sha=digest(id)
      const {rows:[row]}=await tx.query(`INSERT INTO d4u_pds_media_file(drive_id,pds_file_id,order_no,stage_bucket,
        pds_revision_id,pds_sha1,original_name,source_updated_at,media_kind,status,r2_sha256,r2_key,bytes)
        VALUES('1070',$1,$2,'sketch','r1',$3,'01.jpg',$4,'image','processed',$5,$6,100) RETURNING generation`,
        [id,no,digest(id,'sha1'),'2026-12-30T19:22:0'+i+'+08:00',sha,'c365/order-media/sketch/'+sha.slice(0,2)+'/'+sha+'.webp'])
      await commitVerified(tx,{order_no:no,stage_bucket:'sketch'},new Set([row.generation]),'live')
    })))
    const after=await media(no)
    assert.deepEqual(after.filter(m=>m.version_no<=2),before)
    assert.equal(after.length,12)
    assert.equal(after.filter(m=>m.version_no===3).length,4)
  })
  await t.test('linked corrections at 1h, four independent late overwrites, directory rank and public root',async()=>{
    const no='TE1047'
    await order(no)
    dirs.set('public',{name:'改稿',parent_file_id:'root'})
    dirs.set(no,{name:no,parent_file_id:'public'})
    for (let i=0;i<4;i++) add(no,'linked'+i)
    await cycle()
    const initial=await media(no)
    const batch=files.slice(moveStart)
    const change=(f,time,revision)=>{
      f.content_hash=digest(f.file_id+revision,'sha1')
      f.updated_at='2026-12-26T'+time+'Z'
      f.revision_id=revision
    }
    change(batch[0],'03:00:00','r2')
    await cycle()
    const v1=await media(no)
    assert.deepEqual(v1.map(m=>m.id),initial.map(m=>m.id))
    assert.equal(v1.filter((m,i)=>m.media_url!==initial[i].media_url).length,1)
    for (const [i,f] of batch.entries()) {
      change(f,'04:00:0'+(4-i),'r3')
      await cycle()
      const r=await receipt(f.file_id)
      assert.equal(r.pds_revision_id,'r3')
      assert.equal(r.pds_sha1,f.content_hash)
      assert.equal((await media(no)).find(m=>m.id===r.stage_media_id).version_no,2)
    }
    const after=await media(no)
    assert.deepEqual(after.filter(m=>m.version_no===1),v1)
    assert.equal(after.length,8)
    dirs.set('revision',{name:'改稿',parent_file_id:no})
    add('revision','subdir','初稿','2026-12-26T04:01:00Z')
    files.at(-1).name='01.jpg'
    await cycle()
    assert.equal((await receipt('subdir')).version_hint,'改稿')
    assert.equal((await media(no)).filter(m=>m.version_no===3).length,1)
    const history=await media(no)
    change(batch[1],'06:00:00','r4')
    batch[1].outputAlias=digest(batch[1].file_id+'r3','sha1')
    await cycle()
    assert.deepEqual(await media(no),history)
    assert.equal((await receipt(batch[1].file_id)).last_error,'same_order_duplicate')
    change(batch[0],'06:00:01','r4')
    await cycle()
    assert.equal((await media(no)).filter(m=>m.version_no===4).length,1)
    assert.deepEqual(await sql('SELECT * FROM d4u_order_progress_queue'),[])
  })
  files.splice(moveStart)
  const originalOrder='CD26SEP0388', correctedOrder='CD26MAR0283'
  await t.test('unpublished moves invalidate old jobs, recover source_moved and release processed siblings',async t=>{
    for (const no of [originalOrder,correctedOrder]) {
      await order(no)
      dirs.set(no,{name:no,parent_file_id:'daily'})
    }
    const ids=['ready','running','frozen','failed','pending1','pending2','pending3']
    for (const id of ['sibling',...ids]) add(originalOrder,id,'出货',undefined,'1040')
    await runTask('scan_recent')
    const refs=new Map()
    for (const id of ['sibling',...ids]) {
      const ref={drive:'1040',id,generation:(await receipt(id)).generation}
      refs.set(id,ref)
      if (['sibling','ready','running'].includes(id)) await runTask('process_file',ref)
      if (['sibling','ready'].includes(id)) for (let i=0;i<3;i++) await runTask('poll_file',ref)
    }
    await sql("UPDATE d4u_pds_media_file SET status='needs_review',last_error='source_moved' WHERE pds_file_id='frozen'")
    await sql("UPDATE d4u_pds_media_file SET status='failed',last_error='remote_failed',retries=2 WHERE pds_file_id='failed'")
    await runOnce({...options,preset:runnerPreset(),noHandleSignals:true,concurrency:1,
      taskList:{'pds.commit_stage':tasks['pds.commit_stage']}})
    const oldCommit=()=>sql("SELECT id FROM graphile_worker.jobs WHERE key=$1",['pds_commit:'+originalOrder+':finished'])
    assert.equal((await oldCommit()).length,0)
    assert.equal((await receipt('sibling')).status,'processed')
    assert.equal((await receipt('ready')).status,'processed')
    assert.equal((await receipt('running')).status,'processing')
    for (const f of files.filter(f=>ids.includes(f.file_id))) f.parent_file_id=correctedOrder
    const events=[]
    const logger=t.mock.method(console,'log',line=>events.push(line))
    await runTask('scan_recent')
    logger.mock.restore()
    assert.deepEqual(events,ids.map(()=>JSON.stringify({service:'d4u-medusa-worker',event:'pds_uncommitted_source_moved_rebind',level:'info'})))
    assert.equal((await oldCommit()).length,1)
    const generations=[]
    for (const id of ids) {
      const r=await receipt(id)
      assert.equal(r.order_no,correctedOrder)
      assert.equal(r.status,'pending')
      assert.notEqual(r.generation,refs.get(id).generation)
      generations.push(r.generation)
      assert.equal(r.retries,0)
      for (const field of ['stage_media_id','processor_slot','processor_job_id','last_error','r2_key','r2_sha256','bytes','width','height','duration_ms'])
        assert.equal(r[field],null)
    }
    const before=requests
    await runTask('process_file',refs.get('pending1'))
    await runTask('poll_file',refs.get('running'))
    assert.equal(requests,before)
    await cycle()
    assert.deepEqual((await media(originalOrder)).map(m=>m.id),[(await receipt('sibling')).stage_media_id])
    const rebound=await Promise.all(ids.map(receipt))
    assert.deepEqual(rebound.map(r=>r.generation),generations)
    assert.ok(rebound.every(r=>r.status==='committed'))
    assert.deepEqual((await media(correctedOrder)).map(m=>m.id),rebound.map(r=>r.stage_media_id).sort())
  })
  await t.test('a committed move stays frozen on repeated scans without changing either gallery',async()=>{
    const before=await Promise.all([originalOrder,correctedOrder].map(media))
    const original=await receipt('sibling')
    files.find(f=>f.file_id==='sibling').parent_file_id=correctedOrder
    await cycle()
    await cycle()
    const frozen=await receipt('sibling')
    assert.equal(frozen.status,'needs_review')
    assert.equal(frozen.last_error,'source_moved')
    assert.equal(frozen.order_no,originalOrder)
    assert.equal(frozen.stage_media_id,original.stage_media_id)
    assert.equal(frozen.generation,original.generation)
    assert.deepEqual(await Promise.all([originalOrder,correctedOrder].map(media)),before)
  })
  await t.test('protected destinations cannot receive unpublished moves',async()=>{
    await order('TE14')
    add('TE14','protected-move')
    await runTask('scan_recent')
    const before=await media('TE3')
    files.find(f=>f.file_id==='protected-move').parent_file_id='TE3'
    await cycle()
    const r=await receipt('protected-move')
    assert.equal(r.order_no,'TE14')
    assert.equal(r.last_error,'source_moved')
    assert.deepEqual(await media('TE3'),before)
    assert.deepEqual(await media('TE14'),[])
  })
  await t.test('a shared committed receipt without a unique media link stays frozen',async()=>{
    const before=await Promise.all([originalOrder,correctedOrder].map(media))
    await sql("UPDATE d4u_pds_media_file SET stage_media_id=null WHERE pds_file_id='ready'")
    files.find(f=>f.file_id==='ready').parent_file_id=originalOrder
    await cycle()
    await cycle()
    const r=await receipt('ready')
    assert.equal(r.order_no,correctedOrder)
    assert.equal(r.last_error,'source_moved')
    assert.deepEqual(await Promise.all([originalOrder,correctedOrder].map(media)),before)
  })
  await t.test('a published source changing stage within its order retains the earlier gallery',async()=>{
    const no='TE1710'
    await order(no)
    add(no,'restaged')
    await cycle()
    const before=await media(no)
    files.at(-1).name='3D确认_01.jpg'
    await cycle()
    const row=await receipt('restaged')
    assert.deepEqual([row.status,row.stage_bucket],['committed','cad'])
    assert.deepEqual((await media(no)).filter(m=>m.gallery_kind==='sketch'),before)
    files.pop()
  })
  await t.test('rebound files still obey the target version capacity',async()=>{
    await order('TE15')
    await order('TE16')
    for (let i=0;i<10;i++) add('TE15','overflow'+i)
    await runTask('scan_recent')
    for (const f of files.filter(f=>f.parent_file_id==='TE15')) f.parent_file_id='TE16'
    await cycle()
    assert.deepEqual(await media('TE15'),[])
    assert.equal((await media('TE16')).filter(m=>m.version_no===1).length,9)
    const rows=await sql("SELECT status,last_error FROM d4u_pds_media_file WHERE order_no='TE16'")
    assert.equal(rows.length,10)
    assert.ok(rows.every(r=>r.status==='committed' && !r.last_error))
  })
  files.splice(moveStart)
  await t.test('recycle bin is terminal and releases the stage, other 403s still retry',async()=>{
    await order('TE17')
    for (const id of ['trashed','recycled','allowed','denied']) add('TE17',id)
    files.find(f=>f.file_id==='trashed').trashed=true
    forbidden.set('recycled','ForbiddenFileInTheRecycleBin')
    forbidden.set('denied','AccessDenied')
    await runTask('scan_recent')
    assert.equal(await receipt('trashed'),undefined)
    const processFile=async id=>runTask('process_file',{drive:'1070',id,generation:(await receipt(id)).generation})
    await assert.rejects(processFile('denied'),/PDS task failed/)
    assert.equal((await receipt('denied')).status,'pending')
    forbidden.delete('denied')
    await processFile('recycled')
    const row=await receipt('recycled')
    assert.deepEqual([row.status,row.last_error,row.retries,row.processor_slot],
      ['skipped_ineligible','pds_recycle_bin',0,null])
    assert.equal((await sql("SELECT * FROM graphile_worker.jobs WHERE key='pds_commit:TE17:sketch'")).length,1)
    await cycle()
    assert.equal((await media('TE17')).length,2)
    assert.equal(downloads.filter(id=>id==='recycled').length,1)
  })
  await t.test('concurrent scans admit one source per stage, other orders can reuse the source and output',async()=>{
    await order('TE18')
    await order('TE19')
    add('TE18','original')
    const original=files.at(-1)
    add('TE18','duplicate')
    files.at(-1).content_hash=original.content_hash
    await Promise.all([runTask('scan_recent'),runTask('scan_recent')])
    assert.equal((await queued()).length,1)
    await cycle()
    const [published]=await media('TE18')
    add('TE18','duplicate2')
    files.at(-1).content_hash=original.content_hash
    add('TE19','foreign')
    files.at(-1).content_hash=original.content_hash
    await cycle()
    const [other]=await media('TE19')
    assert.equal(other.media_url,published.media_url)
    assert.notEqual(other.id,published.id)
    assert.equal((await receipt('foreign')).stage_media_id,other.id)
    add('TE19','foreign-output')
    files.at(-1).outputAlias=original.content_hash
    await cycle()
    for (const id of ['duplicate','duplicate2','foreign-output']) {
      const row=await receipt(id)
      assert.deepEqual([row.status,row.last_error],['skipped_ineligible','same_order_duplicate'])
      assert.equal(downloads.includes(id),id==='foreign-output')
    }
    assert.deepEqual(await media('TE19'),[other])
    assert.deepEqual(await media('TE18'),[published])
    files.splice(files.indexOf(original)+1)
    original.content_hash=digest('overwrite','sha1')
    await cycle()
    const [updated]=await media('TE18')
    assert.equal(updated.id,published.id)
    assert.notEqual(updated.media_url,published.media_url)
    assert.deepEqual(await media('TE19'),[other])
  })
  await t.test('CD25SEP0157 retains manual sketch V1 and imports three shared references into V2',async()=>{
    const no='CD25SEP0157', at='2026-12-26T02:00:01Z'
    await order(no)
    add(no,'reuse2','初稿','2026-12-26T02:00:00Z')
    files.at(-1).content_hash=digest('prior-draft','sha1')
    await cycle()
    files.pop()
    await sql("DELETE FROM d4u_order_stage_media WHERE order_id=$1 AND source_system='pds_order_media'",[no])
    await sql(`INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,
      gallery_kind,media_type,media_url,snapshot_at,is_visible) VALUES($1,$1,$1,'website_admin',$1,
      'sketch','image','https://img.3654u.top/manual.jpg',now(),true)`,[no])
    const [manual]=await media(no)
    await order('TE157')
    for (let i=0;i<3;i++) add('TE157','ref'+i)
    await cycle()
    const refs=await media('TE157')
    for (let i=0;i<3;i++) {
      add(no,'reuse'+i,'初稿',at)
      const hash=digest('ref'+i,'sha1')
      if (i===0) files.at(-1).content_hash=hash.toUpperCase()
      else files.at(-1).outputAlias=hash.toUpperCase()
    }
    await sql(`INSERT INTO d4u_pds_media_file(drive_id,pds_file_id,order_no,stage_bucket,pds_sha1,
      original_name,media_kind,status,last_error) VALUES ('1070','reuse0',$1,'sketch',$2,
      '初稿_01.jpg','image','needs_review','shared_content')`,[no,digest('ref0','sha1')])
    await cycle()
    const rows=await media(no)
    assert.deepEqual(rows.filter(m=>m.version_no===1),[manual])
    assert.equal(rows.length,4)
    assert.deepEqual(rows.filter(m=>m.version_no===2 && m.source_system==='pds_order_media').map(m=>m.media_url).sort(),
      refs.map(m=>m.media_url).sort())
    for (let i=0;i<3;i++) assert.equal((await receipt('reuse'+i)).status,'committed')
    await cycle()
    assert.deepEqual(await media(no),rows)
    const {deleteOrderStageMedia}=require('../.medusa/server/src/modules/customer-account/order-stage-media-actions')
    const {websiteTransaction}=require('../.medusa/server/src/worker/enqueue')
    await deleteOrderStageMedia({transaction:fn=>websiteTransaction(db,fn)},'TE157',refs[0].id,{actor_id:'staff'})
    assert.equal((await media('TE157')).length,2)
    assert.deepEqual(await media(no),rows)
    files.splice(-6)
  })
  await t.test('deleted admin content cannot be revived by another source, including after its receipt changes',async()=>{
    const no='TE1692', sha=digest('removed')
    await order(no,'website_admin')
    await sql("UPDATE d4u_order_stage_media SET media_url=$2 WHERE id=$1",[no,
      'https://img.3654u.top/c365/order-media/sketch/'+sha.slice(0,2)+'/'+sha+'.webp'])
    const {deleteOrderStageMedia}=require('../.medusa/server/src/modules/customer-account/order-stage-media-actions')
    const {websiteTransaction}=require('../.medusa/server/src/worker/enqueue')
    await deleteOrderStageMedia({transaction:fn=>websiteTransaction(db,fn)},no,no,{actor_id:'staff'})
    add(no,'removed-copy')
    files.at(-1).outputAlias='removed'
    await cycle()
    assert.deepEqual(await media(no),[])
    assert.equal((await receipt('removed-copy')).last_error,'same_order_duplicate')
    files.pop()
  })
  await t.test('CD26DEC1693 deleted PDS views only advance on real changes, including legacy reviews',async()=>{
    const no='CD26DEC1693'
    await order(no)
    for (let i=0;i<4;i++) add(no,'design'+i)
    await cycle()
    const batch=files.slice(-4)
    assert.equal((await media(no)).length,4)
    await sql('DELETE FROM d4u_order_stage_media WHERE order_id=$1',[no])
    await sql(`INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,
      gallery_kind,media_type,media_url,snapshot_at,is_visible)
      SELECT 'manual1693'||i,$1,$1,'website_admin','manual1693'||i,'sketch','image',
        'https://img.3654u.top/manual'||i||'.jpg',now(),true FROM generate_series(1,4) i`,[no])
    const before=await media(no)
    await sql("UPDATE d4u_pds_media_file SET status='needs_review',last_error='receipt_changed' WHERE order_no=$1",[no])
    await cycle()
    assert.deepEqual(await media(no),before)
    for (const [i,f] of batch.entries()) {
      Object.assign(f,{revision_id:'r2',content_hash:digest('edited'+i,'sha1'),
        updated_at:i<2?'2026-12-26T02:05:00Z':'2026-12-26T04:05:00Z'})
      await sql(`UPDATE d4u_pds_media_file SET status='needs_review',last_error=$2,pds_sha1=$3,
        source_updated_at=$4 WHERE pds_file_id=$1`,[f.file_id,['receipt_changed',null,'needs_review_capacity',
        'needs_review_version'][i],f.content_hash,f.updated_at])
    }
    await cycle()
    const after=await media(no)
    assert.deepEqual(after.filter(m=>m.version_no===1),before)
    assert.equal(after.filter(m=>m.version_no===2).length,4)
    for (const f of batch) assert.equal((await receipt(f.file_id)).status,'committed')
    files.splice(-4)
  })
  await t.test('visibility stamp change advances, corrupt foreign link only quarantines its own source',async()=>{
    await order('TE1694')
    add('TE1694','toggle')
    await cycle()
    await sql("UPDATE d4u_order_stage_media SET is_visible=false WHERE order_id='TE1694'")
    await sql("UPDATE d4u_order_stage_media SET is_visible=true,updated_at=clock_timestamp() WHERE order_id='TE1694'")
    const before=await media('TE1694')
    files.at(-1).content_hash=digest('toggled','sha1')
    add('TE1694','corrupt')
    add('TE1694','healthy')
    await runTask('scan_recent')
    await sql("UPDATE d4u_pds_media_file SET stage_media_id='TE1' WHERE pds_file_id='corrupt'")
    await cycle()
    const rows=await media('TE1694')
    assert.deepEqual(rows.filter(m=>m.version_no===1),before)
    assert.equal(rows.filter(m=>m.version_no===2).length,2)
    assert.equal((await receipt('corrupt')).last_error,'needs_review_ownership')
    assert.equal((await receipt('healthy')).status,'committed')
    files.splice(-3)
  })
  await t.test('net additions move intact or split by stage limit, then rework stays separate',async()=>{
    for (const [no,start,count,limit] of [['TE1701',6,4,9],['TE1702',1,12,9],['CD26DEC1703',1,18,15]]) {
      await order(no)
      const finished=limit===15
      if (finished) dirs.set(no,{name:no,parent_file_id:'daily'})
      for (let i=0;i<start+count;i++) {
        if (i===start) await cycle()
        add(no,no+'view'+i,finished?'出货':'初稿',undefined,finished?'1040':'1070')
      }
      await cycle()
      const rows=await media(no)
      assert.deepEqual([1,2,3].map(v=>rows.filter(m=>m.version_no===v).length),
        [start,Math.min(limit,count),Math.max(0,count-limit)])
      if (finished) {
        dirs.set('redo',{name:'返工 rework',parent_file_id:no})
        add('redo','redo-view','出货',undefined,'1040')
        await cycle()
        assert.equal((await receipt('redo-view')).version_hint,'rework')
        assert.equal((await sql('SELECT revision_note FROM d4u_order_stage_version WHERE order_id=$1 AND version_no=4',[no]))[0].revision_note,'PDS 返工')
        files.pop()
      }
      files.splice(-start-count)
    }
  })
  await t.test('orphaned linked and shared receipts do not inflate 4 + 4, real 8 + 4 opens V2',async()=>{
    await order('TE20')
    for (let i=0;i<6;i++) add('TE20','capacity'+i)
    await cycle()
    const old=await media('TE20')
    assert.equal(old.length,6)
    await sql('DELETE FROM d4u_order_stage_media WHERE id=ANY($1::text[])',[[old[0].id,old[1].id]])
    await sql('UPDATE d4u_pds_media_file SET stage_media_id=NULL WHERE stage_media_id=$1',[old[1].id])
    for (let i=6;i<10;i++) add('TE20','capacity'+i)
    await cycle()
    assert.equal((await media('TE20')).length,8)
    for (let i=10;i<14;i++) add('TE20','capacity'+i)
    await cycle()
    assert.equal((await media('TE20')).filter(m=>m.version_no===2).length,4)
    for (let i=10;i<14;i++) assert.equal((await receipt('capacity'+i)).status,'committed')
  })
  files.splice(moveStart)
  await t.test('finished accepts 9 images plus 2 videos, fills to 15 and advances for the 16th',async()=>{
    const no='CD26DEC1129'
    await order(no)
    dirs.set(no,{name:no,parent_file_id:'daily'})
    for (let i=0;i<16;i++) {
      add(no,'finished'+i,'出货',undefined,'1040')
      if (i===9 || i===10) files.at(-1).name='出货_'+i+'.mp4'
      if (i!==10 && i!==14 && i!==15) continue
      await cycle()
      const rows=await media(no)
      assert.equal(rows.length,i+1)
      assert.equal(rows.filter(r=>r.gallery_kind==='finished' && r.version_no===1).length,Math.min(i+1,15))
      assert.equal(rows.filter(r=>r.media_type==='video').length,2)
      const saved=await receipt('finished'+i)
      assert.equal(saved.status,'committed')
    }
  })
  files.splice(moveStart)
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
