import { handleCatalogShelfQuery } from '@/lib/catalog-shelf-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  return handleCatalogShelfQuery(request)
}
