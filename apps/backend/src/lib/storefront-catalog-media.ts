import { catalogVideoDimensions, storefrontHttpsUrl, storefrontProductVideoUrl } from '../shared/contracts'
import type { CatalogProductDetail } from '../shared/contracts'
import { normalizeComparableVideoUrl } from './admin-product-video'

type Media = CatalogProductDetail['media'][number]
const publicOrigins = new Set(['https://img.365d4u.com','https://img.3654u.top'])

function publicMedia(raw: unknown): Media | null {
  const url = storefrontHttpsUrl(raw)
  if (!url || !publicOrigins.has(url.origin) || url.search || url.pathname === '/') return null
  url.hash = ''
  return {url:url.href, type:/\.(?:mp4|webm|mov|m4v)$/i.test(url.href) ? 'video' : 'image'}
}

function excludedCoverVideo(raw: unknown): string | null {
  const validCover = storefrontProductVideoUrl(raw)
  return validCover ? normalizeComparableVideoUrl(validCover) : null
}

function matchesExcludedCover(mediaUrl: string, excluded: string | null): boolean {
  return Boolean(excluded && normalizeComparableVideoUrl(mediaUrl) === excluded)
}

export function mediaGallery(values: unknown[], excludeCover?: unknown): Media[] {
  const excluded = excludedCoverVideo(excludeCover)
  const gallery = new Map<string,Media>()
  for (const value of values) {
    const media = publicMedia(typeof value === 'object' && value ? (value as {url?:unknown}).url : value)
    if (media && !matchesExcludedCover(media.url,excluded)) gallery.set(media.url,media)
  }
  return [...gallery.values()]
}

type VideoMetadata = {video?:unknown; video_width?:unknown; video_height?:unknown}

export function catalogCardVideo(
  metadata?: VideoMetadata & {legacy?:VideoMetadata & {gallery_images?:unknown}},
  options?: {excludeCover?:unknown}
) {
  const excluded = excludedCoverVideo(options?.excludeCover)
  const legacy = metadata?.legacy
  for (const source of [legacy,metadata]) {
    const media = publicMedia(source?.video)
    if (media?.type === 'video' && !matchesExcludedCover(media.url,excluded)) {
      return {video_url:media.url,...catalogVideoDimensions(source?.video_width,source?.video_height)}
    }
  }
  if (Array.isArray(legacy?.gallery_images)) {
    for (const item of legacy.gallery_images) {
      if (item?.type !== 'video') continue
      const media = publicMedia(item.url)
      if (media?.type !== 'video' || matchesExcludedCover(media.url,excluded)) continue
      // A rejected primary URL may describe a different clip than this gallery entry.
      const useLegacySize = item.width == null && item.height == null && !legacy.video
      const dimensions = useLegacySize ? catalogVideoDimensions(legacy.video_width,legacy.video_height)
        : catalogVideoDimensions(item.width,item.height)
      return {video_url:media.url,...dimensions}
    }
  }
  return {video_url:null,video_width:null,video_height:null}
}
