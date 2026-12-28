'use client'

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from 'react'
import Link from 'next/link'
import { Heart } from 'lucide-react'
import { resolveCustomProductPricingDisplay } from '@/lib/custom-product-pricing'
import { openFloatingContactWidget } from '@/lib/floating-contact-bus'
import {
  formatFavoritesAriaLabel,
  formatFavoritesCount,
  normalizeFavoritesCount,
} from '@/lib/format'
import type { CatalogProductCard } from '@/lib/storefront-api'
import { toSafeCoverVideoUrl } from '@/lib/media-url'
import { retryOriginalImage, thumbnailSrcSet } from '@/lib/responsive-images'
import {
  computeWaterfallAspectRatio,
  needsWaterfallAspectProbe,
  sharedWaterfallAspectCache,
  shouldAcceptRuntimeWaterfallAspectRatio,
  type WaterfallAspectResolutionOptions,
} from '@/lib/waterfall-layout'
import { CardCoverVideo } from './CardCoverVideo'
import { SafeMediaImage } from './SafeMediaImage'
import { CardNavigationFeedback } from './CardNavigationFeedback'
import { useIntentPrefetch } from './useIntentPrefetch'

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

const GRID_ASPECT_OPTIONS: WaterfallAspectResolutionOptions = {
  ignoreDetailVideo: true,
}

export interface ProductCardProps {
  product: CatalogProductCard
  order?: number
  layout?: 'carousel' | 'grid'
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

/**
 * Refined 1:1 homepage product card powered by Step 2A `/store/catalog/products`:
 * - Rounded 12px card with square studio photo (`70vw` max 300px mobile, 250px desktop)
 * - Zero-flash desktop hover zoom + ready-gated `hoverImage` overlay (base photo stays
 *   strictly `opacity-100` underneath so light `#f5f5f5` background never bleeds through)
 * - Restrained luxury top-left micro-badge (no legacy WP orange text or notched ribbon)
 * - Honest `tabular-nums` major-unit pricing or quiet `Custom Quote` (zero Deposit strings)
 */
export function ProductCard({
  product,
  order = 0,
  layout = 'carousel',
}: ProductCardProps) {
  const hoverImgRef = useRef<HTMLImageElement | null>(null)
  const [hoveredProductId, setHoveredProductId] = useState<string | null>(null)
  const [warmedHoverSrc, setWarmedHoverSrc] = useState<string | null>(null)
  const [loadedHoverSrc, setLoadedHoverSrc] = useState<string | null>(null)
  const [failedHoverSrc, setFailedHoverSrc] = useState<string | null>(null)
  const [measuredRatios, setMeasuredRatios] = useState<ReadonlyMap<string, number>>(
    () => new Map()
  )

  const coverVideoUrl = toSafeCoverVideoUrl(product.cover_video_url)
  const hasCoverVideo = Boolean(coverVideoUrl)
  const isGridLayout = layout === 'grid'

  // Seed cached natural aspect ratio for non-homepage grid cards AFTER hydration
  useIsomorphicLayoutEffect(() => {
    if (!isGridLayout) return
    const seededMap = new Map<string, number>()
    if (sharedWaterfallAspectCache.seedInto([product], seededMap, GRID_ASPECT_OPTIONS) > 0) {
      setMeasuredRatios(seededMap)
    }
  }, [isGridLayout, product])

  const handleGridMediaNaturalDimensions = useCallback(
    (width: number, height: number, mediaUrl: string) => {
      if (
        !isGridLayout ||
        !mediaUrl ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
      ) {
        return
      }
      const accepted = shouldAcceptRuntimeWaterfallAspectRatio(
        product,
        mediaUrl,
        width / height,
        GRID_ASPECT_OPTIONS
      )
      if (!accepted) return
      const clamped = sharedWaterfallAspectCache.set(
        accepted.aspectKey,
        accepted.clampedRatio
      )
      if (clamped === null) return
      setMeasuredRatios((prev) => {
        const existing = prev.get(accepted.aspectKey)
        if (existing !== undefined && Math.abs(existing - clamped) <= 1e-4) {
          return prev
        }
        const next = new Map(prev)
        next.set(accepted.aspectKey, clamped)
        return next
      })
    },
    [isGridLayout, product]
  )

  const gridAspect = isGridLayout
    ? computeWaterfallAspectRatio(product, 'natural', measuredRatios, GRID_ASPECT_OPTIONS)
    : null
  const needsGridAspectProbe =
    isGridLayout &&
    needsWaterfallAspectProbe(product, measuredRatios, 'natural', GRID_ASPECT_OPTIONS)
  const needsGridCoverProbe = Boolean(needsGridAspectProbe && hasCoverVideo)
  const needsGridImageProbe = Boolean(needsGridAspectProbe && !hasCoverVideo)

  const pillLabel =
    product.sale?.label ||
    product.badge ||
    (product.isReadyToShip ? 'Ready to Ship' : null) ||
    product.primaryTag?.name ||
    null

  const hoverImageUrl =
    !hasCoverVideo &&
    product.image &&
    product.hoverImage &&
    product.hoverImage !== product.image &&
    failedHoverSrc !== product.hoverImage
      ? product.hoverImage
      : null
  const isCardHovered = hoveredProductId === product.id
  const shouldMountHover = Boolean(
    hoverImageUrl &&
      (warmedHoverSrc === hoverImageUrl || loadedHoverSrc === hoverImageUrl)
  )
  const isHoverImgLoaded = Boolean(
    hoverImageUrl && loadedHoverSrc === hoverImageUrl
  )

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

  useIsomorphicLayoutEffect(() => {
    if (!shouldMountHover || !hoverImageUrl) return
    const img = hoverImgRef.current
    if (
      img &&
      img.complete &&
      img.naturalWidth > 0 &&
      img.getAttribute('src') === hoverImageUrl
    ) {
      markHoverReady(hoverImageUrl, img)
    }
  }, [shouldMountHover, hoverImageUrl, markHoverReady])

  const { onHoverStart, onHoverEnd, onFocusPrefetch } = useIntentPrefetch(
    product.href
  )

  const activateHover = useCallback(() => {
    setHoveredProductId(product.id)
    if (hoverImageUrl) {
      setWarmedHoverSrc(hoverImageUrl)
    }
    onHoverStart()
  }, [product.id, hoverImageUrl, onHoverStart])

  const isQuoteOnly = Boolean(
    product.requiresQuote || product.customPricing?.pricing_mode === 'custom_quote'
  )
  const customPricingDisplay = isQuoteOnly
    ? resolveCustomProductPricingDisplay(product.customPricing)
    : null
  const isCustomQuoteCard = Boolean(customPricingDisplay || isQuoteOnly)
  const formattedPrice =
    !isQuoteOnly && product.price
      ? formatCatalogMoney(product.price, product.currencyCode)
      : null
  const formattedCompareAt =
    !isQuoteOnly && product.compareAtPrice
      ? formatCatalogMoney(product.compareAtPrice, product.currencyCode)
      : null
  const isSaleActive = Boolean(product.isFlashSale || product.sale?.active)
  const favoritesCount = normalizeFavoritesCount(product.favoritesCount)
  const hasRating = product.ratingAvg !== null && product.reviewCount > 0
  const hasFavorites = favoritesCount > 0

  const handleCustomQuoteClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return
      }
      if (
        openFloatingContactWidget({
          source: 'catalog_quote',
          returnFocusEl: event.currentTarget,
          ...(event.detail > 0
            ? { clientX: event.clientX, clientY: event.clientY }
            : {}),
        })
      ) {
        event.preventDefault()
      }
    },
    []
  )

  const linkLayoutClasses =
    layout === 'grid'
      ? 'w-full'
      : 'shrink-0 snap-start w-[70vw] min-w-[250px] max-w-[300px] md:w-[calc(33.333%-20px)] md:min-w-0 md:max-w-none lg:w-[calc(25%-22.5px)] lg:max-w-[280px]'

  const sizes = isGridLayout
    ? 'auto, (min-width: 1200px) 266px, (min-width: 1024px) calc(25vw - 34px), (min-width: 768px) calc(33.333vw - 32px), (min-width: 640px) calc(50vw - 36px), calc(50vw - 24px)'
    : 'auto, (min-width: 1024px) 280px, (min-width: 768px) calc(33.333vw - 33px), clamp(250px, 70vw, 300px)'
  const mediaLayoutClasses = isGridLayout
    ? ''
    : 'h-[70vw] max-h-[300px] md:h-[250px]'
  const gridMediaFrameStyle = gridAspect
    ? { aspectRatio: gridAspect.cssAspectRatio }
    : undefined

  const sharedCardInteractionProps = {
    'data-product-card': product.id,
    'data-has-cover-video': hasCoverVideo ? 'true' : undefined,
    'data-has-hover-image': hoverImageUrl ? 'true' : undefined,
    onMouseEnter: activateHover,
    onMouseMove: () => {
      if (!isCardHovered) activateHover()
    },
    onMouseLeave: () => {
      setHoveredProductId((prev) => (prev === product.id ? null : prev))
      onHoverEnd()
    },
    onFocus: () => {
      if (hoverImageUrl) {
        setWarmedHoverSrc(hoverImageUrl)
      }
      onFocusPrefetch()
    },
  }

  const mediaFrame = (
    <div
      style={gridMediaFrameStyle}
      data-card-aspect-ratio={
        gridAspect ? String(Number(gridAspect.ratio.toFixed(4))) : undefined
      }
      className={`relative w-full ${mediaLayoutClasses} bg-[#f5f5f5] overflow-hidden rounded-[12px] isolate`}
    >
      {pillLabel ? (
        <span className="pointer-events-none absolute top-[10px] left-[10px] z-10 inline-flex items-center rounded-full border border-white/15 bg-[#111111] text-white px-[10px] py-[4px] text-[11px] font-medium tracking-[0.02em] leading-none">
          {pillLabel}
        </span>
      ) : null}

      <div
        className={`${
          isGridLayout ? 'absolute inset-0' : 'relative'
        } w-full h-full transform-gpu backface-hidden transition-transform duration-500 ease-out md:group-hover:scale-[1.04]`}
      >
        {hasCoverVideo && coverVideoUrl ? (
          <CardCoverVideo
            productId={product.id}
            coverVideoUrl={coverVideoUrl}
            posterUrl={product.image}
            alt={product.title}
            order={order}
            hovered={isCardHovered}
            probeAspectRatio={needsGridCoverProbe}
            onNaturalDimensions={
              isGridLayout ? handleGridMediaNaturalDimensions : undefined
            }
          />
        ) : (
          <>
            <SafeMediaImage
              src={product.image}
              sizes={sizes}
              alt={product.title}
              loading="lazy"
              onNaturalDimensions={
                needsGridImageProbe ? handleGridMediaNaturalDimensions : undefined
              }
              className="w-full h-full object-cover object-center block opacity-100 backface-hidden"
            />

            {shouldMountHover && hoverImageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                ref={hoverImgRef}
                sizes={sizes}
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
                  isCardHovered && isHoverImgLoaded ? 'md:opacity-100' : 'opacity-0'
                }`}
              />
            ) : null}
          </>
        )}
      </div>
    </div>
  )

  const ratingBadge =
    hasRating && product.ratingAvg !== null ? (
      <span
        className="inline-flex items-center gap-[3px] shrink-0 whitespace-nowrap"
        aria-label={`Rated ${product.ratingAvg.toFixed(1)} out of 5 from ${product.reviewCount} reviews`}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="currentColor"
          className="w-[12px] h-[12px] text-[#c89b3c] shrink-0"
        >
          <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
        </svg>
        <span>{product.ratingAvg.toFixed(1)}</span>
        <span className="text-[#8c8c8c]">({product.reviewCount})</span>
      </span>
    ) : null

  const favoritesBadge = hasFavorites ? (
    <span
      data-card-favorites="true"
      data-testid="card-favorites-count"
      aria-label={formatFavoritesAriaLabel(favoritesCount)}
      className="inline-flex items-center gap-[3px] font-medium text-[#666666] tabular-nums shrink-0 whitespace-nowrap"
    >
      <Heart
        aria-hidden="true"
        className="w-[12px] h-[12px] text-[#737373] shrink-0"
        strokeWidth={1.65}
      />
      <span>{formatFavoritesCount(favoritesCount)}</span>
    </span>
  ) : null

  if (isCustomQuoteCard) {
    return (
      <div
        {...sharedCardInteractionProps}
        data-track-id="product_card"
        className={`group relative block bg-white rounded-[12px] overflow-hidden text-inherit transition-transform duration-150 active:scale-[0.992] motion-reduce:active:scale-100 ${linkLayoutClasses}`}
      >
        <Link
          href={product.href}
          prefetch={false}
          className="block text-inherit no-underline rounded-t-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#111111]"
        >
          <CardNavigationFeedback />
          {mediaFrame}
          <div className="pt-[12px] pb-[8px]">
            <h3 className="m-0 text-[15px] md:text-[15.5px] font-semibold text-[#222222] leading-[1.4] line-clamp-2 min-h-[42px] md:min-h-[44px] transition-colors duration-200 group-hover:text-[#000000]">
              {product.title}
            </h3>
          </div>
        </Link>

        <div className="pb-[15px] md:pb-[20px]">
          {customPricingDisplay ? (
            <div className="flex flex-col gap-1">
              <a
                href="/contact"
                aria-label={`Request a custom quote for ${product.title}`}
                aria-haspopup="dialog"
                data-floating-contact-external-trigger="true"
                data-card-custom-quote-trigger="true"
                data-track-id="get_price_cta"
                onClick={handleCustomQuoteClick}
                className="group/quote relative z-10 block w-full cursor-pointer text-inherit no-underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
              >
                <span
                  className="block min-w-0 w-full tabular-nums"
                  data-custom-pricing-kind={customPricingDisplay.kind}
                >
                  <span
                    data-card-price-primary="true"
                    className={
                      customPricingDisplay.range_label
                        ? 'block text-[13.5px] sm:text-[14px] leading-[1.35] font-semibold text-[#111111] group-hover/quote:underline decoration-[#111111]/45 underline-offset-[3px]'
                        : 'block text-[12px] leading-[1.4] font-medium text-[#674d26] transition-colors duration-150 group-hover/quote:text-[#4e3819] group-hover/quote:underline decoration-[#674d26]/60 underline-offset-[3px]'
                    }
                  >
                    {customPricingDisplay.primary_label}
                  </span>
                  <span
                    data-card-price-secondary="true"
                    className="block mt-[2px] text-[11.5px] sm:text-[12px] leading-[1.35] font-normal text-[#595959] transition-colors duration-150 group-hover/quote:text-[#111111]"
                  >
                    {customPricingDisplay.kind === 'quote_only'
                      ? 'Made to order'
                      : customPricingDisplay.card_secondary_label}
                  </span>
                </span>
              </a>

              {hasRating || hasFavorites ? (
                <Link
                  href={product.href}
                  prefetch={false}
                  className="mt-[2px] flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] sm:text-[12px] text-[#555555] tabular-nums no-underline"
                >
                  {ratingBadge}
                  {favoritesBadge}
                </Link>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <a
                  href="/contact"
                  aria-label={`Request a custom quote for ${product.title}`}
                  aria-haspopup="dialog"
                  data-floating-contact-external-trigger="true"
                  data-card-custom-quote-trigger="true"
                  onClick={handleCustomQuoteClick}
                  className="group/quote relative z-10 inline-block cursor-pointer text-inherit no-underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
                >
                  <span
                    data-card-price-primary="true"
                    className="block text-[12px] leading-[1.4] font-medium text-[#674d26] transition-colors duration-150 group-hover/quote:text-[#4e3819] group-hover/quote:underline decoration-[#674d26]/60 underline-offset-[3px]"
                  >
                    Custom Quote
                  </span>
                </a>

                {!hasFavorites && ratingBadge ? (
                  <Link
                    href={product.href}
                    prefetch={false}
                    className="inline-flex items-center text-[12px] text-[#555555] tabular-nums shrink-0 no-underline"
                  >
                    {ratingBadge}
                  </Link>
                ) : null}
              </div>

              {hasFavorites ? (
                <Link
                  href={product.href}
                  prefetch={false}
                  className="mt-[2px] flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] sm:text-[12px] text-[#555555] tabular-nums no-underline"
                >
                  {ratingBadge}
                  {favoritesBadge}
                </Link>
              ) : null}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <Link
      href={product.href}
      prefetch={false}
      {...sharedCardInteractionProps}
      data-track-id="product_card"
      className={`group relative block bg-white rounded-[12px] overflow-hidden text-inherit no-underline transition-transform duration-150 active:scale-[0.992] motion-reduce:active:scale-100 ${linkLayoutClasses} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2`}
    >
      <CardNavigationFeedback />
      {mediaFrame}

      <div className="pt-[12px] pb-[15px] md:pb-[20px]">
        <h3 className="m-0 mb-[8px] text-[15px] md:text-[15.5px] font-semibold text-[#222222] leading-[1.4] line-clamp-2 min-h-[42px] md:min-h-[44px] transition-colors duration-200 group-hover:text-[#000000]">
          {product.title}
        </h3>

        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
            {formattedPrice ? (
              <div className="flex flex-wrap items-baseline gap-x-[6px] gap-y-0.5 text-[14px] leading-[1.4] tabular-nums">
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
                  <span className="text-[12.5px] line-through text-[#8c8c8c]">
                    {formattedCompareAt}
                  </span>
                ) : null}
              </div>
            ) : (
              <div className="text-[13.5px] leading-[1.4] font-medium text-[#737373] tracking-[0.01em]">
                {product.inStock === false ? 'Out of Stock' : 'Unavailable'}
              </div>
            )}

            {!hasFavorites && ratingBadge ? (
              <span className="inline-flex items-center text-[12px] text-[#555555] tabular-nums shrink-0">
                {ratingBadge}
              </span>
            ) : null}
          </div>

          {hasFavorites ? (
            <div className="mt-[2px] flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] sm:text-[12px] text-[#555555] tabular-nums">
              {ratingBadge}
              {favoritesBadge}
            </div>
          ) : null}
        </div>
      </div>
    </Link>
  )
}
