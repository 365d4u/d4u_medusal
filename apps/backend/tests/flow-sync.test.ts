import { localSite } from './flow-sync-fixture'
import { customerOrderAccess } from '../src/modules/customer-account/customer-root'
import assert from 'node:assert/strict'
import test from 'node:test'
import { randomBytes } from 'node:crypto'
import { Migration20261225021500 } from '../src/modules/customer-account/migrations/Migration20261225021500'
import { GET } from '../src/api/admin/internal/flow-sync/state/route'
import { POST as apply } from '../src/api/admin/internal/flow-sync/apply-batch/route'
import { POST as transfer } from '../src/api/admin/internal/flow-sync/media-transferred/route'

test('additive Flow DDL and empty rollback',async()=>{
  const migration=new Migration20261225021500(null!,null!)
  await migration.up()
  assert.equal(migration.getQueries().length,4)
  for (const sql of migration.getQueries()) assert.match(String(sql),/^CREATE (TABLE|INDEX) IF NOT EXISTS /)
  const rollback=new Migration20261225021500(null!,null!)
  await rollback.down()
  assert.deepEqual(rollback.getQueries(),[])
})

test('all endpoints fail closed before connecting, regardless of staff credentials',async t=>{
  const saved={...process.env}
  t.after(()=>{process.env=saved})
  for (const handler of [GET,apply,transfer]) {
    let status=0
    const res={setHeader(){},status(code:number){status=code;return this},json(){}}
    const req={headers:{'x-flow-sync-token':'wrong'},auth_context:{actor_id:'staff'}}
    delete process.env.FLOW_SYNC_API_TOKEN
    await handler(req as any,res as any)
    assert.equal(status,503)
    process.env.FLOW_SYNC_API_TOKEN=randomBytes(32).toString('hex')
    await handler(req as any,res as any)
    assert.equal(status,401)
  }
})

if (process.env.FLOW_SYNC_TEST_PG_DIR) test('PG17 real Medusa router, atomic watermarks, transfer receipts and queue',async t=>{
  const {db,request}=await localSite(t,'website_659')
  const one=async(sql:string)=>(await db.query(sql)).rows[0]
  const state=()=>request('state?claim=1&media_limit=1')
  const order={order_no:'CD1',customer_no:'CUS1',fulfillment_mode:'bespoke',title:'Ring',status:'active',
    current_stage:'production',product_total_cents:1200,shipping_total_cents:200,grand_total_cents:1400,total_paid_cents:100}
  const batch={customers:[{customer_no:'CUS1',emails:['sample@example.test']}],orders:[order],
    shipping_media:[{order_no:'CD1',source_url:'https://img.365d4u.cn/a.jpg'}],
    stream_cursors:[{stream_key:'new_products',cursor_ts:'2026-01-01T00:00:00.000Z'}]}
  await request('apply-batch',{...batch,shipping_media:[{...batch.shipping_media[0],order_no:'ABSENT'}]},409)
  assert.deepEqual((await state()).streams,[])
  assert.equal(await one('SELECT 1 FROM d4u_order'),undefined)
  await Promise.all([request('apply-batch',batch),request('apply-batch',batch)])
  assert.equal((await one('SELECT version FROM d4u_order')).version,1)
  assert.equal(await one('SELECT 1 FROM d4u_order_stage_media'),undefined)
  const jobs=(await Promise.all([state(),state()])).flatMap(s=>s.media_jobs)
  assert.equal(jobs.length,1)
  const {job_id,lease}=jobs[0]
  const content_sha256='a'.repeat(64),r2_key='c365/order-media/finished/aa/'+content_sha256+'.webp'
  const receipt={job_id,lease,content_sha256,r2_key,status:'succeeded',media_type:'image',
    bytes_raw:500,bytes_compressed:200,public_url:'https://img.3654u.top/'+r2_key}
  for (const invalid of [{public_url:'https://img.3654u.top.invalid/'+r2_key},{content_sha256:'b'.repeat(64)},{r2_key:'bad'}])
    await request('media-transferred',{...receipt,...invalid},400)
  await request('media-transferred',receipt)
  await request('media-transferred',receipt)
  const notice=()=>one('SELECT status,notify_bucket FROM d4u_order_progress_queue')
  assert.deepEqual(await notice(),{status:'pending',notify_bucket:'finished'})
  await db.query("UPDATE d4u_order_progress_queue SET status='notified'")
  const direct={order_no:'CD1',source_url:'https://img.3654u.top/finished.jpg'}
  await request('apply-batch',{shipping_media:[direct,direct]})
  assert.equal((await notice()).status,'notified')
  assert.equal((await one('SELECT count(*)::int n FROM d4u_order_stage_media')).n,2)
  await db.query("UPDATE d4u_order_progress_queue SET status='pending'")
  await request('apply-batch',{orders:[{...order,current_stage:'ready'}]})
  assert.equal((await notice()).status,'confirmed')
  await request('apply-batch',{deleted_order_nos:['CD1']})
  assert.equal((await notice()).status,'confirmed')
  await request('apply-batch',{shipping_media:[{...direct,source_url:'https://img.365d4u.cn/b.jpg'}]})
  for (let n=1;n<=5;n++) {
    const [job]=(await state()).media_jobs
    await request('media-transferred',{job_id:job.job_id,lease:job.lease,status:'failed',error:'discard me'})
    const row=await one("SELECT attempts,next_retry_at>now() delayed,last_error FROM d4u_media_transfer_job WHERE status<>'succeeded'")
    assert.deepEqual(row,{attempts:n,delayed:true,last_error:'TRANSFER_FAILED'})
    await db.query("UPDATE d4u_media_transfer_job SET next_retry_at=now() WHERE status='pending'")
  }
  for (const method of ['up','down'] as const) {
    const migration=new Migration20261225021500(null!,null!)
    await migration[method]()
    for (const sql of migration.getQueries()) await db.query(String(sql))
  }
  await request('apply-batch',{orders:[{...order,order_no:'RETAIL',fulfillment_mode:'standard'}]})
  assert.equal(await one("SELECT 1 FROM d4u_order WHERE order_no='RETAIL'"),undefined)
  await request('apply-batch',{orders:[{...order,title:'Stale'}],stream_cursors:[
    {stream_key:'new_products',cursor_ts:'2025-12-01T00:00:00Z'}]},409)
  assert.equal((await one('SELECT title FROM d4u_order')).title,'Ring')
  await db.query(`INSERT INTO d4u_order(id,order_no,origin,customer_no,fulfillment_mode,title,status)
    VALUES ('retail','RETAIL','website_checkout','CUS1','standard','Band','active')`)
  await request('apply-batch',{shipping_media:[{...direct,order_no:'RETAIL'}]})
  assert.deepEqual(await one("SELECT notify_bucket,status FROM d4u_order_progress_queue WHERE order_id='retail'"),
    {notify_bucket:'finished',status:'pending'})
  await request('apply-batch',{customers:[{customer_no:'CUS1',emails:['next@example.test','other@example.test']}]})
  assert.equal((await one("SELECT status FROM d4u_customer_identity WHERE email_normalized='sample@example.test'")).status,'revoked')
  await db.query("UPDATE d4u_customer_identity SET verified_at=now() WHERE email_normalized='next@example.test'")
  await request('apply-batch',{customers:[{customer_no:'CUS1',emails:[],is_deleted:true}]})
  assert.equal((await one("SELECT status FROM d4u_customer_identity WHERE email_normalized='next@example.test'")).status,'active')
  assert.equal((await one("SELECT status FROM d4u_customer_profile")).status,'hold')
  assert.equal((await state()).failed_media_jobs,1)
  assert.equal((await state()).media_jobs.length,0)

  await t.test('conflict inventory is opt-in, rejects stale or contradictory evidence, and preserves protected decisions',async()=>{
    await db.query(`INSERT INTO d4u_customer_profile(customer_no,source,audit_status)
        VALUES ('WIN','legacy_flow_migration','conflict_multi_cus'),('OTHER','website','ok'),
          ('OLD','legacy_flow_migration','conflict_multi_cus');
      INSERT INTO customer(id,email,has_account) VALUES ('taken','taken@example.test',true),
        ('occupied','occupied@example.test',true),('guest','guest@example.test',false);
      UPDATE d4u_customer_profile SET primary_medusa_customer_id='occupied' WHERE customer_no='OTHER';
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status,source,medusa_customer_id,verified_at)
        VALUES ('CID_'||upper(md5('taken')),'OTHER','other@example.test','active','website_auth','taken',now()),
          ('CID_'||upper(md5('verified')),'OTHER','verified@example.test','active','website_auth',NULL,now()),
          ('CID_'||upper(md5('manual')),'OTHER','manual@example.test','conflict','admin_manual',NULL,NULL),
          ('CID_'||upper(md5('protected')),'OLD','protected@example.test','conflict','flow',NULL,now()),
          ('CID_'||upper(md5('explicit')),'WIN','explicit@example.test','revoked','flow',NULL,NULL);
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status,source)
        SELECT 'CID_'||upper(md5('win'||n)),'WIN',n||'@example.test','conflict','flow'
        FROM unnest(ARRAY['taken','occupied','guest','verified','manual','protected','shared','free','orphan','gone','denied','held']) n;
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status,source)
        VALUES ('CID_'||upper(md5('held')),'OTHER','held@example.test','hold','admin_manual');
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status,source)
        SELECT 'CID_'||upper(md5('old'||n)),'OLD',n||'@example.test','conflict','flow'
        FROM unnest(ARRAY['shared','gone','explicit']) n;
      INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,flow_cus_id,flow_email_normalized,
          order_no,status,audit_bucket,link_source,issue_flags)
        VALUES ('FS_'||repeat('C',32),'other','other','CUS123','denied@example.test',
          'old','old','C1_MULTI_CUS','hold','["multi_cus_same_email","invalid_customer_no"]');
      INSERT INTO d4u_customer_auth_identity(id,customer_id,provider,provider_subject,email_normalized)
        VALUES ('orphan','someone','google','subject','orphan@example.test')`)
    const protectedRows=async()=>(await db.query(`SELECT * FROM d4u_customer_identity
      WHERE source IN ('website_auth','admin_manual') OR verified_at IS NOT NULL ORDER BY id`)).rows
    const before=await protectedRows()
    assert.equal((await state()).conflict_emails,undefined)
    const inventory=async()=>(await request('state?conflicts=1')).conflict_emails as string[]
    const emails=await inventory()
    assert.equal(emails.length,13)
    const expected_watermark=(await state()).streams[0].cursor_ts
    const owners=emails.map(email=>({email,customer_nos:email==='shared@example.test'?['WIN','OLD']:
      email==='gone@example.test'?[]:['WIN']}))
    const conflict_snapshot={snapshot_at:new Date().toISOString(),conflict_emails:['shared@example.test'],owners}
    await request('apply-batch',{expected_watermark:null,conflict_snapshot},409)
    await request('apply-batch',{expected_watermark,conflict_snapshot:{...conflict_snapshot,conflict_emails:[]}},400)
    await request('apply-batch',{customers:[{customer_no:'WIN',emails:['free@example.test']}]})
    assert.deepEqual(await inventory(),emails)
    await request('apply-batch',{expected_watermark,conflict_snapshot})
    const ids=async()=>(await db.query(`SELECT * FROM d4u_customer_identity WHERE customer_no='WIN' ORDER BY id`)).rows
    const first=await ids()
    for (const row of first) {
      const name=row.email_normalized.split('@')[0]
      assert.equal(row.status,name==='free'?'active':['explicit','gone'].includes(name)?'revoked':'conflict',name)
      assert.equal(row.is_primary,name==='free')
    }
    assert.equal((await one("SELECT audit_status FROM d4u_customer_profile WHERE customer_no='WIN'")).audit_status,'conflict_multi_cus')
    assert.equal((await one("SELECT count(*)::int n FROM customer WHERE email LIKE '%@example.test' AND metadata->>'flow_cus_id'='WIN'")).n,1)
    assert.deepEqual(await protectedRows(),before)
    await request('apply-batch',{expected_watermark,conflict_snapshot})
    assert.deepEqual(await ids(),first)
    assert.equal(await one('SELECT 1 FROM d4u_customer_auth_mail_outbox'),undefined)
  })

  await t.test('CUS013555 reuses its account despite a historical C1 payment warning',async()=>{
    const email='survivor@example.test'
    await db.query(`INSERT INTO customer(id,email,has_account) VALUES ('existing','survivor@example.test',true);
      INSERT INTO d4u_customer_profile(customer_no,source,audit_status)
        VALUES ('CUS013555','legacy_flow_migration','bad_email');
      INSERT INTO d4u_flow_customer_staging(flow_cus_id,audit_status) VALUES ('CUS013555','conflict_multi_cus');
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status,source)
        VALUES ('CID_'||upper(md5('survivor')),'CUS013555','survivor@example.test','conflict','flow')`)
    const expected_watermark=(await state()).streams[0].cursor_ts
    const sync=()=>request('apply-batch',{expected_watermark,conflict_snapshot:{
      snapshot_at:new Date().toISOString(),conflict_emails:[],owners:[{email,customer_nos:['CUS013555']}]}})
    const identity=()=>one(`SELECT i.status,i.medusa_customer_id,p.audit_status,s.audit_status AS mirror
      FROM d4u_customer_identity i JOIN d4u_customer_profile p USING(customer_no)
      JOIN d4u_flow_customer_staging s ON s.flow_cus_id=p.customer_no WHERE p.customer_no='CUS013555'`)
    await sync()
    assert.equal((await identity()).status,'conflict')
    await db.query(`UPDATE d4u_customer_profile SET audit_status='conflict_multi_cus' WHERE customer_no='CUS013555';
      UPDATE d4u_flow_customer_staging SET audit_status='multi_email_overflow' WHERE flow_cus_id='CUS013555'`)
    await sync()
    assert.equal((await identity()).status,'conflict')
    await db.query(`UPDATE d4u_flow_customer_staging SET audit_status='conflict_multi_cus' WHERE flow_cus_id='CUS013555';
      INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,flow_cus_id,flow_email_normalized,
          order_no,status,audit_bucket,link_source,issue_flags,updated_at)
        VALUES ('FS_'||upper(md5('CD26JAN0923')),'CD26JAN0923','CD26JAN0923','CUS013555','survivor@example.test',
          'CD26JAN0923','old','C1_MULTI_CUS','hold','["multi_cus_same_email","paid_gt_total","bad_email"]',now()-interval '1 day')`)
    await sync()
    assert.equal((await identity()).status,'conflict')
    await db.query(`UPDATE d4u_flow_order_staging SET issue_flags='["multi_cus_same_email","paid_gt_total"]'
      WHERE order_no='CD26JAN0923'`)
    await sync()
    assert.deepEqual(await identity(),{status:'active',medusa_customer_id:'existing',audit_status:'ok',mirror:'ok'})
    assert.equal((await customerOrderAccess(db,'existing',email))?.root_customer_no,'CUS013555')
    assert.deepEqual(await one("SELECT link_source,linked_customer_id FROM d4u_flow_order_staging WHERE order_no='CD26JAN0923'"),
      {link_source:'hold',linked_customer_id:null})
    await db.query(`UPDATE d4u_flow_order_staging SET issue_flags=issue_flags || '["multi_medusa_same_email"]'
      WHERE order_no='CD26JAN0923'`)
    assert.equal(await customerOrderAccess(db,'existing',email),null)
  })
})
