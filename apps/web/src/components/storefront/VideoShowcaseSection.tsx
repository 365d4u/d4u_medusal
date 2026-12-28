'use client'

import { useRef, useState } from 'react'
import type { HomepageVideoItem } from '@/lib/storefront-api'
import {
  LazyAmbientVideo,
  useViewportMediaPreferences,
} from './LazyAmbientVideo'
import { SafeMediaImage } from './SafeMediaImage'

export interface VideoShowcaseSectionProps {
  videos: HomepageVideoItem[]
}

/**
 * 1:1 faithful replica of the original `.video` + `.video-indicators` showcase:
 * - Desktop: 3-column 1:1 square rounded-16px looping videos inside max-w-1200px
 * - Mobile: Full-bleed horizontal snap-scroll carousel with bottom indicator bars
 * - Defers video `src` loading via `IntersectionObserver` (`rootMargin: 250px`),
 *   pauses off-screen, and only activates the visible slide on mobile.
 */
export function VideoShowcaseSection({ videos }: VideoShowcaseSectionProps) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const mediaPrefs = useViewportMediaPreferences()

  if (videos.length === 0) return null

  const handleScroll = () => {
    const el = listRef.current
    if (!el) return
    const width = el.clientWidth || 1
    const idx = Math.round(el.scrollLeft / width)
    setActiveIndex(Math.min(Math.max(idx, 0), videos.length - 1))
  }

  return (
    <section aria-label="Jewelry Video Showcase" className="w-full">
      <div className="w-full md:max-w-[1200px] mx-auto my-0 md:my-[40px] md:px-[20px] relative">
        <div
          ref={listRef}
          onScroll={handleScroll}
          className="flex md:grid md:grid-cols-3 gap-0 md:gap-[16px] overflow-x-auto md:overflow-visible snap-x snap-mandatory md:snap-none no-scrollbar pb-[4px]"
        >
          {videos.map((v, idx) => {
            const isSlideActive =
              mediaPrefs.isDesktop === true
                ? true
                : mediaPrefs.isDesktop === false
                  ? idx === activeIndex
                  : false
            return (
              <div
                key={v.id}
                title={v.title}
                data-track-id="product_video"
                className="relative cursor-pointer shrink-0 flex-[0_0_100%] md:flex-auto snap-start aspect-square overflow-hidden rounded-none md:rounded-[16px] bg-black"
              >
                {v.posterUrl ? (
                  <SafeMediaImage
                    src={v.posterUrl}
                    alt={v.title || 'Jewelry video showcase'}
                    data-lazy-video-poster="true"
                    className="relative z-0 w-full h-full object-cover object-center block opacity-100"
                  />
                ) : null}
                <LazyAmbientVideo
                  src={v.videoUrl}
                  poster={v.posterUrl || undefined}
                  active={isSlideActive}
                  allowClickToggle
                  preferences={mediaPrefs}
                  className="absolute inset-0 w-full h-full object-cover object-center block"
                />
              </div>
            )
          })}
        </div>
      </div>

      {/* Mobile-only indicator bars */}
      {videos.length > 1 ? (
        <div
          aria-hidden="true"
          className="flex md:hidden justify-center gap-[6px] mt-[8px] mb-[12px]"
        >
          {videos.map((v, idx) => (
            <span
              key={v.id}
              className={`w-[16px] h-[4px] transition-colors duration-200 ${
                idx === activeIndex ? 'bg-black' : 'bg-[#9e9e9e]'
              }`}
            />
          ))}
        </div>
      ) : null}
    </section>
  )
}
