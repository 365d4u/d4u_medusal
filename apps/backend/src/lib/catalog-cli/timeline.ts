import { createHash } from 'node:crypto'
import { bad } from '../store-management'
import { origins } from './reads'

// Keep in sync with apps/web/src/lib/daily-shipments{,-shared}.ts. Anchor
// conflicts are resolved in original Feishu order, before the timeline sort.
const reserved = new Set(['main-content', 'site-header', 'site-footer', '__next', '__next_data__',
  'newsletter-email-dark', 'newsletter-email-light'])
const maxLength = 80
export function anchor(code: string, index: number) {
  const slug = code.trim().replace(/^order(?:\s+#?|\s*#)\s*/i, '').replace(/^#+/, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, maxLength)
  if (!slug) return 'order-' + (index + 1)
  return reserved.has(slug.toLowerCase()) ? 'shipment-' + slug : slug
}
export const timelineUrl = (id: string) => origins().storefront_origin + '/timeline#' + id

// Preserve legacy metadata and all historical entries, including old flat snapshots.
export function snapshot(raw: any) {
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
  throw bad('Unrecognized shipment snapshot. Refusing to replace historical data.')
}

function wrap(items: any[], root = {}, data = {}) {
  return { payload: { ...root, data: { ...data, data: { items } } }, items }
}

function fieldText(value: any): string {
  const part = (item: any) => typeof item === 'number' || typeof item === 'string' ? String(item)
    : typeof item?.text === 'string' ? item.text : typeof item?.name === 'string' ? item.name : ''
  const parts = Array.isArray(value) ? value : value?.value
  return (Array.isArray(parts) ? parts.map(part).join('') : part(value)).trim()
}
function timestamp(value: any, depth = 0): number {
  if (depth > 3 || value == null) return 0
  if (Array.isArray(value)) {
    for (const item of value) {
      const ms = timestamp(item, depth + 1)
      if (ms) return ms
    }
    return 0
  }
  if (typeof value === 'object') return timestamp(value.value ?? value.timestamp ?? value.text, depth + 1)
  const time = Number.isFinite(Number(value)) ? Number(value) : Date.parse(value)
  const ms = Math.round(time < 1e12 ? time * 1000 : time)
  return ms >= Date.UTC(2000,0) && ms <= Date.UTC(2100,0) ? ms : 0
}

export function timeline(items: any[], detail = false) {
  const used = new Set<string>()
  const suffixes = new Map<string, number>()
  return items.flatMap((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    const fields = entry.fields ?? entry
    const record = typeof entry.record_id === 'string' ? entry.record_id.trim() : ''
    const id = fieldText(fields['产品编号']) || record
    const time = timestamp(fields['时间'])
    const files = fields['每日出货素材']
    const media: any[] = Array.isArray(files) ? files : Array.isArray(files?.value) ? files.value : []
    const urls = new Set<string>()
    const slots: { type: string; url: string }[] = []
    let has_video = false
    for (const file of media) {
      const url = file?.media_url ?? file?.url ?? file?.tmp_url
      if (typeof url !== 'string' || !/^https:\/\//i.test(url) || urls.has(url)) continue
      urls.add(url)
      const video = [file.type,file.mime_type,file.file_type,file.media_type].some(v => /^video(?:\/|$)/i.test(v))
        || /\.(mp4|mov|webm|m4v|m3u8)(?:[?#]|$)/i.test(url)
      if (video) has_video = true
      if (detail) slots.push({ type: video ? 'video' : 'image', url })
    }
    if (!id && !time && !urls.size && !fields['邮箱']) return []
    const product_code = !id ? 'ORDER-' + (index + 1) : /^[A-Za-z0-9_#./+ -]{1,120}$/.test(id) && /[a-z0-9]/i.test(id)
      ? id : 'CUSTOM-' + createHash('sha256').update(id).digest('hex').slice(0, 16).toUpperCase()
    const base = anchor(product_code, index)
    let anchor_id = base, suffix = suffixes.get(base.toLowerCase()) ?? 2
    while (used.has(anchor_id.toLowerCase())) {
      const ending = '-' + suffix++
      anchor_id = base.slice(0, maxLength - ending.length) + ending
    }
    suffixes.set(base.toLowerCase(), suffix)
    used.add(anchor_id.toLowerCase())
    const record_id = /^[\w.:-]{1,128}$/.test(record) ? record : ''
    return [{
      ...(detail && { media: slots }),
      source_id: record_id.replace(/^cli:/, ''), record_id, product_code, status: 'published' as const,
      completed_at: time ? new Date(time).toISOString() : null, media_count: urls.size, has_video,
      anchor_id, public_url: timelineUrl(anchor_id),
    }]
  })
}
