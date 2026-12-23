import {
  handleStorefrontFavoritesGet,
  handleStorefrontFavoritesPost,
} from '@/lib/guest-favorites-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleStorefrontFavoritesGet(request)
}

export async function POST(request: Request): Promise<Response> {
  return handleStorefrontFavoritesPost(request)
}
