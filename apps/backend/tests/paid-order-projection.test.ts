import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { test } from 'node:test'
import { database } from '../src/modules/payment-shared/security'
import { projectPaidOrder } from '../src/modules/customer-account/paid-order-projection'
import { assertPaymentCurrent, paymentLinks } from '../src/modules/customer-account/order-payment-links'
import { flowClassification } from '../src/modules/customer-account/flow-order-staging-projection'
import { importFlowStaging } from '../src/modules/customer-account/flow-order-staging-import'
import { backfillOrderMaster } from '../src/scripts/backfill-order-master'
import { reconcileManifest } from '../src/scripts/reconcile-order-payment-links'
import { reconcilePaidOrders } from '../src/jobs/reconcile-paid-orders'
import { paymentBillDetail } from '../src/lib/payment-bills-detail'
import { paymentUrl } from '../src/lib/payment-bills-view'
import { invoiceSharePath } from '../src/lib/invoices'
import { Migration20261223052303 } from '../src/modules/customer-account/migrations/Migration20261223052303'
import { masterRouter } from './master-iam-fixture'

test('channel is independent of mode and ambiguous types require review',()=>{
  for (const custom_type of ['库存品','模板标品','模版标品','定制品','半定品','高定品']) {
    const r=flowClassification({product_no:'1',is_website_order_raw:'是',compat:{custom_type}})
    assert.equal(r.fulfillment_mode,['库存品','模板标品','模版标品'].includes(custom_type)?'standard':'bespoke')
    assert.equal(r.channel,'website')
  }
  assert.ok(flowClassification({product_no:'1',custom_type:'库存品',compat:{custom_type:'高定品'}}).pending)
  assert.ok(flowClassification({product_no:'1',custom_type:'unknown'}).pending)
})

test('only eligible invoice URLs change, old signed alias remains',t=>{
  const saved={...process.env}
  t.after(()=>{process.env=saved})
  process.env.STOREFRONT_URL='https://shop.example.test/'
  const bill={source:'medusa_invoice',status:'unpaid',risk:'clear',payload:{display_id:10,token:'a'.repeat(64)}}
  assert.match(paymentUrl(bill)!,/^https:\/\/shop.example.test\/pay\/inv_/)
  assert.match(invoiceSharePath(bill.payload),/^\/payit\//)
  for (const bad of [{source:'woo_legacy'},{status:'paid'},{risk:'review'},{info:{authorized:true}},{payload:{token:'x'}}])
    assert.equal(paymentUrl({...bill,...bad}),null)
})

// Use only a fresh template clone. No external provider or queue is configured.
if (process.env.PAID_ORDER_TEST_PG_DIR) test('PG17 payment projection',async t=>{
  const url=new URL(process.env.DATABASE_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(+url.port>10000 && !url.search && !url.password && url.pathname==='/paid_523')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const pg=database(process.env.DATABASE_URL!)
  t.after(()=>pg.end())
  const one=async(sql:string)=>(await pg.query(sql)).rows[0]
  const info=await one("SELECT current_setting('data_directory') dir,current_setting('server_version_num') ver")
  assert.equal(Math.floor(+info.ver/10000),17)
  assert.equal(await realpath(info.dir),await realpath(process.env.PAID_ORDER_TEST_PG_DIR!))
  assert.equal((await one('SELECT count(*) n FROM d4u_order')).n,'0')
  const ddl=new Migration20261223052303(null!,null!)
  await ddl.up()
  for (let i=0;i<2;i++) for (const sql of ddl.getQueries()) await pg.query(String(sql))
  // Optional operations audit relation read by the existing invoice report.
  await pg.query(`CREATE TABLE IF NOT EXISTS d4u_invoice_audit(invoice_number text,source text,operation text,
      provenance text,occurred_at timestamptz,before_value jsonb,after_value jsonb);
    INSERT INTO customer(id,email,has_account) VALUES ('buyer','buyer@example.test',true);
    INSERT INTO d4u_customer_profile(customer_no) VALUES ('CUS1'),('CUS2');
    INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,is_primary)
      VALUES ('CID_'||repeat('A',32),'CUS1','buyer@example.test','buyer',true)`)
  async function native(start:number,end:number,invoice=false,guest=false) {
    const series='generate_series('+start+','+end+') n'
    await pg.query(`INSERT INTO "order"(id,display_id,customer_id,email,currency_code,status,metadata)
      SELECT 'o'||n,n,${guest?'NULL':"'buyer'"},'payer@example.test','usd','pending',jsonb_build_object('is_invoice',${invoice}) FROM ${series};
      INSERT INTO order_summary(id,order_id,version,totals)
      SELECT 's'||n,'o'||n,1,'{"current_order_total":"100","shipping_total":"5"}' FROM ${series};
      INSERT INTO order_line_item(id,title,variant_sku,unit_price,raw_unit_price)
      SELECT 'li'||n||k,'Ring','sku'||k,47.50,'{}' FROM ${series},generate_series(1,2) k;
      INSERT INTO order_item(id,item_id,order_id,version,quantity,raw_quantity,fulfilled_quantity,shipped_quantity,
        return_requested_quantity,return_received_quantity,return_dismissed_quantity,written_off_quantity)
      SELECT 'it'||n||k,'li'||n||k,'o'||n,1,1,'{}',0,0,0,0,0,0 FROM ${series},generate_series(1,2) k;
      INSERT INTO payment_collection(id,currency_code,amount,raw_amount,captured_amount,status)
      SELECT 'pc'||n,'usd',100,'{}',100,'completed' FROM ${series};
      INSERT INTO order_payment_collection(id,order_id,payment_collection_id)
      SELECT 'l'||n,'o'||n,'pc'||n FROM ${series};
      INSERT INTO payment_session(id,provider_id,currency_code,amount,raw_amount,payment_collection_id)
      SELECT 'ps'||n,'ocean','usd',100,'{}','pc'||n FROM ${series};
      INSERT INTO payment(id,provider_id,currency_code,amount,raw_amount,payment_session_id,payment_collection_id,captured_at,data)
      SELECT 'p'||n,'ocean','usd',100,'{}','ps'||n,'pc'||n,now(),jsonb_build_object('ocean_payment_id','000Tx'||n) FROM ${series};
      INSERT INTO capture(id,payment_id,amount,raw_amount) SELECT 'cap'||n,'p'||n,100,'{}' FROM ${series};
      INSERT INTO d4u_payment_gateway_evidence(business_env,gateway_family,psp_transaction_id,target_type,target_ref,
        session_id,amount_minor,currency_code,allocation_status)
      SELECT 'test','ocean','000Tx'||n,${invoice?"'invoice','o'":"'storefront_checkout','pc'"}||n,'ps'||n,10000,'usd','allocated' FROM ${series}`)
    if (invoice) await pg.query(`INSERT INTO d4u_content_record(id,key,payload)
      SELECT 'inv'||n,'invoice:'||n,jsonb_build_object('order_id','o'||n,'owner_id',${guest?'NULL':"'buyer'"},
        'payment_collection_id','pc'||n,'display_id',n,'currency_code','usd','amount',100) FROM ${series}`)
  }
  await native(1,1)
  await t.test('late binding, concurrent hints, multi-SKU snapshot and isolated guests',async()=>{
    await pg.query("UPDATE payment_collection SET captured_amount=0 WHERE id='pc1'")
    assert.deepEqual(await projectPaidOrder('payment','p1'),{state:'waiting'})
    await pg.query("UPDATE payment_collection SET captured_amount=100 WHERE id='pc1'")
    await Promise.all([projectPaidOrder('payment','p1'),projectPaidOrder('order','o1')])
    const row=await one("SELECT * FROM d4u_order WHERE medusa_order_id='o1'")
    assert.match(row.order_no,/^CD\d\d[A-Z]{3}\d{4,}$/)
    assert.deepEqual([row.customer_no,row.legacy_order_no,row.spec_json.lines.length,row.product_total_cents,
      row.total_paid_cents,row.shipping_fee_cents],['CUS1','#1',2,'9500','10000','500'])
    await native(2,3,false,true)
    assert.equal((await reconcilePaidOrders()).review,0)
    const guests=(await pg.query("SELECT customer_no FROM d4u_order WHERE medusa_order_id IN ('o2','o3')")).rows
    assert.equal(new Set(guests.map(g=>g.customer_no)).size,2)
    assert.ok(guests.every(g=>g.customer_no && g.customer_no!=='CUS1'))
    assert.equal((await one('SELECT count(*) n FROM d4u_customer_identity')).n,'1')
  })
  await t.test('successful PayPal guard required, stale balances cannot authorize shipment',async()=>{
    await native(7,7)
    await pg.query(`UPDATE payment SET data='{"capture_id":"CAP7"}',provider_id='paypal' WHERE id='p7';
      UPDATE payment_session SET provider_id='paypal' WHERE id='ps7';
      UPDATE d4u_payment_gateway_evidence SET gateway_family='paypal',psp_transaction_id='CAP7' WHERE session_id='ps7'`)
    await projectPaidOrder('order','o7')
    const {id}=await one("SELECT id FROM d4u_order WHERE medusa_order_id='o7'")
    await assertPaymentCurrent(pg,id,'10000')
    await pg.query(`INSERT INTO refund(id,payment_id,amount,raw_amount,status) VALUES ('r7','p7',9,'{}','pending')`)
    await assert.rejects(assertPaymentCurrent(pg,id,'10000'),{status:409})
    assert.deepEqual(await projectPaidOrder('payment','p7'),{state:'waiting'})
    await pg.query(`UPDATE refund SET status='succeeded' WHERE id='r7';
      UPDATE payment_collection SET refunded_amount=9 WHERE id='pc7'`)
    await assert.rejects(projectPaidOrder('payment','p7'),{status:409})
    await pg.query(`INSERT INTO d4u_payment_refund_guard(business_env,request_key,capture_id,session_id,amount_minor,
      currency_code,status,psp_refund_id) VALUES ('test',encode(sha256(convert_to('r7','UTF8')),'hex'),
        'CAP7','ps7',900,'usd','succeeded','R7')`)
    await assert.rejects(assertPaymentCurrent(pg,id,'10000'),{status:409})
    await projectPaidOrder('payment','p7')
    await projectPaidOrder('payment','p7')
    assert.equal((await one("SELECT total_paid_cents n FROM d4u_order WHERE medusa_order_id='o7'")).n,'9100')
  })
  await native(4,4,true)
  await t.test('financial IAM, same-root split, version conflicts and immutable replay',async t=>{
    process.env.PAID_ORDER_PROJECTION_ENABLED='true'
    await projectPaidOrder('order','o4')
    const links=await paymentLinks(pg,{invoice:'o4'})
    assert.equal(links[0].target_kind,'unallocated')
    await pg.query(`INSERT INTO d4u_order(id,order_no,customer_no,origin,title,product_total_cents,grand_total_cents)
      VALUES ('a','CD26DEC1001','CUS1','website_admin','A',6000,6000),
        ('b','CD26DEC1002','CUS1','website_admin','B',4000,4000),('z','CD26DEC1003','CUS2','website_admin','Z',4000,4000)`)
    const {api}=await masterRouter(t,'/admin/unified-orders')
    const body={source:'medusa_invoice',ref:'4',reason:'reviewed',items:[
      {order_id:'a',version:1,amount_cents:'6000'},{order_id:'b',version:1,amount_cents:'3000'}]}
    const path='/payment-links/claim'
    await api(path,401,body,false)
    await api(path,403,body)
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{orders,invoices,custom_order.finance}'")
    const send=(key:string,status:number,input=body)=>api(path,status,input,true,'POST',{'idempotency-key':key})
    await send('wrong',409,{...body,items:[{order_id:'z',version:1,amount_cents:'1'}]})
    assert.deepEqual(await send('one',200),{claimed_cents:'9000'})
    await send('one',200)
    await send('one',409,{...body,reason:'changed'})
    const item={...body,items:[{order_id:'b',version:2,amount_cents:'100'}]}
    const attempts=await Promise.allSettled(['two','three'].map(key=>projectPaidOrder('invoice','4',{claim:{
      ...item,source:'medusa_invoice',key,actor:'staff-1'}})))
    assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1)
    assert.equal((attempts.find(a=>a.status==='rejected') as PromiseRejectedResult).reason.status,409)
    assert.equal((await api('/b',200)).order.payment_links.length,2)
    const detail=await paymentBillDetail({sources:['medusa_invoice'],grant:{enabled:true,super_admin:true,
      pages:[],create_invoices:true,manage_payment_limit:false}},{source:'medusa_invoice',ref:'4'})
    assert.equal(detail.claimable_cents,'900')
    assert.equal(detail.payment_links?.length,6)
    assert.doesNotMatch(JSON.stringify(detail.payment_links),/000Tx|actor_id|proof_ref|payer/)
    assert.equal((await one("SELECT sum(delta_cents) n FROM d4u_order_payment_link WHERE source_ref='p4'")).n,'10000')
  })
  await t.test('approved external refund has one negative allocation and no outbound request',async t=>{
    const fetch=t.mock.method(globalThis,'fetch',()=>{throw new Error('No gateway calls')})
    const f={business_env:'test',watermark:'fixture',payments:[],refunds:[{status:'succeeded',currency_code:'usd',
      gateway_family:'ocean',external_tx_id:'000Tx4',refund_id:'refund4',amount_cents:'800',actor_id:'reviewer',
      proof_ref:'proof4',occurred_at:'2026-12-23T10:00:00Z',items:[{target:'order:b',amount_cents:'800'}]}]}
    assert.equal((await reconcileManifest(f,true)).review,0)
    assert.equal((await reconcileManifest(f,true)).review,0)
    assert.equal((await one("SELECT total_paid_cents n FROM d4u_order WHERE id='b'")).n,'2300')
    assert.equal(fetch.mock.callCount(),0)
  })
  async function custom(start:number,end:number,card=false) {
    const series='generate_series('+start+','+end+') n'
    if (card) await pg.query(`INSERT INTO d4u_custom_payment_card(id,card_no,access_token,customer_id,customer_email,
      currency_code,items_json,total_amount_cents,raw_total_amount_cents,ocean_over_limit,created_by_staff_id,
      status,provider,provider_payment_id,paid_at,receipt_json)
      VALUES ('card','card-no','fixture','buyer','buyer@example.test','usd','[]',10000,'{}',false,'staff','paid',
        'ocean_card','cardtx',now(),'{"card":{"settled_total_cents":10000,"settled_items":[
        {"custom_order_id":"co5","allocated_amount_cents":6000},{"custom_order_id":"co6","allocated_amount_cents":3000},
        {"shipping_fee_bill_id":"bill","allocated_amount_cents":1000}]}}');
      INSERT INTO d4u_shipping_fee_bill(id,bill_no,customer_id,customer_email,source_order_type,source_order_id,
        source_order_no,requested_shipping_method,amount_cents,raw_amount_cents,paid_total_cents,status,
        paid_payment_card_id,provider,provider_payment_id,created_by_staff_id)
      VALUES ('bill','bill-no','buyer','buyer@example.test','custom_order','co5','CO5','fast',1000,'{}',1000,
        'paid','card','ocean_card','cardtx','staff');
      INSERT INTO d4u_custom_outbox_event(id,event_key,aggregate_type,aggregate_id,event_type,next_retry_at,payload_json)
        VALUES ('evt','paid-card','custom_payment_card','card','custom_payment_card.settled',now(),'{}')`)
    await pg.query(`INSERT INTO "order"(id,display_id,currency_code,status)
      SELECT 'anchor'||n,n,'usd','pending' FROM ${series};
      INSERT INTO d4u_custom_order(id,order_no,customer_id,customer_email,title,product_id,variant_id,sku,product_classification,
        product_total_cents,shipping_fee_cents,paid_total_cents,threshold_policy_code,threshold_policy_snapshot_json,
        spec_json,staff_id,medusa_order_id,status)
      SELECT 'co'||n,'CO'||n,'buyer','buyer@example.test','Ring','p','v','sku','ring',10000,0,
        CASE n WHEN 5 THEN 6000 WHEN 6 THEN 3000 ELSE 10000 END,'policy','{}','{}','staff','anchor'||n,'active' FROM ${series};
      INSERT INTO d4u_custom_payment_tranche(id,custom_order_id,payment_card_id,currency_code,amount_cents,
        provider,provider_payment_id,status,paid_at,idempotency_key,metadata_json,payment_method,actor_type,actor_id)
      SELECT 't'||n,'co'||n,${card?"'card'":'NULL'},'usd',CASE n WHEN 5 THEN 6000 WHEN 6 THEN 3000 ELSE 10000 END,
        'ocean_card',${card?"'cardtx'":"'000Tx'||n"},'captured',now(),'tranche'||n,'{}','card','staff','staff' FROM ${series};
      INSERT INTO d4u_custom_payment_intent(id,intent_no,target_type,custom_order_id,payment_card_id,customer_id,
        customer_email,currency_code,amount_cents,raw_amount_cents,payment_provider,payment_mode,payment_method,
        selected_order_ids_json,amount_overrides_json,order_versions_json,return_path,request_fingerprint,idempotency_key,
        payment_config_version,expires_at,provider_payment_id,status,settled_at)
      SELECT 'intent'||n,'intentNo'||n,${card?"'payment_card',NULL,'card'":"'custom_order','co'||n,NULL"},
        'buyer','buyer@example.test','usd',10000,'{}','ocean_card','full','card','[]','{}','{}','/','fp','key'||n,
        1,now(),${card?"'cardtx'":"'000Tx'||n"},'settled',now() FROM ${series} WHERE n<>6;
      INSERT INTO d4u_payment_gateway_evidence(business_env,gateway_family,psp_transaction_id,target_type,target_ref,
        session_id,amount_minor,currency_code,allocation_status)
      SELECT 'test','ocean',${card?"'cardtx'":"'000Tx'||n"},'custom_order',${card?"'card'":"'co'||n"},
        'intentNo'||n,10000,'usd','allocated' FROM ${series} WHERE n<>6`)
  }
  await t.test('combined card posts two tranches and isolated freight once, without consuming outbox',async()=>{
    await custom(5,6,true)
    const before=await one('SELECT * FROM d4u_custom_outbox_event')
    await projectPaidOrder('intent','intent5')
    await reconcilePaidOrders(true)
    assert.deepEqual(await one('SELECT * FROM d4u_custom_outbox_event'),before)
    assert.deepEqual(await one(`SELECT count(*) n,sum(delta_cents) gross,
      sum(delta_cents) FILTER (WHERE order_id IS NOT NULL) product
      FROM d4u_order_payment_link WHERE source_ref='card'`),{n:'3',gross:'10000',product:'9000'})
    assert.equal((await one("SELECT count(*) n FROM d4u_order WHERE fulfillment_mode='bespoke'")).n,'2')
    await pg.query("UPDATE d4u_custom_payment_card SET receipt_json='{}' WHERE id='card'")
    assert.deepEqual(await projectPaidOrder('intent','intent5'),{state:'waiting'})
  })
  await t.test('synthetic 147 exact K, 1 standard + 3 tranches + 143 invoices, late binding and replay',async()=>{
    const records=Array.from({length:147},(_,j)=>({product_no:'CD26JUL'+String(j+1).padStart(4,'0'),
      product_name:'Ring',customer_no:'CUS1',status:'active',total_price_amount:'100',total_received_amount:'100',
      custom_type:j?'定制品':'库存品',source_updated_at:'2026-12-23T00:00:00Z'}))
    const db=await pg.connect()
    try {
      await importFlowStaging(db,[...records,{...records[0],product_no:'CD26JUL9999',custom_type:''}],true)
    } finally { db.release() }
    const result=await backfillOrderMaster(['--apply'])
    assert.equal(result.flow.inserted,147)
    await native(100,100)
    // A pre-existing Phase 2 alias must exit statistics without losing its source.
    await pg.query(`INSERT INTO d4u_order(id,order_no,customer_no,medusa_order_id,origin,title,grand_total_cents,total_paid_cents)
      VALUES ('phase2','#100','CUS1','o100','website_checkout','Ring',10000,10000);
      INSERT INTO d4u_order_source(id,source_system,source_key,order_id)
      VALUES ('alias','medusa_native','o100','phase2')`)
    await custom(101,103)
    await native(104,246,true)
    await projectPaidOrder('order','o104')
    const payments=records.map((r,j)=>({payment_id:'f'+j,gateway_family:'ocean',external_tx_id:'000Tx'+(100+j),
      amount_cents:'10000',currency_code:'usd',status:'paid',source_kind:j===0?'standard':j<4?'custom_tranche':'invoice',
      source_order_number:'#'+(100+j),customer_no:'CUS1',items:[{product_no:r.product_no,amount_cents:'10000',
        allocation_id:'a'+j,tranche_id:j>0&&j<4?'t'+(100+j):undefined}]}))
    const manifest={business_env:'test',watermark:'fixture',payments:[...payments,payments[0]]}
    const state=()=>one(`SELECT (SELECT count(*) FROM d4u_order) n,(SELECT sum(version) FROM d4u_order) versions,
      (SELECT sum(last_seq) FROM d4u_order_monthly_seq) seq,count(*) links,sum(delta_cents) net FROM d4u_order_payment_link`)
    const before=await state()
    const dry=await reconcileManifest(manifest)
    assert.equal(dry.verified,147)
    assert.deepEqual(await state(),before)
    const applied=await reconcileManifest(manifest,true)
    assert.deepEqual([applied.standard,applied.custom_tranche,applied.invoice,applied.duplicates,applied.review],[1,3,143,1,0])
    const after=await state()
    assert.equal(after.seq,before.seq)
    assert.equal(after.n,before.n)
    assert.ok((await one("SELECT deleted_at FROM d4u_order WHERE id='phase2'")).deleted_at)
    assert.equal(BigInt(after.net)-BigInt(before.net),1460000n)
    assert.equal((await one("SELECT order_no FROM d4u_order WHERE medusa_order_id='o100'")).order_no,'CD26JUL0001')
    const replay=await reconcileManifest(manifest,true)
    assert.deepEqual([replay.inserted,replay.review],[0,0])
    assert.deepEqual(await state(),after)
    const mismatch=await reconcileManifest({...manifest,payments:[{...payments[0],external_tx_id:'000tx100'}]},true)
    assert.equal(mismatch.review,1)
    assert.deepEqual(await state(),after)
  })
  await t.test('protected manual staging and explicit classification repair preserve pricing',async()=>{
    await pg.query("UPDATE d4u_flow_order_staging SET link_source='admin_manual' WHERE flow_product_no='CD26JUL0005'")
    const db=await pg.connect()
    try {
      await importFlowStaging(db,[{product_no:'CD26JUL0005',customer_no:'CUS2',custom_type:'库存品',
        total_price_amount:'9.99',source_updated_at:'2026-12-24T00:00:00Z'}],true)
    } finally { db.release() }
    const opts=['--apply','--repair-classification']
    assert.equal((await backfillOrderMaster(opts)).flow.updated,1)
    assert.deepEqual(await one(`SELECT fulfillment_mode,customer_no,grand_total_cents,total_paid_cents
      FROM d4u_order WHERE order_no='CD26JUL0005'`),
      {fulfillment_mode:'standard',customer_no:'CUS1',grand_total_cents:'10000',total_paid_cents:'10000'})
    assert.equal((await backfillOrderMaster(opts)).flow.updated,0)
  })
  const down=new Migration20261223052303(null!,null!)
  await down.down()
  assert.deepEqual(down.getQueries(),[])
  assert.equal((await one("SELECT count(*) n FROM d4u_order_payment_link WHERE entry_kind='refund'")).n,'2')
})
