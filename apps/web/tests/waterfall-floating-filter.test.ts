import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  getWaterfallFilterState,
  isSubcategoryPath,
  shouldShowDesktopCatalogSidebar,
  shouldShowInlineToolbarFilters,
  shouldShowWaterfallFloatingFilter,
} from '../src/lib/waterfall-floating-filter.ts'

describe('Item 133: Full-width waterfall layout & floating filter gating', () => {
  it('omits desktop sidebar & inline toolbar filters on waterfall while keeping grid (/shop, /search) intact', () => {
    // Waterfall category page with sidebar capability enabled -> full-width + floating filter
    assert.equal(shouldShowDesktopCatalogSidebar('waterfall', true), false)
    assert.equal(shouldShowInlineToolbarFilters('waterfall', true), false)
    assert.equal(shouldShowWaterfallFloatingFilter('waterfall', true), true)

    // Waterfall with sidebar disabled -> neither sidebar nor floating filter
    assert.equal(shouldShowDesktopCatalogSidebar('waterfall', false), false)
    assert.equal(shouldShowInlineToolbarFilters('waterfall', false), false)
    assert.equal(shouldShowWaterfallFloatingFilter('waterfall', false), false)

    // Standard grid pages (/shop, /search) -> preserve existing desktop sidebar & mobile toolbar trigger
    assert.equal(shouldShowDesktopCatalogSidebar('grid', true), true)
    assert.equal(shouldShowInlineToolbarFilters('grid', true), true)
    assert.equal(shouldShowWaterfallFloatingFilter('grid', true), false)

    assert.equal(shouldShowDesktopCatalogSidebar('grid', false), false)
    assert.equal(shouldShowInlineToolbarFilters('grid', false), false)
    assert.equal(shouldShowWaterfallFloatingFilter('grid', false), false)
  })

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

  it('computes active filter indicator count and reset destination deterministically', () => {
    // Root category with default sort -> 0 active indicators, reset goes to /shop
    const rootDefault = getWaterfallFilterState('/product-category/high-custom', {
      sort: 'menu_order',
    })
    assert.deepEqual(rootDefault, {
      activeCount: 0,
      isSubcategory: false,
      hasNonDefaultSort: false,
      hasResettableQueryFilters: false,
      resetHref: '/shop',
    })

    // Root category with non-default sort -> 1 active indicator, reset clears query params on basePath
    const rootSorted = getWaterfallFilterState('/product-category/high-custom', {
      sort: 'price',
    })
    assert.deepEqual(rootSorted, {
      activeCount: 1,
      isSubcategory: false,
      hasNonDefaultSort: true,
      hasResettableQueryFilters: true,
      resetHref: '/product-category/high-custom',
    })

    // Nested subcategory with default sort -> 1 active indicator
    const subDefault = getWaterfallFilterState(
      '/product-category/high-custom/pendants',
      { sort: 'menu_order' }
    )
    assert.deepEqual(subDefault, {
      activeCount: 1,
      isSubcategory: true,
      hasNonDefaultSort: false,
      hasResettableQueryFilters: false,
      resetHref: '/shop',
    })

    // Nested subcategory + non-default sort + tag + collection -> 4 active indicators
    const subMulti = getWaterfallFilterState(
      '/product-category/high-custom/pendants',
      {
        sort: 'date',
        tag: 'vvs-moissanite',
        collection: 'signature',
      }
    )
    assert.deepEqual(subMulti, {
      activeCount: 4,
      isSubcategory: true,
      hasNonDefaultSort: true,
      hasResettableQueryFilters: true,
      resetHref: '/product-category/high-custom/pendants',
    })
  })

  it('enforces accessible floating filter attributes, drawer sections, and zero auth/session probes', () => {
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

    // Floating button accessibility & test contract
    assert.match(floatingSrc, /type="button"/)
    assert.match(floatingSrc, /data-waterfall-floating-filter="true"/)
    assert.match(floatingSrc, /aria-label=/)
    assert.match(floatingSrc, /aria-expanded=\{drawerOpen\}/)
    assert.match(floatingSrc, /env\(safe-area-inset-bottom/)

    // Drawer integrates Radix Drawer + Sort By + CatalogFilterList (Drops & Offers + Categories) + Reset
    assert.match(floatingSrc, /<Drawer[\s\S]*open=\{drawerOpen\}/)
    assert.match(floatingSrc, /Sort By/)
    assert.match(floatingSrc, /<CatalogFilterList/)
    assert.match(floatingSrc, /All Categories/)

    // CatalogBrowseView delegates sidebar/floating filter gating cleanly
    assert.match(browseSrc, /shouldShowDesktopCatalogSidebar/)
    assert.match(browseSrc, /shouldShowWaterfallFloatingFilter/)
    assert.match(browseSrc, /shouldShowInlineToolbarFilters/)
    assert.match(browseSrc, /<WaterfallFloatingFilterClient/)

    // Zero auth/session probes or cookie access in floating filter component
    const stripped = floatingSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    assert.doesNotMatch(stripped, /\/account\/api\/auth\/session|document\.cookie/i)
  })
})
