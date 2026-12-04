const SOURCE_ORIGIN = 'https://img.365d4u.com'
const SOURCE_PREFIX = '/order_track/dailyimg/'
const TARGET_ORIGIN = 'https://img.3654u.top'
const TARGET_PREFIX = '/upload_daily_image/'
const SHIPMENT_FIELD = '每日出货素材'

function shipmentMediaMap(data) {
  if (data?.version !== 1 || !data.mappings || Array.isArray(data.mappings) ||
      typeof data.mappings !== 'object') {
    throw new Error('Invalid verified shipment media map')
  }
  const mappings = Object.entries(data.mappings)
  for (const [source, target] of mappings) {
    const filename = source.slice(SOURCE_PREFIX.length)
    const url = new URL(target)
    if (!source.startsWith(SOURCE_PREFIX) || !filename || filename === '.' || filename === '..' ||
        /[/\\]/.test(filename) || url.origin !== TARGET_ORIGIN || url.username || url.password ||
        url.search || url.hash || decodeURIComponent(url.pathname) !== TARGET_PREFIX + filename) {
      throw new Error('Shipment media map contains a path outside the verified R2 aliases')
    }
  }
  return new Map(mappings)
}

function rewriteShipmentImages(payload, mappings) {
  const items = payload?.data?.data?.items || []
  const stats = { items: items.length, rewritten: 0, unmatched: 0 }
  for (const item of items) {
    const media = item?.fields?.[SHIPMENT_FIELD]
    if (!Array.isArray(media)) continue
    for (const attachment of media) {
      const value = attachment?.media_url
      if (typeof value !== 'string' || !value.startsWith(SOURCE_ORIGIN + SOURCE_PREFIX)) continue
      const url = new URL(value)
      const target = !url.search && !url.hash && mappings.get(decodeURIComponent(url.pathname))
      if (!target) {
        stats.unmatched++
        continue
      }
      attachment.media_url = target
      stats.rewritten++
    }
  }
  return stats
}

module.exports = { rewriteShipmentImages, shipmentMediaMap }
