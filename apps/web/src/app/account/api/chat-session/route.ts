import { proxyAuthenticatedMedusa, validateMutationRequest } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const rejected = validateMutationRequest(request)
  if (rejected) return rejected
  return proxyAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: '/store/account/chat-session',
    body: {},
  })
}
