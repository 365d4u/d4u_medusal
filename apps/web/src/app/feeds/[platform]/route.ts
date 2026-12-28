import { handlePlatformCatalogFeedRequest } from '@/lib/catalog-feeds-proxy'

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  context: { params: Promise<{ platform: string }> }
): Promise<Response> {
  const { platform } = await context.params
  return handlePlatformCatalogFeedRequest(request, platform)
}

export async function HEAD(
  request: Request,
  context: { params: Promise<{ platform: string }> }
): Promise<Response> {
  const { platform } = await context.params
  return handlePlatformCatalogFeedRequest(request, platform)
}
