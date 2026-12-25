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
    CREATE TABLE new_products(product_no text PRIMARY KEY,custom_type text,product_name text,customer_no text,
      product_stage text,current_stage_status text,logistics_current_status text,total_price_amount numeric,
      shipping_fee numeric,received numeric,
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
    INSERT INTO new_product_custom_type_compat VALUES ('O9','模版标品',now()),('O1','高定品',now()-interval '1 day');
    UPDATE new_products SET received=17.25,product_name=repeat('T',700)||chr(1) WHERE product_no='O1';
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
    FROM d4u_customer_identity i CROSS JOIN d4u_order_stage_media m WHERE i.source='website_auth' AND m.id='self'`)
  const before=await protectedValues()
  await flow.query("UPDATE new_customers SET updated_at=date_trunc('second',now())-interval '1.123456 seconds' WHERE customer_no='C1'")
  const source=await readOnly(url.href,db=>snapshot(db,{},10))
  assert.match(source.customers.find(c=>c.customer_no==='C1').updated_at,/\.876544(?:Z|[+-]\d\d:\d\d)$/)
  process.env.BATCH_SIZE='1'
  const dry=await syncOnce(true)
  assert.equal(dry.skipped.merges,3)
  assert.deepEqual(dry.counts,{customers:4,orders:1,shipping_media:1,deleted_order_nos:2})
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
  assert.equal(await one("SELECT 1 FROM d4u_order WHERE order_no='O9'"),undefined)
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
  assert.equal((await mediaOnce((url,opts)=>fetch(origin+new URL(url).pathname,opts))).succeeded,1)
  assert.ok(uploaded)
  assert.deepEqual(await readdir(dir),[])
  await request('apply-batch',{customers:[{customer_no:'C1',emails:['owner@example.test']}]})
  assert.deepEqual(await protectedValues(),before)
  assert.deepEqual(await one("SELECT notify_bucket,status FROM d4u_order_progress_queue WHERE order_id='o'"),
    {notify_bucket:'finished',status:'pending'})
  assert.equal((await one("SELECT count(*)::int n FROM d4u_order_stage_media WHERE media_url LIKE '%.cn/%'")).n,0)
})
