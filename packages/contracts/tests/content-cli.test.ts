import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  REVIEW_SOURCE_PLATFORMS, reviewSourceLabel, validateDailyManifest, validateReviewManifest, confirmedContentIds,
  DEFAULT_CLI_LATEST_VERSION, DEFAULT_CLI_MIN_VERSION, compareSemver,
} from '../src'

const image = 'https://img.3654u.top/c365/medusa/daily.webp'
const review = { reviewer_name: 'Test', rating: 5, content: 'Example', review_date: '2026-12-21' }
const daily = { source_id: 'shipment-4', product_code: 'Order #A / B+7',
  completed_at: '2026-12-21T10:00:00+08:00', media: [image] }

test('0.11.0 requires dimension-aware uploads', () => {
  assert.equal(DEFAULT_CLI_LATEST_VERSION, '0.11.0')
  assert.equal(DEFAULT_CLI_MIN_VERSION, '0.11.0')
  assert.ok(compareSemver('0.2.0', DEFAULT_CLI_MIN_VERSION) < 0)
})

test('review sources normalize to the closed display label set and remain optional', () => {
  assert.deepEqual(REVIEW_SOURCE_PLATFORMS.map(reviewSourceLabel), [
    'from Instagram', 'from WhatsApp', 'from iMessage', 'from Facebook', 'from TikTok',
    'from Trustpilot', 'from Google', 'from Email',
  ])
  assert.equal(validateReviewManifest({ ...review, source_platform: ' iMessage ' }).source_platform, 'imessage')
  assert.deepEqual(validateReviewManifest({ ...review, source_platform: ' ' }), review)
  assert.throws(() => validateReviewManifest({ ...review, source_platform: 'other' }))
})

test('strict review manifest and explicit, bounded moderation', () => {
  assert.deepEqual(validateReviewManifest(review), review)
  validateReviewManifest({ ...review, reviewer_email: 'a+b@example.org', media: ['a.mov', 'b.jpg'], helpful_count: 0 })
  for (const input of [{ rating: 0 }, { rating: 3.5 }, { rating: 6 }, { reviewer_name: ' ' },
    { reviewer_name: 'a'.repeat(101) }, { review_date: '2025-02-29' }, { title: 'a'.repeat(201) },
    { content: 'no' }, { content: 'a'.repeat(5001) }, { reviewer_email: 'a@b@c.com' }, { helpful_count: -1 },
    { media: Array(11).fill(image) }, { status: 'approved' }, { verified: true }])
    assert.throws(() => validateReviewManifest({ ...review, ...input }))
  for (const input of [{ ids: ['ok'] }, { ids: [], confirm: true }, { ids: ['ok'], confirm: false },
    { ids: Array(31).fill('ok'), confirm: true }]) assert.throws(() => confirmedContentIds(input))
  assert.throws(() => confirmedContentIds({ ids: ['ok'], confirm: true, status: 'live' }, true))
})

test('daily public fields, timestamps, media counts and upload boundaries', () => {
  assert.deepEqual(validateDailyManifest(daily, false), daily)
  validateDailyManifest({ ...daily, media: ['images/photo.png', 'video.mov'] })
  for (const input of [{ email: 'a@example.com' }, { source_id: '@' }, { source_id: 'a' },
    { product_code: 'a＠example.com' }, { product_code: 'a%40example.com' }, { product_code: '1 212 555 1234' },
    { product_code: 'a@example.com' }, { completed_at: '2026-12-21' }, { completed_at: '2026-02-30T11:00:00Z' },
    { completed_at: '2026-12-21T11:00:00' }, { completed_at: '1999-12-31T23:59:59Z' },
    { completed_at: '2101-01-01T00:00:00Z' }, { media: [] }, { media: Array(21).fill(image) },
    { media: [image.replace('daily', 'customer-13812345678')] }])
    assert.throws(() => validateDailyManifest({ ...daily, ...input }))
  for (const url of ['../x.webp', '/a.mp4', 'https://example.com/a.jpg', image + '?x=1',
    image.replace('daily', 'a%40example.com'), image.replace('medusa/', 'medusa/pending-media/'),
    image.replace('https:', 'http:'), image.replace('daily', '..//x')]) {
    assert.throws(() => validateDailyManifest({ ...daily, media: [url] }))
    assert.throws(() => validateReviewManifest({ ...review, media: [url] }))
  }
  assert.throws(() => validateDailyManifest({ ...daily, media: ['x.webp'] }, false))
  assert.throws(() => validateReviewManifest({ ...review, media: ['x.mp4'] }, false))
})
