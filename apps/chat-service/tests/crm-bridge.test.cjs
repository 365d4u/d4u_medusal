const {test} = require('node:test')
const assert = require('node:assert/strict')
const {EventEmitter,once} = require('node:events')
const {createServer} = require('node:net')
const {server,pause} = require('./local.cjs')
const {config} = require('../dist/apps/chat-service/src/config')
const {historyClient} = require('../dist/apps/chat-service/src/crm-bridge/history-client')
const {consume,decodeEvent} = require('../dist/apps/chat-service/src/crm-bridge/mq-consumer')

const env = {
  LIVE_CHAT_JWT_SECRET:'s'.repeat(32),CRM_LIVE_CHAT_WEBHOOK_SECRET:'t'.repeat(32),
  LIVE_CHAT_REDIS_URL:'redis://localhost',CRM_WORKSPACE_ID:'2',CRM_LIVE_CHAT_ACCOUNT_ID:'live_chat_testing',
  CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:'https://example.test/inbox',
}
const oauth = {CRM_OPEN_API_CLIENT_ID:'id+1',CRM_OPEN_API_CLIENT_SECRET:'secret&=2'}

test('workspace 1 MQ keeps provider message and reply IDs but rejects control characters',()=>{
  const c = config({...env,CRM_WORKSPACE_ID:'1',CRM_LIVE_CHAT_ACCOUNT_ID:'365d4u.com'})
  const event_type = 'customer.visible_message.upserted'
  const decode = fields=>decodeEvent(c,'workspace.1.'+event_type,Buffer.from(JSON.stringify({
    schema_version:1,event_type,workspace_id:1,revision:3,canonical_crm_id:'11',crm_message_id:22,
    crm_conversation_id:33,channel:'whatsapp',direction:'inbound',kind:'text',text:'hello',
    occurred_at:'2026-12-29T03:00:00Z',provider_account_id:'ignored@provider.test',...fields,
  })))
  for (const [channel,id,reply] of [
    ['whatsapp','wamid.HBgM+/_-123==','wamid.HBgM+/_-456=='],
    ['email','<id+tag@domain.com>','<abc+123.def@mail.gmail.com>'],
    ['facebook','mid.$cAA.x-1','mid.$cAA.x-2'],
    ['instagram','aWdfZAG1_-=','aWdfZAG2_-='],
    ['imessage','p:0/12345678-abcd-1234-abcd-123456789abc','p:0/guid;1'],
  ]) {
    const {data} = decode({channel,external_message_id:id,reply_to_external_message_id:reply})
    assert.equal(data.external_message_id,id)
    assert.equal(data.reply_to_external_message_id,reply)
    assert.equal(data.crm_message_id,'22')
    assert.equal(data.crm_conversation_id,'33')
    assert.equal(Object.hasOwn(data,'provider_account_id'),false)
  }
  for (const field of ['external_message_id','reply_to_external_message_id'])
    for (const invalid of ['wamid.A==\r\n','bad\0id','\tbad','bad\x7f'])
      assert.throws(()=>decode({[field]:invalid}),error=>error.issues[0].path.join('.')==='data.'+field)
})

test('history normalizes CRM data and nextCursor, strips sender details and checks the response scope',async t=>{
  const row = {
    workspace_id:'2',canonical_crm_id:'237094',crm_conversation_id:'510',crm_message_id:'511',
    channel:'whatsapp',direction:'outbound',kind:'text',text:null,attachments:[],
    sender:{role:'agent',display_name:'Private Name',email:'private@example.test'},
    revision:3,is_edited:false,edited_at:null,occurred_at:'2026-01-01T00:00:00Z',
    cus_code:null,medusa_customer_id:null,external_message_id:null,
  }
  const page = {canonical_crm_id:'237094',data:[row],nextCursor:'opaque+cursor'}
  const replies = [page,{data:[],nextCursor:null},{data:[]},{...page,canonical_crm_id:'99'},
    {...page,data:[{...row,workspace_id:'1'}]}]
  const mock = await server((req,res)=>res.end(JSON.stringify(replies.shift())))
  t.after(()=>mock.http.close())
  const read = historyClient(config({...env,CRM_OPEN_API_BASE_URL:mock.url,CRM_OPEN_API_BEARER_TOKEN:'fixed'}))
  const load = ()=>read('237094',undefined,new AbortController().signal)
  const first = await load()
  assert.equal(first.next_cursor,'opaque+cursor')
  assert.deepEqual(first.messages,[{...row,sender:{},revision:'3',cards:[]}])
  assert.equal((await load()).next_cursor,null)
  assert.equal((await load()).next_cursor,undefined)
  await assert.rejects(load(),/scope mismatch/)
  await assert.rejects(load(),/scope mismatch/)
})

test('history exchanges form credentials once per concurrent batch and renews 60 seconds early',async t=>{
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  const grants = []
  const pages = []
  const mock = await server(async(req,res)=>{
    if (req.method==='POST') {
      let body = ''
      for await (const chunk of req) body+=chunk
      grants.push({path:req.url,type:req.headers['content-type'],body})
      return res.end(JSON.stringify({access_token:'token'+grants.length,expires_in:300}))
    }
    pages.push({url:req.url,token:req.headers.authorization,workspace:req.headers['x-workspace-id']})
    res.end(JSON.stringify({messages:[]}))
  })
  t.after(()=>mock.http.close())
  const read = historyClient(config({...env,...oauth,CRM_OPEN_API_BASE_URL:mock.url+'///',CRM_OPEN_API_BEARER_TOKEN:'unused'}))
  const signal = new AbortController().signal
  await Promise.all([read('41',undefined,signal),read('42',undefined,signal)])
  now+=239999
  await read('41','a+&',signal)
  assert.equal(grants.length,1)
  now++
  await read('41',undefined,signal)
  assert.equal(grants.length,2)
  for (const grant of grants) {
    assert.equal(grant.path,'/api/auth/oauth2/token')
    assert.match(grant.type,/^application\/x-www-form-urlencoded/)
    assert.deepEqual(Object.fromEntries(new URL('/?'+grant.body,mock.url).searchParams),{
      grant_type:'client_credentials',client_id:'id+1',client_secret:'secret&=2',scope:'message:read',
      resource:mock.url+'/open-api',
    })
  }
  assert.deepEqual(pages.map(p=>p.token),['Bearer token1','Bearer token1','Bearer token1','Bearer token2'])
  assert.ok(pages.every(p=>p.workspace==='2'))
  assert.equal(pages[2].url,'/open-api/v1/customers/41/visible-messages?limit=50&cursor=a%2B%26')
})

test('401 refreshes OAuth once per page, rejects a second 401 and never retries 403 or a fixed token',async t=>{
  const resources = []
  const resource = 'https://crm.365d4u.com/open-api'
  const requests = []
  const statuses = [401,200,401,401,403,401]
  const mock = await server(async(req,res)=>{
    if (req.url==='/custom-token') {
      let body = ''
      for await (const chunk of req) body+=chunk
      resources.push(new URL('/?'+body,mock.url).searchParams.get('resource'))
      return res.end(JSON.stringify({access_token:'g'+resources.length,expires_in:'3600'}))
    }
    requests.push([req.headers.authorization,req.headers['x-workspace-id']])
    res.statusCode = statuses.shift() ?? 500
    res.end(JSON.stringify({messages:[]}))
  })
  t.after(()=>mock.http.close())
  const settings = {...env,CRM_OPEN_API_BASE_URL:mock.url,CRM_WORKSPACE_ID:'1',CRM_LIVE_CHAT_ACCOUNT_ID:'live_chat_official'}
  const read = historyClient(config({...settings,...oauth,CRM_OPEN_API_TOKEN_URL:mock.url+'/custom-token',CRM_OPEN_API_RESOURCE:resource}))
  const signal = new AbortController().signal
  assert.deepEqual((await read('11','cursor',signal)).messages,[])
  await assert.rejects(read('11',undefined,signal),/history unavailable/)
  await assert.rejects(read('11',undefined,signal),/history unavailable/)
  const fixed = historyClient(config({...settings,CRM_OPEN_API_BEARER_TOKEN:'fixed'}))
  await assert.rejects(fixed('11',undefined,signal),/history unavailable/)
  assert.deepEqual(resources,Array(4).fill(resource))
  assert.deepEqual(requests,['g1','g2','g2','g3','g4','fixed'].map(token=>['Bearer '+token,'1']))
  assert.equal(historyClient(config(settings)),undefined)
})

test('invalid client credentials, insecure endpoints and active production declarations fail early',()=>{
  assert.throws(()=>config({...env,CRM_OPEN_API_CLIENT_ID:'id'}),/client secret/)
  assert.throws(()=>config({...env,...oauth,CRM_OPEN_API_TOKEN_URL:'http://example.test/token'}),/HTTPS/)
  assert.throws(()=>config({...env,NODE_ENV:'production',CRM_MQ_SYNC_ENABLED:'true',CRM_MQ_PASSIVE_QUEUE:'false',
    CRM_MQ_URL:'amqps://example.test'}),/preconfigured/)
})

test('ordinary RabbitMQ omits custom client properties for absent or blank instance IDs',async t=>{
  const url = 'amqp://localhost'
  const connect = t.mock.method(require('amqplib'),'connect',async()=>({on(){},async close(){}}))
  for (const id of [undefined,'  ']) {
    const c = config({...env,CRM_MQ_SYNC_ENABLED:'true',CRM_MQ_URL:url,CRM_MQ_INSTANCE_ID:id})
    assert.equal(c.CRM_MQ_INSTANCE_ID,null)
    const close = await consume(c,{},{})
    await close()
    const [target,options] = connect.mock.calls.at(-1).arguments
    assert.equal(target,url)
    assert.equal(Object.hasOwn(options,'clientProperties'),false)
  }
})

test('shared instance requires AMQPS even for a staged URL with sync disabled',()=>{
  const settings = {...env,CRM_MQ_INSTANCE_ID:'rabbitmq-example'}
  assert.equal(config(settings).CRM_MQ_INSTANCE_ID,'rabbitmq-example')
  assert.throws(()=>config({...settings,CRM_MQ_SYNC_ENABLED:'true'}),/Missing RabbitMQ URL/)
  for (const enabled of ['true','false']) {
    assert.throws(()=>config({...settings,CRM_MQ_SYNC_ENABLED:enabled,CRM_MQ_URL:'amqp://user:private@example.test'}),
      error=>error.message.includes('amqps://') && !error.message.includes('private'))
  }
})

test('shared broker handshake selects the instance, passively consumes and logs no credentials',async t=>{
  const url = 'amqps://user:private@example.test:5671/crm_customer_events'
  const c = config({...env,CRM_MQ_SYNC_ENABLED:'true',CRM_MQ_URL:url,CRM_MQ_INSTANCE_ID:'  rabbitmq-example  '})
  const warnings = []
  t.mock.method(require('node:console'),'warn',(...args)=>warnings.push(args))
  const connection = new EventEmitter()
  connection.close = async()=>{}
  const channel = new EventEmitter()
  const calls = []
  channel.checkQueue = async name=>calls.push(['check',name])
  channel.prefetch = async n=>calls.push(['prefetch',n])
  channel.consume = async name=>calls.push(['consume',name])
  t.mock.method(require('amqplib'),'connect',async(target,{clientProperties,recovery})=>{
    assert.equal(target,url)
    assert.deepEqual(clientProperties,{
      aliyun_rabbitmq_instance_id:'rabbitmq-example',
      connection_name:'{__rabbitmq-example__}',
      d4u_connection_name:'d4u-chat-service',
    })
    await recovery.setup({createChannel:async()=>channel})
    return connection
  })
  const close = await consume(c,{},{})
  t.after(close)
  assert.deepEqual(calls,[['check',c.CRM_MQ_QUEUE],['prefetch',1],['consume',c.CRM_MQ_QUEUE]])
  const error = Error('Connection failed: '+url)
  connection.emit('error',error)
  connection.emit('reconnect-scheduled',{attempt:1,delay:1000,error})
  channel.emit('error',error)
  assert.deepEqual(warnings,[
    ['Chat RabbitMQ connection error'],['Chat RabbitMQ retry scheduled',1,1000],['Chat queue unavailable'],
  ])
})

test('local opt-in declares topology and transient storage failures requeue only once',async t=>{
  const calls = []
  let deliver
  const channel = {
    on(){},async assertExchange(...args){calls.push(args)},async assertQueue(...args){calls.push(args)},
    async bindQueue(...args){calls.push(args)},async prefetch(){},async consume(queue,handler){deliver=handler},
    nack(msg,multiple,requeue){calls.push(['nack',multiple,requeue])},
  }
  t.mock.method(require('amqplib'),'connect',async(url,{recovery})=>{
    await recovery.setup({createChannel:async()=>channel})
    return {on(){},close:async()=>{}}
  })
  const c = config({...env,CRM_MQ_SYNC_ENABLED:'true',CRM_MQ_PASSIVE_QUEUE:'false',CRM_MQ_URL:'amqps://example.test'})
  const pool = {query:async()=>{throw Error('storage unavailable')}}
  const close = await consume(c,pool,{})
  t.after(close)
  assert.deepEqual(calls,[['365d.customer_events.v1','topic',{durable:true}],['d4u.live-chat.2',{durable:true}],
    ['d4u.live-chat.2','365d.customer_events.v1','workspace.2.customer.#']])
  const content = Buffer.from(JSON.stringify({medusa_customer_id:'account',crm_id:'100'}))
  for (const redelivered of [false,true])
    await deliver({fields:{routingKey:'workspace.2.customer.identity_reassigned',redelivered},content})
  assert.deepEqual(calls.slice(-2),[['nack',false,true],['nack',false,false]])
})

test('amqplib survives a broken handshake and retries until stopped',{timeout:8000},async t=>{
  let attempts = 0
  const broker = createServer(socket=>{attempts++;socket.end()})
  broker.listen(0,'127.0.0.1')
  await once(broker,'listening')
  t.after(()=>broker.close())
  const c = config({...env,CRM_MQ_SYNC_ENABLED:'true',CRM_MQ_URL:'amqp://127.0.0.1:'+broker.address().port})
  const close = await consume(c,{},{})
  try {
    for (let i=0;i<80 && attempts<2;i++) await pause(50)
    assert.equal(attempts,2)
  } finally { await close() }
})
