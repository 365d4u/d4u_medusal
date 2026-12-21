'use client'

import { useState } from 'react'
import { PLACEHOLDER_JEWELRY_IMAGE } from '@/lib/media-url'

export interface SafeMediaImageProps {
  src: string | null | undefined
  alt: string
  className?: string
  loading?: 'eager' | 'lazy'
  fetchPriority?: 'high' | 'low' | 'auto'
  hideOnError?: boolean
  'aria-hidden'?: boolean | 'true' | 'false'
  'data-hover-image'?: string
  'data-cover-video-poster'?: string
  'data-lazy-video-poster'?: string
}

/**
 * Renders a validated CDN image with automatic graceful fallback to the shared
 * 365D4U monochrome studio placeholder SVG so broken-image icons never appear.
 */
export function SafeMediaImage({
  src,
  alt,
  className = '',
  loading = 'lazy',
  fetchPriority = 'auto',
  hideOnError = false,
  'aria-hidden': ariaHidden,
  'data-hover-image': dataHoverImage,
  'data-cover-video-poster': dataCoverVideoPoster,
  'data-lazy-video-poster': dataLazyVideoPoster,
}: SafeMediaImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const failed = Boolean(src && failedSrc === src)
  if (failed && hideOnError) return null
  const resolvedSrc = !failed && src ? src : PLACEHOLDER_JEWELRY_IMAGE

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={resolvedSrc}
      alt={alt}
      loading={loading}
      fetchPriority={fetchPriority}
      decoding="async"
      aria-hidden={ariaHidden}
      data-hover-image={dataHoverImage}
      data-cover-video-poster={dataCoverVideoPoster}
      data-lazy-video-poster={dataLazyVideoPoster}
      onError={() => {
        if (src && failedSrc !== src) setFailedSrc(src)
      }}
      className={className}
    />
  )
}
