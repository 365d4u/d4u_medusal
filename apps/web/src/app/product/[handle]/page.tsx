import { Suspense } from 'react'
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import Link from 'next/link'
import { notFound, permanentRedirect } from 'next/navigation'
import { ProductDetailClient } from '@/components/pdp/ProductDetailClient'
import { ProductDiscussionClient } from '@/components/pdp/ProductDiscussionClient'
import { ProductPoliciesAccordion } from '@/components/pdp/ProductPoliciesAccordion'
import { readCartSalesChannelFromCookieHeader } from '@/lib/cart-checkout-bff'
import {
  fetchGlobalPolicies,
  fetchProductDetailByHandle,
  fetchProductDiscussion,
  serializeJsonLd,
} from '@/lib/catalog-api'

export const dynamic = 'force-dynamic'

interface ProductPageProps {
  params: Promise<{ handle: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export async function generateMetadata({
  params,
}: ProductPageProps): Promise<Metadata> {
  const { handle } = await params
  const resolution = await fetchProductDetailByHandle(handle)
  if (resolution.kind !== 'match') {
    return { title: 'Product | 365D4U' }
  }

  const { product } = resolution
  const firstImg = product.media.find((m) => m.type === 'image')?.url
  const desc =
    product.subtitle ||
    (product.isCustomQuote
      ? `${product.title} — Bespoke made-to-order fine jewelry crafted by 365D4U. Request a custom quote.`
      : `${product.title} — Hand-set fine jewelry from 365D4U with 1.5-year free warranty and insured worldwide delivery.`)

  return {
    title: `${product.title} | 365D4U`,
    description: desc,
    alternates: {
      canonical: `/product/${encodeURIComponent(product.handle)}`,
    },
    openGraph: {
      title: `${product.title} | 365D4U`,
      description: desc,
      images: firstImg ? [{ url: firstImg }] : undefined,
    },
  }
}

export default async function ProductDetailPage({
  params,
  searchParams,
}: ProductPageProps) {
  const [{ handle }, rawSearch, reqHeaders] = await Promise.all([
    params,
    searchParams,
    headers(),
  ])
  const cartSalesChannelId = readCartSalesChannelFromCookieHeader(
    reqHeaders.get('cookie')
  )

  const resolution = await fetchProductDetailByHandle(handle, {
    cartSalesChannelId,
  })
  if (resolution.kind === 'redirect') {
    permanentRedirect(resolution.destination)
  }
  if (resolution.kind === 'not_found') {
    notFound()
  }
  if (resolution.kind === 'error') {
    return (
      <main id="main-content" className="w-full bg-white text-[#111111]">
        <div className="mx-auto max-w-[680px] px-4 sm:px-6 py-20 text-center space-y-5">
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
            TEMPORARY AVAILABILITY ISSUE
          </p>
          <h1 className="m-0 font-serif-luxury text-3xl font-semibold text-[#111111]">
            Unable to Load Product Details Right Now
          </h1>
          <p className="m-0 text-sm text-[#595959] leading-relaxed">
            {resolution.message}
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <Link
              href={`/product/${encodeURIComponent(handle)}`}
              className="rounded-full bg-[#111111] px-6 py-2.5 text-[13.5px] font-medium text-white no-underline hover:bg-[#333333]"
            >
              Try Again
            </Link>
            <Link
              href="/shop"
              className="rounded-full border border-[#d4d4d4] bg-white px-6 py-2.5 text-[13.5px] font-medium text-[#111111] no-underline hover:border-[#111111]"
            >
              Browse Catalog
            </Link>
          </div>
        </div>
      </main>
    )
  }

  const { product } = resolution
  const rawDiscPage = Array.isArray(rawSearch.discussion_page)
    ? rawSearch.discussion_page[0]
    : rawSearch.discussion_page
  const discussionPageNum =
    rawDiscPage && /^\d+$/.test(rawDiscPage)
      ? Math.max(1, Number.parseInt(rawDiscPage, 10))
      : 1

  const discussionIds = [product.id, ...(product.legacyId ? [product.legacyId] : [])]

  const [policies, discussion] = await Promise.all([
    fetchGlobalPolicies(),
    fetchProductDiscussion({
      productIds: discussionIds,
      page: discussionPageNum,
      perPage: 10,
    }),
  ])

  const primaryCategory = product.categories[0] ?? null
  const primaryImage = product.media.find((m) => m.type === 'image')?.url

  // Safe Product JSON-LD: strictly omit price on Custom Quote pieces
  const productJsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.title,
    ...(product.subtitle ? { description: product.subtitle } : {}),
    ...(primaryImage ? { image: [primaryImage] } : {}),
    brand: {
      '@type': 'Brand',
      name: '365D4U',
    },
    ...(!product.isCustomQuote && product.minPrice !== null
      ? {
          offers: {
            '@type':
              product.maxPrice && product.maxPrice !== product.minPrice
                ? 'AggregateOffer'
                : 'Offer',
            priceCurrency: product.currencyCode,
            ...(product.maxPrice && product.maxPrice !== product.minPrice
              ? { lowPrice: product.minPrice, highPrice: product.maxPrice }
              : { price: product.minPrice }),
            availability: product.variants.some((v) => v.inStock)
              ? 'https://schema.org/InStock'
              : 'https://schema.org/OutOfStock',
          },
        }
      : {}),
  }

  return (
    <main id="main-content" className="w-full bg-white text-[#111111]">
      <script
        type="application/ld+json"
        // Safe JSON-LD with strict `<` / `>` / `&` escaping (zero raw legacy HTML)
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(productJsonLd) }}
      />

      {/* Proposal C Breadcrumb Band */}
      <div className="border-b border-[#ece9e2]">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8 py-3">
          <nav aria-label="Breadcrumb">
            <ol className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-[#737373] list-none m-0 p-0">
              <li>
                <Link
                  href="/"
                  className="text-[#737373] hover:text-[#111111] no-underline transition-colors"
                >
                  Home
                </Link>
              </li>
              <li aria-hidden="true">/</li>
              <li>
                <Link
                  href="/shop"
                  className="text-[#737373] hover:text-[#111111] no-underline transition-colors"
                >
                  Shop
                </Link>
              </li>
              {primaryCategory ? (
                <>
                  <li aria-hidden="true">/</li>
                  <li>
                    <Link
                      href={`/product-category/${encodeURIComponent(primaryCategory.handle)}`}
                      prefetch={false}
                      className="text-[#737373] hover:text-[#111111] no-underline transition-colors"
                    >
                      {primaryCategory.name}
                    </Link>
                  </li>
                </>
              ) : null}
              <li aria-hidden="true">/</li>
              <li className="font-medium text-[#111111] truncate max-w-[260px] sm:max-w-md">
                {product.title}
              </li>
            </ol>
          </nav>
        </div>
      </div>

      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8 pt-6 pb-20 sm:pt-7">
        {/* Main Gallery + Purchase / Custom Quote Panel */}
        <Suspense
          fallback={
            <div className="min-h-[480px] rounded-[16px] bg-[#f7f6f3] animate-pulse" />
          }
        >
          <ProductDetailClient
            product={product}
            discussionCount={discussion.total}
          />
        </Suspense>

        {/* Specifications & Global Policies Accordions */}
        <ProductPoliciesAccordion product={product} policies={policies} />

        {/* Honest Questions & Discussion Thread (NOT Star Ratings) */}
        <ProductDiscussionClient
          productId={product.id}
          productHandle={product.handle}
          initialPage={discussion}
        />
      </div>
    </main>
  )
}
