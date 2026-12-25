import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  HOT_STORY_VIDEO_ORDER,
  HOT_STORY_VIDEOS,
  HOT_VIDEOS,
  HOT_VIDEOS_BY_ID,
  computeOptimisticFavoritesCount,
  distributeCatalogMasonryColumns,
  filterVisibleSubcategories,
  isHighCustomRootCategory,
  resolveHighCustomCardSocialStats,
  resolveHighCustomCardSubtitle,
  resolveHotColumnCount,
} from '../src/content/pages/hot.ts'
import type { CategoryNode } from '../src/lib/catalog-api.ts'
import type { CatalogProductCard } from '../src/lib/storefront-api.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const EXPECTED_MEDIA_PREFIX = 'https://img.3654u.top/c365/site-assets/hot/v1/'

function makeMockProduct(overrides: Partial<CatalogProductCard> = {}): CatalogProductCard {
  return {
    id: 'prod_1',
    handle: 'iced-pendant',
    title: 'Iced Custom Pendant',
    subtitle: null,
    href: '/product/iced-pendant',
    image: 'https://img.3654u.top/c365/test.jpg',
    hoverImage: null,
    cover_video_url: null,
    video: null,
    video_url: null,
    video_width: null,
    video_height: null,
    price: null,
    compareAtPrice: null,
    currencyCode: 'USD',
    hasFromPrefix: false,
    requiresQuote: true,
    customPricing: null,
    isReadyToShip: false,
    inStock: true,
    discountPercent: null,
    badge: null,
    primaryTag: null,
    sale: null,
    ratingAvg: null,
    reviewCount: 0,
    favoritesCount: 0,
    isFlashSale: false,
    flashEndTs: null,
    flashRemaining: null,
    flashSold: null,
    isSemiCustom: false,
    ...overrides,
  }
}

describe('Item 553: /product-category/high-custom Hot 53-card rail & For You view', () => {
  it('ships all 53 unique studio videos in curated flat order with zero collection folding', () => {
    assert.equal(HOT_VIDEOS.length, 53)
    assert.equal(HOT_STORY_VIDEO_ORDER.length, 53)
    assert.equal(HOT_STORY_VIDEOS.length, 53)

    const uniqueOrderIds = new Set(HOT_STORY_VIDEO_ORDER)
    assert.equal(uniqueOrderIds.size, 53, 'HOT_STORY_VIDEO_ORDER must have 53 unique IDs')

    const uniqueFeedIds = new Set(HOT_STORY_VIDEOS.map((item) => item.id))
    assert.equal(uniqueFeedIds.size, 53, 'HOT_STORY_VIDEOS must have 53 unique videos')

    assert.deepEqual(
      HOT_STORY_VIDEOS.slice(0, 16).map((item) => item.id),
      [...Array.from({ length: 14 }, (_, index) => `hot-${40 + index}`), 'hot-32', 'hot-38']
    )

    for (const item of HOT_VIDEOS) {
      assert.ok(uniqueFeedIds.has(item.id), `Missing ${item.id} in HOT_STORY_VIDEOS`)
      assert.equal(HOT_VIDEOS_BY_ID[item.id]?.id, item.id)
      assert.ok(
        item.shortTitle.trim().length > 0 && item.shortTitle.trim().length <= 28,
        `shortTitle for ${item.id} should be concise (got "${item.shortTitle}")`
      )
      assert.ok(
        item.videoUrl.startsWith(EXPECTED_MEDIA_PREFIX) &&
          item.videoUrl.endsWith('.mp4'),
        `Invalid videoUrl for ${item.id}: ${item.videoUrl}`
      )
      assert.ok(
        item.posterUrl.startsWith(EXPECTED_MEDIA_PREFIX) &&
          item.posterUrl.endsWith('.webp'),
        `Invalid posterUrl for ${item.id}: ${item.posterUrl}`
      )
      assert.ok(!item.videoUrl.includes('data:'), 'Must not inline base64 videos')
      assert.ok(!item.posterUrl.includes('data:'), 'Must not inline base64 posters')
    }
  })

  it('strictly scopes the Hot rail view to /product-category/high-custom root only', () => {
    assert.equal(isHighCustomRootCategory(['high-custom'], 'high-custom'), true)
    assert.equal(isHighCustomRootCategory(['HIGH-CUSTOM'], 'high-custom'), true)
    assert.equal(isHighCustomRootCategory(['high-custom', 'pendant'], 'pendant'), false)
    assert.equal(isHighCustomRootCategory(['high-custom', 'chain'], 'chain'), false)
    assert.equal(isHighCustomRootCategory(['ready-to-ship'], 'ready-to-ship'), false)
    assert.equal(isHighCustomRootCategory([], 'high-custom'), false)
  })

  it('filters visible subcategories, resolves card subtitles, and balances masonry columns', () => {
    const subcats: CategoryNode[] = [
      { id: 'c1', handle: 'pendant', name: 'Pendants', description: null, count: 42, parentId: 'hc', pathSegments: ['high-custom', 'pendant'], href: '/product-category/high-custom/pendant', children: [] },
      { id: 'c2', handle: 'empty', name: 'Empty', description: null, count: 0, parentId: 'hc', pathSegments: ['high-custom', 'empty'], href: '/product-category/high-custom/empty', children: [] },
      { id: 'c3', handle: 'chain', name: 'Chains', description: null, count: null, parentId: 'hc', pathSegments: ['high-custom', 'chain'], href: '/product-category/high-custom/chain', children: [] },
    ]
    assert.deepEqual(
      filterVisibleSubcategories(subcats).map((c) => c.handle),
      ['pendant', 'chain']
    )

    assert.equal(resolveHighCustomCardSubtitle(makeMockProduct({ requiresQuote: true })), 'Custom Quote')
    assert.equal(
      resolveHighCustomCardSubtitle(
        makeMockProduct({
          requiresQuote: true,
          customPricing: {
            pricing_mode: 'custom_quote',
            currency_code: 'usd',
            deposit_cents: 10000,
            estimated_total_min_cents: null,
            estimated_total_max_cents: null,
            estimated_price_note: null,
            self_serve_deposit_enabled: true,
          },
        })
      ),
      'Start with $100 deposit'
    )
    assert.equal(
      resolveHighCustomCardSubtitle(
        makeMockProduct({
          requiresQuote: true,
          customPricing: {
            pricing_mode: 'custom_quote',
            currency_code: 'usd',
            deposit_cents: 5000,
            estimated_total_min_cents: 120000,
            estimated_total_max_cents: 180000,
            estimated_price_note: null,
            self_serve_deposit_enabled: true,
          },
        })
      ),
      'Est. $1,200 – $1,800 · $50 deposit to start'
    )
    assert.equal(
      resolveHighCustomCardSubtitle(
        makeMockProduct({
          requiresQuote: true,
          customPricing: {
            pricing_mode: 'custom_quote',
            currency_code: 'usd',
            deposit_cents: null,
            estimated_total_min_cents: null,
            estimated_total_max_cents: null,
            estimated_price_note: null,
            self_serve_deposit_enabled: false,
          },
        })
      ),
      'Custom Quote · Made to order'
    )
    assert.equal(
      resolveHighCustomCardSubtitle(
        makeMockProduct({ requiresQuote: false, price: '490', hasFromPrefix: true })
      ),
      'From $490'
    )
    assert.equal(
      resolveHighCustomCardSubtitle(
        makeMockProduct({ requiresQuote: false, price: '599.50', hasFromPrefix: false })
      ),
      '$599.50'
    )

    assert.equal(resolveHotColumnCount(390), 2)
    assert.equal(resolveHotColumnCount(768), 3)
    assert.equal(resolveHotColumnCount(1024), 4)

    const sampleProducts = Array.from({ length: 12 }, (_, idx) =>
      makeMockProduct({
        id: `prod_${idx}`,
        handle: `piece-${idx}`,
        video_width: idx % 2 === 0 ? 720 : 1000,
        video_height: idx % 2 === 0 ? 1280 : 1000,
      })
    )
    const buckets = distributeCatalogMasonryColumns(sampleProducts, 4, 280, false)
    assert.equal(buckets.length, 4)
    assert.equal(buckets.flat().length, 12)

    // Social stats parity with WaterfallProductCard (favorites_count, rating_avg, review_count, zero-value hiding, ±1 wishlist)
    assert.deepEqual(
      resolveHighCustomCardSocialStats({
        favoritesCount: 283,
        ratingAvg: null,
        reviewCount: 0,
      }),
      {
        favoritesCount: 283,
        showFavorites: true,
        ratingAvg: null,
        reviewCount: 0,
        showRating: false,
        showReviewCountOnly: false,
      }
    )
    assert.deepEqual(
      resolveHighCustomCardSocialStats({
        favoritesCount: 114,
        ratingAvg: 4.94,
        reviewCount: 12,
      }),
      {
        favoritesCount: 114,
        showFavorites: true,
        ratingAvg: 4.9,
        reviewCount: 12,
        showRating: true,
        showReviewCountOnly: false,
      }
    )
    assert.deepEqual(
      resolveHighCustomCardSocialStats({
        favoritesCount: 0,
        ratingAvg: null,
        reviewCount: 3,
      }),
      {
        favoritesCount: 0,
        showFavorites: false,
        ratingAvg: null,
        reviewCount: 3,
        showRating: false,
        showReviewCountOnly: true,
      }
    )
    assert.deepEqual(
      resolveHighCustomCardSocialStats({
        favoritesCount: 0,
        ratingAvg: null,
        reviewCount: 0,
      }),
      {
        favoritesCount: 0,
        showFavorites: false,
        ratingAvg: null,
        reviewCount: 0,
        showRating: false,
        showReviewCountOnly: false,
      }
    )
    assert.equal(computeOptimisticFavoritesCount(283, true), 284)
    assert.equal(computeOptimisticFavoritesCount(284, false), 283)
    assert.equal(computeOptimisticFavoritesCount(0, true), 1)
    assert.equal(computeOptimisticFavoritesCount(0, false), 0)
  })

  it('renders flat 53-card rail without collection grouping, sequential single-video player, and preserves performance & UI redlines', () => {
    // Must NOT ship standalone /hot route
    assert.equal(
      existsSync(path.join(WEB_ROOT, 'src/app/hot/page.tsx')),
      false,
      'Standalone /hot route must not exist'
    )

    // Item 548 liveConfig branch must appear BEFORE HighCustomHotCatalogView in category page
    const categoryPageSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/product-category/[...slug]/page.tsx'),
      'utf8'
    )
    const rendererIdx = categoryPageSrc.indexOf('<CategoryPageRenderer')
    const hotViewIdx = categoryPageSrc.indexOf('<HighCustomHotCatalogView')
    assert.ok(rendererIdx > 0 && hotViewIdx > rendererIdx)

    const filesToAudit = [
      'src/app/product-category/[...slug]/page.tsx',
      'src/content/pages/hot.ts',
      'src/components/hot/HotIcons.tsx',
      'src/components/hot/HotStoryPlayer.tsx',
      'src/components/hot/HighCustomHotStoriesRail.tsx',
      'src/components/hot/HighCustomProductCard.tsx',
      'src/components/hot/HighCustomHotCatalogView.tsx',
      'src/components/hot/hot-stories.css',
    ]

    for (const rel of filesToAudit) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${rel} must never use backdrop-blur or backdrop-filter`
      )
      // hot-44 describes the design process in a non-rendered production note.
      const auditedSource =
        rel === 'src/content/pages/hot.ts'
          ? src.replace(`"note": ${JSON.stringify(HOT_VIDEOS_BY_ID['hot-44']?.note)}`, '')
          : src
      assert.equal(
        /AI concept/i.test(auditedSource),
        false,
        `${rel} must never mention AI concept imagery`
      )
    }

    // Rail renders HOT_STORY_VIDEOS directly (no HOT_STORIES collection grouping, lazy posters after first 8, no multi-segment card bars)
    const hotContentSrc = readFileSync(
      path.join(WEB_ROOT, 'src/content/pages/hot.ts'),
      'utf8'
    )
    assert.equal(hotContentSrc.includes('HOT_STORIES'), false)
    assert.equal(hotContentSrc.includes('HotStoryCollection'), false)

    const railSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/hot/HighCustomHotStoriesRail.tsx'),
      'utf8'
    )
    assert.match(railSrc, /videos\s*=\s*HOT_STORY_VIDEOS/)
    assert.match(railSrc, /videos\.map/)
    assert.match(railSrc, /if\s*\(videos\.length\s*===\s*0\)\s*\{\s*return null\s*\}/)
    assert.equal(railSrc.includes('HOT_STORIES'), false)
    assert.equal(railSrc.includes('hc-bars'), false)
    assert.match(railSrc, /EAGER_POSTER_COUNT\s*=\s*8/)
    assert.match(railSrc, /loading=\{index < EAGER_POSTER_COUNT \? 'eager' : 'lazy'\}/)
    assert.match(railSrc, /hc-seen/)
    assert.match(railSrc, /hc-story-title/)

    // CSS clamps card title to 2 lines cleanly
    const cssSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/hot/hot-stories.css'),
      'utf8'
    )
    assert.match(cssSrc, /\.hc-story-title[\s\S]*-webkit-line-clamp:\s*2/)

    // Fullscreen player: single-video sequential playback, single progress bar, ref-driven --hc-progress,
    // immediate src release on switch/unmount, stall recovery, Design concept + Contact us upward menu
    const playerSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/hot/HotStoryPlayer.tsx'),
      'utf8'
    )
    assert.equal(playerSrc.includes('HotStoryCollection'), false)
    assert.equal(playerSrc.includes('slideIndex'), false)
    assert.match(playerSrc, /videos:\s*readonly HotStoryVideoItem\[\]/)
    assert.match(playerSrc, /activeIndex:\s*number/)
    assert.match(playerSrc, /releaseStoryVideoElement\(el\)/)
    assert.match(playerSrc, /video\.removeAttribute\('src'\)/)
    assert.match(playerSrc, /data-testid="hot-story-player-title"/)
    assert.match(playerSrc, /\{currentItem\.name\}/)
    assert.match(playerSrc, /ContactChannelMenuPanel/)
    assert.match(playerSrc, /data-testid="hot-story-contact-trigger"/)
    assert.match(playerSrc, /<span>Contact us<\/span>/)
    assert.match(playerSrc, /<span className="hc-story-label">Design concept<\/span>/)
    assert.equal(playerSrc.includes('365D4U Studio'), false)
    assert.match(playerSrc, /--hc-progress/)
    assert.equal(playerSrc.includes('setProgress('), false)
    assert.match(playerSrc, /NotAllowedError/)
    assert.match(playerSrc, /onWaiting/)
    assert.match(playerSrc, /onStalled/)
    assert.match(playerSrc, /placement="top"/)
    assert.match(playerSrc, /notifyContactMenuOpened/)
    assert.equal(playerSrc.includes('resolveStorySlideCta'), false)

    // Opening fullscreen Story player must suspend background For You waterfall videos
    const catalogViewSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/hot/HighCustomHotCatalogView.tsx'),
      'utf8'
    )
    assert.match(catalogViewSrc, /<WaterfallVideoProvider suspended=\{storyOpen\}>/)

    // HighCustomProductCard must reuse shared custom_pricing deposit display, Request a quote pill,
    // and WaterfallProductCard-aligned favorites & rating/review indicators with live ±1 wishlist sync
    const cardSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/hot/HighCustomProductCard.tsx'),
      'utf8'
    )
    assert.match(cardSrc, /resolveCustomProductPricingDisplay/)
    assert.match(cardSrc, /data-custom-pricing-kind=/)
    assert.match(cardSrc, /card_secondary_label/)
    assert.match(cardSrc, /openFloatingContactWidget/)
    assert.match(cardSrc, /resolveHighCustomCardSocialStats/)
    assert.match(cardSrc, /computeOptimisticFavoritesCount/)
    assert.match(cardSrc, /data-card-favorites="true"/)
    assert.match(cardSrc, /data-testid="card-favorites-count"/)
    assert.match(cardSrc, /data-testid="card-reviews-count"/)
    assert.match(cardSrc, /formatFavoritesCount/)
    assert.match(cardSrc, /formatFavoritesAriaLabel/)
    assert.match(cardSrc, /setFavoritesCount\(resolvedCount\)/)
    assert.match(cardSrc, /setFavoritesCount\(previousCount\)/)

    // UI components must not leak technical R2/CDN jargon or render Instagram icon next to Hot heading
    for (const uiRel of [
      'src/components/hot/HotIcons.tsx',
      'src/components/hot/HotStoryPlayer.tsx',
      'src/components/hot/HighCustomHotStoriesRail.tsx',
      'src/components/hot/HighCustomProductCard.tsx',
      'src/components/hot/HighCustomHotCatalogView.tsx',
    ]) {
      const src = readFileSync(path.join(WEB_ROOT, uiRel), 'utf8')
      assert.equal(/\bR2\b|\bCDN\b/.test(src), false, `${uiRel} must not expose R2/CDN copy`)
      assert.equal(/HotInstagramIcon|hc-hot-grad/.test(src), false, `${uiRel} must not include removed Instagram icon`)
    }
  })
})
