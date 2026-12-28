import { withCampaign } from '@/lib/custom-taxonomy-map'
import { notFound, permanentRedirect } from 'next/navigation'

export const dynamic = 'force-dynamic'

export default async function LegacyProductTagRedirect({
  params,
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const clean = slug.trim()
  if (!/^[a-z0-9][a-z0-9._-]{0,120}$/i.test(clean)) {
    notFound()
  }
  permanentRedirect(withCampaign(`/shop?tag=${encodeURIComponent(clean)}`, await searchParams))
}
