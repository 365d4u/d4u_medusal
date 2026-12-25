const {test} = require('node:test')
const assert = require('node:assert/strict')
const {once} = require('node:events')
const {createServer} = require('node:net')
const {server,pause} = require('./local.cjs')
const {config} = require('../dist/apps/chat-service/src/config')
const {historyClient} = require('../dist/apps/chat-service/src/crm-bridge/history-client')
const {consume} = require('../dist/apps/chat-service/src/crm-bridge/mq-consumer')

const env = {
  LIVE_CHAT_JWT_SECRET:'s'.repeat(32),CRM_LIVE_CHAT_WEBHOOK_SECRET:'t'.repeat(32),
  LIVE_CHAT_REDIS_URL:'redis://localhost',CRM_WORKSPACE_ID:'2',CRM_LIVE_CHAT_ACCOUNT_ID:'live_chat_testing',
  CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:'https://example.test/inbox',
}
const oauth = {CRM_OPEN_API_CLIENT_ID:'id+1',CRM_OPEN_API_CLIENT_SECRET:'secret&=2'}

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
