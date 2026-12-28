import { cache } from 'react'
import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'
import type { StoryPlacement } from '@d4u/contracts/stories'
import { CatalogBrowseView } from '@/components/catalog/CatalogBrowseView'
import { CategoryPageRenderer } from '@/components/catalog/CategoryPageRenderer'
import { HighCustomHotCatalogView } from '@/components/hot/HighCustomHotCatalogView'
import { isHighCustomRootCategory } from '@/content/pages/hot'
import {
  DEFAULT_SHOP_PAGE_SIZE,
  capExcludeProductIdsForQuery,
  fetchCatalogBrowse,
  fetchCategoryIndex,
  fetchShopFacets,
  parseShopSearchParams,
  resolveCategoryRoute,
} from '@/lib/catalog-api'
import { fetchCategoryPageConfig } from '@/lib/category-page-api'
import { appendPreservedQueryParams } from '@/lib/custom-taxonomy-map'
import {
  fetchHighCustomPins,
  type HighCustomPinsResult,
} from '@/lib/high-custom-pins-api'
import {
  buildStorefrontPageMetadata,
  selectCategoryOgImage,
  toPublicSeoImageUrl,
} from '@/lib/seo-metadata'
import {
  fetchStoreStories,
  resolveHighCustomStories,
} from '@/lib/stories-api'

export const dynamic = 'force-dynamic'

interface CategoryPageProps {
  params: Promise<{ slug: string[] }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const CATEGORY_DESCRIPTIONS: Record<string, string> = {
  'high-custom':
    'One-of-a-kind bespoke commissions designed from scratch with 2D sketches, 3D CAD mockups, and direct bench previews. Request a custom quote for tailored pricing.',
  'ready-to-ship':
    'In-stock diamond-tested pieces crafted and ready for express insured dispatch.',
}

/**
 * Request-scoped React.cache() singleton for the full category index (15s timeout).
 * Strictly zero-arg so generateMetadata and ProductCategoryPage share one single
 * fetchCategoryIndex() call and tree build per request, completely isolated from
 * Root Layout's 1.5s fast-fallback nav tree fetch.
 */
const loadCachedCategoryIndex = cache(() => fetchCategoryIndex())

const loadCachedCategoryPageConfig = cache((categoryId: string) =>
  fetchCategoryPageConfig(categoryId)
)

const loadCachedStoreStories = cache((placement: StoryPlacement) =>
  fetchStoreStories(placement)
)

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
  const [livePage, previewBrowse] = await Promise.all([
    loadCachedCategoryPageConfig(node.id).catch(() => null),
    loadCachedDefaultCategoryBrowse(node.id).catch(() => null),
  ])

  const liveConfig = livePage?.config ?? null
  const title = liveConfig?.seo.meta_title?.trim() || node.name
  const description =
    liveConfig?.seo.meta_description?.trim() ||
    livePage?.category.description?.trim() ||
    node.description?.trim() ||
    CATEGORY_DESCRIPTIONS[node.handle] ||
    CATEGORY_DESCRIPTIONS[rootHandle] ||
    `Shop ${node.name} custom fine jewelry from 365D4U — VVS moissanite, solid 14K/18K gold, and 1.5-year free warranty.`

  const firstHeroSlide = liveConfig?.sections.find(
    (s) => s.type === 'hero_banner'
  )?.slides[0]
  const ogImageUrl =
    toPublicSeoImageUrl(liveConfig?.seo.og_image_url) ??
    toPublicSeoImageUrl(firstHeroSlide?.desktop_image_url) ??
    selectCategoryOgImage(previewBrowse?.products ?? [])

  return buildStorefrontPageMetadata({
    title,
    ogTitle: `${title} | 365D4U`,
    description,
    canonicalPath: node.href as `/${string}`,
    imageUrl: ogImageUrl,
    imageAlt: `${title} — 365D4U Fine Jewelry`,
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
  const livePage = await loadCachedCategoryPageConfig(node.id).catch(() => null)
  const liveConfig = livePage?.config ?? null

  const mainSection = liveConfig?.sections.find(
    (s) => s.type === 'product_collection'
  )
  const hasExplicitSort = rawSearchParams.sort !== undefined
  const hasExplicitLimit = rawSearchParams.limit !== undefined
  const isHighCustomRoot = isHighCustomRootCategory(slug, node.handle)
  const isHighCustomHotView = !liveConfig && isHighCustomRoot
  const rawSubParam = Array.isArray(rawSearchParams.sub)
    ? rawSearchParams.sub[0]
    : rawSearchParams.sub
  const matchedInitialSub =
    isHighCustomHotView && rawSubParam
      ? node.children.find(
          (child) =>
            child.handle.toLowerCase() === rawSubParam.trim().toLowerCase()
        ) ?? null
      : null
  const queryCategoryId = matchedInitialSub?.id ?? node.id

  const effectiveParams = {
    ...browseParams,
    category: queryCategoryId,
    sort:
      !hasExplicitSort && liveConfig?.filters.default_sort
        ? liveConfig.filters.default_sort
        : browseParams.sort,
    limit:
      !hasExplicitLimit && mainSection?.page_size
        ? mainSection.page_size
        : browseParams.limit,
  }

  const isDefaultCategoryBrowse =
    !matchedInitialSub &&
    !effectiveParams.q &&
    !effectiveParams.tag &&
    !effectiveParams.collection &&
    !effectiveParams.feed &&
    effectiveParams.sort === 'menu_order' &&
    effectiveParams.page === 1 &&
    effectiveParams.limit === DEFAULT_SHOP_PAGE_SIZE

  const shouldLoadHighCustomPins =
    isHighCustomHotView &&
    !effectiveParams.q &&
    !effectiveParams.tag &&
    !effectiveParams.collection &&
    !effectiveParams.feed &&
    effectiveParams.sort === 'menu_order' &&
    effectiveParams.page === 1

  const facetsPromise = fetchShopFacets({ categoryIndex })
  const storiesPromise = isHighCustomRoot
    ? loadCachedStoreStories('high-custom')
    : Promise.resolve(null)

  const initialPins: HighCustomPinsResult | null = shouldLoadHighCustomPins
    ? await fetchHighCustomPins(matchedInitialSub?.handle ?? null)
    : null

  const usePinnedBrowse = Boolean(
    initialPins &&
      initialPins.enabled &&
      !initialPins.degraded &&
      initialPins.items.length > 0
  )
  const queryExcludeProductIds = usePinnedBrowse
    ? capExcludeProductIdsForQuery(initialPins?.pinned_product_ids)
    : undefined

  const [result, facets, highCustomStoriesResult] = await Promise.all([
    usePinnedBrowse
      ? fetchCatalogBrowse(
          {
            ...effectiveParams,
            excludeProductIds: queryExcludeProductIds,
          },
          { categoryIndex }
        )
      : isDefaultCategoryBrowse
        ? loadCachedDefaultCategoryBrowse(node.id)
        : fetchCatalogBrowse(effectiveParams, { categoryIndex }),
    facetsPromise,
    storiesPromise,
  ])

  const highCustomStories = highCustomStoriesResult
    ? resolveHighCustomStories(highCustomStoriesResult)
    : undefined

  const crumbItems = [
    { label: 'Home', href: '/' },
    { label: 'Shop', href: '/shop' },
    ...breadcrumbs.map((b, idx) => ({
      label: b.name,
      href: idx < breadcrumbs.length - 1 ? b.href : undefined,
    })),
  ]

  if (liveConfig) {
    return (
      <CategoryPageRenderer
        config={liveConfig}
        basePath={node.href}
        categoryName={livePage?.category.name || node.name}
        breadcrumbs={crumbItems}
        params={effectiveParams}
        result={result}
        facets={facets}
        subcategories={node.children}
        activeCategoryHandle={node.handle}
        categoryId={node.id}
        featuredCarousels={livePage?.featured_carousels ?? {}}
        stories={highCustomStories}
      />
    )
  }

  if (isHighCustomHotView) {
    return (
      <HighCustomHotCatalogView
        basePath={node.href}
        categoryId={node.id}
        breadcrumbs={crumbItems}
        params={effectiveParams}
        result={result}
        facets={facets}
        subcategories={node.children}
        initialSubcategoryHandle={matchedInitialSub?.handle ?? null}
        stories={highCustomStories}
        initialPins={initialPins}
      />
    )
  }

  return (
    <CatalogBrowseView
      basePath={node.href}
      title={node.name}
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
