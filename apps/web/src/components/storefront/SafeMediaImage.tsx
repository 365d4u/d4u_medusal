'use client'

import { useState } from 'react'
import { PLACEHOLDER_JEWELRY_IMAGE } from '@/lib/media-url'
import { retryOriginalImage, thumbnailSrcSet } from '@/lib/responsive-images'
import { ObsidianPlaceholder } from './ObsidianPlaceholder'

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
  'aria-hidden': ariaHidden,
  'data-hover-image': dataHoverImage,
  'data-cover-video-poster': dataCoverVideoPoster,
  'data-lazy-video-poster': dataLazyVideoPoster,
}: SafeMediaImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const failed = Boolean(src && failedSrc === src)
  if (failed && hideOnError) return null
  const isPlaceholder = failed || !src || src === PLACEHOLDER_JEWELRY_IMAGE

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
      onError={(event) => {
        if (retryOriginalImage(event.currentTarget)) return
        if (src && failedSrc !== src) setFailedSrc(src)
      }}
      className={className}
    />
  )
}
