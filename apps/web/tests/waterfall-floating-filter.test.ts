import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { buildCatalogHref } from '../src/lib/catalog-api.ts'
import {
  getWaterfallFilterState,
  isSubcategoryPath,
} from '../src/lib/waterfall-floating-filter.ts'

describe('Item 134: Unified full-width waterfall & floating filter engine', () => {
  it('detects nested subcategory paths accurately under /product-category/', () => {
    assert.equal(isSubcategoryPath('/product-category/high-custom'), false)
    assert.equal(isSubcategoryPath('/product-category/high-custom/'), false)
    assert.equal(isSubcategoryPath('/product-category/high-custom?sort=price'), false)
    assert.equal(isSubcategoryPath('/product-category/high-custom/pendants'), true)
    assert.equal(
      isSubcategoryPath('/product-category/high-custom/pendants/photo-pendants'),
      true
    )
    assert.equal(isSubcategoryPath('/shop'), false)
    assert.equal(isSubcategoryPath('/search'), false)
  })

  it('computes active filter badge count and reset href accurately across /shop, /product-category, and /search', () => {
    // Unfiltered /shop -> 0 active indicators
    assert.deepEqual(
      getWaterfallFilterState('/shop', { sort: 'menu_order' }),
      {
        activeCount: 0,
        isSubcategory: false,
        hasNonDefaultSort: false,
        hasResettableQueryFilters: false,
        resetHref: '/shop',
      }
    )

    // /shop?feed=fresh -> 1 active indicator
    assert.deepEqual(
      getWaterfallFilterState('/shop', { sort: 'menu_order', feed: 'fresh' }),
      {
        activeCount: 1,
        isSubcategory: false,
        hasNonDefaultSort: false,
        hasResettableQueryFilters: true,
        resetHref: '/shop',
      }
    )

    // /shop?feed=fresh&tag=new-arrival-2026&collection=3d-twine&sort=price -> 4 active indicators
    assert.deepEqual(
      getWaterfallFilterState('/shop', {
        sort: 'price',
        feed: 'fresh',
        tag: 'new-arrival-2026',
        collection: '3d-twine',
      }),
      {
        activeCount: 4,
        isSubcategory: false,
        hasNonDefaultSort: true,
        hasResettableQueryFilters: true,
        resetHref: '/shop',
      }
    )

    // /shop?category=high-custom -> counts category filter on /shop
    assert.deepEqual(
      getWaterfallFilterState('/shop', {
        sort: 'menu_order',
        category: 'high-custom',
      }),
      {
        activeCount: 1,
        isSubcategory: false,
        hasNonDefaultSort: false,
        hasResettableQueryFilters: true,
        resetHref: '/shop',
      }
    )

    // Root category with default sort (even when effectiveParams carries category ID) -> 0 active indicators
    assert.deepEqual(
      getWaterfallFilterState('/product-category/high-custom', {
        sort: 'menu_order',
        category: 'pcat_high_custom',
      }),
      {
        activeCount: 0,
        isSubcategory: false,
        hasNonDefaultSort: false,
        hasResettableQueryFilters: false,
        resetHref: '/shop',
      }
    )

    // Root category with non-default sort -> 1 active indicator, reset stays on category basePath
    assert.deepEqual(
      getWaterfallFilterState('/product-category/high-custom', {
        sort: 'price',
        category: 'pcat_high_custom',
      }),
      {
        activeCount: 1,
        isSubcategory: false,
        hasNonDefaultSort: true,
        hasResettableQueryFilters: true,
        resetHref: '/product-category/high-custom',
      }
    )

    // Nested subcategory with default sort -> 1 active indicator
    assert.deepEqual(
      getWaterfallFilterState('/product-category/high-custom/pendants', {
        sort: 'menu_order',
        category: 'pcat_pendants',
      }),
      {
        activeCount: 1,
        isSubcategory: true,
        hasNonDefaultSort: false,
        hasResettableQueryFilters: false,
        resetHref: '/shop',
      }
    )

    // Nested subcategory + non-default sort + tag + collection -> 4 active indicators
    assert.deepEqual(
      getWaterfallFilterState('/product-category/high-custom/pendants', {
        sort: 'date',
        tag: 'vvs-moissanite',
        collection: 'signature',
        category: 'pcat_pendants',
      }),
      {
        activeCount: 4,
        isSubcategory: true,
        hasNonDefaultSort: true,
        hasResettableQueryFilters: true,
        resetHref: '/product-category/high-custom/pendants',
      }
    )

    // /search?q=cross&sort=price -> 2 active indicators, reset clears to /search
    assert.deepEqual(
      getWaterfallFilterState('/search', {
        sort: 'price',
        q: 'cross',
      }),
      {
        activeCount: 2,
        isSubcategory: false,
        hasNonDefaultSort: true,
        hasResettableQueryFilters: true,
        resetHref: '/search',
      }
    )
  })

  it('preserves active query params on Sort navigation and progressive ?page=2 URLs across all 3 routes', () => {
    // /shop?feed=fresh -> changing sort preserves feed=fresh and resets page
    assert.equal(
      buildCatalogHref(
        '/shop',
        { feed: 'fresh', sort: 'menu_order', page: 3, limit: 24 },
        { sort: 'price', page: undefined }
      ),
      '/shop?feed=fresh&sort=price'
    )
    // /shop?feed=fresh -> progressive page 2 preserves feed=fresh
    assert.equal(
      buildCatalogHref(
        '/shop',
        { feed: 'fresh', sort: 'price', page: 1, limit: 24 },
        { page: 2 }
      ),
      '/shop?feed=fresh&sort=price&page=2'
    )

    // /shop?tag=...&collection=... -> preserves both on sort & page 2
    assert.equal(
      buildCatalogHref(
        '/shop',
        {
          tag: 'new-arrival-2026',
          collection: '3d-twine',
          sort: 'menu_order',
          page: 1,
          limit: 24,
        },
        { sort: 'date', page: undefined }
      ),
      '/shop?tag=new-arrival-2026&collection=3d-twine&sort=date'
    )
    assert.equal(
      buildCatalogHref(
        '/shop',
        {
          tag: 'new-arrival-2026',
          collection: '3d-twine',
          sort: 'date',
          page: 1,
          limit: 24,
        },
        { page: 2 }
      ),
      '/shop?tag=new-arrival-2026&collection=3d-twine&sort=date&page=2'
    )

    // /search?q=cross -> changing sort preserves q=cross
    assert.equal(
      buildCatalogHref(
        '/search',
        { q: 'cross', sort: 'menu_order', page: 2, limit: 24 },
        { sort: 'price-desc', page: undefined }
      ),
      '/search?q=cross&sort=price-desc'
    )
    // /search?q=cross -> progressive page 2 preserves q=cross & sort
    assert.equal(
      buildCatalogHref(
        '/search',
        { q: 'cross', sort: 'price-desc', page: 1, limit: 24 },
        { page: 2 }
      ),
      '/search?q=cross&sort=price-desc&page=2'
    )

    // /product-category/high-custom -> strips redundant category param, preserves sort & page 2
    assert.equal(
      buildCatalogHref(
        '/product-category/high-custom',
        { category: 'pcat_high_custom', sort: 'menu_order', page: 1, limit: 24 },
        { sort: 'date', page: undefined }
      ),
      '/product-category/high-custom?sort=date'
    )
    assert.equal(
      buildCatalogHref(
        '/product-category/high-custom',
        { category: 'pcat_high_custom', sort: 'date', page: 1, limit: 24 },
        { page: 2 }
      ),
      '/product-category/high-custom?sort=date&page=2'
    )
  })

  it('enforces single unified full-width waterfall engine across /shop, /product-category, and /search with zero sidebar or grid fork', () => {
    const floatingSrc = readFileSync(
      path.resolve(
        process.cwd(),
        'src/components/catalog/WaterfallFloatingFilterClient.tsx'
      ),
      'utf8'
    )
    const browseSrc = readFileSync(
      path.resolve(process.cwd(), 'src/components/catalog/CatalogBrowseView.tsx'),
      'utf8'
    )
    const shopSrc = readFileSync(
      path.resolve(process.cwd(), 'src/app/shop/page.tsx'),
      'utf8'
    )
    const categorySrc = readFileSync(
      path.resolve(process.cwd(), 'src/app/product-category/[...slug]/page.tsx'),
      'utf8'
    )
    const searchSrc = readFileSync(
      path.resolve(process.cwd(), 'src/app/search/page.tsx'),
      'utf8'
    )

    // Floating button accessibility & test contract
    assert.match(floatingSrc, /type="button"/)
    assert.match(floatingSrc, /data-waterfall-floating-filter="true"/)
    assert.match(floatingSrc, /aria-label=/)
    assert.match(floatingSrc, /aria-expanded=\{drawerOpen\}/)
    assert.match(floatingSrc, /env\(safe-area-inset-bottom/)

    // Drawer integrates Radix Drawer + Sort By + CatalogFilterList + Reset/All Categories
    assert.match(floatingSrc, /<Drawer[\s\S]*open=\{drawerOpen\}/)
    assert.match(floatingSrc, /Sort By/)
    assert.match(floatingSrc, /<CatalogFilterList/)
    assert.match(floatingSrc, /All Categories/)
    assert.match(floatingSrc, /Clear Search/)

    // CatalogBrowseView is ONE single full-width waterfall engine (zero <aside>, zero grid fork)
    assert.match(browseSrc, /max-w-\[1340px\]/)
    assert.match(browseSrc, /<CategoryWaterfallGrid/)
    assert.match(browseSrc, /<WaterfallFloatingFilterClient/)
    assert.doesNotMatch(browseSrc, /<aside\b/)
    assert.doesNotMatch(browseSrc, /layout\s*===?\s*['"](grid|waterfall)['"]/)
    assert.doesNotMatch(browseSrc, /ProductCard/)

    // All 3 thin entrypoints render CatalogBrowseView without layout forks or sidebar toggles
    for (const [label, src] of [
      ['/shop', shopSrc],
      ['/product-category/[...slug]', categorySrc],
      ['/search', searchSrc],
    ] as const) {
      assert.match(src, /<CatalogBrowseView/, `${label} must use CatalogBrowseView`)
      assert.doesNotMatch(
        src,
        /layout=["'](grid|waterfall)["']/,
        `${label} must not pass legacy layout fork prop`
      )
      assert.doesNotMatch(
        src,
        /showSidebar=/,
        `${label} must not suppress floating filter via legacy showSidebar prop`
      )
    }

    // Zero auth/session probes or cookie access in floating filter component
    const stripped = floatingSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    assert.doesNotMatch(stripped, /\/account\/api\/auth\/session|document\.cookie/i)
  })
})
