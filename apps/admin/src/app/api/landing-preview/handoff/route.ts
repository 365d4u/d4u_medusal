import { handleLandingPreviewHandoffPost } from '@/lib/landing-preview-handoff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleLandingPreviewHandoffPost(request)
}
