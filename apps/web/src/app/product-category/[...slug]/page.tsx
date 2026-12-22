import { cache } from 'react'
import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'
import { CatalogBrowseView } from '@/components/catalog/CatalogBrowseView'
import {
  DEFAULT_SHOP_PAGE_SIZE,
  fetchCatalogBrowse,
  fetchCategoryIndex,
  fetchShopFacets,
  parseShopSearchParams,
  resolveCategoryRoute,
} from '@/lib/catalog-api'
import { appendPreservedQueryParams } from '@/lib/custom-taxonomy-map'
import {
  buildStorefrontPageMetadata,
  selectCategoryOgImage,
} from '@/lib/seo-metadata'

export const dynamic = 'force-dynamic'

interface CategoryPageProps {
  params: Promise<{ slug: string[] }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const CATEGORY_DESCRIPTIONS: Record<string, string> = {
  'high-custom':
    'One-of-a-kind bespoke commissions designed from scratch with 2D sketches, 3D CAD mockups, and direct bench previews. Request a custom quote for tailored pricing.',
  'semi-custom':
    'Signature 365D4U fine jewelry silhouettes ready to personalize by metal, finish, and size with transparent full-payment pricing.',
  'ready-to-ship':
    'In-stock diamond-tested pieces crafted and ready for express insured dispatch.',
  fullsemi:
    'Bespoke and signature signets, iced bands, and statement rings engineered for crisp fit and maximum brilliance.',
}

/**
 * Request-scoped React.cache() singleton for the full category index (15s timeout).
 * Strictly zero-arg so generateMetadata and ProductCategoryPage share one single
 * fetchCategoryIndex() call and tree build per request, completely isolated from
 * Root Layout's 1.5s fast-fallback nav tree fetch.
 */
const loadCachedCategoryIndex = cache(() => fetchCategoryIndex())

const loadCachedDefaultCategoryBrowse = cache((categoryId: string) =>
  loadCachedCategoryIndex().then((categoryIndex) =>
    fetchCatalogBrowse(
      {
        sort: 'menu_order',
        page: 1,
        limit: DEFAULT_SHOP_PAGE_SIZE,
        category: categoryId,
      },
      { categoryIndex }
    )
  )
)

export async function generateMetadata({
  params,
}: CategoryPageProps): Promise<Metadata> {
  const { slug } = await params
  const index = await loadCachedCategoryIndex()
  const resolution = resolveCategoryRoute(slug, index)

  if (resolution.kind !== 'match') {
    return { title: 'Category' }
  }

  const { node } = resolution
  const rootHandle = node.pathSegments[0]
  const description =
    CATEGORY_DESCRIPTIONS[node.handle] ??
    CATEGORY_DESCRIPTIONS[rootHandle] ??
    `Shop ${node.name} custom fine jewelry from 365D4U — VVS moissanite, solid 14K/18K gold, and 1.5-year free warranty.`
  const previewBrowse = await loadCachedDefaultCategoryBrowse(node.id).catch(
    () => null
  )
  const ogImageUrl = selectCategoryOgImage(previewBrowse?.products ?? [])

  return buildStorefrontPageMetadata({
    title: node.name,
    ogTitle: `${node.name} | 365D4U`,
    description,
    canonicalPath: node.href as `/${string}`,
    imageUrl: ogImageUrl,
    imageAlt: `${node.name} — 365D4U Fine Jewelry`,
  })
}

export default async function ProductCategoryPage({
  params,
  searchParams,
}: CategoryPageProps) {
  const [{ slug }, rawSearchParams] = await Promise.all([params, searchParams])

  const categoryIndex = await loadCachedCategoryIndex()
  const resolution = resolveCategoryRoute(slug, categoryIndex)

  if (resolution.kind === 'redirect') {
    permanentRedirect(
      appendPreservedQueryParams(resolution.destination, rawSearchParams)
    )
  }
  if (resolution.kind === 'not_found') {
    notFound()
  }

  const { node, breadcrumbs } = resolution
  const browseParams = parseShopSearchParams(rawSearchParams)
  const effectiveParams = {
    ...browseParams,
    category: node.id,
  }

  const isDefaultCategoryBrowse =
    !effectiveParams.q &&
    !effectiveParams.tag &&
    !effectiveParams.collection &&
    !effectiveParams.feed &&
    effectiveParams.sort === 'menu_order' &&
    effectiveParams.page === 1 &&
    effectiveParams.limit === DEFAULT_SHOP_PAGE_SIZE

  const [result, facets] = await Promise.all([
    isDefaultCategoryBrowse
      ? loadCachedDefaultCategoryBrowse(node.id)
      : fetchCatalogBrowse(effectiveParams, { categoryIndex }),
    fetchShopFacets({ categoryIndex }),
  ])

  const crumbItems = [
    { label: 'Home', href: '/' },
    { label: 'Shop', href: '/shop' },
    ...breadcrumbs.map((b, idx) => ({
      label: b.name,
      href: idx < breadcrumbs.length - 1 ? b.href : undefined,
    })),
  ]

  const rootHandle = node.pathSegments[0]
  const description =
    CATEGORY_DESCRIPTIONS[node.handle] ??
    CATEGORY_DESCRIPTIONS[rootHandle] ??
    `Explore ${node.name} crafted in the 365D4U fine jewelry atelier.`

  return (
    <CatalogBrowseView
      basePath={node.href}
      title={node.name}
      eyebrow={
        rootHandle === 'high-custom'
          ? 'BESPOKE CUSTOM ATELIER'
          : rootHandle === 'ready-to-ship'
            ? 'EXPRESS DISPATCH'
            : '365D4U CATEGORY'
      }
      description={description}
      breadcrumbs={crumbItems}
      params={effectiveParams}
      result={result}
      facets={facets}
      subcategories={node.children}
      activeCategoryHandle={node.handle}
      categoryId={node.id}
    />
  )
}
