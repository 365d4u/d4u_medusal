// Build chat-service first. PATH must include PG17, set REDIS_SERVER for a non-default binary.
// All endpoints are loopback. CRM, R2 and delivery of email are local test doubles.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const jwt = require('jsonwebtoken')
const {Pool} = require('pg')
const {runMigrations} = require('graphile-worker')
const {local,server,runAndSettle,pause} = require('../../chat-service/tests/local.cjs')
const {database,migrate} = require('../../chat-service/dist/apps/chat-service/src/db/migrate')
const {createApp} = require('../../chat-service/dist/apps/chat-service/src/app')
const {config} = require('../../chat-service/dist/apps/chat-service/src/config')
const {tasks} = require('../../chat-service/dist/apps/chat-service/src/worker/deliver')
const {ingest} = require('../../chat-service/dist/apps/chat-service/src/crm-bridge/events')
const {accountFixture} = require('./account-fixture')
const {accountDatabase} = require('../src/modules/customer-account/database')
const {Migration20261229220000} = require('../src/modules/customer-account/migrations/Migration20261229220000')
const {websiteTransaction} = require('../src/worker/enqueue')
const {enqueueLiveChatOutboundNotice,createChatNoticeLink,revokeChatNoticeLink,dispatchLiveChatOutbound} =
  require('../src/modules/customer-account/live-chat-outbound')
const {chatNoticeGuestInfo,noticeGuestClaims,noticeGuestSession,crmVisibleMessage,crmInbound,chatPage,
  chatMediaUrlResponse,chatStreamEvent} = require('../src/shared/contracts')

async function backend(site) {
  await runMigrations({pgPool:site})
  const migration = new Migration20261229220000(null,null)
  await migration.up()
  for (const sql of migration.getQueries()) await site.query(String(sql))
  const f = await accountFixture(site,'test-only-medusa-secret')
  f.users[0].has_account = true
  f.deps.db = accountDatabase(site)
  await site.query(`CREATE TABLE customer(id text,email text,has_account bool,deleted_at timestamptz,metadata jsonb,first_name text,last_name text);
    INSERT INTO customer VALUES ('cus_account','pre@account.test',true);
    CREATE TABLE d4u_custom_order(customer_id text,deleted_at timestamptz,status text,medusa_order_id text);
    CREATE TABLE d4u_order(id text,customer_no text,deleted_at timestamptz,is_test bool,status text,
      detail_json jsonb,origin text,medusa_order_id text);
    CREATE TABLE "order"(id text,customer_id text,deleted_at timestamptz,is_draft_order bool,status text,metadata jsonb);
    INSERT INTO "order" VALUES ('native','cus_account',null,false,'pending');
    INSERT INTO d4u_order VALUES ('order1',null,null,false,'active',null,'website_checkout','native');
    CREATE TABLE d4u_customer_profile(primary_medusa_customer_id text);
    CREATE TABLE d4u_customer_identity(medusa_customer_id text,email_normalized text,status text,verified_at timestamptz);
    CREATE TABLE d4u_flow_customer_email(linked_customer_id text,email_normalized text);
    CREATE TABLE d4u_flow_order_staging(flow_email_normalized text,audit_bucket text);
    CREATE TABLE provider_identity(auth_identity_id text,deleted_at timestamptz,provider text,entity_id text);
    CREATE TABLE auth_identity(id text,deleted_at timestamptz,app_metadata jsonb);
    CREATE TABLE d4u_order_progress_queue(order_id text,latest_chat_delivery_id text,status text,
      notified_at timestamptz,updated_at timestamptz)`)
  const api = express()
  api.use(express.json())
  api.use((req,res,next)=>{
    req.scope = {resolve:k=>k==='accountDependencies'?f.deps:console}
    if (req.headers['test-actor']) req.auth_context = {actor_type:'customer',actor_id:req.headers['test-actor']}
    next()
  })
  const path = '/store/account/chat-notice/'
  api.get(path+':token',require('../src/api/store/account/chat-notice/[token]/route').GET)
  api.post(path+':token/guest-session',require('../src/api/store/account/chat-notice/[token]/guest-session/route').POST)
  api.post(path+'otp/request',require('../src/api/store/account/chat-notice/otp/request/route').POST)
  api.post(path+'otp/verify',require('../src/api/store/account/chat-notice/otp/verify/route').POST)
  const http = await server(api)
  return {...http,path:http.url+path,mail:f.messages}
}

test('PG17 notice guest across store, signed chat dispatch, Redis SSE, private media, Graphile and OTP',
  {timeout:45000},async t=>{
  const fixture = await local(t)
  const chat = database(fixture.pg)
  const site = new Pool({connectionString:fixture.pg.replace('/d4u_live_chat','/website')})
  site.on('error',err=>assert.fail(err))
  site.on('connect',client=>client.on('error',err=>assert.fail(err)))
  assert.match((await chat.query('SHOW server_version')).rows[0].server_version,/^17\./)
  await chat.query('CREATE DATABASE website')
  await migrate(chat)
  await migrate(chat)
  const store = await backend(site)
  const delivered = []
  const objects = new Map()
  const endpoint = await server(async(req,res)=>{
    const key = req.url.split('?')[0]
    if (req.method==='GET') {
      const obj = objects.get(key)
      assert.equal(req.headers.range,'bytes=0-127')
      return res.writeHead(206,{'content-length':obj.size,'content-type':obj.type,
        'content-range':'bytes 0-'+(obj.size-1)+'/'+obj.size}).end(obj.data)
    }
    if (req.method==='HEAD') {
      const obj = objects.get(key)
      if (!obj) return res.writeHead(404).end()
      return res.writeHead(200,{'content-length':obj.size,'content-type':obj.type}).end()
    }
    const parts = []
    for await (const chunk of req) parts.push(chunk)
    const data = Buffer.concat(parts)
    if (req.method==='PUT') {
      objects.set(key,{data,size:data.length,type:req.headers['content-type']})
      return res.writeHead(200).end()
    }
    delivered.push(crmInbound.parse(JSON.parse(data.toString())))
    res.writeHead(200).end()
  })
  const secret = 'test-only-chat-'.repeat(3)
  const c = config({LIVE_CHAT_REDIS_URL:fixture.redis,LIVE_CHAT_JWT_SECRET:secret,
    CRM_LIVE_CHAT_WEBHOOK_SECRET:'crm-'.repeat(10),CRM_LIVE_CHAT_ACCOUNT_ID:'live_chat_testing',
    CRM_WORKSPACE_ID:'2',CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:endpoint.url,MEDUSA_INTERNAL_WEBHOOK_SECRET:'internal-'.repeat(4),
    CRM_MEDIA_ORIGINS:'https://img.3654u.top',LIVE_CHAT_R2_ENDPOINT:endpoint.url,LIVE_CHAT_R2_PRIVATE_BUCKET:'test',
    LIVE_CHAT_R2_ACCESS_KEY_ID:'test',LIVE_CHAT_R2_SECRET_ACCESS_KEY:'secret'})
  const {app,media,streams} = await createApp(chat,c)
  const abort = new AbortController()
  t.after(async()=>{
    abort.abort()
    endpoint.http.close()
    store.http.close()
    await app.close()
    await site.end()
    await chat.end()
  })
  const url = await app.listen({host:'127.0.0.1',port:0})
  Object.assign(process.env,{LIVE_CHAT_JWT_SECRET:secret,LIVE_CHAT_API_BASE_URL:url,
    MEDUSA_INTERNAL_WEBHOOK_SECRET:c.MEDUSA_INTERNAL_WEBHOOK_SECRET})
  const owner = 'cus_account'
  const iat = Math.floor(Date.now()/1000)
  const login = {sub:owner,flow_crm_id:'321',cus_code:null,verified_email:'pre@account.test',
    display_name:'Private Name',allow_crm_history:true,iat,exp:iat+600}
  const full = jwt.sign(login,secret)
  const request = async (token,path,status=200,payload,method=payload?'POST':'GET')=>{
    const res = await app.inject({url:'/v1/chat/'+path,method,payload,headers:{authorization:'Bearer '+token}})
    assert.equal(res.statusCode,status,path+' '+res.body.slice(0,120))
    return res.json()
  }
  await request(full,'bootstrap')
  const binding = async()=> (await chat.query('SELECT allow_crm_history,session_iat,flow_crm_id,history_backfilled_at FROM chat_customer_bindings WHERE medusa_customer_id=$1',[owner])).rows[0]
  const original = await binding()
  assert.equal(original.allow_crm_history,true)
  const reply = async (channel,text,extra={})=>{
    const data = crmVisibleMessage.parse({medusa_customer_id:owner,canonical_crm_id:'321',channel,text,
      crm_message_id:text,crm_conversation_id:'conv',kind:'text',direction:'outbound',occurred_at:new Date().toISOString(),...extra})
    assert.equal(await ingest(chat,streams,{type:'customer.visible_message.upserted',data}),true)
  }
  const file = {type:'image',url:'https://img.3654u.top/crm/message/example.jpg'}
  await reply('live_chat','history',{attachments:[file]})
  for (const channel of ['whatsapp','instagram','email']) await reply(channel,'old-'+channel)
  const {deliveryId,notice} = await websiteTransaction(site,tx=>enqueueLiveChatOutboundNotice(tx,{
    idempotency_key:'order:1',medusa_customer_id:owner,automation_origin:'order_progress_notice',
    text:'anchor',order_id:'order1',notice_ttl_seconds:7*86400,
    attachments:[{kind:'video',file_name:'test.mp4',size_bytes:20,mime_type:'video/mp4',
      url:'https://img.3654u.top/c365/order-media/videos/test.mp4'}],
  }))
  const token = notice.path.split('/').at(-1)
  const storeCall = async(path,status,body,actor)=>{
    const res = await fetch(store.path+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',
      cookie:'existing=untouched',...(actor?{'test-actor':actor}:{})},body:JSON.stringify(body)})
    assert.equal(res.headers.get('set-cookie'),null)
    assert.equal(res.status,status)
    return res.json()
  }
  const info = async (actor,tok=token)=>chatNoticeGuestInfo.parse(await storeCall(tok+'?guest=1',200,undefined,actor))
  const exchange = (status=200,tok=token,actor)=>storeCall(tok+'/guest-session',status,{},actor)
  assert.equal((await info()).guest_access_mode,'unavailable')
  assert.equal((await exchange(409)).code,'NOTICE_UNAVAILABLE')
  assert.equal((await storeCall(token+'/guest-session',400,{customer_id:'other'})).code,'INVALID_INPUT')
  await dispatchLiveChatOutbound(site,{deliveryId})
  process.env.LIVE_CHAT_INTERNAL_API_BASE_URL = url
  process.env.LIVE_CHAT_API_BASE_URL = 'https://store.example.test/chat-api'
  const metadata = await info()
  assert.equal(metadata.guest_access_mode,'guest_ready')
  assert.equal(metadata.masked_email,'p***@account.test')
  assert.equal(metadata.account_match,null)
  assert.equal((await info(owner)).account_match,true)
  assert.equal((await info('wrong')).account_match,false)
  assert.equal((await exchange(403,token,'wrong')).code,'WRONG_ACCOUNT')
  assert.equal((await info(undefined,'x'.repeat(43))).status,'not_found')
  assert.deepEqual(await storeCall(token,200),{state:'unauthenticated',masked_email:metadata.masked_email})
  assert.equal((await site.query('SELECT * FROM d4u_customer_refresh_session')).rowCount,0)
  assert.equal((await fetch(store.path+token+'/guest-session')).status,404)
  await reply('live_chat','before-first')
  const session = noticeGuestSession.parse(await exchange())
  assert.equal(session.chat_api_base_url,'https://store.example.test/chat-api')
  const guest = session.token
  const claims = noticeGuestClaims.parse(jwt.verify(guest,secret))
  assert.equal(claims.notice_link_id,notice.id)
  assert.equal(claims.exp-claims.iat,600)
  assert.throws(()=>jwt.verify(guest,'test-only-medusa-secret'))
  assert.equal((await site.query('SELECT * FROM d4u_customer_refresh_session')).rowCount,0)
  const call = (path,status,body,auth=guest,method)=>request(auth,'guest-notice/'+path,status,body,method)
  const list = async(auth=guest)=>chatPage.parse(await call('messages',200,undefined,auth)).messages
  await request(guest,'messages',401)
  await request(jwt.sign({...login,aud:'non-full'},secret),'messages',401)
  await call('messages',401,undefined,full)
  for (const changes of [{aud:'other'},{purpose:'other'},{guest_expires_at:iat-1},{exp:iat-1,iat:iat-10},
    {medusa_customer_id:'other'}]) {
    await call('messages',changes.medusa_customer_id?404:401,undefined,jwt.sign({...claims,...changes},secret))
  }
  const [anchor] = await list()
  assert.equal(anchor.id,metadata.anchor_message_id)
  assert.deepEqual((await list()).map(m=>m.text),['anchor'])
  const mediaUrl = id=>'media/'+id+'/url'
  const historyId = (await chat.query("SELECT attachments_json->0->>'uploadId' id FROM chat_messages WHERE text='history'")).rows[0].id
  await call(mediaUrl(historyId),404)
  const grant = chatMediaUrlResponse.parse(await call(mediaUrl(anchor.attachments[0].uploadId)))
  assert.ok(grant.url.includes('/play?ticket='))
  const play = ()=>app.inject({url:grant.url.slice('/chat-api'.length),headers:{range:'bytes=invalid'}})
  assert.equal((await play()).statusCode,416)
  const originalFetch = global.fetch
  const cdn = t.mock.method(global,'fetch',async (target,init)=>{
    assert.equal(String(target),'https://img.3654u.top/c365/order-media/videos/test.mp4')
    assert.equal(init.headers.Range,'bytes=0-3')
    return new Response(Buffer.from('test'),{status:206,headers:{'content-type':'video/mp4',
      'content-range':'bytes 0-3/20','content-length':'4'}})
  })
  const partial = await app.inject({url:grant.url.slice('/chat-api'.length),headers:{range:'bytes=0-3'}})
  cdn.mock.restore()
  assert.equal(global.fetch,originalFetch)
  assert.equal(partial.statusCode,206)
  assert.equal(partial.body,'test')
  assert.equal(partial.headers['cache-control'],'private, no-store')
  const messages = []
  let resync = false
  const live = await fetch(url+'/v1/chat/guest-notice/stream?since_seq=0',
    {headers:{authorization:'Bearer '+guest},signal:abort.signal})
  assert.equal(live.status,200)
  const reader = live.body.getReader()
  let buffer = ''
  async function until(text) {
    while (text===undefined ? !resync : !messages.some(m=>m.text===text)) {
      const {done,value} = await reader.read()
      assert.ok(!done)
      buffer+=Buffer.from(value).toString()
      const blocks = buffer.split('\n\n')
      buffer = blocks.pop()
      for (const block of blocks) {
        const raw = block.split('\n').find(line=>line.startsWith('data: '))
        if (!raw) continue
        const event = chatStreamEvent.parse(JSON.parse(raw.slice(6)))
        if (event.type==='ready') continue
        if (event.type==='resync.required') { resync=true; continue }
        assert.equal(event.type,'message.upserted')
        messages.push(event.message)
      }
    }
  }
  await until('anchor')
  await reply('live_chat','pre-send-live')
  await call('messages',400,{client_message_id:'invalid',text:'quote',replyToMessageId:anchor.id})
  const own = await call('messages',201,{client_message_id:'first',text:'guest-text'})
  assert.equal((await call('messages',201,{client_message_id:'first',text:'guest-text'})).id,own.id)
  const upload = {file_name:'sample.png',mime_type:'image/png',size_bytes:8}
  const prepared = await call('media/presign',200,upload)
  assert.equal((await fetch(prepared.putUrl,{method:'PUT',headers:prepared.headers,body:Buffer.alloc(8)})).status,200)
  const id = prepared.uploadId
  await call('media/complete',200,{upload_id:id})
  await call(mediaUrl(id),404)
  await call('messages',201,{client_message_id:'image',upload_ids:[id]})
  assert.equal(chatMediaUrlResponse.parse(await call(mediaUrl(id))).type,'image')
  const video = Buffer.from('00000010667479706D70343200000000','hex')
  const mp4 = await call('media/presign',200,{file_name:'test.mp4',mime_type:'video/mp4',size_bytes:video.length})
  assert.equal((await fetch(mp4.putUrl,{method:'PUT',headers:mp4.headers,body:video})).status,200)
  await call('media/complete',200,{upload_id:mp4.uploadId})
  await call('messages',201,{client_message_id:'video',upload_ids:[mp4.uploadId]})
  assert.equal(chatMediaUrlResponse.parse(await call(mediaUrl(mp4.uploadId))).type,'video')
  // Each runOnce may process a subset of jobs serialized on the customer's queue.
  for (let n=0;n<3 && delivered.length<3;n++) await runAndSettle(chat,tasks(chat,c,media,streams))
  assert.deepEqual(delivered.map(d=>d.kind).sort(),['image','text','video'])
  for (const event of delivered) {
    assert.equal(event.event_type,'customer.message.created')
    assert.equal(event.medusa_customer_id,owner)
    assert.equal(event.context,null)
    assert.ok(!('notice_link_id' in event || 'purpose' in event || 'guest_expires_at' in event))
  }
  await pause(10)
  await reply('whatsapp','hidden-wa')
  await reply('instagram','hidden-ig')
  await reply('email','hidden-email')
  // An upsert on the correct topic is not proof of visibility. Neither forged
  // content nor an unrelated message ID may get through to the subscriber.
  await streams.publish(owner,login,{type:'message.upserted',message:{...own,text:'forged'}})
  await streams.publish(owner,login,{type:'message.upserted',message:{...own,id:'unrelated-id',text:'unrelated'}})
  await chat.query(`INSERT INTO chat_messages(id,medusa_customer_id,crm_id,channel,direction,sender_role,
    sender_display_name,kind,text,delivery_status,occurred_at,is_history)
    SELECT 'tie',medusa_customer_id,'321','live_chat','outbound','support','Support','text','exact tie','sent',sent_at,false
    FROM chat_notice_guest_resources WHERE resource_id=$1`,[own.id])
  await chat.query(`INSERT INTO chat_messages(id,medusa_customer_id,crm_id,channel,direction,sender_role,
    sender_display_name,kind,text,delivery_status,occurred_at,is_history)
    VALUES ('late',$1,'321','live_chat','outbound','support','Support','text','late import','sent',now(),true)`,[owner])
  await reply('live_chat','delayed-history',{occurred_at:'2025-01-01T00:00:00Z'})
  await reply('live_chat','support',{reply_to_crm_message_id:'history',attachments:[file]})
  await until('support')
  assert.ok(messages.every(m=>['anchor','guest-text',null,'support'].includes(m.text) && !m.replyTo))
  const visible = await list((await exchange()).token)
  assert.deepEqual(visible.map(m=>m.text),['anchor','guest-text',null,null,'support'])
  assert.equal(visible.at(-1).replyTo,null)
  const page = await call('messages?after_seq='+own.sequenceId+'&limit=2')
  assert.ok(page.hasMore)
  assert.deepEqual(page.messages.map(m=>m.attachments[0].type),['image','video'])
  assert.deepEqual((await call('messages?before_seq='+own.sequenceId)).messages.map(m=>m.id),[anchor.id])
  await call(mediaUrl(visible.at(-1).attachments[0].uploadId))
  const another = await createChatNoticeLink(site,deliveryId,120)
  const otherSession = await exchange(200,another.path.split('/').at(-1))
  assert.ok(Date.parse(otherSession.expires_at)<=another.expires_at.getTime())
  const other = otherSession.token
  assert.deepEqual((await list(other)).map(m=>m.text),['anchor'])
  await call(mediaUrl(id),404,undefined,other)
  await call('media/complete',404,{upload_id:id},other)
  await call('messages',404,{client_message_id:'reuse',upload_ids:[id]},other)
  const separate = await call('messages',201,{client_message_id:'first',text:'different-link'},other)
  assert.notEqual(separate.id,own.id)
  await call('messages/'+own.id,404,{text:'edit'},other,'PATCH')
  await call('messages/'+own.id+'/recall',404,{},other)
  await reply('live_chat','barrier')
  await until('barrier')
  assert.ok(!messages.some(m=>m.text==='different-link'))
  assert.deepEqual(await binding(),original)
  assert.ok((await list()).every(m=>m.id!==separate.id))
  assert.equal(resync,false)
  const support = visible.at(-1)
  await ingest(chat,streams,{type:'customer.visible_message.deleted',data:{medusa_customer_id:owner,
    canonical_crm_id:'321',channel:'live_chat',crm_message_id:'support',revision:'2'}})
  await until()
  assert.ok((await list()).every(m=>m.id!==support.id))
  await call(mediaUrl(support.attachments[0].uploadId),404)
  abort.abort()
  await reader.cancel().catch(()=>{})
  await site.query(`UPDATE "order" SET customer_id='other'`)
  assert.equal((await exchange(409)).code,'NOTICE_UNAVAILABLE')
  await site.query(`UPDATE "order" SET customer_id='cus_account'`)
  await chat.query('UPDATE chat_messages SET is_deleted=true WHERE id=$1',[anchor.id])
  assert.equal((await exchange(409)).code,'NOTICE_UNAVAILABLE')
  assert.equal((await play()).statusCode,404)
  await chat.query('UPDATE chat_messages SET is_deleted=false WHERE id=$1',[anchor.id])
  await t.test('batch scope verifies every order and attachment and rejects unrelated history',async()=>{
    const {Migration20261231120000}=require('../src/modules/customer-account/migrations/Migration20261231120000')
    const migration=new Migration20261231120000(null,null)
    await migration.up()
    for(const q of migration.getQueries()) await site.query(String(q))
    await site.query("INSERT INTO d4u_order SELECT 'order2',null,null,false,'active',null,'website_checkout','native'")
    process.env.STAFF_IAM_SESSION_SECRET='test-only-'.repeat(5)
    process.env.LIVE_CHAT_API_BASE_URL=url
    const second=await websiteTransaction(site,tx=>enqueueLiveChatOutboundNotice(tx,{
      idempotency_key:'order:2',medusa_customer_id:owner,automation_origin:'order_progress_notice',
      text:'second',order_id:'order2',attachments:[{kind:'video',file_name:'more.mp4',size_bytes:20,mime_type:'video/mp4',
        url:'https://img.3654u.top/c365/order-media/videos/more.mp4'}],
    }))
    await dispatchLiveChatOutbound(site,{deliveryId:second.deliveryId})
    const batch=require('node:crypto').randomUUID()
    await site.query(`INSERT INTO d4u_stage_notice_batch
      (id,request_id,request_digest,customer_no,medusa_customer_id,mode,send_live_chat,send_email,email_edited,operator_user_id)
      VALUES ($1,'req','digest','native',$2,'batch',true,false,false,'op')`,[batch,owner])
    for(const [n,id] of [deliveryId,second.deliveryId].entries()) await site.query(`INSERT INTO d4u_stage_notice_batch_item
      (id,batch_id,sort_order,order_id,order_no,stage_bucket,version_no,message_text,media_snapshot_json,live_chat_delivery_id)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,'cad',1,'text','[]',$5)`,[batch,n,'order'+(n+1),'CD'+n,id])
    const {stageLink}=require('../src/modules/customer-account/stage-links')
    const link=await websiteTransaction(site,tx=>stageLink(tx,batch,'issue'))
    const tok=link.notice_url.split('/').pop()
    assert.equal((await storeCall(tok,200,undefined,owner)).message_id,anchor.id)
    const {token:bearer}=await exchange(200,tok)
    const scope=noticeGuestClaims.parse(jwt.verify(bearer,secret))
    assert.equal(scope.anchor_scope,'batch')
    const records=await list(bearer)
    assert.deepEqual(records.map(m=>m.text),['anchor','second'])
    assert.ok((await list()).every(m=>m.text!=='second'))
    await call(mediaUrl(historyId),404,undefined,bearer)
    const media=await call(mediaUrl(records[1].attachments[0].uploadId),200,undefined,bearer)
    const seek=()=>app.inject({url:media.url.slice('/chat-api'.length),headers:{range:'bytes=invalid'}})
    assert.equal((await seek()).statusCode,416)
    await site.query("UPDATE d4u_order SET status='cancelled' WHERE id='order2'")
    await exchange(404,tok)
    await site.query("UPDATE d4u_order SET status='active' WHERE id='order2'")
    await chat.query('UPDATE chat_messages SET is_deleted=true WHERE id=$1',[records[1].id])
    await exchange(409,tok)
    await call('messages',404,undefined,bearer)
    assert.equal((await seek()).statusCode,404)
  })
  // Exercise a live, very short remaining window. SSE must close without the next event.
  const boundary = await createChatNoticeLink(site,deliveryId,7*86400)
  await site.query("UPDATE d4u_chat_notice_link SET created_at=now()-interval '72 hours'+interval '3 seconds' WHERE id=$1",[boundary.id])
  const boundaryToken = boundary.path.split('/').at(-1)
  const short = await exchange(200,boundaryToken)
  assert.ok(Date.parse(short.expires_at)<=Date.parse(short.guest_expires_at))
  const stream = await fetch(url+'/v1/chat/guest-notice/stream',{
    headers:{authorization:'Bearer '+short.token},signal:AbortSignal.timeout(5500)})
  assert.equal(stream.status,200)
  assert.match(await stream.text(),/event: ready/)
  await call('messages',401,undefined,short.token)
  await pause(Math.max(0,Date.parse(short.guest_expires_at)-Date.now()+10))
  assert.equal((await exchange(403,boundaryToken)).code,'GUEST_WINDOW_EXPIRED')
  await site.query("UPDATE d4u_chat_notice_link SET created_at=now()-interval '72 hours',expires_at=now()+interval '96 hours' WHERE id=$1",[notice.id])
  assert.equal((await info()).guest_access_mode,'otp_required_guest_expired')
  assert.equal((await exchange(403)).code,'GUEST_WINDOW_EXPIRED')
  await storeCall('otp/request',200,{token})
  assert.equal(store.mail.at(-1).email,'pre@account.test')
  const loginResult = await storeCall('otp/verify',200,{token,code:store.mail.at(-1).code})
  assert.equal(jwt.verify(loginResult.access_token,'test-only-medusa-secret').actor_id,owner)
  await revokeChatNoticeLink(site,another.id)
  const otherToken = another.path.split('/').at(-1)
  assert.equal((await info(undefined,otherToken)).status,'revoked')
  assert.equal((await exchange(410,otherToken)).code,'NOTICE_REVOKED')
  await site.query("UPDATE d4u_chat_notice_link SET expires_at=now() WHERE id=$1",[notice.id])
  assert.equal((await info()).status,'expired')
  assert.equal((await exchange(410)).code,'NOTICE_EXPIRED')
  assert.equal((await storeCall('otp/request',400,{token})).code,'INVALID_NOTICE')
})
