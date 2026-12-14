'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowRight,
  Check,
  MessageSquare,
  PenLine,
  Play,
  Reply,
  X,
} from 'lucide-react'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  AskQuestionModal,
  ObsidianStars,
  SolidMediaLightbox,
  WriteStoreReviewModal,
  type SolidMediaLightboxState,
} from '@/components/pdp/ProductReviewsQaModals'
import { fetchAccountSession } from '@/lib/account-api'
import type {
  ProductDiscussionComment,
  ProductDiscussionPage,
  PublicMediaAttachment,
  PublicReviewsPage,
  PublicStoreReview,
} from '@/lib/catalog-api'
import { resolveReviewDisplayTitle } from '@/lib/customer-says'
import {
  computeStoreReviewSummary,
  DEFAULT_PDP_CURATED_REVIEW_LIMIT,
  formatStoreReviewsTabCount,
  PDP_INTERACTION_TAB_EVENT,
  resolveInitialPdpInteractionTab,
  resolveSessionPrefill,
  selectCuratedStoreReviews,
  type PdpInteractionTab,
  type PdpReviewMediaFilter,
  type SessionPrefillResult,
} from '@/lib/pdp-reviews-qa'

export interface ProductDiscussionClientProps {
  productId: string
  productHandle: string
  initialPage: ProductDiscussionPage
  loadError?: boolean
  initialStoreReviews?: PublicReviewsPage
  storeReviewsLoadError?: boolean
}

const EMPTY_STORE_REVIEWS: PublicReviewsPage = {
  reviews: [],
  total: 0,
  currentPage: 1,
  maxPages: 0,
}

function formatDateLabel(raw: string | null): string {
  if (!raw) return ''
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T')
  const ts = Date.parse(normalized)
  if (!Number.isFinite(ts)) return ''
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(ts))
  } catch {
    return ''
  }
}

function MediaThumbButton({
  media,
  alt,
  extraCount = 0,
  onClick,
}: {
  media: PublicMediaAttachment
  alt: string
  extraCount?: number
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={alt}
      data-pdp-media-thumb="true"
      className="group relative h-16 w-16 sm:h-[72px] sm:w-[72px] shrink-0 overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] focus-visible:ring-offset-1"
    >
      {media.type === 'video' ? (
        <>
          {media.previewUrl ? (
            <SafeMediaImage
              src={media.previewUrl}
              alt=""
              className="h-full w-full object-cover block"
            />
          ) : (
            <video
              src={media.url}
              muted
              playsInline
              preload="metadata"
              className="h-full w-full object-cover block bg-[#111111]"
            />
          )}
          <span
            aria-hidden="true"
            className="absolute inset-0 flex items-center justify-center bg-black/45 text-white"
          >
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#0B0B0B] text-white">
              <Play className="h-3 w-3 fill-white translate-x-[0.5px]" />
            </span>
          </span>
        </>
      ) : (
        <SafeMediaImage
          src={media.url}
          alt={alt}
          className="h-full w-full object-cover block transition-transform duration-200 group-hover:scale-[1.04]"
        />
      )}

      {extraCount > 0 ? (
        <span
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center bg-black/65 text-[12px] font-semibold text-white tabular-nums"
        >
          +{extraCount}
        </span>
      ) : null}
    </button>
  )
}

export function ProductDiscussionClient({
  productId,
  productHandle,
  initialPage,
  loadError = false,
  initialStoreReviews = EMPTY_STORE_REVIEWS,
  storeReviewsLoadError = false,
}: ProductDiscussionClientProps) {
  const router = useRouter()

  const [activeTab, setActiveTab] = useState<PdpInteractionTab>(() =>
    resolveInitialPdpInteractionTab({
      discussionPage: initialPage.currentPage,
    })
  )
  const [mediaFilter, setMediaFilter] = useState<PdpReviewMediaFilter>('all')

  // Modal states (NO permanently expanded forms on the page)
  const [qaModalOpen, setQaModalOpen] = useState(false)
  const [replyTarget, setReplyTarget] = useState<{
    id: string
    name: string
  } | null>(null)
  const [writeReviewOpen, setWriteReviewOpen] = useState(false)
  const [lightboxState, setLightboxState] =
    useState<SolidMediaLightboxState | null>(null)

  // Honest post-submission confirmation banners
  const [qaSuccessNotice, setQaSuccessNotice] = useState<string | null>(null)
  const [reviewSuccessNotice, setReviewSuccessNotice] = useState<string | null>(
    null
  )

  // Lazy signed-in customer prefill (fetched ONLY on user modal open, never on page load)
  const [sessionPrefill, setSessionPrefill] =
    useState<SessionPrefillResult | null>(null)
  const sessionRequestedRef = useRef(false)

  const reviewsTabRef = useRef<HTMLButtonElement | null>(null)
  const qaTabRef = useRef<HTMLButtonElement | null>(null)

  const requestSessionPrefillLazily = useCallback(() => {
    if (sessionRequestedRef.current) return
    sessionRequestedRef.current = true
    void fetchAccountSession()
      .then((session) => {
        const prefill = resolveSessionPrefill(session)
        if (prefill) {
          setSessionPrefill(prefill)
        }
      })
      .catch(() => {
        // Anonymous guest or transient network error — keep form usable without blocking
      })
  }, [])

  // Sync tab selection with URL hash (`#questions-discussion`) and top PDP anchors
  useEffect(() => {
    if (typeof window === 'undefined') return

    const syncFromHash = () => {
      if (window.location.hash.toLowerCase() === '#questions-discussion') {
        setActiveTab('qa')
      }
    }
    syncFromHash()

    const handleTabEvent = (event: Event) => {
      const custom = event as CustomEvent<{ tab?: PdpInteractionTab }>
      const requested = custom.detail?.tab
      if (requested === 'qa' || requested === 'reviews') {
        setActiveTab(requested)
        window.setTimeout(() => {
          const targetBtn =
            requested === 'qa' ? qaTabRef.current : reviewsTabRef.current
          targetBtn?.focus({ preventScroll: true })
        }, 220)
      }
    }

    window.addEventListener('hashchange', syncFromHash)
    window.addEventListener(PDP_INTERACTION_TAB_EVENT, handleTabEvent)
    return () => {
      window.removeEventListener('hashchange', syncFromHash)
      window.removeEventListener(PDP_INTERACTION_TAB_EVENT, handleTabEvent)
    }
  }, [])

  const reviewSummary = useMemo(
    () =>
      computeStoreReviewSummary(
        initialStoreReviews.reviews,
        initialStoreReviews.total
      ),
    [initialStoreReviews.reviews, initialStoreReviews.total]
  )

  const curatedReviews = useMemo(
    () =>
      selectCuratedStoreReviews(
        initialStoreReviews.reviews,
        mediaFilter,
        DEFAULT_PDP_CURATED_REVIEW_LIMIT
      ),
    [initialStoreReviews.reviews, mediaFilter]
  )

  const reviewsTabCountLabel = formatStoreReviewsTabCount(
    reviewSummary.totalCount
  )

  const openAskQuestionModal = (target: { id: string; name: string } | null) => {
    setReplyTarget(target)
    setQaSuccessNotice(null)
    setQaModalOpen(true)
    requestSessionPrefillLazily()
  }

  const openWriteReviewModal = () => {
    setReviewSuccessNotice(null)
    setWriteReviewOpen(true)
    requestSessionPrefillLazily()
  }

  const openReviewLightbox = (review: PublicStoreReview, startIndex: number) => {
    if (review.media.length === 0) return
    setLightboxState({
      items: review.media,
      index: startIndex,
      authorName: review.reviewerName,
      dateLabel: formatDateLabel(review.reviewDate),
      rating: review.rating,
      title: resolveReviewDisplayTitle(review.title, review.reviewerName),
      content: review.content,
      badgeLabel: 'Verified 365D4U Store Review',
    })
  }

  const openQaLightbox = (
    comment: ProductDiscussionComment,
    startIndex: number
  ) => {
    if (comment.media.length === 0) return
    setLightboxState({
      items: comment.media,
      index: startIndex,
      authorName: comment.reviewerName,
      dateLabel: formatDateLabel(comment.reviewDate),
      rating: null,
      title: null,
      content: comment.content,
      badgeLabel: 'Product Q&A Attachment',
    })
  }

  const renderQaComment = (comment: ProductDiscussionComment, depth = 0) => {
    const dateStr = formatDateLabel(comment.reviewDate)
    const isRoot = depth === 0
    const visibleMedia = comment.media.slice(0, 4)
    const remainingMedia = Math.max(0, comment.media.length - visibleMedia.length)

    return (
      <article
        key={comment.id}
        data-pdp-qa-item={isRoot ? 'question' : 'answer'}
        className={
          isRoot
            ? 'rounded-2xl border border-[#E5E2DC] bg-white p-5 sm:p-6 space-y-3.5'
            : 'mt-4 ml-2.5 sm:ml-7 pl-4 border-l-2 border-[#E5E2DC] space-y-2.5'
        }
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              aria-hidden="true"
              className={
                isRoot
                  ? 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#0B0B0B] text-[11px] font-semibold text-white'
                  : 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[11px] font-semibold text-[#0B0B0B]'
              }
            >
              {isRoot ? 'Q' : 'A'}
            </span>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
              <span className="text-[14px] font-semibold text-[#0B0B0B] truncate">
                {comment.reviewerName}
              </span>
              {dateStr ? (
                <span className="text-[12px] text-[#737373] tabular-nums">
                  {dateStr}
                </span>
              ) : null}
            </div>
          </div>

          {depth < 9 ? (
            <button
              type="button"
              onClick={() =>
                openAskQuestionModal({
                  id: comment.id,
                  name: comment.reviewerName,
                })
              }
              data-pdp-qa-reply-trigger="true"
              className="inline-flex items-center gap-1 rounded-full border border-[#E5E2DC] bg-white px-3 py-1 text-[12px] font-medium text-[#4A4A4A] hover:border-[#0B0B0B] hover:text-[#0B0B0B] transition-colors cursor-pointer"
            >
              <Reply className="h-3 w-3" strokeWidth={1.8} />
              <span>Reply</span>
            </button>
          ) : null}
        </div>

        <p className="m-0 pl-8 text-[14px] leading-[1.65] text-[#262626] whitespace-pre-line">
          {comment.content}
        </p>

        {visibleMedia.length > 0 ? (
          <div className="flex flex-wrap gap-2 pl-8 pt-0.5">
            {visibleMedia.map((m, idx) => (
              <MediaThumbButton
                key={`${comment.id}-m-${idx}`}
                media={m}
                alt={`Inspect Q&A media from ${comment.reviewerName}`}
                extraCount={
                  idx === visibleMedia.length - 1 ? remainingMedia : 0
                }
                onClick={() => openQaLightbox(comment, idx)}
              />
            ))}
          </div>
        ) : null}

        {comment.children.length > 0 ? (
          <div className="pt-1">
            {comment.children.map((child) => renderQaComment(child, depth + 1))}
          </div>
        ) : null}
      </article>
    )
  }

  return (
    <section
      id="questions-discussion"
      aria-labelledby="pdp-reviews-qa-heading"
      data-pdp-reviews-qa-section="true"
      className="mt-16 border-t border-[#E5E2DC] pt-12 space-y-7 scroll-mt-24"
    >
      {/* Unified Luxury Dual-Tab Header */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div className="space-y-1">
            <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
              CLIENT REVIEWS &amp; ATELIER Q&amp;A
            </p>
            <h2
              id="pdp-reviews-qa-heading"
              className="m-0 text-[24px] sm:text-[28px] font-semibold tracking-[-0.02em] text-[#0B0B0B]"
            >
              {activeTab === 'reviews'
                ? '365D4U Verified Customer Reviews'
                : 'Product Questions & Answers'}
            </h2>
          </div>

          {activeTab === 'qa' ? (
            <button
              type="button"
              onClick={() => openAskQuestionModal(null)}
              data-pdp-ask-question-trigger="true"
              className="inline-flex items-center justify-center gap-2 self-start sm:self-auto rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#262626] transition-colors cursor-pointer shrink-0"
            >
              <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.8} />
              <span>Ask a Question</span>
            </button>
          ) : null}
        </div>

        {/* Crisp Solid Tab Bar */}
        <div
          role="tablist"
          aria-label="Customer reviews and product questions"
          className="flex items-center gap-6 sm:gap-8 border-b border-[#E5E2DC] overflow-x-auto no-scrollbar"
        >
          <button
            ref={reviewsTabRef}
            id="pdp-tab-reviews"
            type="button"
            role="tab"
            aria-selected={activeTab === 'reviews'}
            aria-controls="pdp-panel-reviews"
            data-pdp-tab="reviews"
            onClick={() => setActiveTab('reviews')}
            className={`relative pb-3.5 text-[14px] sm:text-[15px] font-semibold whitespace-nowrap transition-colors cursor-pointer bg-transparent border-0 px-0 ${
              activeTab === 'reviews'
                ? 'text-[#0B0B0B]'
                : 'text-[#737373] hover:text-[#111111]'
            }`}
          >
            <span>Customer Reviews</span>
            {reviewsTabCountLabel ? (
              <span className="ml-1.5 text-[13px] font-medium text-[#737373] tabular-nums">
                ({reviewsTabCountLabel})
              </span>
            ) : null}
            {activeTab === 'reviews' ? (
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-[2px] bg-[#0B0B0B]"
              />
            ) : null}
          </button>

          <button
            ref={qaTabRef}
            id="pdp-tab-qa"
            type="button"
            role="tab"
            aria-selected={activeTab === 'qa'}
            aria-controls="pdp-panel-qa"
            data-pdp-tab="qa"
            onClick={() => setActiveTab('qa')}
            className={`relative pb-3.5 text-[14px] sm:text-[15px] font-semibold whitespace-nowrap transition-colors cursor-pointer bg-transparent border-0 px-0 ${
              activeTab === 'qa'
                ? 'text-[#0B0B0B]'
                : 'text-[#737373] hover:text-[#111111]'
            }`}
          >
            <span>Questions &amp; Answers</span>
            <span className="ml-1.5 text-[13px] font-medium text-[#737373] tabular-nums">
              ({initialPage.total})
            </span>
            {activeTab === 'qa' ? (
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-[2px] bg-[#0B0B0B]"
              />
            ) : null}
          </button>
        </div>
      </div>

      {/* TAB 1: VERIFIED STORE CUSTOMER REVIEWS */}
      {activeTab === 'reviews' ? (
        <div
          id="pdp-panel-reviews"
          role="tabpanel"
          aria-labelledby="pdp-tab-reviews"
          data-pdp-panel="reviews"
          className="space-y-6"
        >
          {/* Compact Solid Warm-Stone Summary Card */}
          <div
            data-pdp-reviews-summary="true"
            className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5"
          >
            <div className="flex flex-wrap items-center gap-4 sm:gap-5">
              {reviewSummary.averageRating !== null ? (
                <div className="flex items-baseline gap-1.5">
                  <span
                    data-pdp-store-rating-avg="true"
                    className="text-[36px] sm:text-[42px] font-semibold tracking-[-0.03em] leading-none text-[#0B0B0B] tabular-nums"
                  >
                    {reviewSummary.averageRating.toFixed(1)}
                  </span>
                  <span className="text-[14px] font-medium text-[#737373] tabular-nums">
                    / 5
                  </span>
                </div>
              ) : null}

              <div className="space-y-1">
                {reviewSummary.averageRating !== null ? (
                  <ObsidianStars
                    rating={reviewSummary.starCount}
                    sizeClass="h-4 w-4"
                  />
                ) : null}
                <p className="m-0 text-[13.5px] font-semibold text-[#0B0B0B]">
                  Verified 365D4U Store Reviews
                </p>
                <p className="m-0 text-[12.5px] text-[#595959] tabular-nums">
                  {reviewSummary.totalCount > 0
                    ? `Authentic store-wide feedback across ${reviewSummary.totalCount.toLocaleString('en-US')} verified client ${reviewSummary.totalCount === 1 ? 'review' : 'reviews'}`
                    : 'Authentic feedback from verified 365D4U collectors'}
                </p>
              </div>
            </div>

            {/* Right Quick Actions */}
            <div className="flex flex-wrap items-center gap-2.5">
              <div
                role="group"
                aria-label="Filter customer reviews by media"
                className="inline-flex items-center rounded-full border border-[#E5E2DC] bg-white p-1"
              >
                <button
                  type="button"
                  aria-pressed={mediaFilter === 'all'}
                  data-pdp-review-filter="all"
                  onClick={() => setMediaFilter('all')}
                  className={`rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer border-0 ${
                    mediaFilter === 'all'
                      ? 'bg-[#0B0B0B] text-white'
                      : 'bg-transparent text-[#4A4A4A] hover:text-[#0B0B0B]'
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  aria-pressed={mediaFilter === 'with_media'}
                  data-pdp-review-filter="with_media"
                  onClick={() => setMediaFilter('with_media')}
                  className={`rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer border-0 whitespace-nowrap ${
                    mediaFilter === 'with_media'
                      ? 'bg-[#0B0B0B] text-white'
                      : 'bg-transparent text-[#4A4A4A] hover:text-[#0B0B0B]'
                  }`}
                >
                  With Photos &amp; Videos
                </button>
              </div>

              <Link
                href="/customer-says"
                prefetch={false}
                className="inline-flex items-center justify-center rounded-full border border-[#0B0B0B]/20 bg-white px-4 py-2 text-[13px] font-medium text-[#0B0B0B] no-underline hover:border-[#0B0B0B] transition-colors whitespace-nowrap"
              >
                View All Reviews
              </Link>

              <button
                type="button"
                onClick={openWriteReviewModal}
                data-pdp-write-review-trigger="true"
                className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#0B0B0B] px-5 py-2 text-[13px] font-medium text-white hover:bg-[#262626] transition-colors cursor-pointer whitespace-nowrap"
              >
                <PenLine className="h-3.5 w-3.5" strokeWidth={1.8} />
                <span>Write a Review</span>
              </button>
            </div>
          </div>

          {reviewSuccessNotice ? (
            <div
              role="status"
              className="rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-4 py-3 text-[13.5px] font-medium text-[#166534] flex items-center justify-between gap-3"
            >
              <span className="inline-flex items-center gap-2">
                <Check className="h-4 w-4 shrink-0" strokeWidth={2} />
                <span>{reviewSuccessNotice}</span>
              </span>
              <button
                type="button"
                onClick={() => setReviewSuccessNotice(null)}
                aria-label="Dismiss review notice"
                className="text-[#166534] hover:opacity-75 cursor-pointer bg-transparent border-0 p-1"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : null}

          {storeReviewsLoadError ? (
            <div
              role="status"
              data-pdp-store-reviews-degraded="true"
              className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] px-6 py-10 text-center space-y-3"
            >
              <p className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                Verified store reviews are temporarily unavailable.
              </p>
              <p className="m-0 text-[13.5px] text-[#595959]">
                Please visit our full reviews gallery or share your own experience below.
              </p>
              <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
                <Link
                  href="/customer-says"
                  prefetch={false}
                  className="rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white no-underline hover:bg-[#262626]"
                >
                  Open Customer Reviews
                </Link>
                <button
                  type="button"
                  onClick={openWriteReviewModal}
                  className="rounded-full border border-[#E5E2DC] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] cursor-pointer"
                >
                  Write a Review
                </button>
              </div>
            </div>
          ) : curatedReviews.length > 0 ? (
            <>
              <div
                data-pdp-reviews-grid="true"
                className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5"
              >
                {curatedReviews.map((review) => {
                  const dateLabel = formatDateLabel(review.reviewDate)
                  const displayTitle = resolveReviewDisplayTitle(
                    review.title,
                    review.reviewerName
                  )
                  const visibleMedia = review.media.slice(0, 4)
                  const remainingMedia = Math.max(
                    0,
                    review.media.length - visibleMedia.length
                  )

                  return (
                    <article
                      key={review.id}
                      data-pdp-review-card="true"
                      className="rounded-2xl border border-[#E5E2DC] bg-white p-5 sm:p-6 flex flex-col justify-between gap-4 hover:border-[#D0CBC2] transition-colors"
                    >
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {review.rating !== null ? (
                              <ObsidianStars
                                rating={review.rating}
                                sizeClass="h-3.5 w-3.5"
                              />
                            ) : (
                              <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#0B0B0B]">
                                Verified Client
                              </span>
                            )}
                            <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#737373]">
                              Store Review
                            </span>
                          </div>
                          {dateLabel ? (
                            <span className="text-[12px] text-[#737373] tabular-nums shrink-0">
                              {dateLabel}
                            </span>
                          ) : null}
                        </div>

                        {displayTitle ? (
                          <h3 className="m-0 text-[15px] font-semibold text-[#0B0B0B] leading-snug">
                            {displayTitle}
                          </h3>
                        ) : null}

                        <p className="m-0 text-[14px] leading-[1.65] text-[#333333] whitespace-pre-line line-clamp-5">
                          {review.content}
                        </p>

                        {visibleMedia.length > 0 ? (
                          <div className="flex flex-wrap gap-2 pt-1">
                            {visibleMedia.map((m, idx) => (
                              <MediaThumbButton
                                key={`${review.id}-m-${idx}`}
                                media={m}
                                alt={`Inspect customer review media by ${review.reviewerName}`}
                                extraCount={
                                  idx === visibleMedia.length - 1
                                    ? remainingMedia
                                    : 0
                                }
                                onClick={() => openReviewLightbox(review, idx)}
                              />
                            ))}
                          </div>
                        ) : null}
                      </div>

                      <div className="border-t border-[#ECE9E2] pt-3.5 flex items-center justify-between gap-2">
                        <span className="text-[13.5px] font-semibold text-[#0B0B0B] truncate">
                          {review.reviewerName}
                        </span>
                        <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#737373] shrink-0">
                          Verified Client
                        </span>
                      </div>
                    </article>
                  )
                })}
              </div>

              {reviewSummary.totalCount > 0 ? (
                <div className="pt-2 flex justify-center">
                  <Link
                    href="/customer-says"
                    prefetch={false}
                    data-pdp-see-all-reviews="true"
                    className="inline-flex items-center gap-2 rounded-full border border-[#E5E2DC] bg-white px-6 py-2.5 text-[13.5px] font-medium text-[#0B0B0B] no-underline hover:border-[#0B0B0B] transition-colors tabular-nums"
                  >
                    <span>
                      See all {reviewSummary.totalCount.toLocaleString('en-US')}{' '}
                      {reviewSummary.totalCount === 1 ? 'review' : 'reviews'}
                    </span>
                    <ArrowRight className="h-4 w-4" strokeWidth={1.8} />
                  </Link>
                </div>
              ) : null}
            </>
          ) : mediaFilter === 'with_media' ? (
            <div className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] px-6 py-10 text-center space-y-3">
              <p className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                No photo or video reviews in this preview batch
              </p>
              <p className="m-0 text-[13.5px] text-[#595959]">
                Switch back to all recent reviews or explore the complete client gallery.
              </p>
              <div className="pt-1 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setMediaFilter('all')}
                  className="rounded-full bg-[#0B0B0B] px-5 py-2 text-[13px] font-medium text-white hover:bg-[#262626] cursor-pointer"
                >
                  Show All Reviews
                </button>
                <Link
                  href="/customer-says"
                  prefetch={false}
                  className="rounded-full border border-[#E5E2DC] bg-white px-5 py-2 text-[13px] font-medium text-[#0B0B0B] no-underline hover:border-[#0B0B0B]"
                >
                  Browse Full Gallery
                </Link>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] px-6 py-10 text-center space-y-3">
              <p className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                Be the first to share a 365D4U store review
              </p>
              <p className="m-0 text-[13.5px] text-[#595959]">
                Share photos, unboxing impressions, and feedback on our atelier craftsmanship.
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={openWriteReviewModal}
                  className="rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#262626] cursor-pointer"
                >
                  Write a Review
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* TAB 2: PER-PRODUCT QUESTIONS & ANSWERS (MODAL SUBMISSION, ZERO INLINE FORM) */
        <div
          id="pdp-panel-qa"
          role="tabpanel"
          aria-labelledby="pdp-tab-qa"
          data-pdp-panel="qa"
          className="space-y-5"
        >
          {qaSuccessNotice ? (
            <div
              role="status"
              className="rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-4 py-3 text-[13.5px] font-medium text-[#166534] flex items-center justify-between gap-3"
            >
              <span className="inline-flex items-center gap-2">
                <Check className="h-4 w-4 shrink-0" strokeWidth={2} />
                <span>{qaSuccessNotice}</span>
              </span>
              <button
                type="button"
                onClick={() => setQaSuccessNotice(null)}
                aria-label="Dismiss question notice"
                className="text-[#166534] hover:opacity-75 cursor-pointer bg-transparent border-0 p-1"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : null}

          {loadError ? (
            <div
              role="status"
              data-pdp-discussion-degraded="true"
              className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] px-6 py-10 text-center space-y-4"
            >
              <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#111111]">
                <MessageSquare className="h-5 w-5" strokeWidth={1.6} />
              </div>
              <div className="space-y-1.5">
                <p className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                  Questions &amp; Answers are temporarily unavailable
                </p>
                <p className="m-0 mx-auto max-w-md text-[13.5px] leading-[1.6] text-[#595959]">
                  Please refresh to retry loading previous threads, or submit a new
                  question to our atelier directly.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => openAskQuestionModal(null)}
                  className="rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#262626] transition-colors cursor-pointer"
                >
                  Ask a Question
                </button>
                <Link
                  href="/contact"
                  prefetch={false}
                  className="rounded-full border border-[#E5E2DC] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#0B0B0B] no-underline hover:border-[#0B0B0B] transition-colors"
                >
                  Contact Concierge
                </Link>
              </div>
            </div>
          ) : initialPage.threads.length > 0 ? (
            <div className="space-y-4">
              {initialPage.threads.map((thread) => renderQaComment(thread, 0))}

              {initialPage.maxPages > 1 ? (
                <nav
                  aria-label="Questions pagination"
                  className="flex items-center justify-between pt-4 border-t border-[#E5E2DC]"
                >
                  {initialPage.currentPage > 1 ? (
                    <Link
                      href={`/product/${encodeURIComponent(productHandle)}?discussion_page=${initialPage.currentPage - 1}#questions-discussion`}
                      prefetch={false}
                      className="rounded-full border border-[#E5E2DC] bg-white px-4 py-2 text-[13px] font-medium text-[#0B0B0B] no-underline hover:border-[#0B0B0B] transition-colors"
                    >
                      ← Newer
                    </Link>
                  ) : (
                    <span />
                  )}
                  <span className="text-[12.5px] text-[#595959] tabular-nums">
                    Page {initialPage.currentPage} of {initialPage.maxPages}
                  </span>
                  {initialPage.currentPage < initialPage.maxPages ? (
                    <Link
                      href={`/product/${encodeURIComponent(productHandle)}?discussion_page=${initialPage.currentPage + 1}#questions-discussion`}
                      prefetch={false}
                      className="rounded-full border border-[#E5E2DC] bg-white px-4 py-2 text-[13px] font-medium text-[#0B0B0B] no-underline hover:border-[#0B0B0B] transition-colors"
                    >
                      Older →
                    </Link>
                  ) : (
                    <span />
                  )}
                </nav>
              ) : null}
            </div>
          ) : (
            <div
              data-pdp-qa-empty="true"
              className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] px-6 py-11 text-center space-y-4"
            >
              <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#111111]">
                <MessageSquare className="h-5 w-5" strokeWidth={1.6} />
              </div>
              <div className="space-y-1.5">
                <p className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                  No questions yet on this piece
                </p>
                <p className="m-0 mx-auto max-w-md text-[13.5px] leading-[1.6] text-[#595959]">
                  Ask our jewelers about sizing, chain pairings, solid gold upgrades, or
                  custom engraving.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => openAskQuestionModal(null)}
                  data-pdp-qa-empty-ask="true"
                  className="rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#262626] transition-colors cursor-pointer"
                >
                  Ask a Question
                </button>
                <Link
                  href="/contact"
                  prefetch={false}
                  className="rounded-full border border-[#E5E2DC] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#0B0B0B] no-underline hover:border-[#0B0B0B] transition-colors"
                >
                  Contact Concierge
                </Link>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Solid-Surface Modals & Pure Black Media Lightbox (ZERO backdrop-blur) */}
      <AskQuestionModal
        open={qaModalOpen}
        onOpenChange={(open) => {
          setQaModalOpen(open)
          if (!open) setReplyTarget(null)
        }}
        productId={productId}
        replyTarget={replyTarget}
        prefill={sessionPrefill}
        onSubmitted={(notice) => {
          setQaSuccessNotice(notice)
          setReplyTarget(null)
          router.refresh()
        }}
      />

      <WriteStoreReviewModal
        open={writeReviewOpen}
        onOpenChange={setWriteReviewOpen}
        prefill={sessionPrefill}
        onSubmitted={(notice) => {
          setReviewSuccessNotice(notice)
          router.refresh()
        }}
      />

      <SolidMediaLightbox
        state={lightboxState}
        onClose={() => setLightboxState(null)}
        onIndexChange={(nextIndex) =>
          setLightboxState((prev) =>
            prev ? { ...prev, index: nextIndex } : null
          )
        }
      />
    </section>
  )
}
