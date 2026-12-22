import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import {
  fetchStoreReviews,
  fetchStoreReviewsDetailed,
  type PublicStoreReview,
} from '../src/lib/catalog-api.ts'
import * as customerSays from '../src/lib/customer-says.ts'
import {
  formatRelativeReviewDate,
  formatReviewMetaLine,
  formatReviewSourcePlatformLabel,
  normalizeReviewSourcePlatform,
  REVIEW_SOURCE_PLATFORM_LABELS,
  type ReviewSourcePlatform,
} from '../src/lib/customer-says.ts'
import * as pdpReviewsQa from '../src/lib/pdp-reviews-qa.ts'
import * as responsiveImages from '../src/lib/responsive-images.ts'
import {
  fetchHomeReviews,
  projectHomeReviews,
  type VerifiedReviewItem,
} from '../src/lib/storefront-api.ts'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const WEB_ROOT = resolve(__dirname, '..')

const TEST_ENV: Record<string, string> = {
  MEDUSA_BACKEND_URL: 'https://api.365d4u.com',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item358',
}

function loadTsxModule<T>(
  relPath: string,
  mocks: Record<string, unknown> = {}
): T {
  const source = readFileSync(join(WEB_ROOT, relPath), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  })
  const mod = { exports: {} as T }
  const req = (spec: string) => {
    if (spec === 'react') return React
    if (spec === '@/lib/responsive-images') return responsiveImages
    if (spec === '@/components/storefront/DeferredVideo') {
      return loadTsxModule('src/components/storefront/DeferredVideo.tsx')
    }
    if (spec in mocks) return mocks[spec]
    throw new Error(`Unexpected import ${spec} in ${relPath}`)
  }
  new Function('require', 'module', 'exports', 'React', outputText)(
    req,
    mod,
    mod.exports,
    React
  )
  return mod.exports
}

const lucideStub = new Proxy(
  {},
  {
    get: (_target, prop) => (props: Record<string, unknown>) =>
      React.createElement('svg', { 'data-icon': String(prop), ...props }),
  }
)

const nextLinkStub = {
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: Record<string, unknown>) =>
    React.createElement(
      'a',
      { href: String(href), ...rest },
      children as React.ReactNode
    ),
}

const nextNavigationStub = {
  useRouter: () => ({
    push: () => {},
    replace: () => {},
    refresh: () => {},
  }),
}

const safeMediaImageStub = {
  SafeMediaImage: ({
    src,
    alt,
    className,
  }: {
    src?: string
    alt?: string
    className?: string
  }) => React.createElement('img', { src: src ?? '', alt: alt ?? '', className }),
}

const radixDialogStub = {
  Root: ({ children }: { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
  Portal: ({ children }: { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
  Overlay: () => null,
  Content: () => null,
  Title: () => null,
  Description: () => null,
  Close: ({ children }: { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
}

const feedbackSessionStub = {
  invalidateFeedbackSessionCache: () => {},
  probeFeedbackSession: async () => ({ status: 'unauthenticated' as const }),
  readFeedbackSessionSnapshot: () => ({ status: 'unknown' as const }),
  subscribeSessionChangesWithCache: () => () => {},
}

const pdpModalsStub = {
  AskQuestionModal: () => null,
  ObsidianStars: ({ rating }: { rating: number }) =>
    React.createElement('div', { 'data-stars': rating }),
  SolidMediaLightbox: () => null,
  WriteStoreReviewModal: () => null,
}

describe('Item 358 Web Addendum: source_platform whitelist normalization & Style A meta formatter', () => {
  it('maps all 8 controlled platforms (trim + case-insensitive) to exact Style A labels', () => {
    const expected: ReadonlyArray<[ReviewSourcePlatform, string]> = [
      ['instagram', 'from Instagram'],
      ['whatsapp', 'from WhatsApp'],
      ['imessage', 'from iMessage'],
      ['facebook', 'from Facebook'],
      ['tiktok', 'from TikTok'],
      ['trustpilot', 'from Trustpilot'],
      ['google', 'from Google'],
      ['email', 'from Email'],
    ]

    assert.equal(Object.keys(REVIEW_SOURCE_PLATFORM_LABELS).length, 8)

    for (const [key, label] of expected) {
      assert.equal(normalizeReviewSourcePlatform(key), key)
      assert.equal(normalizeReviewSourcePlatform(key.toUpperCase()), key)
      assert.equal(normalizeReviewSourcePlatform(`  ${key} \t\n`), key)
      assert.equal(formatReviewSourcePlatformLabel(key), label)
      assert.equal(formatReviewSourcePlatformLabel(`  ${key.toUpperCase()}  `), label)
    }

    assert.equal(formatReviewSourcePlatformLabel('iMessage'), 'from iMessage')
    assert.equal(formatReviewSourcePlatformLabel('WhatsApp'), 'from WhatsApp')
    assert.equal(formatReviewSourcePlatformLabel('TikTok'), 'from TikTok')
  })

  it('rejects missing, empty, website, unknown, non-string, prototype keys, and injection strings as null', () => {
    const rejected: unknown[] = [
      undefined,
      null,
      '',
      '   ',
      '\t\n',
      'website',
      'WEBSITE',
      '  website  ',
      'web',
      'storefront',
      'twitter',
      'x',
      'sms',
      'yelp',
      'reddit',
      'from Instagram',
      'instagram.com',
      '__proto__',
      'constructor',
      'toString',
      'valueOf',
      'hasOwnProperty',
      '<script>alert(1)</script>',
      'instagram; DROP TABLE reviews;--',
      'instagram\nfrom Google',
      'instagram · from Google',
      123,
      true,
      false,
      ['instagram'],
      { platform: 'instagram' },
    ]

    for (const bad of rejected) {
      assert.equal(
        normalizeReviewSourcePlatform(bad),
        null,
        `expected normalizeReviewSourcePlatform(${JSON.stringify(bad)}) to be null`
      )
      assert.equal(
        formatReviewSourcePlatformLabel(bad),
        null,
        `expected formatReviewSourcePlatformLabel(${JSON.stringify(bad)}) to be null`
      )
    }
  })

  it('formats Style A inline meta copy cleanly with and without date/source_platform', () => {
    assert.equal(
      formatReviewMetaLine('Dec 21, 2026', 'instagram'),
      'Dec 21, 2026 · from Instagram'
    )
    assert.equal(
      formatReviewMetaLine('Dec 21, 2026', '  IMESSAGE '),
      'Dec 21, 2026 · from iMessage'
    )
    assert.equal(formatReviewMetaLine('', 'instagram'), 'from Instagram')
    assert.equal(formatReviewMetaLine(null, 'whatsapp'), 'from WhatsApp')
    assert.equal(formatReviewMetaLine(undefined, 'trustpilot'), 'from Trustpilot')
    assert.equal(formatReviewMetaLine('Dec 21, 2026', null), 'Dec 21, 2026')
    assert.equal(formatReviewMetaLine('Dec 21, 2026', undefined), 'Dec 21, 2026')
    assert.equal(formatReviewMetaLine('Dec 21, 2026', 'website'), 'Dec 21, 2026')
    assert.equal(
      formatReviewMetaLine('Dec 21, 2026', '<script>alert(1)</script>'),
      'Dec 21, 2026'
    )
    assert.equal(formatReviewMetaLine('', null), '')
    assert.equal(formatReviewMetaLine(null, 'website'), '')
  })
})

describe('Item 358 Web Addendum: catalog-api & storefront-api source_platform projection', () => {
  it('whitelist-projects source_platform in fetchStoreReviewsDetailed & fetchStoreReviews and omits absent/invalid values', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          reviews: [
            {
              id: 'rev-ig',
              reviewer_name: 'Marcus T.',
              reviewer_email: 'private@example.com',
              ip_address: '10.0.0.1',
              rating: 5,
              title: 'Iced Pendant',
              content: 'Passed diamond tester right out of the box.',
              review_date: '2026-12-21 10:00:00',
              source_platform: '  Instagram ',
              media: [],
              helpful_count: 3,
            },
            {
              id: 'rev-imsg',
              reviewer_name: 'Elena K.',
              rating: 5,
              content: 'Super responsive concierge over text.',
              review_date: '2026-12-20 08:30:00',
              source_platform: 'iMessage',
              media: [],
            },
            {
              id: 'rev-website',
              reviewer_name: 'Devon R.',
              rating: 4,
              content: 'Clean finish and solid clasp.',
              review_date: '2026-12-19 09:00:00',
              source_platform: 'website',
              media: [],
            },
            {
              id: 'rev-legacy',
              reviewer_name: 'Legacy Buyer',
              rating: 5,
              content: 'Classic review with no source_platform column.',
              review_date: '2026-12-18 12:00:00',
              media: [],
            },
            {
              id: 'rev-bad',
              reviewer_name: 'Injection Test',
              rating: 5,
              content: 'Valid content with invalid platform string.',
              review_date: '2026-12-17 12:00:00',
              source_platform: '<img src=x onerror=alert(1)>',
              media: [],
            },
          ],
          total: 5,
          current_page: 1,
          max_pages: 1,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )

    const detailed = await fetchStoreReviewsDetailed(
      { page: 1, perPage: 12 },
      { env: TEST_ENV, fetchImpl: mockFetch }
    )
    assert.equal(detailed.ok, true)
    assert.equal(detailed.page.reviews.length, 5)

    const [ig, imsg, website, legacy, bad] = detailed.page.reviews
    assert.equal(ig.sourcePlatform, 'instagram')
    assert.equal('reviewer_email' in ig, false)
    assert.equal('ip_address' in ig, false)

    assert.equal(imsg.sourcePlatform, 'imessage')

    assert.equal(website.sourcePlatform, undefined)
    assert.equal('sourcePlatform' in website, false)

    assert.equal(legacy.sourcePlatform, undefined)
    assert.equal('sourcePlatform' in legacy, false)

    assert.equal(bad.sourcePlatform, undefined)
    assert.equal('sourcePlatform' in bad, false)

    const simplePage = await fetchStoreReviews(
      { page: 1, perPage: 12 },
      { env: TEST_ENV, fetchImpl: mockFetch }
    )
    assert.equal(simplePage.reviews[0]?.sourcePlatform, 'instagram')
    assert.equal(simplePage.reviews[3]?.sourcePlatform, undefined)
  })

  it('whitelist-projects source_platform in projectHomeReviews & fetchHomeReviews and omits absent/invalid values', async () => {
    const rawPayload = {
      reviews: [
        {
          id: 'home-ig',
          reviewer_name: 'Jayden S.',
          rating: 5,
          title: 'Heavy Shine',
          content: 'Custom cuban hits crazy in sunlight.',
          review_date: '2026-12-20 12:00:00',
          source_platform: 'INSTAGRAM',
          media: [
            { type: 'image', url: 'https://img.3654u.top/judgeme/home-ig.jpg' },
          ],
        },
        {
          id: 'home-wa',
          reviewer_name: 'Chloe M.',
          rating: 5,
          content: 'Fast CAD revisions and insured delivery.',
          review_date: '2026-12-19 12:00:00',
          source_platform: ' whatsapp ',
          media: [
            { type: 'image', url: 'https://img.3654u.top/judgeme/home-wa.jpg' },
          ],
        },
        {
          id: 'home-website',
          reviewer_name: 'Alex B.',
          rating: 5,
          content: 'Website review should render no source label.',
          review_date: '2026-12-18 12:00:00',
          source_platform: 'website',
          media: [
            { type: 'image', url: 'https://img.3654u.top/judgeme/home-web.jpg' },
          ],
        },
        {
          id: 'home-legacy',
          reviewer_name: 'Nora V.',
          rating: 4,
          content: 'Legacy homepage review without source_platform.',
          review_date: '2026-12-17 12:00:00',
          media: [
            { type: 'image', url: 'https://img.3654u.top/judgeme/home-leg.jpg' },
          ],
        },
        {
          id: 'home-bad',
          reviewer_name: 'Proto Test',
          rating: 5,
          content: 'Invalid prototype platform value must be stripped.',
          review_date: '2026-12-16 12:00:00',
          source_platform: 'constructor',
          media: [
            { type: 'image', url: 'https://img.3654u.top/judgeme/home-bad.jpg' },
          ],
        },
      ],
    }

    const projected = projectHomeReviews(rawPayload)
    assert.equal(projected.length, 5)
    const byId = new Map(projected.map((r) => [r.id, r]))

    assert.equal(byId.get('home-ig')?.sourcePlatform, 'instagram')
    assert.equal(byId.get('home-wa')?.sourcePlatform, 'whatsapp')
    assert.equal(byId.get('home-website')?.sourcePlatform, undefined)
    assert.equal('sourcePlatform' in (byId.get('home-website') ?? {}), false)
    assert.equal(byId.get('home-legacy')?.sourcePlatform, undefined)
    assert.equal('sourcePlatform' in (byId.get('home-legacy') ?? {}), false)
    assert.equal(byId.get('home-bad')?.sourcePlatform, undefined)
    assert.equal('sourcePlatform' in (byId.get('home-bad') ?? {}), false)

    const fetched = await fetchHomeReviews({
      env: TEST_ENV,
      fetchImpl: async () =>
        new Response(JSON.stringify(rawPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    })
    assert.equal(fetched.find((r) => r.id === 'home-ig')?.sourcePlatform, 'instagram')
    assert.equal(fetched.find((r) => r.id === 'home-legacy')?.sourcePlatform, undefined)
  })
})

describe('Item 358 Web Addendum: Style A rendering on /customer-says, Homepage Verified Reviews & PDP', () => {
  function extractMetaLines(html: string): string[] {
    const matches: string[] = []
    const regex = /data-review-meta-line="true"[^>]*>([^<]*)<\/span>/g
    let m: RegExpExecArray | null
    while ((m = regex.exec(html)) !== null) {
      matches.push(m[1])
    }
    return matches
  }

  it('renders Style A inline meta on CustomerReviewsClient (/customer-says) and stays 100% unchanged when absent', () => {
    const { CustomerReviewsClient } = loadTsxModule<{
      CustomerReviewsClient: React.ComponentType<{
        pageData: {
          reviews: PublicStoreReview[]
          total: number
          currentPage: number
          maxPages: number
        }
        activeRating: number | null
        activeSort: 'date_desc' | 'rating_desc' | 'rating_asc'
      }>
    }>('src/components/reviews/CustomerReviewsClient.tsx', {
      'next/link': nextLinkStub,
      'next/navigation': nextNavigationStub,
      'lucide-react': lucideStub,
      '@/components/storefront/SafeMediaImage': safeMediaImageStub,
      '@/components/pdp/ProductReviewsQaModals': pdpModalsStub,
      '@/lib/customer-says': customerSays,
      '@/lib/feedback-auth-session': feedbackSessionStub,
      '@/lib/pdp-reviews-qa': pdpReviewsQa,
    })

    const reviews: PublicStoreReview[] = [
      {
        id: 'cs-1',
        reviewerName: 'Marcus T.',
        rating: 5,
        title: null,
        content: 'Best custom pendant I own.',
        reviewDate: '2026-12-21 10:00:00',
        sourcePlatform: 'instagram',
        media: [],
        helpfulCount: 0,
      },
      {
        id: 'cs-2',
        reviewerName: 'Elena K.',
        rating: 5,
        title: null,
        content: 'Date-less WhatsApp review.',
        reviewDate: null,
        sourcePlatform: 'whatsapp',
        media: [],
        helpfulCount: 0,
      },
      {
        id: 'cs-3',
        reviewerName: 'Legacy Client',
        rating: 5,
        title: null,
        content: 'Review without source_platform.',
        reviewDate: '2026-12-21 10:00:00',
        media: [],
        helpfulCount: 0,
      },
      {
        id: 'cs-4',
        reviewerName: 'No Date No Platform',
        rating: 4,
        title: null,
        content: 'Neither date nor platform.',
        reviewDate: null,
        media: [],
        helpfulCount: 0,
      },
      {
        id: 'cs-5',
        reviewerName: 'Dirty Platform Guard',
        rating: 5,
        title: null,
        content: 'Unrecognized platform must not render.',
        reviewDate: '2026-12-21 10:00:00',
        sourcePlatform: '<script>alert(1)</script>' as unknown as ReviewSourcePlatform,
        media: [],
        helpfulCount: 0,
      },
    ]

    const html = renderToStaticMarkup(
      React.createElement(CustomerReviewsClient, {
        pageData: { reviews, total: reviews.length, currentPage: 1, maxPages: 1 },
        activeRating: null,
        activeSort: 'date_desc',
      })
    )

    const metaLines = extractMetaLines(html)
    assert.deepEqual(metaLines, [
      'Dec 21, 2026 · from Instagram',
      'from WhatsApp',
      'Dec 21, 2026',
      'Dec 21, 2026',
    ])
    assert.equal(html.includes('<script>'), false)
    assert.equal(html.includes('Dec 21, 2026 ·</'), false)
  })

  it('renders Style A inline meta on Homepage VerifiedReviewsGallery and stays 100% unchanged when absent', () => {
    const { VerifiedReviewsGallery } = loadTsxModule<{
      VerifiedReviewsGallery: React.ComponentType<{
        reviews: VerifiedReviewItem[]
      }>
    }>('src/components/storefront/VerifiedReviewsGallery.tsx', {
      '@radix-ui/react-dialog': radixDialogStub,
      'lucide-react': lucideStub,
      '@/lib/customer-says': customerSays,
      './EditorialCarouselEdgeNav': { EditorialCarouselEdgeNav: () => null },
      './EditorialSectionHeader': { EditorialSectionHeader: () => null },
      './SafeMediaImage': safeMediaImageStub,
    })

    const dateIso = '2026-12-10T10:00:00Z'
    const expectedRelDate = formatRelativeReviewDate(dateIso)
    assert.ok(expectedRelDate.length > 0)

    const reviews: VerifiedReviewItem[] = [
      {
        id: 'hp-1',
        reviewerName: 'Jayden S.',
        rating: 5,
        title: 'Clean Shine',
        content: 'Instagram buyer review.',
        reviewDate: dateIso,
        sourcePlatform: 'instagram',
        mediaType: 'image',
        mediaUrl: 'https://img.3654u.top/judgeme/1.jpg',
        previewImageUrl: 'https://img.3654u.top/judgeme/1.jpg',
      },
      {
        id: 'hp-2',
        reviewerName: 'Chloe M.',
        rating: 5,
        title: null,
        content: 'Date-less iMessage review.',
        reviewDate: null,
        sourcePlatform: 'imessage',
        mediaType: 'none',
        mediaUrl: '',
        previewImageUrl: null,
      },
      {
        id: 'hp-3',
        reviewerName: 'Legacy Buyer',
        rating: 5,
        title: null,
        content: 'No source_platform set.',
        reviewDate: dateIso,
        mediaType: 'none',
        mediaUrl: '',
        previewImageUrl: null,
      },
      {
        id: 'hp-4',
        reviewerName: 'Minimal Buyer',
        rating: null,
        title: null,
        content: 'No date and no source_platform.',
        reviewDate: null,
        mediaType: 'none',
        mediaUrl: '',
        previewImageUrl: null,
      },
    ]

    const html = renderToStaticMarkup(
      React.createElement(VerifiedReviewsGallery, { reviews })
    )

    const metaLines = extractMetaLines(html)
    assert.deepEqual(metaLines, [
      `${expectedRelDate} · from Instagram`,
      'from iMessage',
      expectedRelDate,
    ])
    assert.equal(html.includes(`${expectedRelDate} ·</`), false)
  })

  it('renders Style A inline meta on PDP store review cards (ProductDiscussionClient) and wires CustomProductCommunityClient with zero backdrop-blur', () => {
    const { ProductDiscussionClient } = loadTsxModule<{
      ProductDiscussionClient: React.ComponentType<{
        productId: string
        productHandle: string
        initialPage: {
          threads: []
          total: number
          currentPage: number
          maxPages: number
        }
        initialStoreReviews: {
          reviews: PublicStoreReview[]
          total: number
          currentPage: number
          maxPages: number
        }
      }>
    }>('src/components/pdp/ProductDiscussionClient.tsx', {
      'next/link': nextLinkStub,
      'next/navigation': nextNavigationStub,
      'lucide-react': lucideStub,
      '@/components/storefront/SafeMediaImage': safeMediaImageStub,
      '@/components/pdp/ProductReviewsQaModals': pdpModalsStub,
      '@/lib/customer-says': customerSays,
      '@/lib/feedback-auth-session': feedbackSessionStub,
      '@/lib/pdp-reviews-qa': pdpReviewsQa,
      '@/lib/tracking': { navigateRespectingPrivacyBoundary: () => {} },
    })

    const pdpReviews: PublicStoreReview[] = [
      {
        id: 'pdp-1',
        reviewerName: 'Marcus T.',
        rating: 5,
        title: null,
        content: 'Super clean prong work.',
        reviewDate: '2026-12-21 10:00:00',
        sourcePlatform: 'instagram',
        media: [],
        helpfulCount: 0,
      },
      {
        id: 'pdp-2',
        reviewerName: 'Tasha L.',
        rating: 5,
        title: null,
        content: 'Found them on TikTok and ordered right away.',
        reviewDate: null,
        sourcePlatform: 'tiktok',
        media: [],
        helpfulCount: 0,
      },
      {
        id: 'pdp-3',
        reviewerName: 'Legacy PDP Client',
        rating: 5,
        title: null,
        content: 'Review with no source_platform.',
        reviewDate: '2026-12-21 10:00:00',
        media: [],
        helpfulCount: 0,
      },
    ]

    const html = renderToStaticMarkup(
      React.createElement(ProductDiscussionClient, {
        productId: 'prod_1',
        productHandle: 'cuban-chain',
        initialPage: { threads: [], total: 0, currentPage: 1, maxPages: 0 },
        initialStoreReviews: {
          reviews: pdpReviews,
          total: pdpReviews.length,
          currentPage: 1,
          maxPages: 1,
        },
      })
    )

    const metaLines = extractMetaLines(html)
    assert.deepEqual(metaLines, [
      'Dec 21, 2026 · from Instagram',
      'from TikTok',
      'Dec 21, 2026',
    ])

    // Verify CustomProductCommunityClient & all touched components wire formatReviewMetaLine and have zero backdrop-blur/backdrop-filter
    for (const relPath of [
      'src/components/reviews/CustomerReviewsClient.tsx',
      'src/components/storefront/VerifiedReviewsGallery.tsx',
      'src/components/pdp/ProductDiscussionClient.tsx',
      'src/components/pdp/CustomProductCommunityClient.tsx',
    ]) {
      const src = readFileSync(join(WEB_ROOT, relPath), 'utf8').replace(
        /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
        ''
      )
      assert.ok(
        src.includes('formatReviewMetaLine'),
        `${relPath} must use formatReviewMetaLine for Style A source_platform display`
      )
      assert.doesNotMatch(
        src,
        /backdrop-blur|backdrop-filter/i,
        `${relPath} must never use backdrop-blur or backdrop-filter`
      )
    }
  })
})
