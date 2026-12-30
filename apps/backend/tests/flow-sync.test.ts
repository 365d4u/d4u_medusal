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
  const retail=await one("SELECT id,origin,fulfillment_mode,line_items FROM d4u_order WHERE order_no='RETAIL'")
  assert.deepEqual(retail,{id:retail.id,origin:'legacy_flow',fulfillment_mode:'standard',line_items:null})
  await request('apply-batch',{orders:[{...order,title:'Stale'}],stream_cursors:[
    {stream_key:'new_products',cursor_ts:'2025-12-01T00:00:00Z'}]},409)
  assert.equal((await one("SELECT title FROM d4u_order WHERE order_no='CD1'")).title,'Ring')
  await request('apply-batch',{shipping_media:[{...direct,order_no:'RETAIL'}]})
  assert.deepEqual((await db.query('SELECT notify_bucket,status FROM d4u_order_progress_queue WHERE order_id=$1',[retail.id])).rows[0],
    {notify_bucket:'finished',status:'pending'})
  await request('apply-batch',{deleted_order_nos:['RETAIL']})
  assert.equal((await one("SELECT status FROM d4u_order WHERE order_no='RETAIL'")).status,'cancelled')
  await request('apply-batch',{customers:[{customer_no:'CUS1',emails:['next@example.test','sibling@example.test']}]})
  assert.equal((await one("SELECT status FROM d4u_customer_identity WHERE email_normalized='sample@example.test'")).status,'revoked')
  await db.query("UPDATE d4u_customer_identity SET verified_at=now() WHERE email_normalized='next@example.test'")
  await request('apply-batch',{customers:[{customer_no:'CUS1',emails:[],is_deleted:true}]})
  assert.equal((await one("SELECT status FROM d4u_customer_identity WHERE email_normalized='next@example.test'")).status,'active')
  assert.equal((await one("SELECT status FROM d4u_customer_identity WHERE email_normalized='sibling@example.test'")).status,'active')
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

  await t.test('CD26DEC1566 refreshes both ways, even when only the mode changes, without mutating native orders',async()=>{
    await db.query(`INSERT INTO d4u_order(id,order_no,origin,fulfillment_mode,title,current_stage,status) VALUES
      ('case770','CD26DEC1566','legacy_flow','standard','Old','sketch','Flat Design in Progress'),
      ('local770','LOCAL770','website_admin','bespoke','Local','sketch','active'),
      ('native770','NATIVE770','website_checkout','standard','Native','ready','ready')`)
    const local=async()=>(await db.query("SELECT * FROM d4u_order WHERE id IN ('local770','native770') ORDER BY id")).rows
    const before=await local()
    const watch={...order,order_no:'CD26DEC1566',title:'watch',current_stage:'sketch',customer_no:null}
    const nos=['LOCAL770','NATIVE770']
    await request('apply-batch',{orders:[watch,...nos.map(order_no=>({...watch,order_no}))]})
    await request('apply-batch',{deleted_order_nos:nos,shipping_media:nos.map(order_no=>({...direct,order_no}))})
    assert.deepEqual(await local(),before)
    assert.equal(await one("SELECT 1 FROM d4u_order_stage_media WHERE order_id IN ('local770','native770')"),undefined)
    const read=()=>one(`SELECT fulfillment_mode,title,status,current_stage,product_total_cents,shipping_fee_cents,
      grand_total_cents,total_paid_cents,line_items->0->>'sku' sku,version FROM d4u_order WHERE id='case770'`)
    const expected={fulfillment_mode:'bespoke',title:'watch',status:'active',current_stage:'sketch',
      product_total_cents:'1200',shipping_fee_cents:'200',grand_total_cents:'1400',total_paid_cents:'100',
      sku:'CUSTOM-JEWELRY-GENERIC',version:2}
    assert.deepEqual(await read(),expected)
    const stock={...watch,fulfillment_mode:'standard'}
    await request('apply-batch',{orders:[stock]})
    await request('apply-batch',{orders:[stock]})
    assert.deepEqual(await read(),{...expected,fulfillment_mode:'standard',sku:null,version:3})
    await request('apply-batch',{orders:[watch]})
    assert.deepEqual(await read(),{...expected,version:4})
    await request('apply-batch',{orders:[{...watch,current_stage:'cad',total_paid_cents:200}]})
    assert.deepEqual(await read(),{...expected,current_stage:'cad',total_paid_cents:'200',version:5})
  })

  await t.test('typed updates preserve historical evidence, support old workers, and reject mixed contracts',async()=>{
    const submit=(product_type:string|null|undefined,fulfillment_mode='standard',status=200)=>
      request('apply-batch',{orders:[{...order,order_no:'TYPE987',customer_no:'UNRESOLVED987',
        product_type,fulfillment_mode}]},status)
    await submit('GX','standard',400)
    await submit('G42','standard',400)
    await submit(' g0 ')
    const read=()=>one(`SELECT version,fulfillment_mode,detail_json,line_items->0->>'sku' sku
      FROM d4u_order WHERE order_no='TYPE987'`)
    const evidence={flow_customer_no:'UNRESOLVED987',flow_product_type:'G0'}
    assert.deepEqual(await read(),{version:1,fulfillment_mode:'standard',detail_json:evidence,sku:null})
    await db.query(`UPDATE d4u_order SET detail_json=detail_json||'{"classification":{"pending":false}}'
      WHERE order_no='TYPE987'`)
    await submit('G1')
    await submit(undefined)
    await submit('G1')
    assert.deepEqual(await read(),{version:2,fulfillment_mode:'standard',sku:null,
      detail_json:{...evidence,flow_product_type:'G1',classification:{pending:false}}})
    await submit('G3','bespoke')
    assert.equal((await read()).sku,'CUSTOM-JEWELRY-GENERIC')
    await submit(null)
    await submit(null)
    assert.deepEqual(await read(),{version:4,fulfillment_mode:'standard',sku:null,
      detail_json:{...evidence,flow_product_type:null,classification:{pending:false}}})
  })

  await t.test('CUS002634 attaches only unique unowned Flow orders when the final conflict clears atomically',async()=>{
    const customer_no='CUS002634',email='item770@example.test'
    await db.query(`INSERT INTO d4u_customer_profile(customer_no,source,audit_status) VALUES
        ('CUS002634','legacy_flow_migration','conflict_multi_cus'),('CUS770','legacy_flow_migration','clean'),
        ('CUS771','website','ok'),('CUS772','legacy_flow_migration','ok'),('CUS773','legacy_flow_migration','ok');
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status,source)
        VALUES ('CID_'||upper(md5('770')),'CUS002634','item770@example.test','conflict','flow');
      INSERT INTO d4u_order(id,order_no,origin,title,status,customer_no,deleted_at,is_test)
        SELECT n,n,CASE WHEN n='LOCAL' THEN 'website_admin' ELSE 'legacy_flow' END,'Initial','active',
          CASE WHEN n='OWNED' THEN 'CUS1' END,CASE WHEN n='DELETED' THEN now() END,n='TEST'
        FROM unnest(ARRAY['CD26NOV1482','CD26NOV1483','OWNED','DELETED','LOCAL','TEST','AMBIG','CLEAN',
          'QUARANTINED','MERGED','TARGET','REMOVED','REPLAY']) n;
      INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,flow_cus_id,order_no,status,audit_bucket,link_source)
        SELECT 'FS_'||upper(md5(id)),id,id,CASE id WHEN 'CLEAN' THEN 'CUS770' WHEN 'QUARANTINED' THEN 'CUS771'
          WHEN 'MERGED' THEN 'CUS772' WHEN 'TARGET' THEN 'CUS773' ELSE ' cus002634 ' END,
          lower(order_no),'old',CASE WHEN id='CD26NOV1483' THEN 'C3_MULTI_EMAIL' ELSE 'C1_MULTI_CUS' END,'hold'
        FROM d4u_order WHERE id IN ('CD26NOV1482','CD26NOV1483','OWNED','DELETED','LOCAL','TEST','AMBIG','CLEAN',
          'QUARANTINED','MERGED','TARGET','REMOVED','REPLAY');
      INSERT INTO d4u_order_source(id,source_system,source_key,order_id)
        VALUES ('src770','flow_staging','FS_'||upper(md5('CD26NOV1482')),'CD26NOV1482');
      INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,flow_cus_id,order_no,status,audit_bucket)
        VALUES ('FS_'||upper(md5('ambig2')),'ambig2','AMBIG','CUS771','AMBIG','old','C1_MULTI_CUS')`)
    const attached=async()=>(await db.query(`SELECT id,customer_no,version FROM d4u_order
      WHERE id IN ('CD26NOV1482','CD26NOV1483','OWNED','DELETED','LOCAL','TEST','AMBIG','CLEAN','QUARANTINED',
        'MERGED','TARGET','REMOVED','REPLAY') AND customer_no IS NOT NULL ORDER BY id`)).rows
    const owned={id:'OWNED',customer_no:'CUS1',version:1}
    const directory={customers:[{customer_no,emails:[email]},{customer_no:'CUS770',emails:[]},
      {customer_no:'CUS771',emails:[]},{customer_no:'CUS772',emails:[],merged_into_customer_no:'CUS773'}]}
    await request('apply-batch',{...directory,orders:[{...order,order_no:'REMOVED',customer_no:null},
      {...order,order_no:'REPLAY',customer_no}]})
    const target={id:'TARGET',customer_no:'CUS773',version:2}
    assert.deepEqual(await attached(),[owned,target])
    const expected_watermark=(await state()).streams[0].cursor_ts
    const evidence={expected_watermark,conflict_snapshot:{snapshot_at:new Date().toISOString(),conflict_emails:[],
      owners:[{email,customer_nos:[customer_no]}]}}
    await request('apply-batch',{...evidence,shipping_media:[{...direct,order_no:'ABSENT'}]},409)
    assert.deepEqual(await attached(),[owned,target])
    await request('apply-batch',evidence)
    assert.equal((await one("SELECT audit_status FROM d4u_customer_profile WHERE customer_no='CUS002634'")).audit_status,'ok')
    const expected=[{id:'CD26NOV1482',customer_no,version:2},{id:'CD26NOV1483',customer_no,version:2},
      owned,{id:'REPLAY',customer_no,version:3},target]
    assert.deepEqual(await attached(),expected)
    await request('apply-batch',evidence)
    await request('apply-batch',{customers:[{customer_no,emails:[email]}]})
    assert.deepEqual(await attached(),expected)
  })

  await t.test('classification repair rejects invalid batches and stale watermarks before writes',async()=>{
    const body={action:'repair-fulfillment-mode',expected_watermark:null,products:[{order_no:'TYPE987',product_type:'GX'}]}
    await request('apply-batch',{...body,products:[{order_no:'TYPE987',product_type:'G5'}]},400)
    await request('apply-batch',{...body,orders:[]},400)
    await request('apply-batch',{...body,apply:true,expected_watermark:'2025-01-01T00:00:00Z'},409)
    const expected_watermark=(await request('state')).streams.find((s:{stream_key:string})=>s.stream_key==='new_products').cursor_ts
    const repair=(apply?:boolean)=>request('apply-batch',{...body,expected_watermark,apply})
    const before=await one("SELECT * FROM d4u_order WHERE order_no='TYPE987'")
    assert.equal(before.version,4)
    assert.equal((await repair()).counts.standard_to_bespoke,1)
    assert.deepEqual(await one("SELECT * FROM d4u_order WHERE order_no='TYPE987'"),before)
    assert.equal((await repair(true)).counts.standard_to_bespoke,1)
    assert.equal((await repair(false)).counts.same,1)
    const after=await one("SELECT * FROM d4u_order WHERE order_no='TYPE987'")
    assert.equal(after.line_items[0].sku,'CUSTOM-JEWELRY-GENERIC')
    assert.deepEqual(after,{...before,fulfillment_mode:'bespoke',version:5,updated_at:after.updated_at,
      line_items:after.line_items,detail_json:{...before.detail_json,flow_product_type:'GX'}})
  })
})
