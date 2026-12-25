import { validateMutationRequest } from '@/lib/bff-auth'

// Customer cookies are intentionally scoped to /account. Preserve POST on the same origin.
export function POST(request: Request) {
  const rejected = validateMutationRequest(request)
  if (rejected) return rejected
  return new Response(null, { status: 307, headers: {
    Location: '/account/api/chat-session',
    'Cache-Control': 'no-store',
  } })
}
