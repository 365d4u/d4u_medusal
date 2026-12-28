import { jsonBffResponse } from '@/lib/bff-auth'
import { chatProxy } from '@/lib/chat-proxy'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  for (const [key, value] of params) {
    if ((key !== 'thread' && key !== 'earlier') || params.getAll(key).length !== 1 ||
        !/^[A-Za-z0-9_-]{32,512}$/.test(value) || (key === 'earlier' && !params.has('thread'))) {
      return jsonBffResponse({ code: 'INVALID_INPUT' }, { status: 400 })
    }
  }
  const result = await chatProxy(request, {
    method: 'GET', timeoutMs: 12_000,
    upstreamPath: '/store/account/chat-history' + (params.size ? '?' + params : ''),
  })
  return jsonBffResponse(result.body, {
    status: result.status,
    setCookies: result.setCookies,
    extraHeaders: result.retryAfter ? { 'Retry-After': result.retryAfter } : undefined,
  })
}
