import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import {
  fetchProductDiscussionDetailed,
  fetchStoreReviewsDetailed,
  type PublicStoreReview,
} from '../src/lib/catalog-api.ts'
import {
  clearPendingPdpInteractionIntent,
  computeStoreReviewSummary,
  consumePendingPdpInteractionIntent,
  formatStoreReviewsTabCount,
  hasEmbeddedContactInUrl,
  isStrictIpv6Address,
  isValidFeedbackEmail,
  mapFeedbackSubmissionError,
  mapMediaUploadError,
  parseStrictReviewRating,
  PDP_INTERACTION_TAB_EVENT,
  redactPublicContactInfo,
  resolveInitialPdpInteractionTab,
  resolveSessionPrefill,
  sanitizePublicDisplayName,
  selectCuratedStoreReviews,
  setPendingPdpInteractionIntent,
  validateQaSubmission,
  validateStoreReviewSubmission,
} from '../src/lib/pdp-reviews-qa.ts'
import { SESSION_CHANGE_EVENT } from '../src/lib/store-api.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

const TEST_ENV = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://www.365d4u.com',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item203',
}

function makeReview(
  overrides: Partial<PublicStoreReview> & { id: string }
): PublicStoreReview {
  return {
    reviewerName: 'Jordan',
    rating: 5,
    title: null,
    content: 'Stunning moissanite brilliance and smooth communication.',
    reviewDate: '2026-09-20 10:00:00',
    media: [],
    helpfulCount: 0,
    ...overrides,
  }
}

describe('Item 203: PII redaction, strict numeric ratings, email parity & error mapping', () => {
  it('P1-1: redacts emails, IPv4 (incl. sentence-end & dot-delimited filenames), and IPv6 (incl. hex-ending labels like IPv6:/Source:) while preserving benign copy', () => {
    assert.equal(
      redactPublicContactInfo(
        'Reach me at public-body@example.org or 192.0.2.119. IP:2001:db8::11 From:2001:db8::55 ::1 ::ffff:192.0.2.10.'
      ),
      'Reach me at [redacted] or [redacted]. IP:[redacted] From:[redacted] [redacted] [redacted].'
    )
    assert.equal(
      redactPublicContactInfo('IPv6:2001:0db8:85a3:0000:0000:8a2e:0370:7334'),
      'IPv6:[redacted]'
    )
    assert.equal(
      redactPublicContactInfo('Source:2001:db8:0:0:0:0:0:1234'),
      'Source:[redacted]'
    )
    assert.equal(
      redactPublicContactInfo('IPv6:2001:db8::11'),
      'IPv6:[redacted]'
    )
    assert.equal(
      redactPublicContactInfo('From 192.0.2.177. IP:2001:db8::55'),
      'From [redacted]. IP:[redacted]'
    )
    assert.equal(
      redactPublicContactInfo('Full IPv6 2001:0db8:85a3:0000:0000:8a2e:0370:7334 done'),
      'Full IPv6 [redacted] done'
    )
    assert.equal(isStrictIpv6Address('2001:0db8:85a3:0000:0000:8a2e:0370:7334'), true)
    assert.equal(isStrictIpv6Address('2001:db8:0:0:0:0:0:1234'), true)
    assert.equal(isStrictIpv6Address('10:30:00'), false)
    assert.equal(isStrictIpv6Address('::'), false)

    // Benign timestamps, dimensions, prices, karat specs, and 5-part version strings must remain intact
    const benign = 'Delivered at 10:30:00 — 14K: 2.5g, 1.5-inch pendant ($290.00), build 1.2.3.4.5'
    assert.equal(redactPublicContactInfo(benign), benign)

    // Email or IP (with trailing period) put directly in reviewer_name falls back to anonymous label
    assert.equal(
      sanitizePublicDisplayName('buyer@example.org', 'Verified Client'),
      'Verified Client'
    )
    assert.equal(
      sanitizePublicDisplayName('192.0.2.111.', 'Verified Client'),
      'Verified Client'
    )
    assert.equal(
      sanitizePublicDisplayName('192.0.2.118.', 'Client'),
      'Client'
    )
    assert.equal(
      sanitizePublicDisplayName('Jordan (jordan@example.org)', 'Client'),
      'Jordan ([redacted])'
    )
    assert.equal(
      hasEmbeddedContactInUrl('https://img.365d4u.com/uploads/user%40example.org.jpg'),
      true
    )
    assert.equal(
      hasEmbeddedContactInUrl('https://img.365d4u.com/192.0.2.115/photo.jpg'),
      true
    )
    assert.equal(
      hasEmbeddedContactInUrl('https://img.365d4u.com/receipt.192.0.2.50.jpg'),
      true
    )
    assert.equal(
      hasEmbeddedContactInUrl('https://img.365d4u.com/receipt%2E192%2E0%2E2%2E51.jpg'),
      true
    )
    assert.equal(
      hasEmbeddedContactInUrl('https://img.365d4u.com/clip.192.0.2.52.jpg'),
      true
    )
    assert.equal(
      hasEmbeddedContactInUrl('https://img.365d4u.com/2001:db8::71/poster.jpg'),
      true
    )
    assert.equal(
      hasEmbeddedContactInUrl('https://img.365d4u.com/2001%3Adb8%3A%3A71/poster.jpg'),
      true
    )
    assert.equal(
      hasEmbeddedContactInUrl('https://img.365d4u.com/uploads/pendant-1.jpg'),
      false
    )
    assert.equal(
      hasEmbeddedContactInUrl('https://img.365d4u.com/uploads/release.1.2.3.4.5.jpg'),
      false
    )
  })

  it('P2-3: parseStrictReviewRating rejects booleans, arrays, objects, and out-of-range values', () => {
    assert.equal(parseStrictReviewRating(5), 5)
    assert.equal(parseStrictReviewRating(4.6), 5)
    assert.equal(parseStrictReviewRating('5'), 5)
    assert.equal(parseStrictReviewRating(' 4.2 '), 4)
    assert.equal(parseStrictReviewRating(true), null)
    assert.equal(parseStrictReviewRating(false), null)
    assert.equal(parseStrictReviewRating([5]), null)
    assert.equal(parseStrictReviewRating({ value: 5 }), null)
    assert.equal(parseStrictReviewRating(''), null)
    assert.equal(parseStrictReviewRating('5 stars'), null)
    assert.equal(parseStrictReviewRating(0), null)
    assert.equal(parseStrictReviewRating(6), null)
    assert.equal(parseStrictReviewRating(Number.NaN), null)

    const summary = computeStoreReviewSummary(
      [
        makeReview({ id: '1', rating: 5 }),
        makeReview({ id: '2', rating: true as unknown as number }),
        makeReview({ id: '3', rating: [5] as unknown as number }),
        makeReview({ id: '4', rating: null }),
      ],
      882
    )
    assert.equal(summary.totalCount, 882)
    assert.equal(summary.ratedSampleCount, 1)
    assert.equal(summary.averageRating, 5)
    assert.equal(summary.starCount, 5)
  })

  it('P2-6: validates authenticated feedback fields without client email and maps technical errors to customer copy', () => {
    assert.equal(isValidFeedbackEmail('j@a.b'), false)
    assert.equal(isValidFeedbackEmail('a@b.c'), false)
    assert.equal(isValidFeedbackEmail('alex@example.com'), true)
    assert.equal(
      validateQaSubmission({
        name: '',
        content: 'Does this come in 22 inches?',
      }),
      null
    )
    assert.ok(
      validateQaSubmission({
        name: '',
        content: 'Does this come in 22 inches?',
        requireName: true,
      })
    )
    assert.ok(
      validateStoreReviewSubmission({
        rating: 6,
        name: 'Jordan',
        content: 'Love the craftsmanship!',
      })
    )
    assert.equal(
      validateStoreReviewSubmission({
        rating: 5,
        name: 'Jordan',
        content: 'Love the craftsmanship!',
      }),
      null
    )

    const mapped502 = mapFeedbackSubmissionError('INVALID_UPSTREAM_RESPONSE', 502, 'qa')
    assert.equal(mapped502.toLowerCase().includes('upstream'), false)
    assert.equal(mapped502.toLowerCase().includes('size limit'), false)
    assert.ok(mapped502.includes('could not post'))

    assert.equal(
      mapFeedbackSubmissionError('AUTH_REQUIRED', 401, 'review'),
      'Your session has expired. Please sign in again to submit.'
    )
    assert.equal(
      mapFeedbackSubmissionError('RATE_LIMITED', 429, 'review'),
      'Too many submissions right now. Please wait a moment and try again.'
    )
    assert.equal(
      mapMediaUploadError(new Error('R2 signed PUT 502 internal host')),
      'Could not upload right now. Please try again.'
    )
    assert.equal(
      mapMediaUploadError(new Error('Selected file is empty.')),
      'File is empty.'
    )
  })

  it('P1-1 + P2-3 + P2-4: server DTOs redact emails/IPs recursively, reject non-numeric ratings, and fail closed on malformed HTTP 200', async () => {
    const okReviews = await fetchStoreReviewsDetailed(
      { page: 1, perPage: 36, sortBy: 'date_desc' },
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              total: 882,
              current_page: 1,
              max_pages: 25,
              reviews: [
                {
                  id: 'rev_1',
                  reviewer_name: 'name-leak@example.org',
                  reviewer_email: 'private@example.com',
                  ip_address: '192.0.2.55',
                  rating: 5,
                  title: 'Contact title-leak@example.org',
                  content: 'Body public-body@example.org IP 192.0.2.119 and 2001:db8::9',
                  review_date: '2026-09-23 03:16:13',
                  media: [
                    { type: 'image', url: 'https://img.365d4u.com/wp-content/uploads/ok.jpg' },
                    { type: 'image', url: 'https://img.365d4u.com/wp-content/uploads/leak@example.org.jpg' },
                  ],
                },
                {
                  id: 'rev_2',
                  reviewer_name: 'Alex',
                  rating: true,
                  content: 'Boolean rating must become null.',
                  review_date: '2026-09-22 03:16:13',
                  media: [],
                },
                {
                  id: 'rev_3',
                  reviewer_name: 'Sam',
                  rating: [5],
                  content: 'Array rating must become null.',
                  review_date: '2026-09-21 03:16:13',
                  media: [],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          ),
      }
    )

    assert.equal(okReviews.ok, true)
    assert.equal(okReviews.page.reviews.length, 3)
    assert.equal(okReviews.page.reviews[0].reviewerName, 'Verified Client')
    assert.equal(okReviews.page.reviews[0].rating, 5)
    assert.equal(okReviews.page.reviews[1].rating, null)
    assert.equal(okReviews.page.reviews[2].rating, null)
    assert.equal(okReviews.page.reviews[0].media.length, 1)

    const serializedReviews = JSON.stringify(okReviews.page)
    for (const leaked of [
      'name-leak@example.org',
      'private@example.com',
      'title-leak@example.org',
      'public-body@example.org',
      '192.0.2.55',
      '192.0.2.119',
      '2001:db8::9',
      'leak@example.org',
    ]) {
      assert.equal(serializedReviews.includes(leaked), false, `Must not leak ${leaked}`)
    }

    // Discussion recursive redaction
    const okDisc = await fetchProductDiscussionDetailed(
      { productIds: ['prod_1'], page: 1, perPage: 10 },
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              total: 2,
              current_page: 1,
              max_pages: 1,
              reviews: [
                {
                  id: 'q1',
                  product_id: 'prod_1',
                  reviewer_name: 'root@example.org',
                  content: 'Ask from 198.51.100.7 about sizing',
                  children: [
                    {
                      id: 'q2',
                      product_id: 'prod_1',
                      parent_id: 'q1',
                      reviewer_name: 'Studio',
                      content: 'Reply nested@example.org from 2001:db8::1',
                      children: [],
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          ),
      }
    )
    assert.equal(okDisc.ok, true)
    assert.equal(okDisc.page.threads[0].reviewerName, 'Client')
    const serializedDisc = JSON.stringify(okDisc.page)
    for (const leaked of ['root@example.org', '198.51.100.7', 'nested@example.org', '2001:db8::1']) {
      assert.equal(serializedDisc.includes(leaked), false, `Discussion must not leak ${leaked}`)
    }

    // Malformed HTTP 200 without `reviews` array fails closed (ok: false)
    const malformedReviews = await fetchStoreReviewsDetailed(
      { page: 1, perPage: 12 },
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ total: 882 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      }
    )
    assert.equal(malformedReviews.ok, false)

    const malformedDisc = await fetchProductDiscussionDetailed(
      { productIds: ['prod_1'], page: 1, perPage: 10 },
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ total: 5 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      }
    )
    assert.equal(malformedDisc.ok, false)
  })

  it('filters curated reviews, resolves tabs/pending streaming intents, and extracts session prefill cleanly', () => {
    const batch: PublicStoreReview[] = [
      makeReview({ id: 'r1', media: [{ type: 'image', url: 'https://img.365d4u.com/1.jpg', previewUrl: null }] }),
      makeReview({ id: 'r2', media: [] }),
      makeReview({ id: 'r3', content: 'Corrupted ??? text', media: [{ type: 'image', url: 'https://img.365d4u.com/bad.jpg', previewUrl: null }] }),
      makeReview({ id: 'r4', media: [{ type: 'video', url: 'https://img.365d4u.com/2.mp4', previewUrl: null }] }),
      makeReview({ id: 'r5', media: [] }),
      makeReview({ id: 'r6', media: [] }),
      makeReview({ id: 'r7', media: [] }),
      makeReview({ id: 'r8', media: [] }),
    ]
    assert.deepEqual(
      selectCuratedStoreReviews(batch, 'all').map((r) => r.id),
      ['r1', 'r2', 'r4', 'r5', 'r6', 'r7']
    )
    assert.deepEqual(
      selectCuratedStoreReviews(batch, 'with_media').map((r) => r.id),
      ['r1', 'r4']
    )

    clearPendingPdpInteractionIntent()
    assert.equal(resolveInitialPdpInteractionTab({}), 'reviews')
    assert.equal(resolveInitialPdpInteractionTab({ discussionPage: 2 }), 'qa')
    assert.equal(resolveInitialPdpInteractionTab({ hash: '#questions-discussion' }), 'qa')
    setPendingPdpInteractionIntent({ tab: 'qa', shouldScroll: true })
    assert.deepEqual(consumePendingPdpInteractionIntent(), { tab: 'qa', shouldScroll: true })
    assert.equal(consumePendingPdpInteractionIntent(), null)
    assert.equal(formatStoreReviewsTabCount(0), null)
    assert.equal(formatStoreReviewsTabCount(4612), '4,612')

    assert.equal(resolveSessionPrefill(null), null)
    assert.deepEqual(
      resolveSessionPrefill({
        authenticated: true,
        customer: { first_name: 'Marcus', last_name: 'Cole', email: 'marcus@example.com' },
      }),
      { name: 'Marcus Cole', email: 'marcus@example.com' }
    )
  })

  it('enforces zero inline WordPress forms, zero backdrop-blur, RSC payload minimization, and anchor linkage', () => {
    const discussionSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/ProductDiscussionClient.tsx'),
      'utf8'
    )
    const modalsSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/ProductReviewsQaModals.tsx'),
      'utf8'
    )
    const deferredSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/ProductDeferredSections.tsx'),
      'utf8'
    )
    const detailSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/ProductDetailClient.tsx'),
      'utf8'
    )
    const pageSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/product/[handle]/page.tsx'),
      'utf8'
    )

    for (const [label, src] of [
      ['ProductDiscussionClient.tsx', discussionSrc],
      ['ProductReviewsQaModals.tsx', modalsSrc],
      ['ProductDeferredSections.tsx', deferredSrc],
    ] as const) {
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(codeOnly),
        false,
        `${label} must use solid surfaces only — ZERO backdrop-blur`
      )
    }

    assert.equal(discussionSrc.includes('<form'), false)
    assert.equal(
      discussionSrc.includes('peekPendingPdpInteractionIntent'),
      false,
      'ProductDiscussionClient must not read pending intent during initial SSR/hydration render'
    )
    assert.ok(discussionSrc.includes('subscribeSessionChanges'))
    assert.ok(deferredSrc.includes('initialStoreReviewsPreview='))
    assert.equal(deferredSrc.includes('initialStoreReviews='), false)
    assert.equal(PDP_INTERACTION_TAB_EVENT, 'd4u:pdp-interaction-tab')
    assert.ok(detailSrc.includes('setPendingPdpInteractionIntent'))
    assert.ok(modalsSrc.includes('mapFeedbackSubmissionError'))
    assert.ok(modalsSrc.includes('mapMediaUploadError'))
    assert.equal(pageSrc.includes('await fetchStoreReviews'), false)
  })
})

describe('Item 203: Real Next.js SSR/RSC + Playwright Chromium lifecycle & timing regressions', () => {
  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let workspace: string | null = null
  let origin = ''
  let page: Page | null = null

  // Per-test configurable mock upstream state
  let reviewsDelayMs = 0
  let holdReviewsBarrier: (() => void) | null = null
  let reviewsGatePromise: Promise<void> | null = null
  let reviewsMode: 'default' | 'single_rated_plus_non_numeric' | 'all_mojibake' | 'error_503' = 'default'
  let discussionMode: 'default' | 'error_503' = 'default'
  let discussionTotalOverride: number | null = null

  const PRODUCT_HANDLE = 'test-cuban-chain'
  const CUSTOM_PRODUCT_HANDLE = 'test-custom-pendant'
  const PRODUCT_ID = 'prod_item203_test'

  function buildProductPayload(options?: { customQuote?: boolean }) {
    const isCustomQuote = Boolean(options?.customQuote)
    return {
      region: { id: 'reg_usd', name: 'US', currency_code: 'usd' },
      product: {
        id: isCustomQuote ? 'prod_item218_custom' : PRODUCT_ID,
        handle: isCustomQuote ? CUSTOM_PRODUCT_HANDLE : PRODUCT_HANDLE,
        title: isCustomQuote
          ? 'Custom Iced Nameplate Pendant'
          : '12mm Emerald Cut Cuban Chain',
        subtitle: isCustomQuote ? null : 'Hand-set VVS Moissanite',
        description: '<p>Crafted in 925 sterling silver.</p>',
        thumbnail: 'https://img.365d4u.com/wp-content/uploads/chain-main.jpg',
        media: [{ type: 'image', url: 'https://img.365d4u.com/wp-content/uploads/chain-main.jpg' }],
        from_price: isCustomQuote ? null : '290.00',
        requires_quote: isCustomQuote,
        is_ready_to_ship: !isCustomQuote,
        sales_channel_id: 'sc_default',
        region_id: 'reg_usd',
        currency_code: 'usd',
        options: [],
        variants: [
          {
            id: 'var_item203_1',
            title: '20 inch',
            sku: 'SKU-203',
            price: '290.00',
            compare_at_price: '390.00',
            in_stock: true,
            options: [],
          },
        ],
        categories: [{ id: 'pcat_chains', name: 'Chains', handle: 'chains' }],
        tags: [],
      },
    }
  }

  function buildStoreReviewsPayload() {
    if (reviewsMode === 'all_mojibake') {
      return {
        total: 882,
        current_page: 1,
        max_pages: 25,
        reviews: [
          { id: 'm1', reviewer_name: 'Legacy', rating: 5, content: 'Broken ??? text', review_date: '2026-09-01 00:00:00', media: [] },
        ],
      }
    }
    if (reviewsMode === 'single_rated_plus_non_numeric') {
      return {
        total: 882,
        current_page: 1,
        max_pages: 25,
        reviews: [
          { id: 'sr1', reviewer_name: 'Waleska', rating: 5, content: 'Gorgeous piece!', review_date: '2026-09-20 00:00:00', media: [] },
          { id: 'sr2', reviewer_name: 'BoolUser', rating: true, content: 'Boolean rating test.', review_date: '2026-09-19 00:00:00', media: [] },
          { id: 'sr3', reviewer_name: 'ArrUser', rating: [5], content: 'Array rating test.', review_date: '2026-09-18 00:00:00', media: [] },
          { id: 'sr4', reviewer_name: 'Unrated', rating: null, content: 'No rating row.', review_date: '2026-09-17 00:00:00', media: [] },
        ],
      }
    }
    const rows = Array.from({ length: 36 }, (_, idx) => {
      const n = idx + 1
      if (n === 1) {
        return {
          id: 'rev_1',
          reviewer_name: '192.0.2.111.',
          reviewer_email: 'secret-field@example.org',
          ip_address: '192.0.2.44',
          rating: 5,
          title: 'IP:2001:db8::11 IPv6:2001:db8::11',
          content:
            'Public text public-body@example.org or 192.0.2.119. IPv6:2001:0db8:85a3:0000:0000:8a2e:0370:7334 Delivered at 10:30:00 — 14K: 2.5g, 1.5-inch ($290.00), build 1.2.3.4.5',
          review_date: '2026-09-23 10:00:00',
          media: [
            { type: 'image', url: 'https://img.365d4u.com/192.0.2.115/photo.jpg' },
            { type: 'image', url: 'https://img.365d4u.com/receipt.192.0.2.50.jpg' },
            { type: 'image', url: 'https://img.365d4u.com/receipt%2E192%2E0%2E2%2E51.jpg' },
            {
              type: 'video',
              url: 'https://img.365d4u.com/wp-content/uploads/safe-clip.mp4',
              preview_url: 'https://img.365d4u.com/2001:db8::71/poster.jpg',
            },
            {
              type: 'video',
              url: 'https://img.365d4u.com/wp-content/uploads/safe-clip-2.mp4',
              preview_url: 'https://img.365d4u.com/clip.192.0.2.52.jpg',
            },
          ],
        }
      }
      if (n === 35) {
        return {
          id: 'rev_35',
          reviewer_name: 'HiddenRow',
          rating: 5,
          content: 'Row 35 marker row35-sentinel-token row35-leak@example.org',
          review_date: '2026-08-01 10:00:00',
          media: [],
        }
      }
      return {
        id: `rev_${n}`,
        reviewer_name: `Client ${n}`,
        rating: 5,
        content: `Verified client review number ${n} with great shine.`,
        review_date: '2026-09-10 10:00:00',
        media: [],
      }
    })
    return { total: 882, current_page: 1, max_pages: 25, reviews: rows }
  }

  function buildDiscussionPayload(pageNum: number) {
    const total = discussionTotalOverride ?? 12
    return {
      total,
      current_page: pageNum,
      max_pages: total > 0 ? 2 : 1,
      reviews: total === 0 ? [] : [
        {
          id: `thread_p${pageNum}_a`,
          product_id: PRODUCT_ID,
          parent_id: '',
          reviewer_name: 'qa-name@example.org',
          reviewer_email: 'qa-secret@example.org',
          content: `Page ${pageNum} question from 198.51.100.9 about sizing?`,
          review_date: '2026-09-20 10:00:00',
          media: [],
          children: [
            {
              id: `reply_p${pageNum}_a1`,
              product_id: PRODUCT_ID,
              parent_id: `thread_p${pageNum}_a`,
              reviewer_name: '192.0.2.118.',
              content:
                'From 192.0.2.177. IP:2001:db8::55 Source:2001:db8:0:0:0:0:0:1234 Reply nested-reply@example.org available in 18-24 in.',
              review_date: '2026-09-21 10:00:00',
              media: [],
              children: [],
            },
          ],
        },
      ],
    }
  }

  before(async () => {
    upstream = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      res.setHeader('Content-Type', 'application/json')

      if (url.pathname === `/store/catalog/products/${PRODUCT_HANDLE}`) {
        res.end(JSON.stringify(buildProductPayload()))
        return
      }
      if (url.pathname === `/store/catalog/products/${CUSTOM_PRODUCT_HANDLE}`) {
        res.end(JSON.stringify(buildProductPayload({ customQuote: true })))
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
      if (url.pathname === '/store/legacy') {
        const action = url.searchParams.get('action')
        if (action === 'reviews') {
          const respond = () => {
            if (reviewsMode === 'error_503') {
              res.statusCode = 503
              res.end(JSON.stringify({ message: 'Upstream busy' }))
              return
            }
            res.end(JSON.stringify(buildStoreReviewsPayload()))
          }
          if (reviewsGatePromise) {
            void reviewsGatePromise.then(respond)
          } else if (reviewsDelayMs > 0) {
            setTimeout(respond, reviewsDelayMs)
          } else {
            respond()
          }
          return
        }
        if (action === 'product_reviews') {
          if (discussionMode === 'error_503') {
            res.statusCode = 503
            res.end(JSON.stringify({ message: 'Upstream busy' }))
            return
          }
          const pageNum = Math.max(1, Number(url.searchParams.get('page') || 1))
          res.end(JSON.stringify(buildDiscussionPayload(pageNum)))
          return
        }
        if (action === 'global_policies' || action === 'homepage_settings') {
          res.end(JSON.stringify({}))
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
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item203',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item203',
      STOREFRONT_COOKIE_SECRET: 'item203_test_secret_at_least_32_characters_long',
      APP_ORIGIN: 'http://127.0.0.1',
      NEXT_PUBLIC_SITE_URL: 'http://127.0.0.1',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
      R2_UPLOAD_ORIGIN: 'https://acct123.r2.cloudflarestorage.com',
      NEXT_PUBLIC_R2_UPLOAD_ORIGIN: 'https://acct123.r2.cloudflarestorage.com',
      R2_UPLOAD_PATH_PREFIX: '/d4u-media/c365/medusa/pending-video/',
      NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX: '/d4u-media/c365/medusa/pending-video/',
    }

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM203_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item203-'))
      cwd = path.join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(path.resolve(WEB_ROOT, '../../packages'), path.join(workspace, 'packages'), 'dir')
      for (const file of ['src', 'public', 'package.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json']) {
        await cp(path.join(WEB_ROOT, file), path.join(cwd, file), { recursive: true })
      }
      await promisify(execFile)(process.execPath, [cli, 'build'], { cwd, env })
    }

    const server = spawn(process.execPath, [cli, 'start', '-H', '127.0.0.1', '-p', '0'], { cwd, env })
    nextProc = server
    origin = await new Promise<string>((resolve, reject) => {
      let output = ''
      const timeout = setTimeout(() => reject(new Error(output)), 20000)
      server.once('exit', () => {
        clearTimeout(timeout)
        reject(new Error(output))
      })
      server.once('error', reject)
      server.stderr.on('data', (chunk) => { output += chunk })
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

  beforeEach(async () => {
    reviewsDelayMs = 0
    holdReviewsBarrier?.()
    holdReviewsBarrier = null
    reviewsGatePromise = null
    reviewsMode = 'default'
    discussionMode = 'default'
    discussionTotalOverride = null
    await page?.close().catch(() => {})
    page = await browser!.newPage({ baseURL: origin, viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(8000)
    const TINY_PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64'
    )
    await page.route('**/*', (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin) {
        if (req.resourceType() === 'image') {
          return route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
        }
        return route.fulfill({ status: 204, body: '' })
      }
      return route.continue()
    })
  })

  it('P1-1: SSR HTML, script-stripped HTML, Page 2, and independent RSC payloads contain zero plaintext emails/IPs (incl. punctuation, label prefixes & media URLs) and preserve benign copy', async () => {
    const htmlRes = await fetch(`${origin}/product/${PRODUCT_HANDLE}`)
    assert.equal(htmlRes.status, 200)
    const html = await htmlRes.text()
    const strippedHtml = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')

    const rscRes = await fetch(`${origin}/product/${PRODUCT_HANDLE}`, {
      headers: { RSC: '1' },
    })
    assert.equal(rscRes.status, 200)
    const rscContentType = rscRes.headers.get('content-type') || ''
    assert.ok(rscContentType.includes('text/x-component'), `Expected RSC content-type, got ${rscContentType}`)
    const rscText = await rscRes.text()

    const page2HtmlRes = await fetch(`${origin}/product/${PRODUCT_HANDLE}?discussion_page=2`)
    assert.equal(page2HtmlRes.status, 200)
    const page2Stripped = (await page2HtmlRes.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')

    const page2RscRes = await fetch(`${origin}/product/${PRODUCT_HANDLE}?discussion_page=2`, {
      headers: { RSC: '1' },
    })
    assert.equal(page2RscRes.status, 200)
    const page2RscText = await page2RscRes.text()

    for (const [label, body] of [
      ['SSR HTML', html],
      ['Script-stripped HTML', strippedHtml],
      ['RSC payload', rscText],
      ['Page 2 script-stripped HTML', page2Stripped],
      ['Page 2 RSC payload', page2RscText],
    ] as const) {
      for (const secret of [
        '192.0.2.111',
        'secret-field@example.org',
        'public-body@example.org',
        '192.0.2.44',
        '192.0.2.119',
        '2001:db8::11',
        '2001:0db8:85a3:0000:0000:8a2e:0370:7334',
        '192.0.2.115',
        '192.0.2.50',
        '192%2E0%2E2%2E51',
        '192.0.2.51',
        '192.0.2.52',
        '2001:db8::71',
        'qa-name@example.org',
        'qa-secret@example.org',
        '198.51.100.9',
        '192.0.2.118',
        '192.0.2.177',
        '2001:db8::55',
        '2001:db8:0:0:0:0:0:1234',
        'nested-reply@example.org',
        'row35-sentinel-token',
        'row35-leak@example.org',
        'IPv[redacted]',
      ]) {
        assert.equal(body.includes(secret), false, `${label} must NOT contain ${secret}`)
      }
    }

    // Benign time, karat, dimension, price, and 5-part version copy remain intact
    for (const benignToken of ['10:30:00', '14K: 2.5g', '1.5-inch', '$290.00', '1.2.3.4.5', 'IPv6:[redacted]']) {
      assert.ok(strippedHtml.includes(benignToken), `Expected benign token ${benignToken} to remain intact`)
    }
  })

  it('P1-2 + P2-5 + P2-6: isolates modal drafts, discards late uploads/POSTs, preserves partial uploads, warns on over-limit, and maps errors', async () => {
    const p = page!
    let uploadCallCount = 0
    const delayedUpload = { release: null as (() => void) | null }
    const delayedPost = { release: null as (() => void) | null }
    let discussionPostCount = 0

    await p.route('**/account/api/auth/session', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          authenticated: true,
          customer: { first_name: 'Jordan', last_name: 'Lee', email: 'jordan@example.com' },
        }),
      })
    )
    await p.route('**/account/api/review-media-upload/prepare', async (route) => {
      uploadCallCount += 1
      const callIdx = uploadCallCount
      if (callIdx === 2) {
        await new Promise<void>((resolve) => { delayedUpload.release = resolve })
      }
      const reqBody = JSON.parse(route.request().postData() || '{}') as { content_type?: string }
      const mime = reqBody.content_type || 'image/webp'
      const extMap: Record<string, string> = {
        'image/webp': 'webp',
        'image/jpeg': 'jpg',
        'image/png': 'png',
        'image/gif': 'gif',
      }
      const ext = extMap[mime] || 'webp'
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          upload_url: `https://acct123.r2.cloudflarestorage.com/d4u-media/c365/medusa/pending-media/store-review-11111111-2222-4333-8444-55555555555${callIdx}.${ext}?X-Amz-Signature=item203`,
          method: 'PUT',
          headers: { 'Content-Type': mime },
          upload_ticket: `eyJpZHgiOiIke2NhbGxJZHh9In0.${'D'.repeat(42)}${callIdx}`,
          expires_in_seconds: 300,
        }),
      })
    })
    await p.route('https://acct123.r2.cloudflarestorage.com/**', async (route) => {
      await route.fulfill({ status: 200, body: '' })
    })
    await p.route('**/account/api/review-media-upload/complete', async (route) => {
      const idx = uploadCallCount
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          url: `https://img.365d4u.com/c365/medusa/review-test-${idx}.webp`,
          key: `c365/medusa/review-test-${idx}.webp`,
          content_type: 'image/webp',
          size_bytes: 16,
        }),
      })
    })
    await p.route('**/account/api/discussion', async (route) => {
      discussionPostCount += 1
      if (discussionPostCount === 1) {
        await new Promise<void>((resolve) => { delayedPost.release = resolve })
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, status: 'pending', requires_approval: true }),
        })
        return
      }
      await route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Upstream response exceeded size limit.',
        }),
      })
    })

    await p.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
    const section = p.locator('main [data-pdp-reviews-qa-section="true"]')
    await section.waitFor({ state: 'visible' })
    await section.locator('[data-pdp-tab="qa"]').click()

    // 1. Open Reply A, fill draft + upload 1 image, close via Escape -> open Ask a Question -> clean empty form (no email input)
    await section.locator('[data-pdp-qa-reply-trigger="true"]').first().click()
    await p.locator('#pdp-qa-content').waitFor({ state: 'visible' })
    assert.equal(await p.locator('#pdp-qa-email').count(), 0)
    await p.locator('#pdp-qa-name').fill('Old User')
    await p.locator('#pdp-qa-content').fill('Old reply draft')
    const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
    await p.locator('[data-pdp-qa-modal="true"] input[type="file"]').setInputFiles({
      name: 'first.png',
      mimeType: 'image/png',
      buffer: pngBytes,
    })
    await p.locator('[data-pdp-qa-modal="true"] button[aria-label="Remove attachment"]').waitFor({ state: 'visible' })
    await p.keyboard.press('Escape')
    await p.locator('[data-pdp-qa-modal="true"]').waitFor({ state: 'hidden' })

    await section.locator('[data-pdp-ask-question-trigger="true"]').click()
    await p.locator('#pdp-qa-content').waitFor({ state: 'visible' })
    assert.equal(await p.locator('#pdp-qa-content').inputValue(), '')
    assert.equal(await p.locator('[data-pdp-qa-modal="true"] button[aria-label="Remove attachment"]').count(), 0)

    // 2. Late upload from Reply A must NEVER pollute new Ask a Question modal
    await p.keyboard.press('Escape')
    await section.locator('[data-pdp-qa-reply-trigger="true"]').first().click()
    await p.locator('#pdp-qa-content').waitFor({ state: 'visible' })
    await p.locator('[data-pdp-qa-modal="true"] input[type="file"]').setInputFiles({
      name: 'delayed.png',
      mimeType: 'image/png',
      buffer: pngBytes,
    })
    await p.waitForFunction(() => true)
    await p.keyboard.press('Escape')
    await section.locator('[data-pdp-ask-question-trigger="true"]').click()
    await p.locator('#pdp-qa-content').waitFor({ state: 'visible' })
    delayedUpload.release?.()
    await p.waitForTimeout(150)
    assert.equal(await p.locator('[data-pdp-qa-modal="true"] button[aria-label="Remove attachment"]').count(), 0)

    // 3. Late POST from Reply A must NEVER close or clear the new Ask a Question modal
    await p.keyboard.press('Escape')
    await section.locator('[data-pdp-qa-reply-trigger="true"]').first().click()
    await p.locator('#pdp-qa-content').waitFor({ state: 'visible' })
    await p.locator('#pdp-qa-name').fill('Reply Sender')
    await p.locator('#pdp-qa-content').fill('Delayed reply body')
    await p.locator('[data-pdp-qa-modal="true"] button[type="submit"]').click()
    await p.waitForTimeout(50)
    await p.keyboard.press('Escape')

    await section.locator('[data-pdp-ask-question-trigger="true"]').click()
    await p.locator('#pdp-qa-content').waitFor({ state: 'visible' })
    await p.locator('#pdp-qa-content').fill('Brand new untouched question')
    delayedPost.release?.()
    await p.waitForTimeout(150)
    assert.equal(await p.locator('[data-pdp-qa-modal="true"]').isVisible(), true)
    assert.equal(await p.locator('#pdp-qa-content').inputValue(), 'Brand new untouched question')

    // 4. P2-6: 502 raw message never leaked to shopper
    await p.locator('#pdp-qa-name').fill('Jordan')
    await p.locator('[data-pdp-qa-modal="true"] button[type="submit"]').click()
    const mappedAlert = await p.locator('[data-pdp-qa-modal="true"] [role="alert"]').textContent()
    assert.ok(mappedAlert && !mappedAlert.includes('Upstream response exceeded size limit'))
    await p.keyboard.press('Escape')

    // 5. P2-5: Write Review multi-file over-limit notice + partial success preservation
    await section.locator('[data-pdp-tab="reviews"]').click()
    await section.locator('[data-pdp-write-review-trigger="true"]').click()
    await p.locator('#pdp-review-content').waitFor({ state: 'visible' })
    await p.locator('[data-pdp-write-review-modal="true"] input[type="file"]').setInputFiles([
      { name: 'good.png', mimeType: 'image/png', buffer: pngBytes },
      { name: 'empty.png', mimeType: 'image/png', buffer: Buffer.alloc(0) },
    ])
    await p.locator('[data-pdp-write-review-modal="true"] [role="alert"]').waitFor({ state: 'visible' })
    assert.equal(
      await p.locator('[data-pdp-write-review-modal="true"] button[aria-label="Remove attachment"]').count(),
      1,
      'Valid file must be preserved when sibling file in same batch fails'
    )
    const partialMsg = await p.locator('[data-pdp-write-review-modal="true"] [role="alert"]').textContent()
    assert.ok(partialMsg?.includes('empty.png'))

    // Now select 5 more files when only 4 slots remain -> 1 extra skipped notice
    await p.locator('[data-pdp-write-review-modal="true"] input[type="file"]').setInputFiles(
      [1, 2, 3, 4, 5].map((i) => ({
        name: `extra-${i}.png`,
        mimeType: 'image/png',
        buffer: pngBytes,
      }))
    )
    await p.locator('[data-pdp-write-review-modal="true"] [role="alert"]').waitFor({ state: 'visible' })
    assert.equal(
      await p.locator('[data-pdp-write-review-modal="true"] button[aria-label="Remove attachment"]').count(),
      5
    )
    const limitMsg = await p.locator('[data-pdp-write-review-modal="true"] [role="alert"]').textContent()
    assert.ok(limitMsg?.includes('skipped'))
  })

  it('P1-3: retries after initial session failure without opening modal, prefills signed-in display name, and redirects directly to login after logout', async () => {
    const p = page!
    let sessionCall = 0
    await p.route('**/account/api/auth/session', (route) => {
      sessionCall += 1
      if (sessionCall === 1) {
        return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Transient error' }) })
      }
      if (sessionCall === 2) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            authenticated: true,
            customer: { first_name: 'Ann', last_name: 'Lee', email: 'ann@example.org' },
          }),
        })
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ authenticated: false, customer: null }),
      })
    })

    await p.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
    const section = p.locator('main [data-pdp-reviews-qa-section="true"]')
    await section.waitFor({ state: 'visible' })
    assert.equal(sessionCall, 0, 'Must NOT probe session on initial PDP load')

    // 1st click: fails transiently -> shows inline probe error banner with ZERO modal opened
    await section.locator('[data-pdp-write-review-trigger="true"]').click()
    await section.locator('[data-feedback-auth-probe-error="true"]').waitFor({ state: 'visible' })
    assert.equal(sessionCall, 1)
    assert.equal(await p.locator('[role="dialog"]').count(), 0)
    assert.equal(await p.locator('#pdp-review-content').count(), 0)

    // 2nd click: retries and opens writable modal prefilled with Ann Lee (zero email input)
    await section.locator('[data-pdp-write-review-trigger="true"]').click()
    await p.waitForFunction(() => (document.getElementById('pdp-review-name') as HTMLInputElement)?.value === 'Ann Lee')
    assert.equal(await p.locator('#pdp-review-email').count(), 0)
    await p.keyboard.press('Escape')
    await p.locator('[data-pdp-write-review-modal="true"]').waitFor({ state: 'hidden' })

    // Logout signal -> clears cached auth; next click probes fresh guest session and redirects directly to /account/login (zero modal)
    await p.evaluate((evName) => {
      window.dispatchEvent(
        new CustomEvent(evName, { detail: { senderId: 'test-sender', eventId: 'evt-logout-1' } })
      )
    }, SESSION_CHANGE_EVENT)

    await section.locator('[data-pdp-tab="qa"]').click()
    await section.locator('[data-pdp-ask-question-trigger="true"]').click()
    await p.waitForURL(
      (u) =>
        u.pathname === '/account/login' &&
        u.searchParams.get('next') === `/product/${PRODUCT_HANDLE}?open=question`
    )
    assert.equal(sessionCall, 3, 'Must re-fetch session after notifySessionChanged')
    assert.equal(await p.locator('[data-pdp-qa-modal="true"]').count(), 0)
    assert.equal(await p.locator('#pdp-qa-content').count(), 0)
  })

  it('P2-1 (R2 #3): skeleton-phase anchor click causes zero React #418 hydration errors, activates Q&A, and scrolls into view; ?discussion_page=2 also scrolls', async () => {
    const p = page!
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    p.on('pageerror', (err) => pageErrors.push(err.message))
    p.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })

    // Hold upstream store reviews response behind a manual barrier so the skeleton is guaranteed visible when clicking
    reviewsGatePromise = new Promise<void>((resolve) => {
      holdReviewsBarrier = resolve
    })

    const navPromise = p.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'commit' })
    const skeleton = p.locator('main [data-pdp-discussion-skeleton="true"]').first()
    await skeleton.waitFor({ state: 'visible' })
    assert.equal(
      await p.locator('main [data-pdp-reviews-qa-section="true"]').count(),
      0,
      'Real section must not be mounted yet while testing skeleton-phase click'
    )

    const qaAnchor = p.locator('main a[href="#questions-discussion"]').first()
    await qaAnchor.waitFor({ state: 'visible' })
    await qaAnchor.click()

    // Release upstream response after early anchor click
    holdReviewsBarrier?.()
    holdReviewsBarrier = null
    reviewsGatePromise = null
    await navPromise

    const section = p.locator('main [data-pdp-reviews-qa-section="true"]')
    await section.waitFor({ state: 'visible' })
    await p.waitForFunction(
      () =>
        document
          .querySelector('main [data-pdp-tab="qa"]')
          ?.getAttribute('aria-selected') === 'true'
    )
    await p.waitForFunction(() => window.scrollY > 50)

    assert.deepEqual(pageErrors, [], `Expected zero pageerror / React #418, got: ${pageErrors.join('; ')}`)
    assert.deepEqual(consoleErrors, [], `Expected zero console.error, got: ${consoleErrors.join('; ')}`)

    // Direct entry to ?discussion_page=2 selects Q&A and scrolls down to the section
    await p.goto(`/product/${PRODUCT_HANDLE}?discussion_page=2`, { waitUntil: 'load' })
    await section.waitFor({ state: 'visible' })
    assert.equal(await section.locator('[data-pdp-tab="qa"]').getAttribute('aria-selected'), 'true')
    await p.waitForFunction(() => window.scrollY > 50)
  })

  it('P1-2 (R2 #2): browser back/forward pagination closes Write a Store Review modal and discards in-flight review submission', async () => {
    const p = page!
    const delayedReviewPost = { release: null as (() => void) | null }

    await p.route('**/account/api/auth/session', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          authenticated: true,
          customer: { first_name: 'Page', last_name: 'Two', email: 'pagetwo@example.com' },
        }),
      })
    )
    await p.route('**/account/api/reviews', async (route) => {
      await new Promise<void>((resolve) => {
        delayedReviewPost.release = resolve
      })
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, status: 'pending', requires_approval: true }),
      })
    })

    const section = p.locator('main [data-pdp-reviews-qa-section="true"]')
    await p.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
    await section.waitFor({ state: 'visible' })
    const qaTab = section.locator('[data-pdp-tab="qa"]')
    await qaTab.click()
    await p.waitForFunction(
      () =>
        document
          .querySelector('main [data-pdp-tab="qa"]')
          ?.getAttribute('aria-selected') === 'true'
    )

    // Center Older link away from top sticky header & bottom PDP sticky bar before clicking
    const olderLink = section.locator('a', { hasText: 'Older →' })
    await olderLink.waitFor({ state: 'visible' })
    assert.ok(((await olderLink.getAttribute('href')) ?? '').includes('discussion_page=2'))
    await olderLink.evaluate((el) =>
      el.scrollIntoView({ block: 'center', behavior: 'instant' })
    )
    await Promise.all([
      p.waitForURL((u) => u.searchParams.get('discussion_page') === '2'),
      olderLink.click(),
    ])
    await section.locator('text=Page 2 of 2').waitFor({ state: 'visible' })

    // On Page 2, switch to Reviews, open Write a Review, fill draft & start in-flight POST
    await section.locator('[data-pdp-tab="reviews"]').click()
    await section.locator('[data-pdp-write-review-trigger="true"]').click()
    await p.locator('#pdp-review-content').waitFor({ state: 'visible' })
    await p.locator('#pdp-review-name').fill('Page Two Reviewer')
    await p.locator('#pdp-review-content').fill('Page two draft review text')
    await p.locator('[data-pdp-write-review-modal="true"] button[type="submit"]').click()
    await p.waitForTimeout(60)

    // Navigate back to Page 1 while the Page 2 review POST is still in flight
    await p.goBack()
    await p.waitForURL((u) => !u.searchParams.get('discussion_page'))
    await p.locator('[data-pdp-write-review-modal="true"]').waitFor({ state: 'hidden' })
    await section.locator('[data-pdp-tab="qa"]').click()
    await section.locator('text=Page 1 of 2').waitFor({ state: 'visible' })

    // Modal must be closed on Page 1
    assert.equal(await p.locator('[data-pdp-write-review-modal="true"]').isVisible(), false)

    // Release stale Page 2 POST -> must NOT show stale success banner on Page 1
    delayedReviewPost.release?.()
    await p.waitForTimeout(150)
    await section.locator('[data-pdp-tab="reviews"]').click()
    assert.equal(await section.locator('[role="status"]').count(), 0)

    // Reopening Write a Review on Page 1 must start with a clean empty review text and account display name
    await section.locator('[data-pdp-write-review-trigger="true"]').click()
    await p.locator('#pdp-review-content').waitFor({ state: 'visible' })
    assert.equal(await p.locator('#pdp-review-content').inputValue(), '')
    assert.equal(await p.locator('#pdp-review-name').inputValue(), 'Page Two')
  })

  it('P2-2 + P2-3 + P2-4: cites rated sample denominator honestly, hides degraded tab counts, and distinguishes filtered preview from true zero', async () => {
    const p = page!
    const section = p.locator('main [data-pdp-reviews-qa-section="true"]')

    // Case 1: 1 valid 5-star review + boolean `true` + array `[5]` + Q&A 503
    reviewsMode = 'single_rated_plus_non_numeric'
    discussionMode = 'error_503'
    await p.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
    await section.waitFor({ state: 'visible' })

    assert.equal(await section.locator('[data-pdp-store-rating-avg="true"]').textContent(), '5.0')
    const denom = await section.locator('[data-pdp-store-rating-denominator="true"]').textContent()
    assert.equal(denom, 'Based on 1 recent rated review · 882 total store reviews')

    const qaTabText = await section.locator('[data-pdp-tab="qa"]').textContent()
    assert.equal(qaTabText?.includes('(0)'), false, 'Degraded Q&A tab must not show misleading (0)')

    // Case 2: Store total is 882 but preview batch is filtered out -> honest preview-unavailable state (NOT first-review invite)
    reviewsMode = 'all_mojibake'
    discussionMode = 'default'
    await p.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
    await section.waitFor({ state: 'visible' })
    assert.equal(await section.locator('[data-pdp-reviews-preview-unavailable="true"]').isVisible(), true)
    assert.equal(await section.locator('[data-pdp-reviews-true-empty="true"]').count(), 0)
  })

  it('Item 218 + Item 253 P1: clean eyebrow without Question count, 4-step custom process strip replacing Direct Concierge Channels, and 360px/390px zero overflow', async () => {
    const p = page!
    const section = p.locator('main [data-pdp-reviews-qa-section="true"]')
    const forbiddenCopy = [
      'Bespoke Atelier Commission',
      'Hand-Set VVS Clarity',
      'Passes Diamond Tester',
      '365D4U Atelier Craft',
      'Every bespoke commission is individually quoted',
      'Ask Atelier',
      'Direct Concierge Channels',
      'DIRECT CONCIERGE CHANNELS',
      'Email Studio',
    ]

    try {
      // 1. Standard PDP with 36 questions: eyebrow has NO Question count anchor, bottom Q&A section keeps count intact
      discussionTotalOverride = 36
      await p.setViewportSize({ width: 1440, height: 900 })
      await p.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
      await section.waitFor({ state: 'visible' })
      await p.waitForFunction(
        () => document.querySelectorAll('div[hidden][id^="S:"]').length === 0
      )

      assert.equal(await p.locator('main [data-pdp-qa-anchor]:visible').count(), 0)
      assert.equal(
        await p.locator('main [data-pdp-craftsmanship-strip="true"]:visible').count(),
        0
      )
      assert.equal(
        await p.locator('main [data-testid="pdp-custom-process-strip"]:visible').count(),
        0
      )

      const standardEyebrow = p.locator('main [data-testid="pdp-eyebrow-row"]:visible')
      assert.equal(await standardEyebrow.count(), 1)
      const standardEyebrowText = (await standardEyebrow.textContent())?.trim() ?? ''
      assert.equal(standardEyebrowText, 'Chains')
      assert.equal(/question/i.test(standardEyebrowText), false)

      const bodyTextStandard = (await p.locator('main').textContent()) ?? ''
      for (const phrase of forbiddenCopy) {
        assert.equal(
          bodyTextStandard.includes(phrase),
          false,
          `Standard PDP must not render "${phrase}"`
        )
      }

      // Secondary "Need Custom Sizing? Ask a Question" still activates bottom Q&A tab and scrolls smoothly
      await p.locator('main a:has-text("Need Custom Sizing? Ask a Question")').click()
      await p.waitForFunction(
        () =>
          document
            .querySelector('main [data-pdp-tab="qa"]')
            ?.getAttribute('aria-selected') === 'true'
      )
      await p.waitForFunction(() => window.scrollY > 50)
      const qaTabText =
        (await p.locator('main [data-pdp-tab="qa"]').textContent())?.trim() ?? ''
      assert.ok(qaTabText.includes('36'), 'Bottom Q&A tab must still show real question count')

      // 2. High-Custom Quote PDP: clean eyebrow, NO Direct Concierge Channels, renders P1 4-step process strip
      discussionTotalOverride = 2
      await p.goto(`/product/${CUSTOM_PRODUCT_HANDLE}`, { waitUntil: 'load' })
      await section.waitFor({ state: 'visible' })
      await p.getByTestId('floating-contact-trigger').waitFor({ state: 'visible' })
      await p.waitForFunction(
        () => document.querySelectorAll('div[hidden][id^="S:"]').length === 0
      )

      assert.equal(await p.locator('main [data-pdp-qa-anchor]:visible').count(), 0)
      assert.equal(
        await p.locator('main [data-pdp-craftsmanship-strip="true"]:visible').count(),
        0
      )

      const customEyebrow = p.locator('main [data-testid="pdp-eyebrow-row"]:visible')
      assert.equal(await customEyebrow.count(), 1)
      const customEyebrowText = (await customEyebrow.textContent())?.trim() ?? ''
      assert.ok(customEyebrowText.includes('Custom') && customEyebrowText.includes('Chains'))
      assert.equal(/question/i.test(customEyebrowText), false)

      const customPrice = p.locator('main [data-testid="pdp-price"]:visible')
      assert.equal(await customPrice.count(), 1)
      assert.equal((await customPrice.textContent())?.trim(), 'Custom Quote')
      const customQuoteBtn = p.locator(
        '#pdp-buy-box button[data-testid="pdp-custom-quote-cta"]:visible'
      )
      assert.equal(await customQuoteBtn.count(), 1)
      assert.equal((await customQuoteBtn.textContent())?.trim(), 'Get Price')
      assert.equal(await customQuoteBtn.getAttribute('aria-haspopup'), 'dialog')
      assert.equal(await customQuoteBtn.getAttribute('aria-expanded'), 'false')
      await customQuoteBtn.click()
      await p.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
      assert.equal(
        await p.getByTestId('floating-contact-widget').getAttribute('data-open'),
        'false',
        'Clicking Get Price must NOT open bottom-right FloatingContactWidget'
      )
      assert.equal(
        await p.getByTestId('pdp-custom-quote-more-options').getAttribute('href'),
        '/contact'
      )
      await p.keyboard.press('Escape')
      await p.waitForFunction(
        () => document.querySelector('[data-testid="pdp-custom-quote-panel"]') === null
      )

      const buyBoxText = (await p.locator('#pdp-buy-box').textContent()) ?? ''
      assert.equal(/Direct Concierge Channels/i.test(buyBoxText), false)
      assert.equal(buyBoxText.includes('iMessage / SMS'), false)
      assert.equal(buyBoxText.includes('IG @custom365d'), false)
      assert.equal(buyBoxText.includes('Email Studio'), false)

      // Item 258: 4-step process strip lives inside the "How to Start" pill panel on C1+C3 custom PDP
      await p.locator('[data-custom-pdp-pill="how-to-start"]').click()
      const processStrip = p.locator('main [data-testid="pdp-custom-process-strip"]')
      await processStrip.waitFor({ state: 'visible' })
      const processText = (await processStrip.textContent()) ?? ''
      assert.ok(processText.includes('4 Simple Steps to Your Custom Piece'))
      assert.equal(processText.includes('HOW CUSTOM ORDERS WORK'), false)
      assert.ok(processText.includes('01') && processText.includes('Sketch'))
      assert.equal(processText.includes('2D Sketch'), false)
      assert.ok(processText.includes('02') && processText.includes('3D CAD'))
      assert.ok(processText.includes('03') && processText.includes('Crafting'))
      assert.ok(processText.includes('04') && processText.includes('Insured Ship'))

      const guideLink = processStrip.locator('[data-testid="pdp-custom-process-guide-link"]')
      assert.equal((await guideLink.textContent())?.trim(), 'Full Guide →')
      assert.equal(await guideLink.getAttribute('href'), '/custom-jewelry-process')

      // Desktop: all 4 steps sit on a single horizontal row
      const desktopStepYs = await processStrip.locator('ol > li').evaluateAll((els) =>
        els.map((el) => Math.round(el.getBoundingClientRect().top))
      )
      assert.equal(desktopStepYs.length, 4)
      assert.ok(
        Math.max(...desktopStepYs) - Math.min(...desktopStepYs) <= 2,
        `Desktop 4-step strip must stay single-row, got tops: ${desktopStepYs.join(',')}`
      )

      const bodyTextCustom = (await p.locator('main').textContent()) ?? ''
      for (const phrase of forbiddenCopy) {
        assert.equal(
          bodyTextCustom.includes(phrase),
          false,
          `High-custom PDP must not render "${phrase}"`
        )
      }

      // 3. Mobile 360px & 390px: zero horizontal overflow and clean responsive stack
      for (const width of [360, 390]) {
        await p.setViewportSize({ width, height: 844 })
        const metrics = await p.evaluate(() => {
          const strip = document.querySelector('[data-testid="pdp-custom-process-strip"]')
          const items = Array.from(
            document.querySelectorAll('[data-testid="pdp-custom-process-steps"] > li')
          ).map((el) => {
            const r = el.getBoundingClientRect()
            return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right) }
          })
          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            stripRight: strip ? Math.round(strip.getBoundingClientRect().right) : 0,
            items,
          }
        })
        assert.ok(
          metrics.scrollWidth <= metrics.innerWidth,
          `Viewport ${width}px must have zero horizontal overflow (scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth})`
        )
        assert.ok(
          metrics.stripRight <= metrics.innerWidth,
          `Process strip must not clip outside ${width}px viewport`
        )
        assert.equal(metrics.items.length, 4)
      }
    } finally {
      await p.setViewportSize({ width: 1280, height: 900 })
    }
  })
})
