'use client'

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react'
import Link from 'next/link'
import { Heart, MessageCircle } from 'lucide-react'
import {
  resolveCustomProductPricingDisplay,
  type CustomProductPricingDisplay,
} from '@/lib/custom-product-pricing'
import { openFloatingContactWidget } from '@/lib/floating-contact-bus'
import {
  formatFavoritesAriaLabel,
  formatFavoritesCount,
  normalizeFavoritesCount,
} from '@/lib/format'
import type { CatalogProductCard } from '@/lib/storefront-api'
import { PLACEHOLDER_JEWELRY_IMAGE, toSafeCoverVideoUrl } from '@/lib/media-url'
import { retryOriginalImage, thumbnailSrcSet, WATERFALL_SIZES } from '@/lib/responsive-images'
import {
  computeWaterfallAspectRatio,
  resolveProductCardStyle,
  type CardRadiusOption,
  type ProductCardStyleInput,
  type WaterfallAspectRatio,
} from '@/lib/waterfall-layout'
import { useWaterfallVideoCoordinator } from './WaterfallVideoContext'
import { CardCoverVideo } from '@/components/storefront/CardCoverVideo'
import { ObsidianPlaceholder } from '@/components/storefront/ObsidianPlaceholder'
import { CardNavigationFeedback } from '@/components/storefront/CardNavigationFeedback'
import { useIntentPrefetch } from '@/components/storefront/useIntentPrefetch'

export interface WaterfallProductCardProps {
  product: CatalogProductCard
  index: number
  aspect?: WaterfallAspectRatio
  mediaHeightPx?: number
  metaHeightPx?: number
  needsAspectProbe?: boolean
  onMediaAspectResolved?: (
    productId: string,
    mediaUrl: string,
    ratio: number
  ) => void
  cardStyle?: ProductCardStyleInput
  previewMode?: boolean
  hidePriceAndCta?: boolean
  onProductNavigate?: (product: CatalogProductCard) => void
}

const CARD_RADIUS_CLASSES: Record<CardRadiusOption, string> = {
  none: 'rounded-none',
  sm: 'rounded-[8px]',
  md: 'rounded-[12px]',
  lg: 'rounded-[16px]',
}

const CARD_RING_RADIUS_CLASSES: Record<CardRadiusOption, string> = {
  none: 'before:rounded-none',
  sm: 'before:rounded-[8px]',
  md: 'before:rounded-[12px]',
  lg: 'before:rounded-[16px]',
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

function QuoteLink({
  title,
  secondary = false,
  previewMode = false,
  productHref,
  onPreviewNavigate,
}: {
  title: string
  secondary?: boolean
  previewMode?: boolean
  productHref?: string
  onPreviewNavigate?: () => void
}) {
  return (
    <a
      href={previewMode && productHref ? productHref : '/contact'}
      aria-label={`Request a quote for ${title}`}
      aria-haspopup={previewMode ? undefined : 'dialog'}
      data-floating-contact-external-trigger={previewMode ? undefined : 'true'}
      data-track-id="get_price_cta"
      data-card-price-primary={secondary ? undefined : 'true'}
      data-card-price-secondary={secondary ? 'true' : undefined}
      className="relative mt-1 flex h-6 w-fit max-w-full items-center gap-1 rounded-full border border-[#dfd4bf] bg-[#faf7f1] px-2 text-[11px] font-medium leading-none text-[#674d26] no-underline transition-colors hover:border-[#ad9369] hover:bg-[#f3ecdf] focus-visible:outline-2 focus-visible:outline-offset-1 sm:gap-1.5 sm:px-2.5 sm:text-[12px]"
      onClick={(event) => {
        if (previewMode) {
          onPreviewNavigate?.()
          return
        }
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        // Keep the native Contact link if the floating menu isn't ready yet.
        if (openFloatingContactWidget({
          source: 'catalog_quote',
          returnFocusEl: event.currentTarget,
          ...(event.detail > 0 ? { clientX: event.clientX, clientY: event.clientY } : {}),
        })) {
          event.preventDefault()
        }
      }}
    >
      <MessageCircle aria-hidden="true" className="size-3 shrink-0" />
      Request a quote
    </a>
  )
}

function CustomCardPrice({
  display,
  title,
  showPrice = true,
  showDepositHint = true,
  showQuoteCta = true,
  previewMode = false,
  productHref,
  onPreviewNavigate,
}: {
  display: CustomProductPricingDisplay
  title: string
  showPrice?: boolean
  showDepositHint?: boolean
  showQuoteCta?: boolean
  previewMode?: boolean
  productHref?: string
  onPreviewNavigate?: () => void
}) {
  const quotePrimary = display.kind === 'quote_only' || display.kind === 'deposit_only'
  return (
    <div className="min-w-0 w-full tabular-nums" data-custom-pricing-kind={display.kind}>
      {quotePrimary ? (
        showQuoteCta ? (
          <QuoteLink
            title={title}
            previewMode={previewMode}
            productHref={productHref}
            onPreviewNavigate={onPreviewNavigate}
          />
        ) : null
      ) : showPrice ? (
        <span
          data-card-price-primary="true"
          className="block text-[13px] sm:text-[13.5px] leading-[1.24] sm:leading-[1.3] font-semibold text-[#111111]"
        >
          {display.primary_label}
        </span>
      ) : null}
      {!quotePrimary && !display.deposit_label ? (
        showQuoteCta ? (
          <QuoteLink
            title={title}
            secondary
            previewMode={previewMode}
            productHref={productHref}
            onPreviewNavigate={onPreviewNavigate}
          />
        ) : null
      ) : showDepositHint ? (
        <span
          data-card-price-secondary="true"
          className="block mt-[2px] text-[10px] sm:text-[11.5px] tracking-[-0.015em] sm:tracking-normal leading-[1.22] sm:leading-[1.28] font-normal text-[#595959]"
        >
          {display.kind === 'quote_only' ? 'Made to order' : display.card_secondary_label}
        </span>
      ) : null}
    </div>
  )
}

function formatCatalogMoney(amount: string, currencyCode: string): string {
  const num = Number(amount)
  if (!Number.isFinite(num)) return `$${amount}`
  const currency = /^[A-Z]{3}$/.test(currencyCode) ? currencyCode : 'USD'
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(num)
  } catch {
    return `$${num.toFixed(2)}`
  }
}

function isSaveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  return Boolean(conn?.saveData)
}

const INACTIVE_VIDEO_RELEASE_DELAY_MS = 1200

function hasDecodedVideoFrame(video: HTMLVideoElement | null): boolean {
  return Boolean(
    video &&
      video.hasAttribute('src') &&
      video.readyState >= 2 &&
      video.videoWidth > 0
  )
}

function releaseVideoElement(video: HTMLVideoElement | null): void {
  if (!video) return
  try {
    video.pause()
  } catch {
    // Ignore pause errors on detached elements
  }
  if (video.hasAttribute('src')) {
    video.removeAttribute('src')
    try {
      video.load()
    } catch {
      // Ignore load reset errors on detached elements
    }
  }
}

/**
 * Masonry waterfall product card engineered for true fixed-pool DOM recycling:
 * - Deterministic aspect-ratio / exact pixel media box + fixed footer height (0.00px jump)
 * - Zero stale-image ghost flash on slot reuse (hides `<img>` immediately over `#f4f2ee`
 *   until the incoming product's image finishes loading or is confirmed cached)
 * - Zero stale-video / hardware decoder leak on slot reuse (product-keyed video state
 *   immediately unmounts and calls `pause(); removeAttribute('src'); load();` before paint)
 * - Smooth `hoverImage` crossfade for photo-only cards with hover reset on product switch
 * - Honest luxury pricing (`Custom Quote` vs `Unavailable` vs `$0.00`/priced)
 */
export function WaterfallProductCard({
  product,
  index,
  aspect: providedAspect,
  mediaHeightPx,
  metaHeightPx,
  needsAspectProbe = false,
  onMediaAspectResolved,
  cardStyle,
  previewMode = false,
  hidePriceAndCta = false,
  onProductNavigate,
}: WaterfallProductCardProps) {
  const coordinator = useWaterfallVideoCoordinator()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const posterImgRef = useRef<HTMLImageElement | null>(null)
  const hoverImgRef = useRef<HTMLImageElement | null>(null)
  const videoElRef = useRef<HTMLVideoElement | null>(null)
  const onMediaAspectResolvedRef = useRef(onMediaAspectResolved)
  onMediaAspectResolvedRef.current = onMediaAspectResolved
  const reportedAspectKeyRef = useRef<string | null>(null)

  const resolvedStyle = resolveProductCardStyle(cardStyle)
  const { visibility, media_behavior } = resolvedStyle
  const isHairline = resolvedStyle.surface === 'hairline'
  const radiusClass = CARD_RADIUS_CLASSES[resolvedStyle.radius]
  const ringRadiusClass = CARD_RING_RADIUS_CLASSES[resolvedStyle.radius]
  const titleClampClass = resolvedStyle.title_lines === 2 ? 'line-clamp-2' : 'line-clamp-1'
  const allowVideoPlayback =
    !hidePriceAndCta && media_behavior.cover_video_mode !== 'poster_only'
  const coverVideoHoverOnly = media_behavior.cover_video_mode === 'hover_only'

  const rawCoverVideoUrl = toSafeCoverVideoUrl(product.cover_video_url)
  const coverVideoUrl = allowVideoPlayback ? rawCoverVideoUrl : null
  const hasCoverVideo = Boolean(coverVideoUrl)
  const videoUrl =
    allowVideoPlayback && !previewMode && !hasCoverVideo
      ? (product.video_url ?? product.video ?? null)
      : null
  const hasLegacyVideo = Boolean(videoUrl)
  const hasVideo = hasCoverVideo || hasLegacyVideo
  const allowNaturalAspectProbe =
    resolvedStyle.aspect_ratio === 'natural' && needsAspectProbe && Boolean(onMediaAspectResolved)
  const needsCoverAspectProbe = Boolean(hasCoverVideo && allowNaturalAspectProbe)
  const needsLegacyVideoAspectProbe = Boolean(hasLegacyVideo && allowNaturalAspectProbe)
  // Measure static primary <img> whenever no video slot is active on this card
  // (covers pure-image cards, poster_only cards, and stale image-only preview cards;
  // never lets a video card's poster or hover image override the active video slot).
  const needsImageAspectProbe = Boolean(!hasVideo && allowNaturalAspectProbe)
  const aspectOptions =
    !allowVideoPlayback
      ? { posterOnly: true }
      : previewMode
        ? { ignoreDetailVideo: true }
        : undefined
  const aspect =
    providedAspect ??
    computeWaterfallAspectRatio(product, resolvedStyle.aspect_ratio, undefined, aspectOptions)
  const activeVideoKey = videoUrl ? `${product.id}:${videoUrl}` : null

  const activeMediaUrl = coverVideoUrl ?? videoUrl ?? (product.image || null)

  const reportMediaDimensions = useCallback(
    (mediaUrl: string, width: number, height: number) => {
      const callback = onMediaAspectResolvedRef.current
      if (!callback || !mediaUrl || !activeMediaUrl || mediaUrl !== activeMediaUrl) return
      if (
        typeof width !== 'number' ||
        typeof height !== 'number' ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
      ) {
        return
      }
      const key = `${product.id}:${mediaUrl}`
      if (reportedAspectKeyRef.current === key) return
      reportedAspectKeyRef.current = key
      callback(product.id, mediaUrl, width / height)
    },
    [product.id, activeMediaUrl]
  )

  const handleCoverVideoNaturalDimensions = useCallback(
    (width: number, height: number, mediaUrl: string) => {
      if (!coverVideoUrl || mediaUrl !== coverVideoUrl) return
      reportMediaDimensions(mediaUrl, width, height)
    },
    [coverVideoUrl, reportMediaDimensions]
  )
  const [coverPlaybackState, setCoverPlaybackState] = useState<{
    isPlaying: boolean
    failed: boolean
  }>({ isPlaying: false, failed: false })
  const handleCoverPlaybackStateChange = useCallback(
    (next: { isPlaying: boolean; failed: boolean }) => {
      setCoverPlaybackState((prev) =>
        prev.isPlaying === next.isPlaying && prev.failed === next.failed ? prev : next
      )
    },
    []
  )

  // Poster image readiness keyed by URL so recycled slots NEVER flash Product A's
  // photo under Product B's title. Initial mount starts ready so SSR HTML paints crisp.
  const posterSrc = product.image || PLACEHOLDER_JEWELRY_IMAGE
  const [failedPosterSrc, setFailedPosterSrc] = useState<string | null>(null)
  const resolvedPosterSrc =
    failedPosterSrc === posterSrc ? PLACEHOLDER_JEWELRY_IMAGE : posterSrc
  const [loadedImageSrc, setLoadedImageSrc] = useState<string | null>(
    () => resolvedPosterSrc
  )
  const isPosterReady =
    resolvedPosterSrc === PLACEHOLDER_JEWELRY_IMAGE ||
    loadedImageSrc === resolvedPosterSrc

  // Hover image state keyed by URL + hover state keyed by product ID
  const [failedHoverSrc, setFailedHoverSrc] = useState<string | null>(null)
  const [warmedHoverSrc, setWarmedHoverSrc] = useState<string | null>(null)
  const [loadedHoverSrc, setLoadedHoverSrc] = useState<string | null>(null)
  const [hoveredProductId, setHoveredProductId] = useState<string | null>(null)
  const isCardHovered = hoveredProductId === product.id

  const markHoverReady = useCallback(
    (url: string, img: HTMLImageElement | null) => {
      if (!img || img.getAttribute('src') !== url || img.naturalWidth <= 0) {
        return
      }
      const commitReady = () => {
        if (hoverImgRef.current?.getAttribute('src') === url) {
          setLoadedHoverSrc((prev) => (prev === url ? prev : url))
        }
      }
      if (typeof img.decode === 'function') {
        img.decode().then(commitReady, commitReady)
      } else {
        commitReady()
      }
    },
    []
  )

  // Video state tagged with product.id so switching a recycled slot to a new product
  // immediately unmounts the previous <video> and drops isFrameReady to false on frame 0.
  const [videoState, setVideoState] = useState<{
    productId: string
    shouldMount: boolean
    shouldPlay: boolean
  }>({
    productId: product.id,
    shouldMount: false,
    shouldPlay: false,
  })
  const [readyVideoKey, setReadyVideoKey] = useState<string | null>(null)
  const [playingVideoKey, setPlayingVideoKey] = useState<string | null>(null)
  const [failedVideoKey, setFailedVideoKey] = useState<string | null>(null)

  const shouldMountVideo =
    hasLegacyVideo &&
    videoState.productId === product.id &&
    videoState.shouldMount &&
    failedVideoKey !== activeVideoKey
  const shouldPlayVideo = shouldMountVideo && videoState.shouldPlay
  const isFrameReady =
    shouldMountVideo &&
    activeVideoKey !== null &&
    readyVideoKey === activeVideoKey
  const isPlaying = hasCoverVideo
    ? coverPlaybackState.isPlaying
    : shouldPlayVideo &&
      activeVideoKey !== null &&
      playingVideoKey === activeVideoKey
  const isVideoFailed = hasCoverVideo
    ? coverPlaybackState.failed
    : failedVideoKey === activeVideoKey

  // Synchronously reveal cached poster & hover images before paint when recycling back to seen items
  useIsomorphicLayoutEffect(() => {
    if (resolvedPosterSrc === PLACEHOLDER_JEWELRY_IMAGE) {
      setLoadedImageSrc(PLACEHOLDER_JEWELRY_IMAGE)
      return
    }
    const img = posterImgRef.current
    if (
      img &&
      img.complete &&
      img.naturalWidth > 0 &&
      img.getAttribute('src') === resolvedPosterSrc
    ) {
      setLoadedImageSrc(resolvedPosterSrc)
      if (needsImageAspectProbe && img.naturalHeight > 0) {
        reportMediaDimensions(resolvedPosterSrc, img.naturalWidth, img.naturalHeight)
      }
    }
  }, [resolvedPosterSrc, needsImageAspectProbe, reportMediaDimensions])

  useIsomorphicLayoutEffect(() => {
    const hoverUrl =
      !hasVideo &&
      product.image &&
      product.hoverImage &&
      product.hoverImage !== product.image &&
      failedHoverSrc !== product.hoverImage
        ? product.hoverImage
        : null
    if (
      !hoverUrl ||
      (warmedHoverSrc !== hoverUrl && loadedHoverSrc !== hoverUrl)
    ) {
      return
    }
    const img = hoverImgRef.current
    if (
      img &&
      img.complete &&
      img.naturalWidth > 0 &&
      img.getAttribute('src') === hoverUrl
    ) {
      markHoverReady(hoverUrl, img)
    }
  }, [
    hasVideo,
    product.image,
    product.hoverImage,
    failedHoverSrc,
    warmedHoverSrc,
    loadedHoverSrc,
    markHoverReady,
  ])

  // Register legacy video cards with the shared dual-zone IntersectionObserver coordinator.
  // Cover video cards register themselves inside CardCoverVideo to avoid double registration.
  // Cleanup runs immediately whenever product.id changes on a recycled slot.
  useEffect(() => {
    if (!hasLegacyVideo || failedVideoKey === activeVideoKey || !coordinator) return
    const el = cardRef.current
    if (!el) return
    const registeredProductId = product.id
    return coordinator.registerCard(registeredProductId, el, index, (nextState) => {
      setVideoState((prev) =>
        prev.productId === registeredProductId &&
        prev.shouldMount === nextState.shouldMount &&
        prev.shouldPlay === nextState.shouldPlay
          ? prev
          : {
              productId: registeredProductId,
              shouldMount: nextState.shouldMount,
              shouldPlay: nextState.shouldPlay,
            }
      )
    })
  }, [coordinator, hasLegacyVideo, index, product.id, activeVideoKey, failedVideoKey])

  // Bind video ref and deterministically release hardware decoder when removed or swapped
  const bindVideoRef = useCallback((el: HTMLVideoElement | null) => {
    const prev = videoElRef.current
    if (prev && prev !== el) {
      releaseVideoElement(prev)
    }
    videoElRef.current = el
  }, [])

  // Release hardware decoder on card unmount
  useEffect(() => {
    return () => {
      releaseVideoElement(videoElRef.current)
      videoElRef.current = null
    }
  }, [])

  // Immediately clear any lingering decoder when video unmounts or product changes
  useEffect(() => {
    if (!shouldMountVideo) {
      releaseVideoElement(videoElRef.current)
    }
  }, [shouldMountVideo, activeVideoKey])

  // Drive playback (and lightweight metadata probe when server dims are missing)
  useEffect(() => {
    const video = videoElRef.current
    if (!video || !shouldMountVideo || !videoUrl || !activeVideoKey) return

    const shouldPreloadMetadata =
      needsLegacyVideoAspectProbe && !isSaveDataEnabled()
    video.preload = shouldPreloadMetadata ? 'metadata' : 'none'

    let releaseTimer: ReturnType<typeof setTimeout> | null = null

    if (shouldPlayVideo) {
      video.muted = true
      video.playsInline = true
      video.loop = true
      if (video.getAttribute('src') !== videoUrl) {
        video.setAttribute('src', videoUrl)
      }
      if (hasDecodedVideoFrame(video)) {
        setReadyVideoKey((prev) => (prev === activeVideoKey ? prev : activeVideoKey))
      }
      const playPromise = video.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Swallow browser AbortError / NotAllowedError silently; poster stays crisp
        })
      }
    } else {
      if (shouldPreloadMetadata) {
        video.muted = true
        video.playsInline = true
        video.loop = true
        if (video.getAttribute('src') !== videoUrl) {
          video.setAttribute('src', videoUrl)
          try {
            video.load()
          } catch {
            // Ignore load errors on detached elements
          }
        } else if (video.readyState === 0) {
          try {
            video.load()
          } catch {
            // Ignore load errors on detached elements
          }
        }
      }
      try {
        video.pause()
      } catch {
        // Ignore
      }
      setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))

      if (video.hasAttribute('src') && !shouldPreloadMetadata) {
        releaseTimer = setTimeout(() => {
          if (videoElRef.current !== video) return
          setReadyVideoKey((prev) => (prev === activeVideoKey ? null : prev))
          setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
          releaseVideoElement(video)
        }, INACTIVE_VIDEO_RELEASE_DELAY_MS)
      }
    }

    if (
      video.readyState >= 1 &&
      video.videoWidth > 0 &&
      video.videoHeight > 0 &&
      video.getAttribute('src') === videoUrl
    ) {
      reportMediaDimensions(videoUrl, video.videoWidth, video.videoHeight)
    }

    return () => {
      if (releaseTimer !== null) {
        clearTimeout(releaseTimer)
      }
    }
  }, [
    shouldMountVideo,
    shouldPlayVideo,
    needsLegacyVideoAspectProbe,
    videoUrl,
    activeVideoKey,
    reportMediaDimensions,
  ])

  const handlePosterLoad = useCallback(
    (event: SyntheticEvent<HTMLImageElement>) => {
      const img = event.currentTarget
      if (img.getAttribute('src') === resolvedPosterSrc) {
        setLoadedImageSrc(resolvedPosterSrc)
        if (
          needsImageAspectProbe &&
          resolvedPosterSrc !== PLACEHOLDER_JEWELRY_IMAGE &&
          img.naturalWidth > 0 &&
          img.naturalHeight > 0
        ) {
          reportMediaDimensions(resolvedPosterSrc, img.naturalWidth, img.naturalHeight)
        }
      }
    },
    [resolvedPosterSrc, needsImageAspectProbe, reportMediaDimensions]
  )

  const handlePosterError = useCallback((event: SyntheticEvent<HTMLImageElement>) => {
    if (retryOriginalImage(event.currentTarget)) return
    if (resolvedPosterSrc !== PLACEHOLDER_JEWELRY_IMAGE) {
      setFailedPosterSrc(posterSrc)
    }
  }, [posterSrc, resolvedPosterSrc])

  const pillLabel = visibility.show_badges
    ? product.sale?.label ||
      product.badge ||
      (product.isReadyToShip ? 'Ready to Ship' : null) ||
      product.primaryTag?.name ||
      null
    : null

  const hoverImageUrl =
    media_behavior.hover_secondary_image &&
    !hasVideo &&
    product.image &&
    product.hoverImage &&
    product.hoverImage !== product.image &&
    failedHoverSrc !== product.hoverImage
      ? product.hoverImage
      : null
  const shouldMountHover = Boolean(
    hoverImageUrl &&
      (warmedHoverSrc === hoverImageUrl || loadedHoverSrc === hoverImageUrl)
  )
  const isHoverImageReady =
    hoverImageUrl !== null && loadedHoverSrc === hoverImageUrl

  const { onHoverStart, onHoverEnd, onFocusPrefetch } = useIntentPrefetch(
    product.href
  )

  const handlePreviewNavigate = useCallback(() => {
    onProductNavigate?.(product)
  }, [onProductNavigate, product])

  const activateHover = useCallback(() => {
    setHoveredProductId(product.id)
    if (hoverImageUrl) {
      setWarmedHoverSrc(hoverImageUrl)
    }
    if (hasLegacyVideo && coordinator) {
      coordinator.setCardHovered(product.id, true)
    }
    if (!previewMode) {
      onHoverStart()
    }
  }, [product.id, hoverImageUrl, hasLegacyVideo, coordinator, onHoverStart, previewMode])

  const isQuoteOnly = product.requiresQuote
  const customPricingDisplay = isQuoteOnly
    ? resolveCustomProductPricingDisplay(product.customPricing)
    : null
  const formattedPrice =
    !isQuoteOnly && product.price !== null
      ? formatCatalogMoney(product.price, product.currencyCode)
      : null
  const formattedCompareAt =
    visibility.show_compare_at && !isQuoteOnly && product.compareAtPrice !== null
      ? formatCatalogMoney(product.compareAtPrice, product.currencyCode)
      : null
  const isSaleActive = Boolean(product.isFlashSale || product.sale?.active)
  const favoritesCount = normalizeFavoritesCount(product.favoritesCount)
  const hasRating =
    visibility.show_rating && product.ratingAvg !== null && product.reviewCount > 0
  const hasFavorites = visibility.show_favorites && favoritesCount > 0
  const showPriceBlock = visibility.show_price || visibility.show_quote_cta
  const showFooter = hidePriceAndCta || visibility.show_title || showPriceBlock
  const mountCoverVideoNow = hasCoverVideo && coverVideoUrl && (!coverVideoHoverOnly || isCardHovered)
  const posterLoading: 'eager' | 'lazy' = index < 4 ? 'eager' : 'lazy'

  const mediaFrameStyle =
    mediaHeightPx !== undefined
      ? {
          height: `${mediaHeightPx}px`,
          contain: 'layout style paint' as const,
        }
      : {
          aspectRatio: aspect.cssAspectRatio,
          contain: 'layout style paint' as const,
        }

  // Poster stays permanently opacity-100 once ready (NEVER fades out on hover,
  // eliminating any light `#f4f2ee` background flash during crossfade or network load)
  const posterClassName = !isPosterReady
    ? 'w-full h-full object-cover object-center block opacity-0 transition-none backface-hidden'
    : 'w-full h-full object-cover object-center block opacity-100 transition-opacity duration-200 ease-out backface-hidden'

  return (
    <div
      ref={cardRef}
      data-waterfall-card={product.id}
      data-track-id="product_card"
      data-has-cover-video={hasCoverVideo ? 'true' : undefined}
      data-has-video={hasVideo ? 'true' : 'false'}
      data-has-hover-image={hoverImageUrl ? 'true' : undefined}
      onMouseEnter={activateHover}
      onMouseMove={() => {
        if (!isCardHovered) activateHover()
      }}
      onMouseLeave={() => {
        setHoveredProductId((prev) => (prev === product.id ? null : prev))
        if (hasLegacyVideo && coordinator) {
          coordinator.setCardHovered(product.id, false)
        }
        if (!previewMode) {
          onHoverEnd()
        }
      }}
      onFocus={() => {
        if (hoverImageUrl) {
          setWarmedHoverSrc(hoverImageUrl)
        }
        if (!previewMode) {
          onFocusPrefetch()
        }
      }}
      className={`group relative block w-full bg-white ${radiusClass} overflow-hidden text-inherit transition-transform duration-150 active:scale-[0.992] motion-reduce:active:scale-100 ${
        isHairline ? 'border border-[#E5E2DC] hover:border-[#C9C4BA]' : ''
      }`}
    >
      {/* Stretch the product link behind the footer, keeping the quote link independent. */}
      {hidePriceAndCta ? (
        <div
          aria-label={product.title}
          data-preview-cta-hidden="true"
          className="block"
        >
          <div
            style={mediaFrameStyle}
            data-waterfall-aspect-ratio={String(Number(aspect.ratio.toFixed(4)))}
            className={`relative w-full bg-[#f4f2ee] overflow-hidden ${isHairline ? 'rounded-none' : radiusClass} isolate`}
          >
            {pillLabel ? (
              <span className="pointer-events-none absolute top-[10px] left-[10px] z-10 inline-flex items-center rounded-full border border-white/15 bg-[#111111] text-white px-[10px] py-[4px] text-[10.5px] font-medium tracking-[0.02em] leading-none">
                {pillLabel}
              </span>
            ) : null}
            <div className="relative w-full h-full">
              {resolvedPosterSrc === PLACEHOLDER_JEWELRY_IMAGE ? (
                <ObsidianPlaceholder alt={product.title} className={posterClassName} />
              ) : (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  ref={posterImgRef}
                  sizes={WATERFALL_SIZES}
                  srcSet={thumbnailSrcSet(resolvedPosterSrc)}
                  src={resolvedPosterSrc}
                  alt={product.title}
                  loading={posterLoading}
                  decoding="async"
                  onLoad={handlePosterLoad}
                  onError={handlePosterError}
                  className={posterClassName}
                />
              )}
            </div>
          </div>
        </div>
      ) : previewMode ? (
        <a
          href={product.href}
          aria-label={product.title}
          data-preview-full-nav="true"
          onClick={handlePreviewNavigate}
          className={`block before:absolute before:inset-0 ${ringRadiusClass} focus-visible:outline-none focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-[#111111]`}
        >
          <div
            style={mediaFrameStyle}
            data-waterfall-aspect-ratio={String(Number(aspect.ratio.toFixed(4)))}
            className={`relative w-full bg-[#f4f2ee] overflow-hidden ${isHairline ? 'rounded-none' : radiusClass} isolate`}
          >
            {pillLabel ? (
              <span className="pointer-events-none absolute top-[10px] left-[10px] z-10 inline-flex items-center rounded-full border border-white/15 bg-[#111111] text-white px-[10px] py-[4px] text-[10.5px] font-medium tracking-[0.02em] leading-none">
                {pillLabel}
              </span>
            ) : null}

            {hasVideo && !isVideoFailed ? (
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute top-[10px] right-[10px] z-10 inline-flex items-center justify-center rounded-full border border-white/15 bg-[#111111] text-white transition-all duration-300 ${
                  isPlaying ? 'h-[22px] px-2 gap-1 opacity-80' : 'h-[24px] w-[24px] opacity-90'
                }`}
              >
                {isPlaying ? (
                  <>
                    <span className="h-[5px] w-[5px] rounded-full bg-[#e6c88a]" />
                    <svg viewBox="0 0 12 12" fill="currentColor" className="h-[9px] w-[9px]">
                      <path d="M2.5 2.2v7.6L9.5 6 2.5 2.2Z" />
                    </svg>
                  </>
                ) : (
                  <svg viewBox="0 0 12 12" fill="currentColor" className="h-[10px] w-[10px] translate-x-[0.5px]">
                    <path d="M2.5 2.2v7.6L9.5 6 2.5 2.2Z" />
                  </svg>
                )}
              </span>
            ) : null}

            <div className="relative w-full h-full transform-gpu backface-hidden transition-transform duration-500 ease-out md:group-hover:scale-[1.04]">
              {mountCoverVideoNow ? (
                <CardCoverVideo
                  productId={product.id}
                  coverVideoUrl={coverVideoUrl}
                  posterUrl={product.image}
                  posterLoading={posterLoading}
                  alt={product.title}
                  order={index}
                  hovered={isCardHovered}
                  probeAspectRatio={needsCoverAspectProbe}
                  onNaturalDimensions={handleCoverVideoNaturalDimensions}
                  onPlaybackStateChange={handleCoverPlaybackStateChange}
                />
              ) : (
                <>
                  {resolvedPosterSrc === PLACEHOLDER_JEWELRY_IMAGE ? (
                    <ObsidianPlaceholder alt={product.title} className={posterClassName} />
                  ) : (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      ref={posterImgRef}
                      sizes={WATERFALL_SIZES}
                      srcSet={thumbnailSrcSet(resolvedPosterSrc)}
                      src={resolvedPosterSrc}
                      alt={product.title}
                      loading={posterLoading}
                      decoding="async"
                      onLoad={handlePosterLoad}
                      onError={handlePosterError}
                      className={posterClassName}
                    />
                  )}
                  {shouldMountHover && hoverImageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      ref={hoverImgRef}
                      sizes={WATERFALL_SIZES}
                      srcSet={thumbnailSrcSet(hoverImageUrl)}
                      src={hoverImageUrl}
                      alt=""
                      aria-hidden="true"
                      loading="lazy"
                      decoding="async"
                      data-hover-image="true"
                      onLoad={(event) => {
                        markHoverReady(hoverImageUrl, event.currentTarget)
                      }}
                      onError={(event) => {
                        if (retryOriginalImage(event.currentTarget)) return
                        setFailedHoverSrc(hoverImageUrl)
                      }}
                      className={`pointer-events-none absolute inset-0 w-full h-full object-cover object-center block backface-hidden transition-opacity duration-300 ease-out ${
                        isCardHovered && isHoverImageReady ? 'md:opacity-100' : 'opacity-0'
                      }`}
                    />
                  ) : null}
                </>
              )}
            </div>
          </div>
        </a>
      ) : (
      <Link
        href={product.href}
        prefetch={false}
        aria-label={product.title}
        className={`block before:absolute before:inset-0 ${ringRadiusClass} focus-visible:outline-none focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-[#111111]`}
      >
        <CardNavigationFeedback />
        <div
          style={mediaFrameStyle}
          data-waterfall-aspect-ratio={String(Number(aspect.ratio.toFixed(4)))}
          className={`relative w-full bg-[#f4f2ee] overflow-hidden ${isHairline ? 'rounded-none' : radiusClass} isolate`}
        >
          {pillLabel ? (
            <span className="pointer-events-none absolute top-[10px] left-[10px] z-10 inline-flex items-center rounded-full border border-white/15 bg-[#111111] text-white px-[10px] py-[4px] text-[10.5px] font-medium tracking-[0.02em] leading-none">
              {pillLabel}
            </span>
          ) : null}

          {/* Subtle luxury video indicator (top-right) */}
          {hasVideo && !isVideoFailed ? (
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute top-[10px] right-[10px] z-10 inline-flex items-center justify-center rounded-full border border-white/15 bg-[#111111] text-white transition-all duration-300 ${
                isPlaying ? 'h-[22px] px-2 gap-1 opacity-80' : 'h-[24px] w-[24px] opacity-90'
              }`}
            >
              {isPlaying ? (
                <>
                  <span className="h-[5px] w-[5px] rounded-full bg-[#e6c88a]" />
                  <svg
                    viewBox="0 0 12 12"
                    fill="currentColor"
                    className="h-[9px] w-[9px]"
                  >
                    <path d="M2.5 2.2v7.6L9.5 6 2.5 2.2Z" />
                  </svg>
                </>
              ) : (
                <svg
                  viewBox="0 0 12 12"
                  fill="currentColor"
                  className="h-[10px] w-[10px] translate-x-[0.5px]"
                >
                  <path d="M2.5 2.2v7.6L9.5 6 2.5 2.2Z" />
                </svg>
              )}
            </span>
          ) : null}

          <div className="relative w-full h-full transform-gpu backface-hidden transition-transform duration-500 ease-out md:group-hover:scale-[1.04]">
            {mountCoverVideoNow ? (
              <CardCoverVideo
                productId={product.id}
                coverVideoUrl={coverVideoUrl}
                posterUrl={product.image}
                posterLoading={posterLoading}
                alt={product.title}
                order={index}
                hovered={isCardHovered}
                probeAspectRatio={needsCoverAspectProbe}
                onNaturalDimensions={handleCoverVideoNaturalDimensions}
                onPlaybackStateChange={handleCoverPlaybackStateChange}
              />
            ) : (
              <>
                {/* Poster-first crisp R2 thumbnail underlay (zero ghost flash on slot recycle) */}
                {resolvedPosterSrc === PLACEHOLDER_JEWELRY_IMAGE ? (
                  <ObsidianPlaceholder alt={product.title} className={posterClassName} />
                ) : (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    ref={posterImgRef}
                    sizes={WATERFALL_SIZES}
                    srcSet={thumbnailSrcSet(resolvedPosterSrc)}
                    src={resolvedPosterSrc}
                    alt={product.title}
                    loading={posterLoading}
                    decoding="async"
                    onLoad={handlePosterLoad}
                    onError={handlePosterError}
                    className={posterClassName}
                  />
                )}

                {/* Smooth ready-gated hover image overlay for photo-only cards */}
                {shouldMountHover && hoverImageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    ref={hoverImgRef}
                    sizes={WATERFALL_SIZES}
                    srcSet={thumbnailSrcSet(hoverImageUrl)}
                    src={hoverImageUrl}
                    alt=""
                    aria-hidden="true"
                    loading="lazy"
                    decoding="async"
                    data-hover-image="true"
                    onLoad={(event) => {
                      markHoverReady(hoverImageUrl, event.currentTarget)
                    }}
                    onError={(event) => {
                      if (retryOriginalImage(event.currentTarget)) return
                      setFailedHoverSrc(hoverImageUrl)
                    }}
                    className={`pointer-events-none absolute inset-0 w-full h-full object-cover object-center block backface-hidden transition-opacity duration-300 ease-out ${
                      isCardHovered && isHoverImageReady ? 'md:opacity-100' : 'opacity-0'
                    }`}
                  />
                ) : null}

                {/* Coordinated video overlay (mounted ONLY while inside +-240px mount zone) */}
                {shouldMountVideo && videoUrl && activeVideoKey ? (
                  <video
                    ref={bindVideoRef}
                    muted
                    playsInline
                    loop
                    preload={needsLegacyVideoAspectProbe ? 'metadata' : 'none'}
                    disablePictureInPicture
                    disableRemotePlayback
                    aria-hidden="true"
                    tabIndex={-1}
                    onLoadedMetadata={(event) => {
                      const video = event.currentTarget
                      if (
                        video.getAttribute('src') === videoUrl &&
                        video.videoWidth > 0 &&
                        video.videoHeight > 0
                      ) {
                        reportMediaDimensions(videoUrl, video.videoWidth, video.videoHeight)
                      }
                    }}
                    onLoadedData={(event) => {
                      const video = event.currentTarget
                      if (
                        video.getAttribute('src') === videoUrl &&
                        video.videoWidth > 0 &&
                        video.videoHeight > 0
                      ) {
                        reportMediaDimensions(videoUrl, video.videoWidth, video.videoHeight)
                      }
                      if (hasDecodedVideoFrame(video)) {
                        setReadyVideoKey((prev) => (prev === activeVideoKey ? prev : activeVideoKey))
                      }
                    }}
                    onPlaying={(event) => {
                      if (hasDecodedVideoFrame(event.currentTarget)) {
                        setReadyVideoKey((prev) => (prev === activeVideoKey ? prev : activeVideoKey))
                      }
                      setPlayingVideoKey(activeVideoKey)
                    }}
                    onPause={() => {
                      setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
                    }}
                    onEmptied={() => {
                      setReadyVideoKey((prev) => (prev === activeVideoKey ? null : prev))
                      setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
                    }}
                    onError={() => {
                      setReadyVideoKey((prev) => (prev === activeVideoKey ? null : prev))
                      setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
                      setFailedVideoKey(activeVideoKey)
                      releaseVideoElement(videoElRef.current)
                    }}
                    className={`pointer-events-none absolute inset-0 h-full w-full object-cover object-center backface-hidden transition-opacity duration-300 ease-out ${
                      isFrameReady ? 'opacity-100' : 'opacity-0'
                    }`}
                  />
                ) : null}
              </>
            )}
          </div>
        </div>
      </Link>
      )}

      {/* Deterministic fixed-height editorial footer (zero post-mount height mutation) */}
      {showFooter ? (
      <div
        style={metaHeightPx !== undefined ? { height: `${metaHeightPx}px` } : undefined}
        className={`overflow-hidden box-border ${
          isHairline ? 'px-3 pt-2.5 pb-3' : 'px-[2px]'
        } ${
          !isHairline && (customPricingDisplay || hasFavorites)
            ? 'pt-[6px] pb-[2px] sm:pt-[8px] sm:pb-[4px]'
            : !isHairline
              ? 'pt-[8px] pb-[4px]'
              : ''
        } ${
          metaHeightPx === undefined && !cardStyle ? 'h-[74px] sm:h-[78px]' : ''
        }`}
      >
        {hidePriceAndCta ? (
          <>
            <h3 className="m-0 mb-[4px] text-[13.5px] sm:text-[14.5px] font-semibold text-[#222222] leading-[1.32] line-clamp-2">
              {product.title}
            </h3>
            <div
              data-card-stale-hidden="true"
              className="text-[12px] leading-[1.35] font-medium text-[#737373]"
            >
              商品信息更新中
            </div>
          </>
        ) : !showPriceBlock ? (
          visibility.show_title ? (
            <div className="flex items-center justify-between gap-1.5">
              <h3
                className={`m-0 min-w-0 flex-1 text-[13.5px] sm:text-[14.5px] font-semibold text-[#222222] leading-[1.28] ${titleClampClass} transition-colors duration-200 group-hover:text-[#000000]`}
              >
                {product.title}
              </h3>
              {hasRating || hasFavorites ? (
                <div className="inline-flex items-center gap-1.5 shrink-0">
                  {hasRating && product.ratingAvg !== null ? (
                    <span className="inline-flex items-center gap-[2.5px] text-[11px] sm:text-[11.5px] text-[#555555] tabular-nums shrink-0 whitespace-nowrap leading-[1.25]">
                      <span>{product.ratingAvg.toFixed(1)}</span>
                    </span>
                  ) : null}
                  {hasFavorites ? (
                    <span
                      data-card-favorites="true"
                      data-testid="card-favorites-count"
                      aria-label={formatFavoritesAriaLabel(favoritesCount)}
                      className="inline-flex items-center gap-[2.5px] text-[11px] sm:text-[11.5px] font-medium text-[#666666] tabular-nums shrink-0 whitespace-nowrap leading-[1.25]"
                    >
                      <Heart aria-hidden="true" className="w-[11px] h-[11px] text-[#737373] shrink-0" strokeWidth={1.65} />
                      <span>{formatFavoritesCount(favoritesCount)}</span>
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null
        ) : customPricingDisplay ? (
          <>
            {visibility.show_title ? (
            <div className="mb-[2px] sm:mb-[3px] flex items-center justify-between gap-1.5">
              <h3 className={`m-0 min-w-0 flex-1 text-[13.5px] sm:text-[14.5px] font-semibold text-[#222222] leading-[1.25] sm:leading-[1.32] ${titleClampClass} transition-colors duration-200 group-hover:text-[#000000]`}>
                {product.title}
              </h3>
              {hasRating || hasFavorites ? (
                <div className="inline-flex items-center gap-1.5 shrink-0">
                  {hasRating && product.ratingAvg !== null ? (
                    <span
                      className="inline-flex items-center gap-[2.5px] text-[11px] sm:text-[11.5px] text-[#555555] tabular-nums shrink-0 whitespace-nowrap leading-[1.25]"
                      aria-label={`Rated ${product.ratingAvg.toFixed(1)} out of 5 from ${product.reviewCount} reviews`}
                    >
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 20 20"
                        fill="currentColor"
                        className="w-[11px] h-[11px] text-[#c89b3c] shrink-0"
                      >
                        <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                      </svg>
                      <span>{product.ratingAvg.toFixed(1)}</span>
                    </span>
                  ) : null}
                  {hasFavorites ? (
                    <span
                      data-card-favorites="true"
                      data-testid="card-favorites-count"
                      aria-label={formatFavoritesAriaLabel(favoritesCount)}
                      className="inline-flex items-center gap-[2.5px] text-[11px] sm:text-[11.5px] font-medium text-[#666666] tabular-nums shrink-0 whitespace-nowrap leading-[1.25]"
                    >
                      <Heart
                        aria-hidden="true"
                        className="w-[11px] h-[11px] text-[#737373] shrink-0"
                        strokeWidth={1.65}
                      />
                      <span>{formatFavoritesCount(favoritesCount)}</span>
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
            ) : null}

            <CustomCardPrice
              display={customPricingDisplay}
              title={product.title}
              showPrice={visibility.show_price}
              showDepositHint={visibility.show_deposit_hint}
              showQuoteCta={visibility.show_quote_cta}
              previewMode={previewMode}
              productHref={product.href}
              onPreviewNavigate={handlePreviewNavigate}
            />
          </>
        ) : hasFavorites ? (
          <>
            {visibility.show_title ? (
            <div className="mb-[2px] sm:mb-[3px] flex items-center justify-between gap-1.5">
              <h3 className={`m-0 min-w-0 flex-1 text-[13.5px] sm:text-[14.5px] font-semibold text-[#222222] leading-[1.25] sm:leading-[1.32] ${titleClampClass} transition-colors duration-200 group-hover:text-[#000000]`}>
                {product.title}
              </h3>
              <div className="inline-flex items-center gap-1.5 shrink-0">
                {hasRating && product.ratingAvg !== null ? (
                  <span
                    className="inline-flex items-center gap-[2.5px] text-[11px] sm:text-[11.5px] text-[#555555] tabular-nums shrink-0 whitespace-nowrap leading-[1.25]"
                    aria-label={`Rated ${product.ratingAvg.toFixed(1)} out of 5 from ${product.reviewCount} reviews`}
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="w-[11px] h-[11px] text-[#c89b3c] shrink-0"
                    >
                      <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                    </svg>
                    <span>{product.ratingAvg.toFixed(1)}</span>
                  </span>
                ) : null}
                <span
                  data-card-favorites="true"
                  data-testid="card-favorites-count"
                  aria-label={formatFavoritesAriaLabel(favoritesCount)}
                  className="inline-flex items-center gap-[2.5px] text-[11px] sm:text-[11.5px] font-medium text-[#666666] tabular-nums shrink-0 whitespace-nowrap leading-[1.25]"
                >
                  <Heart
                    aria-hidden="true"
                    className="w-[11px] h-[11px] text-[#737373] shrink-0"
                    strokeWidth={1.65}
                  />
                  <span>{formatFavoritesCount(favoritesCount)}</span>
                </span>
              </div>
            </div>
            ) : null}

            <div className="min-w-0 w-full">
              {visibility.show_price && formattedPrice !== null ? (
                <div
                  data-card-standard-price-row="true"
                  className="flex flex-wrap items-baseline gap-x-[6px] gap-y-[1px] text-[13px] sm:text-[13.5px] leading-[1.24] sm:leading-[1.3] tabular-nums"
                >
                  <span
                    data-card-standard-price="true"
                    className={
                      isSaleActive
                        ? 'font-semibold text-[#b91c1c]'
                        : 'font-medium text-[#111111]'
                    }
                  >
                    {product.hasFromPrefix ? `From ${formattedPrice}` : formattedPrice}
                  </span>
                  {formattedCompareAt ? (
                    <span
                      data-card-standard-compare="true"
                      className="text-[11.5px] sm:text-[12px] leading-[1.22] sm:leading-[1.28] line-through text-[#8c8c8c]"
                    >
                      {formattedCompareAt}
                    </span>
                  ) : null}
                </div>
              ) : isQuoteOnly ? (
                visibility.show_quote_cta ? (
                  <QuoteLink
                    title={product.title}
                    previewMode={previewMode}
                    productHref={product.href}
                    onPreviewNavigate={handlePreviewNavigate}
                  />
                ) : null
              ) : visibility.show_price ? (
                <div className="text-[13px] leading-[1.24] sm:leading-[1.3] font-medium text-[#737373] tracking-[0.01em]">
                  Unavailable
                </div>
              ) : null}
            </div>
          </>
        ) : (
          <>
            {visibility.show_title ? (
            <h3 className={`m-0 mb-[4px] text-[13.5px] sm:text-[14.5px] font-semibold text-[#222222] leading-[1.32] ${resolvedStyle.title_lines === 1 && cardStyle ? 'line-clamp-1' : 'line-clamp-2'} transition-colors duration-200 group-hover:text-[#000000]`}>
              {product.title}
            </h3>
            ) : null}

            <div className="flex items-baseline justify-between gap-2">
              {visibility.show_price && formattedPrice !== null ? (
                <div className="flex flex-wrap items-baseline gap-x-[6px] gap-y-0.5 text-[13px] sm:text-[13.5px] leading-[1.35] tabular-nums">
                  <span
                    className={
                      isSaleActive
                        ? 'font-semibold text-[#b91c1c]'
                        : 'font-medium text-[#111111]'
                    }
                  >
                    {product.hasFromPrefix ? `From ${formattedPrice}` : formattedPrice}
                  </span>
                  {formattedCompareAt ? (
                    <span className="text-[11.5px] sm:text-[12px] line-through text-[#8c8c8c]">
                      {formattedCompareAt}
                    </span>
                  ) : null}
                </div>
              ) : isQuoteOnly ? (
                visibility.show_quote_cta ? (
                  <QuoteLink
                    title={product.title}
                    previewMode={previewMode}
                    productHref={product.href}
                    onPreviewNavigate={handlePreviewNavigate}
                  />
                ) : null
              ) : visibility.show_price ? (
                <div className="text-[13px] leading-[1.35] font-medium text-[#737373] tracking-[0.01em]">
                  Unavailable
                </div>
              ) : null}

              {hasRating && product.ratingAvg !== null ? (
                <span
                  className="inline-flex items-center gap-[3px] text-[11.5px] text-[#555555] tabular-nums shrink-0"
                  aria-label={`Rated ${product.ratingAvg.toFixed(1)} out of 5 from ${product.reviewCount} reviews`}
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    className="w-[11.5px] h-[11.5px] text-[#c89b3c]"
                  >
                    <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                  </svg>
                  <span>{product.ratingAvg.toFixed(1)}</span>
                </span>
              ) : null}
            </div>
          </>
        )}
      </div>
      ) : null}
    </div>
  )
}
