'use client'

import { useMemo, useRef, useState } from 'react'
import { AlertCircle, ChevronLeft, ChevronRight, Play } from 'lucide-react'
import type {
  CatalogProductSummary,
  CatalogSelectionItem,
} from '../../../../../packages/contracts/src/landing.ts'
import {
  buildStoryStripEntries,
  resolveLandingProductPriceView,
  resolveStoryPosterUrl,
  resolveStoryVideoUrl,
} from '@/lib/landing-preview-client'
import { PLACEHOLDER_JEWELRY_IMAGE } from '@/lib/media-url'
import { ObsidianPlaceholder } from '@/components/storefront/ObsidianPlaceholder'
import { LandingStoryPlayerModal } from './LandingStoryPlayerModal'

export interface LandingStoriesSectionProps {
  title?: string
  items: readonly CatalogSelectionItem[]
  staleOver60s: boolean
  onBeforeNavigate?: (product: CatalogProductSummary) => void
}

export function LandingStoriesSection({
  title,
  items,
  staleOver60s,
  onBeforeNavigate,
}: LandingStoriesSectionProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const [activeStoryIndex, setActiveStoryIndex] = useState<number | null>(null)
  const [failedPreviewVideos, setFailedPreviewVideos] = useState<Record<string, true>>({})

  const { entries: storyEntries, playable: playableStories } = useMemo(
    () => buildStoryStripEntries(items),
    [items]
  )

  const scrollRail = (direction: 'left' | 'right') => {
    const el = scrollerRef.current
    if (!el) return
    const delta = Math.max(260, Math.floor(el.clientWidth * 0.72))
    el.scrollBy({
      left: direction === 'left' ? -delta : delta,
      behavior: 'smooth',
    })
  }

  return (
    <section
      aria-label={title || 'Featured Stories'}
      data-testid="landing-stories-section"
      className="mx-auto w-full max-w-[1340px] px-4 sm:px-5 lg:px-6 pt-6 sm:pt-8 pb-4"
    >
      <div className="flex items-end justify-between gap-4 mb-4">
        <div className="min-w-0">
          <h2 className="m-0 text-[20px] sm:text-[24px] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
            {title || '精选故事'}
          </h2>
        </div>

        {items.length > 2 ? (
          <div className="hidden sm:flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => scrollRail('left')}
              aria-label="向左滑动"
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[#E5E5E5] bg-[#FFFFFF] text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              onClick={() => scrollRail('right')}
              aria-label="向右滑动"
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[#E5E5E5] bg-[#FFFFFF] text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        ) : null}
      </div>

      {items.length === 0 ? (
        <div
          data-testid="landing-stories-empty"
          className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] px-6 py-10 text-center"
        >
          <p className="m-0 text-[14px] text-[#555555]">
            当前故事区块尚未配置可展示商品。
          </p>
        </div>
      ) : (
        <div
          ref={scrollerRef}
          data-testid="landing-stories-rail"
          className="flex gap-3.5 sm:gap-4 overflow-x-auto pb-2 snap-x snap-mandatory scroll-smooth"
        >
          {storyEntries.map((entry) => {
            if (entry.kind === 'unavailable') {
              return (
                <div
                  key={`unavailable-${entry.identifier}-${entry.order}`}
                  data-testid="landing-story-unavailable-card"
                  data-story-order={entry.order}
                  data-availability-status={entry.item.availability_status}
                  className="snap-start shrink-0 w-[164px] sm:w-[196px] lg:w-[216px] flex flex-col rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] overflow-hidden"
                >
                  <div className="aspect-[3/4] w-full flex flex-col items-center justify-center gap-2.5 p-4 text-center bg-[#F6F6F6]">
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#D4D4D4] bg-[#FFFFFF] text-[#111111]">
                      <AlertCircle className="h-5 w-5" strokeWidth={1.75} />
                    </span>
                    <p className="m-0 text-[13px] font-semibold text-[#111111] leading-snug">
                      该指定商品当前不可用
                    </p>
                    <p className="m-0 text-[12px] text-[#595959] leading-relaxed">
                      {entry.reason}
                    </p>
                    <span className="inline-block max-w-full truncate rounded-full border border-[#E5E5E5] bg-[#FFFFFF] px-2.5 py-0.5 text-[11px] text-[#737373]">
                      {entry.identifier}
                    </span>
                  </div>
                </div>
              )
            }

            const item = entry.product
            const playableIndex = entry.playableIndex
            const idx = entry.order
            const posterUrl = resolveStoryPosterUrl(item) || PLACEHOLDER_JEWELRY_IMAGE
            const videoUrl = resolveStoryVideoUrl(item)
            const previewVideoKey = videoUrl ? `${item.id}:${videoUrl}` : null
            const showPreviewVideo = Boolean(
              videoUrl && previewVideoKey && !failedPreviewVideos[previewVideoKey]
            )
            const priceView = resolveLandingProductPriceView(item, { staleOver60s })

            return (
              <button
                key={`${item.id}-${idx}`}
                type="button"
                onClick={() => setActiveStoryIndex(playableIndex)}
                data-testid="landing-story-card"
                data-story-order={idx}
                data-product-id={item.id}
                className="group snap-start shrink-0 w-[164px] sm:w-[196px] lg:w-[216px] flex flex-col text-left bg-[#FFFFFF] rounded-xl border border-[#E5E5E5] overflow-hidden hover:border-[#111111] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]"
              >
                <div className="relative aspect-[3/4] w-full bg-[#F6F6F6] overflow-hidden">
                  {showPreviewVideo && videoUrl && previewVideoKey ? (
                    <video
                      src={videoUrl}
                      poster={posterUrl}
                      muted
                      loop
                      playsInline
                      preload="metadata"
                      aria-hidden="true"
                      onError={() =>
                        setFailedPreviewVideos((prev) => ({
                          ...prev,
                          [previewVideoKey]: true,
                        }))
                      }
                      className="h-full w-full object-cover object-center"
                    />
                  ) : posterUrl === PLACEHOLDER_JEWELRY_IMAGE ? (
                    <ObsidianPlaceholder
                      alt={item.title}
                      className="h-full w-full transition-transform duration-300 ease-out group-hover:scale-[1.03]"
                    />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={posterUrl}
                      alt={item.title}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.03]"
                    />
                  )}

                  {/* Top solid monochrome badges */}
                  <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-1.5">
                    {!item.in_stock ? (
                      <span className="inline-flex items-center rounded-full border border-white/15 bg-[#111111] px-2.5 py-1 text-[10.5px] font-medium text-[#FFFFFF] leading-none">
                        Out of Stock
                      </span>
                    ) : item.is_ready_to_ship ? (
                      <span className="inline-flex items-center rounded-full border border-white/15 bg-[#111111] px-2.5 py-1 text-[10.5px] font-medium text-[#FFFFFF] leading-none">
                        Ready to Ship
                      </span>
                    ) : (
                      <span />
                    )}

                    <span
                      aria-hidden="true"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-white/15 bg-[#111111] text-[#FFFFFF]"
                    >
                      <Play className="h-3 w-3 translate-x-[0.5px]" fill="currentColor" strokeWidth={1.5} />
                    </span>
                  </div>
                </div>

                <div className="p-3 bg-[#FFFFFF] flex-1 flex flex-col justify-between gap-1">
                  <p className="m-0 text-[13.5px] font-semibold text-[#111111] leading-snug line-clamp-1">
                    {item.title}
                  </p>
                  <div className="flex flex-wrap items-baseline gap-x-1.5 text-[12.5px] tabular-nums">
                    <span
                      className={
                        priceView.kind === 'stale_hidden' ||
                        priceView.kind === 'missing_price'
                          ? 'font-medium text-[#737373]'
                          : 'font-semibold text-[#111111]'
                      }
                    >
                      {priceView.primaryLabel}
                    </span>
                    {priceView.compareAtLabel ? (
                      <span className="text-[11px] line-through text-[#8C8C8C]">
                        {priceView.compareAtLabel}
                      </span>
                    ) : null}
                  </div>
                  {priceView.secondaryLabel ? (
                    <span className="text-[11px] text-[#595959] tabular-nums line-clamp-1">
                      {priceView.secondaryLabel}
                    </span>
                  ) : null}
                </div>
              </button>
            )
          })}
        </div>
      )}

      {activeStoryIndex !== null && playableStories.length > 0 ? (
        <LandingStoryPlayerModal
          stories={playableStories}
          initialIndex={activeStoryIndex}
          staleOver60s={staleOver60s}
          onClose={() => setActiveStoryIndex(null)}
          onBeforeNavigate={onBeforeNavigate}
        />
      ) : null}
    </section>
  )
}
