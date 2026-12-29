import { handlePublicAuthIssue } from '@/lib/bff-auth'
import { clearDraftOnAuthChange } from '@/lib/checkout-draft-cookie'

export async function POST(request: Request) {
  const result = await handlePublicAuthIssue(request, '/store/account/chat-notice/otp/verify', ['token', 'code'])
  return clearDraftOnAuthChange(result, { env: process.env })
}
