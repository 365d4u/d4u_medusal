import { proxyAuthenticatedMedusa, validatePathId } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { id } = await context.params
  const idCheck = validatePathId(id, 'id')
  if (!idCheck.ok) return idCheck.response

  return proxyAuthenticatedMedusa(request, {
    method: 'GET',
    upstreamPath: `/store/custom-orders/${encodeURIComponent(idCheck.value)}`,
  })
}
