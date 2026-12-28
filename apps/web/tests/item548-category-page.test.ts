import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import {
  CARD_STYLE_PRESETS,
  CATEGORY_PREVIEW_HEADERS,
  CategoryPageConfigV1,
  defaultCategoryPage,
} from '@d4u/contracts/category-page'
import nextConfig from '../next.config.ts'
import robots from '../src/app/robots.ts'
import * as catalogApi from '../src/lib/catalog-api.ts'
import {
  CATEGORY_PAGE_CONFIG_TIMEOUT_MS,
  fetchCategoryPageConfig,
} from '../src/lib/category-page-api.ts'
import {
  CATEGORY_PREVIEW_COOKIE_NAME,
  CATEGORY_PREVIEW_COOKIE_PATH,
  buildAdminCategoryHandoffUrl,
  handleCategoryPreviewExchangePost,
  handleCategoryPreviewSnapshotGet,
  projectFeaturedCarouselsMap,
} from '../src/lib/category-preview-bff.ts'
import * as seoMetadata from '../src/lib/seo-metadata.ts'
import * as waterfallFloatingFilter from '../src/lib/waterfall-floating-filter.ts'
import { isContactChannelsExcludedRoute } from '../src/lib/contact-channels-routes.ts'
import { shouldShowMobileBottomTabBar } from '../src/lib/mobile-tabbar.ts'
import {
  isCategoryPreviewApiPath,
  isCategoryPreviewPath,
  isStorefrontPreviewPath,
} from '../src/lib/preview-orders-path.ts'
import {
  handleInternalRevalidatePost,
  REVALIDATE_INTERNAL_HEADERS,
} from '../src/lib/revalidate-internal.ts'
import { shouldSetSmsSeedForRequest } from '../src/lib/sms-rotation.ts'
import { projectProductCard } from '../src/lib/storefront-api.ts'
import { isSensitivePrivacyRoute } from '../src/lib/tracking/clarity.ts'
import { sanitizeGa4PageLocation } from '../src/lib/tracking/ga4.ts'
import {
  computeWaterfallAspectRatio,
  computeWaterfallMetaHeightPx,
  getCollectionColumnCount,
  getWaterfallDensityGapPx,
  resolveProductCardStyle,
} from '../src/lib/waterfall-layout.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const BASE_ENV = {
  NODE_ENV: 'production',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_123',
  CATEGORY_PREVIEW_INTERNAL_SECRET: 'cat_preview_secret_test_value',
  STOREFRONT_REVALIDATE_INTERNAL_SECRET: 'revalidate_secret_test_value',
}

function readWebFile(relPath: string): string {
  return readFileSync(path.join(WEB_ROOT, relPath), 'utf8')
}

function signedRevalidateRequest(
  body: unknown,
  options: {
    secret?: string
    headerSecret?: string
    timestamp?: string
    signature?: string
    contentType?: string
  } = {}
): Request {
  const secret = options.secret ?? BASE_ENV.STOREFRONT_REVALIDATE_INTERNAL_SECRET
  const rawBody = typeof body === 'string' ? body : JSON.stringify(body)
  const timestamp = options.timestamp ?? String(Date.now())
  const signature =
    options.signature ??
    createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')

  const headers = new Headers({
    'Content-Type': options.contentType ?? 'application/json',
    [REVALIDATE_INTERNAL_HEADERS.secret]: options.headerSecret ?? secret,
    [REVALIDATE_INTERNAL_HEADERS.timestamp]: timestamp,
    [REVALIDATE_INTERNAL_HEADERS.signature]: signature,
  })
  return new Request('https://www.365d4u.com/api/internal/revalidate', {
    method: 'POST',
    headers,
    body: rawBody,
  })
}

describe('Item 548: Declarative Category Page (0.00 CLS, Silent Fallback, Revalidate & Preview Security)', () => {
  it('computes deterministic computeWaterfallMetaHeightPx across all 4 official presets on mobile and desktop', () => {
    assert.deepEqual(Object.keys(CARD_STYLE_PRESETS), [
      'atelier_default',
      'gallery_minimal',
      'editorial_bordered',
      'compact_catalog',
    ])

    // 1. atelier_default matches baseline 74px mobile / 78px desktop
    assert.equal(computeWaterfallMetaHeightPx({ preset: 'atelier_default' }, 390), 74)
    assert.equal(computeWaterfallMetaHeightPx({ preset: 'atelier_default' }, 1280), 78)

    // 2. gallery_minimal (image + 1-line title only, no price/CTA)
    assert.equal(computeWaterfallMetaHeightPx({ preset: 'gallery_minimal' }, 390), 30)
    assert.equal(computeWaterfallMetaHeightPx({ preset: 'gallery_minimal' }, 1280), 34)

    // 3. editorial_bordered (hairline surface padding + 1-line title + deposit)
    assert.equal(computeWaterfallMetaHeightPx({ preset: 'editorial_bordered' }, 390), 86)
    assert.equal(computeWaterfallMetaHeightPx({ preset: 'editorial_bordered' }, 1280), 94)

    // 4. compact_catalog (2-line title + price without deposit/quote)
    assert.equal(computeWaterfallMetaHeightPx({ preset: 'compact_catalog' }, 390), 76)
    assert.equal(computeWaterfallMetaHeightPx({ preset: 'compact_catalog' }, 1280), 82)

    // Pure image-only override returns 0px footer
    assert.equal(
      computeWaterfallMetaHeightPx(
        {
          preset: 'gallery_minimal',
          visibility: { show_title: false, show_price: false, show_quote_cta: false },
        },
        1280
      ),
      0
    )

    // Aspect ratio overrides & density/column helpers
    assert.equal(computeWaterfallAspectRatio({ video_url: null }, '4:5').ratio, 0.8)
    assert.equal(computeWaterfallAspectRatio({ video_url: null }, '3:4').ratio, 0.75)
    assert.equal(computeWaterfallAspectRatio({ video_url: null }, '1:1').ratio, 1)
    assert.equal(getWaterfallDensityGapPx('compact', 1280), 14)
    assert.equal(getWaterfallDensityGapPx('balanced', 1280), 20)
    assert.equal(getWaterfallDensityGapPx('airy', 1280), 24)
    assert.equal(getCollectionColumnCount(390, { mobile: 1, tablet: 2, desktop: 5 }), 1)
    assert.equal(getCollectionColumnCount(800, { mobile: 1, tablet: 2, desktop: 5 }), 2)
    assert.equal(getCollectionColumnCount(1280, { mobile: 1, tablet: 2, desktop: 5 }), 5)
    assert.equal(resolveProductCardStyle({ preset: 'gallery_minimal' }).visibility.show_price, false)
  })

  it('silently falls back to null on 1500ms timeout, upstream 5xx, unpublished config, or invalid schema', async () => {
    assert.equal(CATEGORY_PAGE_CONFIG_TIMEOUT_MS, 1500)

    // 1. Timeout fallback (aborts cleanly)
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    const timedOut = await fetchCategoryPageConfig('pcat_hc', {
      env: BASE_ENV,
      timeoutMs: 25,
      fetchImpl: slowFetch,
    })
    assert.equal(timedOut, null)

    // 2. Upstream 500 fallback
    const serverErr = await fetchCategoryPageConfig('pcat_hc', {
      env: BASE_ENV,
      fetchImpl: async () => new Response('Internal error', { status: 500 }),
    })
    assert.equal(serverErr, null)

    // 3. Invalid schema fallback
    const badSchema = await fetchCategoryPageConfig('pcat_hc', {
      env: BASE_ENV,
      fetchImpl: async () =>
        Response.json({
          category: { id: 'pcat_hc', handle: 'high-custom', name: 'High Custom', description: null },
          live_version: 2,
          config: { schema_version: 99, sections: [] },
        }),
    })
    assert.equal(badSchema, null)

    // 4. Valid published config passes validation and attaches cache tag
    let seenTag: string[] | undefined
    const valid = await fetchCategoryPageConfig('pcat_hc', {
      env: BASE_ENV,
      fetchImpl: async (_url, init) => {
        const nextInit = init as RequestInit & { next?: { tags?: string[] } }
        seenTag = nextInit?.next?.tags
        return Response.json({
          category: { id: 'pcat_hc', handle: 'high-custom', name: 'High Custom', description: 'Bespoke' },
          live_version: 3,
          config: defaultCategoryPage(),
          config_sha256: 'abc123',
          featured_carousels: {},
        })
      },
    })
    assert.ok(valid)
    assert.equal(valid.live_version, 3)
    assert.equal(Object.getPrototypeOf(valid.featured_carousels), Object.prototype)
    assert.deepEqual(seenTag, ['category-page:pcat_hc'])
  })

  it('enforces constant-time secret, HMAC signature, timestamp window, and strict tag/path allowlists on /api/internal/revalidate', async () => {
    const tags: string[] = []
    const paths: string[] = []
    const run = (req: Request) =>
      handleInternalRevalidatePost(req, {
        env: BASE_ENV,
        revalidateTagFn: (t) => tags.push(t),
        revalidatePathFn: (p) => paths.push(p),
      })

    // Wrong secret -> 403
    const badSecretRes = await run(
      signedRevalidateRequest(
        { tags: ['category-index'], paths: ['/product-category/high-custom'] },
        { headerSecret: 'wrong_secret' }
      )
    )
    assert.equal(badSecretRes.status, 403)

    // Tampered HMAC signature -> 403
    const badSigRes = await run(
      signedRevalidateRequest(
        { tags: ['category-index'], paths: ['/product-category/high-custom'] },
        { signature: 'a'.repeat(64) }
      )
    )
    assert.equal(badSigRes.status, 403)

    // Stale timestamp (> 5 min) -> 403
    const staleRes = await run(
      signedRevalidateRequest(
        { tags: ['category-index'] },
        { timestamp: String(Date.now() - 10 * 60 * 1000) }
      )
    )
    assert.equal(staleRes.status, 403)

    // Disallowed tag -> 400
    const badTagRes = await run(
      signedRevalidateRequest({ tags: ['products-all'] })
    )
    assert.equal(badTagRes.status, 400)

    // Path traversal / non-category path -> 400
    for (const evilPath of [
      '/product-category/../admin',
      '/product-category/high-custom?foo=1',
      '/shop',
      '/product-category//high-custom',
      '/product-category/high-custom%2f..',
    ]) {
      const badPathRes = await run(
        signedRevalidateRequest({ paths: [evilPath] })
      )
      assert.equal(badPathRes.status, 400, `Expected 400 for path ${evilPath}`)
    }

    assert.equal(tags.length, 0)
    assert.equal(paths.length, 0)

    // Valid signed request -> 200 and executes revalidateTag + revalidatePath (including Stories targets)
    const okRes = await run(
      signedRevalidateRequest({
        tags: ['category-page:pcat_hc', 'category-index', 'stories:high-custom', 'stories:homepage'],
        paths: ['/product-category/high-custom', '/'],
      })
    )
    assert.equal(okRes.status, 200)
    assert.deepEqual(tags, [
      'category-page:pcat_hc',
      'category-index',
      'stories:high-custom',
      'stories:homepage',
    ])
    assert.deepEqual(paths, ['/product-category/high-custom', '/'])
  })

  it('uses the production admin /app route for handoff and preserves explicit admin base paths', () => {
    for (const ADMIN_CONSOLE_URL of [undefined, 'https://madmin.365d4u.com', 'https://madmin.365d4u.com/app/']) {
      assert.equal(buildAdminCategoryHandoffUrl('cpd_123', { ...BASE_ENV, ADMIN_CONSOLE_URL }),
        'https://madmin.365d4u.com/app/preview/category/cpd_123')
    }
    assert.equal(buildAdminCategoryHandoffUrl('cpd_123', { ADMIN_CONSOLE_URL: 'https://admin.example.com/custom' }),
      'https://admin.example.com/custom/preview/category/cpd_123')
  })

  it('rejects Origin: null (even with trusted Referer) and untrusted origins on /preview/category/api/exchange, and sets HttpOnly cookie scoped to /preview/category', async () => {
    const validCode = 'A'.repeat(43)
    const validToken = 'B'.repeat(43)

    // Origin: null MUST fail closed even alongside trusted madmin Referer
    const opaqueOriginRes = await handleCategoryPreviewExchangePost(
      new Request('https://www.365d4u.com/preview/category/api/exchange', {
        method: 'POST',
        headers: {
          Origin: 'null',
          Referer: 'https://madmin.365d4u.com/app/preview/category/cpd_123',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: `code=${validCode}`,
      }),
      { env: BASE_ENV }
    )
    assert.equal(opaqueOriginRes.status, 403)

    // Untrusted origin -> 403
    const evilOriginRes = await handleCategoryPreviewExchangePost(
      new Request('https://www.365d4u.com/preview/category/api/exchange', {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example.com',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: `code=${validCode}`,
      }),
      { env: BASE_ENV }
    )
    assert.equal(evilOriginRes.status, 403)

    // Trusted madmin origin -> 303 redirect + HttpOnly cookie scoped to /preview/category + preview headers
    let capturedInternalHeader = ''
    const okRes = await handleCategoryPreviewExchangePost(
      new Request('https://www.365d4u.com/preview/category/api/exchange', {
        method: 'POST',
        headers: {
          Origin: 'https://madmin.365d4u.com',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: `code=${validCode}`,
      }),
      {
        env: BASE_ENV,
        fetchImpl: async (_url, init) => {
          const h = new Headers(init?.headers)
          capturedInternalHeader = h.get(CATEGORY_PREVIEW_HEADERS.internal) ?? ''
          return Response.json({
            draft_id: 'cpd_123',
            preview_token: validToken,
            expires_at: new Date(Date.now() + 300_000).toISOString(),
          })
        },
      }
    )
    assert.equal(okRes.status, 303)
    assert.equal(capturedInternalHeader, BASE_ENV.CATEGORY_PREVIEW_INTERNAL_SECRET)
    assert.equal(okRes.headers.get('location'), '/preview/category/cpd_123')
    assert.equal(okRes.headers.get('cache-control'), 'private, no-store')
    assert.equal(okRes.headers.get('x-robots-tag'), 'noindex, nofollow')
    assert.equal(okRes.headers.get('x-d4u-preview-mode'), '1')
    const setCookie = okRes.headers.get('set-cookie') ?? ''
    assert.ok(setCookie.includes(`${CATEGORY_PREVIEW_COOKIE_NAME}=${validToken}`))
    assert.ok(setCookie.includes(`Path=${CATEGORY_PREVIEW_COOKIE_PATH}`))
    assert.ok(setCookie.includes('HttpOnly'))
    assert.ok(setCookie.includes('SameSite=Strict'))

    // Snapshot GET without cookie -> 401
    const unauthSnap = await handleCategoryPreviewSnapshotGet(
      new Request('https://www.365d4u.com/preview/category/api/cpd_123'),
      'cpd_123',
      { env: BASE_ENV }
    )
    assert.equal(unauthSnap.status, 401)
  })

  it('isolates /preview/category across path predicates, contact channels, GA4, Clarity, robots.ts, next.config.ts, and enforces zero backdrop effects', async () => {
    assert.equal(isCategoryPreviewPath('/preview/category/cpd_123'), true)
    assert.equal(isCategoryPreviewApiPath('/preview/category/api/exchange'), true)
    assert.equal(isStorefrontPreviewPath('/preview/category/cpd_123'), true)
    assert.equal(isContactChannelsExcludedRoute('/preview/category/cpd_123'), true)
    assert.equal(shouldSetSmsSeedForRequest('/preview/category/cpd_123', 'GET'), false)
    assert.equal(shouldShowMobileBottomTabBar('/preview/category/cpd_123'), false)
    assert.equal(isSensitivePrivacyRoute('/preview/category/cpd_123'), true)
    assert.equal(sanitizeGa4PageLocation('/preview/category/cpd_123').isPrivateRoute, true)

    const robotRules = robots().rules
    const disallow = Array.isArray(robotRules)
      ? robotRules.flatMap((r) => (Array.isArray(r.disallow) ? r.disallow : [r.disallow]))
      : Array.isArray(robotRules.disallow)
        ? robotRules.disallow
        : [robotRules.disallow]
    assert.ok(disallow.includes('/preview/category'))

    const headersList = await nextConfig.headers!()
    const catPreviewRule = headersList.find((r) => r.source === '/preview/category/:path*')
    assert.ok(catPreviewRule, 'Missing /preview/category/:path* headers rule in next.config.ts')
    assert.ok(
      catPreviewRule.headers.some((h) => h.key === 'X-Robots-Tag' && h.value === 'noindex, nofollow')
    )
    assert.ok(
      catPreviewRule.headers.some((h) => h.key === 'Cache-Control' && h.value === 'private, no-store')
    )

    // Zero backdrop effects across all new/modified catalog & preview components
    for (const rel of [
      'src/components/catalog/CategoryPageRenderer.tsx',
      'src/components/catalog/CategoryHeroBanner.tsx',
      'src/components/catalog/CategoryFeaturedCarousel.tsx',
      'src/components/catalog/CatalogBrowseView.tsx',
      'src/components/catalog/CategoryWaterfallGrid.tsx',
      'src/components/catalog/WaterfallProductCard.tsx',
      'src/app/preview/category/[id]/page.tsx',
    ]) {
      const src = readWebFile(rel)
      assert.equal(
        /backdrop-(?:blur|filter)/i.test(src),
        false,
        `${rel} must never introduce backdrop effects`
      )
    }
  })

  it('guards against JS prototype chain keys (constructor, toString, __proto__, prototype) in contract, mappers, and CategoryPageRenderer SSR (published + preview)', () => {
    const base = defaultCategoryPage()
    const mainSection = base.sections[0]

    // 1) Contract rejects reserved prototype keys for featured_carousel and other sections
    for (const badId of ['constructor', '__proto__', 'prototype', 'toString']) {
      const parsed = CategoryPageConfigV1.safeParse({
        ...base,
        sections: [
          {
            id: badId,
            type: 'featured_carousel',
            source: { kind: 'sort_top', sort: 'popularity' },
          },
          mainSection,
        ],
      })
      assert.equal(parsed.success, false, `Expected contract to reject carousel id "${badId}"`)
    }

    // 2) Mapper strips prototype keys while returning an RSC-safe plain object
    const rawMap = JSON.parse(
      '{"constructor":[{"id":"p1","handle":"h1","title":"T1"}],"toString":[{"id":"p2","handle":"h2","title":"T2"}],"__proto__":[{"id":"p3","handle":"h3","title":"T3"}],"prototype":[{"id":"p4","handle":"h4","title":"T4"}],"valueOf":[{"id":"p5","handle":"h5","title":"T5"}]}'
    )
    const mapped = projectFeaturedCarouselsMap(rawMap)
    assert.equal(Object.getPrototypeOf(mapped), Object.prototype)
    assert.deepEqual(Object.keys(mapped), [])

    // 3) Transpile and load real CategoryPageRenderer.tsx for direct SSR + helper verification
    const rendererSource = readWebFile('src/components/catalog/CategoryPageRenderer.tsx')
    const { outputText } = ts.transpileModule(rendererSource, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
      },
    })
    const rendererMod = {
      exports: {} as {
        CategoryPageRenderer: React.ComponentType<Record<string, unknown>>
        getFeaturedCarouselProducts: (
          map: Record<string, unknown[]> | null | undefined,
          sectionId: string
        ) => unknown[]
      },
    }
    let carouselRenderCount = 0
    const receivedExcludedCounts: number[] = []
    const mocks: Record<string, unknown> = {
      react: React,
      'next/link': {
        default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) =>
          React.createElement('a', { href: String(href), ...rest }, children as React.ReactNode),
      },
      'lucide-react': {
        X: (props: Record<string, unknown>) => React.createElement('svg', props),
      },
      '@/components/hot/HighCustomHotStoriesRail': {
        HighCustomHotStoriesRail: ({ videos }: { videos?: Array<{ id: string }> }) =>
          videos && videos.length > 0
            ? React.createElement('section', {
                'data-testid': 'high-custom-hot-section',
                'data-story-ids': videos.map((v) => v.id).join(','),
              })
            : null,
      },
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
        CategoryFeaturedCarousel: () => {
          carouselRenderCount += 1
          return React.createElement('section', { 'data-featured-carousel': 'true' })
        },
      },
      './CategoryHeroBanner': {
        CategoryHeroBanner: () => React.createElement('section', { 'data-hero': 'true' }),
      },
      './CategoryWaterfallGrid': {
        CategoryWaterfallGrid: (props: {
          initialProducts: Array<{ title: string }>
          excludedProductIds?: string[]
        }) => {
          receivedExcludedCounts.push(props.excludedProductIds?.length ?? 0)
          return React.createElement(
            'div',
            { 'data-waterfall-grid': 'true' },
            props.initialProducts.map((p) => p.title).join(',')
          )
        },
      },
      './WaterfallFloatingFilterClient': {
        WaterfallFloatingFilterClient: () => null,
      },
    }
    new Function('require', 'module', 'exports', 'React', outputText)(
      (spec: string) => {
        if (spec in mocks) return mocks[spec]
        throw new Error(`Unexpected import ${spec} in CategoryPageRenderer.tsx`)
      },
      rendererMod,
      rendererMod.exports,
      React
    )
    const { CategoryPageRenderer, getFeaturedCarouselProducts } = rendererMod.exports

    // Own-property + Array.isArray accessor never leaks inherited prototype functions
    for (const key of ['constructor', 'toString', '__proto__', 'prototype', 'valueOf']) {
      assert.deepEqual(getFeaturedCarouselProducts(mapped, key), [])
    }

    // 4) SSR rendering of CategoryPageRenderer in both published & preview modes never crashes
    const unsafeConfig = {
      ...base,
      sections: [
        {
          id: 'constructor',
          type: 'featured_carousel',
          source: { kind: 'sort_top', sort: 'popularity' },
          limit: 8,
          card_ratio: '4:5',
          deduplicate_in_main_grid: true,
        },
        {
          id: 'toString',
          type: 'featured_carousel',
          source: { kind: 'sort_top', sort: 'popularity' },
          limit: 8,
          card_ratio: '4:5',
          deduplicate_in_main_grid: true,
        },
        {
          id: '__proto__',
          type: 'featured_carousel',
          source: { kind: 'sort_top', sort: 'popularity' },
          limit: 8,
          card_ratio: '4:5',
          deduplicate_in_main_grid: true,
        },
        mainSection,
      ],
    } as unknown as CategoryPageConfigV1

    const sampleCard = projectProductCard({
      id: 'prod_safe_1',
      handle: 'safe-pendant',
      title: 'Safe Pendant',
      thumbnail: 'https://img.3654u.top/c365/safe.webp',
      price: { amount: 120000, currency_code: 'usd' },
    })
    assert.ok(sampleCard, 'Expected sample CatalogProductCard to project cleanly')

    const baseProps = {
      config: unsafeConfig,
      basePath: '/product-category/high-custom',
      categoryName: 'High Custom',
      breadcrumbs: [
        { label: 'Home', href: '/' },
        { label: 'High Custom', href: '/product-category/high-custom' },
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
      featuredCarousels: mapped,
    }

    for (const previewMode of [false, true]) {
      const html = renderToStaticMarkup(
        React.createElement(CategoryPageRenderer, {
          ...baseProps,
          previewMode,
        })
      )
      assert.ok(
        html.includes('data-category-page-renderer="true"'),
        `Expected CategoryPageRenderer SSR HTML in previewMode=${previewMode}`
      )
      assert.ok(
        html.includes('Safe Pendant'),
        `Expected main catalog product to render in previewMode=${previewMode}`
      )
    }
    assert.equal(carouselRenderCount, 0)
    assert.deepEqual(receivedExcludedCounts, [0, 0])
  })
})
