import { handleHomepageBannersGet } from '@/lib/homepage-banners-route'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return handleHomepageBannersGet()
}
