import { clearDraftOnAuthChange } from '@/lib/checkout-draft-cookie'
import { handlePublicAuthIssue } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

const ALLOWED_FIELDS = ['email', 'password', 'device_label'] as const

export async function POST(request: Request): Promise<Response> {
  const response = await handlePublicAuthIssue(
    request,
    '/store/account/auth/password/login',
    ALLOWED_FIELDS
  )
  return clearDraftOnAuthChange(response, { env: process.env })
}
