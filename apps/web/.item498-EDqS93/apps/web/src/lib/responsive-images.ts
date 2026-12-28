import { toSafeImageUrl } from './media-url.ts'

// A short subset of Next's existing imageSizes/deviceSizes keeps repeated
// carousel markup small. The original CDN URL remains the img src fallback.
const widths = {
  icon: [64, 96, 128, 256],
  card: [256, 384, 640, 750, 1080],
} as const

export function thumbnailSrcSet(src: string, kind: keyof typeof widths = 'card') {
  if (!/\.(?:png|jpe?g|webp|avif)$/i.test(src) || !toSafeImageUrl(src)) return undefined
  const encoded = encodeURIComponent(src)
  return widths[kind]
    .map(width => `/_next/image?url=${encoded}&w=${width}&q=85 ${width}w`)
    .join(', ')
}

export function retryOriginalImage(img: HTMLImageElement) {
  if (!img.hasAttribute('srcset')) return false
  img.removeAttribute('srcset')
  return true
}

// Lazy images use their actual layout width where supported. Fallbacks
// mirror the rail padding, gaps and column widths at each breakpoint.
export const EDITORIAL_SIZES = 'auto, (min-width: 1200px) 275px, (min-width: 1024px) calc(25vw - 25.5px), (min-width: 768px) calc(33.333vw - 26px), (min-width: 640px) calc(40vw - 27.6px), clamp(202px, 58vw - 2px, 242px)'
export const REVIEW_SIZES = 'auto, (min-width: 1200px) 241px, (min-width: 1024px) calc(25vw - 59px), (min-width: 768px) calc(40vw - 62.8px), (min-width: 640px) calc(50vw - 62px), clamp(210px, 72vw - 34px, 242px)'
export const LIVE_SIZES = 'auto, (min-width: 1200px) 239px, (min-width: 768px) max(234px, 25vw - 61px), clamp(168px, 58vw - 22px, 208px)'
export const WATERFALL_SIZES = 'auto, (min-width: 1340px) 310px, (min-width: 1024px) calc(25vw - 25px), (min-width: 768px) calc(33.333vw - 24px), (min-width: 640px) calc(50vw - 28px), calc(50vw - 23px)'
