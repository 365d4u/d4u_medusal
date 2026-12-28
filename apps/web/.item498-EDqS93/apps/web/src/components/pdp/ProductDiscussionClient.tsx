'use client'

import { DeferredVideo } from '@/components/storefront/DeferredVideo'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowRight,
  Check,
  Loader2,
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
import type {
  ProductDiscussionComment,
  ProductDiscussionPage,
  PublicMediaAttachment,
  PublicReviewsPage,
  PublicStoreReview,
} from '@/lib/catalog-api'
import {
  formatReviewMetaLine,
  resolveReviewDisplayTitle,
} from '@/lib/customer-says'
import {
  invalidateFeedbackSessionCache,
  probeFeedbackSession,
  readFeedbackSessionSnapshot,
  subscribeSessionChangesWithCache,
} from '@/lib/feedback-auth-session'
import {
  buildFeedbackLoginHref,
  computeStoreReviewSummary,
  consumePendingPdpInteractionIntent,
  DEFAULT_PDP_CURATED_REVIEW_LIMIT,
  findDiscussionCommentById,
  formatStoreReviewsTabCount,
  parseFeedbackReturnIntent,
  PDP_INTERACTION_TAB_EVENT,
  resolveInitialPdpInteractionTab,
  selectCuratedStoreReviews,
  stripFeedbackIntentParamsFromUrl,
  type FeedbackAuthState,
  type FeedbackReturnIntent,
  type FeedbackSubmissionReceipt,
  type PdpInteractionTab,
  type PdpReviewMediaFilter,
  type SessionPrefillResult,
  type StoreReviewSummaryMetrics,
} from '@/lib/pdp-reviews-qa'
import { navigateRespectingPrivacyBoundary, trackProductInteraction } from '@/lib/tracking'

export interface StoreReviewsPreviewPayload {
  summary: StoreReviewSummaryMetrics
  allReviews: PublicStoreReview[]
  mediaReviews: PublicStoreReview[]
}

export interface ProductDiscussionClientProps {
  productId: string
  productHandle: string
  initialPage: ProductDiscussionPage
  loadError?: boolean
  initialStoreReviewsPreview?: StoreReviewsPreviewPayload
  initialStoreReviews?: PublicReviewsPage
  storeReviewsLoadError?: boolean
}

type ActivePdpFeedbackModal =
  | { kind: 'none' }
  | { kind: 'review' }
  | { kind: 'qa'; replyTarget: { id: string; name: string } | null }

const REDIRECT_LOCK_FALLBACK_MS = 4_000

const EMPTY_STORE_REVIEWS: PublicReviewsPage = {
  reviews: [],
  total: 0,
  currentPage: 1,
  maxPages: 0,
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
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
            <DeferredVideo
              src={media.url}
              muted
              playsInline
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
  initialStoreReviewsPreview,
  initialStoreReviews = EMPTY_STORE_REVIEWS,
  storeReviewsLoadError = false,
}: ProductDiscussionClientProps) {
  const router = useRouter()

  // Initial render MUST strictly match SSR props (never read window/pending intent during render)
  const [activeTab, setActiveTab] = useState<PdpInteractionTab>(() =>
    resolveInitialPdpInteractionTab({
      discussionPage: initialPage.currentPage,
    })
  )
  const previousTab = useRef({ productId, activeTab })
  useEffect(() => {
    if (previousTab.current.productId === productId && previousTab.current.activeTab !== activeTab) {
      trackProductInteraction({ event: 'pdp_tab_switch', action: activeTab })
    }
    previousTab.current = { productId, activeTab }
  }, [productId, activeTab])
  const [mediaFilter, setMediaFilter] = useState<PdpReviewMediaFilter>('all')

  // Single mutually exclusive modal state: at most one form dialog can ever be open
  const [activeModal, setActiveModal] = useState<ActivePdpFeedbackModal>({
    kind: 'none',
  })
  const [qaModalSeq, setQaModalSeq] = useState(0)
  const [writeReviewSeq, setWriteReviewSeq] = useState(0)

  const qaModalOpen = activeModal.kind === 'qa'
  const writeReviewOpen = activeModal.kind === 'review'
  const replyTarget = activeModal.kind === 'qa' ? activeModal.replyTarget : null

  const [lightboxState, setLightboxState] =
    useState<SolidMediaLightboxState | null>(null)

  // Honest post-submission confirmation receipts
  const [qaSuccessReceipt, setQaSuccessReceipt] =
    useState<FeedbackSubmissionReceipt | null>(null)
  const [reviewSuccessReceipt, setReviewSuccessReceipt] =
    useState<FeedbackSubmissionReceipt | null>(null)

  // Shared lazy auth check: unauthenticated clicks redirect directly to /account/login (zero modal)
  const [authState, setAuthState] = useState<FeedbackAuthState>('idle')
  const [sessionAccountKey, setSessionAccountKey] = useState<string | null>(null)
  const [sessionPrefill, setSessionPrefill] =
    useState<SessionPrefillResult | null>(null)
  const [sessionEpoch, setSessionEpoch] = useState(0)
  const [checkingTrigger, setCheckingTrigger] = useState<string | null>(null)
  const [redirectingTrigger, setRedirectingTrigger] = useState<string | null>(
    null
  )
  const [authProbeError, setAuthProbeError] = useState<{
    tab: PdpInteractionTab
    message: string
    loginHref: string
    retry: () => void
  } | null>(null)

  const busyTrigger = checkingTrigger ?? redirectingTrigger

  const mountedRef = useRef(true)
  const actionSeqRef = useRef(0)
  const openModalVerifySeqRef = useRef(0)
  const redirectingRef = useRef(false)
  const redirectResetTimerRef = useRef<number | null>(null)
  const staleAfter401Ref = useRef(false)
  const isModalOpenRef = useRef(false)
  isModalOpenRef.current = qaModalOpen || writeReviewOpen
  const threadsRef = useRef(initialPage.threads)
  threadsRef.current = initialPage.threads

  const sectionRef = useRef<HTMLElement | null>(null)
  const reviewsTabRef = useRef<HTMLButtonElement | null>(null)
  const qaTabRef = useRef<HTMLButtonElement | null>(null)
  const qaTriggerRef = useRef<HTMLElement | null>(null)
  const reviewTriggerRef = useRef<HTMLElement | null>(null)

  const prevProductIdRef = useRef(productId)
  const prevDiscussionPageRef = useRef(initialPage.currentPage)

  const qaLifecycleKey = `${productId}:${initialPage.currentPage}:${replyTarget?.id ?? 'root'}:${qaModalSeq}`
  const reviewLifecycleKey = `${productId}:${initialPage.currentPage}:${writeReviewSeq}`
  const activeQaLifecycleRef = useRef(qaLifecycleKey)
  const activeReviewLifecycleRef = useRef(reviewLifecycleKey)
  activeQaLifecycleRef.current = qaLifecycleKey
  activeReviewLifecycleRef.current = reviewLifecycleKey

  const loginFallbackPath =
    initialPage.currentPage > 1
      ? `/product/${encodeURIComponent(productHandle)}?discussion_page=${initialPage.currentPage}`
      : `/product/${encodeURIComponent(productHandle)}`

  const clearRedirectLock = useCallback(() => {
    if (redirectResetTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(redirectResetTimerRef.current)
      redirectResetTimerRef.current = null
    }
    redirectingRef.current = false
    setRedirectingTrigger(null)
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
    const handlePageShow = () => {
      clearRedirectLock()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pageshow', handlePageShow)
    }
    return () => {
      mountedRef.current = false
      if (typeof window !== 'undefined') {
        window.removeEventListener('pageshow', handlePageShow)
      }
      if (redirectResetTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(redirectResetTimerRef.current)
        redirectResetTimerRef.current = null
      }
      redirectingRef.current = false
    }
  }, [clearRedirectLock])

  const scrollSectionIntoView = useCallback((focusTab?: PdpInteractionTab) => {
    const section =
      sectionRef.current ?? document.getElementById('questions-discussion')
    if (section && typeof section.scrollIntoView === 'function') {
      section.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      })
    }
    if (focusTab && typeof window !== 'undefined') {
      window.setTimeout(() => {
        const targetBtn =
          focusTab === 'qa' ? qaTabRef.current : reviewsTabRef.current
        targetBtn?.focus({ preventScroll: true })
      }, 220)
    }
  }, [])

  const redirectToLoginForIntent = useCallback(
    (intent: FeedbackReturnIntent, triggerKey: string) => {
      if (redirectingRef.current) return
      redirectingRef.current = true
      setRedirectingTrigger(triggerKey)
      if (typeof window !== 'undefined') {
        if (redirectResetTimerRef.current !== null) {
          window.clearTimeout(redirectResetTimerRef.current)
        }
        redirectResetTimerRef.current = window.setTimeout(() => {
          redirectResetTimerRef.current = null
          redirectingRef.current = false
          if (mountedRef.current) {
            setRedirectingTrigger(null)
          }
        }, REDIRECT_LOCK_FALLBACK_MS)
      }
      const loginHref = buildFeedbackLoginHref(loginFallbackPath, intent)
      try {
        navigateRespectingPrivacyBoundary(loginHref, (href) => router.push(href))
      } catch {
        clearRedirectLock()
      }
    },
    [clearRedirectLock, loginFallbackPath, router]
  )

  const openAuthenticatedAskQuestionModal = useCallback(
    (
      target: { id: string; name: string } | null,
      accountKey: string | null,
      prefill: SessionPrefillResult | null
    ) => {
      clearRedirectLock()
      staleAfter401Ref.current = false
      setSessionAccountKey(accountKey)
      setSessionPrefill(prefill)
      setAuthState('authenticated')
      setQaSuccessReceipt(null)
      setAuthProbeError(null)
      setQaModalSeq((prev) => prev + 1)
      setActiveModal({ kind: 'qa', replyTarget: target })
    },
    [clearRedirectLock]
  )

  const openAuthenticatedWriteReviewModal = useCallback(
    (accountKey: string | null, prefill: SessionPrefillResult | null) => {
      clearRedirectLock()
      staleAfter401Ref.current = false
      setSessionAccountKey(accountKey)
      setSessionPrefill(prefill)
      setAuthState('authenticated')
      setReviewSuccessReceipt(null)
      setAuthProbeError(null)
      setWriteReviewSeq((prev) => prev + 1)
      setActiveModal({ kind: 'review' })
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

  // Subscribe to global account session changes (login / logout / switch across tabs)
  useEffect(() => {
    return subscribeSessionChangesWithCache(() => {
      openModalVerifySeqRef.current += 1
      actionSeqRef.current += 1
      clearRedirectLock()
      staleAfter401Ref.current = false
      setCheckingTrigger(null)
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

  // Guarantee an open modal never stalls in idle state without an active session verification
  useEffect(() => {
    if ((qaModalOpen || writeReviewOpen) && authState === 'idle') {
      reverifyOpenModalSession(true)
    }
  }, [qaModalOpen, writeReviewOpen, authState, reverifyOpenModalSession])

  // Auto-open review / Q&A / reply modal when returning from `/account/login?next=/product/<handle>?open=...`
  useEffect(() => {
    if (typeof window === 'undefined') return
    const parsed = parseFeedbackReturnIntent(window.location.search, 'pdp')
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

    const intent = parsed.intent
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
      if (result.status !== 'authenticated') return

      if (intent.type === 'review') {
        setActiveTab('reviews')
        openAuthenticatedWriteReviewModal(result.accountKey, result.prefill)
      } else if (intent.type === 'question') {
        setActiveTab('qa')
        scrollSectionIntoView()
        openAuthenticatedAskQuestionModal(null, result.accountKey, result.prefill)
      } else {
        setActiveTab('qa')
        scrollSectionIntoView()
        const target = findDiscussionCommentById(threadsRef.current, intent.replyTo)
        openAuthenticatedAskQuestionModal(target, result.accountKey, result.prefill)
      }
    })

    return () => {
      cancelled = true
    }
  }, [
    productId,
    initialPage.currentPage,
    openAuthenticatedAskQuestionModal,
    openAuthenticatedWriteReviewModal,
    scrollSectionIntoView,
  ])

  // Reset both Q&A and Store Review modals/drafts/in-flight requests when product or Q&A page changes
  useEffect(() => {
    const productChanged = prevProductIdRef.current !== productId
    const pageChanged = prevDiscussionPageRef.current !== initialPage.currentPage
    if (!productChanged && !pageChanged) return

    prevProductIdRef.current = productId
    prevDiscussionPageRef.current = initialPage.currentPage

    actionSeqRef.current += 1
    clearRedirectLock()
    setCheckingTrigger(null)
    setAuthProbeError(null)
    setActiveModal({ kind: 'none' })
    setQaModalSeq((prev) => prev + 1)
    setWriteReviewSeq((prev) => prev + 1)
    setQaSuccessReceipt(null)
    setReviewSuccessReceipt(null)
    setLightboxState(null)

    if (productChanged) {
      setActiveTab(
        resolveInitialPdpInteractionTab({
          discussionPage: initialPage.currentPage,
          hash: typeof window !== 'undefined' ? window.location.hash : null,
        })
      )
      if (initialPage.currentPage > 1) {
        scrollSectionIntoView('qa')
      }
    } else if (pageChanged) {
      setActiveTab('qa')
      scrollSectionIntoView('qa')
    }
  }, [productId, initialPage.currentPage, clearRedirectLock, scrollSectionIntoView])

  const initialDiscussionPageRef = useRef(initialPage.currentPage)

  // Honor pending streaming anchor intent, URL hash, pagination entry, popstate, and live top-anchor clicks
  useEffect(() => {
    if (typeof window === 'undefined') return

    const pending = consumePendingPdpInteractionIntent()
    if (pending) {
      setActiveTab(pending.tab)
      if (pending.shouldScroll) {
        scrollSectionIntoView(pending.tab)
      }
    } else if (
      window.location.hash.toLowerCase() === '#questions-discussion' ||
      initialDiscussionPageRef.current > 1
    ) {
      setActiveTab('qa')
      scrollSectionIntoView('qa')
    }

    const syncFromLocation = () => {
      const hashMatch =
        window.location.hash.toLowerCase() === '#questions-discussion'
      const params = new URLSearchParams(window.location.search)
      const discPageRaw = params.get('discussion_page')
      const discPage =
        discPageRaw && /^\d+$/.test(discPageRaw)
          ? Number.parseInt(discPageRaw, 10)
          : 1
      if (hashMatch || discPage > 1) {
        setActiveTab('qa')
        scrollSectionIntoView('qa')
      }
      return discPage
    }

    const handlePopState = () => {
      clearRedirectLock()
      const discPage = syncFromLocation()
      if (discPage !== prevDiscussionPageRef.current) {
        actionSeqRef.current += 1
        setCheckingTrigger(null)
        setActiveModal({ kind: 'none' })
        setQaModalSeq((prev) => prev + 1)
        setWriteReviewSeq((prev) => prev + 1)
        setQaSuccessReceipt(null)
        setReviewSuccessReceipt(null)
        setLightboxState(null)
      }
    }

    const handleTabEvent = (event: Event) => {
      const custom = event as CustomEvent<{
        tab?: PdpInteractionTab
        shouldScroll?: boolean
      }>
      const requested = custom.detail?.tab
      if (requested === 'qa' || requested === 'reviews') {
        consumePendingPdpInteractionIntent()
        setActiveTab(requested)
        scrollSectionIntoView(requested)
      }
    }

    window.addEventListener('hashchange', syncFromLocation)
    window.addEventListener('popstate', handlePopState)
    window.addEventListener(PDP_INTERACTION_TAB_EVENT, handleTabEvent)
    return () => {
      window.removeEventListener('hashchange', syncFromLocation)
      window.removeEventListener('popstate', handlePopState)
      window.removeEventListener(PDP_INTERACTION_TAB_EVENT, handleTabEvent)
    }
  }, [clearRedirectLock, scrollSectionIntoView])

  const reviewSummary = useMemo(() => {
    if (initialStoreReviewsPreview) {
      return initialStoreReviewsPreview.summary
    }
    return computeStoreReviewSummary(
      initialStoreReviews.reviews,
      initialStoreReviews.total
    )
  }, [
    initialStoreReviewsPreview,
    initialStoreReviews.reviews,
    initialStoreReviews.total,
  ])

  const curatedReviews = useMemo(() => {
    if (initialStoreReviewsPreview) {
      return mediaFilter === 'with_media'
        ? initialStoreReviewsPreview.mediaReviews
        : initialStoreReviewsPreview.allReviews
    }
    return selectCuratedStoreReviews(
      initialStoreReviews.reviews,
      mediaFilter,
      DEFAULT_PDP_CURATED_REVIEW_LIMIT
    )
  }, [initialStoreReviewsPreview, initialStoreReviews.reviews, mediaFilter])

  const reviewsTabCountLabel = !storeReviewsLoadError
    ? formatStoreReviewsTabCount(reviewSummary.totalCount)
    : null

  const openAskQuestionModal = (
    target: { id: string; name: string } | null,
    triggerKey: string,
    triggerEl?: HTMLElement | null
  ) => {
    if (checkingTrigger !== null || redirectingRef.current) return
    const actionSeq = ++actionSeqRef.current
    stripCurrentIntentUrl()
    setAuthProbeError(null)
    qaTriggerRef.current =
      triggerEl ??
      (typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null)

    const intent: FeedbackReturnIntent = target
      ? { type: 'reply', replyTo: target.id }
      : { type: 'question' }

    const cached = readFeedbackSessionSnapshot()
    if (cached.status === 'unauthenticated') {
      redirectToLoginForIntent(intent, triggerKey)
      return
    }
    if (cached.status === 'authenticated') {
      openAuthenticatedAskQuestionModal(target, cached.accountKey, cached.prefill)
      return
    }

    setCheckingTrigger(triggerKey)
    void probeFeedbackSession()
      .then((result) => {
        if (!mountedRef.current || actionSeqRef.current !== actionSeq) return
        if (result.status === 'authenticated') {
          openAuthenticatedAskQuestionModal(
            target,
            result.accountKey,
            result.prefill
          )
        } else if (result.status === 'unauthenticated') {
          redirectToLoginForIntent(intent, triggerKey)
        } else if (result.status === 'error') {
          setAuthProbeError({
            tab: 'qa',
            message:
              'Unable to verify your sign-in status right now. Please try again, or sign in to continue.',
            loginHref: buildFeedbackLoginHref(loginFallbackPath, intent),
            retry: () => openAskQuestionModal(target, triggerKey, triggerEl),
          })
        }
      })
      .finally(() => {
        if (mountedRef.current && actionSeqRef.current === actionSeq) {
          setCheckingTrigger(null)
        }
      })
  }

  const openWriteReviewModal = (
    triggerKey: string,
    triggerEl?: HTMLElement | null
  ) => {
    if (checkingTrigger !== null || redirectingRef.current) return
    const actionSeq = ++actionSeqRef.current
    stripCurrentIntentUrl()
    setAuthProbeError(null)
    reviewTriggerRef.current =
      triggerEl ??
      (typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null)

    const intent: FeedbackReturnIntent = { type: 'review' }

    const cached = readFeedbackSessionSnapshot()
    if (cached.status === 'unauthenticated') {
      redirectToLoginForIntent(intent, triggerKey)
      return
    }
    if (cached.status === 'authenticated') {
      openAuthenticatedWriteReviewModal(cached.accountKey, cached.prefill)
      return
    }

    setCheckingTrigger(triggerKey)
    void probeFeedbackSession()
      .then((result) => {
        if (!mountedRef.current || actionSeqRef.current !== actionSeq) return
        if (result.status === 'authenticated') {
          openAuthenticatedWriteReviewModal(result.accountKey, result.prefill)
        } else if (result.status === 'unauthenticated') {
          redirectToLoginForIntent(intent, triggerKey)
        } else if (result.status === 'error') {
          setAuthProbeError({
            tab: 'reviews',
            message:
              'Unable to verify your sign-in status right now. Please try again, or sign in to continue.',
            loginHref: buildFeedbackLoginHref(loginFallbackPath, intent),
            retry: () => openWriteReviewModal(triggerKey, triggerEl),
          })
        }
      })
      .finally(() => {
        if (mountedRef.current && actionSeqRef.current === actionSeq) {
          setCheckingTrigger(null)
        }
      })
  }

  const openReviewLightbox = (review: PublicStoreReview, startIndex: number) => {
    if (review.media.length === 0) return
    setLightboxState({
      items: review.media,
      index: startIndex,
      authorName: review.reviewerName,
      dateLabel: formatReviewMetaLine(
        formatDateLabel(review.reviewDate),
        review.sourcePlatform
      ),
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
              disabled={busyTrigger !== null}
              aria-busy={busyTrigger === `reply:${comment.id}`}
              onClick={(e) =>
                openAskQuestionModal(
                  {
                    id: comment.id,
                    name: comment.reviewerName,
                  },
                  `reply:${comment.id}`,
                  e.currentTarget
                )
              }
              data-pdp-qa-reply-trigger="true"
              data-pdp-qa-reply-id={comment.id}
              data-feedback-auth-checking={
                checkingTrigger === `reply:${comment.id}` ? 'true' : undefined
              }
              className="inline-flex items-center gap-1 rounded-full border border-[#E5E2DC] bg-white px-3 py-1 text-[12px] font-medium text-[#4A4A4A] hover:border-[#0B0B0B] hover:text-[#0B0B0B] disabled:opacity-60 disabled:cursor-wait transition-colors cursor-pointer"
            >
              {busyTrigger === `reply:${comment.id}` ? (
                <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.8} />
              ) : (
                <Reply className="h-3 w-3" strokeWidth={1.8} />
              )}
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

  const summaryDenominatorText = useMemo(() => {
    if (storeReviewsLoadError) {
      return 'Store-wide review metrics are temporarily unavailable'
    }
    if (
      reviewSummary.averageRating !== null &&
      reviewSummary.ratedSampleCount > 0
    ) {
      const sampleLabel = `${reviewSummary.ratedSampleCount.toLocaleString('en-US')} recent rated ${reviewSummary.ratedSampleCount === 1 ? 'review' : 'reviews'}`
      if (reviewSummary.totalCount > reviewSummary.ratedSampleCount) {
        return `Based on ${sampleLabel} · ${reviewSummary.totalCount.toLocaleString('en-US')} total store reviews`
      }
      return `Based on ${sampleLabel}`
    }
    if (reviewSummary.totalCount > 0) {
      return `${reviewSummary.totalCount.toLocaleString('en-US')} verified ${reviewSummary.totalCount === 1 ? 'store review' : 'store reviews'}`
    }
    return 'Authentic feedback from verified 365D4U collectors'
  }, [
    storeReviewsLoadError,
    reviewSummary.averageRating,
    reviewSummary.ratedSampleCount,
    reviewSummary.totalCount,
  ])

  return (
    <section
      ref={sectionRef}
      id="questions-discussion"
      aria-labelledby="pdp-reviews-qa-heading"
      data-pdp-reviews-qa-section="true"
      className="mt-16 border-t border-[#E5E2DC] pt-12 space-y-7 scroll-mt-[calc(var(--d4u-header-height,158px)+20px)]"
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
              disabled={busyTrigger !== null}
              aria-busy={busyTrigger === 'qa-header'}
              onClick={(e) =>
                openAskQuestionModal(null, 'qa-header', e.currentTarget)
              }
              data-pdp-ask-question-trigger="true"
              data-feedback-auth-checking={
                checkingTrigger === 'qa-header' ? 'true' : undefined
              }
              className="inline-flex items-center justify-center gap-2 self-start sm:self-auto rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#262626] disabled:opacity-70 disabled:cursor-wait transition-colors cursor-pointer shrink-0"
            >
              {busyTrigger === 'qa-header' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
              ) : (
                <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.8} />
              )}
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
            {!loadError ? (
              <span className="ml-1.5 text-[13px] font-medium text-[#737373] tabular-nums">
                ({initialPage.total})
              </span>
            ) : null}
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
              {!storeReviewsLoadError && reviewSummary.averageRating !== null ? (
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
                {!storeReviewsLoadError &&
                reviewSummary.averageRating !== null ? (
                  <ObsidianStars
                    rating={reviewSummary.starCount}
                    sizeClass="h-4 w-4"
                  />
                ) : null}
                <p className="m-0 text-[13.5px] font-semibold text-[#0B0B0B]">
                  Verified 365D4U Store Reviews
                </p>
                <p
                  data-pdp-store-rating-denominator="true"
                  className="m-0 text-[12.5px] text-[#595959] tabular-nums"
                >
                  {summaryDenominatorText}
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
                disabled={busyTrigger !== null}
                aria-busy={busyTrigger === 'review-summary'}
                onClick={(e) =>
                  openWriteReviewModal('review-summary', e.currentTarget)
                }
                data-pdp-write-review-trigger="true"
                data-feedback-auth-checking={
                  checkingTrigger === 'review-summary' ? 'true' : undefined
                }
                className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#0B0B0B] px-5 py-2 text-[13px] font-medium text-white hover:bg-[#262626] disabled:opacity-70 disabled:cursor-wait transition-colors cursor-pointer whitespace-nowrap"
              >
                {busyTrigger === 'review-summary' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
                ) : (
                  <PenLine className="h-3.5 w-3.5" strokeWidth={1.8} />
                )}
                <span>Write a Review</span>
              </button>
            </div>
          </div>

          {!writeReviewOpen && authProbeError?.tab === 'reviews' ? (
            <div
              role="alert"
              data-feedback-auth-probe-error="true"
              className="rounded-xl border border-[#0B0B0B] bg-[#F6F6F6] px-4 py-3.5 text-[13px] text-[#0B0B0B] flex flex-wrap items-center justify-between gap-3"
            >
              <span className="font-medium">{authProbeError.message}</span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={authProbeError.retry}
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

          {!writeReviewOpen && reviewSuccessReceipt ? (
            <div
              role="status"
              data-feedback-moderation-receipt={reviewSuccessReceipt.status}
              className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] px-4 py-3.5 text-[13.5px] text-[#0B0B0B] flex items-start justify-between gap-3"
            >
              <span className="inline-flex items-start gap-2.5">
                <Check className="h-4 w-4 shrink-0 mt-0.5 text-[#0B0B0B]" strokeWidth={2} />
                <span>
                  <strong className="font-semibold">{reviewSuccessReceipt.title}</strong>
                  {' — '}
                  <span className="text-[#404040]">{reviewSuccessReceipt.notice}</span>
                </span>
              </span>
              <button
                type="button"
                onClick={() => setReviewSuccessReceipt(null)}
                aria-label="Dismiss review notice"
                className="text-[#0B0B0B] hover:opacity-75 cursor-pointer bg-transparent border-0 p-1 shrink-0"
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
                  disabled={busyTrigger !== null}
                  aria-busy={busyTrigger === 'review-degraded'}
                  onClick={(e) =>
                    openWriteReviewModal('review-degraded', e.currentTarget)
                  }
                  data-feedback-auth-checking={
                    checkingTrigger === 'review-degraded' ? 'true' : undefined
                  }
                  className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#E5E2DC] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] disabled:opacity-60 disabled:cursor-wait cursor-pointer"
                >
                  {busyTrigger === 'review-degraded' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
                  ) : null}
                  <span>Write a Review</span>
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
                  const metaLabel = formatReviewMetaLine(
                    dateLabel,
                    review.sourcePlatform
                  )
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
                        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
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
                          {metaLabel ? (
                            <span
                              data-review-meta-line="true"
                              className="text-[12px] text-[#737373] tabular-nums shrink-0"
                            >
                              {metaLabel}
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
          ) : reviewSummary.totalCount > 0 ? (
            <div
              data-pdp-reviews-preview-unavailable="true"
              className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] px-6 py-10 text-center space-y-3"
            >
              <p className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                Recent review previews are temporarily unavailable
              </p>
              <p className="m-0 text-[13.5px] text-[#595959] tabular-nums">
                Browse all {reviewSummary.totalCount.toLocaleString('en-US')}{' '}
                verified client {reviewSummary.totalCount === 1 ? 'review' : 'reviews'} in our full gallery.
              </p>
              <div className="pt-1 flex flex-wrap items-center justify-center gap-3">
                <Link
                  href="/customer-says"
                  prefetch={false}
                  className="rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white no-underline hover:bg-[#262626]"
                >
                  View All Reviews
                </Link>
                <button
                  type="button"
                  disabled={busyTrigger !== null}
                  aria-busy={busyTrigger === 'review-preview'}
                  onClick={(e) =>
                    openWriteReviewModal('review-preview', e.currentTarget)
                  }
                  data-feedback-auth-checking={
                    checkingTrigger === 'review-preview' ? 'true' : undefined
                  }
                  className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#E5E2DC] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] disabled:opacity-60 disabled:cursor-wait cursor-pointer"
                >
                  {busyTrigger === 'review-preview' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
                  ) : null}
                  <span>Write a Review</span>
                </button>
              </div>
            </div>
          ) : (
            <div
              data-pdp-reviews-true-empty="true"
              className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] px-6 py-10 text-center space-y-3"
            >
              <p className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                Be the first to share a 365D4U store review
              </p>
              <p className="m-0 text-[13.5px] text-[#595959]">
                Share photos, unboxing impressions, and feedback on our atelier craftsmanship.
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  disabled={busyTrigger !== null}
                  aria-busy={busyTrigger === 'review-empty'}
                  onClick={(e) =>
                    openWriteReviewModal('review-empty', e.currentTarget)
                  }
                  data-feedback-auth-checking={
                    checkingTrigger === 'review-empty' ? 'true' : undefined
                  }
                  className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#262626] disabled:opacity-70 disabled:cursor-wait cursor-pointer"
                >
                  {busyTrigger === 'review-empty' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
                  ) : null}
                  <span>Write a Review</span>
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
          {!qaModalOpen && authProbeError?.tab === 'qa' ? (
            <div
              role="alert"
              data-feedback-auth-probe-error="true"
              className="rounded-xl border border-[#0B0B0B] bg-[#F6F6F6] px-4 py-3.5 text-[13px] text-[#0B0B0B] flex flex-wrap items-center justify-between gap-3"
            >
              <span className="font-medium">{authProbeError.message}</span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={authProbeError.retry}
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

          {!qaModalOpen && qaSuccessReceipt ? (
            <div
              role="status"
              data-feedback-moderation-receipt={qaSuccessReceipt.status}
              className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] px-4 py-3.5 text-[13.5px] text-[#0B0B0B] flex items-start justify-between gap-3"
            >
              <span className="inline-flex items-start gap-2.5">
                <Check className="h-4 w-4 shrink-0 mt-0.5 text-[#0B0B0B]" strokeWidth={2} />
                <span>
                  <strong className="font-semibold">{qaSuccessReceipt.title}</strong>
                  {' — '}
                  <span className="text-[#404040]">{qaSuccessReceipt.notice}</span>
                </span>
              </span>
              <button
                type="button"
                onClick={() => setQaSuccessReceipt(null)}
                aria-label="Dismiss question notice"
                className="text-[#0B0B0B] hover:opacity-75 cursor-pointer bg-transparent border-0 p-1 shrink-0"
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
                  disabled={busyTrigger !== null}
                  aria-busy={busyTrigger === 'qa-degraded'}
                  onClick={(e) =>
                    openAskQuestionModal(null, 'qa-degraded', e.currentTarget)
                  }
                  data-feedback-auth-checking={
                    checkingTrigger === 'qa-degraded' ? 'true' : undefined
                  }
                  className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#262626] disabled:opacity-70 disabled:cursor-wait transition-colors cursor-pointer"
                >
                  {busyTrigger === 'qa-degraded' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
                  ) : null}
                  <span>Ask a Question</span>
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
                  disabled={busyTrigger !== null}
                  aria-busy={busyTrigger === 'qa-empty'}
                  onClick={(e) =>
                    openAskQuestionModal(null, 'qa-empty', e.currentTarget)
                  }
                  data-pdp-qa-empty-ask="true"
                  data-feedback-auth-checking={
                    checkingTrigger === 'qa-empty' ? 'true' : undefined
                  }
                  className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#262626] disabled:opacity-70 disabled:cursor-wait transition-colors cursor-pointer"
                >
                  {busyTrigger === 'qa-empty' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
                  ) : null}
                  <span>Ask a Question</span>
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

      {/* Solid-Surface Modals & Pure Black Media Lightbox (zero blur) */}
      <AskQuestionModal
        open={qaModalOpen}
        onOpenChange={(open) => {
          if (!open) {
            setActiveModal((prev) => (prev.kind === 'qa' ? { kind: 'none' } : prev))
            setQaModalSeq((prev) => prev + 1)
            if (staleAfter401Ref.current) {
              staleAfter401Ref.current = false
              invalidateFeedbackSessionCache()
              setAuthState('idle')
            }
          }
        }}
        lifecycleKey={qaLifecycleKey}
        sessionEpoch={sessionEpoch}
        authState={authState}
        accountKey={sessionAccountKey}
        onRetryAuth={() => reverifyOpenModalSession(true)}
        onSessionExpired={handleSessionExpired}
        loginFallbackPath={loginFallbackPath}
        productId={productId}
        replyTarget={replyTarget}
        prefill={sessionPrefill}
        returnFocusRef={qaTriggerRef}
        onSubmitted={(receipt, submittedKey) => {
          if (activeQaLifecycleRef.current !== submittedKey) return
          setQaSuccessReceipt(receipt)
          if (receipt.status === 'approved' && !receipt.requiresApproval) {
            setActiveModal((prev) => (prev.kind === 'qa' ? { kind: 'none' } : prev))
            setQaModalSeq((prev) => prev + 1)
            router.refresh()
          }
        }}
      />

      <WriteStoreReviewModal
        open={writeReviewOpen}
        pdp={{ productId, pageType: 'pdp_standard' }}
        onOpenChange={(open) => {
          if (!open) {
            setActiveModal((prev) =>
              prev.kind === 'review' ? { kind: 'none' } : prev
            )
            setWriteReviewSeq((prev) => prev + 1)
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
        returnFocusRef={reviewTriggerRef}
        onSubmitted={(receipt, submittedKey) => {
          if (activeReviewLifecycleRef.current !== submittedKey) return
          setReviewSuccessReceipt(receipt)
          if (receipt.status === 'approved' && !receipt.requiresApproval) {
            setActiveModal((prev) =>
              prev.kind === 'review' ? { kind: 'none' } : prev
            )
            setWriteReviewSeq((prev) => prev + 1)
            router.refresh()
          }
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
