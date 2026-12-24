import { handleLandingPreviewExchangePost } from '@/lib/landing-preview-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleLandingPreviewExchangePost(request)
}
