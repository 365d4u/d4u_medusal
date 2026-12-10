'use client'

import { useState } from 'react'
import Link from 'next/link'
import { PLACEHOLDER_JEWELRY_IMAGE } from '@/lib/media-url'
import type { HomepageCategoryBanner } from '@/lib/storefront-api'

export interface CategoryShowcaseProps {
  banners: HomepageCategoryBanner[]
}

/**
 * 1:1 faithful replica of the original `.category` stacked full-width cinematic banner
 * showcase (`Chain`, `Multiple Letters`, `Full&Semi Rings`).
 */
export function CategoryShowcase({ banners }: CategoryShowcaseProps) {
  const [failedVideos, setFailedVideos] = useState<Record<string, boolean>>({})

  if (banners.length === 0) return null

  return (
    <section aria-labelledby="category-showcase-heading" className="w-full my-[40px]">
      <div className="max-w-[1200px] mx-auto px-[20px]">
        <h2
          id="category-showcase-heading"
          className="text-[24px] md:text-[32px] font-semibold text-[#333333] mb-[24px] md:mb-[40px] text-left"
        >
          Category
        </h2>
      </div>

      <div>
        {banners.map((banner) => {
          const desktopPoster = banner.desktopImage || PLACEHOLDER_JEWELRY_IMAGE
          const mobilePoster = banner.mobileImage || desktopPoster
          const videoUrl = banner.desktopVideo || banner.mobileVideo
          const videoFailed = Boolean(failedVideos[banner.id])

          return (
            <div
              key={banner.id}
              className="w-full md:w-[calc(100%-40px)] max-w-[1200px] mx-auto my-[20px]"
            >
              <Link
                href={banner.href}
                prefetch={false}
                aria-label={banner.name}
                className="relative block overflow-hidden rounded-none md:rounded-[16px] bg-black"
              >
                {/* Crisp responsive banner artwork underneath */}
                <picture className="block w-full">
                  <source media="(max-width: 767px)" srcSet={mobilePoster} />
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={desktopPoster}
                    alt={banner.name}
                    loading="eager"
                    decoding="async"
                    className="w-full h-auto block object-cover"
                  />
                </picture>

                {/* Subtle looping banner video overlay when available */}
                {videoUrl && !videoFailed ? (
                  <video
                    src={videoUrl}
                    poster={desktopPoster}
                    playsInline
                    muted
                    autoPlay
                    loop
                    preload="metadata"
                    onError={() =>
                      setFailedVideos((prev) => ({ ...prev, [banner.id]: true }))
                    }
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                ) : null}
              </Link>
            </div>
          )
        })}
      </div>
    </section>
  )
}
