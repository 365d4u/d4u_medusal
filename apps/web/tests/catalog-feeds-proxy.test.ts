import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CATALOG_FEEDS_REVALIDATE_TAG,
  DEFAULT_CATALOG_FEED_CACHE_CONTROL,
  buildUpstreamCatalogFeedPath,
  handlePlatformCatalogFeedRequest,
  parseCatalogFeedProxyQuery,
  parsePlatformFeedParam,
} from '../src/lib/catalog-feeds-proxy.ts'
import {
  REVALIDATE_INTERNAL_HEADERS,
  handleInternalRevalidatePost,
  isAllowedRevalidateTag,
} from '../src/lib/revalidate-internal.ts'
import { shouldSetSmsSeedForRequest } from '../src/lib/sms-rotation.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

const TEST_ENV = {
  MEDUSA_BACKEND_URL: 'https://internal-medusa.private:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_catalog_feeds_secret_12345',
}

const SAMPLE_XML =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel>' +
  '<title>365D4U Jewelry</title><link>https://www.365d4u.com</link>' +
  '<description>365D4U Jewelry Catalog</description>\n' +
  '<item><g:id>var_01</g:id><g:item_group_id>prod_01</g:item_group_id><g:title>Iced Ring</g:title></item>\n' +
  '</channel></rss>'

describe('Platform catalog feed proxy (/feeds/[platform])', () => {
  it('parses valid .xml and suffix-less platforms and rejects invalid platforms', () => {
    assert.equal(parsePlatformFeedParam('google.xml'), 'google')
    assert.equal(parsePlatformFeedParam('meta.xml'), 'meta')
    assert.equal(parsePlatformFeedParam('pinterest.xml'), 'pinterest')
    assert.equal(parsePlatformFeedParam('google'), 'google')
    assert.equal(parsePlatformFeedParam('meta'), 'meta')
    assert.equal(parsePlatformFeedParam('pinterest'), 'pinterest')

    for (const bad of [
      'tiktok.xml',
      'catalog',
      'google.json',
      'google.xml.xml',
      'GOOGLE.XML',
      '../google.xml',
      '',
      'meta ',
    ]) {
      assert.equal(parsePlatformFeedParam(bad), null, `Expected invalid platform: ${bad}`)
    }
  })

  it('validates include_custom strictly and forces Google to 0', () => {
    assert.deepEqual(parseCatalogFeedProxyQuery(new URLSearchParams(''), 'google'), {
      ok: true,
      includeCustom: false,
    })
    assert.deepEqual(parseCatalogFeedProxyQuery(new URLSearchParams('include_custom=1'), 'google'), {
      ok: true,
      includeCustom: false,
    })
    assert.deepEqual(parseCatalogFeedProxyQuery(new URLSearchParams('include_custom=1'), 'meta'), {
      ok: true,
      includeCustom: true,
    })
    assert.deepEqual(
      parseCatalogFeedProxyQuery(new URLSearchParams('include_custom=1'), 'pinterest'),
      { ok: true, includeCustom: true }
    )
    assert.deepEqual(parseCatalogFeedProxyQuery(new URLSearchParams('include_custom=0'), 'meta'), {
      ok: true,
      includeCustom: false,
    })

    for (const badQuery of [
      'include_custom=true',
      'include_custom=2',
      'include_custom=',
      'include_custom=0&include_custom=1',
      'foo=bar',
      'include_custom=1&extra=1',
    ]) {
      const res = parseCatalogFeedProxyQuery(new URLSearchParams(badQuery), 'meta')
      assert.equal(res.ok, false, `Expected invalid query: ${badQuery}`)
    }

    assert.equal(buildUpstreamCatalogFeedPath('google', true), '/store/feeds/google.xml')
    assert.equal(
      buildUpstreamCatalogFeedPath('meta', true),
      '/store/feeds/meta.xml?include_custom=1'
    )
    assert.equal(
      buildUpstreamCatalogFeedPath('pinterest', true),
      '/store/feeds/pinterest.xml?include_custom=1'
    )
    assert.equal(buildUpstreamCatalogFeedPath('pinterest', false), '/store/feeds/pinterest.xml')
  })

  it('proxies google.xml, meta.xml, pinterest.xml and suffix-less routes with headers, cache tag, and zero cookies', async () => {
    const seen: Array<{ url: string; init?: RequestInit & { next?: { revalidate?: number; tags?: string[] } } }> = []
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), init: init as typeof seen[number]['init'] })
      return new Response(SAMPLE_XML, {
        status: 200,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'public, max-age=300, stale-while-revalidate=900',
          ETag: '"abc1234567890def"',
          'X-Robots-Tag': 'noindex',
          'Set-Cookie': 'upstream_session=should_never_leak; Path=/',
        },
      })
    }

    for (const [param, query, expectedPath] of [
      ['google.xml', '', '/store/feeds/google.xml'],
      ['google', '?include_custom=1', '/store/feeds/google.xml'],
      ['meta.xml', '', '/store/feeds/meta.xml'],
      ['meta.xml', '?include_custom=1', '/store/feeds/meta.xml?include_custom=1'],
      ['meta', '?include_custom=1', '/store/feeds/meta.xml?include_custom=1'],
      ['pinterest.xml', '?include_custom=1', '/store/feeds/pinterest.xml?include_custom=1'],
      ['pinterest', '', '/store/feeds/pinterest.xml'],
    ] as const) {
      const req = new Request(`https://www.365d4u.com/feeds/${param}${query}`, {
        method: 'GET',
        headers: {
          Cookie: '_d4u_session=should_not_forward',
          Authorization: 'Bearer should_not_forward',
        },
      })
      const res = await handlePlatformCatalogFeedRequest(req, param, {
        env: TEST_ENV,
        fetchImpl,
      })
      assert.equal(res.status, 200, `Expected 200 for ${param}${query}`)
      assert.equal(res.headers.get('content-type'), 'application/xml; charset=utf-8')
      assert.equal(res.headers.get('etag'), '"abc1234567890def"')
      assert.equal(res.headers.get('cache-control'), DEFAULT_CATALOG_FEED_CACHE_CONTROL)
      assert.equal(res.headers.get('x-robots-tag'), 'noindex')
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(res.headers.get('set-cookie'), null)
      const body = await res.text()
      assert.equal(body, SAMPLE_XML)
      assert.equal(res.headers.get('content-length'), String(Buffer.byteLength(SAMPLE_XML, 'utf8')))

      const last = seen[seen.length - 1]
      assert.equal(last.url, `https://internal-medusa.private:9000${expectedPath}`)
      assert.equal(last.init?.redirect, 'error')
      assert.deepEqual(last.init?.next?.tags, [CATALOG_FEEDS_REVALIDATE_TAG])
      const sentHeaders = new Headers(last.init?.headers)
      assert.equal(sentHeaders.get('x-publishable-api-key'), TEST_ENV.MEDUSA_PUBLISHABLE_KEY)
      assert.equal(sentHeaders.get('cookie'), null)
      assert.equal(sentHeaders.get('authorization'), null)
    }

    // HEAD returns identical headers and empty body
    const headReq = new Request('https://www.365d4u.com/feeds/google.xml', { method: 'HEAD' })
    const headRes = await handlePlatformCatalogFeedRequest(headReq, 'google.xml', {
      env: TEST_ENV,
      fetchImpl,
    })
    assert.equal(headRes.status, 200)
    assert.equal(headRes.headers.get('etag'), '"abc1234567890def"')
    assert.equal(headRes.headers.get('content-length'), String(Buffer.byteLength(SAMPLE_XML, 'utf8')))
    assert.equal(await headRes.text(), '')
  })

  it('forwards If-None-Match and preserves 304 Not Modified with ETag and headers', async () => {
    const seenHeaders: Headers[] = []
    const fetchImpl: typeof fetch = async (_url, init) => {
      seenHeaders.push(new Headers(init?.headers))
      assert.equal(init?.cache, 'no-store')
      return new Response(null, {
        status: 304,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'public, max-age=300, stale-while-revalidate=900',
          ETag: '"abc1234567890def"',
          'X-Robots-Tag': 'noindex',
        },
      })
    }

    const req = new Request('https://www.365d4u.com/feeds/meta.xml?include_custom=1', {
      method: 'GET',
      headers: { 'If-None-Match': '"abc1234567890def"' },
    })
    const res = await handlePlatformCatalogFeedRequest(req, 'meta.xml', {
      env: TEST_ENV,
      fetchImpl,
    })
    assert.equal(res.status, 304)
    assert.equal(res.headers.get('etag'), '"abc1234567890def"')
    assert.equal(res.headers.get('cache-control'), DEFAULT_CATALOG_FEED_CACHE_CONTROL)
    assert.equal(res.headers.get('x-robots-tag'), 'noindex')
    assert.equal(res.headers.get('set-cookie'), null)
    assert.equal(await res.text(), '')
    assert.equal(seenHeaders[0].get('if-none-match'), '"abc1234567890def"')

    // Also returns 304 if upstream returned 200 with a matching ETag
    const fallback304Res = await handlePlatformCatalogFeedRequest(
      new Request('https://www.365d4u.com/feeds/google.xml', {
        headers: { 'If-None-Match': 'W/"abc1234567890def"' },
      }),
      'google.xml',
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(SAMPLE_XML, {
            status: 200,
            headers: {
              'Content-Type': 'application/xml; charset=utf-8',
              ETag: '"abc1234567890def"',
            },
          }),
      }
    )
    assert.equal(fallback304Res.status, 304)
    assert.equal(await fallback304Res.text(), '')
  })

  it('returns clean 404 for unknown platform and 400 for invalid query without calling upstream', async () => {
    let called = false
    const fetchImpl: typeof fetch = async () => {
      called = true
      return new Response(SAMPLE_XML, { status: 200 })
    }

    const res404 = await handlePlatformCatalogFeedRequest(
      new Request('https://www.365d4u.com/feeds/tiktok.xml'),
      'tiktok.xml',
      { env: TEST_ENV, fetchImpl }
    )
    assert.equal(res404.status, 404)
    assert.equal(res404.headers.get('cache-control'), 'no-store')
    assert.equal(res404.headers.get('x-robots-tag'), 'noindex')
    assert.equal(res404.headers.get('set-cookie'), null)
    assert.deepEqual(await res404.json(), { code: 'UNKNOWN_FEED' })

    const res400 = await handlePlatformCatalogFeedRequest(
      new Request('https://www.365d4u.com/feeds/meta.xml?include_custom=yes'),
      'meta.xml',
      { env: TEST_ENV, fetchImpl }
    )
    assert.equal(res400.status, 400)
    assert.equal(res400.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await res400.json(), { code: 'INVALID_FEED_INPUT' })
    assert.equal(called, false)
  })

  it('fails closed with clean 503 on upstream failure, network error, missing config, HTML body, or empty XML', async () => {
    const cases: Array<{ name: string; env?: Record<string, string | undefined>; fetchImpl: typeof fetch }> = [
      {
        name: 'upstream 503',
        env: TEST_ENV,
        fetchImpl: async () =>
          Response.json(
            { code: 'CATALOG_FEED_UNAVAILABLE', host: 'internal-medusa.private:9000' },
            { status: 503 }
          ),
      },
      {
        name: 'network error leaking internal host',
        env: TEST_ENV,
        fetchImpl: async () => {
          throw new Error('connect ECONNREFUSED internal-medusa.private:9000 pk_test_catalog_feeds_secret_12345')
        },
      },
      {
        name: 'missing publishable key',
        env: {},
        fetchImpl: async () => new Response(SAMPLE_XML, { status: 200 }),
      },
      {
        name: 'HTML error page disguised as 200',
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response('<html><body>Bad Gateway</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      },
      {
        name: 'empty XML body disguised as 200',
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response('', {
            status: 200,
            headers: { 'Content-Type': 'application/xml; charset=utf-8' },
          }),
      },
    ]

    for (const tc of cases) {
      const res = await handlePlatformCatalogFeedRequest(
        new Request('https://www.365d4u.com/feeds/google.xml'),
        'google.xml',
        { env: tc.env, fetchImpl: tc.fetchImpl }
      )
      assert.equal(res.status, 503, `Expected 503 for ${tc.name}`)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.headers.get('x-robots-tag'), 'noindex')
      assert.equal(res.headers.get('set-cookie'), null)
      const body = await res.text()
      assert.equal(body, 'Catalog feed temporarily unavailable.\n')
      assert.equal(body.includes('internal-medusa'), false)
      assert.equal(body.includes('pk_test'), false)
      assert.equal(body.includes('<html'), false)
    }
  })

  it('allowlists exact catalog-feeds tag in HMAC revalidate endpoint and blocks variants', async () => {
    assert.equal(isAllowedRevalidateTag('catalog-feeds'), true)
    assert.equal(isAllowedRevalidateTag('catalog-feeds:google'), false)
    assert.equal(isAllowedRevalidateTag('catalog-feeds*'), false)

    const secret = 'test-revalidate-secret-xyz'
    const now = 1_760_000_000_000
    const body = JSON.stringify({ tags: ['catalog-feeds'], paths: [] })
    const sig = createHmac('sha256', secret).update(`${now}.${body}`).digest('hex')
    const revalidatedTags: string[] = []

    const res = await handleInternalRevalidatePost(
      new Request('https://www.365d4u.com/api/internal/revalidate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [REVALIDATE_INTERNAL_HEADERS.secret]: secret,
          [REVALIDATE_INTERNAL_HEADERS.timestamp]: String(now),
          [REVALIDATE_INTERNAL_HEADERS.signature]: sig,
        },
        body,
      }),
      {
        env: { STOREFRONT_REVALIDATE_INTERNAL_SECRET: secret },
        nowMs: () => now,
        revalidateTagFn: (tag) => revalidatedTags.push(tag),
        revalidatePathFn: () => {},
      }
    )

    assert.equal(res.status, 200)
    assert.deepEqual(revalidatedTags, ['catalog-feeds'])
  })

  it('ensures middleware and sms-rotation exclude /feeds/* (both .xml and suffix-less) and route file is wired cleanly', () => {
    const routePath = path.join(WEB_ROOT, 'src/app/feeds/[platform]/route.ts')
    assert.equal(existsSync(routePath), true)
    const routeSrc = readFileSync(routePath, 'utf8')
    assert.ok(routeSrc.includes('handlePlatformCatalogFeedRequest'))
    assert.ok(routeSrc.includes('export async function GET'))
    assert.ok(routeSrc.includes('export async function HEAD'))

    const middlewareSrc = readFileSync(path.join(WEB_ROOT, 'src/middleware.ts'), 'utf8')
    assert.ok(middlewareSrc.includes('feeds$|feeds/'))

    for (const feedPath of [
      '/feeds/google.xml',
      '/feeds/meta.xml',
      '/feeds/pinterest.xml',
      '/feeds/google',
      '/feeds/meta',
      '/feeds/pinterest',
      '/feeds',
    ]) {
      assert.equal(
        shouldSetSmsSeedForRequest(feedPath, 'GET'),
        false,
        `Middleware SMS seed must never run on ${feedPath}`
      )
    }
  })
})
