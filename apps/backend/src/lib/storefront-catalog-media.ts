import { catalogVideoDimensions, normalizeComparableVideoUrl, storefrontHttpsUrl, storefrontProductVideoUrl } from '../shared/contracts'
import type { CatalogProductDetail } from '../shared/contracts'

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
    if (media && !matchesExcludedCover(media.url,excluded)) {
      const item = value as Partial<Media> | null
      const size = catalogVideoDimensions(item?.width,item?.height)
      if (size.video_width) gallery.set(media.url,{...media,width:size.video_width,height:size.video_height})
      else if (!gallery.has(media.url)) gallery.set(media.url,media)
    }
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

export function catalogMediaFields(metadata: Record<string,any> | null | undefined, thumbnail: string | null | undefined, cover: string | null) {
  const video = catalogCardVideo(metadata ?? undefined,{excludeCover:cover})
  const size = catalogVideoDimensions(cover && metadata?.catalog_cover_video_width,cover && metadata?.catalog_cover_video_height)
  const gallery = metadata?.legacy?.gallery_images
  const first = thumbnail && Array.isArray(gallery) ? gallery.find(item=>item?.url === thumbnail) : null
  let image = catalogVideoDimensions(thumbnail && metadata?.image_width,thumbnail && metadata?.image_height)
  if (!image.video_width) image = catalogVideoDimensions(first?.width,first?.height)
  return {
    ...video,detail_video_width:video.video_width,detail_video_height:video.video_height,
    image_width:image.video_width,image_height:image.video_height,
    cover_video_width:size.video_width,cover_video_height:size.video_height,
  }
}
