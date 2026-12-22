import assert from 'node:assert/strict'
import test from 'node:test'
import { GET } from '../../src/app/api/auth/iam-config/route.ts'
import { getPublicIamConfig } from '../../src/lib/bff/iam-config.ts'

const valid = { enabled: true, console_iam_enabled: true, password_login_enabled: false }

test('Login takes only public IAM fields and never caches the available methods', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ...valid, start_path: '//other.example', private_field: 'omit' })
  )
  const config = await getPublicIamConfig()
  assert.ok(config)
  assert.equal(config.console_iam_enabled, true)
  assert.equal(config.password_login_enabled, false)
  assert.equal(config.start_path, '/auth/staff/iam/start')
  assert.ok(!('private_field' in config))
  const options = upstream.mock.calls[0].arguments[1] as RequestInit
  assert.equal(options.cache, 'no-store')
  assert.ok(options.signal instanceof AbortSignal)
  const response = await GET()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(await response.json(), config)
  assert.equal(upstream.mock.calls.length, 2)
})

test('A timed-out IAM lookup fails closed and allows retry', async t => {
  const expired = AbortSignal.abort(new DOMException('Timed out', 'TimeoutError'))
  const timeout = t.mock.method(AbortSignal, 'timeout', () => expired)
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    options.signal?.throwIfAborted()
    return Response.json(valid)
  })
  assert.equal(await getPublicIamConfig(), null)
  assert.equal(timeout.mock.calls[0].arguments[0], 4000)
  timeout.mock.restore()
  assert.equal((await getPublicIamConfig())?.console_iam_enabled, true)
})

test('Unavailable, malformed or incomplete IAM config never enables password or IAM login', async t => {
  let body = ''
  t.mock.method(globalThis, 'fetch', async () => new Response(body))
  for (body of [
    '<html>error</html>',
    '',
    JSON.stringify({ enabled: true, password_login_enabled: true }),
    JSON.stringify({ ...valid, config_unavailable: true }),
    JSON.stringify({ ...valid, console_iam_enabled: 'true' }),
  ]) {
    assert.equal(await getPublicIamConfig(), null)
    const response = await GET()
    assert.equal(response.status, 503)
    const config = await response.json()
    assert.equal(config.config_unavailable, true)
    assert.equal(config.console_iam_enabled, false)
    assert.equal(config.password_login_enabled, false)
  }
})
