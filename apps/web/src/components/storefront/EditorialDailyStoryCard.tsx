'use client'

import { memo, useCallback, useState, type MouseEvent } from 'react'
import { MessageCircle } from 'lucide-react'
import { openFloatingContactWidget } from '@/lib/floating-contact-bus'
import {
  DEFAULT_DAILY_STORY_DEPOSIT_HINT,
  type HighCustomPinnedDailyStoryItem,
} from '@/lib/high-custom-pins-api'
import {
  toSafeCoverVideoUrl,
  toSafeImageUrl,
  toSafeVideoUrl,
} from '@/lib/media-url'
import { EDITORIAL_SIZES } from '@/lib/responsive-images'
import { resolveDailyStoryCardHeading } from '@/lib/whats-hot'
import { CardCoverVideo } from './CardCoverVideo'
import { EDITORIAL_CARD_WIDTH_CLASSES } from './EditorialShowcaseCard'
import { SafeMediaImage } from './SafeMediaImage'

export interface EditorialDailyStoryCardProps {
  story: HighCustomPinnedDailyStoryItem
  order?: number
  sectionKey: 'whats-hot'
  onOpenStory: (storyId: string) => void
}

/**
 * 1:1 editorial daily-shipment video card for the homepage What's Hot rail.
 * - Matches `EditorialShowcaseCard` card width, border radius, hairline border,
 *   1:1 dark studio media frame, and bottom metadata baseline so mixed product
 *   and daily_story rails stay aligned without vertical jitter.
 * - Pure solid surfaces only (no blur overlays).
 * - Clicking cover media or heading opens the fullscreen HotStoryPlayer preview;
 *   clicking the Request a quote CTA opens the viewport-aware contact menu.
 */
export const EditorialDailyStoryCard = memo(function EditorialDailyStoryCard({
  story,
  order = 0,
  sectionKey,
  onOpenStory,
}: EditorialDailyStoryCardProps) {
  const [hovered, setHovered] = useState(false)

  const heading = resolveDailyStoryCardHeading(story)
  const depositHint =
    story.deposit_hint.trim() || DEFAULT_DAILY_STORY_DEPOSIT_HINT

  const coverVideoUrl =
    toSafeCoverVideoUrl(story.cover_video_url) ??
    toSafeVideoUrl(story.cover_video_url)
  const fullVideoUrl = !coverVideoUrl
    ? toSafeVideoUrl(story.full_video_url)
    : null
  const activeVideoUrl = coverVideoUrl ?? fullVideoUrl
  const hasCoverVideo = Boolean(activeVideoUrl)
  const posterImageUrl = toSafeImageUrl(story.cover_image_url)

  const handleQuoteClick = useCallback((event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    if (
      openFloatingContactWidget({
        source: 'catalog_quote',
        returnFocusEl: event.currentTarget,
        ...(event.detail > 0
          ? { clientX: event.clientX, clientY: event.clientY }
          : {}),
      })
    ) {
      event.preventDefault()
    }
  }, [])

  return (
    <article
      data-editorial-card={sectionKey}
      data-whats-hot-card="true"
      data-whats-hot-daily-story-card="true"
      data-pin-id={story.pin_id}
      data-daily-story-id={story.id}
      data-has-cover-video={hasCoverVideo ? 'true' : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`group relative ${EDITORIAL_CARD_WIDTH_CLASSES} rounded-2xl bg-white border border-[#E5E2DC] overflow-hidden flex flex-col text-inherit transition-[color,border-color,transform] duration-200 hover:border-[#C9C4BA] active:scale-[0.992] motion-reduce:active:scale-100`}
    >
      <button
        type="button"
        aria-label={`Preview ${heading}`}
        data-testid="whats-hot-daily-story-trigger"
        onClick={() => onOpenStory(story.id)}
        className="block w-full text-left border-0 p-0 bg-transparent cursor-pointer text-inherit rounded-t-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#111111]"
      >
        <div
          data-editorial-media={sectionKey}
          data-whats-hot-media="true"
          className="relative w-full aspect-square overflow-hidden bg-[#111113] isolate"
        >
          <div className="relative w-full h-full transform-gpu backface-hidden transition-transform duration-500 ease-out md:group-hover:scale-[1.03]">
            {activeVideoUrl ? (
              <CardCoverVideo
                productId={story.id}
                coverVideoUrl={activeVideoUrl}
                posterUrl={posterImageUrl}
                sizes={EDITORIAL_SIZES}
                alt={heading}
                order={order}
                hovered={hovered}
              />
            ) : (
              <SafeMediaImage
                src={posterImageUrl}
                sizes={EDITORIAL_SIZES}
                alt={heading}
                loading="lazy"
                className="w-full h-full object-cover object-center block opacity-100 backface-hidden"
              />
            )}
          </div>
        </div>

        <div className="px-4 pt-4 pb-1.5 flex flex-col gap-1.5 bg-white">
          <div className="flex items-center justify-between gap-2">
            <h3 className="m-0 min-w-0 text-[14px] font-semibold text-[#111111] leading-snug line-clamp-1">
              {heading}
            </h3>
          </div>
        </div>
      </button>

      <div className="px-4 pb-4 bg-white flex-1">
        <a
          href="/contact"
          aria-label={`Request a quote for ${heading}`}
          aria-haspopup="dialog"
          data-floating-contact-external-trigger="true"
          data-card-custom-quote-trigger="true"
          data-testid="whats-hot-daily-story-quote-cta"
          data-track-id="get_price_cta"
          onClick={handleQuoteClick}
          className="group/quote relative z-10 block w-full cursor-pointer text-inherit no-underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
        >
          <span
            data-custom-pricing-kind="deposit_only"
            className="flex flex-col gap-1 tabular-nums min-w-0 min-h-[20px]"
          >
            <span
              data-card-price-primary="true"
              className="inline-flex h-[22px] w-fit max-w-full items-center gap-1 rounded-full border border-[#dfd4bf] bg-[#faf7f1] px-2 text-[11px] font-medium leading-none text-[#674d26] transition-colors duration-150 group-hover/quote:border-[#ad9369] group-hover/quote:bg-[#f3ecdf] sm:px-2.5 sm:text-[11.5px]"
            >
              <MessageCircle aria-hidden="true" className="size-3 shrink-0" />
              <span className="truncate">Request a quote</span>
            </span>
            <span
              data-card-price-secondary="true"
              data-testid="whats-hot-daily-story-deposit-hint"
              className="text-[11.5px] leading-[1.3] font-normal text-[#595959] truncate transition-colors duration-150 group-hover/quote:text-[#111111]"
            >
              {depositHint}
            </span>
          </span>
        </a>
      </div>
    </article>
  )
})
