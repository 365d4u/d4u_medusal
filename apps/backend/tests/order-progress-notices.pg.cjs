// PG17 on PATH: node --require ts-node/register --test tests/order-progress-notices.pg.cjs
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {mkdtempSync,rmSync} = require('node:fs')
const {createHash,randomBytes} = require('node:crypto')
const {once} = require('node:events')
const express = require('express')
const {runMigrations,runOnce} = require('graphile-worker')
const {websiteTasks} = require('../src/worker/registry')
const {runnerPreset} = require('../src/worker/runtime')
const {iamConfig} = require('../src/modules/staff-iam/config')
const {authenticateStaffIam} = require('../src/modules/staff-iam/http')
const {seal} = require('../src/modules/staff-iam/sessions')
const {pool} = require('../src/modules/staff-iam/store')
const {accountDatabase} = require('../src/modules/customer-account/database')
const {enqueueProgressMedia} = require('../src/modules/customer-account/progress-queue')
const {commitOrderStageMedia,presignOrderStageMediaUpload} = require('../src/modules/customer-account/order-stage-media-actions')
const {resolveChatNotice} = require('../src/modules/customer-account/live-chat-outbound')
const contracts = require('../src/shared/contracts')
const notices = require('../src/api/admin/unified-orders/[id]/progress-notices/route')
const retry = require('../src/api/admin/unified-orders/[id]/progress-notices/[deliveryId]/retry/route')
const link = require('../src/api/admin/unified-orders/[id]/progress-notices/[deliveryId]/notice-link/route')
const queue = require('../src/api/admin/order-progress-queue/route')

async function setup(t) {
  const pg = (cmd,...args)=>execFileSync(cmd,args,{encoding:'utf8'})
  assert.match(pg('initdb','--version'),/ 17\./)
  const dir = mkdtempSync('/tmp/progress-notices-pg17-')
  pg('initdb','-D',dir+'/db','-A','trust','-U','postgres','-E','UTF8','--locale=C','--no-sync')
  pg('pg_ctl','-D',dir+'/db','-l',dir+'/pg.log','-o',"-F -h '' -k "+dir,'-w','start')
  Object.assign(process.env,{
    DATABASE_URL:'postgres://postgres@localhost:5432/postgres?host='+encodeURIComponent(dir),
    NODE_ENV:'test',BUSINESS_ENVIRONMENT:'test',STOREFRONT_PUBLIC_ORIGIN:'https://shop.example.test',
    MEDUSA_INTERNAL_WEBHOOK_SECRET:'test-only-'.repeat(4),STAFF_IAM_SESSION_SECRET:'test-only-'.repeat(5),STAFF_IAM_ENABLED:'true',
    IAM_ISSUER:'https://iam.test',IAM_CLIENT_ID:'local',IAM_CLIENT_SECRET:'fake',
    IAM_RESOURCE:'https://admin.test/resource',IAM_INTERNAL_RESOURCE:'https://iam.test/internal',
    IAM_REDIRECT_URI:'https://admin.test/auth/staff/iam/callback',IAM_SCOPES:'openid',
    STAFF_IAM_TOKEN_ENCRYPTION_KEY:'local-test-'.repeat(4),STAFF_IAM_UPSTREAM_APP_ID:'fixture',
    MEDUSA_MEDIA_PROVIDER:'r2',STOREFRONT_URL:'http://localhost:3000',PUBLIC_BACKEND_URL:'http://localhost:9000',
    R2_ENDPOINT:'https://'+'0'.repeat(32)+'.r2.cloudflarestorage.com',R2_ACCESS_KEY_ID:'fake',R2_SECRET_ACCESS_KEY:'fake',
    R2_PUBLIC_URL:'https://img.3654u.top',R2_BUCKET:'local-only',R2_PREFIX:'test_c365/medusa/',
  })
  const db = pool()
  db.on('error',error=>assert.fail(error))
  db.on('connect',client=>client.on('error',error=>assert.fail(error)))
  t.after(async()=>{
    await db.end()
    pg('pg_ctl','-D',dir+'/db','-m','immediate','stop')
    rmSync(dir,{recursive:true,force:true})
  })
  const sql = async(query,args)=>(await db.query(query,args)).rows
  assert.equal((await sql('SHOW server_version_num'))[0].server_version_num.slice(0,2),'17')
  await runMigrations({pgPool:db})
  for (const suffix of ['23010000','23051700','23052300','23052301','24052305','24052400','24064800',
    '26180900','29220000','30150000','30150000','31120000','31120000','28141500','23054600']) {
    const name='Migration202612'+suffix
    const module=suffix==='28141500'?'legacy-content':suffix==='23054600'?'staff-iam':'customer-account'
    const Migration=require('../src/modules/'+module+'/migrations/'+name)[name]
    const migration=new Migration(null,null)
    await migration.up()
    for (const query of migration.getQueries()) await db.query(String(query))
  }
  await db.query(`CREATE TABLE "user"(id text,email text,deleted_at timestamptz);
    INSERT INTO "user" VALUES ('staff1','employee@example.test');
    CREATE TABLE d4u_staff_iam_session(id text,user_id text,issuer text,subject text,iam_session_id text,
      client_id text,session_token_hash text,access_token_enc text,applications jsonb,expires_at timestamptz,revoked_at timestamptz);
    CREATE TABLE d4u_staff_iam_binding(id text,user_id text,issuer text,subject text,upstream_provider text,
      upstream_app_id text,upstream_subject text,display_name text,avatar_url text);
    INSERT INTO d4u_staff_iam_binding VALUES ('b','staff1','https://iam.test','u','feishu','fixture','open','Ada');
    CREATE TABLE d4u_staff_iam_revoked_session(issuer text,iam_session_id text);
    CREATE TABLE customer(id text PRIMARY KEY,email text,has_account bool,deleted_at timestamptz,metadata jsonb,first_name text,last_name text);
    CREATE TABLE "order"(id text,customer_id text,deleted_at timestamptz,is_draft_order bool,status text,metadata jsonb);
    CREATE TABLE d4u_customer_auth_identity(deleted_at timestamptz,email_normalized text,customer_id text,email_verified bool);
    CREATE TABLE provider_identity(auth_identity_id text,deleted_at timestamptz,provider text,entity_id text);
    CREATE TABLE auth_identity(id text,deleted_at timestamptz,app_metadata jsonb);
    CREATE TABLE d4u_content_record(id text,key text,payload jsonb,deleted_at timestamptz);
    ALTER TABLE d4u_order ADD COLUMN line_items jsonb;
    INSERT INTO customer VALUES ('alice','Alice@example.test',true,null),('bob','bob@example.test',false,null),
      ('native','native@example.test',true,null),('wrong','other@example.test',true,null),('deleted','deleted@example.test',true,now());
    INSERT INTO d4u_customer_profile(customer_no) VALUES ('CUS1'),('CUS3');
    INSERT INTO d4u_customer_profile(customer_no,status,merged_into_customer_no) VALUES ('CUS2','merged','CUS1');
    INSERT INTO d4u_customer_identity(id,customer_no,medusa_customer_id,email_normalized,is_primary)
      SELECT 'CID_'||upper(md5(customer)),owner,customer,email,primary_mail
      FROM (VALUES ('CUS1','alice','alice@example.test',true),('CUS2','bob','bob@example.test',false),
        ('CUS2','wrong','wrong@example.test',false),('CUS2','deleted','deleted@example.test',false)) i(owner,customer,email,primary_mail);
    INSERT INTO "order" VALUES ('native1','native',null,false,'pending');
    INSERT INTO d4u_order(id,order_no,title,origin,customer_no,status,fulfillment_mode,current_stage,medusa_order_id)
      VALUES ('A','CD100','Ring','website_admin','CUS2','active','bespoke','cad',null),
        ('B','CD101','Band','website_admin','CUS3','active','bespoke','cad',null),
        ('C','#123','Band','website_checkout',null,'active','standard',null,'native1');
    INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,gallery_kind,
      version_no,media_type,media_url,is_visible,snapshot_at)
      SELECT id,owner,'CD100','website_admin',id,stage,version,kind,'https://img.3654u.top/'||path,visible,now()
      FROM (VALUES ('cad','A','cad',1,'image','c365/order-media/cad/a.webp',true),
        ('v2','A','cad',2,'image','c365/order-media/cad/b.webp',true),
        ('hidden','A','cad',1,'image','c365/order-media/cad/h.webp',false),
        ('other','B','cad',1,'image','c365/order-media/cad/c.webp',true),
        ('legacy','A','cad',1,'image','uploaded/legacy.jpg',true),
        ('cast','A','casting',1,'video','c365/order-media/casting/d.mp4',true))
      m(id,owner,stage,version,kind,path,visible);
    INSERT INTO d4u_pds_media_file(drive_id,pds_file_id,order_no,stage_bucket,pds_sha1,original_name,
      media_kind,bytes,stage_media_id,committed_url,status)
      VALUES ('1070','p','CD100','cad',repeat('0',40),'original.webp','image',50,'cad',
        'https://img.3654u.top/c365/order-media/cad/a.webp','committed')`)
  await sql(`INSERT INTO d4u_staff_iam_session VALUES ('s','staff1','https://iam.test','u','iam-session',
    'local',$1,$2,'[]',now()+interval '1 hour')`,
    [createHash('sha256').update('sid').digest('hex'),seal(iamConfig().key,'session:s','staff1')])
  return {db,sql}
}

test('PG17 IAM order notice API, Graphile delivery and progress queue',async t=>{
  const {db,sql}=await setup(t)
  const app=express()
  const route='/admin/unified-orders/:id/progress-notices'
  const base=route.replace(':id','A')
  const queuePath='/admin/order-progress-queue'
  const messages=[]
  let chatStatus=200
  let onDispatch
  app.use(express.json())
  app.post('/internal/medusa/outbound-messages',async(req,res)=>{
    messages.push(req.body)
    if (onDispatch) await onDispatch()
    res.status(chatStatus).json({message_id:'msg_'+messages.length,external_message_id:'wlc_sys_'+createHash('sha256').update(req.body.idempotency_key).digest('hex'),
      conversation_id:'conversation',deduplicated:false,crm_mirror_queued:true})
  })
  app.use((req,res,next)=>{
    req.cookies=req.get('staff')?{d4u_staff_iam_sid:'sid'}:{}
    req.staff_grant={enabled:true,super_admin:false,pages:[req.get('staff')]}
    req.scope={resolve:()=>({reader:{snapshot:run=>run(db)}})}
    return authenticateStaffIam(req,res,next)
  })
  const prefix='/admin/unified-orders/progress-notices'
  const unified=require('../src/lib/unified-orders').unifiedOrders
  app.post(prefix+'/batch/preview',unified('stage-preview'))
  app.post(prefix+'/batch',unified('stage-submit'))
  app.get(prefix+'/batches/:batchId',unified('stage-status'))
  app.post(prefix+'/batches/:batchId/notice-link',unified('stage-link'))
  app.get(route,notices.GET)
  app.post(route,notices.POST)
  app.post(route+'/:deliveryId/retry',retry.POST)
  app.post(route+'/:deliveryId/notice-link',link.POST)
  app.get(queuePath,queue.GET)
  const server=app.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const origin='http://127.0.0.1:'+server.address().port
  process.env.LIVE_CHAT_API_BASE_URL=origin
  let heads=0, bytes=99, mime='video/mp4'
  const localFetch=global.fetch
  const links=new Map(), calls=[]
  const shortPattern=/^https:\/\/s\.365d4u\.com\/p\/[A-Za-z0-9]{8}$/
  const target=url=>[...links.values()].find(link=>link.short_url===url)?.target_url ?? url
  Object.assign(process.env,{SHORTLINK_API_URL:'https://short.test',SHORTLINK_API_TOKEN:'fake-short-secret',
    SHORTLINK_PUBLIC_BASE_URL:'https://s.365d4u.com'})
  let offline=false
  t.mock.method(global,'fetch',async(url,options)=>{
    if (String(url).startsWith(origin+'/')) return localFetch(url,options)
    if (url==='https://short.test/api/links') {
      const body=JSON.parse(options.body)
      calls.push(body)
      if (offline) throw Error('fake-short-secret')
      const {entity_type,entity_ref,idempotency_key,target_url}=body
      const track=entity_type==='order_progress_link'
      const table={chat_notice_link:'d4u_chat_notice_link',chat_notice_batch_link:'d4u_chat_notice_batch_link'}[entity_type]
      const committed=await sql(track?'SELECT id FROM d4u_order_progress_link WHERE id=$1 UNION SELECT id FROM d4u_content_record WHERE id=$1':
        'SELECT id FROM '+table+' WHERE id=$1',[entity_ref])
      if (!committed.length || body.namespace!=='p' || body.ttl_days!==7 || !body.created_by ||
          idempotency_key!==(track?entity_ref:entity_type+':'+entity_ref)) return Response.json({}, {status:400})
      if (!links.has(idempotency_key)) links.set(idempotency_key,{target_url,
        short_url:'https://s.365d4u.com/p/'+String(links.size+1).padStart(8,'0')})
      return Response.json(links.get(idempotency_key))
    }
    heads++
    assert.equal(options.method,'HEAD')
    assert.equal(options.redirect,'error')
    assert.ok(options.signal instanceof AbortSignal)
    assert.ok(String(url).startsWith('https://img.3654u.top/c365/order-media/'))
    return new Response(null,{headers:{'content-length':String(bytes),'content-type':mime}})
  })
  const request=async(path,body,status=200,staff='orders')=>{
    const response=await fetch(origin+path,{headers:{'content-type':'application/json',origin:'https://admin.test',staff},
      ...(body?{method:'POST',body:JSON.stringify(body)}:{})})
    const result=await response.json()
    assert.equal(response.status,status,path+' '+JSON.stringify(result))
    return result
  }
  const get=async(id='A')=>contracts.adminOrderProgressNoticesResponse.parse(await request(route.replace(':id',id)))
  const send=async(body)=>{
    const receipt=await request(base,body)
    contracts.adminOrderProgressNoticeResponse.parse({...receipt,notice_url:target(receipt.notice_url)})
    return receipt
  }
  const run=()=>runOnce({pgPool:db,taskList:websiteTasks(db),preset:runnerPreset(),noHandleSignals:true})
  const pending=async()=> (await sql("SELECT * FROM d4u_order_progress_queue WHERE order_id='A'"))[0]
  const delivery=async id=>(await sql('SELECT * FROM d4u_live_chat_outbound_delivery WHERE id=$1',[id]))[0]
  const queueItem=async()=> (await request(queuePath+'?status=all')).groups.flatMap(g=>g.orders).find(o=>o.order_id==='A')
  const input={stage_bucket:'cad',version_no:1,media_ids:['cad','cad'],medusa_customer_id:'alice',
    text:'Here is your design.',request_id:'request-1'}
  const cast={...input,stage_bucket:'casting',media_ids:['cast'],request_id:'request-2',create_notice_link:false}

  await t.test('IAM permissions, merged and native ownership, visible versions and track fallback',async()=>{
    await request(base,null,401,'')
    await request(base,input,403,'products')
    await request(base,null,200,'custom-orders')
    const page=await get()
    assert.deepEqual(page.recipient_resolution.accounts,[{medusa_customer_id:'alice',email:'alice@example.test',is_primary:true}])
    assert.equal(page.recipient_resolution.mode,'single_account')
    assert.ok(Object.values(page.default_templates).every(s=>s.includes('CD100') && !s.includes('CUS2')))
    assert.deepEqual(page.stage_versions.map(v=>[v.stage_bucket,v.version_no]),[['cad',2],['cad',1],['casting',1]])
    const media=page.stage_versions.flatMap(v=>v.media)
    assert.deepEqual(media.map(m=>m.id),['v2','cad','legacy','cast'])
    assert.equal(media[2].sendable_to_live_chat,false)
    assert.ok(media[2].unsendable_reason)
    assert.equal((await get('C')).recipient_resolution.recommended_medusa_customer_id,'native')
    await sql("UPDATE customer SET has_account=false WHERE id='native'")
    assert.equal((await get('C')).recipient_resolution.mode,'no_account')
    const fallback=(await get('B')).recipient_resolution
    assert.equal(fallback.mode,'no_account')
    assert.ok(fallback.fallback_track_eligible)
    await sql("UPDATE customer SET has_account=true WHERE id='bob'")
    const multi=(await get()).recipient_resolution
    assert.equal(multi.mode,'multiple_accounts')
    assert.equal(multi.recommended_medusa_customer_id,'alice')
    assert.deepEqual(multi.accounts.map(a=>a.medusa_customer_id),['alice','bob'])
  })

  await t.test('reject forged ownership, invisible, cross-order, mismatched version and invalid metadata',async()=>{
    for (const medusa_customer_id of ['wrong','deleted','native','unknown'])
      await request(base,{...input,medusa_customer_id},422)
    for (const id of ['hidden','other','legacy','v2','cast','unknown'])
      await request(base,{...input,media_ids:['cad',id]},422)
    await request(base,{...input,attachments:[]},400)
    assert.equal(heads,0)
    mime='video/webm'
    await request(base,cast,422)
    mime='video/mp4'
    bytes=100*1024*1024+1
    await request(base,cast,422)
    mime='image/webp'
    bytes=32*1024*1024+1
    await request(base,{...input,media_ids:['v2'],version_no:2},422)
    assert.equal(heads,3)
    mime='video/mp4'
    bytes=99
    assert.equal((await sql('SELECT * FROM d4u_live_chat_outbound_delivery')).length,0)
  })

  await t.test('CAD sends one message and 7-day link, only successful dispatch notifies, reissue stays scoped',async()=>{
    await enqueueProgressMedia(db,'A','cad',null,1)
    const results=await Promise.all([send(input),send(input)])
    const sent=results.find(r=>!r.deduplicated)
    assert.match(sent.notice_url,shortPattern)
    const id=sent.delivery_id
    assert.equal(results.find(r=>r.deduplicated).delivery_id,id)
    assert.equal(heads,3) // committed PDS receipt
    assert.equal(sent.status,'pending')
    assert.equal(sent.attachment_count,1)
    assert.ok(Math.abs(Date.parse(sent.notice_expires_at)-Date.now()-604800000)<10000)
    const row=await delivery(id)
    assert.equal(row.operator_user_id,'staff1')
    assert.equal(row.operator_name,'Ada')
    assert.deepEqual(row.payload_snapshot_json.metadata,{order_no:'CD100',stage:'3d',version:1})
    assert.equal(row.payload_snapshot_json.attachments[0].size_bytes,50)
    assert.equal(row.automation_origin,'order_progress_notice')
    assert.ok(!JSON.stringify(row.payload_snapshot_json).includes('staff1'))
    assert.equal((await pending()).status,'pending')
    assert.equal((await pending()).latest_chat_delivery_id,id)
    const item=await queueItem()
    assert.equal(item.live_chat_recipient_mode,'multiple_accounts')
    assert.equal(contracts.latestChatDelivery.parse(item.latest_chat_delivery).status,'pending')
    assert.equal(item.latest_chat_delivery.stage_bucket,'cad')
    await request(base,{...input,text:'Different'},409)
    await request(base+'/'+id+'/retry',{},409)
    onDispatch=async()=>{
      assert.equal((await queueItem()).latest_chat_delivery.status,'delivering')
      assert.equal((await pending()).status,'pending')
    }
    await run()
    onDispatch=null
    assert.equal(messages.length,1)
    assert.equal((await delivery(id)).status,'sent')
    assert.equal((await pending()).status,'notified')
    assert.ok((await pending()).notified_at)
    const history=(await get()).notices[0]
    assert.equal(history.status,'sent')
    assert.equal(history.chat_message_id,'msg_1')
    assert.equal(history.active_notice_link_expires_at,sent.notice_expires_at)
    assert.equal(history.can_issue_notice_link,true)
    assert.equal(history.operator_name,'Ada')
    const path=base+'/'+id+'/notice-link'
    await request(path.replace('/A/','/B/'),{},404)
    const replacement=await request(path,{})
    assert.match(replacement.notice_url,shortPattern)
    contracts.adminOrderProgressNoticeLinkResponse.parse({...replacement,notice_url:target(replacement.notice_url)})
    assert.notEqual(replacement.notice_url,sent.notice_url)
    assert.ok(Math.abs(Date.parse(replacement.notice_expires_at)-Date.now()-604800000)<10000)
    const token=target(replacement.notice_url).split('/').pop()
    assert.equal((await resolveChatNotice(db,token,'alice')).message_id,'msg_1')
    offline=true
    const fallback=await request(path,{})
    contracts.adminOrderProgressNoticeLinkResponse.parse(fallback)
    offline=false
  })

  await t.test('casting maps to silver, failure stays pending, atomic retry reuses the delivery and key',async()=>{
    await enqueueProgressMedia(db,'A','casting',null,1)
    const result=await send(cast)
    assert.equal(result.notice_url,null)
    const id=result.delivery_id
    const before=await delivery(id)
    assert.equal(before.payload_snapshot_json.metadata.stage,'silver')
    assert.equal(before.payload_snapshot_json.attachments[0].mime_type,'video/mp4')
    chatStatus=409
    await run()
    assert.equal((await pending()).status,'pending')
    assert.equal((await queueItem()).latest_chat_delivery.status,'failed')
    const history=(await get()).notices[0]
    assert.equal(history.can_retry,true)
    assert.equal(history.last_error,'CHAT_HTTP_409')
    const path=base+'/'+id+'/retry'
    await request(path.replace('/A/','/B/'),{},404)
    await request(base+'/'+id+'/notice-link',{},409)
    const retry=contracts.adminOrderProgressNoticeRetryResponse.parse(await request(path,{}))
    assert.equal(retry.delivery_id,id)
    await request(path,{},409)
    assert.equal((await delivery(id)).idempotency_key,before.idempotency_key)
    assert.equal((await pending()).latest_chat_delivery_id,id)
    assert.equal((await pending()).status,'pending')
    chatStatus=200
    await run()
    assert.deepEqual(messages[1],messages[2])
    assert.equal((await delivery(id)).status,'sent')
    assert.equal((await pending()).status,'notified')
  })

  await t.test('a real visible upload during dispatch detaches the old task, even on POST replay',async()=>{
    await enqueueProgressMedia(db,'A','cad',null,1)
    const update={...input,request_id:'inflight'}
    const {delivery_id}=await send(update)
    onDispatch=async()=>{
      await accountDatabase(db).run(async work=>{
        const actor={actor_id:'staff1'}
        const fields={stage_bucket:'cad',version_no:1,media_type:'image'}
        const signed=await presignOrderStageMediaUpload(work,'A',{...fields,content_type:'image/webp',
          byte_size:99,content_sha256:randomBytes(32).toString('hex'),filename:'ring.webp'},actor)
        await commitOrderStageMedia(work,'A',{...fields,is_visible:true,r2_key:signed.r2_key,media_url:signed.media_url},actor,
          async()=>({ContentType:'image/webp',ContentLength:99,CacheControl:contracts.DIRECT_UPLOAD_CACHE_CONTROL}))
      })
    }
    await run()
    onDispatch=null
    assert.equal((await delivery(delivery_id)).status,'sent')
    assert.equal((await send(update)).deduplicated,true)
    assert.equal((await pending()).latest_chat_delivery_id,null)
    assert.equal((await queueItem()).latest_chat_delivery,null)
    assert.equal((await pending()).status,'pending')
  })

  await t.test('retry after new media cannot acknowledge a newer revision',async()=>{
    const {delivery_id}=await send({...input,request_id:'old'})
    chatStatus=409
    await run()
    await enqueueProgressMedia(db,'A','cad',null,1)
    await request(base+'/'+delivery_id+'/retry',{})
    chatStatus=200
    await run()
    assert.equal((await delivery(delivery_id)).status,'sent')
    assert.equal((await pending()).latest_chat_delivery_id,null)
    assert.equal((await pending()).status,'pending')
  })

  await t.test('hiding an attachment before dispatch cancels the message and its link',async()=>{
    const count=messages.length
    const {delivery_id,notice_url}=await send({...input,request_id:'hidden-later'})
    await sql("UPDATE d4u_order_stage_media SET is_visible=false WHERE id='cad'")
    await run()
    assert.equal(messages.length,count)
    assert.equal((await delivery(delivery_id)).status,'cancelled')
    assert.equal((await pending()).status,'pending')
    assert.equal((await resolveChatNotice(db,target(notice_url).split('/').pop(),'alice')).state,'invalid')
    await request(base+'/'+delivery_id+'/notice-link',{},409)
    await request(base+'/'+delivery_id+'/retry',{},409)
  })
  const {dispatchStageMail,retryMail}=require('../src/modules/customer-account/stage-mail')
  const {dispatchLiveChatOutbound}=require('../src/modules/customer-account/live-chat-outbound')
  const results=[]
  const submit=async(mail,to)=>{results.push({mail,to});return {accepted:true,message_id:'local'}}
  await t.test('summary mail waits for both dispatches, handles partial failure and independent retries',async()=>{
    await sql("UPDATE d4u_order_stage_media SET is_visible=true WHERE id='cad'")
    await request(prefix+'/batch/preview',{order_ids:['A','B']},409)
    await sql("UPDATE d4u_order SET customer_no='CUS1' WHERE id='B'")
    await sql("UPDATE d4u_order_stage_media SET order_no='CD101',gallery_kind='sketch' WHERE id='other'")
    await enqueueProgressMedia(db,'A','cad',null,1)
    await enqueueProgressMedia(db,'B','sketch',null,1)
    mime='image/webp'
    const preview=await request(prefix+'/batch/preview',{order_ids:['A','B']})
    assert.equal(preview.items.length,2)
    const body={request_id:'batch1',medusa_customer_id:'alice',send_email:true,recipient_email:'edited@example.test',
      items:[{order_id:'A',stage_bucket:'cad',media_ids:['cad'],version_no:1,text:'A <test>'},
        {order_id:'B',stage_bucket:'sketch',media_ids:['other'],version_no:1,text:'B'}]}
    const first=await request(prefix+'/batch',body)
    assert.equal((await request(prefix+'/batch',body)).deduplicated,true)
    await request(prefix+'/batch',{...body,recipient_email:'mismatch@example.test'},409)
    const path=prefix+'/batches/'+first.batch_id
    const [a,b]=first.items.map(i=>i.delivery_id)
    await dispatchLiveChatOutbound(db,{deliveryId:a})
    chatStatus=400
    await dispatchLiveChatOutbound(db,{deliveryId:b},true).catch(()=>{})
    assert.equal((await request(path)).email_delivery.status,'waiting_live_chat')
    await request(path+'/notice-link',{},409)
    assert.equal((await pending()).status,'notified')
    await request(route.replace(':id','B')+'/'+b+'/retry',{})
    chatStatus=200
    await dispatchLiveChatOutbound(db,{deliveryId:b})
    const done=await request(path)
    assert.equal(done.email_delivery.status,'queued')
    assert.equal(done.email_delivery.email_edited,true)
    assert.match(done.notice_url,shortPattern)
    assert.ok(done.summary_sms_text.endsWith(done.notice_url))
    const batchKey=calls.at(-1).idempotency_key
    assert.match(batchKey,/^chat_notice_batch_link:/)
    assert.equal((await request(path)).notice_url,done.notice_url)
    const outboxId=done.email_delivery.id
    await Promise.all([1,2].map(()=>dispatchStageMail(db,{outboxId},submit)))
    assert.equal(results.length,1)
    assert.equal(results[0].to,'edited@example.test')
    assert.match(results[0].mail.html,/>3D Design<\/span>/)
    assert.match(results[0].mail.html,/>Sketch<\/span>/)
    assert.match(results[0].mail.text,/^#CD100 · 3D Design$/m)
    assert.match(results[0].mail.text,/^#CD101 · Sketch$/m)
    assert.doesNotMatch(results[0].mail.html,/(?:^|[>\s])V\d+\b/)
    assert.doesNotMatch(results[0].mail.text,/(?:^|\s)V\d+\b/)
    assert.match(results[0].mail.html,/A &lt;test&gt;/)
    assert.ok(results[0].mail.html.includes(done.notice_url))
    assert.equal(calls.at(-1).idempotency_key,batchKey)
    assert.match(results[0].mail.text,/Open Live Chat & Reply/)
    const issued=await request(path+'/notice-link',{})
    assert.match(issued.notice_url,shortPattern)
    assert.notEqual(issued.notice_url,done.notice_url)
    assert.ok(issued.summary_sms_text.endsWith(issued.notice_url))
    assert.equal((await request(path)).status,'sent')
    assert.equal((await get('B')).email_deliveries[0].id,outboxId)
    assert.equal((await sql("SELECT email FROM customer WHERE id='alice'"))[0].email,'Alice@example.test')
    assert.equal((await sql('SELECT sealed_link_url FROM d4u_stage_notice_email_outbox WHERE id=$1',[outboxId]))[0].sealed_link_url,null)
    assert.equal((await sql('SELECT meta_json FROM d4u_comms_delivery_log'))[0].meta_json.email_edited,true)
  })
  await t.test('single dual-send and uncertain SMTP never resubmits',async()=>{
    const sent=await request(base,{...input,request_id:'single-dual',send_email:true})
    await dispatchLiveChatOutbound(db,{deliveryId:sent.items[0].delivery_id})
    const outboxId=sent.email_delivery.id
    const issued=await request(prefix+'/batches/'+sent.batch_id+'/notice-link',{})
    assert.match(issued.notice_url,shortPattern)
    assert.match(calls.at(-1).idempotency_key,/^chat_notice_link:/)
    let attempted
    await dispatchStageMail(db,{outboxId},async mail=>{attempted=mail;throw Error('unknown')})
    assert.ok(attempted.text.includes(links.get(calls.at(-1).idempotency_key).short_url))
    assert.match(attempted.text,/no sign-in required for 72 hours/)
    await assert.rejects(retryMail(db,outboxId),/SMTP_UNCONFIRMED/)
    await dispatchStageMail(db,{outboxId},submit)
    assert.equal((await get()).email_deliveries[0].status,'uncertain')
  })
  await t.test('no account, track only, defer queue confirmation until accepted',async()=>{
    await sql("UPDATE customer SET has_account=false WHERE id IN ('alice','bob')")
    await enqueueProgressMedia(db,'A','cad',null,1)
    const {medusa_customer_id,...item}=input
    const sent=await request(base,{...item,request_id:'track',send_email:true,send_live_chat:false})
    assert.equal((await pending()).status,'pending')
    const outboxId=sent.email_delivery.id
    const {sendMail}=require('../src/lib/mail-outbox')
    for (const seconds of [15,60,300,900]) {
      const start=Date.now()
      await dispatchStageMail(db,{outboxId},(mail,to)=>sendMail({use(){},async sendMail(){
        throw {code:'ESOCKET',command:'CONN'}
      }},mail,to))
      const [attempt]=await sql(`SELECT o.status,o.next_retry_at,j.run_at,l.error_code,l.error_message
        FROM d4u_stage_notice_email_outbox o JOIN d4u_comms_delivery_log l ON l.id=o.delivery_log_id
        JOIN graphile_worker.jobs j ON j.key='stage_notice_email_dispatch:'||o.id WHERE o.id=$1`,[outboxId])
      assert.equal(attempt.status,'queued')
      assert.equal(attempt.error_code,'smtp_connect_jitter')
      assert.equal(attempt.error_message,null)
      assert.ok(+attempt.next_retry_at>=start+seconds*1000 && +attempt.next_retry_at<=Date.now()+seconds*1000)
      assert.equal(+attempt.run_at,+attempt.next_retry_at)
      assert.equal((await pending()).status,'pending')
      await sql('UPDATE d4u_stage_notice_email_outbox SET next_retry_at=now() WHERE id=$1',[outboxId])
    }
    await dispatchStageMail(db,{outboxId},submit)
    assert.equal((await pending()).status,'notified')
    assert.match(results.at(-1).mail.text,/View Order Progress/)
    assert.ok(results.at(-1).mail.text.includes(links.get(calls.at(-1).idempotency_key).short_url))
    assert.equal(calls.at(-1).entity_type,'order_progress_link')
    const track=await sql('SELECT short_code,short_url FROM d4u_order_progress_link WHERE id=$1',[calls.at(-1).entity_ref])
    assert.equal(track[0].short_url,links.get(calls.at(-1).idempotency_key).short_url)
    assert.equal(track[0].short_code,track[0].short_url.slice(-8))
    assert.match(calls.at(-1).target_url,/\/track\/pt_/)
    delete process.env.SHORTLINK_API_TOKEN
  })
  await t.test('five email-only orders share one token, retry a definite failure and preserve newer uploads',async()=>{
    const ids=['A','B','D','E','F']
    for(const [n,id] of ids.slice(2).entries()) {
      const number='CD'+(103+n)
      await sql(`INSERT INTO d4u_order(id,order_no,title,origin,customer_no,status,fulfillment_mode,current_stage)
        VALUES ($1,$2,'Ring','website_admin','CUS1','active','bespoke','cad')`,[id,number])
      await sql(`INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,gallery_kind,
        version_no,media_type,media_url,is_visible,snapshot_at)
        VALUES ($1,$1,$2,'website_admin',$1,'cad',1,'image',$3,true,now())`,[id,number,'https://img.3654u.top/c365/order-media/cad/'+id+'.webp'])
    }
    const items=ids.map((order_id,n)=>({order_id,stage_bucket:n===1?'sketch':'cad',version_no:1,
      media_ids:[['cad','other'][n]??order_id],text:'Please review '+order_id}))
    for(const item of items) await enqueueProgressMedia(db,item.order_id,item.stage_bucket,null,1)
    const sent=await request(prefix+'/batch',{items,request_id:'batch-five',send_live_chat:false,send_email:true})
    assert.equal(sent.items.length,5)
    const outboxId=sent.email_delivery.id
    const {sendMail}=require('../src/lib/mail-outbox')
    const reject=(mail,to)=>sendMail({sendMail:async()=>({accepted:[],rejected:[to],response:'550 rejected'})},mail,to)
    await dispatchStageMail(db,{outboxId},reject)
    assert.equal((await get()).email_deliveries[0].status,'queued')
    await sql('UPDATE d4u_stage_notice_email_outbox SET next_retry_at=now() WHERE id=$1',[outboxId])
    await dispatchStageMail(db,{outboxId},reject)
    assert.equal((await get()).email_deliveries[0].status,'failed')
    await accountDatabase(db).run(work=>work.transaction(tx=>retryMail(tx,outboxId)))
    await enqueueProgressMedia(db,'A','cad',null,1)
    await dispatchStageMail(db,{outboxId},submit)
    assert.equal((await pending()).status,'pending')
    assert.equal((await sql("SELECT count(*) n FROM d4u_order_progress_queue WHERE status='notified' AND order_id=ANY($1)",[ids]))[0].n,'4')
    assert.equal(results.at(-1).mail.text.match(/\/track\//g).length,1)
  })
})
