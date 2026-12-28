import { handleCatalogFeedRequest } from '@/lib/catalog-feed-xml'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return handleCatalogFeedRequest('GET')
}

export async function HEAD(): Promise<Response> {
  return handleCatalogFeedRequest('HEAD')
}
