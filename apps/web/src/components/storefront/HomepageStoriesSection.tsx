'use client'

import Link from 'next/link'
import { HighCustomHotStoriesRail } from '@/components/hot/HighCustomHotStoriesRail'
import type { HotStoryVideoItem } from '@/content/pages/hot'

export interface HomepageStoriesSectionProps {
  videos: readonly HotStoryVideoItem[]
}

export function HomepageStoriesSection({
  videos,
}: HomepageStoriesSectionProps) {
  if (videos.length === 0) {
    return null
  }

  return (
    <div
      data-home-stories-section="true"
      data-home-unified-section="hot-stories"
      className="w-full bg-white overflow-x-clip py-10 sm:py-14"
    >
      <div className="max-w-[1200px] mx-auto px-4 sm:px-5">
        <HighCustomHotStoriesRail
          videos={videos}
          eyebrow="CUSTOM STORIES"
          heading="Trending Now"
          headingLevel="h2"
          headerVariant="editorial"
          headerAction={
            <Link
              href="/product-category/high-custom"
              data-editorial-view-all="hot-stories"
              className="mr-1.5 inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[#111111] no-underline hover:text-[#525252] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-white rounded"
            >
              <span>View All</span>
              <span aria-hidden="true">→</span>
            </Link>
          }
          ariaLabel="Trending custom jewelry stories"
          sectionTestId="homepage-stories-section"
        />
      </div>
    </div>
  )
}
