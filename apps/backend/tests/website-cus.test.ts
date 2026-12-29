import assert from 'node:assert/strict'
import { once } from 'node:events'
import { realpath } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { sign } from 'jsonwebtoken'
import { DIRECT_UPLOAD_CACHE_CONTROL, flowBatch } from '../src/shared/contracts'
import { accountService, type AccountDependencies } from '../src/modules/customer-account/account'
import { AccountError } from '../src/modules/customer-account/errors'
import { accountDatabase } from '../src/modules/customer-account/database'
import { allocateNextCustomerNo,createCustomerProfile,websiteCusIssuanceEnabled } from '../src/modules/customer-account/customer-master'
import { applyFlowBatch } from '../src/modules/customer-account/flow-sync'
import { blockedImportEmails } from '../src/modules/customer-account/flow-customer-import'
import { projectPaidOrder } from '../src/modules/customer-account/paid-order-projection'
import { commitOrderStageMedia,presignOrderStageMediaUpload } from '../src/modules/customer-account/order-stage-media-actions'
import { searchProgressCustomers,progressCustomerOrders } from '../src/modules/customer-account/progress-read'
import { listProgressQueue } from '../src/modules/customer-account/progress-queue-read'
import { asValue } from '@medusajs/framework/awilix'
import { customizationRuntime } from '../src/adapters/medusa-customization-acl'
import { issueProgressLink,listProgressLinks,revokeProgressLink } from '../src/modules/customer-account/order-progress'
import { database } from '../src/modules/payment-shared/security'
import { masterRouter } from './master-iam-fixture'
import { seedNativeOrders } from './paid-order-fixture'

test('only explicit true permits allocation, including manual creation',async t=>{
  const saved={...process.env}
  t.after(()=>{process.env=saved})
  for (const value of [undefined,'','1','TRUE','false']) {
    if (value===undefined) delete process.env.WEBSITE_CUS_ISSUANCE_ENABLED
    else process.env.WEBSITE_CUS_ISSUANCE_ENABLED=value
    assert.equal(websiteCusIssuanceEnabled(),false)
    const error={status:409,code:'CUS_ISSUANCE_MANAGED_BY_FLOW'}
    await assert.rejects(allocateNextCustomerNo(null!),error)
    await assert.rejects(createCustomerProfile(null!,null!,'actor'),error)
  }
  process.env.WEBSITE_CUS_ISSUANCE_ENABLED='true'
  assert.equal(websiteCusIssuanceEnabled(),true)
})

// Empty local Medusa template plus apps/shortlink schema and local shortlink build.
if (process.env.WEBSITE_CUS_TEST_PG_DIR) test('PG17 Flow-only issuance, native orders and progress',async t=>{
  const url=new URL(process.env.DATABASE_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(+url.port>10000 && !url.search && !url.password && url.pathname==='/website_716')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const pg=database(url.href), db=accountDatabase(pg)
  t.after(()=>pg.end())
  const one=async(sql:string,...args:unknown[])=>(await pg.query(sql,args)).rows[0]
  const info=await one("SELECT current_setting('data_directory') dir,current_setting('server_version_num') ver")
  assert.equal(Math.floor(+info.ver/10000),17)
  assert.equal(await realpath(info.dir),await realpath(process.env.WEBSITE_CUS_TEST_PG_DIR!))
  assert.equal((await one('SELECT count(*) n FROM customer')).n,'0')
  delete process.env.WEBSITE_CUS_ISSUANCE_ENABLED
  delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
  process.env.ACCOUNT_ORDER_MASTER_ENABLED='true'
  const seq=()=>one('SELECT last_value,is_called FROM d4u_customer_no_seq')
  const before=await seq()
  let code=''
  const find=async(email:string)=>{
    const {rows}=await pg.query('SELECT * FROM customer WHERE email=$1 AND deleted_at IS NULL',[email])
    if (rows.length>1) throw new AccountError(409,'IDENTITY_CONFLICT')
    return rows[0]
  }
  const deps={db,secret:'local',mailer:()=>async (_:string,_purpose:string,otp:string)=>{code=otp},
    google:async()=>({subject:'google',email:'other@example.test',email_authoritative:true,allow_nonce_less_native:true}),
    native:{get:(id:string)=>one('SELECT * FROM customer WHERE id=$1',id),find,
      ensure:async(email:string)=>await find(email)??one('INSERT INTO customer(id,email,has_account) VALUES($1,$2,true) RETURNING *',
        email.split('@')[0],email),
      hasPassword:async()=>false,passwordProviders:async()=>[],assertNoMfa:async()=>{},
      jwt:async(id:string,meta:object)=>sign({actor_type:'customer',actor_id:id,auth_identity_id:'auth'+id,
        app_metadata:{...meta,d4u_account_access:true}},process.env.JWT_SECRET!),
    }} as unknown as AccountDependencies
  const service=accountService(deps)
  const {origin,api,scope}=await masterRouter(t,'/admin',deps)
  // Informational progress uses the real PG reader and transaction adapter.
  // These native module services must never be called for a zero-amount link.
  for (const key of ['order','product','customer']) scope.register(key,asValue({}))
  const otp=async(email:string)=>{
    await service.requestOtp({email},'local')
    return service.verifyOtp({email,code})
  }
  const get=async(token:string,path='',status=200)=>{
    const response=await fetch(origin+'/store/account/orders/unified'+path,
      {headers:{'x-publishable-api-key':'pk_test',authorization:'Bearer '+token}})
    const body=await response.json()
    assert.equal(response.status,status,body.code)
    return body
  }
  const apply=(batch:unknown)=>db.run(work=>work.transaction(tx=>applyFlowBatch(tx,flowBatch.parse(batch))))
  const buyer=await otp('buyer@example.test'),other=await service.google({id_token:'local'})
  await t.test('OTP and Google sessions, guests and admin cannot issue, existing Flow mailboxes still bind',async()=>{
    assert.equal(buyer.customer.customer_no,null)
    assert.equal(other.customer.customer_no,null)
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{customers,orders}'")
    assert.equal((await api('/customer-profiles',409,{display_name:'Denied'})).code,'CUS_ISSUANCE_MANAGED_BY_FLOW')
    await seedNativeOrders(pg,1,1,false,true)
    await projectPaidOrder('order','o1')
    assert.deepEqual(await one("SELECT customer_no,status FROM d4u_order WHERE medusa_order_id='o1'"),
      {customer_no:null,status:'review'})
    assert.equal(await one('SELECT 1 FROM d4u_customer_profile'),undefined)
    assert.equal(await one('SELECT 1 FROM d4u_customer_identity'),undefined)
    await pg.query(`INSERT INTO d4u_customer_profile(customer_no,source) VALUES ('CUS100','legacy_flow_migration');
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,source)
        VALUES ('CID_'||repeat('A',32),'CUS100','known@example.test','legacy_flow_migration')`)
    assert.equal((await otp('known@example.test')).customer.customer_no,'CUS100')
    assert.deepEqual(await one("SELECT medusa_customer_id,is_primary,verified_at IS NOT NULL verified FROM d4u_customer_identity"),
      {medusa_customer_id:'known',is_primary:true,verified:true})
    assert.deepEqual(await seq(),before)
  })
  await t.test('clean empty list is 200, negative identity decisions stay 403',async()=>{
    const legacy=await fetch(origin+'/store/account/orders',
      {headers:{'x-publishable-api-key':'pk_test',authorization:'Bearer '+buyer.access_token}})
    assert.equal(legacy.status,200)
    assert.deepEqual((await legacy.json()).orders,[])
    assert.deepEqual((await get(buyer.access_token)).orders,[])
    await pg.query("INSERT INTO customer(id,email,has_account) VALUES ('duplicate','other@example.test',false)")
    assert.equal((await get(other.access_token,'',403)).code,'ORDER_ACCESS_DENIED')
    await pg.query("DELETE FROM customer WHERE id='duplicate'")
    await pg.query(`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status)
      VALUES ('CID_'||repeat('B',32),'CUS100','other@example.test','hold')`)
    for (const status of ['hold','conflict','revoked','pending']) {
      await pg.query("UPDATE d4u_customer_identity SET status=$1 WHERE email_normalized='other@example.test'",[status])
      assert.equal((await get(other.access_token,'',403)).code,'ORDER_ACCESS_DENIED')
    }
    await pg.query("DELETE FROM d4u_customer_identity WHERE email_normalized='other@example.test'")
  })
  const short=require('../../shortlink/dist/server').shortlinkServer(pg,
    require('../../shortlink/dist/config').configuration({SHORTLINK_API_TOKEN:'test'}))
  short.listen(0,'127.0.0.1')
  await once(short,'listening')
  t.after(()=>{short.close()})
  Object.assign(process.env,{SHORTLINK_API_TOKEN:'test',SHORTLINK_API_URL:'http://127.0.0.1:'+(short.address() as AddressInfo).port,
    STOREFRONT_URL:'http://localhost:3000',PUBLIC_BACKEND_URL:'http://localhost:9000',MEDUSA_MEDIA_PROVIDER:'r2',
    R2_ENDPOINT:'https://'+'0'.repeat(32)+'.r2.cloudflarestorage.com',R2_ACCESS_KEY_ID:'fake',R2_SECRET_ACCESS_KEY:'fake',
    R2_PUBLIC_URL:'https://img.3654u.top',R2_BUCKET:'local-only',R2_PREFIX:'test_c365/medusa/'})
  const runtime=customizationRuntime(scope)
  const issue=(...ids:string[])=>issueProgressLink(pg,{items:ids.map(order_id=>({order_id,amount_cents:0})),
    create_short_link:true},undefined,runtime.transaction)
  const track=async(token:string,status=200)=>{
    const response=await fetch(origin+'/store/track/resolve',{method:'POST',headers:{'content-type':'application/json','x-publishable-api-key':'pk_test'},
      body:JSON.stringify({token})})
    assert.equal(response.status,status)
    return response.json()
  }
  const order=(n:number)=>one("SELECT * FROM d4u_order WHERE medusa_order_id=$1",'o'+n)
  let token='',id='',notice=''
  await t.test('native projection, IDOR denial, finished upload, queue, shortlink and cross-owner denial',async()=>{
    await seedNativeOrders(pg,2,6)
    await pg.query(`UPDATE "order" SET customer_id='other' WHERE id='o3';
      UPDATE "order" SET customer_id='known' WHERE id='o5';
      INSERT INTO d4u_storefront_checkout_attempt(id,attempt_ref,capability_hash,idempotency_key,fingerprint_hash,cart_id,cart_revision,
        provider_id,return_profile,payment_collection_id,payment_session_id,order_id,customer_id,amount_major,currency_code,state,expires_at)
        VALUES('a','chk_'||repeat('a',43),'hash','key','fp','cart','rev','pp_oceanpayment_oceanpayment','next_storefront',
          'pc6','ps6','o6','other','100','usd','completed',now())`)
    for (const n of [2,3,4,5,6]) await projectPaidOrder('order','o'+n)
    const row=await order(2)
    id=row.id
    assert.deepEqual([row.status,row.customer_no,(await order(6)).status],['active',null,'review'])
    assert.equal((await get(buyer.access_token)).count,2)
    await get(other.access_token,'/'+id,404)
    for (const change of ["status='review'","status='hold'","status='draft'",'is_test=true','deleted_at=now()']) {
      await pg.query('UPDATE d4u_order SET '+change+' WHERE id=$1',[id])
      assert.equal((await get(buyer.access_token)).count,1)
      await get(buyer.access_token,'/'+id,404)
      await pg.query("UPDATE d4u_order SET status='active',is_test=false,deleted_at=NULL WHERE id=$1",[id])
    }
    await db.run(async work=>{
      const input={stage_bucket:'finished',version_no:1,media_type:'image'},actor={actor_id:'staff'}
      const signed=await presignOrderStageMediaUpload(work,id,{...input,content_type:'image/webp',byte_size:99,
        content_sha256:'a'.repeat(64),filename:'ring.webp'},actor)
      await commitOrderStageMedia(work,id,{...input,is_visible:true,r2_key:signed.r2_key,media_url:signed.media_url},actor,
        async()=>({ContentType:'image/webp',ContentLength:99,CacheControl:DIRECT_UPLOAD_CACHE_CONTROL}))
    })
    const detail=(await get(buyer.access_token,'/'+id)).order
    assert.deepEqual(detail.stage_media_groups.map(g=>g.bucket),['sketch','cad','wax','casting','finished'])
    assert.deepEqual(detail.stage_media_groups.map(g=>g.versions.length),[0,0,0,0,1])
    assert.equal(detail.stage_media.finished.length,1)
    const queue=await listProgressQueue(pg)
    assert.equal(queue.groups[0].orders[0].order_id,id)
    assert.equal(queue.groups[0].can_collect,false)
    const selection=await api('/order-progress-links/orders?customer_no='+queue.groups[0].customer_no,200)
    assert.equal(selection.orders.length,2)
    for (const q of ['buyer@example.test','#2',queue.groups[0].customer_no]) {
      const {customers}=await searchProgressCustomers(pg,q)
      assert.equal(customers[0].customer_no,queue.groups[0].customer_no)
      assert.equal((await progressCustomerOrders(pg,customers[0].customer_no)).orders.length,2)
    }
    for (const n of [3,5]) for (const ids of [[id,(await order(n)).id],[(await order(n)).id,id]])
      await assert.rejects(issue(...ids),{code:'CROSS_CUSTOMER_NOT_ALLOWED'})
    const pair=await issue(id,(await order(4)).id)
    assert.equal((await track(pair.track_url.split('/').pop()!)).items.length,2)
    await revokeProgressLink(runtime,pair.id)
    assert.equal((await track(pair.track_url.split('/').pop()!)).status,'expired')
    const link=await api('/order-progress-links',201,{items:[{order_id:id,amount_cents:0}],create_short_link:true})
    notice=link.id
    token=link.track_url.split('/').pop()!
    const redirect=await fetch(process.env.SHORTLINK_API_URL+new URL(link.short_url!).pathname,{redirect:'manual'})
    assert.equal(redirect.headers.get('location'),link.track_url)
    const galleries=(await track(token)).items[0].media_groups
    assert.deepEqual(galleries.map(g=>g.kind),['sketch','cad','wax','casting','finished'])
    assert.deepEqual(galleries.map(g=>g.media.length),[0,0,0,0,1])
    assert.equal((await listProgressLinks(pg,10,0)).links.length,2)
    await pg.query(`UPDATE "order" SET customer_id='other' WHERE id='o2'`)
    await track(token,404)
    await pg.query(`UPDATE "order" SET customer_id='buyer' WHERE id='o2'`)
  })
  await t.test('Flow attaches both orders once and existing native bearer survives a different primary mailbox',async()=>{
    const batch={customers:[{customer_no:'CUS200',emails:['primary@example.test']},
      {customer_no:'CUS199',merged_into_customer_no:'CUS200',emails:['buyer@example.test']}]}
    const prior=await order(2)
    await apply(batch)
    const next=await order(2)
    assert.equal(next.version,prior.version+1)
    assert.deepEqual([next.customer_no,(await order(4)).customer_no,(await order(3)).customer_no],['CUS200','CUS200',null])
    await apply(batch)
    assert.deepEqual(await order(2),next)
    assert.equal((await get(buyer.access_token)).count,2)
    assert.equal((await track(token)).link_id,notice)
    assert.equal((await listProgressQueue(pg,{status:'notified'})).groups[0].customer_no,'CUS200')
    const response=await fetch(origin+'/store/track/confirm',{method:'POST',
      headers:{'content-type':'application/json','x-publishable-api-key':'pk_test'},body:JSON.stringify({token,mode:'all'})})
    assert.equal(response.status,200)
    const confirmed=await response.json()
    assert.equal(confirmed.status,'confirmed_no_payment')
    assert.equal((await track(token)).items[0].status,'confirmed_no_payment')
    assert.equal((await one("SELECT status FROM d4u_order_progress_queue WHERE order_id=$1",id)).status,'confirmed')
    await pg.query("UPDATE d4u_order SET customer_no='CUS100' WHERE id=$1",[id])
    await track(token,404)
    await pg.query("UPDATE d4u_order SET customer_no='CUS200' WHERE id=$1",[id])
    await pg.query(`UPDATE "order" SET customer_id='other' WHERE id='o2'`)
    await track(token,404)
    await pg.query(`UPDATE "order" SET customer_id='buyer' WHERE id='o2'`)
  })
  await t.test('a contested native mailbox cannot be used for projection, progress or Flow backfill',async()=>{
    await apply({customers:['CUS210','CUS211'].map(customer_no=>({customer_no,emails:['other@example.test']}))})
    assert.equal((await order(3)).customer_no,null)
    assert.equal((await get(other.access_token,'',403)).code,'ORDER_ACCESS_DENIED')
    await assert.rejects(issue((await order(3)).id),{code:'PRODUCT_NOT_FOUND'})
    await seedNativeOrders(pg,7,7)
    await pg.query(`UPDATE "order" SET customer_id='other' WHERE id='o7'`)
    await projectPaidOrder('order','o7')
    assert.equal((await order(7)).status,'review')
  })
  await pg.query(`INSERT INTO product(id,title,handle,status,metadata)
    VALUES ('generic','Generic','d4u-custom-jewelry-generic','draft','{"internal_only":true,"d4u_generic_custom_product":true}');
    INSERT INTO product_variant(id,title,product_id,sku) VALUES ('variant','Generic','generic','CUSTOM-JEWELRY-GENERIC');
    INSERT INTO d4u_customer_profile(customer_no,source,crm_id,display_name)
      VALUES ('CUS14446','website','keep','Original'),('CUS20000','admin_manual','staff','Admin');
    INSERT INTO d4u_customer_profile(customer_no,source)
      SELECT 'CUS'||n,'website' FROM generate_series(14447,19818) n;
    INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,is_primary)
      VALUES ('CID_'||repeat('C',32),'CUS14446','original@example.test',true);
    INSERT INTO d4u_order(id,order_no,customer_no,origin,title,status)
      VALUES('old','#716','CUS14446','website_checkout','Website','active')`)
  const original=await otp('original@example.test')
  await t.test('same-number Flow customers, CRM release, mirror and bespoke orders are quarantined on replay',async()=>{
    const profiles=async()=> (await pg.query("SELECT * FROM d4u_customer_profile WHERE source<>'legacy_flow_migration' ORDER BY customer_no")).rows
    const unchanged=await profiles()
    assert.equal(unchanged.filter(p=>p.source==='website').length,5373)
    const batch={customers:[{customer_no:'CUS14446',emails:['foreign@example.test'],crm_id:'other'},
      {customer_no:'CUS20000',emails:['admin@example.test']},{customer_no:'CUS201',emails:[],crm_id:'keep'}],
      orders:[{order_no:'CD716',customer_no:'CUS14446',fulfillment_mode:'bespoke',title:'Foreign',status:'active',
        current_stage:'cad',product_total_cents:100,shipping_total_cents:0,grand_total_cents:100,total_paid_cents:0}]}
    await apply(batch)
    await apply(batch)
    assert.deepEqual(await profiles(),unchanged)
    assert.equal(await one("SELECT 1 FROM d4u_customer_identity WHERE email_normalized IN ('foreign@example.test','admin@example.test')"),undefined)
    assert.equal((await one("SELECT customer_no FROM d4u_order WHERE order_no='CD716'")).customer_no,null)
    assert.ok((await blockedImportEmails(pg,[{flow_cus_id:'CUS14446',email_normalized:'foreign@example.test'}],[])).has('foreign@example.test'))
    const foreign=await one("SELECT id FROM d4u_order WHERE order_no='CD716'")
    await get(original.access_token,'/'+foreign.id,404)
  })
  await t.test('existing website profile still signs in and sees only its original order',async()=>{
    assert.equal(original.customer.customer_no,'CUS14446')
    assert.deepEqual((await get(original.access_token)).orders.map((o:{id:string})=>o.id),['old'])
    assert.deepEqual(await seq(),before)
  })
})
