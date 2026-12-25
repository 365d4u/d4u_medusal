import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { test } from 'node:test'
import { database } from '../src/modules/payment-shared/security'
import { isIsolatedGuestOrder, projectPaidOrder } from '../src/modules/customer-account/paid-order-projection'
import { readUnifiedOrder } from '../src/modules/customer-account/order-master'
import { readStoreOrders } from '../src/modules/customer-account/store-orders'
import { assertPaymentCurrent, paymentLinks } from '../src/modules/customer-account/order-payment-links'
import { flowClassification } from '../src/modules/customer-account/flow-order-staging-projection'
import { importFlowStaging } from '../src/modules/customer-account/flow-order-staging-import'
import { backfillOrderMaster } from '../src/scripts/backfill-order-master'
import { reconcileManifest } from '../src/scripts/reconcile-order-payment-links'
import { reconcilePaidOrders } from '../src/jobs/reconcile-paid-orders'
import { paymentBillDetail } from '../src/lib/payment-bills-detail'
import { paymentUrl } from '../src/lib/payment-bills-view'
import { invoiceSharePath } from '../src/lib/invoices'
import { listPaymentBills } from '../src/lib/payment-bills-query'
import { accountDatabase } from '../src/modules/customer-account/database'
import { recordManualRefund } from '../src/modules/customer-account/manual-refunds'
import { Migration20261224052304 } from '../src/modules/customer-account/migrations/Migration20261224052304'
import { Migration20261223052303 } from '../src/modules/customer-account/migrations/Migration20261223052303'
import { masterRouter } from './master-iam-fixture'

test('only a corrected guest deposit bound to its own card can project without a native customer',()=>{
  const guest = {source:'storefront_self_serve',customer_id:'cc_gd_a',
    spec_json:{origin:'guest_self_serve',guest_card_id:'cc_gd_a'}}
  assert.equal(isIsolatedGuestOrder(guest),true)
  assert.equal(isIsolatedGuestOrder({...guest,customer_id:'cc_gd_b'}),false)
  assert.equal(isIsolatedGuestOrder({...guest,source:'staff'}),false)
  assert.equal(isIsolatedGuestOrder({...guest,spec_json:{guest_card_id:'cc_gd_a'}}),false)
  assert.equal(isIsolatedGuestOrder({...guest,customer_id:'cus_member',
    spec_json:{...guest.spec_json,guest_card_id:'cus_member'}}),false)
})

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
  const phase5=new Migration20261224052304(null!,null!)
  await phase5.up()
  for (let i=0;i<2;i++) for (const sql of phase5.getQueries()) await pg.query(String(sql))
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
      INSERT INTO order_line_item(id,title,variant_sku,unit_price,raw_unit_price,product_id,variant_id,product_handle,thumbnail)
      SELECT 'li'||n||k,'Ring','sku'||k,47.50,'{}','prod'||k,'var'||k,'ring-'||k,'https://img.365d4u.com/1.jpg' FROM ${series},generate_series(1,2) k;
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
  const sequences=()=>one(`SELECT last_value,is_called,
    (SELECT jsonb_object_agg(order_month,last_seq) FROM d4u_order_monthly_seq) months FROM d4u_customer_no_seq`)
  process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
  await native(1,1)
  await t.test('late binding, concurrent hints, multi-SKU snapshot and isolated guests',async()=>{
    await pg.query("UPDATE payment_collection SET captured_amount=0 WHERE id='pc1'")
    assert.deepEqual(await projectPaidOrder('payment','p1'),{state:'waiting'})
    await pg.query("UPDATE payment_collection SET captured_amount=100 WHERE id='pc1'")
    await Promise.all([projectPaidOrder('payment','p1'),projectPaidOrder('order','o1')])
    const row=await one("SELECT * FROM d4u_order WHERE medusa_order_id='o1'")
    assert.deepEqual(row.line_items.map((l:any)=>l.product_id),['prod1','prod2'])
    assert.equal(row.line_items[1].variant_id,'var2')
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
    delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
    delete process.env.FLOW_TRANSITION_READONLY_CUSTOM_ORDERS
    const before=await sequences()
    await projectPaidOrder('order','o7')
    const {id,order_no}=await one("SELECT id,order_no FROM d4u_order WHERE medusa_order_id='o7'")
    assert.equal(order_no,'#7')
    assert.deepEqual(await sequences(),before)
    process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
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
    await api('/a/manual-refunds',403,{})
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{orders,invoices,custom_order.finance}'")
    delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
    delete process.env.FLOW_TRANSITION_READONLY_CUSTOM_ORDERS
    assert.equal((await api(path,403,body)).code,'TRANSITION_MANAGED_BY_FLOW')
    assert.equal((await api('/a/manual-refunds',403,{amount_cents:1,reason:'offline',refund_channel:'other',
      idempotency_key:'disabled'})).code,'TRANSITION_MANAGED_BY_FLOW')
    process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
    await api('/a/manual-refunds',400,{amount_cents:-1})
    const send=(key:string,status:number,input=body)=>api(path,status,input,true,'POST',{'idempotency-key':key})
    await send('wrong',409,{...body,items:[{order_id:'z',version:1,amount_cents:'1'}]})
    assert.equal((await readUnifiedOrder(pg,'b')).status,'draft')
    assert.deepEqual(await send('one',200),{claimed_cents:'9000'})
    assert.equal((await readUnifiedOrder(pg,'b')).status,'active')
    assert.equal((await readUnifiedOrder(pg,'z')).status,'draft')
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
    assert.equal((await api('/a',200)).order.payment_status,'paid_in_full')
    const input={amount_cents:'1500',idempotency_key:'http-return',refund_channel:'paypal_manual',reason:'returned'}
    const posted=await api('/a/manual-refunds',200,input)
    assert.equal(posted.order.payment_status,'partially_paid')
    assert.equal(posted.refunds[0].manual_refund.actor_id,'staff-1')
    assert.equal((await api('/a/manual-refunds',200,input)).refunds[0].id,posted.refunds[0].id)
    assert.equal((await api('/a/milestones',409,{version:posted.order.version,current_stage:'shipping'},true,'PATCH')).code,
      'FULL_PAYMENT_REQUIRED')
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
  const access={sources:['medusa_invoice','standard_checkout','self_serve_deposit'] as const,
    grant:{enabled:true,super_admin:true,pages:[],create_invoices:true,manage_payment_limit:true}}
  const bills={...access,sources:[...access.sources]}
  await t.test('checkout list, search, detail and settlement totals count each source once',async()=>{
    const all=await listPaymentBills(bills,{source:'standard_checkout'})
    assert.equal(all.total,4)
    assert.equal(all.summary.filtered_paid_gross_cents,40000)
    assert.equal(all.summary.filtered_refunded_cents,900)
    const cd=await one("SELECT order_no FROM d4u_order WHERE medusa_order_id='o1'")
    for (const q of ['#1','000Tx1','payer@example.test','CUS1',cd.order_no]) {
      const result=await listPaymentBills(bills,{source:'standard_checkout',q})
      const item=result.items.find(r=>r.ref==='1')!
      assert.equal(item.payment_links?.[0].order_no,cd.order_no)
      assert.equal(item.customer_no,'CUS1')
      assert.equal(item.claimable_cents,'0')
      assert.equal(item.gateway,'ocean')
      assert.equal(item.transaction_id,'000Tx1')
      assert.equal(item.net_cents,10000)
    }
    const detail=await paymentBillDetail(bills,{source:'standard_checkout',ref:'7'})
    assert.deepEqual([detail.refunded_cents,detail.net_cents,detail.payment_status,detail.items.length,
      detail.captures.length,detail.payment_url,detail.capabilities.can_void],[900,9100,'partially_refunded',2,1,null,false])
    await assert.rejects(paymentBillDetail(bills,{source:'standard_checkout',ref:'4'}),{type:'not_found'})
  })
  for (const fixture of [
    {n:11,basis:'links',origin:'website_admin',opening:0,paid:'10000',ratio:5000,status:'partially_paid'},
    {n:12,basis:'snapshot',origin:'legacy_custom',opening:10000,paid:'20000',ratio:10000,status:'paid_in_full'},
  ]) await t.test(`single invoice capture refreshes ${fixture.basis} target before replay`,async()=>{
    const {n,basis,origin,opening,paid,ratio,status}=fixture
    const id='single-'+basis
    await native(n,n,true)
    await pg.query(`INSERT INTO d4u_order(id,order_no,customer_no,origin,title,status,product_total_cents,
      grand_total_cents,total_paid_cents,detail_json) VALUES ($1,$2,'CUS1',$3,'Ring','active',20000,20000,$4,$5)`,
      [id,'CD26DEC11'+n,origin,opening,{payment_basis:basis}])
    await pg.query(`UPDATE d4u_content_record SET payload=payload||jsonb_build_object('target_order_id',$1::text)
      WHERE key=$2`,[id,'invoice:'+n])
    const state=async()=>{
      const order=await readUnifiedOrder(pg,id)
      const {rows:[row]}=await pg.query("SELECT detail_json->>'payment_basis' basis FROM d4u_order WHERE id=$1",[id])
      return {paid:order.total_paid_cents,ratio:order.paid_ratio_bps,status:order.payment_status,
        basis:row.basis,version:order.version,deltas:(await paymentLinks(pg,{order:id})).map(l=>l.delta_cents)}
    }
    assert.deepEqual(await projectPaidOrder('invoice',String(n)),{state:'verified',inserted:1})
    const first=await state()
    assert.deepEqual(first,{paid,ratio,status,basis,version:2,deltas:['10000']})
    assert.deepEqual(await projectPaidOrder('payment','p'+n),{state:'verified',inserted:0})
    assert.deepEqual(await state(),first)
  })
  await t.test('target capture, ownerless split, legacy snapshot, family binding and cancellation',async()=>{
    await native(8,10,true,true)
    await pg.query(`INSERT INTO d4u_order(id,order_no,customer_no,origin,title,status,product_total_cents,grand_total_cents,total_paid_cents)
      VALUES ('target','CD26DEC1101','CUS1','website_admin','T','draft',10000,10000,0),
        ('cancel','CD26DEC1102','CUS1','website_admin','C','cancelled',10000,10000,0),
        ('old','CD26DEC1103','CUS1','legacy_custom','L','active',12000,12000,2000);
      INSERT INTO d4u_order_source(id,order_id,source_system,source_key)
        VALUES ('legacy','old','legacy_custom_order','old-co');
      UPDATE d4u_content_record SET payload=payload||'{"target_order_id":"target"}' WHERE key='invoice:8';
      UPDATE d4u_content_record SET payload=payload||'{"target_order_id":"cancel"}' WHERE key='invoice:9'`)
    process.env.ACCOUNT_ORDER_MASTER_ENABLED='true'
    const read=()=>accountDatabase(pg).run(work=>readStoreOrders(work,'buyer','buyer@example.test',
      {preview:false},{query:{},id:'target'}))
    await assert.rejects(read(),{code:'ORDER_NOT_FOUND'})
    await Promise.all([projectPaidOrder('invoice','8'),projectPaidOrder('payment','p8')])
    const page=await read()
    assert.ok('order' in page && page.order.status==='active' && page.order.total_paid_cents==='10000')
    const target=await paymentBillDetail(bills,{source:'medusa_invoice',ref:'8'})
    assert.equal(target.target_order_id,'target')
    assert.equal(target.payment_links?.length,1)
    assert.equal(target.payment_links?.[0].order_id,'target')
    assert.equal(target.claimable_cents,'0')
    assert.equal((await one("SELECT paid_ratio_bps FROM d4u_order WHERE id='target'")).paid_ratio_bps,10000)
    for (const ref of ['9','10']) {
      await projectPaidOrder('invoice',ref)
      const detail=await paymentBillDetail(bills,{source:'medusa_invoice',ref})
      assert.equal(detail.claimable_cents,'10000')
    }
    const claim=(key:string,items:[string,string,number][])=>projectPaidOrder('invoice','10',{claim:{
      source:'medusa_invoice',ref:'10',actor:'staff-1',reason:'verified',key,
      items:items.map(([order_id,amount_cents,version])=>({order_id,amount_cents,version}))}})
    await assert.rejects(claim('mix',[['old','1',1],['z','1',1]]),{code:'CLAIM_UNAVAILABLE'})
    await assert.rejects(claim('over',[['old','10001',1]]),{code:'CLAIM_UNAVAILABLE'})
    await assert.rejects(claim('cancel',[['cancel','1',1]]),{code:'CLAIM_UNAVAILABLE'})
    await claim('ownerless',[['old','4000',1],['b','100',4]])
    await assert.rejects(claim('other',[['z','1',1]]),{code:'CLAIM_UNAVAILABLE'})
    await projectPaidOrder('invoice','10')
    assert.deepEqual(await one("SELECT total_paid_cents,paid_ratio_bps FROM d4u_order WHERE id='old'"),
      {total_paid_cents:'6000',paid_ratio_bps:5000})
    assert.equal((await paymentBillDetail(bills,{source:'medusa_invoice',ref:'10'})).claimable_cents,'5900')
  })
  await t.test('manual refunds lock sources, survive replay, reverse settlement and never call a provider',async t=>{
    const fetch=t.mock.method(globalThis,'fetch',()=>{throw new Error('No gateway calls')})
    const refund=(id:string,key:string,amount:number,source?:string)=>accountDatabase(pg).run(work=>
      recordManualRefund(work,id,'staff-1',{amount_cents:amount,idempotency_key:key,refund_channel:'bank_transfer',
        reason:'credited offline',external_refund_ref:'  ref-1  ',source_payment_link_id:source}))
    const target=(await paymentLinks(pg,{order:'target'}))[0].id
    const results=await Promise.allSettled(['r1','r2'].map(key=>refund('target',key,7000,target)))
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
    const winner=results[0].status==='fulfilled'?'r1':'r2'
    const replay=await refund('target',winner,7000,target)
    assert.equal(replay.refunds.length,1)
    assert.equal(replay.refunds[0].manual_refund?.external_refund_ref,'ref-1')
    assert.equal(replay.order.payment_status,'partially_paid')
    assert.equal(replay.order.paid_ratio_bps,3000)
    await assert.rejects(refund('target',winner,6000,target),{code:'IDEMPOTENCY_CONFLICT'})
    await assert.rejects(refund('old','wrong-source',100,target),{code:'REFUND_EXCEEDS_SOURCE'})
    const old=(await paymentLinks(pg,{order:'old'}))[0].id
    await assert.rejects(refund('old','too-big',4001,old),{code:'REFUND_EXCEEDS_SOURCE'})
    await projectPaidOrder('invoice','8')
    const detail=await paymentBillDetail(bills,{source:'medusa_invoice',ref:'8'})
    assert.equal(detail.net_cents,3000)
    assert.equal(detail.refunds[0].status,'manual')
    const redacted=await paymentBillDetail({sources:['medusa_invoice'],grant:{...bills.grant,super_admin:false,pages:['invoices']}},
      {source:'medusa_invoice',ref:'8'})
    assert.equal(redacted.refunds[0].amount_cents,7000)
    assert.equal(redacted.payment_links,undefined)
    assert.equal(redacted.refunds[0].note,null)
    assert.equal((await refund('target','rest',3000)).order.payment_status,'unpaid')
    await assert.rejects(refund('target','negative',1),{code:'REFUND_EXCEEDS_NET_PAID'})
    const checkout=await one("SELECT id FROM d4u_order WHERE medusa_order_id='o1'")
    await refund(checkout.id,'checkout-refund',1000)
    await projectPaidOrder('order','o1')
    const standard=await paymentBillDetail(bills,{source:'standard_checkout',ref:'1'})
    assert.equal(standard.net_cents,9000)
    assert.equal(standard.refunds[0].amount_cents,1000)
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
    await pg.query(`INSERT INTO product(id,title,handle,status) VALUES ('real_design','Design','ring-design','published');
      UPDATE d4u_custom_order SET spec_json='{"reference_product_id":"real_design"}' WHERE id='co6'`)
    const before=await one('SELECT * FROM d4u_custom_outbox_event')
    delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
    const counters=await sequences()
    assert.deepEqual(await projectPaidOrder('intent','intent5'),{state:'managed_by_flow'})
    await reconcilePaidOrders(true)
    assert.deepEqual(await sequences(),counters)
    assert.equal((await one("SELECT count(*) n FROM d4u_order_payment_link WHERE source_ref='card'")).n,'0')
    assert.deepEqual(await one('SELECT * FROM d4u_custom_outbox_event'),before)
    process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
    await projectPaidOrder('intent','intent5')
    await reconcilePaidOrders(true)
    assert.deepEqual(await one('SELECT * FROM d4u_custom_outbox_event'),before)
    const five=await one("SELECT line_items FROM d4u_order WHERE medusa_order_id='anchor5'")
    const six=await one("SELECT line_items FROM d4u_order WHERE medusa_order_id='anchor6'")
    assert.equal(five.line_items[0].is_generic_custom_product,true)
    assert.equal(six.line_items[0].product_id,'real_design')
    assert.deepEqual(await one(`SELECT count(*) n,sum(delta_cents) gross,
      sum(delta_cents) FILTER (WHERE order_id IS NOT NULL) product
      FROM d4u_order_payment_link WHERE source_ref='card'`),{n:'3',gross:'10000',product:'9000'})
    assert.equal((await one("SELECT count(*) n FROM d4u_order WHERE fulfillment_mode='bespoke'")).n,'2')
    await pg.query("UPDATE d4u_custom_payment_card SET receipt_json='{}' WHERE id='card'")
    assert.deepEqual(await projectPaidOrder('intent','intent5'),{state:'waiting'})
  })
  await t.test('self-serve tranches create independent email-free customers and repair stranded guest orders on replay',async()=>{
    await custom(13,14)
    await pg.query(`INSERT INTO customer(id,email,has_account) VALUES ('guest','guest@example.test',false);
      UPDATE d4u_custom_order SET customer_id='guest',customer_email='guest@example.test',
        product_total_cents=20000,source='storefront_self_serve' WHERE id IN ('co13','co14');
      UPDATE d4u_custom_payment_intent SET customer_id='guest',customer_email='guest@example.test'
        WHERE id IN ('intent13','intent14')`)
    const guests=async()=> (await pg.query(`SELECT d.order_no,d.customer_no,d.status,d.total_paid_cents,p.primary_medusa_customer_id,
        i.email_normalized FROM d4u_order d JOIN d4u_customer_profile p USING(customer_no)
        LEFT JOIN d4u_customer_identity i USING(customer_no)
        WHERE d.medusa_order_id IN ('anchor13','anchor14') ORDER BY d.medusa_order_id`)).rows
    delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
    const before=await sequences()
    assert.deepEqual(await projectPaidOrder('intent','intent13'),{state:'managed_by_flow'})
    await reconcilePaidOrders(true)
    assert.deepEqual(await sequences(),before)
    assert.equal((await one("SELECT count(*) n FROM d4u_order WHERE medusa_order_id IN ('anchor13','anchor14')")).n,'0')
    process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
    await projectPaidOrder('intent','intent13')
    await pg.query("UPDATE d4u_order SET customer_no=NULL,status='review' WHERE medusa_order_id='anchor13'")
    delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
    const stranded=await sequences()
    await projectPaidOrder('intent','intent13')
    assert.deepEqual(await sequences(),stranded)
    process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
    for (const id of ['intent13','intent14']) await projectPaidOrder('intent',id)
    const first=await guests()
    assert.equal(new Set(first.map(g=>g.customer_no)).size,2)
    for (const g of first) {
      assert.match(g.order_no,/^CD/)
      assert.match(g.customer_no,/^CUS\d+$/)
      assert.deepEqual([g.status,g.total_paid_cents,g.primary_medusa_customer_id,g.email_normalized],['active','10000',null,null])
    }
    for (const id of ['intent13','intent14']) await projectPaidOrder('intent',id)
    assert.deepEqual(await guests(),first)
  })
  await t.test('anonymous checkout does not inherit a member by email, and explicit conflicts stay in review',async()=>{
    await custom(15,16)
    await pg.query(`UPDATE d4u_custom_order SET source='storefront_self_serve',spec_json='{"origin":"guest_self_serve"}'
      WHERE id IN ('co15','co16')`)
    await projectPaidOrder('intent','intent15')
    const guest=await one("SELECT customer_no,status FROM d4u_order WHERE medusa_order_id='anchor15'")
    assert.equal(guest.status,'active')
    assert.notEqual(guest.customer_no,'CUS1')
    await pg.query(`INSERT INTO d4u_customer_identity(id,customer_no,medusa_customer_id,email_normalized,status)
      VALUES ('CID_'||repeat('F',32),'CUS2','buyer','buyer@example.test','conflict')`)
    await projectPaidOrder('intent','intent16')
    assert.deepEqual(await one("SELECT customer_no,status FROM d4u_order WHERE medusa_order_id='anchor16'"),
      {customer_no:null,status:'review'})
    await pg.query("DELETE FROM d4u_customer_identity WHERE id='CID_'||repeat('F',32)")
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
  await t.test('phase 5 product repair is repeatable and down preserves evidence',async()=>{
    await pg.query("UPDATE d4u_order SET line_items=NULL WHERE medusa_order_id IN ('o1','anchor5')")
    const run=async()=>(await backfillOrderMaster(['--apply'])).products
    assert.ok((await run()).updated>=2)
    assert.equal((await run()).updated,0)
    const down=new Migration20261224052304(null!,null!)
    await down.down()
    for (const sql of down.getQueries()) await pg.query(String(sql))
    assert.equal((await one("SELECT line_items FROM d4u_order WHERE medusa_order_id='o1'")).line_items[1].product_id,'prod2')
    assert.equal((await one("SELECT count(*) n FROM d4u_order_payment_link WHERE manual_refund IS NOT NULL")).n,'4')
  })
  const down=new Migration20261223052303(null!,null!)
  await down.down()
  assert.deepEqual(down.getQueries(),[])
  assert.equal((await one("SELECT count(*) n FROM d4u_order_payment_link WHERE entry_kind='refund' AND manual_refund IS NULL")).n,'2')
})
