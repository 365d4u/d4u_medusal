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
        <div className="mx-auto max-w-[1340px] px-4 sm:px-5 pt-5 pb-20 sm:pt-6 sm:pb-24">
          <nav aria-label="Breadcrumb" className="mb-5">
            <ol className="flex items-center gap-1.5 text-[12.5px] text-[#737373] list-none m-0 p-0">
              <li>
                <Link href="/" className="text-[#737373] hover:text-[#111111] no-underline">
                  Home
                </Link>
              </li>
              <li aria-hidden="true">/</li>
              <li className="font-medium text-[#111111]">Search</li>
            </ol>
          </nav>

          <header className="space-y-3 mb-7">
            <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
              CATALOG SEARCH
            </p>
            <h1 className="m-0 text-[30px] sm:text-[38px] font-semibold tracking-[-0.02em] text-[#111111]">
              Search 365D4U Jewelry
            </h1>
            <p className="m-0 text-[14.5px] text-[#595959] max-w-xl">
              Search by style, title, setting, or SKU across our custom atelier and
              ready-to-ship collection.
            </p>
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
      eyebrow="CATALOG SEARCH"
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
