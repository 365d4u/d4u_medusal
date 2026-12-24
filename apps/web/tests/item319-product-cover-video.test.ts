import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createServer as createNetServer, type AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { ACCESS_COOKIE_NAME } from '../src/lib/bff-auth.ts'
import {
  fetchSharedWishlist,
  projectCanonicalProductDetail,
  projectHydratedWishlistProduct,
  projectProductDetail,
} from '../src/lib/catalog-api.ts'
import { handleCatalogShelfQuery } from '../src/lib/catalog-shelf-bff.ts'
import { toSafeCoverVideoUrl } from '../src/lib/media-url.ts'
import { projectProductCard } from '../src/lib/storefront-api.ts'
import { computeWaterfallAspectRatio } from '../src/lib/waterfall-layout.ts'
import { handleWishlistGet } from '../src/lib/wishlist-bff.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

const COVER_VIDEO_A = 'https://img.365d4u.com/c365/medusa/item319-cover-a.mp4'
const COVER_VIDEO_B = 'https://img.3654u.top/test_c365/medusa/item319-cover-b.mp4'
const DETAIL_VIDEO_B = 'https://img.365d4u.com/c365/medusa/item319-detail-b.mp4'
const LEGACY_WATERFALL_VIDEO = 'https://img.3654u.top/c365/medusa/item319-legacy-reel.mp4'
const THUMB_A = 'https://img.365d4u.com/c365/medusa/item319-thumb-a.jpg'
const HOVER_A = 'https://img.365d4u.com/c365/medusa/item319-hover-a.jpg'
const THUMB_B = 'https://img.365d4u.com/c365/medusa/item319-thumb-b.jpg'
const HOVER_B = 'https://img.365d4u.com/c365/medusa/item319-hover-b.jpg'
const SHOWCASE_VIDEO = 'https://img.365d4u.com/c365/medusa/item404-showcase.mp4'
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAIklEQVR4nO3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAA8G4wQAABiwCo9wAAAABJRU5ErkJggg==',
  'base64'
)
const FIXTURE_MP4_PATH = path.join(WEB_ROOT, 'public/videos/showcase/ct26novl019744.mp4')

const TEST_ENV: Record<string, string | undefined> = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://www.365d4u.com',
  NEXT_PUBLIC_SITE_URL: 'https://www.365d4u.com',
  MEDUSA_BACKEND_URL: 'https://api.365d4u.test',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item319',
  STOREFRONT_COOKIE_SECRET: 'item319_test_secret_at_least_32_characters_long',
}

async function allocateFreePort(): Promise<number> {
  const srv = createNetServer()
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  const addr = srv.address() as AddressInfo
  const port = addr.port
  srv.close()
  await once(srv, 'close')
  return port
}

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.status > 0) return
    } catch {
      // Wait for server bind
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

describe('Item 319 Unit: Cover video validation, projection, waterfall sizing, and PDP isolation', () => {
  it('enforces zero backdrop-blur/backdrop-filter and Safari-safe frame-readiness guards in video components', () => {
    for (const rel of [
      'components/storefront/CardCoverVideo.tsx',
      'components/storefront/LazyAmbientVideo.tsx',
      'components/storefront/EditorialShowcaseCard.tsx',
      'components/storefront/ProductCard.tsx',
      'components/storefront/LiveSaleSection.tsx',
      'components/storefront/VideoShowcaseSection.tsx',
      'components/catalog/WaterfallProductCard.tsx',
    ]) {
      const src = readFileSync(path.join(SRC_ROOT, rel), 'utf8')
      const withoutComments = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|\s)\/\/.*$/gm, '')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(withoutComments),
        false,
        `Unexpected backdrop-blur/filter in ${rel}`
      )
    }

    const coverSrc = readFileSync(
      path.join(SRC_ROOT, 'components/storefront/CardCoverVideo.tsx'),
      'utf8'
    )
    assert.ok(coverSrc.includes('SafeMediaImage'))
    assert.ok(coverSrc.includes('data-cover-video-poster="true"'))
    assert.ok(coverSrc.includes('data-cover-video-ready='))
    assert.ok(coverSrc.includes('video.readyState >= 2'))
    assert.ok(coverSrc.includes('video.videoWidth > 0'))

    const lazySrc = readFileSync(
      path.join(SRC_ROOT, 'components/storefront/LazyAmbientVideo.tsx'),
      'utf8'
    )
    assert.ok(lazySrc.includes('data-lazy-video-ready='))
    assert.ok(lazySrc.includes('video.readyState >= 2'))
    assert.ok(lazySrc.includes('video.videoWidth > 0'))
  })

  it('validates cover_video_url strictly per Wave 1 contract and keeps it isolated from video_url/images', () => {
    assert.equal(toSafeCoverVideoUrl(COVER_VIDEO_A), COVER_VIDEO_A)
    assert.equal(toSafeCoverVideoUrl(COVER_VIDEO_B), COVER_VIDEO_B)
    assert.equal(toSafeCoverVideoUrl('https://img.365d4u.com/a/CLIP.MP4'), 'https://img.365d4u.com/a/CLIP.MP4')
    assert.equal(toSafeCoverVideoUrl('https://img.365d4u.com/a/clip.mp4?v=1'), null)
    assert.equal(toSafeCoverVideoUrl('https://img.365d4u.com/a/clip.mp4#t=1'), null)
    assert.equal(toSafeCoverVideoUrl('https://img.365d4u.com/a/clip.mov'), null)
    assert.equal(toSafeCoverVideoUrl('https://evil.example.com/clip.mp4'), null)
    assert.equal(toSafeCoverVideoUrl('https://user:pass@img.365d4u.com/clip.mp4'), null)
    assert.equal(toSafeCoverVideoUrl('https://img.365d4u.com/a/../clip.mp4'), null)

    const projected = projectProductCard({
      id: 'prod_cover_only',
      handle: 'cover-only',
      title: 'Cover Only Chain',
      thumbnail: THUMB_A,
      hover_image: HOVER_A,
      cover_video_url: COVER_VIDEO_A,
      video_url: DETAIL_VIDEO_B,
      video_width: 1080,
      video_height: 1920,
      currency_code: 'usd',
      from_price: '399.00',
      requires_quote: false,
      in_stock: true,
    })

    assert.ok(projected)
    assert.equal(projected.cover_video_url, COVER_VIDEO_A)
    assert.equal(projected.video_url, DETAIL_VIDEO_B)
    assert.equal(projected.video, DETAIL_VIDEO_B)
    assert.equal(projected.image, THUMB_A)
    assert.equal(projected.hoverImage, HOVER_A)
    assert.equal(projected.video_width, 1080)
    assert.equal(projected.video_height, 1920)

    // Cover-only product must NOT copy cover_video_url into video_url or video
    const coverOnlyNoDetail = projectProductCard({
      id: 'prod_cover_no_detail',
      handle: 'cover-no-detail',
      title: 'Cover No Detail',
      thumbnail: THUMB_A,
      cover_video_url: COVER_VIDEO_A,
      video_url: null,
      currency_code: 'usd',
      from_price: '299.00',
      requires_quote: false,
      in_stock: true,
    })
    assert.ok(coverOnlyNoDetail)
    assert.equal(coverOnlyNoDetail.cover_video_url, COVER_VIDEO_A)
    assert.equal(coverOnlyNoDetail.video_url, null)
    assert.equal(coverOnlyNoDetail.video, null)
  })

  it('strictly isolates cover_video dimensions from detail video_width/height and falls back to runtime probe when cover dims are null', () => {
    const withExplicitCoverDims = computeWaterfallAspectRatio({
      cover_video_url: COVER_VIDEO_A,
      cover_video_width: 720,
      cover_video_height: 720,
      video_url: DETAIL_VIDEO_B,
      video_width: 1080,
      video_height: 1920,
    })
    assert.deepEqual(withExplicitCoverDims, { ratio: 1, cssAspectRatio: '720 / 720' })

    const withoutCoverDimsButWithDetailDims = computeWaterfallAspectRatio({
      cover_video_url: COVER_VIDEO_A,
      cover_video_width: null,
      cover_video_height: null,
      video_url: DETAIL_VIDEO_B,
      video_width: 1080,
      video_height: 1920,
    })
    assert.deepEqual(withoutCoverDimsButWithDetailDims, {
      ratio: 1,
      cssAspectRatio: '1 / 1',
    })

    const withoutAnyDims = computeWaterfallAspectRatio({
      cover_video_url: COVER_VIDEO_A,
      video_url: DETAIL_VIDEO_B,
      video_width: null,
      video_height: null,
    })
    assert.deepEqual(withoutAnyDims, { ratio: 1, cssAspectRatio: '1 / 1' })

    const withoutCover = computeWaterfallAspectRatio({
      cover_video_url: null,
      video_url: LEGACY_WATERFALL_VIDEO,
      video_width: 1080,
      video_height: 1920,
    })
    assert.equal(withoutCover.ratio, 1080 / 1920)
    assert.equal(withoutCover.cssAspectRatio, '1080 / 1920')
  })

  it('preserves cover_video_url through catalog shelf BFF, wishlist BFF, shared wishlist, and hydrated product projection', async () => {
    const hydratedFromNative = projectHydratedWishlistProduct({
      id: 'prod_native_wish',
      handle: 'native-wish',
      title: 'Native Wish Piece',
      thumbnail: THUMB_A,
      cover_video_url: COVER_VIDEO_A,
      metadata: {
        catalog_cover_video: COVER_VIDEO_A,
        legacy: { video: DETAIL_VIDEO_B },
      },
      variants: [{ calculated_price: { calculated_amount: 420, currency_code: 'usd' } }],
    })
    assert.ok(hydratedFromNative)
    assert.equal(hydratedFromNative.cover_video_url, COVER_VIDEO_A)
    assert.equal(hydratedFromNative.video_url, DETAIL_VIDEO_B)

    // Catalog shelf BFF preserves cover_video_url
    const shelfRes = await handleCatalogShelfQuery(
      new Request('https://www.365d4u.com/shop/api/catalog-shelf?kind=tag&key=best-sellers'),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              products: [
                {
                  id: 'prod_shelf_1',
                  handle: 'shelf-1',
                  title: 'Shelf Cover Piece',
                  thumbnail: THUMB_A,
                  cover_video_url: COVER_VIDEO_A,
                  video_url: null,
                  currency_code: 'usd',
                  from_price: '250.00',
                  requires_quote: false,
                  in_stock: true,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
      }
    )
    assert.equal(shelfRes.status, 200)
    const shelfJson = (await shelfRes.json()) as { products: Array<{ cover_video_url?: string | null }> }
    assert.equal(shelfJson.products[0]?.cover_video_url, COVER_VIDEO_A)

    // Shared wishlist preserves cover_video_url
    const shared = await fetchSharedWishlist('33333333-3333-4333-8333-333333333333', {
      env: TEST_ENV,
      fetchImpl: async (input) => {
        const u = String(input)
        if (u.includes('/store/shared-wishlist/')) {
          return new Response(JSON.stringify({ ids: ['prod_wish_1'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(
          JSON.stringify({
            products: [
              {
                id: 'prod_wish_1',
                handle: 'wish-1',
                title: 'Wishlist Cover Piece',
                thumbnail: THUMB_A,
                cover_video_url: COVER_VIDEO_B,
                video_url: null,
                currency_code: 'usd',
                from_price: '310.00',
                requires_quote: false,
                in_stock: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      },
    })
    assert.equal(shared.status, 'ok')
    assert.equal(shared.products[0]?.cover_video_url, COVER_VIDEO_B)

    // Authenticated wishlist BFF preserves cover_video_url
    const wishRes = await handleWishlistGet(
      new Request('https://www.365d4u.com/account/api/wishlist', {
        headers: { Cookie: `${ACCESS_COOKIE_NAME}=at_item319_unit` },
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (input) => {
          const u = String(input)
          if (u.includes('/store/customers/me/wishlist')) {
            return new Response(JSON.stringify({ ids: ['prod_wish_1'] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          }
          return new Response(
            JSON.stringify({
              products: [
                {
                  id: 'prod_wish_1',
                  handle: 'wish-1',
                  title: 'Wishlist Cover Piece',
                  thumbnail: THUMB_A,
                  cover_video_url: COVER_VIDEO_B,
                  video_url: null,
                  currency_code: 'usd',
                  from_price: '310.00',
                  requires_quote: false,
                  in_stock: true,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )
    assert.equal(wishRes.status, 200)
    const wishJson = (await wishRes.json()) as { products: Array<{ cover_video_url?: string | null }> }
    assert.equal(wishJson.products[0]?.cover_video_url, COVER_VIDEO_B)
  })

  it('strictly excludes cover_video_url / metadata.catalog_cover_video from both legacy and canonical PDP projections', () => {
    const legacyDetail = projectProductDetail(
      {
        id: 'prod_pdp_legacy',
        handle: 'pdp-legacy',
        title: 'Legacy PDP Test',
        thumbnail: THUMB_A,
        images: [{ url: THUMB_A }],
        cover_video_url: COVER_VIDEO_A,
        metadata: {
          catalog_cover_video: COVER_VIDEO_A,
          legacy: { video: DETAIL_VIDEO_B },
        },
      },
      [
        {
          id: 'v1',
          title: 'Default',
          calculated_price: { calculated_amount: 300, currency_code: 'usd' },
        },
      ]
    )
    assert.ok(legacyDetail)
    assert.equal(
      legacyDetail.media.some((m) => m.url === COVER_VIDEO_A),
      false,
      'Legacy PDP media MUST NOT include cover video'
    )
    assert.equal(
      legacyDetail.media.some((m) => m.type === 'video' && m.url === DETAIL_VIDEO_B),
      true
    )

    const canonicalDetail = projectCanonicalProductDetail(
      {
        id: 'prod_pdp_canon',
        sales_channel_id: 'sc_default',
        region_id: 'reg_usd',
        handle: 'pdp-canon',
        title: 'Canonical PDP Test',
        subtitle: null,
        thumbnail: THUMB_A,
        hover_image: HOVER_A,
        cover_video_url: COVER_VIDEO_A,
        video_url: null,
        video_width: null,
        video_height: null,
        currency_code: 'usd',
        from_price: null,
        compare_at_price: null,
        has_price_range: false,
        is_ready_to_ship: false,
        requires_quote: true,
        custom_pricing: {
          pricing_mode: 'custom_quote',
          currency_code: 'usd',
          deposit_cents: null,
          estimated_total_min_cents: null,
          estimated_total_max_cents: null,
          estimated_price_note: null,
        },
        in_stock: false,
        sale: null,
        rating_avg: null,
        review_count: 0,
        favorites_count: 0,
        category_handles: ['high-custom'],
        created_at: '2026-12-20T00:00:00.000Z',
        description: '<p>Bespoke piece</p>',
        specifications: '',
        media: [{ type: 'image', url: THUMB_A }],
        options: [],
        categories: [{ id: 'pcat_hc', name: 'High Custom', handle: 'high-custom' }],
        tags: [],
        variants: [],
      },
      { id: 'reg_usd', name: 'US', currency_code: 'usd' }
    )
    assert.ok(canonicalDetail)
    assert.equal(
      canonicalDetail.media.some((m) => m.url === COVER_VIDEO_A || m.type === 'video'),
      false,
      'Canonical PDP media MUST NOT include cover video'
    )
  })
})

describe('Item 319 Playwright E2E: Home, Catalog Waterfall, Wishlist, Share Collection & PDP Isolation', () => {
  const CARD_COVER_AND_DETAIL = {
    id: 'prod_319_cover_and_detail',
    sales_channel_id: 'sc_default',
    region_id: 'reg_usd',
    handle: 'cover-and-detail-standard',
    title: 'Cuban Link Cover+Detail',
    subtitle: '14mm VVS Moissanite',
    thumbnail: THUMB_A,
    hover_image: HOVER_A,
    cover_video_url: COVER_VIDEO_A,
    video_url: DETAIL_VIDEO_B,
    video_width: 1080,
    video_height: 1920,
    currency_code: 'usd',
    from_price: '480.00',
    compare_at_price: '620.00',
    has_price_range: false,
    is_ready_to_ship: true,
    requires_quote: false,
    custom_pricing: null,
    in_stock: true,
    sale: { active: true, label: 'Live Offer', ends_at: '2026-12-28T00:00:00.000Z', remaining: 5, is_live: true },
    rating_avg: 4.9,
    review_count: 14,
    favorites_count: 42,
    category_handles: ['chains', 'ready-to-ship'],
    created_at: '2026-12-20T00:00:00.000Z',
  }

  const CARD_COVER_ONLY_CUSTOM = {
    id: 'prod_319_cover_only_custom',
    sales_channel_id: 'sc_default',
    region_id: 'reg_usd',
    handle: 'cover-only-custom',
    title: 'Bespoke Dragon Cover Only',
    subtitle: '18K Solid Gold',
    thumbnail: THUMB_B,
    hover_image: HOVER_B,
    cover_video_url: COVER_VIDEO_B,
    video_url: null,
    video_width: null,
    video_height: null,
    currency_code: 'usd',
    from_price: null,
    compare_at_price: null,
    has_price_range: false,
    is_ready_to_ship: false,
    requires_quote: true,
    custom_pricing: {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: null,
      estimated_total_min_cents: 180000,
      estimated_total_max_cents: 260000,
      estimated_price_note: null,
    },
    in_stock: false,
    sale: null,
    rating_avg: null,
    review_count: 0,
    favorites_count: 18,
    category_handles: ['high-custom'],
    created_at: '2026-12-19T00:00:00.000Z',
  }

  const CARD_LEGACY_VIDEO_ONLY = {
    id: 'prod_319_legacy_video',
    sales_channel_id: 'sc_default',
    region_id: 'reg_usd',
    handle: 'legacy-video-only',
    title: 'Tennis Chain Legacy Reel',
    subtitle: '5mm VVS',
    thumbnail: THUMB_A,
    hover_image: null,
    cover_video_url: null,
    video_url: LEGACY_WATERFALL_VIDEO,
    video_width: 1080,
    video_height: 1920,
    currency_code: 'usd',
    from_price: '360.00',
    compare_at_price: null,
    has_price_range: false,
    is_ready_to_ship: true,
    requires_quote: false,
    custom_pricing: null,
    in_stock: true,
    sale: null,
    rating_avg: 4.8,
    review_count: 9,
    favorites_count: 7,
    category_handles: ['chains', 'ready-to-ship'],
    created_at: '2026-12-18T00:00:00.000Z',
  }

  const CARD_PHOTO_ONLY = {
    id: 'prod_319_photo_only',
    sales_channel_id: 'sc_default',
    region_id: 'reg_usd',
    handle: 'photo-only-piece',
    title: 'Classic Signet Photo Only',
    subtitle: '925 Silver',
    thumbnail: THUMB_B,
    hover_image: HOVER_B,
    cover_video_url: null,
    video_url: null,
    video_width: null,
    video_height: null,
    currency_code: 'usd',
    from_price: '190.00',
    compare_at_price: null,
    has_price_range: false,
    is_ready_to_ship: true,
    requires_quote: false,
    custom_pricing: null,
    in_stock: true,
    sale: null,
    rating_avg: null,
    review_count: 0,
    favorites_count: 3,
    category_handles: ['chains'],
    created_at: '2026-12-17T00:00:00.000Z',
  }

  const ALL_CARDS = [
    CARD_COVER_AND_DETAIL,
    CARD_COVER_ONLY_CUSTOM,
    CARD_LEGACY_VIDEO_ONLY,
    CARD_PHOTO_ONLY,
  ]

  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let webOrigin = ''
  const cookieSecret = 'item319_e2e_cookie_secret_at_least_32_bytes'

  before(async () => {
    assert.ok(
      existsSync(path.join(WEB_ROOT, '.next/BUILD_ID')),
      'apps/web must be built before running Playwright E2E tests (run `npm run build` in apps/web)'
    )

    const nextPort = await allocateFreePort()
    webOrigin = `http://127.0.0.1:${nextPort}`

    upstream = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      res.setHeader('Content-Type', 'application/json')

      if (url.pathname === '/store/catalog/context') {
        res.end(
          JSON.stringify({
            region: { id: 'reg_usd', name: 'US', currency_code: 'usd', countries: [] },
            sales_channel_ids: ['sc_default'],
            default_sales_channel_id: 'sc_default',
          })
        )
        return
      }

      if (url.pathname === '/store/catalog/products') {
        const idsParam = url.searchParams.get('ids')
        const feed = url.searchParams.get('feed')
        let list = [...ALL_CARDS]
        if (idsParam) {
          const wanted = new Set(idsParam.split(','))
          list = list.filter((p) => wanted.has(p.id))
        } else if (feed === 'live') {
          list = [CARD_COVER_AND_DETAIL, CARD_PHOTO_ONLY]
        }
        res.end(
          JSON.stringify({
            products: list,
            count: list.length,
            limit: Number(url.searchParams.get('limit') || 24),
            offset: Number(url.searchParams.get('offset') || 0),
          })
        )
        return
      }

      if (url.pathname.startsWith('/store/catalog/products/')) {
        const handle = decodeURIComponent(url.pathname.slice('/store/catalog/products/'.length))
        if (handle === CARD_COVER_AND_DETAIL.handle) {
          // Wave 1 contract: detail response excludes cover_video_url and keeps detail video B + images
          const { cover_video_url: _omitted, ...rest } = CARD_COVER_AND_DETAIL
          res.end(
            JSON.stringify({
              region: { id: 'reg_usd', name: 'US', currency_code: 'usd' },
              product: {
                ...rest,
                description: '<p>Standard Cuban Link with detail showcase video.</p>',
                specifications: '<p>14mm VVS Moissanite</p>',
                media: [
                  { type: 'image', url: THUMB_A },
                  { type: 'video', url: DETAIL_VIDEO_B },
                ],
                options: [{ id: 'opt_len', title: 'Length', values: ['20in'] }],
                categories: [{ id: 'pcat_chains', name: 'Chains', handle: 'chains' }],
                tags: [],
                variants: [
                  {
                    id: 'var_cuban_20',
                    title: '20in',
                    sku: 'CUBAN-20',
                    options: [{ option_id: 'opt_len', value: '20in' }],
                    price: '480.00',
                    compare_at_price: '620.00',
                    in_stock: true,
                    sale: null,
                  },
                ],
              },
            })
          )
          return
        }
        if (handle === CARD_COVER_ONLY_CUSTOM.handle) {
          const { cover_video_url: _omitted, ...rest } = CARD_COVER_ONLY_CUSTOM
          res.end(
            JSON.stringify({
              region: { id: 'reg_usd', name: 'US', currency_code: 'usd' },
              product: {
                ...rest,
                description: '<p>Bespoke Dragon pendant with cover video only.</p>',
                specifications: '<p>18K Solid Gold</p>',
                media: [
                  { type: 'image', url: THUMB_B },
                  { type: 'image', url: HOVER_B },
                ],
                options: [],
                categories: [{ id: 'pcat_hc', name: 'High Custom', handle: 'high-custom' }],
                tags: [],
                variants: [],
              },
            })
          )
          return
        }
        res.statusCode = 404
        res.end(JSON.stringify({ message: 'Not found' }))
        return
      }

      if (url.pathname === '/store/product-categories') {
        res.end(
          JSON.stringify({
            product_categories: [
              { id: 'pcat_chains', handle: 'chains', name: 'Chains', parent_category_id: null, category_children: [] },
              { id: 'pcat_hc', handle: 'high-custom', name: 'High Custom', parent_category_id: null, category_children: [] },
            ],
          })
        )
        return
      }

      if (url.pathname === '/store/shared-wishlist/44444444-4444-4444-8444-444444444444') {
        res.end(JSON.stringify({ ids: [CARD_COVER_AND_DETAIL.id, CARD_PHOTO_ONLY.id] }))
        return
      }

      if (url.pathname === '/store/account/profile') {
        res.end(
          JSON.stringify({
            id: 'cus_319',
            email: 'buyer319@365d4u.test',
            first_name: 'Maya',
            last_name: 'Lin',
            phone: null,
            has_password: true,
            linked_providers: [],
            active_session_count: 1,
            custom_orders_summary: {
              active_count: 0,
              pending_review_count: 0,
              unpaid_balances_by_currency: [],
            },
          })
        )
        return
      }

      if (url.pathname === '/store/customers/me/wishlist' && req.method === 'GET') {
        res.end(JSON.stringify({ ids: [CARD_COVER_AND_DETAIL.id, CARD_PHOTO_ONLY.id] }))
        return
      }

      if (url.pathname === '/store/legacy') {
        const action = url.searchParams.get('action')
        if (action === 'homepage_settings') {
          res.end(
            JSON.stringify({
              data: {
                hot_tags: [
                  { id: 'tag_hot_1', name: 'Best Sellers', slug: 'best-sellers', count: 4 },
                  { id: 'tag_hot_2', name: 'Iced Chains', slug: 'iced-chains', count: 4 },
                ],
                collections: [
                  { id: 'col_1', name: 'Signature Chains', slug: 'signature-chains', count: 4 },
                ],
                videos: [
                  {
                    id: 'vid_showcase_1',
                    title: 'Iced Showcase Clip',
                    video_url: SHOWCASE_VIDEO,
                    poster_url: THUMB_A,
                  },
                ],
                top_ads: [],
              },
            })
          )
          return
        }
        if (action === 'reviews' || action === 'product_reviews') {
          res.end(JSON.stringify({ total: 0, current_page: 1, max_pages: 1, reviews: [] }))
          return
        }
        res.end(JSON.stringify({}))
        return
      }

      if (url.pathname === '/store/tracking/events') {
        res.statusCode = 202
        res.end(JSON.stringify({ event_id: 'evt_319', queued: false }))
        return
      }

      res.statusCode = 404
      res.end(JSON.stringify({ message: `Unhandled mock: ${url.pathname}` }))
    })

    await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', resolve))
    const upstreamPort = (upstream.address() as AddressInfo).port
    const upstreamOrigin = `http://127.0.0.1:${upstreamPort}`

    const nextBin = path.join(WEB_ROOT, 'node_modules/.bin/next')
    nextProc = spawn(nextBin, ['start', '-H', '127.0.0.1', '-p', String(nextPort)], {
      cwd: WEB_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: upstreamOrigin,
        NEXT_PUBLIC_MEDUSA_BACKEND_URL: upstreamOrigin,
        MEDUSA_PUBLISHABLE_KEY: 'pk_test_item319_e2e',
        NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item319_e2e',
        STOREFRONT_COOKIE_SECRET: cookieSecret,
        APP_ORIGIN: webOrigin,
        NEXT_PUBLIC_SITE_URL: webOrigin,
        ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
      },
      stdio: 'pipe',
    })

    await waitForHttp(`${webOrigin}/shop`)
    browser = await chromium.launch({ headless: true })
  })

  after(async () => {
    await browser?.close()
    if (nextProc && !nextProc.killed) {
      nextProc.kill('SIGTERM')
    }
    if (upstream) {
      await new Promise<void>((resolve) => upstream!.close(() => resolve()))
    }
  })

  it('renders exclusive cover video on homepage LiveSale, Fresh Drops, Whats Hot (incl. tab switch), and Collections', async () => {
    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()

    // Stub external CDN image/video requests cleanly so headless Chromium never hangs on external hosts
    await page.route(/\/_next\/image/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        headers: { 'cache-control': 'public, max-age=3600' },
        body: TINY_PNG,
      })
    })
    await page.route('https://img.365d4u.com/**', async (route) => {
      const url = route.request().url()
      if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(url)) {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
        return
      }
      await route.abort()
    })
    await page.route('https://img.3654u.top/**', async (route) => {
      const url = route.request().url()
      if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(url)) {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
        return
      }
      await route.fulfill({ status: 204, body: '' })
    })

    await page.goto(`${webOrigin}/`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-home-unified-section="fresh-drops"]')

    // 1. LiveSaleSection: cover card renders permanent poster underlay + frame-gated cover video (zero hover swap), photo card keeps image
    const liveCoverCard = page.locator(`[data-live-sale-card="${CARD_COVER_AND_DETAIL.id}"]`)
    assert.equal(await liveCoverCard.getAttribute('data-has-cover-video'), 'true')
    assert.equal(await liveCoverCard.locator('video[data-cover-video="true"]').count(), 1)
    assert.equal(await liveCoverCard.locator('img[data-cover-video-poster="true"]').count(), 1)
    assert.equal(await liveCoverCard.locator('img[data-hover-image="true"]').count(), 0)
    assert.equal(
      await liveCoverCard
        .locator('img[data-cover-video-poster="true"]')
        .evaluate((el) => getComputedStyle(el).opacity),
      '1'
    )
    assert.equal(
      await liveCoverCard.locator('video[data-cover-video="true"]').getAttribute('data-cover-video-ready'),
      'false'
    )
    assert.equal(
      await liveCoverCard
        .locator('video[data-cover-video="true"]')
        .evaluate((el) => getComputedStyle(el).opacity),
      '0'
    )
    assert.equal(
      await liveCoverCard.locator('video[data-cover-video="true"]').getAttribute('data-cover-video-url'),
      COVER_VIDEO_A
    )
    assert.equal(
      await liveCoverCard.locator('video[data-cover-video="true"]').getAttribute('poster'),
      null
    )

    const livePhotoCard = page.locator(`[data-live-sale-card="${CARD_PHOTO_ONLY.id}"]`)
    assert.equal(await livePhotoCard.locator('video[data-cover-video="true"]').count(), 0)
    assert.equal(await livePhotoCard.locator('img').count(), 1)

    // 2. Fresh Drops, What's Hot, Collections: EditorialShowcaseCard with cover_video_url keeps permanent poster underlay (zero hover swap) and hides video until decoded
    for (const section of ['fresh-drops', 'whats-hot', 'collections'] as const) {
      const coverCard = page
        .locator(`[data-home-unified-section="${section}"] [data-editorial-card="${section}"][data-has-cover-video="true"]`)
        .first()
      assert.equal(await coverCard.count(), 1, `Expected cover video card in ${section}`)
      assert.equal(await coverCard.getAttribute('data-has-hover-image'), null)
      assert.equal(await coverCard.locator('video[data-cover-video="true"]').count(), 1)
      assert.equal(await coverCard.locator('img[data-cover-video-poster="true"]').count(), 1)
      assert.equal(await coverCard.locator('img[data-hover-image="true"]').count(), 0)
      assert.equal(
        await coverCard
          .locator('img[data-cover-video-poster="true"]')
          .evaluate((el) => getComputedStyle(el).opacity),
        '1'
      )
      const videoAttrs = await coverCard.locator('video[data-cover-video="true"]').evaluate((el) => {
        const v = el as HTMLVideoElement
        return {
          muted: v.muted,
          loop: v.loop,
          playsInline: v.playsInline,
          poster: v.getAttribute('poster'),
          coverUrl: v.getAttribute('data-cover-video-url'),
          ready: v.getAttribute('data-cover-video-ready'),
          opacity: getComputedStyle(v).opacity,
          hasBackfaceHidden: v.className.includes('backface-hidden'),
        }
      })
      assert.equal(videoAttrs.muted, true)
      assert.equal(videoAttrs.loop, true)
      assert.equal(videoAttrs.playsInline, true)
      assert.equal(videoAttrs.poster, null)
      assert.equal(videoAttrs.coverUrl, COVER_VIDEO_A)
      assert.equal(videoAttrs.ready, 'false')
      assert.equal(videoAttrs.opacity, '0')
      assert.equal(videoAttrs.hasBackfaceHidden, false)

      // Photo-only card in same shelf retains standard image + hover behavior
      const photoCard = page
        .locator(`[data-home-unified-section="${section}"] [data-editorial-card="${section}"]:not([data-has-cover-video="true"])`)
        .last()
      assert.equal(await photoCard.locator('video[data-cover-video="true"]').count(), 0)
      assert.ok((await photoCard.locator('img').count()) >= 1)
    }

    // 3. Switch What's Hot tab -> BFF `/shop/api/catalog-shelf` preserves cover_video_url
    const secondHotTab = page.locator('[data-home-unified-section="whats-hot"] button[role="tab"]').nth(1)
    await secondHotTab.click()
    await page.waitForTimeout(300)
    const tabCoverCard = page
      .locator('[data-home-unified-section="whats-hot"] [data-editorial-card="whats-hot"][data-has-cover-video="true"]')
      .first()
    assert.equal(await tabCoverCard.locator('video[data-cover-video="true"]').count(), 1)
    assert.equal(await tabCoverCard.locator('img[data-cover-video-poster="true"]').count(), 1)
    assert.equal(await tabCoverCard.locator('img[data-hover-image="true"]').count(), 0)
    assert.equal(
      await tabCoverCard.locator('video[data-cover-video="true"]').getAttribute('data-cover-video-ready'),
      'false'
    )

    await context.close()
  })

  it('renders exclusive cover video on catalog waterfall (/shop, /product-category, /search) while keeping legacy video_url fallback', async () => {
    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    await page.route(/\/_next\/image/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        headers: { 'cache-control': 'public, max-age=3600' },
        body: TINY_PNG,
      })
    })
    await page.route('https://img.365d4u.com/**', async (route) => {
      const url = route.request().url()
      if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(url)) {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
        return
      }
      await route.abort()
    })
    await page.route('https://img.3654u.top/**', async (route) => {
      const url = route.request().url()
      if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(url)) {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
        return
      }
      await route.fulfill({ status: 204, body: '' })
    })

    for (const routePath of ['/shop', '/product-category/chains', '/search?q=cuban']) {
      // Wait for full stream commit (`load`) so routes with `loading.tsx` Suspense boundaries
      // finish swapping out Next.js's transient hidden `<div hidden id="S:...">` streaming chunk.
      await page.goto(`${webOrigin}${routePath}`, { waitUntil: 'load' })
      await page.waitForFunction(
        (id) =>
          document.querySelectorAll(`main [data-waterfall-card="${id}"]`).length === 1 &&
          document.querySelectorAll(`[data-waterfall-card="${id}"]`).length === 1,
        CARD_COVER_AND_DETAIL.id,
        { timeout: 10_000 }
      )

      // Card with cover_video_url + legacy video_url: cover video + permanent poster underlay, NO hover image, NO legacy detail video
      const coverCard = page.locator(`main [data-waterfall-card="${CARD_COVER_AND_DETAIL.id}"]`)
      assert.equal(await coverCard.getAttribute('data-has-cover-video'), 'true')
      assert.equal(await coverCard.getAttribute('data-has-hover-image'), null)
      assert.equal(await coverCard.locator('video[data-cover-video="true"]').count(), 1)
      assert.equal(await coverCard.locator('img[data-cover-video-poster="true"]').count(), 1)
      assert.equal(await coverCard.locator('img[data-hover-image="true"]').count(), 0)
      assert.equal(
        await coverCard
          .locator('img[data-cover-video-poster="true"]')
          .evaluate((el) => getComputedStyle(el).opacity),
        '1'
      )
      assert.equal(
        await coverCard.locator('video[data-cover-video="true"]').getAttribute('data-cover-video-ready'),
        'false'
      )
      assert.equal(
        await coverCard
          .locator('video[data-cover-video="true"]')
          .evaluate((el) => getComputedStyle(el).opacity),
        '0'
      )
      assert.equal(
        await coverCard.locator('video[data-cover-video="true"]').getAttribute('data-cover-video-url'),
        COVER_VIDEO_A
      )
      assert.equal(
        await coverCard.locator('video[data-cover-video="true"]').getAttribute('poster'),
        null
      )

      // Card without cover_video_url + WITH legacy video_url: preserves existing waterfall video + poster <img>
      const legacyCard = page.locator(`[data-waterfall-card="${CARD_LEGACY_VIDEO_ONLY.id}"]`)
      assert.equal(await legacyCard.getAttribute('data-has-cover-video'), null)
      assert.equal(await legacyCard.getAttribute('data-has-video'), 'true')
      assert.equal(await legacyCard.locator('video[data-cover-video="true"]').count(), 0)
      assert.equal(await legacyCard.locator('img').count(), 1)

      // Photo-only card: preserves image + hover image
      const photoCard = page.locator(`[data-waterfall-card="${CARD_PHOTO_ONLY.id}"]`)
      assert.equal(await photoCard.getAttribute('data-has-video'), 'false')
      assert.equal(await photoCard.getAttribute('data-has-hover-image'), 'true')
      assert.equal(await photoCard.locator('video').count(), 0)
      assert.equal(await photoCard.locator('img').count(), 1)
    }

    await context.close()
  })

  it('renders exclusive cover video on Wishlist and Shared Collection ProductCard', async () => {
    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    await context.addCookies([
      {
        name: ACCESS_COOKIE_NAME,
        value: 'at_item319_e2e',
        url: webOrigin,
      },
    ])
    const page = await context.newPage()
    await page.route(/\/_next\/image/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        headers: { 'cache-control': 'public, max-age=3600' },
        body: TINY_PNG,
      })
    })
    await page.route('https://img.365d4u.com/**', async (route) => {
      const url = route.request().url()
      if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(url)) {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
        return
      }
      await route.abort()
    })
    await page.route('https://img.3654u.top/**', async (route) => {
      const url = route.request().url()
      if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(url)) {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
        return
      }
      await route.fulfill({ status: 204, body: '' })
    })

    for (const routePath of [
      '/account/wishlist',
      '/share-collection?token=44444444-4444-4444-8444-444444444444',
    ]) {
      await page.goto(`${webOrigin}${routePath}`, { waitUntil: 'domcontentloaded' })
      await page.waitForSelector(`[data-product-card="${CARD_COVER_AND_DETAIL.id}"]`)

      const coverCard = page.locator(`[data-product-card="${CARD_COVER_AND_DETAIL.id}"]`)
      assert.equal(await coverCard.getAttribute('data-has-cover-video'), 'true')
      assert.equal(await coverCard.getAttribute('data-has-hover-image'), null)
      assert.equal(await coverCard.locator('video[data-cover-video="true"]').count(), 1)
      assert.equal(await coverCard.locator('img[data-cover-video-poster="true"]').count(), 1)
      assert.equal(await coverCard.locator('img[data-hover-image="true"]').count(), 0)
      assert.equal(
        await coverCard
          .locator('img[data-cover-video-poster="true"]')
          .evaluate((el) => getComputedStyle(el).opacity),
        '1'
      )
      assert.equal(
        await coverCard.locator('video[data-cover-video="true"]').getAttribute('data-cover-video-ready'),
        'false'
      )
      assert.equal(
        await coverCard
          .locator('video[data-cover-video="true"]')
          .evaluate((el) => getComputedStyle(el).opacity),
        '0'
      )
      assert.equal(
        await coverCard.locator('video[data-cover-video="true"]').getAttribute('data-cover-video-url'),
        COVER_VIDEO_A
      )
      assert.equal(
        await coverCard.locator('video[data-cover-video="true"]').getAttribute('poster'),
        null
      )

      const photoCard = page.locator(`[data-product-card="${CARD_PHOTO_ONLY.id}"]`)
      assert.equal(await photoCard.getAttribute('data-has-cover-video'), null)
      assert.equal(await photoCard.locator('video').count(), 0)
      assert.equal(await photoCard.locator('img').count(), 1)
    }

    await context.close()
  })

  it('prevents Fresh Drops black screen across scroll-down (>240px) -> scroll-up, stalled reload, and mid-load pause', async () => {
    const mp4Bytes = readFileSync(FIXTURE_MP4_PATH)
    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })

    let stallCoverVideo = false
    const pendingCoverResolvers: Array<() => void> = []

    await page.route(/\/_next\/image/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        headers: { 'cache-control': 'public, max-age=3600' },
        body: TINY_PNG,
      })
    })
    await page.route('https://img.365d4u.com/**', async (route) => {
      const url = route.request().url()
      if (
        url === THUMB_A ||
        url === THUMB_B ||
        url === HOVER_A ||
        url === HOVER_B ||
        /\/item319-(?:thumb|hover)-[ab]\.jpg(\?|$)/i.test(url)
      ) {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          headers: { 'cache-control': 'public, max-age=3600' },
          body: TINY_PNG,
        })
        return
      }
      if (url === COVER_VIDEO_A) {
        if (stallCoverVideo) {
          await new Promise<void>((resolve) => pendingCoverResolvers.push(resolve))
        }
        try {
          await route.fulfill({
            status: 200,
            contentType: 'video/mp4',
            headers: {
              'accept-ranges': 'bytes',
              'cache-control': 'no-store',
            },
            body: mp4Bytes,
          })
        } catch {
          // Route may close if page closed
        }
        return
      }
      await route.abort()
    })
    await page.route('https://img.3654u.top/**', async (route) => {
      const url = route.request().url()
      if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(url)) {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
        return
      }
      await route.fulfill({ status: 204, body: '' })
    })

    await page.goto(`${webOrigin}/`, { waitUntil: 'load' })
    await page.waitForSelector('[data-home-unified-section="fresh-drops"]')

    // Ensure enough vertical travel so Fresh Drops scrolls >600px (>240px mount buffer) above the viewport
    await page.evaluate(() => {
      const main = document.querySelector('main')
      if (main) main.style.paddingBottom = '2600px'
    })

    const freshCard = page
      .locator('[data-home-unified-section="fresh-drops"] [data-editorial-card="fresh-drops"][data-has-cover-video="true"]')
      .first()
    const posterImg = freshCard.locator('img[data-cover-video-poster="true"]')
    const coverVideo = freshCard.locator('video[data-cover-video="true"]')

    // 1. Scroll Fresh Drops into view and verify real decoded playback reveals <video> while poster stays opacity: 1 underneath
    await freshCard.evaluate((el) => el.scrollIntoView({ behavior: 'instant', block: 'center' }))
    await page.waitForFunction(
      () => {
        const v = document.querySelector(
          '[data-home-unified-section="fresh-drops"] video[data-cover-video="true"]'
        ) as HTMLVideoElement | null
        return Boolean(
          v &&
            v.getAttribute('data-cover-video-ready') === 'true' &&
            v.readyState >= 2 &&
            v.videoWidth > 0
        )
      },
      { timeout: 10_000 }
    )
    await page.waitForTimeout(260)

    const playingState = await freshCard.evaluate((card) => {
      const img = card.querySelector('img[data-cover-video-poster="true"]') as HTMLImageElement
      const vid = card.querySelector('video[data-cover-video="true"]') as HTMLVideoElement
      return {
        imgComplete: img.complete,
        imgWidth: img.naturalWidth,
        imgOpacity: getComputedStyle(img).opacity,
        vidReady: vid.getAttribute('data-cover-video-ready'),
        vidOpacity: getComputedStyle(vid).opacity,
        vidReadyState: vid.readyState,
        vidWidth: vid.videoWidth,
      }
    })
    assert.equal(playingState.imgComplete, true)
    assert.ok(playingState.imgWidth > 0)
    assert.equal(playingState.imgOpacity, '1')
    assert.equal(playingState.vidReady, 'true')
    assert.equal(playingState.vidOpacity, '1')
    assert.ok(playingState.vidReadyState >= 2)
    assert.ok(playingState.vidWidth > 0)

    // 2. Scroll down well past the +-240px mount zone -> decoder releases and video drops immediately to opacity: 0
    stallCoverVideo = true
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }))
    await page.waitForFunction(
      () => {
        const v = document.querySelector(
          '[data-home-unified-section="fresh-drops"] video[data-cover-video="true"]'
        ) as HTMLVideoElement | null
        return Boolean(
          v &&
            v.getAttribute('data-cover-video-mounted') === 'false' &&
            v.getAttribute('data-cover-video-ready') === 'false' &&
            !v.hasAttribute('src')
        )
      },
      { timeout: 5_000 }
    )
    await page.waitForTimeout(260)
    assert.equal(await coverVideo.evaluate((el) => getComputedStyle(el).opacity), '0')

    // 3. Scroll BACK UP while MP4 is stalled -> play() runs at readyState === 0; video MUST stay opacity: 0 and poster MUST stay opacity: 1
    await freshCard.evaluate((el) => el.scrollIntoView({ behavior: 'instant', block: 'center' }))
    await page.waitForFunction(
      () => {
        const v = document.querySelector(
          '[data-home-unified-section="fresh-drops"] video[data-cover-video="true"]'
        ) as HTMLVideoElement | null
        return Boolean(
          v &&
            v.getAttribute('data-cover-video-mounted') === 'true' &&
            v.hasAttribute('src')
        )
      },
      { timeout: 5_000 }
    )
    // Wait past WaterfallVideoProvider's 100ms promote debounce so play() has fired while MP4 is stalled
    await page.waitForTimeout(300)

    const stalledPlayState = await freshCard.evaluate((card) => {
      const img = card.querySelector('img[data-cover-video-poster="true"]') as HTMLImageElement
      const vid = card.querySelector('video[data-cover-video="true"]') as HTMLVideoElement
      return {
        imgOpacity: getComputedStyle(img).opacity,
        imgWidth: img.naturalWidth,
        vidReady: vid.getAttribute('data-cover-video-ready'),
        vidOpacity: getComputedStyle(vid).opacity,
        vidReadyState: vid.readyState,
        vidHasSrc: vid.hasAttribute('src'),
      }
    })
    assert.equal(stalledPlayState.vidHasSrc, true)
    assert.equal(stalledPlayState.vidReadyState, 0)
    assert.equal(stalledPlayState.vidReady, 'false')
    assert.equal(stalledPlayState.vidOpacity, '0')
    assert.equal(stalledPlayState.imgOpacity, '1')
    assert.ok(stalledPlayState.imgWidth > 0)

    // 4. Simulate mid-load pause() while still mounted at readyState === 0 -> poster MUST stay visible (zero stuck black box)
    await coverVideo.evaluate((el) => {
      ;(el as HTMLVideoElement).pause()
    })
    await page.waitForTimeout(150)
    assert.equal(await coverVideo.getAttribute('data-cover-video-ready'), 'false')
    assert.equal(await coverVideo.evaluate((el) => getComputedStyle(el).opacity), '0')
    assert.equal(await posterImg.evaluate((el) => getComputedStyle(el).opacity), '1')
    assert.ok((await posterImg.evaluate((el) => (el as HTMLImageElement).naturalWidth)) > 0)

    // 5. Unstall MP4 and resume playback -> video decodes and transitions cleanly back to opacity: 1
    stallCoverVideo = false
    while (pendingCoverResolvers.length > 0) {
      pendingCoverResolvers.shift()?.()
    }
    await coverVideo.evaluate((el) => {
      ;(el as HTMLVideoElement).play().catch(() => {})
    })
    await page.waitForFunction(
      () => {
        const v = document.querySelector(
          '[data-home-unified-section="fresh-drops"] video[data-cover-video="true"]'
        ) as HTMLVideoElement | null
        return Boolean(
          v &&
            v.getAttribute('data-cover-video-ready') === 'true' &&
            v.readyState >= 2 &&
            v.videoWidth > 0
        )
      },
      { timeout: 10_000 }
    )
    await page.waitForTimeout(260)
    assert.equal(await coverVideo.evaluate((el) => getComputedStyle(el).opacity), '1')
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(
      consoleErrors.filter((msg) => !msg.includes('Failed to load resource')),
      []
    )

    await context.close()
  })

  it('gates LazyAmbientVideo opacity behind decoded frame readiness and keeps poster underlay visible during stalled load & emptied reset', async () => {
    const mp4Bytes = readFileSync(FIXTURE_MP4_PATH)
    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    let stallShowcaseVideo = true
    const pendingShowcaseResolvers: Array<() => void> = []

    await page.route(/\/_next\/image/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        headers: { 'cache-control': 'public, max-age=3600' },
        body: TINY_PNG,
      })
    })
    await page.route('https://img.365d4u.com/**', async (route) => {
      const url = route.request().url()
      if (url === THUMB_A || url === THUMB_B || url === HOVER_A || url === HOVER_B) {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
        return
      }
      if (url === SHOWCASE_VIDEO) {
        if (stallShowcaseVideo) {
          await new Promise<void>((resolve) => pendingShowcaseResolvers.push(resolve))
        }
        try {
          await route.fulfill({
            status: 200,
            contentType: 'video/mp4',
            headers: { 'accept-ranges': 'bytes', 'cache-control': 'no-store' },
            body: mp4Bytes,
          })
        } catch {
          // Route may close if page closed
        }
        return
      }
      await route.abort()
    })
    await page.route('https://img.3654u.top/**', async (route) => {
      const url = route.request().url()
      if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(url)) {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
        return
      }
      await route.fulfill({ status: 204, body: '' })
    })

    await page.goto(`${webOrigin}/`, { waitUntil: 'load' })
    const showcaseSection = page.locator('section[aria-label="Jewelry Video Showcase"]')
    await showcaseSection.waitFor()
    await showcaseSection.evaluate((el) => el.scrollIntoView({ behavior: 'instant', block: 'center' }))

    const lazyPoster = showcaseSection.locator('img[data-lazy-video-poster="true"]').first()
    const lazyVideo = showcaseSection.locator('video[data-lazy-ambient-video="true"]').first()

    // While showcase MP4 is stalled at readyState === 0: poster underlay is opacity: 1 and <video> stays opacity: 0
    await page.waitForFunction(
      () => {
        const v = document.querySelector(
          'section[aria-label="Jewelry Video Showcase"] video[data-lazy-ambient-video="true"]'
        ) as HTMLVideoElement | null
        return Boolean(v && v.getAttribute('data-lazy-video-active') === 'true')
      },
      { timeout: 5_000 }
    )
    await page.waitForTimeout(200)

    assert.equal(await lazyPoster.evaluate((el) => getComputedStyle(el).opacity), '1')
    assert.ok((await lazyPoster.evaluate((el) => (el as HTMLImageElement).naturalWidth)) > 0)
    assert.equal(await lazyVideo.getAttribute('data-lazy-video-ready'), 'false')
    assert.equal(await lazyVideo.evaluate((el) => getComputedStyle(el).opacity), '0')
    assert.equal(
      await lazyVideo.evaluate((el) => el.className.includes('backface-hidden')),
      false
    )

    // Mid-load pause keeps video hidden and poster visible
    await lazyVideo.evaluate((el) => {
      ;(el as HTMLVideoElement).pause()
    })
    await page.waitForTimeout(100)
    assert.equal(await lazyVideo.getAttribute('data-lazy-video-ready'), 'false')
    assert.equal(await lazyVideo.evaluate((el) => getComputedStyle(el).opacity), '0')

    // Release stalled MP4 and play -> transitions to data-lazy-video-ready="true" and opacity: 1
    stallShowcaseVideo = false
    while (pendingShowcaseResolvers.length > 0) {
      pendingShowcaseResolvers.shift()?.()
    }
    await lazyVideo.evaluate((el) => {
      ;(el as HTMLVideoElement).play().catch(() => {})
    })
    await page.waitForFunction(
      () => {
        const v = document.querySelector(
          'section[aria-label="Jewelry Video Showcase"] video[data-lazy-ambient-video="true"]'
        ) as HTMLVideoElement | null
        return Boolean(
          v &&
            v.getAttribute('data-lazy-video-ready') === 'true' &&
            v.readyState >= 2 &&
            v.videoWidth > 0
        )
      },
      { timeout: 10_000 }
    )
    await page.waitForTimeout(260)
    assert.equal(await lazyVideo.evaluate((el) => getComputedStyle(el).opacity), '1')

    // Emptied event drops video back to opacity: 0 immediately so poster shows through
    await lazyVideo.evaluate((el) => {
      el.dispatchEvent(new Event('emptied'))
    })
    await page.waitForTimeout(260)
    assert.equal(await lazyVideo.getAttribute('data-lazy-video-ready'), 'false')
    assert.equal(await lazyVideo.evaluate((el) => getComputedStyle(el).opacity), '0')
    assert.equal(await lazyPoster.evaluate((el) => getComputedStyle(el).opacity), '1')
    assert.deepEqual(pageErrors, [])

    await context.close()
  })

  it('strictly isolates both standard and custom /product/[handle] galleries from cover_video_url', async () => {
    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    await page.route(/\/_next\/image/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        headers: { 'cache-control': 'public, max-age=3600' },
        body: TINY_PNG,
      })
    })
    await page.route('https://img.365d4u.com/**', async (route) => {
      const url = route.request().url()
      if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(url)) {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
        return
      }
      await route.abort()
    })
    await page.route('https://img.3654u.top/**', async (route) => {
      const url = route.request().url()
      if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(url)) {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        })
        return
      }
      await route.fulfill({ status: 204, body: '' })
    })

    // 1. Standard PDP with cover A + detail B -> MUST NOT contain cover A anywhere; keeps detail B
    await page.goto(`${webOrigin}/product/${CARD_COVER_AND_DETAIL.handle}`, {
      waitUntil: 'domcontentloaded',
    })
    await page.waitForSelector('h1')
    const stdHtml = await page.content()
    assert.equal(stdHtml.includes(COVER_VIDEO_A), false, 'Standard PDP MUST NOT contain cover video A')
    assert.equal(stdHtml.includes(DETAIL_VIDEO_B), true, 'Standard PDP should keep detail video B')

    // 2. Custom Quote PDP with cover B only (no detail video) -> MUST NOT contain cover B and zero gallery videos
    await page.goto(`${webOrigin}/product/${CARD_COVER_ONLY_CUSTOM.handle}`, {
      waitUntil: 'domcontentloaded',
    })
    await page.waitForSelector('h1')
    const customHtml = await page.content()
    assert.equal(customHtml.includes(COVER_VIDEO_B), false, 'Custom PDP MUST NOT contain cover video B')
    assert.equal(await page.locator('[data-testid="custom-pdp-theater-video"]').count(), 0)
    assert.equal(await page.locator('video[data-cover-video="true"]').count(), 0)

    await context.close()
  })
})
