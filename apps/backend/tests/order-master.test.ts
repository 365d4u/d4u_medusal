import assert from 'node:assert/strict'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { database } from '../src/modules/payment-shared/security'
import { accountDatabase } from '../src/modules/customer-account/database'
import { mergeCustomerProfiles } from '../src/modules/customer-account/customer-master'
import { Migration20261223052301 } from '../src/modules/customer-account/migrations/Migration20261223052301'
import { Migration20261223052302 } from '../src/modules/customer-account/migrations/Migration20261223052302'
import { allocateNextOrderNo, calculateProductPaidRatioBps as ratio, createUnifiedOrder,
  getUnifiedOrderDetail, listUnifiedOrders, updateUnifiedOrderMilestones, updateUnifiedOrderPricing } from '../src/modules/customer-account/order-master'
import { backfillOrderMaster } from '../src/scripts/backfill-order-master'
import { allowsStaffRequest } from '../src/lib/staff-access'
import { redactWooUrl } from '../src/lib/woocommerce-logging'
import { masterRouter } from './master-iam-fixture'

const base = '/admin/unified-orders'
test('integer progress uses product only, including half points and overpayment',()=>{
  assert.equal(ratio(10000,10000),10000)
  assert.equal(ratio(10500,10000),10500)
  assert.equal(ratio(1,20000),1)
  assert.equal(ratio(1,20001),0)
  assert.equal(ratio('450000000000000','9000000000000000001'),0)
  assert.equal(ratio(450000000000000n,9000000000000000000n),1)
  for (const total of [0,-1,null]) assert.equal(ratio(10,total),null)
  assert.throws(()=>ratio(Number.MAX_SAFE_INTEGER+1,100))
})

test('additive DDL only, exact IAM resource grants and redacted search',async()=>{
  for (const Migration of [Migration20261223052301,Migration20261223052302]) {
    const migration = new Migration(null!,null!)
    await migration.up()
    for (const sql of migration.getQueries())
      assert.match(String(sql),/^CREATE (?:UNIQUE )?(?:TABLE|INDEX) IF NOT EXISTS (?:public\.d4u_order|idx_d4u_order)/)
    const down = new Migration(null!,null!)
    await down.down()
    assert.deepEqual(down.getQueries(),[])
  }
  const grant = {enabled:true,super_admin:false,pages:['custom-orders'],create_invoices:false,manage_payment_limit:false}
  assert.ok(allowsStaffRequest(grant,'PATCH',base+'/id/pricing'))
  assert.ok(allowsStaffRequest({...grant,super_admin:true,pages:[]},'GET',base))
  assert.ok(!allowsStaffRequest(grant,'PATCH',base+'/id/other'))
  assert.equal(redactWooUrl(base+'?email=private@example.test'),base)
})

test('milestone payment gates enforce full settlement for delivery and explicit confirmation for under-threshold intermediate bespoke stages',async()=>{
  process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
  const baseOrder = {
    id:'ORD_GATE',order_no:'CD26DEC0001',legacy_order_no:null,customer_no:'CUS1',medusa_order_id:null,
    origin:'website_admin',fulfillment_mode:'bespoke',title:'Custom Ring',status:'active',preview_url:null,
    currency_code:'usd',minor_digits:2,product_total_cents:'120000',shipping_fee_cents:'3000',
    adjustment_cents:'0',grand_total_cents:'123000',total_paid_cents:'42000',paid_ratio_bps:3500,
    current_stage:'cad',is_test:false,version:2,created_at:'2026-12-23T00:00:00Z',updated_at:'2026-12-23T00:00:00Z',
    threshold_policy_code:'policy_b_default',threshold_policy_snapshot_json:null,custom_stage_thresholds_json:null,
    sketch_at:null,cad_at:null,production_at:null,ready_at:null,shipping_at:null,delivered_at:null,
    spec_json:null,shipping_carrier:null,tracking_number:null,tracking_url:null,
  }
  const makeWork = (orderOverrides:Record<string,unknown>={})=>{
    const current = {...baseOrder,...orderOverrides}
    const queries:string[] = []
    const work = {
      transaction: async <T>(fn:(db:{query:(sql:string,params?:unknown[])=>Promise<{rows:unknown[]}>})=>Promise<T>)=>fn({
        query: async (sql:string,params?:unknown[])=>{
          queries.push(sql)
          if (sql.includes('FROM public.d4u_order WHERE')) return {rows:[current]}
          if (sql.includes('FROM d4u_order WHERE id=$1')) return {rows:[{basis:null,pending:null,customer_no:current.customer_no}]}
          if (sql.includes('FROM d4u_order_payment_link')) return {rows:[]}
          if (sql.startsWith('UPDATE public.d4u_order SET')) {
            assert.equal(sql.includes('confirm_under_threshold'),false)
            return {rows:[{...current,version:current.version+1,current_stage:params?.[1]??current.current_stage}]}
          }
          return {rows:[]}
        },
      }),
    }
    return {work: work as unknown as Parameters<typeof updateUnifiedOrderMilestones>[0], queries}
  }

  // 1) Intermediate bespoke stage under threshold (production needs $700, paid $420) rejects without explicit confirm
  await assert.rejects(
    updateUnifiedOrderMilestones(makeWork().work,{id:'ORD_GATE',version:2,current_stage:'production',status:'active'}),
    (err:any)=>{
      assert.equal(err.status,409)
      assert.equal(err.code,'STAGE_THRESHOLD_CONFIRMATION_REQUIRED')
      assert.equal(err.details?.threshold_cents,'70000')
      assert.equal(err.details?.shortfall_cents,'28000')
      return true
    }
  )

  // 2) Intermediate bespoke stage under threshold SUCCEEDS when confirm_under_threshold=true
  const overridden = await updateUnifiedOrderMilestones(makeWork().work,{
    id:'ORD_GATE',version:2,current_stage:'production',status:'active',confirm_under_threshold:true
  })
  assert.equal(overridden.version,3)

  // 3) Intermediate bespoke stage meeting threshold SUCCEEDS without confirm_under_threshold
  const met = await updateUnifiedOrderMilestones(makeWork({current_stage:null}).work,{
    id:'ORD_GATE',version:2,current_stage:'sketch',status:'active'
  })
  assert.equal(met.version,3)

  // 4) Delivery stage unpaid ALWAYS rejects 409 FULL_PAYMENT_REQUIRED even when confirm_under_threshold=true
  for (const stage of ['shipping','delivered'] as const) {
    await assert.rejects(
      updateUnifiedOrderMilestones(makeWork({total_paid_cents:'120000'}).work,{
        id:'ORD_GATE',version:2,current_stage:stage,status:stage==='shipping'?'shipped':'delivered',
        confirm_under_threshold:true
      }),
      (err:any)=>{
        assert.equal(err.status,409)
        assert.equal(err.code,'FULL_PAYMENT_REQUIRED')
        assert.equal(err.details?.shortfall_cents,'3000')
        return true
      }
    )
  }

  // 5) Delivery stage paid 100% including shipping SUCCEEDS
  const delivered = await updateUnifiedOrderMilestones(makeWork({total_paid_cents:'123000'}).work,{
    id:'ORD_GATE',version:2,current_stage:'shipping',status:'shipped',shipping_at:'2026-12-23T02:00:00Z'
  })
  assert.equal(delivered.version,3)

  for (const fields of [
    {fulfillment_mode:'standard',medusa_order_id:null},
    {fulfillment_mode:'standard',medusa_order_id:'historical',origin:'legacy_flow'},
    {fulfillment_mode:'bespoke',medusa_order_id:'custom-anchor'},
  ]) {
    const {work,queries}=makeWork({...fields,total_paid_cents:'123000'})
    await updateUnifiedOrderMilestones(work,{id:'ORD_GATE',version:2,current_stage:'shipping'},{scope:null!,actorId:'staff'})
    await updateUnifiedOrderMilestones(work,{id:'ORD_GATE',version:2,status:'cancelled'},{scope:null!,actorId:'staff'})
    assert.ok(!queries.some(sql=>sql.includes('FROM "order"')))
  }
})

test('listUnifiedOrders customer_profile_id filter uses exact same recursive merged-family rule as customer-profiles order_count',async()=>{
  const queries:Array<{sql:string,params:unknown[]|undefined}> = []
  const db = {
    query: async (sql:string,params?:unknown[])=>{
      queries.push({sql,params:params?[...params]:undefined})
      if (sql.includes('merged_into_customer_no = f.member_no')) {
        return {rows:[{member_nos:['CUS1','CUS2']}]}
      }
      if (sql.startsWith('SELECT count(*)::int AS count')) {
        return {rows:[{count:3}]}
      }
      return {rows:[{id:'ORD_1',order_no:'CD26DEC0001',customer_no:'CUS1'}]}
    },
  }
  const res = await listUnifiedOrders(db as any,{customer_profile_id:'cus2',limit:20,offset:0})
  assert.equal(res.count,3)
  assert.equal(res.orders.length,1)
  assert.equal(queries.length,3)
  assert.match(queries[0].sql,/status <> 'merged'/)
  assert.match(queries[0].sql,/merged_into_customer_no = f\.member_no/)
  assert.deepEqual(queries[0].params,['CUS2'])
  assert.match(queries[1].sql,/customer_no=ANY\(\$1::text\[\]\)/)
  assert.deepEqual(queries[1].params,[['CUS1','CUS2']])
})

// Run against an independent copy of an empty locally migrated PG17 cluster.
if (process.env.ORDER_MASTER_TEST_PG_DIR) test('PG17 unified orders',async t=>{
  process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
  const url = new URL(process.env.DATABASE_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(+url.port>10000 && !url.search && !url.password && url.pathname==='/orders_523')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const pg = database(url.href),db=accountDatabase(pg)
  t.after(()=>pg.end())
  const {rows:[info]} = await pg.query(`SELECT current_setting('data_directory') AS dir,
    current_setting('server_version_num')::int AS version,current_database() AS name,inet_server_port() AS port`)
  assert.equal(info.name,'orders_523')
  assert.equal(info.port,+url.port)
  assert.equal(Math.floor(info.version/10000),17)
  assert.equal(await realpath(info.dir),await realpath(process.env.ORDER_MASTER_TEST_PG_DIR!))
  const scalar = async (sql:string)=>(await pg.query(sql)).rows[0].n
  assert.equal(await scalar('SELECT count(*)::int AS n FROM customer'),0)
  const state = async ()=>(await pg.query(`SELECT
    (SELECT count(*)::int FROM d4u_order) AS orders,
    (SELECT count(*)::int FROM d4u_order_source) AS sources,
    (SELECT count(*)::int FROM d4u_order_stage_media) AS media,
    (SELECT sum(last_seq)::text FROM d4u_order_monthly_seq) AS seq,
    (SELECT count(*)::int FROM d4u_customer_auth_mail_outbox) AS mail,
    (SELECT count(*)::int FROM d4u_custom_outbox_event) AS events,
    (SELECT count(*)::int FROM d4u_tracking_outbox_event) AS tracking`)).rows[0]
  const fs = 'FS_'+'A'.repeat(32),orderId = 'ORD_'+fs.slice(3)
  const issue = (at:string)=>db.run(work=>work.transaction(tx=>allocateNextOrderNo(tx,new Date(at))))
  const sequences = async ()=>(await pg.query(`SELECT order_month,last_seq::text,updated_at,xmin::text AS revision
    FROM public.d4u_order_monthly_seq ORDER BY order_month`)).rows

  await t.test('all 12 Beijing months roll at 16:00 UTC and continue through UTC midnight',async()=>{
    const names = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')
    for (const [index,name] of names.entries()) {
      const start = Date.UTC(2025,index,1)
      const end = Date.UTC(2025,index+1,1)
      const prefix = 'CD25'+name
      assert.equal(await issue(new Date(start-8*3600000).toISOString()),prefix+'0001')
      assert.equal(await issue(new Date(start-1).toISOString()),prefix+'0002')
      assert.equal(await issue(new Date(start).toISOString()),prefix+'0003')
      assert.equal(await issue(new Date(end-8*3600000-1).toISOString()),prefix+'0004')
    }
    assert.equal(await issue('2025-12-31T16:00:00Z'),'CD26JAN0001')
  })

  const at = '2026-12-23T15:59:59Z'
  await t.test('48 concurrent allocations serialize on the same Beijing month',async()=>{
    const numbers = await Promise.all(Array.from({length:48},()=>issue(at)))
    assert.deepEqual(numbers.sort(),Array.from({length:48},(_,i)=>'CD26DEC'+String(i+1).padStart(4,'0')))
  })

  await t.test('first issue reserves soft-deleted numbers, aliases and exact bigint suffixes without legacy tables',async()=>{
    await db.run(work=>work.transaction(async tx=>{
      await tx.query('SAVEPOINT optional_modules')
      await tx.query(`ALTER TABLE public.d4u_custom_order RENAME TO absent_custom;
        ALTER TABLE public.d4u_flow_order_staging RENAME TO absent_flow;
        INSERT INTO d4u_order(id,order_no,legacy_order_no,origin,title,deleted_at)
          VALUES ('old1',' cd26jul0005 ','CD26JUL0079','legacy_flow','old',now()),
            ('old2','CD26JUL9000-extra','CD26JUL9','legacy_flow','old',NULL),
            ('old3','cd26oct9007199254740992',NULL,'legacy_flow','old',now())`)
      assert.equal(await allocateNextOrderNo(tx,new Date('2026-07-01T00:00:00Z')),'CD26JUL0080')
      assert.equal(await allocateNextOrderNo(tx,new Date('2026-10-01T00:00:00Z')),'CD26OCT9007199254740993')
      await tx.query('ROLLBACK TO SAVEPOINT optional_modules')
    }))
  })

  const input = {customer_no:'CUS1',title:'Private ring',fulfillment_mode:'standard' as const,product_id:'prod_ring',
    product_total_cents:10000,shipping_fee_cents:500}
  await pg.query(`INSERT INTO product(id,title,handle,status) VALUES ('prod_ring','Real ring','ring','published');
    INSERT INTO customer(id,email,has_account) VALUES ('native','buyer@example.test',true);
    INSERT INTO d4u_customer_profile(customer_no,source) VALUES ('CUS1','legacy_flow_migration'),('CUS2','legacy_flow_migration'),('CUS3','legacy_flow_migration');
    INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id)
      VALUES ('CID_'||repeat('C',32),'CUS1','buyer@example.test','native')`)
  // A late Flow snapshot raises an already initialized counter before CLI backfill.
  await pg.query(`INSERT INTO d4u_flow_order_staging(id,source_key,order_no,flow_product_no,status,audit_bucket)
    VALUES ('FS_'||repeat('B',32),'collision',' cd26dec0079 ','CD26DEC0005','old','B1_NO_EMAIL')`)
  t.mock.timers.enable({apis:['Date'],now:Date.parse(at)})
  const first = await db.run(work=>createUnifiedOrder(work,input))
  t.mock.timers.reset()
  await t.test('CD creation and atomic lineage, active root following an actual merge',async()=>{
    assert.match(first.id,/^ORD_[A-F0-9]{32}$/)
    assert.equal(first.order_no,'CD26DEC0080')
    await pg.query("UPDATE d4u_order_monthly_seq SET last_seq=9999 WHERE order_month='26DEC'")
    assert.equal(await issue('2026-12-31T15:59:59.999Z'),'CD26DEC10000')
    assert.equal(await issue('2026-12-31T16:00:00Z'),'CD27JAN0001')
    assert.equal(first.product_title,'Real ring')
    assert.equal(first.grand_total_cents,'10500')
    assert.equal(first.paid_ratio_bps,0)
    assert.equal(await scalar("SELECT count(*)::int AS n FROM d4u_order_source WHERE source_system='website' AND source_key=order_id"),1)
    await assert.rejects(db.run(work=>createUnifiedOrder(work,{...input,customer_no:'CUS0'})),{code:'CUSTOMER_NOT_ACTIVE'})
    await db.run(work=>mergeCustomerProfiles(work,{from_customer_no:'CUS1',to_customer_no:'CUS2',actor_id:'staff',
      request_id:'merge',from_version:1,to_version:1,reason:'verified'}))
  })

  await pg.query(`INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,order_no,flow_cus_id,
      title,status,audit_bucket,total_cents,paid_cents,detail_json)
    VALUES ('FS_'||repeat('A',32),'first','PIECE1','CT-old','CUS1','Private ring','old','A1_LINKED',10000,10000,
      '{"current_stage":"production","stage_updates":{"sketch":"2026-01-01","cad":"2026-02-02","production":"2026-03-03",
        "ready":"2026-04-04","shipping":"2026-05-05","delivered":"2026-06-06"},"payments":[{"private":"secret"}]}'),
      ('FS_'||repeat('D',32),'second','PIECE2','CT-old','CUS3','Other','old','A1_LINKED',NULL,NULL,'{}'),
      ('FS_'||repeat('E',32),'test','TEST_WEB_TEST','TEST_WEB_TEST',NULL,'[Test] sample','old','C1_MULTI_CUS',NULL,NULL,'{}');
    INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,order_no,status,audit_bucket)
      SELECT 'FS_'||upper(md5(n::text)),'row'||n,'CO'||n,'CO'||n,'old','NO_CUSTOMER_NO' FROM generate_series(1,39971) n;
    UPDATE d4u_flow_order_staging SET detail_json=jsonb_set(detail_json,'{stage_updates}',
      coalesce(detail_json->'stage_updates','{}')||'{"classification":{"pending":false,"fulfillment_mode":"bespoke"}}'::jsonb);
    UPDATE d4u_flow_order_staging SET flow_product_no=' cd28jul0000079 ',order_no='CD28JUL5' WHERE source_key='row1';
    UPDATE d4u_flow_order_staging SET order_no='CD28AUG42',flow_product_no='CD28BAD9999' WHERE source_key='row2';
    INSERT INTO d4u_custom_order(id,order_no,customer_id,customer_email,title,product_id,variant_id,sku,product_classification,
      product_total_cents,shipping_fee_cents,paid_total_cents,refunded_total_cents,threshold_policy_code,
      threshold_policy_snapshot_json,spec_json,staff_id,stage_started,current_stage)
      VALUES ('co_old','CO-old','native','buyer@example.test','Private ring','p','v','sku','ring',
        10000,500,11000,1000,'policy','{}','{}','staff',true,3);
    INSERT INTO public."order"(id,display_id,currency_code) VALUES ('bound',500,'usd');
    UPDATE d4u_custom_order SET medusa_order_id='bound' WHERE id='co_old';
    INSERT INTO d4u_flow_order_stage_media(id,staging_id,flow_product_no,source_report_id,gallery_kind,media_type,
      media_url,sort_order,is_visible,snapshot_at)
      SELECT 'media'||n,CASE WHEN n<3 THEN 'FS_'||repeat('A',32) END,
        CASE WHEN n<3 THEN 'PIECE1' ELSE 'CT-OLD' END,'report'||n,'cad','image',
        'https://img.3654u.top/ring.jpg',n,n<>2,now() FROM generate_series(1,3) n`)

  await t.test('custom numbers are reserved before import, even after soft deletion',async()=>{
    await db.run(work=>work.transaction(async tx=>{
      await tx.query('SAVEPOINT historical_custom')
      await tx.query("UPDATE d4u_custom_order SET order_no=' cd26sep10123 ',deleted_at=now() WHERE id='co_old'")
      assert.equal(await allocateNextOrderNo(tx,new Date('2026-09-01T00:00:00Z')),'CD26SEP10124')
      await tx.query('ROLLBACK TO SAVEPOINT historical_custom')
    }))
  })

  const cli = async (...args:string[])=>{
    const result = await promisify(execFile)(process.execPath,['-r','ts-node/register','src/scripts/backfill-order-master.ts',...args])
    assert.doesNotMatch(result.stdout+result.stderr,/example|buyer|secret|Private|CUS|CT-old|media_url|CO-old|ORD_|FS_|report1/)
    return JSON.parse(result.stdout)
  }
  await t.test('39,975 pieces, duplicate numbers, custom net receipts, dry run and byte-stable replay',async()=>{
    await pg.query("INSERT INTO d4u_order_monthly_seq(order_month,last_seq) VALUES ('28AUG',3)")
    const before = await state()
    const initialSeq = await sequences()
    assert.equal((await cli()).mode,'dry-run')
    assert.equal((await backfillOrderMaster(['--dry-run'])).flow.unmapped,39975)
    assert.deepEqual(await state(),before)
    assert.deepEqual(await sequences(),initialSeq)
    const applied = await cli('--apply')
    assert.deepEqual([applied.flow.inserted,applied.custom.inserted,applied.media.inserted],[39975,1,3])
    const calibrated = await sequences()
    assert.deepEqual(calibrated.filter(r=>r.order_month.startsWith('28')).map(r=>[r.order_month,r.last_seq]),
      [['28AUG','42'],['28JUL','79']])
    assert.deepEqual(calibrated.filter(r=>!r.order_month.startsWith('28')),
      initialSeq.filter(r=>r.order_month!=='28AUG'))
    assert.deepEqual(await state(),{orders:39977,sources:39977,media:3,seq:String(BigInt(before.seq)+79n+42n-3n),mail:0,events:0,tracking:0})
    const changed = async ()=>scalar(`SELECT sum(n) AS n FROM (
      SELECT sum(xmin::text::bigint) n FROM d4u_order UNION ALL SELECT sum(xmin::text::bigint) FROM d4u_order_source
      UNION ALL SELECT sum(xmin::text::bigint) FROM d4u_order_stage_media) snapshots`)
    const version = await changed()
    const replay = await cli('--apply')
    for (const key of ['flow','custom','media']) assert.deepEqual([replay[key].inserted,replay[key].updated],[0,0])
    assert.equal(await changed(),version)
    assert.deepEqual(await sequences(),calibrated)
    assert.equal(await scalar("SELECT count(*)::int n FROM d4u_order WHERE is_test AND customer_no IS NULL"),1)
    assert.equal(await scalar("SELECT count(*)::int n FROM d4u_order WHERE origin='legacy_flow' AND order_no<>legacy_order_no"),0)
    assert.equal(await scalar("SELECT order_no n FROM d4u_order WHERE upper(btrim(order_no))='CD26DEC0079'"),' cd26dec0079 ')
    const detail = await getUnifiedOrderDetail(pg,orderId)
    assert.deepEqual(detail.stage_media.map(m=>m.sort_order),[1])
    assert.equal(await scalar("SELECT order_no n FROM d4u_order_stage_media WHERE source_report_id='report1'"),'CT-old')
    assert.equal(detail.customer_no,'CUS2')
    assert.ok(detail.sketch_at && detail.cad_at && detail.production_at && detail.ready_at && detail.shipping_at && detail.delivered_at)
    assert.doesNotMatch(JSON.stringify(detail),/secret|detail_json/)
    assert.equal(await scalar("SELECT detail_json #>> '{payments,0,private}' n FROM d4u_order WHERE order_no='CT-old' AND customer_no='CUS2'"),'secret')
    const old = await getUnifiedOrderDetail(pg,'co_old')
    assert.deepEqual([old.order_no,old.current_stage,old.customer_no,old.total_paid_cents,old.paid_ratio_bps],
      ['CO-old','production','CUS2','10000',10000])
    for (const filter of [{customer_no:'CUS1'},{customer_no:'CUS2'},{email:'BUYER@example.test'}])
      assert.equal((await listUnifiedOrders(pg,filter)).count,3)
    assert.equal((await listUnifiedOrders(pg,{legacy_order_no:'ct-old'})).count,2)
    assert.equal((await listUnifiedOrders(pg,{order_no:'ct-old',limit:1,offset:1})).orders.length,1)
    assert.equal(await scalar("SELECT count(*)::int n FROM d4u_order_stage_media WHERE order_id IS NULL"),1)
  })

  await t.test('full shipment gate, overpayment, no relock and concurrent optimistic edits',async()=>{
    const id = 'co_old',version = 1
    for (const patch of [{shipping_at:'2026-12-23T01:00:00Z'},{tracking_number:'DHL'},{status:'completed' as const},
      {current_stage:'shipping' as const}])
      await assert.rejects(db.run(w=>updateUnifiedOrderMilestones(w,{id,version,...patch})),{code:'FULL_PAYMENT_REQUIRED'})
    const revise = ()=>db.run(w=>updateUnifiedOrderPricing(w,{id,version,product_total_cents:20000,actor_id:'staff'}))
    const race = await Promise.allSettled([revise(),revise()])
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
    const order = await getUnifiedOrderDetail(pg,id)
    assert.deepEqual([order.version,order.current_stage,order.paid_ratio_bps],[2,'production',5000])
    await pg.query('UPDATE d4u_order SET total_paid_cents=21000 WHERE id=$1',[id])
    assert.equal((await getUnifiedOrderDetail(pg,id)).paid_ratio_bps,10500)
    const shipped = await db.run(w=>updateUnifiedOrderMilestones(w,{id,version:2,current_stage:'shipping',
      shipping_at:'2026-12-23T02:00:00Z',status:'shipped',shipping_carrier:'DHL',tracking_number:'ab'}))
    assert.equal(shipped.tracking_number,'ab')
    assert.ok(shipped.shipping_at)
    assert.equal((await backfillOrderMaster(['--apply'])).custom.inserted,0)
    assert.equal((await getUnifiedOrderDetail(pg,id)).version,3)
  })

  await t.test('native checkout preserves numbers, resolves identities, reads the current version and replays cleanly',async()=>{
    await pg.query(`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized)
        VALUES ('CID_'||repeat('D',32),'CUS3','other@example.test');
      INSERT INTO public."order"(id,display_id,currency_code,version,customer_id,email)
        VALUES ('native-one',501,'USD',2,'native','other@example.test'),
          ('native-two',502,'jpy',1,NULL,' BUYER@EXAMPLE.TEST '),
          ('orphan',503,'usd',1,NULL,'unknown@example.test'),
          ('missing',504,'usd',1,NULL,NULL);
      INSERT INTO public."order"(id,display_id,currency_code,email)
        SELECT 'extra-'||n,600+n,'usd','buyer@example.test' FROM generate_series(1,32) n;
      INSERT INTO public."order"(id,display_id,currency_code,is_draft_order,status,metadata,deleted_at)
        VALUES ('draft',511,'usd',false,'draft',NULL,NULL),
          ('canceled-draft',512,'usd',true,'canceled',NULL,NULL),
          ('removed',513,'usd',false,'pending',NULL,now()),
          ('tagged',514,'usd',false,'pending','{"order_kind":"custom_bespoke"}',NULL),
          ('invoice',515,'usd',false,'pending','{"is_invoice":true}',NULL),
          ('invoice-link',516,'usd',false,'pending',NULL,NULL);
      INSERT INTO d4u_content_record(id,key,payload) VALUES ('bill','invoice:516','{"order_id":"invoice-link"}');
      INSERT INTO order_summary(id,order_id,version,totals,deleted_at) VALUES
        ('extreme','extra-1',1,'{"current_order_total":"0.01","transaction_total":99999999}',NULL),
        ('old','native-one',1,'{"current_order_total":999}',NULL),
        ('removed','native-one',2,'{"current_order_total":777}',now()),
        ('current','native-one',2,'{"current_order_total":"105.29","paid_total":"110.29","refunded_total":10}',NULL),
        ('yen','native-two',1,'{"current_order_total":1020,"shipping_total":20,"transaction_total":1001}',NULL),
        ('huge','orphan',1,'{"current_order_total":90071992547409.93,"transaction_total":"invalid"}',NULL),
        ('stale','missing',2,'{"current_order_total":"15.00"}',NULL);
      INSERT INTO order_line_item(id,title,unit_price,raw_unit_price) VALUES
        ('a','Stale',1,'{}'),('b','Private ring',1,'{}'),('c','Chain',1,'{}');
      INSERT INTO order_item(id,order_id,version,item_id,quantity,raw_quantity,fulfilled_quantity,
        shipped_quantity,return_requested_quantity,return_received_quantity,return_dismissed_quantity,written_off_quantity)
        SELECT id,'native-one',CASE WHEN id='a' THEN 1 ELSE 2 END,id,CASE WHEN id='c' THEN 2 ELSE 1 END,
          '{}',0,0,0,0,0,0 FROM order_line_item WHERE id IN ('a','b','c');
      INSERT INTO order_shipping_method(id,name,amount,raw_amount) VALUES ('method','Delivery',6,'{}');
      INSERT INTO order_shipping(id,order_id,version,shipping_method_id) VALUES
        ('ship-old','native-one',1,'method'),('ship','native-one',2,'method');
      INSERT INTO order_shipping_method_adjustment(id,shipping_method_id,version,amount,raw_amount)
        VALUES ('discount','method',2,1,'{}')`)
    const before = await state()
    const plan = {scanned:36,unmapped:2,inserted:0,updated:0}
    assert.deepEqual((await cli()).native,plan)
    assert.deepEqual(await state(),before)
    assert.deepEqual((await cli('--apply')).native,{...plan,inserted:36})
    const after = {...before,orders:before.orders+36,sources:before.sources+36}
    assert.deepEqual(await state(),after)
    const rows = async ()=>(await pg.query(`SELECT o.*,o.xmin::text AS revision,s.xmin::text AS source_revision
      FROM d4u_order o JOIN d4u_order_source s ON s.order_id=o.id
      WHERE s.source_system='medusa_native' AND s.source_key=o.medusa_order_id
        AND o.origin='website_checkout' AND o.fulfillment_mode='standard' ORDER BY s.source_key`)).rows
    const migrated = await rows()
    assert.equal(migrated.length,36)
    const extreme = migrated.find(r=>r.medusa_order_id==='extra-1')!
    assert.deepEqual([extreme.grand_total_cents,extreme.total_paid_cents,extreme.paid_ratio_bps],['1','9999999900',null])
    const current = migrated.find(r=>r.medusa_order_id==='native-one')!
    assert.equal(current.status,'active')
    assert.deepEqual([current.customer_no,current.order_no,current.legacy_order_no,current.title,current.currency_code,
      current.product_total_cents,current.shipping_fee_cents,current.grand_total_cents,current.total_paid_cents,
      current.paid_ratio_bps],['CUS2','#501','#501','Private ring +2','usd','10029','500','10529','10029',10000])
    const yen = migrated.find(r=>r.medusa_order_id==='native-two')!
    assert.deepEqual([yen.customer_no,yen.title,yen.minor_digits,yen.product_total_cents,yen.total_paid_cents],
      ['CUS2','Order #502',0,'1000','1001'])
    const orphan = migrated.find(r=>r.medusa_order_id==='orphan')!
    assert.deepEqual([orphan.customer_no,orphan.grand_total_cents,orphan.total_paid_cents],[null,'9007199254740993','0'])
    const missing = migrated.find(r=>r.medusa_order_id==='missing')!
    assert.deepEqual([missing.grand_total_cents,missing.product_total_cents,missing.paid_ratio_bps],[null,null,null])
    assert.equal(await scalar("SELECT count(*)::int n FROM d4u_order WHERE medusa_order_id='bound' AND id='co_old'"),1)
    assert.equal((await listUnifiedOrders(pg,{customer_no:'CUS1',origin:'website_checkout'})).count,34)
    assert.deepEqual((await cli('--apply')).native,plan)
    assert.deepEqual(await rows(),migrated)
    assert.deepEqual(await state(),after)
  })

  await t.test('Medusa IAM HTTP, grants, no-store, version conflicts and authenticated Croper dual write',async t=>{
    const {api,origin} = await masterRouter(t,base)
    await api('',401,undefined,false)
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{customers}'")
    await api('',403)
    await api('',403,input)
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{orders}'")
    assert.equal((await api('',400,{...input,product_id:null})).code,'PRODUCT_REQUIRED')
    assert.equal((await api('',400,{...input,variant_id:'wrong'})).code,'INVALID_PRODUCT')
    const products=(await api('/products',200)).products
    assert.ok(products.some((p:any)=>p.product_id==='prod_ring'))
    assert.ok(products.every((p:any)=>p.product_handle!=='d4u-custom-jewelry-generic'))
    const generic=(await api('',201,{...input,product_id:null,fulfillment_mode:'bespoke',title:'Generic bespoke',customer_no:'CUS3'})).order
    assert.equal(generic.is_generic_custom_product,true)
    assert.equal(generic.product_handle,'d4u-custom-jewelry-generic')
    assert.ok(generic.variant_id)
    assert.equal((await api('',400,{...input,product_id:generic.product_id})).code,'INVALID_PRODUCT')
    await api('',400,{...input,total_paid_cents:10000})
    await api('',400,{...input,product_total_cents:Number.MAX_SAFE_INTEGER+1})
    await api('?limit=0',400)
    await api('',400,{...input,threshold_policy_code:'missing'})
    const {order} = await api('',201,{...input,product_total_cents:null,fulfillment_mode:'bespoke',
      threshold_policy_code:'policy_b_default'})
    assert.ok(order.threshold_policy_snapshot_json)
    assert.equal(order.product_id,'prod_ring')
    assert.equal(order.is_generic_custom_product,false)
    assert.deepEqual([order.customer_no,order.paid_ratio_bps,order.grand_total_cents],['CUS2',null,null])
    const path = '/'+order.id
    const patch = (suffix:string,status:number,body:unknown)=>api(path+'/'+suffix,status,body,true,'PATCH')
    delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
    delete process.env.FLOW_TRANSITION_READONLY_CUSTOM_ORDERS
    const denied='TRANSITION_MANAGED_BY_FLOW'
    assert.equal((await api('',403,{...input,fulfillment_mode:'bespoke'})).code,denied)
    assert.equal((await patch('pricing',403,{version:1,shipping_fee_cents:20})).code,denied)
    for (const change of [{status:'active'},{current_stage:'cad',confirm_under_threshold:true},{ready_at:'2026-12-23T01:00:00Z'}])
      assert.equal((await patch('milestones',403,{version:1,...change})).code,denied)
    assert.equal((await api(path,200)).order.version,1)
    await auditQueue.flush()
    assert.equal(await scalar(`SELECT count(*)::int n FROM d4u_staff_audit_log WHERE actor_id='staff-1'
      AND status_code=403 AND safe_summary_json->>'error_code'='TRANSITION_MANAGED_BY_FLOW'`),5)
    const logistics=await api('/'+generic.id+'/milestones',200,{version:1,shipping_carrier:'Local'},true,'PATCH')
    assert.equal(logistics.order.shipping_carrier,'Local')
    assert.equal((await api('',403,input)).code,denied)
    await assert.rejects(issue('2026-12-23T00:00:00Z'),{code:denied})
    const standard=(await api('/'+first.id,200)).order
    assert.equal((await api('/'+standard.id+'/pricing',200,{version:standard.version,shipping_fee_cents:20},true,'PATCH')).order.shipping_fee_cents,'20')
    assert.equal((await api('/'+standard.id+'/milestones',200,{version:standard.version+1,status:'active'},true,'PATCH')).order.status,'active')
    process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
    await patch('milestones',409,{version:1,current_stage:'delivered'})
    await patch('pricing',400,{version:1,shipping_fee_cents:100,actor_id:'spoof'})
    const priced = await patch('pricing',200,{version:1,product_total_cents:'9007199254740993'})
    assert.equal(priced.order.grand_total_cents,'9007199254741493')
    assert.equal((await patch('pricing',409,{version:1,shipping_fee_cents:20})).code,'ORDER_VERSION_CONFLICT')
    await patch('milestones',409,{version:1,current_stage:'cad'})
    assert.equal((await patch('milestones',409,{version:2,current_stage:'cad',cad_at:'2026-12-23T01:00:00Z'})).code,'STAGE_THRESHOLD_CONFIRMATION_REQUIRED')
    await patch('milestones',200,{version:2,current_stage:'cad',cad_at:'2026-12-23T01:00:00Z',confirm_under_threshold:true})
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{custom-orders}'")
    assert.equal((await api('?q=buyer%40example.test&status=draft&origin=website_admin&fulfillment_mode=bespoke',200)).count,1)
    assert.equal((await api(path,200)).order.current_stage,'cad')
    assert.equal(await scalar("SELECT detail_json #>> '{pricing_history,0,actor_id}' n FROM d4u_order WHERE origin='website_admin' AND version=3"),'staff-1')
    const token = process.env.CROPER_STAGE_MEDIA_SYNC_TOKEN = 'local-test-only'
    const post = async (body:object,status=200,key=token)=>{
      const response = await fetch(origin+'/internal/croper/stage-media/sync',{method:'POST',
        headers:{'content-type':'application/json','x-croper-sync-token':key},body:JSON.stringify(body)})
      assert.equal(response.status,status)
      return response.json()
    }
    const item = {product_no:order.order_no,source_report_id:'new',folder_type:'flat',media_type:'image',
      url:'https://img.3654u.top/new.jpg',snapshot_at:'2026-12-23T03:00:00Z'}
    await post({items:[item]},401,'wrong')
    assert.deepEqual(await post({items:[item]}),{ok:true,inserted:1,updated:0,hidden:0,unchanged:0,
      rejected_url:0,unlinked_pending_staging:1})
    assert.equal((await api(path,200)).order.stage_media.length,1)
    assert.equal((await post({hides:[{source_report_ids:['new']}]})).hidden,1)
    assert.equal((await post({items:[{...item,snapshot_at:'2099-01-01T00:00:00Z'}]})).unchanged,1)
    assert.equal((await api(path,200)).order.stage_media.length,0)
    assert.equal((await post({items:[{...item,source_report_id:'linked',product_no:'PIECE1'}]})).inserted,1)
    assert.equal((await api('/'+orderId,200)).order.stage_media.length,2)
    assert.equal(await scalar("SELECT order_no n FROM d4u_order_stage_media WHERE source_report_id='linked'"),'CT-old')
    await post({items:[{...item,source_report_id:'standard-flat',product_no:first.order_no}]})
    assert.equal(await scalar("SELECT order_id n FROM d4u_order_stage_media WHERE source_report_id='standard-flat'"),first.id)
    assert.equal((await api('/'+first.id,200)).order.stage_media[0].gallery_kind,'sketch')
    // An unambiguous live association must disappear when new evidence conflicts.
    const late = {...item,source_report_id:'late',product_no:generic.order_no}
    await post({items:[late]})
    assert.equal((await api('/'+generic.id,200)).order.stage_media.length,1)
    await pg.query(`INSERT INTO d4u_order(id,order_no,origin,title) VALUES ('duplicate',lower($1),'legacy_flow','second')`,
      [generic.order_no])
    assert.equal((await api('/'+generic.id,200)).order.stage_media.length,0)
    await pg.query(`INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,order_no,status,audit_bucket)
      VALUES ('FS_'||repeat('F',32),'pending','PENDING','CT-old','old','NO_CUSTOMER_NO');
      UPDATE d4u_flow_order_staging SET detail_json='{"stage_updates":{"classification":{"fulfillment_mode":"bespoke","pending":false}}}'
      WHERE source_key='pending'`)
    await post({items:[{...item,source_report_id:'pending',product_no:'PENDING'}]})
    const owner = () => scalar("SELECT order_id n FROM d4u_order_stage_media WHERE source_report_id='pending'")
    assert.equal(await owner(),null)
    const backfill = await backfillOrderMaster(['--apply'])
    assert.equal(backfill.flow.inserted,1)
    assert.equal(backfill.media.updated,2)
    assert.equal(await owner(),'ORD_'+'F'.repeat(32))
    assert.equal((await backfillOrderMaster(['--apply'])).media.updated,0)
    assert.equal(await scalar("SELECT count(*)::int n FROM d4u_order_stage_media WHERE source_report_id='new' AND is_visible"),0)
    await pg.query("ALTER TABLE d4u_order_stage_media ADD CONSTRAINT test_failure CHECK(source_report_id<>'rollback')")
    await post({items:[{...item,source_report_id:'rollback'}]},503)
    assert.equal(await scalar("SELECT count(*)::int n FROM d4u_flow_order_stage_media WHERE source_report_id='rollback'"),0)
    await assert.rejects(pg.query("UPDATE d4u_order_stage_media SET media_url='https://img.3654u.top.invalid/media.png'"))
    const before = await state()
    await pg.query("ALTER TABLE d4u_order_source ADD CONSTRAINT test_failure CHECK(source_system<>'website') NOT VALID")
    await api('',503,input)
    assert.deepEqual(await state(),before)
  })
  await t.test('repeated up and empty down retain numbers, maps, orders and media',async()=>{
    const before = await state()
    const counters = await sequences()
    for (const Migration of [Migration20261223052301,Migration20261223052302]) {
      for (const method of ['up','up','down'] as const) {
        const migration = new Migration(null!,null!)
        await migration[method]()
        for (const sql of migration.getQueries()) await pg.query(String(sql))
      }
    }
    assert.deepEqual(await sequences(),counters)
    assert.equal(await scalar("SELECT to_regclass('public.d4u_order_daily_seq') IS NOT NULL AS n"),true)
    assert.deepEqual(await state(),before)
    assert.deepEqual([before.mail,before.events,before.tracking],[0,0,0])
  })
})
