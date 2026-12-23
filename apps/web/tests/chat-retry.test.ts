import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchChatHistory } from '../src/lib/account-api.ts'
import { chatProxy } from '../src/lib/chat-proxy.ts'
import { ChatReadError, readChatWithRetry } from '../src/lib/chat-retry.ts'
import { StoreApiError } from '../src/lib/store-api.ts'

const empty = { threads: [], selected: null, messages: [], earlier: null }
const path = '/account/api/chat-history'
const origin = 'https://www.365d4u.com'
const env = { MEDUSA_BACKEND_URL: 'http://medusa.internal:9000', MEDUSA_PUBLISHABLE_KEY: 'pk_test_only' }
const signal = () => new AbortController().signal

test('a lost connection and a transient gateway response retry the same GET with one reference', async t => {
  const calls: Headers[] = []
  const retries: number[] = []
  const warnings: unknown[] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => warnings.push(args))
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, path + '?thread=private_thread&earlier=private_cursor')
    assert.equal(init.method, 'GET')
    assert.equal(init.cache, 'no-store')
    calls.push(new Headers(init.headers))
    if (calls.length === 1) throw new TypeError('private_network_detail')
    if (calls.length === 2) return new Response('private_gateway_detail', { status: 502 })
    return Response.json(empty)
  })
  assert.deepEqual(await fetchChatHistory('private_thread', 'private_cursor', signal(), n => retries.push(n)), empty)
  assert.deepEqual(retries, [1, 2])
  assert.deepEqual(calls.map(h => h.get('x-chat-attempt')), ['1', '2', '3'])
  const ids = calls.map(h => h.get('x-chat-request-id'))
  assert.equal(new Set(ids).size, 1)
  assert.match(ids[0]!, /^[a-f0-9]{16}$/)
  assert.equal(warnings.length, 2)
  assert.doesNotMatch(JSON.stringify(warnings), /private_/)
})

test('validation, session failures, conflicts, configuration errors and long cooldowns stop immediately', async t => {
  t.mock.method(console, 'warn', () => {})
  for (const [status, code, seconds] of [
    [400, 'INVALID_INPUT'], [401, 'AUTH_REQUIRED'], [403, 'CHAT_VERIFICATION_REQUIRED'],
    [404, 'CHAT_UNAVAILABLE'], [409, 'CHAT_ACCOUNT_CONFLICT'], [429, 'RATE_LIMITED'],
    [429, 'RATE_LIMITED', 60], [503, 'CHAT_UNAVAILABLE', 45], [503, 'CHAT_RETRY_LATER'],
    [503, 'BFF_CONFIG_UNAVAILABLE'],
  ] as const) {
    let attempts = 0
    await assert.rejects(readChatWithRetry(signal(), async () => {
      attempts++
      throw new StoreApiError(status, code, 'private', undefined, seconds)
    }), { status, code })
    assert.equal(attempts, 1, code)
  }
})

test('the browser waits for the full Retry-After period before another read', async t => {
  t.mock.method(console, 'warn', () => {})
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let attempts = 0
  const waiting = Promise.withResolvers<void>()
  t.mock.method(globalThis, 'fetch', async () => ++attempts === 1
    ? Response.json({code: 'RATE_LIMITED'}, { status: 429, headers: { 'Retry-After': '3' } })
    : Response.json(empty))
  const read = fetchChatHistory(null, null, signal(), () => waiting.resolve())
  await waiting.promise
  t.mock.timers.tick(2999)
  await Promise.resolve()
  assert.equal(attempts, 1)
  t.mock.timers.tick(1)
  assert.deepEqual(await read, empty)
  assert.equal(attempts, 2)
})

test('leaving the page cancels the backoff and any pending fetch', async t => {
  t.mock.method(console, 'warn', () => {})
  const controller = new AbortController()
  let attempts = 0
  await assert.rejects(readChatWithRetry(controller.signal, async () => {
    attempts++
    throw new TypeError('offline')
  }, () => controller.abort()), { name: 'AbortError' })
  assert.equal(attempts, 1)
  const active = new AbortController()
  const read = readChatWithRetry(active.signal, s => new Promise((_, reject) => {
    s.addEventListener('abort', () => reject(s.reason))
  }))
  active.abort()
  await assert.rejects(read, { name: 'AbortError' })
})

test('two hanging reads share a 26 second budget and leave no timers or further attempts', async t => {
  t.mock.method(console, 'warn', () => {})
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let calls = 0
  const read = readChatWithRetry(signal(), s => new Promise((_, reject) => {
    calls++
    s.addEventListener('abort', () => reject(s.reason))
  }))
  t.mock.timers.tick(14_000)
  await Promise.resolve()
  t.mock.timers.tick(600)
  await Promise.resolve()
  assert.equal(calls, 2)
  t.mock.timers.tick(11_400)
  await assert.rejects(read, error => error instanceof ChatReadError && error.code === 'TIMEOUT' && error.transient)
  assert.equal(calls, 2)
})

test('customer history only returns labels verified for the selected business channel', async () => {
  const row = { key:'i'.repeat(43),channel:'instagram',last_at:'2026-01-01T12:00:00Z' }
  const other = { ...row, key:'w'.repeat(43),channel:'whatsapp' }
  const unknown = { ...row, key:'x'.repeat(43),channel:'facebook' }
  const result = await chatProxy(new Request(origin + path), {
    method:'GET', upstreamPath:'/store/account/chat-history', env,
    authContext:{ accessToken:'test', refreshToken:null, deviceId:null,
      didRefresh:false, sessionCleared:false, setCookies:[] },
    fetchImpl:async () => Response.json({
      ...empty, selected:row.key, threads:[
        { ...row, instagram_handle:'custom365d', account_label:'support@custom365d.com', account_id:5 },
        { ...other, instagram_handle:'custom365d', account_label:'+1 (617) 309-7891' },
        { ...unknown, account_label:'unverified', avatar_url:'https://private.example.test/agent.jpg' },
      ],
    }),
  })
  assert.equal(result.status,200)
  assert.deepEqual(result.body.threads,[
    { ...row, instagram_handle:'custom365d' },
    { ...other, instagram_handle:null, account_label:'+1 (617) 309-7891' },
    { ...unknown, instagram_handle:null },
  ])
})

test('the chat proxy correlates failures and recovery, discarding untrusted identifiers and private data', async t => {
  const lines: string[] = []
  t.mock.method(console, 'warn', (line: string) => lines.push(line))
  t.mock.method(console, 'info', (line: string) => lines.push(line))
  const calls: Headers[] = []
  const request = (id: string, attempt: string) => chatProxy(new Request(origin + path + '?thread=private_thread', {
    headers: { 'x-chat-request-id': id, 'x-chat-attempt': attempt },
  }), {
    method: 'GET', upstreamPath: '/store/account/chat-history?thread=private_thread', env,
    authContext: { accessToken: 'private_token', refreshToken: null, deviceId: null,
      didRefresh: false, sessionCleared: false, setCookies: [] },
    fetchImpl: async (_, init) => {
      calls.push(new Headers(init?.headers))
      if (calls.length === 1) throw new Error('private_network_error')
      if (calls.length === 2) return Response.json({ code: 'CHAT_UNAVAILABLE' }, { status: 503 })
      if (calls.length === 3) return Response.json(empty)
      return new Response('private_invalid_response')
    },
  })
  const id = '01234567abcdef89'
  assert.equal((await request(id, '1')).status, 503)
  assert.equal((await request(id, '2')).status, 503)
  assert.equal((await request(id, '3')).status, 200)
  assert.equal((await request('private_email@example.test', '99')).status, 502)
  const events = lines.map(line => JSON.parse(line))
  assert.deepEqual(events.map(e => e.step), ['proxy_connection', 'upstream_response', 'recovered', 'proxy_response'])
  assert.deepEqual(events.map(e => e.attempt), [1, 2, 3, 1])
  for (const [i, event] of events.entries()) {
    assert.equal(event.event, 'chat_proxy')
    assert.equal(event.request_id, calls[i].get('x-chat-request-id'))
    assert.equal(String(event.attempt), calls[i].get('x-chat-attempt'))
    if (i < 3) assert.equal(event.request_id, id)
    else assert.match(event.request_id, /^[a-f0-9]{16}$/)
  }
  assert.doesNotMatch(lines.join(''), /private_|example|pk_test/)
})
