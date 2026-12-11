'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  ChevronLeft,
  ChevronRight,
  Heart,
  Loader2,
  Mail,
  Maximize2,
  MessageCircle,
  Minus,
  Play,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Truck,
  ZoomIn,
} from 'lucide-react'
import { useCart } from '@/components/cart/CartProvider'
import { ProductGalleryLightbox } from '@/components/pdp/ProductGalleryLightbox'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { StructuredBlocksView } from '@/components/storefront/StructuredBlocksView'
import {
  consumePendingWishlistIntent,
  savePendingWishlistIntent,
  toggleAccountWishlist,
} from '@/lib/account-api'
import { formatMajorDecimalCurrency } from '@/lib/format'
import {
  detectSwipeAxis,
  INLINE_HOVER_ZOOM,
  resolveSwipeDirection,
  stepSlideIndex,
  type SwipeAxis,
} from '@/lib/pdp-zoom-math'
import { StoreApiError } from '@/lib/store-api'
import type {
  ProductDetailView,
  ProductMediaItem,
  ProductVariantView,
} from '@/lib/catalog-api'

export interface ProductDetailClientProps {
  product: ProductDetailView
}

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

export function ProductDetailClient({ product }: ProductDetailClientProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { addItem } = useCart()

  // Gallery state
  const [activeMediaIndex, setActiveMediaIndex] = useState(0)
  const [zoomOpen, setZoomOpen] = useState(false)
  const [overrideVariantImage, setOverrideVariantImage] = useState<string | null>(null)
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
  const [wishlistBusy, setWishlistBusy] = useState(false)
  const [wishlistMessage, setWishlistMessage] = useState<string | null>(null)
  const resumedIntentRef = useRef(false)

  const selectedVariant = useMemo(() => {
    if (product.isCustomQuote) return null
    return findMatchingVariant(product.variants, selection)
  }, [product.isCustomQuote, product.variants, selection])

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
  useEffect(() => {
    if (resumedIntentRef.current) return
    if (searchParams.get('wishlist') !== 'pending') return
    const intent = consumePendingWishlistIntent(product.id)
    if (!intent) return
    resumedIntentRef.current = true
    setWishlistBusy(true)
    void (async () => {
      try {
        const res = await toggleAccountWishlist(product.id)
        const nowSaved = Array.isArray(res.ids) && res.ids.includes(product.id)
        setSavedInWishlist(nowSaved)
        setWishlistMessage(
          nowSaved
            ? 'Saved to your 365D4U wishlist.'
            : 'Removed from your wishlist.'
        )
        router.replace(`/product/${encodeURIComponent(product.handle)}`, {
          scroll: false,
        })
      } catch {
        setWishlistMessage('Please sign in to save this piece to your wishlist.')
      } finally {
        setWishlistBusy(false)
      }
    })()
  }, [product.id, product.handle, router, searchParams])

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
    if (wishlistBusy) return
    setWishlistBusy(true)
    setWishlistMessage(null)
    try {
      const res = await toggleAccountWishlist(product.id)
      const nowSaved = Array.isArray(res.ids) && res.ids.includes(product.id)
      setSavedInWishlist(nowSaved)
      setWishlistMessage(
        nowSaved ? 'Saved to your wishlist.' : 'Removed from your wishlist.'
      )
    } catch (err) {
      if (err instanceof StoreApiError && err.status === 401) {
        const returnTo = `/product/${encodeURIComponent(product.handle)}?wishlist=pending`
        savePendingWishlistIntent({
          productId: product.id,
          returnTo,
        })
        router.push(`/account/login?next=${encodeURIComponent(returnTo)}`)
        return
      }
      setWishlistMessage('Unable to update wishlist right now. Please try again.')
    } finally {
      setWishlistBusy(false)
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
      resetInlineZoom()
      if (overrideVariantImage) {
        if (slideIndex === 0) return
        setOverrideVariantImage(null)
        setActiveMediaIndex(
          Math.max(0, Math.min(slideIndex - 1, Math.max(0, product.media.length - 1)))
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
      handleSelectSlide(stepSlideIndex(effectiveSlideIndex, delta, gallerySlides.length))
    },
    [effectiveSlideIndex, gallerySlides.length, handleSelectSlide]
  )

  // Keep active thumbnail visible in horizontal thumbnail strip on slide changes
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

  const formattedSelectedPrice =
    !product.isCustomQuote && selectedVariant
      ? formatMajorDecimalCurrency(
          selectedVariant.price,
          selectedVariant.currencyCode
        )
      : !product.isCustomQuote && product.minPrice
        ? formatMajorDecimalCurrency(product.minPrice, product.currencyCode)
        : null

  const formattedCompareAt =
    !product.isCustomQuote && selectedVariant?.compareAtPrice
      ? formatMajorDecimalCurrency(
          selectedVariant.compareAtPrice,
          selectedVariant.currencyCode
        )
      : null

  const discountPercent =
    selectedVariant?.compareAtPrice && selectedVariant.price
      ? Math.round(
          ((Number(selectedVariant.compareAtPrice) - Number(selectedVariant.price)) /
            Number(selectedVariant.compareAtPrice)) *
            100
        )
      : null

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
      {/* Left Column: Studio Media Gallery + Thumbnail Rail */}
      <div className="lg:col-span-7 space-y-3.5">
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
          className="group/stage relative aspect-square w-full overflow-hidden rounded-[16px] bg-[#f5f5f5] border border-[#ebebeb] touch-pan-y select-none"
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
              <video
                key={activeMedia.url}
                src={activeMedia.url}
                poster={activeMedia.posterUrl || undefined}
                controls
                playsInline
                preload="metadata"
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

          {activeMedia?.type === 'video' ? (
            <button
              type="button"
              data-pdp-stage-control="true"
              onClick={() => setZoomOpen(true)}
              aria-label="Open fullscreen gallery"
              className="absolute top-3.5 right-3.5 z-10 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#111111]/75 px-3 py-1.5 text-[12px] font-medium text-white shadow-sm backdrop-blur-md hover:bg-[#111111]/90 transition-colors cursor-pointer"
            >
              <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Expand</span>
            </button>
          ) : activeMedia ? (
            <span
              className={`pointer-events-none absolute bottom-3.5 right-3.5 z-10 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#111111]/75 px-3 py-1.5 text-[12px] font-medium tracking-[0.01em] text-white shadow-sm backdrop-blur-md transition-opacity duration-200 ${
                inlineZoomActive ? 'opacity-25' : 'opacity-95'
              }`}
            >
              <ZoomIn className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Click to expand</span>
            </span>
          ) : null}

          {gallerySlides.length > 1 ? (
            <span
              data-pdp-main-slide-counter="true"
              aria-live="polite"
              className={`pointer-events-none absolute left-3.5 z-10 inline-flex items-center rounded-full border border-white/15 bg-[#111111]/75 px-3 py-1.5 text-[12px] font-medium tracking-[0.04em] text-white tabular-nums shadow-sm backdrop-blur-md transition-opacity duration-200 ${
                activeMedia?.type === 'video' ? 'bottom-14' : 'bottom-3.5'
              } ${inlineZoomActive ? 'opacity-25' : 'opacity-95'}`}
            >
              {effectiveSlideIndex + 1} / {gallerySlides.length}
            </span>
          ) : null}

          {gallerySlides.length > 1 ? (
            <>
              <button
                type="button"
                data-pdp-stage-control="true"
                data-pdp-stage-prev="true"
                aria-label="Previous product media"
                onMouseEnter={resetInlineZoom}
                onClick={() => handleStepSlide(-1)}
                className="absolute left-3 top-1/2 z-10 -translate-y-1/2 inline-flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full border border-black/10 bg-white/85 text-[#111111] shadow-sm backdrop-blur-sm transition-all hover:bg-white opacity-90 lg:opacity-0 lg:group-hover/stage:opacity-100 focus-visible:opacity-100 cursor-pointer"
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
                className="absolute right-3 top-1/2 z-10 -translate-y-1/2 inline-flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full border border-black/10 bg-white/85 text-[#111111] shadow-sm backdrop-blur-sm transition-all hover:bg-white opacity-90 lg:opacity-0 lg:group-hover/stage:opacity-100 focus-visible:opacity-100 cursor-pointer"
              >
                <ChevronRight className="h-4.5 w-4.5" strokeWidth={1.8} />
              </button>
            </>
          ) : null}

          {product.isCustomQuote ? (
            <span className="pointer-events-none absolute top-4 left-4 inline-flex items-center gap-1.5 rounded-full bg-[#111111]/90 px-3.5 py-1.5 text-[11.5px] font-medium tracking-[0.04em] text-white backdrop-blur-xs">
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Bespoke · Made to Order</span>
            </span>
          ) : product.isFlashSale || (discountPercent && discountPercent >= 5) ? (
            <span className="pointer-events-none absolute top-4 left-4 inline-flex items-center rounded-full bg-[#111111]/90 px-3.5 py-1.5 text-[11.5px] font-medium tracking-[0.04em] text-white backdrop-blur-xs">
              {discountPercent && discountPercent >= 5
                ? `Save ${discountPercent}%`
                : 'Flash Offer'}
            </span>
          ) : product.isReadyToShip ? (
            <span className="pointer-events-none absolute top-4 left-4 inline-flex items-center rounded-full bg-[#111111]/90 px-3.5 py-1.5 text-[11.5px] font-medium tracking-[0.04em] text-white backdrop-blur-xs">
              Ready to Ship
            </span>
          ) : null}
        </div>

        {/* Thumbnail Rail */}
        {product.media.length > 1 ? (
          <div
            role="list"
            aria-label="Product media thumbnails"
            className="flex items-center gap-2.5 overflow-x-auto pb-1 no-scrollbar"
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
                    setActiveMediaIndex(idx)
                  }}
                  aria-label={
                    item.type === 'video'
                      ? `Play product video ${idx + 1}`
                      : `View product image ${idx + 1}`
                  }
                  aria-pressed={isSelected}
                  className={`relative h-[74px] w-[74px] sm:h-[84px] sm:w-[84px] shrink-0 overflow-hidden rounded-[10px] border-2 bg-[#f5f5f5] p-0 cursor-pointer transition-all ${
                    isSelected
                      ? 'border-[#111111] ring-1 ring-[#111111]'
                      : 'border-transparent hover:border-[#cccccc]'
                  }`}
                >
                  {item.type === 'video' ? (
                    <>
                      <SafeMediaImage
                        src={item.posterUrl}
                        alt={item.alt}
                        className="h-full w-full object-cover block"
                      />
                      <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white">
                        <Play className="h-5 w-5 fill-white" />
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

      {/* Right Column: Title, Price/Custom Quote, Option Matrix, Actions */}
      <div className="lg:col-span-5 lg:sticky lg:top-[150px] space-y-6">
        <div className="space-y-2.5 border-b border-[#ebebeb] pb-5">
          {product.categories.length > 0 ? (
            <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
              {product.categories
                .slice(0, 2)
                .map((c) => c.name)
                .join(' · ')}
            </p>
          ) : null}

          <div className="flex items-start justify-between gap-3">
            <h1 className="m-0 text-[26px] sm:text-[30px] font-semibold tracking-[-0.02em] leading-[1.2] text-[#111111]">
              {product.title}
            </h1>

            <button
              type="button"
              onClick={handleWishlistClick}
              disabled={wishlistBusy}
              aria-label={
                savedInWishlist ? 'Remove from wishlist' : 'Save to wishlist'
              }
              aria-pressed={savedInWishlist}
              className={`mt-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border transition-colors cursor-pointer disabled:opacity-50 ${
                savedInWishlist
                  ? 'border-[#111111] bg-[#111111] text-white'
                  : 'border-[#e0e0e0] bg-white text-[#111111] hover:border-[#111111]'
              }`}
            >
              <Heart
                className={`h-4 w-4 ${savedInWishlist ? 'fill-current' : ''}`}
                strokeWidth={1.8}
              />
            </button>
          </div>

          {product.subtitle ? (
            <p className="m-0 text-[14px] text-[#595959] leading-[1.55]">
              {product.subtitle}
            </p>
          ) : null}

          {wishlistMessage ? (
            <p
              role="status"
              className="m-0 text-[12.5px] font-medium text-[#111111] bg-[#f4f4f5] rounded-[8px] px-3 py-1.5"
            >
              {wishlistMessage}
            </p>
          ) : null}

          {/* STRICT BINARY BUSINESS BOUNDARY: High-Custom Quote vs Standard Full Price */}
          {product.isCustomQuote ? (
            <div className="pt-2 space-y-2">
              <div className="inline-flex items-center gap-2 rounded-full border border-[#111111] bg-[#111111] px-4 py-1.5 text-[13px] font-semibold tracking-[0.02em] text-white">
                <span>Custom Quote · Made to Order</span>
              </div>
              <p className="m-0 text-[13.5px] text-[#595959] leading-[1.6]">
                Every bespoke piece is individually priced based on your letters,
                dimensions, metal purity (925 Silver, 14K/18K Solid Gold), and VVS
                moissanite or lab diamond selection.
              </p>
            </div>
          ) : (
            <div className="pt-2 space-y-1.5">
              <div className="flex flex-wrap items-baseline gap-2.5 tabular-nums">
                <span
                  data-testid="pdp-price"
                  className="text-[26px] font-semibold text-[#111111] tracking-[-0.01em]"
                >
                  {formattedSelectedPrice}
                </span>
                {formattedCompareAt ? (
                  <span className="text-[16px] line-through text-[#8c8c8c]">
                    {formattedCompareAt}
                  </span>
                ) : null}
                {discountPercent && discountPercent >= 5 ? (
                  <span className="rounded-full bg-[#fef2f2] px-2.5 py-0.5 text-[12px] font-semibold text-[#b91c1c]">
                    -{discountPercent}%
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
                {selectedVariant?.inStock ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#15803d]">
                    <span className="h-2 w-2 rounded-full bg-[#16a34a]" />
                    <span>In Stock</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#b91c1c]">
                    <span className="h-2 w-2 rounded-full bg-[#dc2626]" />
                    <span>Out of Stock</span>
                  </span>
                )}
                {selectedVariant?.sku ? (
                  <span className="text-[#737373] tabular-nums">
                    SKU: {selectedVariant.sku}
                  </span>
                ) : null}
              </div>
            </div>
          )}
        </div>

        {/* Purchase / Inquiry Controls */}
        {product.isCustomQuote ? (
          <div className="space-y-4">
            <Link
              href="/contact"
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#111111] px-6 py-3.5 text-[15px] font-semibold text-white no-underline hover:bg-[#2a2a2a] transition-colors"
            >
              <span>Request a Custom Quote</span>
            </Link>

            <div className="rounded-[14px] border border-[#e5e5e5] bg-[#f8f9fa] p-4 space-y-3">
              <p className="m-0 text-[12px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                Direct Concierge Channels
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <a
                  href="sms:+16173097363"
                  className="inline-flex items-center justify-center gap-1.5 rounded-[10px] border border-[#e0e0e0] bg-white px-3 py-2.5 text-[12.5px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
                >
                  <MessageCircle className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>SMS / WhatsApp</span>
                </a>
                <a
                  href="https://www.instagram.com/custom365d/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 rounded-[10px] border border-[#e0e0e0] bg-white px-3 py-2.5 text-[12.5px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
                >
                  <span>IG @custom365d</span>
                </a>
                <a
                  href="mailto:support@custom365d.com"
                  className="inline-flex items-center justify-center gap-1.5 rounded-[10px] border border-[#e0e0e0] bg-white px-3 py-2.5 text-[12.5px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
                >
                  <Mail className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Email Studio</span>
                </a>
              </div>
              <p className="m-0 text-[12.5px] text-[#595959]">
                Want to see how 2D sketches, 3D CAD, and 4-stage milestone approvals
                work?{' '}
                <Link
                  href="/custom-jewelry-process"
                  className="font-medium text-[#111111] underline underline-offset-2"
                >
                  Read Custom Jewelry Process →
                </Link>
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Multi-Option Variant Matrix */}
            {product.optionGroups.map((group) => {
              const currentVal = selection[group.id] ?? ''
              const currentLabel =
                group.values.find((v) => v.value === currentVal)?.label ?? currentVal
              return (
                <fieldset key={group.id} className="border-0 m-0 p-0 space-y-2.5">
                  <legend className="flex items-center gap-2 text-[13px] font-semibold text-[#111111] p-0">
                    <span>{group.title}:</span>
                    <span className="font-normal text-[#595959]">{currentLabel}</span>
                  </legend>
                  <div className="flex flex-wrap gap-2">
                    {group.values.map((opt) => {
                      const isSelected = currentVal === opt.value
                      const available = isOptionValueAvailable(group.id, opt.value)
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
                              : 'border-[#d4d4d4] bg-white text-[#111111] hover:border-[#111111]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                </fieldset>
              )
            })}

            {/* Quantity Stepper + Add to Bag */}
            <div className="flex items-stretch gap-3 pt-1">
              <div
                aria-label="Quantity"
                className="inline-flex items-center rounded-full border border-[#d4d4d4] bg-white px-1.5"
              >
                <button
                  type="button"
                  aria-label="Decrease quantity"
                  disabled={quantity <= 1}
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  className="inline-flex h-10 w-9 items-center justify-center text-[#111111] disabled:opacity-35 cursor-pointer"
                >
                  <Minus className="h-3.5 w-3.5" strokeWidth={2} />
                </button>
                <span
                  data-testid="pdp-qty"
                  className="w-8 text-center text-[14px] font-semibold text-[#111111] tabular-nums"
                >
                  {quantity}
                </span>
                <button
                  type="button"
                  aria-label="Increase quantity"
                  disabled={quantity >= 20}
                  onClick={() => setQuantity((q) => Math.min(20, q + 1))}
                  className="inline-flex h-10 w-9 items-center justify-center text-[#111111] disabled:opacity-35 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                </button>
              </div>

              <button
                type="button"
                data-testid="pdp-add-to-bag"
                disabled={addingToBag || !selectedVariant || !selectedVariant.inStock}
                onClick={() => void handleAddToBag()}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-full bg-[#111111] px-6 py-3.5 text-[15px] font-semibold text-white hover:bg-[#2a2a2a] disabled:bg-[#a3a3a3] disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {addingToBag ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
                ) : (
                  <ShoppingBag className="h-4 w-4" strokeWidth={1.8} />
                )}
                <span>
                  {addingToBag
                    ? 'Adding to Bag…'
                    : selectedVariant?.inStock
                      ? 'Add to Bag'
                      : 'Out of Stock'}
                </span>
              </button>
            </div>

            {bagError ? (
              <div
                role="alert"
                data-testid="pdp-bag-error"
                className="rounded-[12px] border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-[13px] text-[#991b1b]"
              >
                {bagError}
              </div>
            ) : null}
          </div>
        )}

        {/* Short Summary & Studio Trust Promises */}
        {product.shortDescriptionBlocks.length > 0 ? (
          <div className="border-t border-[#ebebeb] pt-5">
            <StructuredBlocksView blocks={product.shortDescriptionBlocks} />
          </div>
        ) : null}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-[#ebebeb] pt-5 text-[12.5px] text-[#404040]">
          <div className="flex items-start gap-2.5 rounded-[12px] bg-[#f8f9fa] p-3">
            <ShieldCheck className="h-4 w-4 text-[#111111] shrink-0 mt-0.5" strokeWidth={1.75} />
            <div>
              <p className="m-0 font-semibold text-[#111111]">1.5-Year Free Warranty</p>
              <p className="m-0 text-[#666666]">Complimentary stone &amp; clasp care.</p>
            </div>
          </div>
          <div className="flex items-start gap-2.5 rounded-[12px] bg-[#f8f9fa] p-3">
            <Truck className="h-4 w-4 text-[#111111] shrink-0 mt-0.5" strokeWidth={1.75} />
            <div>
              <p className="m-0 font-semibold text-[#111111]">Insured Global Shipping</p>
              <p className="m-0 text-[#666666]">Free US shipping; free intl $300+.</p>
            </div>
          </div>
        </div>
      </div>

      {/* Immersive Fullscreen Jewelry Cinema Lightbox */}
      <ProductGalleryLightbox
        open={zoomOpen && gallerySlides.length > 0}
        onOpenChange={setZoomOpen}
        slides={gallerySlides}
        activeIndex={effectiveSlideIndex}
        onIndexChange={handleSelectSlide}
        productTitle={product.title}
      />
    </div>
  )
}
