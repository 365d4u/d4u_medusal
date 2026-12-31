import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  handleLegacyHealthCheck,
  handleLegacyInvoiceThankYou,
  handleLegacyPaymentReturn,
} from '../src/lib/legacy-storefront-compat.ts'
import { handleLegacyInvoiceRedirect } from '../src/lib/invoice-bff.ts'

const WEB_ROOT = join(import.meta.dirname, '..')
const REPO_ROOT = join(WEB_ROOT, '..', '..')
const TOKEN = 'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-'
const SHORT_TOKEN = 'irt_4abp.1893456000.dlltXvAz9fcGwy6rU7fxZTE-'
const ENV = {
  NODE_ENV: 'production',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9055',
  APP_ORIGIN: 'https://www.365d4u.com',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_123',
}

describe('Step 1A: apps/web takeover of legacy :8100 routes', () => {
  describe('/health compatibility handler', () => {
    it('returns 200 JSON matching legacy :8100 shape when backend is healthy', async () => {
      const seen: string[] = []
      const res = await handleLegacyHealthCheck({
        env: { MEDUSA_BACKEND_URL: 'http://127.0.0.1:9055/' },
        fetchImpl: async (url) => {
          seen.push(String(url))
          return new Response('OK', { status: 200 })
        },
      })
      assert.deepEqual(seen, ['http://127.0.0.1:9055/health'])
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow')
      assert.deepEqual(await res.json(), { storefront: 'ok', backend: 'ok' })
    })

    it('returns 503 JSON when backend returns non-200 or rejects', async () => {
      const down = await handleLegacyHealthCheck({
        env: ENV,
        fetchImpl: async () => new Response('down', { status: 503 }),
      })
      assert.equal(down.status, 503)
      assert.deepEqual(await down.json(), { storefront: 'ok', backend: 'unavailable' })

      const err = await handleLegacyHealthCheck({
        env: ENV,
        fetchImpl: async () => {
          throw new Error('ECONNREFUSED')
        },
      })
      assert.equal(err.status, 503)
      assert.deepEqual(await err.json(), { storefront: 'ok', backend: 'unavailable' })
    })

    it('supports HEAD without a response body', async () => {
      const res = await handleLegacyHealthCheck({
        env: ENV,
        headOnly: true,
        fetchImpl: async () => new Response('OK', { status: 200 }),
      })
      assert.equal(res.status, 200)
      assert.equal(await res.text(), '')
    })
  })

  describe('/payment/return legacy gateway return compatibility handler', () => {
    it('redirects bare GET and POST /payment/return/ to /checkout/return via private 303', () => {
      for (const method of ['GET', 'POST'] as const) {
        const res = handleLegacyPaymentReturn(
          new Request('https://www.365d4u.com/payment/return/?evil=1&redirect=//bad.test', {
            method,
            ...(method === 'POST' ? { body: 'payment_status=1&response=forged' } : {}),
          })
        )
        assert.equal(res.status, 303)
        assert.equal(res.headers.get('location'), '/checkout/return')
        assert.equal(res.headers.get('cache-control'), 'private, no-store')
        assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
        assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow')
      }
    })

    it('preserves safe PayPal return tokens for cart checkout and strips untrusted params', () => {
      const res = handleLegacyPaymentReturn(
        new Request(
          'https://www.365d4u.com/payment/return/?token=EC_TOKEN_123&PayerID=PAYER_999&status=paid&redirect=//evil.test'
        )
      )
      assert.equal(res.status, 303)
      assert.equal(res.headers.get('location'), '/checkout/return?token=EC_TOKEN_123&PayerID=PAYER_999')
    })

    it('routes unified return parameters to /pay/return with opaque reference only', () => {
      const rt = 'urt_' + 'a'.repeat(43)
      const res = handleLegacyPaymentReturn(
        new Request(
          `https://www.365d4u.com/payment/return/?target=unified&rt=${rt}&intent_id=upi_abc123&status=paid&redirect=//evil.test`,
          { method: 'POST', body: 'status=paid' }
        )
      )
      assert.equal(res.status, 303)
      assert.equal(res.headers.get('location'), `/pay/return?target=unified&rt=${rt}&intent_id=upi_abc123`)
    })
  })

  describe('/payit/[number]/[key]/thank-you receipt redirect compatibility handler', () => {
    it('redirects verified wc_order_*, mo_*, 64-hex, and irt_* keys to /pay/<token>/thank-you', async () => {
      for (const [key, expectedLocation] of [
        ['wc_order_F2ab7F2ab71Zz', `/pay/${TOKEN}/thank-you`],
        ['mo_1a2b3c4', `/pay/${TOKEN}/thank-you`],
        ['a'.repeat(64), `/pay/${TOKEN}/thank-you`],
        [SHORT_TOKEN, `/pay/${SHORT_TOKEN}/thank-you`],
      ] as const) {
        const calls: string[] = []
        const res = await handleLegacyInvoiceThankYou(
          { number: '200005', key },
          {
            env: ENV,
            unified: true,
            fetchImpl: async (url, init) => {
              calls.push(String(url))
              assert.equal(String(url), 'http://127.0.0.1:9055/store/payments/resolve')
              assert.deepEqual(JSON.parse(String(init?.body)), {
                version: 1,
                target: { kind: 'legacy_invoice', number: '200005', key },
              })
              return Response.json({
                display_ref: '200005',
                invoice: { payment_path: `/pay/${TOKEN}` },
              })
            },
          }
        )
        assert.equal(calls.length, 1)
        assert.equal(res.status, 302)
        assert.equal(res.headers.get('location'), expectedLocation)
        assert.equal(res.headers.get('cache-control'), 'private, no-store')
        assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
        assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow')
      }
    })

    it('returns private 404 without redirecting or echoing invalid keys', async () => {
      let called = false
      const res = await handleLegacyInvoiceThankYou(
        { number: '200005', key: 'bad_key_secret' },
        {
          env: ENV,
          unified: true,
          fetchImpl: async () => {
            called = true
            return Response.json({})
          },
        }
      )
      assert.equal(called, false)
      assert.equal(res.status, 404)
      assert.equal(res.headers.get('location'), null)
      assert.equal(res.headers.get('cache-control'), 'private, no-store')
      assert.doesNotMatch(await res.text(), /bad_key_secret/)
    })

    it('resolves legacy /checkout/order-pay redirects in unified mode cleanly', async () => {
      const res = await handleLegacyInvoiceRedirect(
        new Request('https://www.365d4u.com/checkout/order-pay/200005/?pay_for_order=true&key=wc_order_F2ab7F2ab71Zz'),
        { number: '200005', key: 'wc_order_F2ab7F2ab71Zz' },
        {
          env: ENV,
          unified: true,
          fetchImpl: async (url, init) => {
            assert.equal(String(url), 'http://127.0.0.1:9055/store/payments/resolve')
            assert.deepEqual(JSON.parse(String(init?.body)).target, {
              kind: 'legacy_invoice',
              number: '200005',
              key: 'wc_order_F2ab7F2ab71Zz',
            })
            return Response.json({ invoice: { payment_path: `/pay/${TOKEN}` } })
          },
        }
      )
      assert.equal(res.status, 302)
      assert.equal(res.headers.get('location'), `/pay/${TOKEN}`)
    })
  })

  describe('Routing & proxy configuration invariants', () => {
    it('guards trailing slashes for /payit/.../thank-you/ and /payment/return/ in invoice-routes.mjs', () => {
      const routesSrc = readFileSync(join(WEB_ROOT, 'src/invoice-routes.mjs'), 'utf8')
      assert.ok(routesSrc.includes("'/payit/[^/]+/[^/]+/thank-you/$'"))
      assert.ok(routesSrc.includes("'/payment/return/$'"))

      const nextConfigSrc = readFileSync(join(WEB_ROOT, 'next.config.ts'), 'utf8')
      assert.ok(nextConfigSrc.includes("source: '/payment/return'"))
      assert.ok(nextConfigSrc.includes("source: '/payment/return/:path*'"))

      const orderPayRoute = readFileSync(
        join(WEB_ROOT, 'src/app/checkout/order-pay/[number]/route.ts'),
        'utf8'
      )
      assert.ok(orderPayRoute.includes('unifiedInvoiceEnabled()'))
    })

    it('removes all :8100 upstreams and retired /invoices redirects from madmin.365d4u.com.conf while preserving preview bridges', () => {
      const madmin = readFileSync(join(REPO_ROOT, 'deploy/domains/madmin.365d4u.com.conf'), 'utf8')
      assert.equal(madmin.includes('127.0.0.1:8100'), false)
      assert.equal(madmin.includes('location = /app/invoices'), false)
      assert.equal(madmin.includes('location = /invoices'), false)
      assert.equal(madmin.includes('location ^~ /invoices/'), false)
      assert.equal(madmin.includes('/invoices/new'), false)
      assert.ok(madmin.includes('location ^~ /app/preview/landing/'))
      assert.ok(madmin.includes('location ^~ /app/preview/category/'))
      assert.ok(madmin.includes('location = /app/api/auth/login'))
      assert.ok(madmin.includes('location ^~ /app/'))
      assert.ok(madmin.includes('location / { return 404; }'))
    })
  })
})
