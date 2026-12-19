import { handleNewsletterSubscribe } from '@/lib/newsletter-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleNewsletterSubscribe(request)
}
