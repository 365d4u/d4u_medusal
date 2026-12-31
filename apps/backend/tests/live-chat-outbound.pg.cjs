// Run with PG17 on PATH: node --require ts-node/register --test tests/live-chat-outbound.pg.cjs
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {mkdtempSync,rmSync} = require('node:fs')
const {createHmac,createHash} = require('node:crypto')
const {createServer} = require('node:http')
const {once} = require('node:events')
const {Pool} = require('pg')
const {runMigrations,runOnce} = require('graphile-worker')
const {Migration20261229220000} = require('../src/modules/customer-account/migrations/Migration20261229220000')
const {websiteTasks} = require('../src/worker/registry')
const {websiteTransaction} = require('../src/worker/enqueue')
const {runnerPreset} = require('../src/worker/runtime')
const {enqueueLiveChatOutboundNotice,resolveChatNotice,noticeLoginEmail,getLiveChatDelivery,
  createChatNoticeLink,revokeChatNoticeLink,outboundTask} = require('../src/modules/customer-account/live-chat-outbound')

test('PG17 website outbox, dispatch and revocable notice links',async t=>{
  const pg = (cmd,...args)=>execFileSync(cmd,args,{encoding:'utf8'})
  assert.match(pg('initdb','--version'),/ 17\./)
  const dir = mkdtempSync('/tmp/notice-pg17-')
  pg('initdb','-D',dir+'/db','-A','trust','-U','postgres','-E','UTF8','--locale=C','--no-sync')
  pg('pg_ctl','-D',dir+'/db','-l',dir+'/pg.log','-o',"-F -h '' -k "+dir,'-w','start')
  const db = new Pool({host:dir,user:'postgres',database:'postgres',port:5432})
  db.on('error',error=>assert.fail(error))
  db.on('connect',client=>client.on('error',error=>assert.fail(error)))
  const requests = []
  let status = 200
  const server = createServer(async(req,res)=>{
    let body = ''
    for await (const part of req) body+=part
    requests.push({body,headers:req.headers,url:req.url})
    res.writeHead(status,{'content-type':'application/json'})
    res.end(JSON.stringify({message_id:'msg',external_message_id:'wlc_sys_1',conversation_id:'conv',
      deduplicated:false,crm_mirror_queued:true}))
  })
  t.after(async()=>{
    server.close()
    await db.end()
    pg('pg_ctl','-D',dir+'/db','-m','immediate','stop')
    rmSync(dir,{recursive:true,force:true})
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const secret = 'internal-'.repeat(4)
  process.env.MEDUSA_INTERNAL_WEBHOOK_SECRET = secret
  process.env.LIVE_CHAT_API_BASE_URL = 'http://127.0.0.1:'+server.address().port
  await runMigrations({pgPool:db})
  for (let i=0;i<2;i++) {
    const migration = new Migration20261229220000(null,null)
    await migration.up()
    for (const sql of migration.getQueries()) await db.query(String(sql))
  }
  await db.query(`CREATE TABLE d4u_order_progress_queue(order_id text,latest_chat_delivery_id text,status text,
      notified_at timestamptz,updated_at timestamptz);
    CREATE TABLE customer(id text,email text,has_account bool,deleted_at timestamptz,metadata jsonb,first_name text,last_name text);
    INSERT INTO customer VALUES ('alice','alice@example.test',true),('bob','bob@example.test',true);
    CREATE TABLE d4u_order(id text,customer_no text,deleted_at timestamptz,is_test bool,status text,
      detail_json jsonb,origin text,medusa_order_id text);
    CREATE TABLE "order"(id text,customer_id text,deleted_at timestamptz,is_draft_order bool,status text,metadata jsonb);
    INSERT INTO "order" VALUES ('ord','alice',null,false,'pending');
    INSERT INTO d4u_order VALUES ('order1',null,null,false,'active',null,'website_checkout','ord');
    CREATE TABLE d4u_customer_profile(primary_medusa_customer_id text,customer_no text,status text,version int,
      merged_into_customer_no text,crm_id text,display_name text,audit_status text);
    CREATE TABLE d4u_customer_credential_state(customer_id text,password_verified_source text);
    CREATE TABLE d4u_flow_customer_staging(flow_cus_id text,crm_id text,audit_status text,merged_into_cus_id text);
    CREATE TABLE d4u_customer_identity(medusa_customer_id text,email_normalized text,status text,verified_at timestamptz,id text,customer_no text);
    CREATE TABLE d4u_flow_customer_email(linked_customer_id text,email_normalized text,email_status text,flow_cus_id text,crm_id text);
    CREATE TABLE d4u_flow_order_staging(flow_email_normalized text,audit_bucket text);
    CREATE TABLE d4u_customer_auth_identity(deleted_at timestamptz,email_normalized text,customer_id text,email_verified bool);
    CREATE TABLE provider_identity(auth_identity_id text,deleted_at timestamptz,provider text,entity_id text);
    CREATE TABLE auth_identity(id text,deleted_at timestamptz,app_metadata jsonb)`)
  const input = {idempotency_key:'order:1',medusa_customer_id:'alice',automation_origin:'order_progress_notice',
    text:'Ready',order_id:'order1',notice_ttl_seconds:900}
  const enqueue = extra=>websiteTransaction(db,tx=>enqueueLiveChatOutboundNotice(tx,{...input,...extra}))
  const job = websiteTasks(db)[outboundTask]
  assert.ok(job)
  await assert.rejects(websiteTransaction(db,async tx=>{
    await enqueueLiveChatOutboundNotice(tx,input)
    throw Error('rollback')
  }),/rollback/)
  for (const table of ['d4u_live_chat_outbound_delivery','d4u_chat_notice_link','graphile_worker.jobs'])
    assert.equal((await db.query('SELECT * FROM '+table)).rowCount,0)
  await assert.rejects(enqueueLiveChatOutboundNotice(db,input),/caller-owned transaction/)
  await assert.rejects(enqueue({medusa_customer_id:''}))
  await assert.rejects(enqueue({attachments:[{kind:'image',url:'https://evil.test/a.jpg',file_name:'a.jpg',mime_type:'image/jpeg',size_bytes:1}]}))
  const results = await Promise.all([enqueue({}),enqueue({})])
  const {deliveryId,notice} = results.find(r=>!r.deduplicated)
  assert.equal(results.find(r=>r.deduplicated).deliveryId,deliveryId)
  await assert.rejects(enqueue({text:'changed'}),/IDEMPOTENCY_CONFLICT/)
  const token = notice.path.split('/').at(-1)
  const links = await db.query('SELECT * FROM d4u_chat_notice_link')
  assert.equal(links.rowCount,1)
  assert.equal(links.rows[0].token_hash,createHash('sha256').update(token).digest('hex'))
  assert.ok(!JSON.stringify(links.rows).includes(token))
  assert.deepEqual((await db.query('SELECT payload FROM graphile_worker._private_jobs')).rows,[{payload:{deliveryId}}])
  const forged = 'z'.repeat(43)
  assert.deepEqual(await resolveChatNotice(db,forged,'alice'),{state:'invalid'})
  await assert.rejects(noticeLoginEmail(db,forged),/INVALID_NOTICE/)
  assert.deepEqual(await resolveChatNotice(db,token),{state:'unauthenticated',masked_email:'a***@example.test'})
  assert.deepEqual(await resolveChatNotice(db,token,'bob'),{state:'wrong_account',masked_email:'a***@example.test'})
  assert.equal(await noticeLoginEmail(db,token),'alice@example.test')
  assert.equal((await resolveChatNotice(db,token,'alice')).message_id,null)
  await runOnce({pgPool:db,taskList:websiteTasks(db),preset:runnerPreset(),noHandleSignals:true})
  const state = ()=>getLiveChatDelivery(db,deliveryId)
  assert.equal((await state()).status,'sent')
  assert.equal((await state()).chat_conversation_id,'conv')
  assert.equal((await db.query('SELECT chat_message_id FROM d4u_chat_notice_link')).rows[0].chat_message_id,'msg')
  assert.deepEqual(await resolveChatNotice(db,token,'alice'),{state:'matched',message_id:'msg',automation_origin:input.automation_origin})
  const execute = id=>job({deliveryId:id},{job:{attempts:1,max_attempts:8}})
  await execute(deliveryId)
  assert.equal(requests.length,1)
  const {headers,url,body} = requests[0]
  assert.equal(url,'/internal/medusa/outbound-messages')
  assert.equal(headers['x-chat-signature'],'sha256='+createHmac('sha256',secret).update(headers['x-chat-timestamp']+'.'+body).digest('hex'))
  assert.deepEqual(JSON.parse(body),{idempotency_key:input.idempotency_key,automation_origin:input.automation_origin,
    medusa_customer_id:'alice',text:'Ready',attachments:[]})
  await revokeChatNoticeLink(db,notice.id)
  assert.deepEqual(await resolveChatNotice(db,token,'alice'),{state:'invalid'})
  await assert.rejects(noticeLoginEmail(db,token))
  const replacement = await createChatNoticeLink(db,deliveryId)
  await db.query("UPDATE d4u_chat_notice_link SET expires_at=now()-interval '1 second'")
  assert.deepEqual(await resolveChatNotice(db,replacement.path.split('/').at(-1)),{state:'invalid'})
  status = 503
  const retry = await enqueue({idempotency_key:'retry'})
  await assert.rejects(execute(retry.deliveryId),/dispatch failed/)
  assert.equal((await getLiveChatDelivery(db,retry.deliveryId)).status,'queued')
  status = 409
  await execute(retry.deliveryId)
  const failure = await getLiveChatDelivery(db,retry.deliveryId)
  assert.deepEqual([failure.status,failure.last_error,failure.attempt_count],['failed','CHAT_HTTP_409',2])
  const changed = await enqueue({idempotency_key:'changed'})
  await db.query(`UPDATE "order" SET customer_id='bob'`)
  await execute(changed.deliveryId)
  assert.equal((await getLiveChatDelivery(db,changed.deliveryId)).status,'cancelled')
  const deleted = await enqueue({idempotency_key:'deleted',order_id:null})
  await db.query("UPDATE customer SET deleted_at=now() WHERE id='alice'")
  await execute(deleted.deliveryId)
  assert.equal((await getLiveChatDelivery(db,deleted.deliveryId)).status,'cancelled')
  assert.equal(requests.length,3)

  await db.query(`INSERT INTO d4u_customer_profile VALUES ('bob','CUS003010','active',1,null,'55',' Bob Chen ','ok');
    INSERT INTO d4u_customer_identity VALUES ('bob','bob@example.test','active',now(),'i','CUS003010')`)
  const send = async (key,customer_hints)=>{
    const {deliveryId} = await enqueue({idempotency_key:key,order_id:null,medusa_customer_id:'bob',customer_hints})
    await execute(deliveryId)
    const snapshot = (await db.query('SELECT payload_snapshot_json FROM d4u_live_chat_outbound_delivery WHERE id=$1',[deliveryId])).rows[0]
    assert.deepEqual(snapshot.payload_snapshot_json.customer_hints,customer_hints)
    return JSON.parse(requests.at(-1).body).customer_hints
  }
  status = 200
  const ids = {crm_id:'55',cus_code:'CUS003010'}
  assert.deepEqual(await send('verified'),{...ids,display_name:'Bob Chen',verified_email:'bob@example.test'})
  await db.query("UPDATE d4u_customer_identity SET verified_at=null; UPDATE d4u_customer_profile SET display_name=' Customer '")
  assert.deepEqual(await send('unverified'),ids)
  await db.query("UPDATE customer SET first_name=' Bob ',last_name=' Lee '; UPDATE d4u_customer_identity SET verified_at=now(); INSERT INTO d4u_customer_auth_identity VALUES(null,'bob@example.test','bob',false)")
  assert.deepEqual(await send('fallback',{crm_id:'77',display_name:'Customer'}),{...ids,crm_id:'77',display_name:'Bob Lee'})
  await db.query("DELETE FROM d4u_customer_auth_identity; UPDATE d4u_customer_profile SET crm_id='0'")
  assert.deepEqual(await send('invalid'),{display_name:'Bob Lee'})
})
