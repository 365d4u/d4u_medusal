import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { Migration20261223051700 } from '../src/modules/customer-account/migrations/Migration20261223051700'
import { Migration20261223010000 } from '../src/modules/customer-account/migrations/Migration20261223010000'
import { importFlowStaging } from '../src/modules/customer-account/flow-order-staging-import'
import { historicalMailboxCollision } from '../src/modules/customer-account/customer-root'
import { projectFlowProduct, type FlowProduct } from '../src/modules/customer-account/flow-order-staging-projection'
import { exportSnapshot, flowPageSql } from '../src/scripts/export-flow-staging-from-biz'

const table = 'public.d4u_flow_order_staging'
const example = (product_no: string, customer_no: string | null, email: string | null): FlowProduct => ({
  product_no, customer_no, email, product_name:'Piece', status:'Completed', total_price_amount:'40.20',
  total_received_amount:'10', source_updated_at:'2026-12-22T14:00:00.123456Z',
})
const sample = example(' #cd100 ', 'cus001', '  Buyer+Tag@example.test ')
const cdn = 'https://img.365d4u.cn/'

test('historical C1 requires a collision and only known order warnings',async t=>{
  const db=new PGlite()
  t.after(()=>db.close())
  const allows=async(flags:unknown[]) => (await db.query<{ok:boolean}>(`SELECT ${historicalMailboxCollision} AS ok
    FROM (SELECT 'hold' AS link_source,NULL::text AS linked_customer_id,'CUS013555' AS flow_cus_id,
      $1::jsonb AS issue_flags) s`,[JSON.stringify(flags)])).rows[0].ok
  const collision='multi_cus_same_email'
  assert.equal(await allows([collision]),true)
  assert.equal(await allows([collision,'paid_gt_total']),true)
  assert.equal(await allows(['missing_status',collision,'negative_paid','no_preview_image']),true)
  assert.equal(await allows(['paid_gt_total']),false)
  for (const flag of ['bad_email','missing_email','multi_email_overflow','multi_email_in_field',
    'multi_medusa_same_email','no_customer_no','invalid_customer_no','bad_order_no','unknown',null,{}])
    assert.equal(await allows([collision,'paid_gt_total',flag]),false,String(flag))
})

test('projection keeps negative receipts and terminal status, allowlists detail and checks all media', () => {
  const row = projectFlowProduct({...sample, total_received_amount:'-0.03', product_name:'<b></b>',
    preview_urls:['http://img.365d4u.cn/p.jpg',cdn+'a.svg',cdn+'a.mp4','https://img.365d4u.cn.evil.test/x.png'],
    reference_urls:[cdn+'p.png',cdn+'a.jpg?key=secret',cdn+'a b.jpg'],
    detail_json:{
      stage_updates:{sketch:'2026-11-21',cad:'2026-02-30'},
      galleries:{flat_design:[cdn+'a.jpg',cdn+'a.jpg',cdn+'a.mp4'],private:[cdn+'internal.jpg']},
      payments:[{paid_at:'2026-12-01',amount:'3.21'},{paid_at:'2026-12-01',amount:'-2'}],
      shipment:{carrier:' Carrier ',tracking_number:'001',shipped_at:'bad'},
    },
  })
  assert.equal(row.source_key,'flow:new_products: #cd100 ')
  assert.equal(row.order_no,'CD100')
  assert.equal(row.title,'Custom jewelry')
  assert.equal(row.status,'Completed')
  assert.equal(row.total_cents,4020)
  assert.equal(row.paid_cents,-3)
  assert.equal(row.preview_url,cdn+'p.png')
  for (const flag of ['missing_title','negative_paid','invalid_media_url']) assert.ok(row.flags.has(flag))
  assert.deepEqual(row.detail_json,{
    current_stage:null,stage_updates:{sketch:'2026-11-21'},
    galleries:[{kind:'sketch',media:[{type:'image',url:cdn+'a.jpg'},{type:'video',url:cdn+'a.mp4'}]}],
    payments:[{paid_at:'2026-12-01',amount_cents:321}],
    shipment:{carrier:'Carrier',tracking_number:'001',shipped_at:null,estimated_delivery:null},
  })
  const bad = projectFlowProduct({...sample,product_no:'  #bad?  ',status:'Cancelled',total_price_amount:'-2',total_received_amount:'1.005'})
  assert.equal(bad.order_no,'#bad?')
  assert.equal(bad.status,'Cancelled')
  assert.equal(bad.detail_json.current_stage,null)
  assert.equal(bad.total_cents,null)
  assert.equal(bad.paid_cents,null)
  for (const flag of ['bad_order_no','invalid_paid','negative_total','no_preview_image']) assert.ok(bad.flags.has(flag))
  assert.ok(projectFlowProduct({...sample,total_price_amount:0}).flags.has('paid_gt_total'))
  assert.equal(projectFlowProduct({...sample,status:'In Production'}).detail_json.current_stage,'production')
  assert.equal(projectFlowProduct({...sample,status:'',product_stage:'物流阶段'}).detail_json.current_stage,'shipping')
})

test('migration is additive and repeatable, full import resolves every bucket and protects manual claims', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`CREATE TABLE customer(id text PRIMARY KEY,email text,has_account boolean,deleted_at timestamptz);
    INSERT INTO customer VALUES
    ('owner','buyer+tag@EXAMPLE.test',true,NULL),('removed','buyer+tag@example.test',false,now()),
    ('guest','guest@example.test',false,NULL),('dupe1','dupe@example.test',false,NULL),
    ('dupe2',' DUPE@example.test ',true,NULL),('other','shared@example.test',true,NULL)`)
  const customers = async () => (await db.query('SELECT * FROM customer ORDER BY id')).rows
  const original = await customers()
  const input: FlowProduct[] = [
    sample,example('B1','CUS2',null),example('B2','CUS3','not-yet@example.test'),
    example('GUEST','CUS4','guest@example.test'),example('B3','CUS5','not-an-email'),
    example('C2','CUS6','dupe@example.test'),example('C3','CUS7','one@example.test；two@example.test'),
    example('YP8',null,null),example('KFJ9',null,null),example('bad?','CUS10','buyer+tag@example.test.invalid'),
    example('C1','CUS11','shared@example.test'),example('C13','CUS12','SHARED@example.test / more@example.test'),
    {...example('C1SOURCE','CUS13','whole@example.test'),multi_cus_same_email:true},
    example('INVALID','malformed','other@example.test'),
    {...example('TEST_WEB_01','CUS0',null),product_name:'[Test] fixture'},
    example('TEST_WEB_KEEP','CUS14',null),{...example('KEEP','CUS15',null),product_name:'[Test]'},
  ]
  const dry = await importFlowStaging(db,input)
  assert.equal(dry.excluded_test,1)
  assert.equal(dry.total_input,17)
  assert.equal(dry.inserted+dry.updated,0)
  assert.equal(dry.audit_buckets.A1_LINKED.percent,6.25)
  assert.doesNotMatch(JSON.stringify(dry),/example\.test|CUS14|@|owner|Piece|cd100/i)
  assert.equal((await db.query<{present:string|null}>(`SELECT to_regclass('${table}') AS present`)).rows[0].present,null)
  for (let i=0; i<2; i++) {
    const m = new Migration20261223010000(null!,null!)
    await m.up()
    assert.equal(m.getQueries().length,6)
    for (const q of m.getQueries()) {
      assert.match(String(q),/^CREATE (TABLE|INDEX) IF NOT EXISTS /)
      await db.query(String(q))
    }
  }
  const directory = new Migration20261223051700(null!,null!)
  await directory.up()
  for (const sql of directory.getQueries()) await db.query(String(sql))
  const rollback = new Migration20261223010000(null!,null!)
  await rollback.down()
  assert.deepEqual(rollback.getQueries(),[])
  const first = await importFlowStaging(db,input,true)
  assert.equal(first.inserted,16)
  assert.equal(first.updated,0)
  assert.equal(first.issue_flags.sample_yp,1)
  assert.equal(first.issue_flags.dev_kfj,1)
  assert.deepEqual(first.audit_buckets,dry.audit_buckets)
  const selectRows = async () => Object.fromEntries((await db.query<Record<string,any>>(
    `SELECT * FROM ${table}`)).rows.map(r => [r.order_no,r]))
  const r = await selectRows()
  const expected: Record<string,string> = {
    CD100:'A1_LINKED',B1:'B1_NO_EMAIL',B2:'B2_NOT_IN_MEDUSA',GUEST:'B2_GUEST_ONLY',B3:'B3_BAD_EMAIL',
    C1:'C1_MULTI_CUS',C13:'C1_MULTI_CUS',C1SOURCE:'C1_MULTI_CUS',INVALID:'C1_MULTI_CUS',C2:'C2_MULTI_MEDUSA',
    C3:'C3_MULTI_EMAIL',YP8:'NO_CUSTOMER_NO',KFJ9:'NO_CUSTOMER_NO','bad?':'BAD_ORDER_NO',
    TEST_WEB_KEEP:'B1_NO_EMAIL',KEEP:'B1_NO_EMAIL',
  }
  assert.deepEqual(Object.keys(r).sort(),Object.keys(expected).sort())
  for (const [key,bucket] of Object.entries(expected)) {
    assert.equal(r[key].audit_bucket,bucket)
    assert.match(r[key].id,/^FS_[0-9A-F]{32}$/)
    const hold = bucket.startsWith('C') || bucket === 'BAD_ORDER_NO'
    assert.equal(r[key].link_source,key === 'CD100' ? 'auto_email' : hold ? 'hold' : 'unlinked')
    assert.equal(r[key].linked_customer_id,key === 'CD100' ? 'owner' : null)
  }
  assert.equal(r.CD100.flow_email_normalized,'buyer+tag@example.test')
  for (const k of ['C3','C13','B1','B3']) assert.equal(r[k].flow_email_normalized,null)
  assert.ok(r.C13.issue_flags.includes('multi_email_in_field'))
  assert.ok(r.C13.issue_flags.includes('multi_cus_same_email'))
  await db.query(`UPDATE ${table} SET link_source='admin_manual',linked_customer_id='manual',title='Locked' WHERE order_no='B2'`)
  const replay = await importFlowStaging(db,input,true)
  assert.deepEqual([replay.inserted,replay.updated,replay.skipped_protected_or_stale],[0,15,1])
  const after = await selectRows()
  assert.equal(after.CD100.id,r.CD100.id)
  assert.deepEqual(after.CD100.created_at,r.CD100.created_at)
  assert.equal(after.B2.title,'Locked')
  assert.equal(after.B2.linked_customer_id,'manual')
  assert.equal(after.B2.link_source,'admin_manual')
  assert.equal(after.B2.id,r.B2.id)
  const older = await importFlowStaging(db,[{...sample,source_updated_at:'2020-01-01',status:'Earlier'}],true)
  assert.equal(older.skipped_protected_or_stale,1)
  assert.equal((await selectRows()).CD100.status,'Completed')
  await assert.rejects(importFlowStaging(db,[sample,sample],true), /duplicate source key/)
  assert.deepEqual(await customers(),original)
})

test('global collision detection spans two 500-row batches, including changes to the same CUS', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`CREATE TABLE customer(id text,email text,has_account boolean,deleted_at timestamptz)`)
  const m = new Migration20261223010000(null!,null!)
  await m.up()
  for (const sql of m.getQueries()) await db.query(String(sql))
  const directory = new Migration20261223051700(null!,null!)
  await directory.up()
  for (const sql of directory.getQueries()) await db.query(String(sql))
  const rows = Array.from({length:501},(_,i) => example('CD'+i,'CUS'+i,null))
  rows[0].email = rows[500].email = 'split@example.test'
  rows[1].email = 'mixed@example.test'
  rows[2].customer_no = rows[1].customer_no
  const transactions: string[] = []
  const result = await importFlowStaging({query:(sql,params) => {
    if (['BEGIN','COMMIT','ROLLBACK'].includes(sql)) transactions.push(sql)
    return db.query(sql,params)
  }},rows,true)
  assert.deepEqual(transactions,['BEGIN','COMMIT','BEGIN','COMMIT'])
  assert.equal(result.inserted,501)
  assert.equal(result.audit_buckets.C1_MULTI_CUS.count,2)
  assert.equal(result.audit_buckets.C3_MULTI_EMAIL.count,2)
  assert.equal((await db.query<{n:number}>(`SELECT count(*)::int n FROM ${table} WHERE link_source='hold'`)).rows[0].n,4)
})

test('export paginates read-only, publishes 0600 only on success and refuses truncated or drifting snapshots',async t => {
  const dir = await mkdtemp(join(tmpdir(),'flow-export-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const path = join(dir,'snapshot.ndjson')
  const page = Array.from({length:501},(_,i) => ({
    total:501,watermark:'v1',product:{...sample,product_no:'CD'+i,multi_cus_same_email:false,
      preview_urls:[cdn+'private.png?signature=private'],detail_json:{galleries:{internal:['private']}}},
  }))
  let calls = 0
  const result = await exportSnapshot(path,async sql => {
    assert.equal(sql,flowPageSql(calls*500))
    assert.match(sql,/^SELECT /)
    // Customer-visible translations include "Create Shipment" and "Update Tracking Number".
    assert.doesNotMatch(sql.replace(/'(?:''|[^'])*'/g,''),/\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|COPY)\b/i)
    return calls++ ? page.slice(500) : page.slice(0,500)
  })
  assert.deepEqual(result,{exported:501})
  assert.equal((await stat(path)).mode & 0o777,0o600)
  const content = await readFile(path,'utf8')
  assert.doesNotMatch(content,/private|signature|internal/)
  assert.equal(content.trimEnd().split('\n').length,501)
  assert.ok(projectFlowProduct(JSON.parse(content.split('\n')[0])).flags.has('invalid_media_url'))
  await assert.rejects(exportSnapshot(path+'2',async () => page.slice(0,1)),/Incomplete/)
  await assert.rejects(exportSnapshot(path+'3',async sql => sql.includes('OFFSET 500')
    ? [{...page[500],watermark:'v2'}] : page.slice(0,500)),/changed/)
  await assert.rejects(exportSnapshot(path,async () => [{...page[0],total:1}]),{code:'EEXIST'})
  const stop = new AbortController()
  await assert.rejects(exportSnapshot(path+'4',async sql => {
    if (sql.includes('OFFSET 500')) stop.abort()
    return page.slice(0,500)
  },stop.signal),{name:'AbortError'})
  assert.deepEqual(await readdir(dir),['snapshot.ndjson'])
})

test('Biz SQL runs read-only against Flow-shaped relations and includes owners without products', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    CREATE TABLE new_products(product_no text PRIMARY KEY, updated_at timestamp DEFAULT now());
    CREATE TABLE new_customers(customer_no text, email text, updated_at timestamp DEFAULT now());
    CREATE VIEW active_customers AS SELECT * FROM new_customers;
    CREATE TABLE new_products_with_work_fields(product_no text,product_name text,customer_no text,
      product_stage text,current_stage_status text,total_price_amount numeric,total_received_amount numeric,
      preview_image_raw text,reference_media_raw text,shipping_company text,tracking_no text,
      shipped_at_raw text,logistics_estimated_arrival text,product_type text);
    CREATE TABLE new_product_media(id int,product_no text,category text,url varchar);
    CREATE TABLE new_product_all_status(product_stage text,current_stage_status text,is_active boolean,
      english_label text,sort_order int,option_id int);
    CREATE TABLE new_product_after_sale_status_cache(product_no text,record_count int,after_sale_current_status text);
    CREATE TABLE new_storefront_order_extras(product_no text,customer_no text,published_media jsonb);
    CREATE TABLE new_product_status_change(product_no text,product_stage text,previous_product_stage text,
      current_stage_status text,previous_current_stage_status text,source text,status text,requested_at timestamp);
    CREATE TABLE new_product_payment_detail_allocations(product_no text,payment_id int,allocation_id int,allocated_amount numeric);
    CREATE TABLE new_payments(payment_id int,customer_no text,currency text,source_status text,paid_at timestamp);
    INSERT INTO new_products(product_no) VALUES ('CD1'),('CD2'),('CD3');
    INSERT INTO new_customers(customer_no,email) VALUES ('CUS1','a@example.test'),('other','b@example.test;A@example.test');
    INSERT INTO new_products_with_work_fields VALUES
      ('CD1','One','CUS1','完成阶段',NULL,100.50,-1.50,'[]','[{"url":"https://img.365d4u.cn/ref.jpg"}]'),
      ('CD2','Two',NULL,'完成阶段',NULL,NULL,NULL,'invalid','[]'),
      ('CD3','Three',NULL,'阶段','状态',NULL,NULL,NULL,NULL);
    UPDATE new_products_with_work_fields SET product_type='G2' WHERE product_no='CD1';
    INSERT INTO new_product_all_status VALUES ('完成阶段','',true,'Completed',0,1);
    INSERT INTO new_product_after_sale_status_cache VALUES ('CD2',1,'售后反馈');
    INSERT INTO new_product_status_change VALUES ('CD1','首稿阶段',NULL,NULL,NULL,'new_products_trigger',NULL,'2026-05-01');
    INSERT INTO new_product_payment_detail_allocations VALUES ('CD1',1,1,10),('CD1',2,2,11);
    INSERT INTO new_payments VALUES (1,'CUS1','USD','已确认','2026-05-03'),(2,'CUS2','USD','已确认','2026-05-01');
    BEGIN READ ONLY;`)
  const {rows} = await db.query<{product:FlowProduct,total:number}>(flowPageSql(0))
  await db.query('ROLLBACK')
  assert.equal(rows.length,3)
  assert.equal(rows[0].total,3)
  assert.equal(rows[0].product.multi_cus_same_email,true)
  assert.deepEqual(rows.map(r => r.product.status),['Completed','After-Sales Feedback','阶段-状态'])
  const first = projectFlowProduct(rows[0].product)
  assert.equal(first.classification.product_type,'G2')
  assert.equal(first.classification.fulfillment_mode,'bespoke')
  assert.equal(first.paid_cents,-150)
  assert.equal(first.preview_url,cdn+'ref.jpg')
  assert.deepEqual(first.detail_json.stage_updates,{sketch:'2026-05-01'})
  assert.deepEqual(first.detail_json.payments,[{amount_cents:1000,paid_at:'2026-05-03'}])
})

test('G codes override conflicting history, empty preserves legacy review, unknown stays pending',()=>{
  const input={...sample,custom_type:'库存品',compat:{custom_type:'定制品'}}
  for (const product_type of ['g0',' G1 ','G2','G3',' gx ']) {
    const c=projectFlowProduct({...input,product_type}).classification
    assert.equal(c.product_type,product_type.trim().toUpperCase())
    assert.equal(c.fulfillment_mode,['g0',' G1 '].includes(product_type)?'standard':'bespoke')
    assert.equal(c.pending,false)
  }
  for (const product_type of [null,'','  ']) {
    assert.equal(projectFlowProduct({...input,product_type}).classification.pending,true)
    assert.equal(projectFlowProduct({...input,product_type,custom_type:null}).classification.fulfillment_mode,'bespoke')
  }
  const unknown=projectFlowProduct({...sample,custom_type:'定制品',product_type:'G4'}).classification
  assert.equal(unknown.pending,true)
  assert.equal(unknown.fulfillment_mode,null)
})
