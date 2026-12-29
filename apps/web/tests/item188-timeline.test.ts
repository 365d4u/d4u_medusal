import { after, before, describe, it, beforeEach, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import {
  DAILY_SHIPMENTS_API_PATH,
  DAILY_SHIPMENTS_LISTING_AUTO_COLLAPSE_MS,
  DAILY_SHIPMENTS_UPSTREAM_PATH,
  DAILY_SHIPMENTS_COLLAPSED_UNTIL_KEY,
  DAILY_SHIPMENTS_COLLAPSE_TTL_MS,
  TIMELINE_API_PATH,
  fetchDailyShipments,
  filterDailyShipments,
  findShipmentByHash,
  formatShipmentMonth,
  getSafeBrowserStorage,
  groupShipmentsByMonth,
  handleDailyShipmentsQuery,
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

const invalidEmails = [
  'innocent@example.test，second@example.test',
  { value: [{ text: 'first@example.test\nlinebreak@example.test' }] },
  [{ link: 'mailto:first@example.test、other@example.test' }],
  'invalid@@seconddomain@example.test',
  'aa***z@foo.test',
]
const validImage = 'https://media.example.invalid/photo.jpg?sig=A%2Bb%2F%3D#view'
const validVideo = 'https://media.example.invalid/clip.webm'
const unsafeMedia = [
  'https://media.example.invalid/p/assetaddr@example.test.png',
  'https://media.example.invalid/file.jpg?to=queryaddr@example.test',
  'https://media.example.invalid/file.jpg#fragaddr@example.test',
  'https://media.example.invalid/pathaddr%40example%2Etest.mp4',
  'https://media.example.invalid/file.mp4?to=encodedquery%2540example.test',
  'https://media.example.invalid/file.mp4#encodedfrag%40example.test',
]
const privateRecords = [
  ...invalidEmails.map((邮箱, i) => ({ fields: { 产品编号: 'MASK-' + i, 邮箱 } })),
  { fields: {
    产品编号: [{ text: 'skuaddr@example.test' }],
    邮箱: 'customer@example.test',
    每日出货素材: [...unsafeMedia, validImage].map(url => ({ url })),
  } },
  { record_id: 'recordaddr@example.test', fields: {
    每日出货素材: unsafeMedia.map(media_url => ({ media_url })),
  } },
  { fields: { 产品编号: 'encodedsku%40example.test' } },
  { record_id: 'encodedrecord%40example.test', fields: {} },
]

function assertNoPrivateData(text: string) {
  // Check identifying substrings too, so escaped HTML or encoded fragments cannot hide leaks.
  for (const marker of [
    'innocent@', 'second@', 'first@', 'linebreak@', 'other@', 'seconddomain@', 'aa***z@',
    'skuaddr', 'recordaddr', 'encodedsku', 'encodedrecord', 'customer@example.test',
    'assetaddr', 'queryaddr', 'fragaddr', 'pathaddr', 'encodedquery', 'encodedfrag',
  ]) {
    assert.equal(text.toLowerCase().includes(marker), false, marker)
  }
  assert.match(text, /cu\*\*\*r@example\.test/)
  assert.match(text, /CUSTOM-[A-F0-9]{16}/)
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
  it('rejects ambiguous, pre-masked and invalid single-address candidates', () => {
    for (const address of [
      'a@x.com，b@x.com', 'mailto:a@x.com、b@x.com', 'a@x.com\nb@x.com',
      'mailto:a@x.com?cc=b@x.com',
      'a@@x.test', 'a@x.test@b.test', 'a@x.test\t', 'a@x.\x00test', '\x7fa@x.test',
      'a @x.test', 'a@\u00a0x.test', 'a@x..test', 'a@.x.test', 'a@x.test.', 'a@localhost',
      'a@bad_label.test', 'a@-bad.test', 'a@bad-.test', 'a@x.例子', 'a@x.test?abc',
      'a..b@x.test', 'a@' + 'b'.repeat(64) + '.test', 'not-an-address', 'aa***z@foo.test',
    ]) assert.equal(maskShipmentEmail(address), null, address)
    assert.equal(maskShipmentEmail('alice+tag@sub.x-y.test;bob@x.test'), 'al***g@sub.x-y.test')
    for (const url of [
      ...unsafeMedia, 'https://media.example.invalid/a%ZZ.jpg',
      'https://media.example.invalid/path?email=user%40sub。test',
      'https://media..invalid/a.jpg',
      'https://media.example.invalid/a%0d.jpg', 'https://media.example.invalid/a\\b.jpg',
    ]) assert.equal(toSafeShipmentMediaUrl(url), null, url)
    assert.equal(toSafeShipmentMediaUrl(validImage), validImage)
  })

  it('uses stable opaque identifiers and derives all media metadata after PII filtering', async () => {
    const parsed = parseFeishuDailyShipments(privateRecords)
    assert.equal(parsed.length, privateRecords.length)
    for (const item of parsed.slice(0, invalidEmails.length)) assert.equal(item.customerMasked, null)
    const replacements = parsed.slice(invalidEmails.length)
    assert.equal(new Set(replacements.map(item => item.id)).size, 4)
    for (const item of replacements) {
      assert.match(item.id, /^CUSTOM-[A-F0-9]{16}$/)
      assert.equal(item.id, item.anchorId)
    }
    assert.deepEqual(parseFeishuDailyShipments(privateRecords.toReversed()).reverse(), parsed)
    assert.deepEqual(replacements[0].media, [{ type: 'image', url: validImage }])
    assert.equal(replacements[0].coverImageUrl, validImage)
    assert.equal(replacements[0].hasVideo, false)
    assert.equal(replacements[1].coverImageUrl, null)
    assert.equal(replacements[1].hasVideo, false)
    assert.equal(replacements[1].status, 'processing')
    assert.equal(replacements[1].media.length, 0)
    const response = await handleDailyShipmentsQuery(undefined, {
      env: TEST_ENV, fetchImpl: async () => Response.json({
        items: privateRecords.map(record => ({ ...record, fields: { ...record.fields, 时间: Date.now() - 1000 } })),
      }),
    })
    assertNoPrivateData(await response.text())
    for (const id of ['<invalid>', 'A'.repeat(120) + 'hidden@example.test', '%%%']) {
      assert.match(parseFeishuDailyShipments([{ 产品编号: id }])[0].id, /^CUSTOM-/)
    }
  })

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

  it('round-trips every exact anchor before matching raw IDs, even after sorting and truncation', () => {
    const long = 'A'.repeat(80)
    const reserved = ['main-content', 'site-header', 'site-footer', '__next', 'newsletter-email-dark']
    const ids = ['ABC', 'ABC', 'ABC-2', ...Array(12).fill(long), ...reserved, 'shipment-main-content']
    const items = parseFeishuDailyShipments(ids.map((id, i) => ({
      产品编号: id, 时间: Date.UTC(2026, 1, 1, 0, i),
    })))
    assert.equal(new Set(items.map(item => item.anchorId.toLowerCase())).size, ids.length)
    for (const item of items) {
      assert.ok(item.anchorId.length <= 80)
      assert.ok(!reserved.includes(item.anchorId))
      assert.equal(findShipmentByHash(items, '#' + item.anchorId), item)
      assert.equal(findShipmentByHash(items, '#' + item.anchorId.toLowerCase()), item)
    }
    assert.equal(findShipmentByHash(items, '#ABC-2')?.id, 'ABC')
    assert.equal(findShipmentByHash(items, '#main-content')?.id, 'main-content')
    assert.ok(items.some(item => item.anchorId === 'A'.repeat(77) + '-12'))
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
      nowMs: 1765684800000,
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
      nowMs: 1765684810000,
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

describe('Item 188: Month grouping, filtering & search', () => {
  it('shows only the shipment month in the viewer time zone', () => {
    const instant = Date.UTC(2026, 9, 1, 0, 15)
    assert.equal(formatShipmentMonth(instant, 'UTC'), 'October')
    assert.equal(formatShipmentMonth(instant, 'America/Los_Angeles'), 'September')
    assert.equal(formatShipmentMonth(0, 'UTC'), '')
  })

  it('groups shipments within a month in feed order without mixing years', () => {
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

    const older = { ...items[0], timestampMs: Date.UTC(2025, 11, 14) }
    const groups = groupShipmentsByMonth([...items, older], 'UTC')
    assert.deepEqual(groups.map(g => g.label), ['December', 'December'])
    assert.deepEqual(groups[0].items, items)
    assert.deepEqual(groups[1].items, [older])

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

describe('Item 188: Floating toast 3h collapse memory & UI guardrails', () => {
  it('tolerates unavailable storage and failures in each storage method', () => {
    assert.equal(getSafeBrowserStorage(), null)
    const denied = (): never => { throw new DOMException('Denied', 'SecurityError') }
    const storage = { getItem: denied, setItem: denied, removeItem: denied }
    assert.equal(readDailyShipmentsCollapsed(storage), false)
    assert.equal(readDailyShipmentsCollapsed({ ...storage, getItem: () => '1' }), false)
    writeDailyShipmentsCollapsed(storage, true)
    writeDailyShipmentsCollapsed(storage, false)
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
      'src/lib/daily-shipments-shared.ts',
      'src/app/shop/api/daily-shipments/route.ts',
      'src/app/api/timeline/route.ts',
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

// The production BFF and browser now both enforce the 30-day toast window.
const browserNow = Date.now()
const productionRecords = [
  { 产品编号: 'PAIR', 时间: browserNow - 180_000, 每日出货素材: [{ url: validImage }, { url: validVideo }] },
  { 产品编号: 'SINGLE', 时间: browserNow - 240_000, 每日出货素材: [{ url: validVideo }] },
  ...['ABC', 'ABC', 'ABC-2'].map((产品编号, i) => ({ 产品编号, 时间: browserNow - 600_000 + i })),
  { 产品编号: 'A'.repeat(80) }, { 产品编号: 'A'.repeat(80) },
  { 产品编号: 'main-content' },
  ...privateRecords.map(record => ({ ...record, fields: { ...record.fields, 时间: browserNow - 900_000 } })),
]

// Generate a playable clip in Chromium so the video regression exercises a real
// media element without external downloads or a system ffmpeg dependency.
async function makeClip(browser: Browser) {
  const page = await browser.newPage()
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')!
    const stream = canvas.captureStream(10)
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' })
    const blob = new Promise<Blob>(resolve => { recorder.ondataavailable = e => resolve(e.data) })
    recorder.start()
    for (let i = 0; i < 10; i++) {
      ctx.fillRect(i * 10, 0, 10, 20)
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    recorder.stop()
    return Array.from(new Uint8Array(await (await blob).arrayBuffer()))
  })
  await page.close()
  return Buffer.from(bytes)
}

describe('Item 188: production Next and Chromium with local synthetic shipments', () => {
  const host = '127.0.0.1'
  const medusa = createServer((req, res) => {
    const data = req.url === DAILY_SHIPMENTS_UPSTREAM_PATH ? { items: productionRecords } : {}
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
  })
  let browser: Browser
  let clip: Buffer
  let workspace: string | undefined
  let next: ChildProcess | undefined
  let origin: string
  let next65: ChildProcess | undefined
  let origin65: string

  const total65Orders = 65
  const base65NowMs = browserNow
  const valid65ImgBase = 'https://media.example.invalid/item231'
  const synthetic65Records = Array.from({ length: total65Orders }, (_, idx) => {
    const num = String(idx + 1).padStart(3, '0')
    const hasVideo = (idx + 1) % 5 === 0
    return {
      record_id: `rec_item231_${num}`,
      fields: {
        产品编号: [{ text: `ORDER-${num}` }],
        邮箱: { value: [{ text: `buyer${num}@secret-domain.test` }] },
        时间: base65NowMs - (idx + 1) * 3_600_000,
        每日出货素材: [
          { type: 'image', media_url: `${valid65ImgBase}/order-${num}.jpg` },
          ...(hasVideo
            ? [{ type: 'video', media_url: `${valid65ImgBase}/order-${num}.mp4` }]
            : []),
        ],
      },
    }
  })
  const medusa65 = createServer((req, res) => {
    const url = req.url ?? '/'
    if (url === DAILY_SHIPMENTS_UPSTREAM_PATH) {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ data: { data: { items: synthetic65Records } } }))
      return
    }
    if (url.startsWith('/store/products')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          products: [
            {
              id: 'prod_item231_1',
              handle: 'test-chain',
              title: '2mm Custom Name Tennis Chain',
              description: 'Hand-set custom tennis chain.',
              thumbnail: `${valid65ImgBase}/pdp-1.jpg`,
              images: [{ id: 'img_1', url: `${valid65ImgBase}/pdp-1.jpg` }],
              variants: [
                {
                  id: 'var_item231_1',
                  title: 'S925 Silver',
                  sku: 'WP-231001',
                  calculated_price: {
                    calculated_amount: 290,
                    original_amount: 290,
                    currency_code: 'usd',
                  },
                },
              ],
              options: [{ id: 'opt_1', title: 'Material', values: [{ value: 'S925 Silver' }] }],
              metadata: {},
            },
          ],
          count: 1,
        })
      )
      return
    }
    if (url.startsWith('/store/product-categories')) {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ product_categories: [], count: 0 }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({}))
  })

  async function startNextServer(cli: string, cwd: string, env: NodeJS.ProcessEnv) {
    const server = spawn(process.execPath, [cli, 'start', '-H', host, '-p', '0'], { cwd, env })
    const serverOrigin = await new Promise<string>((resolve, reject) => {
      let log = ''
      const fail = () => { clearTimeout(timeout); reject(new Error(log)) }
      const timeout = setTimeout(fail, 20_000)
      server.once('error', fail)
      server.once('exit', fail)
      server.stderr.on('data', chunk => { log += chunk })
      server.stdout.on('data', chunk => {
        log += chunk
        const url = log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
        if (url && log.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(url)
        }
      })
    })
    return { server, serverOrigin }
  }

  before(async () => {
    medusa.listen(0, host)
    medusa65.listen(0, host)
    await Promise.all([once(medusa, 'listening'), once(medusa65, 'listening')])
    const address = medusa.address()
    const address65 = medusa65.address()
    assert.ok(address && typeof address !== 'string')
    assert.ok(address65 && typeof address65 !== 'string')
    const backend = 'http://' + host + ':' + address.port
    const backend65 = 'http://' + host + ':' + address65.port
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      APP_ORIGIN: 'http://' + host,
      NEXT_PUBLIC_SITE_URL: 'http://' + host,
      MEDUSA_BACKEND_URL: backend,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backend,
      MEDUSA_PUBLISHABLE_KEY: TEST_ENV.MEDUSA_PUBLISHABLE_KEY,
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: TEST_ENV.MEDUSA_PUBLISHABLE_KEY,
      STOREFRONT_COOKIE_SECRET: 'local-item188-browser-tests-cookie-secret-only',
      GOOGLE_OAUTH_CLIENT_ID: '',
      NEXT_PUBLIC_GOOGLE_CLIENT_ID: '',
    }
    const env65: NodeJS.ProcessEnv = {
      ...env,
      MEDUSA_BACKEND_URL: backend65,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backend65,
    }
    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    // Match item186's isolated builds. Never replace a developer's .next in npm test.
    let cwd = WEB_ROOT
    if (process.env.ITEM188_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item188-'))
      cwd = path.join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(path.resolve(WEB_ROOT, '../../packages'), path.join(workspace, 'packages'), 'dir')
      for (const file of ['src', 'public', 'package.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json']) {
        await cp(path.join(WEB_ROOT, file), path.join(cwd, file), { recursive: true })
      }
      await promisify(execFile)(process.execPath, [cli, 'build'], { cwd, env })
    }

    const [started1, started65] = await Promise.all([
      startNextServer(cli, cwd, env),
      startNextServer(cli, cwd, env65),
    ])
    next = started1.server
    origin = started1.serverOrigin
    next65 = started65.server
    origin65 = started65.serverOrigin
    browser = await chromium.launch()
    clip = await makeClip(browser)
  })

  after(async () => {
    await browser?.close()
    for (const proc of [next, next65]) {
      if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
        const stopped = once(proc, 'exit')
        proc.kill('SIGTERM')
        const force = setTimeout(() => proc.kill('SIGKILL'), 5000)
        await stopped
        clearTimeout(force)
      }
    }
    medusa.closeAllConnections()
    medusa.close()
    medusa65.closeAllConnections()
    medusa65.close()
    if (workspace) await rm(workspace, { recursive: true, force: true })
  })

  async function openPage(t: TestContext, mobile = false) {
    const page = await browser.newPage({
      baseURL: origin,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      timezoneId: mobile ? 'Asia/Shanghai' : 'America/Los_Angeles',
      isMobile: mobile,
      hasTouch: mobile,
    })
    page.setDefaultTimeout(7000)
    const errors: string[] = []
    const calls: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', msg => {
      if (['warning', 'error'].includes(msg.type())) errors.push(msg.text())
    })
    page.on('request', req => {
      if (new URL(req.url()).pathname === DAILY_SHIPMENTS_API_PATH) calls.push(req.url())
    })
    t.after(async () => {
      await page.close()
      assert.deepEqual(errors, [])
    })
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === origin) {
        if (url.pathname === '/account/api/cart') return route.fulfill({ json: { cart: null } })
        return route.continue()
      }
      if (url.href === validVideo || url.pathname.includes('official-account-update')) return route.fulfill({ contentType: 'video/webm', body: clip })
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>' })
    })
    await page.clock.install({ time: new Date(browserNow) })
    return { page, calls }
  }

  async function checkLayout(page: Page) {
    assert.ok(await page.locator('main#main-content').isVisible())
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
    const blurred = await page.evaluate(() => Array.from(document.querySelectorAll('*'))
      .filter(node => getComputedStyle(node).backdropFilter !== 'none')
      .map(node => node.getAttribute('class')))
    assert.deepEqual(blurred, [])
  }

  it('exposes no private markers in BFF JSON, /api/timeline, SSR including embedded Flight, or standalone RSC', async t => {
    const { page } = await openPage(t)
    for (const [url, type, rsc] of [
      [DAILY_SHIPMENTS_API_PATH, 'application/json', false],
      [TIMELINE_API_PATH, 'application/json', false],
      ['/timeline', 'text/html', false],
      ['/timeline', 'text/x-component', true],
    ] as const) {
      const res = await page.request.get(origin + url, { headers: rsc ? { RSC: '1' } : {} })
      assert.equal(res.status(), 200)
      assert.ok(res.headers()['content-type'].startsWith(type))
      const text = await res.text()
      assertNoPrivateData(text)
      if (type === 'text/html') assert.match(text, /self\.__next_f\.push/)
      if (url === DAILY_SHIPMENTS_API_PATH) {
        const expected = parseFeishuDailyShipments(productionRecords)
          .filter(item => item.timestampMs > 0)
          .map(({ media, ...summary }) => summary)
        assert.deepEqual(JSON.parse(text).items, expected)
      }
      if (url === TIMELINE_API_PATH) assert.equal(JSON.parse(text).total, productionRecords.length)
    }
  })

  for (const mobile of [false, true]) {
    const viewport = mobile ? '390×844' : '1440×900'

    it(viewport + ' survives a SecurityError on / and /about, minimizes and resumes after back', async t => {
      const { page, calls } = await openPage(t, mobile)
      await page.addInitScript(() => {
        Object.defineProperty(window, 'localStorage', {
          get() { throw new DOMException('Storage denied', 'SecurityError') },
        })
      })
      const card = page.getByTestId('daily-shipments-toast-card')
      if (mobile) {
        // On mobile (< 768px), DailyShipmentsToast is completely hidden while OrderHelp defaults open
        // and survives SecurityError with in-document dismissal memory.
        for (const route of ['/about', '/']) {
          await page.goto(route)
          await page.clock.fastForward(2600)
          await checkLayout(page)
          assert.equal(await card.count(), 0)
          assert.equal(calls.length, 0)
        }
        const orderHelp = page.getByTestId('order-help')
        const closeOrderHelp = orderHelp.getByRole('button', { name: 'Minimize order help' })
        await closeOrderHelp.waitFor({ state: 'visible' })
        assert.equal(await page.getByTestId('floating-contact-trigger').isVisible(), true)
        await closeOrderHelp.click()
        await orderHelp.getByRole('button', { name: 'Find my order' }).waitFor({ state: 'visible' })
        return
      }
      for (const route of ['/about', '/']) {
        const fetched = page.waitForResponse(origin + DAILY_SHIPMENTS_API_PATH)
        await page.goto(route)
        await fetched
        await page.clock.fastForward(2600)
        await card.waitFor()
        await checkLayout(page)
        await page.getByTestId('daily-shipments-toast-close').click()
        await page.getByTestId('daily-shipments-toast-pill').click()
        await card.waitFor()
      }
      const link = page.getByTestId('daily-shipments-toast-link')
      const orderId = await card.getAttribute('data-order-id')
      await link.hover()
      await link.focus()
      await page.mouse.move(5, 5)
      assert.equal(await card.getAttribute('data-paused'), 'true')
      await link.click()
      await page.waitForURL('**/timeline#PAIR')
      await page.locator('[data-shipment-anchor="PAIR"][data-highlighted="true"]').waitFor()
      await page.mouse.move(5, 5)
      await page.waitForFunction(() => !document.activeElement?.matches('[data-testid="daily-shipments-toast-link"]'))
      assert.equal(await card.count(), 1)
      assert.equal(calls.length, 2)
      await page.goBack()
      await page.waitForURL(origin + '/')
      await page.clock.fastForward(2600)
      await card.waitFor()
      assert.equal(await card.getAttribute('data-paused'), 'false')
      assert.equal(await card.getAttribute('data-order-id'), orderId)
      await page.clock.fastForward(9200)
      await page.locator('[data-testid="daily-shipments-toast-card"][data-order-id="SINGLE"]').waitFor()
      assert.equal(calls.length, 2)
    })

    it(viewport + ' scrolls to the reserved-ID card and cycles focus inside the lightbox', async t => {
      const { page, calls } = await openPage(t, mobile)
      await page.goto('/timeline#main-content')
      const target = page.locator('[data-order-id="main-content"][data-highlighted="true"]')
      await target.waitFor()
      assert.equal(await page.locator('#main-content').count(), 1)
      assert.equal(await page.locator('article[data-shipment-anchor]').count(), productionRecords.length)
      await page.waitForFunction(() => {
        const card = document.querySelector('[data-order-id="main-content"]')!.getBoundingClientRect()
        return Math.abs(card.top + card.height / 2 - innerHeight / 2) < 100
      })
      await checkLayout(page)
      await page.evaluate(() => { location.hash = '#ABC-2' })
      await page.locator('[data-shipment-anchor="ABC-2"][data-highlighted="true"]').waitFor()

      const thumb = page.locator('[data-order-id="PAIR"]').getByTestId('timeline-media-thumb').first()
      await thumb.click()
      const dialog = page.getByTestId('timeline-lightbox')
      await dialog.waitFor()
      await checkLayout(page)
      const activeId = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
      assert.equal(await activeId(), 'timeline-lightbox-close')
      await page.keyboard.press('Shift+Tab')
      assert.equal(await activeId(), 'timeline-lightbox-next')
      await page.keyboard.press('Tab')
      assert.equal(await activeId(), 'timeline-lightbox-close')
      const counter = page.getByTestId('timeline-lightbox-counter')
      assert.equal(await counter.innerText(), '1 / 2')
      await dialog.evaluate(el => {
        for (const tag of ['input', 'textarea', 'select', 'div', 'audio']) {
          const target = document.createElement(tag)
          if (tag === 'div') target.contentEditable = 'true'
          el.append(target)
          const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
          if (!target.dispatchEvent(event)) throw new Error('Arrow intercepted on ' + tag)
          target.remove()
        }
        const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
        event.preventDefault()
        el.dispatchEvent(event)
      })
      assert.equal(await counter.innerText(), '1 / 2')
      await page.keyboard.press('ArrowRight')
      const video = page.getByTestId('timeline-lightbox-video')
      await video.waitFor()
      await video.focus()
      await page.keyboard.press('ArrowLeft')
      assert.equal(await counter.innerText(), '2 / 2')
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'timeline-media-thumb')
      assert.ok(await thumb.evaluate(el => el === document.activeElement))

      const single = page.locator('[data-order-id="SINGLE"]').getByTestId('timeline-media-thumb')
      await single.click()
      await video.waitFor()
      await video.evaluate(async (el: HTMLVideoElement) => {
        el.loop = true
        el.playbackRate = 0.5
        await el.play()
      })
      assert.equal(await counter.innerText(), '1 / 1')
      assert.equal(await activeId(), 'timeline-lightbox-close')
      for (const key of ['ArrowRight', 'ArrowLeft']) {
        assert.ok(await dialog.evaluate((el, key) =>
          el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })), key))
        await page.keyboard.press(key)
        assert.ok(await video.evaluate((el: HTMLVideoElement) =>
          Boolean(el.getAttribute('src')) && !el.paused && el.readyState >= 2))
      }
      await page.getByTestId('timeline-lightbox-close').click()
      await dialog.waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'timeline-media-thumb')
      assert.ok(await single.evaluate(el => el === document.activeElement))
      assert.equal(calls.length, mobile ? 0 : 1)
    })
  }

  it('retries a short-lived empty result and refreshes non-empty data on expiry across pages', async t => {
    const { page, calls } = await openPage(t)
    const items = parseFeishuDailyShipments([{ 产品编号: 'RETURNED', 时间: browserNow - 60_000 }])
    await page.route('**' + DAILY_SHIPMENTS_API_PATH, route =>
      route.fulfill({ json: { items: calls.length === 1 ? [] : items } }))
    const fetched = page.waitForResponse(origin + DAILY_SHIPMENTS_API_PATH)
    await page.goto('/')
    await (await fetched).finished()
    await page.clock.fastForward(10_000)
    const card = page.getByTestId('daily-shipments-toast-card')
    assert.equal(await card.count(), 0)
    assert.equal(calls.length, 1)
    await page.clock.fastForward(6000)
    await card.waitFor()
    assert.equal(await card.getAttribute('data-order-id'), 'RETURNED')
    await page.clock.fastForward(50_000)
    assert.equal(calls.length, 2)
    const refresh = page.waitForResponse(origin + DAILY_SHIPMENTS_API_PATH)
    await page.clock.fastForward(11_000)
    await refresh
    assert.equal(calls.length, 3)
    await page.getByTestId('daily-shipments-toast-link').click()
    await page.waitForURL('**/timeline#RETURNED')
    const refreshed = page.waitForResponse(origin + DAILY_SHIPMENTS_API_PATH)
    await page.clock.fastForward(61_000)
    await refreshed
    assert.equal(await card.count(), 1)
    assert.equal(calls.length, 4)
  })

  it('renders a single label for each shipment month and no per-order dates', async t => {
    const { page } = await openPage(t)
    await page.goto('/timeline')
    const months = await page.getByTestId('timeline-month-label').allTextContents()
    const month = formatShipmentMonth(browserNow - 180_000, 'America/Los_Angeles')
    assert.equal(months.filter(label => label === month).length, 1)
    assert.equal(months.some(label => /\d/.test(label)), false)
    assert.equal(await page.getByTestId('timeline-order-time').count(), 0)
    await page.clock.fastForward(2600)
    await page.getByTestId('daily-shipments-toast-link').click()
    await page.locator('[data-shipment-anchor="PAIR"][data-highlighted="true"]').waitFor()
  })

  async function open65Page(
    t: TestContext,
    options: { mobile?: boolean; useFakeClock?: boolean } = {}
  ) {
    const mobile = options.mobile ?? false
    const page = await browser.newPage({
      baseURL: origin65,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: mobile,
      hasTouch: mobile,
    })
    page.setDefaultTimeout(7000)
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    t.after(async () => {
      await page.close()
      assert.deepEqual(pageErrors, [])
    })
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin === origin65) {
        if (url.pathname === '/account/api/cart') return route.fulfill({ json: { cart: null } })
        return route.continue()
      }
      if (url.pathname.endsWith('.mp4')) {
        return route.fulfill({ contentType: 'video/webm', body: clip })
      }
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>',
      })
    })
    if (options.useFakeClock) {
      await page.clock.install({ time: new Date(base65NowMs) })
    }
    return { page }
  }

  for (const mobile of [false, true]) {
    it((mobile ? 'mobile' : 'desktop') + ' links the video and caption to the livestream and keeps a single collapsed pill', async t => {
      const { page } = await open65Page(t, { mobile, useFakeClock: true })
      const url = 'https://live.example.test/watch?channel=studio'
      let enabled = true
      await page.route('**/shop/api/livestream', route => route.fulfill({
        json: { link: enabled ? { label: 'Watch live', url } : null },
      }))
      await page.context().route('https://live.example.test/**', route => route.fulfill({
        contentType: 'text/html', body: '<title>Local livestream</title>',
      }))
      async function opensLive(click: () => Promise<void>) {
        const [tab] = await Promise.all([page.waitForEvent('popup'), click()])
        await tab.waitForURL(url)
        await tab.close()
        assert.equal(await page.locator('dialog[open]').count(), 0)
      }
      await page.goto('/')
      if (mobile) {
        // On mobile, OrderHelp starts expanded above the compact livestream pill; dismissing OrderHelp restores the full video preview.
        const orderHelpClose = page.getByTestId('order-help').getByRole('button', { name: 'Minimize order help' })
        await orderHelpClose.waitFor()
        await page.getByRole('link', { name: 'Watch live', exact: true }).waitFor()
        await orderHelpClose.click()
      }
      const link = page.getByRole('link', { name: 'Watch live', exact: true })
      await link.waitFor()
      assert.equal(await link.getAttribute('href'), url)
      assert.equal(await link.getAttribute('target'), '_blank')
      const widget = page.getByRole('complementary', { name: 'Watch live' })
      const video = widget.locator('video:visible')
      const box = await video.boundingBox()
      const caption = link.getByText('Watch live', { exact: true })
      const text = await caption.boundingBox()
      assert.ok(box && text && text.y > box.y + box.height * 0.65 && text.y + text.height <= box.y + box.height)
      assert.deepEqual(await link.boundingBox(), box)
      assert.equal(await widget.innerText(), 'Watch live')
      await opensLive(() => link.click())
      await opensLive(() => caption.click())
      await page.getByLabel('Minimize video').click()
      const expand = page.getByRole('button', { name: 'Expand video' })
      await expand.waitFor()
      assert.equal(await video.count(), 0)
      assert.equal(await widget.innerText(), 'Watch live')
      assert.equal(await widget.locator(':scope > :visible').count(), 1)
      await opensLive(() => link.click())
      await expand.click()
      await video.waitFor()
      await page.getByLabel('Minimize video').click()
      enabled = false
      await page.clock.fastForward(45_100)
      await link.waitFor({ state: 'hidden' })
      await page.getByLabel('Restore official update').click()
      await page.getByRole('button', { name: 'Watch official update with sound' }).waitFor()
      enabled = true
      await page.clock.fastForward(45_100)
      await link.waitFor()
      assert.equal(await widget.innerText(), 'Watch live')
    })

    it((mobile ? 'mobile' : 'desktop') + ' shows the official video left and orders right across storefront routes', async t => {
      const { page } = await open65Page(t, { mobile, useFakeClock: true })
      const card = page.getByTestId('daily-shipments-toast-card')
      const watch = page.getByRole('button', { name: 'Watch official update with sound' })
      for (const route of ['/', '/product/test-chain', '/cart', '/checkout', '/account/login', '/shop']) {
        // Checkout intentionally omits the entire floating dock, including API requests.
        if (route === '/checkout') {
          let fetchedShipments = false
          const recordRequest = (req: { url(): string }) => {
            if (req.url() === origin65 + DAILY_SHIPMENTS_API_PATH) fetchedShipments = true
          }
          page.on('request', recordRequest)
          await page.goto(route, { waitUntil: 'networkidle' })
          await page.clock.fastForward(2600)
          page.off('request', recordRequest)
          assert.equal(fetchedShipments, false)
          assert.equal(await card.count(), 0)
          assert.equal(await watch.count(), 0)
          assert.equal(await page.getByTestId('order-help').count(), 0)
          continue
        }
        if (mobile) {
          await page.goto(route)
          await page.clock.fastForward(2600)
          // Mobile (< 768px) completely omits DailyShipmentsToast across all routes
          assert.equal(await card.count(), 0, route)
          const orderHelp = page.getByTestId('order-help')
          const isSilent = route === '/cart' || route === '/account/login'
          assert.equal(await orderHelp.count(), isSilent ? 0 : 1, route)
          if (isSilent) {
            await watch.waitFor()
            continue
          }
          const contact = page.getByTestId('floating-contact-trigger')
          await contact.waitFor({ state: 'visible' })
          if (route === '/') {
            // Default expanded OrderHelp sits cleanly above bottom bar (Official update pill + Contact us FAB)
            const closeOrderHelp = orderHelp.getByRole('button', { name: 'Minimize order help' })
            const restoreVideo = page.getByRole('button', { name: 'Restore official update' })
            await closeOrderHelp.waitFor({ state: 'visible' })
            await restoreVideo.waitFor({ state: 'visible' })
            const helpBox = await orderHelp.boundingBox()
            const contactBox = await contact.boundingBox()
            const pillBox = await restoreVideo.boundingBox()
            assert.ok(helpBox && contactBox && pillBox)
            assert.ok(helpBox.y + helpBox.height <= contactBox.y)
            assert.ok(helpBox.y + helpBox.height <= pillBox.y)
            // Dismissing OrderHelp restores full official update video cleanly on bottom-left
            await closeOrderHelp.click()
            await watch.waitFor({ state: 'visible' })
            await watch.click()
            const modal = page.getByRole('dialog', { name: 'Official update' })
            await modal.waitFor()
            assert.match((await modal.locator('video').getAttribute('src'))!, /-web-.*\.mp4$/)
            await page.waitForFunction(() => {
              const full = document.querySelector<HTMLVideoElement>('dialog[open] video')
              return full && !full.muted && !full.paused && full.readyState >= 2
            })
            await page.keyboard.press('Escape')
            await modal.waitFor({ state: 'hidden' })
            await page.getByLabel('Minimize official update').click()
            await page.getByLabel('Restore official update').click()
            await watch.waitFor()
          } else {
            // Subsequent public routes remember OrderHelp dismissal so full video is directly visible
            await watch.waitFor({ state: 'visible' })
            const video = await watch.boundingBox()
            const circle = await contact.boundingBox()
            assert.ok(video && circle && video.x <= 24 && video.x + video.width < circle.x, route)
          }
          continue
        }
        const fetched = page.waitForResponse(origin65 + DAILY_SHIPMENTS_API_PATH)
        await page.goto(route)
        await fetched
        await page.clock.fastForward(2600)
        await card.waitFor()
        await watch.waitFor()
        const orderHelp = page.getByTestId('order-help')
        assert.equal(await orderHelp.count(), route === '/cart' || route === '/account/login' ? 0 : 1, route)
        const video = await watch.boundingBox()
        const order = await card.boundingBox()
        const width = page.viewportSize()!.width
        assert.ok(
          order && video && video.x <= 24 && order.x >= video.x + video.width + 10 && order.x + order.width <= width,
          route
        )
        assert.ok(
          Math.abs((order.y + order.height) - (video.y + video.height)) <= 2,
          route
        )
        const contact = page.getByTestId('floating-contact-trigger')
        if (await contact.count()) {
          const circle = await contact.boundingBox()
          assert.ok(circle && order.x + order.width < circle.x, route)
        }
        const month = formatShipmentMonth(base65NowMs - 3_600_000, await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone))
        assert.ok((await page.getByTestId('daily-shipments-toast-meta').innerText()).endsWith(`${month} →`))
        if (route === '/') {
          await watch.click()
          const modal = page.getByRole('dialog', { name: 'Official update' })
          await modal.waitFor()
          assert.match((await modal.locator('video').getAttribute('src'))!, /-web-.*\.mp4$/)
          await page.waitForFunction(() => {
            const full = document.querySelector<HTMLVideoElement>('dialog[open] video')
            return full && !full.muted && !full.paused && full.readyState >= 2
          })
          await page.keyboard.press('Escape')
          await modal.waitFor({ state: 'hidden' })
          await card.waitFor()
          await page.getByLabel('Minimize official update').click()
          const restoreBtn = page.getByLabel('Restore official update')
          await restoreBtn.waitFor()
          await page.waitForFunction(() => {
            const cardEl = document.querySelector('[data-testid="daily-shipments-toast-card"]')
            const pillEl = document.querySelector('[aria-label="Restore official update"]')
            if (!cardEl || !pillEl) return false
            const c = cardEl.getBoundingClientRect()
            const p = pillEl.getBoundingClientRect()
            return Math.abs(c.left - p.left) <= 2 && c.bottom <= p.top - 10
          })
          await restoreBtn.click()
          await watch.waitFor()
        }
      }
      if (!mobile) {
        await page.clock.fastForward(DAILY_SHIPMENTS_LISTING_AUTO_COLLAPSE_MS + 200)
        await page.getByTestId('daily-shipments-toast-pill').click()
        await card.waitFor()
      }
    })
  }

  it('Item 231: uses strict sibling close button (never navigates to /timeline), supports Esc, and fades out over footer', async t => {
    const { page } = await open65Page(t, { mobile: false, useFakeClock: true })
    const fetched = page.waitForResponse(origin65 + DAILY_SHIPMENTS_API_PATH)
    await page.goto('/')
    await fetched
    await page.clock.fastForward(2600)

    const card = page.getByTestId('daily-shipments-toast-card')
    const link = page.getByTestId('daily-shipments-toast-link')
    const closeBtn = page.getByTestId('daily-shipments-toast-close')
    await card.waitFor()

    const domCheck = await page.evaluate(() => {
      const a = document.querySelector('[data-testid="daily-shipments-toast-link"]')
      const btn = document.querySelector('[data-testid="daily-shipments-toast-close"]')
      if (!a || !btn) return null
      return { buttonInsideLink: a.contains(btn), sameParent: a.parentElement === btn.parentElement }
    })
    assert.deepEqual(domCheck, { buttonInsideLink: false, sameParent: true })

    const linkBox = await link.boundingBox()
    const closeBox = await closeBtn.boundingBox()
    assert.ok(linkBox && closeBox)
    assert.ok(linkBox.x + linkBox.width <= closeBox.x + 1)
    assert.ok(closeBox.width >= 28 && closeBox.height >= 28)

    await closeBtn.click()
    await page.getByTestId('daily-shipments-toast-pill').waitFor()
    assert.equal(new URL(page.url()).pathname, '/')

    await page.getByTestId('daily-shipments-toast-pill').click()
    await card.waitFor()
    await page.keyboard.press('Escape')
    await page.getByTestId('daily-shipments-toast-pill').waitFor()
    assert.equal(new URL(page.url()).pathname, '/')

    await page.getByTestId('daily-shipments-toast-pill').click()
    await card.waitFor()
    await page.goto('/about')
    await page.clock.fastForward(2600)
    await card.waitFor()
    const root = page.getByTestId('daily-shipments-toast-root')
    assert.equal(await root.getAttribute('data-footer-hidden'), 'false')

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="daily-shipments-toast-root"]')
          ?.getAttribute('data-footer-hidden') === 'true'
    )
    const hiddenStyle = await root.evaluate((el) => getComputedStyle(el).pointerEvents)
    assert.equal(hiddenStyle, 'none')

    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="daily-shipments-toast-root"]')
          ?.getAttribute('data-footer-hidden') === 'false'
    )
    await checkLayout(page)
  })

  it('Item 231: paginates /timeline to <=24 orders, loads more with retry, searches full 65-order archive, resolves deep anchors, and leaks zero emails', async t => {
    const { page } = await open65Page(t, { mobile: false })
    const assertZeroBuyerLeaks = (text: string) =>
      assert.equal(/buyer\d{3}@secret-domain\.test/i.test(text), false)

    const ssrRes = await page.request.get(origin65 + '/timeline')
    assert.equal(ssrRes.status(), 200)
    const ssrHtml = await ssrRes.text()
    assertZeroBuyerLeaks(ssrHtml)
    assert.equal(ssrHtml.includes('ORDER-001'), true)
    assert.equal(ssrHtml.includes('ORDER-024'), true)
    assert.equal(ssrHtml.includes('ORDER-060'), false)

    const rscRes = await page.request.get(origin65 + '/timeline', { headers: { RSC: '1' } })
    assert.equal(rscRes.status(), 200)
    const rscText = await rscRes.text()
    assertZeroBuyerLeaks(rscText)
    assert.equal(rscText.includes('ORDER-060'), false)

    const apiRes = await page.request.get(origin65 + TIMELINE_API_PATH + '?page=2&limit=24')
    assert.equal(apiRes.status(), 200)
    assertZeroBuyerLeaks(await apiRes.text())

    await page.goto('/timeline')
    await page.getByTestId('timeline-entry').first().waitFor()
    assert.equal(await page.getByTestId('timeline-entry').count(), 24)
    assert.equal(
      await page.getByTestId('timeline-pagination-status').innerText(),
      'Showing 24 of 65 completed orders'
    )
    await checkLayout(page)

    await page.getByTestId('timeline-load-more').click()
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="timeline-entry"]').length === 48
    )
    assert.equal(await page.locator('article[data-order-id="ORDER-001"]').count(), 1)
    assert.equal(await page.locator('article[data-order-id="ORDER-048"]').count(), 1)
    assert.equal(
      await page.getByTestId('timeline-pagination-status').innerText(),
      'Showing 48 of 65 completed orders'
    )

    let failOnce = true
    await page.route(`**${TIMELINE_API_PATH}*`, async (route) => {
      const u = new URL(route.request().url())
      if (u.searchParams.get('page') === '3' && failOnce) {
        failOnce = false
        return route.fulfill({ status: 503, body: 'temporary error' })
      }
      return route.continue()
    })
    await page.getByTestId('timeline-load-more').click()
    await page.getByTestId('timeline-load-more-error').waitFor()
    assert.equal(await page.getByTestId('timeline-entry').count(), 48)
    await page.getByTestId('timeline-load-more-retry').click()
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="timeline-entry"]').length === 65
    )
    assert.equal(await page.getByTestId('timeline-load-more').count(), 0)
    await page.getByTestId('timeline-all-loaded').waitFor()
    await page.unroute(`**${TIMELINE_API_PATH}*`)

    await page.goto('/timeline?page=2')
    await page.getByTestId('timeline-entry').first().waitFor()
    assert.equal(await page.getByTestId('timeline-entry').count(), 24)
    assert.equal(await page.locator('article[data-order-id="ORDER-025"]').count(), 1)
    assert.equal(await page.locator('article[data-order-id="ORDER-001"]').count(), 0)
    assert.equal(
      await page.getByTestId('timeline-pagination-status').innerText(),
      'Showing 25–48 of 65 completed orders'
    )
    await page.getByTestId('timeline-back-to-latest').waitFor()

    // Full-catalog search + stale response race guard
    await page.goto('/timeline')
    assert.equal(await page.getByTestId('timeline-entry').count(), 24)
    let releaseSlowQuery!: () => void
    const slowQueryStarted = new Promise<void>((resolve) => {
      void page.route(`**${TIMELINE_API_PATH}*`, async (route) => {
        const u = new URL(route.request().url())
        if (u.searchParams.get('q') === 'ORDER-010') {
          resolve()
          await new Promise<void>((r) => { releaseSlowQuery = r })
        }
        await route.continue()
      })
    })
    await page.getByTestId('timeline-search-input').fill('ORDER-010')
    await slowQueryStarted
    await page.getByTestId('timeline-search-input').fill('ORDER-055')
    await page.locator('article[data-order-id="ORDER-055"]').waitFor()
    releaseSlowQuery()
    await page.waitForTimeout(150)
    assert.equal(await page.locator('article[data-order-id="ORDER-055"]').count(), 1)
    assert.equal(await page.locator('article[data-order-id="ORDER-010"]').count(), 0)
    assert.equal(await page.getByTestId('timeline-entry').count(), 1)
    await page.unroute(`**${TIMELINE_API_PATH}*`)

    await page.getByTestId('timeline-search-clear').click()
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="timeline-entry"]').length === 24
    )

    // Global With Video filter spans all 65 orders (13 total videos including ORDER-055)
    await page.getByTestId('timeline-filter-video').click()
    await page.locator('article[data-order-id="ORDER-055"]').waitFor()
    assert.equal(await page.getByTestId('timeline-entry').count(), 13)
    await page.getByTestId('timeline-filter-all').click()
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="timeline-entry"]').length === 24
    )

    // Deep anchor `/timeline#ORDER-055` resolves item #55 outside page 1, highlights & opens lightbox
    await page.goto('/timeline#ORDER-055')
    const deepTarget = page.locator('[data-shipment-anchor="ORDER-055"][data-highlighted="true"]')
    await deepTarget.waitFor()
    assert.equal(await page.locator('#ORDER-055').count(), 1)
    await deepTarget.getByTestId('timeline-media-thumb').first().click()
    await page.getByTestId('timeline-lightbox').waitFor()
    assert.equal(await page.getByTestId('timeline-lightbox-order').innerText(), 'Order #ORDER-055')
    await page.keyboard.press('Escape')
    await page.getByTestId('timeline-lightbox').waitFor({ state: 'detached' })
  })
})
