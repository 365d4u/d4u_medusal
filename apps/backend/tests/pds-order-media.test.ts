import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { Readable } from 'node:stream'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { DIRECT_UPLOAD_CACHE_CONTROL, orderStageMediaOrigin } from '../src/shared/contracts'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { cliBearer } from '../src/modules/staff-iam/cli'
import { randomToken, seal } from '../src/modules/staff-iam/sessions'
import { iamConfig } from '../src/modules/staff-iam/config'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { backfillOrderProgressQueue } from '../src/modules/customer-account/progress-queue-backfill'
import { readPlan,signPlan } from '../src/modules/customer-account/pds-order-media-plan'
import { mediaGroups } from '../src/modules/customer-account/progress-read'
import { listOrderStageMediaGroups,mirrorOrderMedia,visibleOrderMediaBatch } from '../src/modules/customer-account/order-stage-media'
import { masterRouter } from './master-iam-fixture'

const batch_id = 'local-734'
const item = (order_no:string,data='test',stage='cad')=>({order_no,stage,media_type:'image',
  content_sha256:sha256(data),byte_size:Buffer.byteLength(data),source_file_id:'file',source_revision_id:'1'})
const key = (data='test')=>'c365/order-media/cad/'+sha256(data).slice(0,2)+'/'+sha256(data)+'.webp'
const url = (data='test')=>orderStageMediaOrigin+'/'+key(data)
const head = {ContentType:'image/webp',ContentLength:4,CacheControl:DIRECT_UPLOAD_CACHE_CONTROL}
const checksum = (s:string)=>createHash('sha256').update(s).digest('base64')

// Opt in only with an empty, disposable PG17 clone of the migrated schema.
if (process.env.PDS_MEDIA_TEST_PG_DIR) test('PDS order media through the Medusa router and isolated PG17',async t=>{
  const uri = new URL(process.env.DATABASE_URL!)
  assert.equal(uri.hostname,'127.0.0.1')
  assert.ok(+uri.port>10000 && !uri.password && !uri.search && uri.pathname==='/media_734')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const pg = database(uri.href)
  t.after(async()=>{await auditQueue.flush();await pg.end()})
  const {rows:[info]} = await pg.query(`SELECT current_setting('data_directory') dir,
    current_setting('server_version_num') ver,current_database() db,inet_server_port() port`)
  assert.equal(await realpath(info.dir),await realpath(process.env.PDS_MEDIA_TEST_PG_DIR!))
  assert.equal(Math.floor(+info.ver/10000),17)
  assert.equal(info.db,'media_734')
  assert.equal(info.port,+uri.port)
  assert.equal((await pg.query('SELECT count(*) FROM d4u_order')).rows[0].count,'0')
  const saved = {...process.env}
  t.after(()=>{process.env=saved})
  Object.assign(process.env,{MEDUSA_MEDIA_PROVIDER:'r2',STOREFRONT_URL:'http://localhost:3000',
    PUBLIC_BACKEND_URL:'http://localhost:9000',R2_ENDPOINT:'https://'+'0'.repeat(32)+'.r2.cloudflarestorage.com',
    R2_ACCESS_KEY_ID:'fake',R2_SECRET_ACCESS_KEY:'fake',R2_BUCKET:'local-only',R2_PREFIX:'test_c365/medusa/'})
  const objects = new Map<string,object>()
  let denied = false,body='test',gets=0,heads=0,unexpected=0
  t.mock.method(S3Client.prototype,'send',async(command:HeadObjectCommand|GetObjectCommand)=>{
    if (command instanceof GetObjectCommand) {
      gets++
      return {Body:Readable.from([Buffer.from(body.slice(0,2)),Buffer.from(body.slice(2))])}
    }
    if (!(command instanceof HeadObjectCommand)) { unexpected++;throw new Error('Unexpected storage operation') }
    heads++
    if (denied) throw {$metadata:{httpStatusCode:403}}
    const object = objects.get(command.input.Key!)
    if (!object) throw {$metadata:{httpStatusCode:404}}
    return object
  })
  const {api:request} = await masterRouter(t,'/admin/order-media')
  const api:typeof request = (path,...args)=>request('/pds-import'+path,...args)
  await pg.query(`INSERT INTO d4u_customer_profile(customer_no) VALUES ('CUS734');
    INSERT INTO d4u_order(id,order_no,customer_no,origin,fulfillment_mode,status,title,current_stage,product_total_cents)
      SELECT 'id'||n,'CD'||n,'CUS734','legacy_flow',CASE WHEN n=7 THEN 'standard' ELSE 'bespoke' END,
        CASE WHEN n=8 THEN 'cancelled' ELSE 'active' END,'Fixture','cad',10000 FROM generate_series(1,40) n;
    UPDATE d4u_order SET deleted_at=now() WHERE id='id9';
    INSERT INTO d4u_order(id,order_no,origin,title) VALUES ('ambiguous',' cd10 ','legacy_flow','Fixture');
    INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,audit_bucket,order_no,status)
      VALUES ('FS_'||repeat('A',32),'flow',' cd11 ','active','CD11','active')`)
  const seed = async(n:number,source:string,visible=true,mediaUrl=url(),version=1,orderId:string|null='id'+n)=>
    pg.query(`INSERT INTO d4u_order_stage_media
      (id,order_id,order_no,source_system,source_report_id,gallery_kind,media_type,media_url,snapshot_at,is_visible,version_no)
      VALUES ($1,$2,$3,$4,$1,'cad','image',$5,now(),$6,$7)`,
      [source+n,orderId,' cd'+n+' ',source,mediaUrl,visible,version])
  await seed(1,'website_admin',true,url(),2)
  await seed(1,'croper')
  await seed(2,'website_admin',false,url(),3,null)
  await seed(2,'croper')
  await seed(3,'croper',false)
  await seed(4,'flow',true,orderStageMediaOrigin+'/old.jpg')
  await seed(5,'croper')
  await seed(5,'flow')
  await seed(6,'pds_order_media')
  await seed(12,'pds_order_media',true,orderStageMediaOrigin+'/old.jpg')
  const counts = async()=>{
    await auditQueue.flush()
    return (await pg.query(`SELECT (SELECT count(*) FROM d4u_order_stage_media) files,
      (SELECT count(*) FROM d4u_order_stage_version) versions,(SELECT count(*) FROM d4u_staff_audit_log) audit`)).rows[0]
  }
  const plan = async(n:number)=> (await api('/plan',200,{items:[item('CD'+n)],check_r2:false})).details[0].plan_token
  const commit = (plan_token:string,status=200)=>api('/commit',status,{plan_token,batch_id})
  await t.test('PDS logs require settings read access and never grant import rights',async()=>{
    await request('/pds-logs',401,undefined,false)
    await request('/pds-logs',403)
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{custom-orders,email-log}'")
    await request('/pds-logs',403)
    for (const page of ['store-settings','store-settings-edit']) {
      await pg.query('UPDATE d4u_staff_direct_grant SET permissions=ARRAY[$1::text]',[page])
      assert.equal((await request('/pds-logs',200)).total,0)
      for (const path of ['/plan','/presign','/commit']) await api(path,403,{})
    }
  })
  await t.test('PDS logs filter, paginate and resolve only unique live orders without exposing receipts',async()=>{
    const logs = (q='',status=200)=>request('/pds-logs?'+q,status)
    await pg.query(`INSERT INTO d4u_pds_sync_state (drive_id,status,scanned_count,committed_count,last_error)
        VALUES ('1070','idle',9,2,NULL),('1040','failed',3,0,'private-url');
      INSERT INTO d4u_pds_media_file (drive_id,pds_file_id,order_no,stage_bucket,original_name,status,last_error,
        media_kind,updated_at,pds_sha1,r2_key,committed_url,processor_job_id,pds_revision_id,r2_sha256)
      SELECT drive,id,no,stage,name,status,err,'image',stamp,repeat('a',40),'secret-key','secret-url','secret-job',
        'secret-revision',repeat('b',64) FROM (VALUES
        ('1070','a','CD1','cad','Test_01.jpg','committed',NULL,now()),
        ('1070','b','CD10','cad','Test_02.jpg','needs_review','needs_review_capacity',now()),
        ('1070','c','CD9','cad','Test_03.jpg','skipped_ineligible','same_order_duplicate',now()),
        ('1040','d','CD3','finished','movie.mp4','skipped_protected',NULL,now()),
        ('1070','e','CD4','wax','private@example.com.jpg','failed','secret-error',now()),
        ('1070','f','CD5','wax','首稿_出蜡.jpg','committed',NULL,date_trunc('day',now(),'Asia/Shanghai')-interval '1 second'),
        ('1070','g','CD6','cad','7.jpg','skipped_ineligible','pds_recycle_bin',now()-interval '8 days'),
        ('1040','h','CD7','finished','8.jpg','failed','remote_failed',now()-interval '31 days')
      ) AS v(drive,id,no,stage,name,status,err,stamp)`)
    const page = await logs()
    assert.deepEqual(page.drives.map(d=>[d.drive_id,d.status,d.scanned_count,d.committed_count,d.last_error]),
      [['1040','failed',3,0,'unknown'],['1070','idle',9,2,null]])
    assert.deepEqual([page.total,page.limit,page.offset],[6,30,0])
    assert.deepEqual(page.rows.map(r=>r.original_name),['Test_01.jpg','Test_02.jpg','Test_03.jpg','movie.mp4','[redacted]','首稿_出蜡.jpg'])
    assert.deepEqual(page.summary,{needs_review:1,failed:1,skipped:2,committed_today:1,committed_in_range:2,total:6})
    assert.deepEqual(page.rows.map(r=>[r.pds_file_id,r.order_id,r.reason_code]),[
      ['a','id1','unknown'],['b',null,'capacity_limit'],['c',null,'same_order_duplicate'],
      ['d','id3','admin_protected'],['e','id4','unknown'],['f','id5','unknown']])
    assert.doesNotMatch(JSON.stringify(page),/secret|private|r2_key|committed_url|pds_sha1|processor_job_id|r2_sha256|pds_revision_id|generation|a{40}/)
    const skipped = await logs('status=skipped&limit=1&offset=1')
    assert.deepEqual([skipped.total,skipped.rows[0].pds_file_id,skipped.summary],[2,'d',page.summary])
    const filtered = await logs('range=today&drive_id=1070&stage=cad&q=tEST_&status=needs_review')
    assert.deepEqual([filtered.total,filtered.summary.total,filtered.rows[0].pds_file_id],[1,3,'b'])
    assert.equal((await logs('range=today')).total,5)
    assert.equal((await logs('range=30d&status=skipped')).rows.at(-1).reason_code,'recycle_bin')
    assert.equal((await logs('range=all&status=failed&q=cd7')).rows[0].reason_code,'remote_failed')
    assert.equal((await logs('q=%25%27%20OR%201%3D1--')).total,0)
    assert.equal((await logs('limit=101&offset=300')).limit,100)
    const reasons = [
      ['shared_content','shared_content'],['needs_review_hidden_stage','hidden_stage'],
      ['legacy_shipping_media','legacy_shipping_media'],['source_moved','source_moved'],
      ['stage_guard','stage_guard'],['download_forbidden','download_forbidden'],
      ['skipped_protected_admin_stage','admin_protected'],
    ]
    for (const [error,code] of reasons) {
      await pg.query("UPDATE d4u_pds_media_file SET last_error=$1 WHERE pds_file_id='b'",[error])
      assert.equal((await logs('status=needs_review')).rows[0].reason_code,code)
    }
    for (const q of ['limit=0','offset=-1','limit=3.5','stage=x','status=pending','drive_id=1','range=8d','q=a&q=b','x=1'])
      await logs(q,400)
  })
  await t.test('IAM rejects anonymous, forged and unauthorized users and accepts both page grants and CLI',async()=>{
    for (const route of ['/plan','/presign','/commit']) await api(route,401,{},false)
    await api('/plan',401,{},false,'POST',{authorization:'Bearer invalid'})
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{customers}'")
    for (const route of ['/plan','/presign','/commit']) await api(route,403,{})
    const sid = randomToken()
    await pg.query(`INSERT INTO d4u_staff_iam_session(id,session_token_hash,issuer,subject,iam_session_id,
      client_id,user_id,access_token_enc,scopes_json,expires_at)
      SELECT 'cli',$1,issuer,subject,'cli',client_id,user_id,$2,scopes_json,expires_at FROM d4u_staff_iam_session
      WHERE id='local'`,[sha256(sid),seal(iamConfig().key,'session:cli','staff-1')])
    const headers = {authorization:'Bearer '+cliBearer(iamConfig(),sid)}
    await api('/plan',403,{},false,'POST',headers)
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{custom-orders}'")
    const input = {items:[item('CD13')],check_r2:false}
    await api('/plan',200,input,false,'POST',headers)
    await api('/plan',200,input)
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{orders}'")
    await api('/plan',200,input,false,'POST',headers)
  })
  await t.test('strict request validation and read-only planning with source counts and capacity limits',async()=>{
    for (const change of [{stage:'bad'},{media_type:'audio'},{byte_size:0},{byte_size:15*1024**2+1},
      {media_type:'video',byte_size:100*1024**2+1},{content_sha256:sha256('test').toUpperCase()}])
      await api('/plan',400,{items:[{...item('CD13'),...change}]})
    const before = await counts()
    const items = [...Array.from({length:13},(_,i)=>item('CD'+(i+1))),item('CD13'),item('CD14'),
      ...Array.from({length:10},(_,i)=>item('CD15',String(i))),
      ...Array.from({length:16},(_,i)=>item('CD16',String(i),'finished')),
      {...item('CD17'),version_hint:'ambiguous'},item('CD7','test','finished')]
    const {details,summary} = await api('/plan',200,{items})
    assert.deepEqual(details.map(d=>d.status),['skipped_protected_admin_stage','skipped_protected_admin_stage',
      'needs_review_hidden_stage','skipped_existing_other_source','skipped_existing_other_source','already_committed',
      'ready',...Array(4).fill('skipped_ineligible_order'),'needs_review_existing_legacy_media','ready','ready',
      'needs_review_capacity','needs_review_capacity','needs_review_version','ready'])
    assert.deepEqual(summary.other_source_stages,{flow:2})
    assert.equal(summary.duplicates,2)
    assert.equal(summary.r2_upload_objects,2)
    assert.equal(summary.r2_upload_bytes,8)
    assert.equal(heads,2)
    assert.deepEqual(await counts(),before)
  })
  await t.test('signed plans only, HEAD 404 signs an immutable PUT, 200 reuses, 403 fails',async()=>{
    const plan_token = await plan(13)
    const input = {plan_token,r2_keys:[key()]}
    await api('/presign',403,{...input,r2_keys:[key('other')]})
    await api('/presign',403,{...input,plan_token:plan_token+'x'})
    await commit(plan_token+'x',403)
    const payload = readPlan(plan_token,'staff-1')
    assert.ok(Math.abs(payload.exp-Date.now()/1000-1800)<5)
    for (const change of [{exp:0},{actor_id:'someone-else'}]) {
      const forged = signPlan({...payload,...change})
      await api('/presign',403,{...input,plan_token:forged})
      await commit(forged,403)
    }
    const [signed] = (await api('/presign',200,{plan_tokens:[plan_token,plan_token]})).objects
    assert.equal(signed.headers['If-None-Match'],'*')
    assert.equal(signed.headers['Cache-Control'],DIRECT_UPLOAD_CACHE_CONTROL)
    assert.equal(signed.headers['Content-Type'],'image/webp')
    const params = new URL(signed.upload_url).searchParams
    assert.equal(params.get('X-Amz-SignedHeaders'),'cache-control;content-length;content-type;host;if-none-match')
    assert.equal(params.get('x-amz-checksum-sha256'),checksum('test'))
    denied = true
    await api('/presign',502,input)
    await api('/plan',502,{items:[item('CD13')]})
    denied = false
    objects.set(key(),head)
    const [existing] = (await api('/presign',200,input)).objects
    assert.equal(existing.status,'already_exists')
    assert.equal(existing.upload_url,undefined)
  })
  await t.test('rejects tampered metadata and streamed bytes without deleting shared objects',async()=>{
    const token = await plan(13)
    for (const change of [{ContentLength:3},{ContentType:'image/jpeg'},{CacheControl:'private'},{ChecksumSHA256:checksum('bad')}]) {
      objects.set(key(),{...head,...change})
      await commit(token,409)
    }
    objects.set(key(),head)
    body='fake'
    await commit(token,409)
    body='test'
    assert.equal(gets,1)
    assert.equal(unexpected,0)
    assert.equal((await counts()).versions,'0')
  })
  await t.test('fresh snapshot after waiting on an operator lock, hidden and other-source races and drift',async()=>{
    await seed(13,'croper')
    const token = await plan(13)
    const writer = await pg.connect()
    try {
      await writer.query('BEGIN')
      await writer.query("SELECT id FROM d4u_order WHERE id='id13' FOR UPDATE")
      await writer.query(`INSERT INTO d4u_order_stage_media
        (id,order_id,order_no,source_system,source_report_id,gallery_kind,media_type,media_url,snapshot_at)
        VALUES ('operator','id13','CD13','website_admin','operator','cad','image',$1,now())`,[url()])
      const pending = commit(token)
      let waiting = false
      for (let i=0;i<100 && !waiting;i++) {
        await delay(20)
        waiting = !!(await writer.query(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock'
          AND query LIKE 'SELECT id FROM public.d4u_order%FOR UPDATE%'`)).rows.length
        await writer.query('SELECT pg_stat_clear_snapshot()')
      }
      await writer.query('COMMIT')
      assert.equal((await pending).status,'skipped_protected_admin_stage')
      assert.ok(waiting)
      assert.equal((await pg.query("SELECT * FROM d4u_order_stage_media WHERE order_id='id13'")).rows.length,2)
    } finally { await writer.query('ROLLBACK');writer.release() }
    for (const [n,source,visible,status] of [
      [14,'croper',true,'conflict_replan_required'],[15,'flow',false,'needs_review_hidden_stage'],
      [16,'pds_order_media',true,'conflict_replan_required'],
      [17,'flow',true,'skipped_existing_other_source'],
    ] as const) {
      const token = await plan(n)
      await seed(n,source,visible,url('other'))
      const before = await counts()
      assert.equal((await commit(token)).status,status)
      assert.deepEqual(await counts(),before)
    }
    assert.equal((await counts()).versions,'0')
  })
  await t.test('silent multi-version commit, exact replay, visible ownership, audit and backfill exclusion',async()=>{
    const before = (await pg.query("SELECT * FROM d4u_order WHERE id='id18'")).rows
    const items = [{...item('CD18'),source_updated_at:'2026-12-01T01:02:03Z'},
      {...item('CD18','more'),version_hint:'二稿'},item('CD18')]
    objects.set(key('more'),{...head,ChecksumSHA256:checksum('more')})
    const {details,summary} = await api('/plan',200,{items})
    assert.equal(summary.r2_reused_objects,2)
    const token = details[0].plan_token
    const result = await commit(token)
    assert.equal(result.inserted_count,2)
    const receipt = await counts()
    assert.equal((await commit(token)).status,'already_committed')
    const again = await api('/plan',200,{items})
    assert.equal(again.details[0].status,'already_committed')
    assert.equal(again.summary.new_files+again.summary.r2_upload_objects,0)
    assert.deepEqual(await counts(),receipt)
    const {rows} = await pg.query("SELECT * FROM d4u_order_stage_media WHERE order_id='id18' ORDER BY version_no")
    assert.equal(rows.length,2)
    for (const [i,m] of rows.entries()) {
      assert.match(m.id,/^OSM_[0-9A-F]{32}$/)
      assert.match(m.stage_version_id,/^OSV_[0-9A-F]{32}$/)
      assert.equal(m.source_system,'pds_order_media')
      assert.equal(m.source_report_id,sha256(JSON.stringify(['id18','cad',i+1,i?key('more'):key()])))
      assert.equal(m.sort_order,0)
      assert.ok(m.is_visible)
    }
    assert.equal(rows[0].captured_at.toISOString(),'2026-12-01T01:02:03.000Z')
    assert.equal(rows[1].captured_at,null)
    assert.equal((await visibleOrderMediaBatch(pg,['id18'])).length,2)
    assert.deepEqual((await pg.query("SELECT * FROM d4u_order WHERE id='id18'")).rows,before)
    assert.equal((await pg.query('SELECT * FROM d4u_order_progress_queue')).rows.length,0)
    const audit = await pg.query("SELECT * FROM d4u_staff_audit_log WHERE resource_type='pds_order_media'")
    assert.equal(audit.rows.length,1)
    assert.equal(audit.rows[0].actor_id,'staff-1')
    assert.deepEqual(audit.rows[0].safe_summary_json,{batch_id,order_id:'id18',stage:'cad',target_version_nos:[1,2],
      advances_version:true,inserted_count:2,replaced_count:0})
    await backfillOrderProgressQueue(pg,true)
    assert.equal((await pg.query("SELECT * FROM d4u_order_progress_queue WHERE order_id='id18'")).rows.length,0)
    assert.ok((await pg.query("SELECT * FROM d4u_order_progress_queue WHERE order_id='id4'")).rows.length)
    assert.equal(unexpected,0)
  })
  await t.test('verified atomic replacement, immutable queue reference, rollback and upstream replay',async()=>{
    await pg.query(`INSERT INTO d4u_flow_order_stage_media(id,flow_product_no,source_report_id,gallery_kind,
      media_type,media_url,snapshot_at) VALUES ('fsm','CD19','upstream','cad','image','https://img.3654u.top/old.jpg',now());
      INSERT INTO d4u_order_stage_version(id,order_id,stage_bucket,version_no)
        SELECT 'OSV_'||repeat(n::text,32),'id19','cad',n FROM generate_series(1,3) n;
      INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,gallery_kind,media_type,
        media_url,snapshot_at,version_no,stage_version_id)
        SELECT 'old'||version_no,'id19','CD19','croper','old'||version_no,'cad','image',
          'https://img.3654u.top/old'||version_no||'.jpg',now(),version_no,id FROM d4u_order_stage_version
        WHERE order_id='id19';
      INSERT INTO d4u_order_progress_queue(order_id,customer_no,notify_bucket,stage_version_id,version_no)
        VALUES ('id19','CUS734','cad','OSV_'||repeat('2',32),2)`)
    const mirror = async()=>{
      const client = await pg.connect()
      try {
        await client.query('BEGIN')
        const result = await mirrorOrderMedia(client,['fsm'])
        await client.query('COMMIT')
        return result
      } finally { client.release() }
    }
    assert.equal((await mirror()).inserted,1)
    const files = async()=> (await pg.query("SELECT * FROM d4u_order_stage_media WHERE order_id='id19' ORDER BY id")).rows
    const queue = async()=> (await pg.query('SELECT * FROM d4u_order_progress_queue ORDER BY order_id')).rows
    const original = await files(),unchanged = await queue()
    const items = [item('CD19'),item('CD19','more')]
    const {details,summary} = await api('/plan',200,{items})
    const {plan_token,mode} = details[0]
    assert.equal(mode,'replace_croper')
    assert.equal(summary.replace_croper_stages,1)
    assert.equal(summary.replace_croper_rows,4)
    assert.equal(summary.new_files,2)
    objects.set(key('more'),{...head,ChecksumSHA256:checksum('fake')})
    await commit(plan_token,409)
    assert.deepEqual(await files(),original)
    objects.set(key('more'),{...head,ChecksumSHA256:checksum('more')})
    // Force a conflict on the second receipt after the deletes and first insert.
    await seed(20,'pds_order_media')
    await pg.query("UPDATE d4u_order_stage_media SET source_report_id=$1 WHERE order_id='id20'",
      [sha256(JSON.stringify(['id19','cad',1,key('more')]))])
    await commit(plan_token,409)
    assert.deepEqual(await files(),original)
    await pg.query("UPDATE d4u_order_stage_media SET source_report_id='restored' WHERE order_id='id20'")
    const result = await commit(plan_token)
    assert.equal(result.replaced_count,4)
    assert.equal(result.inserted_count,2)
    assert.deepEqual(await queue(),unchanged)
    const current = await files()
    assert.equal(current.length,2)
    assert.ok(current.every(m=>m.source_system==='pds_order_media' && m.stage_version_id==='OSV_'+'1'.repeat(32)))
    assert.deepEqual((await pg.query("SELECT version_no FROM d4u_order_stage_version WHERE order_id='id19' ORDER BY 1"))
      .rows.map(r=>r.version_no),[1,2])
    assert.equal((await visibleOrderMediaBatch(pg,['id19'])).length,2)
    const {groups} = await mediaGroups(pg,[{order_id:'id19',fulfillment_mode:'bespoke'}])
    assert.equal(groups.get('id19')!.find(g=>g.kind==='cad')!.media.length,2)
    assert.equal((await commit(plan_token)).status,'already_committed')
    const again = await api('/plan',200,{items})
    assert.equal(again.details[0].status,'already_committed')
    assert.equal(again.summary.r2_upload_objects+again.summary.new_files+again.summary.replace_croper_rows,0)
    assert.equal((await mirror()).inserted,0)
    assert.deepEqual(await files(),current)
    const audit = (await pg.query("SELECT * FROM d4u_staff_audit_log WHERE action='replace_croper'")).rows
    assert.equal(audit.length,1)
    assert.equal(audit[0].safe_summary_json.replaced_count,4)
    assert.equal(unexpected,0)
  })
  await t.test('shipping history and operator hides prevent replacement',async()=>{
    await seed(21,'legacy_shipping_media')
    await pg.query("UPDATE d4u_order_stage_media SET gallery_kind='finished' WHERE order_id='id21'")
    const history = await api('/plan',200,{items:[item('CD21','test','finished')]})
    assert.equal(history.details[0].status,'skipped_existing_other_source')
    await seed(22,'croper')
    const token = await plan(22)
    await pg.query("UPDATE d4u_order_stage_media SET is_visible=false WHERE order_id='id22'")
    const before = await counts()
    assert.equal((await commit(token)).status,'needs_review_hidden_stage')
    assert.deepEqual(await counts(),before)
  })
  await t.test('same-stage duplicates cannot trigger deletes, new video appends after existing sort position',async()=>{
    await seed(6,'croper',true,url('old'))
    const before = await counts()
    const duplicate = await api('/plan',200,{items:[item('CD6')]})
    assert.equal(duplicate.details[0].plan_token,undefined)
    assert.equal(duplicate.summary.replace_croper_rows,0)
    assert.deepEqual(await counts(),before)
    await pg.query("UPDATE d4u_order_stage_media SET sort_order=12 WHERE order_id='id20'")
    const video = {...item('CD20','film'),media_type:'video'}
    const {details} = await api('/plan',200,{items:[item('CD20'),video]})
    assert.equal(details[0].mode,'append_pds')
    assert.equal(details[0].duplicate_count,1)
    const [put] = (await api('/presign',200,{plan_tokens:[details[0].plan_token]})).objects
    assert.equal(put.headers['Content-Type'],'video/mp4')
    assert.ok(put.r2_key.endsWith('.mp4'))
    objects.set(put.r2_key,{...head,ContentType:'video/mp4',ChecksumSHA256:checksum('film')})
    assert.equal((await commit(details[0].plan_token)).inserted_count,1)
    const {rows} = await pg.query("SELECT sort_order,media_role FROM d4u_order_stage_media WHERE order_id='id20' ORDER BY sort_order")
    assert.deepEqual(rows.map(r=>r.sort_order),[12,13])
    assert.equal(rows[1].media_role,'video')
  })

  const early = '2026-12-23T00:00:00Z',late = '2026-12-24T00:00:00Z'
  const draft = (n:number,data:string,version_hint:string|null,source_created_at?:string,source_updated_at?:string)=>{
    objects.set(key(data),{...head,ContentLength:Buffer.byteLength(data),ChecksumSHA256:checksum(data)})
    return {...item('CD'+n,data),source_file_id:data,version_hint,source_created_at,source_updated_at}
  }
  const files = async(n:number)=>(await pg.query(`SELECT source_system,media_url,version_no,sort_order,captured_at
    FROM d4u_order_stage_media WHERE order_id=$1 ORDER BY version_no,sort_order`,['id'+n])).rows
  const apply = async(items:ReturnType<typeof draft>[],mode:string,versions:number[],inserted:number)=>{
    const {details,summary,objects} = await api('/plan',200,{items})
    const [detail] = details
    assert.equal(detail.status,'ready')
    assert.equal(detail.mode,mode)
    assert.deepEqual(detail.target_version_nos,versions)
    assert.equal(summary.advanced_version_stages,Number(detail.advances_version))
    assert.equal(summary.new_files,inserted)
    assert.equal(summary.duplicates,items.length-inserted)
    assert.equal(objects.length,inserted)
    const result = await commit(detail.plan_token)
    assert.equal(result.status,'committed')
    assert.equal(result.inserted_count,inserted)
    assert.equal(result.replaced_count,mode==='replace_croper'?1:0)
    const before = await counts()
    assert.equal((await commit(detail.plan_token)).status,'already_committed')
    const replay = await api('/plan',200,{items})
    assert.equal(replay.details[0].status,'already_committed')
    assert.equal(replay.details[0].plan_token,undefined)
    assert.equal(replay.summary.duplicates,items.length)
    assert.equal(replay.summary.new_files+replay.summary.r2_upload_objects+replay.objects.length,0)
    assert.deepEqual(await counts(),before)
    return detail
  }
  await t.test('single revision groups start at V1 on empty and Croper stages, regardless of label',async()=>{
    for (const n of [23,24]) {
      if (n===24) await seed(n,'croper')
      const items = ['改稿','修改稿','改','-改'].map((hint,i)=>draft(n,'view'+i,hint))
      await apply(items,n===24?'replace_croper':'insert_empty',[1],4)
      const stored = await files(n)
      assert.equal(stored.length,4)
      assert.ok(stored.every(r=>r.version_no===1 && r.source_system==='pds_order_media' && r.captured_at===null))
    }
    for (const [i,label] of ['改1','-改2','第3稿','终稿'].entries())
      await apply([draft(25+i,'only',label)],'insert_empty',[1],1)
  })
  await t.test('new revision alone or beside the retained original only adds V2, unmarked backfill stays on V2',async()=>{
    for (const n of [29,30]) {
      const original = draft(n,'original',null,early)
      await apply([original],'insert_empty',[1],1)
      const before = await files(n)
      const items = Array.from({length:4},(_,i)=>draft(n,'revision'+i,'改稿',late))
      if (n===30) items.push(original)
      const detail = await apply(items,'append_pds',[2],4)
      assert.equal(detail.advances_version,true)
      const stored = await files(n)
      assert.deepEqual(stored.slice(0,1),before)
      assert.deepEqual(stored.map(m=>m.version_no),[1,2,2,2,2])
      assert.equal(stored[1].captured_at.toISOString(),new Date(late).toISOString())
      const id = 'id'+n
      const history = await listOrderStageMediaGroups(pg,{id,fulfillment_mode:'bespoke',status:'active',current_stage:'cad'})
      assert.equal(history.find(g=>g.bucket==='cad')!.latest_version_no,2)
      const {stages} = await mediaGroups(pg,[{order_id:id,fulfillment_mode:'bespoke'}])
      assert.equal(stages.get(id+':cad')!.version_no,2)
      const backfill = await apply([draft(n,'extra',null),original],'append_pds',[2],1)
      assert.equal(backfill.advances_version,false)
      assert.equal((await files(n)).at(-1).sort_order,4)
      const again = await api('/plan',200,{items:[original,...items,draft(n,'extra','改2')]})
      assert.equal(again.details[0].status,'already_committed')
      assert.deepEqual(again.objects,[])
    }
  })
  await t.test('initial + revision are atomic, including a Croper rollback during the V2 insert',async()=>{
    for (const n of [31,32]) {
      const items = [draft(n,'new','改稿',late),draft(n,'initial','初稿',early)]
      if (n===32) {
        await seed(n,'croper')
        const [d] = (await api('/plan',200,{items})).details
        await seed(39,'pds_order_media')
        await pg.query("UPDATE d4u_order_stage_media SET source_report_id=$1 WHERE order_id='id39'",
          [sha256(JSON.stringify(['id32','cad',2,key('new')]))])
        const before = await counts(),old = await files(n)
        await commit(d.plan_token,409)
        assert.deepEqual(await files(n),old)
        // The IAM middleware independently audits the failed HTTP request.
        const after = await counts()
        assert.equal(after.files,before.files)
        assert.equal(after.versions,before.versions)
        assert.equal((await pg.query(`SELECT 1 FROM d4u_staff_audit_log
          WHERE resource_type='pds_order_media' AND resource_id='id32'`)).rowCount,0)
        await pg.query("UPDATE d4u_order_stage_media SET source_report_id='restored39' WHERE order_id='id39'")
      }
      await apply(items,n===32?'replace_croper':'insert_empty',[1,2],2)
      assert.deepEqual((await files(n)).map(m=>[m.version_no,m.media_url]),[[1,url('initial')],[2,url('new')]])
    }
  })
  await t.test('semantic ranks collapse aliases, close gaps and support old manifests without timestamps',async()=>{
    const labels = ['改2','首稿','-改1','二稿','第2稿','V2','改稿','三稿','v3','第十一稿','改10']
    const items = labels.map((label,i)=>draft(33,'seq'+i,label))
    await apply(items,'insert_empty',[1,2,3,4],items.length)
    assert.deepEqual((await files(33)).map(m=>m.version_no),[1,2,2,2,2,2,3,3,3,4,4])
    await apply([draft(34,'only',null)],'insert_empty',[1],1)
    await apply([draft(34,'only','改稿'),draft(34,'other','改稿')],'append_pds',[2],1)
    await apply([draft(34,'only',null),draft(34,'other','改1'),draft(34,'newest','改2')],'append_pds',[3],1)
    assert.deepEqual((await files(34)).map(m=>m.version_no),[1,2,3])
  })
  await t.test('concurrent revision commits serialize under the order lock without creating an extra version',async()=>{
    await apply([draft(38,'first',null)],'insert_empty',[1],1)
    const items = [draft(38,'second','generic_revision')]
    const [a,b] = await Promise.all([api('/plan',200,{items}),api('/plan',200,{items})])
    const results = await Promise.all([a,b].map(p=>commit(p.details[0].plan_token)))
    assert.deepEqual(results.map(r=>r.status).sort(),['already_committed','committed'])
    assert.deepEqual((await files(38)).map(m=>m.version_no),[1,2])
    assert.equal((await pg.query("SELECT 1 FROM d4u_order_stage_version WHERE order_id='id38'")).rowCount,2)
    assert.equal((await pg.query("SELECT 1 FROM d4u_order_progress_queue WHERE order_id='id38'")).rowCount,0)
  })
  await t.test('CD26DEC0403 time inversion, exact tolerance, fallback, retained groups and final label',async()=>{
    const original = draft(35,'base',null,late)
    await apply([original],'insert_empty',[1],1)
    const before = await counts()
    const base = draft(36,'base',null,early),revision = draft(36,'revision','改稿',early)
    const cases = [
      [original,draft(35,'edit','改稿',early)],
      [base,draft(36,'newer',null,'2026-12-23T00:10:01Z'),revision,draft(36,'other','改稿',late)],
      [draft(36,'base',null,undefined,late),revision],
      [base,revision,draft(36,'third','改2','2026-12-22T23:49:59Z')],
      [base,draft(36,'final','终稿')],[base,draft(36,'final','终稿',early)],
    ]
    for (const items of cases) {
      const result = await api('/plan',200,{items})
      assert.equal(result.details[0].status,'needs_review_version')
      assert.equal(result.details[0].plan_token,undefined)
      assert.deepEqual(result.objects,[])
    }
    assert.deepEqual(await counts(),before)
    await apply([draft(36,'base',null,'2026-12-23T00:10:00Z',late),revision,
      draft(36,'final','终稿',late)],'insert_empty',[1,2,3],3)
    assert.equal((await files(36))[0].captured_at.toISOString(),new Date(late).toISOString())
  })
  await t.test('standard orders accept all stages silently, including on replay and queue backfill',async()=>{
    const buckets=['sketch','cad','wax','casting','finished']
    for (const stage of buckets) {
      const data='standard-'+stage
      const object=key(data).replace('/cad/','/'+stage+'/')
      objects.set(object,{...head,ContentLength:Buffer.byteLength(data),ChecksumSHA256:checksum(data)})
      await apply([{...draft(7,data,null),stage}],'insert_empty',[1],1)
    }
    const visible=await visibleOrderMediaBatch(pg,['id7'])
    assert.deepEqual(visible.map(m=>m.gallery_kind).sort(),buckets.sort())
    await backfillOrderProgressQueue(pg,true)
    assert.deepEqual((await pg.query("SELECT * FROM d4u_order_progress_queue WHERE order_id='id7'")).rows,[])
    for (const table of ['d4u_customer_auth_mail_outbox','d4u_custom_outbox_event','d4u_tracking_outbox_event'])
      assert.equal((await pg.query('SELECT 1 FROM '+table+' LIMIT 1')).rowCount,0)
    await pg.query("UPDATE d4u_order SET is_test=true WHERE id='id40'")
    const {details}=await api('/plan',200,{items:[item('CD40'),item('CD404')]})
    assert.deepEqual(details.map(d=>d.status),['skipped_ineligible_order','skipped_ineligible_order'])
  })
  await t.test('capacity applies separately to each version and blocks the entire stage on overflow',async()=>{
    for (const [stage,limit] of [['cad',9],['finished',15]] as const) {
      const items = Array.from({length:limit*2+1},(_,i)=>({...item('CD37','cap'+i,stage),version_hint:i<limit?null:'改1'}))
      const before = await counts()
      for (const [group,status] of [[items,'needs_review_capacity'],[items.slice(0,-1),'ready']] as const) {
        const [detail] = (await api('/plan',200,{items:group,check_r2:false})).details
        assert.equal(detail.status,status)
        assert.equal(detail.insertable_count,status==='ready'?limit*2:0)
      }
      assert.deepEqual(await counts(),before)
    }
  })
})
