import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_TIMELINE_PAGE_SIZE,
  MAX_TIMELINE_PAGE_SIZE,
  handleTimelineApiQuery,
  isDailyShipmentsToastLiftedPath,
  isDailyShipmentsToastListingPath,
  isDailyShipmentsToastSilentPath,
  parseFeishuDailyShipments,
  queryDailyShipmentsPage,
  resetDailyShipmentsCache,
  type TimelineApiPayload,
} from '../src/lib/daily-shipments.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

const TEST_ENV = {
  MEDUSA_BACKEND_URL: 'http://medusa.internal:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item231',
}

const TOTAL_SYNTHETIC_ORDERS = 65
const BASE_NOW_MS = Date.UTC(2026, 11, 15, 16, 0, 0)
const VALID_IMG_BASE = 'https://media.example.invalid/item231'

function makeSyntheticFeishuRecords(count = TOTAL_SYNTHETIC_ORDERS) {
  return Array.from({ length: count }, (_, idx) => {
    const num = String(idx + 1).padStart(3, '0')
    const hasVideo = (idx + 1) % 5 === 0
    const media = [
      { type: 'image', media_url: `${VALID_IMG_BASE}/order-${num}.jpg` },
      ...(hasVideo
        ? [{ type: 'video', media_url: `${VALID_IMG_BASE}/order-${num}.mp4` }]
        : []),
    ]
    return {
      record_id: `rec_item231_${num}`,
      fields: {
        产品编号: [{ text: `ORDER-${num}` }],
        邮箱: { value: [{ text: `buyer${num}@secret-domain.test` }] },
        // Descending order: ORDER-001 is newest, ORDER-065 is oldest
        时间: BASE_NOW_MS - (idx + 1) * 3_600_000,
        每日出货素材: media,
      },
    }
  })
}

const syntheticFeishuRecords = makeSyntheticFeishuRecords(TOTAL_SYNTHETIC_ORDERS)
const syntheticParsedItems = parseFeishuDailyShipments({
  data: { data: { items: syntheticFeishuRecords } },
})

function assertNoPlaintextBuyerEmails(text: string) {
  assert.equal(
    /buyer\d{3}@secret-domain\.test/i.test(text),
    false,
    'Plaintext buyer email leaked in response'
  )
}

describe('Item 231: Toast route/viewport silence matrix & zero-blur guardrails', () => {
  it('hides toast on PDP and private/checkout routes across both desktop and mobile', () => {
    const alwaysSilent = [
      '/product',
      '/product/2mm-custom-name-tennis-chain',
      '/product/1-5-inch-fully-iced-360-cross-pendant?color=gold',
      '/pay',
      '/pay/inv_12345.token',
      '/payit/legacy-token',
      '/checkout',
      '/checkout/order-pay/123',
      '/cart',
      '/account',
      '/account/login',
      '/account/custom-orders',
      '/timeline',
      '/timeline#ORDER-001',
    ]

    for (const route of alwaysSilent) {
      assert.equal(
        isDailyShipmentsToastSilentPath(route, { isMobile: false }),
        true,
        `Desktop should be silent on ${route}`
      )
      assert.equal(
        isDailyShipmentsToastSilentPath(route, { isMobile: true }),
        true,
        `Mobile should be silent on ${route}`
      )
      assert.equal(isDailyShipmentsToastLiftedPath(route), false)
    }
  })

  it('hides toast on mobile (<768px) listing routes while keeping desktop listing mode active', () => {
    const listingRoutes = [
      '/shop',
      '/shop?feed=flash',
      '/product-category/chain',
      '/product-category/ready-to-ship/ready-to-ship-107',
      '/ready-to-ship',
      '/full-custom',
      '/semi-custom',
      '/search',
      '/search?q=cuban',
    ]

    for (const route of listingRoutes) {
      assert.equal(
        isDailyShipmentsToastListingPath(route),
        true,
        `Expected ${route} to be recognized as listing path`
      )
      assert.equal(
        isDailyShipmentsToastSilentPath(route, { isMobile: true }),
        true,
        `Mobile should be silent on listing route ${route}`
      )
      assert.equal(
        isDailyShipmentsToastSilentPath(route, { isMobile: false }),
        false,
        `Desktop should allow toast (with 6s auto-collapse) on ${route}`
      )
    }

    const retainedPublicRoutes = ['/', '/about', '/customer-says', '/faqs', '/contact']
    for (const route of retainedPublicRoutes) {
      assert.equal(isDailyShipmentsToastListingPath(route), false)
      assert.equal(isDailyShipmentsToastSilentPath(route, { isMobile: false }), false)
      assert.equal(isDailyShipmentsToastSilentPath(route, { isMobile: true }), false)
    }
  })

  it('enforces zero backdrop-blur across all toast and timeline source files', () => {
    const files = [
      'src/lib/daily-shipments-shared.ts',
      'src/lib/daily-shipments.ts',
      'src/components/storefront/DailyShipmentsToast.tsx',
      'src/components/timeline/TimelinePageClient.tsx',
      'src/app/timeline/page.tsx',
      'src/app/api/timeline/route.ts',
    ]
    for (const rel of files) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(/backdrop-blur/i.test(src), false, `${rel} must not use backdrop-blur`)
    }
  })
})

describe('Item 231: Server-side timeline pagination, full-catalog search & anchor API', () => {
  beforeEach(() => {
    resetDailyShipmentsCache()
  })

  it('paginates deterministically with 24 items per page and clamps invalid params', () => {
    assert.equal(syntheticParsedItems.length, TOTAL_SYNTHETIC_ORDERS)

    const p1 = queryDailyShipmentsPage(syntheticParsedItems)
    assert.equal(p1.page, 1)
    assert.equal(p1.limit, DEFAULT_TIMELINE_PAGE_SIZE)
    assert.equal(p1.items.length, 24)
    assert.equal(p1.items[0]?.id, 'ORDER-001')
    assert.equal(p1.items[23]?.id, 'ORDER-024')
    assert.equal(p1.total, 65)
    assert.equal(p1.totalAll, 65)
    assert.equal(p1.totalVideoCount, 13)
    assert.equal(p1.totalPages, 3)
    assert.equal(p1.hasMore, true)

    const p2 = queryDailyShipmentsPage(syntheticParsedItems, { page: 2 })
    assert.equal(p2.page, 2)
    assert.equal(p2.items.length, 24)
    assert.equal(p2.items[0]?.id, 'ORDER-025')
    assert.equal(p2.items[23]?.id, 'ORDER-048')
    assert.equal(p2.hasMore, true)

    const p3 = queryDailyShipmentsPage(syntheticParsedItems, { page: 3 })
    assert.equal(p3.page, 3)
    assert.equal(p3.items.length, 17)
    assert.equal(p3.items[0]?.id, 'ORDER-049')
    assert.equal(p3.items[16]?.id, 'ORDER-065')
    assert.equal(p3.hasMore, false)

    // Invalid and out-of-bounds query params clamp safely
    const clampedHigh = queryDailyShipmentsPage(syntheticParsedItems, {
      page: '999',
      limit: '500',
    })
    assert.equal(clampedHigh.limit, MAX_TIMELINE_PAGE_SIZE)
    assert.equal(clampedHigh.page, 2)
    assert.equal(clampedHigh.items.length, 5)
    assert.equal(clampedHigh.hasMore, false)

    const clampedBad = queryDailyShipmentsPage(syntheticParsedItems, {
      page: '-3',
      limit: 'not-a-number',
      filter: 'invalid',
    })
    assert.equal(clampedBad.page, 1)
    assert.equal(clampedBad.limit, DEFAULT_TIMELINE_PAGE_SIZE)
    assert.equal(clampedBad.filter, 'all')
  })

  it('searches across all 65 records, filters videos globally, and resolves deep anchors', () => {
    const searchRes = queryDailyShipmentsPage(syntheticParsedItems, { q: 'ORDER-055' })
    assert.equal(searchRes.total, 1)
    assert.equal(searchRes.totalAll, 65)
    assert.equal(searchRes.items[0]?.id, 'ORDER-055')
    assert.equal(searchRes.hasMore, false)

    const videoRes = queryDailyShipmentsPage(syntheticParsedItems, { filter: 'video' })
    assert.equal(videoRes.total, 13)
    assert.equal(videoRes.totalVideoCount, 13)
    assert.equal(videoRes.items.every((item) => item.hasVideo), true)
    assert.equal(videoRes.items.some((item) => item.id === 'ORDER-055'), true)

    const anchorRes = queryDailyShipmentsPage(syntheticParsedItems, {
      anchor: 'Order #order-055',
      limit: 24,
    })
    assert.equal(anchorRes.anchorItem?.id, 'ORDER-055')
    assert.equal(anchorRes.anchorPage, 3)

    const missingAnchor = queryDailyShipmentsPage(syntheticParsedItems, {
      anchor: 'DOES-NOT-EXIST',
    })
    assert.equal(missingAnchor.anchorItem, null)
    assert.equal(missingAnchor.anchorPage, null)
  })

  it('handleTimelineApiQuery serves masked JSON with cache headers and ignores cookies/auth', async () => {
    let forwardedHeaders: Record<string, string> = {}
    const req = new Request(
      'http://localhost:3001/api/timeline?page=2&limit=24&anchor=ORDER-055',
      {
        headers: {
          Cookie: 'd4u_session=secret',
          Authorization: 'Bearer secret-token',
        },
      }
    )

    const res = await handleTimelineApiQuery(req, {
      env: TEST_ENV,
      fetchImpl: async (_input, init) => {
        forwardedHeaders = Object.fromEntries(new Headers(init?.headers).entries())
        return Response.json({ data: { data: { items: syntheticFeishuRecords } } })
      },
    })

    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.match(res.headers.get('cache-control') ?? '', /public, s-maxage=60/)
    assert.equal(forwardedHeaders['cookie'], undefined)
    assert.equal(forwardedHeaders['authorization'], undefined)

    const bodyText = await res.text()
    assertNoPlaintextBuyerEmails(bodyText)
    assert.match(bodyText, /bu\*\*\*5@secret-domain\.test/)

    const data = JSON.parse(bodyText) as TimelineApiPayload
    assert.equal(data.page, 2)
    assert.equal(data.items.length, 24)
    assert.equal(data.items[0]?.id, 'ORDER-025')
    assert.equal(data.anchorItem?.id, 'ORDER-055')
    assert.equal(data.anchorPage, 3)
  })
})
