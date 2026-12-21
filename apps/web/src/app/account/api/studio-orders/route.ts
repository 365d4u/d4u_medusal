import { jsonBffResponse, proxyAuthenticatedMedusa } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  if (new URL(request.url).search) {
    return jsonBffResponse({ code: 'INVALID_INPUT' }, { status: 400 })
  }
  return proxyAuthenticatedMedusa(request, {
    method: 'GET',
    upstreamPath: '/store/account/orders/studio',
  })
}
