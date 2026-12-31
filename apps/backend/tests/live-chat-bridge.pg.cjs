// Monorepo smoke test. Build chat-service first. No external database, CDN or CRM.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {Pool} = require('pg')
const {runMigrations,runOnce} = require('graphile-worker')
const {local,server,runAndSettle} = require('../../chat-service/tests/local.cjs')
const {database,migrate} = require('../../chat-service/dist/apps/chat-service/src/db/migrate')
const {createApp} = require('../../chat-service/dist/apps/chat-service/src/app')
const {config} = require('../../chat-service/dist/apps/chat-service/src/config')
const {tasks} = require('../../chat-service/dist/apps/chat-service/src/worker/deliver')
const {Migration20261229220000} = require('../src/modules/customer-account/migrations/Migration20261229220000')
const {websiteTransaction} = require('../src/worker/enqueue')
const {websiteTasks} = require('../src/worker/registry')
const {runnerPreset} = require('../src/worker/runtime')
const {enqueueLiveChatOutboundNotice,resolveChatNotice,getLiveChatDelivery} = require('../src/modules/customer-account/live-chat-outbound')

test('website and chat databases communicate over signed HTTP with a separate CRM queue',async t=>{
  const fixture = await local(t)
  const chat = database(fixture.pg)
  const site = new Pool({connectionString:fixture.pg.replace('/d4u_live_chat','/website')})
  site.on('error',err=>assert.fail(err))
  site.on('connect',client=>client.on('error',err=>assert.fail(err)))
  await chat.query('CREATE DATABASE website')
  await migrate(chat)
  await runMigrations({pgPool:site})
  const migration = new Migration20261229220000(null,null)
  await migration.up()
  for (const sql of migration.getQueries()) await site.query(String(sql))
  await site.query(`CREATE TABLE customer(id text,email text,has_account bool,deleted_at timestamptz,first_name text,last_name text);
    CREATE TABLE d4u_customer_identity(medusa_customer_id text,email_normalized text,status text,verified_at timestamptz);
    INSERT INTO customer VALUES ('customer_1','owner@example.test',true,null)`)
  const events = []
  const receivedHeaders = []
  const crm = await server(async (req,res)=>{
    let body = ''
    for await (const chunk of req) body+=chunk
    receivedHeaders.push(req.headers)
    events.push(JSON.parse(body))
    res.writeHead(202).end()
  })
  const secret = 'internal-'.repeat(4)
  const c = config({LIVE_CHAT_REDIS_URL:fixture.redis,LIVE_CHAT_JWT_SECRET:'jwt-'.repeat(10),
    CRM_LIVE_CHAT_WEBHOOK_SECRET:'crm-'.repeat(10),CRM_LIVE_CHAT_ACCOUNT_ID:'live_chat_testing',
    CRM_WORKSPACE_ID:'2',CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:crm.url,MEDUSA_INTERNAL_WEBHOOK_SECRET:secret,
    CRM_LIVE_CHAT_MIRROR_OUTBOUND_ENABLED:'true'})
  const {app,media,streams} = await createApp(chat,c)
  t.after(async()=>{crm.http.close(); await app.close(); await site.end(); await chat.end()})
  process.env.LIVE_CHAT_API_BASE_URL = await app.listen({host:'127.0.0.1',port:0})
  process.env.MEDUSA_INTERNAL_WEBHOOK_SECRET = secret
  const input = {idempotency_key:'event:123',medusa_customer_id:'customer_1',automation_origin:'medusa_system_notice',
    text:'Your update',notice_ttl_seconds:600,metadata:{order_no:'#102',version:3}}
  const {deliveryId,notice} = await websiteTransaction(site,tx=>enqueueLiveChatOutboundNotice(tx,input))
  const dispatch = ()=>runOnce({pgPool:site,taskList:websiteTasks(site),preset:runnerPreset(),noHandleSignals:true})
  await dispatch()
  const record = await getLiveChatDelivery(site,deliveryId)
  assert.equal(record.status,'sent')
  assert.equal(events.length,0)
  const link = await resolveChatNotice(site,notice.path.split('/').at(-1),'customer_1')
  assert.equal(link.message_id,record.chat_message_id)
  assert.equal((await chat.query('SELECT id FROM chat_messages')).rows[0].id,link.message_id)
  // Lost acknowledgment after chat commit. Re-resolve hints without duplicating the message.
  await site.query("UPDATE customer SET first_name='Alice',last_name='Chen'")
  await site.query("UPDATE d4u_live_chat_outbound_delivery SET status='sending' WHERE id=$1",[deliveryId])
  await site.query("SELECT graphile_worker.add_job('live_chat_outbound_dispatch',$1::json)",[{deliveryId}])
  await dispatch()
  assert.equal((await getLiveChatDelivery(site,deliveryId)).chat_message_id,link.message_id)
  assert.equal((await chat.query('SELECT id FROM chat_messages')).rowCount,1)
  assert.equal((await chat.query('SELECT payload FROM graphile_worker._private_jobs')).rows[0].payload.messageId,link.message_id)
  await runAndSettle(chat,tasks(chat,c,media,streams))
  assert.equal(events.length,1)
  assert.equal(receivedHeaders[0].cookie,undefined)
  assert.equal(receivedHeaders[0].authorization,undefined)
  assert.match(receivedHeaders[0]['x-chat-timestamp'],/^\d{10}$/)
  assert.equal(receivedHeaders[0]['idempotency-key'],events[0].external_event_id)
  assert.equal(events[0].external_message_id,record.chat_external_message_id)
  assert.equal('message' in events[0],false)
  assert.deepEqual(events[0].customer_profile,{display_name:'Alice Chen',verified_email:null})
  assert.equal(events[0].kind,'text')
  assert.deepEqual(events[0].attachments,[])
  assert.equal('cards' in events[0],false)
  assert.equal(events[0].text,input.text)
  assert.deepEqual(events[0].metadata,input.metadata)
  assert.equal((await chat.query('SELECT crm_mirror_status FROM chat_messages')).rows[0].crm_mirror_status,'mirrored')
})
