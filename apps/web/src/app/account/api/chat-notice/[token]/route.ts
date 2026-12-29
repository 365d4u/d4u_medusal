import { chatNoticeResponse, chatNoticeToken } from '@d4u/contracts/live-chat-outbound'
import {
  executeAuthenticatedMedusa, fetchUpstreamJsonWithTimeout, jsonBffResponse, resolveBffUpstreamConfig,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params
  if (!chatNoticeToken.safeParse(token).success) return jsonBffResponse({ state: 'invalid' })
  const upstreamPath = '/store/account/chat-notice/' + token
  const auth = await executeAuthenticatedMedusa(request, { method: 'GET', upstreamPath })
  const options = { setCookies: auth.setCookies }
  try {
    if (auth.status === 200) return jsonBffResponse(chatNoticeResponse.parse(auth.body), options)
    if (auth.status === 401) {
      const config = resolveBffUpstreamConfig()
      if (!config.ok) return config.response
      const { backendUrl, publishableKey } = config.config
      const guest = await fetchUpstreamJsonWithTimeout(fetch, backendUrl + upstreamPath, {
        method: 'GET', cache: 'no-store', redirect: 'error', headers: { 'x-publishable-api-key': publishableKey },
      })
      const result = chatNoticeResponse.parse(guest.body)
      if (guest.status === 200 && (result.state === 'invalid' || result.state === 'unauthenticated')) {
        return jsonBffResponse(result, options)
      }
    }
  } catch {
    // Never reflect upstream diagnostics, tokens or unvalidated response fields.
  }
  return jsonBffResponse({ code: 'NOTICE_UNAVAILABLE' }, { ...options, status: 503 })
}
