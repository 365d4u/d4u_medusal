'use client'

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react'
import { MessageCircle } from 'lucide-react'
import { openFloatingContactWidget } from '@/lib/floating-contact-bus'
import {
  DEFAULT_DAILY_STORY_DEPOSIT_HINT,
  type HighCustomPinnedDailyStoryItem,
} from '@/lib/high-custom-pins-api'
import {
  PLACEHOLDER_JEWELRY_IMAGE,
  toSafeCoverVideoUrl,
  toSafeImageUrl,
  toSafeVideoUrl,
} from '@/lib/media-url'
import {
  retryOriginalImage,
  thumbnailSrcSet,
  WATERFALL_SIZES,
} from '@/lib/responsive-images'
import { CardCoverVideo } from '@/components/storefront/CardCoverVideo'
import { ObsidianPlaceholder } from '@/components/storefront/ObsidianPlaceholder'

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

export interface HighCustomDailyStoryCardProps {
  story: HighCustomPinnedDailyStoryItem
  index: number
  ratio: number
  cssAspectRatio?: string
  needsAspectProbe?: boolean
  onMediaAspectResolved?: (
    itemId: string,
    mediaUrl: string,
    ratio: number
  ) => void
  onOpenStory: (storyId: string) => void
}

export const HighCustomDailyStoryCard = memo(function HighCustomDailyStoryCard({
  story,
  index,
  ratio,
  cssAspectRatio,
  needsAspectProbe = false,
  onMediaAspectResolved,
  onOpenStory,
}: HighCustomDailyStoryCardProps) {
  const imgRef = useRef<HTMLImageElement | null>(null)
  const onMediaAspectResolvedRef = useRef(onMediaAspectResolved)
  onMediaAspectResolvedRef.current = onMediaAspectResolved
  const reportedAspectKeyRef = useRef<string | null>(null)

  const [hovered, setHovered] = useState(false)
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null)

  const displayTitle = story.title.trim()
  const depositHint =
    story.deposit_hint.trim() || DEFAULT_DAILY_STORY_DEPOSIT_HINT
  const accessibleLabel = displayTitle || 'Custom fine jewelry piece'

  const coverVideoUrl =
    toSafeCoverVideoUrl(story.cover_video_url) ??
    toSafeVideoUrl(story.cover_video_url)
  const fullVideoUrl = !coverVideoUrl
    ? toSafeVideoUrl(story.full_video_url)
    : null
  const activeVideoUrl = coverVideoUrl ?? fullVideoUrl
  const hasActiveVideo = Boolean(activeVideoUrl)
  const posterImageUrl = toSafeImageUrl(story.cover_image_url)
  const failedImage = Boolean(
    posterImageUrl && failedImageSrc === posterImageUrl
  )
  const posterSrc =
    !failedImage && posterImageUrl
      ? posterImageUrl
      : PLACEHOLDER_JEWELRY_IMAGE

  const allowAspectProbe = Boolean(needsAspectProbe && onMediaAspectResolved)
  const needsVideoAspectProbe = Boolean(hasActiveVideo && allowAspectProbe)
  const needsImageAspectProbe = Boolean(
    !hasActiveVideo &&
      allowAspectProbe &&
      posterSrc !== PLACEHOLDER_JEWELRY_IMAGE
  )
  const activeMediaUrl =
    activeVideoUrl ??
    (posterSrc !== PLACEHOLDER_JEWELRY_IMAGE ? posterSrc : null)

  const reportMediaDimensions = useCallback(
    (mediaUrl: string, width: number, height: number) => {
      const callback = onMediaAspectResolvedRef.current
      if (
        !callback ||
        !mediaUrl ||
        !activeMediaUrl ||
        mediaUrl !== activeMediaUrl
      ) {
        return
      }
      if (
        typeof width !== 'number' ||
        typeof height !== 'number' ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
      ) {
        return
      }
      const key = `${story.id}:${mediaUrl}`
      if (reportedAspectKeyRef.current === key) return
      reportedAspectKeyRef.current = key
      callback(story.id, mediaUrl, width / height)
    },
    [story.id, activeMediaUrl]
  )

  const handleVideoNaturalDimensions = useCallback(
    (width: number, height: number, mediaUrl: string) => {
      if (!activeVideoUrl || mediaUrl !== activeVideoUrl) return
      reportMediaDimensions(mediaUrl, width, height)
    },
    [activeVideoUrl, reportMediaDimensions]
  )

  const handleImageLoad = useCallback(
    (event: SyntheticEvent<HTMLImageElement>) => {
      if (!needsImageAspectProbe) return
      const img = event.currentTarget
      if (
        img.getAttribute('src') === posterSrc &&
        posterSrc !== PLACEHOLDER_JEWELRY_IMAGE &&
        img.naturalWidth > 0 &&
        img.naturalHeight > 0
      ) {
        reportMediaDimensions(posterSrc, img.naturalWidth, img.naturalHeight)
      }
    },
    [needsImageAspectProbe, posterSrc, reportMediaDimensions]
  )

  useIsomorphicLayoutEffect(() => {
    if (!needsImageAspectProbe || posterSrc === PLACEHOLDER_JEWELRY_IMAGE) {
      return
    }
    const img = imgRef.current
    if (
      img &&
      img.complete &&
      img.naturalWidth > 0 &&
      img.naturalHeight > 0 &&
      img.getAttribute('src') === posterSrc
    ) {
      reportMediaDimensions(posterSrc, img.naturalWidth, img.naturalHeight)
    }
  }, [needsImageAspectProbe, posterSrc, reportMediaDimensions])

  return (
    <article
      className="hc-tile"
      data-testid="high-custom-daily-story-card"
      data-track-id="case_item"
      data-pin-id={story.pin_id}
      data-daily-story-id={story.id}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        className="hc-tile-main hc-daily-trigger"
        aria-label={
          displayTitle ? `View ${displayTitle}` : 'View custom jewelry piece'
        }
        data-testid="daily-story-media-trigger"
        onClick={() => onOpenStory(story.id)}
      >
        <span
          className="hc-photo"
          data-hc-aspect-ratio={String(Number(ratio.toFixed(4)))}
          style={{ aspectRatio: cssAspectRatio ?? String(ratio) }}
        >
          {activeVideoUrl ? (
            <span className="hc-photo-media">
              <CardCoverVideo
                productId={story.id}
                coverVideoUrl={activeVideoUrl}
                posterUrl={posterImageUrl}
                alt={accessibleLabel}
                order={index}
                hovered={hovered}
                probeAspectRatio={needsVideoAspectProbe || !posterImageUrl}
                onNaturalDimensions={
                  needsVideoAspectProbe
                    ? handleVideoNaturalDimensions
                    : undefined
                }
              />
            </span>
          ) : posterSrc === PLACEHOLDER_JEWELRY_IMAGE ? (
            <ObsidianPlaceholder
              alt={accessibleLabel}
              className="hc-photo-img"
              loading={index > 7 ? 'lazy' : 'eager'}
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              ref={imgRef}
              className="hc-photo-img"
              src={posterSrc}
              srcSet={thumbnailSrcSet(posterSrc)}
              sizes={WATERFALL_SIZES}
              alt={accessibleLabel}
              loading={index > 7 ? 'lazy' : 'eager'}
              decoding="async"
              onLoad={handleImageLoad}
              onError={(event) => {
                if (retryOriginalImage(event.currentTarget)) {
                  return
                }
                if (posterImageUrl) {
                  setFailedImageSrc(posterImageUrl)
                }
              }}
            />
          )}
        </span>
      </button>

      {displayTitle ? (
        <div className="hc-item-name" data-testid="daily-story-title-row">
          <button
            type="button"
            className="hc-item-title-link hc-daily-title-btn"
            onClick={() => onOpenStory(story.id)}
          >
            <span className="hc-item-name-text">{displayTitle}</span>
          </button>
        </div>
      ) : null}

      <div
        className={
          displayTitle
            ? 'mt-1 min-w-0 w-full tabular-nums'
            : 'mt-2.5 min-w-0 w-full tabular-nums'
        }
        data-custom-pricing-kind="deposit_only"
      >
        <a
          href="/contact"
          aria-label={
            displayTitle
              ? `Request a quote for ${displayTitle}`
              : 'Request a quote'
          }
          aria-haspopup="dialog"
          data-floating-contact-external-trigger="true"
          data-card-price-primary="true"
          data-testid="daily-story-quote-cta"
          data-track-id="get_price_cta"
          className="relative mt-1.5 flex h-6 w-fit max-w-full items-center gap-1 rounded-full border border-[#dfd4bf] bg-[#faf7f1] px-2 text-[11px] font-medium leading-none text-[#674d26] no-underline transition-colors hover:border-[#ad9369] hover:bg-[#f3ecdf] focus-visible:outline-2 focus-visible:outline-offset-1 sm:gap-1.5 sm:px-2.5 sm:text-[12px]"
          onClick={(event) => {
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
          }}
        >
          <MessageCircle aria-hidden="true" className="size-3 shrink-0" />
          Request a quote
        </a>
        <span
          data-card-price-secondary="true"
          data-testid="daily-story-deposit-hint"
          className="block mt-[3px] text-[11.5px] sm:text-[12px] leading-[1.28] font-normal text-[#595959]"
        >
          {depositHint}
        </span>
      </div>
    </article>
  )
})
