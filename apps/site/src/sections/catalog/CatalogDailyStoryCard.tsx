import { useState, type MouseEvent } from 'react'
import { MessageCircle } from 'lucide-react'
import {
  DEFAULT_DAILY_STORY_DEPOSIT_HINT,
  type HighCustomPinnedDailyStoryFull,
} from '../../kit/catalog-shared'
import { openFloatingContactWidget } from '../../kit/floating-contact-bus'
import {
  PLACEHOLDER_JEWELRY_IMAGE,
  toSafeCoverVideoUrl,
  toSafeImageUrl,
  toSafeVideoUrl,
} from '../../kit/site-assets'
import { LazyAmbientVideo } from '../home/LazyAmbientVideo'

export interface CatalogDailyStoryCardProps {
  story: HighCustomPinnedDailyStoryFull
  index: number
  ratio: number
  onOpenStory: (storyId: string) => void
}

export function CatalogDailyStoryCard({
  story,
  index,
  ratio,
  onOpenStory,
}: CatalogDailyStoryCardProps) {
  const [failedImage, setFailedImage] = useState(false)

  const displayTitle = story.title.trim()
  const depositHint = story.deposit_hint.trim() || DEFAULT_DAILY_STORY_DEPOSIT_HINT
  const accessibleLabel = displayTitle || 'Custom fine jewelry piece'

  const coverVideoUrl =
    toSafeCoverVideoUrl(story.cover_video_url) ?? toSafeVideoUrl(story.cover_video_url)
  const activeVideoUrl = coverVideoUrl ?? toSafeVideoUrl(story.full_video_url)
  const posterImageUrl = toSafeImageUrl(story.cover_image_url)
  const posterSrc = !failedImage && posterImageUrl ? posterImageUrl : PLACEHOLDER_JEWELRY_IMAGE

  const clampedRatio = Math.max(0.56, Math.min(1.5, ratio))

  return (
    <article
      data-testid="high-custom-daily-story-card"
      data-track-id="case_item"
      data-pin-id={story.pin_id}
      data-daily-story-id={story.id}
      className="group relative flex flex-col min-w-0 w-full bg-white"
    >
      <button
        type="button"
        aria-label={displayTitle ? `View ${displayTitle}` : 'View custom jewelry piece'}
        data-testid="daily-story-media-trigger"
        onClick={() => onOpenStory(story.id)}
        className="block w-full border-0 p-0 bg-transparent text-left cursor-pointer"
      >
        <span
          className="relative block w-full overflow-hidden rounded-[13px] bg-[#f4f2ee] isolate"
          style={{ aspectRatio: `${Math.round(clampedRatio * 1000)} / 1000` }}
        >
          <img
            src={posterSrc}
            alt={accessibleLabel}
            loading={index < 8 ? 'eager' : 'lazy'}
            decoding="async"
            onError={() => {
              if (posterImageUrl) setFailedImage(true)
            }}
            className="absolute inset-0 w-full h-full object-cover object-center block transition-transform duration-500 ease-out md:group-hover:scale-[1.04]"
          />
          {activeVideoUrl ? (
            <span data-track-id="product_video" className="absolute inset-0 w-full h-full block">
              <LazyAmbientVideo
                src={activeVideoUrl}
                poster={posterSrc}
                className="absolute inset-0 w-full h-full object-cover object-center block"
              />
            </span>
          ) : null}
        </span>
      </button>

      {displayTitle ? (
        <div className="pt-2.5">
          <button
            type="button"
            onClick={() => onOpenStory(story.id)}
            className="block w-full border-0 p-0 bg-transparent text-left cursor-pointer group-hover:underline underline-offset-[3px]"
          >
            <h3 className="m-0 text-[13.5px] sm:text-[14.5px] font-semibold tracking-[-0.015em] leading-[1.3] text-[#111111] line-clamp-2">
              {displayTitle}
            </h3>
          </button>
        </div>
      ) : null}

      <div className={displayTitle ? 'mt-1 min-w-0 w-full tabular-nums' : 'mt-2.5 min-w-0 w-full tabular-nums'}>
        <a
          href="/contact"
          aria-label={displayTitle ? `Request a quote for ${displayTitle}` : 'Request a quote'}
          aria-haspopup="dialog"
          data-floating-contact-external-trigger="true"
          data-testid="daily-story-quote-cta"
          data-track-id="get_price_cta"
          className="relative mt-1 inline-flex h-6 w-fit max-w-full items-center gap-1 rounded-full border border-[#dfd4bf] bg-[#faf7f1] px-2 text-[11px] font-medium leading-none text-[#674d26] no-underline transition-colors hover:border-[#ad9369] hover:bg-[#f3ecdf] sm:gap-1.5 sm:px-2.5 sm:text-[12px]"
          onClick={(event: MouseEvent<HTMLAnchorElement>) => {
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
                ...(event.detail > 0 ? { clientX: event.clientX, clientY: event.clientY } : {}),
              })
            ) {
              event.preventDefault()
            }
          }}
        >
          <MessageCircle aria-hidden="true" className="h-3 w-3 shrink-0" />
          <span className="truncate">Request a quote</span>
        </a>
        <span className="block mt-[3px] text-[11px] sm:text-[12px] leading-[1.28] font-normal text-[#595959]">
          {depositHint}
        </span>
      </div>
    </article>
  )
}
