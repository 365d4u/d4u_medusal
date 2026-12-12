import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  filterDisplayableReviews,
  formatRelativeReviewDate,
  hasReviewMojibake,
  resolveReviewDisplayTitle,
  resolveReviewMediaKind,
  resolveReviewRatingDisplay,
} from '../src/lib/customer-says.ts'
import type { VerifiedReviewItem } from '../src/lib/storefront-api.ts'
import { formatWhatsHotTabLabel } from '../src/lib/whats-hot.ts'

describe('Item 161: Customer Says Proposal A review projection & honest rating invariants', () => {
  it('renders honest 1..5 star counts and never fabricates stars when rating is null or invalid', () => {
    assert.deepEqual(resolveReviewRatingDisplay(5), {
      hasStars: true,
      filledCount: 5,
      badgeText: 'VERIFIED CLIENT',
    })
    assert.deepEqual(resolveReviewRatingDisplay(4), {
      hasStars: true,
      filledCount: 4,
      badgeText: 'VERIFIED CLIENT',
    })
    assert.deepEqual(resolveReviewRatingDisplay(null), {
      hasStars: false,
      filledCount: 0,
      badgeText: 'VERIFIED CLIENT',
    })
    assert.deepEqual(resolveReviewRatingDisplay(0), {
      hasStars: false,
      filledCount: 0,
      badgeText: 'VERIFIED CLIENT',
    })
    assert.deepEqual(resolveReviewRatingDisplay(6), {
      hasStars: false,
      filledCount: 0,
      badgeText: 'VERIFIED CLIENT',
    })
  })

  it('resolves image, video, and graceful none media modes without broken empty frames', () => {
    assert.equal(
      resolveReviewMediaKind({
        mediaType: 'image',
        mediaUrl: 'https://img.3654u.top/judgeme/photo.jpg',
      }),
      'image'
    )
    assert.equal(
      resolveReviewMediaKind({
        mediaType: 'video',
        mediaUrl: 'https://img.3654u.top/judgeme/video.mp4',
      }),
      'video'
    )
    assert.equal(
      resolveReviewMediaKind({
        mediaType: 'none',
        mediaUrl: '',
      }),
      'none'
    )
    // Defensive: declared image with empty URL degrades cleanly to 'none'
    assert.equal(
      resolveReviewMediaKind({
        mediaType: 'image',
        mediaUrl: '   ',
      }),
      'none'
    )
  })

  it('filters WP mojibake & empty reviews, deduplicates redundant reviewer-name titles, and formats relative dates', () => {
    assert.equal(hasReviewMojibake('Awesome piece ????'), true)
    assert.equal(hasReviewMojibake('Broken \uFFFD glyph'), true)
    assert.equal(hasReviewMojibake('Does it pass diamond tester?'), false)

    const sampleReviews: VerifiedReviewItem[] = [
      {
        id: 'rev-1',
        reviewerName: 'John Pete',
        rating: 5,
        title: 'John Pete',
        content: 'I love the piece they made for me.',
        reviewDate: '2026-03-12T00:00:00Z',
        mediaType: 'image',
        mediaUrl: 'https://img.3654u.top/judgeme/1.jpg',
        previewImageUrl: 'https://img.3654u.top/judgeme/1.jpg',
      },
      {
        id: 'rev-2',
        reviewerName: 'Marcus T.',
        rating: null,
        title: 'Heavy weight shine',
        content: 'Passed diamond tester right out of the box.',
        reviewDate: '2026-08-12T00:00:00Z',
        mediaType: 'video',
        mediaUrl: 'https://img.3654u.top/judgeme/2.mp4',
        previewImageUrl: 'https://img.3654u.top/judgeme/2.jpg',
      },
      {
        id: 'rev-3',
        reviewerName: 'Corrupted',
        rating: 5,
        title: 'Great',
        content: 'Love it ????',
        reviewDate: '2026-10-01T00:00:00Z',
        mediaType: 'image',
        mediaUrl: 'https://img.3654u.top/judgeme/3.jpg',
        previewImageUrl: null,
      },
      {
        id: 'rev-4',
        reviewerName: 'Text Only',
        rating: 4,
        title: null,
        content: 'Fast insured delivery and clean setting.',
        reviewDate: '2026-12-11T00:00:00Z',
        mediaType: 'none',
        mediaUrl: '',
        previewImageUrl: null,
      },
    ]

    const filtered = filterDisplayableReviews(sampleReviews)
    assert.deepEqual(
      filtered.map((r) => r.id),
      ['rev-1', 'rev-2', 'rev-4']
    )

    assert.equal(resolveReviewDisplayTitle('John Pete', 'John Pete'), null)
    assert.equal(
      resolveReviewDisplayTitle('Heavy weight shine', 'Marcus T.'),
      'Heavy weight shine'
    )

    const fixedNow = Date.parse('2026-12-12T00:00:00Z')
    assert.equal(
      formatRelativeReviewDate('2026-12-11T00:00:00Z', fixedNow),
      '1 day ago'
    )
    assert.equal(
      formatRelativeReviewDate('2026-11-28T00:00:00Z', fixedNow),
      '14 days ago'
    )
    assert.equal(
      formatRelativeReviewDate('2026-08-12T00:00:00Z', fixedNow),
      '4 months ago'
    )
    assert.equal(
      formatRelativeReviewDate('2025-01-01T00:00:00Z', fixedNow),
      '1 year ago'
    )
  })
})

describe('Item 161: Unified two-row EditorialTabRail & Customer Says Proposal A structural contracts', () => {
  const webRoot = path.resolve(import.meta.dirname, '..')
  const readClean = (relPath: string) =>
    readFileSync(path.join(webRoot, relPath), 'utf8').replace(
      /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
      ''
    )

  it('keeps EditorialSectionHeader single-row and mounts shared EditorialTabRail on row 2 for both What\'s Hot and Collections', () => {
    const headerSrc = readClean('src/components/storefront/EditorialSectionHeader.tsx')
    const tabRailSrc = readClean('src/components/storefront/EditorialTabRail.tsx')
    const whatsHotSrc = readClean('src/components/storefront/WhatsHotShowcase.tsx')
    const shelfSrc = readClean('src/components/storefront/ProductShelfCarousel.tsx')

    // Header has no centerSlot so all 4 homepage sections have 100% identical row-1 geometry
    assert.equal(headerSrc.includes('centerSlot'), false)

    // Both What's Hot and Collections import and render the shared EditorialTabRail below header
    assert.ok(whatsHotSrc.includes("import { EditorialTabRail } from './EditorialTabRail'"))
    assert.ok(shelfSrc.includes("import { EditorialTabRail } from './EditorialTabRail'"))
    assert.ok(
      whatsHotSrc.indexOf('<EditorialTabRail') >
        whatsHotSrc.indexOf('<EditorialSectionHeader')
    )
    assert.ok(
      shelfSrc.indexOf('<EditorialTabRail') >
        shelfSrc.indexOf('<EditorialSectionHeader')
    )

    // Multi-tab scalability: 12 labels stay strictly single-row with horizontal scroll, zero wrapping
    const twelveLabels = Array.from({ length: 12 }, (_, idx) =>
      formatWhatsHotTabLabel(`Featured Drop ${idx + 1}!!`)
    )
    assert.equal(twelveLabels.length, 12)
    assert.equal(twelveLabels[0], 'Featured Drop 1')
    assert.ok(tabRailSrc.includes('bg-[#F7F6F3] border border-[#ECE9E2] rounded-full p-1'))
    assert.ok(tabRailSrc.includes('inline-flex flex-nowrap'))
    assert.ok(tabRailSrc.includes('max-w-full'))
    assert.ok(tabRailSrc.includes('overflow-x-auto no-scrollbar'))
    assert.ok(tabRailSrc.includes('whitespace-nowrap shrink-0'))
    assert.equal(tabRailSrc.includes('flex-wrap'), false)
    assert.doesNotMatch(tabRailSrc, /backdrop-blur|backdrop-filter/i)
  })

  it('verifies Customer Says Proposal A white card, 1:1 media, split lightbox, and zero backdrop-blur', () => {
    const reviewsSrc = readClean('src/components/storefront/VerifiedReviewsGallery.tsx')
    const homeSrc = readClean('src/app/page.tsx')

    // 4-column desktop white cards + 1:1 framed media + video badge + split lightbox
    assert.ok(reviewsSrc.includes('lg:w-[calc((100%-60px)/4)]'))
    assert.ok(reviewsSrc.includes('rounded-[14px] bg-white border border-[#ECE9E2] p-4'))
    assert.ok(reviewsSrc.includes('aspect-square w-full rounded-[10px] overflow-hidden bg-[#F7F6F3] relative'))
    assert.ok(reviewsSrc.includes('data-review-media-trigger="true"'))
    assert.ok(reviewsSrc.includes('data-review-video-badge="true"'))
    assert.ok(reviewsSrc.includes('data-review-lightbox="true"'))
    assert.ok(reviewsSrc.includes('data-review-lightbox-overlay="true"'))
    assert.ok(reviewsSrc.includes('bg-black/80'))
    assert.ok(reviewsSrc.includes('data-review-lightbox-close="true"'))
    assert.doesNotMatch(reviewsSrc, /backdrop-blur|backdrop-filter/i)

    // Homepage skeleton matches 4-column Proposal A white card with 1:1 media box
    assert.ok(homeSrc.includes('lg:grid-cols-4 gap-5'))
    assert.ok(homeSrc.includes('rounded-[14px] bg-white border border-[#ECE9E2] p-4'))
  })
})
