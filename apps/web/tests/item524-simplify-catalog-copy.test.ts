import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { buildBreadcrumbListJsonLd, SITE_ORIGIN } from '../src/lib/seo-metadata.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

function readWebFile(relPath: string): string {
  return readFileSync(path.join(WEB_ROOT, relPath), 'utf8')
}

describe('Item 524: Simplified catalog & product headers with zero SEO loss', () => {
  it('builds valid Schema.org BreadcrumbList JSON-LD with canonical URLs', () => {
    const jsonLd = buildBreadcrumbListJsonLd(
      [
        { label: 'Home', href: '/' },
        { label: 'Shop', href: '/shop' },
        { label: 'Custom' },
      ],
      '/product-category/custom'
    ) as {
      '@context': string
      '@type': string
      itemListElement: Array<{
        '@type': string
        position: number
        name: string
        item?: string
      }>
    } | null

    assert.ok(jsonLd)
    assert.equal(jsonLd['@context'], 'https://schema.org')
    assert.equal(jsonLd['@type'], 'BreadcrumbList')
    assert.deepEqual(jsonLd.itemListElement, [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'Home',
        item: `${SITE_ORIGIN}/`,
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: 'Shop',
        item: `${SITE_ORIGIN}/shop`,
      },
      {
        '@type': 'ListItem',
        position: 3,
        name: 'Custom',
        item: `${SITE_ORIGIN}/product-category/custom`,
      },
    ])

    assert.equal(buildBreadcrumbListJsonLd([]), null)
  })

  it('removes visible breadcrumb, decorative eyebrow, and marketing blurb from CatalogBrowseView while preserving BreadcrumbList JSON-LD', () => {
    const browseSrc = readWebFile('src/components/catalog/CatalogBrowseView.tsx')

    assert.equal(
      browseSrc.includes('aria-label="Breadcrumb"'),
      false,
      'CatalogBrowseView must not render visible breadcrumb nav'
    )
    assert.equal(
      browseSrc.includes('365D4U CATALOG'),
      false,
      'CatalogBrowseView must not contain decorative 365D4U CATALOG eyebrow'
    )
    assert.equal(
      /\beyebrow\b/.test(browseSrc),
      false,
      'CatalogBrowseView must not render an eyebrow kicker'
    )
    assert.equal(
      /\bdescription\b/.test(browseSrc),
      false,
      'CatalogBrowseView must not render a marketing description blurb'
    )
    assert.equal(
      /\bdesigns?\b/i.test(browseSrc),
      false,
      'CatalogBrowseView must not render redundant "xxx design(s)" count next to the title'
    )
    assert.ok(
      browseSrc.includes('buildBreadcrumbListJsonLd'),
      'CatalogBrowseView must emit BreadcrumbList JSON-LD for SEO'
    )
    assert.ok(
      browseSrc.includes('type="application/ld+json"'),
      'CatalogBrowseView must render JSON-LD script tag'
    )
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(browseSrc),
      false,
      'CatalogBrowseView must never introduce backdrop-blur'
    )
  })

  it('keeps SEO metadata descriptions on /product-category/[...slug] and /shop while removing visible marketing blurbs & eyebrows', () => {
    const categorySrc = readWebFile('src/app/product-category/[...slug]/page.tsx')
    const shopSrc = readWebFile('src/app/shop/page.tsx')
    const searchSrc = readWebFile('src/app/search/page.tsx')
    const shopLoadingSrc = readWebFile('src/app/shop/loading.tsx')

    // SEO metadata descriptions remain intact
    assert.ok(categorySrc.includes('export async function generateMetadata'))
    assert.ok(categorySrc.includes('CATEGORY_DESCRIPTIONS'))
    assert.ok(categorySrc.includes('buildStorefrontPageMetadata'))
    assert.ok(shopSrc.includes('export async function generateMetadata'))
    assert.ok(shopSrc.includes('buildStorefrontPageMetadata'))

    // Removed visible decorative kickers
    for (const removedPhrase of [
      'BESPOKE CUSTOM ATELIER',
      'EXPRESS DISPATCH',
      '365D4U CATEGORY',
      '365D4U CATALOG',
      'LIMITED TIME DROPS',
      'LIVE STREAM EXCLUSIVES',
      'NEW ARRIVALS',
      'CURATED TAG',
      'CATALOG SEARCH',
    ]) {
      assert.equal(
        categorySrc.includes(removedPhrase),
        false,
        `Category page must not include "${removedPhrase}"`
      )
      assert.equal(
        shopSrc.includes(removedPhrase),
        false,
        `Shop page must not include "${removedPhrase}"`
      )
      assert.equal(
        searchSrc.includes(removedPhrase),
        false,
        `Search page must not include "${removedPhrase}"`
      )
    }

    // No visible breadcrumbs on search landing or shop skeleton
    assert.equal(searchSrc.includes('aria-label="Breadcrumb"'), false)
    assert.equal(shopLoadingSrc.includes('Breadcrumb Skeleton'), false)
    assert.equal(/backdrop-blur|backdrop-filter/i.test(shopLoadingSrc), false)
  })

  it('removes visible breadcrumb band on PDP while preserving Product + BreadcrumbList JSON-LD and removing decorative ATELIER fallback', () => {
    const pdpPageSrc = readWebFile('src/app/product/[handle]/page.tsx')
    const pdpLoadingSrc = readWebFile('src/app/product/[handle]/loading.tsx')
    const pdpClientSrc = readWebFile('src/components/pdp/ProductDetailClient.tsx')

    assert.equal(
      pdpPageSrc.includes('aria-label="Breadcrumb"'),
      false,
      'PDP must not render a visible breadcrumb bar above the hero gallery'
    )
    assert.equal(
      pdpLoadingSrc.includes('Breadcrumb Band Skeleton'),
      false,
      'PDP loading skeleton must not render a breadcrumb band skeleton'
    )
    assert.ok(
      pdpPageSrc.includes('buildProductJsonLd(product)'),
      'PDP must preserve Product/ProductGroup JSON-LD'
    )
    assert.ok(
      pdpPageSrc.includes('buildBreadcrumbListJsonLd('),
      'PDP must emit BreadcrumbList JSON-LD for SEO'
    )
    assert.equal(
      pdpClientSrc.includes('365D4U ATELIER'),
      false,
      'ProductDetailClient must not render decorative 365D4U ATELIER fallback kicker'
    )
  })
})
