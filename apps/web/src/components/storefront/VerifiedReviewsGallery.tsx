'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { VerifiedReviewItem } from '@/lib/storefront-api'
import { REVIEW_SIZES } from '@/lib/responsive-images'
import {
  filterDisplayableReviews,
  formatRelativeReviewDate,
  formatReviewMetaLine,
  formatReviewSourcePlatformLabel,
  resolveReviewDisplayTitle,
  resolveReviewMediaKind,
  resolveReviewRatingDisplay,
} from '@/lib/customer-says'
import { EditorialCarouselEdgeNav } from './EditorialCarouselEdgeNav'
import { EditorialSectionHeader } from './EditorialSectionHeader'
import { SafeMediaImage } from './SafeMediaImage'

export interface VerifiedReviewsGalleryProps {
  reviews: VerifiedReviewItem[]
}

function ReviewRatingRow({ rating }: { rating: number | null }) {
  const ratingDisplay = resolveReviewRatingDisplay(rating)
  const { hasStars, filledCount, badgeText } = ratingDisplay

  return (
    <div
      data-review-rating={hasStars ? String(filledCount) : 'unrated'}
      className="flex items-center flex-wrap gap-x-2 gap-y-1 mb-2.5"
    >
      {hasStars ? (
        <div
          role="img"
          aria-label={`${filledCount} out of 5 stars`}
          className="flex items-center gap-[2px] shrink-0"
        >
          {[1, 2, 3, 4, 5].map((star) => (
            <svg
              key={star}
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="currentColor"
              className={`w-[13px] h-[13px] ${
                star <= filledCount ? 'text-[#B6955A]' : 'text-[#E5E2DB]'
              }`}
            >
              <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
            </svg>
          ))}
        </div>
      ) : null}

      <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#8A7A5B] leading-none whitespace-nowrap">
        <span
          aria-hidden="true"
          className="inline-flex items-center justify-center w-[13px] h-[13px] rounded-full bg-[#B6955A] text-white shrink-0"
        >
          <svg viewBox="0 0 12 12" fill="none" className="w-[8px] h-[8px]">
            <path
              d="M2.5 6.2L4.9 8.5L9.5 3.6"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        <span>{badgeText}</span>
      </span>
    </div>
  )
}

function ViewportAutoPlayVideo({
  src,
  poster,
  ariaLabel,
}: {
  src: string
  poster?: string
  ariaLabel: string
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [frameReady, setFrameReady] = useState(false)

  useEffect(() => {
    const video = videoRef.current
    if (!video || typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0]
        if (!entry) return
        if (entry.isIntersecting) {
          if (video.getAttribute('src') !== src) video.src = src
          const playPromise = video.play()
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(() => {
              // Autoplay may be blocked by browser policy; poster/fallback stays cleanly visible
            })
          }
        } else {
          video.pause()
        }
      },
      { threshold: 0.25 }
    )

    observer.observe(video)
    return () => {
      observer.disconnect()
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [src])

  const markReadyIfDecoded = (el: HTMLVideoElement | null) => {
    if (el && el.videoWidth > 0 && el.videoHeight > 0) {
      setFrameReady(true)
    }
  }

  return (
    <div className="relative w-full h-full bg-[#161618] overflow-hidden">
      {poster ? (
        <SafeMediaImage
          src={poster}
          sizes={REVIEW_SIZES}
          alt=""
          aria-hidden="true"
          loading="lazy"
          className="absolute inset-0 w-full h-full object-cover object-center block transition-transform duration-300 ease-out group-hover/media:scale-[1.03]"
        />
      ) : (
        <div
          aria-hidden="true"
          className={`absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[#161618] transition-opacity duration-200 ${
            frameReady ? 'opacity-0' : 'opacity-100'
          }`}
        >
          <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#B6955A]">
            365D4U
          </span>
          <span className="text-[10px] font-medium uppercase tracking-[0.14em] text-[#A39E93]">
            Client Video
          </span>
        </div>
      )}

      {/* The lazy poster underneath avoids a second download of the full-size image. */}
      <video
        ref={videoRef}
        muted
        loop
        playsInline
        preload="none"
        aria-label={ariaLabel}
        onLoadedData={(e) => markReadyIfDecoded(e.currentTarget)}
        onPlaying={(e) => markReadyIfDecoded(e.currentTarget)}
        onError={() => setFrameReady(false)}
        className={`relative z-[1] w-full h-full object-cover object-center block transition-all duration-300 ease-out group-hover/media:scale-[1.03] ${
          frameReady ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </div>
  )
}

/**
 * Proposal A — Classic Buyer-Show White Card `Customer Says` section:
 * - Pure white #FFFFFF full-width canvas & #ECE9E2 top hairline matching Fresh Drops / What's Hot / Collections
 * - Shared EditorialSectionHeader (`VERIFIED CLIENTS` / `Customer Says` + clean `View All ->`)
 * - Shared solid-white EditorialCarouselEdgeNav flanking the 4-column desktop review rail
 * - 4-column desktop (`lg:`) framed white cards (#FFFFFF, 1px solid #ECE9E2, rounded-[14px], p-4)
 * - Top 1:1 buyer photo/video frame (`aspect-square rounded-[10px]`), viewport-aware muted video autoplay,
 *   solid obsidian play badge, and full-screen split lightbox (solid bg-black/80 scrim, zero backdrop-blur)
 * - Honest rating display (real 1..5 champagne-gold stars + VERIFIED CLIENT, or VERIFIED CLIENT only when unrated)
 */
export function VerifiedReviewsGallery({ reviews }: VerifiedReviewsGalleryProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [selectedReview, setSelectedReview] = useState<VerifiedReviewItem | null>(null)

  const cleanReviews = useMemo(
    () => filterDisplayableReviews(reviews),
    [reviews]
  )

  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(cleanReviews.length > 4)

  const updateArrowStates = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const maxScroll = el.scrollWidth - el.clientWidth
    setCanLeft(el.scrollLeft > 1)
    setCanRight(maxScroll > 1 && el.scrollLeft < maxScroll - 1)
  }, [])

  useEffect(() => {
    updateArrowStates()
    const t = setTimeout(updateArrowStates, 150)
    window.addEventListener('resize', updateArrowStates)
    return () => {
      clearTimeout(t)
      window.removeEventListener('resize', updateArrowStates)
    }
  }, [cleanReviews.length, updateArrowStates])

  if (cleanReviews.length === 0) return null

  const handleScroll = (dir: -1 | 1) => {
    const el = scrollRef.current
    if (!el) return
    const firstCard = el.querySelector<HTMLElement>('[data-customer-says-card="true"]')
    const gap = window.innerWidth >= 1024 ? 20 : window.innerWidth >= 640 ? 16 : 14
    const cardsPerStep = window.innerWidth >= 1024 ? 4 : window.innerWidth >= 768 ? 2 : 1
    const distance = firstCard
      ? (firstCard.offsetWidth + gap) * cardsPerStep
      : el.clientWidth
    el.scrollBy({ left: dir * distance, behavior: 'smooth' })
  }

  return (
    <section
      aria-labelledby="customer-says-heading"
      data-home-unified-section="customer-says"
      data-customer-says-variant="proposal-a"
      className="w-full bg-white border-t border-[#ECE9E2] py-10 sm:py-14"
    >
      <div className="max-w-[1200px] mx-auto px-4 sm:px-5">
        <EditorialSectionHeader
          eyebrow="VERIFIED CLIENTS"
          title="Customer Says"
          headingId="customer-says-heading"
          sectionKey="customer-says"
          viewAllHref="/customer-says"
        />

        <div
          data-editorial-rail="customer-says"
          className="relative group/rail"
        >
          <EditorialCarouselEdgeNav
            sectionKey="customer-says"
            onPrev={() => handleScroll(-1)}
            onNext={() => handleScroll(1)}
            canPrev={canLeft}
            canNext={canRight}
            prevAriaLabel="Scroll Customer Says left"
            nextAriaLabel="Scroll Customer Says right"
          />

          <div
            ref={scrollRef}
            onScroll={updateArrowStates}
            data-editorial-track="customer-says"
            className="overflow-x-auto overflow-y-hidden scroll-smooth no-scrollbar snap-x snap-mandatory lg:snap-none py-1 -my-1"
          >
            <div className="flex gap-3.5 sm:gap-4 lg:gap-5 items-stretch">
              {cleanReviews.map((review) => {
                const relDate = formatRelativeReviewDate(review.reviewDate)
                const sourceLabel = formatReviewSourcePlatformLabel(
                  review.sourcePlatform
                )
                const metaLabel = formatReviewMetaLine(
                  relDate,
                  review.sourcePlatform
                )
                const displayTitle = resolveReviewDisplayTitle(
                  review.title,
                  review.reviewerName
                )
                const mediaKind = resolveReviewMediaKind(review)
                const hasMedia = mediaKind !== 'none'

                return (
                  <article
                    key={review.id}
                    data-customer-says-card="true"
                    data-review-media-type={mediaKind}
                    className="shrink-0 snap-start w-[72vw] min-w-[244px] max-w-[276px] sm:w-[calc((100%-16px)/2)] sm:min-w-0 sm:max-w-none md:w-[calc((100%-32px)/2.5)] lg:w-[calc((100%-60px)/4)] rounded-[14px] bg-white border border-[#ECE9E2] p-4 flex flex-col hover:border-[#D9D4CA] hover:-translate-y-0.5 transition-all duration-200"
                  >
                    {hasMedia ? (
                      <button
                        type="button"
                        onClick={() => setSelectedReview(review)}
                        data-review-media-trigger="true"
                        aria-label={
                          mediaKind === 'video'
                            ? `Play review video by ${review.reviewerName}`
                            : `Inspect review photo by ${review.reviewerName}`
                        }
                        className="group/media block w-full p-0 mb-3.5 border-0 bg-transparent text-left cursor-pointer rounded-[10px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
                      >
                        <div className="aspect-square w-full rounded-[10px] overflow-hidden bg-[#F7F6F3] relative">
                          {mediaKind === 'image' ? (
                            <SafeMediaImage
                              src={review.mediaUrl}
                              sizes={REVIEW_SIZES}
                              alt={`Customer review photo by ${review.reviewerName}`}
                              loading="lazy"
                              className="w-full h-full object-cover object-center block transition-transform duration-300 ease-out group-hover/media:scale-[1.03]"
                            />
                          ) : (
                            <>
                              <ViewportAutoPlayVideo
                                src={review.mediaUrl}
                                poster={review.previewImageUrl ?? undefined}
                                ariaLabel={`Customer review video by ${review.reviewerName}`}
                              />
                              <span
                                aria-hidden="true"
                                data-review-video-badge="true"
                                className="pointer-events-none absolute bottom-2.5 right-2.5 z-10 inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#111111] text-white"
                              >
                                <svg
                                  viewBox="0 0 16 16"
                                  fill="currentColor"
                                  className="w-3 h-3 translate-x-[1px]"
                                >
                                  <path d="M4 2.75a.75.75 0 011.14-.64l8.25 5.25a.75.75 0 010 1.28l-8.25 5.25A.75.75 0 014 13.25V2.75z" />
                                </svg>
                              </span>
                            </>
                          )}
                        </div>
                      </button>
                    ) : null}

                    <div className="mb-4">
                      <ReviewRatingRow rating={review.rating} />

                      {displayTitle ? (
                        <h3 className="m-0 mb-1.5 text-[14px] font-semibold text-[#111111] leading-snug line-clamp-1">
                          {displayTitle}
                        </h3>
                      ) : null}

                      <p className="m-0 text-[13.5px] leading-[1.6] text-[#333333] line-clamp-3">
                        {review.content}
                      </p>
                    </div>

                    <div
                      className={`border-t border-[#ECE9E2] pt-3.5 mt-auto flex items-center justify-between gap-x-2.5 ${
                        sourceLabel ? 'flex-wrap gap-y-0.5' : ''
                      }`}
                    >
                      <span
                        className={`text-[13px] font-semibold text-[#111111] truncate ${
                          sourceLabel ? 'max-w-full shrink-0' : ''
                        }`}
                      >
                        {review.reviewerName}
                      </span>
                      {metaLabel ? (
                        <span
                          data-review-meta-line="true"
                          className="text-[11.5px] text-[#737373] shrink-0 tabular-nums"
                        >
                          {metaLabel}
                        </span>
                      ) : null}
                    </div>
                  </article>
                )
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Fullscreen Split Lightbox (Solid Scrim, Zero backdrop-blur) */}
      <Dialog.Root
        open={selectedReview !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedReview(null)
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay
            data-review-lightbox-overlay="true"
            className="fixed inset-0 z-50 bg-black/80 d4u-overlay-animate"
          />
          <Dialog.Content
            data-review-lightbox="true"
            className="fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-[920px] -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-white border border-[#ECE9E2] overflow-hidden shadow-2xl focus:outline-none d4u-overlay-animate"
          >
            <Dialog.Title className="sr-only">
              {selectedReview
                ? `Customer Review by ${selectedReview.reviewerName}`
                : 'Customer Review'}
            </Dialog.Title>
            <Dialog.Description className="sr-only">
              Full customer review media and verified testimonial details
            </Dialog.Description>

            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close review lightbox"
                data-review-lightbox-close="true"
                className="absolute top-3.5 right-3.5 z-10 inline-flex h-9 w-9 items-center justify-center rounded-full bg-white border border-[#ECE9E2] text-[#111111] hover:border-[#111111] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-1"
              >
                <X className="h-4 w-4" strokeWidth={1.8} />
              </button>
            </Dialog.Close>

            {selectedReview ? (
              <div className="grid grid-cols-1 md:grid-cols-12 max-h-[85vh] overflow-y-auto">
                <div className="md:col-span-7 bg-[#0B0B0B] flex items-center justify-center min-h-[280px] sm:min-h-[420px] p-2 sm:p-4">
                  {selectedReview.mediaType === 'video' ? (
                    <video
                      preload="none"
                      src={selectedReview.mediaUrl}
                      poster={selectedReview.previewImageUrl ?? undefined}
                      controls
                      autoPlay
                      playsInline
                      className="max-h-[72vh] w-full object-contain block"
                    />
                  ) : (
                    <SafeMediaImage
                      src={selectedReview.mediaUrl}
                      alt={`Customer review photo by ${selectedReview.reviewerName}`}
                      loading="lazy"
                      className="max-h-[72vh] w-full object-contain block"
                    />
                  )}
                </div>

                <div className="md:col-span-5 bg-white p-6 sm:p-7 md:pt-14 flex flex-col justify-between gap-6">
                  <div>
                    <ReviewRatingRow rating={selectedReview.rating} />

                    {resolveReviewDisplayTitle(
                      selectedReview.title,
                      selectedReview.reviewerName
                    ) ? (
                      <h3 className="m-0 mb-2.5 text-[16px] font-semibold text-[#111111] leading-snug">
                        {resolveReviewDisplayTitle(
                          selectedReview.title,
                          selectedReview.reviewerName
                        )}
                      </h3>
                    ) : null}

                    <p className="m-0 text-[14.5px] leading-[1.65] text-[#333333] whitespace-pre-line">
                      {selectedReview.content}
                    </p>
                  </div>

                  {(() => {
                    const selectedMetaLabel = formatReviewMetaLine(
                      formatRelativeReviewDate(selectedReview.reviewDate),
                      selectedReview.sourcePlatform
                    )
                    return (
                      <div className="border-t border-[#ECE9E2] pt-4 flex items-center justify-between gap-3">
                        <span className="text-[13.5px] font-semibold text-[#111111] truncate">
                          {selectedReview.reviewerName}
                        </span>
                        {selectedMetaLabel ? (
                          <span
                            data-review-meta-line="true"
                            className="text-[12px] text-[#737373] shrink-0 tabular-nums"
                          >
                            {selectedMetaLabel}
                          </span>
                        ) : null}
                      </div>
                    )
                  })()}
                </div>
              </div>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  )
}
