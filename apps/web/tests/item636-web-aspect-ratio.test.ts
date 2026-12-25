import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createServer as createNetServer, type AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { chromium, type Browser } from 'playwright'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import type { CatalogProductSummary } from '../../../packages/contracts/src/landing.ts'
import { distributeCatalogMasonryColumns } from '../src/content/pages/hot.ts'
import { ACCESS_COOKIE_NAME } from '../src/lib/bff-auth.ts'
import {
  fetchCatalogBrowse,
  fetchCatalogProductsPage,
  fetchSharedWishlist,
  hydrateWishlistProducts,
  projectHydratedWishlistProduct,
} from '../src/lib/catalog-api.ts'
import { handleCatalogProductsQuery } from '../src/lib/catalog-products-bff.ts'
import { handleCatalogShelfQuery } from '../src/lib/catalog-shelf-bff.ts'
import { fetchCategoryPageConfig } from '../src/lib/category-page-api.ts'
import { projectFeaturedCarouselsMap } from '../src/lib/category-preview-bff.ts'
import * as customProductPricing from '../src/lib/custom-product-pricing.ts'
import * as floatingContactBus from '../src/lib/floating-contact-bus.ts'
import * as formatLib from '../src/lib/format.ts'
import { mapLandingSummaryToWaterfallCard } from '../src/lib/landing-preview-client.ts'
import * as mediaUrlLib from '../src/lib/media-url.ts'
import * as responsiveImagesLib from '../src/lib/responsive-images.ts'
import * as siteAssetsLib from '../src/lib/site-assets.ts'
import {
  projectProductCard,
  type CatalogProductCard,
} from '../src/lib/storefront-api.ts'
import * as waterfallLayoutLib from '../src/lib/waterfall-layout.ts'
import {
  buildWaterfallAspectKey,
  computeWaterfallAspectRatio,
  needsWaterfallAspectProbe,
  resolveProductCardStyle,
  resolveWaterfallActiveMediaTarget,
  shouldAcceptRuntimeWaterfallAspectRatio,
} from '../src/lib/waterfall-layout.ts'
import {
  computeVirtualMasonryLayout,
  reflowVirtualMasonryLayout,
} from '../src/lib/waterfall-virtualizer.ts'
import { handleWishlistGet } from '../src/lib/wishlist-bff.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

const COVER_9X16 = 'https://img.365d4u.com/c365/item636/cover-9x16.mp4'
const COVER_4X5 = 'https://img.365d4u.com/c365/item636/cover-4x5.mp4'
const DETAIL_9X16 = 'https://img.3654u.top/c365/item636/detail-9x16.mp4'
const DETAIL_4X5 = 'https://img.3654u.top/c365/item636/detail-4x5.mp4'
const IMG_1X1 = 'https://img.365d4u.com/c365/item636/img-1x1.jpg'
const IMG_4X5 = 'https://img.365d4u.com/c365/item636/img-4x5.jpg'
const IMG_HOVER = 'https://img.365d4u.com/c365/item636/img-hover.jpg'

const TEST_ENV: Record<string, string | undefined> = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://www.365d4u.com',
  MEDUSA_BACKEND_URL: 'https://api.365d4u.test',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item636',
  STOREFRONT_COOKIE_SECRET: 'item636_test_secret_at_least_32_characters_long',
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

function makeCard(overrides: Partial<CatalogProductCard> = {}): CatalogProductCard {
  return {
    id: 'prod_item636_001',
    handle: 'custom-iced-pendant',
    title: 'Custom Iced Pendant',
    subtitle: null,
    href: '/product/custom-iced-pendant',
    image: IMG_1X1,
    image_width: null,
    image_height: null,
    hoverImage: IMG_HOVER,
    cover_video_url: null,
    cover_video_width: null,
    cover_video_height: null,
    video: null,
    video_url: null,
    video_width: null,
    video_height: null,
    detail_video_width: null,
    detail_video_height: null,
    price: '499.00',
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
    reviewCount: 12,
    favoritesCount: 34,
    isFlashSale: false,
    flashEndTs: null,
    flashRemaining: null,
    flashSold: null,
    isSemiCustom: false,
    ...overrides,
  }
}

function makeLandingSummary(
  overrides: Partial<CatalogProductSummary> = {}
): CatalogProductSummary {
  return {
    id: 'prod_land_636',
    handle: 'landing-custom-chain',
    title: 'Landing Custom Chain',
    subtitle: null,
    href: '/product/landing-custom-chain',
    image: IMG_4X5,
    image_width: 800,
    image_height: 1000,
    hover_image: IMG_HOVER,
    cover_video_url: COVER_9X16,
    cover_video_width: 720,
    cover_video_height: 1280,
    detail_video_url: DETAIL_4X5,
    detail_video_width: 960,
    detail_video_height: 1200,
    media: [],
    categories: [],
    tags: [],
    collections: [],
    currency_code: 'USD',
    price_cents: 59900,
    compare_at_price_cents: null,
    has_from_prefix: false,
    in_stock: true,
    is_ready_to_ship: true,
    requires_quote: false,
    custom_pricing: null,
    availability_status: 'available',
    unavailable_reason: null,
    ...overrides,
  }
}

describe('Item 636: Strict per-slot media aspect ratio isolation & poster_only / previewMode handling', () => {
  it('never borrows detail video_width/height when cover_video_width/height is null and supports detail_video_* alias', () => {
    // 1. Cover video with null cover dims MUST NOT borrow detail 9:16 dims
    const coverMissingDims = makeCard({
      id: 'prod_cover_null',
      cover_video_url: COVER_4X5,
      cover_video_width: null,
      cover_video_height: null,
      video_url: DETAIL_9X16,
      video_width: 1080,
      video_height: 1920,
      image: IMG_1X1,
      image_width: 1080,
      image_height: 1080,
    })

    const target = resolveWaterfallActiveMediaTarget(coverMissingDims)
    assert.equal(target.kind, 'cover_video')
    assert.equal(target.url, COVER_4X5)
    assert.equal(target.hasKnownServerDimensions, false)
    assert.deepEqual(computeWaterfallAspectRatio(coverMissingDims), {
      ratio: 1,
      cssAspectRatio: '1 / 1',
    })
    assert.equal(needsWaterfallAspectProbe(coverMissingDims), true)

    // Detail URL or poster URL callbacks are strictly rejected; only COVER_4X5 is accepted
    assert.equal(
      shouldAcceptRuntimeWaterfallAspectRatio(coverMissingDims, DETAIL_9X16, 1080 / 1920),
      null
    )
    assert.equal(
      shouldAcceptRuntimeWaterfallAspectRatio(coverMissingDims, IMG_1X1, 1),
      null
    )
    const accepted = shouldAcceptRuntimeWaterfallAspectRatio(
      coverMissingDims,
      COVER_4X5,
      800 / 1000
    )
    assert.deepEqual(accepted, {
      aspectKey: buildWaterfallAspectKey(coverMissingDims.id, COVER_4X5),
      clampedRatio: 0.8,
    })

    // 2. Detail video without cover video accepts detail_video_width/height alias when video_width/height are null
    const detailAliasCard = makeCard({
      id: 'prod_detail_alias',
      cover_video_url: null,
      video_url: DETAIL_9X16,
      video_width: null,
      video_height: null,
      detail_video_width: 720,
      detail_video_height: 1280,
      image: IMG_1X1,
      image_width: 1080,
      image_height: 1080,
    })
    const detailTarget = resolveWaterfallActiveMediaTarget(detailAliasCard)
    assert.equal(detailTarget.kind, 'video')
    assert.equal(detailTarget.hasKnownServerDimensions, true)
    assert.deepEqual(computeWaterfallAspectRatio(detailAliasCard), {
      ratio: 0.5625,
      cssAspectRatio: '720 / 1280',
    })
    assert.equal(needsWaterfallAspectProbe(detailAliasCard), false)
  })

  it('resolves image_width/height and enables runtime image probing in poster_only mode even when product has videos', () => {
    // Card has 9:16 cover video + 4:5 image; in poster_only mode it renders ONLY the 4:5 image!
    const posterSized = makeCard({
      id: 'prod_poster_sized',
      cover_video_url: COVER_9X16,
      cover_video_width: 720,
      cover_video_height: 1280,
      video_url: DETAIL_9X16,
      video_width: 1080,
      video_height: 1920,
      image: IMG_4X5,
      image_width: 800,
      image_height: 1000,
    })

    const posterTarget = resolveWaterfallActiveMediaTarget(posterSized, { posterOnly: true })
    assert.equal(posterTarget.kind, 'image')
    assert.equal(posterTarget.url, IMG_4X5)
    assert.equal(posterTarget.hasKnownServerDimensions, true)
    assert.deepEqual(
      computeWaterfallAspectRatio(posterSized, 'natural', undefined, { posterOnly: true }),
      { ratio: 0.8, cssAspectRatio: '800 / 1000' }
    )
    assert.equal(
      needsWaterfallAspectProbe(posterSized, undefined, 'natural', { posterOnly: true }),
      false
    )

    // Same card with missing image_width/height: poster_only requests probing of IMG_4X5 (rejecting cover video URL)
    const posterUnsized = makeCard({
      ...posterSized,
      id: 'prod_poster_unsized',
      image_width: null,
      image_height: null,
    })
    assert.equal(
      needsWaterfallAspectProbe(posterUnsized, undefined, 'natural', { posterOnly: true }),
      true
    )
    assert.equal(
      shouldAcceptRuntimeWaterfallAspectRatio(posterUnsized, COVER_9X16, 720 / 1280, {
        posterOnly: true,
      }),
      null
    )
    const imgAccepted = shouldAcceptRuntimeWaterfallAspectRatio(
      posterUnsized,
      IMG_4X5,
      800 / 1000,
      { posterOnly: true }
    )
    assert.deepEqual(imgAccepted, {
      aspectKey: buildWaterfallAspectKey(posterUnsized.id, IMG_4X5),
      clampedRatio: 0.8,
    })

    // Virtual masonry honors posterOnly both on initial compute and reflow
    const initialLayout = computeVirtualMasonryLayout([posterUnsized], {
      containerWidth: 800,
      colCount: 2,
      gapPx: 20,
      metaHeightPx: 78,
      aspectOverride: 'natural',
      posterOnly: true,
    })
    assert.equal(initialLayout.rects[0]?.aspect.ratio, 1)
    const measured = new Map<string, number>([
      [buildWaterfallAspectKey(posterUnsized.id, IMG_4X5), 0.8],
    ])
    const reflowed = reflowVirtualMasonryLayout(initialLayout, [posterUnsized], measured)
    assert.equal(reflowed.rects[0]?.aspect.ratio, 0.8)
    assert.equal(
      reflowed.rects[0]?.mediaHeightPx,
      Math.round(reflowed.colWidth / 0.8)
    )
  })
})

describe('Item 636: High Custom (/product-category/high-custom) hc-photo SSR dimensions, dynamic probe & masonry reflow', () => {
  it('renders 9:16, 4:5, 1:1 SSR dimensions directly on hc-photo and triggers runtime callbacks & stale-URL rejection', () => {
    const capturedCoverCalls: Array<Record<string, unknown>> = []

    const ObsidianPlaceholderMod = loadTsxModule<{
      ObsidianPlaceholder: React.ComponentType<Record<string, unknown>>
    }>('components/storefront/ObsidianPlaceholder.tsx', {
      react: React,
      '@/lib/site-assets': siteAssetsLib,
    })

    const MockCardCoverVideo = (props: Record<string, unknown>) => {
      capturedCoverCalls.push(props)
      return React.createElement('div', {
        'data-mock-cover-video': 'true',
        'data-cover-url': String(props.coverVideoUrl ?? ''),
        'data-probe-aspect': String(Boolean(props.probeAspectRatio)),
      })
    }

    const HotIconsMod = {
      HotHeartIcon: () => React.createElement('svg', { 'data-icon': 'heart' }),
      HotOutIcon: () => React.createElement('svg', { 'data-icon': 'out' }),
    }

    const HighCustomProductCardMod = loadTsxModule<{
      HighCustomProductCard: React.ComponentType<Record<string, unknown>>
    }>('components/hot/HighCustomProductCard.tsx', {
      react: React,
      'next/link': {
        __esModule: true,
        default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) =>
          React.createElement('a', { href: String(href), ...rest }, children as React.ReactNode),
      },
      'next/navigation': {
        useRouter: () => ({ push: () => {} }),
      },
      'lucide-react': {
        Heart: (props: Record<string, unknown>) => React.createElement('svg', props),
        MessageCircle: (props: Record<string, unknown>) => React.createElement('svg', props),
      },
      '@/content/pages/hot': {
        computeOptimisticFavoritesCount: (c: number, next: boolean) => c + (next ? 1 : -1),
        resolveHighCustomCardSocialStats: () => ({
          favoritesCount: 0,
          showFavorites: false,
          ratingAvg: null,
          reviewCount: 0,
          showRating: false,
          showReviewCountOnly: false,
        }),
      },
      '@/lib/account-api': {
        beginInFlightWishlistMutation: () => {},
        describeAccountError: () => 'Error',
        endInFlightWishlistMutation: () => {},
        ensureFavoritesHydrated: async () => {},
        getWishlistSessionEpoch: () => 1,
        invalidateWishlistSessionState: () => {},
        isWishlistSessionEpochCurrent: () => true,
        readWishlistProductState: () => ({
          inFlight: null,
          confirmed: null,
          hydratedSaved: false,
          hydratedCount: null,
        }),
        savePendingWishlistIntent: () => {},
        subscribeWishlistProductState: () => () => {},
        updateStorefrontFavorite: async () => ({ saved: true, favorites_count: 1 }),
        writeConfirmedWishlistState: () => {},
      },
      '@/lib/custom-product-pricing': customProductPricing,
      '@/lib/floating-contact-bus': floatingContactBus,
      '@/lib/format': formatLib,
      '@/lib/media-url': mediaUrlLib,
      '@/lib/responsive-images': responsiveImagesLib,
      '@/lib/tracking': { navigateRespectingPrivacyBoundary: () => {} },
      '@/components/storefront/CardCoverVideo': {
        CardCoverVideo: MockCardCoverVideo,
      },
      '@/components/storefront/ObsidianPlaceholder': ObsidianPlaceholderMod,
      '@/components/storefront/useIntentPrefetch': {
        useIntentPrefetch: () => ({
          onHoverStart: () => {},
          onHoverEnd: () => {},
          onFocusPrefetch: () => {},
        }),
      },
      './HotIcons': HotIconsMod,
    })

    const { HighCustomProductCard } = HighCustomProductCardMod

    // 1. SSR products with 9:16 cover video, 4:5 photo, and 1:1 photo
    const card9x16 = makeCard({
      id: 'hc_9x16',
      cover_video_url: COVER_9X16,
      cover_video_width: 720,
      cover_video_height: 1280,
      image: IMG_1X1,
      image_width: 1080,
      image_height: 1080,
    })
    const card4x5 = makeCard({
      id: 'hc_4x5',
      cover_video_url: null,
      video_url: null,
      image: IMG_4X5,
      image_width: 800,
      image_height: 1000,
    })
    const card1x1 = makeCard({
      id: 'hc_1x1',
      cover_video_url: null,
      video_url: null,
      image: IMG_1X1,
      image_width: 1080,
      image_height: 1080,
    })
    const cardUnsizedVideo = makeCard({
      id: 'hc_unsized_video',
      cover_video_url: COVER_9X16,
      cover_video_width: null,
      cover_video_height: null,
      video_url: DETAIL_4X5,
      video_width: 960,
      video_height: 1200,
      image: IMG_1X1,
      image_width: 1080,
      image_height: 1080,
    })

    // Initial SSR shortest-column packing (desktop 4 cols & mobile 2 cols)
    const initialDesktop = distributeCatalogMasonryColumns(
      [card9x16, card4x5, card1x1, cardUnsizedVideo],
      4,
      280,
      false
    )
    assert.equal(initialDesktop.length, 4)
    assert.equal(initialDesktop[0]?.[0]?.ratio, 0.5625)
    assert.equal(initialDesktop[0]?.[0]?.cssAspectRatio, '720 / 1280')
    assert.equal(initialDesktop[1]?.[0]?.ratio, 0.8)
    assert.equal(initialDesktop[1]?.[0]?.cssAspectRatio, '800 / 1000')
    assert.equal(initialDesktop[2]?.[0]?.ratio, 1)
    assert.equal(initialDesktop[2]?.[0]?.cssAspectRatio, '1080 / 1080')
    // Unsized cover video starts at 1:1 (does NOT borrow 4:5 detail dims)
    assert.equal(initialDesktop[3]?.[0]?.ratio, 1)
    assert.equal(initialDesktop[3]?.[0]?.cssAspectRatio, '1 / 1')

    // Render HighCustomProductCard with SSR ratios -> exact hc-photo inline style & hc-photo-media fill wrapper
    const html9x16 = renderToStaticMarkup(
      React.createElement(HighCustomProductCard, {
        product: card9x16,
        index: 0,
        ratio: 0.5625,
        cssAspectRatio: '720 / 1280',
        needsAspectProbe: false,
      })
    )
    assert.ok(html9x16.includes('data-hc-aspect-ratio="0.5625"'))
    assert.ok(html9x16.includes('aspect-ratio:720 / 1280'))
    assert.ok(html9x16.includes('hc-photo-media'))
    assert.ok(html9x16.includes('data-probe-aspect="false"'))

    const html4x5 = renderToStaticMarkup(
      React.createElement(HighCustomProductCard, {
        product: card4x5,
        index: 1,
        ratio: 0.8,
        cssAspectRatio: '800 / 1000',
        needsAspectProbe: false,
      })
    )
    assert.ok(html4x5.includes('data-hc-aspect-ratio="0.8"'))
    assert.ok(html4x5.includes('aspect-ratio:800 / 1000'))

    // Render unsized cover video card with probe enabled -> passes probeAspectRatio=true & guarded callback
    const reported: Array<{ productId: string; mediaUrl: string; ratio: number }> = []
    capturedCoverCalls.length = 0
    const htmlUnsized = renderToStaticMarkup(
      React.createElement(HighCustomProductCard, {
        product: cardUnsizedVideo,
        index: 3,
        ratio: 1,
        cssAspectRatio: '1 / 1',
        needsAspectProbe: true,
        onMediaAspectResolved: (productId: string, mediaUrl: string, ratio: number) => {
          reported.push({ productId, mediaUrl, ratio })
        },
      })
    )
    assert.ok(htmlUnsized.includes('data-probe-aspect="true"'))
    assert.equal(capturedCoverCalls.length, 1)
    const onNaturalDimensions = capturedCoverCalls[0]?.onNaturalDimensions as (
      w: number,
      h: number,
      url: string
    ) => void
    assert.equal(typeof onNaturalDimensions, 'function')

    // Stale / wrong URL callback is strictly discarded
    onNaturalDimensions(1080, 1080, IMG_1X1)
    onNaturalDimensions(960, 1200, DETAIL_4X5)
    assert.equal(reported.length, 0)

    // Matching active cover_video_url callback reports 9:16 cleanly
    onNaturalDimensions(720, 1280, COVER_9X16)
    assert.deepEqual(reported, [
      { productId: 'hc_unsized_video', mediaUrl: COVER_9X16, ratio: 0.5625 },
    ])

    // Duplicate callback with same key is deduplicated (prevents reflow loops)
    onNaturalDimensions(720, 1280, COVER_9X16)
    assert.equal(reported.length, 1)

    // Dynamic reflow on 2-column mobile feed updates shortest-column packing accurately
    const mobileItems = [
      cardUnsizedVideo,
      card1x1,
      makeCard({ id: 'hc_third', cover_video_url: null, image: IMG_1X1, image_width: 1080, image_height: 1080 }),
    ]
    const beforeMobile = distributeCatalogMasonryColumns(mobileItems, 2, 170, true)
    // Before measurement: item 0 (1:1) in col 0, item 1 (1:1) in col 1, item 2 goes to col 0 (tie -> 0)
    assert.equal(beforeMobile[0]?.map((e) => e.product.id).join(','), 'hc_unsized_video,hc_third')
    assert.equal(beforeMobile[1]?.map((e) => e.product.id).join(','), 'hc_1x1')

    const measured = new Map<string, number>([
      [buildWaterfallAspectKey(cardUnsizedVideo.id, COVER_9X16), 720 / 1280],
    ])
    const afterMobile = distributeCatalogMasonryColumns(mobileItems, 2, 170, true, measured)
    // After item 0 becomes tall 9:16 in col 0, col 1 is shorter so item 2 moves cleanly to col 1!
    assert.equal(afterMobile[0]?.[0]?.ratio, 0.5625)
    assert.equal(afterMobile[0]?.map((e) => e.product.id).join(','), 'hc_unsized_video')
    assert.equal(afterMobile[1]?.map((e) => e.product.id).join(','), 'hc_1x1,hc_third')
  })

  it('wires batched aspect updates, cache seeding, and zero backdrop-blur in HighCustomHotCatalogView and hot-stories.css', () => {
    const viewSrc = readFileSync(
      path.join(SRC_ROOT, 'components/hot/HighCustomHotCatalogView.tsx'),
      'utf8'
    )
    const cssSrc = readFileSync(
      path.join(SRC_ROOT, 'components/hot/hot-stories.css'),
      'utf8'
    )
    assert.ok(viewSrc.includes('createWaterfallAspectBatcher'))
    assert.ok(viewSrc.includes('shouldAcceptRuntimeWaterfallAspectRatio'))
    assert.ok(viewSrc.includes('sharedWaterfallAspectCache.seedInto'))
    assert.ok(viewSrc.includes('needsWaterfallAspectProbe('))
    assert.ok(viewSrc.includes('onMediaAspectResolved={handleMediaAspectResolved}'))
    assert.ok(cssSrc.includes('.hc-photo-media'))
    assert.equal(/backdrop-blur|backdrop-filter/i.test(viewSrc), false)
    assert.equal(/backdrop-blur|backdrop-filter/i.test(cssSrc), false)
  })
})

describe('Item 636: Full-pipeline data projection, ProductCard grid, CategoryFeaturedCarousel & Landing Preview', () => {
  it('preserves cover_video_*, video_*, detail_video_*, and image_* dimensions across all API/BFF projections', async () => {
    const rawUpstreamProduct = {
      id: 'prod_01ITEM636PROJ0000000001',
      handle: 'iced-tennis-chain',
      title: 'Iced Tennis Chain',
      thumbnail: IMG_4X5,
      image_width: 800,
      image_height: 1000,
      cover_video_url: COVER_9X16,
      cover_video_width: 720,
      cover_video_height: 1280,
      video_url: DETAIL_4X5,
      video_width: 960,
      video_height: 1200,
      detail_video_width: 960,
      detail_video_height: 1200,
      currency_code: 'usd',
      from_price: '399.00',
      requires_quote: false,
      in_stock: true,
    }

    const assertDimsPreserved = (card: CatalogProductCard | null | undefined, label: string) => {
      assert.ok(card, `${label}: expected card`)
      assert.equal(card.image_width, 800, `${label}: image_width`)
      assert.equal(card.image_height, 1000, `${label}: image_height`)
      assert.equal(card.cover_video_width, 720, `${label}: cover_video_width`)
      assert.equal(card.cover_video_height, 1280, `${label}: cover_video_height`)
      assert.equal(card.video_width, 960, `${label}: video_width`)
      assert.equal(card.video_height, 1200, `${label}: video_height`)
      assert.equal(card.detail_video_width, 960, `${label}: detail_video_width`)
      assert.equal(card.detail_video_height, 1200, `${label}: detail_video_height`)
    }

    // 1. projectProductCard direct + detail_video_* alias fallback
    assertDimsPreserved(projectProductCard(rawUpstreamProduct), 'projectProductCard')
    const detailAliasProjected = projectProductCard({
      ...rawUpstreamProduct,
      video_width: undefined,
      video_height: undefined,
      detail_video_width: 960,
      detail_video_height: 1200,
    })
    assertDimsPreserved(detailAliasProjected, 'projectProductCard detail alias')

    // 2. projectHydratedWishlistProduct: top-level priority + metadata/legacy fallback
    const nativeTopLevel = projectHydratedWishlistProduct({
      ...rawUpstreamProduct,
      metadata: {
        catalog_cover_video: COVER_9X16,
        catalog_cover_video_width: 500,
        catalog_cover_video_height: 500,
        image_width: 500,
        image_height: 500,
        legacy: { video: DETAIL_4X5, video_width: 500, video_height: 500 },
      },
      variants: [{ calculated_price: { calculated_amount: 399, currency_code: 'usd' } }],
    })
    assertDimsPreserved(nativeTopLevel, 'projectHydratedWishlistProduct top-level')

    const nativeMetadataFallback = projectHydratedWishlistProduct({
      id: 'prod_01ITEM636META0000000001',
      handle: 'meta-piece',
      title: 'Meta Piece',
      thumbnail: IMG_4X5,
      metadata: {
        image_width: 800,
        image_height: 1000,
        catalog_cover_video: COVER_9X16,
        catalog_cover_video_width: 720,
        catalog_cover_video_height: 1280,
        legacy: {
          video: DETAIL_4X5,
          video_width: 960,
          video_height: 1200,
        },
      },
      variants: [{ calculated_price: { calculated_amount: 399, currency_code: 'usd' } }],
    })
    assertDimsPreserved(nativeMetadataFallback, 'projectHydratedWishlistProduct metadata fallback')

    // 3. Catalog browse, catalog products page/BFF, catalog shelf BFF, wishlist hydration/BFF, shared wishlist, category carousels
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/store/customers/me/wishlist')) {
        return new Response(JSON.stringify({ ids: [rawUpstreamProduct.id] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/store/shared-wishlist/')) {
        return new Response(JSON.stringify({ ids: [rawUpstreamProduct.id] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/store/category-pages/')) {
        return new Response(
          JSON.stringify({
            category: { id: 'pcat_1', handle: 'chains', name: 'Chains', description: null },
            live_version: 1,
            config: {
              schema_version: 1,
              header: { visible: true, alignment: 'left' },
              seo: {},
              card_style: { preset: 'atelier_default' },
              filters: {
                enabled: true,
                entry_mode: 'floating_pill',
                show_piece_count: true,
                show_sort_dropdown: true,
                default_sort: 'menu_order',
                allowed_sorts: ['menu_order', 'date'],
                dimensions: [],
              },
              sections: [
                {
                  id: 'feat_1',
                  type: 'featured_carousel',
                  source: { kind: 'sort_top', sort: 'popularity' },
                  limit: 8,
                  card_ratio: '4:5',
                  deduplicate_in_main_grid: false,
                },
                {
                  id: 'main_1',
                  type: 'product_collection',
                  layout_mode: 'waterfall',
                  columns: { mobile: 2, tablet: 3, desktop: 4 },
                  density: 'balanced',
                  page_size: 24,
                  pagination_mode: 'infinite_scroll',
                },
              ],
            },
            featured_carousels: {
              feat_1: [rawUpstreamProduct],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response(
        JSON.stringify({ products: [rawUpstreamProduct], count: 1, limit: 24, offset: 0 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const browse = await fetchCatalogBrowse(
      { sort: 'menu_order', page: 1, limit: 24 },
      { env: TEST_ENV, fetchImpl: mockFetch }
    )
    assertDimsPreserved(browse.products[0], 'fetchCatalogBrowse')

    const pageRes = await fetchCatalogProductsPage(
      { limit: 24, offset: 0 },
      { env: TEST_ENV, fetchImpl: mockFetch }
    )
    assert.equal(pageRes.ok, true)
    if (pageRes.ok) {
      assertDimsPreserved(pageRes.products[0], 'fetchCatalogProductsPage')
    }

    const productsBffRes = await handleCatalogProductsQuery(
      new Request('https://www.365d4u.com/shop/api/catalog-products?feed=fresh&limit=24&offset=0'),
      { env: TEST_ENV, fetchImpl: mockFetch }
    )
    assert.equal(productsBffRes.status, 200)
    const productsBffJson = (await productsBffRes.json()) as { products: CatalogProductCard[] }
    assertDimsPreserved(productsBffJson.products[0], 'handleCatalogProductsQuery')

    const shelfBffRes = await handleCatalogShelfQuery(
      new Request('https://www.365d4u.com/shop/api/catalog-shelf?kind=tag&key=new-arrival'),
      { env: TEST_ENV, fetchImpl: mockFetch }
    )
    assert.equal(shelfBffRes.status, 200)
    const shelfBffJson = (await shelfBffRes.json()) as { products: CatalogProductCard[] }
    assertDimsPreserved(shelfBffJson.products[0], 'handleCatalogShelfQuery')

    const hydrated = await hydrateWishlistProducts([rawUpstreamProduct.id], {
      env: TEST_ENV,
      fetchImpl: mockFetch,
    })
    assertDimsPreserved(hydrated[0], 'hydrateWishlistProducts')

    const wishlistBffRes = await handleWishlistGet(
      new Request('https://www.365d4u.com/account/api/wishlist', {
        headers: { Cookie: `${ACCESS_COOKIE_NAME}=tok_test_636` },
      }),
      { env: TEST_ENV, fetchImpl: mockFetch }
    )
    assert.equal(wishlistBffRes.status, 200)
    const wishlistBffJson = (await wishlistBffRes.json()) as { products: CatalogProductCard[] }
    assertDimsPreserved(wishlistBffJson.products[0], 'handleWishlistGet')

    const sharedRes = await fetchSharedWishlist('44444444-4444-4444-8444-444444444444', {
      env: TEST_ENV,
      fetchImpl: mockFetch,
    })
    assert.equal(sharedRes.status, 'ok')
    assertDimsPreserved(sharedRes.products[0], 'fetchSharedWishlist')

    const catPage = await fetchCategoryPageConfig('pcat_1', {
      env: TEST_ENV,
      fetchImpl: mockFetch,
      noStore: true,
    })
    assertDimsPreserved(catPage?.featured_carousels.feat_1?.[0], 'fetchCategoryPageConfig')

    const previewCarousels = projectFeaturedCarouselsMap({
      feat_1: [rawUpstreamProduct],
    })
    assertDimsPreserved(previewCarousels.feat_1?.[0], 'projectFeaturedCarouselsMap')
  })

  it('renders ProductCard grid with natural cover/image ratios, ignores unplayed detail video, and isolates carousel layout', () => {
    const capturedCoverProps: Array<Record<string, unknown>> = []
    const capturedSafeImageProps: Array<Record<string, unknown>> = []

    const MockCardCoverVideo = (props: Record<string, unknown>) => {
      capturedCoverProps.push(props)
      return React.createElement('div', {
        'data-cover-video': 'true',
        'data-probe': String(Boolean(props.probeAspectRatio)),
      })
    }

    const MockSafeMediaImage = (props: Record<string, unknown>) => {
      capturedSafeImageProps.push(props)
      return React.createElement('img', {
        src: String(props.src ?? ''),
        alt: String(props.alt ?? ''),
        'data-has-natural-cb': String(typeof props.onNaturalDimensions === 'function'),
      })
    }

    const ProductCardMod = loadTsxModule<{
      ProductCard: React.ComponentType<Record<string, unknown>>
    }>('components/storefront/ProductCard.tsx', {
      react: React,
      'next/link': {
        __esModule: true,
        default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) =>
          React.createElement('a', { href: String(href), ...rest }, children as React.ReactNode),
      },
      'lucide-react': {
        Heart: (props: Record<string, unknown>) => React.createElement('svg', props),
      },
      '@/lib/custom-product-pricing': customProductPricing,
      '@/lib/floating-contact-bus': floatingContactBus,
      '@/lib/format': formatLib,
      '@/lib/media-url': mediaUrlLib,
      '@/lib/responsive-images': responsiveImagesLib,
      '@/lib/waterfall-layout': waterfallLayoutLib,
      './CardCoverVideo': { CardCoverVideo: MockCardCoverVideo },
      './SafeMediaImage': { SafeMediaImage: MockSafeMediaImage },
      './CardNavigationFeedback': { CardNavigationFeedback: () => null },
      './useIntentPrefetch': {
        useIntentPrefetch: () => ({
          onHoverStart: () => {},
          onHoverEnd: () => {},
          onFocusPrefetch: () => {},
        }),
      },
    })

    const { ProductCard } = ProductCardMod

    // 1. Grid card with 9:16 cover_video_url uses cover_video_width/height (no aspect-square lock)
    const coverCard = makeCard({
      id: 'wish_cover_9x16',
      cover_video_url: COVER_9X16,
      cover_video_width: 720,
      cover_video_height: 1280,
      image: IMG_1X1,
      image_width: 1080,
      image_height: 1080,
    })
    const coverHtml = renderToStaticMarkup(
      React.createElement(ProductCard, { product: coverCard, layout: 'grid', order: 0 })
    )
    assert.equal(coverHtml.includes('aspect-square'), false)
    assert.ok(coverHtml.includes('data-card-aspect-ratio="0.5625"'))
    assert.ok(coverHtml.includes('aspect-ratio:720 / 1280'))

    // 2. Grid card with NO cover_video_url, unplayed 9:16 detail video_url, and 4:5 image
    //    MUST use the 4:5 image ratio (0.8) and NEVER read the unplayed detail video's 9:16 dimensions!
    const imageWithUnplayedDetail = makeCard({
      id: 'wish_img_4x5',
      cover_video_url: null,
      video_url: DETAIL_9X16,
      video_width: 1080,
      video_height: 1920,
      image: IMG_4X5,
      image_width: 800,
      image_height: 1000,
    })
    const imageHtml = renderToStaticMarkup(
      React.createElement(ProductCard, {
        product: imageWithUnplayedDetail,
        layout: 'grid',
        order: 1,
      })
    )
    assert.equal(imageHtml.includes('aspect-square'), false)
    assert.ok(imageHtml.includes('data-card-aspect-ratio="0.8"'))
    assert.ok(imageHtml.includes('aspect-ratio:800 / 1000'))

    // 3. Grid card with unsized image wires onNaturalDimensions on SafeMediaImage for runtime measurement
    capturedSafeImageProps.length = 0
    const unsizedImgHtml = renderToStaticMarkup(
      React.createElement(ProductCard, {
        product: makeCard({
          id: 'wish_unsized_img',
          cover_video_url: null,
          video_url: DETAIL_9X16,
          video_width: 1080,
          video_height: 1920,
          image: IMG_4X5,
          image_width: null,
          image_height: null,
        }),
        layout: 'grid',
        order: 2,
      })
    )
    assert.ok(unsizedImgHtml.includes('data-has-natural-cb="true"'))

    // 4. Grid card with unsized cover video enables probeAspectRatio on CardCoverVideo
    capturedCoverProps.length = 0
    const unsizedCoverHtml = renderToStaticMarkup(
      React.createElement(ProductCard, {
        product: makeCard({
          id: 'wish_unsized_cover',
          cover_video_url: COVER_9X16,
          cover_video_width: null,
          cover_video_height: null,
          video_url: DETAIL_4X5,
          video_width: 960,
          video_height: 1200,
        }),
        layout: 'grid',
        order: 3,
      })
    )
    assert.ok(unsizedCoverHtml.includes('data-probe="true"'))

    // 5. Carousel variant stays fixed-height and completely isolated (never sets data-card-aspect-ratio or probe)
    capturedCoverProps.length = 0
    const carouselHtml = renderToStaticMarkup(
      React.createElement(ProductCard, { product: coverCard, layout: 'carousel', order: 0 })
    )
    assert.equal(carouselHtml.includes('data-card-aspect-ratio='), false)
    assert.ok(carouselHtml.includes('md:h-[250px]'))
    assert.ok(carouselHtml.includes('data-probe="false"'))
  })

  it('maps landing preview independent media dimensions cleanly without leaking cover_video dims into video_*', () => {
    // 1. Product with distinct cover_video (9:16), detail_video (4:5), and image (4:5)
    const mappedFull = mapLandingSummaryToWaterfallCard(makeLandingSummary())
    assert.equal(mappedFull.cover_video_url, COVER_9X16)
    assert.equal(mappedFull.cover_video_width, 720)
    assert.equal(mappedFull.cover_video_height, 1280)
    assert.equal(mappedFull.image_width, 800)
    assert.equal(mappedFull.image_height, 1000)
    // Preview waterfall cards never play detail video; video_width/height must NOT copy cover_video_width/height
    assert.equal(mappedFull.video_url, null)
    assert.equal(mappedFull.video, null)
    assert.equal(mappedFull.video_width, null)
    assert.equal(mappedFull.video_height, null)
    assert.equal(mappedFull.detail_video_width, 960)
    assert.equal(mappedFull.detail_video_height, 1200)
    assert.deepEqual(computeWaterfallAspectRatio(mappedFull), {
      ratio: 720 / 1280,
      cssAspectRatio: '720 / 1280',
    })

    // 2. Product without cover_video_url resolves to static image dimensions (4:5), never detail_video dims
    const mappedImageOnly = mapLandingSummaryToWaterfallCard(
      makeLandingSummary({
        cover_video_url: null,
        cover_video_width: null,
        cover_video_height: null,
        detail_video_url: DETAIL_9X16,
        detail_video_width: 1080,
        detail_video_height: 1920,
        image: IMG_4X5,
        image_width: 800,
        image_height: 1000,
      })
    )
    assert.equal(mappedImageOnly.cover_video_url, null)
    assert.equal(mappedImageOnly.cover_video_width, null)
    assert.equal(mappedImageOnly.cover_video_height, null)
    assert.equal(mappedImageOnly.video_url, null)
    assert.equal(mappedImageOnly.video_width, null)
    assert.equal(mappedImageOnly.video_height, null)
    assert.deepEqual(computeWaterfallAspectRatio(mappedImageOnly), {
      ratio: 0.8,
      cssAspectRatio: '800 / 1000',
    })

    // 3. LandingStoriesSection retains its dedicated 3:4 Stories boundary
    const storiesSrc = readFileSync(
      path.join(SRC_ROOT, 'components/landing/LandingStoriesSection.tsx'),
      'utf8'
    )
    assert.ok(storiesSrc.includes('aspect-[3/4]'))
  })

  it('supports natural ratio + dynamic probing in CategoryFeaturedCarousel while keeping fixed ratios locked', () => {
    const capturedCards: Array<Record<string, unknown>> = []

    const CategoryFeaturedCarouselMod = loadTsxModule<{
      CategoryFeaturedCarousel: React.ComponentType<Record<string, unknown>>
    }>('components/catalog/CategoryFeaturedCarousel.tsx', {
      react: React,
      'next/link': {
        __esModule: true,
        default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) =>
          React.createElement('a', { href: String(href), ...rest }, children as React.ReactNode),
      },
      'lucide-react': {
        ArrowRight: (props: Record<string, unknown>) => React.createElement('svg', props),
      },
      '@/components/storefront/EditorialCarouselEdgeNav': {
        EditorialCarouselEdgeNav: () => null,
      },
      '@/components/catalog/WaterfallProductCard': {
        WaterfallProductCard: (props: Record<string, unknown>) => {
          capturedCards.push(props)
          return React.createElement('div', { 'data-mock-waterfall-card': 'true' })
        },
      },
      '@/lib/waterfall-layout': waterfallLayoutLib,
      './CategoryHeroBanner': {
        resolveStorefrontActionHref: () => null,
      },
    })

    const { CategoryFeaturedCarousel } = CategoryFeaturedCarouselMod
    const unsizedCover = makeCard({
      id: 'feat_unsized',
      cover_video_url: COVER_9X16,
      cover_video_width: null,
      cover_video_height: null,
    })
    const sizedCover = makeCard({
      id: 'feat_sized',
      cover_video_url: COVER_9X16,
      cover_video_width: 720,
      cover_video_height: 1280,
    })

    // Natural override: sized card renders 9:16 with no probe; unsized card enables probe & callback
    capturedCards.length = 0
    renderToStaticMarkup(
      React.createElement(CategoryFeaturedCarousel, {
        section: {
          id: 'feat_nat',
          type: 'featured_carousel',
          title: 'Natural Picks',
          source: { kind: 'sort_top', sort: 'popularity' },
          limit: 8,
          card_ratio: '4:5',
          card_style_override: { aspect_ratio: 'natural' },
          deduplicate_in_main_grid: false,
        },
        products: [sizedCover, unsizedCover],
      })
    )
    assert.equal(capturedCards.length, 2)
    assert.deepEqual(capturedCards[0]?.aspect, { ratio: 720 / 1280, cssAspectRatio: '720 / 1280' })
    assert.equal(capturedCards[0]?.needsAspectProbe, false)
    assert.equal(typeof capturedCards[0]?.onMediaAspectResolved, 'function')
    assert.deepEqual(capturedCards[1]?.aspect, { ratio: 1, cssAspectRatio: '1 / 1' })
    assert.equal(capturedCards[1]?.needsAspectProbe, true)
    assert.equal(typeof capturedCards[1]?.onMediaAspectResolved, 'function')

    // Fixed 4:5 carousel locks both cards to 4:5 and disables probing
    capturedCards.length = 0
    renderToStaticMarkup(
      React.createElement(CategoryFeaturedCarousel, {
        section: {
          id: 'feat_fixed',
          type: 'featured_carousel',
          title: 'Fixed 4:5 Picks',
          source: { kind: 'sort_top', sort: 'popularity' },
          limit: 8,
          card_ratio: '4:5',
          deduplicate_in_main_grid: false,
        },
        products: [sizedCover, unsizedCover],
      })
    )
    assert.deepEqual(capturedCards[0]?.aspect, { ratio: 0.8, cssAspectRatio: '4 / 5' })
    assert.equal(capturedCards[0]?.needsAspectProbe, false)
    assert.equal(capturedCards[0]?.onMediaAspectResolved, undefined)
    assert.deepEqual(capturedCards[1]?.aspect, { ratio: 0.8, cssAspectRatio: '4 / 5' })
    assert.equal(capturedCards[1]?.needsAspectProbe, false)
  })

  it('enforces poster_only image probing on WaterfallProductCard even when cover_video_url exists', () => {
    const ObsidianPlaceholderMod = loadTsxModule<{
      ObsidianPlaceholder: React.ComponentType<Record<string, unknown>>
    }>('components/storefront/ObsidianPlaceholder.tsx', {
      react: React,
      '@/lib/site-assets': siteAssetsLib,
    })

    const WaterfallProductCardMod = loadTsxModule<{
      WaterfallProductCard: React.ComponentType<Record<string, unknown>>
    }>('components/catalog/WaterfallProductCard.tsx', {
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
      '@/lib/custom-product-pricing': customProductPricing,
      '@/lib/floating-contact-bus': floatingContactBus,
      '@/lib/format': formatLib,
      '@/lib/media-url': mediaUrlLib,
      '@/lib/responsive-images': responsiveImagesLib,
      '@/lib/waterfall-layout': waterfallLayoutLib,
      './WaterfallVideoContext': { useWaterfallVideoCoordinator: () => null },
      '@/components/storefront/CardCoverVideo': {
        CardCoverVideo: () => React.createElement('div', { 'data-cover-video': 'true' }),
      },
      '@/components/storefront/ObsidianPlaceholder': ObsidianPlaceholderMod,
      '@/components/storefront/CardNavigationFeedback': { CardNavigationFeedback: () => null },
      '@/components/storefront/useIntentPrefetch': {
        useIntentPrefetch: () => ({
          onHoverStart: () => {},
          onHoverEnd: () => {},
          onFocusPrefetch: () => {},
        }),
      },
    })

    const { WaterfallProductCard } = WaterfallProductCardMod
    const cardWithCoverAnd4x5Image = makeCard({
      id: 'wf_poster_only_card',
      cover_video_url: COVER_9X16,
      cover_video_width: 720,
      cover_video_height: 1280,
      image: IMG_4X5,
      image_width: 800,
      image_height: 1000,
    })

    const html = renderToStaticMarkup(
      React.createElement(WaterfallProductCard, {
        product: cardWithCoverAnd4x5Image,
        index: 0,
        cardStyle: resolveProductCardStyle({
          preset: 'atelier_default',
          aspect_ratio: 'natural',
          media_behavior: { cover_video_mode: 'poster_only' },
        }),
      })
    )

    assert.ok(html.includes('data-waterfall-aspect-ratio="0.8"'))
    assert.ok(html.includes('aspect-ratio:800 / 1000'))
    assert.equal(html.includes('data-cover-video="true"'), false)
  })
})

function buildSolidPng(width: number, height: number): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const crcTable = new Uint32Array(256).map((_, n) => {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    return c >>> 0
  })
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff
    for (const byte of buf) {
      c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8)
    }
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const typeBuf = Buffer.from(type)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
    return Buffer.concat([len, typeBuf, data, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.alloc((width * 3 + 1) * height)
  const idat = zlib.deflateSync(raw)
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))])
}

async function allocateFreePort(): Promise<number> {
  const srv = createNetServer()
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  const addr = srv.address() as AddressInfo
  const port = addr.port
  srv.close()
  await once(srv, 'close')
  return port
}

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.status > 0) return
    } catch {
      // Wait for server bind
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

describe('Item 636 Playwright E2E: /product-category/high-custom (hc-photo), Wishlist/Share grid & Homepage 1:1 zero-regression', () => {
  const PNG_1X1 = buildSolidPng(640, 640)
  const PNG_4X5 = buildSolidPng(640, 800)
  const FIXTURE_MP4_PATH = path.join(WEB_ROOT, 'public/videos/showcase/ct26novl019744.mp4')
  const IMG_UNSIZED_4X5 = 'https://img.365d4u.com/c365/item636/unsized-4x5.png'

  const HC_SIZED_9X16 = {
    id: 'prod_636_hc_9x16',
    sales_channel_id: 'sc_default',
    region_id: 'reg_usd',
    handle: 'hc-sized-9x16',
    title: 'Custom 9x16 Pendant',
    subtitle: null,
    thumbnail: IMG_1X1,
    image_width: 1080,
    image_height: 1080,
    hover_image: null,
    cover_video_url: COVER_9X16,
    cover_video_width: 720,
    cover_video_height: 1280,
    video_url: DETAIL_4X5,
    video_width: 960,
    video_height: 1200,
    detail_video_width: 960,
    detail_video_height: 1200,
    currency_code: 'usd',
    from_price: null,
    compare_at_price: null,
    has_price_range: false,
    is_ready_to_ship: false,
    requires_quote: true,
    custom_pricing: null,
    in_stock: true,
    sale: null,
    rating_avg: 4.9,
    review_count: 14,
    favorites_count: 55,
    category_handles: ['high-custom'],
    created_at: '2026-12-20T00:00:00.000Z',
  }

  const HC_SIZED_4X5 = {
    ...HC_SIZED_9X16,
    id: 'prod_636_hc_4x5',
    handle: 'hc-sized-4x5',
    title: 'Custom 4x5 Ring',
    thumbnail: IMG_4X5,
    image_width: 800,
    image_height: 1000,
    cover_video_url: null,
    cover_video_width: null,
    cover_video_height: null,
    video_url: null,
    video_width: null,
    video_height: null,
    detail_video_width: null,
    detail_video_height: null,
  }

  const HC_SIZED_1X1 = {
    ...HC_SIZED_4X5,
    id: 'prod_636_hc_1x1',
    handle: 'hc-sized-1x1',
    title: 'Custom 1x1 Bracelet',
    thumbnail: IMG_1X1,
    image_width: 1080,
    image_height: 1080,
  }

  const HC_UNSIZED_IMG_4X5 = {
    ...HC_SIZED_4X5,
    id: 'prod_636_hc_unsized_img',
    handle: 'hc-unsized-4x5',
    title: 'Custom Unsized 4x5 Piece',
    thumbnail: IMG_UNSIZED_4X5,
    image_width: null,
    image_height: null,
  }

  const WISHLIST_IMG_WITH_UNPLAYED_VIDEO = {
    ...HC_SIZED_4X5,
    id: 'prod_636_wish_img_4x5',
    handle: 'wish-img-4x5',
    title: 'Wishlist 4x5 With Unplayed Detail Video',
    thumbnail: IMG_4X5,
    image_width: 800,
    image_height: 1000,
    cover_video_url: null,
    cover_video_width: null,
    cover_video_height: null,
    video_url: DETAIL_9X16,
    video_width: 1080,
    video_height: 1920,
    detail_video_width: 1080,
    detail_video_height: 1920,
    from_price: '320.00',
    requires_quote: false,
  }

  const ALL_HC_CARDS = [HC_SIZED_9X16, HC_SIZED_4X5, HC_SIZED_1X1, HC_UNSIZED_IMG_4X5]
  const WISHLIST_CARDS = [HC_SIZED_9X16, WISHLIST_IMG_WITH_UNPLAYED_VIDEO, HC_UNSIZED_IMG_4X5]

  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let webOrigin = ''

  before(async () => {
    assert.ok(
      existsSync(path.join(WEB_ROOT, '.next/BUILD_ID')),
      'apps/web must be built before running Playwright E2E tests (run `npm run build` in apps/web)'
    )

    const nextPort = await allocateFreePort()
    webOrigin = `http://127.0.0.1:${nextPort}`

    upstream = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      res.setHeader('Content-Type', 'application/json')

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

      if (url.pathname === '/store/product-categories') {
        res.end(
          JSON.stringify({
            product_categories: [
              {
                id: 'pcat_high_custom',
                handle: 'high-custom',
                name: 'Custom',
                description: null,
                parent_category_id: null,
                category_children: [],
              },
            ],
          })
        )
        return
      }

      if (url.pathname.startsWith('/store/category-pages/')) {
        res.statusCode = 404
        res.end(JSON.stringify({ message: 'Not configured' }))
        return
      }

      if (url.pathname === '/store/catalog/products') {
        const idsParam = url.searchParams.get('ids')
        if (idsParam) {
          const requested = new Set(idsParam.split(','))
          const matched = [...ALL_HC_CARDS, WISHLIST_IMG_WITH_UNPLAYED_VIDEO].filter((c) =>
            requested.has(c.id)
          )
          res.end(JSON.stringify({ products: matched, count: matched.length, limit: matched.length, offset: 0 }))
          return
        }
        res.end(JSON.stringify({ products: ALL_HC_CARDS, count: ALL_HC_CARDS.length, limit: 24, offset: 0 }))
        return
      }

      if (url.pathname === '/store/customers/me') {
        res.end(
          JSON.stringify({
            customer: { id: 'cus_636', email: 'item636@example.com', first_name: 'Alex', last_name: 'Lee' },
          })
        )
        return
      }

      if (url.pathname === '/store/customers/me/wishlist' || url.pathname.startsWith('/store/shared-wishlist/')) {
        res.end(JSON.stringify({ ids: WISHLIST_CARDS.map((c) => c.id) }))
        return
      }

      if (url.pathname === '/store/d4u-storefront-compat') {
        const action = url.searchParams.get('action')
        if (action === 'homepage_settings') {
          res.end(
            JSON.stringify({
              data: {
                hot_tags: [{ id: 'tag_hot', name: 'Best Sellers', slug: 'best-sellers', count: 4 }],
                collections: [{ id: 'col_cuban', name: 'Cuban', slug: 'cuban' }],
                slides: [],
                videos: [],
              },
            })
          )
          return
        }
        res.end(JSON.stringify({ data: {} }))
        return
      }

      res.end(JSON.stringify({}))
    })

    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const upstreamPort = (upstream.address() as AddressInfo).port

    nextProc = spawn(
      process.execPath,
      [path.join(WEB_ROOT, 'node_modules/next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', String(nextPort)],
      {
        cwd: WEB_ROOT,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          APP_ORIGIN: webOrigin,
          NEXT_PUBLIC_SITE_URL: webOrigin,
          MEDUSA_BACKEND_URL: `http://127.0.0.1:${upstreamPort}`,
          MEDUSA_PUBLISHABLE_KEY: 'pk_test_636_e2e',
          STOREFRONT_COOKIE_SECRET: 'item636_e2e_secret_at_least_32_characters_long',
        },
        stdio: 'ignore',
      }
    )

    await waitForHttp(`${webOrigin}/share-collection?token=44444444-4444-4444-8444-444444444444`)
    browser = await chromium.launch({ headless: true })
  })

  after(async () => {
    await browser?.close()
    if (nextProc && nextProc.exitCode === null) {
      nextProc.kill('SIGTERM')
    }
    if (upstream) {
      await new Promise<void>((resolve) => upstream!.close(() => resolve()))
    }
  })

  async function installMediaMocks(page: import('playwright').Page): Promise<void> {
    const mp4Bytes = readFileSync(FIXTURE_MP4_PATH)
    await page.route(/\/_next\/image/, async (route) => {
      const reqUrl = route.request().url()
      const is4x5 = reqUrl.includes('4x5')
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        headers: { 'cache-control': 'public, max-age=3600' },
        body: is4x5 ? PNG_4X5 : PNG_1X1,
      })
    })
    await page.route('https://img.365d4u.com/**', async (route) => {
      const url = route.request().url()
      if (url.endsWith('.mp4')) {
        await route.fulfill({
          status: 200,
          contentType: 'video/mp4',
          headers: { 'accept-ranges': 'bytes' },
          body: mp4Bytes,
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: url.includes('4x5') ? PNG_4X5 : PNG_1X1,
      })
    })
    await page.route('https://img.3654u.top/**', async (route) => {
      const url = route.request().url()
      if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(url)) {
        await route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 })
        return
      }
      await route.fulfill({ status: 204, body: '' })
    })
  }

  it('renders 9:16, 4:5, 1:1 & dynamically measured 4:5 cards on /product-category/high-custom (desktop & mobile) with zero overlap or console errors', async () => {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      const context = await browser!.newContext({ viewport })
      const page = await context.newPage()
      const pageErrors: string[] = []
      page.on('pageerror', (err) => pageErrors.push(err.message))
      await installMediaMocks(page)

      await page.goto(`${webOrigin}/product-category/high-custom`, { waitUntil: 'load' })
      await page.waitForSelector(`[data-product-id="${HC_SIZED_9X16.id}"] .hc-photo`)

      // Wait for unsized 4:5 image card to resolve its dynamic aspect ratio via img onLoad
      await page.waitForFunction(
        (id) => {
          const el = document.querySelector(`[data-product-id="${id}"] .hc-photo`)
          const val = Number(el?.getAttribute('data-hc-aspect-ratio'))
          return Number.isFinite(val) && Math.abs(val - 0.8) < 0.02
        },
        HC_UNSIZED_IMG_4X5.id,
        { timeout: 10_000 }
      )

      const ratios = await page.evaluate((ids: string[]) => {
        return ids.map((id) => {
          const photo = document.querySelector(`[data-product-id="${id}"] .hc-photo`) as HTMLElement
          const rect = photo.getBoundingClientRect()
          return {
            id,
            attr: photo.getAttribute('data-hc-aspect-ratio'),
            renderedRatio: rect.height > 0 ? rect.width / rect.height : 0,
            width: rect.width,
            height: rect.height,
          }
        })
      }, ALL_HC_CARDS.map((c) => c.id))

      assert.ok(Math.abs(ratios[0]!.renderedRatio - 0.5625) < 0.03, `9:16 mismatch at ${viewport.width}px: ${ratios[0]!.renderedRatio}`)
      assert.ok(Math.abs(ratios[1]!.renderedRatio - 0.8) < 0.03, `4:5 mismatch at ${viewport.width}px: ${ratios[1]!.renderedRatio}`)
      assert.ok(Math.abs(ratios[2]!.renderedRatio - 1.0) < 0.03, `1:1 mismatch at ${viewport.width}px: ${ratios[2]!.renderedRatio}`)
      assert.ok(Math.abs(ratios[3]!.renderedRatio - 0.8) < 0.03, `Dynamic 4:5 mismatch at ${viewport.width}px: ${ratios[3]!.renderedRatio}`)

      // Verify zero vertical overlap between sibling tiles in every masonry column
      const hasOverlap = await page.evaluate(() => {
        const cols = Array.from(document.querySelectorAll('.hc-col'))
        for (const col of cols) {
          const tiles = Array.from(col.querySelectorAll('.hc-tile')).map((t) =>
            t.getBoundingClientRect()
          )
          for (let i = 1; i < tiles.length; i += 1) {
            if (tiles[i]!.top < tiles[i - 1]!.bottom - 1) return true
          }
        }
        return false
      })
      assert.equal(hasOverlap, false, `Detected overlapping hc-tile at ${viewport.width}px`)
      assert.deepEqual(pageErrors, [])

      await context.close()
    }
  })

  it('keeps homepage Fresh Drops / Whats Hot / Collections strictly 1:1 while Share Collection & Wishlist grid render natural ratios', async () => {
    const context = await browser!.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    await installMediaMocks(page)

    // 1. Homepage: 9:16 cover video product MUST remain locked 1:1
    await page.goto(`${webOrigin}/`, { waitUntil: 'load' })
    await page.waitForSelector('[data-home-unified-section="fresh-drops"] [data-editorial-media="fresh-drops"]')
    const homeRatios = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('[data-editorial-media]')).map((el) => {
        const r = el.getBoundingClientRect()
        return r.height > 0 ? r.width / r.height : 0
      })
    })
    assert.ok(homeRatios.length >= 3)
    for (const r of homeRatios) {
      assert.ok(Math.abs(r - 1.0) < 0.02, `Homepage editorial media drifted from 1:1: ${r}`)
    }

    // 2. Share Collection (ProductCard layout="grid"): natural 9:16 cover, 4:5 image (ignoring unplayed 9:16 detail video), and dynamic 4:5 image
    await page.goto(`${webOrigin}/share-collection?token=44444444-4444-4444-8444-444444444444`, {
      waitUntil: 'load',
    })
    await page.waitForSelector(`[data-product-card="${HC_SIZED_9X16.id}"]`)
    await page.waitForFunction(
      (id) => {
        const el = document.querySelector(`[data-product-card="${id}"] [data-card-aspect-ratio]`)
        const val = Number(el?.getAttribute('data-card-aspect-ratio'))
        return Number.isFinite(val) && Math.abs(val - 0.8) < 0.02
      },
      HC_UNSIZED_IMG_4X5.id,
      { timeout: 10_000 }
    )

    const shareRatios = await page.evaluate((ids: string[]) => {
      return ids.map((id) => {
        const frame = document.querySelector(
          `[data-product-card="${id}"] [data-card-aspect-ratio]`
        ) as HTMLElement
        const rect = frame.getBoundingClientRect()
        return {
          id,
          attr: frame.getAttribute('data-card-aspect-ratio'),
          renderedRatio: rect.height > 0 ? rect.width / rect.height : 0,
        }
      })
    }, WISHLIST_CARDS.map((c) => c.id))

    assert.ok(Math.abs(shareRatios[0]!.renderedRatio - 0.5625) < 0.03)
    assert.ok(Math.abs(shareRatios[1]!.renderedRatio - 0.8) < 0.03)
    assert.ok(Math.abs(shareRatios[2]!.renderedRatio - 0.8) < 0.03)
    assert.deepEqual(pageErrors, [])

    await context.close()
  })
})
