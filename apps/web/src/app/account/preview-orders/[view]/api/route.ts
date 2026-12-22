import { previewForbiddenResponse } from '@/lib/preview-orders-bff'

export const dynamic = 'force-dynamic'

export async function GET() {
  return previewForbiddenResponse()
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
