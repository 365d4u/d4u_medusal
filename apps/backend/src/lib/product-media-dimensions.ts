import { catalogVideoDimensions, displayDimensions, type DisplayDimensions } from '../shared/contracts'
import { probeMediaDimensions, trustedMediaUrl } from './media-dimensions'

type Metadata = Record<string,any>
type Product = { metadata?: Metadata | null; thumbnail?: string | null }
type MediaInput = Metadata & {
  thumbnail?: string | null; images?: string[]; gallery_images?: Metadata[]
}
export type DimensionProbe = (url: string) => Promise<DisplayDimensions | null>

export function storedSize(record?: Metadata | null, prefix = '') {
  const { video_width,video_height } = catalogVideoDimensions(record?.[prefix+'width'],record?.[prefix+'height'])
  return displayDimensions(video_width,video_height)
}

function sizeKeys(prefix: string, size: DisplayDimensions | null) {
  return { [prefix+'width']:size?.width ?? null, [prefix+'height']:size?.height ?? null }
}

// Deltas only. Callers merge the legacy delta separately because Medusa merges
// metadata shallowly. A pair is always read from one source and one exact URL.
export async function productMediaPatch(input: MediaInput, current?: Product, probe: DimensionProbe = probeMediaDimensions) {
  const old = current?.metadata ?? {}
  const legacy: Metadata = {}, root: Metadata = {}
  const pending = new Map<string,Promise<DisplayDimensions | null>>()
  function resolve(url: unknown, supplied: DisplayDimensions | null, previous?: DisplayDimensions | null) {
    if (!url || typeof url !== 'string') return null
    if (supplied || previous) return supplied ?? previous ?? null
    const key = trustedMediaUrl(url)
    if (!key) return null
    if (!pending.has(key)) pending.set(key,probe(key).catch(()=>null))
    return pending.get(key)!
  }
  if (input.catalog_cover_video !== undefined) {
    const url = input.catalog_cover_video
    const size = await resolve(url,storedSize(input,'cover_video_') ?? storedSize(input,'catalog_cover_video_'),
      url === old.catalog_cover_video ? storedSize(old,'catalog_cover_video_') : null)
    Object.assign(root,sizeKeys('catalog_cover_video_',size))
  }
  if (input.video !== undefined) {
    const url = input.video
    const source = old.legacy?.video ? old.legacy : old
    const size = await resolve(url,storedSize(input,'detail_video_') ?? storedSize(input,'video_'),
      url === source.video ? storedSize(source,'video_') : null)
    Object.assign(legacy,sizeKeys('video_',size))
    // The old root video is a read-only fallback for imports. Never revive it on clear.
    if (old.video || old.video_width != null || old.video_height != null)
      Object.assign(root,{video:''},sizeKeys('video_',null))
  }
  const gallery: any[] = Array.isArray(old.legacy?.gallery_images) ? old.legacy.gallery_images : []
  const hints = new Map(input.gallery_images?.map(item=>[item.url,item]))
  const previous = new Map(gallery.filter(g=>g?.url).map(g=>[g.url,g]))
  const main = input.thumbnail
  let primary: DisplayDimensions | null = null
  if (main !== undefined) {
    primary = await resolve(main,storedSize(input,'image_') ?? storedSize(hints.get(main)),
      (main === current?.thumbnail ? storedSize(old,'image_') : null) ?? storedSize(previous.get(main)))
    Object.assign(root,sizeKeys('image_',primary))
  }
  if (input.images || hints.size || (main && previous.has(main))) {
    const urls = new Set(input.images ?? [...hints.keys(),...(main && previous.has(main) ? [main] : [])])
    const entries = [...urls].map(url=>({ ...previous.get(url), url, type:'image' }))
    // Bound parallelism for image-only native saves with large galleries.
    let cursor = 0
    await Promise.all(Array.from({length:Math.min(4,entries.length)}, async () => {
      while (cursor < entries.length) {
        const entry = entries[cursor++]
        const size = entry.url === main ? primary : await resolve(entry.url,storedSize(hints.get(entry.url)),storedSize(entry))
        Object.assign(entry,sizeKeys('',size))
      }
    }))
    if (input.images) {
      const retained = gallery.filter(g=>g?.type === 'video' || !g?.url)
      legacy.gallery_images = [...retained,...entries]
      // The storefront also reads the imported cover independently of the gallery.
      const imported = old.legacy?.image
      if (imported && imported !== main && !urls.has(imported) &&
          (imported === current?.thumbnail || previous.has(imported) || !urls.size)) {
        legacy.image = null
      }
    } else {
      // A thumbnail-only edit must not reorder gallery items.
      const byUrl = new Map(entries.map(item=>[item.url,item]))
      legacy.gallery_images = [
        ...gallery.map(item=>byUrl.get(item?.url) ?? item),
        ...entries.filter(item=>!previous.has(item.url)),
      ]
    }
  }
  return {root,legacy}
}
