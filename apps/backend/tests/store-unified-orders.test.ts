import { seedSketchVersions } from './stage-media-fixture'
import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import test from 'node:test'
import { sign } from 'jsonwebtoken'
import { accountDatabase } from '../src/modules/customer-account/database'
import { mergeCustomerProfiles } from '../src/modules/customer-account/customer-master'
import type { AccountDependencies } from '../src/modules/customer-account/account'
import { database } from '../src/modules/payment-shared/security'
import { recordManualRefund } from '../src/modules/customer-account/manual-refunds'
import { requireOrderMaster } from '../src/modules/customer-account/store-orders'
import { redactWooUrl } from '../src/lib/woocommerce-logging'
import { masterRouter } from './master-iam-fixture'

test('order master reads are opt-in',t=>{
  assert.equal(redactWooUrl('/store/account/orders/unified?q=private'),'/store/account/orders/unified')
  const saved={...process.env}
  t.after(()=>{process.env=saved})
  for (const value of ['','false','1','TRUE']) {
    process.env.ACCOUNT_ORDER_MASTER_ENABLED=value
    assert.throws(requireOrderMaster,{status:404,code:'ORDER_MASTER_DISABLED'})
  }
})

// Fresh local template clone only. All reads below use the real Medusa HTTP middleware.
if (process.env.STORE_ORDERS_TEST_PG_DIR) test('PG17 Store order master and read-only staff preview',async t=>{
  const url=new URL(process.env.DATABASE_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(+url.port>10000 && !url.password && !url.search && url.pathname==='/store_523')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const pg=database(process.env.DATABASE_URL!),db=accountDatabase(pg)
  t.after(()=>pg.end())
  const {rows:[info]}=await pg.query(`SELECT current_setting('data_directory') dir,current_setting('server_version_num') ver`)
  assert.equal(Math.floor(+info.ver/10000),17)
  assert.equal(await realpath(info.dir),await realpath(process.env.STORE_ORDERS_TEST_PG_DIR!))
  assert.equal((await pg.query('SELECT count(*) n FROM customer')).rows[0].n,'0')
  const native=['a','b','c','d'].map(id=>({id,email:id+'@example.test',has_account:true}))
  await pg.query(`INSERT INTO customer(id,email,has_account) SELECT v,v||'@example.test',true FROM unnest('{a,b,c,d}'::text[]) v;
    INSERT INTO d4u_customer_profile(customer_no) VALUES ('CUS1'),('CUS2'),('CUS3');
    INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,is_primary)
      SELECT 'CID_'||upper(md5(id)),CASE id WHEN 'a' THEN 'CUS1' WHEN 'c' THEN 'CUS3' ELSE 'CUS2' END,email,id,id<>'d' FROM customer;
    INSERT INTO d4u_order(id,order_no,legacy_order_no,customer_no,origin,fulfillment_mode,status,title,product_total_cents,
      shipping_fee_cents,grand_total_cents,total_paid_cents,preview_url,spec_json)
    VALUES ('piece','CD26DEC0123','CT-older','CUS1','legacy_flow','bespoke','active','Gold ring',150000,3500,153500,40000,
        'https://img.3654u.top/ring.jpg','{"sku":"SKU-R","staff":"secret"}'),
      ('sku','CD26DEC0124','#712','CUS2','website_checkout','standard','active','Silver ring',10000,500,10500,10000,
        'https://img.3654u.top/photo.jpg?secret','{"lines":[{"title":"Silver","sku":"A","quantity":"2","note":"secret"}]}'),
      ('other','CD26DEC0123',NULL,'CUS3','legacy_flow','bespoke','active','Private other',10000,0,10000,0,NULL,NULL);
    INSERT INTO d4u_order(id,order_no,customer_no,origin,title,status,deleted_at,is_test)
      SELECT v,v,CASE WHEN v<>'orphan' THEN 'CUS2' END,'website_admin','hidden',
        CASE WHEN v='draft' THEN 'draft' ELSE 'active' END,CASE WHEN v='deleted' THEN now() END,v='test'
        FROM unnest('{orphan,draft,deleted,test}'::text[]) v;
    UPDATE d4u_order SET detail_json='{"note":"secret","pricing_history":[{"actor_id":"secret"}]}',
      threshold_policy_snapshot_json='{"mode":"cumulative_ratio","secret":"secret"}',
      current_stage='cad',sketch_at=now(),cad_at=now(),tracking_number='TRACK',shipping_carrier='Courier';
    INSERT INTO d4u_flow_order_staging(id,source_key,order_no,flow_product_no,status,audit_bucket)
      VALUES ('FS_'||repeat('F',32),'flow','CD26DEC0123','P1','active','A1_LINKED');
    INSERT INTO d4u_order_source(id,source_system,source_key,order_id) VALUES
      ('flow','flow_staging','FS_'||repeat('F',32),'piece'),('custom','legacy_custom_order','co_one','piece');
    INSERT INTO d4u_order_stage_media(id,order_id,legacy_staging_id,order_no,source_system,source_report_id,
      gallery_kind,media_type,media_url,is_visible,snapshot_at)
      SELECT v,CASE WHEN v='standard' THEN 'sku' ELSE 'piece' END,
      CASE WHEN v NOT IN ('ambiguous','standard') THEN 'FS_'||repeat('F',32) END,
      CASE WHEN v='standard' THEN 'CD26DEC0124' ELSE 'CD26DEC0123' END,'croper',v,
      CASE WHEN v IN ('hidden','standard','ambiguous') THEN 'cad' ELSE v END,
      CASE WHEN v='casting' THEN 'video' ELSE 'image' END,'https://img.3654u.top/'||v||
      CASE WHEN v='casting' THEN '.mp4' ELSE '.jpg' END,v<>'hidden',now()
      FROM unnest('{standard,ambiguous,sketch,cad,wax,casting,polish,finished,additional,hidden}'::text[]) v;
    INSERT INTO d4u_order_payment_link(id,business_env,gateway_family,external_tx_id,source_kind,source_ref,
      fact_key,entry_kind,target_kind,order_id,delta_cents,occurred_at,actor_id,proof_ref)
      SELECT id,env,'ocean','private-tx','card','private-ref',fact,kind,'order',target,amount,now(),'staff','secret'
      FROM (VALUES ('1','test','cap','capture','piece',41000),('2','test','refund:1','refund','piece',-1000),
        ('3','production','cap','capture','piece',999),('4','test','cap','capture','other',321)) x(id,env,fact,kind,target,amount);
    INSERT INTO d4u_custom_order(id,order_no,customer_id,customer_email,title,product_id,variant_id,sku,product_classification,
      product_total_cents,threshold_policy_code,threshold_policy_snapshot_json,spec_json,staff_id,status)
      VALUES ('co_one','CO1','a','a@example.test','Ring','p','v','sku','ring',150000,'policy','{}','{}','staff','active');
    INSERT INTO d4u_custom_payment_card(id,card_no,access_token,customer_id,customer_email,currency_code,items_json,
      total_amount_cents,raw_total_amount_cents,ocean_over_limit,created_by_staff_id,status,expires_at)
      SELECT v,v,repeat(v,43),CASE WHEN v='x' THEN 'c' ELSE 'a' END,'a@example.test','usd',
        CASE WHEN v='m' THEN '[{"custom_order_id":"co_one"},{"custom_order_id":"foreign"}]'::jsonb
          ELSE '[{"custom_order_id":"co_one"}]'::jsonb END,1000,'{}',false,'staff','open',
        CASE WHEN v='e' THEN now()-interval '1 hour' END FROM unnest('{a,x,e,m}'::text[]) v`)
  const deps={db,secret:'local',native:{
    get:async(id:string)=>native.find(c=>c.id===id),find:async(email:string)=>native.find(c=>c.email===email),
    passwordProviders:async()=>[],hasActiveProvider:async()=>true,
  }} as unknown as AccountDependencies
  const base='/store/account/orders/unified'
  const {origin,preview}=await masterRouter(t,base,deps)
  const get=async(id:string,path='',status=200)=>{
    const bearer=sign({actor_type:'customer',actor_id:id,auth_identity_id:'auth'+id,app_metadata:{
      d4u_account_access:true,d4u_family_id:id,d4u_session_version:99}},process.env.JWT_SECRET!)
    const res=await fetch(origin+base+path,{headers:{'x-publishable-api-key':'pk_test',...(id?{authorization:'Bearer '+bearer}:{})}})
    const text=await res.text()
    assert.equal(res.status,status,path+' '+text.slice(0,110))
    assert.match(res.headers.get('cache-control')??'',/no-store/)
    assert.doesNotMatch(text,/secret|private-tx|private-ref|staff|actor_id|customer_no|customer_id|@example|source_ref|spec_json|detail_json|snapshot_json|access_token|external_tx_id/i)
    return JSON.parse(text)
  }
  await db.run(work=>mergeCustomerProfiles(work,{from_customer_no:'CUS1',to_customer_no:'CUS2',
    from_version:1,to_version:1,actor_id:'staff',reason:'verified',request_id:'merge'}))
  await pg.query(`INSERT INTO d4u_customer_refresh_session(id,customer_id,family_id,token_hash,expires_at)
    SELECT id,id,id,id,now()+interval '1 day' FROM customer`)
  process.env.ACCOUNT_ORDER_MASTER_ENABLED='false'
  await get('a','',404)
  process.env.ACCOUNT_ORDER_MASTER_ENABLED='true'
  await t.test('bearer family and ownership scope precede list, search, totals and detail',async()=>{
    await get('','',401)
    for (const id of ['a','b','d']) {
      const page=await get(id)
      assert.equal(page.count,2)
      assert.deepEqual(page.orders.map((o:any)=>o.id).sort(),['piece','sku'])
      assert.equal((await get(id,'?q=CT-older')).count,1)
      assert.equal((await get(id,'?fulfillment_mode=standard')).count,1)
      assert.equal((await get(id,'?limit=1&offset=9')).count,2)
      assert.equal((await get(id,'?q=Private')).count,0)
    }
    await get('b','?customer_no=CUS3',400)
    await get('b','/piece?customer_no=CUS3',400)
    for (const id of ['other','orphan','test','deleted','draft','missing','CD26DEC0123'])
      assert.deepEqual(await get('b','/'+id,404),{code:'ORDER_NOT_FOUND'})
    await get('c','/piece',404)
  })
  await t.test('formal family controls list and detail despite a held Flow source',async()=>{
    for (const bucket of ['C3_MULTI_EMAIL','C1_MULTI_CUS']) {
      await pg.query(`UPDATE d4u_flow_order_staging SET audit_bucket=$1,link_source='hold',
        flow_email_normalized='b@example.test' WHERE source_key='flow'`,[bucket])
      assert.equal((await get('b')).count,2)
      assert.equal((await get('b','/piece')).order.id,'piece')
    }
    await pg.query("UPDATE d4u_customer_profile SET audit_status='conflict_multi_cus' WHERE customer_no='CUS2'")
    await get('b','',403)
    await get('a','/piece',403)
    await pg.query("UPDATE d4u_customer_profile SET audit_status='clean' WHERE customer_no='CUS2'")
    await pg.query("UPDATE d4u_flow_order_staging SET audit_bucket='BAD_ORDER_NO' WHERE source_key='flow'")
    assert.equal((await get('b')).count,1)
    await get('b','/piece',404)
    await pg.query("UPDATE d4u_flow_order_staging SET audit_bucket='A1_LINKED',link_source='unlinked',flow_email_normalized=NULL WHERE source_key='flow'")
  })
  await t.test('reference B, milestones, isolated payments and authorized four gallery buckets',async()=>{
    const {order}=await get('d','/piece')
    assert.deepEqual(order.thresholds.stages.map((s:any)=>s.threshold_cents),['10000','40000','85000','153500'])
    assert.equal(order.balance_cents,'113500')
    assert.equal(order.current_stage,'cad')
    assert.equal(Object.keys(order.milestones).length,6)
    assert.equal(order.tracking_number,'TRACK')
    assert.deepEqual(Object.values(order.stage_media).map((a:any)=>a.length),[1,1,3,2])
    assert.doesNotMatch(JSON.stringify(order),/hidden|ambiguous|standard\.jpg/)
    assert.deepEqual(order.payments.map((p:any)=>p.amount_cents).sort(),['1000','41000'])
    assert.deepEqual(order.pending_payments,[{amount_cents:'1000',bill_total_cents:'1000',payment_path:'/pay/'+'a'.repeat(43)}])
    const {order:standard}=await get('a','/sku')
    assert.deepEqual(standard.items,[{title:'Silver',sku:'A',quantity:'2'}])
    assert.equal(standard.paid_ratio_bps,10000)
    assert.equal(standard.balance_cents,'500')
    assert.equal(standard.preview_url,null)
    assert.deepEqual(standard.stage_media_groups.map(g=>g.bucket),['sketch','cad','wax','casting','finished'])
    assert.deepEqual(standard.stage_media_groups.map(g=>g.versions.length),[0,1,0,0,0])
    assert.deepEqual(standard.stage_media.cad,standard.stage_media_groups[1].versions[0].media)
    for (const key of ['thresholds','current_stage','milestones']) assert.ok(!(key in standard))
  })
  await t.test('standard detail publishes the latest visible version per stage',async()=>{
    await pg.query(`INSERT INTO d4u_order_stage_media
      (id,order_id,order_no,source_system,source_report_id,gallery_kind,media_type,media_url,snapshot_at,is_visible,version_no)
      SELECT 'std'||n,'sku','CD26DEC0124','website_admin','std'||n,'finished','image',
        'https://img.3654u.top/std'||n||'.jpg',now(),n<>3,least(n,2) FROM generate_series(1,17) n`)
    const {order}=await get('a','/sku')
    assert.deepEqual(order.stage_media_groups.map(g=>g.bucket),['sketch','cad','wax','casting','finished'])
    assert.equal(order.stage_media_groups[1].versions[0].media[0].url,'https://img.3654u.top/standard.jpg')
    assert.deepEqual(order.stage_media_groups[4].versions.map(v=>v.version_no),[2])
    assert.equal(order.stage_media_groups[4].max_items_per_version,15)
    assert.equal(order.stage_media_groups[4].versions[0].media.length,15)
    assert.equal(order.stage_media.finished.length,15)
    assert.doesNotMatch(JSON.stringify(order),/std3|milestones|thresholds/)
  })
  await t.test('detail and flat fallback show only the latest visible revision per stage',async()=>{
    await seedSketchVersions(pg,'piece')
    await pg.query(`INSERT INTO d4u_order_stage_version(id,order_id,stage_bucket,version_no)
      SELECT 'OSV_'||repeat(n::text,32),'piece','sketch',n FROM generate_series(3,4) n;
      INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,gallery_kind,
        media_type,media_url,snapshot_at,is_visible,version_no,stage_version_id,uploaded_by)
      VALUES ('new3','piece','CD26DEC0123','website_admin','file3','sketch','image',
        'https://img.3654u.top/hidden3.webp',now(),false,3,'OSV_'||repeat('3',32),'staff-1')`)
    for (const version_no of [2,1]) {
      if (version_no===1) await pg.query(`UPDATE d4u_order_stage_media SET is_visible=false
        WHERE order_id='piece' AND gallery_kind='sketch' AND version_no=2`)
      const {order}=await get('a','/piece')
      const media=Array.from({length:version_no+3},(_,i)=>({type:'image',version_no,
        url:`https://img.3654u.top/sketch-${version_no}-${i+1}.jpg`}))
      assert.deepEqual(order.stage_media_groups.map((g:any)=>g.bucket),['sketch','cad','wax','casting','finished'])
      assert.deepEqual(order.stage_media_groups.map((g:any)=>g.max_items_per_version),[9,9,9,9,15])
      assert.deepEqual(order.stage_media_groups[0].versions,[{version_no,media}])
      assert.deepEqual(order.stage_media.sketch,media)
      assert.equal(order.preview_url,media[0].url)
      assert.deepEqual(order.stage_media.cad,[{type:'image',url:'https://img.3654u.top/cad.jpg',version_no:1}])
      assert.doesNotMatch(JSON.stringify(order),/uploaded_by|created_by|stage_version_id|revision_note|private revision|33333333|ambiguous|hidden/)
    }
  })
  await t.test('a hidden image cannot resurface as the cover',async()=>{
    await pg.query("UPDATE d4u_order SET preview_url='https://img.3654u.top/hidden.jpg' WHERE id='piece'")
    assert.equal((await get('a','/piece')).order.preview_url,null)
    assert.equal((await get('b','?fulfillment_mode=bespoke')).orders[0].preview_url,null)
  })
  await t.test('the full combined card must be in scope, including targets outside the current detail',async()=>{
    await pg.query(`INSERT INTO d4u_custom_order(id,order_no,customer_id,customer_email,title,product_id,variant_id,sku,product_classification,
      product_total_cents,threshold_policy_code,threshold_policy_snapshot_json,spec_json,staff_id,status)
      VALUES ('co_two','CO2','a','a@example.test','Ring','p','v','sku','ring',150000,'policy','{}','{}','staff','active');
      INSERT INTO d4u_order_source(id,source_system,source_key,order_id) VALUES ('two','legacy_custom_order','co_two','other');
      UPDATE d4u_custom_payment_card SET items_json='[{"custom_order_id":"co_one","suggested_amount_cents":600},
        {"custom_order_id":"co_two","suggested_amount_cents":400}]' WHERE id='m'`)
    const cards=async()=> (await get('a','/piece')).order.pending_payments
    assert.equal((await cards()).length,1)
    await pg.query("UPDATE d4u_order SET customer_no='CUS2' WHERE id='other'")
    assert.ok((await cards()).some((p:any)=>p.amount_cents==='600' && p.bill_total_cents==='1000'))
    await pg.query("UPDATE d4u_order SET customer_no='CUS3' WHERE id='other'")
    assert.equal((await cards()).length,1)
  })
  await t.test('invoice links require a verified owner, exact order binding and no prior authorization',async()=>{
    await pg.query(`INSERT INTO "order"(id,display_id,customer_id,currency_code,status,metadata)
      VALUES ('invoice',123,'b','usd','pending','{"is_invoice":true}');
      INSERT INTO d4u_content_record(id,key,payload) VALUES ('inv','invoice:123',
        jsonb_build_object('owner_id','b','order_id','invoice','display_id',123,'payment_collection_id','pc',
          'token',repeat('a',64),'currency_code','usd','amount','5.00','note','secret'));
      INSERT INTO payment_collection(id,currency_code,amount,raw_amount,status) VALUES ('pc','usd',5,'{}','not_paid');
      INSERT INTO order_payment_collection(id,payment_collection_id,order_id) VALUES ('op','pc','invoice')`)
    const bills=async()=> (await get('a','/sku')).order.pending_payments
    assert.deepEqual(await bills(),[])
    await pg.query(`INSERT INTO d4u_order_source(id,source_system,source_key,order_id)
      VALUES ('invoice-source','medusa_native','invoice','sku')`)
    const [bill]=await bills()
    assert.match(bill.payment_path,/^\/pay\/inv_/)
    assert.equal(bill.amount_cents,'500')
    assert.ok(!bill.payment_path.includes('a'.repeat(64)))
    await pg.query("UPDATE payment_collection SET authorized_amount=5 WHERE id='pc'")
    assert.deepEqual(await bills(),[])
    await pg.query(`UPDATE payment_collection SET authorized_amount=0 WHERE id='pc';
      UPDATE d4u_content_record SET payload=payload||'{"owner_id":"c"}' WHERE key='invoice:123'`)
    assert.deepEqual(await bills(),[])
  })
  await t.test('a targeted staff invoice needs no native source or login, and is hidden in staff preview',async()=>{
    await pg.query(`UPDATE "order" SET customer_id=NULL WHERE id='invoice';
      UPDATE d4u_content_record SET payload=payload||'{"owner_id":null,"target_order_id":"piece"}' WHERE key='invoice:123';
      UPDATE d4u_staff_direct_grant SET permissions='{customers,orders,custom-orders}'`)
    const invoices=async()=> (await get('a','/piece')).order.pending_payments.filter((p:any)=>p.payment_path.startsWith('/pay/inv_'))
    const [bill]=await invoices()
    assert.equal(bill.amount_cents,'500')
    assert.equal(bill.bill_total_cents,'500')
    assert.deepEqual((await get('b','/sku')).order.pending_payments,[])
    await pg.query(`INSERT INTO customer(id,email,has_account) VALUES ('contact','contact@example.test',false);
      UPDATE "order" SET customer_id='contact' WHERE id='invoice';
      UPDATE d4u_content_record SET payload=payload||'{"owner_id":"contact"}' WHERE key='invoice:123'`)
    assert.deepEqual(await invoices(),[bill])
    const view=await preview('a')
    assert.deepEqual((await (await view('/unified-orders/piece')).json()).order.pending_payments,[])
    await pg.query("UPDATE payment_collection SET status='completed',captured_amount=5 WHERE id='pc'")
    assert.deepEqual(await invoices(),[])
    await pg.query(`UPDATE payment_collection SET status='not_paid',captured_amount=0 WHERE id='pc';
      UPDATE "order" SET status='canceled' WHERE id='invoice'`)
    assert.deepEqual(await invoices(),[])
    await pg.query(`UPDATE "order" SET status='pending',customer_id='c' WHERE id='invoice';
      UPDATE d4u_content_record SET payload=payload||'{"owner_id":"c"}' WHERE key='invoice:123'`)
    assert.deepEqual(await invoices(),[])
  })
  await t.test('money stays exact beyond Number precision and missing total stays unknown',async()=>{
    await pg.query("UPDATE d4u_order SET grand_total_cents=9007199254740997 WHERE id='sku'")
    assert.equal((await get('b','/sku')).order.balance_cents,'9007199254730997')
    await pg.query("UPDATE d4u_order SET grand_total_cents=NULL,product_total_cents=NULL WHERE id='sku'")
    const {order}=await get('d','/sku')
    assert.equal(order.balance_cents,null)
    assert.equal(order.paid_ratio_bps,null)
  })
  await t.test('IAM preview can only narrow issued scope, never receives a pay capability',async()=>{
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{customers,orders}'")
    const limited=await preview('b',false)
    const page=await limited('/unified-orders')
    assert.equal(page.status,200)
    assert.equal((await page.json()).count,1)
    const {order:sku}=await (await limited('/unified-orders/sku')).json()
    assert.deepEqual(sku.stage_media_groups.map(g=>g.bucket),['sketch','cad','wax','casting','finished'])
    assert.equal(sku.stage_media.cad.length,1)
    assert.deepEqual(sku.pending_payments,[])
    assert.doesNotMatch(JSON.stringify(sku),/std3\.jpg|uploaded_by|revision_note/)
    assert.equal((await limited('/unified-orders/piece')).status,404)
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{customers,orders,custom-orders}'")
    assert.equal((await limited('/unified-orders/piece')).status,404)
    const view=await preview('b')
    const response=await view('/unified-orders/piece')
    assert.equal(response.status,200)
    assert.match(response.headers.get('cache-control')??'',/no-store/)
    const {order}=await response.json()
    assert.deepEqual(order.pending_payments,[])
    assert.equal(order.stage_media.cad.length,1)
    assert.equal((await view('/unified-orders/other')).status,404)
    await pg.query("UPDATE d4u_customer_profile SET version=version+1 WHERE customer_no='CUS2'")
    assert.equal((await view('/unified-orders')).status,401)
  })
  await t.test('draft links stay null and a manual return immediately lowers account totals without leaking proof',async()=>{
    await pg.query(`UPDATE d4u_order SET line_items='[{"product_id":"draft","product_handle":"hidden",
      "product_title":"Custom","is_generic_custom_product":true,"quantity":"1"}]' WHERE id='piece'`)
    await db.run(work=>recordManualRefund(work,'piece','staff',{amount_cents:1000,idempotency_key:'store-1',
      reason:'secret',external_refund_ref:'private-ref',refund_channel:'other',source_payment_link_id:'1'}))
    const {order}=await get('b','/piece')
    assert.equal(order.product_public_url,null)
    assert.equal(order.is_generic_custom_product,true)
    assert.equal(order.product_handle,null)
    assert.equal(order.total_paid_cents,'39000')
    assert.equal(order.payments.filter(p=>p.kind==='refunded').length,2)
    const row=(await get('b')).orders.find(o=>o.id==='piece')
    assert.equal(row.total_paid_cents,'39000')
    assert.equal(row.product_public_url,null)
    assert.equal(row.paid_ratio_bps,2600)
  })
  await t.test('identity revocation, frozen root and logout fail closed',async()=>{
    await pg.query("UPDATE d4u_customer_identity SET status='revoked' WHERE medusa_customer_id='d'")
    await get('d','/piece',403)
    await pg.query("UPDATE d4u_customer_profile SET status='hold' WHERE customer_no='CUS2'")
    await get('a','',403)
    await pg.query("UPDATE d4u_customer_refresh_session SET revoked_at=now() WHERE customer_id='c'")
    await get('c','/other',401)
  })
})
