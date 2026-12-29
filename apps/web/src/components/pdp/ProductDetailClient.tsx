'use client'

import { DeferredVideo } from '@/components/storefront/DeferredVideo'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ChevronLeft,
  ChevronRight,
  Heart,
  Loader2,
  Maximize2,
  Minus,
  Package,
  Play,
  Plus,
  Ruler,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  ZoomIn,
} from 'lucide-react'
import { useCart } from '@/components/cart/CartProvider'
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
import {
  ANCHORED_CONTACT_PANEL_ESTIMATED_HEIGHT_PX,
  notifyContactMenuOpened,
  resolveAnchoredContactPopoverPlacement,
  subscribeContactMenuOpened,
  type AnchoredContactPopoverPlacement,
} from '@/lib/floating-contact-bus'
import {
  PDP_INTERACTION_TAB_EVENT,
  setPendingPdpInteractionIntent,
  type PdpInteractionTab,
} from '@/lib/pdp-reviews-qa'
import {
  isColorOptionGroup,
  resolveColorSwatch,
  resolvePdpPriceState,
  shouldUseSegmentedOptionBar,
} from '@/lib/pdp-option-swatches'
import {
  evaluateStickyTrigger,
  getFallbackHeaderBottomPx,
  PDP_STICKY_BAR_COMPACT_VIEWPORT_BREAKPOINT_PX,
  shouldShowPdpStickyBar,
} from '@/lib/pdp-sticky-bar'
import {
  detectSwipeAxis,
  INLINE_HOVER_ZOOM,
  resolveSwipeDirection,
  stepSlideIndex,
  type SwipeAxis,
} from '@/lib/pdp-zoom-math'
import { StoreApiError, subscribeSessionChanges } from '@/lib/store-api'
import {
  formatFavoritesAriaLabel,
  formatFavoritesCount,
  normalizeFavoritesCount,
  parseMajorToCents,
} from '@/lib/format'
import {
  navigateRespectingPrivacyBoundary,
  trackAddToWishlist,
  trackViewItem, registerProductContext, trackProductInteraction, trackQuoteOpen,
} from '@/lib/tracking'
import type {
  ProductDetailView,
  ProductMediaItem,
  ProductVariantView,
} from '@/lib/catalog-api'

export interface ProductDetailClientProps {
  product: ProductDetailView
  wishlistPending?: boolean
}

const CUSTOM_ORDER_PROCESS_STEPS = [
  { number: '01', label: 'Sketch' },
  { number: '02', label: '3D CAD' },
  { number: '03', label: 'Crafting' },
  { number: '04', label: 'Insured Ship' },
] as const

function findMatchingVariant(
  variants: ProductVariantView[],
  selection: Record<string, string>
): ProductVariantView | null {
  const entries = Object.entries(selection)
  if (entries.length === 0) return variants[0] ?? null
  return (
    variants.find((v) =>
      entries.every(([optId, val]) => v.options[optId] === val)
    ) ?? null
  )
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function canUseDesktopInlineLoupe(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  if (prefersReducedMotion()) {
    return false
  }
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches
}

interface StageSwipeSession {
  source: 'touch' | 'pointer'
  touchId: number | null
  pointerId: number | null
  startX: number
  startY: number
  lastX: number
  lastY: number
  startTime: number
  axis: SwipeAxis
  maxAbsDx: number
  maxDistance: number
  containerWidth: number
  aborted: boolean
}

function isStageControlTarget(target: EventTarget | null): boolean {
  return (
    typeof Element !== 'undefined' &&
    target instanceof Element &&
    target.closest('[data-pdp-stage-control="true"]') !== null
  )
}

function clampSwipeDragOffset(dx: number, containerWidth: number): number {
  const safeWidth = containerWidth > 0 ? containerWidth : 360
  const maxDrag = Math.max(48, safeWidth * 0.35)
  return Math.max(-maxDrag, Math.min(maxDrag, dx))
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

export function ProductDetailClient({
  product,
  wishlistPending = false,
}: ProductDetailClientProps) {
  const router = useRouter()
  const { addItem, drawerOpen: cartDrawerOpen } = useCart()

  // Gallery state
  const [activeMediaIndex, setActiveMediaIndex] = useState(0)
  const [zoomOpen, setZoomOpen] = useState(false)
  const [overrideVariantImage, setOverrideVariantImage] = useState<string | null>(
    null
  )
  const [inlineZoomActive, setInlineZoomActive] = useState(false)
  const [swipeDragX, setSwipeDragX] = useState(0)
  const [swipeAnimating, setSwipeAnimating] = useState(false)
  const mainStageRef = useRef<HTMLDivElement | null>(null)
  const inlineZoomLayerRef = useRef<HTMLDivElement | null>(null)
  const inlineZoomRafRef = useRef<number | null>(null)
  const pendingOriginRef = useRef<{ xPct: number; yPct: number } | null>(null)
  const swipeSessionRef = useRef<StageSwipeSession | null>(null)
  const suppressStageClickUntilRef = useRef(0)
  const thumbnailRefs = useRef<Array<HTMLButtonElement | null>>([])
  const hasMountedThumbSyncRef = useRef(false)

  // Standard variant selection & quantity state
  const [selection, setSelection] = useState<Record<string, string>>(
    () => product.defaultSelection
  )
  const [quantity, setQuantity] = useState(1)
  const [addingToBag, setAddingToBag] = useState(false)
  const [bagError, setBagError] = useState<string | null>(null)

  // Wishlist state (strictly no customer auth session probe on public PDP mount)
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
      if (!isMountedRef.current || activeProductRef.current.id !== targetProductId) {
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

  // Sticky bottom action bar visibility state
  const primaryCtaRef = useRef<HTMLDivElement | null>(null)
  const [primaryCtaScrolledPast, setPrimaryCtaScrolledPast] = useState(false)
  const [footerVisible, setFooterVisible] = useState(false)

  // In-place anchored custom quote contact channel menu state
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

  const syncCustomQuotePlacement = useCallback(() => {
    if (typeof window === 'undefined' || !primaryCtaRef.current) return
    const anchorRect = primaryCtaRef.current.getBoundingClientRect()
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
    if (!product.isCustomQuote) return
    return subscribeContactMenuOpened('pdp_custom_quote_cta', () => {
      closeCustomQuoteMenu(false)
    })
  }, [product.isCustomQuote, closeCustomQuoteMenu])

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

  const selectedVariant = useMemo(() => {
    if (product.isCustomQuote) return null
    return findMatchingVariant(product.variants, selection)
  }, [product.isCustomQuote, product.variants, selection])

  const viewItemId = (!product.isCustomQuote && findMatchingVariant(product.variants, product.defaultSelection)?.id) || product.id
  useEffect(() => registerProductContext({
    item_id: viewItemId, item_name: product.title,
    pricing_mode: product.isCustomQuote ? 'custom_quote' : 'standard', page_type: 'product',
  }), [viewItemId, product.title, product.isCustomQuote])

  const trackedViewProductIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (trackedViewProductIdRef.current === product.id) return
    trackedViewProductIdRef.current = product.id

    const initialVariant = product.isCustomQuote
      ? null
      : findMatchingVariant(product.variants, product.defaultSelection)
    const variantPriceCents = initialVariant?.price
      ? parseMajorToCents(initialVariant.price, { allowZero: true })
      : product.minPrice
        ? parseMajorToCents(product.minPrice, { allowZero: true })
        : null
    // P2-07: Only use estimated item total for custom quote price_cents; NEVER substitute
    // a starter deposit as unit price when no item estimate is configured.
    const customPriceCents = product.isCustomQuote
      ? (product.customPricing?.estimated_total_min_cents ?? null)
      : null
    const resolvedPriceCents =
      product.isCustomQuote
        ? customPriceCents
        : variantPriceCents !== null && variantPriceCents >= 0
          ? variantPriceCents
          : null

    trackViewItem?.({
      productId: product.id,
      handle: product.handle,
      title: product.title,
      isCustomQuote: product.isCustomQuote,
      variantId: initialVariant?.id ?? null,
      sku: initialVariant?.sku ?? null,
      priceCents: resolvedPriceCents,
      estimatedMaxCents: product.customPricing?.estimated_total_max_cents ?? null,
      depositCents: product.customPricing?.deposit_cents ?? null,
      estimatedPriceLabel: product.customPricing?.estimated_price_note ?? null,
      currency:
        product.customPricing?.currency_code ??
        initialVariant?.currencyCode ??
        product.currencyCode ??
        'USD',
    })
  }, [product])

  // Sync variant-specific image when switching options
  useEffect(() => {
    if (!selectedVariant?.image) {
      setOverrideVariantImage(null)
      return
    }
    const existingIdx = product.media.findIndex(
      (m) => m.type === 'image' && m.url === selectedVariant.image
    )
    if (existingIdx >= 0) {
      setOverrideVariantImage(null)
      setActiveMediaIndex(existingIdx)
    } else {
      setOverrideVariantImage(selectedVariant.image)
    }
  }, [selectedVariant, product.media])

  // Complete pending wishlist save ONLY when explicitly returning from `/account/login?next=/product/<handle>?wishlist=pending`
  // Uses idempotent `action: "save"` and clears the pending intent ONLY after server confirmation.
  useEffect(() => {
    if (resumedIntentRef.current) return
    if (!wishlistPending) return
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
        pendingCount: currentSnapshot.confirmed?.saved ? baseCount : baseCount + 1,
        reqEpoch,
      })
    }
    void (async () => {
      try {
        const res = await replayPendingWishlistSave(product.id)
        if (!isWishlistSessionEpochCurrent(reqEpoch)) {
          return
        }
        if (!res.replayed) {
          endInFlightWishlistMutation(requestProductId, reqEpoch)
          return
        }
        if (res.ok) {
          const resolvedCount = normalizeFavoritesCount(res.favoritesCount)
          const written = writeConfirmedWishlistState(
            requestProductId,
            {
              saved: res.saved,
              favoritesCount: resolvedCount,
            },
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
            const parsedPrice = selectedVariant?.price
              ? parseMajorToCents(selectedVariant.price, { allowZero: true })
              : null
            trackAddToWishlist?.({
              productId: requestProductId,
              handle: requestHandle,
              title: product.title,
              variantId: selectedVariant?.id ?? null,
              sku: selectedVariant?.sku ?? null,
              priceCents:
                product.isCustomQuote
                  ? (product.customPricing?.estimated_total_min_cents ?? null)
                  : parsedPrice !== null && parsedPrice >= 0
                    ? parsedPrice
                    : null,
              depositCents: product.customPricing?.deposit_cents ?? null,
              isCustomQuote: product.isCustomQuote,
              currency:
                selectedVariant?.currencyCode ??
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
        if (!isStillActiveProduct(requestProductId, requestHandle)) {
          return
        }
        resumedIntentRef.current = false
        if (res.error instanceof StoreApiError && res.error.status === 401) {
          setWishlistMessage('Please sign in to save this piece to your wishlist.')
        } else {
          setWishlistMessage(
            'Unable to save this piece right now. Please tap the heart icon to try again.'
          )
        }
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
  }, [product.id, product.handle, router, wishlistPending, isStillActiveProduct])

  const handleOptionSelect = (optionId: string, value: string) => {
    const candidateSelection = { ...selection, [optionId]: value }
    const exact = findMatchingVariant(product.variants, candidateSelection)
    if (exact) {
      setSelection(candidateSelection)
    } else {
      // Snap cleanly to the first available variant matching the newly clicked value
      const fallback = product.variants.find((v) => v.options[optionId] === value)
      if (fallback) {
        setSelection({ ...selection, ...fallback.options })
      } else {
        setSelection(candidateSelection)
      }
    }
    setBagError(null)
  }

  const isOptionValueAvailable = (optionId: string, value: string): boolean => {
    return product.variants.some((v) => v.options[optionId] === value)
  }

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
      if (!isWishlistSessionEpochCurrent(reqEpoch)) {
        return
      }
      if (outcome.action === 'save' && !outcome.saved) {
        endInFlightWishlistMutation(requestProductId, reqEpoch)
        if (!isStillActiveProduct(requestProductId, requestHandle)) {
          return
        }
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
        {
          saved: outcome.saved,
          favoritesCount: resolvedCount,
        },
        reqEpoch
      )
      if (!written || !isStillActiveProduct(requestProductId, requestHandle)) {
        return
      }
      setSavedInWishlist(outcome.saved)
      setFavoritesCount(resolvedCount)
      if (outcome.saved) {
        const parsedPrice = selectedVariant?.price
          ? parseMajorToCents(selectedVariant.price, { allowZero: true })
          : null
        trackAddToWishlist?.({
          productId: requestProductId,
          handle: requestHandle,
          title: product.title,
          variantId: selectedVariant?.id ?? null,
          sku: selectedVariant?.sku ?? null,
          priceCents:
            product.isCustomQuote
              ? (product.customPricing?.estimated_total_min_cents ?? null)
              : parsedPrice !== null && parsedPrice >= 0
                ? parsedPrice
                : null,
          depositCents: product.customPricing?.deposit_cents ?? null,
          isCustomQuote: product.isCustomQuote,
          currency:
            selectedVariant?.currencyCode ??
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
      if (!isWishlistSessionEpochCurrent(reqEpoch)) {
        return
      }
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
      if (!isStillActiveProduct(requestProductId, requestHandle)) {
        return
      }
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
          if (typeof navigateRespectingPrivacyBoundary === 'function') {
            navigateRespectingPrivacyBoundary(expiredLoginHref, (href) => router.push(href))
          } else {
            router.push(expiredLoginHref)
          }
          return
        }
        const returnTo = `/product/${encodeURIComponent(requestHandle)}?wishlist=pending`
        savePendingWishlistIntent({
          productId: requestProductId,
          returnTo,
        })
        const loginHref = `/account/login?next=${encodeURIComponent(returnTo)}`
        if (typeof navigateRespectingPrivacyBoundary === 'function') {
          navigateRespectingPrivacyBoundary(loginHref, (href) => router.push(href))
        } else {
          router.push(loginHref)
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

  const handleAddToBag = async () => {
    if (
      addingToBag ||
      product.isCustomQuote ||
      !selectedVariant ||
      !selectedVariant.inStock
    ) {
      return
    }
    setAddingToBag(true)
    setBagError(null)
    try {
      const res = await addItem(selectedVariant.id, quantity, {
        salesChannelId: product.salesChannelId,
        productHandle: product.handle,
      })
      if (!res.ok) {
        setBagError(res.error)
      }
    } finally {
      setAddingToBag(false)
    }
  }

  const scrollToAtelierSection = useCallback(
    (targetTab: PdpInteractionTab = 'qa') => {
      setPendingPdpInteractionIntent({ tab: targetTab, shouldScroll: true })
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent(PDP_INTERACTION_TAB_EVENT, {
            detail: { tab: targetTab, shouldScroll: true },
          })
        )
      }
      const section = document.getElementById('questions-discussion')
      if (!section) return false
      section.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      })
      return true
    },
    []
  )

  const handleScrollToAtelier = (event: React.MouseEvent<HTMLElement>) => {
    if (scrollToAtelierSection('qa')) {
      event.preventDefault()
    }
  }

  const handleScrollToBuyBox = useCallback(() => {
    const target = mainStageRef.current ?? document.getElementById('pdp-buy-box')
    if (!target) return
    const headerEl = document.querySelector('header')
    const measuredHeaderBottom = headerEl
      ? headerEl.getBoundingClientRect().bottom
      : Number.NaN
    const headerOffset =
      Number.isFinite(measuredHeaderBottom) && measuredHeaderBottom > 0
        ? measuredHeaderBottom
        : getFallbackHeaderBottomPx(window.innerWidth)
    const targetTop = target.getBoundingClientRect().top + window.scrollY
    window.scrollTo({
      top: Math.max(0, targetTop - headerOffset - 16),
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    })
  }, [])

  // Observe primary CTA, hero stage & page footer to control Proposal-C sticky bottom action bar
  useEffect(() => {
    if (typeof window === 'undefined') return

    const syncVisibilityFromViewport = () => {
      const scrollY = window.scrollY || window.pageYOffset || 0
      const viewportWidth = window.innerWidth
      const isCompactViewport =
        viewportWidth < PDP_STICKY_BAR_COMPACT_VIEWPORT_BREAKPOINT_PX

      const headerEl = document.querySelector('header')
      const measuredHeaderBottom = headerEl
        ? headerEl.getBoundingClientRect().bottom
        : Number.NaN
      const headerBottomPx =
        Number.isFinite(measuredHeaderBottom) && measuredHeaderBottom > 0
          ? measuredHeaderBottom
          : getFallbackHeaderBottomPx(viewportWidth)

      const ctaEl = primaryCtaRef.current
      const ctaRect = ctaEl ? ctaEl.getBoundingClientRect() : null
      const mainStageEl = mainStageRef.current
      const mainStageRect = mainStageEl
        ? mainStageEl.getBoundingClientRect()
        : null

      setPrimaryCtaScrolledPast(
        evaluateStickyTrigger({
          scrollY,
          headerBottomPx,
          ctaRect,
          mainStageRect,
          isCompactViewport,
        })
      )

      const footerEl = document.querySelector('footer')
      if (footerEl) {
        const fRect = footerEl.getBoundingClientRect()
        setFooterVisible(fRect.top < window.innerHeight && fRect.bottom > 0)
      }
    }

    let rafId: number | null = null
    const scheduleSync = () => {
      if (rafId !== null) return
      rafId = window.requestAnimationFrame(() => {
        rafId = null
        syncVisibilityFromViewport()
      })
    }

    let viewportObserver: IntersectionObserver | null = null
    let footerObserver: IntersectionObserver | null = null

    if (typeof IntersectionObserver !== 'undefined') {
      const ctaEl = primaryCtaRef.current
      const mainStageEl = mainStageRef.current
      if (ctaEl || mainStageEl) {
        viewportObserver = new IntersectionObserver(
          () => {
            scheduleSync()
          },
          {
            root: null,
            threshold: [0, 0.25, 0.5, 1],
          }
        )
        if (ctaEl) viewportObserver.observe(ctaEl)
        if (mainStageEl) viewportObserver.observe(mainStageEl)
      }

      const footerEl = document.querySelector('footer')
      if (footerEl) {
        footerObserver = new IntersectionObserver(
          (entries) => {
            const entry = entries[0]
            if (!entry) return
            setFooterVisible(entry.isIntersecting)
          },
          {
            root: null,
            threshold: 0,
          }
        )
        footerObserver.observe(footerEl)
      }
    }

    syncVisibilityFromViewport()
    window.addEventListener('scroll', scheduleSync, { passive: true })
    window.addEventListener('resize', scheduleSync, { passive: true })

    return () => {
      viewportObserver?.disconnect()
      footerObserver?.disconnect()
      window.removeEventListener('scroll', scheduleSync)
      window.removeEventListener('resize', scheduleSync)
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId)
      }
    }
  }, [product.isCustomQuote])

  const gallerySlides = useMemo<ProductMediaItem[]>(() => {
    if (!overrideVariantImage) return product.media
    return [
      {
        id: 'variant-override',
        type: 'image',
        url: overrideVariantImage,
        posterUrl: null,
        alt: product.title,
      },
      ...product.media,
    ]
  }, [overrideVariantImage, product.media, product.title])

  const effectiveSlideIndex = overrideVariantImage
    ? 0
    : Math.max(0, Math.min(activeMediaIndex, Math.max(0, product.media.length - 1)))

  const activeMedia: ProductMediaItem | null =
    gallerySlides[effectiveSlideIndex] ?? gallerySlides[0] ?? null

  const resetInlineZoom = useCallback(() => {
    if (inlineZoomRafRef.current !== null) {
      window.cancelAnimationFrame(inlineZoomRafRef.current)
      inlineZoomRafRef.current = null
    }
    pendingOriginRef.current = null
    setInlineZoomActive(false)
  }, [])

  useEffect(() => {
    return () => {
      if (inlineZoomRafRef.current !== null) {
        window.cancelAnimationFrame(inlineZoomRafRef.current)
      }
    }
  }, [])

  useEffect(() => {
    resetInlineZoom()
  }, [effectiveSlideIndex, zoomOpen, resetInlineZoom])

  const updateInlineOriginFromPointer = useCallback(
    (clientX: number, clientY: number, rect: DOMRect, immediate: boolean) => {
      if (rect.width <= 0 || rect.height <= 0) return
      const xPct = Math.max(
        0,
        Math.min(100, ((clientX - rect.left) / rect.width) * 100)
      )
      const yPct = Math.max(
        0,
        Math.min(100, ((clientY - rect.top) / rect.height) * 100)
      )

      if (immediate) {
        if (inlineZoomLayerRef.current) {
          inlineZoomLayerRef.current.style.transformOrigin = `${xPct.toFixed(2)}% ${yPct.toFixed(2)}%`
        }
        return
      }

      pendingOriginRef.current = { xPct, yPct }
      if (inlineZoomRafRef.current === null) {
        inlineZoomRafRef.current = window.requestAnimationFrame(() => {
          inlineZoomRafRef.current = null
          const next = pendingOriginRef.current
          if (next && inlineZoomLayerRef.current) {
            inlineZoomLayerRef.current.style.transformOrigin = `${next.xPct.toFixed(2)}% ${next.yPct.toFixed(2)}%`
          }
        })
      }
    },
    []
  )

  const handleInlineMouseEnter = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (activeMedia?.type !== 'image' || !canUseDesktopInlineLoupe()) return
    updateInlineOriginFromPointer(
      event.clientX,
      event.clientY,
      event.currentTarget.getBoundingClientRect(),
      true
    )
    trackProductInteraction({ event: 'pdp_gallery_interact', action: 'zoom' })
    setInlineZoomActive(true)
  }

  const handleInlineMouseMove = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (activeMedia?.type !== 'image' || !canUseDesktopInlineLoupe()) return
    updateInlineOriginFromPointer(
      event.clientX,
      event.clientY,
      event.currentTarget.getBoundingClientRect(),
      false
    )
    if (!inlineZoomActive) {
      setInlineZoomActive(true)
    }
  }

  const handleSelectSlide = useCallback(
    (slideIndex: number) => {
      trackProductInteraction({ event: 'pdp_gallery_interact', action: 'swipe' })
      resetInlineZoom()
      if (overrideVariantImage) {
        if (slideIndex === 0) return
        setOverrideVariantImage(null)
        setActiveMediaIndex(
          Math.max(
            0,
            Math.min(slideIndex - 1, Math.max(0, product.media.length - 1))
          )
        )
        return
      }
      setActiveMediaIndex(
        Math.max(0, Math.min(slideIndex, Math.max(0, product.media.length - 1)))
      )
    },
    [overrideVariantImage, product.media.length, resetInlineZoom]
  )

  const handleStepSlide = useCallback(
    (delta: number) => {
      if (gallerySlides.length <= 1) return
      handleSelectSlide(
        stepSlideIndex(effectiveSlideIndex, delta, gallerySlides.length)
      )
    },
    [effectiveSlideIndex, gallerySlides.length, handleSelectSlide]
  )

  // Keep active thumbnail visible in both desktop vertical left rail and mobile horizontal strip
  useEffect(() => {
    if (!hasMountedThumbSyncRef.current) {
      hasMountedThumbSyncRef.current = true
      return
    }
    if (overrideVariantImage) return
    const thumbEl = thumbnailRefs.current[activeMediaIndex]
    if (thumbEl && typeof thumbEl.scrollIntoView === 'function') {
      try {
        thumbEl.scrollIntoView({
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          inline: 'nearest',
          block: 'nearest',
        })
      } catch {
        // Ignore environments where scrollIntoView options are unsupported
      }
    }
  }, [activeMediaIndex, overrideVariantImage])

  const abortSwipeSession = useCallback((suppressClick: boolean) => {
    swipeSessionRef.current = null
    setSwipeAnimating(!prefersReducedMotion())
    setSwipeDragX(0)
    if (suppressClick) {
      suppressStageClickUntilRef.current = Date.now() + 450
    }
  }, [])

  const startSwipeSession = useCallback(
    (
      source: 'touch' | 'pointer',
      id: number,
      clientX: number,
      clientY: number,
      containerWidth: number
    ) => {
      suppressStageClickUntilRef.current = 0
      setSwipeAnimating(false)
      swipeSessionRef.current = {
        source,
        touchId: source === 'touch' ? id : null,
        pointerId: source === 'pointer' ? id : null,
        startX: clientX,
        startY: clientY,
        lastX: clientX,
        lastY: clientY,
        startTime: Date.now(),
        axis: null,
        maxAbsDx: 0,
        maxDistance: 0,
        containerWidth: containerWidth > 0 ? containerWidth : 360,
        aborted: false,
      }
    },
    []
  )

  const updateSwipeSession = useCallback((clientX: number, clientY: number) => {
    const session = swipeSessionRef.current
    if (!session || session.aborted) return

    const dx = clientX - session.startX
    const dy = clientY - session.startY
    session.lastX = clientX
    session.lastY = clientY
    session.maxAbsDx = Math.max(session.maxAbsDx, Math.abs(dx))
    session.maxDistance = Math.max(session.maxDistance, Math.hypot(dx, dy))

    if (session.axis === null) {
      const detected = detectSwipeAxis(dx, dy)
      if (detected !== null) {
        session.axis = detected
      }
    }

    if (session.axis === 'horizontal') {
      setSwipeAnimating(false)
      setSwipeDragX(clampSwipeDragOffset(dx, session.containerWidth))
    }
  }, [])

  const finishSwipeSession = useCallback(
    (clientX: number, clientY: number, cancelled: boolean) => {
      const session = swipeSessionRef.current
      if (!session) return
      swipeSessionRef.current = null

      const finalX = Number.isFinite(clientX) ? clientX : session.lastX
      const finalY = Number.isFinite(clientY) ? clientY : session.lastY
      const dx = finalX - session.startX
      const dy = finalY - session.startY
      const maxAbsDx = Math.max(session.maxAbsDx, Math.abs(dx))
      const maxDistance = Math.max(session.maxDistance, Math.hypot(dx, dy))
      const elapsedMs = Date.now() - session.startTime
      const resolvedAxis = session.axis ?? detectSwipeAxis(dx, dy)

      if (cancelled || session.aborted) {
        setSwipeAnimating(!prefersReducedMotion())
        setSwipeDragX(0)
        if (maxDistance > 8 || session.aborted) {
          suppressStageClickUntilRef.current = Date.now() + 450
        }
        return
      }

      if (resolvedAxis === 'horizontal') {
        const direction = resolveSwipeDirection({
          dx,
          elapsedMs,
          containerWidth: session.containerWidth,
        })
        if (maxAbsDx > 8 || direction !== 0) {
          suppressStageClickUntilRef.current = Date.now() + 450
        }
        if (direction !== 0) {
          setSwipeAnimating(false)
          setSwipeDragX(0)
          handleStepSlide(direction)
        } else {
          setSwipeAnimating(!prefersReducedMotion())
          setSwipeDragX(0)
        }
        return
      }

      setSwipeAnimating(false)
      setSwipeDragX(0)
      if (maxAbsDx > 8 || maxDistance > 8) {
        suppressStageClickUntilRef.current = Date.now() + 450
      }
    },
    [handleStepSlide]
  )

  const handleStageTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (gallerySlides.length <= 1) return
    if (isStageControlTarget(event.target)) return
    if (event.touches.length > 1) {
      if (swipeSessionRef.current) {
        swipeSessionRef.current.aborted = true
      }
      abortSwipeSession(true)
      return
    }
    const touch = event.touches[0]
    if (!touch) return

    const width =
      mainStageRef.current?.getBoundingClientRect().width ??
      event.currentTarget.getBoundingClientRect().width
    const existing = swipeSessionRef.current
    if (existing && existing.source === 'pointer') {
      // Adopt pointerdown(touch) into touch session to avoid double-handling
      existing.source = 'touch'
      existing.touchId = touch.identifier
      existing.pointerId = null
      return
    }
    startSwipeSession('touch', touch.identifier, touch.clientX, touch.clientY, width)
  }

  const handleStageTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    const session = swipeSessionRef.current
    if (!session || session.source !== 'touch') return
    if (event.touches.length > 1) {
      session.aborted = true
      abortSwipeSession(true)
      return
    }
    const touch =
      Array.from(event.touches).find((t) => t.identifier === session.touchId) ??
      event.touches[0]
    if (!touch) return
    updateSwipeSession(touch.clientX, touch.clientY)
  }

  const handleStageTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    const session = swipeSessionRef.current
    if (!session || session.source !== 'touch') return
    const touch =
      Array.from(event.changedTouches).find(
        (t) => t.identifier === session.touchId
      ) ?? event.changedTouches[0]
    finishSwipeSession(
      touch?.clientX ?? session.lastX,
      touch?.clientY ?? session.lastY,
      false
    )
  }

  const handleStageTouchCancel = (event: React.TouchEvent<HTMLDivElement>) => {
    const session = swipeSessionRef.current
    if (!session || session.source !== 'touch') return
    const touch =
      Array.from(event.changedTouches).find(
        (t) => t.identifier === session.touchId
      ) ?? event.changedTouches[0]
    finishSwipeSession(
      touch?.clientX ?? session.lastX,
      touch?.clientY ?? session.lastY,
      true
    )
  }

  const handleStagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (gallerySlides.length <= 1) return
    if (event.pointerType === 'mouse') return
    if (isStageControlTarget(event.target)) return
    const existing = swipeSessionRef.current
    if (existing?.source === 'touch') return
    if (existing?.source === 'pointer' && existing.pointerId !== event.pointerId) {
      existing.aborted = true
      abortSwipeSession(true)
      return
    }
    const width =
      mainStageRef.current?.getBoundingClientRect().width ??
      event.currentTarget.getBoundingClientRect().width
    startSwipeSession('pointer', event.pointerId, event.clientX, event.clientY, width)
  }

  const handleStagePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const session = swipeSessionRef.current
    if (
      !session ||
      session.source !== 'pointer' ||
      session.pointerId !== event.pointerId
    ) {
      return
    }
    updateSwipeSession(event.clientX, event.clientY)
  }

  const handleStagePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const session = swipeSessionRef.current
    if (
      !session ||
      session.source !== 'pointer' ||
      session.pointerId !== event.pointerId
    ) {
      return
    }
    finishSwipeSession(event.clientX, event.clientY, false)
  }

  const handleStagePointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    const session = swipeSessionRef.current
    if (
      !session ||
      session.source !== 'pointer' ||
      session.pointerId !== event.pointerId
    ) {
      return
    }
    finishSwipeSession(event.clientX, event.clientY, true)
  }

  const priceState = useMemo(
    () =>
      resolvePdpPriceState({
        isCustomQuote: product.isCustomQuote,
        customPricing: product.customPricing ?? null,
        selectedVariantPrice: selectedVariant?.price ?? null,
        selectedVariantCompareAtPrice: selectedVariant?.compareAtPrice ?? null,
        minPrice: product.minPrice,
        currencyCode: selectedVariant?.currencyCode ?? product.currencyCode,
        quantity,
      }),
    [
      product.isCustomQuote,
      product.customPricing,
      product.minPrice,
      product.currencyCode,
      selectedVariant?.price,
      selectedVariant?.compareAtPrice,
      selectedVariant?.currencyCode,
      quantity,
    ]
  )

  const selectedOptionLabels = useMemo<Record<string, string>>(() => {
    if (product.isCustomQuote) return {}
    if (product.optionGroups.length > 0) {
      const out: Record<string, string> = {}
      for (const group of product.optionGroups) {
        const currentVal = selection[group.id]
        if (!currentVal) continue
        const label =
          group.values.find((v) => v.value === currentVal)?.label ?? currentVal
        out[group.title || group.id] = label
      }
      return out
    }
    return selection
  }, [product.isCustomQuote, product.optionGroups, selection])

  const stickyThumbnailUrl = useMemo(() => {
    if (overrideVariantImage) return overrideVariantImage
    if (activeMedia?.type === 'image' && activeMedia.url) return activeMedia.url
    if (activeMedia?.type === 'video' && activeMedia.posterUrl) {
      return activeMedia.posterUrl
    }
    const firstImg = product.media.find((m) => m.type === 'image')
    if (firstImg?.url) return firstImg.url
    return product.media[0]?.posterUrl ?? null
  }, [overrideVariantImage, activeMedia, product.media])

  const lightboxOpen = zoomOpen && gallerySlides.length > 0
  const stickyBarVisible = shouldShowPdpStickyBar({
    primaryCtaScrolledPast,
    footerVisible,
    lightboxOpen,
    cartDrawerOpen,
  })

  const hasMultiMedia = product.media.length > 1

  const eyebrowLabel =
    product.categories.length > 0
      ? product.categories
          .slice(0, 2)
          .map((c) => c.name)
          .join(' · ')
      : null

  const hasFavoritesCount = favoritesCount > 0
  const wishlistAriaLabel = hasFavoritesCount
    ? `${savedInWishlist ? 'Remove from wishlist' : 'Save to wishlist'} (${formatFavoritesAriaLabel(favoritesCount)})`
    : savedInWishlist
      ? 'Remove from wishlist'
      : 'Save to wishlist'

  const wishlistButton = (
    <button
      type="button"
      data-testid="pdp-wishlist-button"
      data-pdp-wishlist="true"
      data-saved={savedInWishlist ? 'true' : 'false'}
      onClick={handleWishlistClick}
      disabled={wishlistBusy}
      aria-label={wishlistAriaLabel}
      aria-pressed={savedInWishlist}
      className={`inline-flex h-12 min-w-12 shrink-0 items-center justify-center rounded-full border bg-white transition-colors duration-150 cursor-pointer disabled:opacity-50 ${
        hasFavoritesCount ? 'px-3.5 sm:px-4 gap-1.5' : 'w-12'
      } ${
        savedInWishlist
          ? 'border-[#0B0B0B] text-[#0B0B0B]'
          : 'border-[#E5E5E5] text-[#0B0B0B] hover:border-[#0B0B0B]'
      }`}
    >
      <Heart
        aria-hidden="true"
        className={`h-[18px] w-[18px] shrink-0 transition-colors ${
          savedInWishlist ? 'fill-[#C81E1E] text-[#C81E1E]' : 'text-[#0B0B0B]'
        }`}
        strokeWidth={1.75}
      />
      {hasFavoritesCount ? (
        <span
          data-testid="pdp-favorites-count"
          data-pdp-favorites-count={favoritesCount}
          className={`text-[13px] leading-none tabular-nums whitespace-nowrap ${
            savedInWishlist ? 'font-semibold text-[#0B0B0B]' : 'font-medium text-[#525252]'
          }`}
        >
          {formatFavoritesCount(favoritesCount)}
        </span>
      ) : null}
    </button>
  )

  return (
    <div
      data-behavior-module="first_screen"
      className="grid grid-cols-1 lg:grid-cols-12 gap-7 lg:gap-10 xl:gap-12 items-start"
    >
      {/* Left Column (~58%): Desktop Vertical Left-Rail Thumbnails + Larger Hero Stage */}
      <div
        className={`lg:col-span-7 relative ${hasMultiMedia ? 'lg:pl-[96px]' : ''}`}
      >
        {/* Main Hero Stage */}
        <div
          ref={mainStageRef}
          data-pdp-main-stage="true"
          data-pdp-main-slide-index={effectiveSlideIndex}
          onTouchStart={handleStageTouchStart}
          onTouchMove={handleStageTouchMove}
          onTouchEnd={handleStageTouchEnd}
          onTouchCancel={handleStageTouchCancel}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onPointerCancel={handleStagePointerCancel}
          className="group/stage relative aspect-square w-full overflow-hidden rounded-[16px] bg-[#f7f6f3] border border-[#ece9e2] touch-pan-y select-none"
        >
          <div
            data-pdp-main-swipe-track="true"
            style={{
              transform: `translate3d(${swipeDragX}px, 0, 0)`,
              transition: swipeAnimating
                ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'
                : 'none',
            }}
            className="h-full w-full will-change-transform"
          >
            {activeMedia?.type === 'video' ? (
              <DeferredVideo
                data-track-id="product_video"
                onPlay={() => trackProductInteraction({ event: 'watch_video_click' })}
                key={activeMedia.url}
                src={activeMedia.url}
                poster={activeMedia.posterUrl || undefined}
                controls
                playsInline
                className="h-full w-full object-contain bg-black block"
              />
            ) : (
              <button
                type="button"
                data-pdp-main-stage-trigger="true"
                onClick={() => {
                  if (!activeMedia) return
                  if (Date.now() < suppressStageClickUntilRef.current) {
                    suppressStageClickUntilRef.current = 0
                    return
                  }
                  resetInlineZoom()
                  trackProductInteraction({ event: 'pdp_gallery_interact', action: 'zoom' })
                  setZoomOpen(true)
                }}
                onMouseEnter={handleInlineMouseEnter}
                onMouseMove={handleInlineMouseMove}
                onMouseLeave={resetInlineZoom}
                aria-label="Zoom product photo"
                className="group relative block h-full w-full border-0 p-0 bg-transparent cursor-zoom-in overflow-hidden"
              >
                <div
                  ref={inlineZoomLayerRef}
                  data-pdp-inline-zoom-layer="true"
                  data-pdp-inline-zoom={inlineZoomActive ? 'active' : 'idle'}
                  style={{
                    transform: inlineZoomActive
                      ? `scale(${INLINE_HOVER_ZOOM})`
                      : 'scale(1)',
                    transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
                  }}
                  className="h-full w-full will-change-transform"
                >
                  <SafeMediaImage
                    src={activeMedia?.url ?? null}
                    alt={activeMedia?.alt ?? product.title}
                    loading="eager"
                    className="h-full w-full object-cover block"
                  />
                </div>
              </button>
            )}
          </div>

          {/* Expand / Zoom Hint Pill */}
          {activeMedia?.type === 'video' ? (
            <button
              type="button"
              data-pdp-stage-control="true"
              onClick={() => { trackProductInteraction({ event: 'watch_video_click' }); setZoomOpen(true) }}
              aria-label="Open fullscreen gallery"
              className="absolute top-3.5 right-3.5 z-10 inline-flex items-center gap-1.5 rounded-full border border-[#2a2927] bg-[#111111] px-3 py-1.5 text-[12px] font-medium text-white shadow-sm hover:bg-[#262626] transition-colors cursor-pointer"
            >
              <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Expand</span>
            </button>
          ) : activeMedia ? (
            <span
              className={`pointer-events-none absolute bottom-3.5 right-3.5 z-10 inline-flex items-center gap-1.5 rounded-full border border-[#2a2927] bg-[#111111] px-3 py-1.5 text-[12px] font-medium tracking-[0.01em] text-white shadow-sm transition-opacity duration-200 ${
                inlineZoomActive ? 'opacity-25' : 'opacity-95'
              }`}
            >
              <ZoomIn className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span className="hidden lg:inline">Hover to Zoom · Expand</span>
              <span className="lg:hidden">Click to expand</span>
            </span>
          ) : null}

          {/* Solid Dark Counter Pill */}
          {gallerySlides.length > 1 ? (
            <span
              data-pdp-main-slide-counter="true"
              aria-live="polite"
              className={`pointer-events-none absolute left-3.5 z-10 inline-flex items-center rounded-full border border-[#2a2927] bg-[#111111] px-3 py-1.5 text-[12px] font-medium tracking-[0.04em] text-white tabular-nums shadow-sm transition-opacity duration-200 ${
                activeMedia?.type === 'video' ? 'bottom-14' : 'bottom-3.5'
              } ${inlineZoomActive ? 'opacity-25' : 'opacity-95'}`}
            >
              {effectiveSlideIndex + 1} / {gallerySlides.length}
            </span>
          ) : null}

          {/* Prev / Next Chevrons */}
          {gallerySlides.length > 1 ? (
            <>
              <button
                type="button"
                data-pdp-stage-control="true"
                data-pdp-stage-prev="true"
                aria-label="Previous product media"
                onMouseEnter={resetInlineZoom}
                onClick={() => handleStepSlide(-1)}
                className="absolute left-3 top-1/2 z-10 -translate-y-1/2 inline-flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full border border-[#ece9e2] bg-white text-[#111111] shadow-sm transition-all hover:border-[#111111] opacity-95 lg:opacity-0 lg:group-hover/stage:opacity-100 focus-visible:opacity-100 cursor-pointer"
              >
                <ChevronLeft className="h-4.5 w-4.5" strokeWidth={1.8} />
              </button>
              <button
                type="button"
                data-pdp-stage-control="true"
                data-pdp-stage-next="true"
                aria-label="Next product media"
                onMouseEnter={resetInlineZoom}
                onClick={() => handleStepSlide(1)}
                className="absolute right-3 top-1/2 z-10 -translate-y-1/2 inline-flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full border border-[#ece9e2] bg-white text-[#111111] shadow-sm transition-all hover:border-[#111111] opacity-95 lg:opacity-0 lg:group-hover/stage:opacity-100 focus-visible:opacity-100 cursor-pointer"
              >
                <ChevronRight className="h-4.5 w-4.5" strokeWidth={1.8} />
              </button>
            </>
          ) : null}

          {/* Top-Left Stage Badge (Blush-Rose Discount Badge per Proposal C) */}
          {product.isCustomQuote ? (
            <span className="pointer-events-none absolute top-3.5 left-3.5 z-10 inline-flex items-center gap-1.5 rounded-full bg-[#111111] px-3.5 py-1.5 text-[11.5px] font-medium tracking-[0.03em] text-white">
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Bespoke · Made to Order</span>
            </span>
          ) : priceState.kind === 'priced' &&
            (priceState.discountPercent || product.isFlashSale) ? (
            <span className="pointer-events-none absolute top-3.5 left-3.5 z-10 inline-flex items-center rounded-full border border-[#f5d0d3] bg-[#fae8e8] px-3 py-1 text-[12px] font-semibold tracking-[0.01em] text-[#b42336] shadow-2xs">
              {priceState.discountPercent
                ? `Save ${priceState.discountPercent}%`
                : 'Flash Offer'}
            </span>
          ) : product.isReadyToShip ? (
            <span className="pointer-events-none absolute top-3.5 left-3.5 z-10 inline-flex items-center rounded-full bg-[#111111] px-3.5 py-1.5 text-[11.5px] font-medium tracking-[0.03em] text-white">
              Ready to Ship
            </span>
          ) : null}
        </div>

        {/* Responsive Thumbnail Rail: Vertical Left Rail on Desktop (>= lg), Horizontal Strip Underneath on Mobile/Tablet (< lg) */}
        {hasMultiMedia ? (
          <div
            role="list"
            data-pdp-left-rail="true"
            aria-label="Product media thumbnails"
            className="mt-3.5 flex flex-row items-center gap-2.5 overflow-x-auto px-1 py-1 no-scrollbar lg:mt-0 lg:absolute lg:inset-y-0 lg:left-0 lg:w-[84px] lg:flex-col lg:items-center lg:gap-2.5 lg:overflow-y-auto lg:overflow-x-hidden lg:p-1"
          >
            {product.media.map((item, idx) => {
              const isSelected = !overrideVariantImage && idx === activeMediaIndex
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    thumbnailRefs.current[idx] = el
                  }}
                  type="button"
                  onClick={() => {
                    setOverrideVariantImage(null)
                    trackProductInteraction({ event: 'pdp_gallery_interact', action: 'swipe' })
                    setActiveMediaIndex(idx)
                  }}
                  aria-label={
                    item.type === 'video'
                      ? `Play product video ${idx + 1}`
                      : `View product image ${idx + 1}`
                  }
                  aria-pressed={isSelected}
                  className={`relative h-[70px] w-[70px] sm:h-[76px] sm:w-[76px] lg:h-[74px] lg:w-[74px] shrink-0 overflow-hidden rounded-xl bg-[#f7f6f3] p-0 cursor-pointer transition-all ${
                    isSelected
                      ? 'ring-2 ring-[#111111] ring-offset-2 ring-offset-white opacity-100'
                      : 'border border-[#ece9e2] opacity-85 hover:opacity-100 hover:border-[#b8b4ab]'
                  }`}
                >
                  {item.type === 'video' ? (
                    <>
                      <SafeMediaImage
                        src={item.posterUrl}
                        alt={item.alt}
                        className="h-full w-full object-cover block"
                      />
                      <span className="absolute inset-0 flex items-center justify-center bg-black/30">
                        <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#111111] text-white">
                          <Play className="h-3.5 w-3.5 fill-white ml-0.5" />
                        </span>
                      </span>
                    </>
                  ) : (
                    <SafeMediaImage
                      src={item.url}
                      alt={item.alt}
                      className="h-full w-full object-cover block"
                    />
                  )}
                </button>
              )
            })}
          </div>
        ) : null}
      </div>

      {/* Right Column (~42%): Proposal C Conversion Hierarchy */}
      <div
        id="pdp-buy-box"
        className={`lg:col-span-5 min-w-0 lg:sticky lg:top-[calc(var(--d4u-header-height,158px)+20px)] scroll-mt-[calc(var(--d4u-header-height,158px)+20px)] flex flex-col gap-5 ${
          customQuoteMenuOpen ? 'relative z-[39]' : ''
        }`}
      >
        {/* 1. Category Label + Title + Price */}
        <div className="flex flex-col gap-2.5 min-w-0">
          {eyebrowLabel ? (
            <div
              data-testid="pdp-eyebrow-row"
              className="flex items-center min-h-[18px]"
            >
              <p
                data-testid="pdp-eyebrow-label"
                className="m-0 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737373]"
              >
                {eyebrowLabel}
              </p>
            </div>
          ) : null}

          <h1 className="m-0 text-[26px] sm:text-[32px] font-semibold tracking-[-0.02em] leading-[1.16] text-[#111111]">
            {product.title}
          </h1>

          {product.subtitle ? (
            <p className="m-0 text-[13.5px] text-[#595959] leading-[1.55]">
              {product.subtitle}
            </p>
          ) : null}

          {/* 2. Price & Stock / SKU Row (Strict Business Pricing Invariants) */}
          {priceState.kind === 'custom_quote' ? (
            <div
              className="flex flex-col gap-3 pt-0.5 min-w-0"
              data-track-id="price_section"
              data-custom-pricing-kind={priceState.customPricingDisplay?.kind ?? 'quote_only'}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <span
                  data-testid="pdp-price"
                  className="text-[24px] sm:text-[26px] font-semibold tracking-[-0.015em] text-[#111111] tabular-nums"
                >
                  {priceState.label}
                </span>
              </div>

              {priceState.customPricingDisplay?.deposit_label ? (
                <div
                  data-testid="pdp-custom-deposit-card"
                  className="min-w-0 rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] px-4 py-3 flex flex-col gap-1"
                >
                  <p
                    data-testid="pdp-custom-deposit-label"
                    className="m-0 text-[14px] font-semibold tracking-[-0.01em] text-[#0B0B0B] tabular-nums"
                  >
                    {priceState.customPricingDisplay.deposit_label}
                  </p>
                  {priceState.customPricingDisplay.deposit_credit_note ? (
                    <p
                      data-testid="pdp-custom-deposit-credit-note"
                      className="m-0 text-[12.5px] leading-[1.45] text-[#525252]"
                    >
                      {priceState.customPricingDisplay.deposit_credit_note}
                    </p>
                  ) : null}
                  {priceState.estimatedPriceNote ? (
                    <p
                      data-testid="pdp-custom-price-note"
                      className="m-0 mt-1 border-t border-[#E5E5E5] pt-2 text-[12px] leading-[1.5] text-[#595959] break-words [overflow-wrap:anywhere]"
                    >
                      {priceState.estimatedPriceNote}
                    </p>
                  ) : null}
                </div>
              ) : priceState.estimatedPriceNote ? (
                <p
                  data-testid="pdp-custom-price-note"
                  className="m-0 text-[12.5px] leading-[1.5] text-[#595959] break-words [overflow-wrap:anywhere]"
                >
                  {priceState.estimatedPriceNote}
                </p>
              ) : null}
            </div>
          ) : priceState.kind === 'unavailable' ? (
            <div data-track-id="price_section" className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pt-0.5">
              <span
                data-testid="pdp-price"
                className="text-[24px] sm:text-[26px] font-semibold tracking-[-0.015em] text-[#737373]"
              >
                {priceState.label}
              </span>
              <span className="text-[12.5px] font-medium text-[#b42336]">
                Currently Unavailable
              </span>
            </div>
          ) : (
            <div data-track-id="price_section" className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5 pt-0.5">
              <div className="flex flex-wrap items-baseline gap-2.5 tabular-nums">
                <span
                  data-testid="pdp-price"
                  className="text-[24px] sm:text-[26px] font-semibold tracking-[-0.015em] text-[#111111]"
                >
                  {priceState.unitFormatted}
                </span>
                {priceState.compareAtFormatted ? (
                  <span className="text-[16px] line-through text-[#999999]">
                    {priceState.compareAtFormatted}
                  </span>
                ) : null}
                {priceState.discountPercent ? (
                  <span className="rounded-full bg-[#fae8e8] px-2.5 py-0.5 text-[11.5px] font-semibold text-[#b42336]">
                    -{priceState.discountPercent}%
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-[#666666] tabular-nums">
                {selectedVariant ? (
                  selectedVariant.inStock ? (
                    <span className="font-medium text-[#4a4a4a]">In Stock</span>
                  ) : (
                    <span className="font-medium text-[#b42336]">Out of Stock</span>
                  )
                ) : null}
                {selectedVariant?.sku ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>SKU: {selectedVariant.sku}</span>
                  </>
                ) : null}
              </div>
            </div>
          )}
        </div>

        {/* 3. Purchase / Custom Quote Controls */}
        {product.isCustomQuote ? (
          <div className="flex flex-col gap-4">
            <div ref={primaryCtaRef} className="relative flex items-center gap-2.5">
              <button
                ref={customQuoteTriggerRef}
                type="button"
                aria-haspopup="dialog"
                aria-expanded={customQuoteMenuOpen}
                aria-controls={customQuoteMenuOpen ? customQuotePanelId : undefined}
                data-testid="pdp-custom-quote-cta"
                data-track-id="get_price_cta"
                onClick={() => {
                  if (customQuoteMenuOpen) {
                    closeCustomQuoteMenu(true)
                    return
                  }
                  syncCustomQuotePlacement()
                  notifyContactMenuOpened('pdp_custom_quote_cta')
                  trackQuoteOpen()
                  setCustomQuoteMenuOpen(true)
                }}
                className="flex h-12 flex-1 min-w-0 items-center justify-center gap-2 rounded-full bg-[#111111] px-4 sm:px-6 text-[14px] sm:text-[14.5px] font-semibold text-white hover:bg-[#262626] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 transition-colors cursor-pointer"
              >
                <span className="truncate">Request a Custom Quote</span>
              </button>
              {wishlistButton}

              {customQuoteMenuOpen ? (
                <div
                  data-testid="pdp-custom-quote-popover-anchor"
                  data-placement={customQuotePlacement}
                  className={`absolute left-0 z-[39] w-full sm:w-[360px] max-w-[calc(100vw-32px)] ${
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
                    onChannelSelect={() => closeCustomQuoteMenu(false)}
                    onNavigateLinkClick={() => closeCustomQuoteMenu(false)}
                    className="w-full"
                  />
                </div>
              ) : null}
            </div>

            {wishlistMessage ? (
              <p
                role="status"
                className="m-0 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] px-3.5 py-2 text-[12.5px] font-medium text-[#111111]"
              >
                {wishlistMessage}
              </p>
            ) : null}

            <section
              aria-label="How custom orders work"
              data-testid="pdp-custom-process-strip"
              data-track-id="custom_process_section"
              data-behavior-module="pdp_custom_process"
              className="bg-[#F7F6F3] border border-[#E5E2DC] rounded-xl px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col gap-3 sm:gap-3.5"
            >
              <div className="flex items-center justify-between gap-3">
                <p className="m-0 text-[10.5px] sm:text-[11px] font-semibold uppercase tracking-[0.11em] sm:tracking-[0.12em] text-[#737373]">
                  HOW CUSTOM ORDERS WORK
                </p>
                <Link
                  href="/custom-jewelry-process"
                  data-testid="pdp-custom-process-guide-link"
                  className="text-[12px] font-medium text-[#111111] underline decoration-[#595959] underline-offset-[3px] hover:decoration-[#111111] transition-colors whitespace-nowrap shrink-0"
                >
                  Full Guide →
                </Link>
              </div>
              <ol
                data-testid="pdp-custom-process-steps"
                className="m-0 p-0 list-none grid grid-cols-2 gap-x-4 gap-y-3 sm:flex sm:items-center sm:justify-between sm:gap-2 xl:gap-2.5"
              >
                {CUSTOM_ORDER_PROCESS_STEPS.map((step, index) => (
                  <li
                    key={step.number}
                    className={`min-w-0 flex items-center ${
                      index < CUSTOM_ORDER_PROCESS_STEPS.length - 1
                        ? 'sm:flex-1 sm:gap-2 xl:gap-2.5'
                        : 'sm:shrink-0'
                    }`}
                  >
                    <div className="min-w-0 flex flex-col gap-0.5 shrink-0">
                      <span className="text-[11px] font-medium leading-[1.25] tracking-[0.04em] text-[#8C8880] tabular-nums">
                        {step.number}
                      </span>
                      <span className="text-[12.5px] xl:text-[13px] font-semibold leading-[1.3] text-[#111111] whitespace-nowrap">
                        {step.label}
                      </span>
                    </div>
                    {index < CUSTOM_ORDER_PROCESS_STEPS.length - 1 ? (
                      <span
                        aria-hidden="true"
                        className="hidden sm:block h-px flex-1 min-w-[10px] bg-[#E0DDD6]"
                      />
                    ) : null}
                  </li>
                ))}
              </ol>
            </section>
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {/* Refined Variant Option Matrix */}
            {product.optionGroups.length > 0 ? (
              <div
                data-pdp-option-groups="true"
                className="flex flex-col gap-5"
              >
                {product.optionGroups.map((group) => {
                  const currentVal = selection[group.id] ?? ''
                  const currentLabel =
                    group.values.find((v) => v.value === currentVal)?.label ??
                    currentVal
                  const isColor = isColorOptionGroup(group.title, group.values)
                  const useSegmented = shouldUseSegmentedOptionBar(group)

                  return (
                    <fieldset
                      key={group.id}
                      className="border-0 m-0 p-0"
                    >
                      <legend className="mb-2.5 flex items-center gap-1.5 text-[13px] text-[#595959] p-0">
                        <span className="font-medium">
                          {isColor || !useSegmented ? `${group.title}:` : group.title}
                        </span>
                        {isColor || !useSegmented ? (
                          <span
                            data-pdp-selected-option-label={group.id}
                            className="font-semibold text-[#111111]"
                          >
                            {currentLabel}
                          </span>
                        ) : null}
                      </legend>

                      {isColor ? (
                        <div className="flex flex-wrap items-center gap-3.5 px-1 py-1">
                      {group.values.map((opt) => {
                        const isSelected = currentVal === opt.value
                        const available = isOptionValueAvailable(
                          group.id,
                          opt.value
                        )
                        const swatch =
                          resolveColorSwatch(opt.label) ??
                          resolveColorSwatch(opt.value)

                        if (!swatch) {
                          // Clean fallback pill for unrecognized finish names (never broken/invisible)
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              disabled={!available}
                              aria-pressed={isSelected}
                              onClick={() =>
                                handleOptionSelect(group.id, opt.value)
                              }
                              className={`rounded-full px-3.5 py-2 text-[12.5px] font-medium border transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                                isSelected
                                  ? 'border-[#111111] bg-[#111111] text-white'
                                  : 'border-[#e5e2dc] bg-white text-[#111111] hover:border-[#111111]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          )
                        }

                        return (
                          <button
                            key={opt.value}
                            type="button"
                            data-pdp-color-swatch="true"
                            data-pdp-swatch-kind={swatch.kind}
                            disabled={!available}
                            aria-label={`${group.title}: ${opt.label}`}
                            aria-pressed={isSelected}
                            title={opt.label}
                            onClick={() => handleOptionSelect(group.id, opt.value)}
                            className={`relative h-9 w-9 rounded-full p-0 border-0 transition-all cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                              isSelected
                                ? 'ring-[1.5px] ring-[#111111] ring-offset-[3px] ring-offset-white'
                                : 'hover:ring-[1.5px] hover:ring-[#b8b4ab] hover:ring-offset-[2px] hover:ring-offset-white'
                            }`}
                          >
                            <span
                              className="block h-full w-full rounded-full"
                              style={{
                                background: swatch.background,
                                boxShadow: `inset 0 0 0 1px ${swatch.borderColor}`,
                              }}
                            />
                          </button>
                        )
                      })}
                    </div>
                  ) : useSegmented ? (
                    <div
                      data-pdp-segmented-bar="true"
                      className={`grid rounded-full border border-[#e5e2dc] bg-[#faf9f6] p-1 gap-1 ${
                        group.values.length === 3 ? 'grid-cols-3' : 'grid-cols-2'
                      }`}
                    >
                      {group.values.map((opt) => {
                        const isSelected = currentVal === opt.value
                        const available = isOptionValueAvailable(
                          group.id,
                          opt.value
                        )
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            disabled={!available}
                            aria-pressed={isSelected}
                            onClick={() => handleOptionSelect(group.id, opt.value)}
                            className={`rounded-full px-3 py-2 text-[13px] transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed truncate ${
                              isSelected
                                ? 'border border-[#111111] bg-white font-semibold text-[#111111] shadow-2xs'
                                : 'border border-transparent bg-transparent font-medium text-[#595959] hover:text-[#111111]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {group.values.map((opt) => {
                        const isSelected = currentVal === opt.value
                        const available = isOptionValueAvailable(
                          group.id,
                          opt.value
                        )
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            disabled={!available}
                            aria-pressed={isSelected}
                            onClick={() => handleOptionSelect(group.id, opt.value)}
                            className={`rounded-full px-3.5 py-2 text-[13px] font-medium border transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                              isSelected
                                ? 'border-[#111111] bg-[#111111] text-white'
                                : 'border-[#e5e2dc] bg-white text-[#111111] hover:border-[#111111]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        )
                      })}
                    </div>
                  )}
                    </fieldset>
                  )
                })}
              </div>
            ) : null}

            {/* 5. Primary Action Row: Quantity Stepper + Obsidian Add to Bag Pill + Circular Wishlist */}
            <div
              className={`flex flex-col gap-3 ${
                product.optionGroups.length > 0 ? 'pt-1' : ''
              }`}
            >
              <div ref={primaryCtaRef} className="flex items-center gap-2 sm:gap-2.5">
                <div
                  aria-label="Quantity"
                  className="inline-flex h-12 shrink-0 items-center rounded-full border border-[#e5e2dc] bg-white px-1 sm:px-1.5"
                >
                  <button
                    type="button"
                    aria-label="Decrease quantity"
                    disabled={quantity <= 1}
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    className="inline-flex h-9 w-7 sm:w-8 items-center justify-center text-[#111111] disabled:opacity-35 cursor-pointer"
                  >
                    <Minus className="h-3.5 w-3.5" strokeWidth={2} />
                  </button>
                  <span
                    data-testid="pdp-qty"
                    className="w-6 sm:w-7 text-center text-[13.5px] sm:text-[14px] font-semibold text-[#111111] tabular-nums"
                  >
                    {quantity}
                  </span>
                  <button
                    type="button"
                    aria-label="Increase quantity"
                    disabled={quantity >= 20}
                    onClick={() => setQuantity((q) => Math.min(20, q + 1))}
                    className="inline-flex h-9 w-7 sm:w-8 items-center justify-center text-[#111111] disabled:opacity-35 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                  </button>
                </div>

                <button
                  type="button"
                  data-testid="pdp-add-to-bag"
                  data-track-id="add_to_cart_cta"
                  disabled={
                    addingToBag ||
                    priceState.kind !== 'priced' ||
                    !selectedVariant ||
                    !selectedVariant.inStock
                  }
                  onClick={() => void handleAddToBag()}
                  className="flex h-12 flex-1 min-w-0 items-center justify-center gap-1.5 sm:gap-2 rounded-full bg-[#111111] px-3 sm:px-5 text-[13px] sm:text-[14.5px] font-semibold text-white hover:bg-[#262626] disabled:bg-[#a3a3a3] disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  {addingToBag ? (
                    <Loader2 className="h-4 w-4 animate-spin shrink-0" strokeWidth={2} />
                  ) : (
                    <ShoppingBag className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0" strokeWidth={1.8} />
                  )}
                  <span className="truncate tabular-nums">
                    {addingToBag
                      ? 'Adding to Bag…'
                      : priceState.kind === 'unavailable'
                        ? 'Currently Unavailable'
                        : selectedVariant?.inStock
                          ? priceState.totalFormatted
                            ? `Add to Bag — ${priceState.totalFormatted}`
                            : 'Add to Bag'
                          : 'Out of Stock'}
                  </span>
                </button>

                {wishlistButton}
              </div>

              {/* Secondary Custom Sizing Inquiry Link */}
              <div className="flex justify-center">
                <a
                  href="#questions-discussion"
                  onClick={handleScrollToAtelier}
                  className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#595959] underline decoration-[#cfcbc3] underline-offset-4 hover:text-[#111111] hover:decoration-[#111111] transition-colors"
                >
                  <Ruler className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span>Need Custom Sizing? Ask a Question</span>
                </a>
              </div>
            </div>

            {wishlistMessage ? (
              <p
                role="status"
                className="m-0 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] px-3.5 py-2 text-[12.5px] font-medium text-[#111111]"
              >
                {wishlistMessage}
              </p>
            ) : null}

            {bagError ? (
              <div
                role="alert"
                data-testid="pdp-bag-error"
                className="rounded-xl border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-[13px] text-[#991b1b]"
              >
                {bagError}
              </div>
            ) : null}
          </div>
        )}

        {/* Short Summary (when present on product) */}
        {product.shortDescriptionBlocks.length > 0 ? (
          <div className="border-t border-[#ece9e2] pt-4">
            <StructuredBlocksView blocks={product.shortDescriptionBlocks} />
          </div>
        ) : null}

        {/* 6. Two Warm-Stone Trust Cards */}
        <div className="grid grid-cols-2 gap-3 pt-1">
          <div className="flex items-center gap-2.5 sm:gap-3 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] px-3 py-3 sm:px-3.5 sm:py-3.5">
            <ShieldCheck
              className="h-[18px] w-[18px] text-[#111111] shrink-0"
              strokeWidth={1.7}
            />
            <div className="min-w-0">
              <p className="m-0 text-[12.5px] sm:text-[13px] font-semibold leading-[1.3] text-[#111111]">
                1.5-Year Free Warranty
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2.5 sm:gap-3 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] px-3 py-3 sm:px-3.5 sm:py-3.5">
            <Package
              className="h-[18px] w-[18px] text-[#111111] shrink-0"
              strokeWidth={1.7}
            />
            <div className="min-w-0">
              <p className="m-0 text-[12.5px] sm:text-[13px] font-semibold leading-[1.3] text-[#111111]">
                Insured Global Shipping
              </p>
              <p className="m-0 mt-0.5 text-[11px] sm:text-[11.5px] leading-[1.25] text-[#666666]">
                Free US / $300+ Intl
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Immersive Fullscreen Jewelry Cinema Lightbox */}
      <ProductGalleryLightbox
        open={lightboxOpen}
        onOpenChange={setZoomOpen}
        slides={gallerySlides}
        activeIndex={effectiveSlideIndex}
        onIndexChange={handleSelectSlide}
        productTitle={product.title}
      />

      {/* Proposal-C Sticky Bottom Action Bar */}
      <ProductStickyActionBar
        productHandle={product.handle}
        visible={stickyBarVisible}
        productId={product.id}
        productTitle={product.title}
        thumbnailUrl={stickyThumbnailUrl}
        priceState={priceState}
        selectedOptions={selectedOptionLabels}
        optionGroups={product.optionGroups}
        selection={selection}
        onSelectOption={handleOptionSelect}
        isOptionValueAvailable={isOptionValueAvailable}
        inStock={Boolean(selectedVariant?.inStock)}
        quantity={quantity}
        onQuantityChange={setQuantity}
        isSubmitting={addingToBag}
        onAddToBag={() => void handleAddToBag()}
        onEditOptions={handleScrollToBuyBox}
        onAskAtelier={() => {
          scrollToAtelierSection()
        }}
        savedInWishlist={savedInWishlist}
        favoritesCount={favoritesCount}
        wishlistBusy={wishlistBusy}
        onWishlistClick={() => void handleWishlistClick()}
      />
    </div>
  )
}
