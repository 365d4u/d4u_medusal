import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import type { Pool } from 'pg'
import { DIRECT_UPLOAD_CACHE_CONTROL, type AdminOrderProgressQueueResponse } from '../src/shared/contracts'
import { readStoreOrders } from '../src/modules/customer-account/store-orders'
import { accountDatabase } from '../src/modules/customer-account/database'
import { getUnifiedOrderDetail, updateUnifiedOrderMilestones } from '../src/modules/customer-account/order-master'
import { commitOrderStageMedia, createOrderStageMediaVersion, presignOrderStageMediaUpload } from '../src/modules/customer-account/order-stage-media-actions'
import { Migration20261224064800 } from '../src/modules/customer-account/migrations/Migration20261224064800'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'

export async function exerciseProgressQueue(db:Pool,origin:string) {
  const queue='/admin/order-progress-queue', links='/admin/order-progress-links'
  const request=async(path:string,body?:unknown,status=200,staff='orders')=>{
    const response=await fetch(origin+path,{headers:{'content-type':'application/json',staff,'x-forwarded-for':'192.0.2.121'},
      ...(body?{method:'POST',body:JSON.stringify(body)}:{})})
    const result=await response.json()
    assert.equal(response.status,status,JSON.stringify(result))
    return result
  }
  const list=(query=''):Promise<AdminOrderProgressQueueResponse>=>request(queue+query)
  const issue=(id:string,amount_cents=0,status=201)=>request(links,{items:[{order_id:id,amount_cents}],create_short_link:false},status)
  const token=(notice:{track_url:string})=>notice.track_url.split('/').pop()
  const row=async(id:string)=>(await db.query('SELECT * FROM d4u_order_progress_queue WHERE order_id=$1',[id])).rows[0]
  const accounts=accountDatabase(db)
  const actor={actor_id:'staff_514'}
  const upload=(id:string,version_no:number,is_visible=true,stage_bucket='cad')=>accounts.run(async work=>{
    const input={stage_bucket,version_no,media_type:'image'}
    const signed=await presignOrderStageMediaUpload(work,id,{...input,content_type:'image/webp',byte_size:99,
      content_sha256:randomBytes(32).toString('hex'),filename:'ring.webp'},actor)
    return commitOrderStageMedia(work,id,{...input,is_visible,r2_key:signed.r2_key,media_url:signed.media_url},actor,
      async()=>({ContentType:'image/webp',ContentLength:99,CacheControl:DIRECT_UPLOAD_CACHE_CONTROL}))
  })
  Object.assign(process.env,{MEDUSA_MEDIA_PROVIDER:'r2',STOREFRONT_URL:'http://localhost:3000',PUBLIC_BACKEND_URL:'http://localhost:9000',
    R2_ENDPOINT:'https://'+'0'.repeat(32)+'.r2.cloudflarestorage.com',R2_ACCESS_KEY_ID:'fake',R2_SECRET_ACCESS_KEY:'fake',
    R2_PUBLIC_URL:'https://img.3654u.top',R2_BUCKET:'local-only',R2_PREFIX:'test_c365/medusa/'})
  await db.query(`INSERT INTO customer(id,email) VALUES ('cus_queue','queue@example.test');
    INSERT INTO d4u_customer_profile(customer_no,display_name) VALUES ('CUS6481','Ada West'),('CUS6482','Ada'),('CUS6483','Ava');
    INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,is_primary)
      VALUES ('CID_'||repeat('4',32),'CUS6481','queue@example.test','cus_queue',true);
    INSERT INTO d4u_order(id,order_no,customer_no,origin,fulfillment_mode,title,status,current_stage,
        product_total_cents,grand_total_cents,total_paid_cents,is_test)
      SELECT 'ORD_Q'||n,'CD648'||n,CASE WHEN n=1 THEN 'CUS6482' WHEN n=6 THEN 'CUS6483' ELSE 'CUS6481' END,
        'website_admin',CASE WHEN n=9 THEN 'standard' ELSE 'bespoke' END,'  雪花   Sapphire · 18K  ',
        CASE n WHEN 10 THEN 'review' WHEN 11 THEN 'hold' WHEN 12 THEN 'cancelled' WHEN 13 THEN 'completed' ELSE 'active' END,
        CASE n WHEN 2 THEN 'production' WHEN 3 THEN 'sketch' WHEN 14 THEN 'ready' ELSE 'cad' END,
        CASE WHEN n<>5 THEN 100000 END,CASE WHEN n<>5 THEN 100000 END,CASE WHEN n=4 THEN 60000 ELSE 10000 END,n=8
      FROM generate_series(1,16) n;
    INSERT INTO d4u_order_stage_media(id,source_system,source_report_id,order_id,order_no,gallery_kind,media_type,media_url,snapshot_at,is_visible)
      SELECT id||kind,'website_admin',id||kind,id,order_no,kind,'image','https://img.3654u.top/'||kind||'.jpg',
        now()-CASE WHEN kind='wax' THEN interval '2 days' ELSE interval '1 day' END,id<>'ORD_Q15'
      FROM d4u_order CROSS JOIN unnest(ARRAY['sketch','cad','wax','casting','finished']) kind
      WHERE id LIKE 'ORD_Q%' AND id<>'ORD_Q1' AND
        ((current_stage='production' AND kind IN ('wax','casting','finished')) OR
          (kind='sketch' AND id IN ('ORD_Q3','ORD_Q16')) OR (kind='cad' AND id NOT IN ('ORD_Q2','ORD_Q3','ORD_Q16')))`)
  await request(queue,undefined,403,'products')
  await request(queue+'?bucket=invalid',undefined,400)
  await upload('ORD_Q1',1,false)
  assert.equal(await row('ORD_Q1'),undefined)
  await upload('ORD_Q1',1)
  assert.equal((await row('ORD_Q1')).status,'pending')
  for (const n of [8,10,11,13,14]) {
    await upload('ORD_Q'+n,1)
    assert.equal(await row('ORD_Q'+n),undefined)
  }
  await db.query("UPDATE d4u_customer_profile SET status='merged',merged_into_customer_no='CUS6481' WHERE customer_no='CUS6482'")
  const cli=async(...args:string[])=>JSON.parse((await promisify(execFile)(process.execPath,
    ['-r','ts-node/register','src/scripts/backfill-order-progress-queue.ts',...args])).stdout)
  const dry=await cli()
  assert.deepEqual(dry,{mode:'dry-run',count:8,inserted:0,by_bucket:{cad:5,sketch:2,finished:1}})
  assert.equal(await row('ORD_Q2'),undefined)
  assert.equal((await cli('--apply')).inserted,8)
  delete process.env.ORDER_PROGRESS_PAYMENT_ENABLED
  const readonly=await list('?q=queue%40example.test')
  assert.deepEqual(readonly.transition_capabilities,{order_progress_payment_enabled:false,custom_order_admin_mutations_enabled:false})
  const [notifications]=readonly.groups
  assert.equal(notifications.total_suggested_cents,'0')
  assert.ok(notifications.orders.every(o=>o.suggested_amount_cents==='0'))
  const priced=notifications.orders.find(o=>o.order_id==='ORD_Q1')!
  assert.deepEqual([priced.grand_total_cents,priced.total_paid_cents,priced.remaining_cents],['100000','10000','90000'])
  process.env.ORDER_PROGRESS_PAYMENT_ENABLED='true'
  const page=await list('?q=queue%40example.test')
  assert.equal(page.total_customers,1)
  assert.equal(page.total_orders,8)
  assert.equal(page.counts.pending,9)
  assert.deepEqual(page.counts.by_bucket,{cad:6,sketch:2,wax:0,casting:0,finished:1})
  const [group]=page.groups
  assert.equal(group.customer_no,'CUS6481')
  assert.equal(group.can_collect,true)
  assert.equal(group.orders[0].order_id,'ORD_Q1')
  const find=(n:number)=>group.orders.find(o=>o.order_id==='ORD_Q'+n)!
  assert.equal(find(1).suggested_amount_cents,'50000')
  assert.equal(find(2).notify_bucket,'finished')
  assert.equal(find(2).suggested_amount_cents,'90000')
  assert.equal(find(3).suggested_amount_cents,'20000')
  assert.equal(find(4).threshold_status,'met_threshold')
  assert.equal(find(4).suggested_amount_cents,'0')
  assert.equal(find(5).threshold_status,'unpriced')
  assert.equal(find(9).notify_bucket,'cad')
  assert.equal(find(9).suggested_amount_cents,find(1).suggested_amount_cents)
  // The visible sketch remains eligible even when fulfillment has advanced to CAD.
  assert.equal(find(16).notify_bucket,'sketch')
  assert.equal(group.total_suggested_cents,'280000')
  assert.equal((await list('?bucket=cad&q=Ada')).total_orders,5)
  assert.equal((await list('?q=Sapphire&limit=1&offset=1')).groups[0].customer_no,'CUS6483')
  assert.equal((await list('?q=CD6483')).total_orders,1)
  assert.equal((await list('?q=missing')).counts.pending,9)

  delete process.env.ORDER_PROGRESS_PAYMENT_ENABLED
  const first=await issue('ORD_Q1')
  assert.equal((await row('ORD_Q1')).status,'notified')
  assert.equal((await getUnifiedOrderDetail(db,'ORD_Q1')).latest_progress_status?.latest_link_id,first.id)
  await request('/store/track/confirm',{token:token(first),mode:'all'})
  assert.equal((await row('ORD_Q1')).status,'confirmed')
  await accounts.run(work=>createOrderStageMediaVersion(work,'ORD_Q1',{stage_bucket:'cad'},actor))
  await upload('ORD_Q1',2)
  const revised=await row('ORD_Q1')
  assert.equal(revised.status,'pending')
  assert.equal(revised.version_no,2)
  assert.equal(revised.trigger_source,'new_version')
  assert.equal(revised.customer_no,'CUS6481')
  assert.equal(revised.latest_link_id,null)
  assert.equal(revised.confirmed_at,null)
  const second=await issue('ORD_Q1')
  await request('/store/track/confirm',{token:token(first),mode:'all'})
  await request(links+'/'+first.id+'/revoke',{})
  assert.equal((await row('ORD_Q1')).status,'notified')
  await request(links+'/'+second.id+'/revoke',{})
  assert.equal((await row('ORD_Q1')).status,'pending')
  assert.equal((await request(links+'?status=revoked&customer_no=CUS6482&q=CD6481')).count,2)
  await request(queue+'/ORD_Q1/dismiss',{},403,'products')
  await request(queue+'/ORD_Q1/dismiss',{})
  await request(queue+'/ORD_Q1/dismiss',{},409)
  assert.equal((await row('ORD_Q1')).dismissed_by,'staff_514')
  await auditQueue.flush()
  assert.equal((await db.query(`SELECT count(*)::int n FROM d4u_staff_audit_log
    WHERE resource_id='ORD_Q1' AND resource_type='order-progress-queue' AND outcome='success'`)).rows[0].n,1)
  process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
  process.env.ORDER_PROGRESS_PAYMENT_ENABLED='true'
  await accounts.run(w=>updateUnifiedOrderMilestones(w,{id:'ORD_Q3',version:1,status:'ready'}))
  await accounts.run(w=>updateUnifiedOrderMilestones(w,{id:'ORD_Q6',version:1,status:'cancelled'}))
  assert.equal((await row('ORD_Q3')).status,'confirmed')
  assert.equal((await row('ORD_Q6')).status,'dismissed')
  assert.equal((await issue('ORD_Q5',1,400)).code,'ORDER_PRICE_REQUIRED')
  const unpriced=await issue('ORD_Q5')
  assert.equal((await request('/store/track/confirm',{token:token(unpriced),mode:'all'})).status,'confirmed_no_payment')
  const notice=await request(links,{create_short_link:false,items:[
    {order_id:'ORD_Q2',amount_cents:30000},{order_id:'ORD_Q7',amount_cents:30000},{order_id:'ORD_Q16',amount_cents:20000}]},201)
  const bearer=token(notice)
  const track=()=>request('/store/track/resolve',{token:bearer})
  const confirm=()=>request('/store/track/confirm',{token:bearer,mode:'all'})
  const data=await track()
  assert.equal(data.items[0].focus_stage,'finished')
  assert.equal(data.items[0].milestone_label,'Final Balance')
  const quick=await request(links+'/orders?customer_no=CUS6481')
  assert.equal(quick.orders.find(o=>o.order_id==='ORD_Q2').media_counts.finished,1)
  assert.equal(data.items[0].product_title,'雪花 Sapphire · 18K')
  assert.equal(data.items[0].media_groups[4].media[0].url,'https://img.3654u.top/finished.jpg')
  assert.equal((await row('ORD_Q16')).status,'notified')
  const original=await confirm()
  assert.equal(original.total_amount_cents,80000)
  await db.query(`UPDATE d4u_order SET total_paid_cents=CASE id WHEN 'ORD_Q2' THEN 100000 ELSE 95000 END
    WHERE id IN ('ORD_Q2','ORD_Q7')`)
  const changed=await track()
  assert.deepEqual(changed.items.map(i=>i.next_amount_cents),[0,5000,20000])
  assert.ok(changed.items.every(i=>i.payment_url===null))
  const adjusted=await confirm()
  assert.equal(adjusted.total_amount_cents,25000)
  assert.notEqual(adjusted.payment_url,original.payment_url)
  assert.equal((await confirm()).payment_url,adjusted.payment_url)
  const shortened=await request(links,{items:[{order_id:'ORD_Q4',amount_cents:0}],create_short_link:true},201)
  await request('/admin/short-links/p/'+shortened.short_url.split('/').pop()+'/revoke',{},200,'short-links')
  assert.equal((await row('ORD_Q4')).status,'pending')
  const pending=await issue('ORD_Q4')
  assert.equal((await cli('--apply')).inserted,0)
  await upload('ORD_Q9',1,true,'wax')
  const wax=(await list('?bucket=wax&q=CD6489')).groups[0].orders[0]
  assert.deepEqual([wax.notify_bucket,wax.threshold_status,wax.suggested_amount_cents],['wax','production_update','0'])
  delete process.env.ORDER_PROGRESS_PAYMENT_ENABLED
  await upload('ORD_Q9',1,true,'finished')
  const filtered=await list('?bucket=finished&q=CD6489')
  assert.equal(filtered.total_orders,1)
  const standard=filtered.groups[0].orders[0]
  assert.deepEqual([standard.fulfillment_mode,standard.notify_bucket,standard.media_count,standard.suggested_amount_cents],
    ['standard','finished',1,'0'])
  assert.equal((await list('?bucket=cad&q=CD6489')).total_orders,0)
  process.env.ORDER_PROGRESS_PAYMENT_ENABLED='true'
  const down=new Migration20261224064800(null!,null!)
  await down.down()
  assert.deepEqual(down.getQueries(),[])
  const replay=new Migration20261224064800(null!,null!)
  await replay.up()
  for (let run=0;run<2;run++) for (const sql of replay.getQueries()) await db.query(String(sql))
  assert.equal((await row('ORD_Q4')).latest_link_id,pending.id)
  assert.equal((await row('ORD_Q1')).status,'dismissed')
  assert.equal((await row('ORD_Q5')).status,'confirmed')

  process.env.ACCOUNT_ORDER_MASTER_ENABLED='true'
  // The formal directory has already split or reconciled these old imports.
  for (const [customer,number,bucket,flags] of [
    ['CUS010814','CD26DEC0887','C3_MULTI_EMAIL',['bad_email','multi_email_in_field']],
    ['CUS013555','CD26JAN0923','C1_MULTI_CUS',['multi_cus_same_email']],
  ] as const) {
    const id='ORD_'+number,email=customer.toLowerCase()+'@example.test'
    await db.query("INSERT INTO d4u_customer_profile(customer_no,audit_status) VALUES ($1,'conflict_multi_cus')",[customer])
    for (const address of bucket==='C3_MULTI_EMAIL'?[email,'secondary@example.test']:[email]) {
      await db.query("INSERT INTO customer(id,email,has_account) VALUES (md5($1),$1,true)",[address])
      await db.query(`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,is_primary)
        VALUES ('CID_'||upper(md5($1)),$2,$1,md5($1),$1=$3)`,[address,customer,email])
    }
    await db.query(`INSERT INTO d4u_order(id,order_no,customer_no,origin,fulfillment_mode,title,status,current_stage)
      VALUES ($1,$2,$3,'legacy_flow','bespoke','Ring','active','sketch')`,[id,number,customer])
    await db.query(`INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,flow_cus_id,
        flow_email_normalized,order_no,status,audit_bucket,link_source,issue_flags)
      VALUES ('FS_'||upper(md5($1)),$1,$1,$2,$3,$1,'old',$4,'hold',$5)`,
      [number,customer,email,bucket,JSON.stringify(flags)])
    await db.query(`INSERT INTO d4u_order_source(id,order_id,source_system,source_key)
      VALUES ($1,$1,'flow_staging','FS_'||upper(md5($2)))`,[id,number])
    await upload(id,1,true,'sketch')
    assert.equal(await row(id),undefined)
    await issue(id,0,400)
    const account=()=>accounts.run(async work=>{
      const {rows:[owner]}=await work.query('SELECT id FROM customer WHERE email=$1',[email])
      return readStoreOrders(work,owner.id,email,{preview:false},{query:{}})
    })
    await assert.rejects(account(),{code:'ORDER_ACCESS_DENIED'})
    await db.query("UPDATE d4u_customer_profile SET audit_status='ok' WHERE customer_no=$1",[customer])
    await upload(id,1,true,'sketch')
    assert.equal((await row(id)).status,'pending')
    assert.equal((await list('?q='+number)).groups[0].customer_email,email)
    const page=await account()
    assert.ok('orders' in page)
    assert.deepEqual(page.orders.map(o=>o.order_no),[number])
    const notice=await request(links,{items:[{order_id:id,amount_cents:0}],create_short_link:true},201)
    assert.ok(notice.short_url)
    const [piece]=(await request('/store/track/resolve',{token:token(notice)})).items
    assert.equal(piece.order_no,number)
    assert.equal(piece.media_groups.find((g:{kind:string})=>g.kind==='sketch').media.length,2)
  }
}
