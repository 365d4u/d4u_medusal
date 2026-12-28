'use client'

import { DeferredVideo } from '@/components/storefront/DeferredVideo'
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowRight,
  Check,
  ChevronDown,
  Loader2,
  MessageSquare,
  Package,
  PenLine,
  Play,
  Reply,
  ShieldCheck,
  X,
} from 'lucide-react'
import { useCustomDepositAction } from '@/components/pdp/CustomDepositActionContext'
import {
  AskQuestionModal,
  ObsidianStars,
  SolidMediaLightbox,
  WriteStoreReviewModal,
  type SolidMediaLightboxState,
} from '@/components/pdp/ProductReviewsQaModals'
import type { StoreReviewsPreviewPayload } from '@/components/pdp/ProductDiscussionClient'
import { ContactChannelMenuPanel } from '@/components/storefront/ContactChannelMenuPanel'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { StructuredBlocksView } from '@/components/storefront/StructuredBlocksView'
import type {
  GlobalPoliciesView,
  ProductDiscussionComment,
  ProductDiscussionPage,
  PublicMediaAttachment,
  PublicReviewsPage,
  PublicStoreReview,
  StructuredContentBlock,
} from '@/lib/catalog-api'
import {
  isSelfServeDepositEligible,
  resolveCustomProductPricingDisplay,
  type StoreCustomProductPricing,
} from '@/lib/custom-product-pricing'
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
  ANCHORED_CONTACT_PANEL_ESTIMATED_HEIGHT_PX,
  notifyContactMenuOpened,
  resolveAnchoredContactPopoverPlacement,
  subscribeContactMenuOpened,
  type AnchoredContactPopoverPlacement,
} from '@/lib/floating-contact-bus'
import {
  buildFeedbackLoginHref,
  computeStoreReviewSummary,
  DEFAULT_PDP_CURATED_REVIEW_LIMIT,
  findDiscussionCommentById,
  parseFeedbackReturnIntent,
  selectCuratedStoreReviews,
  SHOW_PDP_COMMENTS,
  stripFeedbackIntentParamsFromUrl,
  type FeedbackAuthState,
  type FeedbackReturnIntent,
  type FeedbackSubmissionReceipt,
  type PdpReviewMediaFilter,
  type SessionPrefillResult,
} from '@/lib/pdp-reviews-qa'
import { SITE_BRAND_ASSETS } from '@/lib/site-assets'
import { navigateRespectingPrivacyBoundary, trackProductInteraction, trackQuoteOpen } from '@/lib/tracking'

export type CustomPdpCommunityTab = 'comments' | 'how-to-start' | 'faq' | 'reviews'

export interface CustomProductCommunityClientProps {
  productId: string
  productHandle: string
  isCustomQuote?: boolean
  customPricing?: StoreCustomProductPricing | null
  specificationBlocks?: StructuredContentBlock[]
  initialPage: ProductDiscussionPage
  loadError?: boolean
  initialStoreReviewsPreview?: StoreReviewsPreviewPayload
  initialStoreReviews?: PublicReviewsPage
  storeReviewsLoadError?: boolean
  policies?: GlobalPoliciesView
}

type ActiveModal =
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

const CUSTOM_PROCESS_STEPS = [
  {
    number: '01',
    label: 'Sketch',
    detail:
      'Share your idea, size, and metal for a quote and sketch.',
  },
  {
    number: '02',
    label: '3D CAD',
    detail:
      'Review 3D CAD renders and request revisions until every detail is exact.',
  },
  {
    number: '03',
    label: 'Crafting',
    detail:
      'Our jewelers cast, hand-set VVS stones, and share bench video previews.',
  },
  {
    number: '04',
    label: 'Insured Ship',
    detail:
      'Once approved, your piece ships worldwide via insured express courier.',
  },
] as const

const CURATED_CUSTOM_FAQS: ReadonlyArray<{ question: string; answer: string }> = [
  {
    question: 'How long does a custom piece take to make?',
    answer:
      'Most custom commissions take 2–3 weeks from 3D CAD approval to insured dispatch, including casting, hand stone-setting, polishing, and final QC video inspection.',
  },
  {
    question: 'Is the starter deposit credited toward my final price?',
    answer:
      'Yes. Your starter deposit (typically $50–$100) locks in dedicated 2D/3D CAD design work and is 100% credited toward the final balance of your piece.',
  },
  {
    question: 'Can I request changes during the 3D CAD stage?',
    answer:
      'Absolutely. We never cast metal until you explicitly sign off on the 3D CAD renders. You can refine font thickness, bail size, stone layout, and dimensions before production starts.',
  },
  {
    question: 'What materials do you use and do the stones pass a diamond tester?',
    answer:
      'We craft in solid 10K/14K/18K gold and 925 sterling silver with heavy vermeil options, hand-set with D-color VVS moissanite or lab/natural diamonds. All moissanite and diamond settings pass standard handheld diamond testers.',
  },
  {
    question: 'How do insured shipping and the 1.5-year warranty work?',
    answer:
      'Every order ships with full transit insurance (free US shipping and free international express on orders $300+) and includes our 1.5-year free craftsmanship warranty covering stone tightening and structural care.',
  },
]

export { SHOW_PDP_COMMENTS }

export const COMMUNITY_TAB_ORDER: readonly CustomPdpCommunityTab[] =
  SHOW_PDP_COMMENTS
    ? ['reviews', 'how-to-start', 'faq', 'comments']
    : ['reviews', 'how-to-start', 'faq']

export const DEFAULT_CUSTOM_PDP_COMMUNITY_TAB: CustomPdpCommunityTab = 'reviews'

function isOfficialConciergeComment(comment: ProductDiscussionComment): boolean {
  return Boolean(comment.isOfficial)
}

interface FlattenedReplyEntry {
  comment: ProductDiscussionComment
  depth: number
  parentAuthorName: string
}

function flattenDiscussionReplies(
  children: ProductDiscussionComment[],
  parentAuthorName: string,
  depth = 1,
  out: FlattenedReplyEntry[] = []
): FlattenedReplyEntry[] {
  if (depth > 9) return out
  for (const child of children) {
    const displayName = isOfficialConciergeComment(child)
      ? '365D4U Concierge'
      : child.reviewerName
    out.push({
      comment: child,
      depth,
      parentAuthorName,
    })
    if (child.children.length > 0 && depth < 9) {
      flattenDiscussionReplies(child.children, displayName, depth + 1, out)
    }
  }
  return out
}

function getInitialLetter(name: string): string {
  const cleaned = name.trim()
  if (!cleaned) return 'C'
  return cleaned[0].toUpperCase()
}

function formatDateLabel(raw: string | null): string {
  if (!raw) return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  let normalized = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T')
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    normalized = `${normalized}T00:00:00Z`
  } else if (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(normalized)
  ) {
    // Interpret naive timestamps consistently as UTC so SSR and every browser timezone hydrate identically
    normalized = `${normalized}Z`
  }
  const ts = Date.parse(normalized)
  if (!Number.isFinite(ts)) return ''
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(ts))
  } catch {
    return ''
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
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
      className="group relative h-16 w-16 sm:h-[72px] sm:w-[72px] shrink-0 overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-1"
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
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#111111] text-white">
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

export function CustomProductCommunityClient({
  productId,
  productHandle,
  isCustomQuote = true,
  customPricing = null,
  specificationBlocks = [],
  initialPage,
  loadError = false,
  initialStoreReviewsPreview,
  initialStoreReviews = EMPTY_STORE_REVIEWS,
  storeReviewsLoadError = false,
  policies,
}: CustomProductCommunityClientProps) {
  const router = useRouter()
  const depositAction = useCustomDepositAction()

  const propDepositEligible = isSelfServeDepositEligible({
    isCustomQuote,
    customPricing,
  })
  const propDepositAmountLabel = useMemo(
    () =>
      propDepositEligible
        ? (resolveCustomProductPricingDisplay(customPricing)
            ?.deposit_amount_label ?? null)
        : null,
    [propDepositEligible, customPricing]
  )
  const howToStartDepositLabel =
    depositAction?.depositAmountLabel ?? propDepositAmountLabel
  const showHowToStartDeposit = Boolean(
    (depositAction ? depositAction.eligible : propDepositEligible) &&
      howToStartDepositLabel
  )

  const howToStartQuotePanelId = useId()
  const [howToStartQuoteOpen, setHowToStartQuoteOpen] = useState(false)
  const [howToStartQuotePlacement, setHowToStartQuotePlacement] =
    useState<AnchoredContactPopoverPlacement>('bottom')
  const [howToStartQuoteMaxHeightPx, setHowToStartQuoteMaxHeightPx] = useState<
    number | null
  >(null)
  const howToStartQuoteTriggerRef = useRef<HTMLButtonElement | null>(null)
  const howToStartQuotePanelRef = useRef<HTMLDivElement | null>(null)
  const howToStartQuoteBodyRef = useRef<HTMLDivElement | null>(null)

  const syncHowToStartQuotePlacement = useCallback(() => {
    const anchorEl = howToStartQuoteTriggerRef.current
    if (typeof window === 'undefined' || !anchorEl) return
    const anchorRect = anchorEl.getBoundingClientRect()
    const headerEl = document.querySelector('header')
    const measuredHeaderBottom = headerEl
      ? headerEl.getBoundingClientRect().bottom
      : 0
    const safeHeaderBottom =
      Number.isFinite(measuredHeaderBottom) && measuredHeaderBottom > 0
        ? measuredHeaderBottom
        : 0
    const stickyBarEl = document.querySelector<HTMLElement>(
      '[data-pdp-sticky-bar="true"][data-pdp-sticky-visible="true"]'
    )
    const measuredStickyTop = stickyBarEl
      ? stickyBarEl.getBoundingClientRect().top
      : window.innerHeight
    const effectiveViewportBottom =
      Number.isFinite(measuredStickyTop) &&
      measuredStickyTop > 0 &&
      measuredStickyTop < window.innerHeight
        ? measuredStickyTop
        : window.innerHeight
    const measuredPanelHeight = howToStartQuotePanelRef.current
      ? Math.min(
          howToStartQuotePanelRef.current.scrollHeight ||
            ANCHORED_CONTACT_PANEL_ESTIMATED_HEIGHT_PX,
          ANCHORED_CONTACT_PANEL_ESTIMATED_HEIGHT_PX
        )
      : ANCHORED_CONTACT_PANEL_ESTIMATED_HEIGHT_PX
    const next = resolveAnchoredContactPopoverPlacement({
      anchorTop: anchorRect.top,
      anchorBottom: anchorRect.bottom,
      viewportHeight: effectiveViewportBottom,
      headerBottom: safeHeaderBottom,
      panelHeight: measuredPanelHeight,
    })
    setHowToStartQuotePlacement(next.placement)
    setHowToStartQuoteMaxHeightPx(next.maxHeightPx)
  }, [])

  useEffect(() => {
    return subscribeContactMenuOpened('pdp_how_to_start_quote_cta', () => {
      setHowToStartQuoteOpen(false)
    })
  }, [])

  useEffect(() => {
    if (!howToStartQuoteOpen) return
    syncHowToStartQuotePlacement()
    const frameId = requestAnimationFrame(() => {
      syncHowToStartQuotePlacement()
      if (howToStartQuoteBodyRef.current) {
        howToStartQuoteBodyRef.current.scrollTop = 0
      }
      const firstChannel =
        howToStartQuotePanelRef.current?.querySelector<HTMLElement>(
          '[data-contact-channel-action="true"], [data-contact-channel-more-options="true"]'
        )
      firstChannel?.focus({ preventScroll: true })
    })

    let syncRaf: number | null = null
    const schedulePlacementSync = () => {
      if (syncRaf !== null) return
      syncRaf = window.requestAnimationFrame(() => {
        syncRaf = null
        if (howToStartQuoteTriggerRef.current) {
          const rect = howToStartQuoteTriggerRef.current.getBoundingClientRect()
          const headerEl = document.querySelector('header')
          const headerBottom = headerEl
            ? Math.max(0, headerEl.getBoundingClientRect().bottom)
            : 0
          if (rect.bottom <= headerBottom || rect.top >= window.innerHeight) {
            setHowToStartQuoteOpen(false)
            return
          }
        }
        syncHowToStartQuotePlacement()
      })
    }

    window.addEventListener('resize', schedulePlacementSync, { passive: true })
    window.addEventListener('scroll', schedulePlacementSync, { passive: true })
    return () => {
      cancelAnimationFrame(frameId)
      if (syncRaf !== null) cancelAnimationFrame(syncRaf)
      window.removeEventListener('resize', schedulePlacementSync)
      window.removeEventListener('scroll', schedulePlacementSync)
    }
  }, [howToStartQuoteOpen, syncHowToStartQuotePlacement])

  useEffect(() => {
    if (!howToStartQuoteOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      setHowToStartQuoteOpen(false)
      howToStartQuoteTriggerRef.current?.focus({ preventScroll: true })
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (howToStartQuotePanelRef.current?.contains(target)) return
      if (howToStartQuoteTriggerRef.current?.contains(target)) return
      setHowToStartQuoteOpen(false)
    }
    window.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [howToStartQuoteOpen])

  // Default active pill is Reviews (first pill in the community bar);
  // honor paginated ?discussion_page=2+ deep links by opening Comments directly.
  const [activeTab, setActiveTab] = useState<CustomPdpCommunityTab>(() =>
    SHOW_PDP_COMMENTS && initialPage.currentPage > 1
      ? 'comments'
      : DEFAULT_CUSTOM_PDP_COMMUNITY_TAB
  )

  useEffect(() => {
    if (activeTab !== 'how-to-start') {
      setHowToStartQuoteOpen(false)
    }
  }, [activeTab, productId])
  const previousTab = useRef({ productId, activeTab })
  useEffect(() => {
    if (previousTab.current.productId === productId && previousTab.current.activeTab !== activeTab) {
      trackProductInteraction({ event: 'pdp_tab_switch', action: activeTab })
    }
    previousTab.current = { productId, activeTab }
  }, [productId, activeTab])
  const [mediaFilter, setMediaFilter] = useState<PdpReviewMediaFilter>('all')

  // Single mutually exclusive modal state
  const [activeModal, setActiveModal] = useState<ActiveModal>({ kind: 'none' })
  const [qaModalSeq, setQaModalSeq] = useState(0)
  const [writeReviewSeq, setWriteReviewSeq] = useState(0)
  const [lightboxState, setLightboxState] =
    useState<SolidMediaLightboxState | null>(null)

  const qaModalOpen = activeModal.kind === 'qa'
  const writeReviewOpen = activeModal.kind === 'review'
  const replyTarget = activeModal.kind === 'qa' ? activeModal.replyTarget : null

  const [qaSuccessReceipt, setQaSuccessReceipt] =
    useState<FeedbackSubmissionReceipt | null>(null)
  const [reviewSuccessReceipt, setReviewSuccessReceipt] =
    useState<FeedbackSubmissionReceipt | null>(null)

  // Item 247 lazy auth state (zero mount probe; unauthenticated redirects directly to /account/login)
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
    tab: 'comments' | 'reviews'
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
  const pillBarRef = useRef<HTMLDivElement | null>(null)
  const qaTriggerRef = useRef<HTMLElement | null>(null)
  const reviewTriggerRef = useRef<HTMLElement | null>(null)
  const leaveCommentButtonRef = useRef<HTMLButtonElement | null>(null)
  const writeReviewButtonRef = useRef<HTMLButtonElement | null>(null)
  const tabButtonRefs = useRef<
    Record<CustomPdpCommunityTab, HTMLButtonElement | null>
  >({
    comments: null,
    'how-to-start': null,
    faq: null,
    reviews: null,
  })

  // Keeps keyboard-focused or modal-return-focused pills fully visible inside the
  // narrow-screen horizontal scroll bar without causing any vertical page scroll jump.
  const ensurePillVisibleInBar = useCallback((el: HTMLElement | null) => {
    const container = pillBarRef.current
    if (!container || !el || !container.contains(el)) return
    const containerRect = container.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    const pad = 12
    if (elRect.left < containerRect.left + pad) {
      container.scrollLeft += elRect.left - (containerRect.left + pad)
    } else if (elRect.right > containerRect.right - pad) {
      container.scrollLeft += elRect.right - (containerRect.right - pad)
    }
  }, [])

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
    const handlePageShow = () => clearRedirectLock()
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

  const scrollSectionIntoView = useCallback(() => {
    const section =
      sectionRef.current ?? document.getElementById('questions-discussion')
    if (section && typeof section.scrollIntoView === 'function') {
      section.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      })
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
          if (mountedRef.current) setRedirectingTrigger(null)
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

  useEffect(() => {
    if ((qaModalOpen || writeReviewOpen) && authState === 'idle') {
      reverifyOpenModalSession(true)
    }
  }, [qaModalOpen, writeReviewOpen, authState, reverifyOpenModalSession])

  const handleSelectTab = useCallback(
    (nextTab: CustomPdpCommunityTab) => {
      if (!SHOW_PDP_COMMENTS && nextTab === 'comments') return
      // Cancel any in-flight feedback auth probe / redirect so switching to FAQ/How to Start
      // never opens a stale modal or triggers a delayed login redirect.
      actionSeqRef.current += 1
      clearRedirectLock()
      setCheckingTrigger(null)
      setAuthProbeError(null)
      setActiveTab(nextTab)
    },
    [clearRedirectLock]
  )

  const handleTabKeyDown = useCallback(
    (
      event: ReactKeyboardEvent<HTMLButtonElement>,
      currentTab: CustomPdpCommunityTab
    ) => {
      const idx = COMMUNITY_TAB_ORDER.indexOf(currentTab)
      if (idx < 0) return
      let nextIdx: number | null = null
      if (event.key === 'ArrowRight') {
        nextIdx = (idx + 1) % COMMUNITY_TAB_ORDER.length
      } else if (event.key === 'ArrowLeft') {
        nextIdx =
          (idx - 1 + COMMUNITY_TAB_ORDER.length) % COMMUNITY_TAB_ORDER.length
      } else if (event.key === 'Home') {
        nextIdx = 0
      } else if (event.key === 'End') {
        nextIdx = COMMUNITY_TAB_ORDER.length - 1
      }
      if (nextIdx === null) return
      event.preventDefault()
      const nextTab = COMMUNITY_TAB_ORDER[nextIdx]
      handleSelectTab(nextTab)
      const targetBtn = tabButtonRefs.current[nextTab]
      if (targetBtn) {
        ensurePillVisibleInBar(targetBtn)
        targetBtn.focus({ preventScroll: true })
        ensurePillVisibleInBar(targetBtn)
      }
    },
    [ensurePillVisibleInBar, handleSelectTab]
  )

  // Item 247: Auto-reopen modal when returning from `/account/login?next=/product/<handle>?open=question|reply|review`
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
    if (!SHOW_PDP_COMMENTS && (intent.type === 'question' || intent.type === 'reply')) {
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
      if (result.status !== 'authenticated') return

      if (intent.type === 'review') {
        setActiveTab('reviews')
        reviewTriggerRef.current =
          writeReviewButtonRef.current ?? tabButtonRefs.current.reviews
        scrollSectionIntoView()
        openAuthenticatedWriteReviewModal(result.accountKey, result.prefill)
        requestAnimationFrame(() => {
          if (writeReviewButtonRef.current) {
            reviewTriggerRef.current = writeReviewButtonRef.current
          }
        })
      } else if (intent.type === 'question') {
        setActiveTab('comments')
        qaTriggerRef.current =
          leaveCommentButtonRef.current ?? tabButtonRefs.current.comments
        scrollSectionIntoView()
        openAuthenticatedAskQuestionModal(null, result.accountKey, result.prefill)
        requestAnimationFrame(() => {
          if (leaveCommentButtonRef.current) {
            qaTriggerRef.current = leaveCommentButtonRef.current
          }
        })
      } else {
        setActiveTab('comments')
        const target = findDiscussionCommentById(threadsRef.current, intent.replyTo)
        const findReplyTrigger = () =>
          sectionRef.current
            ? Array.from(
                sectionRef.current.querySelectorAll<HTMLElement>(
                  '[data-pdp-qa-reply-id]'
                )
              ).find(
                (el) => el.getAttribute('data-pdp-qa-reply-id') === intent.replyTo
              ) ?? null
            : null
        qaTriggerRef.current =
          findReplyTrigger() ??
          leaveCommentButtonRef.current ??
          tabButtonRefs.current.comments
        scrollSectionIntoView()
        openAuthenticatedAskQuestionModal(target, result.accountKey, result.prefill)
        requestAnimationFrame(() => {
          const mountedReplyTrigger = findReplyTrigger()
          if (mountedReplyTrigger) {
            qaTriggerRef.current = mountedReplyTrigger
          } else if (leaveCommentButtonRef.current) {
            qaTriggerRef.current = leaveCommentButtonRef.current
          }
        })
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
    setActiveTab(
      SHOW_PDP_COMMENTS && initialPage.currentPage > 1
        ? 'comments'
        : DEFAULT_CUSTOM_PDP_COMMUNITY_TAB
    )
    if (SHOW_PDP_COMMENTS && initialPage.currentPage > 1) {
      scrollSectionIntoView()
    }
  }, [productId, initialPage.currentPage, clearRedirectLock, scrollSectionIntoView])

  const openAskQuestionModal = (
    target: { id: string; name: string } | null,
    triggerKey: string,
    triggerEl?: HTMLElement | null
  ) => {
    if (!SHOW_PDP_COMMENTS) return
    if (checkingTrigger !== null || redirectingRef.current) return
    const actionSeq = ++actionSeqRef.current
    stripCurrentIntentUrl()
    setAuthProbeError(null)
    setActiveTab('comments')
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
            tab: 'comments',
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

  const reviewSummary = useMemo(() => {
    if (initialStoreReviewsPreview) return initialStoreReviewsPreview.summary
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
      badgeLabel: 'Product Discussion Attachment',
    })
  }

  const renderReplyItem = ({
    comment,
    depth,
    parentAuthorName,
  }: FlattenedReplyEntry) => {
    const dateStr = formatDateLabel(comment.reviewDate)
    const isBrand = isOfficialConciergeComment(comment)
    const displayName = isBrand ? '365D4U Concierge' : comment.reviewerName
    const visibleMedia = comment.media.slice(0, 4)
    const remainingMedia = Math.max(0, comment.media.length - visibleMedia.length)
    // Strictly cap visual indent depth on narrow screens so 9+ level chains never overflow horizontally
    const indentClass =
      depth <= 1
        ? 'ml-4 sm:ml-10'
        : depth === 2
          ? 'ml-7 sm:ml-14'
          : 'ml-7 sm:ml-16'

    return (
      <div
        key={comment.id}
        data-pdp-qa-item="answer"
        data-pdp-qa-depth={depth}
        data-pdp-qa-official={isBrand ? 'true' : 'false'}
        className={`mt-2.5 sm:mt-3 ${indentClass} min-w-0 rounded-xl border border-[#ECEAE4] bg-[#F7F6F3] px-3 py-2.5 sm:px-3.5 sm:py-3`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {isBrand ? (
              <span
                aria-hidden="true"
                data-pdp-qa-official-avatar="true"
                className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full bg-[#111111] p-[5px]"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  loading="lazy"
                  decoding="async"
                  src={SITE_BRAND_ASSETS.logoLight}
                  alt=""
                  className="h-full w-full object-contain block"
                />
              </span>
            ) : (
              <span
                aria-hidden="true"
                data-pdp-qa-customer-avatar="true"
                className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full bg-[#ECEAE4] text-[12px] font-bold text-[#55524D]"
              >
                {getInitialLetter(displayName)}
              </span>
            )}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
              <span className="text-[13.5px] font-semibold text-[#111111] break-words [overflow-wrap:anywhere] min-w-0">
                {displayName}
              </span>
              <span className="text-[12px] text-[#8A8680] break-words [overflow-wrap:anywhere]">
                {parentAuthorName
                  ? `Reply to ${parentAuthorName}`
                  : dateStr || 'Reply'}
              </span>
              {dateStr && parentAuthorName ? (
                <span className="text-[11.5px] text-[#8A8680] tabular-nums">
                  · {dateStr}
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
                  { id: comment.id, name: displayName },
                  `reply:${comment.id}`,
                  e.currentTarget
                )
              }
              data-pdp-qa-reply-trigger="true"
              data-pdp-qa-reply-id={comment.id}
              data-feedback-auth-checking={
                checkingTrigger === `reply:${comment.id}` ? 'true' : undefined
              }
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#DFDCD5] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#55524D] hover:border-[#111111] hover:text-[#111111] disabled:opacity-60 disabled:cursor-wait transition-colors cursor-pointer"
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

        <p className="m-0 pl-0 sm:pl-10 text-[12.5px] sm:text-[13.5px] leading-[1.55] text-[#222222] whitespace-pre-line break-words [overflow-wrap:anywhere]">
          {comment.content}
        </p>

        {visibleMedia.length > 0 ? (
          <div className="flex flex-wrap gap-2 pl-0 sm:pl-10 pt-2">
            {visibleMedia.map((m, idx) => (
              <MediaThumbButton
                key={`${comment.id}-m-${idx}`}
                media={m}
                alt={`Inspect reply media from ${displayName}`}
                extraCount={
                  idx === visibleMedia.length - 1 ? remainingMedia : 0
                }
                onClick={() => openQaLightbox(comment, idx)}
              />
            ))}
          </div>
        ) : null}
      </div>
    )
  }

  const renderCommentNode = (comment: ProductDiscussionComment) => {
    const dateStr = formatDateLabel(comment.reviewDate)
    const isBrand = isOfficialConciergeComment(comment)
    const displayName = isBrand ? '365D4U Concierge' : comment.reviewerName
    const visibleMedia = comment.media.slice(0, 4)
    const remainingMedia = Math.max(0, comment.media.length - visibleMedia.length)
    const flattenedReplies = flattenDiscussionReplies(
      comment.children,
      displayName,
      1
    )

    return (
      <article
        key={comment.id}
        data-pdp-qa-item="question"
        data-pdp-qa-official={isBrand ? 'true' : 'false'}
        className="py-3 sm:py-4 border-t border-[#F0EDE7] min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {isBrand ? (
              <span
                aria-hidden="true"
                data-pdp-qa-official-avatar="true"
                className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full bg-[#111111] p-[5px]"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  loading="lazy"
                  decoding="async"
                  src={SITE_BRAND_ASSETS.logoLight}
                  alt=""
                  className="h-full w-full object-contain block"
                />
              </span>
            ) : (
              <span
                aria-hidden="true"
                data-pdp-qa-customer-avatar="true"
                className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full bg-[#ECEAE4] text-[12px] font-bold text-[#55524D]"
              >
                {getInitialLetter(displayName)}
              </span>
            )}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
              <span className="text-[13.5px] font-semibold text-[#111111] break-words [overflow-wrap:anywhere] min-w-0">
                {displayName}
              </span>
              {dateStr ? (
                <span className="text-[12px] text-[#8A8680] tabular-nums">
                  {dateStr}
                </span>
              ) : null}
            </div>
          </div>

          <button
            type="button"
            disabled={busyTrigger !== null}
            aria-busy={busyTrigger === `reply:${comment.id}`}
            onClick={(e) =>
              openAskQuestionModal(
                { id: comment.id, name: displayName },
                `reply:${comment.id}`,
                e.currentTarget
              )
            }
            data-pdp-qa-reply-trigger="true"
            data-pdp-qa-reply-id={comment.id}
            data-feedback-auth-checking={
              checkingTrigger === `reply:${comment.id}` ? 'true' : undefined
            }
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#E5E2DC] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#55524D] hover:border-[#111111] hover:text-[#111111] disabled:opacity-60 disabled:cursor-wait transition-colors cursor-pointer"
          >
            {busyTrigger === `reply:${comment.id}` ? (
              <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.8} />
            ) : (
              <Reply className="h-3 w-3" strokeWidth={1.8} />
            )}
            <span>Reply</span>
          </button>
        </div>

        <p className="m-0 pl-0 sm:pl-10 text-[14px] leading-[1.55] text-[#222222] whitespace-pre-line break-words [overflow-wrap:anywhere]">
          {comment.content}
        </p>

        {visibleMedia.length > 0 ? (
          <div className="flex flex-wrap gap-2 pl-0 sm:pl-10 pt-2">
            {visibleMedia.map((m, idx) => (
              <MediaThumbButton
                key={`${comment.id}-m-${idx}`}
                media={m}
                alt={`Inspect comment media from ${displayName}`}
                extraCount={
                  idx === visibleMedia.length - 1 ? remainingMedia : 0
                }
                onClick={() => openQaLightbox(comment, idx)}
              />
            ))}
          </div>
        ) : null}

        {flattenedReplies.length > 0 ? (
          <div className="min-w-0">
            {flattenedReplies.map((entry) => renderReplyItem(entry))}
          </div>
        ) : null}
      </article>
    )
  }

  const pillClass = (isActive: boolean) =>
    `inline-flex h-[34px] sm:h-[38px] shrink-0 items-center justify-center gap-1.5 rounded-full border px-3.5 sm:px-[18px] text-[12.5px] sm:text-[13.5px] whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-1 ${
      isActive
        ? 'border-[#111111] bg-[#111111] text-white font-semibold'
        : 'border-[#DCD9D2] bg-white text-[#111111] font-medium hover:border-[#111111]'
    }`

  const extraPolicyFaqs = useMemo(() => {
    const upstream = policies?.faqs ?? []
    if (upstream.length === 0) return []
    const existingKeys = new Set(
      CURATED_CUSTOM_FAQS.map((f) => f.question.toLowerCase().slice(0, 24))
    )
    return upstream
      .filter((item) => !existingKeys.has(item.question.toLowerCase().slice(0, 24)))
      .slice(0, 4)
  }, [policies?.faqs])

  return (
    <section
      ref={sectionRef}
      id="questions-discussion"
      aria-label="Custom piece community and details"
      data-pdp-reviews-qa-section="true"
      data-custom-pdp-community="true"
      className="scroll-mt-[calc(var(--d4u-header-height,105px)+20px)]"
    >
      {/* Section 3: C1 Interactive Pill Bar (Reviews first; Comments last when enabled) */}
      <div
        ref={pillBarRef}
        data-testid="custom-pdp-pill-bar"
        className="flex items-center justify-start sm:justify-center gap-2 sm:gap-2.5 pt-4 sm:pt-6 pb-3.5 sm:pb-[22px] overflow-x-auto no-scrollbar"
      >
        <div
          role="tablist"
          aria-label="Product discussion and guide"
          data-testid="custom-pdp-tablist"
          className="flex items-center gap-2 sm:gap-2.5 shrink-0"
        >
          <button
            ref={(el) => {
              tabButtonRefs.current.reviews = el
            }}
            id="custom-pill-reviews"
            type="button"
            role="tab"
            tabIndex={activeTab === 'reviews' ? 0 : -1}
            aria-selected={activeTab === 'reviews'}
            aria-controls="custom-panel-reviews"
            data-custom-pdp-pill="reviews"
            data-pdp-tab="reviews"
            onClick={() => handleSelectTab('reviews')}
            onKeyDown={(e) => handleTabKeyDown(e, 'reviews')}
            onFocus={(e) => ensurePillVisibleInBar(e.currentTarget)}
            className={pillClass(activeTab === 'reviews')}
          >
            <span>Reviews</span>
          </button>

          <button
            ref={(el) => {
              tabButtonRefs.current['how-to-start'] = el
            }}
            id="custom-pill-how-to-start"
            type="button"
            role="tab"
            tabIndex={activeTab === 'how-to-start' ? 0 : -1}
            aria-selected={activeTab === 'how-to-start'}
            aria-controls="custom-panel-how-to-start"
            data-custom-pdp-pill="how-to-start"
            onClick={() => handleSelectTab('how-to-start')}
            onKeyDown={(e) => handleTabKeyDown(e, 'how-to-start')}
            onFocus={(e) => ensurePillVisibleInBar(e.currentTarget)}
            className={pillClass(activeTab === 'how-to-start')}
          >
            <span>How to Start</span>
          </button>

          <button
            ref={(el) => {
              tabButtonRefs.current.faq = el
            }}
            id="custom-pill-faq"
            type="button"
            role="tab"
            tabIndex={activeTab === 'faq' ? 0 : -1}
            aria-selected={activeTab === 'faq'}
            aria-controls="custom-panel-faq"
            data-custom-pdp-pill="faq"
            onClick={() => handleSelectTab('faq')}
            onKeyDown={(e) => handleTabKeyDown(e, 'faq')}
            onFocus={(e) => ensurePillVisibleInBar(e.currentTarget)}
            className={pillClass(activeTab === 'faq')}
          >
            <span>FAQ</span>
          </button>

          {SHOW_PDP_COMMENTS ? (
            <button
              ref={(el) => {
                tabButtonRefs.current.comments = el
              }}
              id="custom-pill-comments"
              type="button"
              role="tab"
              tabIndex={activeTab === 'comments' ? 0 : -1}
              aria-selected={activeTab === 'comments'}
              aria-controls="custom-panel-comments"
              data-custom-pdp-pill="comments"
              data-pdp-tab="qa"
              onClick={() => handleSelectTab('comments')}
              onKeyDown={(e) => handleTabKeyDown(e, 'comments')}
              onFocus={(e) => ensurePillVisibleInBar(e.currentTarget)}
              className={pillClass(activeTab === 'comments')}
            >
              <span>
                {loadError ? 'Comments' : `Comments (${initialPage.total})`}
              </span>
            </button>
          ) : null}
        </div>
      </div>

      {/* PANEL 1: COMMENTS (Instagram-style Community Discussion Stream; gated by SHOW_PDP_COMMENTS) */}
      {SHOW_PDP_COMMENTS && activeTab === 'comments' ? (
        <div
          id="custom-panel-comments"
          role="tabpanel"
          aria-labelledby="custom-pill-comments"
          data-pdp-panel="qa"
          data-custom-pdp-panel="comments"
          className="mx-auto max-w-[820px]"
        >
          <div
            data-custom-pdp-comments-action-bar="true"
            className="mb-3.5 sm:mb-4 flex items-center justify-end"
          >
            <button
              ref={leaveCommentButtonRef}
              type="button"
              disabled={busyTrigger !== null}
              aria-busy={busyTrigger === 'leave-comment'}
              data-custom-pdp-leave-comment="true"
              data-pdp-ask-question-trigger="true"
              data-feedback-auth-checking={
                checkingTrigger === 'leave-comment' ? 'true' : undefined
              }
              onClick={(e) =>
                openAskQuestionModal(null, 'leave-comment', e.currentTarget)
              }
              className="inline-flex h-[38px] items-center justify-center gap-1.5 rounded-full border-0 bg-[#111111] px-5 text-[13px] font-semibold text-white hover:bg-[#262626] disabled:opacity-60 disabled:cursor-wait focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 transition-colors cursor-pointer whitespace-nowrap"
            >
              {busyTrigger === 'leave-comment' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
              ) : (
                <PenLine className="h-3.5 w-3.5" strokeWidth={1.8} />
              )}
              <span>Leave a Comment</span>
            </button>
          </div>
          {!qaModalOpen && authProbeError?.tab === 'comments' ? (
            <div
              role="alert"
              data-feedback-auth-probe-error="true"
              className="mb-4 rounded-xl border border-[#111111] bg-[#F7F6F3] px-4 py-3.5 text-[13px] text-[#111111] flex flex-wrap items-center justify-between gap-3"
            >
              <span className="font-medium">{authProbeError.message}</span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={authProbeError.retry}
                  data-feedback-auth-probe-retry="true"
                  className="rounded-full bg-[#111111] px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-[#262626] transition-colors cursor-pointer"
                >
                  Try Again
                </button>
                <Link
                  href={authProbeError.loginHref}
                  prefetch={false}
                  data-feedback-auth-probe-login="true"
                  className="rounded-full border border-[#111111] bg-white px-3.5 py-1.5 text-[12px] font-medium text-[#111111] no-underline hover:bg-[#F0F0F0] transition-colors"
                >
                  Sign In
                </Link>
                <button
                  type="button"
                  onClick={() => setAuthProbeError(null)}
                  aria-label="Dismiss sign-in status error"
                  className="text-[#111111] hover:opacity-75 cursor-pointer bg-transparent border-0 p-1"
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
              className="mb-4 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3.5 text-[13.5px] text-[#111111] flex items-start justify-between gap-3"
            >
              <span className="inline-flex items-start gap-2.5">
                <Check
                  className="h-4 w-4 shrink-0 mt-0.5 text-[#111111]"
                  strokeWidth={2}
                />
                <span>
                  <strong className="font-semibold">
                    {qaSuccessReceipt.title}
                  </strong>
                  {' — '}
                  <span className="text-[#404040]">
                    {qaSuccessReceipt.notice}
                  </span>
                </span>
              </span>
              <button
                type="button"
                onClick={() => setQaSuccessReceipt(null)}
                aria-label="Dismiss comment notice"
                className="text-[#111111] hover:opacity-75 cursor-pointer bg-transparent border-0 p-1 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : null}

          {loadError ? (
            <div
              role="status"
              data-pdp-discussion-degraded="true"
              className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] px-6 py-10 text-center space-y-3"
            >
              <MessageSquare
                className="mx-auto h-5 w-5 text-[#111111]"
                strokeWidth={1.7}
              />
              <p className="m-0 text-[15px] font-semibold text-[#111111]">
                Comments are temporarily unavailable
              </p>
              <p className="m-0 text-[13.5px] text-[#55524D]">
                Please refresh or leave a new comment for our 365D4U concierge.
              </p>
              <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
                <Link
                  href="/contact"
                  prefetch={false}
                  className="rounded-full border border-[#DCD9D2] bg-white px-5 py-2 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111]"
                >
                  Contact Concierge
                </Link>
              </div>
            </div>
          ) : initialPage.threads.length > 0 ? (
            <div data-custom-pdp-comments-list="true" className="min-w-0">
              {initialPage.threads.map((thread) => renderCommentNode(thread))}

              {initialPage.maxPages > 1 ? (
                <nav
                  aria-label="Comments pagination"
                  className="flex items-center justify-between pt-4 mt-2 border-t border-[#F0EDE7]"
                >
                  {initialPage.currentPage > 1 ? (
                    <Link
                      href={`/product/${encodeURIComponent(productHandle)}?discussion_page=${initialPage.currentPage - 1}#questions-discussion`}
                      prefetch={false}
                      className="rounded-full border border-[#DCD9D2] bg-white px-4 py-2 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
                    >
                      ← Newer
                    </Link>
                  ) : (
                    <span />
                  )}
                  <span className="text-[12.5px] text-[#6B6862] tabular-nums">
                    Page {initialPage.currentPage} of {initialPage.maxPages}
                  </span>
                  {initialPage.currentPage < initialPage.maxPages ? (
                    <Link
                      href={`/product/${encodeURIComponent(productHandle)}?discussion_page=${initialPage.currentPage + 1}#questions-discussion`}
                      prefetch={false}
                      className="rounded-full border border-[#DCD9D2] bg-white px-4 py-2 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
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
              data-custom-pdp-comments-empty="true"
              className="rounded-2xl border border-[#ECEAE4] bg-[#F7F6F3] px-6 py-10 text-center space-y-2"
            >
              <p className="m-0 text-[15px] font-semibold text-[#111111]">
                Start the conversation on this piece
              </p>
              <p className="m-0 mx-auto max-w-md text-[13.5px] leading-[1.55] text-[#55524D]">
                Ask about custom letters, stone options, metal karats, or sizing
                — our 365D4U concierge replies directly below.
              </p>
            </div>
          )}
        </div>
      ) : null}

      {/* PANEL 2: HOW TO START (4-Step Process + Compact Action Bar + Warranty & Shipping Strip) */}
      {activeTab === 'how-to-start' ? (
        <div
          id="custom-panel-how-to-start"
          role="tabpanel"
          aria-labelledby="custom-pill-how-to-start"
          data-custom-pdp-panel="how-to-start"
          className="mx-auto max-w-[820px] space-y-3.5"
        >
          <section
            aria-label="How custom orders work"
            data-testid="pdp-custom-process-strip"
            data-track-id="custom_process_section"
            className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 sm:p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="m-0 min-w-0 text-[16px] sm:text-[18px] font-bold tracking-[-0.015em] text-[#111111]">
                4 Simple Steps to Your Custom Piece
              </h2>
              <Link
                href="/custom-jewelry-process"
                prefetch={false}
                data-testid="pdp-custom-process-guide-link"
                className="inline-flex items-center gap-1 rounded-full border border-[#DCD9D2] bg-white px-3.5 py-1.5 text-[12.5px] font-semibold text-[#111111] no-underline hover:border-[#111111] transition-colors whitespace-nowrap shrink-0"
              >
                <span>Full Guide →</span>
              </Link>
            </div>

            <ol
              data-testid="pdp-custom-process-steps"
              className="m-0 p-0 list-none grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
            >
              {CUSTOM_PROCESS_STEPS.map((step) => (
                <li
                  key={step.number}
                  className="rounded-xl border border-[#E5E2DC] bg-white p-3.5 sm:p-4 flex flex-col gap-1"
                >
                  <span className="text-[11px] font-semibold tracking-[0.06em] text-[#8A8680] tabular-nums">
                    {step.number}
                  </span>
                  <span className="text-[14px] font-bold text-[#111111]">
                    {step.label}
                  </span>
                  <p className="m-0 text-[12.5px] leading-[1.5] text-[#55524D]">
                    {step.detail}
                  </p>
                </li>
              ))}
            </ol>
          </section>

          <section
            aria-label="Start your custom order"
            data-testid="how-to-start-action-bar"
            className={`rounded-2xl border border-[#E5E2DC] bg-white px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3 ${
              howToStartQuoteOpen ? 'relative z-[39]' : ''
            }`}
          >
            {showHowToStartDeposit && howToStartDepositLabel ? (
              <p className="m-0 min-w-0 text-[13.5px] leading-[1.5] text-[#55524D]">
                <span className="font-semibold text-[#111111] tabular-nums">
                  {howToStartDepositLabel} deposit
                </span>
                {' · '}
                <span>100% credited toward your piece.</span>
              </p>
            ) : (
              <p className="m-0 min-w-0 text-[13.5px] leading-[1.5] text-[#55524D]">
                Ready to begin? Share your idea with a concierge.
              </p>
            )}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
              {showHowToStartDeposit && howToStartDepositLabel ? (
                <button
                  type="button"
                  disabled={Boolean(depositAction?.busy)}
                  aria-busy={Boolean(depositAction?.busy)}
                  data-testid="how-to-start-deposit-cta"
                  onClick={(event) =>
                    depositAction?.onStartDeposit(event.currentTarget, 'how_to_start')
                  }
                  className="inline-flex h-11 sm:h-10 w-full sm:w-auto items-center justify-center gap-1.5 rounded-full border-0 bg-[#111111] px-5 text-[13px] font-semibold text-white hover:bg-[#262626] disabled:opacity-65 disabled:cursor-wait focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 transition-colors cursor-pointer whitespace-nowrap tabular-nums"
                >
                  {depositAction?.busy ? (
                    <Loader2
                      className="h-4 w-4 animate-spin shrink-0"
                      strokeWidth={2}
                    />
                  ) : null}
                  <span>Pay {howToStartDepositLabel} Deposit</span>
                </button>
              ) : null}

              <div className="relative w-full sm:w-auto">
                <button
                  ref={howToStartQuoteTriggerRef}
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={howToStartQuoteOpen}
                  aria-controls={
                    howToStartQuoteOpen ? howToStartQuotePanelId : undefined
                  }
                  data-testid="how-to-start-quote-cta"
                  onClick={() => {
                    if (howToStartQuoteOpen) {
                      setHowToStartQuoteOpen(false)
                      return
                    }
                    syncHowToStartQuotePlacement()
                    notifyContactMenuOpened('pdp_how_to_start_quote_cta')
                    trackQuoteOpen()
                    setHowToStartQuoteOpen(true)
                  }}
                  className="inline-flex h-11 sm:h-10 w-full sm:w-auto items-center justify-center rounded-full border border-[#111111] bg-white px-5 text-[13px] font-semibold text-[#111111] hover:bg-[#F7F6F3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <span>Ask a Concierge</span>
                </button>

                {howToStartQuoteOpen ? (
                  <div
                    data-testid="how-to-start-quote-popover-anchor"
                    data-placement={howToStartQuotePlacement}
                    className={`absolute left-0 sm:left-auto sm:right-0 z-[39] w-full sm:w-[320px] max-w-[calc(100vw-32px)] text-left ${
                      howToStartQuotePlacement === 'top'
                        ? 'bottom-full mb-2.5'
                        : 'top-full mt-2.5'
                    }`}
                  >
                    <ContactChannelMenuPanel
                    trackingPlacement="pdp_custom_cta"
                    productHandle={productHandle}
                      id={howToStartQuotePanelId}
                      panelRef={howToStartQuotePanelRef}
                      bodyRef={howToStartQuoteBodyRef}
                      pageType="pdp_custom"
                      productId={productId}
                      productContext={{
                        productId,
                        handle: productHandle,
                      }}
                      testIdPrefix="how-to-start-quote"
                      placement={howToStartQuotePlacement}
                      style={
                        howToStartQuoteMaxHeightPx
                          ? { maxHeight: `${howToStartQuoteMaxHeightPx}px` }
                          : undefined
                      }
                      onChannelSelect={() => setHowToStartQuoteOpen(false)}
                      onNavigateLinkClick={() => setHowToStartQuoteOpen(false)}
                      className="w-full"
                    />
                  </div>
                ) : null}
              </div>
            </div>
          </section>

          <div
            data-testid="how-to-start-guarantees-strip"
            className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 sm:gap-x-5 sm:gap-y-1.5 rounded-xl border border-[#ECEAE4] bg-[#F7F6F3] px-4 py-2.5 text-[12px] leading-[1.45] text-[#55524D]"
          >
            <div className="flex items-start sm:items-center gap-2 min-w-0">
              <ShieldCheck
                className="h-4 w-4 text-[#111111] shrink-0 mt-0.5 sm:mt-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="min-w-0">
                <strong className="font-semibold text-[#111111]">
                  1.5-Year Free Warranty
                </strong>
                {' · '}
                <span>18-month craftsmanship &amp; stone coverage</span>
              </span>
            </div>
            <div className="flex items-start sm:items-center gap-2 min-w-0">
              <Package
                className="h-4 w-4 text-[#111111] shrink-0 mt-0.5 sm:mt-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="min-w-0">
                <strong className="font-semibold text-[#111111]">
                  Insured Global Shipping
                </strong>
                {' · '}
                <span>Free insured US &amp; $300+ express</span>
              </span>
            </div>
          </div>

          {specificationBlocks.length > 0 ? (
            <div className="rounded-2xl border border-[#E5E2DC] bg-white p-5 sm:p-6 space-y-3">
              <h3 className="m-0 text-[15px] font-bold text-[#111111]">
                Piece Specifications
              </h3>
              <StructuredBlocksView blocks={specificationBlocks} />
            </div>
          ) : null}
        </div>
      ) : null}

      {/* PANEL 3: FAQ (Curated High-Custom FAQs) */}
      {activeTab === 'faq' ? (
        <div
          id="custom-panel-faq"
          role="tabpanel"
          aria-labelledby="custom-pill-faq"
          data-custom-pdp-panel="faq"
          className="mx-auto max-w-[820px] space-y-2.5"
        >
          {CURATED_CUSTOM_FAQS.map((item, idx) => (
            <details
              key={item.question}
              open={idx === 0}
              className="group rounded-2xl border border-[#E5E2DC] bg-white px-5 py-4"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[14.5px] font-semibold text-[#111111] select-none [&::-webkit-details-marker]:hidden">
                <span>{item.question}</span>
                <ChevronDown
                  className="h-4 w-4 text-[#6B6862] transition-transform duration-200 group-open:rotate-180 shrink-0"
                  strokeWidth={1.85}
                />
              </summary>
              <p className="m-0 pt-3 text-[13.5px] leading-[1.62] text-[#55524D]">
                {item.answer}
              </p>
            </details>
          ))}

          {extraPolicyFaqs.map((item, idx) => (
            <details
              key={`policy-faq-${idx}`}
              className="group rounded-2xl border border-[#E5E2DC] bg-white px-5 py-4"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[14.5px] font-semibold text-[#111111] select-none [&::-webkit-details-marker]:hidden">
                <span>{item.question}</span>
                <ChevronDown
                  className="h-4 w-4 text-[#6B6862] transition-transform duration-200 group-open:rotate-180 shrink-0"
                  strokeWidth={1.85}
                />
              </summary>
              <div className="pt-3 text-[13.5px] leading-[1.62] text-[#55524D]">
                <StructuredBlocksView blocks={item.answerBlocks} />
              </div>
            </details>
          ))}

          <div className="pt-3 text-center">
            <Link
              href="/faqs"
              prefetch={false}
              className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#111111] underline decoration-[#C5C0B6] underline-offset-4 hover:decoration-[#111111]"
            >
              <span>View all studio FAQs</span>
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.9} />
            </Link>
          </div>
        </div>
      ) : null}

      {/* PANEL 4: REVIEWS (Verified Store Reviews + Write a Review with Item 247 Auth) */}
      {activeTab === 'reviews' ? (
        <div
          id="custom-panel-reviews"
          role="tabpanel"
          aria-labelledby="custom-pill-reviews"
          data-pdp-panel="reviews"
          data-custom-pdp-panel="reviews"
          className="mx-auto max-w-[920px] space-y-5"
        >
          {/* Summary + Filter + Write a Review Header */}
          <div
            data-pdp-reviews-summary="true"
            className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4"
          >
            <div className="flex flex-wrap items-center gap-4">
              {!storeReviewsLoadError && reviewSummary.averageRating !== null ? (
                <div className="flex items-baseline gap-1.5">
                  <span
                    data-pdp-store-rating-avg="true"
                    className="text-[34px] sm:text-[40px] font-bold tracking-[-0.03em] leading-none text-[#111111] tabular-nums"
                  >
                    {reviewSummary.averageRating.toFixed(1)}
                  </span>
                  <span className="text-[13.5px] font-medium text-[#6B6862]">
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
                <p className="m-0 text-[13.5px] font-semibold text-[#111111]">
                  Verified 365D4U Store Reviews
                </p>
                <p className="m-0 text-[12.5px] text-[#55524D] tabular-nums">
                  {reviewSummary.totalCount > 0
                    ? `${reviewSummary.totalCount.toLocaleString('en-US')} verified client ${reviewSummary.totalCount === 1 ? 'review' : 'reviews'}`
                    : 'Authentic feedback from 365D4U collectors'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div
                role="group"
                aria-label="Filter reviews by media"
                className="inline-flex items-center rounded-full border border-[#E5E2DC] bg-white p-1"
              >
                <button
                  type="button"
                  aria-pressed={mediaFilter === 'all'}
                  data-pdp-review-filter="all"
                  onClick={() => setMediaFilter('all')}
                  className={`rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer border-0 ${
                    mediaFilter === 'all'
                      ? 'bg-[#111111] text-white'
                      : 'bg-transparent text-[#55524D] hover:text-[#111111]'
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
                      ? 'bg-[#111111] text-white'
                      : 'bg-transparent text-[#55524D] hover:text-[#111111]'
                  }`}
                >
                  With Photos &amp; Videos
                </button>
              </div>

              <button
                ref={writeReviewButtonRef}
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
                className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#111111] px-5 py-2 text-[13px] font-semibold text-white hover:bg-[#262626] disabled:opacity-70 disabled:cursor-wait transition-colors cursor-pointer whitespace-nowrap"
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
              className="rounded-xl border border-[#111111] bg-[#F7F6F3] px-4 py-3.5 text-[13px] text-[#111111] flex flex-wrap items-center justify-between gap-3"
            >
              <span className="font-medium">{authProbeError.message}</span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={authProbeError.retry}
                  data-feedback-auth-probe-retry="true"
                  className="rounded-full bg-[#111111] px-3.5 py-1.5 text-[12px] font-medium text-white cursor-pointer"
                >
                  Try Again
                </button>
                <Link
                  href={authProbeError.loginHref}
                  prefetch={false}
                  data-feedback-auth-probe-login="true"
                  className="rounded-full border border-[#111111] bg-white px-3.5 py-1.5 text-[12px] font-medium text-[#111111] no-underline"
                >
                  Sign In
                </Link>
              </div>
            </div>
          ) : null}

          {!writeReviewOpen && reviewSuccessReceipt ? (
            <div
              role="status"
              data-feedback-moderation-receipt={reviewSuccessReceipt.status}
              className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3.5 text-[13.5px] text-[#111111] flex items-start justify-between gap-3"
            >
              <span className="inline-flex items-start gap-2.5">
                <Check
                  className="h-4 w-4 shrink-0 mt-0.5 text-[#111111]"
                  strokeWidth={2}
                />
                <span>
                  <strong className="font-semibold">
                    {reviewSuccessReceipt.title}
                  </strong>
                  {' — '}
                  <span className="text-[#404040]">
                    {reviewSuccessReceipt.notice}
                  </span>
                </span>
              </span>
              <button
                type="button"
                onClick={() => setReviewSuccessReceipt(null)}
                aria-label="Dismiss review notice"
                className="text-[#111111] hover:opacity-75 cursor-pointer bg-transparent border-0 p-1 shrink-0"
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
              <p className="m-0 text-[15px] font-semibold text-[#111111]">
                Verified store reviews are temporarily unavailable.
              </p>
              <Link
                href="/customer-says"
                prefetch={false}
                className="inline-flex rounded-full bg-[#111111] px-5 py-2 text-[13px] font-medium text-white no-underline"
              >
                Open Customer Reviews
              </Link>
            </div>
          ) : curatedReviews.length > 0 ? (
            <>
              <div
                data-pdp-reviews-grid="true"
                className="grid grid-cols-1 md:grid-cols-2 gap-4"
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
                        className="rounded-2xl border border-[#E5E2DC] bg-white p-5 flex flex-col justify-between gap-4 min-w-0"
                      >
                        <div className="space-y-2.5 min-w-0">
                          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                            {review.rating !== null ? (
                              <ObsidianStars
                                rating={review.rating}
                                sizeClass="h-3.5 w-3.5"
                              />
                            ) : (
                              <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#111111]">
                                Verified Client
                              </span>
                            )}
                            {metaLabel ? (
                              <span
                                data-review-meta-line="true"
                                className="text-[12px] text-[#8A8680] tabular-nums"
                              >
                                {metaLabel}
                              </span>
                            ) : null}
                          </div>
                          {displayTitle ? (
                            <h3 className="m-0 text-[14.5px] font-semibold text-[#111111] leading-snug break-words [overflow-wrap:anywhere]">
                              {displayTitle}
                            </h3>
                          ) : null}
                          <p className="m-0 text-[13.5px] leading-[1.6] text-[#333333] whitespace-pre-line break-words [overflow-wrap:anywhere] line-clamp-5">
                            {review.content}
                          </p>
                        {visibleMedia.length > 0 ? (
                          <div className="flex flex-wrap gap-2 pt-1">
                            {visibleMedia.map((m, idx) => (
                              <MediaThumbButton
                                key={`${review.id}-m-${idx}`}
                                media={m}
                                alt={`Inspect review media by ${review.reviewerName}`}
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
                      <div className="border-t border-[#F0EDE7] pt-3 flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-[#111111] truncate">
                          {review.reviewerName}
                        </span>
                        <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#8A8680] shrink-0">
                          Verified Client
                        </span>
                      </div>
                    </article>
                  )
                })}
              </div>

              <div className="pt-2 flex justify-center">
                <Link
                  href="/customer-says"
                  prefetch={false}
                  data-pdp-see-all-reviews="true"
                  className="inline-flex items-center gap-2 rounded-full border border-[#DCD9D2] bg-white px-6 py-2.5 text-[13.5px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors tabular-nums"
                >
                  <span>
                    {reviewSummary.totalCount > 0
                      ? `See all ${reviewSummary.totalCount.toLocaleString('en-US')} reviews`
                      : 'View All Reviews'}
                  </span>
                  <ArrowRight className="h-4 w-4" strokeWidth={1.8} />
                </Link>
              </div>
            </>
          ) : (
            <div className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] px-6 py-10 text-center space-y-3">
              <p className="m-0 text-[15px] font-semibold text-[#111111]">
                {mediaFilter === 'with_media'
                  ? 'No photo or video reviews in this batch'
                  : 'Be the first to share a 365D4U store review'}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                {mediaFilter === 'with_media' ? (
                  <button
                    type="button"
                    onClick={() => setMediaFilter('all')}
                    className="rounded-full bg-[#111111] px-5 py-2 text-[13px] font-semibold text-white cursor-pointer"
                  >
                    Show All Reviews
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={busyTrigger !== null}
                  onClick={(e) =>
                    openWriteReviewModal('review-empty', e.currentTarget)
                  }
                  className="rounded-full border border-[#DCD9D2] bg-white px-5 py-2 text-[13px] font-medium text-[#111111] hover:border-[#111111] cursor-pointer"
                >
                  Write a Review
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {/* Shared Item 247 Modals (Clarity-masked) & Media Lightbox */}
      {SHOW_PDP_COMMENTS ? (
        <AskQuestionModal
          open={qaModalOpen}
          onOpenChange={(open) => {
            if (!open) {
              const fallbackTarget =
                qaTriggerRef.current ??
                leaveCommentButtonRef.current ??
                tabButtonRefs.current.comments
              setActiveModal((prev) =>
                prev.kind === 'qa' ? { kind: 'none' } : prev
              )
              setQaModalSeq((prev) => prev + 1)
              if (staleAfter401Ref.current) {
                staleAfter401Ref.current = false
                invalidateFeedbackSessionCache()
                setAuthState('idle')
              }
              if (fallbackTarget) {
                ensurePillVisibleInBar(fallbackTarget)
                requestAnimationFrame(() => {
                  if (fallbackTarget.isConnected) {
                    ensurePillVisibleInBar(fallbackTarget)
                    if (document.activeElement === document.body) {
                      fallbackTarget.focus({ preventScroll: true })
                    }
                  }
                })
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
              setActiveModal((prev) =>
                prev.kind === 'qa' ? { kind: 'none' } : prev
              )
              setQaModalSeq((prev) => prev + 1)
              router.refresh()
            }
          }}
        />
      ) : null}

      <WriteStoreReviewModal
        open={writeReviewOpen}
        pdp={{ productId, pageType: 'pdp_custom' }}
        onOpenChange={(open) => {
          if (!open) {
            const fallbackTarget =
              reviewTriggerRef.current ??
              writeReviewButtonRef.current ??
              tabButtonRefs.current.reviews
            setActiveModal((prev) =>
              prev.kind === 'review' ? { kind: 'none' } : prev
            )
            setWriteReviewSeq((prev) => prev + 1)
            if (staleAfter401Ref.current) {
              staleAfter401Ref.current = false
              invalidateFeedbackSessionCache()
              setAuthState('idle')
            }
            if (fallbackTarget) {
              ensurePillVisibleInBar(fallbackTarget)
              requestAnimationFrame(() => {
                if (fallbackTarget.isConnected) {
                  ensurePillVisibleInBar(fallbackTarget)
                  if (document.activeElement === document.body) {
                    fallbackTarget.focus({ preventScroll: true })
                  }
                }
              })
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
            prev ? { ...prev, index: nextIndex } : prev
          )
        }
      />
    </section>
  )
}
