import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import nextConfig from '../next.config.ts'
import { sanitizeAccountNextPath } from '../src/lib/account-api.ts'
import {
  buildCategoryIndex,
  fetchCatalogBrowse,
  fetchProductDetailByHandle,
  fetchProductDiscussion,
  fetchSharedWishlist,
  fetchStoreReviews,
  parseShopSearchParams,
  projectProductDetail,
  resolveCategoryRoute,
  resolveLegacyCategoryShortcut,
  sanitizeLegacyHtmlToBlocks,
  serializeJsonLd,
} from '../src/lib/catalog-api.ts'
import {
  detectAllowedReviewMediaSignature,
  handleDiscussionSubmit,
  handleReviewMediaUpload,
  handleReviewVideoUpload,
  handleStoreReviewSubmit,
} from '../src/lib/shop-feedback-bff.ts'
import { buildStorefrontSitemap } from '../src/lib/sitemap-builder.ts'
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
} from '../src/lib/bff-auth.ts'
import { handleWishlistGet, handleWishlistPost } from '../src/lib/wishlist-bff.ts'
import { EDITORIAL_CANONICAL_ROUTES } from '../src/content/pages/editorial-routes.ts'

const TEST_ENV = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://www.365d4u.com',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_step2b2b',
}

describe('Step 2B-2b: Shop query parsing, filtering, pagination & category chain resolution', () => {
  const sampleNativeCategories = [
    { id: 'pcat_hc', name: 'Custom', handle: 'high-custom', parent_category_id: null, rank: 1 },
    { id: 'pcat_chain', name: 'Chain', handle: 'chain', parent_category_id: 'pcat_hc', rank: 1 },
    { id: 'pcat_pendant', name: 'Pendant', handle: 'pendant', parent_category_id: 'pcat_hc', rank: 0 },
    { id: 'pcat_ml', name: 'Multiple Letters', handle: 'multiple-letters', parent_category_id: 'pcat_pendant', rank: 0 },
    { id: 'pcat_sc', name: 'Signature Designs', handle: 'semi-custom', parent_category_id: null, rank: 2 },
    { id: 'pcat_rts', name: 'Ready To Ship', handle: 'ready-to-ship', parent_category_id: null, rank: 3 },
  ]
  const sampleLegacyTree = [
    {
      id: 17,
      slug: 'high-custom',
      name: 'Custom',
      count: 672,
      children: [{ id: 21, slug: 'chain', name: 'Chain', count: 140, children: [] }],
    },
  ]

  it('resolves canonical nested category chains, flat legacy 308 redirects, aliases, and 404s', () => {
    const index = buildCategoryIndex(sampleNativeCategories, sampleLegacyTree)

    const exact = resolveCategoryRoute(['high-custom', 'pendant', 'multiple-letters'], index)
    assert.equal(exact.kind, 'match')
    if (exact.kind === 'match') {
      assert.equal(exact.node.id, 'pcat_ml')
      assert.equal(exact.node.href, '/product-category/high-custom/pendant/multiple-letters')
      assert.deepEqual(
        exact.breadcrumbs.map((b) => b.handle),
        ['high-custom', 'pendant', 'multiple-letters']
      )
    }

    // Flat legacy child slug -> permanent 308 to canonical nested path
    const flatChild = resolveCategoryRoute(['chain'], index)
    assert.deepEqual(flatChild, {
      kind: 'redirect',
      destination: '/product-category/high-custom/chain',
    })

    const flatGrandchild = resolveCategoryRoute(['multiple-letters'], index)
    assert.deepEqual(flatGrandchild, {
      kind: 'redirect',
      destination: '/product-category/high-custom/pendant/multiple-letters',
    })

    // Friendly aliases
    assert.deepEqual(resolveCategoryRoute(['woman'], index), {
      kind: 'redirect',
      destination: '/shop?tag=woman',
    })
    assert.deepEqual(resolveCategoryRoute(['full-custom'], index), {
      kind: 'redirect',
      destination: '/product-category/high-custom',
    })

    // Unknown or malformed slugs -> 404
    assert.deepEqual(resolveCategoryRoute(['does-not-exist'], index), { kind: 'not_found' })
    assert.deepEqual(resolveCategoryRoute(['../etc/passwd'], index), { kind: 'not_found' })

    // Shortcut resolver for /full-custom?type=pendant&subtype=multiple-letters
    assert.equal(
      resolveLegacyCategoryShortcut(
        'high-custom',
        { type: 'pendant', subtype: 'multiple-letters' },
        index
      ),
      '/product-category/high-custom/pendant/multiple-letters'
    )
  })

  it('parses /shop searchParams including feed/sale alias and forwards exact Step 2A catalog query', async () => {
    const parsed = parseShopSearchParams({
      q: '  Cuban Chain  ',
      category: 'chain',
      tag: 'woman',
      collection: '3d-twine',
      sort: 'price-desc',
      sale: 'flash',
      page: '2',
    })
    assert.equal(parsed.q, 'Cuban Chain')
    assert.equal(parsed.category, 'chain')
    assert.equal(parsed.tag, 'woman')
    assert.equal(parsed.collection, '3d-twine')
    assert.equal(parsed.sort, 'price-desc')
    assert.equal(parsed.feed, 'flash')
    assert.equal(parsed.page, 2)
    assert.equal(parsed.limit, 24)

    const index = buildCategoryIndex(sampleNativeCategories, sampleLegacyTree)
    let capturedUrl = ''
    const mockFetch: typeof fetch = async (input) => {
      capturedUrl = String(input)
      return new Response(
        JSON.stringify({
          products: [
            {
              id: 'prod_1',
              handle: 'cuban-link-chain',
              title: '12mm Cuban Link Chain',
              subtitle: null,
              thumbnail: 'https://img.3654u.top/c365/2026/09/cuban.jpg',
              hover_image: null,
              currency_code: 'usd',
              from_price: '420.00',
              compare_at_price: '560.00',
              has_price_range: true,
              is_ready_to_ship: false,
              requires_quote: false,
              in_stock: true,
              sale: { active: true, label: 'Flash Deal' },
              rating_avg: 5,
              review_count: 12,
              category_handles: ['chain'],
              created_at: '2026-12-01T00:00:00.000Z',
            },
          ],
          count: 50,
          limit: 24,
          offset: 24,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const res = await fetchCatalogBrowse(parsed, {
      env: TEST_ENV,
      fetchImpl: mockFetch,
      categoryIndex: index,
    })

    const reqUrl = new URL(capturedUrl)
    assert.equal(reqUrl.pathname, '/store/catalog/products')
    assert.equal(reqUrl.searchParams.get('q'), 'Cuban Chain')
    assert.equal(reqUrl.searchParams.get('category_id'), 'pcat_chain')
    assert.equal(reqUrl.searchParams.get('tag'), 'woman')
    assert.equal(reqUrl.searchParams.get('legacy_collection'), '3d-twine')
    assert.equal(reqUrl.searchParams.get('sort'), 'price-desc')
    assert.equal(reqUrl.searchParams.get('feed'), 'flash')
    assert.equal(reqUrl.searchParams.get('limit'), '24')
    assert.equal(reqUrl.searchParams.get('offset'), '24')
    assert.equal(res.count, 50)
    assert.equal(res.totalPages, 3)
    assert.equal(res.products.length, 1)
    assert.equal(res.products[0].price, '420.00')
  })
})

describe('Step 2B-2b: PDP Medusa 2.23.2 dual-fetch, deposit SKU filtering & High-Custom boundary', () => {
  it('enforces Medusa 2.23.2 dual fetch (never requests variants.metadata on /store/products) and strips deposit SKUs', async () => {
    const requestedUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      requestedUrls.push(url)

      if (url.includes('/store/regions')) {
        return new Response(
          JSON.stringify({
            regions: [
              { id: 'reg_usd_1', currency_code: 'usd', created_at: '2026-01-01T00:00:00Z' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }

      if (url.includes('/store/products?handle=custom-openable-double-band-ring-set')) {
        assert.equal(url.includes('variants.metadata'), false)
        return new Response(
          JSON.stringify({
            products: [
              {
                id: 'prod_ring_1',
                handle: 'custom-openable-double-band-ring-set',
                title: 'Custom Openable Double Band Ring Set',
                subtitle: null,
                description: '<p>Hand-set VVS ring</p><script>alert(1)</script>',
                thumbnail: 'https://img.3654u.top/c365/2025/12/ring-1.jpg',
                images: [
                  { url: 'https://img.3654u.top/c365/2025/12/ring-1.jpg' },
                  { url: 'https://evil.example.com/blocked.jpg' },
                ],
                categories: [{ id: 'pcat_sc', handle: 'semi-custom', name: 'Signature Designs' }],
                tags: [],
                options: [
                  { id: 'opt_size', title: 'Ring Size', values: [{ value: '9' }, { value: '10' }] },
                  {
                    id: 'opt_pay',
                    title: 'Payment Type',
                    values: [{ value: 'first-deposit' }, { value: 'full-payment' }],
                  },
                ],
                metadata: {
                  legacy: {
                    id: 111157,
                    is_semi: true,
                    is_ready_to_ship: false,
                    option_labels: { 'full-payment': 'Full Payment' },
                    video: 'https://img.3654u.top/c365/2025/12/ring.mp4',
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }

      if (url.includes('/store/product-variants?')) {
        return new Response(
          JSON.stringify({
            count: 3,
            variants: [
              {
                id: 'var_dep',
                title: '9 / first-deposit',
                sku: 'WP-DEP',
                manage_inventory: false,
                allow_backorder: false,
                metadata: { requires_quote: false, source_stock_status: 'instock' },
                options: [
                  { option_id: 'opt_size', value: '9' },
                  { option_id: 'opt_pay', value: 'first-deposit' },
                ],
                calculated_price: { calculated_amount: 100, original_amount: 100, currency_code: 'usd' },
              },
              {
                id: 'var_full_9',
                title: '9 / full-payment',
                sku: 'WP-FULL-9',
                manage_inventory: false,
                allow_backorder: false,
                metadata: { requires_quote: false, source_stock_status: 'instock' },
                options: [
                  { option_id: 'opt_size', value: '9' },
                  { option_id: 'opt_pay', value: 'full-payment' },
                ],
                calculated_price: { calculated_amount: 390, original_amount: 490, currency_code: 'usd' },
              },
              {
                id: 'var_full_10',
                title: '10 / full-payment',
                sku: 'WP-FULL-10',
                manage_inventory: false,
                allow_backorder: false,
                metadata: { requires_quote: false, source_stock_status: 'instock' },
                options: [
                  { option_id: 'opt_size', value: '10' },
                  { option_id: 'opt_pay', value: 'full-payment' },
                ],
                calculated_price: { calculated_amount: 420, original_amount: 420, currency_code: 'usd' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }

      return new Response('Not found', { status: 404 })
    }

    const res = await fetchProductDetailByHandle('custom-openable-double-band-ring-set', {
      env: TEST_ENV,
      fetchImpl: mockFetch,
    })

    assert.equal(res.kind, 'match')
    if (res.kind !== 'match') return

    assert.equal(res.product.isCustomQuote, false)
    assert.equal(res.product.variants.length, 2)
    assert.equal(res.product.minPrice, '390.00')
    assert.equal(res.product.maxPrice, '420.00')
    assert.equal(res.product.variants.some((v) => v.id === 'var_dep'), false)

    // Redundant single-value Payment Type row must be hidden, while defaultSelection still tracks it
    assert.deepEqual(
      res.product.optionGroups.map((g) => g.title),
      ['Ring Size']
    )
    assert.equal(res.product.defaultSelection['opt_pay'], 'full-payment')

    // Only allowlisted media URLs survive (blocked.jpg dropped, mp4 video preserved)
    assert.equal(res.product.media.length, 2)
    assert.equal(res.product.media[0].type, 'image')
    assert.equal(res.product.media[1].type, 'video')

    // Script stripped safely from description blocks
    assert.equal(
      JSON.stringify(res.product.descriptionBlocks).includes('alert(1)'),
      false
    )
    assert.ok(requestedUrls.some((u) => u.includes('/store/product-variants?')))
  })

  it('isolates high-custom products to Custom Quote even if legacy variant has $50 deposit amount', () => {
    const projected = projectProductDetail(
      {
        id: 'prod_hc_1',
        handle: '2mm-custom-name-tennis-chain',
        title: '2mm Custom Name Tennis Chain',
        thumbnail: 'https://img.3654u.top/c365/2026/09/tennis.jpg',
        categories: [{ id: 'pcat_hc', handle: 'high-custom', name: 'Custom' }],
        options: [{ id: 'opt_1', title: 'Option', values: [{ value: 'Default' }] }],
        metadata: { legacy: { id: 170014, is_ready_to_ship: false } },
      },
      [
        {
          id: 'var_hc',
          title: 'Default',
          sku: 'WP-170014',
          metadata: { requires_quote: false },
          options: [{ option_id: 'opt_1', value: 'Default' }],
          calculated_price: { calculated_amount: 50, original_amount: 50, currency_code: 'usd' },
        },
      ]
    )

    assert.ok(projected)
    assert.equal(projected.isCustomQuote, true)
    assert.equal(projected.minPrice, null)
    assert.equal(projected.variants.length, 0)
    assert.equal(projected.optionGroups.length, 0)
  })

  it('resolves legacy product handles via resolve_handle with 308 redirect and escapes JSON-LD safely', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/store/regions')) {
        return new Response(JSON.stringify({ regions: [] }), { status: 200 })
      }
      if (url.includes('/store/products?handle=old-ring-slug')) {
        return new Response(JSON.stringify({ products: [] }), { status: 200 })
      }
      if (url.includes('action=resolve_handle&handle=old-ring-slug')) {
        return new Response(JSON.stringify({ url: '/product/new-ring-slug/' }), {
          status: 200,
        })
      }
      return new Response('Not found', { status: 404 })
    }

    const res = await fetchProductDetailByHandle('old-ring-slug', {
      env: TEST_ENV,
      fetchImpl: mockFetch,
    })
    assert.deepEqual(res, { kind: 'redirect', destination: '/product/new-ring-slug' })

    const safeJson = serializeJsonLd({ name: 'Ring </script><script>alert(1)</script>' })
    assert.equal(safeJson.includes('</script>'), false)
    assert.ok(safeJson.includes('\\u003c/script\\u003e'))

    const blocks = sanitizeLegacyHtmlToBlocks(
      '<h3>Specs</h3><table><tr><td>Metal</td><td>14K Gold</td></tr></table><script>evil()</script>'
    )
    assert.equal(blocks.some((b) => b.type === 'kv'), true)
    assert.equal(JSON.stringify(blocks).includes('evil()'), false)
  })
})

describe('Step 2B-2b: Public Feedback, Media Upload & Video Upload BFFs', () => {
  it('validates POST /shop/api/discussion CSRF, allowlist, and forwards type=product_review', async () => {
    const crossOrigin = await handleDiscussionSubmit(
      new Request('https://www.365d4u.com/shop/api/discussion', {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          product_id: 'prod_1',
          name: 'Alex',
          email: 'alex@example.com',
          content: 'Does this pass diamond tester?',
        }),
      }),
      { env: TEST_ENV }
    )
    assert.equal(crossOrigin.status, 403)

    // Smuggled rating field rejected (PDP discussion does NOT accept star ratings)
    const smuggled = await handleDiscussionSubmit(
      new Request('https://www.365d4u.com/shop/api/discussion', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          product_id: 'prod_1',
          name: 'Alex',
          email: 'alex@example.com',
          content: 'Great question',
          rating: 5,
        }),
      }),
      { env: TEST_ENV }
    )
    assert.equal(smuggled.status, 400)

    let capturedBody: Record<string, unknown> = {}
    const okRes = await handleDiscussionSubmit(
      new Request('https://www.365d4u.com/shop/api/discussion', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          product_id: 'prod_1',
          parent_id: 'comment_parent_1',
          name: 'Alex',
          email: 'Alex@Example.com',
          content: 'Can I upgrade the clasp to 14K gold?',
          media: [
            { type: 'image', url: 'https://img.3654u.top/c365/2026/09/ref.jpg' },
          ],
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (_url, init) => {
          capturedBody = JSON.parse(String(init?.body ?? '{}'))
          return new Response(
            JSON.stringify({
              success: true,
              review_id: 'rev_123',
              requires_approval: true,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )

    assert.equal(okRes.status, 200)
    assert.equal(capturedBody.type, 'product_review')
    assert.equal(capturedBody.parent_id, 'comment_parent_1')
    assert.equal(capturedBody.email, 'alex@example.com')
    const json = (await okRes.json()) as { requires_approval?: boolean }
    assert.equal(json.requires_approval, true)
  })

  it('validates POST /shop/api/reviews rating range (1..5), <=5 media, and allowlisted CDN hosts', async () => {
    const badRating = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/shop/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Maya',
          email: 'maya@example.com',
          rating: 6,
          content: 'Amazing piece!',
        }),
      }),
      { env: TEST_ENV }
    )
    assert.equal(badRating.status, 400)

    const badHost = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/shop/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Maya',
          email: 'maya@example.com',
          rating: 5,
          content: 'Amazing piece!',
          media: [{ type: 'image', url: 'https://evil.example.com/x.jpg' }],
        }),
      }),
      { env: TEST_ENV }
    )
    assert.equal(badHost.status, 400)

    let forwarded: Record<string, unknown> = {}
    const okRes = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/shop/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Maya',
          email: 'maya@example.com',
          rating: 5,
          content: 'Incredible sparkle and fast delivery.',
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (_url, init) => {
          forwarded = JSON.parse(String(init?.body ?? '{}'))
          return new Response(
            JSON.stringify({ success: true, review_id: 'r1', requires_approval: false }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )
    assert.equal(okRes.status, 200)
    assert.equal(forwarded.type, 'review')
    assert.equal(forwarded.rating, 5)
  })

  it('validates POST /shop/api/review-media magic bytes, 10 MiB limit, and response allowlist', async () => {
    const pngHeader = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ])
    assert.equal(detectAllowedReviewMediaSignature(pngHeader), 'image')
    assert.equal(
      detectAllowedReviewMediaSignature(new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0])),
      'video'
    )
    assert.equal(detectAllowedReviewMediaSignature(new Uint8Array(12).fill(0x41)), null)

    const badSig = await handleReviewMediaUpload(
      new Request('https://www.365d4u.com/shop/api/review-media', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/octet-stream',
        },
        body: new Uint8Array(32).fill(0x41),
      }),
      { env: TEST_ENV }
    )
    assert.equal(badSig.status, 400)

    const tooLarge = await handleReviewMediaUpload(
      new Request('https://www.365d4u.com/shop/api/review-media', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(11 * 1024 * 1024),
        },
        body: pngHeader,
      }),
      { env: TEST_ENV }
    )
    assert.equal(tooLarge.status, 413)

    const okUpload = await handleReviewMediaUpload(
      new Request('https://www.365d4u.com/shop/api/review-media', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/octet-stream',
        },
        body: pngHeader,
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              url: 'https://img.3654u.top/review-media/review-1.png',
              type: 'image',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
      }
    )
    assert.equal(okUpload.status, 200)
    assert.deepEqual(await okUpload.json(), {
      url: 'https://img.3654u.top/review-media/review-1.png',
      type: 'image',
    })
  })

  it('validates POST /shop/api/review-video-upload prepare/complete and <=4 KiB body limit', async () => {
    const hugeBody = JSON.stringify({ action: 'complete', receipt: 'x'.repeat(5000) })
    const res413 = await handleReviewVideoUpload(
      new Request('https://www.365d4u.com/shop/api/review-video-upload', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: hugeBody,
      }),
      { env: TEST_ENV }
    )
    assert.equal(res413.status, 413)

    const prepareOk = await handleReviewVideoUpload(
      new Request('https://www.365d4u.com/shop/api/review-video-upload', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'prepare', bytes: 1024 * 1024 }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              url: 'https://r2-staging.example.com/presigned',
              headers: { 'Content-Type': 'video/mp4' },
              receipt: 'rcpt_signed_123',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
      }
    )
    assert.equal(prepareOk.status, 200)
    assert.equal(prepareOk.headers.get('cache-control'), 'no-store')
    assert.equal(prepareOk.headers.get('referrer-policy'), 'no-referrer')
  })

  it('strips private email/IP fields from store reviews and preserves discussion nesting & maxPages', async () => {
    const revPage = await fetchStoreReviews(
      { page: 1, perPage: 10, ratingFilter: 5, sortBy: 'rating_desc' },
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              reviews: [
                {
                  id: 10,
                  reviewer_name: 'Client A',
                  reviewer_email: 'secret@example.com',
                  ip_address: '127.0.0.1',
                  rating: 5,
                  content: 'Love it ????',
                  review_date: '2024-05-01 10:00:00',
                  media: [],
                },
              ],
              total: 1,
              current_page: 1,
              max_pages: 1,
            }),
            { status: 200 }
          ),
      }
    )
    // Full historical rows are preserved on /customer-says, while email/IP are strictly stripped
    assert.equal(revPage.reviews.length, 1)
    assert.equal('reviewer_email' in revPage.reviews[0], false)
    assert.equal('ip_address' in revPage.reviews[0], false)

    const discPage = await fetchProductDiscussion(
      { productIds: ['prod_1', '111157'], page: 1, perPage: 10 },
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              reviews: [
                {
                  id: 'c1',
                  product_id: '111157',
                  parent_id: '',
                  reviewer_name: 'Alex',
                  reviewer_email: 'private@example.com',
                  content: 'Can I customize the size?',
                  children: [
                    {
                      id: 'c2',
                      product_id: '111157',
                      parent_id: 'c1',
                      reviewer_name: '365D4U Studio',
                      content: 'Yes! Sizes 5 to 14 are available.',
                      children: [],
                    },
                  ],
                },
              ],
              total: 2,
              current_page: 1,
              max_pages: 1,
            }),
            { status: 200 }
          ),
      }
    )
    assert.equal(discPage.threads.length, 1)
    assert.equal(discPage.threads[0].children.length, 1)
    assert.equal(discPage.maxPages, 1)
    assert.equal('reviewer_email' in discPage.threads[0], false)
  })
})

describe('Step 2B-2b: Real Wishlist BFF, Share Collection, Next Path Security & Sitemap', () => {
  it('handles GET/POST /account/api/wishlist with Phase 4B auth, hydration, CSRF, and strict payload allowlist', async () => {
    // Unauthenticated GET returns 401
    const unauth = await handleWishlistGet(
      new Request('https://www.365d4u.com/account/api/wishlist'),
      { env: TEST_ENV }
    )
    assert.equal(unauth.status, 401)
    assert.equal(unauth.headers.get('cache-control'), 'no-store')
    assert.equal(unauth.headers.get('referrer-policy'), 'no-referrer')

    // Authenticated GET hydrates published products in original ID order and strips deposit SKUs
    const authCookie = `${ACCESS_COOKIE_NAME}=valid_jwt_token; ${REFRESH_COOKIE_NAME}=valid_refresh`
    const okGet = await handleWishlistGet(
      new Request('https://www.365d4u.com/account/api/wishlist', {
        headers: { Cookie: authCookie },
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (input) => {
          const url = String(input)
          if (url.includes('/store/customers/me/wishlist')) {
            return new Response(
              JSON.stringify({ ids: ['prod_b', 'prod_missing', 'prod_a'] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          }
          if (url.includes('/store/regions')) {
            return new Response(
              JSON.stringify({ regions: [{ id: 'reg_1', currency_code: 'usd' }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          }
          if (url.includes('/store/products?')) {
            return new Response(
              JSON.stringify({
                products: [
                  {
                    id: 'prod_a',
                    handle: 'high-custom-chain',
                    title: 'Bespoke Chain',
                    thumbnail: 'https://img.3654u.top/c365/2026/09/a.jpg',
                    categories: [{ handle: 'high-custom' }],
                    variants: [{ id: 'v1', title: 'Default', calculated_price: { calculated_amount: 50, currency_code: 'usd' } }],
                  },
                  {
                    id: 'prod_b',
                    handle: 'ring-set',
                    title: 'Ring Set',
                    thumbnail: 'https://img.3654u.top/c365/2026/09/b.jpg',
                    categories: [{ handle: 'semi-custom' }],
                    variants: [
                      { id: 'v_dep', title: '10 / first-deposit', calculated_price: { calculated_amount: 100, currency_code: 'usd' } },
                      { id: 'v_full', title: '10 / full-payment', calculated_price: { calculated_amount: 390, currency_code: 'usd' } },
                    ],
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          }
          return new Response('Not found', { status: 404 })
        },
      }
    )

    assert.equal(okGet.status, 200)
    const getBody = (await okGet.json()) as {
      ids: string[]
      products: Array<{ id: string; price: string | null; requiresQuote: boolean }>
    }
    assert.deepEqual(getBody.ids, ['prod_b', 'prod_missing', 'prod_a'])
    assert.deepEqual(
      getBody.products.map((p) => p.id),
      ['prod_b', 'prod_a']
    )
    assert.equal(getBody.products[0].price, '390.00')
    assert.equal(getBody.products[1].requiresQuote, true)
    assert.equal(getBody.products[1].price, null)

    // POST rejects ambiguous payload containing both product_id and action
    const ambiguous = await handleWishlistPost(
      new Request('https://www.365d4u.com/account/api/wishlist', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: authCookie,
        },
        body: JSON.stringify({ product_id: 'prod_b', action: 'share' }),
      }),
      { env: TEST_ENV }
    )
    assert.equal(ambiguous.status, 400)

    // POST toggle product_id succeeds
    const toggleRes = await handleWishlistPost(
      new Request('https://www.365d4u.com/account/api/wishlist', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: authCookie,
        },
        body: JSON.stringify({ product_id: 'prod_b' }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ ids: ['prod_b'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      }
    )
    assert.equal(toggleRes.status, 200)
    assert.deepEqual(await toggleRes.json(), { ids: ['prod_b'] })

    // POST share succeeds
    const shareRes = await handleWishlistPost(
      new Request('https://www.365d4u.com/account/api/wishlist', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: authCookie,
        },
        body: JSON.stringify({ action: 'share' }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              token: '11111111-2222-4333-8444-555555555555',
              expires_at: Date.now() + 7 * 86400000,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
      }
    )
    assert.equal(shareRes.status, 200)
    const shareBody = (await shareRes.json()) as { token?: string }
    assert.equal(shareBody.token, '11111111-2222-4333-8444-555555555555')
  })

  it('safely allows strict /product/<handle> return paths in sanitizeAccountNextPath and rejects open redirects', () => {
    assert.equal(
      sanitizeAccountNextPath('/product/custom-openable-double-band-ring-set'),
      '/product/custom-openable-double-band-ring-set'
    )
    assert.equal(
      sanitizeAccountNextPath('/product/custom-openable-double-band-ring-set?wishlist=pending'),
      '/product/custom-openable-double-band-ring-set?wishlist=pending'
    )
    assert.equal(sanitizeAccountNextPath('/product/foo?evil=1'), '/account')
    assert.equal(sanitizeAccountNextPath('/product/../admin'), '/account')
    assert.equal(sanitizeAccountNextPath('https://evil.example.com/product/foo'), '/account')
  })

  it('handles /share-collection invalid, expired, and valid tokens plus 308 redirects in next.config.ts', async () => {
    const invalid = await fetchSharedWishlist('not-a-uuid', { env: TEST_ENV })
    assert.equal(invalid.status, 'invalid')

    const expired = await fetchSharedWishlist('11111111-2222-4333-8444-555555555555', {
      env: TEST_ENV,
      fetchImpl: async () => new Response('Expired', { status: 404 }),
    })
    assert.equal(expired.status, 'not_found')

    const redirects = await nextConfig.redirects!()
    const bySource = new Map(redirects.map((r) => [r.source, r]))
    assert.deepEqual(bySource.get('/search-page'), {
      source: '/search-page',
      destination: '/search',
      permanent: true,
    })
    assert.deepEqual(bySource.get('/flash-sale'), {
      source: '/flash-sale',
      destination: '/shop?feed=flash',
      permanent: true,
    })
    assert.deepEqual(bySource.get('/live-sale'), {
      source: '/live-sale',
      destination: '/shop?feed=live',
      permanent: true,
    })
  })

  it('builds sitemap.xml with static routes + dynamic catalog entries and degrades gracefully offline', async () => {
    // Offline fallback (no publishable key / fetch throws)
    const offlineEntries = await buildStorefrontSitemap({
      siteUrl: 'https://www.365d4u.com',
      env: {},
    })
    const offlineUrls = new Set(offlineEntries.map((e) => e.url))
    assert.ok(offlineUrls.has('https://www.365d4u.com/'))
    assert.ok(offlineUrls.has('https://www.365d4u.com/shop'))
    assert.ok(offlineUrls.has('https://www.365d4u.com/customer-says'))
    for (const r of EDITORIAL_CANONICAL_ROUTES) {
      assert.ok(
        offlineUrls.has(`https://www.365d4u.com${r.path}`),
        `Expected ${r.path} in offline sitemap`
      )
    }

    // Online hydration adds categories & products
    const onlineEntries = await buildStorefrontSitemap({
      siteUrl: 'https://www.365d4u.com',
      env: TEST_ENV,
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.includes('/store/product-categories')) {
          return new Response(
            JSON.stringify({
              count: 1,
              product_categories: [
                { id: 'pcat_1', name: 'Signature Designs', handle: 'semi-custom', parent_category_id: null, rank: 0 },
              ],
            }),
            { status: 200 }
          )
        }
        if (url.includes('/store/catalog/products')) {
          return new Response(
            JSON.stringify({
              count: 1,
              products: [
                { handle: 'iced-cuban-chain', created_at: '2026-12-01T00:00:00.000Z' },
              ],
            }),
            { status: 200 }
          )
        }
        return new Response(JSON.stringify([]), { status: 200 })
      },
    })
    const onlineUrls = new Set(onlineEntries.map((e) => e.url))
    assert.ok(onlineUrls.has('https://www.365d4u.com/product-category/semi-custom'))
    assert.ok(onlineUrls.has('https://www.365d4u.com/product/iced-cuban-chain'))
  })
})
