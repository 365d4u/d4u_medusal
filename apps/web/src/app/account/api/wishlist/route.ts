import { handleWishlistGet, handleWishlistPost } from '@/lib/wishlist-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleWishlistGet(request)
}

export async function POST(request: Request): Promise<Response> {
  return handleWishlistPost(request)
}
