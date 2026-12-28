const {test} = require('node:test')
const assert = require('node:assert/strict')
const {randomUUID} = require('node:crypto')
const jwt = require('jsonwebtoken')
const {runOnce} = require('graphile-worker')
const {local,server} = require('./local.cjs')
const {createApp} = require('../dist/apps/chat-service/src/app')
const {config} = require('../dist/apps/chat-service/src/config')
const {database,migrate} = require('../dist/apps/chat-service/src/db/migrate')
const {tasks} = require('../dist/apps/chat-service/src/worker/deliver')
const {signature} = require('../dist/apps/chat-service/src/crm-bridge/signature')
const {ingest} = require('../dist/apps/chat-service/src/crm-bridge/events')
const {decodeEvent} = require('../dist/apps/chat-service/src/crm-bridge/mq-consumer')
const {chatEditRequest,chatEditResponse,chatRecallResponse,chatStreamEvent,crmInbound,crmMessageMutation,
  chatBootstrap,chatPage} = require('../dist/apps/chat-service/src/contracts')

test('strict edit input and v1 mutation variants',()=>{
  assert.equal(chatEditRequest.parse({text:'  text  '}).text,'text')
  assert.equal(chatEditRequest.parse({text:'x'.repeat(2000)}).text.length,2000)
  for (const bad of [{text:' '},{text:'x'.repeat(2001)},{text:'hello',upload_ids:[]}]) assert.throws(()=>chatEditRequest.parse(bad))
  const at = new Date().toISOString()
  const data = {account_id:'testmedusa.365d4u.com',schema_version:1,external_event_id:'evt',medusa_customer_id:'cus_1',
    crm_id:null,cus_code:null,external_message_id:'web_1',crm_message_id:null,external_conversation_id:'conv',occurred_at:at}
  const edit = {...data,event_type:'customer.message.edited',text:'after',edited_at:at}
  const recall = {...data,event_type:'customer.message.recalled',recalled_at:at}
  assert.deepEqual(crmInbound.parse(edit),edit)
  assert.deepEqual(crmInbound.parse(recall),recall)
  for (const bad of [{...edit,text:''},{...edit,edited_at:null},{...recall,text:'private'},{...recall,crm_message_id:undefined},
    {...recall,profile:{}},{...edit,version:2}]) assert.throws(()=>crmMessageMutation.parse(bad))
})

test('bidirectional edit and recall over isolated PostgreSQL, Graphile, Redis and SSE',{timeout:60000},async t=>{
  const db = await local(t)
  const pool = database(db.pg)
  const sql = async(query,args)=>(await pool.query(query,args)).rows
  const secret = 'mutations-secret-'.repeat(3)
  const sent = []
  let duringSend
  let status = 202
  const mock = await server(async(req,res)=>{
    let body = ''
    for await (const chunk of req) body+=chunk
    const event = crmInbound.parse(JSON.parse(body))
    assert.equal(req.headers['idempotency-key'],event.external_event_id)
    assert.equal(req.headers['x-chat-signature'],signature(secret,req.headers['x-chat-timestamp'],body))
    sent.push(event)
    if (duringSend) {
      const callback = duringSend
      duringSend = undefined
      await callback(event)
    }
    res.writeHead(status)
    res.end(JSON.stringify({accepted:true,duplicate:false,disposition:'enqueued',eventId:'1',traceId:'2'}))
  })
  t.after(async()=>{mock.http.close(); await pool.end()})
  const env = {LIVE_CHAT_REDIS_URL:db.redis,LIVE_CHAT_JWT_SECRET:'test-jwt-'.repeat(5),CRM_LIVE_CHAT_WEBHOOK_SECRET:secret,
    CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:mock.url,CRM_WORKSPACE_ID:'2',CRM_LIVE_CHAT_ACCOUNT_ID:'testmedusa.365d4u.com'}
  const c = config(env)
  const override = config({...env,LIVE_CHAT_EDIT_WINDOW_SECONDS:'222',LIVE_CHAT_RECALL_WINDOW_SECONDS:'33'})
  assert.equal(override.LIVE_CHAT_EDIT_WINDOW_SECONDS,222)
  assert.equal(override.LIVE_CHAT_RECALL_WINDOW_SECONDS,33)
  await migrate(pool)
  await migrate(pool)
  const {app,media,streams} = await createApp(pool,c)
  const base = await app.listen({host:'127.0.0.1',port:0})
  t.after(()=>app.close())
  const auth = (sub,flow_crm_id='123')=>'Bearer '+jwt.sign({
    sub,flow_crm_id,cus_code:null,display_name:'Customer',verified_email:sub+'@example.test',
  },c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
  const owner = auth('alice')
  const other = auth('bob','456')
  const req = async(method,path,payload,expected=200,authorization=owner)=>{
    const reply = await app.inject({method,url:'/v1/chat/'+path,payload,headers:{authorization}})
    assert.equal(reply.statusCode,expected,path+' '+reply.body)
    return reply.json()
  }
  const send = (text,extra={})=>req('POST','messages',{client_message_id:randomUUID(),text,...extra},201)
  const edit = (msg,text,code,auth)=>req('PATCH','messages/'+msg.id,{text},code,auth)
  const recall = (msg,code,auth)=>req('POST','messages/'+msg.id+'/recall',{},code,auth)
  const page = async()=>chatPage.parse(await req('GET','messages')).messages
  const saved = async msg=>(await sql('SELECT * FROM chat_messages WHERE id=$1',[msg.id]))[0]
  const jobs = ()=>sql('SELECT * FROM graphile_worker.jobs ORDER BY id')
  const run = ()=>runOnce({pgPool:pool,taskList:tasks(pool,c,media,streams),noHandleSignals:true})
  const drain = async()=>{
    for (let i=0;i<10 && (await jobs()).length;i++) await run()
    assert.deepEqual(await jobs(),[])
  }
  const sync = (action,data)=>{
    const type = 'customer.visible_message.'+action
    return ingest(pool,streams,decodeEvent(c,'workspace.2.'+type,Buffer.from(JSON.stringify({type,data}))))
  }
  const stream = async(authorization=owner)=>{
    const controller = new AbortController()
    const res = await fetch(base+'/v1/chat/stream?read_version=1',{headers:{authorization},signal:controller.signal})
    const reader = res.body.getReader()
    let buf = ''
    const next = async type=>{
      const timer = setTimeout(()=>controller.abort(),4000)
      try {
        for (;;) {
          while (!buf.includes('\n\n')) {
            const {value,done} = await reader.read()
            assert.equal(done,false)
            buf+=new TextDecoder().decode(value)
          }
          const index = buf.indexOf('\n\n')
          const frame = buf.slice(0,index)
          buf = buf.slice(index+2)
          if (frame.includes('event: '+type+'\n')) return chatStreamEvent.parse(JSON.parse(frame.split('data: ')[1]))
        }
      } finally { clearTimeout(timer) }
    }
    await next('ready')
    return {next,close:()=>controller.abort()}
  }
  const inbound = {canonical_crm_id:'123',crm_conversation_id:'conv',channel:'live_chat',
    direction:'outbound',kind:'text',status:'sent',text:'original',occurred_at:new Date().toISOString(),crm_message_id:'agent1'}
  await t.test('flat workspace 2 CRM edit and 12-field deletion redact the message and clear unread over SSE',async()=>{
    const deleted = {
      schema_version:1,event_type:'customer.visible_message.deleted',workspace_id:'2',revision:85,
      channel:'live_chat',crm_message_id:'7220787',crm_conversation_id:'241021',
      external_message_id:'wlc_out_e2f759e4-dacd-489f-a37b-4536375de806',canonical_crm_id:'237125',
      medusa_customer_id:'cus_demo_phase4_01',cus_code:null,deleted_at:'2026-12-28T15:12:51.199Z',
    }
    const agent = {...inbound,...deleted,event_type:'customer.visible_message.upserted',revision:83,
      crm_message_id:7220787,occurred_at:'2026-12-28T15:12:20.000Z',
      attachments:[{type:'image',url:'https://img.3654u.top/original.jpg'}],
      reactions:[{actor_role:'customer',emoji:'👍',reacted_at:'2026-12-28T15:12:30.000Z'}]}
    delete agent.deleted_at
    const decode = payload=>decodeEvent(c,'workspace.2.'+payload.event_type,Buffer.from(JSON.stringify(payload)))
    const authorization = auth(deleted.medusa_customer_id,deleted.canonical_crm_id)
    const connection = await stream(authorization)
    try {
      await ingest(pool,streams,decode(agent))
      const {message} = await connection.next('message.upserted')
      assert.equal((await connection.next('unread.updated')).unreadCount,1)
      const edited = decode({...agent,revision:84,is_edited:true,edited_at:'2026-12-28T15:12:40.000Z',
        text:'updated caption',future_metadata:{staff:'private'},sender:{email:'private@example.test'},operator_id:'private'})
      assert.doesNotMatch(JSON.stringify(edited),/private|operator_id|future_metadata/)
      await ingest(pool,streams,edited)
      const {message:changed} = await connection.next('message.upserted')
      assert.equal(changed.id,message.id)
      assert.equal(changed.text,'updated caption')
      assert.equal(changed.isEdited,true)
      assert.equal(changed.editedAt,edited.data.edited_at)
      const before = await connection.next('unread.updated')
      assert.equal(before.unreadCount,1)
      const prior = await saved(message)
      assert.equal(prior.crm_revision,'84')
      assert.equal(prior.text,'updated caption')
      assert.equal(prior.is_edited,true)
      assert.equal(prior.edited_at.toISOString(),edited.data.edited_at)
      assert.equal(prior.attachments_json.length,1)
      assert.equal(prior.reactions_json.length,1)
      await assert.rejects(ingest(pool,streams,decode({...deleted,channel:'whatsapp'})),/CHAT_BINDING_CONFLICT/)
      await assert.rejects(ingest(pool,streams,decode({...deleted,medusa_customer_id:'other'})),/CHAT_BINDING_CONFLICT/)
      assert.throws(()=>decode({...deleted,account_id:'365d4u.com'}),/ACCOUNT_MISMATCH/)
      await ingest(pool,streams,decode(deleted))
      assert.deepEqual(await connection.next('message.deleted'),{
        type:'message.deleted',id:message.id,isDeleted:true,recalledAt:deleted.deleted_at,
      })
      const after = await connection.next('unread.updated')
      assert.equal(after.unreadCount,0)
      assert.ok(BigInt(after.version)>BigInt(before.version))
      const row = await saved(message)
      assert.equal(row.is_deleted,true)
      assert.equal(row.recalled_at.toISOString(),deleted.deleted_at)
      assert.equal(row.crm_revision,'85')
      assert.equal(row.text,null)
      assert.deepEqual(row.attachments_json,[])
      assert.deepEqual(row.reactions_json,[])
      const [placeholder] = (await req('GET','messages',undefined,200,authorization)).messages
      assert.equal(placeholder.isDeleted,true)
      assert.equal(placeholder.text,null)
    } finally { connection.close() }
  })
  await t.test('feature defaults off, support edits and deletes still synchronize with terminal redaction',async()=>{
    const boot = chatBootstrap.parse(await req('GET','bootstrap'))
    assert.deepEqual(boot.editRecall,{enabled:false,editWindowSeconds:900,recallWindowSeconds:120,maxEditChars:2000})
    const connection = await stream()
    try {
      await sync('upserted',{...inbound,revision:1})
      const {message} = await connection.next('message.upserted')
      assert.equal(message.isDeleted,false)
      assert.equal(message.recalledAt,null)
      assert.equal((await edit(message,'x',403)).code,'FEATURE_DISABLED')
      assert.equal((await recall(message,403)).code,'FEATURE_DISABLED')
      const at = new Date().toISOString()
      await sync('upserted',{...inbound,revision:2,is_edited:true,edited_at:at,text:'edited'})
      const changed = (await connection.next('message.upserted')).message
      assert.equal(changed.isEdited,true)
      assert.equal(changed.editedAt,at)
      assert.equal(changed.text,'edited')
      await sync('deleted',{crm_message_id:'agent1',revision:3,deleted_at:at})
      assert.deepEqual(await connection.next('message.deleted'),{type:'message.deleted',id:message.id,recalledAt:at,isDeleted:true})
      await sync('upserted',{...inbound,revision:99})
      const [placeholder] = await page()
      assert.equal(placeholder.isDeleted,true)
      assert.equal(placeholder.recalledAt,at)
      assert.equal(placeholder.text,null)
      assert.equal((await saved(message)).text,null)
      assert.equal((await req('GET','bootstrap')).unreadCount,0)
      await req('POST','read',{read_seq:message.sequenceId,seen_live_chat_message_id:message.id})
      assert.deepEqual(await jobs(),[])
      c.LIVE_CHAT_EDIT_RECALL_ENABLED = true
      await edit(message,'x',404)
      await recall(message,404)
    } finally { connection.close() }
  })
  await t.test('local ownership, strict windows, no-op edits and cancellation before first claim',async()=>{
    const m = await send('owner')
    assert.equal((await req('GET','bootstrap')).editRecall.enabled,true)
    await edit(m,'other',404,other)
    await recall(m,404,other)
    await edit(m,' ',400)
    await edit(m,'x'.repeat(2001),400)
    await edit(m,' owner ')
    assert.equal((await saved(m)).customer_mutation_version,0)
    await sql("UPDATE chat_messages SET created_at=now()-interval '121 seconds' WHERE id=$1",[m.id])
    assert.equal((await recall(m,409)).code,'WINDOW_EXPIRED')
    await edit(m,'still allowed')
    await sql("UPDATE chat_messages SET created_at=now()-interval '901 seconds' WHERE id=$1",[m.id])
    assert.equal((await edit(m,'too late',409)).code,'WINDOW_EXPIRED')
    await sql('UPDATE chat_messages SET created_at=now() WHERE id=$1',[m.id])
    const result = chatRecallResponse.parse(await recall(m))
    assert.equal(result.message.text,null)
    assert.deepEqual(await recall(m),result)
    assert.equal((await edit(m,'forbidden',409)).code,'MESSAGE_RECALLED')
    assert.equal((await saved(m)).customer_mutation_version,2)
    await drain()
    assert.equal(sent.length,0)
  })
  await t.test('unclaimed edits fold into create, fan out live quotes and preserve timeline and tombstone on stale echo',async()=>{
    const m = await send('before')
    const child = await send('reply',{replyToMessageId:m.id})
    const connection = await stream()
    try {
      const after = chatEditResponse.parse(await edit(m,'  after  ')).message
      assert.equal(after.text,'after')
      assert.equal(after.isEdited,true)
      assert.equal(after.occurredAt,m.occurredAt)
      assert.equal(after.sequenceId,m.sequenceId)
      assert.deepEqual((await connection.next('message.upserted')).message,after)
      const quote = (await connection.next('message.upserted')).message
      assert.equal(quote.id,child.id)
      assert.equal(quote.replyTo.text,'after')
      await drain()
      assert.deepEqual(sent.map(e=>e.text),['after','reply'])
      const echo = {...inbound,crm_message_id:'client_echo',external_message_id:sent[0].external_message_id,
        direction:'inbound',status:'received',is_edited:false,text:'before'}
      await sync('upserted',{...echo,revision:1})
      assert.equal((await saved(m)).is_edited,true)
      await req('POST','messages/'+m.id+'/reaction',{action:'add',emoji:'👍'})
      const {message} = await recall(m)
      assert.deepEqual(await connection.next('message.deleted'),{id:m.id,type:'message.deleted',isDeleted:true,recalledAt:message.recalledAt})
      await sync('upserted',{...echo,revision:99})
      const list = await page()
      assert.deepEqual(list.find(row=>row.id===m.id),message)
      const quoted = list.find(row=>row.id===child.id).replyTo
      assert.deepEqual(quoted,{...quote.replyTo,text:null,deleted:true,attachmentCount:0})
      assert.deepEqual(message.reactions,[])
      assert.equal(message.replyTo,null)
      await drain()
      assert.equal(sent.at(-1).event_type,'customer.message.recalled')
      assert.equal(sent.at(-1).crm_message_id,'client_echo')
    } finally { connection.close() }
  })
  await t.test('in-flight edits serialize after the claimed create and retain stable event IDs on retry',async()=>{
    const start = sent.length
    const m = await send('create')
    duringSend = async event=>{
      assert.equal(event.text,'create')
      assert.ok((await saved(m)).crm_delivery_claimed_at)
      await edit(m,'version one')
      await edit(m,'version two')
    }
    status = 503
    await run()
    status = 202
    const retry = async()=>{
      const [first] = await sql("SELECT id FROM graphile_worker.jobs ORDER BY task_identifier='deliver_message_mutation_to_crm',key")
      await sql('SELECT graphile_worker.reschedule_jobs(ARRAY[$1::bigint],run_at:=now())',[first.id])
      await run()
    }
    for (let i=0;i<6 && (await jobs()).length;i++) await retry()
    await drain()
    const events = sent.slice(start)
    assert.deepEqual(events.map(e=>e.text),['create','create','version one','version two'])
    assert.deepEqual(events[0],events[1])
    for (const event of events.slice(2)) {
      assert.equal(event.event_type,'customer.message.edited')
      assert.equal(event.external_message_id,events[0].external_message_id)
      assert.equal(event.edited_at,event.occurred_at)
      assert.equal(event.crm_message_id,null)
    }
    assert.ok(events[2].edited_at<events[3].edited_at)
    assert.equal((await saved(m)).crm_mutation_synced_version,2)
    assert.equal((await saved(m)).crm_delivery_text,null)
    await edit(m,'version three')
    status = 503
    await run()
    const pending = sent.at(-1)
    await edit(m,'version four')
    status = 202
    await run()
    assert.equal(sent.at(-1),pending)
    const waiting = (await jobs()).find(j=>j.key.endsWith('_4'))
    assert.equal(waiting.attempts,0)
    for (let i=0;i<5 && (await jobs()).length;i++) await retry()
    await drain()
    assert.deepEqual(sent.at(-2),pending)
    assert.equal(sent.at(-1).text,'version four')
    assert.equal((await saved(m)).crm_mutation_synced_version,4)
  })
  await t.test('an in-flight recall uses the external ID and cannot be undone by HTTP success',async()=>{
    const start = sent.length
    const m = await send('in flight')
    duringSend = async()=>{ await recall(m) }
    await drain()
    const [create,removed] = sent.slice(start)
    assert.equal(sent.length,start+2)
    assert.equal(removed.event_type,'customer.message.recalled')
    assert.equal(removed.external_message_id,create.external_message_id)
    assert.equal(removed.crm_message_id,null)
    assert.equal(removed.recalled_at,removed.occurred_at)
    assert.equal('text' in removed,false)
    const row = await saved(m)
    assert.equal(row.crm_delivery_text,null)
    assert.equal(row.text,null)
    assert.equal(row.is_deleted,true)
    assert.equal(row.crm_mutation_synced_version,1)
    await recall(m)
    assert.deepEqual(await jobs(),[])
  })
  await t.test('edits and recall queued during one accepted create are delivered in version order',async()=>{
    const start = sent.length
    const m = await send('initial')
    duringSend = async()=>{
      await edit(m,'second')
      await recall(m)
    }
    await drain()
    const events = sent.slice(start)
    assert.deepEqual(events.map(e=>e.event_type),['customer.message.created','customer.message.edited','customer.message.recalled'])
    assert.equal(events[1].text,'second')
    assert.ok(events[1].edited_at<events[2].recalled_at)
    assert.equal((await saved(m)).crm_mutation_synced_version,2)
  })
  await t.test('restricted mutations roll back with the outbox and never disclose CRM identity',async()=>{
    const limited = 'Bearer '+jwt.sign({sub:'limited',flow_crm_id:null,cus_code:null,display_name:'Customer',
      allow_crm_history:false,verified_email:null},c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
    const m = await req('POST','messages',{client_message_id:randomUUID(),text:'private'},201,limited)
    await drain()
    await sql('ALTER SCHEMA graphile_worker RENAME TO paused')
    try {
      await edit(m,'new',503,limited)
      await recall(m,503,limited)
    } finally { await sql('ALTER SCHEMA paused RENAME TO graphile_worker') }
    assert.equal((await saved(m)).customer_mutation_version,0)
    assert.equal((await saved(m)).text,'private')
    await edit(m,'new',200,limited)
    await drain()
    await recall(m,200,limited)
    await drain()
    for (const event of sent.slice(-2)) {
      assert.equal(event.medusa_customer_id,'limited')
      assert.equal(event.crm_id,null)
      assert.equal(event.cus_code,null)
    }
  })
})
