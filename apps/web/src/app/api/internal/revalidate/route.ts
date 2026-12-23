import { revalidatePath, revalidateTag } from 'next/cache'
import { handleInternalRevalidatePost } from '@/lib/revalidate-internal'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleInternalRevalidatePost(request, {
    revalidateTagFn: (tag) => revalidateTag(tag),
    revalidatePathFn: (path) => revalidatePath(path),
  })
}
