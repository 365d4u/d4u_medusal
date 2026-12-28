import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { POST } from '../src/api/store/guest-deposits/route'
import { AmbiguousCustomerEmail } from '../src/adapters/medusa-customization-acl'
import { assertGuestDepositRequest } from '../src/shared/contracts'

test('guest input is limited to a normalized mailbox, product, attempt key and optional plain text', () => {
  const input = { email: '  New@Example.TEST ', product_id: 'ring', notes: '  Hi ', idempotency_key: 'one' }
  assert.deepEqual(assertGuestDepositRequest(input), { ...input, email: 'new@example.test', notes: 'Hi' })
  for (const field of ['customer_id','draft_id','order_no','amount','price','currency_code','actor','session'])
    assert.throws(() => assertGuestDepositRequest({ ...input, [field]: 'forged' }))
  assert.throws(() => assertGuestDepositRequest(input,'different'))
  assert.throws(() => assertGuestDepositRequest({ ...input, email: 'a@example.test,b@example.test' }))
})

const credential = () => randomBytes(32).toString('base64url')

test('each guest limit rejects before customer resolution, and ambiguity never returns identity details', async () => {
  let calls = 0
  const submit = async (ip: string, email: string, session: string) => {
    const req = {
      get: (header: string) => header === 'x-d4u-deposit-session' ? session : undefined,
      body: { email, product_id: 'ring', idempotency_key: 'test' },
      socket: { remoteAddress: ip },
      headers: { 'x-forwarded-for': '198.51.100.' + calls },
      scope: { resolve: () => ({ transaction: () => { calls++; throw new AmbiguousCustomerEmail() } }) },
    }
    const headers: Record<string,string> = {}
    let status = 0
    let data: unknown
    const res = {
      setHeader(key: string, value: string) { headers[key] = value },
      status(value: number) { status = value; return this },
      json(body: unknown) { data = body },
    }
    await POST(req as never, res as never)
    if (status === 429) {
      assert.ok(Number(headers['Retry-After']) > 0)
      assert.deepEqual(data, { code: 'RATE_LIMITED' })
    } else assert.deepEqual(data, { code: 'DEPOSIT_UNAVAILABLE' })
    return status
  }
  const retry = credential()
  for (let i = 0; i < 35; i++)
    assert.equal(await submit('192.0.2.4', 'retry@example.test', retry), 503)
  for (let i = 0; i < 9; i++)
    assert.equal(await submit('192.0.2.4', 'retry@example.test', credential()), 503)
  assert.equal(await submit('192.0.2.4', 'retry@example.test', credential()), 429)
  assert.equal(await submit('192.0.2.4', 'retry@example.test', retry), 503)
  const browser = credential()
  for (const [max, run] of [
    [10, (i: number) => submit('192.0.2.1', i % 2 ? 'SAME@example.test' : 'same@example.test', credential())],
    [12, (i: number) => submit('192.0.2.2', 'browser' + i + '@example.test', browser)],
    [30, (i: number) => submit('192.0.2.3', 'ip' + i + '@example.test', credential())],
  ] as const) {
    const before = calls
    for (let i = 0; i < max; i++) assert.equal(await run(i), 503)
    assert.equal(await run(max), 429)
    assert.equal(calls - before, max)
  }
})
