import { useCallback, type MouseEvent } from 'react'
import { MessageCircle } from 'lucide-react'
import { openFloatingContactWidget } from '../../kit/floating-contact-bus'
import {
  PLACEHOLDER_JEWELRY_IMAGE,
  type HighCustomPinnedDailyStoryItem,
} from '../../kit/homepage-api'
import { EDITORIAL_CARD_WIDTH_CLASSES } from './EditorialShowcaseCard'
import { LazyAmbientVideo } from './LazyAmbientVideo'

export interface EditorialDailyStoryCardProps {
  story: HighCustomPinnedDailyStoryItem
  sectionKey: 'whats-hot'
  onOpenStory: (storyId: string) => void
}

export function EditorialDailyStoryCard({
  story,
  sectionKey,
  onOpenStory,
}: EditorialDailyStoryCardProps) {
  const heading = story.title.trim() || 'Custom Jewelry'
  const depositHint = story.deposit_hint.trim() || 'Start with $100 deposit'
  const activeVideoUrl = story.cover_video_url || story.full_video_url
  const posterImageUrl = story.cover_image_url || PLACEHOLDER_JEWELRY_IMAGE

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
    if (openFloatingContactWidget({ source: 'catalog_quote', returnFocusEl: event.currentTarget })) {
      event.preventDefault()
    }
  }, [])

  return (
    <article
      data-editorial-card={sectionKey}
      data-whats-hot-daily-story-card="true"
      data-daily-story-id={story.id}
      className={`group relative ${EDITORIAL_CARD_WIDTH_CLASSES} rounded-2xl bg-white border border-[#E5E2DC] overflow-hidden flex flex-col text-inherit transition-[color,border-color,transform] duration-200 hover:border-[#C9C4BA]`}
    >
      <button
        type="button"
        aria-label={`Preview ${heading}`}
        onClick={() => onOpenStory(story.id)}
        className="block w-full text-left border-0 p-0 bg-transparent cursor-pointer text-inherit rounded-t-2xl"
      >
        <div className="relative w-full aspect-square overflow-hidden bg-[#111113] isolate">
          <div className="relative w-full h-full transform-gpu transition-transform duration-500 ease-out md:group-hover:scale-[1.03]">
            <img
              src={posterImageUrl}
              alt={heading}
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover object-center block"
            />
            {activeVideoUrl ? (
              <div data-track-id="product_video" className="absolute inset-0 w-full h-full">
                <LazyAmbientVideo
                  src={activeVideoUrl}
                  poster={posterImageUrl}
                  className="absolute inset-0 w-full h-full object-cover object-center block"
                />
              </div>
            ) : null}
          </div>
        </div>

        <div className="px-4 pt-4 pb-1.5 flex flex-col gap-1.5 bg-white">
          <h3 className="m-0 min-w-0 text-[14px] font-semibold text-[#111111] leading-snug line-clamp-1">
            {heading}
          </h3>
        </div>
      </button>

      <div className="px-4 pb-4 bg-white flex-1">
        <a
          href="/contact"
          aria-label={`Request a quote for ${heading}`}
          aria-haspopup="dialog"
          data-floating-contact-external-trigger="true"
          data-track-id="get_price_cta"
          onClick={handleQuoteClick}
          className="group/quote relative z-10 block w-full cursor-pointer text-inherit no-underline"
        >
          <span className="flex flex-col gap-1 tabular-nums min-w-0 min-h-[20px]">
            <span className="inline-flex h-[22px] w-fit max-w-full items-center gap-1 rounded-full border border-[#dfd4bf] bg-[#faf7f1] px-2 text-[11px] font-medium leading-none text-[#674d26] transition-colors duration-150 group-hover/quote:border-[#ad9369] group-hover/quote:bg-[#f3ecdf]">
              <MessageCircle aria-hidden="true" className="size-3 shrink-0" />
              <span className="truncate">Request a quote</span>
            </span>
            <span className="text-[11.5px] leading-[1.3] font-normal text-[#595959] truncate">
              {depositHint}
            </span>
          </span>
        </a>
      </div>
    </article>
  )
}
