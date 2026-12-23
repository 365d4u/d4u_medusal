import { clearDraftOnAuthChange } from '@/lib/checkout-draft-cookie'
import { handleBffGoogleLogin } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  const response = await handleBffGoogleLogin(request)
  return clearDraftOnAuthChange(response, { env: process.env })
}
