import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { handleCatalogProductsQuery } from '../src/lib/catalog-products-bff.ts'
import { fetchCatalogBrowse } from '../src/lib/catalog-api.ts'
import { projectProductCard } from '../src/lib/storefront-api.ts'
import {
  appendMasonryColumns,
  computeWaterfallAspectRatio,
  distributeMasonryColumns,
  getWaterfallColumnCount,
} from '../src/lib/waterfall-layout.ts'
import {
  getMaxConcurrentVideos,
  selectActiveVideoIds,
  type VideoCandidate,
} from '../src/lib/waterfall-video-scheduler.ts'

const TEST_ENV = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://www.365d4u.com',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_waterfall_130',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('Item 130: Waterfall aspect ratio & masonry column packing', () => {
  it('computes natural video aspect ratios, clamps extremes to [0.5, 1.8], and falls back to 1/1', () => {
    // 9:16 portrait reel (1080x1920)
    const portrait = computeWaterfallAspectRatio({
      video_url: 'https://img.3654u.top/videos/reel.mp4',
      video_width: 1080,
      video_height: 1920,
    })
    assert.equal(portrait.ratio, 1080 / 1920)
    assert.equal(portrait.cssAspectRatio, '1080 / 1920')

    // 1:1 square video (1080x1080)
    const square = computeWaterfallAspectRatio({
      video_url: 'https://img.3654u.top/videos/square.mp4',
      video_width: 1080,
      video_height: 1080,
    })
    assert.equal(square.ratio, 1)
    assert.equal(square.cssAspectRatio, '1080 / 1080')

    // Extreme vertical video -> clamped to 0.5
    const ultraTall = computeWaterfallAspectRatio({
      video_url: 'https://img.3654u.top/videos/tall.mp4',
      video_width: 400,
      video_height: 1600,
    })
    assert.equal(ultraTall.ratio, 0.5)
    assert.equal(ultraTall.cssAspectRatio, '0.5')

    // Extreme wide video -> clamped to 1.8
    const ultraWide = computeWaterfallAspectRatio({
      video_url: 'https://img.3654u.top/videos/wide.mp4',
      video_width: 3000,
      video_height: 1000,
    })
    assert.equal(ultraWide.ratio, 1.8)
    assert.equal(ultraWide.cssAspectRatio, '1.8')

    // Video with missing/null dimensions -> 1 / 1 (zero CLS fallback)
    const missingDims = computeWaterfallAspectRatio({
      video_url: 'https://img.3654u.top/videos/unknown.mp4',
      video_width: null,
      video_height: null,
    })
    assert.deepEqual(missingDims, { ratio: 1, cssAspectRatio: '1 / 1' })

    // Partial dimensions -> 1 / 1
    const partialDims = computeWaterfallAspectRatio({
      video_url: 'https://img.3654u.top/videos/partial.mp4',
      video_width: 1080,
      video_height: null,
    })
    assert.deepEqual(partialDims, { ratio: 1, cssAspectRatio: '1 / 1' })

    // Non-video card (even if stray dimensions present) -> 1 / 1
    const photoOnly = computeWaterfallAspectRatio({
      video_url: null,
      video_width: 1080,
      video_height: 1920,
    })
    assert.deepEqual(photoOnly, { ratio: 1, cssAspectRatio: '1 / 1' })
  })

  it('distributes cards deterministically into balanced 2/3/4 columns and appends without reshuffling', () => {
    assert.equal(getWaterfallColumnCount(390), 2)
    assert.equal(getWaterfallColumnCount(767), 2)
    assert.equal(getWaterfallColumnCount(768), 3)
    assert.equal(getWaterfallColumnCount(1023), 3)
    assert.equal(getWaterfallColumnCount(1024), 4)
    assert.equal(getWaterfallColumnCount(1440), 4)

    const page1 = [
      { id: 'p0', video_url: 'https://img.3654u.top/0.mp4', video_width: 1080, video_height: 1920 }, // tall (~2.14)
      { id: 'p1', video_url: null, video_width: null, video_height: null }, // square (~1.36)
      { id: 'p2', video_url: 'https://img.3654u.top/2.mp4', video_width: 1080, video_height: 1920 }, // tall (~2.14)
      { id: 'p3', video_url: 'https://img.3654u.top/3.mp4', video_width: 1080, video_height: 1080 }, // square (~1.36)
      { id: 'p4', video_url: 'https://img.3654u.top/4.mp4', video_width: 1080, video_height: 1920 },
      { id: 'p5', video_url: null, video_width: null, video_height: null },
      { id: 'p6', video_url: 'https://img.3654u.top/6.mp4', video_width: 1080, video_height: 1080 },
      { id: 'p7', video_url: 'https://img.3654u.top/7.mp4', video_width: 1080, video_height: 1920 },
    ]

    for (const cols of [2, 3, 4] as const) {
      const state1 = distributeMasonryColumns(page1, cols)
      assert.equal(state1.columns.length, cols)
      assert.equal(state1.itemCount, page1.length)

      // Row 1 maps 1:1 to columns 0..cols-1 (matching SSR flat grid coordinates)
      for (let c = 0; c < cols; c += 1) {
        assert.equal(state1.columns[c][0].item.id, `p${c}`)
        assert.equal(state1.columns[c][0].index, c)
      }

      // Column height balance: shortest-column bin packing keeps spread tightly bounded
      const maxH = Math.max(...state1.columnHeights)
      const minH = Math.min(...state1.columnHeights)
      assert.ok(maxH - minH <= 2.2, `Expected balanced columns for ${cols} cols, got spread ${maxH - minH}`)

      // Snapshot exact column assignments before Load More append
      const snapshotBefore = state1.columns.map((col) => col.map((e) => e.item.id))

      // Append page 2 (including one duplicate 'p2' to verify deduplication)
      const page2 = [
        { id: 'p2', video_url: 'https://img.3654u.top/2.mp4', video_width: 1080, video_height: 1920 },
        { id: 'p8', video_url: 'https://img.3654u.top/8.mp4', video_width: 1080, video_height: 1920 },
        { id: 'p9', video_url: null, video_width: null, video_height: null },
        { id: 'p10', video_url: 'https://img.3654u.top/10.mp4', video_width: 1080, video_height: 1080 },
      ]
      const state2 = appendMasonryColumns(state1, page2)
      assert.equal(state2.itemCount, page1.length + 3)

      // Existing items in every column MUST remain at their exact prior prefix positions (zero reshuffle!)
      for (let c = 0; c < cols; c += 1) {
        const prefixAfter = state2.columns[c]
          .slice(0, snapshotBefore[c].length)
          .map((e) => e.item.id)
        assert.deepEqual(prefixAfter, snapshotBefore[c])
      }
    }
  })
})

describe('Item 130: High-performance video autoplay scheduler', () => {
  const candidates: VideoCandidate[] = [
    { id: 'v0', order: 0, mounted: true, intersectionRatio: 0.9, distanceToViewportCenter: 320 },
    { id: 'v1', order: 1, mounted: true, intersectionRatio: 1.0, distanceToViewportCenter: 40 },
    { id: 'v2', order: 2, mounted: true, intersectionRatio: 0.75, distanceToViewportCenter: 110 },
    { id: 'v3', order: 3, mounted: true, intersectionRatio: 0.5, distanceToViewportCenter: 220 },
    { id: 'v4', order: 4, mounted: true, intersectionRatio: 0.6, distanceToViewportCenter: 160 },
    { id: 'v5', order: 5, mounted: true, intersectionRatio: 0.15, distanceToViewportCenter: 10 }, // below 0.25 threshold
    { id: 'v6', order: 6, mounted: false, intersectionRatio: 1.0, distanceToViewportCenter: 0 }, // unmounted
  ]

  it('enforces strict concurrency caps (4/3/2) and viewport-center priority ordering', () => {
    assert.equal(getMaxConcurrentVideos(390), 2)
    assert.equal(getMaxConcurrentVideos(768), 3)
    assert.equal(getMaxConcurrentVideos(1024), 4)
    assert.equal(getMaxConcurrentVideos(1440), 4)

    // Desktop max 4 -> closest to center first (v1=40, v2=110, v4=160, v3=220); v5(<0.25) & v6(unmounted) excluded
    assert.deepEqual(selectActiveVideoIds(candidates, { maxConcurrent: 4 }), [
      'v1',
      'v2',
      'v4',
      'v3',
    ])

    // Tablet max 3
    assert.deepEqual(selectActiveVideoIds(candidates, { maxConcurrent: 3 }), [
      'v1',
      'v2',
      'v4',
    ])

    // Mobile max 2
    assert.deepEqual(selectActiveVideoIds(candidates, { maxConcurrent: 2 }), [
      'v1',
      'v2',
    ])
  })

  it('promotes hovered visible card and respects pageHidden, reducedMotion, and saveData', () => {
    const withHover: VideoCandidate[] = candidates.map((c) =>
      c.id === 'v0' ? { ...c, hovered: true } : c
    )

    // Hover promotes v0 to #1 slot even though its distance (320) is larger than v1..v4
    assert.deepEqual(selectActiveVideoIds(withHover, { maxConcurrent: 2 }), [
      'v0',
      'v1',
    ])

    // Hidden tab -> immediately empty
    assert.deepEqual(
      selectActiveVideoIds(withHover, { maxConcurrent: 4, pageHidden: true }),
      []
    )

    // Reduced motion -> empty unless hovered
    assert.deepEqual(
      selectActiveVideoIds(candidates, { maxConcurrent: 4, reducedMotion: true }),
      []
    )
    assert.deepEqual(
      selectActiveVideoIds(withHover, { maxConcurrent: 4, reducedMotion: true }),
      ['v0']
    )

    // Save-Data -> always empty (even when hovered)
    assert.deepEqual(
      selectActiveVideoIds(withHover, { maxConcurrent: 4, saveData: true }),
      []
    )
  })
})

describe('Item 130: Defensive video_url validation & pricing invariants in catalog projection', () => {
  it('accepts allowlisted R2 HTTPS videos with paired dimensions 1..8192 and rejects unsafe URLs/dimensions', () => {
    const valid = projectProductCard({
      id: 'prod_vid_1',
      handle: 'iced-pendant-reel',
      title: 'Iced Pendant Reel',
      thumbnail: 'https://img.3654u.top/c365/2026/10/pendant.jpg',
      video_url: 'https://img.3654u.top/c365/2026/10/pendant.mp4#t=0.5',
      video_width: '1080',
      video_height: 1920,
      from_price: null,
      requires_quote: true,
    })
    assert.ok(valid)
    assert.equal(valid.video_url, 'https://img.3654u.top/c365/2026/10/pendant.mp4')
    assert.equal(valid.video, 'https://img.3654u.top/c365/2026/10/pendant.mp4')
    assert.equal(valid.video_width, 1080)
    assert.equal(valid.video_height, 1920)
    assert.equal(valid.requiresQuote, true)
    assert.equal(valid.price, null)

    // Unsafe video URLs MUST be rejected along with their dimensions
    const badUrls = [
      'http://img.3654u.top/c365/insecure.mp4',
      'https://evil.example.com/c365/spoof.mp4',
      'https://img.3654u.top/c365/query.mp4?sig=abc',
      'https://user:pass@img.3654u.top/c365/auth.mp4',
      'https://img.3654u.top:8443/c365/port.mp4',
      'https://img.3654u.top/c365/not-a-video.jpg',
      'javascript:alert(1)',
    ]
    for (const badUrl of badUrls) {
      const projected = projectProductCard({
        id: 'prod_bad_vid',
        handle: 'bad-vid',
        title: 'Bad Video Test',
        thumbnail: 'https://img.365d4u.com/c365/poster.jpg',
        video_url: badUrl,
        video_width: 1080,
        video_height: 1920,
        from_price: '299.00',
        requires_quote: false,
      })
      assert.ok(projected)
      assert.equal(projected.video_url, null, `Expected rejected video_url: ${badUrl}`)
      assert.equal(projected.video, null)
      assert.equal(projected.video_width, null)
      assert.equal(projected.video_height, null)
    }

    // Invalid or partial dimensions yield null/null while preserving valid video_url
    const partialDims = projectProductCard({
      id: 'prod_partial_dims',
      handle: 'partial-dims',
      title: 'Partial Dims',
      thumbnail: 'https://img.365d4u.com/c365/poster.jpg',
      video_url: 'https://img.365d4u.com/c365/clip.webm',
      video_width: 1080,
      video_height: 0,
      from_price: '120.00',
      requires_quote: false,
    })
    assert.ok(partialDims)
    assert.equal(partialDims.video_url, 'https://img.365d4u.com/c365/clip.webm')
    assert.equal(partialDims.video_width, null)
    assert.equal(partialDims.video_height, null)

    const outOfRangeDims = projectProductCard({
      id: 'prod_huge_dims',
      handle: 'huge-dims',
      title: 'Huge Dims',
      thumbnail: 'https://img.365d4u.com/c365/poster.jpg',
      video_url: 'https://img.365d4u.com/c365/clip.mov',
      video_width: 9000,
      video_height: 1080,
      from_price: '120.00',
      requires_quote: false,
    })
    assert.ok(outOfRangeDims)
    assert.equal(outOfRangeDims.video_url, 'https://img.365d4u.com/c365/clip.mov')
    assert.equal(outOfRangeDims.video_width, null)
    assert.equal(outOfRangeDims.video_height, null)
  })

  it('preserves strict pricing invariants (requires_quote, Unavailable on null, valid $0.00)', () => {
    // 1) requires_quote: true -> Custom Quote
    const quote = projectProductCard({
      id: 'prod_q',
      handle: 'quote-piece',
      title: 'Quote Piece',
      thumbnail: 'https://img.3654u.top/q.jpg',
      from_price: null,
      requires_quote: true,
    })
    assert.ok(quote)
    assert.equal(quote.requiresQuote, true)
    assert.equal(quote.price, null)

    // 2) requires_quote: false && from_price: null -> Unavailable (NEVER Custom Quote)
    const unavailable = projectProductCard({
      id: 'prod_u',
      handle: 'unpriced-piece',
      title: 'Unpriced Piece',
      thumbnail: 'https://img.3654u.top/u.jpg',
      from_price: null,
      requires_quote: false,
    })
    assert.ok(unavailable)
    assert.equal(unavailable.requiresQuote, false)
    assert.equal(unavailable.price, null)

    // 3) from_price === 0 (or '0' / '0.00') -> valid '$0.00' (not falsy/null)
    for (const zero of [0, '0', '0.00']) {
      const freeCard = projectProductCard({
        id: `prod_free_${String(zero)}`,
        handle: 'free-gift',
        title: 'Free Polishing Cloth',
        thumbnail: 'https://img.3654u.top/gift.jpg',
        from_price: zero,
        requires_quote: false,
      })
      assert.ok(freeCard)
      assert.equal(freeCard.requiresQuote, false)
      assert.equal(freeCard.price, '0.00')
    }
  })
})

describe('Item 130/134: GET /shop/api/catalog-products unified read-only pagination BFF', () => {
  it('rejects malformed category_id, sort, limit, offset, and filter params with 400 and no-store', async () => {
    const invalidUrls = [
      'https://www.365d4u.com/shop/api/catalog-products?category_id=../etc/passwd',
      'https://www.365d4u.com/shop/api/catalog-products?category_id=x',
      'https://www.365d4u.com/shop/api/catalog-products?sort=hacked',
      'https://www.365d4u.com/shop/api/catalog-products?category_id=pcat_hc&sort=hacked',
      'https://www.365d4u.com/shop/api/catalog-products?limit=0',
      'https://www.365d4u.com/shop/api/catalog-products?limit=49',
      'https://www.365d4u.com/shop/api/catalog-products?limit=abc',
      'https://www.365d4u.com/shop/api/catalog-products?offset=-1',
      'https://www.365d4u.com/shop/api/catalog-products?offset=10001',
      'https://www.365d4u.com/shop/api/catalog-products?offset=1.5',
      'https://www.365d4u.com/shop/api/catalog-products?feed=secret',
      'https://www.365d4u.com/shop/api/catalog-products?tag=../bad',
      'https://www.365d4u.com/shop/api/catalog-products?collection=../bad',
      'https://www.365d4u.com/shop/api/catalog-products?legacy_collection=../bad',
      `https://www.365d4u.com/shop/api/catalog-products?q=${'a'.repeat(121)}`,
    ]

    for (const url of invalidUrls) {
      let calledUpstream = false
      const resp = await handleCatalogProductsQuery(new Request(url), {
        env: TEST_ENV,
        fetchImpl: async () => {
          calledUpstream = true
          return jsonResponse({ products: [], count: 0 })
        },
      })
      assert.equal(resp.status, 400, `Expected 400 for ${url}`)
      assert.equal(calledUpstream, false, `Upstream should not be called for ${url}`)
      assert.equal(resp.headers.get('cache-control'), 'no-store, max-age=0')
    }
  })

  it('supports unfiltered /shop pagination as well as feed, tag, collection, legacy_collection, and search q filters', async () => {
    const cases: Array<{
      url: string
      expectedParams: Record<string, string | null>
    }> = [
      {
        url: 'https://www.365d4u.com/shop/api/catalog-products?limit=24&offset=24',
        expectedParams: {
          category_id: null,
          limit: '24',
          offset: '24',
          sort: null,
          feed: null,
          tag: null,
          q: null,
        },
      },
      {
        url: 'https://www.365d4u.com/shop/api/catalog-products?feed=fresh&sort=price&limit=24&offset=24',
        expectedParams: {
          category_id: null,
          feed: 'fresh',
          sort: 'price',
          limit: '24',
          offset: '24',
        },
      },
      {
        url: 'https://www.365d4u.com/shop/api/catalog-products?tag=new-arrival-2026&limit=24&offset=24',
        expectedParams: {
          category_id: null,
          tag: 'new-arrival-2026',
          limit: '24',
          offset: '24',
        },
      },
      {
        url: 'https://www.365d4u.com/shop/api/catalog-products?collection=3d-twine&limit=24&offset=24',
        expectedParams: {
          category_id: null,
          legacy_collection: '3d-twine',
          collection_id: null,
          limit: '24',
          offset: '24',
        },
      },
      {
        url: 'https://www.365d4u.com/shop/api/catalog-products?collection=pcol_signature_01&limit=24&offset=0',
        expectedParams: {
          category_id: null,
          collection_id: 'pcol_signature_01',
          legacy_collection: null,
        },
      },
      {
        url: 'https://www.365d4u.com/shop/api/catalog-products?legacy_collection=3d-twine&limit=12&offset=12',
        expectedParams: {
          category_id: null,
          legacy_collection: '3d-twine',
          limit: '12',
          offset: '12',
        },
      },
      {
        url: 'https://www.365d4u.com/shop/api/catalog-products?q=cross&sort=price-desc&limit=24&offset=24',
        expectedParams: {
          category_id: null,
          q: 'cross',
          sort: 'price-desc',
          limit: '24',
          offset: '24',
        },
      },
    ]

    for (const tc of cases) {
      let capturedUrl = ''
      const resp = await handleCatalogProductsQuery(new Request(tc.url), {
        env: TEST_ENV,
        fetchImpl: async (input) => {
          capturedUrl = String(input)
          return jsonResponse({
            products: [
              {
                id: 'prod_unif_1',
                handle: 'cross-pendant',
                title: 'Cross Pendant',
                thumbnail: 'https://img.3654u.top/c365/cross.jpg',
                from_price: '199.00',
                requires_quote: false,
                currency_code: 'usd',
              },
            ],
            count: 60,
          })
        },
      })

      assert.equal(resp.status, 200, `Expected 200 for ${tc.url}`)
      assert.equal(
        resp.headers.get('cache-control'),
        'public, s-maxage=60, stale-while-revalidate=300'
      )
      const parsedUpstream = new URL(capturedUrl)
      assert.equal(parsedUpstream.pathname, '/store/catalog/products')
      for (const [key, expected] of Object.entries(tc.expectedParams)) {
        assert.equal(
          parsedUpstream.searchParams.get(key),
          expected,
          `Mismatch on upstream param "${key}" for ${tc.url}`
        )
      }
      const body = (await resp.json()) as {
        products: unknown[]
        count: number
        limit: number
        offset: number
      }
      assert.equal(body.products.length, 1)
      assert.equal(body.count, 60)
    }
  })

  it('proxies clean category payload with video metadata, sets CDN cache headers, and performs zero cookie/session reads', async () => {
    let capturedUrl = ''
    let capturedHeaders: Record<string, string> = {}

    const req = new Request(
      'https://www.365d4u.com/shop/api/catalog-products?category_id=pcat_high_custom&sort=date&limit=24&offset=24',
      {
        headers: {
          Cookie: 'd4u_cust_at=secret_should_never_be_read_or_forwarded',
        },
      }
    )

    const resp = await handleCatalogProductsQuery(req, {
      env: TEST_ENV,
      fetchImpl: async (input, init) => {
        capturedUrl = String(input)
        capturedHeaders = Object.fromEntries(
          new Headers(init?.headers).entries()
        )
        return jsonResponse({
          products: [
            {
              id: 'prod_hc_25',
              handle: 'custom-lion-pendant',
              title: 'Custom Lion Pendant',
              thumbnail: 'https://img.3654u.top/c365/lion.jpg',
              video_url: 'https://img.3654u.top/c365/lion.mp4',
              video_width: 1080,
              video_height: 1920,
              from_price: null,
              requires_quote: true,
              currency_code: 'usd',
              metadata: { internal_cost: 999 },
            },
            {
              id: 'prod_hc_26',
              handle: 'spoof-video-card',
              title: 'Spoof Video Card',
              thumbnail: 'https://img.3654u.top/c365/ring.jpg',
              video_url: 'https://untrusted.example.com/spoof.mp4',
              video_width: 1080,
              video_height: 1920,
              from_price: '0.00',
              requires_quote: false,
              currency_code: 'usd',
            },
          ],
          count: 144,
          limit: 24,
          offset: 24,
        })
      },
    })

    assert.equal(resp.status, 200)
    assert.equal(
      resp.headers.get('cache-control'),
      'public, s-maxage=60, stale-while-revalidate=300'
    )
    assert.equal(resp.headers.get('x-content-type-options'), 'nosniff')
    assert.ok(
      capturedUrl.startsWith(
        'http://127.0.0.1:9000/store/catalog/products?category_id=pcat_high_custom&limit=24&offset=24&sort=date'
      )
    )
    assert.equal(capturedHeaders['x-publishable-api-key'], 'pk_test_waterfall_130')
    assert.equal(capturedHeaders['cookie'], undefined)

    const body = (await resp.json()) as {
      products: Array<Record<string, unknown>>
      count: number
      limit: number
      offset: number
    }
    assert.equal(body.count, 144)
    assert.equal(body.limit, 24)
    assert.equal(body.offset, 24)
    assert.equal(body.products.length, 2)
    assert.equal(body.products[0].video_url, 'https://img.3654u.top/c365/lion.mp4')
    assert.equal(body.products[0].video_width, 1080)
    assert.equal(body.products[0].video_height, 1920)
    assert.equal(body.products[0].requiresQuote, true)
    assert.equal('metadata' in body.products[0], false)

    // Second item: unsafe video stripped, $0.00 preserved
    assert.equal(body.products[1].video_url, null)
    assert.equal(body.products[1].video_width, null)
    assert.equal(body.products[1].video_height, null)
    assert.equal(body.products[1].price, '0.00')
    assert.equal(body.products[1].requiresQuote, false)

    // Static guard: BFF implementation never reads cookies/headers or probes /account/api/auth/session
    const bffSrc = readFileSync(
      path.resolve(process.cwd(), 'src/lib/catalog-products-bff.ts'),
      'utf8'
    ).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    assert.doesNotMatch(bffSrc, /cookie|request\.headers|\/account\/api\/auth\/session/i)
  })

  it('returns clean 502 on upstream failure without leaking internal URLs or keys', async () => {
    const resp = await handleCatalogProductsQuery(
      new Request(
        'https://www.365d4u.com/shop/api/catalog-products?category_id=pcat_hc&limit=24&offset=0'
      ),
      {
        env: TEST_ENV,
        fetchImpl: async () => jsonResponse({ message: 'ECONNREFUSED 127.0.0.1:9000' }, 500),
      }
    )

    assert.equal(resp.status, 502)
    assert.equal(resp.headers.get('cache-control'), 'no-store, max-age=0')
    const text = await resp.text()
    assert.doesNotMatch(text, /127\.0\.0\.1|pk_test_|ECONNREFUSED/)
  })

  it('carries video metadata through fetchCatalogBrowse for SSR category pages', async () => {
    const result = await fetchCatalogBrowse(
      {
        category: 'pcat_high_custom',
        sort: 'menu_order',
        page: 1,
        limit: 24,
      },
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          jsonResponse({
            products: [
              {
                id: 'prod_ssr_1',
                handle: 'bespoke-chain',
                title: 'Bespoke Chain',
                thumbnail: 'https://img.3654u.top/c365/chain.jpg',
                video_url: 'https://img.3654u.top/c365/chain.mp4',
                video_width: 1080,
                video_height: 1920,
                from_price: null,
                requires_quote: true,
              },
            ],
            count: 1,
          }),
      }
    )

    assert.equal(result.products.length, 1)
    assert.equal(result.products[0].video_url, 'https://img.3654u.top/c365/chain.mp4')
    assert.equal(result.products[0].video_width, 1080)
    assert.equal(result.products[0].video_height, 1920)
  })
})
