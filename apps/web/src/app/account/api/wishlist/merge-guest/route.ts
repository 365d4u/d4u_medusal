import { handleWishlistMergeGuestPost } from '@/lib/guest-favorites-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleWishlistMergeGuestPost(request)
}
