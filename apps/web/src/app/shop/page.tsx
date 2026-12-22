import type { Metadata } from 'next'
import { CatalogBrowseView } from '@/components/catalog/CatalogBrowseView'
import {
  fetchCatalogBrowse,
  fetchCategoryIndex,
  fetchShopFacets,
  parseShopSearchParams,
} from '@/lib/catalog-api'
import { buildStorefrontPageMetadata } from '@/lib/seo-metadata'

export const dynamic = 'force-dynamic'

interface ShopPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export async function generateMetadata({
  searchParams,
}: ShopPageProps): Promise<Metadata> {
  const rawParams = await searchParams
  const params = parseShopSearchParams(rawParams)

  let title = 'Shop Fine Jewelry'
  let description =
    'Explore custom iced-out pendants, VVS moissanite Cuban & tennis chains, signature designs, and ready-to-ship pieces backed by our 1.5-year warranty.'

  if (params.feed === 'flash') {
    title = 'Flash Sale'
    description = 'Limited-time 365D4U flash drops on signature iced fine jewelry.'
  } else if (params.feed === 'live') {
    title = 'Live Sale'
    description = 'Exclusive 365D4U live stream fine jewelry drops.'
  } else if (params.feed === 'fresh') {
    title = 'Fresh Drops'
    description = 'Newest custom and signature jewelry designs from the 365D4U atelier.'
  } else if (params.tag) {
    title = `${params.tag.replace(/-/g, ' ')} Jewelry`
  } else if (params.collection) {
    title = `${params.collection.replace(/-/g, ' ')} Collection`
  }

  return buildStorefrontPageMetadata({
    title,
    ogTitle: `${title} | 365D4U`,
    description,
    canonicalPath: '/shop',
  })
}

export default async function ShopPage({ searchParams }: ShopPageProps) {
  const rawParams = await searchParams
  const params = parseShopSearchParams(rawParams)

  const categoryIndexPromise = fetchCategoryIndex()
  const browsePromise = params.category
    ? categoryIndexPromise.then((categoryIndex) =>
        fetchCatalogBrowse(params, { categoryIndex })
      )
    : fetchCatalogBrowse(params)
  const facetsPromise = fetchShopFacets({
    categoryIndex: categoryIndexPromise,
  })

  const [result, facets] = await Promise.all([browsePromise, facetsPromise])

  let heading = 'Shop All Jewelry'
  let eyebrow = '365D4U CATALOG'
  let description =
    'Hand-set VVS moissanite and solid gold custom pieces, signature designs, and ready-to-ship icons.'

  if (params.feed === 'flash') {
    heading = 'Flash Sale'
    eyebrow = 'LIMITED TIME DROPS'
    description = 'Active limited-quota flash offers on ready-to-order 365D4U pieces.'
  } else if (params.feed === 'live') {
    heading = 'Live Sale Picks'
    eyebrow = 'LIVE STREAM EXCLUSIVES'
    description = 'Featured pieces from our live studio broadcasts while quotas last.'
  } else if (params.feed === 'fresh') {
    heading = 'Fresh Drops'
    eyebrow = 'NEW ARRIVALS'
    description = 'Our latest atelier releases and newly crafted custom silhouettes.'
  } else if (result.resolvedCategory) {
    heading = result.resolvedCategory.name
  } else if (params.tag) {
    const matched =
      facets.hotTags.find((t) => t.slug.toLowerCase() === params.tag?.toLowerCase()) ??
      facets.allTags.find((t) => t.slug.toLowerCase() === params.tag?.toLowerCase())
    heading = matched?.name ?? params.tag.replace(/-/g, ' ')
    eyebrow = 'CURATED TAG'
  } else if (params.collection) {
    const matched = facets.collections.find(
      (c) => c.slug.toLowerCase() === params.collection?.toLowerCase()
    )
    heading = matched?.name ?? params.collection.replace(/-/g, ' ')
    eyebrow = 'COLLECTION'
  }

  const resolvedCategoryId = result.resolvedCategory?.id.startsWith('pcat_')
    ? result.resolvedCategory.id
    : params.category?.startsWith('pcat_')
      ? params.category
      : null

  return (
    <CatalogBrowseView
      basePath="/shop"
      title={heading}
      eyebrow={eyebrow}
      description={description}
      breadcrumbs={[{ label: 'Home', href: '/' }, { label: 'Shop' }]}
      params={params}
      result={result}
      facets={facets}
      subcategories={result.resolvedCategory?.children ?? []}
      activeCategoryHandle={result.resolvedCategory?.handle ?? null}
      categoryId={resolvedCategoryId}
    />
  )
}
