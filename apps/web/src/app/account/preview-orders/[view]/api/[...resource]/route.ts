import {
  handlePreviewResourceRead,
  previewForbiddenResponse,
} from '@/lib/preview-orders-bff'

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  context: { params: Promise<{ view?: string; resource?: string[] }> }
) {
  const { view, resource } = await context.params
  return handlePreviewResourceRead(request, { view, resource })
}

export async function POST() {
  return previewForbiddenResponse()
}

export async function PUT() {
  return previewForbiddenResponse()
}

export async function PATCH() {
  return previewForbiddenResponse()
}

export async function DELETE() {
  return previewForbiddenResponse()
}

export async function HEAD() {
  return previewForbiddenResponse()
}
