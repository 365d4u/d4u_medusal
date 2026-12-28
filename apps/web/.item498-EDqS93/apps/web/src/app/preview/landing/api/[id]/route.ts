import { handleLandingPreviewSnapshotGet } from '@/lib/landing-preview-bff'

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { id } = await context.params
  return handleLandingPreviewSnapshotGet(request, id)
}
