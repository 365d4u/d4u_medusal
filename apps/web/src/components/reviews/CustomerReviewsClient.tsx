'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
  PenLine,
  Play,
  X,
} from 'lucide-react'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  SolidMediaLightbox,
  WriteStoreReviewModal,
  type SolidMediaLightboxState,
} from '@/components/pdp/ProductReviewsQaModals'
import type {
  PublicReviewsPage,
  PublicStoreReview,
} from '@/lib/catalog-api'
import { resolveReviewDisplayTitle } from '@/lib/customer-says'
import {
  invalidateFeedbackSessionCache,
  probeFeedbackSession,
  readFeedbackSessionSnapshot,
  subscribeSessionChangesWithCache,
} from '@/lib/feedback-auth-session'
import {
  buildFeedbackLoginHref,
  parseFeedbackReturnIntent,
  stripFeedbackIntentParamsFromUrl,
  type FeedbackAuthState,
  type FeedbackSubmissionReceipt,
  type SessionPrefillResult,
} from '@/lib/pdp-reviews-qa'
import { navigateRespectingPrivacyBoundary } from '@/lib/tracking'

export interface CustomerReviewsClientProps {
  pageData: PublicReviewsPage
  activeRating: number | null
  activeSort: 'date_desc' | 'rating_desc' | 'rating_asc'
}

function buildReviewsHref(params: {
  page?: number
  rating?: number | null
  sort?: string
}): string {
  const qs = new URLSearchParams()
  if (params.rating && params.rating >= 1 && params.rating <= 5) {
    qs.set('rating', String(params.rating))
  }
  if (params.sort && params.sort !== 'date_desc') {
    qs.set('sort', params.sort)
  }
  if (params.page && params.page > 1) {
    qs.set('page', String(params.page))
  }
  const s = qs.toString()
  return s ? `/customer-says?${s}` : '/customer-says'
}

function formatReviewDate(raw: string | null): string {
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

function GoldStars({ rating }: { rating: number | null }) {
  if (rating === null) {
    return (
      <span className="inline-flex items-center text-[11px] font-semibold uppercase tracking-[0.08em] text-[#737373]">
        Verified Client
      </span>
    )
  }
  return (
    <div
      role="img"
      aria-label={`${rating} out of 5 stars`}
      className="flex items-center gap-0.5"
    >
      {[1, 2, 3, 4, 5].map((star) => (
        <svg
          key={star}
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="currentColor"
          className={`h-4 w-4 ${star <= rating ? 'text-[#c89b3c]' : 'text-[#e5e7eb]'}`}
        >
          <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
        </svg>
      ))}
    </div>
  )
}

const REDIRECT_LOCK_FALLBACK_MS = 4_000

export function CustomerReviewsClient({
  pageData,
  activeRating,
  activeSort,
}: CustomerReviewsClientProps) {
  const router = useRouter()

  const [writeOpen, setWriteOpen] = useState(false)
  const [writeSeq, setWriteSeq] = useState(0)
  const [lightboxState, setLightboxState] =
    useState<SolidMediaLightboxState | null>(null)
  const [submittedReceipt, setSubmittedReceipt] =
    useState<FeedbackSubmissionReceipt | null>(null)

  // Shared lazy auth check: unauthenticated clicks redirect directly to /account/login (zero modal)
  const [authState, setAuthState] = useState<FeedbackAuthState>('idle')
  const [sessionAccountKey, setSessionAccountKey] = useState<string | null>(null)
  const [sessionPrefill, setSessionPrefill] =
    useState<SessionPrefillResult | null>(null)
  const [sessionEpoch, setSessionEpoch] = useState(0)
  const [checkingAuth, setCheckingAuth] = useState(false)
  const [redirecting, setRedirecting] = useState(false)
  const [authProbeError, setAuthProbeError] = useState<{
    message: string
    loginHref: string
  } | null>(null)

  const triggerBusy = checkingAuth || redirecting

  const mountedRef = useRef(true)
  const actionSeqRef = useRef(0)
  const openModalVerifySeqRef = useRef(0)
  const redirectingRef = useRef(false)
  const redirectResetTimerRef = useRef<number | null>(null)
  const staleAfter401Ref = useRef(false)
  const isModalOpenRef = useRef(false)
  isModalOpenRef.current = writeOpen
  const writeTriggerRef = useRef<HTMLButtonElement | null>(null)

  const reviewLifecycleKey = `customer-says:${pageData.currentPage}:${activeRating ?? 'all'}:${activeSort}:${writeSeq}`
  const activeReviewLifecycleRef = useRef(reviewLifecycleKey)
  activeReviewLifecycleRef.current = reviewLifecycleKey

  const loginFallbackPath = buildReviewsHref({
    page: pageData.currentPage,
    rating: activeRating,
    sort: activeSort,
  })

  const clearRedirectLock = useCallback(() => {
    if (redirectResetTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(redirectResetTimerRef.current)
      redirectResetTimerRef.current = null
    }
    redirectingRef.current = false
    setRedirecting(false)
  }, [])

  const stripCurrentIntentUrl = useCallback(() => {
    if (typeof window === 'undefined') return
    const cleaned = stripFeedbackIntentParamsFromUrl(window.location.href)
    if (cleaned) {
      window.history.replaceState(window.history.state, '', cleaned)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const handleRelease = () => {
      clearRedirectLock()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pageshow', handleRelease)
      window.addEventListener('popstate', handleRelease)
    }
    return () => {
      mountedRef.current = false
      if (typeof window !== 'undefined') {
        window.removeEventListener('pageshow', handleRelease)
        window.removeEventListener('popstate', handleRelease)
      }
      if (redirectResetTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(redirectResetTimerRef.current)
        redirectResetTimerRef.current = null
      }
      redirectingRef.current = false
    }
  }, [clearRedirectLock])

  const redirectToLoginForReview = useCallback(() => {
    if (redirectingRef.current) return
    redirectingRef.current = true
    setRedirecting(true)
    if (typeof window !== 'undefined') {
      if (redirectResetTimerRef.current !== null) {
        window.clearTimeout(redirectResetTimerRef.current)
      }
      redirectResetTimerRef.current = window.setTimeout(() => {
        redirectResetTimerRef.current = null
        redirectingRef.current = false
        if (mountedRef.current) {
          setRedirecting(false)
        }
      }, REDIRECT_LOCK_FALLBACK_MS)
    }
    const loginHref = buildFeedbackLoginHref(loginFallbackPath, {
      type: 'review',
    })
    try {
      navigateRespectingPrivacyBoundary(loginHref, (href) => router.push(href))
    } catch {
      clearRedirectLock()
    }
  }, [clearRedirectLock, loginFallbackPath, router])

  const openAuthenticatedReviewModal = useCallback(
    (accountKey: string | null, prefill: SessionPrefillResult | null) => {
      clearRedirectLock()
      staleAfter401Ref.current = false
      setSessionAccountKey(accountKey)
      setSessionPrefill(prefill)
      setAuthState('authenticated')
      setSubmittedReceipt(null)
      setAuthProbeError(null)
      setWriteSeq((prev) => prev + 1)
      setWriteOpen(true)
    },
    [clearRedirectLock]
  )

  const reverifyOpenModalSession = useCallback((force = true) => {
    const verifySeq = ++openModalVerifySeqRef.current
    setAuthState('loading')
    void probeFeedbackSession({ force }).then((result) => {
      if (!mountedRef.current || openModalVerifySeqRef.current !== verifySeq) return
      if (result.status === 'stale') return
      staleAfter401Ref.current = false
      if (result.status === 'authenticated') {
        setSessionAccountKey(result.accountKey)
        setSessionPrefill(result.prefill)
        setAuthState('authenticated')
      } else if (result.status === 'unauthenticated') {
        setSessionAccountKey(null)
        setSessionPrefill(null)
        setAuthState('unauthenticated')
      } else {
        setSessionAccountKey(null)
        setSessionPrefill(null)
        setAuthState('error')
      }
    })
  }, [])

  const handleSessionExpired = useCallback(() => {
    openModalVerifySeqRef.current += 1
    actionSeqRef.current += 1
    invalidateFeedbackSessionCache()
    staleAfter401Ref.current = true
    setSessionAccountKey(null)
    setSessionPrefill(null)
  }, [])

  useEffect(() => {
    return subscribeSessionChangesWithCache(() => {
      openModalVerifySeqRef.current += 1
      actionSeqRef.current += 1
      clearRedirectLock()
      staleAfter401Ref.current = false
      setCheckingAuth(false)
      setAuthProbeError(null)
      setSessionAccountKey(null)
      setSessionPrefill(null)
      setSessionEpoch((prev) => prev + 1)
      if (isModalOpenRef.current) {
        reverifyOpenModalSession(true)
      } else {
        setAuthState('idle')
      }
    })
  }, [clearRedirectLock, reverifyOpenModalSession])

  useEffect(() => {
    if (writeOpen && authState === 'idle') {
      reverifyOpenModalSession(true)
    }
  }, [writeOpen, authState, reverifyOpenModalSession])

  // Auto-open Write a Review modal after returning from `/account/login?next=/customer-says?...&open=review`
  useEffect(() => {
    if (typeof window === 'undefined') return
    const parsed = parseFeedbackReturnIntent(window.location.search, 'customer-says')
    if (!parsed.hasIntentParams) return

    const capturedPathname = window.location.pathname
    const initialParams = new URLSearchParams(window.location.search)
    const capturedOpen = initialParams.get('open')
    const capturedReplyTo = initialParams.get('replyTo')

    const stripCapturedIntentIfMatching = () => {
      if (typeof window === 'undefined') return
      if (window.location.pathname !== capturedPathname) return
      const currentParams = new URLSearchParams(window.location.search)
      if (
        currentParams.get('open') !== capturedOpen ||
        currentParams.get('replyTo') !== capturedReplyTo
      ) {
        return
      }
      const cleaned = stripFeedbackIntentParamsFromUrl(window.location.href)
      if (cleaned) {
        window.history.replaceState(window.history.state, '', cleaned)
      }
    }

    if (!parsed.intent) {
      stripCapturedIntentIfMatching()
      return
    }

    const intentSeq = ++actionSeqRef.current
    let cancelled = false
    void probeFeedbackSession().then((result) => {
      if (cancelled || !mountedRef.current) return
      if (result.status === 'stale') {
        stripCapturedIntentIfMatching()
        return
      }
      stripCapturedIntentIfMatching()
      if (actionSeqRef.current !== intentSeq) return
      if (result.status === 'authenticated') {
        openAuthenticatedReviewModal(result.accountKey, result.prefill)
      }
    })

    return () => {
      cancelled = true
    }
  }, [loginFallbackPath, openAuthenticatedReviewModal])

  const openWriteReviewModal = () => {
    if (checkingAuth || redirectingRef.current) return
    const actionSeq = ++actionSeqRef.current
    stripCurrentIntentUrl()
    setAuthProbeError(null)

    const cached = readFeedbackSessionSnapshot()
    if (cached.status === 'unauthenticated') {
      redirectToLoginForReview()
      return
    }
    if (cached.status === 'authenticated') {
      openAuthenticatedReviewModal(cached.accountKey, cached.prefill)
      return
    }

    setCheckingAuth(true)
    void probeFeedbackSession()
      .then((result) => {
        if (!mountedRef.current || actionSeqRef.current !== actionSeq) return
        if (result.status === 'authenticated') {
          openAuthenticatedReviewModal(result.accountKey, result.prefill)
        } else if (result.status === 'unauthenticated') {
          redirectToLoginForReview()
        } else if (result.status === 'error') {
          setAuthProbeError({
            message:
              'Unable to verify your sign-in status right now. Please try again, or sign in to continue.',
            loginHref: buildFeedbackLoginHref(loginFallbackPath, {
              type: 'review',
            }),
          })
        }
      })
      .finally(() => {
        if (mountedRef.current && actionSeqRef.current === actionSeq) {
          setCheckingAuth(false)
        }
      })
  }

  const openReviewLightbox = (review: PublicStoreReview, startIndex: number) => {
    if (review.media.length === 0) return
    setLightboxState({
      items: review.media,
      index: startIndex,
      authorName: review.reviewerName,
      dateLabel: formatReviewDate(review.reviewDate),
      rating: review.rating,
      title: resolveReviewDisplayTitle(review.title, review.reviewerName),
      content: review.content,
      badgeLabel: 'Verified 365D4U Store Review',
    })
  }

  return (
    <div className="space-y-8">
      {/* Honest post-submission confirmation banner (shown after closing modal) */}
      {!writeOpen && submittedReceipt ? (
        <div
          role="status"
          data-feedback-moderation-receipt={submittedReceipt.status}
          className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] px-4 py-3.5 text-[13.5px] text-[#0B0B0B] flex items-start justify-between gap-3"
        >
          <span className="inline-flex items-start gap-2.5">
            <Check className="h-4 w-4 shrink-0 mt-0.5 text-[#0B0B0B]" strokeWidth={2} />
            <span>
              <strong className="font-semibold">{submittedReceipt.title}</strong>
              {' — '}
              <span className="text-[#404040]">{submittedReceipt.notice}</span>
            </span>
          </span>
          <button
            type="button"
            onClick={() => setSubmittedReceipt(null)}
            aria-label="Dismiss notice"
            className="text-[#0B0B0B] hover:opacity-75 cursor-pointer bg-transparent border-0 p-1 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {!writeOpen && authProbeError ? (
        <div
          role="alert"
          data-feedback-auth-probe-error="true"
          className="rounded-xl border border-[#0B0B0B] bg-[#F6F6F6] px-4 py-3.5 text-[13px] text-[#0B0B0B] flex flex-wrap items-center justify-between gap-3"
        >
          <span className="font-medium">{authProbeError.message}</span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={openWriteReviewModal}
              data-feedback-auth-probe-retry="true"
              className="rounded-full bg-[#0B0B0B] px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-[#262626] transition-colors cursor-pointer"
            >
              Try Again
            </button>
            <Link
              href={authProbeError.loginHref}
              prefetch={false}
              data-feedback-auth-probe-login="true"
              className="rounded-full border border-[#0B0B0B] bg-white px-3.5 py-1.5 text-[12px] font-medium text-[#0B0B0B] no-underline hover:bg-[#F0F0F0] transition-colors"
            >
              Sign In
            </Link>
            <button
              type="button"
              onClick={() => setAuthProbeError(null)}
              aria-label="Dismiss sign-in status error"
              className="text-[#0B0B0B] hover:opacity-75 cursor-pointer bg-transparent border-0 p-1"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : null}

      {/* Filter Pills + Sort + Write Review CTA */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-y border-[#e5e5e5] py-4">
        <div className="flex flex-wrap items-center gap-2">
          {[null, 5, 4, 3, 2, 1].map((star) => {
            const active = activeRating === star
            return (
              <Link
                key={star === null ? 'all' : String(star)}
                href={buildReviewsHref({
                  rating: star,
                  sort: activeSort,
                })}
                prefetch={false}
                className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium no-underline border transition-colors ${
                  active
                    ? 'bg-[#0B0B0B] text-white border-[#0B0B0B]'
                    : 'bg-white text-[#333333] border-[#e5e5e5] hover:border-[#0B0B0B]'
                }`}
              >
                {star === null ? 'All Ratings' : `${star} ★`}
              </Link>
            )
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <select
              aria-label="Sort reviews"
              value={activeSort}
              onChange={(e) =>
                router.push(
                  buildReviewsHref({
                    rating: activeRating,
                    sort: e.target.value,
                  })
                )
              }
              className="appearance-none rounded-full border border-[#d4d4d4] bg-white pl-3.5 pr-9 py-2 text-[13px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] focus:border-[#0B0B0B] focus:outline-none cursor-pointer"
            >
              <option value="date_desc">Newest</option>
              <option value="rating_desc">Highest Rated</option>
              <option value="rating_asc">Lowest Rated</option>
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#555555]"
              strokeWidth={1.75}
            />
          </div>

          <button
            ref={writeTriggerRef}
            type="button"
            disabled={triggerBusy}
            aria-busy={triggerBusy}
            onClick={openWriteReviewModal}
            data-customer-says-write-review-trigger="true"
            data-feedback-auth-checking={checkingAuth ? 'true' : undefined}
            className="inline-flex items-center gap-2 rounded-full bg-[#0B0B0B] px-5 py-2 text-[13.5px] font-medium text-white hover:bg-[#262626] disabled:opacity-70 disabled:cursor-wait transition-colors cursor-pointer"
          >
            {triggerBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
            ) : (
              <PenLine className="h-3.5 w-3.5" strokeWidth={1.8} />
            )}
            <span>Write a Review</span>
          </button>
        </div>
      </div>

      {/* Reviews Grid */}
      {pageData.reviews.length > 0 ? (
        <div
          data-customer-says-reviews-grid="true"
          className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5"
        >
          {pageData.reviews.map((review) => {
            const dateLabel = formatReviewDate(review.reviewDate)
            return (
              <article
                key={review.id}
                data-customer-says-review-card="true"
                className="flex flex-col rounded-[14px] border border-[#e5e5e5] bg-white p-5 shadow-[0_2px_12px_rgba(0,0,0,0.04)] transition-shadow hover:shadow-[0_6px_24px_rgba(0,0,0,0.08)]"
              >
                {review.media.length > 0 ? (
                  <div
                    className={`mb-4 grid gap-2 ${
                      review.media.length === 1 ? 'grid-cols-1' : 'grid-cols-2'
                    }`}
                  >
                    {review.media.slice(0, 4).map((m, idx) => (
                      <button
                        key={`${review.id}-m-${idx}`}
                        type="button"
                        data-testid="review-media-trigger"
                        onClick={() => openReviewLightbox(review, idx)}
                        aria-label={`Inspect review media by ${review.reviewerName}`}
                        className="relative aspect-square w-full overflow-hidden rounded-[10px] bg-[#f6f6f6] border-0 p-0 cursor-pointer block"
                      >
                        {m.type === 'video' ? (
                          <>
                            <video
                              src={m.url}
                              poster={m.previewUrl || undefined}
                              muted
                              playsInline
                              preload="metadata"
                              className="h-full w-full object-cover block bg-black"
                            />
                            <span className="absolute inset-0 flex items-center justify-center bg-black/30 text-white">
                              <Play className="h-6 w-6 fill-white" />
                            </span>
                          </>
                        ) : (
                          <SafeMediaImage
                            src={m.url}
                            alt={`Verified customer review photo by ${review.reviewerName}`}
                            className="h-full w-full object-cover block transition-transform duration-200 hover:scale-[1.03]"
                          />
                        )}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <GoldStars rating={review.rating} />
                  {dateLabel ? (
                    <span className="text-[11.5px] text-[#8c8c8c] tabular-nums">
                      {dateLabel}
                    </span>
                  ) : null}
                </div>

                {review.title ? (
                  <h3 className="m-0 mb-1.5 text-[15px] font-semibold text-[#0B0B0B] leading-[1.35]">
                    {review.title}
                  </h3>
                ) : null}

                <p className="m-0 mb-4 flex-1 text-[14px] leading-[1.65] text-[#404040] whitespace-pre-line">
                  {review.content}
                </p>

                <div className="mt-auto border-t border-[#f0f0f0] pt-3 flex items-center justify-between gap-2">
                  <span className="text-[13.5px] font-semibold text-[#0B0B0B] truncate">
                    {review.reviewerName}
                  </span>
                  <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#737373]">
                    365D4U Client
                  </span>
                </div>
              </article>
            )
          })}
        </div>
      ) : (
        <div className="rounded-[16px] border border-[#e5e5e5] bg-[#f6f6f6] px-6 py-14 text-center space-y-3">
          <h2 className="m-0 text-[18px] font-semibold text-[#0B0B0B]">
            No reviews match this filter yet
          </h2>
          <p className="m-0 text-[14px] text-[#595959]">
            Try viewing all ratings or be the first to share your experience.
          </p>
          <div className="pt-2">
            <Link
              href="/customer-says"
              prefetch={false}
              className="rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white no-underline hover:bg-[#262626]"
            >
              Show All Reviews
            </Link>
          </div>
        </div>
      )}

      {/* Pagination */}
      {pageData.maxPages > 1 ? (
        <nav
          aria-label="Reviews pagination"
          className="pt-6 border-t border-[#e5e5e5] flex items-center justify-between gap-4"
        >
          {pageData.currentPage > 1 ? (
            <Link
              href={buildReviewsHref({
                page: pageData.currentPage - 1,
                rating: activeRating,
                sort: activeSort,
              })}
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#d4d4d4] bg-white px-4 py-2 text-[13px] font-medium text-[#0B0B0B] no-underline hover:border-[#0B0B0B]"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Previous</span>
            </Link>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#eeeeee] bg-[#fafafa] px-4 py-2 text-[13px] font-medium text-[#a3a3a3]">
              <ChevronLeft className="h-4 w-4" />
              <span>Previous</span>
            </span>
          )}

          <span className="text-[13px] text-[#595959] tabular-nums">
            Page {pageData.currentPage} of {pageData.maxPages}
          </span>

          {pageData.currentPage < pageData.maxPages ? (
            <Link
              href={buildReviewsHref({
                page: pageData.currentPage + 1,
                rating: activeRating,
                sort: activeSort,
              })}
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#d4d4d4] bg-white px-4 py-2 text-[13px] font-medium text-[#0B0B0B] no-underline hover:border-[#0B0B0B]"
            >
              <span>Next</span>
              <ChevronRight className="h-4 w-4" />
            </Link>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#eeeeee] bg-[#fafafa] px-4 py-2 text-[13px] font-medium text-[#a3a3a3]">
              <span>Next</span>
              <ChevronRight className="h-4 w-4" />
            </span>
          )}
        </nav>
      ) : null}

      {/* Solid-Surface Review Media Lightbox (zero blur) */}
      <SolidMediaLightbox
        state={lightboxState}
        onClose={() => setLightboxState(null)}
        onIndexChange={(nextIndex) =>
          setLightboxState((prev) =>
            prev ? { ...prev, index: nextIndex } : null
          )
        }
      />

      {/* Solid-Surface Authenticated Write a Store Review Modal (zero blur) */}
      <WriteStoreReviewModal
        open={writeOpen}
        onOpenChange={(open) => {
          setWriteOpen(open)
          if (!open) {
            setWriteSeq((prev) => prev + 1)
            if (staleAfter401Ref.current) {
              staleAfter401Ref.current = false
              invalidateFeedbackSessionCache()
              setAuthState('idle')
            }
          }
        }}
        lifecycleKey={reviewLifecycleKey}
        sessionEpoch={sessionEpoch}
        authState={authState}
        accountKey={sessionAccountKey}
        onRetryAuth={() => reverifyOpenModalSession(true)}
        onSessionExpired={handleSessionExpired}
        loginFallbackPath={loginFallbackPath}
        prefill={sessionPrefill}
        returnFocusRef={writeTriggerRef}
        onSubmitted={(receipt, submittedKey) => {
          if (activeReviewLifecycleRef.current !== submittedKey) return
          setSubmittedReceipt(receipt)
          if (receipt.status === 'approved' && !receipt.requiresApproval) {
            setWriteOpen(false)
            setWriteSeq((prev) => prev + 1)
            router.refresh()
          }
        }}
      />
    </div>
  )
}
