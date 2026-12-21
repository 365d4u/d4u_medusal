import { withCampaign } from '@/lib/custom-taxonomy-map'
import { permanentRedirect } from 'next/navigation'
import {
  fetchCategoryIndex,
  resolveLegacyCategoryShortcut,
} from '@/lib/catalog-api'

export const dynamic = 'force-dynamic'

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function ReadyToShipRedirectPage({ searchParams }: Props) {
  const sp = await searchParams
  const type = Array.isArray(sp.type) ? sp.type[0] : sp.type
  const subtype = Array.isArray(sp.subtype) ? sp.subtype[0] : sp.subtype
  const index = await fetchCategoryIndex()
  permanentRedirect(
    withCampaign(resolveLegacyCategoryShortcut('ready-to-ship', { type, subtype }, index), sp)
  )
}
