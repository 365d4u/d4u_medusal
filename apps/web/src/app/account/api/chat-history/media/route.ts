import { BFF_SECURITY_HEADERS, executeAuthenticatedMedusa, jsonBffResponse } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  const key = params.get('key')
  const range = request.headers.get('range')
  if (params.size !== 1 || !key || !/^[A-Za-z0-9_-]{32,512}$/.test(key) ||
      (range && !/^bytes=(?:\d{1,12}-\d{0,12}|-\d{1,12})$/.test(range))) {
    return jsonBffResponse({ code:'INVALID_INPUT' }, { status:400 })
  }
  const result = await executeAuthenticatedMedusa(request, {
    method: 'GET', streamMedia: true, timeoutMs: 18000,
    upstreamPath: '/store/account/chat-history/media?key=' + key,
    extraUpstreamHeaders: { 'Accept-Encoding': 'identity', ...(range ? { Range: range } : {}) },
  })
  const media = result.media
  if (!media) return jsonBffResponse(result.body, { status:result.status, setCookies:result.setCookies })
  const type = media.headers.get('content-type') || ''
  if (!/^(?:image\/(?:jpeg|png|webp|gif|avif|bmp)|video\/(?:mp4|quicktime|webm|ogg))$/.test(type)) {
    await media.body?.cancel()
    return jsonBffResponse({ code:'MEDIA_UNAVAILABLE' }, { status:502, setCookies:result.setCookies })
  }
  const headers = new Headers({
    ...BFF_SECURITY_HEADERS, 'Content-Type':type, 'Cache-Control':'private, no-store',
    'Cross-Origin-Resource-Policy':'same-origin', 'Content-Security-Policy':"default-src 'none'; media-src 'self'; sandbox",
  })
  for (const name of ['content-length','content-range','accept-ranges']) {
    const value = media.headers.get(name)
    if (value) headers.set(name,value)
  }
  for (const cookie of result.setCookies) headers.append('Set-Cookie',cookie)
  return new Response(media.body,{ status:media.status, headers })
}
