'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import type { VerifiedReviewItem } from '@/lib/storefront-api'
import { EditorialSectionHeader } from './EditorialSectionHeader'
import { EDITORIAL_TRACK_GAP_CLASSES } from './EditorialShowcaseCard'

export interface VerifiedReviewsGalleryProps {
  reviews: VerifiedReviewItem[]
}

function hasReviewMojibake(text: string | null | undefined): boolean {
  if (!text) return false
  return /\?{3,}/.test(text) || text.includes('\uFFFD')
}

function formatRelativeReviewDate(raw: string | null): string {
  if (!raw) return ''
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T')
  const parsed = Date.parse(normalized)
  if (!Number.isFinite(parsed)) return ''
  const diffDays = Math.max(
    1,
    Math.ceil(Math.abs(Date.now() - parsed) / (1000 * 60 * 60 * 24))
  )
  if (diffDays === 1) return '1 day ago'
  if (diffDays < 30) return `${diffDays} days ago`
  if (diffDays < 365) {
    const months = Math.floor(diffDays / 30)
    return `${months} ${months === 1 ? 'month' : 'months'} ago`
  }
  const years = Math.floor(diffDays / 365)
  return `${years} ${years === 1 ? 'year' : 'years'} ago`
}

function ReviewHeaderRow({ rating }: { rating: number | null }) {
  const hasStars = rating !== null && rating >= 1 && rating <= 5

  return (
    <div className="flex items-center justify-between gap-3 mb-4">
      {hasStars ? (
        <div
          role="img"
          aria-label={`${rating} out of 5 stars`}
          className="flex items-center gap-[3px]"
        >
          {[1, 2, 3, 4, 5].map((star) => (
            <svg
              key={star}
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="currentColor"
              className={`w-[14px] h-[14px] ${
                star <= rating ? 'text-[#C8A96A]' : 'text-[#DFDCD5]'
              }`}
            >
              <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
            </svg>
          ))}
        </div>
      ) : (
        <span
          aria-hidden="true"
          className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-white border border-[#E5E2DC] text-[#111111]"
        >
          <svg viewBox="0 0 16 16" fill="none" className="w-3 h-3">
            <path
              d="M4.5 8.1L6.9 10.5L11.5 5.8"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      )}

      <span className="text-[11px] font-medium text-[#737373] tracking-[0.02em] whitespace-nowrap">
        Verified Client
      </span>
    </div>
  )
}

/**
 * Unified Pure-White Editorial `Customer Says` section:
 * - Same #FFFFFF full-width canvas & #ECE9E2 top hairline as Fresh Drops / What's Hot / Collections
 * - Same EditorialSectionHeader (`VERIFIED CLIENTS` / `Customer Says` + `View All ->` + circular `< >`)
 * - Horizontal track of equal-height solid warm-stone (#F7F6F3) editorial review cards
 *   (strictly zero backdrop-blur, zero WP `????` mojibake, clicking navigates to `/customer-says`)
 */
export function VerifiedReviewsGallery({ reviews }: VerifiedReviewsGalleryProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const cleanReviews = useMemo(
    () =>
      reviews.filter(
        (review) =>
          review.content.trim().length > 0 &&
          !hasReviewMojibake(review.content) &&
          !hasReviewMojibake(review.title)
      ),
    [reviews]
  )

  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(cleanReviews.length > 3)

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
    const gap = window.innerWidth >= 1024 ? 18 : window.innerWidth >= 640 ? 16 : 14
    const cardsPerStep = window.innerWidth >= 1024 ? 3 : window.innerWidth >= 640 ? 2 : 1
    const distance = firstCard
      ? (firstCard.offsetWidth + gap) * cardsPerStep
      : el.clientWidth
    el.scrollBy({ left: dir * distance, behavior: 'smooth' })
  }

  return (
    <section
      aria-labelledby="customer-says-heading"
      data-home-unified-section="customer-says"
      className="w-full bg-white border-t border-[#ECE9E2] py-10 sm:py-14"
    >
      <div className="max-w-[1200px] mx-auto px-4 sm:px-5">
        <EditorialSectionHeader
          eyebrow="VERIFIED CLIENTS"
          title="Customer Says"
          headingId="customer-says-heading"
          sectionKey="customer-says"
          viewAllHref="/customer-says"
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
          className="overflow-x-auto overflow-y-hidden scroll-smooth no-scrollbar snap-x snap-mandatory lg:snap-none"
        >
          <div className={`${EDITORIAL_TRACK_GAP_CLASSES} items-stretch`}>
            {cleanReviews.map((review) => {
              const relDate = formatRelativeReviewDate(review.reviewDate)
              const cleanTitle = review.title?.trim() ?? ''
              const showTitle =
                cleanTitle.length > 0 &&
                cleanTitle.toLowerCase() !== review.reviewerName.trim().toLowerCase()

              return (
                <Link
                  key={review.id}
                  href="/customer-says"
                  prefetch={false}
                  data-customer-says-card="true"
                  className="shrink-0 snap-start w-[82vw] min-w-[264px] max-w-[320px] sm:w-[calc((100%-16px)/2)] sm:min-w-0 sm:max-w-none lg:w-[calc((100%-36px)/3)] rounded-2xl bg-[#F7F6F3] border border-[#ECE9E2] hover:border-[#C9C4BA] p-6 flex flex-col justify-between text-inherit no-underline transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
                >
                  <div>
                    <ReviewHeaderRow rating={review.rating} />

                    {showTitle ? (
                      <h3 className="m-0 mb-2 text-[14px] font-semibold text-[#111111] leading-snug line-clamp-1">
                        {cleanTitle}
                      </h3>
                    ) : null}

                    <p className="m-0 text-[14px] leading-[1.6] text-[#111111] line-clamp-4">
                      &ldquo;{review.content}&rdquo;
                    </p>
                  </div>

                  <div className="pt-4 mt-4 border-t border-[#E5E2DC] flex items-center justify-between gap-3">
                    <span className="text-[13px] font-semibold text-[#111111] truncate">
                      {review.reviewerName}
                    </span>
                    {relDate ? (
                      <span className="text-[12px] text-[#737373] shrink-0 tabular-nums">
                        {relDate}
                      </span>
                    ) : null}
                  </div>
                </Link>
              )
            })}
          </div>
        </div>
      </div>
    </section>
  )
}
