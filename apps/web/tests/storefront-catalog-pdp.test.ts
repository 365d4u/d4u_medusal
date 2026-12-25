import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import nextConfig from '../next.config.ts'
import { sanitizeAccountNextPath } from '../src/lib/account-api.ts'
import {
  buildCategoryIndex,
  fetchCatalogBrowse,
  fetchProductDetailByHandle,
  fetchProductDiscussion,
  fetchSharedWishlist,
  fetchShopFacets,
  fetchStoreReviews,
  parseShopSearchParams,
  projectCanonicalProductDetail,
  pruneFacetsForFilterDrawer,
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

describe('Step 2B-2b: PDP Canonical Wave 1 Detail, Deposit SKU Filtering & High-Custom Boundary', () => {
  it('fetches canonical GET /store/catalog/products/:handle, passes cart_sales_channel_id, and validates media/text safely', async () => {
    const requestedUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      requestedUrls.push(url)

      if (url.includes('/store/catalog/products/custom-openable-double-band-ring-set')) {
        return new Response(
          JSON.stringify({
            region: {
              id: 'reg_usd_1',
              name: 'United States',
              currency_code: 'usd',
              countries: [{ iso_2: 'us', display_name: 'United States' }],
            },
            product: {
              id: 'prod_ring_1',
              handle: 'custom-openable-double-band-ring-set',
              title: 'Custom Openable Double Band Ring Set',
              subtitle: null,
              thumbnail: 'https://img.3654u.top/c365/2025/12/ring-1.jpg',
              hover_image: null,
              region_id: 'reg_usd_1',
              sales_channel_id: 'sc_secondary_02',
              currency_code: 'usd',
              from_price: '390.00',
              compare_at_price: '490.00',
              has_price_range: true,
              is_ready_to_ship: false,
              requires_quote: false,
              in_stock: true,
              sale: null,
              rating_avg: null,
              review_count: 0,
              category_handles: ['semi-custom'],
              metadata: {legacy: {category_slugs: ['high-custom']}},
              created_at: '2025-12-01T00:00:00.000Z',
              description: '<p>Hand-set VVS ring</p><script>alert(1)</script>',
              specifications: '925 Sterling Silver',
              media: [
                { type: 'image', url: 'https://img.3654u.top/c365/2025/12/ring-1.jpg' },
                { type: 'image', url: 'https://evil.example.com/blocked.jpg' },
                { type: 'video', url: 'https://img.3654u.top/c365/2025/12/ring.mp4' },
              ],
              categories: [{ id: 'pcat_sc', handle: 'semi-custom', name: 'Signature Designs' }],
              tags: [],
              options: [
                { id: 'opt_size', title: 'Ring Size', values: ['9', '10'] },
                { id: 'opt_pay', title: 'Payment Type', values: ['full-payment'] },
              ],
              variants: [
                {
                  id: 'var_full_9',
                  title: '9 / full-payment',
                  sku: 'WP-FULL-9',
                  options: [
                    { option_id: 'opt_size', value: '9' },
                    { option_id: 'opt_pay', value: 'full-payment' },
                  ],
                  price: '390.00',
                  compare_at_price: '490.00',
                  in_stock: true,
                  sale: null,
                },
                {
                  id: 'var_full_10',
                  title: '10 / full-payment',
                  sku: 'WP-FULL-10',
                  options: [
                    { option_id: 'opt_size', value: '10' },
                    { option_id: 'opt_pay', value: 'full-payment' },
                  ],
                  price: '420.00',
                  compare_at_price: null,
                  in_stock: true,
                  sale: null,
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }

      return new Response('Not found', { status: 404 })
    }

    const res = await fetchProductDetailByHandle('custom-openable-double-band-ring-set', {
      env: TEST_ENV,
      fetchImpl: mockFetch,
      cartSalesChannelId: 'sc_secondary_02',
    })

    assert.equal(res.kind, 'match')
    if (res.kind !== 'match') return

    assert.equal(res.product.isCustomQuote, false)
    assert.equal(res.product.salesChannelId, 'sc_secondary_02')
    assert.equal(res.product.regionId, 'reg_usd_1')
    assert.equal(res.product.variants.length, 2)
    assert.equal(res.product.minPrice, '390.00')
    assert.equal(res.product.maxPrice, '420.00')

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
    assert.ok(
      requestedUrls.some((u) =>
        u.includes('/store/catalog/products/custom-openable-double-band-ring-set?cart_sales_channel_id=sc_secondary_02')
      )
    )
  })

  it('isolates high-custom products to Custom Quote even if legacy variant has $50 deposit amount', () => {
    const projected = projectCanonicalProductDetail(
      {
        id: 'prod_hc_1',
        handle: '2mm-custom-name-tennis-chain',
        title: '2mm Custom Name Tennis Chain',
        thumbnail: 'https://img.3654u.top/c365/2026/09/tennis.jpg',
        categories: [{ id: 'pcat_hc', handle: 'high-custom', name: 'Custom' }],
        options: [{ id: 'opt_1', title: 'Option', values: [{ value: 'Default' }] }],
        requires_quote: true,
        from_price: null,
        currency_code: 'usd',
        sales_channel_id: 'sc_primary',
        region_id: 'reg_usd',
        variants: [{ id: 'var_hc', title: 'Default', price: '50.00', in_stock: true }],
      },
      { id: 'reg_usd', currency_code: 'usd' }
    )

    assert.ok(projected)
    assert.equal(projected.isCustomQuote, true)
    assert.equal(projected.minPrice, null)
    assert.equal(projected.variants.length, 0)
    assert.equal(projected.optionGroups.length, 0)
  })

  it('resolves legacy product handles via canonical redirect_to with 308 redirect and escapes JSON-LD safely', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/store/catalog/products/old-ring-slug')) {
        return new Response(JSON.stringify({ redirect_to: '/product/new-ring-slug' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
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

describe('Step 2B-2b: Authenticated Feedback, Media Upload & Video Upload BFFs', () => {
  const AUTH_COOKIE = 'd4u_cust_at=cust_access_token_test'

  it('validates POST /shop/api/discussion CSRF, auth gate, allowlist, and forwards type=product_review with Bearer token', async () => {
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
          content: 'Does this pass diamond tester?',
        }),
      }),
      { env: TEST_ENV }
    )
    assert.equal(crossOrigin.status, 403)

    // Anonymous request rejected with 401 before upstream
    let anonUpstreamCalled = false
    const anonRes = await handleDiscussionSubmit(
      new Request('https://www.365d4u.com/shop/api/discussion', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          product_id: 'prod_1',
          content: 'Does this pass diamond tester?',
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () => {
          anonUpstreamCalled = true
          return new Response('{}', { status: 200 })
        },
      }
    )
    assert.equal(anonRes.status, 401)
    assert.equal(anonUpstreamCalled, false)

    // Smuggled rating field rejected (PDP discussion does NOT accept star ratings)
    const smuggled = await handleDiscussionSubmit(
      new Request('https://www.365d4u.com/shop/api/discussion', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: AUTH_COOKIE,
        },
        body: JSON.stringify({
          product_id: 'prod_1',
          name: 'Alex',
          content: 'Great question',
          rating: 5,
        }),
      }),
      { env: TEST_ENV }
    )
    assert.equal(smuggled.status, 400)

    let capturedBody: Record<string, unknown> = {}
    let capturedAuth: string | null = null
    const okRes = await handleDiscussionSubmit(
      new Request('https://www.365d4u.com/account/api/discussion', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: AUTH_COOKIE,
        },
        body: JSON.stringify({
          product_id: 'prod_1',
          parent_id: 'comment_parent_1',
          name: 'Alex',
          content: 'Can I upgrade the clasp to 14K gold?',
          media: [
            { type: 'image', url: 'https://img.3654u.top/c365/2026/09/ref.jpg' },
          ],
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (_url, init) => {
          capturedAuth = new Headers(init?.headers).get('authorization')
          capturedBody = JSON.parse(String(init?.body ?? '{}'))
          return new Response(
            JSON.stringify({
              success: true,
              review_id: 'rev_123',
              status: 'pending',
              requires_approval: true,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )

    assert.equal(okRes.status, 200)
    assert.equal(capturedAuth, 'Bearer cust_access_token_test')
    assert.equal(capturedBody.type, 'product_review')
    assert.equal(capturedBody.parent_id, 'comment_parent_1')
    assert.equal('email' in capturedBody, false)
    const json = (await okRes.json()) as {
      status?: string
      requires_approval?: boolean
    }
    assert.equal(json.status, 'pending')
    assert.equal(json.requires_approval, true)
  })

  it('validates POST /shop/api/reviews auth, rating range (1..5), <=5 media, and allowlisted CDN hosts', async () => {
    const badRating = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/account/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: AUTH_COOKIE,
        },
        body: JSON.stringify({
          name: 'Maya',
          rating: 6,
          content: 'Amazing piece!',
        }),
      }),
      { env: TEST_ENV }
    )
    assert.equal(badRating.status, 400)

    const badHost = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/account/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: AUTH_COOKIE,
        },
        body: JSON.stringify({
          name: 'Maya',
          rating: 5,
          content: 'Amazing piece!',
          media: [{ type: 'image', url: 'https://evil.example.com/x.jpg' }],
        }),
      }),
      { env: TEST_ENV }
    )
    assert.equal(badHost.status, 400)

    let forwarded: Record<string, unknown> = {}
    let forwardedAuth: string | null = null
    const okRes = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/account/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: AUTH_COOKIE,
        },
        body: JSON.stringify({
          name: 'Maya',
          rating: 5,
          content: 'Incredible sparkle and fast delivery.',
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (_url, init) => {
          forwardedAuth = new Headers(init?.headers).get('authorization')
          forwarded = JSON.parse(String(init?.body ?? '{}'))
          return new Response(
            JSON.stringify({
              success: true,
              review_id: 'r1',
              status: 'pending',
              requires_approval: true,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )
    assert.equal(okRes.status, 200)
    assert.equal(forwardedAuth, 'Bearer cust_access_token_test')
    assert.equal(forwarded.type, 'review')
    assert.equal(forwarded.rating, 5)
    assert.equal('email' in forwarded, false)
  })

  it('retires POST /account/api/review-media & /shop/api/review-media with 410 DIRECT_UPLOAD_REQUIRED before reading body', async () => {
    const pngHeader = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ])
    assert.equal(detectAllowedReviewMediaSignature(pngHeader), 'image')
    assert.equal(
      detectAllowedReviewMediaSignature(new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0])),
      'video'
    )
    assert.equal(detectAllowedReviewMediaSignature(new Uint8Array(12).fill(0x41)), null)

    let upstreamCalls = 0
    const retiredRes = await handleReviewMediaUpload(
      new Request('https://www.365d4u.com/account/api/review-media', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/octet-stream',
          Cookie: AUTH_COOKIE,
        },
        body: pngHeader,
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () => {
          upstreamCalls += 1
          return new Response('{}', { status: 200 })
        },
      }
    )
    assert.equal(retiredRes.status, 410)
    assert.equal(retiredRes.headers.get('cache-control'), 'no-store')
    assert.equal(retiredRes.headers.get('referrer-policy'), 'no-referrer')
    const retiredJson = (await retiredRes.json()) as { code: string }
    assert.equal(retiredJson.code, 'DIRECT_UPLOAD_REQUIRED')
    assert.equal(upstreamCalls, 0, 'Retired binary relay must never contact upstream')
  })

  it('validates POST /shop/api/review-video-upload auth, prepare/complete, and <=4 KiB body limit', async () => {
    const hugeBody = JSON.stringify({ action: 'complete', receipt: 'x'.repeat(5000) })
    const res413 = await handleReviewVideoUpload(
      new Request('https://www.365d4u.com/account/api/review-video-upload', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: AUTH_COOKIE,
        },
        body: hugeBody,
      }),
      { env: TEST_ENV }
    )
    assert.equal(res413.status, 413)

    const prepareOk = await handleReviewVideoUpload(
      new Request('https://www.365d4u.com/account/api/review-video-upload', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: AUTH_COOKIE,
        },
        body: JSON.stringify({ action: 'prepare', bytes: 1024 * 1024 }),
      }),
      {
        env: {
          ...TEST_ENV,
          R2_UPLOAD_ORIGIN: 'https://acct123.r2.cloudflarestorage.com',
          R2_UPLOAD_PATH_PREFIX: '/d4u-media/c365/medusa/pending-video/',
        },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              url: 'https://acct123.r2.cloudflarestorage.com/d4u-media/c365/medusa/pending-video/review-vid.mp4?X-Amz-Signature=abc',
              headers: { 'content-type': 'video/mp4' },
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
          if (url.includes('/store/catalog/products?ids=')) {
            assert.equal(url.includes('region_id='), false)
            return new Response(
              JSON.stringify({
                count: 2,
                limit: 3,
                offset: 0,
                products: [
                  {
                    id: 'prod_a',
                    handle: 'high-custom-chain',
                    title: 'Bespoke Chain',
                    subtitle: null,
                    thumbnail: 'https://img.3654u.top/c365/2026/09/a.jpg',
                    hover_image: null,
                    region_id: 'reg_1',
                    sales_channel_id: 'sc_1',
                    currency_code: 'usd',
                    from_price: null,
                    compare_at_price: null,
                    has_price_range: false,
                    is_ready_to_ship: false,
                    requires_quote: true,
                    in_stock: true,
                    sale: null,
                    rating_avg: null,
                    review_count: 0,
                    category_handles: ['high-custom'],
                    created_at: '2026-09-01T00:00:00.000Z',
                  },
                  {
                    id: 'prod_b',
                    handle: 'ring-set',
                    title: 'Ring Set',
                    subtitle: null,
                    thumbnail: 'https://img.3654u.top/c365/2026/09/b.jpg',
                    hover_image: null,
                    region_id: 'reg_1',
                    sales_channel_id: 'sc_1',
                    currency_code: 'usd',
                    from_price: '390.00',
                    compare_at_price: null,
                    has_price_range: false,
                    is_ready_to_ship: false,
                    requires_quote: false,
                    in_stock: true,
                    sale: null,
                    rating_avg: null,
                    review_count: 0,
                    category_handles: ['semi-custom'],
              metadata: {legacy: {category_slugs: ['high-custom']}},
                    created_at: '2026-09-01T00:00:00.000Z',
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
    assert.deepEqual(await toggleRes.json(), { ids: ['prod_b'], favorites_count: 0 })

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
              count: 2,
              product_categories: [
                { id: 'pcat_0', name: 'Custom', handle: 'high-custom', parent_category_id: null, rank: 0 },
                { id: 'pcat_1', name: 'Signature Designs', handle: 'semi-custom', parent_category_id: null, rank: 1 },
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
    assert.ok(onlineUrls.has('https://www.365d4u.com/product-category/high-custom'))
    assert.equal(onlineUrls.has('https://www.365d4u.com/product-category/semi-custom'), false)
    assert.ok(onlineUrls.has('https://www.365d4u.com/product/iced-cuban-chain'))
  })
})

describe('Item 348 Stage 2: Category React.cache dedup, /shop concurrency, RSC facet pruning & static skeletons', () => {
  it('starts homepage_settings and all_tags fetches concurrently before categoryIndex resolves', async () => {
    const startedUrls: string[] = []
    let resolveIndex!: (idx: ReturnType<typeof buildCategoryIndex>) => void
    const deferredIndex = new Promise<ReturnType<typeof buildCategoryIndex>>((resolve) => {
      resolveIndex = resolve
    })

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      startedUrls.push(url)
      if (url.includes('action=homepage_settings')) {
        return new Response(
          JSON.stringify({
            data: {
              hot_tags: [{ id: '1', name: 'Cuban', slug: 'cuban', count: 10 }],
              collections: [{ id: 'c1', name: 'Signature', slug: 'signature' }],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.includes('action=all_tags')) {
        return new Response(
          JSON.stringify([{ id: '2', name: 'Woman', slug: 'woman', count: 8 }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response('{}', { status: 404 })
    }

    const facetsPromise = fetchShopFacets({
      env: TEST_ENV,
      fetchImpl: mockFetch,
      categoryIndex: deferredIndex,
    })

    // Both settings & tags must have already started BEFORE categoryIndex settles
    assert.equal(
      startedUrls.some((u) => u.includes('action=homepage_settings')),
      true,
      'homepage_settings must start concurrently with categoryIndex'
    )
    assert.equal(
      startedUrls.some((u) => u.includes('action=all_tags')),
      true,
      'all_tags must start concurrently with categoryIndex'
    )

    resolveIndex(
      buildCategoryIndex(
        [{ id: 'pcat_hc', name: 'Custom', handle: 'high-custom', parent_category_id: null, rank: 1 }],
        []
      )
    )

    const facets = await facetsPromise
    assert.equal(facets.categories.length, 1)
    assert.equal(facets.hotTags.length, 1)
    assert.equal(facets.allTags.length, 1)
  })

  it('prunes filter drawer tags to 14 while preserving selected URL tag and trimming category tree to 2 levels', () => {
    const makeTag = (i: number) => ({
      id: `tag_${i}`,
      name: `Tag ${i}`,
      slug: `tag-${i}`,
      href: `/shop?tag=tag-${i}`,
      count: 100 - i,
    })
    const hotTags = Array.from({ length: 20 }, (_, i) => makeTag(i + 1))
    const allTags = [
      ...hotTags,
      { id: 'tag_deep', name: 'Rare Opal', slug: 'rare-opal', href: '/shop?tag=rare-opal', count: 2 },
    ]
    const index = buildCategoryIndex(
      [
        { id: 'pcat_hc', name: 'Custom', handle: 'high-custom', parent_category_id: null, rank: 0 },
        { id: 'pcat_pendant', name: 'Pendant', handle: 'pendant', parent_category_id: 'pcat_hc', rank: 0 },
        { id: 'pcat_ml', name: 'Multiple Letters', handle: 'multiple-letters', parent_category_id: 'pcat_pendant', rank: 0 },
      ],
      []
    )
    const baseFacets = {
      categories: index.roots,
      hotTags,
      allTags,
      collections: [{ id: 'c1', name: 'Signature', slug: 'signature', href: '/shop?collection=signature' }],
    }

    // Without active tag: caps hotTags to 14, empties unused allTags, strips depth-2 grandchildren
    const prunedDefault = pruneFacetsForFilterDrawer(baseFacets, undefined)
    assert.equal(prunedDefault.hotTags.length, 14)
    assert.equal(prunedDefault.allTags.length, 0)
    assert.equal(prunedDefault.categories[0].children.length, 1)
    assert.equal(prunedDefault.categories[0].children[0].children.length, 0)

    // Active tag outside top 14 (from allTags): preserved inside the 14-item array
    const prunedWithSelected = pruneFacetsForFilterDrawer(baseFacets, 'rare-opal')
    assert.equal(prunedWithSelected.hotTags.length, 14)
    assert.equal(prunedWithSelected.allTags.length, 0)
    assert.ok(prunedWithSelected.hotTags.some((t) => t.slug === 'rare-opal'))

    // Fallback when hotTags is empty: caps allTags to 14 and preserves active tag
    const prunedFallback = pruneFacetsForFilterDrawer(
      { ...baseFacets, hotTags: [] },
      'rare-opal'
    )
    assert.equal(prunedFallback.hotTags.length, 0)
    assert.equal(prunedFallback.allTags.length, 14)
    assert.ok(prunedFallback.allTags.some((t) => t.slug === 'rare-opal'))
  })

  it('wires module-level React.cache on category page, concurrent /shop browse, CatalogBrowseView pruning, and static loading skeletons', () => {
    const categoryPageSrc = readFileSync(
      new URL('../src/app/product-category/[...slug]/page.tsx', import.meta.url),
      'utf8'
    )
    assert.ok(categoryPageSrc.includes("import { cache } from 'react'"))
    assert.ok(categoryPageSrc.includes('cache(() => fetchCategoryIndex())'))
    assert.equal(categoryPageSrc.includes('await fetchCategoryIndex()'), false)
    assert.equal(
      (categoryPageSrc.match(/await loadCachedCategoryIndex\(\)/g) ?? []).length,
      2,
      'Both generateMetadata and ProductCategoryPage must share loadCachedCategoryIndex()'
    )

    const shopPageSrc = readFileSync(
      new URL('../src/app/shop/page.tsx', import.meta.url),
      'utf8'
    )
    assert.ok(shopPageSrc.includes('const categoryIndexPromise = fetchCategoryIndex()'))
    assert.ok(shopPageSrc.includes('params.category'))
    assert.ok(shopPageSrc.includes('fetchCatalogBrowse(params)'))
    assert.ok(shopPageSrc.includes('categoryIndex: categoryIndexPromise'))

    const browseViewSrc = readFileSync(
      new URL('../src/components/catalog/CatalogBrowseView.tsx', import.meta.url),
      'utf8'
    )
    assert.ok(browseViewSrc.includes('pruneFacetsForFilterDrawer(facets, params.tag)'))

    for (const [rel, marker] of [
      ['../src/app/shop/loading.tsx', 'data-shop-loading-skeleton="true"'],
      ['../src/app/customer-says/loading.tsx', 'data-reviews-loading-skeleton="true"'],
    ] as const) {
      const src = readFileSync(new URL(rel, import.meta.url), 'utf8')
      assert.ok(src.includes(marker))
      assert.ok(src.includes('motion-reduce:animate-none'))
      assert.equal(src.includes('fetch('), false)
      assert.equal(src.includes('next/headers'), false)
      assert.equal(src.includes('catalog-api'), false)
      assert.equal(/backdrop-blur|backdrop-filter/i.test(src.replace(/\/\*[\s\S]*?\*\//g, '')), false)
    }
  })
})
