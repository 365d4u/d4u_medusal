import {
  handleGuestFavoritesGet,
  handleGuestFavoritesPost,
} from '@/lib/guest-favorites-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleGuestFavoritesGet(request)
}

export async function POST(request: Request): Promise<Response> {
  return handleGuestFavoritesPost(request)
}
