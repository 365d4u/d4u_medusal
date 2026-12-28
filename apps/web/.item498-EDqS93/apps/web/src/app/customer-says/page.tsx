import type { Metadata } from 'next'
import Link from 'next/link'
import { CustomerReviewsClient } from '@/components/reviews/CustomerReviewsClient'
import { fetchStoreReviews } from '@/lib/catalog-api'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Customer Reviews | 365D4U',
  description:
    'Read verified client photos, unboxing videos, and authentic reviews of 365D4U custom fine jewelry, moissanite chains, and bespoke pendants.',
  alternates: {
    canonical: '/customer-says',
  },
}

interface CustomerSaysPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function CustomerSaysPage({
  searchParams,
}: CustomerSaysPageProps) {
  const sp = await searchParams
  const pick = (k: string) => {
    const v = sp[k]
    return (Array.isArray(v) ? v[0] : v)?.trim()
  }

  const pageRaw = pick('page')
  const page =
    pageRaw && /^\d+$/.test(pageRaw) ? Math.max(1, Number.parseInt(pageRaw, 10)) : 1

  const ratingRaw = pick('rating')
  const ratingFilter =
    ratingRaw && /^[1-5]$/.test(ratingRaw) ? Number.parseInt(ratingRaw, 10) : null

  const sortRaw = pick('sort')
  const sortBy: 'date_desc' | 'rating_desc' | 'rating_asc' =
    sortRaw === 'rating_desc' || sortRaw === 'rating_asc' ? sortRaw : 'date_desc'

  const pageData = await fetchStoreReviews({
    page,
    perPage: 12,
    ratingFilter,
    sortBy,
  })

  return (
    <main id="main-content" className="w-full bg-white text-[#111111]">
      <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8 pt-6 pb-20 sm:pt-8">
        <nav aria-label="Breadcrumb" className="mb-5">
          <ol className="flex items-center gap-1.5 text-[12.5px] text-[#737373] list-none m-0 p-0">
            <li>
              <Link href="/" className="text-[#737373] hover:text-[#111111] no-underline">
                Home
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li className="font-medium text-[#111111]">Customer Reviews</li>
          </ol>
        </nav>

        <header className="mb-8 space-y-2.5">
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
            VERIFIED CLIENT FEEDBACK
          </p>
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <h1 className="m-0 text-[30px] sm:text-[38px] font-semibold tracking-[-0.02em] leading-[1.15] text-[#111111]">
              Customer Says
            </h1>
            <p className="m-0 text-[14px] text-[#595959] tabular-nums">
              <span className="font-semibold text-[#111111]">
                {pageData.total.toLocaleString('en-US')}
              </span>{' '}
              verified store {pageData.total === 1 ? 'review' : 'reviews'}
            </p>
          </div>
          <p className="m-0 max-w-2xl text-[14.5px] leading-[1.6] text-[#555555]">
            Real photos, videos, and unfiltered feedback from collectors wearing 365D4U
            custom pendants, iced chains, rings, and ready-to-ship pieces worldwide.
          </p>
        </header>

        <CustomerReviewsClient
          pageData={pageData}
          activeRating={ratingFilter}
          activeSort={sortBy}
        />
      </div>
    </main>
  )
}
