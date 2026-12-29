import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  deriveWhatsHotMicroTag,
  formatWhatsHotTabLabel,
  resolveWhatsHotPriceDisplay,
  resolveWhatsHotViewAllHref,
} from '../src/lib/whats-hot.ts'

describe('Item 159: Unified Pure-White Editorial Homepage Showcase helpers & invariants', () => {
  it('cleans hot-tag and collection display labels cleanly while preserving Medusa slugs', () => {
    assert.equal(formatWhatsHotTabLabel('New Arrival 2026!!'), 'New Arrival 2026')
    assert.equal(formatWhatsHotTabLabel('For HER'), 'For HER')
    assert.equal(formatWhatsHotTabLabel('under $500'), 'Under $500')
    assert.equal(formatWhatsHotTabLabel('3D Twine'), '3D Twine')
    assert.equal(formatWhatsHotTabLabel('  Flash Drop!!! '), 'Flash Drop')
    assert.equal(formatWhatsHotTabLabel('   '), '')
  })

  it('derives truthful micro-tags across Fresh Drops, What\'s Hot, and Collections', () => {
    // Flash sale with real discount % -> rose-red FLASH -51%
    const flashCard = deriveWhatsHotMicroTag(
      {
        isFlashSale: true,
        sale: { active: true, label: null, endsAt: null, remaining: 10, isLive: false },
        discountPercent: 51,
        requiresQuote: false,
        isReadyToShip: false,
        badge: 'Flash -51%',
        primaryTag: null,
      },
      { key: 'under-500', label: 'under $500' }
    )
    assert.deepEqual(flashCard, { label: 'FLASH -51%', tone: 'flash' })

    // Active sale with custom label & no discount %
    const liveOfferCard = deriveWhatsHotMicroTag(
      {
        isFlashSale: false,
        sale: { active: true, label: 'Holiday Drop', endsAt: null, remaining: 5, isLive: false },
        discountPercent: null,
        requiresQuote: false,
        isReadyToShip: false,
        badge: null,
        primaryTag: null,
      },
      { key: 'new-arrival-2026', label: 'New Arrival 2026!!' }
    )
    assert.deepEqual(liveOfferCard, { label: 'HOLIDAY DROP', tone: 'flash' })

    // Quote cards already show Custom Quote below the title.
    const bespokeCard = deriveWhatsHotMicroTag(
      {
        isFlashSale: false,
        sale: null,
        discountPercent: null,
        requiresQuote: true,
        isReadyToShip: false,
        badge: null,
        primaryTag: null,
      },
      null,
      'NEW ARRIVAL'
    )
    assert.equal(bespokeCard, null)

    // Standard priced item across Fresh Drops, What's Hot tabs, and Collection tabs
    const baseStandard = {
      isFlashSale: false,
      sale: null,
      discountPercent: null,
      requiresQuote: false,
      isReadyToShip: false,
      badge: null,
      primaryTag: null,
    }
    assert.deepEqual(
      deriveWhatsHotMicroTag(baseStandard, null, 'NEW ARRIVAL'),
      { label: 'NEW ARRIVAL', tone: 'muted' }
    )
    assert.deepEqual(
      deriveWhatsHotMicroTag(baseStandard, {
        key: 'new-arrival-2026',
        label: 'New Arrival 2026!!',
      }),
      { label: 'NEW ARRIVAL', tone: 'muted' }
    )
    assert.deepEqual(
      deriveWhatsHotMicroTag(baseStandard, { key: 'lady', label: 'For HER' }),
      { label: 'FOR HER', tone: 'muted' }
    )
    assert.deepEqual(
      deriveWhatsHotMicroTag(baseStandard, { key: 'under-500', label: 'under $500' }),
      { label: 'UNDER $500', tone: 'muted' }
    )
    assert.deepEqual(
      deriveWhatsHotMicroTag(baseStandard, { key: '3d-twine', label: '3D Twine' }),
      { label: '3D TWINE', tone: 'muted' }
    )
    assert.deepEqual(
      deriveWhatsHotMicroTag(baseStandard, { key: 'cursive', label: 'Cursive' }),
      { label: 'CURSIVE', tone: 'muted' }
    )
  })

  it('enforces strict pricing invariants: Custom Quote, Unavailable, $0.00, and sale strikethrough', () => {
    const quote = resolveWhatsHotPriceDisplay({
      requiresQuote: true,
      price: '100.00',
      compareAtPrice: null,
      currencyCode: 'USD',
      hasFromPrefix: true,
      isFlashSale: false,
      sale: null,
    })
    assert.deepEqual(quote, {
      kind: 'custom_quote',
      primaryText: 'Custom Quote',
      compareAtText: null,
      isSale: false,
    })

    const unavailable = resolveWhatsHotPriceDisplay({
      requiresQuote: false,
      price: null,
      compareAtPrice: null,
      currencyCode: 'USD',
      hasFromPrefix: false,
      isFlashSale: false,
      sale: null,
    })
    assert.deepEqual(unavailable, {
      kind: 'unavailable',
      primaryText: 'Unavailable',
      compareAtText: null,
      isSale: false,
    })
    assert.notEqual(unavailable.primaryText, 'Custom Quote')

    const zeroPrice = resolveWhatsHotPriceDisplay({
      requiresQuote: false,
      price: '0',
      compareAtPrice: null,
      currencyCode: 'USD',
      hasFromPrefix: false,
      isFlashSale: false,
      sale: null,
    })
    assert.deepEqual(zeroPrice, {
      kind: 'priced',
      primaryText: '$0.00',
      compareAtText: null,
      isSale: false,
    })

    const salePrice = resolveWhatsHotPriceDisplay({
      requiresQuote: false,
      price: '290.00',
      compareAtPrice: '590.00',
      currencyCode: 'USD',
      hasFromPrefix: true,
      isFlashSale: true,
      sale: { active: true, label: null, endsAt: null, remaining: 10, isLive: false },
    })
    assert.deepEqual(salePrice, {
      kind: 'priced',
      primaryText: 'From $290.00',
      compareAtText: '$590.00',
      isSale: true,
    })

    const noDiscount = resolveWhatsHotPriceDisplay({
      requiresQuote: false,
      price: '390.00',
      compareAtPrice: '390.00',
      currencyCode: 'USD',
      hasFromPrefix: true,
      isFlashSale: false,
      sale: null,
    })
    assert.deepEqual(noDiscount, {
      kind: 'priced',
      primaryText: 'From $390.00',
      compareAtText: null,
      isSale: false,
    })
  })

  it('resolves View All href cleanly for Fresh Drops, What\'s Hot tags, and Collections', () => {
    assert.equal(
      resolveWhatsHotViewAllHref(null, '/shop?feed=fresh'),
      '/shop?feed=fresh'
    )
    assert.equal(
      resolveWhatsHotViewAllHref(
        { key: 'new-arrival-2026', moreHref: '/shop?tag=new-arrival-2026&sort=date' },
        '/shop',
        'tag'
      ),
      '/shop?tag=new-arrival-2026&sort=date'
    )
    assert.equal(
      resolveWhatsHotViewAllHref({ key: 'lady', moreHref: '' }, '/shop', 'tag'),
      '/shop?tag=lady&sort=date'
    )
    assert.equal(
      resolveWhatsHotViewAllHref(
        { key: '3d-twine', moreHref: '' },
        '/shop',
        'collection'
      ),
      '/shop?collection=3d-twine&sort=date'
    )
  })

  it('enforces unified pure-white canvas, shared 1:1 square card, zero backdrop-blur, hover redline, and Customer Says mojibake guard across all 4 sections', () => {
    const webRoot = path.resolve(import.meta.dirname, '..')
    const read = (relPath: string) => readFileSync(path.join(webRoot, relPath), 'utf8')
    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')

    const headerSrc = read('src/components/storefront/EditorialSectionHeader.tsx')
    const edgeNavSrc = read('src/components/storefront/EditorialCarouselEdgeNav.tsx')
    const tabRailSrc = read('src/components/storefront/EditorialTabRail.tsx')
    const cardSrc = read('src/components/storefront/EditorialShowcaseCard.tsx')
    const shelfSrc = read('src/components/storefront/ProductShelfCarousel.tsx')
    const whatsHotSrc = read('src/components/storefront/WhatsHotShowcase.tsx')
    const reviewsSrc = read('src/components/storefront/VerifiedReviewsGallery.tsx')
    const reviewsHelperSrc = read('src/lib/customer-says.ts')
    const helperSrc = read('src/lib/whats-hot.ts')
    const homePageSrc = read('src/app/page.tsx')

    const cleanHeader = stripComments(headerSrc)
    const cleanEdgeNav = stripComments(edgeNavSrc)
    const cleanTabRail = stripComments(tabRailSrc)
    const cleanCard = stripComments(cardSrc)
    const cleanShelf = stripComments(shelfSrc)
    const cleanWhatsHot = stripComments(whatsHotSrc)
    const cleanReviews = stripComments(reviewsSrc)
    const cleanReviewsHelper = stripComments(reviewsHelperSrc)
    const cleanHome = stripComments(homePageSrc)

    // 1. CANVAS REDLINE: All 4 sections share pure-white bg-white canvas — NO full-bleed tinted section bands!
    assert.match(
      cleanWhatsHot,
      /<section[\s\S]*?data-home-unified-section="whats-hot"[\s\S]*?className="w-full bg-white border-t border-\[#ECE9E2\] py-10 sm:py-14"/
    )
    assert.doesNotMatch(
      cleanWhatsHot,
      /<section[^>]*bg-\[#F7F6F3\]/,
      'What\'s Hot outer section must NEVER use bg-[#F7F6F3] — must be pure white bg-white'
    )
    assert.match(
      cleanShelf,
      /<section[\s\S]*?data-home-unified-section=\{sectionKey\}[\s\S]*?w-full bg-white py-10 sm:py-14/
    )
    assert.match(
      cleanReviews,
      /<section[\s\S]*?data-home-unified-section="customer-says"[\s\S]*?className="w-full bg-white border-t border-\[#ECE9E2\] py-10 sm:py-14"/
    )
    assert.doesNotMatch(
      cleanReviews,
      /bg-\[#f8f9fa\]/i,
      'Customer Says must use pure white bg-white canvas, not #f8f9fa'
    )
    assert.doesNotMatch(
      cleanHome,
      /bg-\[#f8f9fa\]/i,
      'ReviewsSkeleton on homepage must match pure white bg-white canvas'
    )

    // 2. Shared EditorialSectionHeader (View All only, zero nav buttons) + shared
    //    EditorialCarouselEdgeNav flanking all 4 card rails
    assert.ok(cleanShelf.includes('<EditorialSectionHeader'))
    assert.ok(cleanWhatsHot.includes('<EditorialSectionHeader'))
    assert.ok(cleanReviews.includes('<EditorialSectionHeader'))
    assert.equal(cleanHeader.includes('centerSlot'), false)
    assert.equal(cleanWhatsHot.includes('centerSlot'), false)
    assert.ok(cleanHeader.includes("viewAllLabel = 'View All'"))
    assert.equal(cleanHeader.includes('<button'), false)
    assert.equal(cleanHeader.includes('data-editorial-prev'), false)
    assert.equal(cleanHeader.includes('data-editorial-next'), false)
    assert.ok(cleanEdgeNav.includes('h-10 w-10 rounded-full bg-white text-[#111111] border border-[#E5E2DC]'))
    assert.ok(cleanEdgeNav.includes('hidden md:flex'))
    assert.ok(cleanEdgeNav.includes('event.stopPropagation()'))
    assert.ok(cleanShelf.includes('<EditorialCarouselEdgeNav'))
    assert.ok(cleanWhatsHot.includes('<EditorialCarouselEdgeNav'))
    assert.ok(cleanReviews.includes('<EditorialCarouselEdgeNav'))
    assert.doesNotMatch(cleanShelf, /View More/)
    assert.doesNotMatch(cleanReviews, /View More/)

    // 3. Exact eyebrows & titles wired on homepage (Item 1026 replaced Fresh Drops with HomepageStoriesSection)
    assert.equal(cleanHome.includes('sectionKey="fresh-drops"'), false)
    assert.equal(cleanHome.includes('eyebrow="JUST LANDED"'), false)
    assert.equal(cleanHome.includes('title="Fresh Drops"'), false)
    assert.ok(cleanHome.includes('<HomepageStoriesSection'))
    assert.ok(cleanHome.includes('<WhatsHotShowcase'))
    assert.ok(cleanWhatsHot.includes('eyebrow="FEATURED SELECTION"'))
    assert.ok(cleanHome.includes('sectionKey="collections"'))
    assert.ok(cleanHome.includes('eyebrow="SIGNATURE STYLES"'))
    assert.ok(cleanHome.includes('title="Collections"'))
    assert.ok(cleanReviews.includes('eyebrow="VERIFIED CLIENTS"'))
    assert.ok(cleanReviews.includes('title="Customer Says"'))

    // 4. Shared 1:1 square EditorialShowcaseCard across Fresh Drops, What's Hot, and Collections
    assert.ok(cleanShelf.includes('<EditorialShowcaseCard'))
    assert.ok(cleanWhatsHot.includes('<EditorialShowcaseCard'))
    assert.ok(cleanCard.includes('aspect-square'))
    assert.equal(cleanCard.includes('aspect-[4/5]'), false)
    assert.ok(cleanCard.includes('object-cover object-center'))
    assert.ok(cleanCard.includes('lg:w-[calc((100%-54px)/4)]'))
    assert.ok(cleanCard.includes('lg:gap-[18px]'))

    // 5. Item 161: Unified two-row EditorialTabRail shared by BOTH What's Hot and Collections
    //    (standalone second row below EditorialSectionHeader, single-row horizontal scroll, zero wrapping)
    for (const [label, src] of [
      ['WhatsHotShowcase.tsx', cleanWhatsHot],
      ['ProductShelfCarousel.tsx', cleanShelf],
    ] as const) {
      const headerIdx = src.indexOf('<EditorialSectionHeader')
      const railIdx = src.indexOf('<EditorialTabRail')
      assert.ok(headerIdx >= 0, `${label} must render EditorialSectionHeader`)
      assert.ok(railIdx > headerIdx, `${label} must render EditorialTabRail on a second row after EditorialSectionHeader`)
      assert.equal(src.includes('md:flex-wrap'), false)
    }
    assert.ok(
      cleanTabRail.includes('bg-[#F7F6F3] border border-[#ECE9E2] rounded-full p-1'),
      'EditorialTabRail must use solid warm-stone #F7F6F3 track with #ECE9E2 hairline'
    )
    assert.ok(cleanTabRail.includes('inline-flex'))
    assert.ok(cleanTabRail.includes('flex-nowrap'))
    assert.ok(cleanTabRail.includes('max-w-full'))
    assert.ok(cleanTabRail.includes('overflow-x-auto'))
    assert.ok(cleanTabRail.includes('no-scrollbar'))
    assert.ok(cleanTabRail.includes('bg-[#111111] text-white font-medium'))
    assert.ok(cleanTabRail.includes('text-[#525252]'))
    assert.ok(cleanTabRail.includes('hover:text-[#111111]'))
    assert.ok(cleanTabRail.includes('whitespace-nowrap shrink-0'))
    assert.equal(cleanTabRail.includes('flex-wrap'), false)

    // 6. STYLE REDLINE: Strictly solid surfaces — ZERO backdrop-blur / glassmorphism
    for (const [label, src] of [
      ['EditorialSectionHeader.tsx', cleanHeader],
      ['EditorialCarouselEdgeNav.tsx', cleanEdgeNav],
      ['EditorialTabRail.tsx', cleanTabRail],
      ['EditorialShowcaseCard.tsx', cleanCard],
      ['ProductShelfCarousel.tsx', cleanShelf],
      ['WhatsHotShowcase.tsx', cleanWhatsHot],
      ['VerifiedReviewsGallery.tsx', cleanReviews],
    ] as const) {
      assert.doesNotMatch(
        src,
        /backdrop-blur|backdrop-filter/i,
        `${label} must use solid surfaces only — zero backdrop-blur`
      )
    }

    // 7. Item 156 hover redline on shared EditorialShowcaseCard
    assert.doesNotMatch(
      cleanCard,
      /group-hover:opacity-0/,
      'EditorialShowcaseCard must never fade out base image with group-hover:opacity-0'
    )
    assert.doesNotMatch(
      cleanCard,
      /md:opacity-0/,
      'EditorialShowcaseCard must never fade out base image with md:opacity-0'
    )
    assert.ok(cleanCard.includes('opacity-100'))
    assert.ok(cleanCard.includes('img.complete') && cleanCard.includes('img.naturalWidth > 0'))
    assert.ok(cleanCard.includes('onLoad='))
    assert.ok(cleanCard.includes('onError='))
    assert.ok(cleanCard.includes('data-hover-image="true"'))
    assert.ok(cleanCard.includes('md:group-hover:scale-[1.03]'))

    // 8. Item 161: Customer Says Proposal A 4-column framed white cards + 1:1 buyer media
    //    + viewport video autoplay + honest stars/unrated fallback + solid split lightbox
    assert.ok(cleanReviews.includes('data-customer-says-variant="proposal-a"'))
    assert.ok(cleanReviews.includes('lg:w-[calc((100%-60px)/4)]'))
    assert.ok(cleanReviews.includes('lg:gap-5'))
    assert.ok(
      cleanReviews.includes('rounded-[14px] bg-white border border-[#ECE9E2] p-4')
    )
    assert.ok(cleanReviews.includes('hover:border-[#D9D4CA] hover:-translate-y-0.5'))
    assert.ok(cleanReviews.includes('aspect-square'))
    assert.ok(cleanReviews.includes('rounded-[10px]'))
    assert.ok(cleanReviews.includes('<SafeMediaImage'))
    assert.ok(cleanReviews.includes('IntersectionObserver'))
    assert.ok(cleanReviews.includes('playsInline'))
    assert.ok(cleanReviews.includes('bg-[#111111] text-white'))
    assert.ok(cleanReviews.includes('text-[#B6955A]'))
    assert.ok(cleanReviews.includes('text-[#E5E2DB]'))
    assert.ok(cleanReviewsHelper.includes('VERIFIED CLIENT'))
    assert.ok(cleanReviews.includes("data-review-rating={hasStars ? String(filledCount) : 'unrated'}"))
    assert.ok(cleanReviews.includes('line-clamp-3'))
    assert.equal(cleanReviews.includes('&ldquo;'), false)
    assert.ok(cleanReviews.includes('viewAllHref="/customer-says"'))
    assert.ok(cleanReviewsHelper.includes('\\?{3,}'))
    assert.ok(cleanReviewsHelper.includes('\\uFFFD'))
    // Solid lightbox scrim (bg-black/80, zero backdrop-blur) + close button + Radix Dialog Esc/overlay dismissal
    assert.ok(cleanReviews.includes('Dialog.Root'))
    assert.ok(cleanReviews.includes('bg-black/80'))
    assert.ok(cleanReviews.includes('data-review-lightbox="true"'))
    assert.ok(cleanReviews.includes('data-review-lightbox-close="true"'))
    assert.equal(cleanReviews.includes('<Drawer'), false)

    // 9. Zero /account/api/auth/session probes
    for (const [label, src] of [
      ['EditorialSectionHeader.tsx', headerSrc],
      ['EditorialCarouselEdgeNav.tsx', edgeNavSrc],
      ['EditorialTabRail.tsx', tabRailSrc],
      ['EditorialShowcaseCard.tsx', cardSrc],
      ['ProductShelfCarousel.tsx', shelfSrc],
      ['WhatsHotShowcase.tsx', whatsHotSrc],
      ['VerifiedReviewsGallery.tsx', reviewsSrc],
      ['whats-hot.ts', helperSrc],
    ] as const) {
      assert.equal(
        src.includes('/account/api/auth/session'),
        false,
        `${label} must NEVER probe /account/api/auth/session`
      )
    }
  })
})
