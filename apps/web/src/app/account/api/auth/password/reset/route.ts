import { handlePublicAuthIssue } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

const ALLOWED_FIELDS = [
  'email',
  'code',
  'new_password',
  'device_label',
] as const

export async function POST(request: Request): Promise<Response> {
  return handlePublicAuthIssue(
    request,
    '/store/account/auth/password/reset',
    ALLOWED_FIELDS
  )
}
