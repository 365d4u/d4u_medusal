import { handleHighCustomPinsQuery } from '@/lib/high-custom-pins-api'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  return handleHighCustomPinsQuery(request)
}
