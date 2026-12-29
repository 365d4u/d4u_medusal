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
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronLeft, ChevronRight, Heart, Loader2 } from 'lucide-react'
import { useCart } from '@/components/cart/CartProvider'
import { CustomDepositActionProvider } from '@/components/pdp/CustomDepositActionContext'
import { ProductGalleryLightbox } from '@/components/pdp/ProductGalleryLightbox'
import { ProductStickyActionBar } from '@/components/pdp/ProductStickyActionBar'
import { ContactChannelMenuPanel } from '@/components/storefront/ContactChannelMenuPanel'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { StructuredBlocksView } from '@/components/storefront/StructuredBlocksView'
import {
  beginInFlightWishlistMutation,
  clearPendingWishlistIntent,
  describeAccountError,
  endInFlightWishlistMutation,
  ensureFavoritesHydrated,
  executePdpWishlistClick,
  getWishlistSessionEpoch,
  invalidateWishlistSessionState,
  isWishlistSessionEpochCurrent,
  peekPendingWishlistIntent,
  readWishlistProductState,
  replayPendingWishlistSave,
  resolvePdpWishlistClickAction,
  savePendingWishlistIntent,
  subscribeWishlistProductState,
  writeConfirmedWishlistState,
} from '@/lib/account-api'
import type {
  ProductDetailView,
  ProductMediaItem,
  StructuredContentBlock,
} from '@/lib/catalog-api'
import {
  ANCHORED_CONTACT_PANEL_ESTIMATED_HEIGHT_PX,
  notifyContactMenuOpened,
  resolveAnchoredContactPopoverPlacement,
  shouldSuppressAccidentalChannelClick,
  subscribeContactMenuOpened,
  type AnchoredContactPopoverPlacement,
  type FloatingContactGuardState,
} from '@/lib/floating-contact-bus'
import { isSelfServeDepositEligible } from '@/lib/custom-product-pricing'
import { lookupLegacyCustomCategoryPath } from '@/lib/custom-taxonomy-map'
import {
  invalidateFeedbackSessionCache,
  probeFeedbackSession,
  readFeedbackSessionSnapshot,
  subscribeSessionChangesWithCache,
} from '@/lib/feedback-auth-session'
import {
  formatFavoritesAriaLabel,
  formatFavoritesCount,
  normalizeFavoritesCount,
} from '@/lib/format'
import { PLACEHOLDER_JEWELRY_IMAGE } from '@/lib/media-url'
import { resolvePdpPriceState } from '@/lib/pdp-option-swatches'
import {
  evaluateStickyTrigger,
  getFallbackHeaderBottomPx,
  PDP_STICKY_BAR_COMPACT_VIEWPORT_BREAKPOINT_PX,
  shouldShowPdpStickyBar,
} from '@/lib/pdp-sticky-bar'
import {
  detectSwipeAxis,
  resolveSwipeDirection,
  stepSlideIndex,
  type SwipeAxis,
} from '@/lib/pdp-zoom-math'
import { buildDepositCheckoutPath } from '@/lib/deposit-checkout-policy'
import {
  classifySelfServeDepositError,
  createSelfServeDepositCheckout,
  generateSelfServeIdempotencyKey,
  validateSelfServeDepositResponse,
  type ClassifiedSelfServeDepositError,
} from '@/lib/self-serve-deposit'
import { StoreApiError, subscribeSessionChanges } from '@/lib/store-api'
import {
  navigateRespectingPrivacyBoundary,
  safeTrackCustomDepositStart,
  trackAddToWishlist,
  trackViewItem, registerProductContext, trackProductInteraction, trackQuoteOpen,
} from '@/lib/tracking'

export interface CustomProductDetailClientProps {
  product: ProductDetailView
  unifiedDeposit?: boolean
  wishlistPending?: boolean
  children?: ReactNode
}

const GENERIC_CATEGORY_HANDLES = new Set([
  'high-custom',
  'full-custom',
  'semi-custom',
  'custom',
  'ready-to-ship',
  'store',
  'uncategorized',
  'default',
])

interface TheaterSwipeSession {
  touchId: number
  startX: number
  startY: number
  lastX: number
  lastY: number
  startTime: number
  axis: SwipeAxis
  containerWidth: number
  aborted: boolean
}

function isSameProductPathname(expectedHandle: string): boolean {
  if (typeof window === 'undefined') return true
  const rawPathname = window.location?.pathname
  if (typeof rawPathname !== 'string' || !rawPathname) return true
  const normalizedCurrent = rawPathname.replace(/\/+$/, '')
  const expectedEncoded = `/product/${encodeURIComponent(expectedHandle)}`
  let decodedCurrent = normalizedCurrent
  try {
    decodedCurrent = decodeURIComponent(normalizedCurrent)
  } catch {
    // Keep raw pathname if malformed percent-encoding appears
  }
  return (
    normalizedCurrent === expectedEncoded ||
    decodedCurrent === `/product/${expectedHandle}`
  )
}

const CANONICAL_TOP_LABEL_BY_SLUG: Record<string, string> = {
  pendant: 'Pendant',
  chain: 'Chain',
  ring: 'Ring',
  bracelet: 'Bracelet',
  earrings: 'Earrings',
  grillz: 'Grillz',
  watch: 'Watch',
  glasses: 'Glasses',
}

function resolveCustomCategoryLabel(
  categories: ReadonlyArray<{ id: string; handle: string; name: string }>
): string | null {
  for (let i = categories.length - 1; i >= 0; i -= 1) {
    const cat = categories[i]
    const handle = cat.handle.trim().toLowerCase()
    const name = cat.name.trim()
    if (!name || GENERIC_CATEGORY_HANDLES.has(handle)) continue
    if (handle === 'others-pendant') return 'Pendant'
    const mapped = lookupLegacyCustomCategoryPath(handle)
    if (mapped && mapped.length >= 2) {
      const topLabel = CANONICAL_TOP_LABEL_BY_SLUG[mapped[1]]
      if (topLabel) return topLabel
    }
    return name.replace(/\s*personalized$/i, '').trim() || name
  }
  return null
}

const BEST_SELLER_EXACT_TAGS: ReadonlySet<string> = new Set([
  'best-seller',
  'bestseller',
  'best seller',
  'best_seller',
])

function isBestSellerProduct(product: ProductDetailView): boolean {
  return product.tags.some((t) =>
    BEST_SELLER_EXACT_TAGS.has(
      t.value.trim().toLowerCase().replace(/\s+/g, ' ')
    )
  )
}

function extractPlainSummary(
  blocks: StructuredContentBlock[],
  maxChars = 260
): string {
  const parts: string[] = []
  for (const block of blocks) {
    if ((block.type === 'paragraph' || block.type === 'heading') && block.text) {
      const cleaned = block.text.trim()
      if (cleaned) parts.push(cleaned)
    } else if (block.type === 'list' && block.items && block.items.length > 0) {
      parts.push(block.items.join(' · '))
    }
    if (maxChars > 0 && parts.join(' ').length >= maxChars) break
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

function computeVisibleDotIndices(
  total: number,
  active: number,
  maxDots = 7
): number[] {
  if (total <= maxDots) {
    return Array.from({ length: total }, (_, idx) => idx)
  }
  const half = Math.floor(maxDots / 2)
  let start = Math.max(0, active - half)
  let end = start + maxDots - 1
  if (end >= total) {
    end = total - 1
    start = Math.max(0, end - (maxDots - 1))
  }
  const out: number[] = []
  for (let i = start; i <= end; i += 1) {
    out.push(i)
  }
  return out
}

function PeekFrame({
  slide,
  side,
  onClick,
  ariaLabel,
}: {
  slide: ProductMediaItem
  side: 'left' | 'right'
  onClick: () => void
  ariaLabel: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      data-testid={`custom-pdp-theater-peek-${side}`}
      className={
        side === 'left'
          ? 'hidden sm:flex absolute left-[-60px] top-0 h-full w-[340px] shrink-0 overflow-hidden border-0 bg-[#060606] p-0 opacity-30 hover:opacity-45 transition-opacity cursor-pointer'
          : 'flex absolute right-[-58px] sm:right-[-60px] top-0 h-full w-[110px] sm:w-[340px] shrink-0 overflow-hidden border-0 bg-[#060606] p-0 opacity-[0.38] sm:opacity-30 hover:opacity-45 transition-opacity cursor-pointer'
      }
    >
      {slide.type === 'video' ? (
        slide.posterUrl ? (
          <SafeMediaImage
            src={slide.posterUrl}
            alt=""
            className="h-full w-full object-cover object-center block"
          />
        ) : (
          <DeferredVideo
            src={slide.url}
            muted
            playsInline
            aria-hidden="true"
            className="h-full w-full object-cover object-center block bg-[#060606]"
          />
        )
      ) : (
        <SafeMediaImage
          src={slide.url}
          alt=""
          className="h-full w-full object-cover object-center block"
        />
      )}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-black/25"
      />
    </button>
  )
}

export function CustomProductDetailClient({
  product,
  unifiedDeposit = false,
  wishlistPending = false,
  children,
}: CustomProductDetailClientProps) {
  const router = useRouter()
  const { drawerOpen: cartDrawerOpen } = useCart()

  // Normalize slides strictly from current product media (never invent/duplicate images)
  const slides = useMemo<ProductMediaItem[]>(() => {
    if (product.media.length > 0) return product.media
    return [
      {
        id: 'placeholder-0',
        type: 'image',
        url: PLACEHOLDER_JEWELRY_IMAGE,
        posterUrl: null,
        alt: product.title,
      },
    ]
  }, [product.media, product.title])

  const [activeSlideIndex, setActiveSlideIndex] = useState(0)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [descExpanded, setDescExpanded] = useState(false)

  useEffect(() => {
    setActiveSlideIndex(0)
    setLightboxOpen(false)
    setDescExpanded(false)
  }, [product.id])

  const safeIndex = Math.max(0, Math.min(activeSlideIndex, slides.length - 1))
  const activeSlide = slides[safeIndex] ?? slides[0]
  const hasMultipleSlides = slides.length > 1
  const activeVisualUrl =
    activeSlide.type === 'video'
      ? (activeSlide.posterUrl ?? activeSlide.url)
      : activeSlide.url

  // Resolve distinct prev/next peek slides from the current product's own media,
  // skipping any frame (e.g. video reusing cover poster) whose visual URL duplicates
  // the center hero slide or the opposite peek frame.
  const { leftPeekIndex, rightPeekIndex } = useMemo(() => {
    if (slides.length <= 1) {
      return { leftPeekIndex: null as number | null, rightPeekIndex: null as number | null }
    }
    const visualOf = (s: ProductMediaItem) =>
      s.type === 'video' ? (s.posterUrl ?? s.url) : s.url

    let rightIdx: number | null = null
    for (let step = 1; step < slides.length; step += 1) {
      const idx = stepSlideIndex(safeIndex, step, slides.length)
      if (visualOf(slides[idx]) !== activeVisualUrl) {
        rightIdx = idx
        break
      }
    }

    let leftIdx: number | null = null
    if (slides.length >= 3) {
      const rightVisual = rightIdx !== null ? visualOf(slides[rightIdx]) : null
      for (let step = 1; step < slides.length; step += 1) {
        const idx = stepSlideIndex(safeIndex, -step, slides.length)
        if (idx === rightIdx) continue
        const candidateVisual = visualOf(slides[idx])
        if (candidateVisual !== activeVisualUrl && candidateVisual !== rightVisual) {
          leftIdx = idx
          break
        }
      }
    }

    return { leftPeekIndex: leftIdx, rightPeekIndex: rightIdx }
  }, [slides, safeIndex, activeVisualUrl])

  const firstVideoIndex = useMemo(
    () => slides.findIndex((item) => item.type === 'video'),
    [slides]
  )
  const firstImageIndex = useMemo(
    () => slides.findIndex((item) => item.type === 'image'),
    [slides]
  )

  const theaterRef = useRef<HTMLElement | null>(null)
  const stageVideoRef = useRef<HTMLVideoElement | null>(null)
  const stageVideoWasPlayingRef = useRef(false)
  const swipeRef = useRef<TheaterSwipeSession | null>(null)

  // Pause background stage video while fullscreen lightbox is open so at most one <video> plays
  useEffect(() => {
    const videoEl = stageVideoRef.current
    if (!videoEl) return
    if (lightboxOpen) {
      stageVideoWasPlayingRef.current = !videoEl.paused && !videoEl.ended
      if (!videoEl.paused) {
        videoEl.pause()
      }
      return
    }
    if (stageVideoWasPlayingRef.current) {
      stageVideoWasPlayingRef.current = false
      void videoEl.play().catch(() => {})
    }
  }, [lightboxOpen])

  const stepSlide = useCallback(
    (delta: number) => {
      if (slides.length <= 1) return
      trackProductInteraction({ event: 'pdp_gallery_interact', action: 'swipe' })
      setActiveSlideIndex((prev) => stepSlideIndex(prev, delta, slides.length))
    },
    [slides.length]
  )

  // Scoped keyboard ArrowLeft / ArrowRight navigation (only when focus is inside the theater
  // and not on a video element or form control, never hijacking community tab arrow keys).
  const handleTheaterKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (slides.length <= 1 || lightboxOpen || event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'VIDEO' ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        stepSlide(-1)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        stepSlide(1)
      }
    },
    [slides.length, lightboxOpen, stepSlide]
  )

  const handleTouchStart = (event: React.TouchEvent<HTMLElement>) => {
    if (slides.length <= 1 || event.touches.length !== 1) return
    const touch = event.touches[0]
    if (!touch) return
    const width = event.currentTarget.getBoundingClientRect().width
    swipeRef.current = {
      touchId: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      lastY: touch.clientY,
      startTime: Date.now(),
      axis: null,
      containerWidth: width > 0 ? width : 360,
      aborted: false,
    }
  }

  const handleTouchMove = (event: React.TouchEvent<HTMLElement>) => {
    const session = swipeRef.current
    if (!session) return
    if (event.touches.length > 1) {
      session.aborted = true
      return
    }
    const touch =
      Array.from(event.touches).find((t) => t.identifier === session.touchId) ??
      event.touches[0]
    if (!touch) return
    const dx = touch.clientX - session.startX
    const dy = touch.clientY - session.startY
    session.lastX = touch.clientX
    session.lastY = touch.clientY
    if (session.axis === null) {
      session.axis = detectSwipeAxis(dx, dy)
    }
  }

  const handleTouchEnd = (
    event: React.TouchEvent<HTMLElement>,
    cancelled: boolean
  ) => {
    const session = swipeRef.current
    swipeRef.current = null
    if (!session || cancelled || session.aborted) return
    const touch =
      Array.from(event.changedTouches).find(
        (t) => t.identifier === session.touchId
      ) ?? event.changedTouches[0]
    const finalX = touch ? touch.clientX : session.lastX
    const finalY = touch ? touch.clientY : session.lastY
    const dx = finalX - session.startX
    const dy = finalY - session.startY
    const resolvedAxis = session.axis ?? detectSwipeAxis(dx, dy)
    if (resolvedAxis !== 'horizontal') return
    const direction = resolveSwipeDirection({
      dx,
      elapsedMs: Date.now() - session.startTime,
      containerWidth: session.containerWidth,
    })
    if (direction !== 0) {
      stepSlide(direction)
    }
  }

  // Item 233 pricing state resolution (range / single / deposit-only / quote-only)
  const priceState = useMemo(
    () =>
      resolvePdpPriceState({
        isCustomQuote: true,
        customPricing: product.customPricing,
        selectedVariantPrice: null,
        selectedVariantCompareAtPrice: null,
        minPrice: null,
        currencyCode: product.currencyCode,
        quantity: 1,
      }),
    [product.customPricing, product.currencyCode]
  )

  const customPricingDisplay =
    priceState.kind === 'custom_quote' ? priceState.customPricingDisplay : null
  const estimatedPriceNote =
    priceState.kind === 'custom_quote' ? priceState.estimatedPriceNote : null

  // Item 233/237 view_item telemetry (never substitute deposit as retail price)
  useEffect(() => registerProductContext({
    item_id: product.id, item_name: product.title, pricing_mode: 'custom_quote', page_type: 'product',
  }), [product.id, product.title])

  const trackedViewProductIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (trackedViewProductIdRef.current === product.id) return
    trackedViewProductIdRef.current = product.id
    trackViewItem?.({
      productId: product.id,
      handle: product.handle,
      title: product.title,
      isCustomQuote: true,
      variantId: null,
      sku: null,
      priceCents: product.customPricing?.estimated_total_min_cents ?? null,
      estimatedMaxCents: product.customPricing?.estimated_total_max_cents ?? null,
      depositCents: product.customPricing?.deposit_cents ?? null,
      estimatedPriceLabel: product.customPricing?.estimated_price_note ?? null,
      currency:
        product.customPricing?.currency_code ?? product.currencyCode ?? 'USD',
    })
  }, [product])

  // Item 241 real-time wishlist state & optimistic sync (zero auth probe on mount)
  const [savedInWishlist, setSavedInWishlist] = useState(false)
  const [favoritesCount, setFavoritesCount] = useState<number>(() =>
    normalizeFavoritesCount(product.favoritesCount)
  )
  const [wishlistBusy, setWishlistBusy] = useState(false)
  const [wishlistMessage, setWishlistMessage] = useState<string | null>(null)
  const [pendingUrlFlag, setPendingUrlFlag] = useState(wishlistPending)
  const resumedIntentRef = useRef(false)
  const wishlistInFlightRef = useRef(false)
  const isMountedRef = useRef(true)
  const activeProductRef = useRef({
    id: product.id,
    handle: product.handle,
    favoritesCount: product.favoritesCount,
  })
  activeProductRef.current = {
    id: product.id,
    handle: product.handle,
    favoritesCount: product.favoritesCount,
  }

  const isStillActiveProduct = useCallback(
    (targetProductId: string, targetHandle: string): boolean => {
      return (
        isMountedRef.current &&
        activeProductRef.current.id === targetProductId &&
        activeProductRef.current.handle === targetHandle &&
        isSameProductPathname(targetHandle)
      )
    },
    []
  )

  const syncProductWishlistFromStore = useCallback(
    (targetProductId: string, fallbackFavoritesCount: number) => {
      if (
        !isMountedRef.current ||
        activeProductRef.current.id !== targetProductId
      ) {
        return
      }
      const snapshot = readWishlistProductState(targetProductId)
      if (snapshot.inFlight) {
        wishlistInFlightRef.current = true
        setWishlistBusy(true)
        setSavedInWishlist(snapshot.inFlight.pendingSaved)
        setFavoritesCount(snapshot.inFlight.pendingCount)
        return
      }
      wishlistInFlightRef.current = false
      setWishlistBusy(false)
      if (snapshot.confirmed) {
        setSavedInWishlist(snapshot.confirmed.saved)
        setFavoritesCount(snapshot.confirmed.favoritesCount)
        return
      }
      setSavedInWishlist(snapshot.hydratedSaved)
      setFavoritesCount(
        snapshot.hydratedCount !== null
          ? snapshot.hydratedCount
          : normalizeFavoritesCount(fallbackFavoritesCount)
      )
    },
    []
  )

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  useEffect(() => {
    resumedIntentRef.current = false
    setWishlistMessage(null)
    syncProductWishlistFromStore(product.id, product.favoritesCount)
    void ensureFavoritesHydrated()
    return subscribeWishlistProductState(product.id, () => {
      syncProductWishlistFromStore(
        product.id,
        activeProductRef.current.favoritesCount
      )
    })
  }, [product.id, product.favoritesCount, syncProductWishlistFromStore])

  useEffect(() => {
    return subscribeSessionChanges(() => {
      invalidateWishlistSessionState()
      if (!isMountedRef.current) return
      wishlistInFlightRef.current = false
      setWishlistBusy(false)
      setSavedInWishlist(false)
      setFavoritesCount(
        normalizeFavoritesCount(activeProductRef.current.favoritesCount)
      )
      setWishlistMessage(null)
      void ensureFavoritesHydrated()
    })
  }, [])

  useEffect(() => {
    setPendingUrlFlag(wishlistPending)
  }, [wishlistPending])

  // Replay pending wishlist save after returning from `/account/login?next=/product/<handle>?wishlist=pending`
  useEffect(() => {
    if (resumedIntentRef.current || !wishlistPending) return
    const requestProductId = product.id
    const requestHandle = product.handle
    if (readWishlistProductState(requestProductId).inFlight) return
    const reqEpoch = getWishlistSessionEpoch()
    resumedIntentRef.current = true
    wishlistInFlightRef.current = true
    setWishlistBusy(true)
    const hasPendingIntent = Boolean(peekPendingWishlistIntent(requestProductId))
    if (hasPendingIntent) {
      const currentSnapshot = readWishlistProductState(requestProductId)
      const baseCount =
        currentSnapshot.confirmed?.favoritesCount ??
        normalizeFavoritesCount(activeProductRef.current.favoritesCount)
      beginInFlightWishlistMutation(requestProductId, {
        pendingSaved: true,
        pendingCount: currentSnapshot.confirmed?.saved
          ? baseCount
          : baseCount + 1,
        reqEpoch,
      })
    }
    void (async () => {
      try {
        const res = await replayPendingWishlistSave(product.id)
        if (!isWishlistSessionEpochCurrent(reqEpoch)) return
        if (!res.replayed) {
          endInFlightWishlistMutation(requestProductId, reqEpoch)
          return
        }
        if (res.ok) {
          const resolvedCount = normalizeFavoritesCount(res.favoritesCount)
          const written = writeConfirmedWishlistState(
            requestProductId,
            { saved: res.saved, favoritesCount: resolvedCount },
            reqEpoch
          )
          if (!written || !isStillActiveProduct(requestProductId, requestHandle)) {
            return
          }
          setSavedInWishlist(res.saved)
          setFavoritesCount(resolvedCount)
          setPendingUrlFlag(false)
          setWishlistMessage('Saved to your 365D4U wishlist.')
          if (res.saved) {
            trackAddToWishlist?.({
              productId: requestProductId,
              handle: requestHandle,
              title: product.title,
              variantId: null,
              sku: null,
              priceCents: product.customPricing?.estimated_total_min_cents ?? null,
              depositCents: product.customPricing?.deposit_cents ?? null,
              isCustomQuote: true,
              currency:
                product.customPricing?.currency_code ??
                product.currencyCode ??
                'USD',
            })
          }
          router.replace(`/product/${encodeURIComponent(requestHandle)}`, {
            scroll: false,
          })
          return
        }
        if (res.error instanceof StoreApiError && res.error.status === 401) {
          invalidateWishlistSessionState()
        } else {
          endInFlightWishlistMutation(requestProductId, reqEpoch)
        }
        if (!isStillActiveProduct(requestProductId, requestHandle)) return
        resumedIntentRef.current = false
        setWishlistMessage(
          res.error instanceof StoreApiError && res.error.status === 401
            ? 'Please sign in to save this piece to your wishlist.'
            : 'Unable to save this piece right now. Please tap the heart icon to try again.'
        )
      } finally {
        if (isWishlistSessionEpochCurrent(reqEpoch)) {
          endInFlightWishlistMutation(requestProductId, reqEpoch)
        }
        if (
          isStillActiveProduct(requestProductId, requestHandle) &&
          !readWishlistProductState(requestProductId).inFlight
        ) {
          wishlistInFlightRef.current = false
          setWishlistBusy(false)
        }
      }
    })()
  }, [
    product.id,
    product.handle,
    product.title,
    product.customPricing,
    product.currencyCode,
    router,
    wishlistPending,
    isStillActiveProduct,
  ])

  const handleWishlistClick = async () => {
    if (
      wishlistInFlightRef.current ||
      wishlistBusy ||
      readWishlistProductState(product.id).inFlight
    ) {
      return
    }
    const requestProductId = product.id
    const requestHandle = product.handle
    const reqEpoch = getWishlistSessionEpoch()
    wishlistInFlightRef.current = true
    const { action: clickAction } = resolvePdpWishlistClickAction({
      productId: requestProductId,
      savedInWishlist,
      wishlistPending: pendingUrlFlag,
    })
    const previousSaved = savedInWishlist
    const previousCount = favoritesCount
    const optimisticSaved = clickAction !== 'remove'
    const optimisticCount = optimisticSaved
      ? previousCount + 1
      : Math.max(0, previousCount - 1)

    beginInFlightWishlistMutation(requestProductId, {
      pendingSaved: optimisticSaved,
      pendingCount: optimisticCount,
      reqEpoch,
    })
    setWishlistBusy(true)
    setWishlistMessage(null)
    setSavedInWishlist(optimisticSaved)
    setFavoritesCount(optimisticCount)

    try {
      const outcome = await executePdpWishlistClick({
        productId: requestProductId,
        savedInWishlist: previousSaved,
        wishlistPending: pendingUrlFlag,
      })
      if (!isWishlistSessionEpochCurrent(reqEpoch)) return
      if (outcome.action === 'save' && !outcome.saved) {
        endInFlightWishlistMutation(requestProductId, reqEpoch)
        if (!isStillActiveProduct(requestProductId, requestHandle)) return
        setSavedInWishlist(previousSaved)
        setFavoritesCount(previousCount)
        setWishlistMessage(
          'Unable to save this piece right now. Please tap the heart icon to try again.'
        )
        return
      }
      const resolvedCount =
        typeof outcome.favoritesCount === 'number'
          ? normalizeFavoritesCount(outcome.favoritesCount)
          : outcome.saved === previousSaved
            ? previousCount
            : outcome.saved
              ? previousCount + 1
              : Math.max(0, previousCount - 1)

      const written = writeConfirmedWishlistState(
        requestProductId,
        { saved: outcome.saved, favoritesCount: resolvedCount },
        reqEpoch
      )
      if (!written || !isStillActiveProduct(requestProductId, requestHandle)) {
        return
      }
      setSavedInWishlist(outcome.saved)
      setFavoritesCount(resolvedCount)
      if (outcome.saved) {
        trackAddToWishlist?.({
          productId: requestProductId,
          handle: requestHandle,
          title: product.title,
          variantId: null,
          sku: null,
          priceCents: product.customPricing?.estimated_total_min_cents ?? null,
          depositCents: product.customPricing?.deposit_cents ?? null,
          isCustomQuote: true,
          currency:
            product.customPricing?.currency_code ??
            product.currencyCode ??
            'USD',
        })
      }
      if (outcome.shouldStripPendingUrl) {
        setPendingUrlFlag(false)
        router.replace(`/product/${encodeURIComponent(requestHandle)}`, {
          scroll: false,
        })
      }
      setWishlistMessage(
        outcome.saved ? 'Saved to your wishlist.' : 'Removed from your wishlist.'
      )
    } catch (err) {
      if (!isWishlistSessionEpochCurrent(reqEpoch)) return
      const isGuestInvalidToken =
        err instanceof StoreApiError &&
        err.status === 401 &&
        err.code === 'INVALID_GUEST_TOKEN'
      const isMemberSessionExpired =
        err instanceof StoreApiError &&
        err.status === 401 &&
        !isGuestInvalidToken

      if (isMemberSessionExpired) {
        invalidateWishlistSessionState()
      } else {
        endInFlightWishlistMutation(requestProductId, reqEpoch)
      }
      if (!isStillActiveProduct(requestProductId, requestHandle)) return
      setSavedInWishlist(previousSaved)
      setFavoritesCount(previousCount)
      if (isGuestInvalidToken) {
        setWishlistMessage(describeAccountError(err))
        return
      }
      if (isMemberSessionExpired) {
        if (clickAction === 'remove') {
          clearPendingWishlistIntent(requestProductId)
          const returnTo = `/product/${encodeURIComponent(requestHandle)}`
          setWishlistMessage(
            'Your session expired. Please sign in again to remove this piece from your wishlist.'
          )
          const expiredLoginHref = `/account/login?next=${encodeURIComponent(returnTo)}&reason=expired`
          navigateRespectingPrivacyBoundary(expiredLoginHref, (href) =>
            router.push(href)
          )
        } else {
          const returnTo = `/product/${encodeURIComponent(requestHandle)}?wishlist=pending`
          savePendingWishlistIntent({
            productId: requestProductId,
            returnTo,
          })
          navigateRespectingPrivacyBoundary(
            `/account/login?next=${encodeURIComponent(returnTo)}`,
            (href) => router.push(href)
          )
        }
        return
      }
      if (
        err instanceof StoreApiError &&
        (err.status === 429 ||
          err.status === 409 ||
          err.status === 404 ||
          err.status === 503)
      ) {
        setWishlistMessage(describeAccountError(err))
        return
      }
      setWishlistMessage(
        pendingUrlFlag
          ? 'Unable to save this piece right now. Please tap the heart icon to try again.'
          : 'Unable to update wishlist right now. Please try again.'
      )
    } finally {
      if (isWishlistSessionEpochCurrent(reqEpoch)) {
        endInFlightWishlistMutation(requestProductId, reqEpoch)
      }
      if (
        isStillActiveProduct(requestProductId, requestHandle) &&
        !readWishlistProductState(requestProductId).inFlight
      ) {
        wishlistInFlightRef.current = false
        setWishlistBusy(false)
      }
    }
  }

  // Item 297 / 492 direct self-serve deposit checkout state (zero PDP email modal)
  const selfServeEligible = isSelfServeDepositEligible(product)
  const depositAmountLabel = customPricingDisplay?.deposit_amount_label ?? null
  const showSelfServeDeposit =
    selfServeEligible && Boolean(depositAmountLabel)

  const [depositAuthBusy, setDepositAuthBusy] = useState(false)
  const [depositNavigating, setDepositNavigating] = useState(false)
  const [depositError, setDepositError] =
    useState<ClassifiedSelfServeDepositError | null>(null)
  const [depositRateLimitSeconds, setDepositRateLimitSeconds] = useState(0)
  const heroDepositButtonRef = useRef<HTMLButtonElement | null>(null)
  const depositErrorRef = useRef<HTMLDivElement | null>(null)
  const depositActionSeqRef = useRef(0)
  const depositSubmittingRef = useRef(false)
  const depositRedirectingRef = useRef(false)
  const depositRedirectTimerRef = useRef<number | null>(null)
  const depositAttemptKeyRef = useRef<string | null>(null)
  const depositAttemptProductIdRef = useRef<string | null>(null)
  const depositAbortRef = useRef<AbortController | null>(null)

  const clearDepositRedirectLock = useCallback(() => {
    if (
      depositRedirectTimerRef.current !== null &&
      typeof window !== 'undefined'
    ) {
      window.clearTimeout(depositRedirectTimerRef.current)
      depositRedirectTimerRef.current = null
    }
    depositRedirectingRef.current = false
  }, [])

  useEffect(() => {
    const handlePageShow = () => {
      clearDepositRedirectLock()
      depositSubmittingRef.current = false
      if (isMountedRef.current) {
        setDepositAuthBusy(false)
        setDepositNavigating(false)
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pageshow', handlePageShow)
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pageshow', handlePageShow)
      }
      depositAbortRef.current?.abort()
      clearDepositRedirectLock()
    }
  }, [clearDepositRedirectLock])

  useEffect(() => {
    depositActionSeqRef.current += 1
    depositAbortRef.current?.abort()
    depositAbortRef.current = null
    depositSubmittingRef.current = false
    depositAttemptKeyRef.current = null
    depositAttemptProductIdRef.current = null
    clearDepositRedirectLock()
    setDepositAuthBusy(false)
    setDepositNavigating(false)
    setDepositError(null)
    setDepositRateLimitSeconds(0)
  }, [product.id, clearDepositRedirectLock])

  useEffect(() => {
    return subscribeSessionChangesWithCache(() => {
      depositActionSeqRef.current += 1
      depositAbortRef.current?.abort()
      depositAbortRef.current = null
      depositSubmittingRef.current = false
      depositAttemptKeyRef.current = null
      depositAttemptProductIdRef.current = null
      clearDepositRedirectLock()
      if (!isMountedRef.current) return
      setDepositAuthBusy(false)
      setDepositNavigating(false)
      setDepositError(null)
      setDepositRateLimitSeconds(0)
    })
  }, [clearDepositRedirectLock])

  const hasActiveDepositRateLimit = depositRateLimitSeconds > 0
  useEffect(() => {
    if (!depositError || typeof window === 'undefined') return
    const el = depositErrorRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.top < 0 || rect.bottom > window.innerHeight) {
      el.scrollIntoView({ behavior: 'instant', block: 'center' })
    }
  }, [depositError])

  useEffect(() => {
    if (!hasActiveDepositRateLimit) return
    const timer = window.setInterval(() => {
      setDepositRateLimitSeconds((prev) => {
        if (prev <= 1) {
          setDepositError((current) =>
            current?.kind === 'rate_limited'
              ? {
                  ...current,
                  retryAfterSeconds: null,
                  message:
                    'You can try again now. Select Pay Deposit to continue to checkout.',
                }
              : current
          )
          return 0
        }
        return prev - 1
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [hasActiveDepositRateLimit])

  const navigateToDepositPath = useCallback(
    (targetPath: string) => {
      if (depositRedirectingRef.current) return
      depositRedirectingRef.current = true
      setDepositNavigating(true)
      setDepositAuthBusy(true)
      if (typeof window !== 'undefined') {
        if (depositRedirectTimerRef.current !== null) {
          window.clearTimeout(depositRedirectTimerRef.current)
        }
        depositRedirectTimerRef.current = window.setTimeout(() => {
          depositRedirectTimerRef.current = null
          depositRedirectingRef.current = false
          depositSubmittingRef.current = false
          if (isMountedRef.current) {
            setDepositNavigating(false)
            setDepositAuthBusy(false)
          }
        }, 4_000)
      }
      try {
        navigateRespectingPrivacyBoundary(targetPath, (href) =>
          router.push(href)
        )
      } catch {
        clearDepositRedirectLock()
        depositSubmittingRef.current = false
        setDepositNavigating(false)
        setDepositAuthBusy(false)
      }
    },
    [router, clearDepositRedirectLock]
  )

  // Item 257 in-place anchored ContactChannelMenuPanel on `Get Price` / `Request a Custom Quote`
  const primaryCtaRef = useRef<HTMLDivElement | null>(null)
  const customQuotePanelId = useId()
  const [customQuoteMenuOpen, setCustomQuoteMenuOpen] = useState(false)
  const [customQuotePlacement, setCustomQuotePlacement] =
    useState<AnchoredContactPopoverPlacement>('bottom')
  const [customQuoteMaxHeightPx, setCustomQuoteMaxHeightPx] = useState<
    number | null
  >(null)
  const customQuoteTriggerRef = useRef<HTMLButtonElement | null>(null)
  const customQuotePanelRef = useRef<HTMLDivElement | null>(null)
  const customQuoteBodyRef = useRef<HTMLDivElement | null>(null)
  const quoteOpenGuardRef = useRef<FloatingContactGuardState | null>(null)

  const syncCustomQuotePlacement = useCallback(() => {
    const anchorEl = customQuoteTriggerRef.current ?? primaryCtaRef.current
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
    const mobileTabBarEl = document.querySelector<HTMLElement>(
      '[data-testid="mobile-bottom-tabbar"]'
    )
    const bottomCandidates = [stickyBarEl, mobileTabBarEl]
      .map((el) => el?.getBoundingClientRect().top ?? window.innerHeight)
      .filter((top) => Number.isFinite(top) && top > 0 && top < window.innerHeight)
    const effectiveViewportBottom =
      bottomCandidates.length > 0
        ? Math.min(...bottomCandidates)
        : window.innerHeight
    const measuredPanelHeight = customQuotePanelRef.current
      ? Math.min(
          customQuotePanelRef.current.scrollHeight ||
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
    setCustomQuotePlacement(next.placement)
    setCustomQuoteMaxHeightPx(next.maxHeightPx)
  }, [])

  const closeCustomQuoteMenu = useCallback((restoreFocus: boolean) => {
    setCustomQuoteMenuOpen(false)
    quoteOpenGuardRef.current = null
    if (restoreFocus) {
      requestAnimationFrame(() => {
        const trigger = customQuoteTriggerRef.current
        if (!trigger || !trigger.isConnected) return
        const rect = trigger.getBoundingClientRect()
        if (
          rect.width > 0 &&
          rect.height > 0 &&
          rect.bottom > 0 &&
          rect.top < window.innerHeight
        ) {
          trigger.focus({ preventScroll: true })
        }
      })
    }
  }, [])

  useEffect(() => {
    setCustomQuoteMenuOpen(false)
  }, [product.id])

  useEffect(() => {
    return subscribeContactMenuOpened('pdp_custom_quote_cta', () => {
      closeCustomQuoteMenu(false)
    })
  }, [closeCustomQuoteMenu])

  useEffect(() => {
    if (!customQuoteMenuOpen) return
    syncCustomQuotePlacement()
    const frameId = requestAnimationFrame(() => {
      syncCustomQuotePlacement()
      if (customQuoteBodyRef.current) {
        customQuoteBodyRef.current.scrollTop = 0
      }
      const firstChannel =
        customQuotePanelRef.current?.querySelector<HTMLElement>(
          '[data-contact-channel-action="true"], [data-contact-channel-more-options="true"]'
        )
      firstChannel?.focus({ preventScroll: true })
    })

    let syncRaf: number | null = null
    const schedulePlacementSync = () => {
      if (syncRaf !== null) return
      syncRaf = window.requestAnimationFrame(() => {
        syncRaf = null
        if (primaryCtaRef.current) {
          const rect = primaryCtaRef.current.getBoundingClientRect()
          const headerEl = document.querySelector('header')
          const headerBottom = headerEl
            ? Math.max(0, headerEl.getBoundingClientRect().bottom)
            : 0
          if (rect.bottom <= headerBottom || rect.top >= window.innerHeight) {
            setCustomQuoteMenuOpen(false)
            return
          }
        }
        syncCustomQuotePlacement()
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
  }, [customQuoteMenuOpen, syncCustomQuotePlacement])

  useEffect(() => {
    if (!customQuoteMenuOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      closeCustomQuoteMenu(true)
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (customQuotePanelRef.current?.contains(target)) return
      if (customQuoteTriggerRef.current?.contains(target)) return
      closeCustomQuoteMenu(false)
    }
    window.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [customQuoteMenuOpen, closeCustomQuoteMenu])

  // Sticky bottom action bar visibility tracking
  const [primaryCtaScrolledPast, setPrimaryCtaScrolledPast] = useState(false)
  const [footerVisible, setFooterVisible] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined') return
    let rafId: number | null = null
    const evaluate = () => {
      rafId = null
      const viewportWidth = window.innerWidth
      const isCompact =
        viewportWidth < PDP_STICKY_BAR_COMPACT_VIEWPORT_BREAKPOINT_PX
      const headerEl = document.querySelector('header')
      const headerBottom = headerEl
        ? headerEl.getBoundingClientRect().bottom
        : getFallbackHeaderBottomPx(viewportWidth)
      const ctaRect = primaryCtaRef.current?.getBoundingClientRect() ?? null
      const stageRect = theaterRef.current?.getBoundingClientRect() ?? null
      const triggered = evaluateStickyTrigger({
        scrollY: window.scrollY,
        headerBottomPx: headerBottom,
        ctaRect,
        mainStageRect: stageRect,
        isCompactViewport: isCompact,
      })
      setPrimaryCtaScrolledPast(triggered)
    }
    const schedule = () => {
      if (rafId !== null) return
      rafId = window.requestAnimationFrame(evaluate)
    }
    evaluate()
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule, { passive: true })

    let footerObserver: IntersectionObserver | null = null
    const footerEl = document.querySelector('footer')
    if (footerEl && typeof IntersectionObserver !== 'undefined') {
      footerObserver = new IntersectionObserver(
        (entries) => {
          setFooterVisible(entries.some((e) => e.isIntersecting))
        },
        { threshold: 0.05 }
      )
      footerObserver.observe(footerEl)
    }
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      footerObserver?.disconnect()
    }
  }, [product.id])

  const handleDepositFallbackQuote = useCallback(() => {
    setDepositError(null)
    requestAnimationFrame(() => {
      const trigger = customQuoteTriggerRef.current
      if (trigger) {
        const rect = trigger.getBoundingClientRect()
        if (rect.top < 0 || rect.bottom > window.innerHeight) {
          trigger.scrollIntoView({ behavior: 'auto', block: 'center' })
        }
      }
      syncCustomQuotePlacement()
      notifyContactMenuOpened('pdp_custom_quote_cta')
      trackQuoteOpen()
      setCustomQuoteMenuOpen(true)
    })
  }, [syncCustomQuotePlacement])

  const openGuestDepositCheckout = useCallback(() => {
    const directPath = buildDepositCheckoutPath(product.handle)
    if (!directPath) {
      handleDepositFallbackQuote()
      return
    }
    navigateToDepositPath(directPath)
  }, [product.handle, handleDepositFallbackQuote, navigateToDepositPath])

  const startMemberDepositCheckout = useCallback(
    async (seq: number) => {
      if (
        !depositAttemptKeyRef.current ||
        depositAttemptProductIdRef.current !== product.id
      ) {
        depositAttemptKeyRef.current = generateSelfServeIdempotencyKey()
        depositAttemptProductIdRef.current = product.id
      }
      const idempotencyKey = depositAttemptKeyRef.current
      const controller = new AbortController()
      depositAbortRef.current = controller

      try {
        const rawResponse = await createSelfServeDepositCheckout(
          {
            productId: product.id,
            idempotencyKey,
          },
          { signal: controller.signal }
        )

        if (!isMountedRef.current || depositActionSeqRef.current !== seq) {
          return
        }

        const verified = validateSelfServeDepositResponse(rawResponse)
        if (!verified.ok) {
          setDepositError({
            kind: 'retryable',
            message:
              'We received an unexpected checkout response. No payment was charged — please try again or request a custom quote.',
            retryAfterSeconds: null,
            shouldRefreshPricing: false,
            preserveIdempotencyKey: true,
          })
          return
        }

        navigateToDepositPath(verified.payPath)
      } catch (error) {
        if (!isMountedRef.current || depositActionSeqRef.current !== seq) {
          return
        }
        if (error instanceof Error && error.name === 'AbortError') {
          return
        }

        const classified = classifySelfServeDepositError(error)
        if (classified.kind === 'unauthenticated') {
          invalidateFeedbackSessionCache()
          depositSubmittingRef.current = false
          setDepositAuthBusy(false)
          openGuestDepositCheckout()
          return
        }

        if (!classified.preserveIdempotencyKey) {
          depositAttemptKeyRef.current = null
        }

        if (classified.shouldRefreshPricing) {
          router.refresh()
        }

        if (
          classified.kind === 'rate_limited' &&
          classified.retryAfterSeconds &&
          classified.retryAfterSeconds > 0
        ) {
          setDepositRateLimitSeconds(classified.retryAfterSeconds)
        }

        setDepositError(classified)
      } finally {
        if (depositAbortRef.current === controller) {
          depositAbortRef.current = null
        }
        if (!depositRedirectingRef.current) {
          depositSubmittingRef.current = false
          if (isMountedRef.current && depositActionSeqRef.current === seq) {
            setDepositAuthBusy(false)
          }
        }
      }
    },
    [product.id, router, navigateToDepositPath, openGuestDepositCheckout]
  )

  const handleStartDepositClick = useCallback(
    (_triggerEl?: HTMLElement | null, placement: 'hero' | 'how_to_start' = 'hero') => {
      if (
        !showSelfServeDeposit ||
        depositAuthBusy ||
        depositSubmittingRef.current ||
        depositRedirectingRef.current ||
        depositRateLimitSeconds > 0
      ) {
        return
      }
      closeCustomQuoteMenu(false)
      setDepositError(null)
      const emitDepositStart = (authState: 'guest' | 'member') => {
        safeTrackCustomDepositStart?.({
          placement,
          authState,
          productId: product.id,
          title: product.title,
          pricingMode: product.customPricing?.pricing_mode ?? 'custom_quote',
          depositCents: product.customPricing?.deposit_cents ?? null,
          currency:
            product.customPricing?.currency_code ?? product.currencyCode ?? 'USD',
        })
      }

      // The unified checkout authenticates members on /account and only
      // issues their card when they submit the payment form.
      if (unifiedDeposit) {
        const cachedSnapshot = readFeedbackSessionSnapshot()
        emitDepositStart(cachedSnapshot.status === 'authenticated' ? 'member' : 'guest')
        openGuestDepositCheckout()
        return
      }
      const cached = readFeedbackSessionSnapshot()
      if (cached.status === 'authenticated') {
        emitDepositStart('member')
        const seq = ++depositActionSeqRef.current
        depositSubmittingRef.current = true
        setDepositAuthBusy(true)
        void startMemberDepositCheckout(seq)
        return
      }
      if (cached.status === 'unauthenticated') {
        emitDepositStart('guest')
        openGuestDepositCheckout()
        return
      }

      const seq = ++depositActionSeqRef.current
      depositSubmittingRef.current = true
      setDepositAuthBusy(true)
      void probeFeedbackSession()
        .then((result) => {
          if (!isMountedRef.current || depositActionSeqRef.current !== seq) {
            return
          }
          if (result.status === 'authenticated') {
            emitDepositStart('member')
            void startMemberDepositCheckout(seq)
            return
          }
          emitDepositStart('guest')
          depositSubmittingRef.current = false
          setDepositAuthBusy(false)
          openGuestDepositCheckout()
        })
        .catch(() => {
          if (!isMountedRef.current || depositActionSeqRef.current !== seq) {
            return
          }
          emitDepositStart('guest')
          depositSubmittingRef.current = false
          setDepositAuthBusy(false)
          openGuestDepositCheckout()
        })
    },
    [
      showSelfServeDeposit,
      unifiedDeposit,
      depositAuthBusy,
      depositRateLimitSeconds,
      closeCustomQuoteMenu,
      startMemberDepositCheckout,
      openGuestDepositCheckout,
      product.id,
      product.title,
      product.customPricing?.pricing_mode,
      product.customPricing?.deposit_cents,
      product.customPricing?.currency_code,
      product.currencyCode,
    ]
  )

  const depositContextValue = useMemo(
    () => ({
      eligible: showSelfServeDeposit,
      depositAmountLabel,
      busy: depositAuthBusy,
      onStartDeposit: handleStartDepositClick,
    }),
    [
      showSelfServeDeposit,
      depositAmountLabel,
      depositAuthBusy,
      handleStartDepositClick,
    ]
  )

  const stickyBarVisible = shouldShowPdpStickyBar({
    primaryCtaScrolledPast,
    footerVisible,
    lightboxOpen,
    cartDrawerOpen,
  })

  const categoryLabel = useMemo(
    () => resolveCustomCategoryLabel(product.categories),
    [product.categories]
  )
  const showBestSellerBadge = useMemo(
    () => isBestSellerProduct(product),
    [product]
  )

  const summaryText = useMemo(() => {
    if (product.subtitle && product.subtitle.trim()) {
      return product.subtitle.trim()
    }
    const fromShort = extractPlainSummary(product.shortDescriptionBlocks)
    if (fromShort) return fromShort
    return extractPlainSummary(product.descriptionBlocks)
  }, [
    product.subtitle,
    product.shortDescriptionBlocks,
    product.descriptionBlocks,
  ])

  const fullDescriptionPlain = useMemo(
    () => extractPlainSummary(product.descriptionBlocks, 0),
    [product.descriptionBlocks]
  )
  const hasAdditionalFullDescription = useMemo(() => {
    if (product.descriptionBlocks.length === 0 || !fullDescriptionPlain) {
      return false
    }
    const normSummary = summaryText.replace(/\s+/g, ' ').trim().toLowerCase()
    const normFull = fullDescriptionPlain.replace(/\s+/g, ' ').trim().toLowerCase()
    return normFull.length > 0 && normFull !== normSummary && !normSummary.includes(normFull)
  }, [product.descriptionBlocks.length, fullDescriptionPlain, summaryText])
  const hasDesktopExpandableDesc =
    hasAdditionalFullDescription || summaryText.length > 220
  const hasMobileExpandableDesc =
    hasDesktopExpandableDesc || summaryText.length > 120

  const handleQuotePanelClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('a')) return
      const pointerType =
        typeof (event.nativeEvent as PointerEvent).pointerType === 'string'
          ? (event.nativeEvent as PointerEvent).pointerType
          : ''
      if (
        shouldSuppressAccidentalChannelClick(quoteOpenGuardRef.current, {
          now: performance.now(),
          detail: event.detail,
          clientX: event.clientX,
          clientY: event.clientY,
          pointerType,
        })
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
    []
  )

  const stickyThumbnailUrl = useMemo(() => {
    const firstImg = slides.find((m) => m.type === 'image')?.url
    if (firstImg) return firstImg
    return slides.find((m) => m.posterUrl)?.posterUrl ?? null
  }, [slides])

  const safeFavoritesCount = normalizeFavoritesCount(favoritesCount)
  const hasFavorites = safeFavoritesCount > 0
  const dotIndices = useMemo(
    () => computeVisibleDotIndices(slides.length, safeIndex, 7),
    [slides.length, safeIndex]
  )
  const compactDotIndexSet = useMemo(
    () => new Set(computeVisibleDotIndices(slides.length, safeIndex, 4)),
    [slides.length, safeIndex]
  )

  const handleWatchVideoToggle = () => {
    if (firstVideoIndex < 0) return
    if (activeSlide.type === 'video') {
      if (firstImageIndex >= 0) {
        setActiveSlideIndex(firstImageIndex)
      } else {
        trackProductInteraction({ event: 'watch_video_click' })
        setLightboxOpen(true)
      }
      return
    }
    trackProductInteraction({ event: 'watch_video_click' })
    setActiveSlideIndex(firstVideoIndex)
  }

  return (
    <div data-custom-pdp-hybrid="true" className="w-full bg-white text-[#111111]">
      {/* Section 1: C3 Full-Bleed Obsidian Lookbook Theater (#060606) */}
      <section
        ref={theaterRef}
        aria-label="Product lookbook gallery"
        tabIndex={hasMultipleSlides ? 0 : undefined}
        data-testid="custom-pdp-theater"
        data-behavior-module="first_screen"
        data-slide-count={slides.length}
        data-active-slide={safeIndex}
        onKeyDown={handleTheaterKeyDown}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={(e) => handleTouchEnd(e, false)}
        onTouchCancel={(e) => handleTouchEnd(e, true)}
        className="relative w-full h-[320px] sm:h-[410px] bg-[#060606] flex items-center justify-center overflow-hidden select-none touch-pan-y focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/70"
      >
        {/* Slides Track */}
        <div className="relative flex h-full w-full items-center justify-center">
          {/* Left Peek Frame (only when a distinct prev frame exists, desktop) */}
          {leftPeekIndex !== null ? (
            <PeekFrame
              slide={slides[leftPeekIndex]}
              side="left"
              onClick={() => { trackProductInteraction({ event: 'pdp_gallery_interact', action: 'swipe' }); setActiveSlideIndex(leftPeekIndex) }}
              ariaLabel="View previous photo"
            />
          ) : null}

          {/* Center Hero Frame (strictly zero overlay badges on media) */}
          <div
            data-testid="custom-pdp-theater-main"
            className="relative z-[2] h-full w-[310px] sm:w-[560px] max-w-full shrink-0 flex items-center justify-center overflow-hidden bg-[#060606]"
          >
            {activeSlide.type === 'video' ? (
              <video
                preload="none"
                ref={stageVideoRef}
                key={activeSlide.url}
                src={activeSlide.url}
                poster={activeSlide.posterUrl ?? undefined}
                aria-label={activeSlide.alt || product.title}
                controls
                autoPlay={!lightboxOpen}
                playsInline
                muted
                loop
                onPlay={(event) => {
                  if (lightboxOpen) {
                    event.currentTarget.pause()
                  }
                }}
                data-testid="custom-pdp-theater-video"
                data-track-id="product_video"
                className="h-full w-full object-contain bg-[#060606] block"
              />
            ) : (
              <button
                type="button"
                onClick={() => { trackProductInteraction({ event: 'pdp_gallery_interact', action: 'zoom' }); setLightboxOpen(true) }}
                aria-label={`Zoom ${product.title} photo`}
                data-testid="custom-pdp-theater-zoom-trigger"
                className="block h-full w-full border-0 bg-transparent p-0 cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/80"
              >
                <SafeMediaImage
                  src={activeSlide.url}
                  alt={activeSlide.alt || product.title}
                  loading={safeIndex === 0 ? 'eager' : 'lazy'}
                  className="h-full w-full object-cover object-center block"
                />
              </button>
            )}
          </div>

          {/* Right Peek Frame (only when a distinct next frame exists) */}
          {rightPeekIndex !== null ? (
            <PeekFrame
              slide={slides[rightPeekIndex]}
              side="right"
              onClick={() => { trackProductInteraction({ event: 'pdp_gallery_interact', action: 'swipe' }); setActiveSlideIndex(rightPeekIndex) }}
              ariaLabel="View next photo"
            />
          ) : null}
        </div>

        {/* Soft Obsidian Edge Vignettes (pure solid CSS gradients, zero blur) */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 z-[3] w-[32px] sm:w-[180px]"
          style={{
            background:
              'linear-gradient(90deg, #060606 10%, rgba(6,6,6,0) 100%)',
          }}
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 z-[3] w-[44px] sm:w-[180px]"
          style={{
            background:
              'linear-gradient(270deg, #060606 10%, rgba(6,6,6,0) 100%)',
          }}
        />

        {/* Desktop Prev / Next Controls (only for multi-slide products) */}
        {hasMultipleSlides ? (
          <>
            <button
              type="button"
              onClick={() => stepSlide(-1)}
              aria-label="Previous product media"
              data-testid="custom-pdp-theater-prev"
              className="hidden sm:inline-flex absolute left-[28px] top-1/2 -translate-y-1/2 z-[5] h-10 w-10 items-center justify-center rounded-full border border-white/22 bg-[#121212] text-white hover:bg-[#1f1f1f] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition-colors cursor-pointer"
            >
              <ChevronLeft className="h-[18px] w-[18px]" strokeWidth={1.85} />
            </button>
            <button
              type="button"
              onClick={() => stepSlide(1)}
              aria-label="Next product media"
              data-testid="custom-pdp-theater-next"
              className="hidden sm:inline-flex absolute right-[28px] top-1/2 -translate-y-1/2 z-[5] h-10 w-10 items-center justify-center rounded-full border border-white/22 bg-[#121212] text-white hover:bg-[#1f1f1f] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition-colors cursor-pointer"
            >
              <ChevronRight className="h-[18px] w-[18px]" strokeWidth={1.85} />
            </button>
          </>
        ) : null}

        {/* Shared Responsive Bottom Controls Row (zero overlap at 360px, centered pill + right Watch Video on >=sm) */}
        {hasMultipleSlides || firstVideoIndex >= 0 ? (
          <div
            data-testid="custom-pdp-theater-bottom-bar"
            className={`pointer-events-none absolute inset-x-0 bottom-3 sm:bottom-4 z-[5] px-3 sm:px-[28px] flex items-center gap-2 ${
              hasMultipleSlides && firstVideoIndex >= 0
                ? 'justify-between sm:justify-center'
                : firstVideoIndex >= 0
                  ? 'justify-end'
                  : 'justify-center'
            }`}
          >
            {hasMultipleSlides ? (
              <div
                data-testid="custom-pdp-theater-controls"
                className="pointer-events-auto flex items-center gap-2 sm:gap-2.5 rounded-full border border-white/16 bg-[#111111] px-2.5 sm:px-3.5 py-[5px] sm:py-1.5 shrink-0"
              >
                <div className="flex items-center gap-1 sm:gap-1.5">
                  {dotIndices.map((idx) => {
                    const isActive = idx === safeIndex
                    const hideOnCompact =
                      firstVideoIndex >= 0 &&
                      dotIndices.length > 4 &&
                      !compactDotIndexSet.has(idx)
                    return (
                      <button
                        key={slides[idx]?.id ?? idx}
                        type="button"
                        onClick={() => { trackProductInteraction({ event: 'pdp_gallery_interact', action: 'swipe' }); setActiveSlideIndex(idx) }}
                        aria-label={`View slide ${idx + 1} of ${slides.length}`}
                        aria-pressed={isActive}
                        className={`${
                          hideOnCompact ? 'hidden sm:inline-block' : 'inline-block'
                        } h-[6px] rounded-full border-0 p-0 transition-all cursor-pointer ${
                          isActive
                            ? 'w-4 bg-white'
                            : 'w-[6px] bg-white/35 hover:bg-white/60'
                        }`}
                      />
                    )
                  })}
                </div>
                <span
                  data-testid="custom-pdp-theater-counter"
                  aria-live="polite"
                  className="text-[11px] sm:text-[11.5px] font-medium tracking-[0.03em] text-white/85 tabular-nums whitespace-nowrap"
                >
                  {safeIndex + 1} / {slides.length}
                </span>
              </div>
            ) : null}

            {firstVideoIndex >= 0 ? (
              <button
                type="button"
                onClick={handleWatchVideoToggle}
                aria-pressed={activeSlide.type === 'video'}
                data-testid="custom-pdp-watch-video"
                className="pointer-events-auto sm:absolute sm:right-[28px] inline-flex items-center gap-1.5 rounded-full border border-white/22 bg-[#111111] px-2.5 sm:px-3 py-[5px] sm:py-1.5 text-[11px] sm:text-[12px] font-medium text-white hover:bg-[#222222] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <svg
                  aria-hidden="true"
                  width="11"
                  height="11"
                  viewBox="0 0 12 12"
                  fill="currentColor"
                  className="shrink-0"
                >
                  <polygon points="2,1 11,6 2,11" />
                </svg>
                <span>
                  {activeSlide.type === 'video' && firstImageIndex >= 0
                    ? 'View Photos'
                    : 'Watch Video'}
                </span>
              </button>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Sections 2 & 3 Container (max-w-[1180px] centered) */}
      <div className="mx-auto max-w-[1180px] px-4 sm:px-8 pt-[18px] sm:pt-8 pb-16 sm:pb-20">
        {/* Section 2: C1 Wide Split Editorial Header & Quote Bar */}
        <section
          id="pdp-buy-box"
          data-testid="custom-pdp-editorial-split"
          data-behavior-module="pdp_editorial_details"
          className={`grid grid-cols-1 md:grid-cols-[1fr_auto] gap-3.5 md:gap-12 items-start pb-[18px] md:pb-7 border-b border-[#EAE7E1] ${
            customQuoteMenuOpen ? 'relative z-[39]' : ''
          }`}
        >
          {/* Left Editorial Identity */}
          <div className="min-w-0">
            <div
              data-testid="pdp-eyebrow-row"
              className="flex flex-wrap items-center gap-2 mb-1.5 sm:mb-2.5 text-[11px] sm:text-[12px] font-medium uppercase tracking-[0.04em] text-[#6B6862]"
            >
              <span data-testid="pdp-eyebrow-label">Custom</span>
              {categoryLabel ? (
                <>
                  <span aria-hidden="true">&middot;</span>
                  <span data-testid="custom-pdp-category-label">
                    {categoryLabel}
                  </span>
                </>
              ) : null}
              {showBestSellerBadge ? (
                <span
                  data-testid="custom-pdp-bestseller-badge"
                  className="rounded-full border border-[#E5E2DC] bg-[#F7F6F3] px-[9px] py-[2px] text-[11px] font-medium tracking-[0.02em] text-[#111111] normal-case"
                >
                  Best Seller
                </span>
              ) : null}
            </div>

            <h1 className="m-0 mb-2 sm:mb-2.5 max-w-[680px] min-w-0 break-words [overflow-wrap:anywhere] text-[21px] sm:text-[28px] leading-[1.22] font-bold tracking-[-0.02em] text-[#111111]">
              {product.title}
            </h1>

            {summaryText ? (
              <div className="max-w-[660px] min-w-0">
                {descExpanded && product.descriptionBlocks.length > 0 ? (
                  <div
                    data-testid="custom-pdp-description-expanded"
                    className="space-y-2 text-[13.5px] sm:text-[14.5px] leading-[1.62] text-[#55524D] min-w-0 break-words [overflow-wrap:anywhere]"
                  >
                    {product.subtitle && product.subtitle.trim() ? (
                      <p className="m-0 font-medium text-[#111111] break-words [overflow-wrap:anywhere]">
                        {product.subtitle.trim()}
                      </p>
                    ) : null}
                    <StructuredBlocksView blocks={product.descriptionBlocks} />
                  </div>
                ) : (
                  <p
                    data-testid="custom-pdp-description"
                    className={`m-0 text-[13.5px] sm:text-[14.5px] leading-[1.5] sm:leading-[1.62] text-[#55524D] break-words [overflow-wrap:anywhere] ${
                      descExpanded ? '' : 'line-clamp-2 sm:line-clamp-3'
                    }`}
                  >
                    {summaryText}
                  </p>
                )}
                {hasMobileExpandableDesc ? (
                  <button
                    type="button"
                    onClick={() => setDescExpanded((v) => !v)}
                    aria-expanded={descExpanded}
                    data-testid="custom-pdp-description-toggle"
                    className={`mt-1.5 items-center border-0 bg-transparent p-0 text-[12.5px] font-medium text-[#111111] underline decoration-[#C5C0B6] underline-offset-4 hover:decoration-[#111111] transition-colors cursor-pointer ${
                      hasDesktopExpandableDesc ? 'inline-flex' : 'inline-flex sm:hidden'
                    }`}
                  >
                    {descExpanded ? 'Show less' : 'Read more'}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Right Quote & Action Box */}
          <div
            data-custom-pricing-kind={customPricingDisplay?.kind ?? 'quote_only'}
            data-pdp-quote-protected-zone="true"
            data-track-id="price_section"
            className="w-full md:w-auto md:min-w-[310px] flex flex-col items-start md:items-end text-left md:text-right min-w-0"
          >
            <div
              data-testid="pdp-price"
              className="text-[17px] sm:text-[21px] font-bold leading-[1.2] tracking-[-0.015em] text-[#111111] tabular-nums"
            >
              {priceState.label}
            </div>

            {customPricingDisplay?.deposit_amount_label ? (
              <p
                data-testid="pdp-custom-deposit-label"
                className="m-0 mt-1 text-[12px] sm:text-[13px] leading-[1.4] text-[#6B6862] tabular-nums"
              >
                Start with{' '}
                <strong className="font-semibold text-[#111111]">
                  {customPricingDisplay.deposit_amount_label} deposit
                </strong>
                {' · '}
                <span data-testid="pdp-custom-deposit-credit-note">
                  100% credited
                </span>
              </p>
            ) : null}

            {estimatedPriceNote ? (
              <p
                data-testid="pdp-custom-price-note"
                className="m-0 mt-1.5 w-full max-w-full md:w-auto md:max-w-[340px] min-w-0 text-[12px] leading-[1.45] text-[#6B6862] break-words [overflow-wrap:anywhere]"
              >
                {estimatedPriceNote}
              </p>
            ) : null}

            <div
              ref={primaryCtaRef}
              data-pdp-primary-cta-row="true"
              className={
                showSelfServeDeposit
                  ? 'mt-3 sm:mt-4 flex flex-col gap-2.5 w-full md:w-[310px]'
                  : 'relative mt-3 sm:mt-4 flex items-center gap-2.5 w-full md:w-fit md:justify-end'
              }
            >
              {showSelfServeDeposit && depositAmountLabel ? (
                <button
                  ref={heroDepositButtonRef}
                  type="button"
                  disabled={
                    depositAuthBusy ||
                    depositRateLimitSeconds > 0 ||
                    depositError?.kind === 'unavailable_quote_fallback'
                  }
                  aria-busy={depositAuthBusy}
                  data-testid="pdp-self-serve-deposit-cta"
                  onClick={(event) =>
                    handleStartDepositClick(event.currentTarget, 'hero')
                  }
                  className="inline-flex h-[44px] w-full items-center justify-center gap-2 rounded-full border-0 bg-[#111111] px-6 text-[14px] font-semibold text-white hover:bg-[#262626] disabled:opacity-65 disabled:cursor-wait focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 transition-colors cursor-pointer whitespace-nowrap tabular-nums"
                >
                  {depositAuthBusy ? (
                    <Loader2
                      className="h-4 w-4 animate-spin shrink-0"
                      strokeWidth={2}
                    />
                  ) : null}
                  <span>
                    {depositNavigating
                      ? 'Opening Secure Checkout…'
                      : depositAuthBusy
                        ? 'Preparing Checkout…'
                        : depositRateLimitSeconds > 0
                          ? `Try again in ${depositRateLimitSeconds}s`
                          : `Pay ${depositAmountLabel} Deposit to Start`}
                  </span>
                </button>
              ) : null}

              <div
                className={
                  showSelfServeDeposit
                    ? 'relative flex items-center gap-2.5 w-full'
                    : 'contents'
                }
              >
                <button
                  ref={customQuoteTriggerRef}
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={customQuoteMenuOpen}
                  aria-controls={
                    customQuoteMenuOpen ? customQuotePanelId : undefined
                  }
                  data-testid="pdp-custom-quote-cta"
                  data-track-id="get_price_cta"
                  onClick={(event) => {
                    const pointerType =
                      typeof (event.nativeEvent as PointerEvent).pointerType ===
                      'string'
                        ? (event.nativeEvent as PointerEvent).pointerType
                        : ''
                    if (customQuoteMenuOpen) {
                      if (
                        shouldSuppressAccidentalChannelClick(
                          quoteOpenGuardRef.current,
                          {
                            now: performance.now(),
                            detail: event.detail,
                            clientX: event.clientX,
                            clientY: event.clientY,
                            pointerType,
                          }
                        )
                      ) {
                        event.preventDefault()
                        return
                      }
                      closeCustomQuoteMenu(true)
                      return
                    }
                    const isPointerOpen =
                      event.detail > 0 ||
                      pointerType === 'mouse' ||
                      pointerType === 'touch' ||
                      pointerType === 'pen'
                    quoteOpenGuardRef.current = isPointerOpen
                      ? {
                          openedAt: performance.now(),
                          x: event.clientX,
                          y: event.clientY,
                        }
                      : null
                    syncCustomQuotePlacement()
                    notifyContactMenuOpened('pdp_custom_quote_cta')
                    trackQuoteOpen()
                    setCustomQuoteMenuOpen(true)
                  }}
                  className={
                    showSelfServeDeposit
                      ? 'inline-flex h-[44px] flex-1 min-w-0 items-center justify-center rounded-full border border-[#111111] bg-white px-4 text-[13.5px] font-semibold text-[#111111] hover:bg-[#F7F6F3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 transition-colors cursor-pointer whitespace-nowrap'
                      : 'inline-flex h-[44px] flex-1 md:flex-none md:w-[224px] min-w-0 items-center justify-center rounded-full border-0 bg-[#111111] px-6 sm:px-[34px] text-[14px] font-semibold text-white hover:bg-[#262626] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 transition-colors cursor-pointer whitespace-nowrap'
                  }
                >
                  <span>
                    {showSelfServeDeposit
                      ? 'Request a Custom Quote'
                      : 'Get Price'}
                  </span>
                </button>

                {/* Real-Time Synced Wishlist Pill (Item 241) */}
                <button
                  type="button"
                  data-testid="pdp-wishlist-button"
                  data-saved={savedInWishlist ? 'true' : 'false'}
                  onClick={() => void handleWishlistClick()}
                  disabled={wishlistBusy}
                  aria-label={
                    hasFavorites
                      ? `${savedInWishlist ? 'Remove from wishlist' : 'Save to wishlist'} (${formatFavoritesAriaLabel(safeFavoritesCount)})`
                      : savedInWishlist
                        ? 'Remove from wishlist'
                        : 'Save to wishlist'
                  }
                  aria-pressed={savedInWishlist}
                  className={`inline-flex h-[44px] shrink-0 items-center justify-center rounded-full border bg-white text-[13.5px] font-semibold tabular-nums transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 ${
                    hasFavorites ? 'px-4 gap-1.5' : 'w-[44px]'
                  } ${
                    savedInWishlist
                      ? 'border-[#111111] text-[#111111]'
                      : 'border-[#DFDCD5] text-[#111111] hover:border-[#111111]'
                  }`}
                >
                  <Heart
                    aria-hidden="true"
                    className={`h-[15px] w-[15px] shrink-0 ${
                      savedInWishlist
                        ? 'fill-[#C81E1E] text-[#C81E1E]'
                        : 'text-[#111111]'
                    }`}
                    strokeWidth={1.8}
                  />
                  {hasFavorites ? (
                    <span
                      data-testid="pdp-favorites-count"
                      className="leading-none whitespace-nowrap"
                    >
                      {formatFavoritesCount(safeFavoritesCount)}
                    </span>
                  ) : null}
                </button>

                {/* In-Place Anchored Contact Channel Menu Panel (Item 257) */}
                {customQuoteMenuOpen ? (
                  <div
                    data-testid="pdp-custom-quote-popover-anchor"
                    data-placement={customQuotePlacement}
                    className={`absolute left-0 z-[39] w-full sm:w-[320px] max-w-[calc(100vw-32px)] text-left ${
                      customQuotePlacement === 'top'
                        ? 'bottom-full mb-2.5'
                        : 'top-full mt-2.5'
                    }`}
                  >
                    <ContactChannelMenuPanel
                    trackingPlacement="pdp_custom_cta"
                    productHandle={product.handle}
                      id={customQuotePanelId}
                      panelRef={customQuotePanelRef}
                      bodyRef={customQuoteBodyRef}
                      pageType="pdp_custom"
                      productId={product.id}
                      productContext={{
                        productId: product.id,
                        handle: product.handle,
                        title: product.title,
                        imageUrl: stickyThumbnailUrl ?? undefined,
                      }}
                      testIdPrefix="pdp-custom-quote"
                      placement={customQuotePlacement}
                      style={
                        customQuoteMaxHeightPx
                          ? { maxHeight: `${customQuoteMaxHeightPx}px` }
                          : undefined
                      }
                      onClickCapture={handleQuotePanelClickCapture}
                      onChannelSelect={() => closeCustomQuoteMenu(false)}
                      onNavigateLinkClick={() => closeCustomQuoteMenu(false)}
                      className="w-full"
                    />
                  </div>
                ) : null}
              </div>
            </div>

            {depositError ? (
              <div
                ref={depositErrorRef}
                role="alert"
                data-testid="self-serve-deposit-error"
                data-error-kind={depositError.kind}
                className="mt-2.5 w-full md:w-[310px] rounded-xl border border-[#111111] bg-[#F7F6F3] px-3.5 py-2.5 text-left space-y-2"
              >
                <p className="m-0 text-[12px] leading-[1.45] font-medium text-[#111111]">
                  {depositError.kind === 'rate_limited' &&
                  depositRateLimitSeconds > 0
                    ? `You’ve made several attempts in a short time. Please wait ${depositRateLimitSeconds} second${depositRateLimitSeconds === 1 ? '' : 's'} and try again.`
                    : depositError.message}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {depositError.kind === 'unavailable_quote_fallback' ? (
                    <button
                      type="button"
                      data-testid="self-serve-deposit-fallback-quote"
                      onClick={handleDepositFallbackQuote}
                      className="rounded-full bg-[#111111] px-3.5 py-1 text-[11.5px] font-semibold text-white hover:bg-[#262626] transition-colors cursor-pointer"
                    >
                      Request a Custom Quote
                    </button>
                  ) : depositError.kind === 'invalid_email' ? (
                    <>
                      <Link
                        href="/account/profile"
                        prefetch={false}
                        className="rounded-full bg-[#111111] px-3.5 py-1 text-[11.5px] font-semibold text-white no-underline hover:bg-[#262626] transition-colors"
                      >
                        Update Account Email
                      </Link>
                      <button
                        type="button"
                        onClick={openGuestDepositCheckout}
                        className="rounded-full border border-[#111111] bg-white px-3.5 py-1 text-[11.5px] font-semibold text-[#111111] hover:bg-[#F0F0F0] transition-colors cursor-pointer"
                      >
                        Continue as a guest
                      </button>
                    </>
                  ) : depositRateLimitSeconds === 0 ? (
                    <button
                      type="button"
                      onClick={() =>
                        handleStartDepositClick(heroDepositButtonRef.current)
                      }
                      className="rounded-full bg-[#111111] px-3.5 py-1 text-[11.5px] font-semibold text-white hover:bg-[#262626] transition-colors cursor-pointer"
                    >
                      Try Again
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* No-JS Native Fallback Link to /contact */}
            <noscript>
              <a
                href="/contact"
                className="mt-2 inline-block text-[12px] font-medium text-[#111111] underline"
              >
                Contact 365D4U for a custom quote
              </a>
            </noscript>

            {wishlistMessage ? (
              <p
                role="status"
                className="m-0 mt-2.5 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] px-3.5 py-2 text-[12.5px] font-medium text-[#111111] text-left"
              >
                {wishlistMessage}
              </p>
            ) : null}
          </div>
        </section>

        {/* Section 3: Streamed C1 5-Pill Tab Bar & Community Interaction Flow */}
        <CustomDepositActionProvider value={depositContextValue}>
          {children}
        </CustomDepositActionProvider>
      </div>

      {/* Fullscreen Zoom & Video Cinema Lightbox */}
      <ProductGalleryLightbox
        open={lightboxOpen}
        onOpenChange={setLightboxOpen}
        slides={slides}
        activeIndex={safeIndex}
        onIndexChange={setActiveSlideIndex}
        productTitle={product.title}
      />

      {/* Lightweight Scroll-Down Sticky Bottom Action Bar (reuses shared contact menu, zero S2 overlap) */}
      <ProductStickyActionBar
        productHandle={product.handle}
        visible={stickyBarVisible}
        productId={product.id}
        productTitle={product.title}
        thumbnailUrl={stickyThumbnailUrl}
        priceState={priceState}
        selectedOptions={{}}
        optionGroups={[]}
        selection={{}}
        inStock={true}
        quantity={1}
        onQuantityChange={() => {}}
        isSubmitting={false}
        onAddToBag={() => {}}
        onEditOptions={() => {
          theaterRef.current?.scrollIntoView({ behavior: 'smooth' })
        }}
        onAskAtelier={() => {
          document
            .getElementById('questions-discussion')
            ?.scrollIntoView({ behavior: 'smooth' })
        }}
        customQuoteCtaLabel="Get Price"
        savedInWishlist={savedInWishlist}
        favoritesCount={favoritesCount}
        wishlistBusy={wishlistBusy}
        onWishlistClick={() => void handleWishlistClick()}
      />
    </div>
  )
}
