const {test} = require('node:test')
const assert = require('node:assert/strict')
const {randomUUID,createHmac} = require('node:crypto')
const jwt = require('jsonwebtoken')
const {runOnce} = require('graphile-worker')
const {local,server} = require('./local.cjs')
const {config} = require('../dist/apps/chat-service/src/config')
const {createApp} = require('../dist/apps/chat-service/src/app')
const {database,migrate} = require('../dist/apps/chat-service/src/db/migrate')
const {tasks} = require('../dist/apps/chat-service/src/worker/deliver')
const {chatRead,chatReadResponse,crmReadReceiptEventSchema} = require('../dist/apps/chat-service/src/contracts')

const settings = {LIVE_CHAT_JWT_SECRET:'chat-jwt-'.repeat(5),CRM_LIVE_CHAT_WEBHOOK_SECRET:'crm-secret-'.repeat(4),
  CRM_WORKSPACE_ID:'2',CRM_LIVE_CHAT_ACCOUNT_ID:'testmedusa.365d4u.com',LIVE_CHAT_REDIS_URL:'redis://localhost',
  CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:'http://127.0.0.1/inbox'}
test('unambiguous cursor aliases and strict, reference-only CRM v1 receipt',()=>{
  for (const key of ['last_read_sequence_id','up_to_sequence_id','read_seq'])
    assert.equal(chatRead.parse({[key]:'9007199254740993'}).last_read_sequence_id,'9007199254740993')
  for (const body of [{},{read_seq:'-1'},{read_seq:'1',up_to_sequence_id:'2'},{read_seq:'1',client_platform:'tv'},
    {read_seq:'1',crm_id:'42'}]) assert.equal(chatRead.safeParse(body).success,false)
  const at = new Date().toISOString()
  const event = {schema_version:1,event_type:'customer.messages.read',external_event_id:'lc_rr_a',
    account_id:settings.CRM_LIVE_CHAT_ACCOUNT_ID,medusa_customer_id:'cus_1',crm_id:null,
    read_up_to_crm_message_id:'abc',read_up_to_external_message_id:null,read_at:at,occurred_at:at,client_platform:'web'}
  assert.deepEqual(crmReadReceiptEventSchema.parse(event),event)
  for (const bad of [{read_up_to_crm_message_id:null},{read_up_to_external_message_id:''},{crm_id:123},
    {read_at:'2026-01-01'},{external_event_id:'abc'},{text:'private'},{email:'private'}])
    assert.equal(crmReadReceiptEventSchema.safeParse({...event,...bad}).success,false)
  assert.equal(config(settings).CRM_LIVE_CHAT_SEND_READ_RECEIPTS,false)
  assert.equal(config({...settings,CRM_LIVE_CHAT_SEND_READ_RECEIPTS:'true'}).CRM_LIVE_CHAT_READ_RECEIPT_WEBHOOK_URL,undefined)
  assert.throws(()=>config({...settings,CRM_LIVE_CHAT_READ_RECEIPT_WEBHOOK_URL:'http://example.test/read-receipt'}))
})

test('read receipts on isolated PostgreSQL, Redis, Graphile and signed HTTP',{timeout:60000},async t=>{
  const db = await local(t)
  const pool = database(db.pg)
  const sql = async (query,args)=>(await pool.query(query,args)).rows
  const sent = []
  let status = 200
  let duringDelivery
  const endpoint = '/api/integrations/live-chat/testing-inbox/read-receipt'
  const mock = await server(async(req,res)=>{
    let body = ''
    for await (const chunk of req) body+=chunk
    const ts = req.headers['x-chat-timestamp']
    assert.equal(req.url,endpoint)
    assert.equal(req.method,'POST')
    assert.match(ts,/^\d{10}$/)
    assert.equal(req.headers['x-chat-signature'],'sha256='+createHmac('sha256',settings.CRM_LIVE_CHAT_WEBHOOK_SECRET)
      .update(ts+'.'+body).digest('hex'))
    const event = crmReadReceiptEventSchema.parse(JSON.parse(body))
    assert.equal(req.headers['idempotency-key'],event.external_event_id)
    assert.equal(event.account_id,settings.CRM_LIVE_CHAT_ACCOUNT_ID)
    sent.push(event)
    if (duringDelivery) {
      const fn = duringDelivery
      duringDelivery = undefined
      await fn()
    }
    if (status===0) return res.destroy()
    res.writeHead(status)
    res.end(JSON.stringify({applied:false,ignored:true}))
  })
  t.after(async()=>{mock.http.close(); await pool.end()})
  const c = config({...settings,LIVE_CHAT_REDIS_URL:db.redis,CRM_LIVE_CHAT_READ_RECEIPT_WEBHOOK_URL:mock.url+endpoint})
  await migrate(pool)
  await migrate(pool)
  const {app,streams,media} = await createApp(pool,c)
  t.after(()=>app.close())
  const run = ()=>runOnce({pgPool:pool,taskList:tasks(pool,c,media,streams),noHandleSignals:true})
  const jobs = ()=>sql("SELECT *,run_at>created_at AS delayed FROM graphile_worker.jobs WHERE task_identifier='deliver_read_receipt_to_crm'")
  const retry = async()=>{
    const [job] = await jobs()
    await sql('SELECT graphile_worker.reschedule_jobs(ARRAY[$1::bigint],run_at:=now())',[job.id])
    await run()
  }
  const watermark = async owner=>(await sql('SELECT * FROM chat_read_receipts WHERE medusa_customer_id=$1',[owner.sub]))[0]
  const customer = async(sub,flow_crm_id=null,allow_crm_history=true)=>{
    const token = jwt.sign({sub,flow_crm_id,cus_code:null,display_name:'Test',allow_crm_history,
      verified_email:allow_crm_history?sub+'@example.test':null},c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
    const headers = {authorization:'Bearer '+token}
    const boot = await app.inject({url:'/v1/chat/bootstrap',headers})
    assert.equal(boot.statusCode,200)
    return {sub,headers,flow_crm_id}
  }
  const message = async(owner,opts={})=>{
    const {channel='live_chat',history=false,deleted=false,customer=false,crm=owner.flow_crm_id,
      ref=randomUUID(),ext=null,delivery='sent'} = opts
    const [row] = await sql("INSERT INTO chat_messages(id,medusa_customer_id,crm_id,channel,direction,sender_role,"+
      "sender_display_name,kind,crm_message_id,external_message_id,delivery_status,occurred_at,is_local,is_history,is_deleted) "+
      "VALUES($1,$2,$3,$4,$5,$6,'Name','text',$7,$8,$9,now(),$10,$11,$12) RETURNING id,sequence_id",
    [randomUUID(),owner.sub,crm,channel,customer?'inbound':'outbound',customer?'customer':'support',ref,ext,delivery,customer,history,deleted])
    return row
  }
  const read = async(owner,m,extra={},expected=200)=>{
    const response = await app.inject({method:'POST',url:'/v1/chat/read',headers:owner.headers,
      payload:{last_read_sequence_id:m.sequence_id,seen_live_chat_message_id:m.id,...extra}})
    assert.equal(response.statusCode,expected,response.body)
    if (expected===200) return chatReadResponse.parse(response.json())
  }
  const owner = await customer('alice','123')
  const first = await message(owner,{ref:'99999'})
  const second = await message(owner,{ref:'11',ext:'wlc_out_2'})
  await t.test('disabled, dry run, missing URL and legacy cursors only advance local reads',async()=>{
    const before = await read(owner,first)
    assert.equal(before.unreadCount,1)
    c.CRM_LIVE_CHAT_SEND_READ_RECEIPTS = true
    c.CRM_LIVE_CHAT_DRY_RUN = true
    await read(owner,first)
    c.CRM_LIVE_CHAT_DRY_RUN = false
    c.CRM_LIVE_CHAT_READ_RECEIPT_WEBHOOK_URL = undefined
    await read(owner,first)
    c.CRM_LIVE_CHAT_READ_RECEIPT_WEBHOOK_URL = mock.url+endpoint
    const legacy = await read(owner,{sequence_id:first.sequence_id})
    assert.deepEqual(legacy,{lastReadSequenceId:first.sequence_id,unreadCount:1})
    assert.equal(await watermark(owner),undefined)
    assert.deepEqual(await jobs(),[])
  })
  await t.test('invalid, foreign, ahead, external, deleted, history, customer and unaddressable hints are ignored',async()=>{
    const foreign = await message(await customer('other','233'))
    for (const id of ['bad',randomUUID(),foreign.id,second.id]) await read(owner,first,{seen_live_chat_message_id:id})
    const deleted = await message(owner,{deleted:true})
    for (const opts of [{channel:'whatsapp'},{channel:'instagram'},{history:true},{customer:true},{ref:null}])
      await read(owner,await message(owner,opts))
    const cursor = await message(owner,{channel:'email'})
    await read(owner,cursor,{seen_live_chat_message_id:deleted.id})
    await read(owner,foreign,{},400)
    assert.equal(await watermark(owner),undefined)
    assert.deepEqual(await jobs(),[])
  })
  await t.test('receipt and local cursor roll back together when Graphile is unavailable',async()=>{
    const rollback = await customer('rollback','234')
    const msg = await message(rollback)
    await sql('ALTER SCHEMA graphile_worker RENAME TO paused')
    try { await read(rollback,msg,{},503) }
    finally { await sql('ALTER SCHEMA paused RENAME TO graphile_worker') }
    assert.equal(await watermark(rollback),undefined)
    assert.deepEqual(await sql('SELECT * FROM chat_read_cursors WHERE medusa_customer_id=$1',[rollback.sub]),[])
  })
  await t.test('independent monotone pending, concurrent job folding, stable 200 ignored acknowledgement',async()=>{
    await read(owner,first)
    const original = await watermark(owner)
    assert.equal(original.pending_read_sequence_id,first.sequence_id)
    assert.equal(original.synced_read_sequence_id,'0')
    await Promise.all([read(owner,second,{client_platform:'ios_app'}),read(owner,first),read(owner,second,{client_platform:'ios_app'})])
    const pending = await watermark(owner)
    assert.ok(pending.pending_read_at>original.pending_read_at)
    assert.equal(pending.pending_read_sequence_id,second.sequence_id)
    assert.equal((await jobs()).length,1)
    await run()
    assert.equal(sent.length,1)
    assert.deepEqual(sent[0],{event_type:'customer.messages.read',schema_version:1,external_event_id:pending.pending_event_id,
      account_id:c.CRM_LIVE_CHAT_ACCOUNT_ID,medusa_customer_id:owner.sub,crm_id:'123',read_up_to_crm_message_id:'11',
      read_up_to_external_message_id:'wlc_out_2',client_platform:'ios_app',
      read_at:pending.pending_read_at.toISOString(),occurred_at:pending.pending_read_at.toISOString()})
    const synced = await watermark(owner)
    assert.equal(synced.synced_read_sequence_id,second.sequence_id)
    assert.deepEqual(synced.synced_read_at,pending.pending_read_at)
    await read(owner,second)
    await read(owner,first)
    assert.deepEqual(await jobs(),[])
    assert.deepEqual(await watermark(owner),synced)
  })
  await t.test('restricted requires its own confirmed send, no stale CRM identity and no pure browsing receipts',async()=>{
    const browser = await customer('browser')
    const unmapped = await message(browser,{crm:'524'})
    const own = await message(browser,{customer:true})
    await read(browser,own,{seen_live_chat_message_id:unmapped.id})
    assert.equal(await watermark(browser),undefined)
    const limited = await customer('limited',null,false)
    await sql('UPDATE chat_customer_bindings SET live_chat_crm_id=$2 WHERE medusa_customer_id=$1',[limited.sub,'999'])
    const support = await message(limited,{crm:'999',ref:null,ext:'wlc_out_only'})
    await read(limited,support)
    const proof = await message(limited,{customer:true})
    await read(limited,support)
    assert.equal(await watermark(limited),undefined)
    assert.deepEqual(await jobs(),[])
    await sql("UPDATE chat_messages SET delivery_status='delivered' WHERE id=$1",[proof.id])
    await read(limited,support,{last_read_sequence_id:undefined,up_to_sequence_id:support.sequence_id,client_platform:'android_app'})
    await run()
    assert.equal(sent.at(-1).medusa_customer_id,limited.sub)
    assert.equal(sent.at(-1).crm_id,null)
    assert.equal(sent.at(-1).read_up_to_crm_message_id,null)
    assert.equal(sent.at(-1).read_up_to_external_message_id,'wlc_out_only')
    assert.equal(sent.at(-1).client_platform,'android_app')
  })
  await t.test('worker rechecks scope, deletion and kill switch when draining queued work',async()=>{
    const before = sent.length
    const relink = await customer('relink','888')
    await read(relink,await message(relink))
    await sql('UPDATE chat_customer_bindings SET flow_crm_id=$2 WHERE medusa_customer_id=$1',[relink.sub,'889'])
    await run()
    const gone = await message(owner)
    await read(owner,gone)
    await sql('UPDATE chat_messages SET is_deleted=true WHERE id=$1',[gone.id])
    await run()
    await read(owner,await message(owner))
    c.CRM_LIVE_CHAT_SEND_READ_RECEIPTS = false
    try { await run() } finally { c.CRM_LIVE_CHAT_SEND_READ_RECEIPTS = true }
    assert.equal(sent.length,before)
    assert.deepEqual(await jobs(),[])
  })
  await t.test('400 is terminal, 503, 429 and a lost response retry the exact event and idempotency key',async()=>{
    const old = await watermark(owner)
    const rejected = await message(owner)
    status = 400
    await read(owner,rejected)
    await run()
    assert.ok((await watermark(owner)).rejected_at)
    assert.equal((await watermark(owner)).synced_read_sequence_id,old.synced_read_sequence_id)
    await read(owner,rejected)
    assert.deepEqual(await jobs(),[])
    const latest = await message(owner,{ref:'non-numeric'})
    await read(owner,latest)
    status = 503
    await run()
    const event = sent.at(-1)
    assert.equal(event.read_up_to_crm_message_id,'non-numeric')
    assert.equal(event.client_platform,'web')
    const [failed] = await jobs()
    assert.equal(failed.attempts,1)
    assert.equal(failed.delayed,true)
    status = 429
    await retry()
    assert.equal((await jobs())[0].attempts,2)
    assert.deepEqual(sent.at(-1),event)
    status = 0
    await retry()
    assert.equal((await jobs())[0].attempts,3)
    assert.deepEqual(sent.at(-1),event)
    status = 200
    await retry()
    assert.deepEqual(sent.at(-1),event)
    assert.equal((await watermark(owner)).synced_read_sequence_id,latest.sequence_id)
    assert.deepEqual(await jobs(),[])
  })
  await t.test('newer receipt arriving during HTTP is not acknowledged by an older response',async()=>{
    const start = await message(owner)
    const latest = await message(owner)
    const before = sent.length
    await read(owner,start)
    duringDelivery = ()=>read(owner,latest)
    await run()
    if ((await jobs()).length) {
      assert.equal((await watermark(owner)).synced_read_sequence_id,start.sequence_id)
      await run()
    }
    assert.equal(sent.length,before+2)
    assert.notEqual(sent.at(-1).external_event_id,sent.at(-2).external_event_id)
    assert.equal((await watermark(owner)).synced_read_sequence_id,latest.sequence_id)
    assert.deepEqual(await jobs(),[])
  })
  await t.test('a prolonged outage retains one delayed job after the retry budget is spent',async()=>{
    c.LIVE_CHAT_MAX_ATTEMPTS = 1
    const latest = await message(owner)
    await read(owner,latest)
    status = 503
    await run()
    const delayed = await jobs()
    assert.equal(delayed.length,1)
    assert.ok(delayed[0].run_at.getTime()>Date.now()+800000)
    const event = sent.at(-1)
    status = 200
    await retry()
    assert.deepEqual(sent.at(-1),event)
    assert.equal((await watermark(owner)).synced_read_sequence_id,latest.sequence_id)
    assert.deepEqual(await jobs(),[])
  })
})
