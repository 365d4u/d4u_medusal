import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decode } from 'jsonwebtoken'
import { chatFixture } from './chat-fixture'
import { createServer, IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { chatFiles, streamChatMedia } from '../src/adapters/chat-media'
import { chatDbPhase, chatStep, traceChat } from '../src/adapters/chat-diagnostics'
import { chatMedia, chatHistory, parseChatQuery } from '../src/adapters/chat-history'
import { flowCrmId, type ChatSources } from '../src/adapters/chat-sources'
import { accountService } from '../src/modules/customer-account/account'
import { open, seal } from '../src/modules/customer-account/cipher'
import { accountFixture } from './account-fixture'
import { fixture } from './customization-fixture'

const user = {id:'local-user',email:'user@example.test',family:'local-session',secret:'local-only'}
const empty = {threads:[],selected:null,earlier:null,messages:[]}

test('slow successful pages report stage durations without identity or message data', async t => {
  const events:string[] = []
  let now = 1
  t.mock.method(Date,'now',()=>now)
  t.mock.method(console,'warn',(line:string)=>events.push(line))
  await traceChat({'x-chat-request-id':'0123456789abcdef'},'list',async()=>{
    chatStep('verify_account')
    now+=100
    chatStep('flow_lookup')
    now+=440
    chatStep('messages')
    now+=600
    return {email:user.email,secret:user.secret}
  })
  assert.equal(events.length,1)
  assert.doesNotMatch(events[0],/example|local-only/)
  const row=JSON.parse(events[0])
  assert.equal(row.event,'chat_page_timing')
  assert.deepEqual(row.steps_ms,{input:0,verify_account:100,flow_lookup:440,messages:600})
})

test('concurrent chat failures preserve stage, attempt and duration without leaking source data', async t => {
  const lines: string[] = []
  t.mock.method(console,'warn',(line: string) => lines.push(line))
  const id = 'abcdef0123456789'
  const source: ChatSources = {
    workspace:'1', crmId:async () => '84001',
    crm:{ query:async () => {
      chatDbPhase('query')
      throw Object.assign(new Error('SELECT private FROM '+user.email),{code:'57014'})
    }},
  }
  await Promise.all([
    assert.rejects(traceChat({'x-chat-request-id':id,'x-chat-attempt':'2'},'thread',
      () => chatHistory(user,{thread:'x'.repeat(43)},source)),{status:503, code:'CHAT_UNAVAILABLE'}),
    assert.rejects(traceChat({'x-chat-request-id':user.email,'x-chat-attempt':'99'},'list',
      () => chatHistory(user,{}, {...source,crmId:async () => {
        throw Object.assign(new Error('private '+user.secret),{name:'TimeoutError'})
      }})),{status:503, code:'CHAT_UNAVAILABLE'}),
  ])
  assert.equal(lines.length,2)
  assert.doesNotMatch(lines.join(''),/private|example|SELECT|local-only|84001/)
  const events = lines.map(line => JSON.parse(line))
  for (const row of events) {
    assert.equal(row.event,'chat_read_failed')
    assert.match(row.request_id,/^[a-f0-9]{16}$/)
    assert.ok(row.elapsed_ms >= row.step_ms && row.step_ms >= 0)
  }
  const thread = events.find(row => row.request_id === id)
  assert.deepEqual([thread.operation,thread.step,thread.phase,thread.attempt,thread.cause],
    ['thread','threads','query',2,'57014'])
  const list = events.find(row => row.request_id !== id)
  assert.deepEqual([list.operation,list.step,list.attempt,list.cause],['list','flow_lookup',1,'timeout'])
})

test('a message query failure is distinguishable from listing threads and is logged only once', async t => {
  const db = await chatFixture(t)
  const lines: string[] = []
  t.mock.method(console,'warn',(line: string) => lines.push(line))
  await db.exec('ALTER TABLE messages DROP COLUMN attachments')
  const source: ChatSources = { workspace:'1', crmId:async () => '84001', crm:db }
  await assert.rejects(traceChat({},'list',() => chatHistory(user,{},source)),
    {status:503, code:'CHAT_RETRY_LATER'})
  assert.equal(lines.length,1)
  const event = JSON.parse(lines[0])
  assert.deepEqual([event.step,event.cause],['messages','42703'])
  assert.doesNotMatch(lines[0],/attachments|SELECT|example/)
})

test('chat input excludes arbitrary identity and source fields', () => {
  const thread = 'x'.repeat(43)
  assert.deepEqual(parseChatQuery({thread}),{thread})
  for (const fields of [{email:user.email},{customer_id:'42'},{crm_id:'42'},{conversation:'42'},{thread:['x']},
    {thread:'123'},{earlier:thread},{thread,earlier:'a'.repeat(513)}]) {
    assert.throws(()=>parseChatQuery(fields),{code:'INVALID_INPUT'})
  }
})

test('Instagram threads keep their public business handles when the latest message changes the order', async t => {
  const db = await chatFixture(t)
  const source: ChatSources = {crmId:async()=> '84001',crm:db,workspace:'1'}
  await db.exec(`
    INSERT INTO channel_accounts VALUES (1,1,'instagram'),(5,1,'instagram'),(6,1,'instagram'),(9,1,'instagram');
    INSERT INTO channel_conversations SELECT 69000+id,84001,id,1,'instagram',NULL
      FROM channel_accounts WHERE id IN (1,5,6,9);
    INSERT INTO messages(id,channel_conversation_id,text_body,timeline_at)
      SELECT id,id,'chat-'||id,'2026-09-01 12:00Z'::timestamptz + channel_account_id * interval '1 day'
      FROM channel_conversations WHERE id>=69000;
  `)
  const first = await chatHistory(user,{},source)
  assert.deepEqual(first.threads.map(row=>row.instagram_handle),
    ['365d4u_ada','365d4u_women','custom365d','365d4u',null,null])
  const main = first.threads[2]
  assert.deepEqual(Object.keys(main).sort(),['channel','instagram_handle','key','last_at'])
  assert.equal(main.last_at,'2026-09-06T12:00:00.000Z')
  await db.exec(`INSERT INTO messages(id,channel_conversation_id,text_body,timeline_at)
    VALUES (70000,69005,'latest','2026-09-14 12:00Z')`)
  const updated = await chatHistory(user,{thread:main.key},source)
  assert.deepEqual(updated.threads[0],{...main,last_at:'2026-09-14T12:00:00.000Z'})
  assert.equal(updated.messages.at(-1)?.text,'latest')
  await db.exec(`UPDATE channel_accounts SET workspace_id=2 WHERE id=5;
    UPDATE channel_conversations SET workspace_id=2 WHERE channel_account_id=5;`)
  const other = await chatHistory(user,{}, {...source,workspace:'2'})
  assert.equal(other.threads[0].instagram_handle,null)
})

test('business labels follow the original workspace, channel and account without exposing CRM IDs', async t => {
  const db = await chatFixture(t)
  const source: ChatSources = { crmId:async()=> '84001', crm:db, workspace:'1' }
  await db.exec(`
    INSERT INTO channel_accounts VALUES (2,1,'whatsapp'),(20,1,'whatsapp'),(8,1,'facebook'),
      (11,1,'email'),(16,1,'imessage'),(5,1,'whatsapp'),(99,1,'apple_messages');
    INSERT INTO channel_conversations SELECT 70000+id,84001,id,1,channel,NULL
      FROM channel_accounts WHERE id IN (2,20,8,11,16,5,99);
    INSERT INTO messages(id,channel_conversation_id,text_body,timeline_at)
      SELECT id,id,'example','2026-01-01'::timestamptz + channel_account_id * interval '1 day'
      FROM channel_conversations WHERE id>=70000;
  `)
  const page = await chatHistory(user,{},source)
  assert.deepEqual(page.threads.slice(0,7).map(t=>[t.channel,t.account_label]),[
    ['apple_messages',undefined],['whatsapp','+1 (617) 309-7891'],['imessage','•••• 9325'],
    ['email','support@custom365d.com'],['facebook','Custom365d'],['whatsapp',undefined],
    ['whatsapp','+1 (617) 309-7363'],
  ])
  assert.ok(page.threads.every(t=>t.instagram_handle === null))
  assert.deepEqual(Object.keys(page.threads[1]).sort(),['account_label','channel','instagram_handle','key','last_at'])
  await db.exec(`UPDATE channel_accounts SET workspace_id=2 WHERE id=20;
    UPDATE channel_conversations SET workspace_id=2 WHERE channel_account_id=20;`)
  const other = await chatHistory(user,{}, {...source,workspace:'2'})
  assert.ok(other.threads.every(t=>t.account_label === undefined))
})

test('chat history scopes every page to a verified email, its CRM customer and the storefront workspace', async t => {
  const db = await chatFixture(t)
  const source: ChatSources = {
    crmId: async email => email === user.email ? '84001' : email === 'notuser@example.test' ? '84002' : null,
    crm: db, workspace:'1',
  }
  const first = await chatHistory(user,{},source)
  assert.deepEqual(first.threads.map(row=>row.channel),['instagram','whatsapp'])
  assert.equal(first.messages.length,30)
  assert.equal(first.messages[0].text,'visible-4')
  assert.equal(first.messages.at(-2)?.side,'support')
  assert.equal(first.messages.at(-1)?.attachment,'image')
  const media = first.messages.at(-1)!.media
  assert.deepEqual(media.map(f=>f.type),['image','video'])
  assert.equal((await chatMedia(user,media[0].key,source)).type,'image')
  assert.equal((await chatMedia(user,media[1].key,source)).type,'video')
  await assert.rejects(chatMedia({...user,family:'another'},media[0].key,source),{status:404})
  await assert.rejects(chatMedia({...user,email:'another@example.test'},media[0].key,source),{status:404})
  await db.exec('BEGIN; UPDATE messages SET is_deleted=true WHERE id=36')
  await assert.rejects(chatMedia(user,media[0].key,source),{status:404})
  await db.exec('ROLLBACK')
  assert.deepEqual(chatFiles(['https://evil.test/crm/message/demo.jpg','https://img.3654u.top/crm/message/../a.jpg',
    'https://img.3654u.top/crm/message/test.svg','https://img.3654u.top/crm/message/a.jpg?x=1'].map(originalUrl=>({type:'image',originalUrl}))),[])
  assert.doesNotMatch(JSON.stringify(first),/3654u.top|demo.jpg|private|second channel|CUS001|user@example|crm_id|conversation_id/)
  assert.ok(first.earlier && first.selected)
  const thread = first.selected
  const earlier = first.earlier
  const second = await chatHistory(user,parseChatQuery({thread,earlier}),source)
  assert.deepEqual(second.messages.map(row=>row.text),['first','visible-1','visible-2','visible-3'])
  assert.equal(second.earlier,null)
  const context = 'chat-earlier-v1:'+thread
  const {at,id} = open<{at:string;id:string}>(user.secret,context,earlier)
  const legacy = seal(user.secret,context,{at,id})
  assert.deepEqual((await chatHistory(user,{thread,earlier:legacy},source)).messages,second.messages)
  const otherTarget = seal(user.secret,context,{at,id,target:'68002'})
  await assert.rejects(chatHistory(user,{thread,earlier:otherTarget},source),{code:'INVALID_INPUT'})
  const other = first.threads[1].key
  assert.equal((await chatHistory(user,{thread:other},source)).messages[0].text,'second channel')
  await assert.rejects(chatHistory(user,{thread:other,earlier},source),{code:'INVALID_INPUT'})
  await assert.rejects(chatHistory({...user,family:'new'},{thread},source),{status:404})
  const unknown = {...user,id:'other',email:'unknown@example.test'}
  assert.deepEqual(await chatHistory(unknown,{},source),empty)
  assert.deepEqual(await chatHistory({...user,email:'ser@example.test'},{},source),empty)
  const otherUser = {...user,id:'other',email:'notuser@example.test'}
  const otherPage = await chatHistory(otherUser,{},source)
  assert.deepEqual(otherPage.messages.map(m=>m.text),['private owner'])
  await assert.rejects(chatHistory(otherUser,{thread,earlier},source),{status:404})
  const detached = {...source,crmId:async()=>null}
  assert.deepEqual(await chatHistory(user,{},detached),empty)
  await assert.rejects(chatMedia(user,media[0].key,detached),{status:404})
  for (const sql of [
    "UPDATE customers SET status='merged', merged_into_customer_id=84002 WHERE id=84001",
    "UPDATE channel_conversations SET merged_into_customer_id=84002 WHERE id=68001",
    "UPDATE channel_conversations SET customer_id=84002 WHERE id=68001",
  ]) {
    await db.exec('BEGIN; '+sql)
    assert.doesNotMatch(JSON.stringify(await chatHistory(user,{},source)),/visible-|support reply/)
    await chatHistory(user,{thread,earlier},source).then(page=>assert.deepEqual(page,empty),
      err=>assert.equal(err.status,404))
    await db.exec('ROLLBACK')
  }
  await assert.rejects(chatHistory(user,{}, {...source,crmId:async()=>{throw new Error('private')}}),
    {message:'CHAT_UNAVAILABLE'})
})

test('chat reads require a verified account and are discarded after logout', async t => {
  const {pg} = await fixture()
  t.after(()=>pg.close())
  const f = await accountFixture(pg,'local-only')
  const person = f.users[0]
  person.has_account = true
  const seen: string[] = []
  const service = accountService({...f.deps,readChats:async actor=>{
    assert.equal(actor.audience,'customer')
    seen.push(actor.email)
    return empty
  }})
  const family = (token: string) => (decode(token) as {app_metadata:{d4u_family_id:string}}).app_metadata.d4u_family_id
  await f.deps.native.writePassword(person.id,person.email,'LocalTest123')
  const untrusted = await service.login({email:person.email,password:'LocalTest123'})
  for (const session of [undefined,family(untrusted.access_token)]) {
    await assert.rejects(service.chats(person.id,session,{}),{code:'CHAT_VERIFICATION_REQUIRED'})
  }
  assert.deepEqual(seen,[])
  await service.requestOtp({email:person.email},'local')
  const verified = await service.verifyOtp({email:person.email,code:f.messages.at(-1)!.code})
  const session = family(verified.access_token)
  await service.chats(person.id,session,{})
  assert.deepEqual(seen,[person.email])
  const inFlight = accountService({...f.deps,readChats:async()=>{
    await service.logout({all_devices:true},person.id)
    return empty
  }})
  await assert.rejects(inFlight.chats(person.id,session,{}),{code:'SESSION_REVOKED'})
  await assert.rejects(service.chats(person.id,session,{}),{code:'SESSION_REVOKED'})
  assert.deepEqual(seen,[person.email])
})

test('video streaming retries temporary failures and forwards only the requested range', async t => {
  let attempts = 0
  const ranges: (string|null)[] = []
  const remote: typeof fetch = async (_url,init) => {
    attempts++
    const headers = new Headers(init?.headers)
    ranges.push(headers.get('range'))
    assert.equal(headers.get('cookie'),null)
    assert.equal(headers.get('authorization'),null)
    assert.equal(init?.redirect,'error')
    if (attempts===1) throw new Error('interrupted')
    return new Response('abc',{status:206,headers:{'Content-Type':'video/mp4','Content-Range':'bytes 2-4/10','Content-Length':'3'}})
  }
  const server = createServer(async (req,res)=>{
    try {
      await streamChatMedia({type:'video',url:'https://img.3654u.top/crm/message/demo.mp4'},req.headers.range,res,remote)
    } catch { res.writeHead(416).end() }
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>{server.close()})
  const address = server.address()
  assert.ok(address && typeof address!=='string')
  const url = 'http://127.0.0.1:'+address.port
  const r = await fetch(url,{headers:{range:'bytes=2-4'}})
  assert.equal(r.status,206)
  assert.equal(await r.text(),'abc')
  assert.equal(r.headers.get('content-range'),'bytes 2-4/10')
  assert.equal(r.headers.get('cache-control'),'private, no-store')
  assert.deepEqual(ranges,['bytes=2-4','bytes=2-4'])
  assert.equal((await fetch(url,{headers:{range:'bytes=0-1,3-4'}})).status,416)
  assert.equal(attempts,2)
})

test('media refuses invalid requests locally and rejects inconsistent partial responses before any headers', async () => {
  const file = {type:'video' as const,url:'https://img.3654u.top/crm/message/demo.mp4'}
  const res = new ServerResponse(new IncomingMessage(new Socket()))
  let calls = 0
  for (const range of ['bytes=-0','bytes=-000','bytes=5-3','']) {
    await assert.rejects(streamChatMedia(file,range,res,async () => {
      calls++
      return new Response()
    }),{status:416,code:'INVALID_RANGE'})
  }
  assert.equal(calls,0)
  for (const partial of ['bytes 8-5/4','bytes 2-4/4','bytes 3-5/10','bytes 2-3/10','bytes 2-4/9007199254740992']) {
    await assert.rejects(streamChatMedia(file,'bytes=2-4',res,async () =>
      new Response('abc',{status:206,headers:{'content-type':'video/mp4','content-range':partial,'content-length':'3'}})),
    {status:404,code:'MEDIA_UNAVAILABLE'})
  }
  assert.equal(res.headersSent,false)
})

test('waiting for the first private byte is bounded and cancellable on disconnect', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  for (const reason of ['timeout','disconnect']) {
    const res = new ServerResponse(new IncomingMessage(new Socket()))
    let cancelled = false, checked = false
    const body = new ReadableStream<Uint8Array>({cancel() { cancelled = true }})
    const pending = streamChatMedia({type:'image',url:'https://img.3654u.top/crm/message/demo.jpg'},undefined,res,
      async () => new Response(body,{headers:{'content-type':'image/jpeg','content-length':'100'}}),
      async () => { checked = true })
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(body.locked,true)
    if (reason === 'timeout') t.mock.timers.tick(15000)
    else res.emit('close')
    await assert.rejects(pending,{status:503,code:'MEDIA_UNAVAILABLE'})
    assert.equal(checked,false)
    assert.equal(cancelled,true)
    assert.equal(body.locked,false)
    assert.equal(res.headersSent,false)
  }
})

test('Flow lookup sends the verified email only, rejects ambiguity and fails closed', async t => {
  const original = process.env.FLOW_STUDIO_ORDERS_TOKEN
  t.after(() => {
    if (original === undefined) delete process.env.FLOW_STUDIO_ORDERS_TOKEN
    else process.env.FLOW_STUDIO_ORDERS_TOKEN = original
  })
  delete process.env.FLOW_STUDIO_ORDERS_TOKEN
  await assert.rejects(flowCrmId(user.email),{status:503})
  process.env.FLOW_STUDIO_ORDERS_TOKEN = 'a'.repeat(43)
  const lookup = (id: unknown, status = 200) => flowCrmId(user.email, async (url, options) => {
    assert.equal(url,'https://flow.365d4u.cn/api/integrations/storefront/crm-id')
    assert.equal(options?.method,'POST')
    assert.equal(options?.body, JSON.stringify({email:user.email}))
    assert.equal(options?.redirect,'error')
    assert.equal(new Headers(options?.headers).get('Authorization'),'Bearer '+'a'.repeat(43))
    return Response.json({crm_id:id},{status})
  })
  assert.equal(await lookup('84001'),'84001')
  assert.equal(await lookup(null),null)
  await assert.rejects(lookup(null,409),{code:'CHAT_ACCOUNT_CONFLICT'})
  await assert.rejects(lookup(null,401),{code:'CHAT_UNAVAILABLE'})
  for (const id of ['0', 42, undefined, '9223372036854775808']) await assert.rejects(lookup(id),{status:503})
  const lines: string[] = []
  t.mock.method(console,'warn',(line: string) => lines.push(line))
  const traced = (status: number) => traceChat({},'list',async () => {
    chatStep('flow_lookup')
    return lookup(null,status)
  })
  await assert.rejects(traced(403),{status:503,code:'CHAT_RETRY_LATER'})
  await assert.rejects(traced(503),{status:503,code:'CHAT_UNAVAILABLE'})
  await assert.rejects(traced(409),{status:409,code:'CHAT_ACCOUNT_CONFLICT'})
  await assert.rejects(traced(429),{status:429,code:'RATE_LIMITED',retryAfter:60})
  await assert.rejects(flowCrmId(user.email,async () => new Response(null,{status:429,headers:{'Retry-After':'8'}})),
    {status:429,retryAfter:8})
  assert.deepEqual(lines.map(line => JSON.parse(line).upstream_status),[403,503,409,429])
  assert.doesNotMatch(lines.join(''),/example|Bearer|aaaaaaa|flow\.365/)
})
