import { handlePublicAuthIssue } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

const ALLOWED_FIELDS = ['id_token', 'code', 'device_label'] as const

export async function POST(request: Request): Promise<Response> {
  return handlePublicAuthIssue(
    request,
    '/store/account/auth/google',
    ALLOWED_FIELDS
  )
}
