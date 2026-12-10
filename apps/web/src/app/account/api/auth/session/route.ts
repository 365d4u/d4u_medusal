import {
  buildClearAuthSetCookieHeaders,
  evictRefreshCacheByToken,
  executeAuthenticatedMedusa,
  isSecureCookieRequest,
  jsonBffResponse,
  readAuthCookies,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  const { accessToken, refreshToken } = readAuthCookies(request)
  if (!accessToken && !refreshToken) {
    return jsonBffResponse({ authenticated: false, customer: null }, { status: 200 })
  }

  const result = await executeAuthenticatedMedusa(request, {
    method: 'GET',
    upstreamPath: '/store/account/profile',
  })

  if (result.status === 200) {
    return jsonBffResponse(
      {
        authenticated: true,
        customer: result.body,
      },
      {
        status: 200,
        setCookies: result.setCookies,
      }
    )
  }

  if (result.status === 401) {
    evictRefreshCacheByToken(refreshToken)
    const secure = isSecureCookieRequest(request)
    const clearCookies =
      result.setCookies.length > 0
        ? result.setCookies
        : buildClearAuthSetCookieHeaders({ secure })
    return jsonBffResponse(
      { authenticated: false, customer: null },
      { status: 200, setCookies: clearCookies }
    )
  }

  return jsonBffResponse(result.body, {
    status: result.status,
    setCookies: result.setCookies,
    extraHeaders: result.retryAfter
      ? { 'Retry-After': result.retryAfter }
      : undefined,
  })
}
