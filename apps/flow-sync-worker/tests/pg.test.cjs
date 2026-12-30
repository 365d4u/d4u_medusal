const assert=require('node:assert/strict')
const test=require('node:test')
const execute=require('node:util').promisify(require('node:child_process').execFile)
const {Client}=require('pg')
const {join,resolve}=require('node:path')
const {mkdtemp,readdir,realpath,rm}=require('node:fs/promises')
const {tmpdir}=require('node:os')
const {createServer}=require('node:http')
const {once}=require('node:events')
const sharp=require('sharp')
const {syncOnce}=require('../dist/index')
const {mediaOnce}=require('../dist/media')
const {readOnly,snapshot}=require('../dist/source')

test('PG17 Flow to real Medusa routes and local object storage',{skip:!process.env.FLOW_SYNC_TEST_PG_DIR},async t=>{
  const oldDir=process.cwd(),env={...process.env}
  const dir=await mkdtemp(join(tmpdir(),'flow-test-'))
  t.after(async()=>{process.chdir(oldDir);process.env=env;await rm(dir,{recursive:true,force:true})})
  process.chdir(resolve(__dirname,'../../backend'))
  require('../../backend/node_modules/ts-node/register')
  const {localSite}=require('../../backend/tests/flow-sync-fixture.ts')
  const {db,request}=await localSite(t,'worker_659')
  const url=new URL(process.env.DATABASE_URL)
  url.pathname='/flow_659'
  process.env.FLOW_DATABASE_URL=url.href
  const flow=new Client({connectionString:url.href})
  await flow.connect()
  t.after(()=>flow.end())
  const one=async sql=>(await db.query(sql)).rows[0]
  assert.equal(await realpath((await flow.query('SHOW data_directory')).rows[0].data_directory),
    await realpath(process.env.FLOW_SYNC_TEST_PG_DIR))
  await assert.rejects(readOnly(url.href,c=>c.query('CREATE TABLE should_fail(n int)')),{code:'25006'})
  await flow.query(`
    CREATE TABLE new_customers(customer_no text PRIMARY KEY,respond_id text,email text,crm_id text,phone text,current_contact_channel text,
      updated_at timestamptz DEFAULT now(),is_deleted boolean DEFAULT false,deleted_at timestamptz,merged_into_customer_no text);
    CREATE TABLE respond_merge(merged_contact_id bigint,final_primary_contact_id bigint,
      updated_at timestamptz,created_at timestamptz DEFAULT now());
    CREATE TABLE new_product_custom_type_compat(product_no text PRIMARY KEY,custom_type text,migrated_at timestamptz);
    CREATE TABLE new_product_all_status(product_stage text,current_stage_status text,english_label text,
      is_active boolean DEFAULT true,sort_order int,option_id bigint);
    CREATE TABLE new_product_after_sale_status_cache(product_no text,record_count int);
    CREATE TABLE new_products(product_no text PRIMARY KEY,product_type text,custom_type text,product_name text,customer_no text,
      product_stage text,current_stage_status text,logistics_current_status text,total_price_amount numeric,
      shipping_fee numeric,received numeric,preview_image_raw text,
      updated_at timestamp DEFAULT (now() AT TIME ZONE 'Asia/Shanghai'));
    CREATE VIEW new_products_with_work_fields AS SELECT p.*,received AS total_received_amount FROM new_products p;
    CREATE TABLE new_product_media(id int,product_no text,url text,category text,created_at timestamp DEFAULT
      (now() AT TIME ZONE 'Asia/Shanghai'),updated_at timestamp);
    CREATE TABLE new_product_payment_detail_allocations(product_no text,allocated_amount numeric,
      updated_at timestamptz DEFAULT now(),synced_at timestamptz);
    CREATE TABLE new_business_action_events(action text,after_data jsonb,created_at timestamptz DEFAULT now());
    INSERT INTO new_customers(customer_no,email) VALUES ('C1','Owner@example.test;site@example.test'),
      ('C2',NULL),('C3','dup@example.test'),('C4','dup@example.test');
    UPDATE new_customers SET respond_id=CASE customer_no WHEN 'C1' THEN '9007199254740993'
      WHEN 'C2' THEN '9007199254740992' ELSE '42' END, phone=repeat('1',200)||chr(1);
    INSERT INTO respond_merge(merged_contact_id,final_primary_contact_id)
      VALUES (9007199254740992,9007199254740993),(42,9007199254740993),(9,42),(9007199254740993,9007199254740993);
    INSERT INTO new_products(product_no,custom_type,product_name,customer_no,product_stage,total_price_amount,shipping_fee)
      VALUES ('O1','定制品','Ring','C1','生产阶段',100.01,5),('O2','standard','Other','C1','生产阶段',200,0),
        ('O3','库存品','Other','C1','生产阶段',200,0),('O9','定制品','Conflict','C1','生产阶段',99,1);
    INSERT INTO new_products(product_no,custom_type,product_name,customer_no,product_stage) VALUES
      ('O10','高定品','Ring','C1','首稿阶段'),('O11','半定品','Ring','C1','首稿阶段'),
      ('O12',NULL,'Ring','C1','首稿阶段'),('O13',' ','Ring','C1','首稿阶段'),
      ('O14',NULL,'Ring','C1','首稿阶段'),('TEST_WEB_1',NULL,'Ring','C1','首稿阶段'),
      ('O15','库存品','[Test] Fake','C1','首稿阶段'),('  ','定制品','Bad','C1','首稿阶段');
    INSERT INTO new_product_custom_type_compat VALUES ('O14','半定品',now());
    INSERT INTO new_product_custom_type_compat VALUES ('O9','模版标品',now()),('O1','高定品',now()-interval '1 day');
    UPDATE new_products SET received=17.25,product_name=repeat('T',700)||chr(1) WHERE product_no='O1';
    UPDATE new_products SET preview_image_raw='[{"url":"https://old.test"},{"url":" https://New.test/a?Sig=1 ","is_primary":true}]' WHERE product_no='O2';
    INSERT INTO new_product_payment_detail_allocations(product_no,allocated_amount) VALUES ('O1',10.25),('O1',2);
    INSERT INTO new_product_media(id,product_no,url,category) VALUES (1,'O1','https://img.365d4u.cn/a.jpg','发货拍照'),
      (2,'O2','https://img.365d4u.cn/b.jpg','发货拍照'),(3,'O1','https://img.365d4u.cn/c.jpg','预览图'),
      (4,'O9','https://img.365d4u.cn/d.jpg','发货拍照');
    INSERT INTO new_business_action_events(action,after_data)
      VALUES ('follow_up.product.delete','{"deleted_product_nos":["O1","GONE","STD"]}')`)
  await db.query(`INSERT INTO d4u_customer_profile(customer_no,source) VALUES ('C1','legacy_flow_migration');
    INSERT INTO customer(id,email,has_account) VALUES ('member','site@example.test',true);
    INSERT INTO auth_identity(id,app_metadata) VALUES ('auth','{"customer_id":"member"}');
    INSERT INTO provider_identity(id,entity_id,provider,auth_identity_id,provider_metadata)
      VALUES ('login','site@example.test','customer-emailpass','auth','{"password":"fixture-only"}');
    INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,source,verified_at,is_primary,medusa_customer_id)
      VALUES ('CID_'||repeat('A',32),'C1','site@example.test','website_auth',now(),true,'member');
    INSERT INTO d4u_order(id,order_no,origin,fulfillment_mode,title,status,customer_no) VALUES
      ('o','O1','legacy_flow','bespoke','Initial','active','C1'),('g','GONE','legacy_flow','bespoke','Old','active','C1'),
      ('s','STD','website_checkout','standard','Retail','active','C1');
    INSERT INTO d4u_order_progress_queue(order_id,customer_no,notify_bucket) VALUES ('g','C1','cad');
    INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,gallery_kind,
      media_type,media_url,snapshot_at,version_no) VALUES
      ('self','o','O1','website_admin','staff','finished','image','https://img.3654u.top/self.jpg',now(),3)`)
  const protectedValues=()=>one(`SELECT md5(row_to_json(i)::text) identity,md5(row_to_json(m)::text) media,
      (SELECT md5(row_to_json(p)::text) FROM provider_identity p WHERE p.id='login') credential
    FROM d4u_customer_identity i CROSS JOIN d4u_order_stage_media m WHERE i.source='website_auth' AND i.customer_no='C1' AND m.id='self'`)
  const before=await protectedValues()
  await flow.query("UPDATE new_customers SET updated_at=date_trunc('second',now())-interval '1.123456 seconds' WHERE customer_no='C1'")
  const source=await readOnly(url.href,db=>snapshot(db,{},10))
  assert.match(source.customers.find(c=>c.customer_no==='C1').updated_at,/\.876544(?:Z|[+-]\d\d:\d\d)$/)
  process.env.BATCH_SIZE='1'
  const dry=await syncOnce(true)
  assert.equal(dry.skipped.merges,3)
  assert.deepEqual(dry.counts,{customers:4,orders:9,shipping_media:3,deleted_order_nos:2})
  assert.equal((await request('state')).streams.length,0)
  const cli=async(...args)=>{
    const result=await execute(process.execPath,[resolve(__dirname,'../dist/index.js'),...args])
    assert.doesNotMatch(result.stdout+result.stderr,/@|example[.]test|https?:|O1|C1/)
    return JSON.parse(result.stdout)
  }
  assert.equal((await cli('--dry-run')).dry_run,true)
  assert.equal((await request('state')).streams.length,0)
  await cli('--once')
  await syncOnce()
  assert.equal((await request('state')).streams.length,6)
  assert.equal((await one('SELECT count(*)::int n FROM customer')).n,2)
  assert.equal((await one("SELECT count(*)::int n FROM d4u_customer_auth_mail_outbox")).n,0)
  assert.equal((await one("SELECT display_name FROM d4u_customer_profile WHERE customer_no='C1'")).display_name,'owner')
  assert.equal((await one("SELECT status FROM d4u_customer_profile WHERE customer_no='C2'")).status,'merged')
  assert.equal((await one("SELECT length(phone) len FROM d4u_customer_profile WHERE customer_no='C1'")).len,128)
  assert.equal((await one("SELECT length(title) len FROM d4u_order WHERE id='o'")).len,500)
  const modes={O1:'bespoke',O2:'standard',O3:'standard',O9:'bespoke',O10:'bespoke',O11:'bespoke',
    O12:'standard',O13:'standard',O14:'bespoke'}
  assert.deepEqual(Object.fromEntries(source.orders.map(o=>[o.order_no,o.fulfillment_mode])),modes)
  assert.deepEqual(Object.fromEntries((await db.query("SELECT order_no,fulfillment_mode FROM d4u_order WHERE order_no LIKE 'O%'"))
    .rows.map(o=>[o.order_no,o.fulfillment_mode])),modes)
  assert.equal((await one("SELECT version FROM d4u_order WHERE order_no='O12'")).version,1)
  assert.equal((await one("SELECT status FROM d4u_order WHERE id='g'")).status,'cancelled')
  assert.equal((await one("SELECT status FROM d4u_order_progress_queue WHERE order_id='g'")).status,'dismissed')
  assert.equal((await one("SELECT status FROM d4u_order WHERE id='s'")).status,'active')
  const totals=()=>one("SELECT total_paid_cents,grand_total_cents,line_items->0->>'product_handle' product FROM d4u_order WHERE id='o'")
  assert.deepEqual(await totals(),{total_paid_cents:'1725',grand_total_cents:'10501',product:'d4u-custom-jewelry-generic'})
  await flow.query(`UPDATE new_products SET updated_at=updated_at-interval '1 day',received=18.75;
    UPDATE new_product_media SET created_at=created_at-interval '1 day';
    UPDATE new_product_payment_detail_allocations SET updated_at=now()-interval '1 day';
    INSERT INTO new_product_payment_detail_allocations(product_no,allocated_amount,updated_at) VALUES ('O1',3.60,now()-interval '9 minutes')`)
  await syncOnce()
  assert.equal((await totals()).total_paid_cents,'1875')
  await t.test('primary updates, media-only invalidation and isolated preview backfill',async()=>{
    const cover=async no=>(await db.query("SELECT preview_url,version,updated_at FROM d4u_order WHERE order_no=$1",[no])).rows[0]
    assert.equal((await cover('O2')).preview_url,'https://New.test/a?Sig=1')
    const old=await cover('O12')
    await flow.query(`INSERT INTO new_product_media(id,product_no,url,category)
      VALUES (100,'O12','https://cdn.test/new','预览图')`)
    await syncOnce()
    const first=await cover('O12')
    assert.equal(first.preview_url,'https://cdn.test/new')
    assert.ok(first.updated_at>old.updated_at)
    await flow.query("UPDATE new_product_media SET url='http://cdn.test/replaced',updated_at=now() AT TIME ZONE 'Asia/Shanghai' WHERE id=100")
    await syncOnce()
    const current=await cover('O12')
    assert.equal(current.preview_url,'http://cdn.test/replaced')
    assert.equal(current.version,first.version+1)
    const payload=source.orders.find(o=>o.order_no==='O2')
    for (const preview_url of [null,undefined,' ','javascript:bad']) {
      await request('apply-batch',{orders:[{...payload,preview_url}]})
      assert.equal((await cover('O2')).preview_url,'https://New.test/a?Sig=1')
    }
    // A thumbnail event invalidates the order but its own URL must never become the cover.
    await flow.query(`UPDATE new_products SET preview_image_raw='[{"url":"https://cdn.test/primary","is_primary":true}]'
      WHERE product_no='O2';
      INSERT INTO new_product_media(id,product_no,url,category) VALUES (101,'O2','https://cdn.test/small','thumbnail')`)
    await syncOnce()
    assert.equal((await cover('O2')).preview_url,'https://cdn.test/primary')
    const native=await cover('STD')
    await request('apply-batch',{orders:[{...payload,order_no:'STD'}]})
    await flow.query(`INSERT INTO new_products(product_no,preview_image_raw)
      VALUES ('STD','[{"url":"https://cdn.test/native"}]');
      UPDATE new_products SET preview_image_raw='[{"url":"https://cdn.test/backfill","is_primary":true}]' WHERE product_no='O2'`)
    const state=async()=>(await request('state')).streams
    const marks=await state()
    assert.equal((await cli('backfill-preview','--dry-run')).changed,1)
    assert.equal((await cover('O2')).preview_url,'https://cdn.test/primary')
    assert.equal((await cli('backfill-preview','--apply')).changed,1)
    const post=await cover('O2')
    assert.equal(post.preview_url,'https://cdn.test/backfill')
    assert.equal((await cli('backfill-preview','--apply')).changed,0)
    assert.deepEqual(await cover('O2'),post)
    assert.deepEqual(await cover('STD'),native)
    assert.deepEqual(await state(),marks)
    await flow.query("DELETE FROM new_products WHERE product_no='STD'")
  })
  assert.equal((await cli('reconcile','--once')).alert,false)
  await flow.query(`DELETE FROM respond_merge;
    UPDATE new_customers SET merged_into_customer_no='C1',is_deleted=true,deleted_at=now() WHERE customer_no='C2';
    INSERT INTO new_products(product_no,custom_type,customer_no) VALUES ('O4','定制品','C1')`)
  assert.equal((await syncOnce(true,true)).count_delta,-1)
  await syncOnce()
  assert.equal((await one("SELECT status FROM d4u_customer_profile WHERE customer_no='C2'")).status,'merged')
  assert.deepEqual(await one("SELECT product_total_cents,grand_total_cents FROM d4u_order WHERE order_no='O4'"),
    {product_total_cents:null,grand_total_cents:null})
  await flow.query(`INSERT INTO new_products(product_no,custom_type,customer_no,product_stage,current_stage_status)
      VALUES ('O5','定制品','C1','客户取消',NULL),('O6','高定品','C1','已完成阶段',NULL),
        ('O7','半定品','C1','生产阶段','external');
    INSERT INTO new_product_all_status(product_stage,current_stage_status,english_label) VALUES ('生产阶段','external','Cancelled');
    INSERT INTO new_product_media(id,product_no,url,category)
      SELECT 9,product_no,'https://img.3654u.top/'||product_no||'.jpg','发货拍照' FROM new_products
      WHERE product_no IN ('O5','O6','O7')`)
  await syncOnce()
  assert.deepEqual((await db.query("SELECT status FROM d4u_order WHERE order_no IN ('O5','O6','O7') ORDER BY order_no"))
    .rows.map(r=>r.status),['cancelled','completed','cancelled'])
  assert.equal(await one("SELECT 1 FROM d4u_order_progress_queue WHERE status='pending'"),undefined)
  assert.equal((await syncOnce(true,true)).alert,false)
  await db.query("UPDATE d4u_flow_sync_state SET cursor_ts=now()-interval '1 day' WHERE stream_key='respond_merge'")
  assert.equal((await syncOnce(true,true)).lag_alert,true)
  await t.test('order-only Shanghai replay repairs CD26DEC1566 and 81 missed orders without moving checkpoints',async()=>{
    const day=new Date(Date.now()-3*86400000).toISOString().slice(0,10)
    const before=(await request('state')).streams
    await flow.query(`INSERT INTO new_products(product_no,custom_type,product_name,customer_no,product_stage,current_stage_status,
        total_price_amount,shipping_fee,received,updated_at) VALUES
      ('CD26DEC1566','定制品','watch','C1','首稿阶段','平面稿',120.45,5,11.11,'${day} 00:00:00'),
      ('OUTSIDE','库存品','Out','C1','首稿阶段',NULL,100,0,0,'${day}'::timestamp-interval '1 second');
      INSERT INTO new_products(product_no,custom_type,product_name,customer_no,product_stage,updated_at)
      SELECT 'MISSED'||n,CASE WHEN n>46 THEN '库存品' END,'Ring','C1','首稿阶段','${day} 11:37:00'
      FROM generate_series(1,81) n`)
    await db.query(`INSERT INTO d4u_order(id,order_no,origin,fulfillment_mode,title,status,current_stage,customer_no)
      VALUES ('case770','CD26DEC1566','legacy_flow','standard','Original','Flat Design in Progress','sketch','C1')`)
    const replay=['sync','--once','--since',day]
    for (const args of [['--since',day],['--once','--since','2026-02-30'],['reconcile','--once','--since',day]])
      await assert.rejects(cli(...args))
    const dry=await cli(...replay,'--dry-run')
    assert.equal(dry.dry_run,true)
    assert.equal(dry.skipped.orders,0)
    assert.equal(await one("SELECT 1 FROM d4u_order WHERE order_no='MISSED1'"),undefined)
    assert.equal((await one("SELECT version FROM d4u_order WHERE id='case770'")).version,1)
    await cli(...replay)
    await cli(...replay)
    assert.deepEqual((await request('state')).streams,before)
    assert.equal(await one("SELECT 1 FROM d4u_order WHERE order_no='OUTSIDE'"),undefined)
    assert.equal((await one(`SELECT count(*)::int n FROM d4u_order WHERE order_no LIKE 'MISSED%'
      AND origin='legacy_flow' AND fulfillment_mode='standard' AND line_items IS NULL AND version=1 AND customer_no='C1'`)).n,81)
    assert.deepEqual(await one(`SELECT fulfillment_mode,status,current_stage,title,product_total_cents,shipping_fee_cents,
      grand_total_cents,total_paid_cents,version FROM d4u_order WHERE id='case770'`),{
      fulfillment_mode:'bespoke',status:'active',current_stage:'sketch',title:'watch',product_total_cents:'12045',
      shipping_fee_cents:'500',grand_total_cents:'12545',total_paid_cents:'1111',version:2})
    await flow.query(`UPDATE new_products SET custom_type='定制品',updated_at=now() AT TIME ZONE 'Asia/Shanghai'
      WHERE product_no='MISSED1'`)
    await syncOnce()
    assert.equal((await one("SELECT fulfillment_mode FROM d4u_order WHERE order_no='MISSED1'")).fulfillment_mode,'bespoke')
  })
  const bytes=await sharp({create:{width:50,height:50,channels:3,background:'blue'}}).jpeg().toBuffer()
  let uploaded=false
  const server=createServer(async(req,res)=>{
    if (req.method==='PUT') {
      for await (const _ of req) {}
      uploaded=req.headers['if-none-match']==='*'
    }
    if (req.method==='HEAD' && !uploaded) res.statusCode=404
    res.end(req.method==='GET'?bytes:undefined)
  }).listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const origin='http://127.0.0.1:'+server.address().port
  Object.assign(process.env,{TMPDIR:dir,R2_ENDPOINT:origin,R2_BUCKET:'local',R2_ACCESS_KEY_ID:'test',R2_SECRET_ACCESS_KEY:'test'})
  assert.equal((await mediaOnce((url,opts)=>fetch(origin+new URL(url).pathname,opts))).succeeded,3)
  assert.ok(uploaded)
  assert.deepEqual(await readdir(dir),[])
  await t.test('unchanged survivors and pre-existing conflicts resolve on the normal incremental run',async()=>{
    const member='cus_01M36V7JEQR1X8T489TD5ZFR9B'
    await flow.query(`INSERT INTO new_customers(customer_no,email,updated_at) VALUES
      ('CUS009138','clear@example.test',now()-interval '30 days'),
      ('CUS013555','CLEAR@example.test;clear@example.test',now()-interval '30 days'),
      ('CUS014120','merged@example.test',now()-interval '30 days'),
      ('CUS014099','merged@example.test',now()-interval '30 days'),
      ('CUS015000','old@example.test',now()-interval '30 days'),
      ('CUS015001',NULL,now()-interval '30 days');
      UPDATE new_customers SET email='',updated_at=now() WHERE customer_no='CUS009138';
      UPDATE new_customers SET is_deleted=true,merged_into_customer_no='CUS014099',updated_at=now()
        WHERE customer_no='CUS014120';
      UPDATE new_customers SET updated_at=now()-interval '30 days' WHERE customer_no IN ('C3','C4');
      UPDATE new_customers SET email='invalid'||chr(160)||'DUP@example.test。' WHERE customer_no='C4'`)
    await db.query(`INSERT INTO customer(id,email,has_account) VALUES ('${member}','clear@example.test',true);
      INSERT INTO auth_identity(id,app_metadata) VALUES ('clear-auth','{"customer_id":"${member}"}');
      INSERT INTO provider_identity(id,entity_id,provider,auth_identity_id,provider_metadata)
        VALUES ('clear-login','clear@example.test','customer-emailpass','clear-auth','{"password":"keep"}');
      INSERT INTO d4u_customer_auth_identity(id,customer_id,provider,provider_subject,email_normalized)
        VALUES ('google','${member}','google','keep-google','clear@example.test');
      INSERT INTO d4u_customer_profile(customer_no,source,audit_status)
        SELECT n,'legacy_flow_migration','conflict_multi_cus' FROM unnest(ARRAY[
          'CUS009138','CUS013555','CUS014120','CUS014099','CUS015000','CUS015001']) n;
      INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,flow_cus_id,flow_email_normalized,
        order_no,status,audit_bucket,link_source,issue_flags)
        VALUES ('FS_'||repeat('D',32),'old','old','CUS009138','clear@example.test',
          'old','old','C1_MULTI_CUS','hold','["multi_cus_same_email"]');
      INSERT INTO d4u_flow_customer_staging(flow_cus_id,audit_status)
        SELECT customer_no,audit_status FROM d4u_customer_profile WHERE customer_no LIKE 'CUS%';
      INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,email_status)
        SELECT 'FCE_'||upper(md5(flow_cus_id)),flow_cus_id,
          CASE WHEN flow_cus_id IN ('CUS009138','CUS013555') THEN 'clear'
            WHEN flow_cus_id IN ('CUS014099','CUS014120') THEN 'merged' ELSE 'old' END||'@example.test',
          'conflict_multi_cus' FROM d4u_flow_customer_staging;
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status,source,source_id)
        SELECT 'CID_'||substr(id,5),flow_cus_id,email_normalized,'conflict','legacy_flow_migration',id
        FROM d4u_flow_customer_email WHERE flow_cus_id<>'CUS015000'`)
    const creds=()=>one(`SELECT row_to_json(p) password,row_to_json(g) google FROM provider_identity p
      CROSS JOIN d4u_customer_auth_identity g WHERE p.id='clear-login'`)
    const saved=await creds()
    const inventory=(await request('state?conflicts=1')).conflict_emails
    const delta=await readOnly(url.href,c=>snapshot(c,{new_customers:new Date().toISOString()},10,inventory))
    assert.deepEqual(delta.customers.find(c=>c.customer_no==='CUS009138').emails,[])
    assert.equal(delta.customers.some(c=>['CUS013555','CUS014099','CUS015000','CUS015001'].includes(c.customer_no)),false)
    assert.deepEqual(delta.conflict_snapshot.conflict_emails,['dup@example.test'])
    assert.equal(process.env.BATCH_SIZE,'1')
    await syncOnce()
    const result=async()=>(await db.query(`SELECT customer_no,i.status,i.is_primary,i.medusa_customer_id,
        p.primary_medusa_customer_id,p.audit_status,p.version,i.updated_at
      FROM d4u_customer_identity i JOIN d4u_customer_profile p USING(customer_no)
      WHERE customer_no LIKE 'CUS%' ORDER BY customer_no`)).rows
    const first=await result()
    assert.equal(first.length,6)
    for (const row of first) {
      const active=['CUS013555','CUS014099','CUS015000'].includes(row.customer_no)
      assert.equal(row.status,active?'active':'revoked')
      assert.equal(row.is_primary,active)
      assert.equal(row.audit_status,active?'ok':'no_email')
      assert.equal(row.medusa_customer_id,row.primary_medusa_customer_id)
      if (active) assert.ok(row.medusa_customer_id)
    }
    assert.equal(first[1].medusa_customer_id,member)
    assert.equal((await one("SELECT first_name FROM customer WHERE email='merged@example.test'")).first_name,'merged')
    const {customerOrderAccess}=require('../../backend/src/modules/customer-account/customer-root.ts')
    assert.equal((await customerOrderAccess(db,member,'clear@example.test')).root_customer_no,'CUS013555')
    assert.equal((await one("SELECT link_source FROM d4u_flow_order_staging WHERE source_key='old'")).link_source,'hold')
    assert.deepEqual((await request('state?conflicts=1')).conflict_emails,['dup@example.test'])
    assert.equal(await one("SELECT 1 FROM customer WHERE email='dup@example.test'"),undefined)
    await syncOnce()
    assert.deepEqual(await result(),first)
    assert.deepEqual(await creds(),saved)
    await db.query("UPDATE d4u_flow_order_staging SET updated_at=now() WHERE source_key='old'")
    assert.equal(await customerOrderAccess(db,member,'clear@example.test'),null)
    for (const table of ['d4u_customer_auth_mail_outbox','d4u_custom_outbox_event','d4u_tracking_outbox_event'])
      assert.equal(await one('SELECT 1 FROM '+table),undefined)
  })
  await t.test('one ordinary sync repairs 46 historical pairs with no customer delta across page boundaries',async()=>{
    process.env.BATCH_SIZE='17'
    await flow.query(`UPDATE new_customers SET updated_at=now()-interval '30 days',deleted_at=NULL;
      INSERT INTO new_customers(customer_no,email,updated_at)
      SELECT 'CUS'||n,CASE WHEN n<20047 THEN 'batch'||n||'@example.test' END,now()-interval '30 days'
      FROM generate_series(20001,20092) n`)
    await db.query(`INSERT INTO d4u_customer_profile(customer_no,source,audit_status)
      SELECT 'CUS'||n,'legacy_flow_migration','conflict_multi_cus' FROM generate_series(20001,20092) n;
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,source,status)
      SELECT 'CID_'||upper(md5(n::text)),'CUS'||n,'batch'||(20001+(n-20001)%46)||'@example.test','flow','conflict'
      FROM generate_series(20001,20092) n;
      UPDATE d4u_customer_identity SET is_primary=true WHERE customer_no='CUS20001';
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,source,status,is_primary,verified_at)
      VALUES ('CID_'||repeat('9',32),'CUS20001','primary@example.test','website_auth','active',true,now()),
        ('CID_'||repeat('8',32),'CUS20047','kept@example.test','website_auth','active',true,now())`)
    assert.equal((await syncOnce()).counts.customers,0)
    const totals=()=>one(`SELECT count(*) FILTER (WHERE i.status='active' AND i.medusa_customer_id IS NOT NULL
      AND p.audit_status='ok')::int AS linked,count(*) FILTER (WHERE i.status='revoked')::int AS retired,
      count(*) FILTER (WHERE i.is_primary)::int AS primaries,sum(p.version) versions
      FROM d4u_customer_identity i JOIN d4u_customer_profile p USING(customer_no)
      WHERE i.email_normalized LIKE 'batch%@example.test'`)
    const first=await totals()
    assert.deepEqual([first.linked,first.retired,first.primaries],[46,46,45])
    assert.equal((await one("SELECT audit_status FROM d4u_customer_profile WHERE customer_no='CUS20047'")).audit_status,'ok')
    await syncOnce()
    assert.deepEqual(await totals(),first)
    assert.equal((await one("SELECT count(*)::int n FROM customer WHERE email LIKE 'batch%@example.test'")).n,46)
    assert.equal(await one("SELECT 1 FROM d4u_customer_auth_mail_outbox"),undefined)
  })
  await t.test('an ordinary poll heals a revoked shell and clean unowned order without source deltas',async()=>{
    await flow.query(`INSERT INTO new_customers(customer_no,email,updated_at) VALUES
      ('CUS014481',NULL,now()-interval '30 days'),('CUS014495','shell@example.test',now()-interval '30 days'),
      ('CUS000529','clean@example.test',now()-interval '30 days')`)
    const {insertSilentCustomers}=require('../../backend/src/modules/customer-account/silent-accounts.ts')
    await insertSilentCustomers(db,[{id:'shell',email:'shell@example.test',cus:'CUS014481'}],'fixture','flow-sync-v1')
    await db.query(`INSERT INTO d4u_customer_profile(customer_no,source,audit_status) VALUES
        ('CUS014481','legacy_flow_migration','no_email'),('CUS014495','legacy_flow_migration','conflict_multi_cus'),
        ('CUS000529','legacy_flow_migration','clean');
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,source,status,medusa_customer_id) VALUES
        ('CID_'||upper(md5('old-shell')),'CUS014481','shell@example.test','flow','revoked','shell'),
        ('CID_'||upper(md5('winner')),'CUS014495','shell@example.test','flow','conflict',NULL);
      INSERT INTO d4u_order(id,order_no,origin,title,status,detail_json) VALUES
        ('historical','CD26APR1177','legacy_flow','Old','active','{"flow_customer_no":"CUS000529"}'),
        ('repaired','CD26DEC1649','legacy_flow','Shell','active','{"flow_customer_no":"CUS014495"}')`)
    for (let i=0;i<2;i++) {
      assert.equal((await syncOnce()).counts.customers,0)
      assert.deepEqual((await db.query(`SELECT customer_no,version FROM d4u_order
        WHERE id IN ('historical','repaired') ORDER BY id`)).rows,
        [{customer_no:'CUS000529',version:2},{customer_no:'CUS014495',version:2}])
      assert.equal((await one("SELECT metadata->>'flow_cus_id' no FROM customer WHERE id='shell'")).no,'CUS014495')
      assert.equal(await one('SELECT 1 FROM d4u_customer_auth_mail_outbox'),undefined)
    }
  })
  await request('apply-batch',{customers:[{customer_no:'C1',emails:['owner@example.test']}]})
  assert.deepEqual(await protectedValues(),before)
  assert.deepEqual(await one("SELECT notify_bucket,status FROM d4u_order_progress_queue WHERE order_id='o'"),
    {notify_bucket:'finished',status:'pending'})
  assert.equal((await one("SELECT count(*)::int n FROM d4u_order_stage_media WHERE media_url LIKE '%.cn/%'")).n,0)
  await t.test('incremental polls read product_type, persist same-mode changes and reject unknown codes',async()=>{
    const read=()=>one(`SELECT fulfillment_mode,detail_json->>'flow_product_type' code,version
      FROM d4u_order WHERE order_no='O12'`)
    const start=(await read()).version
    for (const [product_type,mode,delta] of [[' gx ','bespoke',1],['G0','standard',2],['G1','standard',3],['G1','standard',3]]) {
      await flow.query("UPDATE new_products SET product_type=$1,updated_at=now() AT TIME ZONE 'Asia/Shanghai' WHERE product_no='O12'",[product_type])
      await syncOnce()
      assert.deepEqual(await read(),{fulfillment_mode:mode,code:product_type.trim().toUpperCase(),version:start+delta})
    }
    const before=(await request('state')).streams
    await flow.query("UPDATE new_products SET product_type='G9' WHERE product_no='O12'")
    await assert.rejects(syncOnce(),/Unknown Flow/)
    assert.deepEqual((await request('state')).streams,before)
    await flow.query("UPDATE new_products SET product_type='G1' WHERE product_no='O12'")
  })

  await t.test('repair-fulfillment-mode dry run, 1824 flips, evidence-only edits, quarantine and replay',async()=>{
    process.env.BATCH_SIZE='200'
    const command='repair-fulfillment-mode'
    for (const args of [['--since','2026-01-01'],['--apply','--dry-run'],['--once'],['--apply','--apply']])
      await assert.rejects(cli(command,...args))
    await flow.query(`INSERT INTO new_products(product_no,product_type)
      SELECT 'FIX'||n,CASE WHEN n<=1808 THEN 'G0' ELSE 'G3' END FROM generate_series(1,1824) n;
      INSERT INTO new_products(product_no,product_type,product_name) VALUES
        ('META','G1',NULL),('STD','G2',NULL),('LOCALTEST','G2',NULL),('REVIEW','G3',NULL),
        ('NATIVE','GX',NULL),('DUP','GX',NULL),('MISSING','G0',NULL),('REMOVED','G2',NULL),
        ('SOURCEDUP','G0',NULL),(' sourcedup ','G2',NULL),('FILTER','GX','[Test] x'),
        ('TEST_WEB_987','G1',NULL),('UNKNOWN','G9',NULL)`)
    await db.query(`INSERT INTO d4u_order(id,order_no,origin,fulfillment_mode,title,customer_no,status,current_stage,
        product_total_cents,grand_total_cents,total_paid_cents,detail_json,line_items)
      SELECT 'fix'||n,'FIX'||n,'legacy_flow',CASE WHEN n<=1808 THEN 'bespoke' ELSE 'standard' END,'Retail',
        'C1','shipping','shipping',1000,1200,500,'{"classification":{"pending":false},"flow_customer_no":"keep"}',
        CASE WHEN n<=1808 THEN (SELECT line_items FROM d4u_order WHERE id='o') END
      FROM generate_series(1,1824) n;
      UPDATE d4u_order SET line_items=line_items||'[{"sku":"REAL","is_generic_custom_product":false}]' WHERE id='fix1';
      INSERT INTO d4u_order_progress_queue(order_id,customer_no,notify_bucket,status)
        VALUES ('fix1','C1','cad','notified'),('fix1824','C1','finished','pending');
      INSERT INTO d4u_order(id,order_no,origin,title,is_test,medusa_order_id,detail_json,deleted_at) VALUES
        ('meta','META','legacy_flow','meta',false,NULL,'{"flow_product_type":"G0"}',NULL),
        ('test','LOCALTEST','legacy_flow','test',true,NULL,NULL,NULL),
        ('pending','REVIEW','legacy_flow','pending',false,NULL,'{"classification":{"pending":true}}',NULL),
        ('native','NATIVE','legacy_flow','native',false,'real-native',NULL,NULL),
        ('dup','DUP','legacy_flow','duplicate',false,NULL,NULL,NULL),
        ('other',' dup ','website_admin','other',false,NULL,NULL,NULL),
        ('removed','REMOVED','legacy_flow','removed',false,NULL,NULL,now())`)
    const snapshot=async()=>one(`SELECT
      (SELECT jsonb_agg(CASE WHEN id LIKE 'fix%' OR id='meta' THEN
        (to_jsonb(o)-ARRAY['fulfillment_mode','version','updated_at','line_items','detail_json'])
         ||jsonb_build_object('detail',detail_json-'flow_product_type') ELSE to_jsonb(o) END ORDER BY id)
         FROM d4u_order o) orders,
      (SELECT jsonb_agg(q ORDER BY order_id) FROM d4u_order_progress_queue q) queue,
      (SELECT jsonb_agg(s ORDER BY stream_key) FROM d4u_flow_sync_state s) cursors,
      (SELECT count(*) FROM d4u_order_payment_link) links,
      (SELECT count(*) FROM notification) notices,
      (SELECT count(*) FROM d4u_customer_auth_mail_outbox) mail`)
    const revisions=()=>one("SELECT sum(version) versions,max(updated_at) latest FROM d4u_order")
    const before=await snapshot(),v=await revisions()
    await assert.rejects(cli(command,'--apply'))
    await flow.query("DELETE FROM new_products WHERE product_no='UNKNOWN'")
    const dry=await cli(command)
    assert.equal(dry.dry_run,true)
    assert.deepEqual(dry.counts,{same:1,bespoke_to_standard:1808,standard_to_bespoke:16,metadata_only:1,
      lines_only:0,skipped_duplicate:1,skipped_missing:2,skipped_non_flow:1,skipped_test:1,
      skipped_native_conflict:1,skipped_pending:1,skipped_invalid_snapshot:0,skipped_source_duplicate:2,skipped_source_key:0})
    assert.equal(dry.samples.length,9)
    assert.doesNotMatch(JSON.stringify(dry),/FIX\d|LOCALTEST|NATIVE|DUP|C1|REVIEW/)
    assert.deepEqual(await revisions(),v)
    assert.deepEqual(await snapshot(),before)
    const applied=await cli(command,'--apply')
    assert.deepEqual(applied,{...dry,dry_run:false})
    const after=await revisions()
    assert.equal(+after.versions-Number(v.versions),1825)
    assert.equal((await one(`SELECT count(*)::int n FROM d4u_order WHERE id LIKE 'fix%'
      AND version=2 AND fulfillment_mode='standard' AND detail_json->>'flow_product_type'='G0' AND line_items IS NULL`)).n,1807)
    assert.deepEqual((await one("SELECT line_items FROM d4u_order WHERE id='fix1'")).line_items,
      [{sku:'REAL',is_generic_custom_product:false}])
    assert.equal((await one(`SELECT count(*)::int n FROM d4u_order WHERE id LIKE 'fix%'
      AND version=2 AND fulfillment_mode='bespoke' AND detail_json->>'flow_product_type'='G3'
      AND line_items->0->>'sku'='CUSTOM-JEWELRY-GENERIC'`)).n,16)
    const repeat=await cli(command,'--dry-run')
    assert.deepEqual(repeat.counts,{...dry.counts,same:1826,bespoke_to_standard:0,standard_to_bespoke:0,metadata_only:0})
    assert.deepEqual((await cli(command,'--apply')).counts,repeat.counts)
    assert.deepEqual(await revisions(),after)
    assert.deepEqual(await snapshot(),before)
  })
})
