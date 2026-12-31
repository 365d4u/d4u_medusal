// Preserve legacy metadata and all historical entries, including old flat snapshots.
export function parseShipmentSnapshot(raw: any) {
  if (Array.isArray(raw)) return wrap(raw)
  if (raw == null || (typeof raw === 'object' && !Object.keys(raw).length)) return wrap([])
  if (Array.isArray(raw.data?.data?.items)) return { payload: raw, items: raw.data.data.items as any[] }
  if (Array.isArray(raw.data?.items)) {
    const { items, ...data } = raw.data
    return wrap(items, raw, data)
  }
  if (Array.isArray(raw.items)) {
    const { items, ...root } = raw
    return wrap(items, root)
  }
  return null
}

function wrap(items: any[], root = {}, data = {}) {
  return { payload: { ...root, data: { ...data, data: { items } } }, items }
}
