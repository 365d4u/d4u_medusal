import {
  handlePublicAuthForward,
  LOGIN_OTP_UPSTREAM_TIMEOUT_MS,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

const ALLOWED_FIELDS = ['email', 'purpose'] as const

export async function POST(request: Request): Promise<Response> {
  return handlePublicAuthForward(
    request,
    '/store/account/auth/otp/request',
    ALLOWED_FIELDS,
    { timeoutMs: LOGIN_OTP_UPSTREAM_TIMEOUT_MS }
  )
}
