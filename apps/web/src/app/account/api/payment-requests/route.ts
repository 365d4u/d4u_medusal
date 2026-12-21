import {
  parsePaginationQuery,
  proxyAuthenticatedMedusa,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const pagination = parsePaginationQuery(url.searchParams, { maxLimit: 50 })
  if (!pagination.ok) return pagination.response

  return proxyAuthenticatedMedusa(request, {
    method: 'GET',
    upstreamPath: `/store/account/orders/payment-requests${pagination.queryString}`,
  })
}
