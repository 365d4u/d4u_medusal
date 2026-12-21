import { withCampaign } from '@/lib/custom-taxonomy-map'
import { permanentRedirect } from 'next/navigation'

export const dynamic = 'force-dynamic'

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const SAFE_SLUG = /^[a-z0-9][a-z0-9._-]{0,120}$/i

export default async function LegacyListRedirectPage({ searchParams }: Props) {
  const sp = await searchParams
  const pick = (k: string) => {
    const v = sp[k]
    return (Array.isArray(v) ? v[0] : v)?.trim()
  }

  const next = new URLSearchParams()
  const tag = pick('tags') ?? pick('tag')
  const col = pick('collections') ?? pick('collection')
  const cat = pick('category')

  if (tag && SAFE_SLUG.test(tag)) next.set('tag', tag)
  if (col && SAFE_SLUG.test(col)) next.set('collection', col)
  if (cat && SAFE_SLUG.test(cat)) next.set('category', cat)

  const qs = next.toString()
  permanentRedirect(withCampaign(qs ? `/shop?${qs}` : '/shop', sp))
}
