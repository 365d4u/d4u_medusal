import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sanitizeGa4PageLocation } from '../src/lib/tracking/ga4.ts'
import { trackPageView } from '../src/lib/tracking/events.ts'
import { evaluateLiveChatAutoProbe } from '../src/lib/live-chat/guards.ts'
import { GET } from '../src/app/account/api/chat-notice/[token]/route.ts'
import { POST } from '../src/app/account/api/chat-notice/otp/request/route.ts'
import { consumeChatFocus, readChatNotice, rememberChatFocus } from '../src/lib/chat-notice.ts'
import { fetchChatMessages, type LiveChatTokenManager } from '../src/lib/live-chat/client.ts'

const token = 'T'.repeat(43)
const host = 'https://www.365d4u.com'
const masked_email = 'a***@example.test'

test('notice BFF projects all four states and uses only the server session for identity',async t=>{
  process.env.MEDUSA_PUBLISHABLE_KEY = 'test'
  process.env.MEDUSA_BACKEND_URL = 'http://127.0.0.1:9000'
  let state: Record<string,unknown> = {}
  let loggedIn = false
  const mock = t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
    assert.equal(url,process.env.MEDUSA_BACKEND_URL+'/store/account/chat-notice/'+token)
    assert.equal(init.method,'GET')
    assert.equal(new Headers(init.headers).get('authorization'),loggedIn?'Bearer valid':null)
    return Response.json(state)
  })
  const run = (value=token)=>GET(new Request(host+'/account/api/chat-notice/'+value+'?customer_id=bogus',{
    headers:loggedIn?{cookie:'d4u_cust_at=valid'}:{},
  }),{params:Promise.resolve({token:value})})
  assert.deepEqual(await (await run('forged')).json(),{state:'invalid'})
  assert.equal(mock.mock.callCount(),0)
  for (state of [{state:'invalid'},{state:'unauthenticated',masked_email},{state:'wrong_account',masked_email},
    {state:'matched',automation_origin:'notice',message_id:'msg'}]) {
    loggedIn = ['wrong_account','matched'].includes(String(state.state))
    const response = await run()
    assert.equal(response.status,200)
    assert.match(response.headers.get('cache-control')!,/no-store/)
    assert.deepEqual(await response.json(),state)
  }
  state = {state:'wrong_account',masked_email,message_id:'msg'}
  assert.equal((await run()).status,503)
  assert.equal(mock.mock.callCount(),5)
})

test('landing GET never sends a code, cross-site POST fails and explicit POST forwards only the opaque token',async t=>{
  process.env.MEDUSA_PUBLISHABLE_KEY = 'test'
  process.env.MEDUSA_BACKEND_URL = 'http://127.0.0.1:9000'
  const mock = t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
    if (url.endsWith(token)) {
      assert.ok(!init.method || init.method==='GET')
      return Response.json({state:'unauthenticated',masked_email})
    }
    assert.equal(init.method,'POST')
    assert.equal(JSON.stringify({token}),init.body)
    return Response.json({ok:true})
  })
  assert.equal((await readChatNotice(token)).state,'unauthenticated')
  const send = (origin:string,extra={})=>POST(new Request(host+'/account/api/chat-notice/otp/request',{
    method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({token,...extra}),
  }))
  assert.equal((await send('https://evil.test')).status,403)
  assert.equal(mock.mock.callCount(),1)
  assert.equal((await send(host,{email:'other@example.test'})).status,400)
  assert.equal((await send(host)).status,200)
  assert.equal(mock.mock.callCount(),2)
})

test('focus is short-lived and one-shot, context uses an independent event-time cursor',async t=>{
  const store = new Map<string,string>()
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
    getItem:(k:string)=>store.get(k),removeItem:(k:string)=>store.delete(k),setItem:(k:string,v:string)=>store.set(k,v),
  }})
  t.after(()=>{Reflect.deleteProperty(globalThis,'sessionStorage')})
  rememberChatFocus('msg_1')
  assert.equal(consumeChatFocus(),'msg_1')
  assert.equal(consumeChatFocus(),null)
  rememberChatFocus('unsafe"]')
  assert.equal(consumeChatFocus(),null)
  rememberChatFocus('old')
  const now = Date.now()
  t.mock.method(Date,'now',()=>now+61000)
  assert.equal(consumeChatFocus(),null)
  const requests:string[] = []
  const manager = {fetchAuthorized:async (path:string)=>{
    requests.push(path)
    return Response.json({messages:[],hasMore:false,target_found:false})
  }} as unknown as LiveChatTokenManager
  await fetchChatMessages(manager,{aroundMessageId:'msg_1'})
  await fetchChatMessages(manager,{newerThanSeq:'42'})
  assert.deepEqual(requests,['/messages?around_message_id=msg_1','/messages?newer_than_seq=42'])
})

test('notice pages suppress automatic chat probes and protect the token from analytics',()=>{
  const pathname = '/account/messages/notice/'+token
  assert.equal(evaluateLiveChatAutoProbe({pathname,sessionVersion:1,hasAuthHint:true,availability:'idle',lastProbedKey:null}).action,'skip')
  assert.equal(trackPageView({pathname}),null)
  assert.equal(sanitizeGa4PageLocation(pathname).page_path,'/account/messages/notice/[redacted]')
})
