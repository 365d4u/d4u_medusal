import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Expand,
  MessageCircle,
  Play,
  X,
} from 'lucide-react'
import type {
  LpProductItemBlock,
  LpProductItemCard,
  LpProductMedia,
} from '../../../../../packages/contracts/src/lp-blocks'
import ViewportProductVideo from '../ViewportProductVideo'

export interface ProductItemIslandProps {
  variant: LpProductItemBlock['variant']
  surface: 'white' | 'stone' | 'obsidian'
  columns: 2 | 3 | 4
  items: readonly LpProductItemCard[]
  filters?: ReadonlyArray<{ id: string; label: string }>
  enableFilters?: boolean
}

function formatUsd(amount: number): string {
  const hasCents = Math.abs(amount % 1) > 0.001
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: hasCents ? 2 : 0,
      maximumFractionDigits: 2,
    }).format(amount)
  } catch {
    return `$${hasCents ? amount.toFixed(2) : Math.round(amount)}`
  }
}

function formatInstallment(priceUsd: number): string {
  return formatUsd(priceUsd / 4)
}

function getSurfaceTokens(surface: 'white' | 'stone' | 'obsidian') {
  const isObsidian = surface === 'obsidian'
  return {
    isObsidian,
    cardBg: isObsidian
      ? 'bg-[#141414] border-[#262420] hover:border-[#4A4338]'
      : 'bg-[#FFFFFF] border-[#E7E2DA] hover:border-[#C9C4BA]',
    mediaStage: isObsidian ? 'bg-[#1C1B19]' : 'bg-[#F5F5F3]',
    badgePill: isObsidian
      ? 'bg-[#0B0B0B] text-[#FAF7F0] border-[#C9A96E]/45'
      : 'bg-[#111111] text-white border-white/15',
    titleText: isObsidian ? 'text-white' : 'text-[#111111]',
    mutedText: isObsidian ? 'text-white/70' : 'text-[#595959]',
    subtleText: isObsidian ? 'text-white/50' : 'text-[#737373]',
    eyebrowText: isObsidian ? 'text-[#C9A96E]' : 'text-[#8A6C34]',
    divider: isObsidian ? 'border-[#262420]' : 'border-[#EFECE6]',
    specPill: isObsidian
      ? 'border-[#2A2824] bg-[#1A1917] text-white/80'
      : 'border-[#E7E2DA] bg-[#F7F6F3] text-[#444444]',
    primaryBtn: isObsidian
      ? 'bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#EFECE6]'
      : 'bg-[#0B0B0B] text-white hover:bg-[#222222]',
    secondaryBtn: isObsidian
      ? 'border-white/25 bg-[#141414] text-white hover:border-white hover:bg-[#1E1D1B]'
      : 'border-[#D5CFC4] bg-[#FFFFFF] text-[#111111] hover:border-[#0B0B0B] hover:bg-[#F7F6F3]',
    tabActive: isObsidian
      ? 'bg-[#FFFFFF] text-[#0B0B0B] border-[#FFFFFF]'
      : 'bg-[#0B0B0B] text-white border-[#0B0B0B]',
    tabInactive: isObsidian
      ? 'bg-[#141414] text-white/75 border-[#2A2824] hover:border-[#C9A96E] hover:text-white'
      : 'bg-[#FFFFFF] text-[#555555] border-[#E7E2DA] hover:border-[#0B0B0B] hover:text-[#0B0B0B]',
    swatchRing: isObsidian ? 'ring-white/80 ring-offset-[#141414]' : 'ring-[#0B0B0B] ring-offset-[#FFFFFF]',
    swatchIdleBorder: isObsidian ? 'border-white/25' : 'border-black/15',
    arrowBtn: isObsidian
      ? 'border-[#2A2824] bg-[#141414] text-white hover:border-[#C9A96E] disabled:opacity-35'
      : 'border-[#E7E2DA] bg-[#FFFFFF] text-[#0B0B0B] hover:border-[#0B0B0B] disabled:opacity-35',
  }
}

function ProductRating({
  rating,
  reviewCount,
  isObsidian,
}: {
  rating?: number
  reviewCount?: number
  isObsidian: boolean
}) {
  if (typeof rating !== 'number') return null
  return (
    <span
      className={`inline-flex items-center gap-1 text-[11.5px] tabular-nums shrink-0 ${
        isObsidian ? 'text-white/75' : 'text-[#555555]'
      }`}
      aria-label={
        typeof reviewCount === 'number' && reviewCount > 0
          ? `Rated ${rating.toFixed(1)} out of 5 from ${reviewCount} reviews`
          : `Rated ${rating.toFixed(1)} out of 5`
      }
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        fill="currentColor"
        className="w-3 h-3 text-[#C89B3C] shrink-0"
      >
        <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
      </svg>
      <span>{rating.toFixed(1)}</span>
      {typeof reviewCount === 'number' && reviewCount > 0 && (
        <span className={isObsidian ? 'text-white/45' : 'text-[#8C8C8C]'}>({reviewCount})</span>
      )}
    </span>
  )
}

function ProductCardTile({
  item,
  surface,
  compact = false,
}: {
  item: LpProductItemCard
  surface: 'white' | 'stone' | 'obsidian'
  compact?: boolean
}) {
  const tokens = getSurfaceTokens(surface)
  const [hoverLoaded, setHoverLoaded] = useState(false)
  const [selectedSwatchIdx, setSelectedSwatchIdx] = useState(() => {
    const idx = item.swatches?.findIndex((s) => s.active) ?? -1
    return idx >= 0 ? idx : 0
  })

  const hasCompareAt =
    typeof item.compareAtPriceUsd === 'number' &&
    typeof item.priceUsd === 'number' &&
    item.compareAtPriceUsd > item.priceUsd
  const primaryPriceDisplay =
    item.priceLabel ?? (typeof item.priceUsd === 'number' ? formatUsd(item.priceUsd) : 'Custom Quote')
  const showKlarna = item.showKlarnaHint === true && typeof item.priceUsd === 'number' && item.priceUsd >= 35
  const useVideoFirst = Boolean(item.videoUrl && item.preferVideo !== false)
  const hasHover = !useVideoFirst && Boolean(item.hoverImage && item.hoverImage.src !== item.image.src)

  return (
    <article
      data-product-item-card={item.id}
      data-product-handle={item.productHandle}
      data-has-video={useVideoFirst ? 'true' : 'false'}
      data-track-id="product_card"
      className={`group flex flex-col rounded-[12px] border overflow-hidden transition-colors duration-200 ${tokens.cardBg}`}
    >
      {/* Square studio media aligned with www.365d4u.com ProductCard (Video-First when available) */}
      <div className={`relative w-full aspect-square overflow-hidden ${tokens.mediaStage}`}>
        {item.badge && (
          <span
            className={`pointer-events-none absolute top-2.5 left-2.5 z-20 inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] sm:text-[10.5px] font-medium tracking-[0.02em] leading-none ${tokens.badgePill}`}
          >
            {item.badge}
          </span>
        )}

        {useVideoFirst && item.videoUrl ? (
          <>
            <a
              href={item.primaryCta.href}
              data-d4u-cta={item.primaryCta.ctaId ?? `product_card_${item.id}`}
              data-d4u-event={item.primaryCta.event ?? 'view_item'}
              data-d4u-placement={item.primaryCta.placement ?? 'lp_product_grid'}
              data-d4u-product-handle={item.primaryCta.productHandle ?? item.productHandle}
              data-track-id={item.primaryCta.trackId ?? 'lp_primary_cta'}
              aria-label={item.title}
              className="absolute inset-0 z-10 block no-underline"
            />
            <div className="relative w-full h-full">
              <ViewportProductVideo
                src={item.videoUrl}
                poster={item.image.src}
                alt={item.image.alt || item.title}
                duration={item.videoDuration}
                showToggleControl={true}
                controlPositionClass="bottom-2.5 right-2.5"
                className="w-full h-full object-cover object-center block"
              />
            </div>
          </>
        ) : (
          <a
            href={item.primaryCta.href}
            data-d4u-cta={item.primaryCta.ctaId ?? `product_card_${item.id}`}
            data-d4u-event={item.primaryCta.event ?? 'view_item'}
            data-d4u-placement={item.primaryCta.placement ?? 'lp_product_grid'}
            data-d4u-product-handle={item.primaryCta.productHandle ?? item.productHandle}
            data-track-id={item.primaryCta.trackId ?? 'lp_primary_cta'}
            aria-label={item.title}
            className="relative block w-full h-full no-underline"
          >
            <div className="relative w-full h-full transform-gpu transition-transform duration-500 ease-out md:group-hover:scale-[1.04]">
              <img
                src={item.image.src}
                alt={item.image.alt || item.title}
                width={item.image.width ?? 640}
                height={item.image.height ?? 640}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover object-center block opacity-100"
              />

              {hasHover && item.hoverImage && (
                <img
                  src={item.hoverImage.src}
                  alt=""
                  aria-hidden="true"
                  width={item.hoverImage.width ?? 640}
                  height={item.hoverImage.height ?? 640}
                  loading="lazy"
                  decoding="async"
                  onLoad={() => setHoverLoaded(true)}
                  className={`pointer-events-none absolute inset-0 w-full h-full object-cover object-center block transition-opacity duration-300 ease-out ${
                    hoverLoaded ? 'opacity-0 md:group-hover:opacity-100' : 'opacity-0'
                  }`}
                />
              )}
            </div>
          </a>
        )}
      </div>

      {/* Card Body */}
      <div className={`${compact ? 'p-3.5 sm:p-4' : 'p-3 sm:p-4'} flex-1 flex flex-col justify-between gap-3`}>
        <div className="space-y-2 min-w-0">
          {/* Swatches + rating row */}
          {(item.swatches?.length || typeof item.rating === 'number') && (
            <div className="flex items-center justify-between gap-2 min-h-[18px]">
              {item.swatches && item.swatches.length > 0 ? (
                <div className="flex items-center gap-1.5" role="group" aria-label="Metal finishes">
                  {item.swatches.map((swatch, idx) => {
                    const isSelected = idx === selectedSwatchIdx
                    return (
                      <button
                        key={`${swatch.label}-${swatch.hex}`}
                        type="button"
                        title={swatch.label}
                        aria-label={swatch.label}
                        aria-pressed={isSelected}
                        onClick={() => setSelectedSwatchIdx(idx)}
                        style={{ backgroundColor: swatch.hex }}
                        className={`h-3.5 w-3.5 rounded-full border cursor-pointer transition-transform ${
                          isSelected
                            ? `ring-1 ring-offset-1 ${tokens.swatchRing} border-transparent scale-105`
                            : `${tokens.swatchIdleBorder} hover:scale-105`
                        }`}
                      />
                    )
                  })}
                </div>
              ) : (
                <span />
              )}
              <ProductRating
                rating={item.rating}
                reviewCount={item.reviewCount}
                isObsidian={tokens.isObsidian}
              />
            </div>
          )}

          {/* Title */}
          <h3
            className={`m-0 text-[13.5px] sm:text-[15px] font-semibold leading-[1.35] line-clamp-2 min-h-[36px] sm:min-h-[40px] ${tokens.titleText}`}
          >
            <a
              href={item.primaryCta.href}
              data-d4u-cta={item.primaryCta.ctaId ?? `product_title_${item.id}`}
              data-d4u-event={item.primaryCta.event ?? 'view_item'}
              data-d4u-placement={item.primaryCta.placement ?? 'lp_product_grid'}
              data-d4u-product-handle={item.primaryCta.productHandle ?? item.productHandle}
              data-track-id={item.primaryCta.trackId ?? 'lp_primary_cta'}
              className="text-inherit no-underline hover:underline underline-offset-2"
            >
              {item.title}
            </a>
          </h3>

          {/* Price + Compare-at + restrained Klarna/Afterpay hint */}
          <div className="space-y-0.5 tabular-nums">
            <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
              <span
                className={`text-[13.5px] sm:text-[15px] font-semibold ${
                  hasCompareAt
                    ? tokens.isObsidian
                      ? 'text-[#E8C88A]'
                      : 'text-[#0B0B0B]'
                    : tokens.titleText
                }`}
              >
                {primaryPriceDisplay}
              </span>
              {hasCompareAt && typeof item.compareAtPriceUsd === 'number' && (
                <span className={`text-[11.5px] sm:text-[12.5px] line-through ${tokens.subtleText}`}>
                  {formatUsd(item.compareAtPriceUsd)}
                </span>
              )}
            </div>

            {showKlarna && typeof item.priceUsd === 'number' && (
              <p className={`m-0 text-[10.5px] sm:text-[11px] leading-[1.35] ${tokens.subtleText}`}>
                4 interest-free payments of {formatInstallment(item.priceUsd)} with Klarna / Afterpay
              </p>
            )}
          </div>

          {/* Compact spec tags */}
          {item.specs && item.specs.length > 0 && (
            <div className="hidden sm:flex flex-wrap gap-1.5 pt-0.5">
              {item.specs.slice(0, 2).map((spec) => (
                <span
                  key={spec}
                  className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10.5px] leading-tight ${tokens.specPill}`}
                >
                  {spec}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* CTAs: Clean on 393px 2-column grid without cramping */}
        <div className={`pt-2.5 border-t ${tokens.divider} flex flex-col sm:flex-row items-stretch sm:items-center gap-1.5 sm:gap-2`}>
          <a
            href={item.primaryCta.href}
            data-d4u-cta={item.primaryCta.ctaId ?? `product_cta_${item.id}`}
            data-d4u-event={item.primaryCta.event ?? 'view_item'}
            data-d4u-placement={item.primaryCta.placement ?? 'lp_product_grid'}
            data-d4u-channel={item.primaryCta.channel}
            data-d4u-product-handle={item.primaryCta.productHandle ?? item.productHandle}
            data-track-id={item.primaryCta.trackId ?? 'lp_primary_cta'}
            className={`flex-1 inline-flex items-center justify-center gap-1 rounded-full px-3 py-2 text-[11.5px] sm:text-[12px] font-medium transition-colors no-underline whitespace-nowrap ${tokens.primaryBtn}`}
          >
            <span className="truncate">{item.primaryCta.label}</span>
            <ArrowUpRight className="h-3 w-3 shrink-0 hidden sm:inline" aria-hidden="true" />
          </a>

          {item.secondaryCta && (
            <a
              href={item.secondaryCta.href}
              data-d4u-cta={item.secondaryCta.ctaId ?? `product_secondary_${item.id}`}
              data-d4u-event={item.secondaryCta.event ?? 'contact'}
              data-d4u-placement={item.secondaryCta.placement ?? 'lp_product_inquiry'}
              data-d4u-channel={item.secondaryCta.channel}
              data-d4u-product-handle={item.secondaryCta.productHandle ?? item.productHandle}
              data-track-id={item.secondaryCta.trackId ?? 'lp_secondary_cta'}
              className={`inline-flex items-center justify-center gap-1 rounded-full border px-3 py-2 text-[11px] sm:text-[12px] font-medium transition-colors no-underline whitespace-nowrap ${tokens.secondaryBtn}`}
            >
              <MessageCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{item.secondaryCta.label}</span>
            </a>
          )}
        </div>
      </div>
    </article>
  )
}

function FeaturedSpotlightView({
  items,
  surface,
}: {
  items: readonly LpProductItemCard[]
  surface: 'white' | 'stone' | 'obsidian'
}) {
  const tokens = getSurfaceTokens(surface)
  const [activeItemIdx, setActiveItemIdx] = useState(0)
  const activeItem = items[activeItemIdx] ?? items[0]!

  const gallery = useMemo<LpProductMedia[]>(() => {
    if (activeItem.gallery && activeItem.gallery.length > 0) {
      return activeItem.gallery
    }
    const list: LpProductMedia[] = [activeItem.image]
    if (activeItem.hoverImage && activeItem.hoverImage.src !== activeItem.image.src) {
      list.push(activeItem.hoverImage)
    }
    return list
  }, [activeItem])

  const hasVideo = Boolean(activeItem.videoUrl && activeItem.preferVideo !== false)
  const [showingVideo, setShowingVideo] = useState(hasVideo)
  const [activeImgIdx, setActiveImgIdx] = useState(0)
  const [selectedSwatchIdx, setSelectedSwatchIdx] = useState(() => {
    const idx = activeItem.swatches?.findIndex((s) => s.active) ?? -1
    return idx >= 0 ? idx : 0
  })
  const [zoomOpen, setZoomOpen] = useState(false)

  useEffect(() => {
    setShowingVideo(Boolean(activeItem.videoUrl && activeItem.preferVideo !== false))
    setActiveImgIdx(0)
    const idx = activeItem.swatches?.findIndex((s) => s.active) ?? -1
    setSelectedSwatchIdx(idx >= 0 ? idx : 0)
  }, [activeItem])

  const totalMediaSlides = (hasVideo ? 1 : 0) + gallery.length
  const currentSlideNumber = hasVideo
    ? showingVideo
      ? 1
      : activeImgIdx + 2
    : activeImgIdx + 1

  const stepSpotlightMedia = useCallback(
    (delta: -1 | 1) => {
      if (totalMediaSlides <= 1) return
      const currentZeroIdx = hasVideo ? (showingVideo ? 0 : activeImgIdx + 1) : activeImgIdx
      const nextZeroIdx = (currentZeroIdx + delta + totalMediaSlides) % totalMediaSlides
      if (hasVideo && nextZeroIdx === 0) {
        setShowingVideo(true)
      } else {
        setShowingVideo(false)
        setActiveImgIdx(hasVideo ? nextZeroIdx - 1 : nextZeroIdx)
      }
    },
    [hasVideo, showingVideo, activeImgIdx, totalMediaSlides],
  )

  useEffect(() => {
    if (!zoomOpen) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setZoomOpen(false)
      } else if (event.key === 'ArrowRight' && totalMediaSlides > 1) {
        stepSpotlightMedia(1)
      } else if (event.key === 'ArrowLeft' && totalMediaSlides > 1) {
        stepSpotlightMedia(-1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [zoomOpen, totalMediaSlides, stepSpotlightMedia])

  const currentMedia = gallery[activeImgIdx] ?? gallery[0]!
  const hasCompareAt =
    typeof activeItem.compareAtPriceUsd === 'number' &&
    typeof activeItem.priceUsd === 'number' &&
    activeItem.compareAtPriceUsd > activeItem.priceUsd
  const priceDisplay =
    activeItem.priceLabel ??
    (typeof activeItem.priceUsd === 'number' ? formatUsd(activeItem.priceUsd) : 'Custom Quote')
  const showKlarna =
    activeItem.showKlarnaHint === true &&
    typeof activeItem.priceUsd === 'number' &&
    activeItem.priceUsd >= 35
  const activeSwatch = activeItem.swatches?.[selectedSwatchIdx]

  return (
    <div className="space-y-6">
      {items.length > 1 && (
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Featured pieces">
          {items.map((item, idx) => {
            const selected = idx === activeItemIdx
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveItemIdx(idx)}
                className={`rounded-full border px-4 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer ${
                  selected ? tokens.tabActive : tokens.tabInactive
                }`}
              >
                {item.title}
              </button>
            )
          })}
        </div>
      )}

      <div
        data-product-spotlight={activeItem.id}
        className={`rounded-xl border overflow-hidden grid grid-cols-1 lg:grid-cols-12 ${tokens.cardBg}`}
      >
        {/* Left: Video-First gallery + click to zoom */}
        <div className={`lg:col-span-6 p-4 sm:p-6 flex flex-col gap-3.5 border-b lg:border-b-0 lg:border-r ${tokens.divider}`}>
          <div className={`relative w-full aspect-square rounded-[12px] overflow-hidden ${tokens.mediaStage}`}>
            {activeItem.badge && (
              <span
                className={`pointer-events-none absolute top-3 left-3 z-20 inline-flex items-center rounded-full border px-3 py-1 text-[11px] font-medium tracking-[0.03em] leading-none ${tokens.badgePill}`}
              >
                {activeItem.badge}
              </span>
            )}

            {hasVideo && showingVideo && activeItem.videoUrl ? (
              <div className="relative w-full h-full">
                <ViewportProductVideo
                  src={activeItem.videoUrl}
                  poster={activeItem.image.src}
                  alt={activeItem.image.alt || activeItem.title}
                  duration={activeItem.videoDuration}
                  showToggleControl={true}
                  controlPositionClass="bottom-3 left-3"
                  className="w-full h-full object-cover object-center block"
                />
                <button
                  type="button"
                  onClick={() => setZoomOpen(true)}
                  aria-label={`Expand video for ${activeItem.title}`}
                  className="absolute bottom-3 right-3 z-20 inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-[#0B0B0B]/85 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-[#0B0B0B] hover:border-white/50 transition-colors cursor-pointer"
                >
                  <Expand className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Expand</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setZoomOpen(true)}
                aria-label={`Zoom image of ${activeItem.title}`}
                className="group relative block w-full h-full border-0 p-0 bg-transparent cursor-zoom-in"
              >
                <img
                  src={currentMedia.src}
                  alt={currentMedia.alt || activeItem.title}
                  width={currentMedia.width ?? 900}
                  height={currentMedia.height ?? 900}
                  loading="eager"
                  decoding="async"
                  className="w-full h-full object-cover object-center block transition-transform duration-500 ease-out md:group-hover:scale-[1.03]"
                />
                <span className="pointer-events-none absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-full bg-[#0B0B0B]/85 px-3 py-1.5 text-[11px] font-medium text-white">
                  <Expand className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Zoom</span>
                </span>
              </button>
            )}
          </div>

          {totalMediaSlides > 1 && (
            <div className="flex items-center gap-2.5 overflow-x-auto pb-0.5" role="group" aria-label="Product media thumbnails">
              {hasVideo && (
                <button
                  type="button"
                  onClick={() => setShowingVideo(true)}
                  aria-label={`Play video preview of ${activeItem.title}`}
                  aria-pressed={showingVideo}
                  className={`relative h-16 w-16 sm:h-[74px] sm:w-[74px] shrink-0 rounded-[10px] overflow-hidden border-2 p-0 cursor-pointer transition-colors ${tokens.mediaStage} ${
                    showingVideo
                      ? tokens.isObsidian
                        ? 'border-[#C9A96E]'
                        : 'border-[#0B0B0B]'
                      : tokens.isObsidian
                        ? 'border-[#262420] opacity-75 hover:opacity-100'
                        : 'border-[#E7E2DA] opacity-80 hover:opacity-100'
                  }`}
                >
                  <img
                    src={activeItem.image.src}
                    alt={`${activeItem.title} video thumbnail`}
                    width={120}
                    height={120}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover block"
                  />
                  <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#0B0B0B]/45">
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#0B0B0B]/90 border border-white/30 text-white">
                      <Play className="h-3 w-3 fill-current ml-0.5" aria-hidden="true" />
                    </span>
                  </span>
                </button>
              )}

              {gallery.map((media, idx) => {
                const isSelected = !showingVideo && idx === activeImgIdx
                return (
                  <button
                    key={`${media.src}-${idx}`}
                    type="button"
                    onClick={() => {
                      setShowingVideo(false)
                      setActiveImgIdx(idx)
                    }}
                    aria-label={`View image ${idx + 1} of ${activeItem.title}`}
                    aria-pressed={isSelected}
                    className={`relative h-16 w-16 sm:h-[74px] sm:w-[74px] shrink-0 rounded-[10px] overflow-hidden border-2 p-0 cursor-pointer transition-colors ${tokens.mediaStage} ${
                      isSelected
                        ? tokens.isObsidian
                          ? 'border-[#C9A96E]'
                          : 'border-[#0B0B0B]'
                        : tokens.isObsidian
                          ? 'border-[#262420] opacity-70 hover:opacity-100'
                          : 'border-[#E7E2DA] opacity-75 hover:opacity-100'
                    }`}
                  >
                    <img
                      src={media.src}
                      alt={media.alt || `${activeItem.title} thumbnail ${idx + 1}`}
                      width={120}
                      height={120}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover block"
                    />
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Right: Deep merchandising details */}
        <div className="lg:col-span-6 p-5 sm:p-8 flex flex-col justify-between gap-6">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {activeItem.categoryLabel ? (
                <p className={`m-0 text-[11.5px] font-semibold uppercase tracking-[0.14em] ${tokens.eyebrowText}`}>
                  {activeItem.categoryLabel}
                </p>
              ) : (
                <span />
              )}
              <ProductRating
                rating={activeItem.rating}
                reviewCount={activeItem.reviewCount}
                isObsidian={tokens.isObsidian}
              />
            </div>

            <div className="space-y-2">
              <h3 className={`m-0 text-[24px] sm:text-[30px] font-semibold leading-[1.16] ${tokens.titleText}`}>
                {activeItem.title}
              </h3>
              {activeItem.subtitle && (
                <p className={`m-0 text-[14px] sm:text-[15px] leading-relaxed ${tokens.mutedText}`}>
                  {activeItem.subtitle}
                </p>
              )}
            </div>

            {/* Pricing */}
            <div className={`py-3.5 border-y ${tokens.divider} space-y-1 tabular-nums`}>
              <div className="flex flex-wrap items-baseline gap-2.5">
                <span className={`text-[24px] sm:text-[26px] font-semibold ${tokens.titleText}`}>
                  {priceDisplay}
                </span>
                {hasCompareAt && typeof activeItem.compareAtPriceUsd === 'number' && (
                  <span className={`text-[15px] line-through ${tokens.subtleText}`}>
                    {formatUsd(activeItem.compareAtPriceUsd)}
                  </span>
                )}
              </div>
              {showKlarna && typeof activeItem.priceUsd === 'number' && (
                <p className={`m-0 text-[12px] leading-snug ${tokens.mutedText}`}>
                  Or 4 interest-free payments of{' '}
                  <strong className={`font-semibold ${tokens.titleText}`}>
                    {formatInstallment(activeItem.priceUsd)}
                  </strong>{' '}
                  with Klarna or Afterpay
                </p>
              )}
            </div>

            {/* Metal swatches */}
            {activeItem.swatches && activeItem.swatches.length > 0 && (
              <div className="space-y-2">
                <p className={`m-0 text-[12px] font-medium ${tokens.mutedText}`}>
                  Finish:{' '}
                  <span className={`font-semibold ${tokens.titleText}`}>
                    {activeSwatch?.label ?? activeItem.swatches[0]?.label}
                  </span>
                </p>
                <div className="flex flex-wrap items-center gap-2.5">
                  {activeItem.swatches.map((swatch, idx) => {
                    const selected = idx === selectedSwatchIdx
                    return (
                      <button
                        key={`${swatch.label}-${swatch.hex}`}
                        type="button"
                        onClick={() => setSelectedSwatchIdx(idx)}
                        aria-pressed={selected}
                        className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[12px] font-medium cursor-pointer transition-colors ${
                          selected ? tokens.tabActive : tokens.tabInactive
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          style={{ backgroundColor: swatch.hex }}
                          className={`h-3.5 w-3.5 rounded-full border ${tokens.swatchIdleBorder}`}
                        />
                        <span>{swatch.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {/* 1-5 craft highlights */}
            {activeItem.specs && activeItem.specs.length > 0 && (
              <ul className="m-0 p-0 list-none space-y-2 pt-1">
                {activeItem.specs.slice(0, 5).map((spec) => (
                  <li key={spec} className={`flex items-start gap-2.5 text-[13.5px] leading-snug ${tokens.mutedText}`}>
                    <span
                      aria-hidden="true"
                      className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                        tokens.isObsidian
                          ? 'bg-[#C9A96E]/20 text-[#C9A96E]'
                          : 'bg-[#FAF7F0] text-[#8A6C34] border border-[#E5D7BC]'
                      }`}
                    >
                      <Check className="h-2.5 w-2.5" strokeWidth={2.5} />
                    </span>
                    <span>{spec}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Primary & Secondary CTAs */}
          <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <a
              href={activeItem.primaryCta.href}
              data-d4u-cta={activeItem.primaryCta.ctaId ?? `spotlight_primary_${activeItem.id}`}
              data-d4u-event={activeItem.primaryCta.event ?? 'view_item'}
              data-d4u-placement={activeItem.primaryCta.placement ?? 'lp_product_spotlight'}
              data-d4u-channel={activeItem.primaryCta.channel}
              data-d4u-product-handle={activeItem.primaryCta.productHandle ?? activeItem.productHandle}
              data-track-id={activeItem.primaryCta.trackId ?? 'lp_primary_cta'}
              className={`flex-1 inline-flex items-center justify-center gap-2 rounded-full px-6 py-3.5 text-[14px] font-semibold transition-colors no-underline ${tokens.primaryBtn}`}
            >
              <span>{activeItem.primaryCta.label}</span>
              <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" />
            </a>

            {activeItem.secondaryCta && (
              <a
                href={activeItem.secondaryCta.href}
                data-d4u-cta={activeItem.secondaryCta.ctaId ?? `spotlight_secondary_${activeItem.id}`}
                data-d4u-event={activeItem.secondaryCta.event ?? 'contact'}
                data-d4u-placement={activeItem.secondaryCta.placement ?? 'lp_product_spotlight_contact'}
                data-d4u-channel={activeItem.secondaryCta.channel}
                data-d4u-product-handle={activeItem.secondaryCta.productHandle ?? activeItem.productHandle}
                data-track-id={activeItem.secondaryCta.trackId ?? 'lp_secondary_cta'}
                className={`inline-flex items-center justify-center gap-2 rounded-full border px-6 py-3.5 text-[14px] font-medium transition-colors no-underline whitespace-nowrap ${tokens.secondaryBtn}`}
              >
                <MessageCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{activeItem.secondaryCta.label}</span>
              </a>
            )}
          </div>
        </div>
      </div>

      {/* Pure solid Lightbox zoom modal */}
      {zoomOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${activeItem.title} enlarged gallery`}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-[#0B0B0B]/85 p-4 sm:p-6"
          onClick={() => setZoomOpen(false)}
        >
          <div
            className="relative w-full max-w-[820px] rounded-xl border border-[#2A2824] bg-[#0B0B0B] overflow-hidden"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#262420]">
              <p className="m-0 text-[13.5px] font-medium text-white truncate">
                {activeItem.title} ({currentSlideNumber}/{totalMediaSlides})
              </p>
              <button
                type="button"
                onClick={() => setZoomOpen(false)}
                aria-label="Close zoomed preview"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/20 bg-[#141414] text-white hover:border-white cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="relative bg-[#141414] flex items-center justify-center max-h-[72vh] overflow-hidden">
              {hasVideo && showingVideo && activeItem.videoUrl ? (
                <video
                  key={`zoom-video-${activeItem.id}`}
                  src={activeItem.videoUrl}
                  poster={activeItem.image.src}
                  controls
                  autoPlay
                  muted
                  loop
                  playsInline
                  preload="metadata"
                  data-track-id="lp_video_player"
                  className="max-h-[72vh] w-full object-contain bg-[#0B0B0B]"
                />
              ) : (
                <img
                  src={currentMedia.src}
                  alt={currentMedia.alt || activeItem.title}
                  className="max-h-[72vh] w-auto max-w-full object-contain block"
                />
              )}
              {totalMediaSlides > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="Previous media"
                    onClick={() => stepSpotlightMedia(-1)}
                    className="absolute left-3 top-1/2 -translate-y-1/2 inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/25 bg-[#0B0B0B]/85 text-white hover:border-white cursor-pointer"
                  >
                    <ChevronLeft className="h-5 w-5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="Next media"
                    onClick={() => stepSpotlightMedia(1)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/25 bg-[#0B0B0B]/85 text-white hover:border-white cursor-pointer"
                  >
                    <ChevronRight className="h-5 w-5" aria-hidden="true" />
                  </button>
                </>
              )}
            </div>

            {totalMediaSlides > 1 && (
              <div className="px-4 py-3 border-t border-[#262420] bg-[#141414] flex items-center gap-2 overflow-x-auto">
                {hasVideo && (
                  <button
                    type="button"
                    onClick={() => setShowingVideo(true)}
                    className={`inline-flex items-center gap-1.5 h-11 px-3 rounded-lg border text-[11.5px] font-medium shrink-0 cursor-pointer transition-colors ${
                      showingVideo
                        ? 'border-[#C9A96E] bg-[#1F1D19] text-[#FAF7F0]'
                        : 'border-[#2A2824] bg-[#0B0B0B] text-white/70 hover:text-white'
                    }`}
                  >
                    <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                    <span>Video{activeItem.videoDuration ? ` (${activeItem.videoDuration})` : ''}</span>
                  </button>
                )}
                {gallery.map((media, idx) => {
                  const selected = !showingVideo && idx === activeImgIdx
                  return (
                    <button
                      key={`zoom-thumb-${media.src}-${idx}`}
                      type="button"
                      onClick={() => {
                        setShowingVideo(false)
                        setActiveImgIdx(idx)
                      }}
                      aria-label={`View photo ${idx + 1}`}
                      className={`h-11 w-11 shrink-0 rounded-lg overflow-hidden border-2 p-0 cursor-pointer ${
                        selected ? 'border-[#C9A96E]' : 'border-[#2A2824] opacity-70 hover:opacity-100'
                      }`}
                    >
                      <img
                        src={media.src}
                        alt={media.alt || `${activeItem.title} photo ${idx + 1}`}
                        className="w-full h-full object-cover block"
                      />
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function CompactCarouselView({
  items,
  surface,
}: {
  items: readonly LpProductItemCard[]
  surface: 'white' | 'stone' | 'obsidian'
}) {
  const tokens = getSurfaceTokens(surface)
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const [canPrev, setCanPrev] = useState(false)
  const [canNext, setCanNext] = useState(items.length > 1)

  const syncScrollState = useCallback(() => {
    const el = scrollerRef.current
    if (!el) return
    setCanPrev(el.scrollLeft > 8)
    setCanNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 8)
  }, [])

  useEffect(() => {
    syncScrollState()
    const onResize = () => syncScrollState()
    window.addEventListener('resize', onResize, { passive: true })
    return () => window.removeEventListener('resize', onResize)
  }, [syncScrollState, items.length])

  const scrollByStep = (direction: -1 | 1) => {
    const el = scrollerRef.current
    if (!el) return
    const delta = Math.max(260, Math.round(el.clientWidth * 0.78)) * direction
    el.scrollBy({ left: delta, behavior: 'smooth' })
  }

  return (
    <div className="space-y-4">
      <div className="hidden sm:flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => scrollByStep(-1)}
          disabled={!canPrev}
          aria-label="Scroll products left"
          className={`inline-flex h-9 w-9 items-center justify-center rounded-full border transition-colors cursor-pointer disabled:cursor-not-allowed ${tokens.arrowBtn}`}
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => scrollByStep(1)}
          disabled={!canNext}
          aria-label="Scroll products right"
          className={`inline-flex h-9 w-9 items-center justify-center rounded-full border transition-colors cursor-pointer disabled:cursor-not-allowed ${tokens.arrowBtn}`}
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Zero outer overflow: inner horizontal scroll track with snap */}
      <div className="w-full overflow-hidden">
        <div
          ref={scrollerRef}
          onScroll={syncScrollState}
          data-product-carousel-track="true"
          className="flex gap-3.5 sm:gap-5 overflow-x-auto snap-x snap-mandatory scroll-smooth pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {items.map((item) => (
            <div
              key={item.id}
              className="w-[232px] sm:w-[270px] lg:w-[286px] shrink-0 snap-start"
            >
              <ProductCardTile item={item} surface={surface} compact />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export default function ProductItemIsland({
  variant,
  surface,
  columns,
  items,
  filters = [],
  enableFilters = false,
}: ProductItemIslandProps) {
  const tokens = getSurfaceTokens(surface)
  const [activeFilter, setActiveFilter] = useState<string>('all')

  const showFilterBar = variant === 'product-grid' && enableFilters && filters.length > 0
  const filteredItems = useMemo(() => {
    if (!showFilterBar || activeFilter === 'all') return items
    return items.filter((item) => item.category === activeFilter)
  }, [items, showFilterBar, activeFilter])

  if (variant === 'featured-spotlight') {
    return <FeaturedSpotlightView items={items} surface={surface} />
  }

  if (variant === 'compact-carousel') {
    return <CompactCarouselView items={items} surface={surface} />
  }

  const gridColsClass =
    columns === 2
      ? 'grid-cols-2 lg:grid-cols-2 gap-3 sm:gap-6'
      : columns === 3
        ? 'grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-6'
        : 'grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-5'

  return (
    <div className="space-y-6 sm:space-y-8">
      {showFilterBar && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Filter products">
            {filters.map((filter) => {
              const active = filter.id === activeFilter
              return (
                <button
                  key={filter.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveFilter(filter.id)}
                  className={`rounded-full px-4 py-1.5 sm:py-2 text-[12.5px] sm:text-[13px] font-medium transition-colors cursor-pointer border ${
                    active ? tokens.tabActive : tokens.tabInactive
                  }`}
                >
                  {filter.label}
                </button>
              )
            })}
          </div>
          <p className={`m-0 text-[12.5px] tabular-nums ${tokens.subtleText}`}>
            Showing {filteredItems.length} {filteredItems.length === 1 ? 'piece' : 'pieces'}
          </p>
        </div>
      )}

      <div className={`grid ${gridColsClass}`}>
        {filteredItems.map((item) => (
          <ProductCardTile key={item.id} item={item} surface={surface} />
        ))}
      </div>
    </div>
  )
}
