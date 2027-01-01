import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { eligible, inspect } from '../src/lib/review-media/optimize'
import { cdn, sourceKey } from '../src/lib/review-media/queue'
import { validReviewMedia, validCliMedia } from '../src/lib/media-storage'
import { validateReviewManifest } from '../src/shared/contracts/content-cli'
import { validAdminMediaUrl } from '../src/lib/store-management'

const video = { type: 'video' as const, url: cdn + 'judgeme/Movie.mp4' }
const photo = { type: 'image' as const, url: cdn + 'c365/medusa/photo.png' }
test('strict review thresholds and public source scope', () => {
  assert.ok(eligible({ ...video, url: cdn + 'judgeme/Movie.MOV' }, 1, 'video/mp4'))
  assert.ok(eligible(video, 1, 'video/quicktime'))
  assert.ok(!eligible(video, 2 * 1024 ** 2, 'video/mp4'))
  assert.ok(eligible(video, 2 * 1024 ** 2 + 1, 'video/mp4'))
  for (const ext of ['jpg','jpeg','png','webp']) {
    const image = { ...photo, url: cdn + 'reviews/1.' + ext }
    assert.ok(!eligible(image, 512000, 'image/jpeg'))
    assert.ok(eligible(image, 512001, 'image/jpeg'))
  }
  assert.ok(!eligible(photo, 900000, 'image/gif'))
  assert.ok(!sourceKey({ ...photo, url: cdn + 'reviews/1.GIF' }))
  for (const url of [cdn + 'c365/medusa-private/a.mp4', cdn + 'live-chat-private/a.mp4',
    cdn + 'judgeme/%2e%2e/a.mp4', cdn + 'c365/review-media-opt/aa/a.mp4', 'https://evil.test/a.mp4'])
    assert.ok(!sourceKey({ ...video, url }))
})

test('optimized URLs round-trip through production CLI, admin and review validation', () => {
  const env = { BUSINESS_ENVIRONMENT: 'production', STOREFRONT_URL: 'https://www.365d4u.com' }
  for (const ext of ['mp4','webp']) {
    const url = cdn + 'c365/review-media-opt/ab/ab' + '0'.repeat(62) + '.' + ext
    assert.ok(validReviewMedia({ type: ext === 'mp4' ? 'video' : 'image', url }, env))
    assert.ok(validCliMedia(url, env))
    assert.ok(validAdminMediaUrl(url, env))
    validateReviewManifest({ reviewer_name: 'Name', content: 'Test', rating: 5, media: [url] }, false)
    for (const bad of [url.replace('/ab/', '/ff/'), url + '?x', url + '/x', url.replace('.top/', '.top.evil/')]) {
      assert.ok(!validCliMedia(bad, env))
      assert.ok(!validAdminMediaUrl(bad, env))
    }
    assert.ok(!validCliMedia(url, { BUSINESS_ENVIRONMENT: 'test' }))
  }
})

test('review probes use signed processor JSON only', async t => {
  const old = process.env
  process.env = { ...old, MEDIA_PROCESSOR_URL: 'https://processor.test', MEDIA_PROCESSOR_HMAC_SECRET: 'key' }
  t.after(() => { process.env = old })
  t.mock.method(globalThis, 'fetch', async (url: URL, options: any) => {
    assert.equal(url.href, 'https://processor.test/review-media/head')
    const h = options.headers
    assert.equal(h['X-Signature'], createHmac('sha256','key')
      .update([h['X-Timestamp'],'POST',url.pathname,options.body].join('\n')).digest('hex'))
    assert.deepEqual(JSON.parse(options.body), { source_key: 'judgeme/Movie.mp4' })
    return Response.json({ source_key: 'judgeme/Movie.mp4', size: 90000000, mime: 'video/mp4', etag: '1' })
  })
  assert.equal((await inspect(video))?.size, 90000000)
})
