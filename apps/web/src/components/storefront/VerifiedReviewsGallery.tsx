'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { Drawer } from '@/components/ui/Drawer'
import type { VerifiedReviewItem } from '@/lib/storefront-api'
import { SafeMediaImage } from './SafeMediaImage'

export interface VerifiedReviewsGalleryProps {
  reviews: VerifiedReviewItem[]
}

function formatRelativeReviewDate(raw: string | null): string {
  if (!raw) return ''
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T')
  const parsed = Date.parse(normalized)
  if (!Number.isFinite(parsed)) return ''
  const diffDays = Math.max(1, Math.ceil(Math.abs(Date.now() - parsed) / (1000 * 60 * 60 * 24)))
  if (diffDays === 1) return '1 day ago'
  if (diffDays < 30) return `${diffDays} days ago`
  if (diffDays < 365) {
    const months = Math.floor(diffDays / 30)
    return `${months} ${months === 1 ? 'month' : 'months'} ago`
  }
  const years = Math.floor(diffDays / 365)
  return `${years} ${years === 1 ? 'year' : 'years'} ago`
}

function ReviewRatingAnchor({ rating }: { rating: number | null }) {
  if (rating !== null && rating >= 1 && rating <= 5) {
    return (
      <div
        role="img"
        aria-label={`${rating} out of 5 stars`}
        className="flex items-center gap-[2px] mb-[10px]"
      >
        {[1, 2, 3, 4, 5].map((star) => (
          <svg
            key={star}
            aria-hidden="true"
            viewBox="0 0 20 20"
            fill="currentColor"
            className={`w-[13px] h-[13px] ${
              star <= rating ? 'text-[#c89b3c]' : 'text-[#e5e7eb]'
            }`}
          >
            <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
          </svg>
        ))}
      </div>
    )
  }

  return (
    <div className="inline-flex items-center gap-[5px] mb-[10px] text-[11px] font-medium tracking-[0.03em] uppercase text-[#737373]">
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        fill="none"
        className="w-[12px] h-[12px] text-[#111111]"
      >
        <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.2" />
        <path
          d="M5.5 8.1L7.1 9.7L10.6 6.2"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span>Verified Client</span>
    </div>
  )
}

/**
 * Refined 1:1 `.customer-says` section on `#f8f9fa`:
 * - Header: "Customer Says" (32px) + "View More →" pill button
 * - Horizontal slider with floating 48x48 desktop arrows & 4 cards visible on desktop
 * - Card layout: optional 1:1 square media (click opens lightbox), crisp 5-star anchor
 *   (or honest Verified Client label when unrated), title, 4-line content, bottom divider
 */
export function VerifiedReviewsGallery({ reviews }: VerifiedReviewsGalleryProps) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const [selectedReview, setSelectedReview] = useState<VerifiedReviewItem | null>(null)

  if (reviews.length === 0) return null

  const slideReviews = (direction: 'left' | 'right') => {
    const el = listRef.current
    if (!el) return
    const card = el.querySelector<HTMLElement>('article')
    const cardWidth = card ? card.offsetWidth : 280
    const gap = 20
    const isMobile = window.innerWidth <= 767
    const scrollAmount = isMobile ? cardWidth + gap : (cardWidth + gap) * 4
    el.scrollBy({
      left: direction === 'left' ? -scrollAmount : scrollAmount,
      behavior: 'smooth',
    })
  }

  return (
    <section
      aria-labelledby="customer-says-heading"
      className="w-full py-[40px] md:py-[60px] bg-[#f8f9fa]"
    >
      <div className="max-w-[1200px] mx-auto px-[20px]">
        <div className="flex items-center justify-between gap-[20px] mb-[20px] md:mb-[50px]">
          <h2
            id="customer-says-heading"
            className="m-0 text-[24px] md:text-[32px] font-semibold text-[#333333] leading-[1.2]"
          >
            Customer Says
          </h2>
          <Link
            href="/customer-says"
            prefetch={false}
            className="inline-flex items-center gap-[8px] rounded-[25px] border-2 border-[#333333] bg-white px-[18px] py-[9px] md:px-[24px] md:py-[12px] text-[13px] md:text-[14px] font-medium text-[#333333] no-underline transition-all duration-300 hover:bg-[#333333] hover:text-white hover:-translate-y-[2px] hover:shadow-[0_4px_12px_rgba(0,0,0,0.15)] whitespace-nowrap"
          >
            View More →
          </Link>
        </div>
      </div>

      <div className="max-w-[1200px] mx-auto px-[20px] relative overflow-hidden">
        {/* Desktop Floating Left/Right Arrows */}
        <button
          type="button"
          onClick={() => slideReviews('left')}
          aria-label="Previous customer reviews"
          className="hidden md:flex absolute left-[10px] top-1/2 -translate-y-1/2 z-10 w-[48px] h-[48px] rounded-full bg-white/90 hover:bg-white border border-[#dddddd] text-[#333333] items-center justify-center cursor-pointer shadow-[0_2px_8px_rgba(0,0,0,0.1)] hover:shadow-[0_4px_12px_rgba(0,0,0,0.15)] transition-all duration-300"
        >
          <svg fill="none" height="24" viewBox="0 0 24 24" width="24">
            <path
              d="M15 18L9 12L15 6"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
            />
          </svg>
        </button>

        <div
          ref={listRef}
          className="flex gap-[20px] overflow-x-auto scroll-smooth pb-[10px] no-scrollbar snap-x snap-mandatory md:snap-none"
        >
          {reviews.map((review) => {
            const relDate = formatRelativeReviewDate(review.reviewDate)
            return (
              <article
                key={review.id}
                className="bg-white rounded-[12px] p-[20px] md:p-[25px] shadow-[0_4px_20px_rgba(0,0,0,0.08)] hover:-translate-y-[5px] hover:shadow-[0_8px_30px_rgba(0,0,0,0.12)] transition-all duration-300 relative shrink-0 flex flex-col snap-start w-[calc((100vw-60px)/1.5-13px)] md:w-[calc((100%-40px)/2.5)] lg:w-[calc((100%-60px)/4)]"
              >
                {review.mediaType !== 'none' && review.mediaUrl ? (
                  <button
                    type="button"
                    onClick={() => setSelectedReview(review)}
                    aria-label={`View review media by ${review.reviewerName}`}
                    className="w-full mb-[15px] bg-white rounded-[8px] overflow-hidden block border-0 p-0 cursor-pointer text-left"
                  >
                    {review.mediaType === 'image' ? (
                      <SafeMediaImage
                        src={review.mediaUrl}
                        alt="Customer review"
                        loading="eager"
                        className="w-full aspect-square object-cover rounded-[8px] block transition-transform duration-200 hover:scale-[1.02]"
                      />
                    ) : (
                      <video
                        src={review.mediaUrl}
                        poster={review.previewImageUrl || undefined}
                        playsInline
                        muted
                        autoPlay
                        loop
                        preload="metadata"
                        aria-label="Customer review video"
                        className="w-full aspect-square object-cover rounded-[8px] block bg-black transition-transform duration-200 hover:scale-[1.02]"
                      />
                    )}
                  </button>
                ) : null}

                <ReviewRatingAnchor rating={review.rating} />

                {review.title ? (
                  <div className="text-[15.5px] font-semibold text-[#111111] mb-[8px] leading-[1.4]">
                    {review.title}
                  </div>
                ) : null}

                <div className="text-[13px] md:text-[14px] leading-[1.6] text-[#555555] mb-[15px] flex-grow line-clamp-4">
                  {review.content}
                </div>

                <div className="flex items-center mt-auto pt-[15px] border-t border-[#f0f0f0]">
                  <div className="flex items-center justify-between gap-2 w-full">
                    <h4 className="m-0 text-[13px] md:text-[14px] font-semibold text-[#333333] truncate">
                      {review.reviewerName}
                    </h4>
                    {relDate ? (
                      <div className="text-[10px] md:text-[11px] text-[#888888] shrink-0">
                        {relDate}
                      </div>
                    ) : null}
                  </div>
                </div>
              </article>
            )
          })}
        </div>

        <button
          type="button"
          onClick={() => slideReviews('right')}
          aria-label="Next customer reviews"
          className="hidden md:flex absolute right-[10px] top-1/2 -translate-y-1/2 z-10 w-[48px] h-[48px] rounded-full bg-white/90 hover:bg-white border border-[#dddddd] text-[#333333] items-center justify-center cursor-pointer shadow-[0_2px_8px_rgba(0,0,0,0.1)] hover:shadow-[0_4px_12px_rgba(0,0,0,0.15)] transition-all duration-300"
        >
          <svg fill="none" height="24" viewBox="0 0 24 24" width="24">
            <path
              d="M9 18L15 12L9 6"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
            />
          </svg>
        </button>
      </div>

      {/* Lightbox Modal for Full Photo / Video Inspection */}
      <Drawer
        open={selectedReview !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedReview(null)
        }}
        side="center"
        title={selectedReview ? `Customer Review · ${selectedReview.reviewerName}` : 'Customer Review'}
      >
        {selectedReview ? (
          <div className="grid grid-cols-1 md:grid-cols-12 max-h-[82vh] overflow-y-auto">
            <div className="md:col-span-7 bg-black flex items-center justify-center min-h-[280px] sm:min-h-[380px]">
              {selectedReview.mediaType === 'image' ? (
                <SafeMediaImage
                  src={selectedReview.mediaUrl}
                  alt={`Customer review photo by ${selectedReview.reviewerName}`}
                  loading="eager"
                  className="max-h-[70vh] w-full object-contain"
                />
              ) : (
                <video
                  src={selectedReview.mediaUrl}
                  poster={selectedReview.previewImageUrl || undefined}
                  controls
                  autoPlay
                  playsInline
                  className="max-h-[70vh] w-full object-contain"
                />
              )}
            </div>

            <div className="md:col-span-5 p-6 flex flex-col justify-between gap-6 bg-white">
              <div className="space-y-3">
                <ReviewRatingAnchor rating={selectedReview.rating} />
                {selectedReview.title ? (
                  <h3 className="text-[16px] font-semibold text-[#111111]">
                    {selectedReview.title}
                  </h3>
                ) : null}
                <p className="text-[14px] text-[#555555] leading-[1.6]">
                  {selectedReview.content}
                </p>
              </div>

              <div className="border-t border-[#f0f0f0] pt-4 flex items-center justify-between text-[12px] text-[#888888]">
                <span className="font-semibold text-[#333333]">
                  {selectedReview.reviewerName}
                </span>
                <span>{formatRelativeReviewDate(selectedReview.reviewDate)}</span>
              </div>
            </div>
          </div>
        ) : null}
      </Drawer>
    </section>
  )
}
