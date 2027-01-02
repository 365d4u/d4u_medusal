import { useState } from 'react'
import {
  PLACEHOLDER_JEWELRY_IMAGE,
  type HomepageCategoryBanner,
} from '../../kit/homepage-api'
import {
  LazyAmbientVideo,
  useViewportMediaPreferences,
} from './LazyAmbientVideo'

export interface CategoryShowcaseProps {
  banners: HomepageCategoryBanner[]
}

export default function CategoryShowcase({ banners }: CategoryShowcaseProps) {
  const [failedVideos, setFailedVideos] = useState<Record<string, boolean>>({})
  const mediaPrefs = useViewportMediaPreferences()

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
          const videoUrl =
            mediaPrefs.isDesktop === true
              ? banner.desktopVideo
              : mediaPrefs.isDesktop === false
                ? banner.mobileVideo
                : null
          const activePoster = mediaPrefs.isDesktop === true ? desktopPoster : mobilePoster
          const shouldMountVideo = Boolean(
            videoUrl &&
              !failedVideos[banner.id] &&
              !mediaPrefs.saveData &&
              !mediaPrefs.prefersReducedMotion,
          )

          return (
            <div
              key={banner.id}
              className="w-full md:w-[calc(100%-40px)] max-w-[1200px] mx-auto my-[20px]"
            >
              <a
                href={banner.href}
                aria-label={banner.name}
                className="relative block overflow-hidden rounded-none md:rounded-[16px] bg-black transition-transform duration-150 active:scale-[0.995]"
              >
                <picture className="block w-full">
                  <source media="(max-width: 767px)" srcSet={mobilePoster} width={2560} height={1010} />
                  <img
                    src={desktopPoster}
                    width={2560}
                    height={1010}
                    alt={banner.name}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-auto block object-cover"
                  />
                </picture>

                {shouldMountVideo && videoUrl ? (
                  <LazyAmbientVideo
                    key={`${banner.id}-${mediaPrefs.isDesktop ? 'pc' : 'mb'}`}
                    src={videoUrl}
                    poster={activePoster}
                    preferences={mediaPrefs}
                    onError={() => setFailedVideos((prev) => ({ ...prev, [banner.id]: true }))}
                    className="absolute inset-0 w-full h-full object-cover block"
                  />
                ) : null}
              </a>
            </div>
          )
        })}
      </div>
    </section>
  )
}
