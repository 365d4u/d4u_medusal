const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createHmac,randomUUID} = require('node:crypto')
const jwt = require('jsonwebtoken')
const {local,server,pause} = require('./local.cjs')
const {createApp} = require('../dist/apps/chat-service/src/app')
const {config} = require('../dist/apps/chat-service/src/config')
const {database,migrate} = require('../dist/apps/chat-service/src/db/migrate')
const {ingest} = require('../dist/apps/chat-service/src/crm-bridge/events')
const {signature} = require('../dist/apps/chat-service/src/crm-bridge/signature')
const {chatStreamEvent,chatStreamQuery,chatPresenceRequest,chatPresenceResponse,liveChatCustomerPresenceSnapshot,
  crmPresenceEventSchema,crmSyncEvent} = require('../dist/apps/chat-service/src/contracts')

const settings = {LIVE_CHAT_JWT_SECRET:'chat-jwt-'.repeat(5),CRM_LIVE_CHAT_WEBHOOK_SECRET:'crm-secret-'.repeat(4),
  CRM_WORKSPACE_ID:'2',CRM_LIVE_CHAT_ACCOUNT_ID:'testmedusa.365d4u.com',LIVE_CHAT_REDIS_URL:'redis://localhost',
  CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:'http://127.0.0.1/inbox'}
const site = {visibility:'visible',surface:'site'}
const chat = {visibility:'visible',surface:'chat'}
const hidden = {visibility:'hidden',surface:'chat'}
const iso = ms=>new Date(ms).toISOString()
test('strict presence boundaries, stream defaults and independent fail-closed CRM configuration',()=>{
  assert.equal(config(settings).CRM_LIVE_CHAT_SEND_PRESENCE,false)
  const enabled = config({...settings,CRM_LIVE_CHAT_SEND_PRESENCE:'true'})
  assert.equal(enabled.CRM_LIVE_CHAT_PRESENCE_WEBHOOK_URL,undefined)
  assert.throws(()=>config({...settings,CRM_LIVE_CHAT_PRESENCE_WEBHOOK_URL:'http://example.test/inbox'}))
  assert.deepEqual(chatStreamQuery.parse({}),{...site,client_platform:'web'})
  assert.equal(chatStreamQuery.parse({view:'chat'}).surface,'chat')
  assert.throws(()=>chatStreamQuery.parse({surface:'other'}))
  for (const body of [{connection_id:'bad',...site},{connection_id:randomUUID(),...site,medusa_customer_id:'other'},
    {connection_id:randomUUID(),...site,visibility:'idle'}]) assert.throws(()=>chatPresenceRequest.parse(body))
  const event = {schema_version:1,event_type:'customer.presence.updated',external_event_id:'lc_pres_1',
    account_id:settings.CRM_LIVE_CHAT_ACCOUNT_ID,medusa_customer_id:'cus_1',crm_id:null,status:'away',
    surface:'site',client_platform:'web',occurred_at:iso(Date.now()),last_active_at:null,ttl_seconds:180}
  assert.deepEqual(crmPresenceEventSchema.parse(event),event)
  for (const extra of [{email:'private'},{cus_code:'CUS1'},{status:'offline'},{surface:null},
    {ttl_seconds:601},{ttl_seconds:1.5},{ttl_seconds:-1},{crm_id:123},{client_platform:'other'}])
    assert.throws(()=>crmPresenceEventSchema.parse({...event,...extra}))
})

async function until(check) {
  for (let i=0;i<100;i++) {
    if (await check()) return
    await pause(10)
  }
  assert.fail('Condition did not become true')
}

test('presence with real Redis, two service instances, PostgreSQL, SSE and signed HTTP',{timeout:30000},async t=>{
  const db = await local(t)
  const pool = database(db.pg)
  await migrate(pool)
  let now = Date.now()
  const sent = []
  const mock = await server(async(req,res)=>{
    let raw = ''
    for await (const part of req) raw+=part
    const event = crmPresenceEventSchema.parse(JSON.parse(raw))
    assert.equal(req.url,'/presence')
    assert.equal(req.method,'POST')
    assert.equal(req.headers['idempotency-key'],event.external_event_id)
    assert.equal(req.headers['x-chat-signature'],'sha256='+createHmac('sha256',settings.CRM_LIVE_CHAT_WEBHOOK_SECRET)
      .update(req.headers['x-chat-timestamp']+'.'+raw).digest('hex'))
    assert.equal(event.ttl_seconds,event.status==='offline'?0:180)
    sent.push(event)
    res.end(JSON.stringify({applied:false,ignored:true}))
  })
  const env = {...settings,LIVE_CHAT_REDIS_URL:db.redis,CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:mock.url+'/inbox',
    CRM_LIVE_CHAT_PRESENCE_WEBHOOK_URL:mock.url+'/presence'}
  const start = async opts=>{
    const service = await createApp(pool,config({...env,...opts}),()=>now)
    const url = await service.app.listen({host:'127.0.0.1',port:0})
    return {...service,url}
  }
  const a = await start({CRM_LIVE_CHAT_SEND_PRESENCE:'true'})
  const b = await start({CRM_LIVE_CHAT_SEND_PRESENCE:'true'})
  const disabled = await start({})
  const sockets = []
  t.after(async()=>{
    for (const c of sockets) c.abort()
    await Promise.all([a,b,disabled].map(s=>s.app.close()))
    mock.http.close()
    await pool.end()
  })
  const token = (sub,flow_crm_id=null,allowed=true)=>'Bearer '+jwt.sign({
    sub,flow_crm_id,allow_crm_history:allowed,cus_code:null,display_name:'Customer',
    verified_email:allowed?sub+'@example.test':null,
  },env.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
  const open = async(service,auth,query='')=>{
    const controller = new AbortController()
    sockets.push(controller)
    const res = await fetch(service.url+'/v1/chat/stream'+query,{headers:{authorization:auth},signal:controller.signal})
    assert.equal(res.status,200)
    const reader = res.body.getReader()
    let buffer = ''
    const next = async()=>{
      while (!buffer.includes('\n\n')) {
        const {value,done} = await reader.read()
        assert.equal(done,false)
        buffer+=new TextDecoder().decode(value)
      }
      const end = buffer.indexOf('\n\n')
      const frame = buffer.slice(0,end)
      buffer = buffer.slice(end+2)
      return frame
    }
    const frame = await next()
    assert.match(frame,/^event: ready\ndata: /)
    const ready = chatStreamEvent.parse(JSON.parse(frame.split('data: ')[1]))
    return {id:ready.connection_id,next,abort:()=>controller.abort()}
  }
  const post = async(auth,connection_id,fields,expected=200)=>{
    const res = await b.app.inject({url:'/v1/chat/presence',method:'POST',headers:{authorization:auth},
      payload:{connection_id,...fields}})
    assert.equal(res.statusCode,expected,res.body)
    if (expected===200) assert.deepEqual(chatPresenceResponse.parse(res.json()),{ok:true})
  }
  const read = async(owner,signed=owner,expected=200)=>{
    const at = String(Math.floor(Date.now()/1000))
    const res = await b.app.inject({url:'/internal/presence/'+owner,headers:{'x-chat-timestamp':at,
      'x-chat-signature':signature(env.CRM_LIVE_CHAT_WEBHOOK_SECRET,at,'/internal/presence/'+signed)}})
    assert.equal(res.statusCode,expected,res.body)
    assert.equal(res.headers['cache-control'],'private, no-store')
    if (expected===200) return liveChatCustomerPresenceSnapshot.parse(res.json())
  }
  const events = owner=>sent.filter(e=>e.medusa_customer_id===owner)
  const waitFor = async(owner,num)=>{
    await until(()=>events(owner).length>=num)
    return events(owner)[num-1]
  }
  const scan = ()=>Promise.all([a.streams.presence.scan(),b.streams.presence.scan()])

  await t.test('default flag keeps local state and sends nothing, lookup signatures bind to a single ID',async()=>{
    await read('off','another',401)
    assert.equal((await a.app.inject('/internal/presence/off')).statusCode,401)
    assert.deepEqual(await read('off'),{status:'offline',surface:null,client_platform:null,active_connections:0,
      updated_at:null,last_active_at:null})
    const socket = await open(disabled,token('off','21'))
    assert.deepEqual(await read('off'),{status:'online',surface:'site',client_platform:'web',active_connections:1,
      updated_at:iso(now),last_active_at:iso(now)})
    socket.abort()
    await until(async()=>!(await read('off')).active_connections)
    now+=20000
    await disabled.streams.presence.scan()
    assert.equal((await read('off')).status,'offline')
    await pause(30)
    assert.deepEqual(sent,[])
  })
  await t.test('switch in place, background delivery, owner checks, multi-tab grace and exactly one offline',async()=>{
    const auth = token('many','22')
    const first = await open(a,auth)
    assert.equal((await waitFor('many',1)).crm_id,'22')
    await post(token('other','23'),first.id,{...hidden,leaving:true},404)
    await post('',first.id,chat,401)
    await post(auth,first.id,{...chat,actor:'other'},400)
    now+=1000
    await post(auth,first.id,{...chat,client_platform:'ios_app'})
    await waitFor('many',2)
    const active = iso(now)
    now+=1000
    await post(auth,first.id,hidden)
    await waitFor('many',3)
    assert.deepEqual(await read('many'),{status:'away',surface:'chat',client_platform:'ios_app',active_connections:1,
      updated_at:iso(now),last_active_at:active})
    await a.streams.publish('many',{allow_crm_history:true,flow_crm_id:'22'},{type:'unread.updated',unreadCount:3})
    assert.match(await first.next(),/unread.updated/)
    now+=1000
    const second = await open(b,auth,'?view=site&client_platform=android_app')
    assert.notEqual(first.id,second.id)
    const visibleAt = iso(now)
    assert.equal((await waitFor('many',4)).client_platform,'android_app')
    assert.equal((await read('many')).active_connections,2)
    now+=1000
    second.abort()
    await waitFor('many',5)
    assert.equal((await read('many')).last_active_at,visibleAt)
    await post(auth,first.id,{...hidden,leaving:true})
    await post(auth,first.id,chat,404)
    assert.equal(await a.streams.presence.beat('many',first.id),false)
    first.abort()
    now+=19999
    await scan()
    assert.equal((await read('many')).active_connections,0)
    assert.equal((await read('many')).status,'away')
    const rejoined = await open(a,auth,'?surface=chat&visibility=hidden&client_platform=ios_app')
    now+=5000
    await scan()
    await post(auth,rejoined.id,{...hidden,leaving:true})
    rejoined.abort()
    now+=20000
    await scan()
    await waitFor('many',6)
    assert.deepEqual(await read('many'),{status:'offline',surface:null,client_platform:'ios_app',active_connections:0,
      updated_at:iso(now),last_active_at:visibleAt})
    assert.deepEqual(events('many').map(e=>[e.status,e.surface]),[
      ['online','site'],['online','chat'],['away','chat'],['online','site'],['away','chat'],['offline',null]])
    assert.equal(new Set(events('many').map(e=>e.external_event_id)).size,6)
  })
  await t.test('chat wins over site, hidden chat wins over hidden site, renew once at 120s and expire abandoned leases',async()=>{
    const auth = token('lease','24')
    const one = await open(a,auth,'?surface=chat')
    await waitFor('lease',1)
    const two = await open(b,auth)
    assert.equal((await read('lease')).surface,'chat')
    await post(auth,two.id,{...site,visibility:'hidden'})
    await post(auth,one.id,hidden)
    assert.equal((await waitFor('lease',2)).surface,'chat')
    const last = iso(now)
    for (const step of [25000,25000,25000,25000,19999]) {
      now+=step
      await Promise.all([one,two].map(s=>a.streams.presence.beat('lease',s.id)))
      await scan()
    }
    assert.equal(events('lease').length,2)
    now++
    await scan()
    const renewed = await waitFor('lease',3)
    assert.equal(renewed.status,'away')
    assert.equal(renewed.last_active_at,last)
    assert.equal(renewed.occurred_at,iso(now))
    now+=70000
    await scan()
    assert.equal((await read('lease')).active_connections,0)
    assert.equal((await read('lease')).status,'away')
    now+=20000
    await scan()
    assert.equal((await waitFor('lease',4)).status,'offline')
    assert.equal((await read('lease')).last_active_at,last)
    one.abort()
    two.abort()
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM graphile_worker.jobs')).rows[0].n,0)
  })
  await t.test('unmapped and restricted browsing stays local until a confirmed customer echo, then pushes immediately once',async()=>{
    for (const allowed of [true,false]) {
      const owner = allowed?'unmapped':'limited'
      const auth = token(owner,null,allowed)
      const socket = await open(a,auth,'?visibility=hidden')
      assert.equal((await read(owner)).last_active_at,null)
      if (!allowed) await pool.query("UPDATE chat_customer_bindings SET live_chat_crm_id='999' WHERE medusa_customer_id=$1",[owner])
      const res = await a.app.inject({method:'POST',url:'/v1/chat/messages',headers:{authorization:auth},
        payload:{text:'test',client_message_id:'first'}})
      assert.equal(res.statusCode,201)
      const [local] = (await pool.query('SELECT * FROM chat_messages WHERE id=$1',[res.json().id])).rows
      await post(auth,socket.id,chat)
      await pause(40)
      assert.equal(events(owner).length,0)
      const echo = revision=>ingest(pool,b.streams,crmSyncEvent.parse({type:'customer.visible_message.upserted',data:{
        canonical_crm_id:'25',crm_message_id:'echo_'+owner,crm_conversation_id:'conv',external_message_id:local.external_message_id,
        channel:'live_chat',direction:'inbound',kind:'text',text:'test',occurred_at:iso(now),revision}}))
      await echo(1)
      const first = await waitFor(owner,1)
      assert.equal(first.crm_id,allowed?'25':null)
      assert.equal(first.status,'online')
      assert.equal(first.surface,'chat')
      await echo(2)
      await pause(30)
      assert.equal(events(owner).length,1)
      socket.abort()
    }
  })
})
