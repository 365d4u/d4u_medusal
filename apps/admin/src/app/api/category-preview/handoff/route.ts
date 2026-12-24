import { handleCategoryPreviewHandoffPost } from '@/lib/category-preview-handoff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleCategoryPreviewHandoffPost(request)
}
