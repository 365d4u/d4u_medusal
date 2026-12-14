import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  fetchStoreReviewsDetailed,
  type PublicStoreReview,
} from '../src/lib/catalog-api.ts'
import {
  computeStoreReviewSummary,
  formatStoreReviewsTabCount,
  PDP_INTERACTION_TAB_EVENT,
  resolveInitialPdpInteractionTab,
  resolveSessionPrefill,
  selectCuratedStoreReviews,
  validateQaSubmission,
  validateStoreReviewSubmission,
} from '../src/lib/pdp-reviews-qa.ts'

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

describe('Item 203: Honest store review summary & curated selection helpers', () => {
  it('computes honest average rating from rated reviews only and never fabricates ratings when unrated', () => {
    const summary = computeStoreReviewSummary(
      [
        makeReview({ id: '1', rating: 5, media: [{ type: 'image', url: 'https://img.365d4u.com/a.jpg', previewUrl: null }] }),
        makeReview({ id: '2', rating: 5 }),
        makeReview({ id: '3', rating: 4, media: [{ type: 'video', url: 'https://img.365d4u.com/v.mp4', previewUrl: 'https://img.365d4u.com/p.jpg' }] }),
        makeReview({ id: '4', rating: null }),
        makeReview({ id: '5', rating: 1, content: 'Broken ??? mojibake' }),
      ],
      882
    )

    assert.equal(summary.totalCount, 882)
    assert.equal(summary.ratedSampleCount, 3)
    assert.equal(summary.averageRating, 4.7)
    assert.equal(summary.starCount, 5)
    assert.equal(summary.withMediaCount, 2)

    const unratedSummary = computeStoreReviewSummary(
      [makeReview({ id: 'u1', rating: null })],
      12
    )
    assert.equal(unratedSummary.totalCount, 12)
    assert.equal(unratedSummary.ratedSampleCount, 0)
    assert.equal(unratedSummary.averageRating, null)
    assert.equal(unratedSummary.starCount, 0)
  })

  it('filters curated reviews by All vs With Photos & Videos, skips mojibake, and caps at 6', () => {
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

    const allSix = selectCuratedStoreReviews(batch, 'all')
    assert.equal(allSix.length, 6)
    assert.deepEqual(
      allSix.map((r) => r.id),
      ['r1', 'r2', 'r4', 'r5', 'r6', 'r7']
    )

    const withMedia = selectCuratedStoreReviews(batch, 'with_media')
    assert.deepEqual(
      withMedia.map((r) => r.id),
      ['r1', 'r4']
    )
  })

  it('resolves default Reviews tab vs Q&A tab for pagination and #questions-discussion anchor', () => {
    assert.equal(resolveInitialPdpInteractionTab({}), 'reviews')
    assert.equal(resolveInitialPdpInteractionTab({ discussionPage: 1 }), 'reviews')
    assert.equal(resolveInitialPdpInteractionTab({ discussionPage: 2 }), 'qa')
    assert.equal(
      resolveInitialPdpInteractionTab({ hash: '#questions-discussion' }),
      'qa'
    )
    assert.equal(formatStoreReviewsTabCount(0), null)
    assert.equal(formatStoreReviewsTabCount(4612), '4,612')
  })

  it('extracts signed-in session prefill cleanly and returns null for guests', () => {
    assert.equal(resolveSessionPrefill(null), null)
    assert.equal(
      resolveSessionPrefill({ authenticated: false, customer: null }),
      null
    )
    assert.deepEqual(
      resolveSessionPrefill({
        authenticated: true,
        customer: {
          first_name: 'Marcus',
          last_name: 'Cole',
          email: 'marcus@example.com',
        },
      }),
      { name: 'Marcus Cole', email: 'marcus@example.com' }
    )
  })

  it('validates Q&A and store review modal submissions cleanly', () => {
    assert.ok(validateQaSubmission({ name: '', email: 'a@b.com', content: 'Hello' }))
    assert.ok(validateQaSubmission({ name: 'Alex', email: 'not-an-email', content: 'Hello' }))
    assert.ok(validateQaSubmission({ name: 'Alex', email: 'alex@example.com', content: 'Hi' }))
    assert.equal(
      validateQaSubmission({
        name: 'Alex',
        email: 'alex@example.com',
        content: 'Does this chain come in 22 inches?',
      }),
      null
    )

    assert.ok(
      validateStoreReviewSubmission({
        rating: 0,
        name: 'Alex',
        email: 'alex@example.com',
        content: 'Great craftsmanship!',
      })
    )
    assert.equal(
      validateStoreReviewSubmission({
        rating: 5,
        name: 'Alex',
        email: 'alex@example.com',
        content: 'Great craftsmanship!',
      }),
      null
    )
  })
})

describe('Item 203: fetchStoreReviewsDetailed contract & PDP structural guardrails', () => {
  it('returns explicit ok/degraded status and never leaks reviewer email fields', async () => {
    const okResult = await fetchStoreReviewsDetailed(
      { page: 1, perPage: 24, sortBy: 'date_desc' },
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              total: 882,
              current_page: 1,
              max_pages: 37,
              reviews: [
                {
                  id: 'rev_1',
                  reviewer_name: 'Waleska',
                  reviewer_email: 'private@example.com',
                  email: 'private@example.com',
                  rating: 5,
                  content: 'Amazing shine and fast insured shipping.',
                  review_date: '2026-09-23 03:16:13',
                  media: [
                    {
                      type: 'image',
                      url: 'https://img.365d4u.com/wp-content/uploads/review.jpg',
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          ),
      }
    )

    assert.equal(okResult.ok, true)
    assert.equal(okResult.page.total, 882)
    assert.equal(okResult.page.reviews.length, 1)
    assert.equal(okResult.page.reviews[0].reviewerName, 'Waleska')
    assert.equal(
      JSON.stringify(okResult.page.reviews[0]).includes('private@example.com'),
      false
    )

    const degraded = await fetchStoreReviewsDetailed(
      { page: 1, perPage: 24 },
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ message: 'Unavailable' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          }),
      }
    )
    assert.equal(degraded.ok, false)
    assert.equal(degraded.page.total, 0)
    assert.deepEqual(degraded.page.reviews, [])
  })

  it('enforces zero inline WordPress forms, zero backdrop-blur, honest store labels, and top anchor linkage', () => {
    const webRoot = path.resolve(import.meta.dirname, '..')
    const discussionSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductDiscussionClient.tsx'),
      'utf8'
    )
    const modalsSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductReviewsQaModals.tsx'),
      'utf8'
    )
    const deferredSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductDeferredSections.tsx'),
      'utf8'
    )
    const detailSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductDetailClient.tsx'),
      'utf8'
    )
    const pageSrc = readFileSync(
      path.join(webRoot, 'src/app/product/[handle]/page.tsx'),
      'utf8'
    )

    // 1. ZERO backdrop-blur in PDP Reviews/Q&A components and modals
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

    // 2. NO inline permanently-open <form> inside ProductDiscussionClient (forms live in modals only)
    assert.equal(
      discussionSrc.includes('<form'),
      false,
      'ProductDiscussionClient must NOT render a permanently open inline WordPress form'
    )
    assert.ok(discussionSrc.includes('<AskQuestionModal'))
    assert.ok(discussionSrc.includes('<WriteStoreReviewModal'))
    assert.ok(discussionSrc.includes('<SolidMediaLightbox'))

    // 3. Honest store-level labeling & links to /customer-says
    assert.ok(discussionSrc.includes('365D4U Verified Customer Reviews'))
    assert.ok(discussionSrc.includes('Verified 365D4U Store Reviews'))
    assert.ok(discussionSrc.includes('href="/customer-says"'))
    assert.ok(discussionSrc.includes('With Photos &amp; Videos'))

    // 4. Accessible solid modals (aria-modal="true", bg-black/60, bg-black/85)
    assert.ok(modalsSrc.includes('aria-modal="true"'))
    assert.ok(modalsSrc.includes('bg-black/60'))
    assert.ok(modalsSrc.includes('bg-black/85'))
    assert.ok(modalsSrc.includes('/shop/api/discussion'))
    assert.ok(modalsSrc.includes('/shop/api/reviews'))

    // 5. Top anchor tab linkage
    assert.equal(PDP_INTERACTION_TAB_EVENT, 'd4u:pdp-interaction-tab')
    assert.ok(detailSrc.includes('PDP_INTERACTION_TAB_EVENT'))
    assert.ok(discussionSrc.includes('PDP_INTERACTION_TAB_EVENT'))

    // 6. page.tsx keeps storeReviewsPromise deferred (never top-level awaited)
    assert.equal(pageSrc.includes('await fetchStoreReviews'), false)
    assert.ok(pageSrc.includes('const storeReviewsPromise = fetchStoreReviewsDetailed('))
    assert.ok(pageSrc.includes('storeReviewsPromise={storeReviewsPromise}'))
  })
})
