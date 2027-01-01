type ShelfKind = 'tag' | 'collection'

export const CUSTOM_CATEGORY = 'high-custom'

export function isNewArrivalTag(key: string) {
  return ['new-arrival-2026', 'new-arrival', 'new-arrivals'].includes(key.trim().toLowerCase())
}

export function catalogShelfQuery(kind: ShelfKind, key: string, target: 'shop' | 'upstream', categoryId?: string) {
  const params = new URLSearchParams()
  const slug = key.trim()
  if (kind === 'collection') {
    params.set(target === 'shop' ? 'collection' : 'legacy_collection', slug)
  } else if (isNewArrivalTag(slug)) {
    if (!categoryId) return null
    params.set('category_id', categoryId)
  } else if (slug.toLowerCase() === 'flash-sale') {
    params.set('feed', 'flash')
  } else if (slug.toLowerCase() !== 'all') {
    params.set('tag', slug)
  }
  params.set('sort', 'date')
  return params
}

export function catalogShelfHref(kind: ShelfKind, key: string) {
  if (kind === 'tag' && isNewArrivalTag(key)) return `/product-category/${CUSTOM_CATEGORY}`
  return `/shop?${catalogShelfQuery(kind, key, 'shop')}`
}
