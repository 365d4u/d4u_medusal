import { PDP_CAMPAIGN_HEADER, withCampaign } from '@/lib/custom-taxonomy-map'
import type { ReactNode } from 'react'
import { headers } from 'next/headers'
import { notFound, permanentRedirect } from 'next/navigation'
import { readCartSalesChannelFromCookieHeader } from '@/lib/cart-checkout-bff'
import { loadCachedProductDetail } from '@/lib/pdp-server-loader'

interface ProductHandleLayoutProps {
  children: ReactNode
  params: Promise<{ handle: string }>
}

/**
 * Route-segment layout for `/product/[handle]` placed outside `loading.tsx`'s
 * `<Suspense>` boundary:
 * - On direct HTML document requests (SSR / search crawlers / browser reload),
 *   resolves the canonical product status BEFORE React can flush a 200 streaming
 *   shell so unknown handles ALWAYS emit true HTTP 404 (never 200 soft-404) and
 *   legacy aliases ALWAYS emit true HTTP 308 + `Location`. Because
 *   `loadCachedProductDetail` is memoized via module-level `React.cache()`, valid
 *   matches are reused with zero duplicate upstream fetches by `page.tsx`.
 * - On client-side SPA RSC navigations (`RSC: 1`) and partial prefetches
 *   (`Next-Router-Prefetch`), returns `children` immediately so `loading.tsx`
 *   paints instantaneously and partial prefetches stop cleanly at `loading.tsx`.
 */
export default async function ProductHandleLayout({
  children,
  params,
}: ProductHandleLayoutProps) {
  const reqHeaders = await headers()
  const isRscOrPrefetch =
    reqHeaders.get('rsc') === '1' ||
    reqHeaders.get('next-router-prefetch') !== null

  if (!isRscOrPrefetch) {
    const { handle } = await params
    const cartSalesChannelId = readCartSalesChannelFromCookieHeader(
      reqHeaders.get('cookie')
    )
    const resolution = await loadCachedProductDetail(handle, cartSalesChannelId)
    if (resolution.kind === 'redirect') {
      permanentRedirect(withCampaign(resolution.destination, new URLSearchParams(reqHeaders.get(PDP_CAMPAIGN_HEADER) ?? '')))
    }
    if (resolution.kind === 'not_found') {
      notFound()
    }
  }

  return children
}
