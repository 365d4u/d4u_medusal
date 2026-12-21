import { jsonBffResponse, proxyAuthenticatedMedusa } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  for (const [key, value] of params) {
    if ((key !== 'thread' && key !== 'earlier') || params.getAll(key).length !== 1 ||
        !/^[A-Za-z0-9_-]{32,512}$/.test(value) || (key === 'earlier' && !params.has('thread'))) {
      return jsonBffResponse({ code: 'INVALID_INPUT' }, { status: 400 })
    }
  }
  return proxyAuthenticatedMedusa(request, {
    method: 'GET',
    upstreamPath: '/store/account/chat-history' + (params.size ? '?' + params : ''),
  })
}
