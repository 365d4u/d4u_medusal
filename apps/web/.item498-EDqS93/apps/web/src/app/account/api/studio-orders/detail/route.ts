import { studioOrderNumber } from '@d4u/contracts/studio-order'
import { jsonBffResponse, proxyAuthenticatedMedusa, STUDIO_PRODUCTS_TIMEOUT_MS } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams
  const number = params.get('order_no')
  if (params.size !== 1 || !number || !studioOrderNumber.test(number)) {
    return jsonBffResponse({ code: 'INVALID_INPUT' }, { status: 400 })
  }
  return proxyAuthenticatedMedusa(request, {
    method: 'GET',
    timeoutMs: STUDIO_PRODUCTS_TIMEOUT_MS,
    upstreamPath: '/store/account/orders/studio/detail?order_no=' + encodeURIComponent(number),
  })
}
