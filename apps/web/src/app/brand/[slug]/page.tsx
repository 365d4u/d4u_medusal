import { notFound, permanentRedirect } from 'next/navigation'

export const dynamic = 'force-dynamic'

export default async function LegacyBrandRedirect({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const clean = slug.trim()
  if (!/^[a-z0-9][a-z0-9._-]{0,120}$/i.test(clean)) {
    notFound()
  }
  permanentRedirect(`/shop?collection=${encodeURIComponent(clean)}`)
}
