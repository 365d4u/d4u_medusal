import { cache } from 'react'
import {
  fetchProductDetailByHandle,
  normalizeCartSalesChannelKey,
  normalizeProductHandleKey,
  type ProductDetailResolution,
} from './catalog-api.ts'

export type RequestCacheWrapper = <TArgs extends unknown[], TResult>(
  fn: (...args: TArgs) => TResult
) => (...args: TArgs) => TResult

/**
 * Builds a request-scoped memoized PDP detail loader keyed strictly by normalized
 * primitive arguments `(handle: string, cartSalesChannelId: string | null)`.
 *
 * - Never passes a freshly allocated object as a React `cache()` key.
 * - Anonymous requests (`cartSalesChannelId = null`) share one request-scoped fetch
 *   between `generateMetadata` and `ProductDetailPage`, backed by `revalidate: 60`.
 * - Active cart-channel requests (`cartSalesChannelId = "sc_..."`) use an isolated key
 *   and `cache: 'no-store'` inside `fetchProductDetailByHandle`, preventing cross-channel
 *   or anonymous cache contamination.
 */
export function createCachedProductDetailLoader(
  loader: (
    handle: string,
    cartSalesChannelId: string | null
  ) => Promise<ProductDetailResolution>,
  cacheWrapper: RequestCacheWrapper = cache
): (
  rawHandle: string,
  rawCartSalesChannelId?: string | null
) => Promise<ProductDetailResolution> {
  const cachedFetch = cacheWrapper(
    (handle: string, cartSalesChannelId: string | null) =>
      loader(handle, cartSalesChannelId)
  )

  return (
    rawHandle: string,
    rawCartSalesChannelId?: string | null
  ): Promise<ProductDetailResolution> => {
    const normalizedHandle = normalizeProductHandleKey(rawHandle)
    const normalizedChannel = normalizeCartSalesChannelKey(rawCartSalesChannelId)
    return cachedFetch(normalizedHandle, normalizedChannel)
  }
}

/**
 * Module-level React `cache()` singleton for server-side PDP metadata + page reads.
 */
export const loadCachedProductDetail = createCachedProductDetailLoader(
  (handle: string, cartSalesChannelId: string | null) =>
    fetchProductDetailByHandle(handle, { cartSalesChannelId })
)
