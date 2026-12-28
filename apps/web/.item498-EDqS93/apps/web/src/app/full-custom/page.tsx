import { permanentRedirect } from 'next/navigation'
import {
  fetchCategoryIndex,
  resolveLegacyCategoryShortcut,
} from '@/lib/catalog-api'
import {
  appendPreservedQueryParams,
  firstNonEmptySearchParam,
} from '@/lib/custom-taxonomy-map'

export const dynamic = 'force-dynamic'

const CONSUMED_SHORTCUT_KEYS = new Set(['type', 'subtype'])

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function FullCustomRedirectPage({ searchParams }: Props) {
  const sp = await searchParams
  const type = firstNonEmptySearchParam(sp.type)
  const subtype = firstNonEmptySearchParam(sp.subtype)
  const index = await fetchCategoryIndex()
  const baseDestination = resolveLegacyCategoryShortcut(
    'high-custom',
    { type, subtype },
    index
  )
  permanentRedirect(
    appendPreservedQueryParams(baseDestination, sp, {
      omitKeys: CONSUMED_SHORTCUT_KEYS,
    })
  )
}
