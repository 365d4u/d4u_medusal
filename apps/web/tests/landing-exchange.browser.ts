// Run against a local Admin production build with NEXT_PUBLIC_BASE_PATH=/app.
// See docs/production-deployment.md. All public URLs are intercepted.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium, webkit } from 'playwright'
import { handleLandingPreviewExchangePost } from '../src/lib/landing-preview-bff.ts'

const admin = 'https://madmin.365d4u.com'
const bridge = admin + '/app/preview/landing/draft'
const exchange = 'https://www.365d4u.com/preview/landing/api/exchange'
const local = 'http://127.0.0.1:39123'
const code = 'C'.repeat(43)

for (const engine of [chromium, webkit]) {
  test(`${engine.name()} landing form preserves the admin origin behind the proxy`, async () => {
    const browser = await engine.launch()
    try {
      for (const policy of ['no-referrer', 'strict-origin', 'strict-origin, no-referrer']) {
        const page = await browser.newPage()
        await page.route('**/*', async route => {
          const url = new URL(route.request().url())
          if (url.href === exchange) return route.fulfill({ body: 'intercepted' })
          if (url.origin !== admin) return route.abort()
          if (url.pathname === '/app/api/landing-preview/handoff') {
            return route.fulfill({ json: { code, exchange_url: exchange } })
          }
          if (url.href === bridge && policy === 'no-referrer') {
            // Control: reproduce the original failure without the bridge meta tag.
            return route.fulfill({
              contentType: 'text/html',
              headers: { 'Referrer-Policy': policy },
              body: `<form method="POST" action="${exchange}"><input name="code" value="${code}"></form><script>document.forms[0].submit()</script>`,
            })
          }
          const response = await page.request.get(local + url.pathname, {
            headers: { cookie: 'd4u_console_iam_sid=test' },
            maxRedirects: 0,
          })
          if (url.href !== bridge) return route.fulfill({ response })
          assert.equal(response.headers()['referrer-policy'], 'strict-origin')
          return route.fulfill({ response, headers: { ...response.headers(), 'referrer-policy': policy } })
        })
        const [post] = await Promise.all([
          page.waitForRequest(exchange, { timeout: 10000 }),
          page.goto(bridge, { waitUntil: 'commit' }),
        ])
        const blocked = policy === 'no-referrer'
        assert.equal(post.method(), 'POST')
        assert.equal(post.headers().origin, blocked ? 'null' : admin)
        assert.equal(post.headers().referer, blocked ? undefined : admin + '/')
        assert.equal(post.postData(), 'code=' + code)
        const result = await handleLandingPreviewExchangePost(new Request(exchange, {
          method: 'POST', headers: post.headers(), body: post.postData(),
        }), {
          env: {
            NODE_ENV: 'production', ADMIN_CONSOLE_URL: admin + '/app',
            MEDUSA_BACKEND_URL: 'https://api.365d4u.com', MEDUSA_PUBLISHABLE_KEY: 'pk_test',
            LANDING_PREVIEW_INTERNAL_SECRET: 'test',
          },
          fetchImpl: async () => Response.json({
            draft_id: 'draft', preview_token: 'T'.repeat(43), expires_at: new Date(Date.now() + 60000).toISOString(),
          }),
        })
        assert.equal(result.status, blocked ? 403 : 303)
        if (blocked) assert.equal((await result.json()).code, 'FORBIDDEN_ORIGIN')
        else assert.equal(result.headers.get('location'), '/preview/landing/draft')
        await page.close()
      }
    } finally {
      await browser.close()
    }
  })
}
