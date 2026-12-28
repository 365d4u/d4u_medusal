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
import { openFloatingContactWidget } from '@/lib/floating-contact-bus'
import {
  formatFavoritesAriaLabel,
  formatFavoritesCount,
  normalizeFavoritesCount,
} from '@/lib/format'
import type { CatalogProductCard } from '@/lib/storefront-api'
import { toSafeCoverVideoUrl } from '@/lib/media-url'
import { EDITORIAL_SIZES, retryOriginalImage, thumbnailSrcSet } from '@/lib/responsive-images'
import {
  deriveWhatsHotMicroTag,
  resolveWhatsHotPriceDisplay,
  type WhatsHotTabItem,
} from '@/lib/whats-hot'
import { CardCoverVideo } from './CardCoverVideo'
import { SafeMediaImage } from './SafeMediaImage'
import { CardNavigationFeedback } from './CardNavigationFeedback'
import { useIntentPrefetch } from './useIntentPrefetch'

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

export const EDITORIAL_CARD_WIDTH_CLASSES =
  'shrink-0 snap-start w-[58vw] min-w-[204px] max-w-[244px] sm:w-[calc((100%-24px)/2.5)] sm:min-w-0 sm:max-w-none md:w-[calc((100%-32px)/3)] lg:w-[calc((100%-54px)/4)]'

export const EDITORIAL_TRACK_GAP_CLASSES = 'flex gap-[14px] sm:gap-[16px] lg:gap-[18px]'

export interface EditorialShowcaseCardProps {
  product: CatalogProductCard
  activeTab?: Pick<WhatsHotTabItem, 'key' | 'label'> | null
  fallbackMicroTag?: string | null
  order?: number
  sectionKey: 'fresh-drops' | 'whats-hot' | 'collections'
}

/**
 * Unified 1:1 square editorial product card shared across homepage `Fresh Drops`,
 * `What's Hot`, and `Collections` shelves:
 * - Solid surfaces only (zero backdrop-blur)
 * - Pure white card with hairline #E5E2DC border, crisp 1:1 dark-studio frame
 *   (9:16 cover videos are center-cropped via `object-cover object-center`)
 * - Item 156 hover redline: base image stays permanently opacity-100 underneath,
 *   hover_image reveals strictly after complete + naturalWidth + decode readiness
 * - Truthful micro-eyebrow tag + strict pricing invariants (Custom Quote / Unavailable / $0.00)
 */
export function EditorialShowcaseCard({
  product,
  activeTab = null,
  fallbackMicroTag = null,
  order = 0,
  sectionKey,
}: EditorialShowcaseCardProps) {
  const hoverImgRef = useRef<HTMLImageElement | null>(null)
  const [hoveredProductId, setHoveredProductId] = useState<string | null>(null)
  const [warmedHoverSrc, setWarmedHoverSrc] = useState<string | null>(null)
  const [loadedHoverSrc, setLoadedHoverSrc] = useState<string | null>(null)
  const [failedHoverSrc, setFailedHoverSrc] = useState<string | null>(null)

  const coverVideoUrl = toSafeCoverVideoUrl(product.cover_video_url)
  const hasCoverVideo = Boolean(coverVideoUrl)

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

  const favoritesCount = normalizeFavoritesCount(product.favoritesCount)
  const favorites = favoritesCount > 0 ? (
    <span
      data-card-favorites="true"
      data-testid="card-favorites-count"
      aria-label={formatFavoritesAriaLabel(favoritesCount)}
      className="inline-flex items-center gap-[3px] text-[11px] font-medium text-[#666666] tabular-nums shrink-0 whitespace-nowrap leading-[1.25]"
    >
      <Heart
        aria-hidden="true"
        className="w-[11px] h-[11px] text-[#737373] shrink-0"
        strokeWidth={1.65}
      />
      <span>{formatFavoritesCount(favoritesCount)}</span>
    </span>
  ) : null
  const microTag = deriveWhatsHotMicroTag(product, activeTab, fallbackMicroTag)
  const priceDisplay = resolveWhatsHotPriceDisplay(product)
  const isCustomQuoteCard = priceDisplay.kind === 'custom_quote'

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

  const sharedCardInteractionProps = {
    'data-editorial-card': sectionKey,
    'data-whats-hot-card': sectionKey === 'whats-hot' ? 'true' : undefined,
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
      data-editorial-media={sectionKey}
      data-whats-hot-media={sectionKey === 'whats-hot' ? 'true' : undefined}
      className="relative w-full aspect-square overflow-hidden bg-[#111113] isolate"
    >
      <div className="relative w-full h-full transform-gpu backface-hidden transition-transform duration-500 ease-out md:group-hover:scale-[1.03]">
        {hasCoverVideo && coverVideoUrl ? (
          <CardCoverVideo
            productId={product.id}
            coverVideoUrl={coverVideoUrl}
            posterUrl={product.image}
            alt={product.title}
            order={order}
            hovered={isCardHovered}
          />
        ) : (
          <>
            <SafeMediaImage
              src={product.image}
              sizes={EDITORIAL_SIZES}
              alt={product.title}
              loading="lazy"
              className="w-full h-full object-cover object-center block opacity-100 backface-hidden"
            />

            {shouldMountHover && hoverImageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                ref={hoverImgRef}
                sizes={EDITORIAL_SIZES}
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

  const headerRows = (
    <>
      {microTag ? (
        <div className="flex items-center justify-between gap-2 min-h-[14px]">
          <span
            data-editorial-micro-tag={microTag.tone}
            data-whats-hot-micro-tag={sectionKey === 'whats-hot' ? microTag.tone : undefined}
            className={`min-w-0 text-[10.5px] font-semibold uppercase tracking-[0.09em] leading-none truncate ${
              microTag.tone === 'flash' ? 'text-[#B42318]' : 'text-[#737373]'
            }`}
          >
            {microTag.label}
          </span>
          {favorites}
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <h3 className="m-0 min-w-0 text-[14px] font-semibold text-[#111111] leading-snug line-clamp-1">
          {product.title}
        </h3>
        {!microTag ? favorites : null}
      </div>
    </>
  )

  if (isCustomQuoteCard) {
    return (
      <div
        {...sharedCardInteractionProps}
        className={`group relative ${EDITORIAL_CARD_WIDTH_CLASSES} rounded-2xl bg-white border border-[#E5E2DC] overflow-hidden flex flex-col text-inherit transition-[color,border-color,transform] duration-200 hover:border-[#C9C4BA] active:scale-[0.992] motion-reduce:active:scale-100`}
      >
        <Link
          href={product.href}
          prefetch={false}
          className="block text-inherit no-underline rounded-t-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#111111]"
        >
          <CardNavigationFeedback />
          {mediaFrame}
          <div className="px-4 pt-4 pb-1.5 flex flex-col gap-1.5 bg-white">
            {headerRows}
          </div>
        </Link>

        <div className="px-4 pb-4 bg-white flex-1">
          <a
            href="/contact"
            aria-label={`Request a custom quote for ${product.title}`}
            aria-haspopup="dialog"
            data-floating-contact-external-trigger="true"
            data-card-custom-quote-trigger="true"
            onClick={handleCustomQuoteClick}
            className="group/quote relative z-10 block w-full cursor-pointer text-inherit no-underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
          >
            {priceDisplay.secondaryText ? (
              <span
                data-custom-pricing-kind={priceDisplay.customPricingKind}
                className="flex flex-col gap-0.5 tabular-nums min-w-0 min-h-[20px]"
              >
                <span
                  data-card-price-primary="true"
                  className={
                    priceDisplay.customPricingKind === 'quote_only' ||
                    priceDisplay.customPricingKind === 'deposit_only'
                      ? 'text-[12px] leading-[1.4] font-medium text-[#674d26] transition-colors duration-150 group-hover/quote:text-[#4e3819] group-hover/quote:underline decoration-[#674d26]/60 underline-offset-[3px]'
                      : 'text-[13.5px] leading-[1.3] font-semibold text-[#111111] break-words group-hover/quote:underline decoration-[#111111]/45 underline-offset-[3px]'
                  }
                >
                  {priceDisplay.primaryText}
                </span>
                <span
                  data-card-price-secondary="true"
                  className="text-[11.5px] leading-[1.3] font-normal text-[#595959] break-words transition-colors duration-150 group-hover/quote:text-[#111111]"
                >
                  {priceDisplay.customPricingKind === 'quote_only'
                    ? 'Made to order'
                    : priceDisplay.secondaryText}
                </span>
              </span>
            ) : (
              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[13.5px] leading-snug tabular-nums min-w-0 min-h-[20px]">
                <span
                  data-card-price-primary="true"
                  className="text-[12px] font-medium text-[#674d26] transition-colors duration-150 group-hover/quote:text-[#4e3819] group-hover/quote:underline decoration-[#674d26]/60 underline-offset-[3px]"
                >
                  {priceDisplay.primaryText}
                </span>
              </span>
            )}
          </a>
        </div>
      </div>
    )
  }

  return (
    <Link
      href={product.href}
      prefetch={false}
      {...sharedCardInteractionProps}
      className={`group relative ${EDITORIAL_CARD_WIDTH_CLASSES} rounded-2xl bg-white border border-[#E5E2DC] overflow-hidden flex flex-col text-inherit no-underline transition-[color,border-color,transform] duration-200 hover:border-[#C9C4BA] active:scale-[0.992] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-white`}
    >
      <CardNavigationFeedback />
      {mediaFrame}

      <div className="p-4 flex flex-col gap-1.5 bg-white">
        {headerRows}

        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[13.5px] leading-snug tabular-nums min-w-0 min-h-[20px]">
          {priceDisplay.kind === 'priced' ? (
            <>
              <span
                className={
                  priceDisplay.isSale
                    ? 'font-semibold text-[#111111]'
                    : 'font-medium text-[#111111]'
                }
              >
                {priceDisplay.primaryText}
              </span>
              {priceDisplay.compareAtText ? (
                <span className="text-[12.5px] text-[#8C8C8C] line-through">
                  {priceDisplay.compareAtText}
                </span>
              ) : null}
            </>
          ) : (
            <span className="font-normal text-[#525252]">
              {priceDisplay.primaryText}
            </span>
          )}
        </div>
      </div>
    </Link>
  )
}

export function EditorialShowcaseCardSkeleton() {
  return (
    <div
      aria-hidden="true"
      className={`${EDITORIAL_CARD_WIDTH_CLASSES} rounded-2xl bg-white border border-[#E5E2DC] overflow-hidden flex flex-col`}
    >
      <div className="w-full aspect-square bg-[#F2F0EB]" />
      <div className="p-4 flex flex-col gap-2 bg-white">
        <div className="h-2.5 w-20 rounded bg-[#ECE9E2]" />
        <div className="h-4 w-4/5 rounded bg-[#ECE9E2]" />
        <div className="h-4 w-24 rounded bg-[#F2F0EB]" />
      </div>
    </div>
  )
}
