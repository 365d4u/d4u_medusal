import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleGuestDeposit } from '../src/lib/guest-deposit-bff.ts'
import { areSelfServeAttemptSnapshotsEqual, createSelfServeDepositCheckout } from '../src/lib/self-serve-deposit.ts'

const origin = 'https://www.365d4u.com'
const env = { NODE_ENV: 'production', APP_ORIGIN: origin, MEDUSA_PUBLISHABLE_KEY: 'pk_472',
  MEDUSA_BACKEND_URL: 'https://medusa.test' }
const endpoint = '/pay/api/self-serve-deposit'
const input = { product_id: 'ring', idempotency_key: 'retry', email: ' Guest@Example.Test ', notes: '  Plain   ' }
const card_token = 'k'.repeat(43)
const receipt = { card_token, pay_path: '/pay/' + card_token, card_id: 'new_card', draft_id: 'new_draft' }

function request(fields = {}, headers = {}) {
  return new Request(origin + endpoint, { method: 'POST', body: JSON.stringify({ ...input, ...fields }),
    headers: { origin, 'content-type': 'application/json', ...headers } })
}

test('guest deposits enforce same origin, JSON, 8 KiB, email, strict keys and matching idempotency values before proxying', async () => {
  let calls = 0
  const fetchImpl = async () => { calls++; return Response.json(receipt) }
  for (const [req, status] of [
    [request({}, { origin: 'https://elsewhere.test' }), 403],
    [request({}, { 'content-type': 'text/plain' }), 415],
    [request({ notes: '€'.repeat(3000) }), 413],
    [request({ email: 'malformed' }), 400],
    [request({}, { 'idempotency-key': 'different' }), 400],
    ...['customer_id', 'amount_cents', 'order_id', 'card_token', 'session', 'has_account'].map(
      field => [request({ [field]: 'x' }), 400] as const),
  ] as const) {
    const response = await handleGuestDeposit(req, { env, fetchImpl })
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  }
  assert.equal(calls, 0)
})

test('a private, path-scoped credential binds retries to one browser and no account data crosses the guest boundary', async () => {
  const sessions: string[] = []
  const fetchImpl: typeof fetch = async (url, init) => {
    assert.equal(url, env.MEDUSA_BACKEND_URL + '/store/guest-deposits')
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('authorization'), null)
    assert.equal(headers.get('cookie'), null)
    assert.equal(headers.get('origin'), null)
    assert.equal(headers.get('idempotency-key'), input.idempotency_key)
    assert.equal(headers.get('x-publishable-api-key'), env.MEDUSA_PUBLISHABLE_KEY)
    const session = headers.get('x-d4u-deposit-session')!
    assert.match(session, /^[\w-]{43}$/)
    assert.notEqual(session, 'x'.repeat(43))
    sessions.push(session)
    assert.deepEqual(JSON.parse(String(init?.body)), { ...input, email: 'guest@example.test', notes: 'Plain' })
    return Response.json({ ...receipt, email: input.email, has_account: true, addresses: ['private'] },
      { status: 201, headers: { 'set-cookie': 'untrusted=1' } })
  }
  const headers = { 'x-d4u-deposit-session': 'x'.repeat(43), authorization: 'Bearer member', cookie: 'd4u_cust_at=private' }
  const result = await handleGuestDeposit(request({}, headers), { env, fetchImpl })
  assert.equal(result.status, 201)
  assert.deepEqual(await result.json(), receipt)
  const cookie = result.headers.get('set-cookie')!
  assert.equal(cookie, `d4u_guest_deposit=${sessions[0]}; Path=${endpoint}; Max-Age=86400; HttpOnly; SameSite=Lax; Secure`)
  await handleGuestDeposit(request({}, { cookie: cookie.split(';')[0] }), { env, fetchImpl })
  await handleGuestDeposit(request(), { env, fetchImpl })
  assert.equal(sessions.length, 3)
  assert.equal(sessions[0], sessions[1])
  assert.notEqual(sessions[0], sessions[2])
})

test('throttled or interrupted retries retain the browser cookie and never reflect private error details or unsafe links', async () => {
  const denied = await handleGuestDeposit(request(), { env,
    fetchImpl: async () => Response.json({ code: 'RATE_LIMITED', email: input.email }, { status: 429, headers: { 'Retry-After': '42' } }) })
  assert.equal(denied.status, 429)
  assert.equal(denied.headers.get('retry-after'), '42')
  assert.deepEqual(await denied.json(), { code: 'RATE_LIMITED' })
  for (const fetchImpl of [
    async () => { throw Error('connection failed') },
    async () => Response.json({ ...receipt, pay_path: 'https://elsewhere.test' }, { status: 201 }),
  ]) {
    const response = await handleGuestDeposit(request(), { env, fetchImpl })
    assert.equal(response.status, 502)
    assert.ok(response.headers.get('set-cookie'))
    assert.deepEqual(await response.json(), { code: 'DEPOSIT_UNAVAILABLE' })
  }
})

test('the guest client chooses the guest endpoint and rotates attempts on contact changes', async () => {
  const snapshot = { productId: 'ring', guestEmail: 'guest@example.test', sanitizedBrief: {} }
  assert.equal(areSelfServeAttemptSnapshotsEqual(snapshot, { ...snapshot, guestEmail: 'new@example.test' }), false)
  assert.equal(areSelfServeAttemptSnapshotsEqual(snapshot, { ...snapshot, guestEmail: undefined }), false)
  await createSelfServeDepositCheckout({ productId: 'ring', idempotencyKey: 'retry', guestEmail: input.email }, {
    fetchImpl: async (url, init) => {
      assert.equal(url, endpoint)
      assert.equal(init?.credentials, 'same-origin')
      assert.equal(JSON.parse(String(init?.body)).email, 'guest@example.test')
      return Response.json(receipt, { status: 201 })
    },
  })
})
