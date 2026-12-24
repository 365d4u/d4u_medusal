'use client'

import { SITE_BRAND_ASSETS } from '@/lib/site-assets'

export interface ObsidianPlaceholderProps {
  alt?: string
  className?: string
  loading?: 'eager' | 'lazy'
  'aria-hidden'?: boolean | 'true' | 'false'
  'data-hover-image'?: string
  'data-cover-video-poster'?: string
  'data-lazy-video-poster'?: string
}

/**
 * Obsidian Atelier fallback placeholder (Plan B):
 * Solid #0E0E0E studio surface + 1px #242424 inner frame + centered official
 * 365/D4U white monogram (~34% proportion, 92% soft white).
 * Adapts cleanly to 1:1, 4:5, 9:16, 16:10, and compact thumbnail containers
 * without object-cover border distortion or backdrop-blur.
 */
export function ObsidianPlaceholder({
  alt = '365D4U',
  className = '',
  loading = 'lazy',
  'aria-hidden': ariaHidden,
  'data-hover-image': dataHoverImage,
  'data-cover-video-poster': dataCoverVideoPoster,
  'data-lazy-video-poster': dataLazyVideoPoster,
}: ObsidianPlaceholderProps) {
  const isHidden = ariaHidden === true || ariaHidden === 'true'
  const hasExplicitPosition = /\b(?:absolute|fixed|sticky)\b/.test(className)
  const positionClass = hasExplicitPosition ? '' : 'relative'

  return (
    <span
      role={isHidden ? undefined : 'img'}
      aria-label={isHidden ? undefined : alt || '365D4U'}
      aria-hidden={ariaHidden}
      data-obsidian-placeholder="true"
      data-hover-image={dataHoverImage}
      data-cover-video-poster={dataCoverVideoPoster}
      data-lazy-video-poster={dataLazyVideoPoster}
      className={`${positionClass} block overflow-hidden bg-[#0E0E0E] select-none ${className}`.trim()}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute border border-[#242424]"
        style={{ inset: 'clamp(4px, 5.5%, 20px)' }}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 flex items-center justify-center p-[14%]"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={SITE_BRAND_ASSETS.logoLight}
          alt=""
          width={512}
          height={467}
          loading={loading}
          decoding="async"
          draggable={false}
          className="h-auto w-[34%] max-h-[36%] max-w-[180px] min-w-[20px] object-contain opacity-[0.92]"
        />
      </span>
    </span>
  )
}
