import type { Metadata } from 'next'
import Link from 'next/link'
import { CatalogBrowseView } from '@/components/catalog/CatalogBrowseView'
import { SearchBarClient } from '@/components/catalog/SearchBarClient'
import {
  fetchCatalogBrowse,
  fetchCategoryIndex,
  fetchShopFacets,
  parseShopSearchParams,
} from '@/lib/catalog-api'

export const dynamic = 'force-dynamic'

interface SearchPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const POPULAR_SEARCHES = [
  'Cuban Chain',
  'Tennis Chain',
  'Custom Pendant',
  'Photo Pendant',
  'Ring',
  'Clover Bracelet',
  'Grillz',
] as const

export async function generateMetadata({
  searchParams,
}: SearchPageProps): Promise<Metadata> {
  const raw = await searchParams
  const params = parseShopSearchParams(raw)
  return {
    title: params.q ? `Search: ${params.q} | 365D4U` : 'Search Catalog | 365D4U',
    description:
      'Search 365D4U custom fine jewelry, iced chains, pendants, bracelets, rings, and ready-to-ship drops.',
    robots: { index: false, follow: true },
  }
}

export default async function SearchPage({ searchParams }: SearchPageProps) {
  const raw = await searchParams
  const params = parseShopSearchParams(raw)
  const categoryIndex = await fetchCategoryIndex()
  const facets = await fetchShopFacets({ categoryIndex })

  if (!params.q) {
    return (
      <main id="main-content" className="w-full bg-white text-[#111111]">
        <div className="mx-auto max-w-[1340px] px-4 sm:px-5 pt-3 pb-20 sm:pt-5 sm:pb-24">
          <header className="mb-4 sm:mb-5">
            <h1 className="m-0 text-[24px] sm:text-[32px] font-semibold tracking-[-0.02em] leading-[1.15] text-[#111111]">
              Search 365D4U Jewelry
            </h1>
          </header>

          <SearchBarClient initialQuery="" />

          <div className="mt-10 grid grid-cols-1 md:grid-cols-2 gap-8 border-t border-[#e5e5e5] pt-8">
            <section className="space-y-3">
              <h2 className="m-0 text-[12px] font-semibold uppercase tracking-[0.14em] text-[#737373]">
                Popular Searches
              </h2>
              <div className="flex flex-wrap gap-2">
                {POPULAR_SEARCHES.map((term) => (
                  <Link
                    key={term}
                    href={`/search?q=${encodeURIComponent(term)}`}
                    prefetch={false}
                    className="rounded-full border border-[#e5e5e5] bg-[#f8f9fa] px-4 py-2 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111] hover:bg-white transition-colors"
                  >
                    {term}
                  </Link>
                ))}
              </div>
            </section>

            <section className="space-y-3">
              <h2 className="m-0 text-[12px] font-semibold uppercase tracking-[0.14em] text-[#737373]">
                Explore Curated Tags &amp; Collections
              </h2>
              <div className="flex flex-wrap gap-2">
                {facets.hotTags.slice(0, 6).map((tag) => (
                  <Link
                    key={tag.id}
                    href={tag.href}
                    prefetch={false}
                    className="rounded-full border border-[#e5e5e5] bg-white px-4 py-2 text-[13px] font-medium text-[#333333] no-underline hover:border-[#111111] hover:text-[#111111] transition-colors"
                  >
                    {tag.name}
                  </Link>
                ))}
                {facets.collections.slice(0, 6).map((col) => (
                  <Link
                    key={col.id}
                    href={col.href}
                    prefetch={false}
                    className="rounded-full border border-[#e5e5e5] bg-white px-4 py-2 text-[13px] font-medium text-[#333333] no-underline hover:border-[#111111] hover:text-[#111111] transition-colors"
                  >
                    {col.name}
                  </Link>
                ))}
              </div>
            </section>
          </div>
        </div>
      </main>
    )
  }

  const result = await fetchCatalogBrowse(params, { categoryIndex })
  const resolvedCategoryId = result.resolvedCategory?.id.startsWith('pcat_')
    ? result.resolvedCategory.id
    : params.category?.startsWith('pcat_')
      ? params.category
      : null

  return (
    <CatalogBrowseView
      basePath="/search"
      title={`Results for “${params.q}”`}
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Search' },
      ]}
      params={params}
      result={result}
      facets={facets}
      activeCategoryHandle={result.resolvedCategory?.handle ?? null}
      categoryId={resolvedCategoryId}
      topSlot={<SearchBarClient initialQuery={params.q} />}
    />
  )
}
