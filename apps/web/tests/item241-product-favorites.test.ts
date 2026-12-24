import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import net, { type AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import type { StoreCustomProductPricing } from '../../../packages/contracts/src/custom-product-pricing.ts'
import {
  executePdpWishlistClick,
  replayPendingWishlistSave,
  resolvePdpWishlistClickAction,
  savePendingWishlistIntent,
} from '../src/lib/account-api.ts'
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
} from '../src/lib/bff-auth.ts'
import {
  projectCanonicalProductDetail,
  projectHydratedWishlistProduct,
  projectProductDetail,
} from '../src/lib/catalog-api.ts'
import {
  formatFavoritesAriaLabel,
  formatFavoritesCount,
  normalizeFavoritesCount,
} from '../src/lib/format.ts'
import { projectProductCard } from '../src/lib/storefront-api.ts'
import { handleWishlistGet, handleWishlistPost } from '../src/lib/wishlist-bff.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

const TEST_ENV: Record<string, string> = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://www.365d4u.com',
  MEDUSA_BACKEND_URL: 'https://medusa.internal.test',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item241',
  STOREFRONT_COOKIE_SECRET: 'item241_test_secret_at_least_32_characters_long',
}

const PRICING_HIGH_TICKET: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: 10000,
  estimated_total_min_cents: 1250095,
  estimated_total_max_cents: 1850099,
  estimated_price_note:
    'Final quote depends on diamond carat weight, gold purity, and custom clasp engraving.',
  self_serve_deposit_enabled: false,
}

const PRICING_RANGE_DEPOSIT: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: 10000,
  estimated_total_min_cents: 95000,
  estimated_total_max_cents: 150000,
  estimated_price_note:
    'Individually engineered with 3D CAD approval and insured global delivery.',
  self_serve_deposit_enabled: true,
}

const PRICING_QUOTE_ONLY: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: null,
  estimated_total_min_cents: null,
  estimated_total_max_cents: null,
  estimated_price_note: null,
  self_serve_deposit_enabled: false,
}

const MOCK_JEWELRY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800">
  <defs>
    <radialGradient id="g" cx="50%" cy="42%" r="58%">
      <stop offset="0%" stop-color="#272727"/>
      <stop offset="100%" stop-color="#0B0B0B"/>
    </radialGradient>
  </defs>
  <rect width="800" height="800" fill="url(#g)"/>
  <circle cx="400" cy="360" r="150" fill="none" stroke="#E5E5E5" stroke-width="14"/>
  <polygon points="400,230 470,360 400,490 330,360" fill="none" stroke="#FFFFFF" stroke-width="10"/>
  <text x="400" y="615" text-anchor="middle" fill="#D4D4D4" font-family="sans-serif" font-size="24" letter-spacing="8">365D4U ATELIER</text>
</svg>`

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function createMemoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as AddressInfo
      const port = addr.port
      srv.close((err) => {
        if (err) reject(err)
        else resolve(port)
      })
    })
  })
}

describe('Item 241 Wave 2: Favorites DTO, formatter & BFF passthrough', () => {
  it('normalizes and formats favorites counts safely across positive, zero, missing, and malformed inputs', () => {
    assert.equal(normalizeFavoritesCount(0), 0)
    assert.equal(normalizeFavoritesCount(87), 87)
    assert.equal(normalizeFavoritesCount(1240), 1240)
    assert.equal(normalizeFavoritesCount('248'), 248)
    assert.equal(normalizeFavoritesCount(undefined), 0)
    assert.equal(normalizeFavoritesCount(null), 0)
    assert.equal(normalizeFavoritesCount(-4), 0)
    assert.equal(normalizeFavoritesCount(12.5), 0)
    assert.equal(normalizeFavoritesCount(Number.NaN), 0)
    assert.equal(normalizeFavoritesCount('abc'), 0)

    assert.equal(formatFavoritesCount(87), '87')
    assert.equal(formatFavoritesCount(248), '248')
    assert.equal(formatFavoritesCount(1240), '1,240')
    assert.equal(formatFavoritesAriaLabel(1), '1 favorite')
    assert.equal(formatFavoritesAriaLabel(248), '248 favorites')
    assert.equal(formatFavoritesAriaLabel(1240), '1,240 favorites')
  })

  it('passes favorites_count through projectProductCard, projectCanonicalProductDetail, projectProductDetail, and projectHydratedWishlistProduct with 0 fallback', () => {
    const positiveCard = projectProductCard({
      id: 'prod_fav_1',
      handle: 'diamond-pendant',
      title: 'Diamond Pendant',
      from_price: '290.00',
      currency_code: 'USD',
      requires_quote: false,
      favorites_count: 248,
    })
    assert.ok(positiveCard)
    assert.equal(positiveCard.favoritesCount, 248)

    const zeroCard = projectProductCard({
      id: 'prod_fav_0',
      handle: 'zero-pendant',
      title: 'Zero Pendant',
      from_price: '290.00',
      currency_code: 'USD',
      requires_quote: false,
      favorites_count: 0,
    })
    assert.ok(zeroCard)
    assert.equal(zeroCard.favoritesCount, 0)

    const missingCard = projectProductCard({
      id: 'prod_fav_missing',
      handle: 'legacy-pendant',
      title: 'Legacy Pendant',
      from_price: '290.00',
      currency_code: 'USD',
      requires_quote: false,
    })
    assert.ok(missingCard)
    assert.equal(missingCard.favoritesCount, 0)

    const canonicalDetail = projectCanonicalProductDetail(
      {
        id: 'prod_detail_87',
        sales_channel_id: 'sc_default',
        region_id: 'reg_usd',
        handle: 'lion-medallion',
        title: 'Lion Medallion',
        subtitle: null,
        thumbnail: 'https://img.365d4u.com/lion.jpg',
        hover_image: null,
        currency_code: 'usd',
        from_price: null,
        compare_at_price: null,
        has_price_range: false,
        is_ready_to_ship: false,
        requires_quote: true,
        custom_pricing: PRICING_RANGE_DEPOSIT,
        in_stock: false,
        sale: null,
        rating_avg: 5,
        review_count: 14,
        favorites_count: 87,
        category_handles: ['high-custom'],
        created_at: '2026-12-10T00:00:00.000Z',
        description: '',
        specifications: '',
        media: [{ type: 'image', url: 'https://img.365d4u.com/lion.jpg' }],
        options: [],
        categories: [{ id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' }],
        tags: [],
        variants: [],
      },
      { id: 'reg_usd', name: 'US', currency_code: 'usd' }
    )
    assert.ok(canonicalDetail)
    assert.equal(canonicalDetail.favoritesCount, 87)

    const canonicalMissingDetail = projectCanonicalProductDetail(
      {
        id: 'prod_detail_missing',
        sales_channel_id: 'sc_default',
        region_id: 'reg_usd',
        handle: 'plain-medallion',
        title: 'Plain Medallion',
        subtitle: null,
        thumbnail: 'https://img.365d4u.com/plain.jpg',
        hover_image: null,
        currency_code: 'usd',
        from_price: null,
        compare_at_price: null,
        has_price_range: false,
        is_ready_to_ship: false,
        requires_quote: true,
        custom_pricing: PRICING_QUOTE_ONLY,
        in_stock: false,
        sale: null,
        rating_avg: null,
        review_count: 0,
        category_handles: ['high-custom'],
        created_at: '2026-12-10T00:00:00.000Z',
        description: '',
        specifications: '',
        media: [{ type: 'image', url: 'https://img.365d4u.com/plain.jpg' }],
        options: [],
        categories: [{ id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' }],
        tags: [],
        variants: [],
      },
      { id: 'reg_usd', name: 'US', currency_code: 'usd' }
    )
    assert.ok(canonicalMissingDetail)
    assert.equal(canonicalMissingDetail.favoritesCount, 0)

    const nativeDetail = projectProductDetail(
      {
        id: 'prod_native_42',
        handle: 'native-ring',
        title: 'Native Ring',
        requires_quote: true,
        favorites_count: 42,
      },
      []
    )
    assert.ok(nativeDetail)
    assert.equal(nativeDetail.favoritesCount, 42)

    const hydratedWishlist = projectHydratedWishlistProduct({
      id: 'prod_wish_1240',
      handle: 'wish-chain',
      title: 'Wish Chain',
      requires_quote: true,
      favorites_count: 1240,
      variants: [],
    })
    assert.ok(hydratedWishlist)
    assert.equal(hydratedWishlist.favoritesCount, 1240)
  })

  it('preserves authoritative favorites_count through POST/GET /account/api/wishlist BFF and account-api helpers', async () => {
    const authCookie = `${ACCESS_COOKIE_NAME}=at_fav_1; ${REFRESH_COOKIE_NAME}=rt_fav_1`
    const capturedActions: string[] = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/store/customers/me/wishlist') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body ?? '{}')) as {
          product_id: string
          action?: string
        }
        capturedActions.push(parsed.action ?? 'omitted')
        const saved = parsed.action !== 'remove'
        return jsonResp({
          ids: saved ? [parsed.product_id] : [],
          saved,
          favorites_count: saved ? 88 : 87,
        })
      }
      if (url.includes('/store/customers/me/wishlist') && init?.method === 'GET') {
        return jsonResp({ ids: ['prod_fav_87'] })
      }
      if (url.includes('/store/catalog/products?ids=')) {
        return jsonResp({
          products: [
            {
              id: 'prod_fav_87',
              handle: 'lion-medallion',
              title: 'Lion Medallion',
              from_price: null,
              currency_code: 'usd',
              requires_quote: true,
              custom_pricing: PRICING_RANGE_DEPOSIT,
              favorites_count: 87,
            },
          ],
          count: 1,
          limit: 1,
          offset: 0,
        })
      }
      return jsonResp({ message: 'Not found' }, 404)
    }

    for (const action of ['save', 'add', 'toggle', 'remove'] as const) {
      const res = await handleWishlistPost(
        new Request('https://www.365d4u.com/account/api/wishlist', {
          method: 'POST',
          headers: {
            Origin: 'https://www.365d4u.com',
            'Content-Type': 'application/json',
            Cookie: authCookie,
          },
          body: JSON.stringify({ product_id: 'prod_fav_87', action }),
        }),
        { env: TEST_ENV, fetchImpl: mockFetch }
      )
      assert.equal(res.status, 200)
      const body = (await res.json()) as {
        ids: string[]
        saved: boolean
        favorites_count?: number
      }
      assert.equal(body.favorites_count, action === 'remove' ? 87 : 88)
      assert.equal(body.saved, action !== 'remove')
    }
    assert.deepEqual(capturedActions, ['save', 'add', 'toggle', 'remove'])

    const getRes = await handleWishlistGet(
      new Request('https://www.365d4u.com/account/api/wishlist', {
        method: 'GET',
        headers: { Cookie: authCookie },
      }),
      { env: TEST_ENV, fetchImpl: mockFetch }
    )
    assert.equal(getRes.status, 200)
    const getBody = (await getRes.json()) as {
      ids: string[]
      products: Array<{ id: string; favoritesCount: number }>
    }
    assert.equal(getBody.products.length, 1)
    assert.equal(getBody.products[0].favoritesCount, 87)

    // Client helpers executePdpWishlistClick & replayPendingWishlistSave forward favoritesCount
    const clickOutcome = await executePdpWishlistClick({
      productId: 'prod_fav_87',
      savedInWishlist: false,
      fetchImpl: async () =>
        jsonResp({ ids: ['prod_fav_87'], saved: true, favorites_count: 88 }),
    })
    assert.equal(clickOutcome.saved, true)
    assert.equal(clickOutcome.favoritesCount, 88)

    const storage = createMemoryStorage()
    savePendingWishlistIntent(
      { productId: 'prod_fav_87', returnTo: '/product/lion-medallion?wishlist=pending' },
      storage
    )
    const replay = await replayPendingWishlistSave('prod_fav_87', {
      storage,
      fetchImpl: async () =>
        jsonResp({ ids: ['prod_fav_87'], saved: true, favorites_count: 89 }),
    })
    assert.equal(replay.replayed, true)
    assert.equal(replay.ok, true)
    if (replay.replayed && replay.ok) {
      assert.equal(replay.favoritesCount, 89)
    }
  })

  it('normalizes missing or invalid favorites_count to 0 consistently across BFF mutations, normal click, and login replay while leaving share and error payloads untouched', async () => {
    const authCookie = `${ACCESS_COOKIE_NAME}=at_fav_1; ${REFRESH_COOKIE_NAME}=rt_fav_1`

    // 1. Missing and invalid (-1) favorites_count on successful product write -> normalized to 0
    for (const upstreamPayload of [
      { ids: ['prod_fav_87'], saved: true },
      { ids: ['prod_fav_87'], saved: true, favorites_count: -1 },
      { ids: ['prod_fav_87'], saved: true, favorites_count: 'invalid' },
    ]) {
      const res = await handleWishlistPost(
        new Request('https://www.365d4u.com/account/api/wishlist', {
          method: 'POST',
          headers: {
            Origin: 'https://www.365d4u.com',
            'Content-Type': 'application/json',
            Cookie: authCookie,
          },
          body: JSON.stringify({ product_id: 'prod_fav_87', action: 'save' }),
        }),
        { env: TEST_ENV, fetchImpl: async () => jsonResp(upstreamPayload, 200) }
      )
      assert.equal(res.status, 200)
      const body = (await res.json()) as Record<string, unknown>
      assert.equal(body.favorites_count, 0)
      assert.equal(body.saved, true)

      // Client helpers (normal click vs login replay) behave identically -> favoritesCount === 0
      const clickOutcome = await executePdpWishlistClick({
        productId: 'prod_fav_87',
        savedInWishlist: false,
        fetchImpl: async () => jsonResp(upstreamPayload, 200),
      })
      assert.equal(clickOutcome.saved, true)
      assert.equal(clickOutcome.favoritesCount, 0)

      const storage = createMemoryStorage()
      savePendingWishlistIntent(
        { productId: 'prod_fav_87', returnTo: '/product/lion-medallion?wishlist=pending' },
        storage
      )
      const replayOutcome = await replayPendingWishlistSave('prod_fav_87', {
        storage,
        fetchImpl: async () => jsonResp(upstreamPayload, 200),
      })
      assert.equal(replayOutcome.replayed, true)
      assert.equal(replayOutcome.ok, true)
      if (replayOutcome.replayed && replayOutcome.ok) {
        assert.equal(replayOutcome.favoritesCount, 0)
      }
    }

    // 2. action: "share" remains untouched (no favorites_count injected)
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
        fetchImpl: async () => jsonResp({ token: 'share_tok_1', expires_at: 1999999999 }, 200),
      }
    )
    assert.equal(shareRes.status, 200)
    const shareBody = (await shareRes.json()) as Record<string, unknown>
    assert.deepEqual(shareBody, { token: 'share_tok_1', expires_at: 1999999999 })
    assert.equal('favorites_count' in shareBody, false)

    // 3. Error responses remain untouched (no favorites_count injected)
    const errRes = await handleWishlistPost(
      new Request('https://www.365d4u.com/account/api/wishlist', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: authCookie,
        },
        body: JSON.stringify({ product_id: 'prod_fav_87', action: 'save' }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          jsonResp({ code: 'INTERNAL_ERROR', message: 'Upstream failure' }, 500),
      }
    )
    assert.equal(errRes.status, 500)
    const errBody = (await errRes.json()) as Record<string, unknown>
    assert.equal('favorites_count' in errBody, false)

    // 4. Ordinary PDP click resolves explicit save/remove (never ambiguous toggle)
    assert.deepEqual(
      resolvePdpWishlistClickAction({
        productId: 'prod_fav_87',
        savedInWishlist: false,
        wishlistPending: false,
      }),
      { action: 'save', isPendingSaveRetry: false }
    )
    assert.deepEqual(
      resolvePdpWishlistClickAction({
        productId: 'prod_fav_87',
        savedInWishlist: true,
        wishlistPending: false,
      }),
      { action: 'remove', isPendingSaveRetry: false }
    )
  })

  it('enforces zero backdrop-blur across all modified Item 241 UI components', () => {
    const files = [
      'src/components/catalog/WaterfallProductCard.tsx',
      'src/components/storefront/ProductCard.tsx',
      'src/components/storefront/EditorialShowcaseCard.tsx',
      'src/components/pdp/ProductDetailClient.tsx',
      'src/components/pdp/ProductStickyActionBar.tsx',
    ]
    for (const relPath of files) {
      const src = readFileSync(path.join(WEB_ROOT, relPath), 'utf8')
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1')
      assert.equal(
        /backdrop-blur|backdropFilter/.test(stripped),
        false,
        `${relPath} must not introduce backdrop-blur`
      )
    }
  })
})

describe('Item 241 Wave 2: Real Next.js + Playwright Chromium regressions (cards, PDP wishlist toggle & rollback, 360px/390px/1440px)', () => {
  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let page: Page | null = null
  let workspace: string | null = null
  let origin = ''

  const CATALOG_FIXTURES = [
    {
      id: 'prod_fav_high_ticket',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'bespoke-high-ticket-diamond-chain',
      title: 'High-Ticket 18K VVS Diamond Chain',
      subtitle: 'Custom 18K Solid Gold · Hand-Set VVS Diamonds',
      thumbnail: 'https://img.365d4u.com/item241-highticket.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: PRICING_HIGH_TICKET,
      in_stock: false,
      sale: null,
      rating_avg: 5,
      review_count: 9,
      favorites_count: 1240,
      category_handles: ['high-custom'],
      created_at: '2026-12-12T00:00:00.000Z',
    },
    {
      id: 'prod_fav_custom_87',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'bespoke-diamond-lion-medallion',
      title: 'Bespoke Diamond Lion Medallion',
      subtitle: 'Custom 3D CAD Sculpt · Hand-Set VVS Stones',
      thumbnail: 'https://img.365d4u.com/item241-lion.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: PRICING_RANGE_DEPOSIT,
      in_stock: false,
      sale: null,
      rating_avg: 4.9,
      review_count: 14,
      favorites_count: 87,
      category_handles: ['high-custom', 'custom-pendants'],
      created_at: '2026-12-11T00:00:00.000Z',
    },
    {
      id: 'prod_fav_standard_248',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: '12mm-emerald-cuban-chain',
      title: '12mm Emerald Cut Cuban Chain',
      subtitle: 'Ready to Ship · Hand-Set VVS Moissanite',
      thumbnail: 'https://img.365d4u.com/item241-cuban.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: '290.00',
      compare_at_price: '590.00',
      has_price_range: false,
      is_ready_to_ship: true,
      requires_quote: false,
      custom_pricing: null,
      in_stock: true,
      sale: null,
      rating_avg: 4.9,
      review_count: 28,
      favorites_count: 248,
      category_handles: ['chains', 'ready-to-ship'],
      created_at: '2026-12-10T00:00:00.000Z',
    },
    {
      id: 'prod_fav_standard_high_ticket',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: '18k-diamond-cuban-link-from-price',
      title: '18K Solid Gold VVS Cuban Link',
      subtitle: 'Signature Design · Custom Lengths Available',
      thumbnail: 'https://img.365d4u.com/item241-cuban-gold.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: '12500.95',
      compare_at_price: '18500.99',
      has_price_range: true,
      is_ready_to_ship: false,
      requires_quote: false,
      custom_pricing: null,
      in_stock: true,
      sale: null,
      rating_avg: 4.9,
      review_count: 28,
      favorites_count: 12480,
      category_handles: ['chains', 'semi-custom'],
      created_at: '2026-12-09T12:00:00.000Z',
    },
    {
      id: 'prod_fav_zero_custom',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'zero-fav-atelier-crown',
      title: 'Atelier One-of-One Crown Pendant',
      subtitle: null,
      thumbnail: 'https://img.365d4u.com/item241-crown.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: PRICING_QUOTE_ONLY,
      in_stock: false,
      sale: null,
      rating_avg: null,
      review_count: 0,
      favorites_count: 0,
      category_handles: ['high-custom'],
      created_at: '2026-12-09T00:00:00.000Z',
    },
    {
      id: 'prod_fav_zero_standard',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'zero-fav-tennis-bracelet',
      title: '5mm Moissanite Tennis Bracelet',
      subtitle: 'Ready to Ship · 925 Sterling Silver',
      thumbnail: 'https://img.365d4u.com/item241-tennis.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: '480.00',
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: true,
      requires_quote: false,
      custom_pricing: null,
      in_stock: true,
      sale: null,
      rating_avg: null,
      review_count: 0,
      favorites_count: 0,
      category_handles: ['chains', 'ready-to-ship'],
      created_at: '2026-12-08T00:00:00.000Z',
    },
  ]

  // Live mutable wishlist mock state for upstream /store/customers/me/wishlist & /store/guest-favorites
  const savedSet = new Set<string>()
  const guestSavedByToken = new Map<string, Set<string>>()
  const GUEST_MOCK_TOKEN = 'f'.repeat(64)
  const GUEST_MOCK_EXPIRES = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
  const baseCountByProduct = new Map<string, number>(
    CATALOG_FIXTURES.map((p) => [p.id, p.favorites_count])
  )
  let wishlistPostCount = 0
  let wishlistDelayMs = 0
  let failNextWishlistPost = false
  let forceWishlistGetStatus: number | null = null
  let forceWishlistShareStatus: number | null = null
  let forceDynamicDetailBaseOnly = false
  const forceWishlistPostStatusByProduct = new Map<string, number>()
  const capturedWishlistMutations: Array<{ product_id?: string; action?: string }> = []
  interface PendingPostGate {
    markArrived: () => void
    waitRelease: Promise<void>
  }
  const heldWishlistPostByProduct = new Map<string, PendingPostGate>()

  function holdNextWishlistPost(productId: string): {
    arrived: Promise<void>
    release: () => void
  } {
    let markArrived!: () => void
    const arrived = new Promise<void>((resolve) => {
      markArrived = resolve
    })
    let release!: () => void
    const waitRelease = new Promise<void>((resolve) => {
      release = resolve
    })
    heldWishlistPostByProduct.set(productId, { markArrived, waitRelease })
    return { arrived, release }
  }

  function resetWishlistMockState() {
    savedSet.clear()
    guestSavedByToken.clear()
    wishlistPostCount = 0
    wishlistDelayMs = 0
    failNextWishlistPost = false
    forceWishlistGetStatus = null
    forceWishlistShareStatus = null
    forceDynamicDetailBaseOnly = false
    forceWishlistPostStatusByProduct.clear()
    capturedWishlistMutations.length = 0
    heldWishlistPostByProduct.clear()
  }

  function currentFavoritesCount(productId: string): number {
    const base = baseCountByProduct.get(productId) ?? 0
    if (forceDynamicDetailBaseOnly) return base
    let guestCount = 0
    for (const set of guestSavedByToken.values()) {
      if (set.has(productId)) guestCount += 1
    }
    return base + (savedSet.has(productId) ? 1 : 0) + guestCount
  }

  function buildDetailResponse(handle: string) {
    const card = CATALOG_FIXTURES.find((p) => p.handle === handle)
    if (!card) return null
    const isStd = !card.requires_quote
    return {
      region: { id: 'reg_usd', name: 'US', currency_code: 'usd' },
      product: {
        ...card,
        favorites_count: currentFavoritesCount(card.id),
        description:
          '<p>Individually engineered in our fine jewelry atelier with 3D CAD wax approval and micro-pave hand setting.</p>',
        specifications:
          '<p>Metal options: 925 Sterling Silver, 14K / 18K Solid Gold. Stone options: VVS Moissanite or Lab/Natural Diamonds.</p>',
        media: [
          { type: 'image', url: card.thumbnail },
          { type: 'image', url: `${card.thumbnail}?v=2` },
        ],
        options: isStd ? [{ id: 'opt_len', title: 'Length', values: ['20 Inch'] }] : [],
        categories: isStd
          ? [{ id: 'pcat_chains', handle: 'chains', name: 'Chains' }]
          : [{ id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' }],
        tags: [],
        variants: isStd
          ? [
              {
                id: `var_${card.id}_20`,
                title: '20 Inch',
                sku: 'CUBAN-20',
                options: [{ option_id: 'opt_len', value: '20 Inch' }],
                price: card.from_price ?? '290.00',
                compare_at_price: card.compare_at_price,
                in_stock: true,
                sale: null,
              },
            ]
          : [],
      },
    }
  }

  before(async () => {
    const nextPort = await allocateFreePort()
    const expectedOrigin = `http://127.0.0.1:${nextPort}`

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
        let list = CATALOG_FIXTURES.map((p) => ({
          ...p,
          favorites_count: currentFavoritesCount(p.id),
        }))
        if (idsParam) {
          const wanted = new Set(idsParam.split(','))
          list = list.filter((p) => wanted.has(p.id))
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
        const handle = decodeURIComponent(
          url.pathname.slice('/store/catalog/products/'.length)
        )
        const payload = buildDetailResponse(handle)
        if (!payload) {
          res.statusCode = 404
          res.end(JSON.stringify({ message: 'Not found' }))
          return
        }
        res.end(JSON.stringify(payload))
        return
      }

      if (url.pathname === '/store/shared-wishlist/22222222-2222-4222-8222-222222222222') {
        res.end(JSON.stringify({ ids: CATALOG_FIXTURES.map((x) => x.id) }))
        return
      }

      if (url.pathname === '/store/account/profile' && req.method === 'GET') {
        const auth = req.headers.authorization ?? ''
        if (!auth.startsWith('Bearer at_fav_valid')) {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Unauthorized' }))
          return
        }
        res.end(
          JSON.stringify({
            id: 'cus_fav_1',
            email: 'collector@365d4u.test',
            first_name: 'Aria',
            last_name: 'Chen',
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

      if (url.pathname === '/store/account/auth/logout' && req.method === 'POST') {
        res.end(JSON.stringify({ ok: true, revoked_count: 1 }))
        return
      }

      if (url.pathname === '/store/account/auth/refresh' && req.method === 'POST') {
        res.statusCode = 401
        res.end(JSON.stringify({ code: 'SESSION_REVOKED', message: 'Session expired' }))
        return
      }

      if (url.pathname === '/store/customers/me/wishlist' && req.method === 'GET') {
        const auth = req.headers.authorization ?? ''
        if (!auth.startsWith('Bearer at_fav_valid') || forceWishlistGetStatus === 401) {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Unauthorized' }))
          return
        }
        res.end(JSON.stringify({ ids: [...savedSet] }))
        return
      }

      if (url.pathname === '/store/customers/me/wishlist' && req.method === 'POST') {
        const auth = req.headers.authorization ?? ''
        if (!auth.startsWith('Bearer at_fav_valid')) {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Unauthorized' }))
          return
        }
        let rawBody = ''
        req.on('data', (chunk) => {
          rawBody += chunk
        })
        req.on('end', () => {
          const parsed = JSON.parse(rawBody || '{}') as {
            product_id?: string
            action?: string
          }
          capturedWishlistMutations.push(parsed)

          if (parsed.action === 'share' && !parsed.product_id) {
            if (forceWishlistShareStatus === 401) {
              res.statusCode = 401
              res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Unauthorized' }))
              return
            }
            res.end(
              JSON.stringify({
                token: '22222222-2222-4222-8222-222222222222',
                expires_at: Date.now() + 7 * 24 * 60 * 60 * 1000,
              })
            )
            return
          }

          const pid = parsed.product_id ?? ''
          const forcedStatus = forceWishlistPostStatusByProduct.get(pid)
          if (forcedStatus) {
            forceWishlistPostStatusByProduct.delete(pid)
            res.statusCode = forcedStatus
            res.end(
              JSON.stringify({
                code: forcedStatus === 401 ? 'UNAUTHORIZED' : 'ERROR',
                message: forcedStatus === 401 ? 'Unauthorized' : 'Forced error',
              })
            )
            return
          }

          const respond = () => {
            wishlistPostCount += 1
            if (failNextWishlistPost) {
              failNextWishlistPost = false
              res.statusCode = 500
              res.end(JSON.stringify({ code: 'INTERNAL_ERROR', message: 'Upstream failure' }))
              return
            }
            const act = parsed.action ?? 'toggle'
            if (act === 'save' || act === 'add') {
              savedSet.add(pid)
            } else if (act === 'remove') {
              savedSet.delete(pid)
            } else {
              if (savedSet.has(pid)) savedSet.delete(pid)
              else savedSet.add(pid)
            }
            const saved = savedSet.has(pid)
            const count = (baseCountByProduct.get(pid) ?? 0) + (saved ? 1 : 0)
            res.end(
              JSON.stringify({
                ids: [...savedSet],
                saved,
                favorites_count: count,
              })
            )
          }

          const held = heldWishlistPostByProduct.get(pid)
          if (held) {
            heldWishlistPostByProduct.delete(pid)
            held.markArrived()
            void held.waitRelease.then(() => respond())
            return
          }

          if (wishlistDelayMs > 0) {
            setTimeout(respond, wishlistDelayMs)
          } else {
            respond()
          }
        })
        return
      }

      if (url.pathname === '/store/guest-favorites/session' && req.method === 'POST') {
        if (req.headers.origin !== undefined) {
          res.statusCode = 403
          res.end(JSON.stringify({ code: 'FORBIDDEN' }))
          return
        }
        if (!guestSavedByToken.has(GUEST_MOCK_TOKEN)) {
          guestSavedByToken.set(GUEST_MOCK_TOKEN, new Set())
        }
        res.statusCode = 201
        res.end(JSON.stringify({ token: GUEST_MOCK_TOKEN, expires_at: GUEST_MOCK_EXPIRES }))
        return
      }

      if (url.pathname === '/store/guest-favorites' && req.method === 'GET') {
        if (req.headers.origin !== undefined) {
          res.statusCode = 403
          res.end(JSON.stringify({ code: 'FORBIDDEN' }))
          return
        }
        const tok = String(req.headers['x-guest-favorite-token'] ?? '')
        const set = guestSavedByToken.get(tok)
        if (!set) {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'INVALID_GUEST_TOKEN' }))
          return
        }
        res.end(JSON.stringify({ product_ids: [...set], expires_at: GUEST_MOCK_EXPIRES }))
        return
      }

      if (url.pathname === '/store/guest-favorites' && req.method === 'POST') {
        if (req.headers.origin !== undefined) {
          res.statusCode = 403
          res.end(JSON.stringify({ code: 'FORBIDDEN' }))
          return
        }
        const tok = String(req.headers['x-guest-favorite-token'] ?? '')
        const set = guestSavedByToken.get(tok)
        if (!set) {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'INVALID_GUEST_TOKEN' }))
          return
        }
        let rawBody = ''
        req.on('data', (chunk) => {
          rawBody += chunk
        })
        req.on('end', () => {
          const parsed = JSON.parse(rawBody || '{}') as {
            product_id?: string
            action?: 'save' | 'remove' | 'toggle'
            expected_saved?: boolean
          }
          const pid = parsed.product_id ?? ''
          const nextSaved =
            parsed.action === 'toggle'
              ? !parsed.expected_saved
              : parsed.action === 'save'
          if (nextSaved) set.add(pid)
          else set.delete(pid)
          res.end(
            JSON.stringify({
              saved: set.has(pid),
              favorites_count: currentFavoritesCount(pid),
              expires_at: GUEST_MOCK_EXPIRES,
            })
          )
        })
        return
      }

      if (url.pathname === '/store/product-categories') {
        res.end(
          JSON.stringify({
            product_categories: [
              {
                id: 'pcat_hc',
                handle: 'high-custom',
                name: 'High Custom',
                parent_category_id: null,
                category_children: [],
              },
              {
                id: 'pcat_chains',
                handle: 'chains',
                name: 'Chains',
                parent_category_id: null,
                category_children: [],
              },
            ],
          })
        )
        return
      }

      if (url.pathname === '/store/legacy') {
        const action = url.searchParams.get('action')
        if (action === 'reviews' || action === 'product_reviews') {
          res.end(JSON.stringify({ total: 0, current_page: 1, max_pages: 1, reviews: [] }))
          return
        }
        if (action === 'homepage_settings') {
          res.end(
            JSON.stringify({
              data: {
                hot_tags: [{ id: 'tag_bespoke', name: 'Bespoke', slug: 'bespoke', count: 5 }],
                collections: [],
                top_ads: [],
              },
            })
          )
          return
        }
        res.end(JSON.stringify({}))
        return
      }

      if (url.pathname === '/store/tracking/events' && req.method === 'POST') {
        res.statusCode = 202
        res.end(JSON.stringify({ event_id: 'mock_evt', queued: false }))
        return
      }

      res.statusCode = 404
      res.end(JSON.stringify({ message: 'Not found' }))
    })

    await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', resolve))
    const upstreamPort = (upstream.address() as AddressInfo).port
    const upstreamOrigin = `http://127.0.0.1:${upstreamPort}`

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      MEDUSA_BACKEND_URL: upstreamOrigin,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: upstreamOrigin,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item241',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item241',
      STOREFRONT_COOKIE_SECRET: 'item241_test_secret_at_least_32_characters_long',
      APP_ORIGIN: expectedOrigin,
      NEXT_PUBLIC_SITE_URL: expectedOrigin,
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
    }

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM241_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item241-'))
      cwd = path.join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(
        path.resolve(WEB_ROOT, '../../packages'),
        path.join(workspace, 'packages'),
        'dir'
      )
      for (const file of [
        'src',
        'public',
        'package.json',
        'next.config.ts',
        'postcss.config.mjs',
        'tsconfig.json',
      ]) {
        await cp(path.join(WEB_ROOT, file), path.join(cwd, file), { recursive: true })
      }
      await promisify(execFile)(process.execPath, [cli, 'build'], { cwd, env })
    }

    const server = spawn(
      process.execPath,
      [cli, 'start', '-H', '127.0.0.1', '-p', String(nextPort)],
      { cwd, env }
    )
    nextProc = server
    origin = await new Promise<string>((resolve, reject) => {
      let output = ''
      const timeout = setTimeout(() => reject(new Error(output)), 20000)
      server.once('exit', () => {
        clearTimeout(timeout)
        reject(new Error(output))
      })
      server.once('error', reject)
      server.stderr.on('data', (chunk) => {
        output += chunk
      })
      server.stdout.on('data', (chunk) => {
        output += chunk
        const local = output.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (local && output.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(local[0])
        }
      })
    })

    browser = await chromium.launch()
  })

  after(async () => {
    await page?.close().catch(() => {})
    await browser?.close().catch(() => {})
    if (nextProc?.pid && nextProc.exitCode == null && nextProc.signalCode == null) {
      const stopped = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      const force = setTimeout(() => nextProc?.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(force)
    }
    if (upstream) {
      await new Promise<void>((resolve) => upstream!.close(() => resolve()))
    }
    if (workspace) {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  const consoleErrors: string[] = []
  const pageErrors: string[] = []

  beforeEach(async () => {
    resetWishlistMockState()
    consoleErrors.length = 0
    pageErrors.length = 0
    await page?.close().catch(() => {})
    page = await browser!.newPage({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    page.setDefaultTimeout(10000)
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text())
      }
    })
    page.on('pageerror', (err) => {
      pageErrors.push(err.message)
    })
    await page.route('**/*', (route) => {
      const url = route.request().url()
      if (url.startsWith(origin)) {
        void route.continue()
        return
      }
      if (url.includes('img.365d4u.com') || url.includes('img.3654u.top')) {
        void route.fulfill({
          status: 200,
          contentType: 'image/svg+xml',
          body: MOCK_JEWELRY_SVG,
        })
        return
      }
      void route.abort()
    })
  })

  async function assertLayoutHygiene(p: Page, label: string, checkConsole = true) {
    const metrics = await p.evaluate(() => {
      const docOverflow = document.documentElement.scrollWidth - window.innerWidth
      let backdropBlurCount = 0
      for (const el of document.querySelectorAll('main *')) {
        const style = window.getComputedStyle(el)
        if (
          (style.backdropFilter && style.backdropFilter !== 'none') ||
          ((style as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter &&
            (style as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter !==
              'none')
        ) {
          backdropBlurCount += 1
        }
      }
      return { docOverflow, backdropBlurCount }
    })
    assert.ok(
      metrics.docOverflow <= 0,
      `${label}: expected zero horizontal overflow, got ${metrics.docOverflow}px`
    )
    assert.equal(
      metrics.backdropBlurCount,
      0,
      `${label}: expected zero backdrop-blur inside main`
    )
    assert.deepEqual(pageErrors, [], `${label}: unexpected pageerrors`)
    if (checkConsole) {
      assert.deepEqual(consoleErrors, [], `${label}: unexpected console errors`)
    }
  }

  it('displays favorites counts cleanly on /shop, /share-collection, and / homepage while preserving strict 0px truncation invariants at 360px and 390px', async () => {
    const p = page!

    // 1. /shop desktop 1440x900
    await p.goto('/shop', { waitUntil: 'networkidle' })

    const highTicketCard = p.locator('[data-waterfall-card="prod_fav_high_ticket"]').first()
    await highTicketCard.waitFor({ state: 'visible' })
    const highTicketFav = highTicketCard.locator('[data-card-favorites="true"]')
    assert.equal((await highTicketFav.textContent())?.trim(), '1,240')
    assert.equal(await highTicketFav.getAttribute('aria-label'), '1,240 favorites')
    assert.equal(
      (await highTicketCard.locator('[data-card-price-primary="true"]').textContent())?.trim(),
      'Est. $12,500.95 – $18,500.99'
    )

    // Verify favorites indicator sits strictly BELOW the image frame (never overlaid on jewelry photo)
    const highTicketGeometry = await highTicketCard.evaluate((card) => {
      const media = card.querySelector<HTMLElement>(':scope > a[href^="/product/"] > div:last-child')
      const fav = card.querySelector<HTMLElement>('[data-card-favorites="true"]')
      if (!media || !fav) return null
      const mRect = media.getBoundingClientRect()
      const fRect = fav.getBoundingClientRect()
      return { mediaBottom: mRect.bottom, favTop: fRect.top }
    })
    assert.ok(highTicketGeometry)
    assert.ok(
      highTicketGeometry.favTop >= highTicketGeometry.mediaBottom - 1,
      `favorites count must sit below media frame (favTop=${highTicketGeometry.favTop}, mediaBottom=${highTicketGeometry.mediaBottom})`
    )

    const custom87Card = p.locator('[data-waterfall-card="prod_fav_custom_87"]').first()
    assert.equal(
      (await custom87Card.locator('[data-card-favorites="true"]').textContent())?.trim(),
      '87'
    )

    const standard248Card = p.locator('[data-waterfall-card="prod_fav_standard_248"]').first()
    assert.equal(
      (await standard248Card.locator('[data-card-favorites="true"]').textContent())?.trim(),
      '248'
    )
    assert.equal(
      await standard248Card.locator('[data-card-favorites="true"]').getAttribute('aria-label'),
      '248 favorites'
    )

    // favoritesCount === 0 cards must NOT render any favorites badge or placeholder
    assert.equal(
      await p
        .locator('[data-waterfall-card="prod_fav_zero_custom"] [data-card-favorites="true"]')
        .count(),
      0
    )
    assert.equal(
      await p
        .locator('[data-waterfall-card="prod_fav_zero_standard"] [data-card-favorites="true"]')
        .count(),
      0
    )

    await assertLayoutHygiene(p, '/shop 1440x900')

    const shopShotPath = process.env.ITEM241_SHOP_SCREENSHOT_PATH
    if (shopShotPath) {
      await p.screenshot({ path: shopShotPath, fullPage: false })
    }

    // 2. /shop narrow mobile 360x800 and 390x844: strict 0px truncation & clipping assertions
    async function assertZeroCardOverflow(viewportLabel: string, cardSelector: string) {
      const result = await p.evaluate((selector) => {
        const issues: string[] = []
        const cards = document.querySelectorAll(selector)
        for (const card of cards) {
          const primary = card.querySelector<HTMLElement>('[data-card-price-primary="true"]')
          const secondary = card.querySelector<HTMLElement>('[data-card-price-secondary="true"]')
          const fav = card.querySelector<HTMLElement>('[data-card-favorites="true"]')
          if (primary && primary.scrollWidth > primary.clientWidth) {
            issues.push(
              `primary truncated (${primary.textContent?.trim()}): scrollWidth=${primary.scrollWidth} > clientWidth=${primary.clientWidth}`
            )
          }
          if (secondary && secondary.scrollWidth > secondary.clientWidth) {
            issues.push(
              `secondary truncated (${secondary.textContent?.trim()}): scrollWidth=${secondary.scrollWidth} > clientWidth=${secondary.clientWidth}`
            )
          }
          if (fav && fav.scrollWidth > fav.clientWidth) {
            issues.push(
              `favorites truncated (${fav.textContent?.trim()}): scrollWidth=${fav.scrollWidth} > clientWidth=${fav.clientWidth}`
            )
          }
          if (fav && fav.scrollHeight > fav.clientHeight) {
            issues.push(
              `favorites vertically clipped (${fav.textContent?.trim()}): scrollHeight=${fav.scrollHeight} > clientHeight=${fav.clientHeight}`
            )
          }
          const waterfallFooter = card.matches('[data-waterfall-card]')
            ? card.querySelector<HTMLElement>(':scope > div:last-child')
            : null
          if (waterfallFooter && waterfallFooter.scrollHeight > waterfallFooter.clientHeight) {
            issues.push(
              `waterfall footer vertically clipped (${card.getAttribute('data-waterfall-card')}): scrollHeight=${waterfallFooter.scrollHeight} > clientHeight=${waterfallFooter.clientHeight}`
            )
          }
          const stdPriceRow = card.querySelector<HTMLElement>('[data-card-standard-price-row="true"]')
          if (stdPriceRow && stdPriceRow.scrollWidth > stdPriceRow.clientWidth) {
            issues.push(
              `standard price row truncated (${stdPriceRow.textContent?.trim()}): scrollWidth=${stdPriceRow.scrollWidth} > clientWidth=${stdPriceRow.clientWidth}`
            )
          }
          const stdPrice = card.querySelector<HTMLElement>('[data-card-standard-price="true"]')
          const stdCompare = card.querySelector<HTMLElement>('[data-card-standard-compare="true"]')
          const containerRect = (waterfallFooter ?? card).getBoundingClientRect()
          for (const [label, node] of [
            ['standard price', stdPrice],
            ['standard compare-at', stdCompare],
          ] as const) {
            if (!node) continue
            if (node.scrollWidth > node.clientWidth) {
              issues.push(
                `${label} truncated (${node.textContent?.trim()}): scrollWidth=${node.scrollWidth} > clientWidth=${node.clientWidth}`
              )
            }
            const rect = node.getBoundingClientRect()
            if (rect.right > containerRect.right + 0.5) {
              issues.push(
                `${label} exceeds card right boundary (${node.textContent?.trim()}): right=${rect.right.toFixed(1)} > containerRight=${containerRect.right.toFixed(1)}`
              )
            }
            if (rect.bottom > containerRect.bottom + 0.5) {
              issues.push(
                `${label} exceeds card bottom boundary (${node.textContent?.trim()}): bottom=${rect.bottom.toFixed(1)} > containerBottom=${containerRect.bottom.toFixed(1)}`
              )
            }
          }
        }
        return { count: cards.length, issues }
      }, cardSelector)
      assert.ok(result.count > 0, `${viewportLabel}: expected matching cards`)
      assert.deepEqual(
        result.issues,
        [],
        `${viewportLabel}: zero truncation / clipping violated`
      )
    }

    for (const vp of [
      { width: 360, height: 800, name: '/shop 360x800' },
      { width: 390, height: 844, name: '/shop 390x844' },
    ]) {
      await p.setViewportSize({ width: vp.width, height: vp.height })
      await p.goto('/shop', { waitUntil: 'networkidle' })
      await p.locator('[data-waterfall-card="prod_fav_high_ticket"]').first().waitFor({ state: 'visible' })
      await assertZeroCardOverflow(vp.name, '[data-waterfall-card]')
      await assertLayoutHygiene(p, vp.name)
    }

    // 3. /share-collection (ProductCard grid): 1440x900, 390x844, 360x800
    for (const vp of [
      { width: 1440, height: 900, name: '/share-collection 1440x900' },
      { width: 390, height: 844, name: '/share-collection 390x844' },
      { width: 360, height: 800, name: '/share-collection 360x800' },
    ]) {
      await p.setViewportSize({ width: vp.width, height: vp.height })
      await p.goto('/share-collection?token=22222222-2222-4222-8222-222222222222', {
        waitUntil: 'networkidle',
      })
      await p.locator('[data-card-favorites="true"]').first().waitFor({ state: 'visible' })
      assert.equal(await p.locator('main a [data-card-favorites="true"]').count(), 4)
      await assertZeroCardOverflow(vp.name, 'main a')
      await assertLayoutHygiene(p, vp.name)
    }

    // 4. Homepage / (EditorialShowcaseCard shelves) across 1440x900, 390x844, and 360x800
    for (const vp of [
      { width: 1440, height: 900, name: '/ homepage 1440x900' },
      { width: 390, height: 844, name: '/ homepage 390x844' },
      { width: 360, height: 800, name: '/ homepage 360x800' },
    ]) {
      await p.setViewportSize({ width: vp.width, height: vp.height })
      await p.goto('/', { waitUntil: 'networkidle' })
      const editorialFavs = p.locator('[data-editorial-card] [data-card-favorites="true"]')
      await editorialFavs.first().waitFor({ state: 'visible' })
      const editorialTexts = await editorialFavs.allTextContents()
      assert.ok(editorialTexts.some((t) => t.trim() === '1,240'))
      assert.ok(editorialTexts.some((t) => t.trim() === '12,480'))
      assert.ok(editorialTexts.some((t) => t.trim() === '248'))
      const editorialIssues = await p.evaluate(() => {
        const issues: string[] = []
        const cards = document.querySelectorAll('[data-editorial-card]')
        for (const card of cards) {
          const cardRect = card.getBoundingClientRect()
          for (const sel of [
            '[data-card-price-primary="true"]',
            '[data-card-price-secondary="true"]',
            '[data-card-favorites="true"]',
          ]) {
            const el = card.querySelector<HTMLElement>(sel)
            if (!el) continue
            if (el.scrollWidth > el.clientWidth) {
              issues.push(
                `${sel} truncated (${el.textContent?.trim()}): scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`
              )
            }
            if (el.scrollHeight > el.clientHeight) {
              issues.push(
                `${sel} vertically clipped (${el.textContent?.trim()}): scrollHeight=${el.scrollHeight} > clientHeight=${el.clientHeight}`
              )
            }
            const rect = el.getBoundingClientRect()
            if (rect.right > cardRect.right + 0.5) {
              issues.push(
                `${sel} overflows card right edge (${el.textContent?.trim()}): right=${rect.right.toFixed(1)} > cardRight=${cardRect.right.toFixed(1)}`
              )
            }
          }
        }
        return { count: cards.length, issues }
      })
      assert.ok(editorialIssues.count > 0, `${vp.name}: expected editorial cards`)
      assert.deepEqual(
        editorialIssues.issues,
        [],
        `${vp.name}: editorial card price/favorites must not truncate`
      )
      await assertLayoutHygiene(p, vp.name)
    }
  })

  it('supports real-time PDP wishlist count toggling (87 -> 88 -> 87), rapid-click guard, failure rollback, and unauthenticated 401 safety across 1440px and 390px', async () => {
    const p = page!
    await p.context().addCookies([
      {
        name: ACCESS_COOKIE_NAME,
        value: 'at_fav_valid_1',
        url: origin,
        httpOnly: true,
      },
      {
        name: REFRESH_COOKIE_NAME,
        value: 'rt_fav_valid_1',
        url: origin,
        httpOnly: true,
      },
    ])

    // 1. Custom Quote PDP (initial 87) at 1440x900
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    const wishlistBtn = p.locator('[data-testid="pdp-wishlist-button"]').first()
    const countEl = p.locator('[data-testid="pdp-favorites-count"]').first()
    await wishlistBtn.waitFor({ state: 'visible' })
    assert.equal((await countEl.textContent())?.trim(), '87')
    assert.equal(await wishlistBtn.getAttribute('data-saved'), 'false')
    assert.equal(await wishlistBtn.getAttribute('aria-pressed'), 'false')

    // Verify pill height matches primary black CTA height cleanly
    const rowAlignment = await p.evaluate(() => {
      const btn = document.querySelector<HTMLElement>('[data-testid="pdp-wishlist-button"]')
      const cta = btn?.parentElement?.querySelector<HTMLElement>('a, button')
      if (!btn || !cta) return null
      return {
        btnHeight: btn.getBoundingClientRect().height,
        ctaHeight: cta.getBoundingClientRect().height,
      }
    })
    assert.ok(rowAlignment)
    assert.ok(
      Math.abs(rowAlignment.btnHeight - rowAlignment.ctaHeight) <= 1,
      `wishlist button height (${rowAlignment.btnHeight}) must align with CTA (${rowAlignment.ctaHeight})`
    )

    // Rapid double-click with simulated upstream latency -> race guard must send ONLY 1 POST and settle cleanly at 88
    wishlistDelayMs = 150
    await p.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-testid="pdp-wishlist-button"]')
      if (!btn) throw new Error('Missing pdp-wishlist-button')
      btn.click()
      btn.click()
    })
    // Verify immediate optimistic +1 before server responds
    assert.equal((await countEl.textContent())?.trim(), '88')
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-wishlist-button"]')
      return (
        btn?.getAttribute('data-saved') === 'true' &&
        !(btn as HTMLButtonElement | null)?.disabled
      )
    })
    assert.equal(wishlistPostCount, 1, 'rapid double-click must be deduplicated while in flight')
    assert.equal((await countEl.textContent())?.trim(), '88')
    assert.equal(await wishlistBtn.getAttribute('aria-pressed'), 'true')
    await assertLayoutHygiene(p, 'PDP custom saved 1440x900')

    // Optional visual capture of saved PDP state
    const screenshotPath = process.env.ITEM241_SCREENSHOT_PATH
    if (screenshotPath) {
      await p.screenshot({ path: screenshotPath, fullPage: false })
    }

    // Click again to remove from wishlist -> 88 -> 87
    wishlistDelayMs = 0
    await wishlistBtn.click()
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-wishlist-button"]')
      return (
        btn?.getAttribute('data-saved') === 'false' &&
        !(btn as HTMLButtonElement | null)?.disabled
      )
    })
    assert.equal((await countEl.textContent())?.trim(), '87')
    assert.equal(await wishlistBtn.getAttribute('aria-pressed'), 'false')
    await assertLayoutHygiene(p, 'PDP custom unsaved 1440x900')

    // Simulated upstream 500 failure -> optimistic state rolls back accurately to 87 / unsaved
    failNextWishlistPost = true
    await wishlistBtn.click()
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-wishlist-button"]')
      const status = document.querySelector('main [role="status"]')
      return (
        !(btn as HTMLButtonElement | null)?.disabled &&
        Boolean(status?.textContent?.includes('Unable to update wishlist'))
      )
    })
    assert.equal((await countEl.textContent())?.trim(), '87')
    assert.equal(await wishlistBtn.getAttribute('data-saved'), 'false')
    assert.equal(await wishlistBtn.getAttribute('aria-pressed'), 'false')
    await assertLayoutHygiene(p, 'PDP custom rollback 1440x900', false)

    // 2. Standard Buyable PDP (initial 248) on narrow 390x844 mobile & 1440x900 desktop
    consoleErrors.length = 0
    await p.setViewportSize({ width: 390, height: 844 })
    await p.goto('/product/12mm-emerald-cuban-chain', { waitUntil: 'networkidle' })
    const stdWishlistBtn = p.locator('[data-testid="pdp-wishlist-button"]').first()
    const stdCountEl = p.locator('[data-testid="pdp-favorites-count"]').first()
    await stdWishlistBtn.waitFor({ state: 'visible' })
    assert.equal((await stdCountEl.textContent())?.trim(), '248')

    // Verify 390px CTA row has zero clipping or overflow
    const mobileRowMetrics = await p.evaluate(() => {
      const addToBag = document.querySelector<HTMLElement>('[data-testid="pdp-add-to-bag"]')
      const btn = document.querySelector<HTMLElement>('[data-testid="pdp-wishlist-button"]')
      if (!addToBag || !btn) return null
      const addRect = addToBag.getBoundingClientRect()
      const btnRect = btn.getBoundingClientRect()
      return {
        addWidth: addRect.width,
        btnWidth: btnRect.width,
        btnRight: btnRect.right,
        viewportWidth: window.innerWidth,
      }
    })
    assert.ok(mobileRowMetrics)
    assert.ok(
      mobileRowMetrics.addWidth >= 140,
      `390px Add to Bag CTA must not be squeezed (width=${mobileRowMetrics.addWidth})`
    )
    assert.ok(
      mobileRowMetrics.btnRight <= mobileRowMetrics.viewportWidth,
      `390px wishlist button must stay inside viewport`
    )

    await stdWishlistBtn.click()
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-wishlist-button"]')
      return (
        btn?.getAttribute('data-saved') === 'true' &&
        !(btn as HTMLButtonElement | null)?.disabled
      )
    })
    assert.equal((await stdCountEl.textContent())?.trim(), '249')
    await assertLayoutHygiene(p, 'PDP standard 390x844')

    // 3. Zero-count PDP starts as circular icon button (no count) and expands to pill showing 1 on save
    await p.setViewportSize({ width: 1440, height: 900 })
    await p.goto('/product/zero-fav-atelier-crown', { waitUntil: 'networkidle' })
    const zeroBtn = p.locator('[data-testid="pdp-wishlist-button"]').first()
    await zeroBtn.waitFor({ state: 'visible' })
    assert.equal(await p.locator('[data-testid="pdp-favorites-count"]').count(), 0)
    const circleWidth = (await zeroBtn.boundingBox())?.width ?? 0
    assert.ok(circleWidth >= 42 && circleWidth <= 50, `expected circular 44–48px button, got ${circleWidth}`)

    await zeroBtn.click()
    await p.waitForFunction(() => {
      const count = document.querySelector('[data-testid="pdp-favorites-count"]')
      return count?.textContent?.trim() === '1'
    })
    const pillWidth = (await zeroBtn.boundingBox())?.width ?? 0
    assert.ok(pillWidth > circleWidth + 8, `expected pill expansion after 0 -> 1, got ${pillWidth}`)
    await assertLayoutHygiene(p, 'PDP zero-to-one 1440x900')

    // 4. Item 583: Unauthenticated guest clicking wishlist stays on PDP (never redirects to login),
    // saves via guest-favorites HttpOnly cookie, echoes red heart + count after reload, and toggles off cleanly
    await p.context().clearCookies()
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    const guestBtn = p.locator('[data-testid="pdp-wishlist-button"]').first()
    await guestBtn.waitFor({ state: 'visible' })
    assert.equal(
      (await p.locator('[data-testid="pdp-favorites-count"]').first().textContent())?.trim(),
      '87'
    )
    await guestBtn.click()
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-wishlist-button"]') as HTMLButtonElement | null
      const cnt = document.querySelector('[data-testid="pdp-favorites-count"]')
      return (
        btn?.getAttribute('data-saved') === 'true' &&
        cnt?.textContent?.trim() === '88' &&
        btn?.disabled === false
      )
    })
    assert.match(p.url(), /\/product\/bespoke-diamond-lion-medallion$/)
    assert.equal(savedSet.has('prod_fav_custom_87'), false)
    assert.equal(guestSavedByToken.get(GUEST_MOCK_TOKEN)?.has('prod_fav_custom_87'), true)

    // Full reload echoes saved heart + 88 without double-counting
    await p.reload({ waitUntil: 'networkidle' })
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-wishlist-button"]')
      const cnt = document.querySelector('[data-testid="pdp-favorites-count"]')
      return btn?.getAttribute('data-saved') === 'true' && cnt?.textContent?.trim() === '88'
    })
    await p.locator('[data-testid="pdp-wishlist-button"]').first().click()
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-wishlist-button"]') as HTMLButtonElement | null
      const cnt = document.querySelector('[data-testid="pdp-favorites-count"]')
      return (
        btn?.getAttribute('data-saved') === 'false' &&
        cnt?.textContent?.trim() === '87' &&
        btn?.disabled === false
      )
    })
    await assertLayoutHygiene(p, 'PDP guest like, reload echo & unlike 1440x900')
  })

  it('preserves confirmed wishlist state across SPA A -> B -> Back to A navigation and ignores late ?wishlist=pending replay after leaving A', async () => {
    const p = page!
    await p.context().addCookies([
      {
        name: ACCESS_COOKIE_NAME,
        value: 'at_fav_valid_spa',
        url: origin,
        httpOnly: true,
      },
      {
        name: REFRESH_COOKIE_NAME,
        value: 'rt_fav_valid_spa',
        url: origin,
        httpOnly: true,
      },
    ])

    // --- Part A (P1-2): SPA navigation A (87 -> 88 saved) -> /shop -> B (248) -> Back -> Back to A ---
    await p.goto('/shop', { waitUntil: 'networkidle' })
    await p.locator('[data-waterfall-card="prod_fav_custom_87"]').first().click()
    await p.waitForURL(/\/product\/bespoke-diamond-lion-medallion/)

    const btnA = p.locator('[data-testid="pdp-wishlist-button"]').first()
    const countA = p.locator('[data-testid="pdp-favorites-count"]').first()
    await btnA.waitFor({ state: 'visible' })
    assert.equal((await countA.textContent())?.trim(), '87')
    assert.equal(await btnA.getAttribute('data-saved'), 'false')

    // Save A: 87 -> 88
    await btnA.click()
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-wishlist-button"]')
      return (
        btn?.getAttribute('data-saved') === 'true' &&
        !(btn as HTMLButtonElement | null)?.disabled
      )
    })
    assert.equal((await countA.textContent())?.trim(), '88')

    // SPA navigate to /shop via storefront link, then open B (248)
    await p.locator('footer a[href="/shop"]').first().click()
    await p.waitForURL(/\/shop$/)
    await p.locator('[data-waterfall-card="prod_fav_standard_248"]').first().click()
    await p.waitForURL(/\/product\/12mm-emerald-cuban-chain/)

    const btnB = p.locator('[data-testid="pdp-wishlist-button"]').first()
    const countB = p.locator('[data-testid="pdp-favorites-count"]').first()
    await btnB.waitFor({ state: 'visible' })
    assert.equal((await countB.textContent())?.trim(), '248')
    assert.equal(await btnB.getAttribute('data-saved'), 'false')

    // Navigate back to /shop, then back to A (Next.js router cache may serve stale 87 snapshot)
    await p.goBack()
    await p.waitForURL(/\/shop$/)
    await p.goBack()
    await p.waitForURL(/\/product\/bespoke-diamond-lion-medallion/)

    // Both main PDP button AND desktop sticky bar must retain 88 & saved=true
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-wishlist-button"]')
      const cnt = document.querySelector('[data-testid="pdp-favorites-count"]')
      return btn?.getAttribute('data-saved') === 'true' && cnt?.textContent?.trim() === '88'
    })
    await p.evaluate(() => {
      const footer = document.querySelector('footer')
      if (footer) {
        const spacer = document.createElement('div')
        spacer.style.height = '1400px'
        footer.parentElement?.insertBefore(spacer, footer)
      }
      window.scrollTo(0, 950)
      window.dispatchEvent(new Event('scroll'))
    })
    const stickyBar = p.locator('[data-pdp-sticky-bar="true"]')
    await p.waitForFunction(() => {
      const el = document.querySelector('[data-pdp-sticky-bar="true"]')
      return el?.getAttribute('data-pdp-sticky-visible') === 'true'
    })
    const stickyWishlist = stickyBar.locator('button[aria-label*="wishlist"]').first()
    assert.equal(await stickyWishlist.getAttribute('aria-pressed'), 'true')
    assert.equal((await stickyWishlist.textContent())?.trim(), '88')

    // Clicking saved button sends explicit remove (88 -> 87) rather than accidental toggle drift
    await p.evaluate(() => window.scrollTo(0, 0))
    await btnA.click()
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-wishlist-button"]')
      const cnt = document.querySelector('[data-testid="pdp-favorites-count"]')
      return (
        btn?.getAttribute('data-saved') === 'false' &&
        cnt?.textContent?.trim() === '87' &&
        !(btn as HTMLButtonElement | null)?.disabled
      )
    })
    assert.equal(savedSet.has('prod_fav_custom_87'), false)

    // --- Part B (P1-3): Delayed ?wishlist=pending replay on A -> navigate back to B must NEVER bounce back to A ---
    wishlistDelayMs = 1200
    await p.goto('/product/12mm-emerald-cuban-chain', { waitUntil: 'networkidle' })
    await p.locator('[data-testid="pdp-favorites-count"]').first().waitFor({ state: 'visible' })
    assert.equal(
      (await p.locator('[data-testid="pdp-favorites-count"]').first().textContent())?.trim(),
      '248'
    )

    // Seed pending intent for A and navigate within same document to A?wishlist=pending
    await p.evaluate(() => {
      window.sessionStorage.setItem(
        'd4u_pending_wishlist_v1',
        JSON.stringify({
          productId: 'prod_fav_custom_87',
          returnTo: '/product/bespoke-diamond-lion-medallion?wishlist=pending',
        })
      )
    })
    await p.goto('/product/bespoke-diamond-lion-medallion?wishlist=pending', {
      waitUntil: 'domcontentloaded',
    })
    await p.locator('[data-testid="pdp-wishlist-button"]').first().waitFor({ state: 'visible' })

    // Immediately leave A via SPA breadcrumb -> B while A's 1200ms replay POST is still in flight
    await p.locator('footer a[href="/shop"]').first().click()
    await p.waitForURL(/\/shop$/)
    await p.locator('[data-waterfall-card="prod_fav_standard_248"]').first().click()
    await p.waitForURL(/\/product\/12mm-emerald-cuban-chain/)

    // Wait well past the 1200ms delayed replay settlement
    await p.waitForTimeout(1600)

    // Must remain on B (248, unsaved) — NEVER hijacked back to A by stale router.replace!
    assert.match(p.url(), /\/product\/12mm-emerald-cuban-chain$/)
    assert.equal(
      (await p.locator('[data-testid="pdp-favorites-count"]').first().textContent())?.trim(),
      '248'
    )
    assert.equal(
      await p.locator('[data-testid="pdp-wishlist-button"]').first().getAttribute('data-saved'),
      'false'
    )
    // Meanwhile A's server save succeeded and was cached for future visits to A
    assert.equal(savedSet.has('prod_fav_custom_87'), true)

    await p.locator('footer a[href="/shop"]').first().click()
    await p.waitForURL(/\/shop$/)
    await p.locator('[data-waterfall-card="prod_fav_custom_87"]').first().click()
    await p.waitForURL(/\/product\/bespoke-diamond-lion-medallion/)
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-wishlist-button"]')
      const cnt = document.querySelector('[data-testid="pdp-favorites-count"]')
      return btn?.getAttribute('data-saved') === 'true' && cnt?.textContent?.trim() === '88'
    })
    await assertLayoutHygiene(p, 'PDP SPA cache & stale replay guard')
  })

  it('closes all P1-2 timing boundaries: cross-tab logout & B-401 reject stale A writes, /account/wishlist GET & share 401 clear cache, and rapid A->B->A shares in-flight state without toggle drift', async () => {
    const ctx = await browser!.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    const installMediaRoute = async (target: Page) => {
      target.setDefaultTimeout(10000)
      await target.route('**/*', (route) => {
        const url = route.request().url()
        if (url.startsWith(origin)) {
          void route.continue()
          return
        }
        if (url.includes('img.365d4u.com') || url.includes('img.3654u.top')) {
          void route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: MOCK_JEWELRY_SVG,
          })
          return
        }
        void route.abort()
      })
    }

    try {
      const p = await ctx.newPage()
      await installMediaRoute(p)
      const authCookies = [
        {
          name: ACCESS_COOKIE_NAME,
          value: 'at_fav_valid_r3',
          url: origin,
          httpOnly: true,
        },
        {
          name: REFRESH_COOKIE_NAME,
          value: 'rt_fav_valid_r3',
          url: origin,
          httpOnly: true,
        },
      ]
      await ctx.addCookies(authCookies)

      // --- 1a. Held A response + cross-tab sign-out -> releasing A MUST NOT re-write 88 / saved ---
      await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
      const btnA = p.locator('[data-testid="pdp-wishlist-button"]').first()
      const countA = p.locator('[data-testid="pdp-favorites-count"]').first()
      await btnA.waitFor({ state: 'visible' })
      assert.equal((await countA.textContent())?.trim(), '87')

      const gateCrossTab = holdNextWishlistPost('prod_fav_custom_87')
      await btnA.click()
      await gateCrossTab.arrived
      assert.equal((await countA.textContent())?.trim(), '88')

      // Second tab signs out via real /account/wishlist Sign Out button (broadcasts cross-tab session change)
      const tab2 = await ctx.newPage()
      await installMediaRoute(tab2)
      await tab2.goto(`${origin}/account/wishlist`, { waitUntil: 'networkidle' })
      const signOutBtn = tab2.locator('button:visible', { hasText: /Sign out/i }).first()
      await signOutBtn.waitFor({ state: 'visible' })
      await Promise.all([
        tab2.waitForURL(/\/account\/login/),
        signOutBtn.click(),
      ])
      await tab2.close()

      // Tab 1 must immediately reset to 87 / unsaved
      await p.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="pdp-wishlist-button"]')
        const cnt = document.querySelector('[data-testid="pdp-favorites-count"]')
        return (
          btn?.getAttribute('data-saved') === 'false' &&
          cnt?.textContent?.trim() === '87' &&
          !(btn as HTMLButtonElement | null)?.disabled
        )
      })

      // Release delayed 200 response for A (and keep SSR detail at base 87 to prove cache stays clean)
      forceDynamicDetailBaseOnly = true
      gateCrossTab.release()
      await p.waitForTimeout(300)

      assert.equal(await btnA.getAttribute('data-saved'), 'false')
      assert.equal((await countA.textContent())?.trim(), '87')

      // Navigating A -> /shop -> B -> Back to A must still show 87 / unsaved
      await p.locator('footer a[href="/shop"]').first().click()
      await p.waitForURL(/\/shop$/)
      await p.locator('[data-waterfall-card="prod_fav_standard_248"]').first().click()
      await p.waitForURL(/\/product\/12mm-emerald-cuban-chain/)
      await p.goBack()
      await p.waitForURL(/\/shop$/)
      await p.goBack()
      await p.waitForURL(/\/product\/bespoke-diamond-lion-medallion/)
      await p.locator('[data-testid="pdp-wishlist-button"]').first().waitFor({ state: 'visible' })
      assert.equal(await btnA.getAttribute('data-saved'), 'false')
      assert.equal((await countA.textContent())?.trim(), '87')

      // --- 1b. Held A response + B returns 401 -> releasing A MUST NOT pollute A cache ---
      resetWishlistMockState()
      await ctx.addCookies(authCookies)
      await p.goto('/shop', { waitUntil: 'networkidle' })
      await p.locator('[data-waterfall-card="prod_fav_custom_87"]').first().click()
      await p.waitForURL(/\/product\/bespoke-diamond-lion-medallion/)
      await btnA.waitFor({ state: 'visible' })

      const gateB401 = holdNextWishlistPost('prod_fav_custom_87')
      await btnA.click()
      await gateB401.arrived

      // Navigate to B and trigger 401 on B's wishlist click
      await p.locator('footer a[href="/shop"]').first().click()
      await p.waitForURL(/\/shop$/)
      await p.locator('[data-waterfall-card="prod_fav_standard_248"]').first().click()
      await p.waitForURL(/\/product\/12mm-emerald-cuban-chain/)
      forceWishlistPostStatusByProduct.set('prod_fav_standard_248', 401)
      await Promise.all([
        p.waitForURL(/\/account\/login\?next=/),
        p.locator('[data-testid="pdp-wishlist-button"]').first().click(),
      ])

      // Now release A's old 200 response -> must be dropped due to bumped sessionEpoch
      forceDynamicDetailBaseOnly = true
      gateB401.release()
      await p.waitForTimeout(300)

      await p.goBack()
      await p.waitForURL(/\/product\/12mm-emerald-cuban-chain/)
      await p.goBack()
      await p.waitForURL(/\/shop$/)
      await p.goBack()
      await p.waitForURL(/\/product\/bespoke-diamond-lion-medallion/)
      await btnA.waitFor({ state: 'visible' })
      assert.equal(await btnA.getAttribute('data-saved'), 'false')
      assert.equal((await countA.textContent())?.trim(), '87')

      // --- 2a & 2b. /account/wishlist GET 401 and Share POST 401 both clear A's confirmed cache ---
      for (const mode of ['get_401', 'share_401'] as const) {
        resetWishlistMockState()
        await ctx.addCookies(authCookies)
        await p.goto('/shop', { waitUntil: 'networkidle' })
        await p.locator('[data-waterfall-card="prod_fav_custom_87"]').first().click()
        await p.waitForURL(/\/product\/bespoke-diamond-lion-medallion/)
        await btnA.waitFor({ state: 'visible' })
        await btnA.click()
        await p.waitForFunction(() => {
          const btn = document.querySelector('[data-testid="pdp-wishlist-button"]')
          const cnt = document.querySelector('[data-testid="pdp-favorites-count"]')
          return (
            btn?.getAttribute('data-saved') === 'true' &&
            cnt?.textContent?.trim() === '88' &&
            !(btn as HTMLButtonElement | null)?.disabled
          )
        })

        if (mode === 'get_401') {
          forceWishlistGetStatus = 401
        } else {
          forceWishlistShareStatus = 401
        }

        // SPA navigate to /account/wishlist via site header Account link -> Saved Items tab
        await p.locator('header a[href="/account"]:visible').first().click()
        await p.waitForURL(/\/account$/)
        const wishlistNav = p.locator('a[href="/account/wishlist"]:visible').first()
        await wishlistNav.waitFor({ state: 'visible' })

        if (mode === 'get_401') {
          await Promise.all([
            p.waitForURL(/\/account\/login\?next=%2Faccount%2Fwishlist/),
            wishlistNav.click(),
          ])
        } else {
          await wishlistNav.click()
          await p.waitForURL(/\/account\/wishlist$/)
          const shareBtn = p.locator('button', { hasText: /Share Collection/i }).first()
          await shareBtn.waitFor({ state: 'visible' })
          await Promise.all([
            p.waitForURL(/\/account\/login\?next=%2Faccount%2Fwishlist/),
            shareBtn.click(),
          ])
        }

        // Return to A via pure SPA history navigation (zero full-page reload) -> confirmed cache MUST be cleared
        forceDynamicDetailBaseOnly = true
        await p.goBack()
        await p.waitForURL(/\/account$/)
        await p.goBack()
        await p.waitForURL(/\/product\/bespoke-diamond-lion-medallion/)
        await btnA.waitFor({ state: 'visible' })
        assert.equal(
          await btnA.getAttribute('data-saved'),
          'false',
          `${mode}: returning to A via SPA must show cleared unsaved state`
        )
        assert.equal((await countA.textContent())?.trim(), '87')
      }

      // --- 3. Rapid A (held) -> B -> immediately back to A -> release A -> live refresh to 88/saved + explicit action ---
      resetWishlistMockState()
      await ctx.addCookies(authCookies)
      await p.goto('/shop', { waitUntil: 'networkidle' })
      await p.locator('[data-waterfall-card="prod_fav_custom_87"]').first().click()
      await p.waitForURL(/\/product\/bespoke-diamond-lion-medallion/)
      await btnA.waitFor({ state: 'visible' })
      assert.equal((await countA.textContent())?.trim(), '87')

      const gateRapid = holdNextWishlistPost('prod_fav_custom_87')
      await btnA.click()
      await gateRapid.arrived
      // Explicit action: 'save' must have been sent (never ambiguous 'toggle')
      assert.deepEqual(capturedWishlistMutations.at(-1), {
        product_id: 'prod_fav_custom_87',
        action: 'save',
      })

      // While A is still in flight, switch to B, then IMMEDIATELY come back to A
      await p.locator('footer a[href="/shop"]').first().click()
      await p.waitForURL(/\/shop$/)
      await p.locator('[data-waterfall-card="prod_fav_standard_248"]').first().click()
      await p.waitForURL(/\/product\/12mm-emerald-cuban-chain/)
      await p.locator('[data-testid="pdp-wishlist-button"]').first().waitFor({ state: 'visible' })

      await p.goBack()
      await p.waitForURL(/\/shop$/)
      await p.goBack()
      await p.waitForURL(/\/product\/bespoke-diamond-lion-medallion/)
      await btnA.waitFor({ state: 'visible' })

      // Newly mounted A must IMMEDIATELY reflect shared in-flight state (88, saved, disabled)
      await p.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="pdp-wishlist-button"]') as HTMLButtonElement | null
        const cnt = document.querySelector('[data-testid="pdp-favorites-count"]')
        return (
          btn?.getAttribute('data-saved') === 'true' &&
          cnt?.textContent?.trim() === '88' &&
          btn?.disabled === true
        )
      })

      // Now release A's response -> newly mounted A must settle to enabled 88 / saved on both main & sticky bar
      gateRapid.release()
      await p.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="pdp-wishlist-button"]') as HTMLButtonElement | null
        const cnt = document.querySelector('[data-testid="pdp-favorites-count"]')
        return (
          btn?.getAttribute('data-saved') === 'true' &&
          cnt?.textContent?.trim() === '88' &&
          btn?.disabled === false
        )
      })

      await p.evaluate(() => {
      const footer = document.querySelector('footer')
      if (footer) {
        const spacer = document.createElement('div')
        spacer.style.height = '1400px'
        footer.parentElement?.insertBefore(spacer, footer)
      }
      window.scrollTo(0, 950)
      window.dispatchEvent(new Event('scroll'))
    })
      const stickyBar = p.locator('[data-pdp-sticky-bar="true"]')
      await p.waitForFunction(() => {
        const el = document.querySelector('[data-pdp-sticky-bar="true"]')
        return el?.getAttribute('data-pdp-sticky-visible') === 'true'
      })
      const stickyWishlist = stickyBar.locator('button[aria-label*="wishlist"]').first()
      assert.equal(await stickyWishlist.getAttribute('aria-pressed'), 'true')
      assert.equal((await stickyWishlist.textContent())?.trim(), '88')

      // Subsequent click sends explicit 'remove' and cleanly reverts to 87 / unsaved
      await p.evaluate(() => window.scrollTo(0, 0))
      await btnA.click()
      await p.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="pdp-wishlist-button"]') as HTMLButtonElement | null
        const cnt = document.querySelector('[data-testid="pdp-favorites-count"]')
        return (
          btn?.getAttribute('data-saved') === 'false' &&
          cnt?.textContent?.trim() === '87' &&
          btn?.disabled === false
        )
      })
      assert.deepEqual(capturedWishlistMutations.at(-1), {
        product_id: 'prod_fav_custom_87',
        action: 'remove',
      })
      assert.equal(savedSet.has('prod_fav_custom_87'), false)
    } finally {
      await ctx.close()
    }
  })
})
