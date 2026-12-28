import { clearDraftOnAuthChange } from '@/lib/checkout-draft-cookie'
import { handlePublicAuthIssue } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

const ALLOWED_FIELDS = [
  'email',
  'code',
  'first_name',
  'last_name',
  'device_label',
  'anonymous_id',
] as const

export async function POST(request: Request): Promise<Response> {
  const response = await handlePublicAuthIssue(
    request,
    '/store/account/auth/otp/verify',
    ALLOWED_FIELDS
  )
  return clearDraftOnAuthChange(response, { env: process.env })
}
