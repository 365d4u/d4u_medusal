import assert from 'node:assert/strict'
import { test } from 'node:test'
import { POST as session } from '../src/app/account/api/chat-session/route.ts'
import { POST } from '../src/app/api/account/chat-session/route.ts'

test('chat-session requires same-origin JSON and customer cookies', async () => {
  const request = (origin:string) => new Request('https://www.365d4u.com/api/account/chat-session',{
    method:'POST',headers:{origin,'content-type':'application/json'},body:'{}',
  })
  assert.equal((await POST(request('https://other.test'))).status,403)
  const redirect = await POST(request('https://www.365d4u.com'))
  assert.equal(redirect.status,307)
  assert.equal(redirect.headers.get('location'),'/account/api/chat-session')
  process.env.MEDUSA_PUBLISHABLE_KEY='local-test'
  const result = await session(request('https://www.365d4u.com'))
  assert.equal(result.status,401)
  assert.match(result.headers.get('cache-control') ?? '',/no-store/)
})

test('a customer gets only the chat JWT and cannot forward an arbitrary customer identity',async t=>{
  process.env.MEDUSA_PUBLISHABLE_KEY='local-test'
  process.env.MEDUSA_BACKEND_URL='http://127.0.0.1:9000'
  const body = {token:'short-chat-token',enabled:true,expires_at:'2026-12-25T10:00:00Z',chat_api_base_url:'https://chat.example.test'}
  t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
    assert.equal(url,'http://127.0.0.1:9000/store/account/chat-session')
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer account-token')
    assert.equal(init.body,'{}')
    return Response.json({...body,access_token:'never-return',refresh_token:'never-return'})
  })
  const response = await session(new Request('https://www.365d4u.com/account/api/chat-session',{
    method:'POST',headers:{origin:'https://www.365d4u.com','content-type':'application/json',cookie:'d4u_cust_at=account-token'},
    body:JSON.stringify({medusa_customer_id:'another-customer'}),
  }))
  assert.equal(response.status,200)
  assert.deepEqual(await response.json(),body)
})
