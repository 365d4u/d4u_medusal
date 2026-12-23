import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  HOT_STORIES,
  HOT_VIDEOS,
  HOT_VIDEOS_BY_ID,
  distributeCatalogMasonryColumns,
  filterVisibleSubcategories,
  isHighCustomRootCategory,
  resolveHighCustomCardSubtitle,
  resolveHotColumnCount,
  resolveStorySlideCta,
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

describe('Item 553: /product-category/high-custom Hot Stories & For You view', () => {
  it('ships 9 curated Hot stories covering 100% of all 39 real R2 studio videos', () => {
    assert.equal(HOT_VIDEOS.length, 39)
    assert.equal(HOT_STORIES.length, 9)

    const coveredIds = new Set<string>()
    for (const story of HOT_STORIES) {
      assert.ok(story.slides.length >= 2, `Story ${story.id} must have >= 2 slides`)
      for (const slideId of story.slides) {
        const video = HOT_VIDEOS_BY_ID[slideId]
        assert.ok(video, `Story ${story.id} references unknown video ${slideId}`)
        coveredIds.add(slideId)
      }
    }

    assert.equal(
      coveredIds.size,
      39,
      '9 curated Hot stories must cover all 39 studio videos'
    )

    for (const item of HOT_VIDEOS) {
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

  it('strictly scopes the Hot Stories view to /product-category/high-custom root only', () => {
    assert.equal(isHighCustomRootCategory(['high-custom'], 'high-custom'), true)
    assert.equal(isHighCustomRootCategory(['HIGH-CUSTOM'], 'high-custom'), true)
    assert.equal(isHighCustomRootCategory(['high-custom', 'pendant'], 'pendant'), false)
    assert.equal(isHighCustomRootCategory(['high-custom', 'chain'], 'chain'), false)
    assert.equal(isHighCustomRootCategory(['ready-to-ship'], 'ready-to-ship'), false)
    assert.equal(isHighCustomRootCategory([], 'high-custom'), false)
  })

  it('filters visible subcategories, resolves card subtitles, balances masonry columns, and maps story CTAs', () => {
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

    const studioStory = HOT_STORIES.find((s) => s.id === 'studio-live')!
    const dropsStory = HOT_STORIES.find((s) => s.id === 'new-drops')!
    assert.deepEqual(resolveStorySlideCta(studioStory), {
      label: 'Start a Design',
      href: '/contact',
    })
    assert.deepEqual(resolveStorySlideCta(dropsStory), {
      label: 'Explore Nameplates',
      href: '/product-category/high-custom/pendant',
    })
  })

  it('preserves Item 548 CategoryPageRenderer precedence, full site chrome, and zero backdrop-blur redlines', () => {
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
      assert.equal(
        /AI concept/i.test(src),
        false,
        `${rel} must never mention AI concept imagery`
      )
    }

    // Story player bottom CTA must be a Contact us button opening shared ContactChannelMenuPanel upward
    // with Design concept label, ref-driven progress (no 60fps setProgress state), and stall recovery
    const playerSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/hot/HotStoryPlayer.tsx'),
      'utf8'
    )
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

    // HighCustomProductCard must reuse shared custom_pricing deposit display & Request a quote pill
    const cardSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/hot/HighCustomProductCard.tsx'),
      'utf8'
    )
    assert.match(cardSrc, /resolveCustomProductPricingDisplay/)
    assert.match(cardSrc, /data-custom-pricing-kind=/)
    assert.match(cardSrc, /card_secondary_label/)
    assert.match(cardSrc, /openFloatingContactWidget/)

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
