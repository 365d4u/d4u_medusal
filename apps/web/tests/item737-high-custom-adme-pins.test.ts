import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { REVALIDATE_INTERNAL_HEADERS, handleInternalRevalidatePost } from '../src/lib/revalidate-internal.ts'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createServer as createNetServer, type AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { chromium, type Browser } from 'playwright'
import {
  HOT_STORY_VIDEOS,
  MAX_DEDUP_BACKFILL_ATTEMPTS,
  buildHighCustomFeedItems,
  buildHighCustomFilterHref,
  computeHighCustomDisplayTotal,
  computePillContainerScrollLeft,
  distributeHighCustomFeedColumns,
  fetchCatalogProductsWithBackfill,
  isHighCustomPinsEligibleParams,
  toDailyStoryPlayerItem,
  toDailyStoryWaterfallMediaDimensions,
} from '../src/content/pages/hot.ts'
import {
  MAX_EXCLUDE_PRODUCT_IDS,
  MAX_EXCLUDE_PRODUCT_IDS_ENCODED_BYTES,
  capExcludeProductIdsForQuery,
  fetchCatalogBrowse,
  fetchCatalogProductsPage,
  parseExcludeProductIdsParam,
} from '../src/lib/catalog-api.ts'
import { handleCatalogProductsQuery } from '../src/lib/catalog-products-bff.ts'
import {
  DEFAULT_DAILY_STORY_DEPOSIT_HINT,
  MAX_HIGH_CUSTOM_ALL_PIN_ITEMS,
  MAX_HIGH_CUSTOM_PIN_ITEMS,
  PINS_STOREFRONT_TIMEOUT_MS,
  fetchHighCustomPins,
  handleHighCustomPinsQuery,
  parseHighCustomPinCategoryParam,
  projectStoreHighCustomPinsResponse,
  resolveMaxHighCustomPinItems,
  resolvePinsStorefrontTimeoutMs,
  type HighCustomPinItem,
  type HighCustomPinnedDailyStoryItem,
} from '../src/lib/high-custom-pins-api.ts'
import { projectProductCard, type CatalogProductCard } from '../src/lib/storefront-api.ts'
import { computeWaterfallAspectRatio } from '../src/lib/waterfall-layout.ts'

const pinRefreshSecret = 'local-e2e-pin-refresh'
function pinRefreshRequest(origin: string, tamper = false) {
  const timestamp = String(Date.now())
  const body = JSON.stringify({ tags: ['high-custom-pins'], paths: ['/product-category/high-custom'] })
  const signature = createHmac('sha256', pinRefreshSecret).update(timestamp + '.' + body).digest('hex')
  return new Request(origin + '/api/internal/revalidate', {
    method: 'POST', body, headers: {
      'Content-Type': 'application/json',
      [REVALIDATE_INTERNAL_HEADERS.secret]: pinRefreshSecret,
      [REVALIDATE_INTERNAL_HEADERS.timestamp]: timestamp,
      [REVALIDATE_INTERNAL_HEADERS.signature]: tamper ? '0'.repeat(64) : signature,
    },
  })
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

const TEST_ENV: Record<string, string | undefined> = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://www.365d4u.com',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item737',
  STOREFRONT_COOKIE_SECRET: 'item737_test_secret_at_least_32_characters_long',
}

const COVER_9X16 = 'https://img.365d4u.com/c365/item737/cover-9x16.mp4'
const FULL_9X16 = 'https://img.365d4u.com/c365/item737/full-9x16.mp4'
const COVER_ONLY_VIDEO = 'https://img.365d4u.com/c365/item737/pure-video-cover.mp4'
const FULL_ONLY_VIDEO = 'https://img.365d4u.com/c365/item737/pure-video-full.mp4'
const IMG_1X1 = 'https://img.365d4u.com/c365/item737/img-1x1.png'
const IMG_4X5 = 'https://img.365d4u.com/c365/item737/img-4x5.png'
const IMG_UNSIZED_4X5 = 'https://img.365d4u.com/c365/item737/unsized-4x5.png'
const IMG_RING_STORY = 'https://img.365d4u.com/c365/item737/ring-story-4x5.png'
const IMG_WATCH_STORY = 'https://img.365d4u.com/c365/item737/watch-story-4x5.png'

const INTERNAL_LEAK_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|c[dt]\d{2}[a-z]{3}\d+|\badme\b|daily_record_id|ai_prompt|ai_tags|ai_generated/iu

function makeRawStoreProduct(
  index: number,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const padded = String(index).padStart(3, '0')
  return {
    id: `prod_hc_${padded}`,
    sales_channel_id: 'sc_default',
    region_id: 'reg_usd',
    handle: `custom-piece-${padded}`,
    title: `Custom Diamond Piece ${padded}`,
    subtitle: null,
    thumbnail: IMG_1X1,
    image_width: 1080,
    image_height: 1080,
    hover_image: null,
    cover_video_url: null,
    cover_video_width: null,
    cover_video_height: null,
    video_url: null,
    video_width: null,
    video_height: null,
    detail_video_width: null,
    detail_video_height: null,
    currency_code: 'usd',
    from_price: null,
    compare_at_price: null,
    has_price_range: false,
    is_ready_to_ship: false,
    requires_quote: true,
    custom_pricing: {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: 10000,
      estimated_total_min_cents: null,
      estimated_total_max_cents: null,
      estimated_price_note: null,
      self_serve_deposit_enabled: true,
    },
    in_stock: true,
    sale: null,
    rating_avg: 4.9,
    review_count: 10 + (index % 7),
    favorites_count: 20 + index,
    category_handles: ['high-custom'],
    created_at: `2026-12-${String(1 + (index % 25)).padStart(2, '0')}T00:00:00.000Z`,
    ...overrides,
  }
}

function makeDailyStory(
  overrides: Partial<HighCustomPinnedDailyStoryItem> = {}
): HighCustomPinnedDailyStoryItem {
  return {
    pin_id: 'pin_story_001',
    position: 1,
    kind: 'daily_story',
    id: 'story_001',
    category: 'pendant',
    title: 'Hand-Set Iced Nameplate Bench Showcase',
    cover_image_url: IMG_4X5,
    cover_video_url: COVER_9X16,
    full_video_url: FULL_9X16,
    cover_video_width: 720,
    cover_video_height: 1280,
    cover_image_width: 800,
    cover_image_height: 1000,
    full_video_width: 1080,
    full_video_height: 1920,
    duration_sec: 18,
    quote_cta: true,
    deposit_hint: 'Start with $100 deposit',
    ...overrides,
  }
}

function buildSolidPng(width: number, height: number): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const tag = Buffer.from(type, 'ascii')
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0)
    return Buffer.concat([len, tag, data, crcBuf])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.alloc((width * 3 + 1) * height)
  const idat = zlib.deflateSync(raw)
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ])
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
      // Wait for server startup
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

describe('Item 737 Unit: Pins API client, BFF, exclude_product_ids passthrough & waterfall integration', () => {
  it('retains historical SKU handles and encoded CDN filenames while redacting visible story copy', () => {
    const handle = 'pendant-ct26jan2443'
    const thumbnail = 'https://img.3654u.top/CD25AUG0337%E5%9B%BE%E7%89%87-2.jpg'
    const hover = 'https://img.365d4u.com/CD25JUL562-2.jpg'
    const cover = 'https://img.3654u.top/ct26jan2443-cover.mp4'
    const full = 'https://img.365d4u.com/CD25JUL562.mp4'
    const result = projectStoreHighCustomPinsResponse({
      enabled: true,
      items: [
        { pin_id: 'pin_product', kind: 'product', position: 0, product: makeRawStoreProduct(1, {
          handle, thumbnail, hover_image: hover, cover_video_url: cover, video_url: full,
        }) },
        { ...makeDailyStory({ title: '中文 CD25JUL562', deposit_hint: 'AI_generated',
          cover_image_url: thumbnail, cover_video_url: cover, full_video_url: full }),
          daily_record_id: 'internal-123', ai_tags: ['secret'] },
      ],
    }, null)
    assert.ok(result)
    assert.deepEqual(result.pinned_product_handles, [handle])
    assert.deepEqual(result.pinned_product_ids, ['prod_hc_001'])
    const [pin, story] = result.items
    assert.equal(pin.kind, 'product')
    assert.equal(pin.product.href, '/product/' + handle)
    assert.deepEqual([pin.product.image, pin.product.hoverImage, pin.product.cover_video_url, pin.product.video_url],
      [thumbnail, hover, cover, full])
    assert.equal(story.kind, 'daily_story')
    assert.deepEqual([story.cover_image_url, story.cover_video_url, story.full_video_url], [thumbnail, cover, full])
    assert.equal(story.title, '')
    assert.equal(story.deposit_hint, DEFAULT_DAILY_STORY_DEPOSIT_HINT)
    assert.doesNotMatch(JSON.stringify(story), /daily_record_id|internal-123|ai_tags|secret|中文/)
  })

  it('rejects untrusted, pending or traversing paths before media normalization on both kinds', () => {
    for (const path of [
      'https://adme.365d4u.com/a', 'https://10.11.11.96/a', 'http://img.3654u.top/a',
      'data:text/plain,a', 'javascript:alert(1)', 'https://img.3654u.top/a?private=1',
      'https://img.365d4u.com/a/../b', 'https://img.3654u.top/%2e%2e/b',
      'https://img.3654u.top/pending-abc/a', 'https://img.365d4u.com/%70ending-abc/b',
    ]) {
      const image = path + '.jpg'
      const video = path + '.mp4'
      const result = projectStoreHighCustomPinsResponse({
        enabled: true,
        items: [
          { pin_id: 'pin_product', position: 0, kind: 'product', product: makeRawStoreProduct(1, {
            thumbnail: image, hover_image: image, cover_video_url: video, video_url: video,
            image, images: [image], gallery_images: [image], video,
          }) },
          makeDailyStory({ cover_image_url: image, cover_video_url: video, full_video_url: video }),
        ],
      }, null)
      assert.equal(result?.items.length, 1, path)
      const pin = result.items[0]
      assert.equal(pin.kind, 'product')
      const p = pin.product
      assert.deepEqual([p.image, p.hoverImage, p.video, p.cover_video_url, p.video_url], [null, null, null, null, null], path)
    }
  })

  it('fetches GET /store/catalog/high-custom-pins with publishable key, projects products & daily stories, and degrades safely on timeout/errors', async () => {
    assert.equal(PINS_STOREFRONT_TIMEOUT_MS, 2500)
    assert.equal(resolvePinsStorefrontTimeoutMs({}), 2500)
    assert.equal(
      resolvePinsStorefrontTimeoutMs({ HIGH_CUSTOM_PINS_TIMEOUT_MS: '4200' }),
      4200
    )
    assert.equal(
      resolvePinsStorefrontTimeoutMs({ HIGH_CUSTOM_PINS_TIMEOUT_MS: '4200' }, 800),
      800
    )
    assert.equal(
      resolvePinsStorefrontTimeoutMs({ HIGH_CUSTOM_PINS_TIMEOUT_MS: 'invalid' }),
      2500
    )
    assert.equal(MAX_HIGH_CUSTOM_PIN_ITEMS, 60)
    assert.equal(MAX_HIGH_CUSTOM_ALL_PIN_ITEMS, 120)
    assert.equal(resolveMaxHighCustomPinItems(null), 120)
    assert.equal(resolveMaxHighCustomPinItems('all'), 120)
    assert.equal(resolveMaxHighCustomPinItems('pendant'), 60)
    assert.deepEqual(parseHighCustomPinCategoryParam(null), { ok: true, category: null })
    assert.deepEqual(parseHighCustomPinCategoryParam(''), { ok: true, category: null })
    assert.deepEqual(parseHighCustomPinCategoryParam('all'), { ok: true, category: null })
    assert.deepEqual(parseHighCustomPinCategoryParam('group-product'), {
      ok: true,
      category: 'group-product',
    })
    assert.deepEqual(parseHighCustomPinCategoryParam('rings'), { ok: false })
    assert.deepEqual(parseHighCustomPinCategoryParam('Ring'), { ok: false })
    assert.deepEqual(parseHighCustomPinCategoryParam('../secret'), { ok: false })
    assert.deepEqual(parseHighCustomPinCategoryParam('adme'), { ok: false })

    let capturedUrl = ''
    let capturedKey = ''
    const rawProduct = makeRawStoreProduct(1, {
      cover_video_url: COVER_9X16,
      cover_video_width: 720,
      cover_video_height: 1280,
      favorites_count: 88,
    })
    const unrenderableProduct = {
      ...makeRawStoreProduct(99),
      title: '中文非法标题',
    }
    const videoStory = makeDailyStory({ pin_id: 'pin_s1', position: 0, id: 'story_v1' })
    const emptyTitleImageStory = makeDailyStory({
      pin_id: 'pin_s2',
      position: 2,
      id: 'story_i2',
      title: '',
      cover_video_url: null,
      cover_video_width: null,
      cover_video_height: null,
      full_video_url: null,
      full_video_width: null,
      full_video_height: null,
      cover_image_url: IMG_4X5,
      cover_image_width: 800,
      cover_image_height: 1000,
      deposit_hint: 'CT26APR0001 internal',
    })

    const res = await fetchHighCustomPins('ring', {
      env: TEST_ENV,
      fetchImpl: async (input, init) => {
        capturedUrl = String(input)
        capturedKey = new Headers(init?.headers).get('x-publishable-api-key') ?? ''
        return Response.json({
          enabled: true,
          degraded: false,
          category: 'ring',
          pinned_product_ids: ['prod_hc_001', 'prod_hc_099'],
          pinned_product_handles: ['custom-piece-001', 'custom-piece-099'],
          items: [
            emptyTitleImageStory,
            { pin_id: 'pin_p1', position: 1, kind: 'product', product: rawProduct },
            { pin_id: 'pin_p99', position: 3, kind: 'product', product: unrenderableProduct },
            videoStory,
          ],
        })
      },
    })

    assert.equal(
      capturedUrl,
      'http://127.0.0.1:9000/store/catalog/high-custom-pins?category=ring'
    )
    assert.equal(capturedKey, 'pk_test_item737')
    assert.equal(res.enabled, true)
    assert.equal(res.degraded, false)
    assert.equal(res.category, 'ring')
    // Strictly sorted by position ascending and excludes unrenderable product from both items and pinned_product_ids
    assert.deepEqual(
      res.items.map((item) => item.pin_id),
      ['pin_s1', 'pin_p1', 'pin_s2']
    )
    assert.deepEqual(res.pinned_product_ids, ['prod_hc_001'])
    assert.deepEqual(res.pinned_product_handles, ['custom-piece-001'])

    const pinnedProduct = res.items[1]
    assert.equal(pinnedProduct?.kind, 'product')
    if (pinnedProduct?.kind === 'product') {
      assert.equal(pinnedProduct.product.href, '/product/custom-piece-001')
      assert.equal(pinnedProduct.product.cover_video_url, COVER_9X16)
      assert.equal(pinnedProduct.product.cover_video_width, 720)
      assert.equal(pinnedProduct.product.cover_video_height, 1280)
      assert.equal(pinnedProduct.product.favoritesCount, 88)
      assert.equal(pinnedProduct.product.customPricing?.deposit_cents, 10000)
    }

    const sanitizedStory = res.items[2]
    assert.equal(sanitizedStory?.kind, 'daily_story')
    if (sanitizedStory?.kind === 'daily_story') {
      assert.equal(sanitizedStory.title, '')
      assert.equal(sanitizedStory.deposit_hint, DEFAULT_DAILY_STORY_DEPOSIT_HINT)
      assert.equal(sanitizedStory.cover_video_url, null)
      assert.equal(sanitizedStory.full_video_url, null)
      assert.equal(sanitizedStory.cover_image_url, IMG_4X5)
    }

    // Timeout degrades silently without throwing
    const timedOut = await fetchHighCustomPins(null, {
      env: TEST_ENV,
      timeoutMs: 25,
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    })
    assert.deepEqual(timedOut, {
      enabled: false,
      degraded: true,
      category: null,
      pinned_product_ids: [],
      pinned_product_handles: [],
      items: [],
    })

    // Upstream 500 degrades silently
    const upstreamErr = await fetchHighCustomPins('pendant', {
      env: TEST_ENV,
      fetchImpl: async () => new Response('http://10.11.11.96:18788 bearer secret', { status: 500 }),
    })
    assert.deepEqual(upstreamErr, {
      enabled: false,
      degraded: true,
      category: 'pendant',
      pinned_product_ids: [],
      pinned_product_handles: [],
      items: [],
    })

    // Disabled response returns enabled: false, degraded: false
    const disabledProjected = projectStoreHighCustomPinsResponse(
      {
        enabled: false,
        degraded: false,
        category: null,
        pinned_product_ids: ['prod_should_not_appear'],
        pinned_product_handles: [],
        items: [videoStory],
      },
      null
    )
    assert.deepEqual(disabledProjected, {
      enabled: false,
      degraded: false,
      category: null,
      pinned_product_ids: [],
      pinned_product_handles: [],
      items: [],
    })
  })

  it('handles same-origin /shop/api/high-custom-pins BFF validation and sanitization', async () => {
    const badSlugRes = await handleHighCustomPinsQuery(
      new Request('https://www.365d4u.com/shop/api/high-custom-pins?category=INVALID_SLUG'),
      { env: TEST_ENV }
    )
    assert.equal(badSlugRes.status, 400)

    const dupSlugRes = await handleHighCustomPinsQuery(
      new Request('https://www.365d4u.com/shop/api/high-custom-pins?category=ring&category=chain'),
      { env: TEST_ENV }
    )
    assert.equal(dupSlugRes.status, 400)

    let seenPath = ''
    const allRes = await handleHighCustomPinsQuery(
      new Request('https://www.365d4u.com/shop/api/high-custom-pins?category=all'),
      {
        env: TEST_ENV,
        fetchImpl: async (input) => {
          seenPath = new URL(String(input)).pathname + new URL(String(input)).search
          return Response.json({
            enabled: true,
            degraded: false,
            category: null,
            pinned_product_ids: [],
            pinned_product_handles: [],
            items: [makeDailyStory()],
          })
        },
      }
    )
    assert.equal(allRes.status, 200)
    assert.equal(seenPath, '/store/catalog/high-custom-pins')
    assert.match(allRes.headers.get('cache-control') ?? '', /s-maxage=15/)
    const bodyText = await allRes.text()
    assert.equal(bodyText.includes('10.11.11.96'), false)
    assert.equal(bodyText.includes('pk_test_item737'), false)
  })

  it('validates and forwards exclude_product_ids through BFF, fetchCatalogBrowse, and fetchCatalogProductsPage', async () => {
    assert.deepEqual(parseExcludeProductIdsParam(null), { ok: true, value: undefined })
    assert.deepEqual(parseExcludeProductIdsParam(''), { ok: true, value: undefined })
    assert.deepEqual(parseExcludeProductIdsParam('prod_a,prod_b,prod_a'), {
      ok: true,
      value: ['prod_a', 'prod_b'],
    })
    assert.deepEqual(parseExcludeProductIdsParam('bad_id'), { ok: false })
    assert.deepEqual(
      parseExcludeProductIdsParam(
        Array.from({ length: 61 }, (_, i) => `prod_${i}`).join(',')
      ),
      { ok: false }
    )

    // BFF rejects invalid or >60 exclude_product_ids
    const badBff = await handleCatalogProductsQuery(
      new Request(
        'https://www.365d4u.com/shop/api/catalog-products?category_id=pcat_hc&exclude_product_ids=not_a_prod'
      ),
      { env: TEST_ENV }
    )
    assert.equal(badBff.status, 400)

    const tooManyBff = await handleCatalogProductsQuery(
      new Request(
        `https://www.365d4u.com/shop/api/catalog-products?exclude_product_ids=${Array.from(
          { length: 61 },
          (_, i) => `prod_${i}`
        ).join(',')}`
      ),
      { env: TEST_ENV }
    )
    assert.equal(tooManyBff.status, 400)

    // BFF forwards deduped exclude_product_ids cleanly
    let seenBffExclude: string | null = null
    const okBff = await handleCatalogProductsQuery(
      new Request(
        'https://www.365d4u.com/shop/api/catalog-products?category_id=pcat_hc&limit=24&offset=24&exclude_product_ids=prod_hc_001,prod_hc_002,prod_hc_001'
      ),
      {
        env: TEST_ENV,
        fetchImpl: async (input) => {
          seenBffExclude = new URL(String(input)).searchParams.get('exclude_product_ids')
          return Response.json({ products: [], count: 0, limit: 24, offset: 24 })
        },
      }
    )
    assert.equal(okBff.status, 200)
    assert.equal(seenBffExclude, 'prod_hc_001,prod_hc_002')

    // fetchCatalogBrowse & fetchCatalogProductsPage omit exclude_product_ids when empty and forward when non-empty
    const seenUrls: string[] = []
    await fetchCatalogBrowse(
      {
        category: 'pcat_hc',
        sort: 'menu_order',
        page: 1,
        limit: 24,
        excludeProductIds: ['prod_hc_001', 'prod_hc_002'],
      },
      {
        env: TEST_ENV,
        fetchImpl: async (input) => {
          seenUrls.push(String(input))
          return Response.json({ products: [], count: 0 })
        },
      }
    )
    await fetchCatalogProductsPage(
      {
        category_id: 'pcat_hc',
        sort: 'menu_order',
        limit: 24,
        offset: 0,
        exclude_product_ids: [],
      },
      {
        env: TEST_ENV,
        fetchImpl: async (input) => {
          seenUrls.push(String(input))
          return Response.json({ products: [], count: 0 })
        },
      }
    )
    assert.equal(
      new URL(seenUrls[0]!).searchParams.get('exclude_product_ids'),
      'prod_hc_001,prod_hc_002'
    )
    assert.equal(new URL(seenUrls[1]!).searchParams.has('exclude_product_ids'), false)
  })

  it('orders mixed pins ahead of normal products, deduplicates, computes natural ratios, and respects sort eligibility', () => {
    assert.equal(
      isHighCustomPinsEligibleParams({ sort: 'menu_order', page: 1 }),
      true
    )
    assert.equal(
      isHighCustomPinsEligibleParams({ sort: 'date', page: 1 }),
      false
    )
    assert.equal(
      isHighCustomPinsEligibleParams({ sort: 'price', page: 1 }),
      false
    )
    assert.equal(
      isHighCustomPinsEligibleParams({ sort: 'price-desc', page: 1 }),
      false
    )
    assert.equal(
      isHighCustomPinsEligibleParams({ sort: 'popularity', page: 1 }),
      false
    )
    assert.equal(
      isHighCustomPinsEligibleParams({ sort: 'rating', page: 1 }),
      false
    )
    assert.equal(
      isHighCustomPinsEligibleParams({ sort: 'menu_order', tag: 'iced', page: 1 }),
      false
    )

    const p1 = projectProductCard(makeRawStoreProduct(1))!
    const p2 = projectProductCard(makeRawStoreProduct(2))!
    const p3 = projectProductCard(makeRawStoreProduct(3))!
    const s1 = makeDailyStory({ pin_id: 'pin_s1', position: 0, id: 'story_1' })
    const s2 = makeDailyStory({
      pin_id: 'pin_s2',
      position: 2,
      id: 'story_2',
      title: '',
      cover_video_url: null,
      cover_video_width: null,
      cover_video_height: null,
      full_video_url: null,
      full_video_width: null,
      full_video_height: null,
      cover_image_url: IMG_4X5,
      cover_image_width: 800,
      cover_image_height: 1000,
    })

    const pins: HighCustomPinItem[] = [
      s2,
      { pin_id: 'pin_p2', position: 1, kind: 'product', product: p2 },
      s1,
    ]
    const feed = buildHighCustomFeedItems(pins, [p1, p2, p3])
    assert.deepEqual(
      feed.map((entry) =>
        entry.kind === 'daily_story' ? entry.story.id : entry.product.id
      ),
      ['story_1', 'prod_hc_002', 'story_2', 'prod_hc_001', 'prod_hc_003']
    )

    const cols = distributeHighCustomFeedColumns(feed, 4, 280, false)
    assert.equal(cols.length, 4)
    assert.equal(cols.flat().length, 5)
    assert.ok(
      Math.abs(
        computeWaterfallAspectRatio(toDailyStoryWaterfallMediaDimensions(s1)).ratio -
          720 / 1280
      ) < 1e-4
    )
    assert.ok(
      Math.abs(
        computeWaterfallAspectRatio(toDailyStoryWaterfallMediaDimensions(s2)).ratio - 0.8
      ) < 1e-4
    )

    // Pure-image daily story maps cleanly to empty videoUrl (never passed to <video>)
    const playerImg = toDailyStoryPlayerItem(s2)
    assert.equal(playerImg.videoUrl, '')
    assert.equal(playerImg.posterUrl, IMG_4X5)
    assert.equal(playerImg.name, '')

    // Video daily story prefers full_video_url over cover_video_url for fullscreen playback
    const playerVid = toDailyStoryPlayerItem(s1)
    assert.equal(playerVid.videoUrl, FULL_9X16)
    assert.equal(playerVid.posterUrl, IMG_4X5)
  })

  it('preserves solid-surface redlines, zero internal/AI/CDN copy in UI, and all 53 Hot Stories intact', () => {
    assert.equal(HOT_STORY_VIDEOS.length, 53)
    const filesToAudit = [
      'src/lib/high-custom-pins-api.ts',
      'src/app/shop/api/high-custom-pins/route.ts',
      'src/components/hot/HighCustomDailyStoryCard.tsx',
      'src/components/hot/HighCustomHotCatalogView.tsx',
      'src/components/hot/HotStoryPlayer.tsx',
      'src/components/hot/hot-stories.css',
    ]
    for (const rel of filesToAudit) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${rel} must never use backdrop-blur or backdrop-filter`
      )
    }
    for (const uiRel of [
      'src/components/hot/HighCustomDailyStoryCard.tsx',
      'src/components/hot/HighCustomHotCatalogView.tsx',
      'src/components/hot/HotStoryPlayer.tsx',
    ]) {
      const src = readFileSync(path.join(WEB_ROOT, uiRel), 'utf8')
      assert.equal(/\bR2\b|\bCDN\b/.test(src), false, `${uiRel} must not mention R2/CDN`)
      assert.equal(/AI concept/i.test(src), false, `${uiRel} must not mention AI concept`)
    }
    const catalogViewSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/hot/HighCustomHotCatalogView.tsx'),
      'utf8'
    )
    assert.equal(
      catalogViewSrc.includes('scrollIntoView'),
      false,
      'HighCustomHotCatalogView.tsx must scroll .hc-pills horizontally without scrollIntoView'
    )
  })

  it('supports up to 120 pins for All while keeping single subcategories capped at 60, supports ?fresh=1 no-store bypass, and caps exclude_product_ids <= 60 & <= 3072 B', async () => {
    const makeProductPinEntries = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        pin_id: `pin_all_${idx + 1}`,
        position: idx,
        kind: 'product' as const,
        product: makeRawStoreProduct(idx + 1),
      }))

    // All scope: 61 items & 120 items preserved; 130 items capped at 120
    const all61 = projectStoreHighCustomPinsResponse(
      { enabled: true, degraded: false, category: null, items: makeProductPinEntries(61) },
      null
    )
    assert.equal(all61?.items.length, 61)
    assert.equal(all61?.pinned_product_ids.length, 61)

    const all120 = projectStoreHighCustomPinsResponse(
      { enabled: true, degraded: false, category: null, items: makeProductPinEntries(120) },
      null
    )
    assert.equal(all120?.items.length, 120)
    assert.equal(all120?.pinned_product_ids.length, 120)

    const all130 = projectStoreHighCustomPinsResponse(
      { enabled: true, degraded: false, category: null, items: makeProductPinEntries(130) },
      null
    )
    assert.equal(all130?.items.length, 120)
    assert.equal(all130?.pinned_product_ids.length, 120)

    // Single subcategory (pendant) remains capped at 60
    const pendant75 = projectStoreHighCustomPinsResponse(
      { enabled: true, degraded: false, category: 'pendant', items: makeProductPinEntries(75) },
      'pendant'
    )
    assert.equal(pendant75?.items.length, 60)
    assert.equal(pendant75?.pinned_product_ids.length, 60)

    // capExcludeProductIdsForQuery caps at <= 60 AND encoded param length <= 3072 B
    const capped120 = capExcludeProductIdsForQuery(all120!.pinned_product_ids)
    assert.equal(capped120.length, MAX_EXCLUDE_PRODUCT_IDS)
    assert.deepEqual(capped120, all120!.pinned_product_ids.slice(0, 60))
    const encodedQueryLen = new URLSearchParams({
      exclude_product_ids: capped120.join(','),
    }).toString().length
    assert.ok(encodedQueryLen <= MAX_EXCLUDE_PRODUCT_IDS_ENCODED_BYTES)

    // Pathologically long product IDs (100 chars each) stay strictly within 3072 B
    const longIds = Array.from(
      { length: 60 },
      (_, idx) => `prod_${String(idx).padStart(3, '0')}_${'a'.repeat(91)}`
    )
    const cappedLong = capExcludeProductIdsForQuery(longIds)
    assert.ok(cappedLong.length > 0 && cappedLong.length < 60)
    const encodedLongLen = new URLSearchParams({
      exclude_product_ids: cappedLong.join(','),
    }).toString().length
    assert.ok(
      encodedLongLen <= MAX_EXCLUDE_PRODUCT_IDS_ENCODED_BYTES,
      `Expected encoded exclude_product_ids length <= 3072, got ${encodedLongLen}`
    )

    // BFF ?fresh=1 and Cache-Control: no-store bypass Next cache and set no-store response header
    let capturedUpstreamInit: RequestInit | undefined
    const freshRes = await handleHighCustomPinsQuery(
      new Request('https://www.365d4u.com/shop/api/high-custom-pins?category=pendant&fresh=1'),
      {
        env: TEST_ENV,
        fetchImpl: async (_input, init) => {
          capturedUpstreamInit = init
          return Response.json({ enabled: true, degraded: false, category: 'pendant', items: [] })
        },
      }
    )
    assert.equal(freshRes.status, 200)
    assert.equal(freshRes.headers.get('cache-control'), 'no-store, max-age=0')
    assert.equal(capturedUpstreamInit?.cache, 'no-store')
    assert.equal(Reflect.get(capturedUpstreamInit ?? {}, 'next'), undefined)

    let capturedNoStoreHeaderInit: RequestInit | undefined
    const noStoreHeaderRes = await handleHighCustomPinsQuery(
      new Request('https://www.365d4u.com/shop/api/high-custom-pins?category=all', {
        headers: { 'Cache-Control': 'no-store' },
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (_input, init) => {
          capturedNoStoreHeaderInit = init
          return Response.json({ enabled: true, degraded: false, category: null, items: [] })
        },
      }
    )
    assert.equal(noStoreHeaderRes.status, 200)
    assert.equal(noStoreHeaderRes.headers.get('cache-control'), 'no-store, max-age=0')
    assert.equal(capturedNoStoreHeaderInit?.cache, 'no-store')

    const badFreshRes = await handleHighCustomPinsQuery(
      new Request('https://www.365d4u.com/shop/api/high-custom-pins?fresh=invalid'),
      { env: TEST_ENV }
    )
    assert.equal(badFreshRes.status, 400)
  })

  it('auto-backfills deduped pages with a hard cap of 3, fixes mixed display total, preserves ?sub= in filter hrefs, and computes horizontal-only pill scrollLeft', async () => {
    assert.equal(MAX_DEDUP_BACKFILL_ATTEMPTS, 3)

    // 1. Auto-backfill skips 2 duplicate-only pages (pinned #61-#84, #85-#108) and returns page 3 fresh items
    const allPinnedSet = new Set(
      Array.from({ length: 108 }, (_, idx) => `prod_hc_${String(idx + 1).padStart(3, '0')}`)
    )
    const serverPool = Array.from({ length: 80 }, (_, idx) =>
      projectProductCard(makeRawStoreProduct(61 + idx))!
    ) // prod_hc_061 .. prod_hc_140
    const seenOffsets: number[] = []
    const backfillRes = await fetchCatalogProductsWithBackfill({
      startOffset: 0,
      limit: 24,
      seenProductIds: allPinnedSet,
      fetchPage: async (offset, limit) => {
        seenOffsets.push(offset)
        return {
          products: serverPool.slice(offset, offset + limit),
          count: serverPool.length,
        }
      },
    })
    assert.equal(backfillRes.aborted, false)
    assert.deepEqual(seenOffsets, [0, 24, 48])
    assert.equal(backfillRes.attempts, 3)
    assert.equal(backfillRes.nextOffset, 72)
    assert.equal(backfillRes.filteredDuplicateCount, 48)
    assert.equal(backfillRes.freshProducts.length, 24)
    assert.equal(backfillRes.freshProducts[0]?.id, 'prod_hc_109')
    assert.equal(backfillRes.exhausted, false)

    // 2. Hard cap of 3 backfills (4 total fetches) prevents infinite loop when all pages are duplicates
    const hugePinnedSet = new Set(
      Array.from({ length: 200 }, (_, idx) => `prod_hc_${String(idx + 1).padStart(3, '0')}`)
    )
    const capOffsets: number[] = []
    const cappedRes = await fetchCatalogProductsWithBackfill({
      startOffset: 0,
      limit: 12,
      seenProductIds: hugePinnedSet,
      fetchPage: async (offset, limit) => {
        capOffsets.push(offset)
        return {
          products: serverPool.slice(offset, offset + limit),
          count: serverPool.length,
        }
      },
    })
    assert.deepEqual(capOffsets, [0, 12, 24, 36])
    assert.equal(cappedRes.attempts, 4)
    assert.equal(cappedRes.freshProducts.length, 0)
    assert.equal(cappedRes.nextOffset, 48)
    assert.equal(cappedRes.exhausted, false)

    // 3. Stops immediately on empty batch (zero progress)
    const emptyOffsets: number[] = []
    const emptyRes = await fetchCatalogProductsWithBackfill({
      startOffset: 0,
      limit: 24,
      seenProductIds: allPinnedSet,
      fetchPage: async (offset) => {
        emptyOffsets.push(offset)
        return { products: [], count: 100 }
      },
    })
    assert.deepEqual(emptyOffsets, [0])
    assert.equal(emptyRes.exhausted, true)

    // 4. Mixed display total avoids double-counting 61+ overflow pinned products
    assert.equal(
      computeHighCustomDisplayTotal({
        feedItemCount: 84,
        pinnedItemCount: 80,
        serverTotalCount: 40,
        allPinnedProductCount: 80,
        queryExcludedProductCount: 60,
        clientFilteredDuplicateCount: 20,
        hasMore: true,
      }),
      100
    )
    assert.equal(
      computeHighCustomDisplayTotal({
        feedItemCount: 100,
        pinnedItemCount: 80,
        serverTotalCount: 40,
        allPinnedProductCount: 80,
        queryExcludedProductCount: 60,
        clientFilteredDuplicateCount: 20,
        hasMore: false,
      }),
      100
    )

    // 5. buildHighCustomFilterHref preserves ?sub= on subcategories and removes it on All
    assert.equal(
      buildHighCustomFilterHref(
        '/product-category/high-custom',
        { sort: 'menu_order', page: 1 },
        { sort: 'date', page: undefined },
        'pendant'
      ),
      '/product-category/high-custom?sort=date&sub=pendant'
    )
    assert.equal(
      buildHighCustomFilterHref(
        '/product-category/high-custom',
        { sort: 'date', tag: 'iced', page: 1 },
        { tag: undefined, page: undefined },
        'pendant'
      ),
      '/product-category/high-custom?sort=date&sub=pendant'
    )
    assert.equal(
      buildHighCustomFilterHref(
        '/product-category/high-custom',
        { sort: 'menu_order', page: 1 },
        { sort: 'date', page: undefined },
        null
      ),
      '/product-category/high-custom?sort=date'
    )

    // 6. computePillContainerScrollLeft returns horizontal target only when pill is out of visible bounds
    assert.equal(
      computePillContainerScrollLeft({
        containerScrollLeft: 0,
        containerClientWidth: 320,
        containerScrollWidth: 900,
        containerLeft: 0,
        pillLeft: 40,
        pillRight: 110,
      }),
      null
    )
    const targetScrollLeft = computePillContainerScrollLeft({
      containerScrollLeft: 0,
      containerClientWidth: 320,
      containerScrollWidth: 900,
      containerLeft: 0,
      pillLeft: 500,
      pillRight: 600,
    })
    assert.ok(
      targetScrollLeft !== null && targetScrollLeft > 0 && targetScrollLeft <= 580
    )
  })
})

describe('Item 737 Playwright E2E: high-custom adme pins, pagination dedup, daily story player, 3-channel contact & pills/sort', () => {
  const PNG_1X1 = buildSolidPng(640, 640)
  const PNG_4X5 = buildSolidPng(640, 800)
  const FIXTURE_MP4_PATH = path.join(
    WEB_ROOT,
    'public/videos/showcase/ct26novl019744.mp4'
  )

  const ALL_54_PRODUCTS = Array.from({ length: 54 }, (_, idx) =>
    makeRawStoreProduct(idx + 1, {
      ...(idx === 1
        ? {
            cover_video_url: COVER_9X16,
            cover_video_width: 720,
            cover_video_height: 1280,
          }
        : {}),
      category_handles:
        idx < 10
          ? ['high-custom', 'ring']
          : idx < 20
            ? ['high-custom', 'pendant']
            : ['high-custom'],
    })
  )

  const RING_PRODUCTS = ALL_54_PRODUCTS.slice(0, 10)

  const ALL_PINS_PAYLOAD = {
    enabled: true,
    degraded: false,
    category: null,
    pinned_product_ids: ['prod_hc_001', 'prod_hc_002'],
    pinned_product_handles: ['custom-piece-001', 'custom-piece-002'],
    items: [
      {
        pin_id: 'pin_all_0',
        position: 0,
        kind: 'product',
        product: ALL_54_PRODUCTS[0],
      },
      {
        pin_id: 'pin_all_1',
        position: 1,
        kind: 'daily_story',
        id: 'story_all_video',
        category: 'pendant',
        title: 'Custom Iced Medallion Studio Video',
        cover_image_url: IMG_4X5,
        cover_video_url: COVER_9X16,
        full_video_url: FULL_9X16,
        cover_video_width: 720,
        cover_video_height: 1280,
        cover_image_width: 800,
        cover_image_height: 1000,
        full_video_width: 1080,
        full_video_height: 1920,
        duration_sec: 16,
        quote_cta: true,
        deposit_hint: 'Start with $100 deposit',
      },
      {
        pin_id: 'pin_all_2',
        position: 2,
        kind: 'daily_story',
        id: 'story_all_image',
        category: 'ring',
        title: 'Bespoke Diamond Ring Photo Showcase',
        cover_image_url: IMG_4X5,
        cover_video_url: null,
        full_video_url: null,
        cover_video_width: null,
        cover_video_height: null,
        cover_image_width: 800,
        cover_image_height: 1000,
        full_video_width: null,
        full_video_height: null,
        duration_sec: null,
        quote_cta: true,
        deposit_hint: 'Start with $100 deposit',
      },
      {
        pin_id: 'pin_all_3',
        position: 3,
        kind: 'daily_story',
        id: 'story_all_untitled_pure_video',
        category: 'chain',
        title: '',
        cover_image_url: null,
        cover_video_url: COVER_ONLY_VIDEO,
        full_video_url: FULL_ONLY_VIDEO,
        cover_video_width: 720,
        cover_video_height: 1280,
        cover_image_width: null,
        cover_image_height: null,
        full_video_width: 720,
        full_video_height: 1280,
        duration_sec: 12,
        quote_cta: true,
        deposit_hint: 'Start with $100 deposit',
      },
      {
        pin_id: 'pin_all_4',
        position: 4,
        kind: 'daily_story',
        id: 'story_all_unsized_image',
        category: 'bracelet',
        title: 'Unsized Custom Bracelet Frame',
        cover_image_url: IMG_UNSIZED_4X5,
        cover_video_url: null,
        full_video_url: null,
        cover_video_width: null,
        cover_video_height: null,
        cover_image_width: null,
        cover_image_height: null,
        full_video_width: null,
        full_video_height: null,
        duration_sec: null,
        quote_cta: true,
        deposit_hint: 'Start with $100 deposit',
      },
      {
        pin_id: 'pin_all_5',
        position: 5,
        kind: 'product',
        product: ALL_54_PRODUCTS[1],
      },
    ],
  }

  const RING_PINS_PAYLOAD = {
    enabled: true,
    degraded: false,
    category: 'ring',
    pinned_product_ids: ['prod_hc_003'],
    pinned_product_handles: ['custom-piece-003'],
    items: [
      {
        pin_id: 'pin_ring_0',
        position: 0,
        kind: 'daily_story',
        id: 'story_ring_001',
        category: 'ring',
        title: 'Custom Championship Ring Craft',
        cover_image_url: IMG_RING_STORY,
        cover_video_url: null,
        full_video_url: null,
        cover_video_width: null,
        cover_video_height: null,
        cover_image_width: 800,
        cover_image_height: 1000,
        full_video_width: null,
        full_video_height: null,
        duration_sec: null,
        quote_cta: true,
        deposit_hint: 'Start with $100 deposit',
      },
      {
        pin_id: 'pin_ring_1',
        position: 1,
        kind: 'product',
        product: ALL_54_PRODUCTS[2],
      },
    ],
  }

  const WATCH_PINS_PAYLOAD = {
    enabled: true,
    degraded: false,
    category: 'watch',
    pinned_product_ids: [],
    pinned_product_handles: [],
    items: [
      {
        pin_id: 'pin_watch_0',
        position: 0,
        kind: 'daily_story',
        id: 'story_watch_001',
        category: 'watch',
        title: 'Full Iced Custom Watch Build',
        cover_image_url: IMG_WATCH_STORY,
        cover_video_url: null,
        full_video_url: null,
        cover_video_width: null,
        cover_video_height: null,
        cover_image_width: 800,
        cover_image_height: 1000,
        full_video_width: null,
        full_video_height: null,
        duration_sec: null,
        quote_cta: true,
        deposit_hint: 'Start with $100 deposit',
      },
    ],
  }

  const NINE_SUBCATEGORIES = [
    { id: 'pcat_pendant', handle: 'pendant', name: 'Pendant', rank: 1 },
    { id: 'pcat_chain', handle: 'chain', name: 'Chain', rank: 2 },
    { id: 'pcat_ring', handle: 'ring', name: 'Ring', rank: 3 },
    { id: 'pcat_bracelet', handle: 'bracelet', name: 'Bracelet', rank: 4 },
    { id: 'pcat_earrings', handle: 'earrings', name: 'Earrings', rank: 5 },
    { id: 'pcat_grillz', handle: 'grillz', name: 'Grillz', rank: 6 },
    { id: 'pcat_watch', handle: 'watch', name: 'Watch', rank: 7 },
    { id: 'pcat_glasses', handle: 'glasses', name: 'Glasses', rank: 8 },
    { id: 'pcat_group_product', handle: 'group-product', name: 'Group Product', rank: 9 },
  ]

  let pinsEnabled = true
  let customAllPinsPayload: Record<string, unknown> | null = null
  let customAllProductsPool: Array<Record<string, unknown>> | null = null
  const pinsRequests: Array<{ category: string | null }> = []
  const productRequests: Array<{
    category_id: string | null
    sort: string | null
    limit: string | null
    offset: string | null
    exclude_product_ids: string | null
  }> = []
  const trackingEvents: Array<Record<string, unknown>> = []

  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let webOrigin = ''

  function clearRecordedRequests() {
    pinsRequests.length = 0
    productRequests.length = 0
    trackingEvents.length = 0
  }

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

      if (url.pathname === '/store/tracking/events' && req.method === 'POST') {
        const chunks: Buffer[] = []
        req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        req.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
              string,
              unknown
            >
            trackingEvents.push(parsed)
          } catch {
            // ignore malformed
          }
          res.statusCode = 202
          res.end(JSON.stringify({ accepted: true }))
        })
        return
      }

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

      if (url.pathname === '/store/product-categories') {
        res.end(
          JSON.stringify({
            product_categories: [
              {
                id: 'pcat_high_custom',
                handle: 'high-custom',
                name: 'Custom',
                description: null,
                parent_category_id: null,
                rank: 0,
              },
              ...NINE_SUBCATEGORIES.map((sub) => ({
                ...sub,
                description: null,
                parent_category_id: 'pcat_high_custom',
              })),
            ],
          })
        )
        return
      }

      if (url.pathname.startsWith('/store/category-pages/')) {
        res.statusCode = 404
        res.end(JSON.stringify({ message: 'Not configured' }))
        return
      }

      if (url.pathname === '/store/stories/high-custom') {
        res.end(
          JSON.stringify({
            placement: 'high-custom',
            status: 'uninitialized',
            version: null,
            updated_at: null,
            items: [],
          })
        )
        return
      }

      if (url.pathname === '/store/catalog/high-custom-pins') {
        const category = url.searchParams.get('category')
        pinsRequests.push({ category })
        if (!pinsEnabled) {
          res.end(
            JSON.stringify({
              enabled: false,
              degraded: false,
              category: category ?? null,
              pinned_product_ids: [],
              pinned_product_handles: [],
              items: [],
            })
          )
          return
        }
        if (category === 'ring') {
          res.end(JSON.stringify(RING_PINS_PAYLOAD))
          return
        }
        if (category === 'watch') {
          res.end(JSON.stringify(WATCH_PINS_PAYLOAD))
          return
        }
        res.end(JSON.stringify(customAllPinsPayload ?? ALL_PINS_PAYLOAD))
        return
      }

      if (url.pathname === '/store/catalog/products') {
        const categoryId = url.searchParams.get('category_id')
        const sort = url.searchParams.get('sort')
        const limitRaw = url.searchParams.get('limit')
        const offsetRaw = url.searchParams.get('offset')
        const excludeRaw = url.searchParams.get('exclude_product_ids')

        productRequests.push({
          category_id: categoryId,
          sort,
          limit: limitRaw,
          offset: offsetRaw,
          exclude_product_ids: excludeRaw,
        })

        const limit = Number.parseInt(limitRaw || '24', 10) || 24
        const offset = Number.parseInt(offsetRaw || '0', 10) || 0
        const excludedList = excludeRaw ? excludeRaw.split(',').filter(Boolean) : []
        if (excludedList.length > 60) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: 'Too many exclude_product_ids' }))
          return
        }
        const excluded = new Set(excludedList)

        let pool =
          categoryId === 'pcat_ring'
            ? [...RING_PRODUCTS]
            : categoryId === 'pcat_watch'
              ? []
              : [...(customAllProductsPool ?? ALL_54_PRODUCTS)]

        if (sort === 'date') {
          pool = pool.slice().reverse()
        }

        const filtered = pool.filter((p) => !excluded.has(String(p.id)))
        const sliced = filtered.slice(offset, offset + limit)
        res.end(
          JSON.stringify({
            products: sliced,
            count: filtered.length,
            limit,
            offset,
          })
        )
        return
      }

      if (url.pathname === '/store/legacy') {
        const action = url.searchParams.get('action')
        if (action === 'homepage_settings') {
          res.end(
            JSON.stringify({
              data: {
                hot_tags: [
                  { id: 'tag_hot', name: 'Best Sellers', slug: 'best-sellers', count: 50 },
                ],
                collections: [{ id: 'col_cuban', name: 'Cuban', slug: 'cuban' }],
                slides: [],
                videos: [],
              },
            })
          )
          return
        }
        res.end(JSON.stringify({ data: {} }))
        return
      }

      res.end(JSON.stringify({}))
    })

    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const upstreamPort = (upstream.address() as AddressInfo).port

    nextProc = spawn(
      process.execPath,
      [
        path.join(WEB_ROOT, 'node_modules/next/dist/bin/next'),
        'start',
        '-H',
        '127.0.0.1',
        '-p',
        String(nextPort),
      ],
      {
        cwd: WEB_ROOT,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          APP_ORIGIN: webOrigin,
          NEXT_PUBLIC_SITE_URL: webOrigin,
          MEDUSA_BACKEND_URL: `http://127.0.0.1:${upstreamPort}`,
          MEDUSA_PUBLISHABLE_KEY: 'pk_test_737_e2e',
          STOREFRONT_REVALIDATE_INTERNAL_SECRET: pinRefreshSecret,
          STOREFRONT_COOKIE_SECRET: 'item737_e2e_secret_at_least_32_characters_long',
        },
        stdio: 'ignore',
      }
    )

    await waitForHttp(`${webOrigin}/robots.txt`)
    browser = await chromium.launch({ headless: true })
  })

  after(async () => {
    await browser?.close()
    if (nextProc && nextProc.exitCode === null) {
      nextProc.kill('SIGTERM')
    }
    if (upstream) {
      await new Promise<void>((resolve) => upstream!.close(() => resolve()))
    }
  })

  async function installMediaMocks(page: import('playwright').Page): Promise<void> {
    const mp4Bytes = readFileSync(FIXTURE_MP4_PATH)
    await page.route(/\/_next\/image/, async (route) => {
      const reqUrl = route.request().url()
      const is4x5 = reqUrl.includes('4x5')
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        headers: { 'cache-control': 'public, max-age=3600' },
        body: is4x5 ? PNG_4X5 : PNG_1X1,
      })
    })
    await page.route('https://img.365d4u.com/**', async (route) => {
      const url = route.request().url()
      if (url.endsWith('.mp4')) {
        await route.fulfill({
          status: 200,
          contentType: 'video/mp4',
          headers: { 'accept-ranges': 'bytes' },
          body: mp4Bytes,
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: url.includes('4x5') ? PNG_4X5 : PNG_1X1,
      })
    })
    await page.route('https://img.3654u.top/**', async (route) => {
      const url = route.request().url()
      if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(url)) {
        await route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 })
        return
      }
      await route.fulfill({ status: 204, body: '' })
    })
  }

  it('keeps /product-category/high-custom 100% original without exclude_product_ids when pins switch is disabled', async () => {
    pinsEnabled = false
    clearRecordedRequests()

    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    const browserTrackingEvents: Array<Record<string, unknown>> = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/tracking/events') {
        const body = req.postData()
        if (body) {
          try {
            browserTrackingEvents.push(JSON.parse(body) as Record<string, unknown>)
          } catch {
            // ignore
          }
        }
      }
    })
    await installMediaMocks(page)

    await page.goto(`${webOrigin}/product-category/high-custom`, { waitUntil: 'load' })
    await page.waitForSelector('[data-testid="high-custom-masonry-feed"]')

    const dailyCards = await page.locator('[data-testid="high-custom-daily-story-card"]').count()
    const productCards = await page.locator('[data-testid="high-custom-product-card"]').count()
    const hotRailCards = await page.locator('[data-testid="hot-story-card"]').count()

    assert.equal(dailyCards, 0)
    assert.equal(productCards, 24)
    assert.equal(hotRailCards, 53)
    assert.ok(productRequests.length >= 1)
    for (const req of productRequests) {
      assert.equal(req.exclude_product_ids, null, 'Must never send exclude_product_ids when disabled')
    }
    assert.deepEqual(pageErrors, [])

    await context.close()
  })

  it('renders mixed pins in position order with natural ratios, zero overlap, zero leaks on desktop & mobile', async () => {
    pinsEnabled = true
    assert.equal((await fetch(pinRefreshRequest(webOrigin))).status, 200)

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      clearRecordedRequests()
      const context = await browser!.newContext({ viewport })
      const page = await context.newPage()
      const pageErrors: string[] = []
      page.on('pageerror', (err) => pageErrors.push(err.message))
      await installMediaMocks(page)

      await page.goto(`${webOrigin}/product-category/high-custom`, { waitUntil: 'load' })
      await page.waitForSelector('[data-daily-story-id="story_all_video"] .hc-photo')

      // Wait for unsized 4:5 daily story image to dynamically measure and reflow
      await page.waitForFunction(
        () => {
          const el = document.querySelector(
            '[data-daily-story-id="story_all_unsized_image"] .hc-photo'
          )
          const val = Number(el?.getAttribute('data-hc-aspect-ratio'))
          return Number.isFinite(val) && Math.abs(val - 0.8) < 0.02
        },
        undefined,
        { timeout: 10_000 }
      )

      const inspection = await page.evaluate(() => {
        const cols = Array.from(document.querySelectorAll('.hc-col'))
        const firstRowIds = cols.map((col) => {
          const first = col.querySelector('.hc-tile')
          return (
            first?.getAttribute('data-daily-story-id') ??
            first?.getAttribute('data-product-id') ??
            null
          )
        })

        const ratioOf = (selector: string) => {
          const el = document.querySelector(`${selector} .hc-photo`) as HTMLElement | null
          if (!el) return null
          const r = el.getBoundingClientRect()
          return r.height > 0 ? r.width / r.height : 0
        }

        let hasOverlap = false
        for (const col of cols) {
          const rects = Array.from(col.querySelectorAll('.hc-tile')).map((t) =>
            t.getBoundingClientRect()
          )
          for (let i = 1; i < rects.length; i += 1) {
            if (rects[i]!.top < rects[i - 1]!.bottom - 1) hasOverlap = true
          }
        }

        const untitledCard = document.querySelector(
          '[data-daily-story-id="story_all_untitled_pure_video"]'
        )
        const untitledHasTitleRow = Boolean(
          untitledCard?.querySelector('[data-testid="daily-story-title-row"], .hc-item-name')
        )
        const untitledDepositText =
          untitledCard?.querySelector('[data-testid="daily-story-deposit-hint"]')?.textContent?.trim() ??
          ''
        const untitledQuoteText =
          untitledCard?.querySelector('[data-testid="daily-story-quote-cta"]')?.textContent?.trim() ??
          ''
        const untitledBrokenImgs = Array.from(
          untitledCard?.querySelectorAll('img') ?? []
        ).filter((img) => img.complete && img.naturalWidth === 0).length

        const pinnedProductHref =
          document
            .querySelector('[data-product-id="prod_hc_001"] a.hc-tile-main')
            ?.getAttribute('href') ?? ''

        return {
          colCount: cols.length,
          firstRowIds,
          ratioProduct1x1: ratioOf('[data-product-id="prod_hc_001"]'),
          ratioVideoStory9x16: ratioOf('[data-daily-story-id="story_all_video"]'),
          ratioImageStory4x5: ratioOf('[data-daily-story-id="story_all_image"]'),
          ratioUnsized4x5: ratioOf('[data-daily-story-id="story_all_unsized_image"]'),
          hasOverlap,
          untitledHasTitleRow,
          untitledDepositText,
          untitledQuoteText,
          untitledBrokenImgs,
          pinnedProductHref,
          hotRailCount: document.querySelectorAll('[data-testid="hot-story-card"]').length,
          bodyText: document.body.innerText,
        }
      })

      const expectedFirstRow =
        viewport.width >= 1024
          ? ['prod_hc_001', 'story_all_video', 'story_all_image', 'story_all_untitled_pure_video']
          : ['prod_hc_001', 'story_all_video']
      assert.deepEqual(inspection.firstRowIds, expectedFirstRow)
      assert.ok(Math.abs((inspection.ratioProduct1x1 ?? 0) - 1.0) < 0.03)
      assert.ok(Math.abs((inspection.ratioVideoStory9x16 ?? 0) - 0.5625) < 0.03)
      assert.ok(Math.abs((inspection.ratioImageStory4x5 ?? 0) - 0.8) < 0.03)
      assert.ok(Math.abs((inspection.ratioUnsized4x5 ?? 0) - 0.8) < 0.03)
      assert.equal(inspection.hasOverlap, false)
      assert.equal(inspection.untitledHasTitleRow, false)
      assert.equal(inspection.untitledDepositText, 'Start with $100 deposit')
      assert.equal(inspection.untitledQuoteText, 'Request a quote')
      assert.equal(inspection.untitledBrokenImgs, 0)
      assert.equal(inspection.pinnedProductHref, '/product/custom-piece-001')
      assert.equal(inspection.hotRailCount, 53)
      assert.equal(INTERNAL_LEAK_RE.test(inspection.bodyText), false)
      if (viewport.width === 1440) {
        assert.ok(
          productRequests.some(
            (r) =>
              r.offset === '0' &&
              r.exclude_product_ids === 'prod_hc_001,prod_hc_002'
          ),
          `Expected initial SSR offset=0 exclude_product_ids in ${JSON.stringify(productRequests)}`
        )
      }
      assert.deepEqual(pageErrors, [])

      await context.close()
    }
  })

  it('paginates across batches with a fixed exclude_product_ids snapshot, zero duplicates, zero missing products, and zero pin refetches', async () => {
    pinsEnabled = true
    assert.equal((await fetch(pinRefreshRequest(webOrigin))).status, 200)
    clearRecordedRequests()

    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    const browserPinsBffCalls: string[] = []
    const browserCatalogBffCalls: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('request', (req) => {
      const u = new URL(req.url())
      if (u.pathname === '/shop/api/high-custom-pins') {
        browserPinsBffCalls.push(u.search)
      } else if (u.pathname === '/shop/api/catalog-products') {
        browserCatalogBffCalls.push(u.search)
      }
    })
    await installMediaMocks(page)

    await page.goto(`${webOrigin}/product-category/high-custom`, { waitUntil: 'load' })
    await page.waitForSelector('[data-testid="high-custom-load-more"]')

    const pinsCountAfterInitial = pinsRequests.length
    assert.ok(pinsCountAfterInitial >= 1)

    // Page 2 (offset=24) -> 2 pinned + 24 + 24 = 50 product cards
    await page.click('[data-testid="high-custom-load-more"]')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="high-custom-product-card"]').length === 50,
      undefined,
      { timeout: 10_000 }
    )

    // Page 3 (offset=48) -> 2 pinned + 24 + 24 + 4 = 54 product cards
    await page.click('[data-testid="high-custom-load-more"]')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="high-custom-product-card"]').length === 54,
      undefined,
      { timeout: 10_000 }
    )

    // Assert pins were NOT re-fetched on pagination (neither backend nor browser BFF)
    assert.equal(pinsRequests.length, pinsCountAfterInitial)
    assert.equal(browserPinsBffCalls.length, 0)

    // Assert every pagination request carried the exact same fixed exclude_product_ids snapshot and pure normal-product offsets (24, 48)
    const parsedBffPages = browserCatalogBffCalls.map((search) => {
      const sp = new URLSearchParams(search)
      return {
        offset: sp.get('offset'),
        limit: sp.get('limit'),
        exclude: sp.get('exclude_product_ids'),
      }
    })
    assert.deepEqual(parsedBffPages, [
      { offset: '24', limit: '24', exclude: 'prod_hc_001,prod_hc_002' },
      { offset: '48', limit: '24', exclude: 'prod_hc_001,prod_hc_002' },
    ])
    assert.ok(
      productRequests.some(
        (r) => r.offset === '24' && r.exclude_product_ids === 'prod_hc_001,prod_hc_002'
      )
    )
    assert.ok(
      productRequests.some(
        (r) => r.offset === '48' && r.exclude_product_ids === 'prod_hc_001,prod_hc_002'
      )
    )

    // Assert all 54 catalog products appear once each (0 duplicates, 0 missing) + 4 daily stories
    const renderedProductIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="high-custom-product-card"]')).map(
        (el) => el.getAttribute('data-product-id') ?? ''
      )
    )
    const uniqueProductIds = new Set(renderedProductIds)
    assert.equal(renderedProductIds.length, 54)
    assert.equal(uniqueProductIds.size, 54)
    for (let i = 1; i <= 54; i += 1) {
      assert.ok(
        uniqueProductIds.has(`prod_hc_${String(i).padStart(3, '0')}`),
        `Missing prod_hc_${String(i).padStart(3, '0')}`
      )
    }
    const dailyCount = await page.locator('[data-testid="high-custom-daily-story-card"]').count()
    assert.equal(dailyCount, 4)
    assert.deepEqual(pageErrors, [])

    await context.close()
  })

  it('opens fullscreen Story player for video & pure-image daily stories, handles 3-channel contact & native tracking events without fake get_price_click', async () => {
    pinsEnabled = true
    assert.equal((await fetch(pinRefreshRequest(webOrigin))).status, 200)
    clearRecordedRequests()

    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    const browserTrackingEvents: Array<Record<string, unknown>> = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/tracking/events') {
        const body = req.postData()
        if (body) {
          try {
            browserTrackingEvents.push(JSON.parse(body) as Record<string, unknown>)
          } catch {
            // ignore
          }
        }
      }
    })
    await installMediaMocks(page)

    // Prevent external navigation when clicking sms:/https://wa.me/tel: links while letting onClick trackers run
    await page.addInitScript(() => {
      document.addEventListener(
        'click',
        (event) => {
          const anchor = (event.target as Element | null)?.closest('a[href]')
          if (!anchor) return
          const href = anchor.getAttribute('href') || ''
          if (/^(sms:|tel:|https:\/\/wa\.me\/|mailto:)/i.test(href)) {
            event.preventDefault()
          }
        },
        false
      )
    })

    await page.goto(`${webOrigin}/product-category/high-custom`, { waitUntil: 'load' })
    await page.waitForSelector('[data-daily-story-id="story_all_video"]')

    // 1. Open video daily story -> plays full_video_url (not cover_video_url)
    await page.click('[data-daily-story-id="story_all_video"] [data-testid="daily-story-media-trigger"]')
    await page.waitForSelector('[data-testid="hot-story-player"]')

    const videoPlayerState = await page.evaluate(() => {
      const player = document.querySelector('[data-testid="hot-story-player"]')
      const video = player?.querySelector('video') as HTMLVideoElement | null
      const title = player?.querySelector('[data-testid="hot-story-player-title"]')?.textContent
      const label = player?.querySelector('.hc-story-label')?.textContent
      return {
        videoSrc: video?.getAttribute('src') ?? '',
        title,
        label,
      }
    })
    assert.equal(videoPlayerState.videoSrc, FULL_9X16)
    assert.equal(videoPlayerState.title, 'Custom Iced Medallion Studio Video')
    assert.equal(videoPlayerState.label, 'Design concept')

    // Click Contact us inside Story player -> opens ContactChannelMenuPanel & fires open_contact_widget + contact
    await page.click('[data-testid="hot-story-contact-trigger"]')
    await page.waitForSelector('[data-testid="story-contact-panel"]')
    const storyWhatsapp = page.locator('[data-testid="story-contact-channel-whatsapp"]')
    await storyWhatsapp.waitFor({ state: 'visible' })
    await page.locator('[data-testid="story-contact-channel-sms"]').waitFor({ state: 'visible' })
    await page.locator('[data-testid="story-contact-channel-phone"]').waitFor({ state: 'visible' })
    await storyWhatsapp.click()

    await page.click('[data-testid="hot-story-close"]')
    await page.waitForSelector('[data-testid="hot-story-player"]', { state: 'detached' })

    // 2. Open pure-image daily story -> renders poster image with ZERO <video> element
    await page.click('[data-daily-story-id="story_all_image"] [data-testid="daily-story-media-trigger"]')
    await page.waitForSelector('[data-testid="hot-story-player"]')
    const imagePlayerState = await page.evaluate(() => {
      const player = document.querySelector('[data-testid="hot-story-player"]')
      return {
        videoCount: player?.querySelectorAll('video').length ?? 0,
        posterSrc:
          player?.querySelector('[data-testid="hot-story-poster-img"]')?.getAttribute('src') ?? '',
        title: player?.querySelector('[data-testid="hot-story-player-title"]')?.textContent ?? '',
      }
    })
    assert.equal(imagePlayerState.videoCount, 0)
    assert.equal(imagePlayerState.posterSrc, IMG_4X5)
    assert.equal(imagePlayerState.title, 'Bespoke Diamond Ring Photo Showcase')

    await page.click('[data-testid="hot-story-close"]')
    await page.waitForSelector('[data-testid="hot-story-player"]', { state: 'detached' })

    // 3. Click Request a quote on daily story card -> opens FloatingContactWidget 3-channel panel & fires native tracking
    await page.click('[data-daily-story-id="story_all_image"] [data-testid="daily-story-quote-cta"]')
    await page.waitForSelector('[data-testid="floating-contact-panel"]')
    const floatingSms = page.locator('[data-testid="floating-contact-channel-sms"]')
    await floatingSms.waitFor({ state: 'visible' })
    await page.locator('[data-testid="floating-contact-channel-whatsapp"]').waitFor({ state: 'visible' })
    await page.locator('[data-testid="floating-contact-channel-phone"]').waitFor({ state: 'visible' })
    await floatingSms.click()

    // Wait briefly for tracking POSTs to flush
    await page.waitForTimeout(400)

    const recordedEvents =
      browserTrackingEvents.length > 0 ? browserTrackingEvents : trackingEvents
    const eventNames = recordedEvents.map((e) => String(e.event_name ?? ''))
    assert.ok(
      eventNames.includes('open_contact_widget'),
      `Expected open_contact_widget in ${JSON.stringify(eventNames)}`
    )
    assert.ok(
      eventNames.includes('contact'),
      `Expected contact in ${JSON.stringify(eventNames)}`
    )
    assert.equal(
      eventNames.includes('get_price_click'),
      false,
      'Must never fabricate get_price_click on daily story cards'
    )
    assert.deepEqual(pageErrors, [])

    await context.close()
  })

  it('links subcategory pills with category pins, keeps pins visible when normal products are empty, and hides pins on non-Featured sort', async () => {
    pinsEnabled = true
    assert.equal((await fetch(pinRefreshRequest(webOrigin))).status, 200)
    clearRecordedRequests()

    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    const browserTrackingEvents: Array<Record<string, unknown>> = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/tracking/events') {
        const body = req.postData()
        if (body) {
          try {
            browserTrackingEvents.push(JSON.parse(body) as Record<string, unknown>)
          } catch {
            // ignore
          }
        }
      }
    })
    await installMediaMocks(page)

    await page.goto(`${webOrigin}/product-category/high-custom`, { waitUntil: 'load' })
    await page.waitForSelector('[data-daily-story-id="story_all_video"]')

    // 1. Switch to Ring pill -> fetches Ring pins & excludes prod_hc_003 from Ring catalog
    clearRecordedRequests()
    await page.click('[data-testid="high-custom-subcategory-pills"] button:has-text("Ring")')
    await page.waitForSelector('[data-daily-story-id="story_ring_001"]')

    assert.ok(pinsRequests.some((r) => r.category === 'ring'))
    assert.ok(
      productRequests.some(
        (r) =>
          r.category_id === 'pcat_ring' && r.exclude_product_ids === 'prod_hc_003'
      )
    )
    const ringState = await page.evaluate(() => {
      const cols = Array.from(document.querySelectorAll('.hc-col'))
      const firstRowIds = cols.map((col) => {
        const first = col.querySelector('.hc-tile')
        return (
          first?.getAttribute('data-daily-story-id') ??
          first?.getAttribute('data-product-id') ??
          null
        )
      })
      const productIds = Array.from(
        document.querySelectorAll('[data-testid="high-custom-product-card"]')
      ).map((el) => el.getAttribute('data-product-id') ?? '')
      return { firstRowIds, productIds }
    })
    assert.equal(ringState.productIds.length, 10)
    assert.equal(new Set(ringState.productIds).size, 10)
    assert.equal(ringState.firstRowIds[0], 'story_ring_001')
    assert.equal(ringState.firstRowIds[1], 'prod_hc_003')

    // 2. Switch to Watch pill (0 normal products, 1 pinned daily story) -> shows pinned card, no empty state
    await page.click('[data-testid="high-custom-subcategory-pills"] button:has-text("Watch")')
    await page.waitForSelector('[data-daily-story-id="story_watch_001"]')
    assert.equal(await page.locator('.hc-empty').count(), 0)
    assert.equal(await page.locator('[data-testid="high-custom-daily-story-card"]').count(), 1)

    // 3. Switch back to All -> restores initial All pins cleanly
    await page.click('[data-testid="high-custom-subcategory-pills"] button:has-text("All")')
    await page.waitForSelector('[data-daily-story-id="story_all_video"]')

    // 4. Switch to sort=date -> hides pins, skips high-custom-pins fetch, omits exclude_product_ids
    clearRecordedRequests()
    await page.goto(`${webOrigin}/product-category/high-custom?sort=date`, {
      waitUntil: 'load',
    })
    await page.waitForSelector('[data-testid="high-custom-masonry-feed"]')
    assert.equal(await page.locator('[data-testid="high-custom-daily-story-card"]').count(), 0)
    assert.equal(pinsRequests.length, 0)
    assert.ok(productRequests.length >= 1)
    for (const req of productRequests) {
      assert.equal(req.exclude_product_ids, null)
    }
    const firstSortedProductId = await page
      .locator('[data-testid="high-custom-product-card"]')
      .first()
      .getAttribute('data-product-id')
    assert.equal(firstSortedProductId, 'prod_hc_054')
    assert.deepEqual(pageErrors, [])

    await context.close()
  })

  it('handles All with 85 pinned products without HTTP 400, deduplicates 61-85 client-side, auto-backfills, and shows exact mixed count', async () => {
    const ALL_105_PRODUCTS = Array.from({ length: 105 }, (_, idx) =>
      makeRawStoreProduct(idx + 1, { category_handles: ['high-custom'] })
    )
    const PINNED_85_IDS = ALL_105_PRODUCTS.slice(0, 85).map((p) => String(p.id))
    const PINNED_85_HANDLES = ALL_105_PRODUCTS.slice(0, 85).map((p) => String(p.handle))
    customAllProductsPool = ALL_105_PRODUCTS
    customAllPinsPayload = {
      enabled: true,
      degraded: false,
      category: null,
      pinned_product_ids: PINNED_85_IDS,
      pinned_product_handles: PINNED_85_HANDLES,
      items: ALL_105_PRODUCTS.slice(0, 85).map((product, idx) => ({
        pin_id: `pin_all_85_${idx + 1}`,
        position: idx,
        kind: 'product',
        product,
      })),
    }

    try {
      pinsEnabled = true
      assert.equal((await fetch(pinRefreshRequest(webOrigin))).status, 200)
      clearRecordedRequests()

      const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
      const page = await context.newPage()
      const pageErrors: string[] = []
      const bffCatalogStatuses: Array<{ status: number; excludeCount: number; offset: string | null }> = []
      page.on('pageerror', (err) => pageErrors.push(err.message))
      page.on('response', (resp) => {
        const u = new URL(resp.url())
        if (u.pathname === '/shop/api/catalog-products') {
          const ex = u.searchParams.get('exclude_product_ids')
          bffCatalogStatuses.push({
            status: resp.status(),
            excludeCount: ex ? ex.split(',').filter(Boolean).length : 0,
            offset: u.searchParams.get('offset'),
          })
        }
      })
      await installMediaMocks(page)

      await page.goto(`${webOrigin}/product-category/high-custom`, { waitUntil: 'load' })
      await page.waitForSelector('[data-testid="high-custom-masonry-feed"]')

      // SSR sent <= 60 exclude_product_ids and returned 0 duplicates on page 1 (all 85 pins rendered)
      assert.ok(productRequests.length >= 1)
      for (const req of productRequests) {
        const count = req.exclude_product_ids
          ? req.exclude_product_ids.split(',').filter(Boolean).length
          : 0
        assert.ok(count <= 60, `Expected SSR exclude_product_ids <= 60, got ${count}`)
      }

      const initialIds = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-testid="high-custom-product-card"]')).map(
          (el) => el.getAttribute('data-product-id') ?? ''
        )
      )
      assert.equal(initialIds.length, 85)
      assert.equal(new Set(initialIds).size, 85)
      const initialCountNote = await page.locator('.hc-count-note').innerText()
      assert.equal(initialCountNote.trim(), 'Showing 85 of 105 custom pieces')

      // Load more: page 2 (offset=24) contains prod_hc_085 (dup) + prod_hc_086..prod_hc_105 (20 fresh)
      await page.click('[data-testid="high-custom-load-more"]')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="high-custom-product-card"]').length === 105,
        undefined,
        { timeout: 10_000 }
      )

      assert.ok(bffCatalogStatuses.length >= 1)
      for (const entry of bffCatalogStatuses) {
        assert.equal(entry.status, 200, 'Must never receive 400 when All has >60 pins')
        assert.equal(entry.excludeCount, 60)
      }

      const finalIds = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-testid="high-custom-product-card"]')).map(
          (el) => el.getAttribute('data-product-id') ?? ''
        )
      )
      assert.equal(finalIds.length, 105)
      assert.equal(new Set(finalIds).size, 105)
      const finalCountNote = await page.locator('.hc-count-note').innerText()
      assert.equal(finalCountNote.trim(), 'Showing 105 of 105 custom pieces')
      assert.deepEqual(pageErrors, [])

      await context.close()
    } finally {
      customAllPinsPayload = null
      customAllProductsPool = null
      assert.equal((await fetch(pinRefreshRequest(webOrigin))).status, 200)
    }
  })

  it('clears old list into solid skeleton on pill switch, renders new pins before slow catalog-products, keeps pins on 502, and retries from offset=0', async () => {
    pinsEnabled = true
    assert.equal((await fetch(pinRefreshRequest(webOrigin))).status, 200)
    clearRecordedRequests()

    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    await installMediaMocks(page)

    let releasePendantPins: () => void = () => {}
    const pendantPinsGate = new Promise<void>((resolve) => {
      releasePendantPins = resolve
    })
    let releasePendantCatalog: () => void = () => {}
    const pendantCatalogGate = new Promise<void>((resolve) => {
      releasePendantCatalog = resolve
    })
    let failFirstPendantCatalog = true
    const observedPendantCatalogCalls: Array<{
      offset: string | null
      sub: string | null
      categoryId: string | null
    }> = []
    const observedPendantPinsCalls: Array<{ fresh: string | null }> = []

    const PENDANT_PINS_RESPONSE = {
      enabled: true,
      degraded: false,
      category: 'pendant',
      pinned_product_ids: ['prod_hc_011'],
      pinned_product_handles: ['custom-piece-011'],
      items: [
        {
          pin_id: 'pin_pendant_0',
          position: 0,
          kind: 'daily_story',
          id: 'story_pendant_001',
          category: 'pendant',
          title: 'Bespoke Diamond Pendant Showcase',
          cover_image_url: IMG_4X5,
          cover_video_url: null,
          full_video_url: null,
          cover_video_width: null,
          cover_video_height: null,
          cover_image_width: 800,
          cover_image_height: 1000,
          full_video_width: null,
          full_video_height: null,
          duration_sec: null,
          quote_cta: true,
          deposit_hint: 'Start with $100 deposit',
        },
        {
          pin_id: 'pin_pendant_1',
          position: 1,
          kind: 'product',
          product: projectProductCard(ALL_54_PRODUCTS[10])!,
        },
      ],
    }

    await page.route('**/shop/api/high-custom-pins**', async (route) => {
      const u = new URL(route.request().url())
      if (u.searchParams.get('category') === 'pendant') {
        observedPendantPinsCalls.push({ fresh: u.searchParams.get('fresh') })
        if (observedPendantPinsCalls.length === 1) {
          await pendantPinsGate
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(PENDANT_PINS_RESPONSE),
        })
        return
      }
      await route.continue()
    })

    await page.route('**/shop/api/catalog-products**', async (route) => {
      const u = new URL(route.request().url())
      if (u.searchParams.get('category_id') === 'pcat_pendant') {
        observedPendantCatalogCalls.push({
          offset: u.searchParams.get('offset'),
          sub: u.searchParams.get('sub'),
          categoryId: u.searchParams.get('category_id'),
        })
        if (failFirstPendantCatalog) {
          failFirstPendantCatalog = false
          await pendantCatalogGate
          await route.fulfill({
            status: 502,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Upstream unavailable' }),
          })
          return
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            products: ALL_54_PRODUCTS.slice(11, 20).map((raw) => projectProductCard(raw)!),
            count: 9,
            limit: 24,
            offset: 0,
          }),
        })
        return
      }
      await route.continue()
    })

    await page.goto(`${webOrigin}/product-category/high-custom`, { waitUntil: 'load' })
    await page.waitForSelector('[data-daily-story-id="story_all_video"]')

    // 1. Click Pendant pill -> old All cards clear IMMEDIATELY, solid skeleton & aria-busy="true" show
    await page.click('[data-testid="high-custom-subcategory-pills"] button[data-sub-handle="pendant"]')
    await page.waitForSelector('[data-testid="high-custom-skeleton-grid"]')
    assert.equal(await page.locator('[data-daily-story-id="story_all_video"]').count(), 0)
    assert.equal(
      await page.locator('[data-testid="high-custom-feed-region"]').getAttribute('aria-busy'),
      'true'
    )

    // 2. Release Pendant pins while catalog-products is still pending -> pins render IMMEDIATELY!
    releasePendantPins()
    await page.waitForSelector('[data-daily-story-id="story_pendant_001"]')
    await page.waitForSelector('[data-testid="high-custom-products-loading"]')
    assert.equal(await page.locator('[data-testid="high-custom-skeleton-grid"]').count(), 0)

    // 3. Let catalog-products fail with 502 -> Pendant pins REMAIN visible + switchError Retry shown
    releasePendantCatalog()
    await page.waitForSelector('[data-testid="high-custom-switch-error"]')
    assert.equal(await page.locator('[data-daily-story-id="story_pendant_001"]').count(), 1)
    assert.equal(await page.locator('[data-product-id="prod_hc_011"]').count(), 1)
    assert.equal(await page.locator('[data-testid="high-custom-retry-load-more"]').count(), 0)

    // 4. Click Retry -> re-fetches Pendant from offset=0 with fresh=1 (NEVER calls loadMore)
    await page.click('[data-testid="high-custom-retry-switch"]')
    await page.waitForSelector('[data-product-id="prod_hc_012"]')
    assert.equal(await page.locator('[data-testid="high-custom-switch-error"]').count(), 0)
    assert.equal(await page.locator('[data-daily-story-id="story_pendant_001"]').count(), 1)
    assert.equal(await page.locator('[data-testid="high-custom-product-card"]').count(), 10)

    assert.deepEqual(observedPendantCatalogCalls, [
      { offset: '0', sub: null, categoryId: 'pcat_pendant' },
      { offset: '0', sub: null, categoryId: 'pcat_pendant' },
    ])
    assert.deepEqual(observedPendantPinsCalls, [{ fresh: null }, { fresh: '1' }])
    assert.deepEqual(pageErrors, [])

    await context.close()
  })

  it('keeps normal products browsable when pins return degraded: true, allows same-pill & button fresh retry without tech jargon, and prevents rapid-click race overwrites', async () => {
    pinsEnabled = true
    assert.equal((await fetch(pinRefreshRequest(webOrigin))).status, 200)
    clearRecordedRequests()

    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    await installMediaMocks(page)

    let chainPinsAttempt = 0
    const chainPinsRequests: Array<{ fresh: string | null }> = []
    let releaseLatePendantPins: () => void = () => {}
    const latePendantPinsGate = new Promise<void>((resolve) => {
      releaseLatePendantPins = resolve
    })
    let releaseLateChainPins: () => void = () => {}
    const lateChainPinsGate = new Promise<void>((resolve) => {
      releaseLateChainPins = resolve
    })
    let raceMode = false

    await page.route('**/shop/api/high-custom-pins**', async (route) => {
      const u = new URL(route.request().url())
      const cat = u.searchParams.get('category')
      if (raceMode) {
        if (cat === 'pendant') {
          await latePendantPinsGate
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              enabled: true,
              degraded: false,
              category: 'pendant',
              pinned_product_ids: [],
              pinned_product_handles: [],
              items: [
                makeDailyStory({
                  pin_id: 'pin_race_pendant',
                  position: 0,
                  id: 'story_race_pendant',
                  category: 'pendant',
                  title: 'Stale Pendant Story',
                }),
              ],
            }),
          })
          return
        }
        if (cat === 'chain') {
          await lateChainPinsGate
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              enabled: true,
              degraded: false,
              category: 'chain',
              pinned_product_ids: [],
              pinned_product_handles: [],
              items: [
                makeDailyStory({
                  pin_id: 'pin_race_chain',
                  position: 0,
                  id: 'story_race_chain',
                  category: 'chain',
                  title: 'Stale Chain Story',
                }),
              ],
            }),
          })
          return
        }
      }

      if (cat === 'chain') {
        chainPinsAttempt += 1
        chainPinsRequests.push({ fresh: u.searchParams.get('fresh') })
        if (chainPinsAttempt === 1) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'Cache-Control': 'no-store, max-age=0' },
            body: JSON.stringify({
              enabled: false,
              degraded: true,
              category: 'chain',
              pinned_product_ids: [],
              pinned_product_handles: [],
              items: [],
            }),
          })
          return
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            enabled: true,
            degraded: false,
            category: 'chain',
            pinned_product_ids: [],
            pinned_product_handles: [],
            items: [
              makeDailyStory({
                pin_id: 'pin_chain_recovered',
                position: 0,
                id: 'story_chain_recovered',
                category: 'chain',
                title: 'Heavy Iced Cuban Link Showcase',
              }),
            ],
          }),
        })
        return
      }
      await route.continue()
    })

    await page.goto(`${webOrigin}/product-category/high-custom`, { waitUntil: 'load' })
    await page.waitForSelector('[data-daily-story-id="story_all_video"]')

    // 1. Click Chain -> pins returns 200 + degraded: true; normal products remain browsable & gentle notice shown
    await page.click('[data-testid="high-custom-subcategory-pills"] button[data-sub-handle="chain"]')
    await page.waitForSelector('[data-testid="high-custom-featured-notice"]')
    const noticeText = await page.locator('[data-testid="high-custom-featured-notice"]').innerText()
    assert.equal(/degraded|BFF|R2|CDN|502|timeout/i.test(noticeText), false)
    assert.ok((await page.locator('[data-testid="high-custom-product-card"]').count()) > 0)

    // 2. Click SAME Chain pill again -> bypasses short-circuit & sends fresh=1 -> recovers pins cleanly!
    await page.click('[data-testid="high-custom-subcategory-pills"] button[data-sub-handle="chain"]')
    await page.waitForSelector('[data-daily-story-id="story_chain_recovered"]')
    assert.equal(await page.locator('[data-testid="high-custom-featured-notice"]').count(), 0)
    assert.deepEqual(chainPinsRequests, [{ fresh: null }, { fresh: '1' }])

    // 3. Rapid clicks: Pendant -> Chain -> All; late Pendant & Chain responses MUST NOT overwrite All
    raceMode = true
    await page.click('[data-testid="high-custom-subcategory-pills"] button[data-sub-handle="pendant"]')
    await page.click('[data-testid="high-custom-subcategory-pills"] button[data-sub-handle="chain"]')
    await page.click('[data-testid="high-custom-subcategory-pills"] button[data-sub-handle="all"]')
    await page.waitForSelector('[data-daily-story-id="story_all_video"]')

    releaseLatePendantPins()
    releaseLateChainPins()
    await page.waitForTimeout(250)

    assert.equal(await page.locator('[data-daily-story-id="story_all_video"]').count(), 1)
    assert.equal(await page.locator('[data-daily-story-id="story_race_pendant"]').count(), 0)
    assert.equal(await page.locator('[data-daily-story-id="story_race_chain"]').count(), 0)
    assert.equal(
      await page
        .locator('[data-testid="high-custom-subcategory-pills"] button[data-sub-handle="all"]')
        .getAttribute('aria-pressed'),
      'true'
    )
    assert.deepEqual(pageErrors, [])

    await context.close()
  })

  it('scrolls .hc-pills horizontally without vertical page jump and preserves ?sub= across sort & filter drawer links', async () => {
    pinsEnabled = true
    assert.equal((await fetch(pinRefreshRequest(webOrigin))).status, 200)
    clearRecordedRequests()

    const context = await browser!.newContext({ viewport: { width: 390, height: 844 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    await installMediaMocks(page)

    // 1. Deep-link ?sub=group-product -> auto-scrolls .hc-pills horizontally without scrolling page vertically
    await page.goto(`${webOrigin}/product-category/high-custom?sub=group-product`, {
      waitUntil: 'load',
    })
    await page.waitForSelector('[data-testid="high-custom-subcategory-pills"]')
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="high-custom-subcategory-pills"]')
        return Boolean(el && el.scrollLeft > 0)
      },
      undefined,
      { timeout: 5_000 }
    )
    const deepLinkMetrics = await page.evaluate(() => {
      const pills = document.querySelector('[data-testid="high-custom-subcategory-pills"]')
      return {
        windowScrollY: window.scrollY,
        pillsScrollLeft: pills?.scrollLeft ?? 0,
      }
    })
    assert.equal(deepLinkMetrics.windowScrollY, 0)
    assert.ok(deepLinkMetrics.pillsScrollLeft > 0)

    // 2. Scroll window down instantly, click a pill near the right edge of .hc-pills -> .hc-pills scrolls horizontally while window.scrollY stays unchanged!
    await page.evaluate(() => {
      window.scrollTo({ top: 220, behavior: 'instant' as ScrollBehavior })
      const pills = document.querySelector('[data-testid="high-custom-subcategory-pills"]')
      if (pills) pills.scrollLeft = 0
    })
    const beforeClickState = await page.evaluate(() => {
      const pills = document.querySelector('[data-testid="high-custom-subcategory-pills"]')
      return {
        windowScrollY: window.scrollY,
        pillsScrollLeft: pills?.scrollLeft ?? 0,
      }
    })
    assert.equal(beforeClickState.windowScrollY, 220)
    await page.locator('[data-testid="high-custom-subcategory-pills"] button[data-sub-handle="glasses"]').evaluate((el) => {
      ;(el as HTMLButtonElement).click()
    })
    await page.waitForFunction(
      () => {
        const pills = document.querySelector('[data-testid="high-custom-subcategory-pills"]')
        return Boolean(pills && pills.scrollLeft > 0)
      },
      undefined,
      { timeout: 5_000 }
    )
    await page.waitForTimeout(200)
    const afterGlassesClickY = await page.evaluate(() => window.scrollY)
    assert.equal(
      afterGlassesClickY,
      beforeClickState.windowScrollY,
      'Clicking a pill must never cause vertical page jump'
    )
    assert.equal(new URL(page.url()).searchParams.get('sub'), 'glasses')

    // Also switch to Pendant and verify ?sub=pendant is preserved across Sort, Tag, and Collection links
    await page.locator('[data-testid="high-custom-subcategory-pills"] button[data-sub-handle="pendant"]').evaluate((el) => {
      ;(el as HTMLButtonElement).click()
    })
    await page.waitForFunction(
      () => new URL(window.location.href).searchParams.get('sub') === 'pendant',
      undefined,
      { timeout: 5_000 }
    )
    assert.equal(await page.evaluate(() => window.scrollY), beforeClickState.windowScrollY)

    // 3. Open Filter & Sort drawer -> Sort, Tag, and Collection links preserve ?sub=pendant
    await page.click('[data-testid="high-custom-filter-trigger"]')
    await page.waitForSelector('[data-testid="high-custom-filter-drawer"]')
    const drawerHrefs = await page.evaluate(() => {
      const drawer = document.querySelector('[data-testid="high-custom-filter-drawer"]')
      const sortNewest = drawer?.querySelector('a[href*="sort=date"]')?.getAttribute('href') ?? ''
      const tagLink = drawer?.querySelector('a[href*="tag=best-sellers"]')?.getAttribute('href') ?? ''
      const colLink = drawer?.querySelector('a[href*="collection=cuban"]')?.getAttribute('href') ?? ''
      return { sortNewest, tagLink, colLink }
    })
    assert.match(drawerHrefs.sortNewest, /sort=date/)
    assert.match(drawerHrefs.sortNewest, /sub=pendant/)
    assert.match(drawerHrefs.tagLink, /tag=best-sellers/)
    assert.match(drawerHrefs.tagLink, /sub=pendant/)
    assert.match(drawerHrefs.colLink, /collection=cuban/)
    assert.match(drawerHrefs.colLink, /sub=pendant/)

    // 4. Close drawer and switch to All -> ?sub= is removed from URL and filter drawer links
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-testid="high-custom-filter-drawer"]', { state: 'detached' })
    await page.click('[data-testid="high-custom-subcategory-pills"] button[data-sub-handle="all"]')
    await page.waitForSelector('[data-daily-story-id="story_all_video"]')
    assert.equal(new URL(page.url()).searchParams.has('sub'), false)

    await page.click('[data-testid="high-custom-filter-trigger"]')
    await page.waitForSelector('[data-testid="high-custom-filter-drawer"]')
    const allSortHref =
      (await page
        .locator('[data-testid="high-custom-filter-drawer"] a[href*="sort=date"]')
        .first()
        .getAttribute('href')) ?? ''
    assert.equal(allSortHref.includes('sub='), false)
    assert.deepEqual(pageErrors, [])

    await context.close()
  })

  it('skips stale degraded SSR snapshot on All pill click or Ring -> All return and recovers via fresh=1', async () => {
    customAllPinsPayload = {
      enabled: false,
      degraded: true,
      category: null,
      pinned_product_ids: [],
      pinned_product_handles: [],
      items: [],
    }
    pinsEnabled = true
    assert.equal((await fetch(pinRefreshRequest(webOrigin))).status, 200)
    clearRecordedRequests()

    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    const browserAllPinsCalls: Array<{ fresh: string | null }> = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('request', (req) => {
      const u = new URL(req.url())
      if (u.pathname === '/shop/api/high-custom-pins' && !u.searchParams.get('category')) {
        browserAllPinsCalls.push({ fresh: u.searchParams.get('fresh') })
      }
    })
    await installMediaMocks(page)

    try {
      await page.goto(`${webOrigin}/product-category/high-custom`, { waitUntil: 'load' })
      await page.waitForSelector('[data-testid="high-custom-featured-notice"]')
      assert.equal(await page.locator('[data-daily-story-id="story_all_video"]').count(), 0)
      assert.ok((await page.locator('[data-testid="high-custom-product-card"]').count()) > 0)

      // Now upstream recovers! Clicking All pill skips degraded SSR snapshot and fetches fresh=1
      customAllPinsPayload = null
      await page.click('[data-testid="high-custom-subcategory-pills"] button[data-sub-handle="all"]')
      await page.waitForSelector('[data-daily-story-id="story_all_video"]')
      assert.equal(await page.locator('[data-testid="high-custom-featured-notice"]').count(), 0)
      assert.ok(
        browserAllPinsCalls.some((c) => c.fresh === '1'),
        `Expected fresh=1 retry on All pins, got ${JSON.stringify(browserAllPinsCalls)}`
      )
      assert.deepEqual(pageErrors, [])
    } finally {
      customAllPinsPayload = null
      await context.close()
      assert.equal((await fetch(pinRefreshRequest(webOrigin))).status, 200)
    }
  })
})

it('invalidates only the exact pin tag and lets callers bypass the 30 second cache', async () => {
  const { isAllowedRevalidateTag, isAllowedRevalidatePath } = await import('../src/lib/revalidate-internal.ts')
  assert.ok(isAllowedRevalidateTag('high-custom-pins'))
  assert.ok(isAllowedRevalidatePath('/product-category/high-custom'))
  for (const tag of ['high-custom-pins:*','high-custom-pins:ring','high-custom-pin']) {
    assert.equal(isAllowedRevalidateTag(tag), false)
  }
  for (const noStore of [false, true]) {
    let options: RequestInit | undefined
    await fetchHighCustomPins(null, { env: TEST_ENV, noStore, fetchImpl: async (_, init) => {
      options = init
      return Response.json({ enabled: true, items: [] })
    } })
    assert.ok(options)
    assert.equal(options.cache, noStore ? 'no-store' : undefined)
    assert.deepEqual(Reflect.get(options,'next'), noStore ? undefined : { tags: ['high-custom-pins'], revalidate: 30 })
  }
})

it('verifies the signed pin invalidation before refreshing tag and category page', async () => {
  const calls: string[] = []
  const send = (tamper: boolean) => handleInternalRevalidatePost(pinRefreshRequest('https://mock.invalid', tamper), {
    env: { STOREFRONT_REVALIDATE_INTERNAL_SECRET: pinRefreshSecret },
    revalidateTagFn: tag => calls.push(tag), revalidatePathFn: path => calls.push(path),
  })
  assert.equal((await send(true)).ok, false)
  assert.equal(calls.length, 0)
  assert.equal((await send(false)).ok, true)
  assert.deepEqual(calls, ['high-custom-pins', '/product-category/high-custom'])
})
