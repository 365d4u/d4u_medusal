import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import {
  handleDailyShipmentsQuery,
  handleTimelineApiQuery,
  parseFeishuDailyShipments,
} from '../src/lib/daily-shipments.ts'
import { thumbnailSrcSet } from '../src/lib/responsive-images.ts'

const nowMs = Date.UTC(2026, 11, 22)
const env = { MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000', MEDUSA_PUBLISHABLE_KEY: 'pk_420' }
const shipment = (index: number, image = `https://img.3654u.top/c365/${index}.jpg`) => ({
  产品编号: `ORDER-${index}`,
  时间: nowMs - index * 60_000,
  邮箱: 'customer@example.test',
  每日出货素材: [
    { url: image },
    { url: `https://img.3654u.top/c365/${index}.mov` },
    { url: `https://img.3654u.top/c365/${index}-detail.jpg` },
  ],
})

test('toast BFF sends only 24 recent summaries while the shared timeline keeps all media and deep anchors', async () => {
  const items = [
    ...Array.from({ length: 30 }, (_, i) => shipment(-1 - i)),
    ...Array.from({ length: 1688 }, (_, i) => shipment(i)),
    shipment(30 * 24 * 60),
  ]
  const config = { env, nowMs, useCache: true, fetchImpl: async () => Response.json({ items }) }
  const body = await (await handleDailyShipmentsQuery(undefined, config)).text()
  const full = parseFeishuDailyShipments(items)
  const summaries = JSON.parse(body).items
  assert.equal(summaries.length, 24)
  assert.deepEqual(summaries, full.slice(30, 54).map(({ media, ...summary }) => summary))
  assert.deepEqual(Object.keys(summaries[0]).sort(),
    ['anchorId', 'coverImageUrl', 'customerMasked', 'hasVideo', 'id', 'status', 'timestampMs'])
  assert.doesNotMatch(body, /customer@|\.mov|detail\.jpg/)
  assert.ok(Buffer.byteLength(body) < 8 * 1024)
  assert.ok(Buffer.byteLength(body) < Buffer.byteLength(JSON.stringify({ items: full })) / 50)
  const timeline = await (await handleTimelineApiQuery(
    new Request('http://localhost/api/timeline?anchor=ORDER-999'), config
  )).json()
  assert.equal(timeline.totalAll, items.length)
  assert.deepEqual(timeline.anchorItem, full.find(item => item.id === 'ORDER-999'))
  assert.equal(timeline.anchorItem.media.length, 3)
})

test('toast enforces a 24 KiB UTF-8 ceiling even with oversized image URLs and excludes expired rows', async () => {
  const items = [
    shipment(0, 'https://example.test/' + '长'.repeat(9000) + '.jpg'),
    ...Array.from({ length: 12 }, (_, i) => shipment(i + 1, 'https://example.test/' + '长'.repeat(1000) + '.jpg')),
    shipment(20),
    shipment(30 * 24 * 60),
  ]
  const response = await handleDailyShipmentsQuery(undefined, {
    env, nowMs, fetchImpl: async () => Response.json({ items }),
  })
  const body = await response.text()
  assert.ok(Buffer.byteLength(body) <= 24 * 1024)
  const summaries = JSON.parse(body).items
  assert.equal(summaries[0].id, 'ORDER-1')
  assert.equal(summaries.at(-1).id, 'ORDER-20')
  assert.ok(summaries.length < 13)
})

test('all native videos opt out of metadata preload, including dialogs and the floating preview', () => {
  const root = new URL('../src/', import.meta.url)
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.tsx'))
  let count = 0
  for (const file of files) {
    const source = readFileSync(new URL(file, root), 'utf8')
    for (const match of source.matchAll(/^\s*<video\s[^>]+/gm)) {
      count++
      assert.match(match[0], /preload="none"/, file)
    }
    assert.doesNotMatch(source, /preload="(?:auto|metadata)"/, file)
    if (!file.endsWith('/HeroBanner.tsx')) assert.doesNotMatch(source, /fetchPriority="high"/, file)
  }
  assert.ok(count > 0)
})

test('thumbnail candidates use the existing Next widths and leave non-CDN or signed originals alone', () => {
  const src = 'https://img.3654u.top/c365/chain.webp'
  for (const [kind, widths] of [['icon', [64, 96, 128, 256]], ['card', [256, 384, 640, 750, 1080]]] as const) {
    const candidates = thumbnailSrcSet(src, kind)!.split(', ')
    assert.equal(candidates.length, widths.length)
    candidates.forEach((candidate, index) => {
      const [path, descriptor] = candidate.split(' ')
      const url = new URL(path, 'https://www.365d4u.com')
      assert.equal(url.pathname, '/_next/image')
      assert.equal(url.searchParams.get('url'), src)
      assert.equal(url.searchParams.get('w'), String(widths[index]))
      assert.equal(descriptor, `${widths[index]}w`)
    })
  }
  for (const input of [src + '?token=signed', 'https://other.test/chain.jpg', 'data:image/webp,x', '/local.svg']) {
    assert.equal(thumbnailSrcSet(input), undefined)
  }
})
