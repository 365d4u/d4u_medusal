const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createHmac} = require('node:crypto')
const jwt = require('jsonwebtoken')
const {local,server,pause,runAndSettle} = require('./local.cjs')
const {createApp} = require('../dist/apps/chat-service/src/app')
const {config} = require('../dist/apps/chat-service/src/config')
const {database,migrate} = require('../dist/apps/chat-service/src/db/migrate')
const {tasks} = require('../dist/apps/chat-service/src/worker/deliver')
const {signature} = require('../dist/apps/chat-service/src/crm-bridge/signature')
const {ingest} = require('../dist/apps/chat-service/src/crm-bridge/events')
const {decodeEvent,consume} = require('../dist/apps/chat-service/src/crm-bridge/mq-consumer')
const {chatBootstrap,chatPage,chatUploadPrepared,crmOutbound} = require('../dist/apps/chat-service/src/contracts')

test('Live Chat on isolated PostgreSQL, Open API, Redis and HTTP', {timeout:90000},async t=>{
  const db = await local(t)
  const pool = database(db.pg)
  const sql = async (s,args)=>(await pool.query(s,args)).rows
  const secret = 'test-webhook-'.repeat(4)
  const sent = []
  const reactionsSent = []
  const support = {actor_role:'support',emoji:'❤',reacted_at:'2026-12-26T07:35:00.123Z',operator_id:'private'}
  const publicSupport = {actorRole:'support',emoji:'❤️',reactedAt:support.reacted_at}
  const storedSupport = {actor_role:'support',emoji:'❤️',reacted_at:support.reacted_at}
  let fail = false
  let headSize = 13
  let historyReads = 0
  const operatorEcho = {canonical_crm_id:'88805',medusa_customer_id:'preserve',account_id:'live_chat_testing',
    crm_message_id:'op-persist',crm_conversation_id:'con-persist',channel:'live_chat',
    kind:'text',text:'ok',occurred_at:new Date().toISOString()}
  const shares = [
    {type:'unknown',url:null,mime_type:null,file_name:null,size_bytes:null,media_state:null,expires_at:null},
    {type:'share'},
  ]
  const instagram = {canonical_crm_id:'237094',workspace_id:'2',crm_conversation_id:'9300',channel:'instagram',
    direction:'inbound',kind:'share',text:null,media_state:null,occurred_at:'2026-01-01T00:00:00Z',
    sender:{display_name:'Private Name'},cus_code:null,medusa_customer_id:null,external_message_id:null,revision:1}
  const mock = await server(async (req,res)=>{
    if (req.method==='GET') {
      const url = new URL(req.url,'http://localhost')
      assert.equal(req.headers.authorization,'Bearer test-open-api')
      assert.equal(req.headers['x-workspace-id'],'2')
      assert.equal(url.searchParams.get('limit'),'50')
      const crm = url.pathname.split('/')[4]
      if (crm===operatorEcho.canonical_crm_id) return res.end(JSON.stringify({
        data:[{...operatorEcho,direction:'outbound'}],nextCursor:null,
      }))
      if (crm==='237094') {
        const data = Array.from({length:27},(_,i)=>{
          const row = {...instagram,crm_message_id:'ig-'+i}
          if (i===1) return {...row,kind:'text',text:'quoted',reply_to_crm_message_id:'ig-0'}
          if (i===21 || i===26) return {...row,attachments:[shares[i===21?0:1]]}
          return {...row,kind:'text',text:'hello',attachments:[]}
        })
        data.push({channel:'other-network',crm_message_id:'unsupported',kind:'share'})
        return res.end(JSON.stringify({canonical_crm_id:crm,data,nextCursor:null}))
      }
      if (crm!=='84001') return res.end(JSON.stringify({messages:[]}))
      historyReads++
      const next = url.searchParams.has('cursor')
      const record = {canonical_crm_id:crm,channel:'instagram',direction:'outbound',kind:'text',text:'history',
        crm_conversation_id:'c1',status:'sent',occurred_at:'2025-01-01T01:00:00Z'}
      return res.end(JSON.stringify({messages:next?[{...record,crm_message_id:'320',kind:'image',
        attachments:[{type:'image',url:'https://img.3654u.top/crm/message/demo.jpg'}]}]:
        [{...record,crm_message_id:'319',reactions:[support]},{...record,canonical_crm_id:'999',crm_message_id:'900',text:'private'}],
        next_cursor:next?null:'cursor2'}))
    }
    if (req.method==='HEAD') {
      res.writeHead(200,{'content-type':'image/png','content-length':headSize})
      return res.end()
    }
    let body = ''
    for await (const chunk of req) body+=chunk
    const input = JSON.parse(body)
    assert.equal(req.headers['x-chat-signature'],'sha256='+createHmac('sha256',secret)
      .update(req.headers['x-chat-timestamp']+'.'+body).digest('hex'))
    assert.equal(req.headers['idempotency-key'],input.external_event_id)
    if (input.event_type==='customer.reaction.updated') {
      reactionsSent.push(input)
      res.statusCode = fail?503:202
      return res.end(JSON.stringify({accepted:true,duplicate:false,disposition:'enqueued',eventId:'3',traceId:'4'}))
    }
    assert.equal(req.headers['idempotency-key'],input.external_message_id)
    sent.push(input)
    assert.equal(input.external_event_id,input.external_message_id)
    assert.equal(input.account_id,input.text==='source enabled'?'testmedusa.365d4u.com':'live_chat_testing')
    assert.equal(input.schema_version,1)
    assert.equal(input.event_type,'customer.message.created')
    if (['limited','display'].includes(input.medusa_customer_id)) {
      assert.equal(input.customer_profile.verified_email,null)
      assert.equal(input.crm_id,null)
      assert.equal(input.cus_code,null)
    } else assert.equal(input.customer_profile.verified_email,input.medusa_customer_id+'@example.test')
    assert.equal(req.headers.authorization,undefined)
    assert.equal(req.headers.cookie,undefined)
    if (input.text==='early echo') await echo(input)
    res.statusCode = fail?503:202
    res.end(JSON.stringify({accepted:true,duplicate:false,disposition:'enqueued',eventId:'1',traceId:'2'}))
  })
  t.after(async()=>{ mock.http.close(); await pool.end() })
  const env = {
    LIVE_CHAT_REDIS_URL:db.redis,LIVE_CHAT_JWT_SECRET:'test-jwt-'.repeat(5),
    CRM_LIVE_CHAT_WEBHOOK_SECRET:secret,CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:mock.url,
    LIVE_CHAT_MAX_ATTEMPTS:'2',CRM_OPEN_API_BASE_URL:mock.url,CRM_OPEN_API_BEARER_TOKEN:'test-open-api',
    CRM_WORKSPACE_ID:'2',CRM_LIVE_CHAT_ACCOUNT_ID:'live_chat_testing',
    LIVE_CHAT_R2_ENDPOINT:mock.url,LIVE_CHAT_R2_PRIVATE_BUCKET:'private',LIVE_CHAT_R2_ACCESS_KEY_ID:'id',
    LIVE_CHAT_R2_SECRET_ACCESS_KEY:'secret',
  }
  const c = config(env)
  await migrate(pool)
  await migrate(pool)
  const {app,streams,media} = await createApp(pool,c)
  t.after(async()=>app.close())
  const base = await app.listen({host:'127.0.0.1',port:0})
  const run = (settings=c)=>runAndSettle(pool,tasks(pool,settings,media,streams))
  const token = (sub,flow_crm_id=null,expiresIn=600)=>'Bearer '+jwt.sign({
    sub,flow_crm_id,cus_code:null,display_name:'Customer',verified_email:sub+'@example.test',
  },c.LIVE_CHAT_JWT_SECRET,{expiresIn})
  const alice = token('alice')
  const bob = token('bob','802')
  const req = async (auth,path,payload,status=200,headers={})=>{
    const reply = await app.inject({url:'/v1/chat/'+path,method:payload?'POST':'GET',
      payload,headers:{...(auth?{authorization:auth}:{}),...headers}})
    assert.equal(reply.statusCode,status,path+' '+reply.body)
    return status===302?reply.headers.location:reply.json()
  }
  const send = (auth,id,text)=>req(auth,'messages',{text,client_message_id:id},201)
  const event = {canonical_crm_id:'701',crm_message_id:'101',crm_conversation_id:'100',channel:'whatsapp',
    direction:'outbound',kind:'text',text:'Support reply',status:'sent',occurred_at:new Date().toISOString()}
  const webhook = (data,ts=String(Math.floor(Date.now()/1000)),key=secret,path='outbound')=>{
    const body = data?JSON.stringify(data,null,2):''
    return app.inject({method:data?'POST':'GET',url:'/internal/webhooks/crm/'+path,payload:data?body:undefined,headers:{
      ...(data?{'content-type':'application/json','idempotency-key':data.idempotency_key ?? 'unused'}:{}),
      'x-chat-timestamp':ts,'x-chat-signature':signature(key,ts,body),
    }})
  }
  const sync = (type,data)=>ingest(pool,streams,decodeEvent(c,'workspace.2.'+type,Buffer.from(JSON.stringify({type,data}))))
  const echo = m=>sync('customer.visible_message.upserted',{...event,canonical_crm_id:m.crm_id ?? '701',
    channel:'live_chat',account_id:m.account_id,direction:'inbound',status:'received',text:m.text,
    crm_message_id:'crm_'+m.external_message_id,external_message_id:m.external_message_id,revision:1})
  await t.test('health, Bearer-only JWT expiry, bootstrap and input bounds',async()=>{
    assert.deepEqual((await app.inject('/health')).json(),{pg:true,redis:true})
    await req(null,'bootstrap',null,401)
    await req(token('a',null,-1),'bootstrap',null,401)
    await req(null,'stream?token='+alice,null,401)
    await req(alice,'messages?medusa_customer_id=bob',null,400)
    await req(alice,'messages?limit=51',null,400)
    assert.equal(chatBootstrap.parse(await req(alice,'bootstrap')).channels.length,7)
    await Promise.all(Array.from({length:12},()=>req(bob,'bootstrap')))
    assert.equal((await sql("SELECT * FROM chat_customer_bindings WHERE medusa_customer_id='bob'")).length,1)
  })
  await t.test('failed add_job rolls back, concurrent idempotent submissions commit once and delivery binds only web-only accounts',async()=>{
    await sql('ALTER SCHEMA graphile_worker RENAME TO paused')
    try { await req(alice,'messages',{text:'hey',client_message_id:'rollback'},503) }
    finally { await sql('ALTER SCHEMA paused RENAME TO graphile_worker') }
    assert.equal((await sql('SELECT * FROM chat_messages')).length,0)
    const [a,b] = await Promise.all([send(alice,'same','hey'),send(alice,'same','hey')])
    assert.equal(a.id,b.id)
    assert.equal(a.deliveryStatus,'queued')
    await req(alice,'messages',{text:'mismatch',client_message_id:'same'},409)
    await req(bob,'messages',{text:'private Bob'},201,{'idempotency-key':'same'})
    const jobs = await sql('SELECT j.key FROM graphile_worker.jobs j JOIN chat_messages m ON j.key=m.external_message_id')
    assert.equal(jobs.length,2)
    await run()
    assert.equal((await sql("SELECT * FROM chat_messages WHERE delivery_status='sent' AND crm_message_id IS NULL")).length,2)
    for (const m of sent) await echo(m)
    const bindings = await sql('SELECT flow_crm_id,live_chat_crm_id FROM chat_customer_bindings ORDER BY medusa_customer_id')
    assert.deepEqual(bindings,[{flow_crm_id:null,live_chat_crm_id:'701'},{flow_crm_id:'802',live_chat_crm_id:null}])
    assert.equal((await sql("SELECT * FROM chat_messages WHERE delivery_status='delivered' AND crm_conversation_id='100'")).length,2)
    assert.equal((await req(alice,'messages')).messages.length,1)
    assert.equal((await req(bob,'messages')).messages[0].text,'private Bob')
    assert.equal((await sql('SELECT live_chat_crm_id FROM chat_customer_bindings WHERE medusa_customer_id=\'alice\''))[0].live_chat_crm_id,'701')
  })
  await t.test('a matching MQ echo before HTTP acceptance never regresses delivered to sent',async()=>{
    const message = await send(alice,'early','early echo')
    await run()
    const [row] = await sql('SELECT * FROM chat_messages WHERE id=$1',[message.id])
    assert.equal(row.delivery_status,'delivered')
    assert.equal(sent.at(-1).external_conversation_id,sent.find(m=>m.medusa_customer_id==='alice').external_conversation_id)
    assert.equal(sent.at(-1).crm_id,'701')
  })
  await t.test('Graphile backoff, terminal failure and manual resend reuse the original external ID',async()=>{
    fail = true
    const m = await send(alice,'retry','please retry')
    await run()
    const [job] = await sql('SELECT *,run_at>created_at AS delayed FROM graphile_worker.jobs')
    assert.equal(job.attempts,1)
    assert.equal(job.delayed,true)
    assert.equal((await sql('SELECT delivery_status FROM chat_messages WHERE id=$1',[m.id]))[0].delivery_status,'queued')
    await sql('SELECT graphile_worker.reschedule_jobs(ARRAY[$1::bigint],run_at:=now())',[job.id])
    await run()
    assert.equal((await sql('SELECT delivery_status FROM chat_messages WHERE id=$1',[m.id]))[0].delivery_status,'failed')
    fail = false
    assert.equal((await send(alice,'retry','please retry')).id,m.id)
    await run()
    assert.equal((await sql('SELECT delivery_status FROM chat_messages WHERE id=$1',[m.id]))[0].delivery_status,'sent')
    assert.deepEqual(sent.slice(-3).map(x=>x.external_message_id),[job.key,job.key,job.key])
  })
  await t.test('raw webhook signature, age, recipient checks, deduplication, read cursor and no staff fields',async()=>{
    const data = {canonical_crm_id:'701',crm_message_id:'101',crm_conversation_id:'100',channel:'live_chat',
      account_id:'live_chat_testing',idempotency_key:'send-1',send_command_id:'cmd1',medusa_customer_id:'alice',
      external_conversation_id:sent.find(m=>m.medusa_customer_id==='alice').external_conversation_id,
      kind:'text',text:'Support reply',sender:{role:'support',display_name:'Private'},occurred_at:new Date().toISOString()}
    assert.equal((await webhook(data,'1000000000')).statusCode,401)
    assert.equal((await webhook(data,undefined,'wrong')).statusCode,401)
    assert.equal((await webhook({...data,account_id:'live_chat_official'})).statusCode,403)
    assert.equal((await webhook({...data,medusa_customer_id:'bob'})).statusCode,422)
    const first = await webhook(data)
    assert.equal(first.statusCode,200,first.body)
    assert.equal(first.json().deduplicated,false)
    assert.match(first.json().external_message_id,/^wlc_out_/)
    const duplicate = await webhook(data)
    assert.equal(duplicate.statusCode,200)
    assert.deepEqual(duplicate.json(),{...first.json(),deduplicated:true})
    assert.equal((await webhook({...data,text:'changed'})).statusCode,409)
    const lookup = await webhook(null,undefined,secret,'outbound/send-1')
    assert.equal(lookup.json().external_message_id,first.json().external_message_id)
    assert.equal((await webhook(null,undefined,secret,'outbound/missing')).statusCode,404)
    const page = chatPage.parse(await req(alice,'messages'))
    assert.doesNotMatch(JSON.stringify(page),/Private/)
    page.messages = page.messages.filter(m=>m.senderRole==='support')
    assert.equal(page.messages.length,1)
    const m = page.messages[0]
    assert.equal(m.senderDisplayName,'365D4U Support')
    assert.equal((await req(alice,'bootstrap')).unreadCount,1)
    await req(bob,'read',{last_read_sequence_id:m.sequenceId},400)
    assert.equal((await req(alice,'read',{last_read_sequence_id:m.sequenceId})).unreadCount,0)
    assert.equal((await req(alice,'read',{last_read_sequence_id:'0'})).lastReadSequenceId,m.sequenceId)
    assert.equal((await req(bob,'messages?channel=whatsapp')).messages.length,0)
  })
  await t.test('RabbitMQ wire events deduplicate CRM echoes and preserve tombstones across reordering',async()=>{
    const input = sent.find(x=>x.text==='hey')
    const id = input.external_message_id
    const echo = {...event,channel:'live_chat',direction:'inbound',status:'received',text:'hey',
      crm_message_id:'crm_'+id,external_message_id:id}
    await sync('customer.visible_message.upserted',echo)
    assert.throws(()=>decodeEvent(c,'workspace.1.customer.visible_message.upserted',Buffer.from(JSON.stringify(event))))
    const image = {...event,crm_message_id:'103',kind:'image',revision:3,media_state:'pending',
      attachments:[{type:'image'}]}
    await sync('customer.visible_message.upserted',image)
    await sync('customer.visible_message.upserted',{...image,revision:4,media_state:'ready',is_edited:true,
      attachments:[{type:'image',url:'https://img.3654u.top/crm/message/a.jpg'}]})
    await sync('customer.visible_message.upserted',{...image,revision:2,text:'old revision'})
    const [media] = (await req(alice,'messages?channel=whatsapp')).messages
    assert.equal(media.attachments[0].mediaState,'ready')
    assert.equal(media.isEdited,true)
    await sync('customer.visible_message.deleted',{crm_message_id:'103',revision:5})
    assert.equal((await sql('SELECT * FROM chat_messages WHERE external_message_id=$1',[id])).length,1)
    for (const key of ['101','102']) {
      await sync('customer.visible_message.deleted',{canonical_crm_id:'701',crm_message_id:key})
      await sync('customer.visible_message.upserted',{...event,crm_message_id:key})
    }
    assert.equal((await req(alice,'messages?channel=whatsapp')).messages.length,0)
    assert.equal((await sql('SELECT * FROM chat_messages WHERE is_deleted')).length,3)
  })
  await t.test('private PUT signing, HEAD mismatches, attachment ownership and 300/1800 second grants',async()=>{
    const body = {mime_type:'image/png',size_bytes:13,file_name:'pic.png'}
    await req(alice,'uploads/prepare',{...body,mime_type:'text/html'},400)
    const prep = chatUploadPrepared.parse(await req(alice,'uploads/prepare',body))
    const url = new URL(prep.putUrl)
    assert.match(url.pathname,/private\/live-chat-private\/alice\//)
    assert.match(url.searchParams.get('X-Amz-SignedHeaders'),/content-length;content-type;host;if-none-match/)
    const id = prep.uploadId
    const msg = {client_message_id:'upload',upload_ids:[id]}
    await req(alice,'messages',msg,404)
    await req(bob,'uploads/complete',{upload_id:id},404)
    headSize = 12
    await req(alice,'uploads/complete',{upload_id:id},409)
    headSize = 13
    await req(alice,'uploads/complete',{upload_id:id})
    await req(bob,'messages',msg,404)
    await req(bob,'media/'+id,null,404)
    await req(null,'media/'+id,null,401)
    assert.equal(new URL(await req(alice,'media/'+id,null,302)).searchParams.get('X-Amz-Expires'),'300')
    await req(alice,'messages',msg,201)
    await run()
    assert.equal(new URL(sent.at(-1).attachments[0].url).searchParams.get('X-Amz-Expires'),'1800')
    assert.equal(sent.at(-1).kind,'image')
    assert.equal(sent.at(-1).attachments[0].r2_key,'live-chat-private/alice/'+id+'.png')
    assert.equal(new URL(sent.at(-1).attachments[0].url).pathname,url.pathname)
    assert.ok(Date.parse(sent.at(-1).attachments[0].expires_at)>Date.now()+1790_000)
    for (const query of [{upload_id:id},{external_message_id:sent.at(-1).external_message_id,attachment_index:0}]) {
      const r = await webhook(query,undefined,secret,'media-refresh')
      assert.equal(r.statusCode,200,r.body)
      const refreshed = r.json()
      assert.equal(refreshed.ok,true)
      assert.equal(new URL(refreshed.url).searchParams.get('X-Amz-Expires'),'1800')
      assert.ok(Date.parse(refreshed.expires_at)>Date.now()+1790_000)
    }
  })
  const open = async(auth,seq,versioned=false)=>{
    const controller = new AbortController()
    const response = await fetch(base+'/v1/chat/stream'+(versioned?'?read_version=1':''),
      {headers:{authorization:auth,'Last-Event-ID':seq},signal:controller.signal})
    assert.equal(response.headers.get('x-accel-buffering'),'no')
    const reader = response.body.getReader()
    let buffer = ''
    const stream = {abort:()=>controller.abort(),async next(){
      const timer = setTimeout(()=>controller.abort(),4000)
      try {
        while (!buffer.includes('\n\n')) {
          const {done,value} = await reader.read()
          assert.equal(done,false,'stream closed unexpectedly')
          buffer+=new TextDecoder().decode(value)
        }
        const i = buffer.indexOf('\n\n')
        const data = buffer.slice(0,i)
        buffer = buffer.slice(i+2)
        return data
      } finally { clearTimeout(timer) }
    }}
    const ready = await stream.next()
    assert.match(ready,/^event: ready\ndata: /)
    assert.match(JSON.parse(ready.split('data: ')[1]).connection_id,/^[a-f0-9-]{36}$/)
    return stream
  }
  await t.test('signed operator.message.sent v1 pushes once over SSE and supports replay and confirmation',async()=>{
    const auth = token('crm-v1','84910')
    await req(auth,'bootstrap')
    const [binding] = await sql("SELECT external_conversation_id FROM chat_customer_bindings WHERE medusa_customer_id='crm-v1'")
    const data = {
      schema_version:1,event_type:'operator.message.sent',idempotency_key:'send-v1',send_command_id:'154',
      crm_message_id:'98154',crm_conversation_id:'98000',external_conversation_id:binding.external_conversation_id,
      canonical_crm_id:'84910',medusa_customer_id:'crm-v1',account_id:'live_chat_testing',channel:'live_chat',
      kind:'text',text:'Your item is ready',attachments:[],reply_to_external_message_id:null,
      reply_to_crm_message_id:null,cards:[],occurred_at:new Date().toISOString(),
      sender:{role:'operator',display_name:'Private Name',id:'staff-id',email:'private@example.test'},
    }
    const media = crmOutbound.parse({...data,schema_version:undefined,medusa_customer_id:null,kind:'image',text:null,
      attachments:[{type:'image',url:null}],sender:{...data.sender,display_name:null}})
    assert.deepEqual(media.sender,{role:'operator',display_name:null})
    for (const invalid of [{schema_version:2},{event_type:'operator.message.failed'},{internal_note:'private'},
      {sender:{...data.sender,role:'customer'}}])
      assert.equal((await webhook({...data,...invalid})).statusCode,400)
    const stream = await open(auth,'0',true)
    try {
      const first = await webhook(data)
      assert.equal(first.statusCode,200,first.body)
      const receipt = first.json()
      assert.match(receipt.external_message_id,/^wlc_out_/)
      assert.deepEqual(receipt,{ok:true,deduplicated:false,external_message_id:receipt.external_message_id,occurred_at:data.occurred_at})
      const pushed = await stream.next()
      assert.match(pushed,/event: message\.upserted/)
      assert.doesNotMatch(pushed,/Private Name|staff-id|private@example.test/)
      const {message} = JSON.parse(pushed.split('data: ')[1])
      assert.equal(message.text,data.text)
      assert.equal(message.senderDisplayName,'365D4U Support')
      const badge = JSON.parse((await stream.next()).split('data: ')[1])
      assert.equal(badge.unreadCount,1)
      assert.ok(BigInt(badge.version)>0n)
      const replay = await webhook(Object.fromEntries(Object.entries(data).reverse()))
      assert.equal(replay.statusCode,200,replay.body)
      assert.deepEqual(replay.json(),{...receipt,deduplicated:true})
      const lookup = await webhook(null,undefined,secret,'outbound/'+data.idempotency_key)
      assert.equal(lookup.statusCode,200)
      assert.deepEqual(lookup.json(),{ok:true,found:true,external_message_id:receipt.external_message_id,
        crm_message_id:data.crm_message_id,occurred_at:data.occurred_at})
      assert.equal((await webhook({...data,text:'changed'})).statusCode,409)
      const otherTab = await open(auth,message.sequenceId,true)
      const legacyTab = await open(auth,message.sequenceId)
      try {
        const read = await req(auth,'read',{read_seq:message.sequenceId,seen_live_chat_message_id:message.id})
        assert.ok(BigInt(read.version)>BigInt(badge.version))
        for (const tab of [stream,otherTab]) assert.deepEqual(JSON.parse((await tab.next()).split('data: ')[1]),
          {type:'unread.updated',unreadCount:0,version:read.version})
        assert.deepEqual(JSON.parse((await legacyTab.next()).split('data: ')[1]),{type:'unread.updated',unreadCount:0})
        assert.equal((await req(auth,'bootstrap?read_version=1')).version,read.version)
      } finally { otherTab.abort(); legacyTab.abort() }
      assert.equal((await req(auth,'messages')).messages.length,1)
    } finally { stream.abort() }
  })
  await t.test('SSE replay and Redis fan-out are isolated per customer and release listeners',async()=>{
    const replay = await send(alice,'catchup','catch up')
    const first = await open(alice,String(BigInt(replay.sequenceId)-1n))
    const second = await open(alice,replay.sequenceId)
    const other = await open(bob,replay.sequenceId)
    try {
      assert.match(await first.next(),/catch up/)
      await send(alice,'push','redis push')
      await send(bob,'push','bob only')
      assert.match(await first.next(),/redis push/)
      assert.match(await second.next(),/redis push/)
      assert.match(await other.next(),/bob only/)
      await sync('customer.visible_message.upserted',{...event,crm_message_id:'105'})
      assert.match(await first.next(),/message.upserted/)
      assert.match(await first.next(),/unread.updated/)
      await sync('customer.visible_message.deleted',{crm_message_id:'105'})
      assert.match(await first.next(),/message.deleted/)
    } finally { first.abort(); second.abort(); other.abort() }
    for (let i=0;i<30 && streams.listeners.size;i++) await pause(50)
    assert.equal(streams.listeners.size,0)
  })
  await t.test('a large gap triggers resync.required without replaying more than 100 messages',async()=>{
    const auth = token('gap','84100')
    await req(auth,'bootstrap')
    await sql(`INSERT INTO chat_messages(id,medusa_customer_id,crm_id,channel,direction,sender_role,sender_display_name,
      kind,text,delivery_status,occurred_at) SELECT 'gap_'||i,'gap','84100','email','outbound','support','support','text',
      'body','sent',now() FROM generate_series(1,101) i`)
    const control = new AbortController()
    const timeout = setTimeout(()=>control.abort(),3000)
    try {
      const res = await fetch(base+'/v1/chat/stream?since_seq=0',{headers:{authorization:auth},signal:control.signal})
      const reader = res.body.getReader()
      let first = ''
      while (!first.includes('resync.required')) {
        const chunk = await reader.read()
        assert.equal(chunk.done,false)
        first += new TextDecoder().decode(chunk.value)
      }
      assert.match(first,/^event: ready[\s\S]+event: resync.required/)
      assert.doesNotMatch(first,/body/)
    } finally {clearTimeout(timeout);control.abort()}
  })
  await t.test('single-customer Open API pagination filters other customers and protects media',async()=>{
    const old = token('old','84001')
    const [p,q] = await Promise.all([req(old,'messages?limit=50'),req(old,'messages?limit=50')])
    assert.deepEqual(p,q)
    assert.equal(p.messages.length,2)
    assert.doesNotMatch(JSON.stringify(p),/private|originalUrl|https:/)
    const media = p.messages.find(m=>m.kind==='media')
    assert.equal(media.attachments.length,1)
    assert.deepEqual(media.reactions,[])
    assert.deepEqual(p.messages.find(m=>m.kind==='text').reactions,[publicSupport])
    assert.deepEqual((await sql("SELECT reactions_json FROM chat_messages WHERE crm_message_id='319'"))[0].reactions_json,[storedSupport])
    await req(bob,'media/'+media.attachments[0].uploadId,null,404)
    assert.equal((await req(old,'bootstrap')).unreadCount,0)
    const page = await req(old,'messages?limit=1')
    const previous = await req(old,'messages?limit=1&before_seq='+page.messages[0].sequenceId)
    assert.notEqual(page.messages[0].id,previous.messages[0].id)
    assert.equal((await req(old,'messages?after_seq='+previous.messages[0].sequenceId)).messages.length,1)
    assert.equal((await sql("SELECT count(*)::int AS n FROM chat_messages WHERE medusa_customer_id='old'"))[0].n,2)
    assert.equal(historyReads,2)
  })
  await t.test('Open API stores all 27 Instagram rows including both shares and skips only the unsupported channel',async()=>{
    const auth = token('ig','237094')
    const page = chatPage.parse(await req(auth,'messages'))
    assert.equal(page.messages.length,27)
    const quote = page.messages.find(m=>m.text==='quoted')
    assert.equal(quote.replyTo.text,'hello')
    assert.equal((await sql("SELECT reply_to_message_id FROM chat_messages WHERE crm_message_id='ig-1'"))[0].reply_to_message_id,
      quote.replyTo.id)
    const media = page.messages.filter(m=>m.kind==='media')
    assert.equal(media.length,2)
    for (const message of media) {
      const [file] = message.attachments
      assert.equal(file.type,'file')
      assert.equal(file.mediaState,'unavailable')
      await req(auth,'media/'+file.uploadId,null,404)
    }
    const rows = await sql(`SELECT crm_message_id FROM chat_messages WHERE medusa_customer_id='ig'
      AND is_history AND kind='media' ORDER BY crm_message_id`)
    assert.deepEqual(rows.map(row=>row.crm_message_id),['ig-21','ig-26'])
    assert.doesNotMatch(JSON.stringify(page),/Private Name|originalUrl/)
  })
  await t.test('OAuth history retries only the denied nextCursor and stores both CRM data pages once',async test=>{
    const requests = []
    let grants = 0
    const api = await server((req,res)=>{
      if (req.method==='POST') return res.end(JSON.stringify({access_token:'access'+(++grants),expires_in:600}))
      const cursor = new URL(req.url,'http://localhost').searchParams.get('cursor')
      requests.push([cursor,req.headers.authorization,req.headers['x-workspace-id']])
      if (cursor && grants===1) { res.statusCode=401; return res.end() }
      const record = {
        canonical_crm_id:'84002',workspace_id:'2',crm_message_id:cursor?'8022':'8021',crm_conversation_id:'8020',
        channel:cursor?'live_chat':'whatsapp',direction:'outbound',kind:cursor?'image':'text',
        text:cursor?null:'Support reply',attachments:cursor?[{type:'image'}]:[],sender:{display_name:'Private Name'},
        external_message_id:null,medusa_customer_id:cursor?'oauth':null,cus_code:cursor?'C123':null,
        revision:2,is_edited:false,edited_at:null,occurred_at:'2026-01-01T00:00:00Z',
      }
      const data = cursor ? [{...record,cards:[{title:'Order'}]},
        {...record,crm_message_id:'8023',medusa_customer_id:'other'},
        {...record,crm_message_id:'8024',account_id:'live_chat_official'}] : [record]
      res.end(JSON.stringify({canonical_crm_id:'84002',data,nextCursor:cursor?null:'next+page'}))
    })
    test.after(()=>api.http.close())
    const oauth = await createApp(pool,{...c,CRM_OPEN_API_BASE_URL:api.url,CRM_OPEN_API_RESOURCE:api.url+'/open-api',CRM_OPEN_API_CLIENT_ID:'local-id',
      CRM_OPEN_API_CLIENT_SECRET:'local-secret',CRM_OPEN_API_BEARER_TOKEN:undefined})
    test.after(()=>oauth.app.close())
    const auth = token('oauth','84002')
    for (let i=0;i<2;i++) {
      const result = await oauth.app.inject({url:'/v1/chat/messages',headers:{authorization:auth}})
      assert.equal(result.statusCode,200)
      assert.equal(result.json().messages.length,2)
    }
    assert.equal(grants,2)
    const saved = await sql(`SELECT crm_message_id,channel,text,cards_json,sender_display_name FROM chat_messages
      WHERE medusa_customer_id='oauth' AND is_history ORDER BY crm_message_id`)
    assert.deepEqual(saved,[
      {crm_message_id:'8021',channel:'whatsapp',text:'Support reply',cards_json:[],sender_display_name:'365D4U Support'},
      {crm_message_id:'8022',channel:'live_chat',text:null,cards_json:[{title:'Order'}],sender_display_name:'365D4U Support'},
    ])
    assert.deepEqual(requests,[[null,'Bearer access1','2'],['next+page','Bearer access1','2'],['next+page','Bearer access2','2']])
  })
  await t.test('customer merge updates local binding, never transfers messages to another Medusa account',async()=>{
    await sync('customer.merged',{from_crm_id:'701',to_crm_id:'703'})
    assert.equal((await sql("SELECT live_chat_crm_id FROM chat_customer_bindings WHERE medusa_customer_id='alice'"))[0].live_chat_crm_id,'703')
    assert.doesNotMatch(JSON.stringify(await req(bob,'messages')),/redis push/)
    await sync('customer.merged',{from_crm_id:'802',to_crm_id:'803'})
    const [binding] = await sql("SELECT * FROM chat_customer_bindings WHERE medusa_customer_id='bob'")
    assert.equal(binding.flow_crm_id,'802')
    assert.equal(binding.merged_flow_crm_id,'803')
    await sync('customer.visible_message.upserted',{...event,canonical_crm_id:'803',crm_message_id:'150'})
    assert.equal((await req(bob,'messages?channel=whatsapp')).messages.length,1)
    const guest = token('reassigned')
    await req(guest,'bootstrap')
    await sync('customer.identity_reassigned',{medusa_customer_id:'reassigned',crm_id:'882'})
    await sync('customer.visible_message.upserted',{...event,canonical_crm_id:'882',crm_message_id:'151'})
    assert.equal((await req(guest,'messages')).messages.length,1)
    await sync('customer.identity_reassigned',{medusa_customer_id:'reassigned',from_crm_id:'882',crm_id:'883'})
    assert.equal((await req(guest,'messages')).messages.length,0)
  })
  await t.test('passive consumer checks the existing queue, never declaring its DLX or bindings',async test=>{
    const calls = []
    const warnings = []
    test.mock.method(require('node:console'),'warn',(...args)=>warnings.push(args))
    let deliver
    let setup
    const queue = 'live_chat.crm_events.test.v1'
    const channel = {
      on(){},async checkQueue(name){calls.push(['check',name])},async prefetch(n){assert.equal(n,1)},
      async consume(name,handler){calls.push(['consume',name]);deliver=handler},
      ack(){calls.push('ack')},nack(msg,multiple,requeue){calls.push(['nack',multiple,requeue])},
    }
    const model = {createChannel:async()=>channel,close:async()=>{calls.push('restart')}}
    test.mock.method(require('amqplib'),'connect',async(url,{recovery})=>{
      assert.equal(recovery.waitForConnect,false)
      assert.equal(recovery.factor,2)
      assert.ok(recovery.maxDelay>recovery.initialDelay)
      setup = recovery.setup
      await setup(model)
      return {on(){},close:async()=>{calls.push('shutdown')}}
    })
    const close = await consume({...c,CRM_MQ_SYNC_ENABLED:true,CRM_MQ_URL:'amqps://test.invalid'},pool,streams)
    assert.deepEqual(calls,[['check',queue],['consume',queue]])
    const type = 'customer.visible_message.upserted'
    const fields = {routingKey:'workspace.2.'+type}
    for (const id of [1,2]) {
      const payload = {schema_version:1,event_type:type,workspace_id:id,revision:5,
        data:{...event,canonical_crm_id:'703',crm_message_id:'160'}}
      await deliver({fields,content:Buffer.from(JSON.stringify(payload))})
    }
    assert.deepEqual(calls.slice(-2),[['nack',false,false],'ack'])
    assert.deepEqual(warnings.map(([body])=>JSON.parse(body)),[
      {routing_key:fields.routingKey,event_type:type,reason:'WORKSPACE_MISMATCH'},
    ])
    const [stored] = await sql("SELECT crm_revision FROM chat_messages WHERE crm_message_id='160'")
    assert.equal(stored.crm_revision,'5')
    const updates = [...shares.map(file=>({attachments:[file]})),{kind:'story_reply',attachments:[]},
      {channel:'other-network'}]
    for (const [i,extra] of updates.entries()) {
      const data = {...instagram,...extra,crm_message_id:'mq-ig-'+i}
      await deliver({fields,content:Buffer.from(JSON.stringify({type,data}))})
    }
    assert.deepEqual(calls.slice(-4),['ack','ack','ack','ack'])
    const received = await sql(`SELECT kind,attachments_json->0->>'type' AS file,attachments_json->0->>'mediaState' AS state
      FROM chat_messages WHERE medusa_customer_id='ig' AND NOT is_history ORDER BY crm_message_id`)
    assert.deepEqual(received,[
      {kind:'media',file:'file',state:'unavailable'},{kind:'media',file:'file',state:'unavailable'},
      {kind:'text',file:null,state:null},
    ])
    const deletion = 'customer.visible_message.deleted'
    const routingKey = 'workspace.2.'+deletion
    const sensitive = 'private@example.test +15550123456 secret-body'
    const invalid = JSON.stringify({event_type:deletion,workspace_id:'2',payload:{
      crm_message_id:sensitive,text:sensitive,sender:{email:sensitive},
    }})
    await deliver({fields:{routingKey},content:Buffer.from(invalid)})
    await deliver({fields:{routingKey},content:Buffer.from(sensitive)})
    await deliver({fields:{routingKey:'workspace.2.'+sensitive},content:Buffer.from('{}')})
    assert.deepEqual(calls.slice(-3),Array(3).fill(['nack',false,false]))
    assert.deepEqual(warnings.slice(1).map(([body])=>JSON.parse(body)),[
      {routing_key:routingKey,event_type:deletion,reason:'INVALID_PAYLOAD',
        issues:[{path:'data.crm_message_id',code:'invalid_format'}]},
      {routing_key:routingKey,event_type:deletion,reason:'INVALID_JSON'},
      {routing_key:'unknown',event_type:'unknown',reason:'INVALID_PAYLOAD',
        issues:[{path:'type',code:'invalid_union'}]},
    ])
    assert.doesNotMatch(JSON.stringify(warnings),/private|15550123456|secret-body/)
    await deliver(null)
    assert.equal(calls.at(-1),'restart')
    await setup(model)
    assert.deepEqual(calls.slice(-2),[['check',queue],['consume',queue]])
    await close()
    await deliver(null)
    assert.equal(calls.at(-1),'shutdown')
  })
  await t.test('web-only scope isolates stale CRM links, replay, reads, uploads, pushes and queued delivery',async()=>{
    const sub = 'limited'
    const old = token(sub)
    await req(old,'bootstrap')
    await sync('customer.identity_reassigned',{medusa_customer_id:sub,crm_id:'84999'})
    const record = {...event,canonical_crm_id:'84999',crm_message_id:'private',text:'hidden',kind:'image',
      attachments:[{type:'image',url:'https://img.3654u.top/crm/message/a.jpg'}]}
    await sync('customer.visible_message.upserted',record)
    const [hidden] = (await req(old,'messages')).messages
    assert.equal((await req(old,'bootstrap')).unreadCount,1)
    const auth = 'Bearer '+jwt.sign({sub,flow_crm_id:null,cus_code:null,display_name:'Customer',
      allow_crm_history:false,verified_email:null},c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
    const before = historyReads
    const boot = await req(auth,'bootstrap')
    assert.deepEqual(boot.channels,['live_chat'])
    assert.equal(boot.unreadCount,0)
    await req(old,'bootstrap',null,401)
    assert.deepEqual((await req(auth,'messages')).messages,[])
    await req(auth,'read',{last_read_sequence_id:hidden.sequenceId},400)
    await req(auth,'media/'+hidden.attachments[0].uploadId,null,404)
    await req(auth,'messages',{client_message_id:'forbidden',text:'no',replyToMessageId:hidden.id},404)
    const first = await send(auth,'first','web only')
    await run()
    const input = sent.find(x=>x.external_message_id && x.text==='web only')
    assert.ok(input)
    await echo(input)
    const stream = await open(auth,'0')
    try {
      assert.match(await stream.next(),/web only/)
      await sync('customer.visible_message.upserted',{...record,medusa_customer_id:sub,crm_message_id:'hidden2'})
      await streams.publish(sub,{flow_crm_id:null,allow_crm_history:false},{type:'message.upserted',message:hidden})
      const reply = await webhook({account_id:'live_chat_testing',channel:'live_chat',medusa_customer_id:sub,
        external_conversation_id:input.external_conversation_id,canonical_crm_id:'701',crm_message_id:'reply',
        crm_conversation_id:'web',idempotency_key:'web-only',send_command_id:'cmd-web',kind:'text',
        text:'own reply',reply_to_crm_message_id:'private',sender:{role:'support',display_name:'Private'},occurred_at:new Date().toISOString()})
      assert.equal(reply.statusCode,200,reply.body)
      const pushed = await stream.next()
      assert.match(pushed,/own reply/)
      assert.match(pushed,/"replyTo":null/)
      assert.doesNotMatch(pushed,/hidden/)
      assert.match(await stream.next(),/"unreadCount":1/)
    } finally { stream.abort() }
    const page = await req(auth,'messages?after_seq='+first.sequenceId)
    assert.deepEqual(page.messages.map(m=>m.text),['own reply'])
    assert.equal(page.messages[0].replyTo,null)
    assert.deepEqual((await req(auth,'messages?channel=whatsapp')).messages,[])
    assert.equal((await req(auth,'read',{last_read_sequence_id:page.messages[0].sequenceId})).unreadCount,0)
    assert.equal(historyReads,before)
    const [b] = await sql('SELECT * FROM chat_customer_bindings WHERE medusa_customer_id=$1',[sub])
    assert.equal(b.verified_email,null)
    assert.equal(b.live_chat_crm_id,'84999')
    await send(auth,'delayed','limited at enqueue')
    const fresh = 'Bearer '+jwt.sign({sub,flow_crm_id:'84999',cus_code:'CUS1',display_name:'Customer',
      iat:Number(b.session_iat)+1,verified_email:sub+'@example.test'},c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
    await req(fresh,'bootstrap')
    await run()
    assert.ok(sent.some(m=>m.text==='limited at enqueue'))
    await req(auth,'bootstrap',null,401)
  })
  await t.test('operator reply links locally, streams a safe summary and round-trips the customer reply',async()=>{
    const auth = token('quotes','88801')
    const question = await send(auth,'question','When will it ship?')
    await run()
    const input = sent.find(m=>m.text===question.text)
    await echo(input)
    const data = {schema_version:1,event_type:'operator.message.sent',account_id:'live_chat_testing',
      idempotency_key:'quoted-reply',send_command_id:'cmd-reply',crm_message_id:'reply-op',crm_conversation_id:'100',
      canonical_crm_id:'88801',medusa_customer_id:'quotes',external_conversation_id:input.external_conversation_id,
      channel:'live_chat',kind:'text',text:'ok',sender:{role:'operator',display_name:'Private'},occurred_at:new Date().toISOString(),
      reply_to_external_message_id:input.external_message_id,reply_to_crm_message_id:'crm_'+input.external_message_id}
    const stream = await open(auth,question.sequenceId)
    const summary = {id:question.id,channel:'live_chat',kind:'text',senderRole:'customer',senderDisplayName:'Customer',
      text:question.text,attachmentCount:0,deleted:false}
    try {
      const reply = await webhook(data)
      assert.equal(reply.statusCode,200,reply.body)
      const pushed = JSON.parse((await stream.next()).split('data: ')[1]).message
      assert.deepEqual(pushed.replyTo,summary)
      const [saved] = await sql("SELECT * FROM chat_messages WHERE crm_message_id='reply-op'")
      assert.equal(saved.reply_to_message_id,question.id)
      assert.equal(saved.reply_to_external_message_id,input.external_message_id)
      assert.equal(saved.reply_to_crm_message_id,data.reply_to_crm_message_id)
      // Simulate a pre-migration delivery. Only the original signed body can repair the link.
      await sql(`UPDATE chat_messages SET reply_to_message_id=NULL,reply_to_external_message_id=NULL,
        reply_to_crm_message_id=NULL WHERE id=$1`,[saved.id])
      assert.equal((await webhook({...data,reply_to_crm_message_id:'other'})).statusCode,409)
      assert.deepEqual((await webhook(data)).json(),{...reply.json(),deduplicated:true})
      assert.deepEqual((await req(auth,'messages?limit=1')).messages[0].replyTo,summary)
      const body = {client_message_id:'response',text:'thank you',replyToMessageId:pushed.id}
      await req(bob,'messages',body,404)
      const response = await req(auth,'messages',body,201)
      assert.match(await stream.next(),/unread.updated/)
      assert.equal(JSON.parse((await stream.next()).split('data: ')[1]).message.id,response.id)
      assert.equal(response.replyTo.senderDisplayName,'365D4U Support')
      assert.equal(response.replyTo.text,'ok')
      assert.equal((await req(auth,'messages',body,201)).id,response.id)
      await req(auth,'messages',{...body,replyToMessageId:question.id},409)
      await run()
      const outbound = sent.find(m=>m.text===body.text)
      assert.equal(outbound.reply_to_external_message_id,reply.json().external_message_id)
      assert.equal(Object.hasOwn(outbound,'reply_to_crm_message_id'),false)
      await echo(outbound)
      assert.equal((await req(auth,'messages?after_seq='+pushed.sequenceId)).messages[0].replyTo.id,pushed.id)
      // The MQ event may precede the callback and already contain a newer edit.
      await sync('customer.visible_message.upserted',{...event,channel:'live_chat',canonical_crm_id:'88801',
        crm_message_id:'mq-first',revision:4,text:'newer edit'})
      const delayed = await webhook({...data,crm_message_id:'mq-first',idempotency_key:'delayed-op'})
      assert.equal(delayed.statusCode,200,delayed.body)
      const newer = (await req(auth,'messages')).messages.find(m=>m.text==='newer edit')
      assert.deepEqual(newer.replyTo,summary)
    } finally { stream.abort() }
  })
  await t.test('operator quote survives MQ updates with missing or null references and duplicate Open API history',async()=>{
    const auth = token(operatorEcho.medusa_customer_id,operatorEcho.canonical_crm_id)
    const question = await send(auth,'preserve','Original question')
    await run()
    const input = sent.find(m=>m.text===question.text)
    await echo(input)
    const refs = {reply_to_external_message_id:input.external_message_id,reply_to_crm_message_id:'crm_'+input.external_message_id}
    const stream = await open(auth,question.sequenceId)
    const nextMessage = async()=>{
      const frame = await stream.next()
      assert.match(frame,/event: message\.upserted/)
      assert.match(await stream.next(),/unread.updated/)
      return JSON.parse(frame.split('data: ')[1]).message
    }
    try {
      const reply = await webhook({...operatorEcho,...refs,event_type:'operator.message.sent',schema_version:1,
        external_conversation_id:input.external_conversation_id,idempotency_key:'persist',send_command_id:'persist-cmd',
        sender:{role:'operator',display_name:'Private'}})
      assert.equal(reply.statusCode,200,reply.body)
      const first = await nextMessage()
      assert.deepEqual(first.replyTo,{id:question.id,channel:'live_chat',kind:'text',senderRole:'customer',
        senderDisplayName:'Customer',text:question.text,attachmentCount:0,deleted:false})
      for (const update of [{revision:1},{revision:2,reply_to_external_message_id:null,reply_to_crm_message_id:null}]) {
        await sync('customer.visible_message.upserted',{...operatorEcho,...update,direction:'outbound',
          external_message_id:reply.json().external_message_id})
        const echoed = await nextMessage()
        assert.equal(echoed.id,first.id)
        assert.deepEqual(echoed.replyTo,first.replyTo)
        assert.deepEqual(await sql(`SELECT reply_to_message_id,reply_to_external_message_id,reply_to_crm_message_id
          FROM chat_messages WHERE crm_message_id=$1`,[operatorEcho.crm_message_id]),[{reply_to_message_id:question.id,...refs}])
      }
      const page = await req(auth,'messages')
      const [binding] = await sql('SELECT history_backfill_crm_id FROM chat_customer_bindings WHERE medusa_customer_id=$1',
        [operatorEcho.medusa_customer_id])
      assert.equal(binding.history_backfill_crm_id,operatorEcho.canonical_crm_id)
      assert.equal(page.messages.length,2)
      assert.deepEqual(page.messages.find(m=>m.id===first.id).replyTo,first.replyTo)
    } finally { stream.abort() }
  })
  await t.test('external history replies omit the CRM ID by default and send it only when enabled',async()=>{
    const auth = token('ig','237094')
    const [original] = await sql("SELECT id FROM chat_messages WHERE crm_message_id='ig-21'")
    const body = {client_message_id:'history',text:'about that photo',replyToMessageId:original.id}
    const result = await req(auth,'messages',body,201)
    assert.equal(result.replyTo.channel,'instagram')
    assert.equal(result.replyTo.attachmentCount,1)
    await run()
    const delivered = sent.find(m=>m.text===body.text)
    assert.equal(delivered.reply_to_external_message_id,null)
    assert.equal(Object.hasOwn(delivered,'reply_to_crm_message_id'),false)
    const enabled = {...body,client_message_id:'history-opt-in',text:'CRM ID enabled'}
    await req(auth,'messages',enabled,201)
    await run(config({...env,CRM_LIVE_CHAT_SEND_REPLY_TO_CRM_ID:'true'}))
    assert.equal(sent.find(m=>m.text===enabled.text).reply_to_crm_message_id,'ig-21')
    await sync('customer.visible_message.deleted',{canonical_crm_id:'237094',crm_message_id:'ig-21',revision:2})
    await req(auth,'messages',{...body,client_message_id:'deleted'},404)
    const expected = {...result.replyTo,deleted:true,text:null,attachmentCount:0}
    assert.deepEqual((await req(auth,'messages?channel=live_chat')).messages[0].replyTo,expected)
    const replay = await open(auth,String(BigInt(result.sequenceId)-1n))
    try { assert.deepEqual(JSON.parse((await replay.next()).split('data: ')[1]).message.replyTo,expected) }
    finally { replay.abort() }
  })
  await t.test('MQ resolves late originals without exposing other customers, conflicting IDs or withdrawn text',async()=>{
    const auth = token('late','88802')
    await req(auth,'bootstrap')
    const upsert = d=>sync('customer.visible_message.upserted',{...event,canonical_crm_id:'88802',...d})
    await upsert({crm_message_id:'late-child',reply_to_crm_message_id:'late-parent'})
    const page = async()=> (await req(auth,'messages?channel=whatsapp')).messages
    assert.equal((await page())[0].replyTo,null)
    await upsert({crm_message_id:'late-parent',channel:'email',text:'original',external_message_id:'late-external'})
    assert.equal((await page())[0].replyTo.text,'original')
    const replay = await open(auth,'0')
    try { assert.equal(JSON.parse((await replay.next()).split('data: ')[1]).message.replyTo.text,'original') }
    finally { replay.abort() }
    await upsert({crm_message_id:'bad',reply_to_crm_message_id:'reply-op'})
    await upsert({crm_message_id:'mixed',reply_to_crm_message_id:'reply-op',reply_to_external_message_id:'late-external'})
    assert.equal((await page()).filter(m=>m.replyTo).length,1)
    await sync('customer.visible_message.deleted',{canonical_crm_id:'88802',crm_message_id:'late-parent'})
    const deleted = (await page()).find(m=>m.replyTo).replyTo
    assert.equal(deleted.deleted,true)
    assert.equal(deleted.text,null)
  })
  await t.test('a web-only session hides a previously linked cross-channel quote in pages and SSE',async()=>{
    const sub = 'downgrade'
    const auth = token(sub,'88803')
    await req(auth,'bootstrap')
    const push = data=>sync('customer.visible_message.upserted',{...event,canonical_crm_id:'88803',...data})
    await push({crm_message_id:'before',text:'external history'})
    await push({crm_message_id:'after',channel:'live_chat',reply_to_crm_message_id:'before'})
    const [message] = (await req(auth,'messages?channel=live_chat')).messages
    assert.equal(message.replyTo.text,'external history')
    const limited = 'Bearer '+jwt.sign({sub,flow_crm_id:null,cus_code:null,display_name:'Customer',
      allow_crm_history:false,verified_email:null},c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
    assert.equal((await req(limited,'messages')).messages[0].replyTo,null)
    const replay = await open(limited,'0')
    try {
      assert.equal(JSON.parse((await replay.next()).split('data: ')[1]).message.replyTo,null)
      await streams.publish(sub,{flow_crm_id:null,allow_crm_history:false},{type:'message.upserted',message})
      assert.equal(JSON.parse((await replay.next()).split('data: ')[1]).message.replyTo,null)
    } finally { replay.abort() }
  })
  await t.test('login email is display-only, follows newer bindings and is omitted for strict CRM inboxes',async()=>{
    const enabled = config({...env,CRM_LIVE_CHAT_SEND_CLIENT_SOURCE:'true'})
    const now = Math.floor(Date.now()/1000)
    const session = (login_email,iat)=>'Bearer '+jwt.sign({
      sub:'display',flow_crm_id:null,cus_code:null,display_name:'Customer',allow_crm_history:false,
      verified_email:null,login_email,iat,
    },c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
    const old = session('old@example.test',now-2)
    const current = session('new@example.test',now-1)
    await send(old,'display-disabled','display disabled')
    await run()
    const disabled = sent.find(m=>m.text==='display disabled')
    assert.equal(Object.hasOwn(disabled.customer_profile,'login_email'),false)
    await send(current,'display-enabled','display enabled')
    await req(old,'bootstrap')
    await run(enabled)
    const input = sent.find(m=>m.text==='display enabled')
    assert.deepEqual(input.customer_profile,{display_name:'Customer',verified_email:null,login_email:'new@example.test'})
    assert.equal(input.crm_id,null)
    assert.equal(input.cus_code,null)
    const [binding] = await sql("SELECT login_email,verified_email,allow_crm_history FROM chat_customer_bindings WHERE medusa_customer_id='display'")
    assert.deepEqual(binding,{login_email:'new@example.test',verified_email:null,allow_crm_history:false})
    await send(session(null,now),'display-cleared','display cleared')
    await run(enabled)
    assert.equal(sent.find(m=>m.text==='display cleared').customer_profile.login_email,null)
  })
  await t.test('source stays in PostgreSQL and is sent to CRM only after opt-in, without losing product context',async()=>{
    const auth = 'Bearer '+jwt.sign({sub:'source',flow_crm_id:'88808',cus_code:null,display_name:'Customer',
      verified_email:'source@example.test',login_email:'source@example.test'},c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
    const product = {productId:'prod_1',orderId:'ord_1'}
    const source = {client_platform:'web',client_origin:'testmedusa.365d4u.com'}
    const enabled = config({...env,CRM_LIVE_CHAT_ACCOUNT_ID:'testmedusa.365d4u.com',CRM_LIVE_CHAT_SEND_CLIENT_SOURCE:'true'})
    for (const [text,context,settings,expected] of [
      ['source only',source,c,null],
      ['source disabled',{...product,...source},c,{product_id:'prod_1'}],
      ['source enabled',{...product,client_platform:'ios_app',client_origin:'com.365d4u.ios'},enabled,
        {product_id:'prod_1',client_platform:'ios_app',client_origin:'com.365d4u.ios'}],
    ]) {
      const body = {text,context,client_message_id:text.replace(' ','-')}
      const message = await req(auth,'messages',body,201)
      assert.deepEqual(message.context,context)
      await run(settings)
      const sentMessage = sent.find(m=>m.text===text)
      assert.deepEqual(sentMessage.context,expected)
      assert.equal(sentMessage.customer_profile.verified_email,'source@example.test')
      assert.equal(sentMessage.customer_profile.login_email,settings===enabled?'source@example.test':undefined)
      const [stored] = await sql('SELECT context_json FROM chat_messages WHERE id=$1',[message.id])
      assert.deepEqual(stored.context_json,context)
      assert.equal((await req(auth,'messages',body,201)).id,message.id)
      await req(auth,'messages',{...body,context:{...context,client_platform:'android_app'}},409)
    }
  })
  await t.test('attribution is opt-in at intake and delivery, private, immutable on retry and compatible with old jobs',async t=>{
    const auth = token('tracking')
    const disabled = config({...env,CRM_LIVE_CHAT_SEND_ATTRIBUTION:'false'})
    const enabled = config({...env,CRM_LIVE_CHAT_SEND_ATTRIBUTION:'true',CRM_LIVE_CHAT_SEND_CLIENT_SOURCE:'true'})
    assert.equal(c.CRM_LIVE_CHAT_SEND_ATTRIBUTION,false)
    assert.equal((await req(auth,'bootstrap?attribution=1')).attribution,undefined)
    const visible = {productId:'prod_1',orderId:'ord_1',client_platform:'web',client_origin:'shop.test'}
    const base = {product_id:'prod_1'}
    const sourced = {...base,client_platform:'web',client_origin:'shop.test'}
    const page_url = 'https://shop.test/chat'
    const attribution = {
      anonymous_id:'aid',ad_id:'ad',adset_id:'set',campaign_id:'campaign',ad_account_id:'account',
      utm_source:'meta',utm_medium:'cpc',utm_campaign:'sale',utm_content:'image',utm_term:'ring',platform:'Meta-1',
      fbclid:'fb',gclid:'g',gbraid:'gb',wbraid:'wb',ttclid:'tt',epik:'pin',fbp:'p',fbc:'c',ttp:'t',
      landing_page:'https://shop.test/p',referrer:'https://ads.test/s',captured_at:'2026-12-25T02:03:00.000Z',
    }
    const raw = {...attribution,ga_client_id:'extra',landing_page:attribution.landing_page+'?email=private',
      referrer:attribution.referrer+'#secret',captured_at:'2026-12-25T10:03:00+08:00'}
    const body = (text,attr=raw,page=page_url+'?private')=>({text,client_message_id:text,
      context:{...visible,page_url:page,attribution:attr}})
    const post = async input=>{
      const m = await req(auth,'messages',input,201)
      assert.deepEqual(m.context,visible)
      return m.id
    }
    const stored = async id=>(await sql('SELECT context_json FROM chat_messages WHERE id=$1',[id]))[0].context_json
    const delivered = text=>sent.find(m=>m.text===text).context
    assert.deepEqual(await stored(await post(body('tracking-default'))),visible)
    await run(c)
    assert.deepEqual(delivered('tracking-default'),base)
    await post({text:'tracking-legacy',client_message_id:'legacy',context:visible})
    await run(enabled)
    assert.deepEqual(delivered('tracking-legacy'),sourced)
    c.CRM_LIVE_CHAT_SEND_ATTRIBUTION = true
    t.after(()=>{ c.CRM_LIVE_CHAT_SEND_ATTRIBUTION = false })
    assert.equal((await req(auth,'bootstrap')).attribution,undefined)
    assert.equal((await req(auth,'bootstrap?attribution=1')).attribution,true)
    const id = await post(body('tracking-full'))
    assert.equal(await post(body('tracking-full',{anonymous_id:'changed'})),id)
    assert.deepEqual(await stored(id),{...visible,page_url,attribution})
    await run(enabled)
    assert.deepEqual(delivered('tracking-full'),{...sourced,page_url,attribution})
    await post(body('tracking-switched-off'))
    await run(disabled)
    assert.deepEqual(delivered('tracking-switched-off'),base)
    await post(body('tracking-retry'))
    fail = true
    try { await run(c) } finally { fail = false }
    const [job] = await sql("SELECT id FROM graphile_worker.jobs WHERE task_identifier='deliver_message_to_crm' AND attempts=1")
    await sql('SELECT graphile_worker.reschedule_jobs(ARRAY[$1::bigint],run_at:=now())',[job.id])
    await run(disabled)
    assert.deepEqual(sent.filter(m=>m.text==='tracking-retry').map(m=>m.context),
      [{...base,page_url,attribution},base])
    for (const key of ['page_url','landing_page','referrer']) {
      const blocked = 'https://shop.test/SmS-ConSent/child/?private=1'
      const input = body('blocked-'+key,{...raw,[key]:blocked},key==='page_url'?blocked:page_url)
      const messageId = await post(input)
      assert.deepEqual(await stored(messageId),visible)
      // Exercise the second filter independently of the HTTP intake filter.
      await sql('UPDATE chat_messages SET context_json=$2 WHERE id=$1',[messageId,input.context])
      await run(enabled)
      assert.deepEqual(delivered(input.text),sourced)
    }
    await post(body('tracking-invalid',{platform:'bad value',fbp:'bad\0value',gclid:'x'.repeat(513)}))
    await run(enabled)
    assert.deepEqual(delivered('tracking-invalid'),sourced)
    const history = await req(auth,'messages')
    for (const message of history.messages) assert.deepEqual(message.context,visible)
  })
  const react = (auth,id,action,emoji,status)=>req(auth,'messages/'+id+'/reaction',{action,emoji},status)
  const reactionJobs = ()=>sql("SELECT * FROM graphile_worker.jobs WHERE task_identifier='deliver_reaction_to_crm'")
  const nextUpsert = async stream=>{
    const frame = await stream.next()
    assert.match(frame,/event: message\.upserted/)
    return JSON.parse(frame.split('data: ')[1]).message
  }
  await t.test('customer reactions preserve support, fan out to both devices and serialize rapid clicks without delivery',async test=>{
    const auth = token('react','88001')
    await req(auth,'bootstrap')
    const data = {...event,canonical_crm_id:'88001',crm_message_id:'react-target',channel:'live_chat',reactions:[support]}
    await sync('customer.visible_message.upserted',data)
    const [original] = (await req(auth,'messages')).messages
    assert.deepEqual(original.reactions,[publicSupport])
    const devices = await Promise.all([open(auth,original.sequenceId),open(auth,original.sequenceId)])
    test.after(()=>devices.forEach(device=>device.abort()))
    await react(null,original.id,'add','❤',401)
    await react(bob,original.id,'add','❤',404)
    await react(auth,original.id,'add','a b',400)
    // Simulate a clock pinned behind the previous write, including concurrent requests.
    const previous = Date.now()+60000
    await sql('UPDATE chat_messages SET customer_reaction_at=$2 WHERE id=$1',[original.id,new Date(previous)])
    const at = n=>new Date(previous+n).toISOString()
    let n = 0
    for (const [action,emoji] of [['add',' ❤ '],['add','👍'],['remove','👍']]) {
      const {message} = await react(auth,original.id,action,emoji)
      n++
      const customer = {actorRole:'customer',emoji:n===1?'❤️':'👍',reactedAt:at(n)}
      assert.deepEqual(message,{...original,reactions:action==='remove'?[publicSupport]:[publicSupport,customer]})
      for (const device of devices) assert.deepEqual(await nextUpsert(device),message)
      assert.deepEqual((await req(auth,'messages')).messages,[message])
      const [saved] = await sql('SELECT * FROM chat_messages WHERE id=$1',[original.id])
      assert.equal(saved.customer_reaction_at.toISOString(),at(n))
      assert.equal(saved.occurred_at.toISOString(),original.occurredAt)
      assert.deepEqual(saved.reactions_json[0],storedSupport)
    }
    await react(auth,original.id,'remove','👍')
    const clicks = await Promise.all(['🔥','🙂','🎉'].map(emoji=>react(auth,original.id,'add',emoji)))
    assert.deepEqual(clicks.map(r=>r.message.reactions[1].reactedAt).sort(),[at(4),at(5),at(6)])
    assert.deepEqual(await reactionJobs(),[])
    await run()
    assert.deepEqual(reactionsSent,[])
    await sync('customer.visible_message.deleted',{canonical_crm_id:'88001',crm_message_id:data.crm_message_id,revision:1})
    await react(auth,original.id,'add','❤',404)
  })
  await t.test('external channels reject reactions before any write and the reaction quota is per customer',async()=>{
    const auth = token('react-external','88002')
    await req(auth,'bootstrap')
    for (const channel of ['whatsapp','instagram','imessage','email','facebook','apple_messages']) {
      await sync('customer.visible_message.upserted',{...event,channel,canonical_crm_id:'88002',crm_message_id:'reaction-'+channel})
      const [m] = (await req(auth,'messages?channel='+channel)).messages
      assert.deepEqual(await react(auth,m.id,'add','👍',400),{code:'REACTION_NOT_SUPPORTED'})
      await react(bob,m.id,'add','👍',404)
    }
    assert.deepEqual(await sql(`SELECT id FROM chat_messages WHERE medusa_customer_id='react-external'
      AND (customer_reaction_at IS NOT NULL OR reactions_json<>'[]')`),[])
    const other = token('react-quota')
    const m = await send(other,'limit','reaction quota')
    assert.deepEqual(m.reactions,[])
    for (let i=0;i<30;i++) await react(other,m.id,'remove','❤')
    await react(other,m.id,'add','❤',429)
    await run()
  })
  await t.test('MQ reaction snapshots require a newer revision, preserve omitted fields and never queue outbound events',async test=>{
    c.CRM_LIVE_CHAT_SEND_REACTIONS = true
    test.after(()=>{ c.CRM_LIVE_CHAT_SEND_REACTIONS = false })
    const auth = token('react-mq','88003')
    const m = await send(auth,'mq','reaction echo')
    await run()
    const original = sent.at(-1)
    const data = {...event,canonical_crm_id:'88003',channel:'live_chat',direction:'inbound',status:'received',
      crm_message_id:'react-mq-message',external_message_id:original.external_message_id}
    const stream = await open(auth,m.sequenceId)
    test.after(()=>stream.abort())
    const upsert = update=>sync('customer.visible_message.upserted',{...data,...update})
    const verify = async reactions=>{
      const pushed = await nextUpsert(stream)
      assert.equal(pushed.id,m.id)
      assert.deepEqual(pushed.reactions,reactions)
      assert.match(await stream.next(),/message.status/)
      assert.match(await stream.next(),/unread.updated/)
      assert.deepEqual((await req(auth,'messages')).messages,[pushed])
    }
    await upsert({revision:3,reactions:[support]})
    await verify([publicSupport])
    await upsert({revision:2,reactions:[]})
    await upsert({revision:3,reactions:[]})
    await upsert({revision:4})
    await verify([publicSupport])
    const [row] = await sql('SELECT * FROM chat_messages WHERE id=$1',[m.id])
    assert.deepEqual(row.reactions_json,[storedSupport])
    assert.equal(row.customer_reaction_at,null)
    await upsert({revision:5,reactions:[]})
    await verify([])
    assert.deepEqual(await reactionJobs(),[])
    assert.deepEqual(reactionsSent,[])
  })
  await t.test('reaction outbox rolls back atomically and retries a signed event with stable target, identity and timestamp',async test=>{
    c.CRM_LIVE_CHAT_SEND_REACTIONS = true
    test.after(()=>{ c.CRM_LIVE_CHAT_SEND_REACTIONS = false; fail = false })
    const auth = 'Bearer '+jwt.sign({sub:'react-send',flow_crm_id:'88004',cus_code:'CUS6291',
      display_name:'Customer',verified_email:'react-send@example.test'},c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
    const message = await send(auth,'react-send','reaction delivery')
    await run()
    const original = sent.at(-1)
    await echo(original)
    await sql('ALTER SCHEMA graphile_worker RENAME TO paused')
    try { await react(auth,message.id,'add','❤',503) }
    finally { await sql('ALTER SCHEMA paused RENAME TO graphile_worker') }
    const state = async()=> (await sql('SELECT reactions_json,customer_reaction_at FROM chat_messages WHERE id=$1',[message.id]))[0]
    assert.deepEqual(await state(),{reactions_json:[],customer_reaction_at:null})
    const added = await react(auth,message.id,'add','❤')
    const [job] = await reactionJobs()
    assert.match(job.key,/^evt_react_/)
    fail = true
    await run()
    fail = false
    assert.equal((await reactionJobs())[0].attempts,1)
    await sql('SELECT graphile_worker.reschedule_jobs(ARRAY[$1::bigint],run_at:=now())',[job.id])
    await run()
    const expected = {schema_version:1,event_type:'customer.reaction.updated',external_event_id:job.key,
      account_id:c.CRM_LIVE_CHAT_ACCOUNT_ID,external_conversation_id:original.external_conversation_id,
      medusa_customer_id:'react-send',crm_id:'88004',cus_code:'CUS6291',target_external_message_id:original.external_message_id,
      target_crm_message_id:'crm_'+original.external_message_id,action:'add',emoji:'❤️',occurred_at:added.message.reactions[0].reactedAt}
    assert.deepEqual(reactionsSent.slice(-2),[expected,expected])
    await react(auth,message.id,'remove','❤️')
    const [remove] = await reactionJobs()
    assert.notEqual(remove.key,job.key)
    await run()
    const removedAt = (await state()).customer_reaction_at
    assert.ok(removedAt.getTime()>Date.parse(expected.occurred_at))
    assert.deepEqual(reactionsSent.at(-1),{...expected,external_event_id:remove.key,action:'remove',occurred_at:removedAt.toISOString()})
    assert.deepEqual(await reactionJobs(),[])
  })
  await t.test('reaction delivery waits for queued messages and can target the external ID before MQ echo',async test=>{
    c.CRM_LIVE_CHAT_SEND_REACTIONS = true
    test.after(()=>{ c.CRM_LIVE_CHAT_SEND_REACTIONS = false })
    const auth = token('react-queued','88006')
    const m = await send(auth,'queued','waiting for acceptance')
    await react(auth,m.id,'add','🎉')
    const count = reactionsSent.length
    const {deliver_reaction_to_crm} = tasks(pool,c,media,streams)
    await runAndSettle(pool,{deliver_reaction_to_crm})
    const [delayed] = await reactionJobs()
    assert.equal(delayed.attempts,1)
    assert.equal(reactionsSent.length,count)
    await run()
    assert.equal(sent.at(-1).text,m.text)
    await sql('SELECT graphile_worker.reschedule_jobs(ARRAY[$1::bigint],run_at:=now())',[delayed.id])
    await run()
    const delivered = reactionsSent.at(-1)
    assert.equal(delivered.external_event_id,delayed.key)
    assert.equal(delivered.target_external_message_id,sent.at(-1).external_message_id)
    assert.equal(delivered.target_crm_message_id,null)
    assert.deepEqual(await reactionJobs(),[])
  })
  await t.test('web-only reaction uses null CRM identity, accepts a CRM-only target and respects dry-run',async test=>{
    c.CRM_LIVE_CHAT_SEND_REACTIONS = true
    test.after(()=>{ c.CRM_LIVE_CHAT_SEND_REACTIONS = false })
    const auth = 'Bearer '+jwt.sign({sub:'react-limited',flow_crm_id:null,cus_code:null,allow_crm_history:false,
      display_name:'Customer',verified_email:null},c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
    await req(auth,'bootstrap')
    await sql("UPDATE chat_customer_bindings SET live_chat_crm_id='88005',cus_code='STALE' WHERE medusa_customer_id='react-limited'")
    await sync('customer.visible_message.upserted',{...event,channel:'live_chat',medusa_customer_id:'react-limited',
      canonical_crm_id:'88005',crm_message_id:'react-remote'})
    const [m] = (await req(auth,'messages')).messages
    await react(auth,m.id,'add','🔥')
    await run()
    const delivered = reactionsSent.at(-1)
    assert.equal(delivered.medusa_customer_id,'react-limited')
    assert.equal(delivered.crm_id,null)
    assert.equal(delivered.cus_code,null)
    assert.equal(delivered.target_external_message_id,null)
    assert.equal(delivered.target_crm_message_id,'react-remote')
    const count = reactionsSent.length
    await react(auth,m.id,'remove','🔥')
    await run({...c,CRM_LIVE_CHAT_DRY_RUN:true})
    assert.equal(reactionsSent.length,count)
    assert.deepEqual(await reactionJobs(),[])
  })
  await t.test('per-customer quotas and stale-session protections',async()=>{
    const auth = token('quota')
    for (let i=0;i<30;i++) await send(auth,'same','same body')
    await req(auth,'messages',{text:'next',client_message_id:'too-many'},429)
    const stale = 'Bearer '+jwt.sign({sub:'quota',flow_crm_id:'991',cus_code:null,display_name:'Q',
      verified_email:'quota@example.test',iat:Math.floor(Date.now()/1000)-10},c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
    await req(stale,'bootstrap',null,401)
    assert.equal((await req(auth,'messages')).messages.length,1)
  })
})

test('channel migration upgrades existing rows and CHECK once without changing external IDs',async t=>{
  const db = await local(t)
  const pool = database(db.pg)
  t.after(()=>pool.end())
  await migrate(pool)
  const channel = 'live_chat'
  const legacy = 'web_'+channel
  await pool.query(`ALTER TABLE chat_messages DROP CONSTRAINT chat_messages_live_chat_channel_check,
    ADD CONSTRAINT chat_messages_channel_check CHECK(channel IN ('${legacy}','email'));
    INSERT INTO chat_customer_bindings(medusa_customer_id,external_conversation_id)
      VALUES ('existing','wlc_conv_existing');
    INSERT INTO chat_messages(id,medusa_customer_id,channel,direction,sender_role,sender_display_name,
      kind,text,external_message_id,delivery_status,occurred_at)
      VALUES ('a','existing','${legacy}','inbound','customer','Customer','text','Hi','web_existing','sent',now()),
             ('b','existing','email','outbound','support','Support','text','Hello',NULL,'sent',now())`)
  const snapshot = async()=> (await pool.query(`SELECT m.*,b.external_conversation_id FROM chat_messages m
    JOIN chat_customer_bindings b USING(medusa_customer_id) ORDER BY m.sequence_id`)).rows
  const expected = await snapshot()
  expected[0].channel = channel
  await pool.query(`ALTER TABLE chat_messages DROP COLUMN reply_to_message_id,
    DROP COLUMN reply_to_external_message_id,DROP COLUMN reply_to_crm_message_id,
    DROP COLUMN reactions_json,DROP COLUMN customer_reaction_at`)
  await migrate(pool)
  assert.deepEqual(await snapshot(),expected)
  await migrate(pool)
  assert.deepEqual(await snapshot(),expected)
  await assert.rejects(pool.query("UPDATE chat_messages SET channel=$1 WHERE id='a'",[legacy]),{code:'23514'})
  await assert.rejects(pool.query("UPDATE chat_messages SET channel='invalid' WHERE id='a'"),{code:'23514'})
})
