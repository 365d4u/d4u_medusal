import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'
import * as auth from '../src/lib/bff-auth.ts'
import { isStandaloneAuthPath } from '../src/lib/login-showcase.ts'
import { component, find } from './cart-component.ts'

test('login OTP POST schedules a 20s upstream deadline and preserves the delivery error', async t => {
  const source = readFileSync(new URL('../src/app/account/api/auth/otp/request/route.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const route = {} as { POST(request: Request): Promise<Response> }
  const origin = 'https://shop.test'
  const env = { APP_ORIGIN: origin, MEDUSA_BACKEND_URL: 'https://backend.test', MEDUSA_PUBLISHABLE_KEY: 'pk_test' }
  const payload = { email: 'login@example.test', purpose: 'login' }
  const failure = { code: 'EMAIL_DELIVERY_UNAVAILABLE' }
  const fetchImpl: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://backend.test/store/account/auth/otp/request')
    assert.equal(init?.method, 'POST')
    assert.deepEqual(JSON.parse(String(init.body)), payload)
    assert.ok(init.signal)
    t.mock.timers.tick(19_999)
    assert.equal(init.signal.aborted, false)
    t.mock.timers.tick(1)
    assert.equal(init.signal.aborted, true)
    throw init.signal.reason
  }
  let upstream = fetchImpl
  new Function('require', 'exports', outputText)(() => ({
    ...auth,
    handlePublicAuthForward: (req: Request, path: string, fields: string[], options: auth.BffRuntimeOptions) =>
      auth.handlePublicAuthForward(req, path, fields, { ...options, env, fetchImpl: upstream }),
  }), route)
  const request = () => new Request(origin + '/account/api/auth/otp/request', {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const expired = await route.POST(request())
  assert.equal(expired.status, 504)
  assert.equal((await expired.json()).code, 'UPSTREAM_TIMEOUT')
  upstream = async () => Response.json(failure, { status: 503 })
  const rejected = await route.POST(request())
  assert.equal(rejected.status, 503)
  assert.deepEqual(await rejected.json(), failure)
  assert.equal(auth.SYNC_OTP_UPSTREAM_TIMEOUT_MS, 12_000)
  assert.equal(auth.UPSTREAM_FETCH_TIMEOUT_MS, 8_000)
})

test('StorefrontChrome leaves login and reset controls clear of Official update across navigation', t => {
  let pathname = '/'
  const render = component(t, 'layout/StorefrontChrome', {
    'next/navigation': { usePathname: () => pathname },
    '@/lib/login-showcase': { isStandaloneAuthPath },
    '@/lib/tracking': { isSensitivePrivacyRoute: () => false },
    '@/components/storefront/StatementVideo': { StatementVideo: 'StatementVideo' },
  })
  for (const path of ['/', '/account/login', '/account/login/', '/account/reset-password', '/account/reset-password/', '/product/ring']) {
    pathname = path
    const tree = render({ children: 'form' })
    assert.equal(!!find(tree, node => node.type === 'StatementVideo'), !path.startsWith('/account/'), path)
  }
})
