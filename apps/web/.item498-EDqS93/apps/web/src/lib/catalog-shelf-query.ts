type ShelfKind = 'tag' | 'collection'

/** Homepage tabs and their View All links share filters, except for the collection parameter name. */
export function catalogShelfQuery(kind: ShelfKind, key: string, target: 'shop' | 'upstream') {
  const params = new URLSearchParams()
  const slug = key.trim()
  if (kind === 'collection') {
    params.set(target === 'shop' ? 'collection' : 'legacy_collection', slug)
  } else if (slug.toLowerCase() === 'flash-sale') {
    params.set('feed', 'flash')
  } else if (slug.toLowerCase() !== 'all') {
    params.set('tag', slug)
  }
  params.set('sort', 'date')
  return params
}

export function catalogShelfHref(kind: ShelfKind, key: string) {
  return `/shop?${catalogShelfQuery(kind, key, 'shop')}`
}
