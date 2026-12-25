'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PLACEHOLDER_JEWELRY_IMAGE } from '@/lib/media-url'
import { retryOriginalImage, thumbnailSrcSet } from '@/lib/responsive-images'
import { ObsidianPlaceholder } from './ObsidianPlaceholder'

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

export interface SafeMediaImageProps {
  src: string | null | undefined
  alt: string
  className?: string
  width?: number
  height?: number
  sizes?: string
  thumbnail?: 'icon' | 'card'
  loading?: 'eager' | 'lazy'
  hideOnError?: boolean
  onNaturalDimensions?: (width: number, height: number, mediaUrl: string) => void
  'aria-hidden'?: boolean | 'true' | 'false'
  'data-hover-image'?: string
  'data-cover-video-poster'?: string
  'data-lazy-video-poster'?: string
}

/**
 * Renders a validated CDN image with automatic graceful fallback to the
 * 365D4U Obsidian Atelier placeholder so broken-image icons never appear.
 */
export function SafeMediaImage({
  src,
  alt,
  className = '',
  width,
  height,
  sizes,
  thumbnail,
  loading = 'lazy',
  hideOnError = false,
  onNaturalDimensions,
  'aria-hidden': ariaHidden,
  'data-hover-image': dataHoverImage,
  'data-cover-video-poster': dataCoverVideoPoster,
  'data-lazy-video-poster': dataLazyVideoPoster,
}: SafeMediaImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const onNaturalDimensionsRef = useRef(onNaturalDimensions)
  onNaturalDimensionsRef.current = onNaturalDimensions
  const reportedSrcRef = useRef<string | null>(null)

  const failed = Boolean(src && failedSrc === src)
  const isPlaceholder = failed || !src || src === PLACEHOLDER_JEWELRY_IMAGE

  const reportIfValid = useCallback(
    (img: HTMLImageElement | null) => {
      if (isPlaceholder || !src || !img || !onNaturalDimensionsRef.current) return
      if (img.getAttribute('src') !== src) return
      if (reportedSrcRef.current === src) return
      const w = img.naturalWidth
      const h = img.naturalHeight
      if (
        typeof w === 'number' &&
        typeof h === 'number' &&
        Number.isFinite(w) &&
        Number.isFinite(h) &&
        w > 0 &&
        h > 0
      ) {
        reportedSrcRef.current = src
        onNaturalDimensionsRef.current(w, h, src)
      }
    },
    [isPlaceholder, src]
  )

  useIsomorphicLayoutEffect(() => {
    if (isPlaceholder || !src || !onNaturalDimensions) return
    const img = imgRef.current
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      reportIfValid(img)
    }
  }, [isPlaceholder, src, onNaturalDimensions, reportIfValid])

  if (failed && hideOnError) return null

  if (isPlaceholder) {
    return (
      <ObsidianPlaceholder
        alt={alt}
        className={className}
        loading={loading}
        aria-hidden={ariaHidden}
        data-hover-image={dataHoverImage}
        data-cover-video-poster={dataCoverVideoPoster}
        data-lazy-video-poster={dataLazyVideoPoster}
      />
    )
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={imgRef}
      width={width}
      height={height}
      sizes={sizes}
      srcSet={sizes ? thumbnailSrcSet(src, thumbnail) : undefined}
      src={src}
      alt={alt}
      loading={loading}
      decoding="async"
      aria-hidden={ariaHidden}
      data-hover-image={dataHoverImage}
      data-cover-video-poster={dataCoverVideoPoster}
      data-lazy-video-poster={dataLazyVideoPoster}
      onLoad={(event) => {
        reportIfValid(event.currentTarget)
      }}
      onError={(event) => {
        if (retryOriginalImage(event.currentTarget)) return
        if (src && failedSrc !== src) setFailedSrc(src)
      }}
      className={className}
    />
  )
}
