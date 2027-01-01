import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import {
  defaultCategoryPage,
  type CategoryPageConfigV1,
} from '@d4u/contracts/category-page'
import type { StoryItem } from '@d4u/contracts/stories'
import * as hotContent from '../src/content/pages/hot.ts'
import {
  HOT_STORY_VIDEOS,
  type HotStoryVideoItem,
} from '../src/content/pages/hot.ts'
import * as catalogApi from '../src/lib/catalog-api.ts'
import {
  handleInternalRevalidatePost,
  isAllowedRevalidatePath,
  isAllowedRevalidateTag,
  REVALIDATE_INTERNAL_HEADERS,
} from '../src/lib/revalidate-internal.ts'
import * as seoMetadata from '../src/lib/seo-metadata.ts'
import {
  fetchStoreStories,
  getStoriesCacheTag,
  resolveHighCustomStories,
  resolveHomepageStories,
  STORIES_API_REVALIDATE_SECONDS,
  STORIES_API_TIMEOUT_MS,
} from '../src/lib/stories-api.ts'
import { projectProductCard } from '../src/lib/storefront-api.ts'
import * as waterfallFloatingFilter from '../src/lib/waterfall-floating-filter.ts'
import * as waterfallLayout from '../src/lib/waterfall-layout.ts'
import * as waterfallVirtualizer from '../src/lib/waterfall-virtualizer.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

const BASE_ENV: Record<string, string | undefined> = {
  NODE_ENV: 'production',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_stories_712',
  STOREFRONT_REVALIDATE_INTERNAL_SECRET: 'revalidate_stories_secret_712',
}

function readWebFile(relPath: string): string {
  return readFileSync(path.join(WEB_ROOT, relPath), 'utf8')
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

function makeStory(overrides: Partial<StoryItem> = {}): StoryItem {
  const id = overrides.id ?? 'story-custom-01'
  return {
    id,
    name: `Custom Bench Piece ${id}`,
    shortTitle: `Piece ${id}`,
    category: 'Bespoke Grillz',
    categoryUrl: '/product-category/high-custom',
    tones: ['Platinum', 'White Gold'],
    primaryTone: 'Platinum',
    videoUrl: `https://img.3654u.top/c365/medusa/stories/${id}.mp4`,
    posterUrl: `https://img.3654u.top/c365/medusa/stories/${id}.webp`,
    width: 720,
    height: 1280,
    ratio: 0.563,
    durationSec: 15.2,
    durationText: '0:15',
    ...overrides,
  }
}

function signedRevalidateRequest(
  body: unknown,
  options: {
    secret?: string
    headerSecret?: string
    timestamp?: string
    signature?: string
  } = {}
): Request {
  const secret = options.secret ?? BASE_ENV.STOREFRONT_REVALIDATE_INTERNAL_SECRET!
  const rawBody = typeof body === 'string' ? body : JSON.stringify(body)
  const timestamp = options.timestamp ?? String(Date.now())
  const signature =
    options.signature ??
    createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')

  return new Request('https://www.365d4u.com/api/internal/revalidate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [REVALIDATE_INTERNAL_HEADERS.secret]: options.headerSecret ?? secret,
      [REVALIDATE_INTERNAL_HEADERS.timestamp]: timestamp,
      [REVALIDATE_INTERNAL_HEADERS.signature]: signature,
    },
    body: rawBody,
  })
}

function loadStoriesRailComponent() {
  return loadTsxModule<{
    HighCustomHotStoriesRail: React.ComponentType<Record<string, unknown>>
  }>('components/hot/HighCustomHotStoriesRail.tsx', {
    react: React,
    '@/content/pages/hot': hotContent,
    './HotIcons': {
      HotChevronLeftIcon: () => React.createElement('svg', { 'data-icon': 'left' }),
      HotChevronRightIcon: () => React.createElement('svg', { 'data-icon': 'right' }),
      HotPlayIcon: () => React.createElement('svg', { 'data-icon': 'play' }),
    },
    './HotStoryPlayer': {
      HotStoryPlayer: () => null,
    },
    './hot-stories.css': {},
  }).HighCustomHotStoriesRail
}

describe('Item 712 Lane B1: Dynamic Storefront Stories API, Revalidation, Dual Paths & Homepage Zero-Regression', () => {
  it('fetches GET /store/stories/:placement with publishable key, cache tag, finite TTL, and strict published vs empty vs uninitialized vs fallback semantics', async () => {
    assert.equal(STORIES_API_TIMEOUT_MS, 1500)
    assert.equal(STORIES_API_REVALIDATE_SECONDS, 60)
    assert.equal(getStoriesCacheTag('high-custom'), 'stories:high-custom')
    assert.equal(getStoriesCacheTag('homepage'), 'stories:homepage')

    const customOrderItems: StoryItem[] = [
      makeStory({ id: 'hot-03', name: 'First Published', shortTitle: 'First' }),
      makeStory({
        id: 'new-bench-drop',
        name: 'Second New Drop Without Note',
        shortTitle: 'New Drop',
        category: 'Diamond Rings',
        tones: ['18K Yellow'],
        primaryTone: '18K Yellow',
      }),
      makeStory({ id: 'hot-40', name: 'Third Published', shortTitle: 'Third' }),
    ]

    // 1. Published non-empty list: preserves exact returned order & attaches stories:<placement> tag + 60s TTL
    let capturedUrl = ''
    let capturedKey = ''
    let capturedNext: { revalidate?: number; tags?: string[] } | undefined
    const publishedRes = await fetchStoreStories('high-custom', {
      env: BASE_ENV,
      fetchImpl: async (input, init) => {
        capturedUrl = String(input)
        const headers = new Headers(init?.headers)
        capturedKey = headers.get('x-publishable-api-key') ?? ''
        capturedNext = (init as RequestInit & { next?: { revalidate?: number; tags?: string[] } })?.next
        return Response.json({
          placement: 'high-custom',
          status: 'published',
          version: 4,
          updated_at: '2026-12-25T12:00:00.000Z',
          items: customOrderItems,
        })
      },
    })
    assert.equal(capturedUrl, 'http://127.0.0.1:9000/store/stories/high-custom')
    assert.equal(capturedKey, 'pk_test_stories_712')
    assert.deepEqual(capturedNext, {
      revalidate: 60,
      tags: ['stories:high-custom'],
    })
    assert.equal(publishedRes.status, 'published')
    assert.equal(publishedRes.fallback, false)
    assert.deepEqual(
      resolveHighCustomStories(publishedRes).map((v) => v.id),
      ['hot-03', 'new-bench-drop', 'hot-40']
    )

    // 2. Published EMPTY list: MUST keep [] and MUST NOT fall back to 53 static items
    const publishedEmptyRes = await fetchStoreStories('high-custom', {
      env: BASE_ENV,
      fetchImpl: async () =>
        Response.json({
          placement: 'high-custom',
          status: 'published',
          version: 5,
          updated_at: '2026-12-25T12:30:00.000Z',
          items: [],
        }),
    })
    assert.equal(publishedEmptyRes.status, 'published')
    assert.equal(publishedEmptyRes.fallback, false)
    assert.deepEqual(publishedEmptyRes.items, [])
    assert.deepEqual(resolveHighCustomStories(publishedEmptyRes), [])
    assert.deepEqual(resolveHomepageStories(publishedEmptyRes), [])

    // 3. Uninitialized: high-custom falls back to 53 static items; homepage inherits high-custom baseline (or published high-custom items)
    const uninitHc = await fetchStoreStories('high-custom', {
      env: BASE_ENV,
      fetchImpl: async () =>
        Response.json({
          placement: 'high-custom',
          status: 'uninitialized',
          version: null,
          updated_at: null,
          items: [],
        }),
    })
    assert.equal(uninitHc.status, 'uninitialized')
    assert.equal(uninitHc.fallback, true)
    assert.equal(resolveHighCustomStories(uninitHc).length, 53)
    assert.deepEqual(
      resolveHighCustomStories(uninitHc).map((v) => v.id),
      HOT_STORY_VIDEOS.map((v) => v.id)
    )

    const uninitHome = await fetchStoreStories('homepage', {
      env: BASE_ENV,
      fetchImpl: async () =>
        Response.json({
          placement: 'homepage',
          status: 'uninitialized',
          version: null,
          updated_at: null,
          items: [],
        }),
    })
    assert.equal(uninitHome.status, 'uninitialized')
    assert.equal(uninitHome.fallback, true)
    assert.equal(resolveHomepageStories(uninitHome, uninitHc).length, 53)
    assert.deepEqual(
      resolveHomepageStories(uninitHome, publishedRes).map((v) => v.id),
      ['hot-03', 'new-bench-drop', 'hot-40']
    )
    assert.deepEqual(resolveHomepageStories(uninitHome, publishedEmptyRes), [])

    // 4. Timeout, 500, malformed JSON, duplicate IDs, and missing config degrade cleanly to fallback
    const slowFetch: typeof fetch = (_url, init) =>
      new Promise((resolve, reject) => {
        // Simulate an open socket so Node stays alive for the unref'ed request deadline.
        const response = setTimeout(() => resolve(new Response(null, { status: 504 })), 1000)
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(response)
          reject(new DOMException('Aborted', 'AbortError'))
        }, { once: true })
      })
    const timedOut = await fetchStoreStories('high-custom', {
      env: BASE_ENV,
      timeoutMs: 25,
      fetchImpl: slowFetch,
    })
    assert.equal(timedOut.status, 'fallback')
    assert.equal(timedOut.reason, 'timeout')
    assert.equal(resolveHighCustomStories(timedOut).length, 53)

    const err500 = await fetchStoreStories('high-custom', {
      env: BASE_ENV,
      fetchImpl: async () => new Response('Server error', { status: 500 }),
    })
    assert.equal(err500.status, 'fallback')
    assert.equal(err500.reason, 'upstream_status')
    assert.equal(resolveHighCustomStories(err500).length, 53)

    const badJson = await fetchStoreStories('high-custom', {
      env: BASE_ENV,
      fetchImpl: async () =>
        new Response('not-json', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    })
    assert.equal(badJson.status, 'fallback')
    assert.equal(badJson.reason, 'invalid_payload')
    assert.equal(resolveHighCustomStories(badJson).length, 53)

    const dupIds = await fetchStoreStories('high-custom', {
      env: BASE_ENV,
      fetchImpl: async () =>
        Response.json({
          placement: 'high-custom',
          status: 'published',
          version: 6,
          updated_at: '2026-12-25T13:00:00.000Z',
          items: [makeStory({ id: 'dup-1' }), makeStory({ id: 'dup-1' })],
        }),
    })
    assert.equal(dupIds.status, 'fallback')
    assert.equal(dupIds.reason, 'schema_invalid')
    assert.equal(resolveHighCustomStories(dupIds).length, 53)

    const missingKey = await fetchStoreStories('homepage', {
      env: { MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000' },
    })
    assert.equal(missingKey.status, 'fallback')
    assert.equal(missingKey.reason, 'config_missing')
    assert.equal(resolveHomepageStories(missingKey).length, 53)
  })

  it('precisely allowlists stories:high-custom, stories:homepage, and / in revalidate-internal.ts while blocking wildcards and tampered requests', async () => {
    // Exact positive tag & path checks
    assert.equal(isAllowedRevalidateTag('stories:high-custom'), true)
    assert.equal(isAllowedRevalidateTag('stories:homepage'), true)
    assert.equal(isAllowedRevalidateTag('category-index'), true)
    assert.equal(isAllowedRevalidateTag('category-page:pcat_hc'), true)
    assert.equal(isAllowedRevalidatePath('/'), true)
    assert.equal(isAllowedRevalidatePath('/product-category/high-custom'), true)

    // Strict negative tag checks (zero wildcard creep)
    for (const badTag of [
      'stories:*',
      'stories:other',
      'stories:',
      'stories:high-custom:extra',
      'stories:homepage ',
      'stories:HIGH-CUSTOM',
      'products-all',
    ]) {
      assert.equal(
        isAllowedRevalidateTag(badTag),
        false,
        `Expected tag "${badTag}" to be rejected`
      )
    }

    // Strict negative path checks
    for (const badPath of [
      '//',
      '/?ref=1',
      '/#top',
      '/%2f',
      '/shop',
      '/admin',
      '/product-category/../admin',
      '/high-custom',
    ]) {
      assert.equal(
        isAllowedRevalidatePath(badPath),
        false,
        `Expected path "${badPath}" to be rejected`
      )
    }

    const calledTags: string[] = []
    const calledPaths: string[] = []
    const run = (req: Request) =>
      handleInternalRevalidatePost(req, {
        env: BASE_ENV,
        revalidateTagFn: (t) => calledTags.push(t),
        revalidatePathFn: (p) => calledPaths.push(p),
      })

    // Reject disallowed tag/path even with valid HMAC
    const rejectedTag = await run(
      signedRevalidateRequest({ tags: ['stories:other'], paths: ['/'] })
    )
    assert.equal(rejectedTag.status, 400)
    const rejectedPath = await run(
      signedRevalidateRequest({ tags: ['stories:homepage'], paths: ['/shop'] })
    )
    assert.equal(rejectedPath.status, 400)

    // Reject tampered signature for valid stories target
    const badSig = await run(
      signedRevalidateRequest(
        { tags: ['stories:homepage'], paths: ['/'] },
        { signature: 'b'.repeat(64) }
      )
    )
    assert.equal(badSig.status, 403)
    assert.equal(calledTags.length, 0)
    assert.equal(calledPaths.length, 0)

    // Accept exact stories:high-custom + /product-category/high-custom
    const hcOk = await run(
      signedRevalidateRequest({
        tags: ['stories:high-custom'],
        paths: ['/product-category/high-custom'],
      })
    )
    assert.equal(hcOk.status, 200)

    // Accept exact stories:homepage + /
    const homeOk = await run(
      signedRevalidateRequest({
        tags: ['stories:homepage'],
        paths: ['/'],
      })
    )
    assert.equal(homeOk.status, 200)
    assert.deepEqual(calledTags, ['stories:high-custom', 'stories:homepage'])
    assert.deepEqual(calledPaths, ['/product-category/high-custom', '/'])
  })

  it('renders HighCustomHotStoriesRail and HighCustomHotCatalogView in exact published order, hides on published empty [], and falls back to 53 items on uninitialized', () => {
    const HighCustomHotStoriesRail = loadStoriesRailComponent()

    // 1. Dynamic published order (note omitted, non-union category & tones)
    const ordered: HotStoryVideoItem[] = [
      makeStory({ id: 'hot-05', shortTitle: 'Fifth First' }),
      makeStory({ id: 'custom-alpha', shortTitle: 'Alpha Drop' }),
      makeStory({ id: 'hot-40', shortTitle: 'Forty Last' }),
    ]
    const dynamicHtml = renderToStaticMarkup(
      React.createElement(HighCustomHotStoriesRail, { videos: ordered })
    )
    const renderedIds = Array.from(
      dynamicHtml.matchAll(/data-video-id="([^"]+)"/g),
      (m) => m[1]
    )
    assert.deepEqual(renderedIds, ['hot-05', 'custom-alpha', 'hot-40'])
    assert.ok(dynamicHtml.includes('class="hc-stories-scope"'))
    assert.ok(dynamicHtml.includes('<h1 id="hc-hot-title" class="hc-heading">Trending Now</h1>'))
    assert.ok(dynamicHtml.includes('aria-label="Trending custom jewelry videos"'))

    // 2. Published empty list: rail renders literally empty markup (hidden, no fallback)
    const emptyHtml = renderToStaticMarkup(
      React.createElement(HighCustomHotStoriesRail, { videos: [] })
    )
    assert.equal(emptyHtml, '')

    // 3. HighCustomHotCatalogView (no liveConfig path)
    const HighCustomHotCatalogView = loadTsxModule<{
      HighCustomHotCatalogView: React.ComponentType<Record<string, unknown>>
    }>('components/hot/HighCustomHotCatalogView.tsx', {
      react: React,
      'react-dom': { createPortal: () => null },
      'next/link': {
        __esModule: true,
        default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) =>
          React.createElement('a', { href: String(href), ...rest }, children as React.ReactNode),
      },
      'lucide-react': {
        Loader2: () => React.createElement('svg'),
        RotateCcw: () => React.createElement('svg'),
        X: () => React.createElement('svg'),
      },
      '@/content/pages/hot': hotContent,
      '@/components/catalog/CatalogControlsClient': {
        CATALOG_SORT_OPTIONS: [],
        CatalogFilterList: () => null,
      },
      '@/components/catalog/WaterfallVideoContext': {
        WaterfallVideoProvider: ({ children }: { children: React.ReactNode }) =>
          React.createElement(React.Fragment, null, children),
      },
      '@/lib/catalog-api': catalogApi,
      '@/lib/seo-metadata': seoMetadata,
      '@/lib/waterfall-floating-filter': waterfallFloatingFilter,
      '@/lib/waterfall-layout': waterfallLayout,
      '@/lib/waterfall-virtualizer': waterfallVirtualizer,
      './HighCustomDailyStoryCard': { HighCustomDailyStoryCard: () => null },
      './HotStoryPlayer': { HotStoryPlayer: () => null },
      './HighCustomHotStoriesRail': { HighCustomHotStoriesRail },
      './HighCustomProductCard': {
        HighCustomProductCard: ({ product }: { product: { title: string } }) =>
          React.createElement('article', null, product.title),
      },
      './HotIcons': {
        HotCloseIcon: () => React.createElement('svg'),
        HotOutIcon: () => React.createElement('svg'),
        HotTuneIcon: () => React.createElement('svg'),
      },
      './hot-stories.css': {},
    }).HighCustomHotCatalogView

    const sampleCard = projectProductCard({
      id: 'prod_hc_712',
      handle: 'bespoke-piece',
      title: 'Bespoke Piece',
      thumbnail: 'https://img.3654u.top/c365/bespoke.webp',
      price: { amount: 150000, currency_code: 'usd' },
    })
    assert.ok(sampleCard)

    const catalogProps = {
      basePath: '/product-category/high-custom',
      categoryId: 'pcat_hc',
      breadcrumbs: [
        { label: 'Home', href: '/' },
        { label: 'Custom', href: '/product-category/high-custom' },
      ],
      params: { sort: 'menu_order' as const, page: 1, limit: 24 },
      result: {
        products: [sampleCard],
        count: 1,
        page: 1,
        limit: 24,
        totalPages: 1,
        resolvedCategory: null,
      },
      facets: { categories: [], hotTags: [], allTags: [], collections: [] },
      subcategories: [],
    }

    // Dynamic published order on HighCustomHotCatalogView
    const viewDynamicHtml = renderToStaticMarkup(
      React.createElement(HighCustomHotCatalogView, {
        ...catalogProps,
        stories: ordered,
      })
    )
    const viewDynamicIds = Array.from(
      viewDynamicHtml.matchAll(/data-video-id="([^"]+)"/g),
      (m) => m[1]
    )
    assert.deepEqual(viewDynamicIds, ['hot-05', 'custom-alpha', 'hot-40'])

    // Published empty list on HighCustomHotCatalogView: hides rail, keeps sr-only h1 + flush spacing
    const viewEmptyHtml = renderToStaticMarkup(
      React.createElement(HighCustomHotCatalogView, {
        ...catalogProps,
        stories: [],
      })
    )
    assert.equal(viewEmptyHtml.includes('data-testid="high-custom-hot-section"'), false)
    assert.equal(viewEmptyHtml.includes('data-testid="hot-story-card"'), false)
    assert.ok(viewEmptyHtml.includes('class="sr-only">Custom</h1>'))
    assert.ok(viewEmptyHtml.includes('hc-recommend-flush'))

    // Uninitialized fallback -> 53 static cards
    const viewFallbackHtml = renderToStaticMarkup(
      React.createElement(HighCustomHotCatalogView, {
        ...catalogProps,
        stories: resolveHighCustomStories({
          status: 'uninitialized',
          fallback: true,
          reason: 'uninitialized',
          placement: 'high-custom',
          version: null,
          updated_at: null,
          items: [],
        }),
      })
    )
    const fallbackIds = Array.from(
      viewFallbackHtml.matchAll(/data-video-id="([^"]+)"/g),
      (m) => m[1]
    )
    assert.equal(fallbackIds.length, 53)
    assert.equal(fallbackIds[0], 'hot-40')
    assert.equal(fallbackIds[52], 'hot-26')
  })

  it('renders dynamic Stories on high-custom liveConfig CategoryPageRenderer without leaking to other categories', () => {
    const HighCustomHotStoriesRail = loadStoriesRailComponent()
    const { CategoryPageRenderer } = loadTsxModule<{
      CategoryPageRenderer: React.ComponentType<Record<string, unknown>>
    }>('components/catalog/CategoryPageRenderer.tsx', {
      react: React,
      'next/link': {
        __esModule: true,
        default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) =>
          React.createElement('a', { href: String(href), ...rest }, children as React.ReactNode),
      },
      'lucide-react': {
        X: () => React.createElement('svg'),
      },
      '@/components/hot/HighCustomHotStoriesRail': { HighCustomHotStoriesRail },
      '@/components/storefront/StorefrontMediaPlaybackProvider': {
        StorefrontMediaPlaybackProvider: ({ children }: { children: React.ReactNode }) =>
          React.createElement(React.Fragment, null, children),
      },
      '@/components/tracking/CatalogSearchTracker': {
        CatalogSearchTracker: () => null,
      },
      '@/lib/catalog-api': catalogApi,
      '@/lib/seo-metadata': seoMetadata,
      '@/lib/waterfall-floating-filter': waterfallFloatingFilter,
      './CatalogControlsClient': {
        CatalogToolbarClient: () => React.createElement('div', { 'data-toolbar': 'true' }),
      },
      './CategoryFeaturedCarousel': {
        CategoryFeaturedCarousel: () => null,
      },
      './CategoryHeroBanner': {
        CategoryHeroBanner: () => React.createElement('section', { 'data-hero': 'true' }),
      },
      './CategoryWaterfallGrid': {
        CategoryWaterfallGrid: () => React.createElement('div', { 'data-waterfall': 'true' }),
      },
      './WaterfallFloatingFilterClient': {
        WaterfallFloatingFilterClient: () => null,
      },
    })

    const sampleCard = projectProductCard({
      id: 'prod_live_712',
      handle: 'live-pendant',
      title: 'Live Pendant',
      thumbnail: 'https://img.3654u.top/c365/live.webp',
      price: { amount: 180000, currency_code: 'usd' },
    })
    assert.ok(sampleCard)

    const baseConfig = defaultCategoryPage()
    const heroFirstConfig: CategoryPageConfigV1 = {
      ...baseConfig,
      sections: [
        {
          id: 'hero-top',
          type: 'hero_banner',
          width_mode: 'contained',
          desktop_aspect: '21:9',
          mobile_aspect: '4:5',
          autoplay_ms: 0,
          slides: [
            {
              id: 'slide-1',
              desktop_image_url: 'https://img.3654u.top/c365/hero.webp',
              alt: 'Custom Hero',
              focal_point: 'center',
              action: { type: 'none' },
              overlay: {
                enabled: false,
                tone: 'light_on_dark',
                position: 'bottom_left',
              },
            },
          ],
        },
        ...baseConfig.sections,
      ],
    }

    const commonProps = {
      basePath: '/product-category/high-custom',
      categoryName: 'Custom',
      breadcrumbs: [
        { label: 'Home', href: '/' },
        { label: 'Custom', href: '/product-category/high-custom' },
      ],
      params: { sort: 'menu_order' as const, page: 1, limit: 24 },
      result: {
        products: [sampleCard],
        count: 1,
        page: 1,
        limit: 24,
        totalPages: 1,
        resolvedCategory: null,
      },
      facets: { categories: [], hotTags: [], allTags: [], collections: [] },
      featuredCarousels: {},
    }

    const publishedStories = [
      makeStory({ id: 'live-story-1', shortTitle: 'Live One' }),
      makeStory({ id: 'live-story-2', shortTitle: 'Live Two' }),
    ]

    // 1. high-custom with liveConfig (no hero) + published stories: renders h2 rail in order + single h1
    const liveHtml = renderToStaticMarkup(
      React.createElement(CategoryPageRenderer, {
        ...commonProps,
        config: baseConfig,
        stories: publishedStories,
      })
    )
    assert.ok(liveHtml.includes('data-category-stories-rail="true"'))
    assert.deepEqual(
      Array.from(liveHtml.matchAll(/data-video-id="([^"]+)"/g), (m) => m[1]),
      ['live-story-1', 'live-story-2']
    )
    assert.equal((liveHtml.match(/<h1\b/g) ?? []).length, 1, 'Page must keep a single <h1>')
    assert.ok(liveHtml.includes('<h2 id="high-custom-hot-section-title" class="hc-heading">Trending Now</h2>'))
    assert.ok(liveHtml.includes('aria-label="Trending custom jewelry videos"'))

    // 2. high-custom with hero_banner at index 0: renders hero before stories rail
    const heroHtml = renderToStaticMarkup(
      React.createElement(CategoryPageRenderer, {
        ...commonProps,
        config: heroFirstConfig,
        stories: publishedStories,
      })
    )
    assert.ok(
      heroHtml.indexOf('data-hero="true"') <
        heroHtml.indexOf('data-category-stories-rail="true"')
    )

    // 3. high-custom with liveConfig + explicitly published empty []: hides rail
    const emptyLiveHtml = renderToStaticMarkup(
      React.createElement(CategoryPageRenderer, {
        ...commonProps,
        config: baseConfig,
        stories: [],
      })
    )
    assert.equal(emptyLiveHtml.includes('data-category-stories-rail="true"'), false)
    assert.equal(emptyLiveHtml.includes('data-testid="hot-story-card"'), false)

    // 4. Other category (no stories prop): zero stories rendered
    const otherCatHtml = renderToStaticMarkup(
      React.createElement(CategoryPageRenderer, {
        ...commonProps,
        basePath: '/product-category/ready-to-ship',
        categoryName: 'Ready to Ship',
        config: baseConfig,
      })
    )
    assert.equal(otherCatHtml.includes('data-category-stories-rail="true"'), false)
    assert.equal(otherCatHtml.includes('data-testid="hot-story-card"'), false)

    // 5. Category page route wires stories strictly to isHighCustomRoot and passes to BOTH renderers
    const categoryRouteSrc = readWebFile('src/app/product-category/[...slug]/page.tsx')
    assert.match(categoryRouteSrc, /isHighCustomRoot\s*=\s*isHighCustomRootCategory\(slug,\s*node\.handle\)/)
    assert.match(categoryRouteSrc, /isHighCustomRoot\s*\?\s*loadCachedStoreStories\('high-custom'\)/)
    assert.match(categoryRouteSrc, /<CategoryPageRenderer[\s\S]*stories=\{highCustomStories\}/)
    assert.match(categoryRouteSrc, /<HighCustomHotCatalogView[\s\S]*stories=\{highCustomStories\}/)
  })

  it('renders HomepageStoriesSection in the Fresh Drops slot, hides on published empty [], and inherits high-custom stories on uninitialized', () => {
    const HighCustomHotStoriesRail = loadStoriesRailComponent()
    const { HomepageStoriesSection } = loadTsxModule<{
      HomepageStoriesSection: React.ComponentType<{ videos: readonly HotStoryVideoItem[] }>
    }>('components/storefront/HomepageStoriesSection.tsx', {
      react: React,
      'next/link': {
        __esModule: true,
        default: ({ href, children, ...rest }: Record<string, unknown>) =>
          React.createElement('a', { href: String(href), ...rest }, children as React.ReactNode),
      },
      '@/components/hot/HighCustomHotStoriesRail': { HighCustomHotStoriesRail },
    })

    // 1. Explicitly empty list -> renders nothing
    assert.equal(
      renderToStaticMarkup(React.createElement(HomepageStoriesSection, { videos: [] })),
      ''
    )

    // 2. Non-empty -> renders pure-white editorial section with exact returned order, h2 heading, and View All link to /product-category/high-custom
    const homeItems = [
      makeStory({ id: 'home-story-a', shortTitle: 'Home Story A' }),
      makeStory({ id: 'home-story-b', shortTitle: 'Home Story B' }),
    ]
    const homeHtml = renderToStaticMarkup(
      React.createElement(HomepageStoriesSection, { videos: homeItems })
    )
    assert.ok(homeHtml.includes('data-home-stories-section="true"'))
    assert.ok(homeHtml.includes('data-testid="homepage-stories-section"'))
    assert.ok(homeHtml.includes('href="/product-category/high-custom"'))
    assert.deepEqual(
      Array.from(homeHtml.matchAll(/data-video-id="([^"]+)"/g), (m) => m[1]),
      ['home-story-a', 'home-story-b']
    )
    assert.equal((homeHtml.match(/<h1\b/g) ?? []).length, 0)
    assert.ok(homeHtml.includes('<h2 id="homepage-stories-section-title"'))

    // 3. Homepage page.tsx fetches both stories:homepage and stories:high-custom in parallel and resolves via resolveHomepageStories
    const homePageSrc = readWebFile('src/app/page.tsx')
    assert.match(homePageSrc, /fetchStoreStories\('homepage'\)/)
    assert.match(homePageSrc, /fetchStoreStories\('high-custom'\)/)
    assert.match(homePageSrc, /resolveHomepageStories\(\s*homepageStoriesResult,\s*highCustomStoriesResult\s*\)/)
    assert.match(homePageSrc, /homepageStories\.length > 0 \?[\s\S]*<HomepageStoriesSection videos=\{homepageStories\} \/>[\s\S]*: null/)

    // 4. Redline audit across all new and modified Lane B1 files: zero backdrop-blur & zero technical UI copy
    for (const rel of [
      'src/lib/stories-api.ts',
      'src/lib/revalidate-internal.ts',
      'src/components/hot/HighCustomHotStoriesRail.tsx',
      'src/components/hot/HighCustomHotCatalogView.tsx',
      'src/components/hot/hot-stories.css',
      'src/components/catalog/CategoryPageRenderer.tsx',
      'src/components/storefront/HomepageStoriesSection.tsx',
      'src/app/product-category/[...slug]/page.tsx',
      'src/app/page.tsx',
    ]) {
      const src = readWebFile(rel)
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${rel} must never introduce backdrop-blur or backdrop-filter`
      )
    }

    for (const uiRel of [
      'src/components/hot/HighCustomHotStoriesRail.tsx',
      'src/components/storefront/HomepageStoriesSection.tsx',
    ]) {
      const src = readWebFile(uiRel)
      assert.equal(
        /\bR2\b|\bCDN\b|\bMedusa\b|\bAPI\b/.test(src),
        false,
        `${uiRel} must not leak technical terms into customer-facing UI`
      )
    }

    // 5. HighCustomHotStoriesRail implements IntersectionObserver viewport video loading, modal pause mutex, and decoder release
    const railSrc = readWebFile('src/components/hot/HighCustomHotStoriesRail.tsx')
    assert.match(railSrc, /new IntersectionObserver\(/)
    assert.match(railSrc, /preload="metadata"/)
    assert.match(railSrc, /shouldMountStoryCardVideo/)
    assert.match(railSrc, /shouldPlayStoryCardVideo/)
    assert.match(railSrc, /isPlayerOpen/)
    assert.match(railSrc, /releaseStoryCardVideoElement/)
  })
})
