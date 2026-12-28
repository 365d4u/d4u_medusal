import {
  handlePreviewExchange,
  previewForbiddenResponse,
} from '@/lib/preview-orders-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  return handlePreviewExchange(request)
}

export async function GET() {
  return previewForbiddenResponse()
}

export async function HEAD() {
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
