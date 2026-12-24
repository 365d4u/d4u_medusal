import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(SRC_ROOT, relPath), 'utf8')
}

function loadTsxModule<T = Record<string, unknown>>(
  relPath: string,
  mocks: Record<string, unknown>
): T {
  const fullPath = path.join(SRC_ROOT, relPath)
  const source = fs.readFileSync(fullPath, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  })
  const mod = { exports: {} as Record<string, unknown> }
  const localRequire = (id: string) => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) {
      return mocks[id]
    }
    if (id === 'react/jsx-runtime') {
      return {
        jsx: (type: React.ElementType, props: Record<string, unknown>, key?: React.Key) =>
          React.createElement(type, key !== undefined ? { ...props, key } : props),
        jsxs: (type: React.ElementType, props: Record<string, unknown>, key?: React.Key) =>
          React.createElement(type, key !== undefined ? { ...props, key } : props),
        Fragment: React.Fragment,
      }
    }
    throw new Error(`Unexpected import "${id}" while loading ${relPath}`)
  }
  const fn = new Function('require', 'module', 'exports', outputText)
  fn(localRequire, mod, mod.exports)
  return mod.exports as T
}

const POSTER_URL = 'https://img.3654u.top/c365/r2/poster-rts-01.jpg'
const COVER_VIDEO_URL = 'https://img.365d4u.com/c365/medusa/rts-cover-01.mp4'
const LEGACY_VIDEO_URL = 'https://img.3654u.top/c365/r2/rts-detail-01.mp4'

function makeProduct(overrides: Record<string, unknown> = {}) {
  return {
    id: 'prod_rts_perf_01',
    handle: 'rts-iced-chain',
    title: 'Ready To Ship Iced Chain',
    subtitle: null,
    href: '/product/rts-iced-chain',
    image: POSTER_URL,
    hoverImage: null,
    cover_video_url: null,
    video: LEGACY_VIDEO_URL,
    video_url: LEGACY_VIDEO_URL,
    video_width: 1080,
    video_height: 1920,
    price: '299.00',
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
    favoritesCount: 8,
    isFlashSale: false,
    flashEndTs: null,
    flashRemaining: null,
    flashSold: null,
    isSemiCustom: false,
    ...overrides,
  }
}

async function loadPerfComponents() {
  const [
    formatLib,
    mediaUrlLib,
    responsiveImagesLib,
    customProductPricing,
    floatingContactBus,
    waterfallLayoutLib,
    seoMetadataLib,
    siteAssetsLib,
  ] = await Promise.all([
    import('../src/lib/format.ts'),
    import('../src/lib/media-url.ts'),
    import('../src/lib/responsive-images.ts'),
    import('../src/lib/custom-product-pricing.ts'),
    import('../src/lib/floating-contact-bus.ts'),
    import('../src/lib/waterfall-layout.ts'),
    import('../src/lib/seo-metadata.ts'),
    import('../src/lib/site-assets.ts'),
  ])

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
    '@/lib/responsive-images': responsiveImagesLib,
    '@/components/catalog/WaterfallVideoContext': {
      useWaterfallVideoCoordinator: () => null,
    },
    './SafeMediaImage': SafeMediaImageMod,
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
    '@/components/storefront/CardCoverVideo': CardCoverVideoMod,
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

  let capturedPlaybackProviderProps: Record<string, unknown> | null = null
  const CatalogBrowseViewMod = loadTsxModule<{
    CatalogBrowseView: React.ComponentType<Record<string, unknown>>
  }>('components/catalog/CatalogBrowseView.tsx', {
    react: React,
    'next/link': {
      __esModule: true,
      default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) =>
        React.createElement('a', { href: String(href), ...rest }, children as React.ReactNode),
    },
    'lucide-react': {
      X: (props: Record<string, unknown>) => React.createElement('svg', props),
    },
    '@/components/storefront/StorefrontMediaPlaybackProvider': {
      StorefrontMediaPlaybackProvider: ({
        children,
        ...rest
      }: {
        children: React.ReactNode
      }) => {
        capturedPlaybackProviderProps = rest
        return React.createElement(
          'div',
          { 'data-storefront-media-playback-provider': 'true' },
          children
        )
      },
    },
    '@/components/tracking/CatalogSearchTracker': { CatalogSearchTracker: () => null },
    './CategoryWaterfallGrid': {
      CategoryWaterfallGrid: () => React.createElement('div', { 'data-mock-waterfall': 'true' }),
    },
    './WaterfallFloatingFilterClient': { WaterfallFloatingFilterClient: () => null },
    './CatalogControlsClient': { CatalogToolbarClient: () => null },
    '@/lib/catalog-api': {
      buildCatalogHref: () => '/product-category/ready-to-ship',
      pruneFacetsForFilterDrawer: (facets: unknown) => facets,
      serializeJsonLd: (v: unknown) => JSON.stringify(v),
    },
    '@/lib/seo-metadata': seoMetadataLib,
  })

  return {
    responsiveImagesLib,
    CardCoverVideo: CardCoverVideoMod.CardCoverVideo,
    WaterfallProductCard: WaterfallProductCardMod.WaterfallProductCard,
    CatalogBrowseView: CatalogBrowseViewMod.CatalogBrowseView,
    getCapturedPlaybackProviderProps: () => capturedPlaybackProviderProps,
  }
}

describe('Item 612: Ready-to-Ship waterfall video performance regressions', () => {
  it('wraps CatalogBrowseView with StorefrontMediaPlaybackProvider (desktop <= 2 / mobile <= 1)', async () => {
    const { CatalogBrowseView } = await loadPerfComponents()
    const html = renderToStaticMarkup(
      React.createElement(CatalogBrowseView, {
        basePath: '/product-category/ready-to-ship',
        title: 'Ready To Ship',
        breadcrumbs: [
          { label: 'Home', href: '/' },
          { label: 'Ready To Ship' },
        ],
        params: { sort: 'menu_order', page: 1, limit: 24 },
        result: {
          products: [makeProduct()],
          count: 1,
          page: 1,
          limit: 24,
          totalPages: 1,
          resolvedCategory: null,
        },
        facets: {
          categories: [],
          hotTags: [],
          allTags: [],
          collections: [],
        },
      })
    )

    assert.ok(
      html.includes('data-storefront-media-playback-provider="true"'),
      'CatalogBrowseView must wrap its main content in StorefrontMediaPlaybackProvider'
    )
    assert.ok(html.includes('data-mock-waterfall="true"'))

    const providerSrc = readSource('components/storefront/StorefrontMediaPlaybackProvider.tsx')
    assert.ok(providerSrc.includes('mobile: 1'))
    assert.ok(providerSrc.includes('desktop: 2'))
  })

  it('forwards WATERFALL_SIZES to CardCoverVideo SafeMediaImage and omits duplicate <video poster>', async () => {
    const { CardCoverVideo, responsiveImagesLib } = await loadPerfComponents()
    const html = renderToStaticMarkup(
      React.createElement(CardCoverVideo, {
        productId: 'prod_cover_sizes_1',
        coverVideoUrl: COVER_VIDEO_URL,
        posterUrl: POSTER_URL,
        alt: 'Iced Pendant',
      })
    )

    assert.ok(
      html.includes(`sizes="${responsiveImagesLib.WATERFALL_SIZES}"`),
      'CardCoverVideo poster <img> must include WATERFALL_SIZES'
    )
    assert.ok(
      html.includes('/_next/image?url='),
      'CardCoverVideo poster <img> must emit Next Image responsive srcSet'
    )
    assert.doesNotMatch(
      html,
      /<video[^>]*\sposter=/,
      'CardCoverVideo <video> must not set a raw poster attribute duplicating the underlay <img>'
    )

    const customSizesHtml = renderToStaticMarkup(
      React.createElement(CardCoverVideo, {
        productId: 'prod_cover_sizes_2',
        coverVideoUrl: COVER_VIDEO_URL,
        posterUrl: POSTER_URL,
        sizes: '(min-width: 1024px) 280px, 50vw',
        alt: 'Iced Ring',
      })
    )
    assert.ok(customSizesHtml.includes('sizes="(min-width: 1024px) 280px, 50vw"'))
  })

  it('uses loading="eager" for above-the-fold cards (index < 4) and loading="lazy" for index >= 4', async () => {
    const { WaterfallProductCard } = await loadPerfComponents()

    for (const idx of [0, 3]) {
      const legacyHtml = renderToStaticMarkup(
        React.createElement(WaterfallProductCard, {
          product: makeProduct({ id: `prod_legacy_${idx}` }),
          index: idx,
        })
      )
      assert.match(
        legacyHtml,
        /<img[^>]*loading="eager"/,
        `Legacy card at index=${idx} should use loading="eager"`
      )

      const coverHtml = renderToStaticMarkup(
        React.createElement(WaterfallProductCard, {
          product: makeProduct({
            id: `prod_cover_${idx}`,
            cover_video_url: COVER_VIDEO_URL,
          }),
          index: idx,
        })
      )
      assert.match(
        coverHtml,
        /<img[^>]*data-cover-video-poster="true"[^>]*loading="eager"|<img[^>]*loading="eager"[^>]*data-cover-video-poster="true"/,
        `Cover video card at index=${idx} should use loading="eager"`
      )
    }

    const belowFoldLegacy = renderToStaticMarkup(
      React.createElement(WaterfallProductCard, {
        product: makeProduct({ id: 'prod_legacy_4' }),
        index: 4,
      })
    )
    assert.match(
      belowFoldLegacy,
      /<img[^>]*loading="lazy"/,
      'Legacy card at index=4 should remain loading="lazy"'
    )

    const belowFoldCover = renderToStaticMarkup(
      React.createElement(WaterfallProductCard, {
        product: makeProduct({
          id: 'prod_cover_4',
          cover_video_url: COVER_VIDEO_URL,
        }),
        index: 4,
      })
    )
    assert.match(
      belowFoldCover,
      /<img[^>]*loading="lazy"/,
      'Cover video card at index=4 should remain loading="lazy"'
    )
  })

  it('reveals legacy WaterfallProductCard video on onLoadedData and releases inactive src after delay with zero backdrop-blur', () => {
    const cardSrc = readSource('components/catalog/WaterfallProductCard.tsx')
    const coverSrc = readSource('components/storefront/CardCoverVideo.tsx')
    const browseSrc = readSource('components/catalog/CatalogBrowseView.tsx')

    // First-frame readiness gated on readyState >= 2 && videoWidth > 0 via onLoadedData
    assert.ok(cardSrc.includes('function hasDecodedVideoFrame'))
    assert.ok(cardSrc.includes('video.readyState >= 2'))
    assert.ok(cardSrc.includes('video.videoWidth > 0'))
    assert.ok(cardSrc.includes('onLoadedData={(event) =>'))
    assert.ok(cardSrc.includes('if (hasDecodedVideoFrame(video))'))

    // Inactive video (shouldPlay = false) schedules delayed releaseVideoElement(video) and cleans up timer
    assert.ok(cardSrc.includes('INACTIVE_VIDEO_RELEASE_DELAY_MS'))
    assert.ok(cardSrc.includes('releaseTimer = setTimeout('))
    assert.ok(cardSrc.includes('releaseVideoElement(video)'))
    assert.ok(cardSrc.includes('clearTimeout(releaseTimer)'))

    // Zero backdrop-blur across all touched components
    for (const [name, src] of [
      ['CatalogBrowseView.tsx', browseSrc],
      ['WaterfallProductCard.tsx', cardSrc],
      ['CardCoverVideo.tsx', coverSrc],
    ] as const) {
      assert.ok(!src.includes('backdrop-blur'), `${name} must not contain backdrop-blur`)
    }
  })
})
