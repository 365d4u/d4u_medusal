'use client'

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
      className="w-full bg-white border-b border-[#ECE9E2] py-8 sm:py-10"
    >
      <div className="max-w-[1200px] mx-auto px-4 sm:px-5">
        <HighCustomHotStoriesRail
          videos={videos}
          heading="Hot"
          headingLevel="h2"
          ariaLabel="Featured custom jewelry stories"
          sectionTestId="homepage-stories-section"
        />
      </div>
    </div>
  )
}
