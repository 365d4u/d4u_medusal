import { handleCategoryPreviewExchangePost } from '@/lib/category-preview-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleCategoryPreviewExchangePost(request)
}
