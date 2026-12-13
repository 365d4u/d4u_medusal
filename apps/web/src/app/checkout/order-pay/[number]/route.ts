import type { NextRequest } from 'next/server'
import {
  handleLegacyInvoiceRedirect,
  handleLegacyOrderPayPost,
} from '@/lib/invoice-bff'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ number: string }> }
): Promise<Response> {
  const { number } = await context.params
  const key = request.nextUrl.searchParams.get('key') ?? ''
  return handleLegacyInvoiceRedirect(request, { number, key })
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ number: string }> }
): Promise<Response> {
  const { number } = await context.params
  const key = request.nextUrl.searchParams.get('key') ?? ''
  return handleLegacyOrderPayPost(number, key)
}
