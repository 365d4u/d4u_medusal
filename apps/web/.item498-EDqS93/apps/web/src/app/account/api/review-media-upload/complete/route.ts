import { handleReviewMediaUploadComplete } from '@/lib/shop-feedback-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleReviewMediaUploadComplete(request)
}
