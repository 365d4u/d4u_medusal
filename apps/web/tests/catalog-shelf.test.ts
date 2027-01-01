import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { fetchCatalogBrowse, parseShopSearchParams } from '../src/lib/catalog-api.ts'
import { handleCatalogShelfQuery } from '../src/lib/catalog-shelf-bff.ts'
import * as floatingContactBus from '../src/lib/floating-contact-bus.ts'
import * as highCustomPinsApi from '../src/lib/high-custom-pins-api.ts'
import * as mediaUrlLib from '../src/lib/media-url.ts'
import * as responsiveImagesLib from '../src/lib/responsive-images.ts'
import * as siteAssetsLib from '../src/lib/site-assets.ts'
import { fetchHomepageData, type CatalogProductCard } from '../src/lib/storefront-api.ts'
import {
  composeNewArrivalShelfItems,
  resolveDailyStoryCardHeading,
  resolveWhatsHotViewAllHref,
  type WhatsHotShelfItem,
} from '../src/lib/whats-hot.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

const env = {
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_shelf',
}

function makeRawProduct(num: number) {
  return {
    id: `prod_hc_${String(num).padStart(3, '0')}`,
    handle: `custom-piece-${num}`,
    title: `Custom Iced Piece ${num}`,
    subtitle: null,
    thumbnail: `https://img.3654u.top/c365/2026/09/piece-${num}.webp`,
    cover_video_url: `https://img.3654u.top/c365/2026/09/piece-${num}-cover.mp4`,
    cover_video_width: 720,
    cover_video_height: 1280,
    currency_code: 'usd',
    from_price: null,
    requires_quote: true,
    in_stock: true,
  }
}

function makeRawDailyStoryPin(num: number, position: number, category: string | null = 'pendant') {
  return {
    pin_id: `pin_story_${num}`,
    position,
    kind: 'daily_story',
    id: `story_${num}`,
    category,
    title: num % 2 === 0 ? `Iced Daily Piece ${num}` : '',
    cover_image_url: `https://img.3654u.top/c365/2026/09/story-${num}.webp`,
    cover_video_url: `https://img.3654u.top/c365/2026/09/story-${num}-cover.mp4`,
    full_video_url: `https://img.3654u.top/c365/2026/09/story-${num}-full.mp4`,
    cover_image_width: 720,
    cover_image_height: 1280,
    cover_video_width: 720,
    cover_video_height: 1280,
    full_video_width: 720,
    full_video_height: 1280,
    duration_sec: 15,
    quote_cta: true,
    deposit_hint: 'Start with $100 deposit',
  }
}

function makeRawProductPin(num: number, position: number) {
  return {
    pin_id: `pin_prod_${num}`,
    position,
    kind: 'product',
    product: makeRawProduct(num),
  }
}

function mockCatalog(
  slug = 'new-arrival-2026',
  available = true,
  options: {
    pinsResponse?: Record<string, unknown> | null
    pinsStatus?: number
    catalogProducts?: unknown[]
  } = {}
) {
  const requests: URLSearchParams[] = []
  const pinRequests: string[] = []
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input))
    if (url.searchParams.get('action') === 'homepage_settings') {
      const tab = (slug: string) => ({ slug, name: slug })
      return Response.json({
        hot_tags: [
          { id: 199, slug, name: slug === 'new-arrival' ? 'New Arrival' : 'New Arrival 2026!!' },
          ...['lady', 'under-500', 'flash-sale', 'all'].map(tab),
        ],
        collections: ['3d-twine', 'bold-jersey', 'cursive', 'fancy-logo'].map(tab),
      })
    }
    if (url.pathname === '/store/catalog/high-custom-pins') {
      pinRequests.push(url.pathname + url.search)
      if (options.pinsStatus && options.pinsStatus >= 400) {
        return new Response('upstream error', { status: options.pinsStatus })
      }
      if (options.pinsResponse) {
        return Response.json(options.pinsResponse)
      }
      return Response.json({ enabled: false, degraded: false, category: null, items: [] })
    }
    if (url.pathname === '/store/product-categories') {
      if (!available) throw new Error('Category service unavailable')
      return Response.json({
        product_categories: [
          { id: 'pcat_other', name: 'Other', handle: 'other' },
          { id: 'pcat_custom', name: 'Custom', handle: 'high-custom' },
        ],
      })
    }
    if (url.pathname === '/store/catalog/products') {
      requests.push(url.searchParams)
      const list = options.catalogProducts ?? []
      return Response.json({ products: list, count: list.length })
    }
    return Response.json({ products: [], count: 0 })
  }
  return { requests, pinRequests, fetchImpl, env }
}

for (const slug of ['new-arrival-2026', 'new-arrival', 'new-arrivals']) {
  test(`${slug} uses Custom newest first in SSR and on tab switch when pins are empty`, async () => {
    const mock = mockCatalog(slug)
    const home = await fetchHomepageData(mock)
    assert.deepEqual(home.hotTags[0], {
      id: '199', slug, name: 'New Arrival', href: '/product-category/high-custom', count: 0,
    })
    assert.deepEqual(mock.pinRequests.splice(0), ['/store/catalog/high-custom-pins'])
    const expected = 'category_id=pcat_custom&sort=date&limit=12'
    assert.deepEqual(mock.requests.splice(0).map(String).sort(), [
      expected, 'feed=live&limit=12', 'legacy_collection=3d-twine&sort=date&limit=12',
    ])
    const response = await handleCatalogShelfQuery(
      new Request(`https://www.365d4u.com/shop/api/catalog-shelf?kind=tag&key=${slug}`), mock
    )
    assert.equal(response.status, 200)
    assert.deepEqual(mock.pinRequests, ['/store/catalog/high-custom-pins'])
    assert.deepEqual(mock.requests.map(String), [expected])
  })
}

for (const slug of ['new-arrival-2026', 'new-arrival', 'new-arrivals']) {
  test(`${slug} aligns 1:1 with top 12 high-custom-pins (4 products + 8 daily_story) in both SSR and BFF`, async () => {
    const pinsPayload = {
      enabled: true,
      degraded: false,
      category: null,
      items: [
        makeRawProductPin(1, 0),
        makeRawProductPin(2, 1),
        makeRawProductPin(3, 2),
        makeRawProductPin(4, 3),
        ...Array.from({ length: 10 }, (_, idx) =>
          makeRawDailyStoryPin(idx + 5, idx + 4, idx % 2 === 0 ? 'pendant' : 'chain')
        ),
      ],
    }

    const mock = mockCatalog(slug, true, {
      pinsResponse: pinsPayload,
      catalogProducts: [makeRawProduct(99)],
    })

    const home = await fetchHomepageData(mock)
    assert.equal(home.initialHotTagItems.length, 12)
    assert.equal(home.initialHotTagProducts.length, 4)

    const expectedOrder = [
      'product:prod_hc_001',
      'product:prod_hc_002',
      'product:prod_hc_003',
      'product:prod_hc_004',
      'daily_story:story_5',
      'daily_story:story_6',
      'daily_story:story_7',
      'daily_story:story_8',
      'daily_story:story_9',
      'daily_story:story_10',
      'daily_story:story_11',
      'daily_story:story_12',
    ]
    const formatItems = (items: readonly WhatsHotShelfItem[]) =>
      items.map((entry) =>
        entry.kind === 'product'
          ? `product:${entry.product.id}`
          : `daily_story:${entry.story.id}`
      )

    assert.deepEqual(formatItems(home.initialHotTagItems), expectedOrder)
    // When pins already satisfy all 12 slots, skip redundant high-custom backfill query
    assert.deepEqual(mock.requests.splice(0).map(String).sort(), [
      'feed=live&limit=12',
      'legacy_collection=3d-twine&sort=date&limit=12',
    ])

    // Client tab switch BFF returns 100% identical mixed 12-item sequence
    const bffRes = await handleCatalogShelfQuery(
      new Request(`https://www.365d4u.com/shop/api/catalog-shelf?kind=tag&key=${slug}`),
      mock
    )
    assert.equal(bffRes.status, 200)
    const bffJson = (await bffRes.json()) as {
      items: WhatsHotShelfItem[]
      products: CatalogProductCard[]
    }
    assert.deepEqual(formatItems(bffJson.items), expectedOrder)
    assert.deepEqual(
      bffJson.products.map((p) => p.id),
      home.initialHotTagProducts.map((p) => p.id)
    )
    assert.equal(mock.requests.length, 0)
  })
}

test('backfills from newest high-custom products with deduplication when pins have fewer than 12 items', async () => {
  const pinsPayload = {
    enabled: true,
    degraded: false,
    category: null,
    items: [
      makeRawProductPin(1, 0),
      makeRawDailyStoryPin(10, 1, 'ring'),
      makeRawProductPin(2, 2),
      makeRawDailyStoryPin(11, 3, 'chain'),
    ],
  }
  const catalogProducts = [
    makeRawProduct(2), // duplicate of pinned prod_hc_002 -> must be skipped
    makeRawProduct(1), // duplicate of pinned prod_hc_001 -> must be skipped
    ...Array.from({ length: 10 }, (_, idx) => makeRawProduct(idx + 20)),
  ]
  const mock = mockCatalog('new-arrival-2026', true, {
    pinsResponse: pinsPayload,
    catalogProducts,
  })

  const home = await fetchHomepageData(mock)
  assert.equal(home.initialHotTagItems.length, 12)
  assert.deepEqual(
    home.initialHotTagItems.map((item) =>
      item.kind === 'product' ? item.product.id : item.story.id
    ),
    [
      'prod_hc_001',
      'story_10',
      'prod_hc_002',
      'story_11',
      'prod_hc_020',
      'prod_hc_021',
      'prod_hc_022',
      'prod_hc_023',
      'prod_hc_024',
      'prod_hc_025',
      'prod_hc_026',
      'prod_hc_027',
    ]
  )

  const bffRes = await handleCatalogShelfQuery(
    new Request('https://www.365d4u.com/shop/api/catalog-shelf?kind=tag&key=new-arrival-2026'),
    mock
  )
  assert.equal(bffRes.status, 200)
  const bffJson = (await bffRes.json()) as { items: WhatsHotShelfItem[] }
  assert.deepEqual(
    bffJson.items.map((item) =>
      item.kind === 'product' ? item.product.id : item.story.id
    ),
    home.initialHotTagItems.map((item) =>
      item.kind === 'product' ? item.product.id : item.story.id
    )
  )
})

test('degraded high-custom-pins falls back cleanly to newest high-custom products without crashing', async () => {
  const catalogProducts = Array.from({ length: 12 }, (_, idx) => makeRawProduct(idx + 50))
  const mock = mockCatalog('new-arrival-2026', true, {
    pinsStatus: 503,
    catalogProducts,
  })

  const home = await fetchHomepageData(mock)
  assert.equal(home.initialHotTagItems.length, 12)
  assert.equal(home.initialHotTagItems.every((i) => i.kind === 'product'), true)
  assert.equal(home.initialHotTagProducts[0]?.id, 'prod_hc_050')

  const bffRes = await handleCatalogShelfQuery(
    new Request('https://www.365d4u.com/shop/api/catalog-shelf?kind=tag&key=new-arrival-2026'),
    mock
  )
  assert.equal(bffRes.status, 200)
  assert.equal(bffRes.headers.get('Cache-Control'), 'no-store, max-age=0')
  const bffJson = (await bffRes.json()) as {
    items: WhatsHotShelfItem[]
    products: CatalogProductCard[]
  }
  assert.equal(bffJson.items.length, 12)
  assert.equal(bffJson.products[0]?.id, 'prod_hc_050')
})

test('missing Custom category never falls back to all products or the old tag', async () => {
  const mock = mockCatalog('new-arrival', false)
  const home = await fetchHomepageData(mock)
  assert.deepEqual(home.initialHotTagProducts, [])
  assert.deepEqual(home.initialHotTagItems, [])
  assert.equal(home.hotTags[0].href, '/product-category/high-custom')
  const response = await handleCatalogShelfQuery(
    new Request('https://www.365d4u.com/shop/api/catalog-shelf?kind=tag&key=new-arrival'), mock
  )
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { products: [], items: [] })
  assert.deepEqual(mock.requests.map(String).sort(), [
    'feed=live&limit=12', 'legacy_collection=3d-twine&sort=date&limit=12',
  ])
})

test('catalog-shelf tab switches and View All lead to the same newest-first shop filters and never query pins for other tabs', async () => {
  const mock = mockCatalog()
  const home = await fetchHomepageData(mock)
  mock.requests.length = 0
  mock.pinRequests.length = 0
  for (const [kind, tabs] of [['tag', home.hotTags.slice(1)], ['collection', home.collections]] as const) {
    assert.ok(tabs.length > 1)
    for (const { slug, href } of tabs) {
      const response = await handleCatalogShelfQuery(
        new Request(`https://www.365d4u.com/shop/api/catalog-shelf?kind=${kind}&key=${slug}`),
        mock
      )
      assert.equal(response.status, 200)
      assert.equal(mock.pinRequests.length, 0, `${kind}:${slug} must not fetch high-custom-pins`)
      const viewAll = resolveWhatsHotViewAllHref({ key: slug, moreHref: href }, '/shop', kind)
      const url = new URL(viewAll, 'https://www.365d4u.com')
      assert.equal(url.pathname, '/shop')
      await fetchCatalogBrowse(parseShopSearchParams(Object.fromEntries(url.searchParams)), mock)

      const filter = kind === 'collection' ? { legacy_collection: slug }
        : slug === 'flash-sale' ? { feed: 'flash' }
        : slug === 'all' ? {} : { tag: slug }
      const expected = { ...filter, sort: 'date' }
      assert.deepEqual(mock.requests.splice(0).map((params) => Object.fromEntries(params)), [
        { ...expected, limit: '12' },
        { ...expected, limit: '24', offset: '0' },
      ], viewAll)
    }
  }
})

test('direct shop visits without an explicit sort still use menu order', async () => {
  const mock = mockCatalog()
  for (const query of [{}, { tag: 'lady' }, { collection: 'cursive' }]) {
    const params = parseShopSearchParams(query)
    assert.equal(params.sort, 'menu_order')
    await fetchCatalogBrowse(params, mock)
    assert.equal(mock.requests.pop()?.has('sort'), false)
  }
})

test('EditorialDailyStoryCard renders aligned 1:1 card with cover video, quote CTA, zero backdrop-blur, and no nested anchors', () => {
  function loadTsx<T extends Record<string, unknown>>(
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

  const ObsidianPlaceholderMod = loadTsx<{
    ObsidianPlaceholder: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/ObsidianPlaceholder.tsx', {
    react: React,
    '@/lib/site-assets': siteAssetsLib,
  })
  const SafeMediaImageMod = loadTsx<{
    SafeMediaImage: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/SafeMediaImage.tsx', {
    react: React,
    '@/lib/media-url': mediaUrlLib,
    '@/lib/responsive-images': responsiveImagesLib,
    './ObsidianPlaceholder': ObsidianPlaceholderMod,
  })
  const CardCoverVideoMod = loadTsx<{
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
  const EditorialDailyStoryCardMod = loadTsx<{
    EditorialDailyStoryCard: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/EditorialDailyStoryCard.tsx', {
    react: React,
    'lucide-react': {
      MessageCircle: (props: Record<string, unknown>) => React.createElement('svg', props),
    },
    '@/lib/floating-contact-bus': floatingContactBus,
    '@/lib/high-custom-pins-api': highCustomPinsApi,
    '@/lib/media-url': mediaUrlLib,
    '@/lib/responsive-images': responsiveImagesLib,
    '@/lib/whats-hot': { resolveDailyStoryCardHeading },
    './CardCoverVideo': CardCoverVideoMod,
    './EditorialShowcaseCard': {
      EDITORIAL_CARD_WIDTH_CLASSES: 'shrink-0 snap-start lg:w-[calc((100%-54px)/4)]',
    },
    './SafeMediaImage': SafeMediaImageMod,
  })

  const story: highCustomPinsApi.HighCustomPinnedDailyStoryItem = {
    pin_id: 'pin_story_5',
    position: 4,
    kind: 'daily_story',
    id: 'story_5',
    category: 'pendant',
    title: '',
    cover_image_url: 'https://img.3654u.top/c365/2026/09/story-5.webp',
    cover_video_url: 'https://img.3654u.top/c365/2026/09/story-5-cover.mp4',
    full_video_url: 'https://img.3654u.top/c365/2026/09/story-5-full.mp4',
    cover_video_width: 720,
    cover_video_height: 1280,
    cover_image_width: 720,
    cover_image_height: 1280,
    full_video_width: 720,
    full_video_height: 1280,
    duration_sec: 15,
    quote_cta: true,
    deposit_hint: 'Start with $100 deposit',
  }

  const html = renderToStaticMarkup(
    React.createElement(EditorialDailyStoryCardMod.EditorialDailyStoryCard, {
      story,
      order: 4,
      sectionKey: 'whats-hot',
      onOpenStory: () => {},
    })
  )

  assert.ok(html.includes('data-editorial-card="whats-hot"'))
  assert.ok(html.includes('data-whats-hot-daily-story-card="true"'))
  assert.ok(html.includes('aspect-square'))
  assert.ok(html.includes('rounded-2xl bg-white border border-[#E5E2DC]'))
  assert.ok(html.includes('data-cover-video="true"'))
  assert.ok(html.includes('https://img.3654u.top/c365/2026/09/story-5-cover.mp4'))
  assert.ok(html.includes('data-cover-video-poster="true"'))
  assert.ok(html.includes('Custom Pendant'))
  assert.ok(html.includes('Request a quote'))
  assert.ok(html.includes('Start with $100 deposit'))
  assert.ok(html.includes('data-floating-contact-external-trigger="true"'))
  assert.equal(/backdrop-blur|backdrop-filter/i.test(html), false)

  // Verify pure helper dedup + ordering invariant directly
  const composed = composeNewArrivalShelfItems([story], [], 12)
  assert.equal(composed.length, 1)
  assert.equal(composed[0]?.kind, 'daily_story')

  // Verify source files comply with solid-surface & zero-internal-copy guardrails
  const dailyCardSrc = readFileSync(
    path.join(SRC_ROOT, 'components/storefront/EditorialDailyStoryCard.tsx'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
  assert.equal(/backdrop-blur|backdrop-filter/i.test(dailyCardSrc), false)
  assert.equal(/\bR2\b|\bCDN\b|AI concept/i.test(dailyCardSrc), false)
})
