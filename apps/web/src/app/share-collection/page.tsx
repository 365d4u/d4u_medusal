import type { Metadata } from 'next'
import Link from 'next/link'
import { WaterfallVideoProvider } from '@/components/catalog/WaterfallVideoContext'
import { ProductCard } from '@/components/storefront/ProductCard'
import { fetchSharedWishlist } from '@/lib/catalog-api'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Shared Collection | 365D4U',
  description: 'A curated 365D4U fine jewelry collection shared with you.',
  robots: {
    index: false,
    follow: false,
  },
}

interface ShareCollectionPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function ShareCollectionPage({
  searchParams,
}: ShareCollectionPageProps) {
  const sp = await searchParams
  const rawToken = Array.isArray(sp.token) ? sp.token[0] : sp.token
  const result = await fetchSharedWishlist(rawToken)

  return (
    <main id="main-content" data-clarity-mask="true" className="w-full bg-white text-[#111111]">
      <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8 pt-8 pb-20">
        <header className="mb-8 border-b border-[#e5e5e5] pb-6 space-y-2">
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
            SHARED WISHLIST
          </p>
          <h1 className="m-0 text-[28px] sm:text-[36px] font-semibold tracking-[-0.02em] text-[#111111]">
            Curated 365D4U Collection
          </h1>
          <p className="m-0 text-[14px] text-[#595959]">
            {result.status === 'ok'
              ? `${result.products.length} saved ${result.products.length === 1 ? 'piece' : 'pieces'} shared via a temporary 7-day link.`
              : 'Shared collection links remain active for 7 days.'}
          </p>
        </header>

        {result.status === 'ok' && result.products.length > 0 ? (
          <WaterfallVideoProvider>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-7 sm:gap-x-6">
              {result.products.map((product, idx) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  layout="grid"
                  priority={idx < 4}
                  order={idx}
                />
              ))}
            </div>
          </WaterfallVideoProvider>
        ) : (
          <div className="rounded-[16px] border border-[#e5e5e5] bg-[#f8f9fa] px-6 py-14 text-center space-y-4">
            <h2 className="m-0 text-[20px] font-semibold text-[#111111]">
              {result.status === 'ok'
                ? 'No pieces from this collection are currently available'
                : 'This shared collection link is invalid or has expired'}
            </h2>
            <p className="m-0 mx-auto max-w-md text-[14px] text-[#595959] leading-[1.6]">
              Shared 365D4U wishlists expire automatically after 7 days. Explore our live
              catalog to discover custom pendants, iced chains, and ready-to-ship pieces.
            </p>
            <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
              <Link
                href="/shop"
                className="rounded-full bg-[#111111] px-6 py-2.5 text-[13.5px] font-medium text-white no-underline hover:bg-[#333333]"
              >
                Explore Catalog
              </Link>
              <Link
                href="/"
                className="rounded-full border border-[#d4d4d4] bg-white px-6 py-2.5 text-[13.5px] font-medium text-[#111111] no-underline hover:border-[#111111]"
              >
                Return Home
              </Link>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
