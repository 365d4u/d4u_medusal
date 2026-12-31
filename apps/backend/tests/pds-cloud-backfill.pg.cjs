// Use the same empty migrated PG17 fixture as pds-auto-sync.pg.cjs, database media_823.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {realpathSync} = require('node:fs')
const {createHash,randomUUID} = require('node:crypto')
const {Pool} = require('pg')
const {runBackfill} = require('../.medusa/server/src/lib/pds-media/cloud-backfill')

test('cloud backfill against isolated PG17 and JSON-only fake endpoints',async t=>{
  const url = new URL(process.env.DATABASE_URL)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(+url.port>10000 && !url.password && !url.search && url.pathname==='/media_823')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const db = new Pool({connectionString:url.href})
  t.after(()=>db.end())
  const sql = async (query,args)=>(await db.query(query,args)).rows
  const [info] = await sql("SELECT current_setting('data_directory') dir,current_setting('server_version_num') ver")
  assert.equal(realpathSync(info.dir),realpathSync(process.env.PDS_MEDIA_TEST_PG_DIR))
  assert.equal(Math.floor(+info.ver/10000),17)
  assert.equal((await sql('SELECT * FROM d4u_order')).length,0)
  const secret = randomUUID()
  Object.assign(process.env,{PDS_BASE_URL:'https://pds.test',PDS_API_KEY:secret,
    MEDIA_PROCESSOR_URL:'https://processor.test',MEDIA_PROCESSOR_HMAC_SECRET:secret,
    MEDIA_PROCESSOR_KEY_PREFIX:'c365/order-media'})
  const no = n=>'CD25SEP'+String(n).padStart(4,'0')
  const folder = (name,file_id)=>({type:'folder',name,file_id})
  const tree = {
    '1070':[folder('2025年','year')],year:[folder('9月SEP','stages')],stages:[],
    '1040':[folder('B每日出货-Daily finished products','ship')],ship:[folder('2025','y')],
    y:[folder('202509','m')],m:[folder('0925','day')],day:[]
  }
  const digest = (s,alg='sha256')=>createHash(alg).update(s).digest('hex')
  const add = (n,id,name='初稿_01.jpg',created_at='2025-09-10T00:00:00Z')=>{
    tree[no(n)].push({type:'file',name,file_id:id,parent_file_id:no(n),revision_id:'r1',
      created_at,updated_at:created_at,content_hash:digest(id,'sha1')})
  }
  async function old(n,source,visible=true) {
    await sql(`INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,
      gallery_kind,media_type,media_url,snapshot_at,is_visible)
      VALUES ($1,$1,$1,$2,$1,$3,'image','https://img.3654u.top/old.jpg',now(),$4)`,
      [no(n),source,n===1||n===10?'finished':'sketch',visible])
  }
  for (let n=1;n<=12;n++) {
    if (n!==8) await sql(`INSERT INTO d4u_order(id,order_no,title,origin,fulfillment_mode,is_test)
      VALUES ($1,$1,'private','website_admin','bespoke',$2)`,[no(n),n===7])
    tree[n===1||n===10?'day':'stages'].push(folder(no(n)+' private',no(n)))
    tree[no(n)]=[]
    add(n,'id'+n)
  }
  // Orders 4 and 5 share the same source and converted object.
  tree[no(4)][0].content_hash=tree[no(5)][0].content_hash
  await old(1,'legacy_shipping_media')
  await old(2,'website_admin')
  await old(3,'croper',false)
  await old(4,'croper')
  await old(9,'unknown')
  await old(12,'croper')
  add(4,'second','初稿_02.jpg')
  add(5,'blocked','分色图首稿.jpg')
  add(5,'blocked2','3D打印文件.jpg')
  add(5,'blocked3','石资料首稿.png')
  add(5,'blocked4','初稿_01.psd')
  add(5,'cost',no(5)+'-实验室钻石成本.jpg')
  add(5,'estimate',no(5)+'-实验室石重预估图.JPG')
  add(5,'weight',no(5)+'预估重量.jpg')
  add(10,'factory-video','出货核价.mp4')
  for (const [dir,label] of [['cost-dir','成本'],['weight-dir','预估重量']]) {
    tree[no(5)].push(folder(label,dir))
    tree[dir]=[{...tree[no(5)][0],file_id:'blocked-'+dir,parent_file_id:dir}]
  }
  for (let i=0;i<15;i++) add(10,'video'+i,'video.mp4')
  add(11,'earlier','改1_01.jpg','2025-09-01T00:00:00Z')
  const logs=[],jobs=new Map(),downloads=[],waits=[]
  let fail=true,throttle=true
  const statuses=[429,502,503]
  t.mock.method(global,'fetch',async (url,init)=>{
    const body = JSON.parse(init.body||'{}')
    if (url.hostname==='pds.test') {
      if (url.pathname.endsWith('/list')) {
        if (throttle) { throttle=false; return new Response(null,{status:429}) }
        return Response.json({items:tree[body.parent_file_id==='root'?body.drive_id:body.parent_file_id]})
      }
      if (url.pathname.endsWith('/get')) return Response.json(Object.values(tree).flat().find(f=>f.file_id===body.file_id))
      assert.ok(url.pathname.endsWith('/get_download_url'))
      downloads.push(body.file_id)
      return Response.json({url:'https://private.test/'+body.file_id+'?secret='+secret})
    }
    assert.equal(url.hostname,'processor.test')
    if (statuses.length && body.download_url?.includes('/id5?')) return new Response(null,{status:statuses.shift()})
    if (init.method==='POST') {
      assert.equal(body.pool,'backfill')
      assert.equal(body.filename,body.stage==='finished'?'source.mp4':'source.jpg')
      const job_id = randomUUID()
      jobs.set(job_id,{id:new URL(body.download_url).pathname.slice(1),stage:body.stage})
      return Response.json({ok:true,status:'running',job_id,slot:15},{status:202})
    }
    const job_id=url.pathname.split('/').pop(),{id,stage}=jobs.get(job_id)
    const base={ok:true,slot:15,job_id}
    if (id==='second' && fail) return Response.json({...base,status:'failed',code:secret})
    if (id==='id6') await old(6,'website_admin')
    if (id==='id12') await sql('UPDATE d4u_order_stage_media SET is_visible=false WHERE id=$1',[no(12)])
    const sha256=digest(Object.values(tree).flat().find(f=>f.file_id===(id==='copy'?'id4':id)).content_hash)
    return Response.json({...base,status:'completed',result:{sha256,bytes:100,width:10,height:10,duration_ms:0,
      r2_key:'c365/order-media/'+stage+'/'+sha256.slice(0,2)+'/'+sha256+(stage==='finished'?'.mp4':'.webp')}})
  })
  const run = apply=>runBackfill(db,{apply,kinds:['stages','finished'],months:['2025-09'],concurrency:13},
    data=>logs.push(data),async ms=>{waits.push(ms)})
  const media = n=>sql('SELECT * FROM d4u_order_stage_media WHERE order_no=$1',[no(n)])
  const receipts = ()=>sql('SELECT * FROM d4u_pds_media_file')
  await t.test('dry run filters every protected group before obtaining URLs',async()=>{
    await run(false)
    assert.equal(logs[0].pending,5)
    assert.deepEqual(logs[0].skipped,{ineligible_order:2,skipped_existing_other_source:1,
      skipped_existing_legacy_media:1,skipped_protected_admin_stage:1,needs_review_hidden_stage:1,
      needs_review_capacity:16,needs_review_version:2})
    assert.equal(downloads.length+jobs.size,0)
    assert.deepEqual(await receipts(),[])
  })
  await t.test('one failed sibling preserves croper, concurrent changes win, empty stage commits',async()=>{
    assert.equal(await run(true),1)
    assert.equal(statuses.length,0)
    assert.ok(waits.some(ms=>ms>=1000 && ms<1250))
    assert.equal((await media(4))[0].source_system,'croper')
    assert.equal((await media(5))[0].source_system,'pds_order_media')
    assert.equal((await media(6))[0].source_system,'website_admin')
    assert.equal((await media(12))[0].is_visible,false)
    assert.deepEqual((await receipts()).map(r=>r.pds_file_id),['id5'])
    assert.deepEqual(logs.at(-1).stages,{incomplete_stage:1,committed:1,
      skipped_protected_admin_stage:1,needs_review_hidden_stage:1})
  })
  await t.test('complete replacement and idempotent re-run',async()=>{
    fail=false
    tree.year[0].name='09月SEP'
    downloads.length=0
    assert.equal(await run(true),0)
    assert.deepEqual(downloads.sort(),['id4','second'])
    const rows=await media(4)
    assert.equal(rows.length,2)
    const [other]=await media(5)
    assert.ok(rows.some(r=>r.media_url===other.media_url && r.id!==other.id))
    assert.ok(rows.every(r=>r.source_system==='pds_order_media'))
    assert.ok((await receipts()).every(r=>r.status==='committed' && r.stage_media_id && r.r2_key && r.processor_slot===null))
    await run(true)
    assert.equal(logs.at(-2).skipped.already_committed,3)
    assert.equal(downloads.length,2)
  })
  await t.test('linked overwrite stays in place and a later draft advances the version',async()=>{
    const [before]=await media(5)
    const file=tree[no(5)][0]
    file.content_hash=digest('changed','sha1')
    file.revision_id='r2'
    add(5,'draft','改1_01.jpg','2025-09-11T00:00:00Z')
    assert.equal(await run(true),0)
    const after=await media(5)
    assert.equal(after.length,2)
    assert.notEqual(after.find(r=>r.id===before.id).media_url,before.media_url)
    assert.deepEqual(after.map(r=>r.version_no).sort(),[1,2])
  })
  await t.test('failed live overwrite with cleared output metadata recovers from the committed URL',async()=>{
    const file=tree[no(5)][0]
    file.content_hash=digest('retry','sha1')
    file.revision_id='r3'
    const [before]=await sql(`UPDATE d4u_pds_media_file SET status='failed',r2_sha256=NULL,bytes=NULL,
      r2_key=NULL,pds_sha1=$1,pds_revision_id='r3' WHERE pds_file_id='id5' AND stage_media_id IS NOT NULL
      RETURNING stage_media_id,committed_url`,[file.content_hash])
    assert.ok(before.stage_media_id && before.committed_url)
    downloads.length=0
    assert.equal(await run(false),0)
    assert.equal(logs.at(-1).pending,1)
    assert.deepEqual(downloads,[])
    assert.equal((await receipts()).find(r=>r.pds_file_id==='id5').status,'failed')
    assert.equal(await run(true),0)
    assert.deepEqual(downloads,['id5'])
    const saved=(await receipts()).find(r=>r.pds_file_id==='id5')
    assert.equal(saved.status,'committed')
    assert.equal(saved.stage_media_id,before.stage_media_id)
    assert.equal(saved.r2_sha256,digest(file.content_hash))
    assert.equal(Number(saved.bytes),100)
    assert.notEqual(saved.committed_url,before.committed_url)
    assert.equal((await media(5)).length,2)
  })
  await t.test('two distinct files with the same output share one visible item',async()=>{
    add(4,'copy','初稿_03.jpg')
    assert.equal(await run(true),0)
    assert.equal((await media(4)).length,2)
    const copy=(await receipts()).find(r=>r.pds_file_id==='copy')
    assert.equal(copy.status,'committed')
    assert.equal(copy.stage_media_id,null)
    assert.ok(copy.committed_url)
    await run(false)
    assert.equal(logs.at(-1).pending,0)
  })
  await t.test('covered SHA1 skips processing, a shipping day video uses the finished stage',async()=>{
    add(4,'covered','初稿_04.jpg')
    tree[no(4)].at(-1).content_hash=tree[no(4)][0].content_hash
    tree.day.push(folder(no(13),no(13)))
    tree[no(13)]=[]
    add(13,'finished','private.mp4')
    await sql(`INSERT INTO d4u_order(id,order_no,title,origin,fulfillment_mode)
      VALUES ($1,$1,'private','website_admin','standard')`,[no(13)])
    downloads.length=0
    assert.equal(await run(true),0)
    assert.deepEqual(downloads,['finished'])
    const [video]=await media(13)
    assert.equal(video.gallery_kind,'finished')
    assert.equal(video.media_type,'video')
  })
  await t.test('preflight ignores deleted receipts, including a shared source still listed by PDS',async()=>{
    const order=no(14)
    tree.stages.push(folder(order,order))
    tree[order]=[]
    await sql(`INSERT INTO d4u_order(id,order_no,title,origin,fulfillment_mode)
      VALUES ($1,$1,'private','website_admin','bespoke')`,[order])
    add(14,'trashed')
    tree[order][0].trashed=true
    for (let i=0;i<6;i++) add(14,'batch'+i)
    assert.equal(await run(true),0)
    assert.equal((await media(14)).length,6)
    const deleted=await sql(`DELETE FROM d4u_order_stage_media WHERE id IN (
      SELECT stage_media_id FROM d4u_pds_media_file WHERE pds_file_id IN ('batch0','batch1')) RETURNING id`)
    assert.equal(deleted.length,2)
    await sql("UPDATE d4u_pds_media_file SET stage_media_id=NULL WHERE pds_file_id='batch1'")
    downloads.length=0
    for (let i=6;i<10;i++) add(14,'batch'+i)
    assert.equal(await run(true),0)
    assert.deepEqual(downloads.sort(),['batch6','batch7','batch8','batch9'])
    assert.equal((await media(14)).length,8)
    for (let i=10;i<14;i++) add(14,'batch'+i)
    await run(false)
    assert.equal(logs.at(-1).pending,0)
    assert.equal(logs.at(-1).skipped.needs_review_capacity,30)
  })
  assert.deepEqual(await sql('SELECT * FROM d4u_order_progress_queue'),[])
  await t.test('targeted recovery accepts historical NULL and stage_guard reasons, then becomes a no-op',async()=>{
    const order=no(15)
    tree.stages.push(folder(order,order))
    tree[order]=[]
    await sql(`INSERT INTO d4u_order(id,order_no,title,origin,fulfillment_mode)
      VALUES ($1,$1,'private','website_admin','standard')`,[order])
    for (const id of ['view1','view2']) {
      add(15,id)
      await sql(`INSERT INTO d4u_pds_media_file(drive_id,pds_file_id,order_no,stage_bucket,original_name,
        pds_sha1,media_kind,status,last_error)
        VALUES ('1070',$1,$2,'sketch','初稿_01.jpg',$3,'image','skipped_ineligible','stage_guard')`,
        [id,order,digest(id,'sha1')])
    }
    add(15,'unrelated','出蜡.jpg')
    const recover=apply=>runBackfill(db,{apply,kinds:['stages'],months:['2025-09'],concurrency:2,
      recover:order+':sketch'},data=>logs.push(data),async()=>{})
    downloads.length=0
    await recover(false)
    assert.equal(logs.at(-1).pending,2)
    assert.deepEqual(downloads,[])
    await sql("UPDATE d4u_pds_media_file SET last_error=NULL WHERE pds_file_id='view2'")
    await recover(false)
    assert.equal(logs.at(-1).pending,2)
    for (const reason of ['other_error','pds_recycle_bin']) {
      await sql("UPDATE d4u_pds_media_file SET last_error=$1 WHERE pds_file_id='view1'",[reason])
      await recover(true)
      assert.equal(logs.at(-2).skipped.recovery_mismatch,2)
      assert.deepEqual(downloads,[])
      assert.deepEqual(await media(15),[])
    }
    await sql("UPDATE d4u_pds_media_file SET last_error=NULL WHERE pds_file_id='view1'")
    await recover(false)
    assert.equal(logs.at(-1).pending,2)
    assert.equal(await recover(true),0)
    assert.deepEqual((await media(15)).map(m=>m.gallery_kind),['sketch','sketch'])
    assert.equal(await recover(true),0)
    assert.deepEqual(downloads.sort(),['view1','view2'])
    assert.equal(logs.at(-2).skipped.already_committed,2)
    assert.deepEqual(await sql('SELECT * FROM d4u_order_progress_queue'),[])
  })
  await t.test('finished backfill commits 11 and 15 files and skips 16 finished or 10 sketch files',async()=>{
    tree.day=[]
    tree.stages=[]
    for (const [n,count] of [[16,11],[17,15],[18,16],[19,10]]) {
      const finished=n!==19
      await sql(`INSERT INTO d4u_order(id,order_no,title,origin,fulfillment_mode)
        VALUES ($1,$1,'private','website_admin','bespoke')`,[no(n)])
      tree[finished?'day':'stages'].push(folder(no(n),no(n)))
      tree[no(n)]=[]
      for (let i=0;i<count;i++) add(n,'limit-'+n+'-'+i,finished?'video.mp4':'初稿_01.jpg')
    }
    downloads.length=0
    assert.equal(await run(false),0)
    assert.deepEqual(logs.at(-1).skipped,{needs_review_capacity:26})
    assert.equal(logs.at(-1).pending,26)
    assert.equal(await run(true),0)
    assert.equal(downloads.length,26)
    for (const [n,count] of [[16,11],[17,15]]) {
      const rows=await media(n)
      assert.equal(rows.length,count)
      assert.ok(rows.every(r=>r.gallery_kind==='finished' && r.version_no===1))
      const saved=(await receipts()).filter(r=>r.order_no===no(n))
      assert.equal(saved.length,count)
      assert.ok(saved.every(r=>r.status==='committed' && r.stage_media_id))
    }
    assert.deepEqual(await media(18),[])
    assert.deepEqual(await media(19),[])
  })
  await t.test('locked backfill commit rejects a verified historical cost estimate',async()=>{
    const {commitVerified}=require('../.medusa/server/src/lib/pds-media/commit')
    const [row]=await sql(`INSERT INTO d4u_pds_media_file(drive_id,pds_file_id,order_no,stage_bucket,
      pds_sha1,original_name,media_kind,status) VALUES('1070','stale',$1,'cad',$2,
      'CD26MAR0770-P-实验室钻石成本.jpg','image','processed') RETURNING generation`,[no(5),digest('stale','sha1')])
    const {websiteTransaction}=require('../.medusa/server/src/worker/enqueue')
    await websiteTransaction(db,async tx=>{
      await commitVerified(tx,{order_no:no(5),stage_bucket:'cad'},new Set([row.generation]),'backfill')
    })
    const saved=(await receipts()).find(r=>r.pds_file_id==='stale')
    assert.deepEqual([saved.status,saved.last_error],['skipped_ineligible','internal_factory_file'])
    assert.ok((await media(5)).every(m=>m.gallery_kind!=='cad'))
  })
  assert.deepEqual(await sql('SELECT * FROM d4u_pds_sync_state'),[])
  assert.doesNotMatch(JSON.stringify(logs),new RegExp(secret+'|private|CD25SEP|https:|初稿|id[0-9]'))
})
