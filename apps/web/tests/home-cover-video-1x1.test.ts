import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { handleCatalogShelfQuery } from '../src/lib/catalog-shelf-bff.ts'
import * as customProductPricing from '../src/lib/custom-product-pricing.ts'
import * as floatingContactBus from '../src/lib/floating-contact-bus.ts'
import * as formatLib from '../src/lib/format.ts'
import * as mediaUrlLib from '../src/lib/media-url.ts'
import * as responsiveImagesLib from '../src/lib/responsive-images.ts'
import * as siteAssetsLib from '../src/lib/site-assets.ts'
import {
  fetchHomepageData,
  type CatalogProductCard,
} from '../src/lib/storefront-api.ts'
import * as waterfallLayoutLib from '../src/lib/waterfall-layout.ts'
import {
  buildWaterfallAspectKey,
  computeWaterfallAspectRatio,
  needsWaterfallAspectProbe,
  resolveProductCardStyle,
} from '../src/lib/waterfall-layout.ts'
import {
  computeVirtualMasonryLayout,
  reflowVirtualMasonryLayout,
} from '../src/lib/waterfall-virtualizer.ts'
import * as whatsHotLib from '../src/lib/whats-hot.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

const COVER_VIDEO_9X16 = 'https://img.365d4u.com/c365/medusa/fresh-drop-9x16-6s.mp4'
const POSTER_1X1 = 'https://img.365d4u.com/c365/medusa/fresh-drop-poster.jpg'
const HOVER_PHOTO = 'https://img.365d4u.com/c365/medusa/fresh-drop-hover.jpg'

const TEST_ENV: Record<string, string | undefined> = {
  NODE_ENV: 'production',
  MEDUSA_BACKEND_URL: 'https://api.365d4u.test',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_home_1x1',
}

function loadTsxModule<T extends Record<string, unknown>>(
  relPath: string,
  mocks: Record<string, unknown>
): T {
  const source = readFileSync(path.join(SRC_ROOT, relPath), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  })
  const mod = { exports: {} as T }
  new Function('require', 'module', 'exports', 'React', outputText)(
    (spec: string) => {
      if (spec in mocks) return mocks[spec]
      throw new Error(`Unexpected import ${spec} in ${relPath}`)
    },
    mod,
    mod.exports,
    React
  )
  return mod.exports
}

function loadStorefrontCardComponents() {
  const ObsidianPlaceholderMod = loadTsxModule<{
    ObsidianPlaceholder: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/ObsidianPlaceholder.tsx', {
    react: React,
    '@/lib/site-assets': siteAssetsLib,
  })

  const SafeMediaImageMod = loadTsxModule<{
    SafeMediaImage: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/SafeMediaImage.tsx', {
    react: React,
    '@/lib/media-url': mediaUrlLib,
    '@/lib/responsive-images': responsiveImagesLib,
    './ObsidianPlaceholder': ObsidianPlaceholderMod,
  })

  const CardCoverVideoMod = loadTsxModule<{
    CardCoverVideo: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/CardCoverVideo.tsx', {
    react: React,
    '@/lib/media-url': mediaUrlLib,
    '@/lib/responsive-images': responsiveImagesLib,
    '@/components/catalog/WaterfallVideoContext': {
      useWaterfallVideoCoordinator: () => null,
    },
    './SafeMediaImage': SafeMediaImageMod,
  })

  const commonCardMocks: Record<string, unknown> = {
    react: React,
    'next/link': {
      __esModule: true,
      default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) =>
        React.createElement('a', { href: String(href), ...rest }, children as React.ReactNode),
    },
    'lucide-react': {
      Heart: (props: Record<string, unknown>) => React.createElement('svg', props),
      MessageCircle: (props: Record<string, unknown>) => React.createElement('svg', props),
    },
    '@/lib/format': formatLib,
    '@/lib/media-url': mediaUrlLib,
    '@/lib/responsive-images': responsiveImagesLib,
    '@/lib/whats-hot': whatsHotLib,
    '@/lib/custom-product-pricing': customProductPricing,
    '@/lib/floating-contact-bus': floatingContactBus,
    '@/lib/waterfall-layout': waterfallLayoutLib,
    './CardCoverVideo': CardCoverVideoMod,
    '@/components/storefront/CardCoverVideo': CardCoverVideoMod,
    './ObsidianPlaceholder': ObsidianPlaceholderMod,
    '@/components/storefront/ObsidianPlaceholder': ObsidianPlaceholderMod,
    './SafeMediaImage': SafeMediaImageMod,
    './CardNavigationFeedback': { CardNavigationFeedback: () => null },
    '@/components/storefront/CardNavigationFeedback': {
      CardNavigationFeedback: () => null,
    },
    './useIntentPrefetch': {
      useIntentPrefetch: () => ({
        onHoverStart: () => {},
        onHoverEnd: () => {},
        onFocusPrefetch: () => {},
      }),
    },
    '@/components/storefront/useIntentPrefetch': {
      useIntentPrefetch: () => ({
        onHoverStart: () => {},
        onHoverEnd: () => {},
        onFocusPrefetch: () => {},
      }),
    },
    './WaterfallVideoContext': {
      useWaterfallVideoCoordinator: () => null,
    },
  }

  const EditorialShowcaseCardMod = loadTsxModule<{
    EditorialShowcaseCard: React.ComponentType<Record<string, unknown>>
    EditorialShowcaseCardSkeleton: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/EditorialShowcaseCard.tsx', commonCardMocks)

  const ProductCardMod = loadTsxModule<{
    ProductCard: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/ProductCard.tsx', commonCardMocks)

  const WaterfallProductCardMod = loadTsxModule<{
    WaterfallProductCard: React.ComponentType<Record<string, unknown>>
  }>('components/catalog/WaterfallProductCard.tsx', commonCardMocks)

  return {
    CardCoverVideo: CardCoverVideoMod.CardCoverVideo,
    EditorialShowcaseCard: EditorialShowcaseCardMod.EditorialShowcaseCard,
    EditorialShowcaseCardSkeleton:
      EditorialShowcaseCardMod.EditorialShowcaseCardSkeleton,
    ProductCard: ProductCardMod.ProductCard,
    WaterfallProductCard: WaterfallProductCardMod.WaterfallProductCard,
  }
}

function makeSampleCard(
  overrides: Partial<CatalogProductCard> = {}
): CatalogProductCard {
  return {
    id: 'prod_home_1x1_001',
    handle: 'iced-pendant-9x16',
    title: 'Iced Custom Pendant',
    subtitle: null,
    href: '/product/iced-pendant-9x16',
    image: POSTER_1X1,
    image_width: 1080,
    image_height: 1080,
    hoverImage: HOVER_PHOTO,
    cover_video_url: COVER_VIDEO_9X16,
    cover_video_width: 720,
    cover_video_height: 1280,
    video: null,
    video_url: null,
    video_width: null,
    video_height: null,
    price: '399.00',
    compareAtPrice: null,
    currencyCode: 'USD',
    hasFromPrefix: false,
    requiresQuote: false,
    customPricing: null,
    isReadyToShip: true,
    inStock: true,
    discountPercent: null,
    badge: null,
    primaryTag: null,
    sale: null,
    ratingAvg: 4.9,
    reviewCount: 18,
    favoritesCount: 42,
    isFlashSale: false,
    flashEndTs: null,
    flashRemaining: null,
    flashSold: null,
    isSemiCustom: false,
    ...overrides,
  }
}

function readCleanSource(relPath: string): string {
  return readFileSync(path.join(SRC_ROOT, relPath), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '')
}

describe('Homepage 1:1 cover video crop & Fresh Drops 9:16 dual-mode alignment', () => {
  const {
    CardCoverVideo,
    EditorialShowcaseCard,
    EditorialShowcaseCardSkeleton,
    ProductCard,
    WaterfallProductCard,
  } = loadStorefrontCardComponents()

  it('propagates cover_video_url end-to-end through fetchHomepageData and catalog-shelf BFF', async () => {
    const rawProduct = {
      id: 'prod_home_video_1',
      handle: 'cuban-9x16',
      title: 'Cuban Link 9:16 Cover',
      thumbnail: POSTER_1X1,
      cover_video_url: COVER_VIDEO_9X16,
      cover_video_width: 720,
      cover_video_height: 1280,
      video_url: null,
      currency_code: 'usd',
      from_price: '450.00',
      requires_quote: false,
      in_stock: true,
    }

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/store/product-categories')) {
        return Response.json({
          product_categories: [{ id: 'pcat_custom', handle: 'high-custom', name: 'Custom' }],
        })
      }
      if (url.includes('action=homepage_settings')) {
        return new Response(
          JSON.stringify({
            data: {
              hot_tags: [
                { id: 'tag_1', name: 'New Arrival', slug: 'new-arrival', count: 12 },
              ],
              collections: [{ id: 'col_1', name: 'Cuban', slug: 'cuban' }],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response(JSON.stringify({ products: [rawProduct], total: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const homepage = await fetchHomepageData({ env: TEST_ENV, fetchImpl: fakeFetch })
    assert.equal(homepage.liveSaleProducts[0]?.cover_video_url, COVER_VIDEO_9X16)
    assert.equal(homepage.liveSaleProducts[0]?.cover_video_width, 720)
    assert.equal(homepage.liveSaleProducts[0]?.cover_video_height, 1280)
    assert.equal(homepage.initialHotTagProducts[0]?.cover_video_url, COVER_VIDEO_9X16)
    assert.equal(homepage.initialCollectionProducts[0]?.cover_video_url, COVER_VIDEO_9X16)

    for (const query of ['kind=tag&key=new-arrival', 'kind=collection&key=cuban']) {
      const res = await handleCatalogShelfQuery(
        new Request(`https://www.365d4u.com/shop/api/catalog-shelf?${query}`),
        { env: TEST_ENV, fetchImpl: fakeFetch }
      )
      assert.equal(res.status, 200)
      const json = (await res.json()) as { products: CatalogProductCard[] }
      assert.equal(json.products[0]?.cover_video_url, COVER_VIDEO_9X16)
      assert.equal(json.products[0]?.cover_video_width, 720)
      assert.equal(json.products[0]?.cover_video_height, 1280)
    }
  })

  it('renders homepage EditorialShowcaseCard & skeleton with locked 1:1 aspect-square and object-cover object-center cover video', () => {
    const html = renderToStaticMarkup(
      React.createElement(EditorialShowcaseCard, {
        product: makeSampleCard(),
        sectionKey: 'fresh-drops',
        order: 0,
      })
    )

    // Media wrapper is strictly 1:1 square, never 4:5
    assert.ok(html.includes('aspect-square'))
    assert.equal(html.includes('aspect-[4/5]'), false)
    assert.equal(html.includes('backdrop-blur'), false)

    // Cover video & permanent poster underlay both render with object-cover object-center
    assert.ok(html.includes('data-has-cover-video="true"'))
    assert.ok(html.includes('data-cover-video="true"'))
    assert.ok(html.includes(`data-cover-video-url="${COVER_VIDEO_9X16}"`))
    assert.ok(html.includes('data-cover-video-poster="true"'))
    assert.match(
      html,
      /<img[^>]*data-cover-video-poster="true"[^>]*class="[^"]*h-full w-full object-cover object-center[^"]*"/
    )
    assert.match(
      html,
      /<video[^>]*data-cover-video="true"[^>]*class="[^"]*h-full w-full object-cover object-center[^"]*"/
    )
    assert.equal(html.includes('object-contain'), false)

    // Skeleton also stays 1:1 square
    const skeletonHtml = renderToStaticMarkup(
      React.createElement(EditorialShowcaseCardSkeleton, {})
    )
    assert.ok(skeletonHtml.includes('aspect-square'))
    assert.equal(skeletonHtml.includes('aspect-[4/5]'), false)

    // Photo-only editorial card also keeps 1:1 square + object-cover object-center
    const photoHtml = renderToStaticMarkup(
      React.createElement(EditorialShowcaseCard, {
        product: makeSampleCard({ cover_video_url: null }),
        sectionKey: 'collections',
        order: 1,
      })
    )
    assert.ok(photoHtml.includes('aspect-square'))
    assert.match(photoHtml, /<img[^>]*class="[^"]*object-cover object-center[^"]*"/)
  })

  it('enforces h-full w-full object-cover object-center in CardCoverVideo and strips conflicting fit/position classes', () => {
    const html = renderToStaticMarkup(
      React.createElement(CardCoverVideo, {
        productId: 'prod_sanitize',
        coverVideoUrl: COVER_VIDEO_9X16,
        posterUrl: POSTER_1X1,
        alt: 'Sanitized cover video',
        className: 'object-contain object-top backface-hidden rounded-[8px]',
      })
    )

    assert.match(
      html,
      /<img[^>]*data-cover-video-poster="true"[^>]*class="[^"]*block h-full w-full object-cover object-center opacity-100[^"]*"/
    )
    assert.match(
      html,
      /<video[^>]*data-cover-video="true"[^>]*class="[^"]*block h-full w-full object-cover object-center[^"]*rounded-\[8px\][^"]*"/
    )
    assert.equal(html.includes('object-contain'), false)
    assert.equal(html.includes('object-top'), false)
    assert.equal(html.includes('backface-hidden'), false)
  })

  it('locks fixed 1:1 / 4:5 / 3:4 grid & preset cards while preserving 9:16 natural waterfall adaptation (41f735b0)', () => {
    const nineBySixteenWithDims = makeSampleCard({
      id: 'prod_9x16_dims',
      cover_video_url: COVER_VIDEO_9X16,
      cover_video_width: 720,
      cover_video_height: 1280,
    })
    const nineBySixteenUnsized = makeSampleCard({
      id: 'prod_9x16_unsized',
      cover_video_url: COVER_VIDEO_9X16,
      cover_video_width: null,
      cover_video_height: null,
    })

    const measured = new Map<string, number>([
      [buildWaterfallAspectKey(nineBySixteenUnsized.id, COVER_VIDEO_9X16), 720 / 1280],
    ])

    // 1. Fixed 1:1 / 4:5 / 3:4 presets lock container aspect and never probe or stretch to 9:16
    for (const [override, expectedRatio, expectedCss] of [
      ['1:1', 1, '1 / 1'],
      ['4:5', 0.8, '4 / 5'],
      ['3:4', 0.75, '3 / 4'],
    ] as const) {
      assert.deepEqual(
        computeWaterfallAspectRatio(nineBySixteenWithDims, override, measured),
        { ratio: expectedRatio, cssAspectRatio: expectedCss }
      )
      assert.deepEqual(
        computeWaterfallAspectRatio(nineBySixteenUnsized, override, measured),
        { ratio: expectedRatio, cssAspectRatio: expectedCss }
      )
      assert.equal(needsWaterfallAspectProbe(nineBySixteenUnsized, undefined, override), false)
    }

    // Virtual masonry with fixed 1:1 override locks mediaHeightPx === colWidth even after reflow with 9:16 measured ratio
    const fixedLayout = computeVirtualMasonryLayout([nineBySixteenUnsized], {
      containerWidth: 1000,
      colCount: 4,
      gapPx: 20,
      metaHeightPx: 78,
      aspectOverride: '1:1',
    })
    assert.equal(fixedLayout.rects[0].aspect.ratio, 1)
    assert.equal(fixedLayout.rects[0].mediaHeightPx, Math.round(fixedLayout.colWidth))
    const fixedReflow = reflowVirtualMasonryLayout(
      fixedLayout,
      [nineBySixteenUnsized],
      measured
    )
    assert.strictEqual(fixedReflow, fixedLayout)

    // SSR WaterfallProductCard in fixed 1:1 mode renders 1 / 1 container + object-cover object-center
    const squareCardHtml = renderToStaticMarkup(
      React.createElement(WaterfallProductCard, {
        product: nineBySixteenWithDims,
        index: 0,
        cardStyle: resolveProductCardStyle({
          preset: 'compact_catalog',
          aspect_ratio: '1:1',
          media_behavior: { cover_video_mode: 'autoplay_in_view' },
        }),
      })
    )
    assert.ok(squareCardHtml.includes('data-waterfall-aspect-ratio="1"'))
    assert.ok(squareCardHtml.includes('aspect-ratio:1 / 1'))
    assert.ok(squareCardHtml.includes('object-cover object-center'))
    assert.ok(squareCardHtml.includes(`data-cover-video-url="${COVER_VIDEO_9X16}"`))

    // 2. Natural waterfall (Fresh Drops /shop?feed=fresh&sort=date) preserves full 9:16 adaptation
    assert.deepEqual(computeWaterfallAspectRatio(nineBySixteenWithDims, 'natural'), {
      ratio: 720 / 1280,
      cssAspectRatio: '720 / 1280',
    })
    assert.equal(needsWaterfallAspectProbe(nineBySixteenUnsized, undefined, 'natural'), true)
    assert.equal(
      computeWaterfallAspectRatio(nineBySixteenUnsized, 'natural', measured).ratio,
      0.5625
    )

    const naturalLayoutInitial = computeVirtualMasonryLayout([nineBySixteenUnsized], {
      containerWidth: 1000,
      colCount: 4,
      gapPx: 20,
      metaHeightPx: 78,
      aspectOverride: 'natural',
    })
    const naturalLayoutReflowed = reflowVirtualMasonryLayout(
      naturalLayoutInitial,
      [nineBySixteenUnsized],
      measured
    )
    assert.equal(naturalLayoutReflowed.rects[0].aspect.ratio, 0.5625)
    assert.equal(
      naturalLayoutReflowed.rects[0].mediaHeightPx,
      Math.round(naturalLayoutReflowed.colWidth / 0.5625)
    )

    const naturalCardHtml = renderToStaticMarkup(
      React.createElement(WaterfallProductCard, {
        product: nineBySixteenWithDims,
        index: 0,
        cardStyle: resolveProductCardStyle({ preset: 'atelier_default' }),
      })
    )
    assert.ok(naturalCardHtml.includes('data-waterfall-aspect-ratio="0.5625"'))
    assert.ok(naturalCardHtml.includes('aspect-ratio:720 / 1280'))
    assert.ok(naturalCardHtml.includes('object-cover object-center'))

    // 3. Non-homepage Wishlist / Shared Collection grid ProductCard uses natural aspect ratio
    //    (720 / 1280 for 9:16 cover video) while preserving object-cover object-center and keeping
    //    carousel layout completely isolated
    const wishlistCardHtml = renderToStaticMarkup(
      React.createElement(ProductCard, {
        product: nineBySixteenWithDims,
        layout: 'grid',
        order: 0,
      })
    )
    assert.equal(wishlistCardHtml.includes('aspect-square'), false)
    assert.ok(wishlistCardHtml.includes('data-card-aspect-ratio="0.5625"'))
    assert.ok(wishlistCardHtml.includes('aspect-ratio:720 / 1280'))
    assert.ok(wishlistCardHtml.includes('object-cover object-center'))
    assert.ok(wishlistCardHtml.includes(`data-cover-video-url="${COVER_VIDEO_9X16}"`))
  })

  it('enforces object-cover object-center, WaterfallVideoProvider wrapping, and zero backdrop-blur across all storefront card surfaces', () => {
    const homeSrc = readCleanSource('app/page.tsx')
    const editorialSrc = readCleanSource('components/storefront/EditorialShowcaseCard.tsx')
    const coverVideoSrc = readCleanSource('components/storefront/CardCoverVideo.tsx')
    const liveSaleSrc = readCleanSource('components/storefront/LiveSaleSection.tsx')
    const productCardSrc = readCleanSource('components/storefront/ProductCard.tsx')
    const waterfallCardSrc = readCleanSource('components/catalog/WaterfallProductCard.tsx')
    const videoShowcaseSrc = readCleanSource('components/storefront/VideoShowcaseSection.tsx')
    const reviewsSrc = readCleanSource('components/storefront/VerifiedReviewsGallery.tsx')
    const landingStoriesSrc = readCleanSource('components/landing/LandingStoriesSection.tsx')
    const landingModalSrc = readCleanSource('components/landing/LandingStoryPlayerModal.tsx')
    const hotStoriesCss = readFileSync(
      path.join(SRC_ROOT, 'components/hot/hot-stories.css'),
      'utf8'
    )

    // Homepage wraps all product shelves in WaterfallVideoProvider
    const providerStart = homeSrc.indexOf('<WaterfallVideoProvider>')
    const providerEnd = homeSrc.indexOf('</WaterfallVideoProvider>')
    assert.ok(providerStart >= 0 && providerEnd > providerStart)
    const providerBody = homeSrc.slice(providerStart, providerEnd)
    assert.ok(providerBody.includes('<LiveSaleSection'))
    assert.ok(providerBody.includes('<HomepageStoriesSection'))
    assert.equal(providerBody.includes('sectionKey="fresh-drops"'), false)
    assert.ok(providerBody.includes('<WhatsHotShowcase'))
    assert.ok(providerBody.includes('sectionKey="collections"'))

    // EditorialShowcaseCard never passes probeAspectRatio and never uses aspect-[4/5]
    assert.equal(editorialSrc.includes('probeAspectRatio'), false)
    assert.equal(editorialSrc.includes('aspect-[4/5]'), false)
    assert.ok(editorialSrc.includes('aspect-square'))

    // All storefront media surfaces enforce object-cover object-center and zero backdrop-blur
    for (const [name, src] of [
      ['EditorialShowcaseCard.tsx', editorialSrc],
      ['CardCoverVideo.tsx', coverVideoSrc],
      ['LiveSaleSection.tsx', liveSaleSrc],
      ['ProductCard.tsx', productCardSrc],
      ['WaterfallProductCard.tsx', waterfallCardSrc],
      ['VideoShowcaseSection.tsx', videoShowcaseSrc],
      ['VerifiedReviewsGallery.tsx', reviewsSrc],
      ['LandingStoriesSection.tsx', landingStoriesSrc],
      ['LandingStoryPlayerModal.tsx', landingModalSrc],
    ] as const) {
      assert.ok(
        src.includes('object-cover object-center'),
        `${name} must explicitly apply object-cover object-center`
      )
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${name} must never introduce backdrop-blur / backdrop-filter`
      )
    }

    assert.ok(hotStoriesCss.includes('object-position: center;'))
  })
})
