import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DAILY_SHIPMENTS_COLLAPSED_UNTIL_KEY,
  DAILY_SHIPMENTS_COLLAPSE_TTL_MS,
  fetchDailyShipments,
  filterDailyShipments,
  findShipmentByHash,
  formatShipmentRelativeTime,
  formatShipmentShortDate,
  groupShipmentsByDate,
  handleDailyShipmentsQuery,
  isDailyShipmentsToastLiftedPath,
  isDailyShipmentsToastSilentPath,
  maskShipmentEmail,
  parseFeishuDailyShipments,
  readDailyShipmentsCollapsed,
  resetDailyShipmentsCache,
  toSafeShipmentMediaUrl,
  toShipmentAnchorId,
  writeDailyShipmentsCollapsed,
  type DailyShipmentItem,
  type DailyShipmentsStorageLike,
} from '../src/lib/daily-shipments.ts'
import { buildStorefrontSitemap } from '../src/lib/sitemap-builder.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

const TEST_ENV = {
  MEDUSA_BACKEND_URL: 'http://medusa.internal:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item188',
}

function createMemoryStorage(): DailyShipmentsStorageLike & {
  store: Map<string, string>
} {
  const store = new Map<string, string>()
  return {
    store,
    getItem: (key) => (store.has(key) ? store.get(key)! : null),
    setItem: (key, value) => {
      store.set(key, value)
    },
    removeItem: (key) => {
      store.delete(key)
    },
  }
}

describe('Item 188: Server-side email masking & media URL sanitization', () => {
  it('masks customer emails strictly without ever returning plaintext', () => {
    assert.equal(maskShipmentEmail('alex.chen@gmail.com'), 'al***n@gmail.com')
    assert.equal(maskShipmentEmail('MARK@ICLOUD.COM'), 'MA***K@icloud.com')
    assert.equal(maskShipmentEmail('bob@yahoo.com'), 'b***@yahoo.com')
    assert.equal(maskShipmentEmail('ab@gmail.com'), 'a***@gmail.com')
    assert.equal(maskShipmentEmail('x@gmail.com'), '***@gmail.com')
    assert.equal(
      maskShipmentEmail('mailto:vip.buyer@example.com?subject=order'),
      'vi***r@example.com'
    )
    assert.equal(
      maskShipmentEmail('first.user@gmail.com, second.user@yahoo.com'),
      'fi***r@gmail.com'
    )
    assert.equal(maskShipmentEmail(''), null)
    assert.equal(maskShipmentEmail('   '), null)
    assert.equal(maskShipmentEmail('no email address'), null)
    assert.equal(maskShipmentEmail(null), null)
    assert.equal(maskShipmentEmail(undefined), null)
  })

  it('allows only valid https:// media URLs, cleans backticks/whitespace, and rejects unsafe schemes', () => {
    assert.equal(
      toSafeShipmentMediaUrl('  `https://img.3654u.top/c365/2026/12/piece-1.jpg`  '),
      'https://img.3654u.top/c365/2026/12/piece-1.jpg'
    )
    assert.equal(
      toSafeShipmentMediaUrl('https://cdn.example.com/videos/qc.mp4?token=abc'),
      'https://cdn.example.com/videos/qc.mp4?token=abc'
    )

    // Strictly reject unsafe or malformed URLs
    assert.equal(toSafeShipmentMediaUrl('http://img.3654u.top/insecure.jpg'), null)
    assert.equal(toSafeShipmentMediaUrl('javascript:alert(1)'), null)
    assert.equal(toSafeShipmentMediaUrl('data:image/svg+xml;base64,PHN2Zz4='), null)
    assert.equal(toSafeShipmentMediaUrl('vbscript:msgbox(1)'), null)
    assert.equal(toSafeShipmentMediaUrl('//img.3654u.top/proto-rel.jpg'), null)
    assert.equal(toSafeShipmentMediaUrl('https://user:pass@img.3654u.top/a.jpg'), null)
    assert.equal(toSafeShipmentMediaUrl('https://img.3654u.top/'), null)
    assert.equal(toSafeShipmentMediaUrl('https://localhost/a.jpg'), null)
    assert.equal(toSafeShipmentMediaUrl('https://img.3654u.top/has space.jpg'), null)
    assert.equal(toSafeShipmentMediaUrl(''), null)
    assert.equal(toSafeShipmentMediaUrl(null), null)
  })
})

describe('Item 188: Feishu multi-shape parsing, anchors & zero-plaintext API contract', () => {
  beforeEach(() => {
    resetDailyShipmentsCache()
  })

  it('parses all legacy Feishu field shapes, deduplicates anchors, and discards raw fields/emails', () => {
    const rawPayload = {
      code: 0,
      data: {
        data: {
          items: [
            {
              record_id: 'rec_001',
              fields: {
                产品编号: [{ text: 'D4U-8842' }],
                邮箱: { value: [{ text: 'alex.chen@gmail.com, backup@gmail.com' }] },
                时间: 1765684800000,
                每日出货素材: [
                  {
                    type: 'video',
                    media_url: ' `https://img.3654u.top/qc/8842.mp4` ',
                  },
                  {
                    type: 'image',
                    media_url: 'https://img.3654u.top/qc/8842-front.jpg',
                  },
                  {
                    type: 'image',
                    media_url: 'javascript:alert(1)',
                  },
                  {
                    type: 'image',
                    media_url: 'http://img.3654u.top/insecure.jpg',
                  },
                  {
                    type: 'image',
                    media_url: 'data:image/png;base64,AAAA',
                  },
                ],
              },
            },
            {
              record_id: 'rec_002',
              fields: {
                产品编号: { value: [{ name: 'D4U 8839' }] },
                邮箱: { value: [{ link: 'mailto:maria.silva@icloud.com' }] },
                时间: ['1765674000'], // 10-digit seconds inside array
                每日出货素材: [
                  {
                    type: 'image',
                    url: 'https://img.3654u.top/qc/8839-a.jpg',
                  },
                  {
                    type: 'image',
                    url: 'https://img.3654u.top/qc/8839-a.jpg', // duplicate URL
                  },
                ],
              },
            },
            {
              record_id: 'rec_003',
              fields: {
                产品编号: 'D4U-8842', // duplicate order ID -> unique anchor
                邮箱: { value: [{ text: 'no email address' }] },
                时间: { value: [1765600000000] },
                每日出货素材: [],
              },
            },
            {
              record_id: 'rec_fallback_004',
              fields: {
                产品编号: [],
                邮箱: 'solo.collector@yahoo.com',
                时间: '2026-12-10T12:00:00Z',
                每日出货素材: [
                  {
                    media_url: 'https://img.3654u.top/qc/video-by-ext.webm',
                  },
                ],
              },
            },
          ],
        },
      },
    }

    const items = parseFeishuDailyShipments(rawPayload)
    assert.equal(items.length, 4)

    // Sorted newest first: 2026-12-10 is 2026, while 1765684800000 is 2025-12-14
    const videoByExt = items.find((x) => x.id === 'rec_fallback_004')!
    assert.equal(videoByExt.hasVideo, true)
    assert.equal(videoByExt.coverImageUrl, null)
    assert.equal(videoByExt.status, 'completed')
    assert.equal(videoByExt.customerMasked, 'so***r@yahoo.com')
    assert.equal(videoByExt.media[0]?.type, 'video')

    const first = items.find((x) => x.anchorId === 'D4U-8842')!
    assert.equal(first.id, 'D4U-8842')
    assert.equal(first.status, 'completed')
    assert.equal(first.hasVideo, true)
    assert.equal(first.customerMasked, 'al***n@gmail.com')
    assert.equal(first.coverImageUrl, 'https://img.3654u.top/qc/8842-front.jpg')
    assert.equal(first.media.length, 2) // unsafe javascript/http/data URLs dropped

    const second = items.find((x) => x.id === 'D4U 8839')!
    assert.equal(second.anchorId, 'D4U-8839')
    assert.equal(second.customerMasked, 'ma***a@icloud.com')
    assert.equal(second.timestampMs, 1765674000000)
    assert.equal(second.media.length, 1) // duplicate URL removed
    assert.equal(second.hasVideo, false)

    const duplicate = items.find((x) => x.anchorId === 'D4U-8842-2')!
    assert.equal(duplicate.id, 'D4U-8842')
    assert.equal(duplicate.status, 'processing')
    assert.equal(duplicate.customerMasked, null)
    assert.equal(duplicate.media.length, 0)

    // Strict zero-plaintext-email & zero-raw-fields guarantee
    const serialized = JSON.stringify(items)
    assert.equal(serialized.includes('alex.chen@gmail.com'), false)
    assert.equal(serialized.includes('backup@gmail.com'), false)
    assert.equal(serialized.includes('maria.silva@icloud.com'), false)
    assert.equal(serialized.includes('solo.collector@yahoo.com'), false)
    assert.equal(serialized.includes('"fields"'), false)
    assert.equal(serialized.includes('javascript:'), false)
  })

  it('generates safe anchors and resolves URL hash targets case-insensitively', () => {
    assert.equal(toShipmentAnchorId('D4U-8842'), 'D4U-8842')
    assert.equal(toShipmentAnchorId('Order #D4U 8842'), 'D4U-8842')
    assert.equal(toShipmentAnchorId('###', 2), 'order-3')

    const sample: DailyShipmentItem[] = [
      {
        id: 'D4U-8842',
        anchorId: 'D4U-8842',
        timestampMs: 1765684800000,
        status: 'completed',
        customerMasked: 'al***n@gmail.com',
        coverImageUrl: null,
        hasVideo: false,
        media: [],
      },
    ]

    assert.equal(findShipmentByHash(sample, '#D4U-8842')?.id, 'D4U-8842')
    assert.equal(findShipmentByHash(sample, '#d4u-8842')?.id, 'D4U-8842')
    assert.equal(findShipmentByHash(sample, '#Order%20%23D4U-8842')?.id, 'D4U-8842')
    assert.equal(findShipmentByHash(sample, '#missing'), null)
  })

  it('BFF route returns masked JSON, never forwards client cookies/auth, caches briefly, and degrades cleanly', async () => {
    let fetchCalls = 0
    let forwardedHeaders: Record<string, string> = {}

    const mockFetch: typeof fetch = async (_input, init) => {
      fetchCalls += 1
      forwardedHeaders = Object.fromEntries(
        new Headers(init?.headers).entries()
      )
      return new Response(
        JSON.stringify({
          data: {
            data: {
              items: [
                {
                  record_id: 'rec_api_1',
                  fields: {
                    产品编号: [{ text: 'D4U-9001' }],
                    邮箱: { value: [{ text: 'secret.vip@gmail.com' }] },
                    时间: 1765684800000,
                    每日出货素材: [
                      {
                        type: 'image',
                        media_url: 'https://img.3654u.top/qc/9001.jpg',
                      },
                    ],
                  },
                },
              ],
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const req = new Request('http://localhost:3001/shop/api/daily-shipments', {
      headers: {
        Cookie: 'd4u_session=top-secret',
        Authorization: 'Bearer super-secret',
      },
    })

    const res1 = await handleDailyShipmentsQuery(req, {
      env: TEST_ENV,
      fetchImpl: mockFetch,
      useCache: true,
      nowMs: 1_000_000,
    })
    assert.equal(res1.status, 200)
    const bodyText = await res1.text()
    assert.equal(bodyText.includes('secret.vip@gmail.com'), false)
    assert.equal(bodyText.includes('se***p@gmail.com'), true)
    assert.equal(forwardedHeaders['x-publishable-api-key'], 'pk_test_item188')
    assert.equal(forwardedHeaders['cookie'], undefined)
    assert.equal(forwardedHeaders['authorization'], undefined)

    // Second call within TTL hits in-memory cache (stampede/cache protection)
    const res2 = await handleDailyShipmentsQuery(req, {
      env: TEST_ENV,
      fetchImpl: mockFetch,
      useCache: true,
      nowMs: 1_010_000,
    })
    assert.equal(res2.status, 200)
    assert.equal(fetchCalls, 1)

    // Network failure degrades gracefully to empty list without throwing
    resetDailyShipmentsCache()
    const failRes = await handleDailyShipmentsQuery(req, {
      env: TEST_ENV,
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED')
      },
    })
    assert.equal(failRes.status, 200)
    const failJson = (await failRes.json()) as { items: DailyShipmentItem[] }
    assert.deepEqual(failJson.items, [])

    // Missing publishable key degrades gracefully
    const noConfigItems = await fetchDailyShipments({ env: {} })
    assert.deepEqual(noConfigItems, [])
  })
})

describe('Item 188: Relative time, date grouping, filtering & search', () => {
  const NOW = Date.UTC(2026, 11, 14, 15, 0, 0) // 2026-12-14T15:00:00Z

  it('formats natural relative times without raw (UTC+8) suffixes', () => {
    assert.equal(
      formatShipmentRelativeTime(NOW - 20_000, { nowMs: NOW, timeZone: 'UTC' }),
      'Just now'
    )
    assert.equal(
      formatShipmentRelativeTime(NOW - 5 * 60_000, { nowMs: NOW, timeZone: 'UTC' }),
      '5 mins ago'
    )
    assert.equal(
      formatShipmentRelativeTime(NOW - 2 * 3_600_000, { nowMs: NOW, timeZone: 'UTC' }),
      '2 hours ago'
    )
    assert.equal(
      formatShipmentRelativeTime(NOW - 26 * 3_600_000, { nowMs: NOW, timeZone: 'UTC' }),
      'Yesterday'
    )
    assert.equal(
      formatShipmentRelativeTime(NOW - 4 * 86_400_000, { nowMs: NOW, timeZone: 'UTC' }),
      '4 days ago'
    )
    const older = formatShipmentRelativeTime(NOW - 12 * 86_400_000, {
      nowMs: NOW,
      timeZone: 'UTC',
    })
    assert.equal(older, 'Dec 2')
    assert.equal(older.includes('UTC'), false)
    assert.equal(
      formatShipmentShortDate(Date.UTC(2025, 11, 14, 10, 0, 0), {
        nowMs: NOW,
        timeZone: 'UTC',
      }),
      'Dec 14, 2025'
    )
  })

  it('groups shipments into Today, Yesterday, and formatted calendar dates', () => {
    const items: DailyShipmentItem[] = [
      {
        id: 'D4U-1',
        anchorId: 'D4U-1',
        timestampMs: Date.UTC(2026, 11, 14, 13, 0, 0),
        status: 'completed',
        customerMasked: 'al***n@gmail.com',
        coverImageUrl: 'https://img.3654u.top/1.jpg',
        hasVideo: true,
        media: [{ type: 'video', url: 'https://img.3654u.top/1.mp4' }],
      },
      {
        id: 'D4U-2',
        anchorId: 'D4U-2',
        timestampMs: Date.UTC(2026, 11, 13, 18, 0, 0),
        status: 'completed',
        customerMasked: 'ma***a@icloud.com',
        coverImageUrl: 'https://img.3654u.top/2.jpg',
        hasVideo: false,
        media: [{ type: 'image', url: 'https://img.3654u.top/2.jpg' }],
      },
      {
        id: 'D4U-3',
        anchorId: 'D4U-3',
        timestampMs: Date.UTC(2026, 11, 10, 12, 0, 0),
        status: 'processing',
        customerMasked: null,
        coverImageUrl: null,
        hasVideo: false,
        media: [],
      },
    ]

    const groups = groupShipmentsByDate(items, { nowMs: NOW, timeZone: 'UTC' })
    assert.equal(groups.length, 3)
    assert.equal(groups[0]?.label, 'Today · Dec 14, 2026')
    assert.equal(groups[1]?.label, 'Yesterday · Dec 13, 2026')
    assert.equal(groups[2]?.label, 'Dec 10, 2026')

    // Filtering and order search
    assert.equal(
      filterDailyShipments(items, { filter: 'all', query: '' }).length,
      3
    )
    assert.equal(
      filterDailyShipments(items, { filter: 'video', query: '' }).length,
      1
    )
    assert.equal(
      filterDailyShipments(items, { filter: 'all', query: 'Order #D4U-2' })[0]?.id,
      'D4U-2'
    )
    assert.equal(
      filterDailyShipments(items, { filter: 'video', query: 'D4U-2' }).length,
      0
    )
  })
})

describe('Item 188: Floating toast silent paths, 3h collapse memory & UI guardrails', () => {
  it('enforces strict silent routes on checkout/payment/cart/account/timeline', () => {
    const silentPaths = [
      '/pay',
      '/pay/',
      '/pay/inv_4abp.secret',
      '/pay/card-token-123',
      '/payit/legacy-token',
      '/checkout',
      '/checkout/confirm',
      '/cart',
      '/cart/review',
      '/account',
      '/account/login',
      '/account/orders/ord_1',
      '/timeline',
      '/timeline/',
      '/TIMELINE',
      null,
      undefined,
      '',
    ]
    for (const route of silentPaths) {
      assert.equal(
        isDailyShipmentsToastSilentPath(route),
        true,
        `Expected ${String(route)} to be silent`
      )
    }

    const activePaths = [
      '/',
      '/shop',
      '/product/custom-cuban-chain',
      '/product-category/chain',
      '/customer-says',
      '/about',
      '/payment-guide', // must NOT falsely match /pay
    ]
    for (const route of activePaths) {
      assert.equal(
        isDailyShipmentsToastSilentPath(route),
        false,
        `Expected ${route} to allow toast`
      )
    }

    assert.equal(isDailyShipmentsToastLiftedPath('/product/cuban-chain'), true)
    assert.equal(isDailyShipmentsToastLiftedPath('/'), false)
    assert.equal(isDailyShipmentsToastLiftedPath('/shop'), false)
  })

  it('remembers minimized state in localStorage for 3 hours and clears after expiry', () => {
    const storage = createMemoryStorage()
    const t0 = 1_700_000_000_000

    assert.equal(readDailyShipmentsCollapsed(storage, t0), false)

    writeDailyShipmentsCollapsed(storage, true, t0)
    assert.equal(
      storage.getItem(DAILY_SHIPMENTS_COLLAPSED_UNTIL_KEY),
      String(t0 + DAILY_SHIPMENTS_COLLAPSE_TTL_MS)
    )
    assert.equal(
      readDailyShipmentsCollapsed(storage, t0 + DAILY_SHIPMENTS_COLLAPSE_TTL_MS - 1000),
      true
    )

    // After 3h window expires, automatically resets and clears storage
    assert.equal(
      readDailyShipmentsCollapsed(storage, t0 + DAILY_SHIPMENTS_COLLAPSE_TTL_MS + 1),
      false
    )
    assert.equal(storage.getItem(DAILY_SHIPMENTS_COLLAPSED_UNTIL_KEY), null)

    // Manual expand clears immediately
    writeDailyShipmentsCollapsed(storage, true, t0)
    writeDailyShipmentsCollapsed(storage, false, t0)
    assert.equal(readDailyShipmentsCollapsed(storage, t0 + 1000), false)
  })

  it('includes /timeline in sitemap and enforces zero backdrop-blur / zero auth probes', async () => {
    const sitemapEntries = await buildStorefrontSitemap({
      siteUrl: 'https://www.365d4u.com',
      env: {},
    })
    assert.equal(
      sitemapEntries.some((entry) => entry.url === 'https://www.365d4u.com/timeline'),
      true,
      'Expected /timeline in sitemap'
    )

    const sourceFiles = [
      'src/lib/daily-shipments.ts',
      'src/app/shop/api/daily-shipments/route.ts',
      'src/app/timeline/page.tsx',
      'src/components/timeline/TimelinePageClient.tsx',
      'src/components/storefront/DailyShipmentsToast.tsx',
    ]

    for (const relPath of sourceFiles) {
      const content = readFileSync(path.join(WEB_ROOT, relPath), 'utf8')
      assert.equal(
        /backdrop-blur/i.test(content),
        false,
        `${relPath} must not contain backdrop-blur`
      )
      assert.equal(
        content.includes('/account/api/auth/session'),
        false,
        `${relPath} must not probe /account/api/auth/session`
      )
    }
  })
})
