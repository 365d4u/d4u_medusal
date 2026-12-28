import { handleCatalogProductsQuery } from '@/lib/catalog-products-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  return handleCatalogProductsQuery(request)
}
