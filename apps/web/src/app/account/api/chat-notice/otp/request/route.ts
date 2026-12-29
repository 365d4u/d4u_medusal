import { handlePublicAuthForward, LOGIN_OTP_UPSTREAM_TIMEOUT_MS } from '@/lib/bff-auth'

export function POST(request: Request) {
  return handlePublicAuthForward(request, '/store/account/chat-notice/otp/request', ['token'],
    { timeoutMs: LOGIN_OTP_UPSTREAM_TIMEOUT_MS })
}
