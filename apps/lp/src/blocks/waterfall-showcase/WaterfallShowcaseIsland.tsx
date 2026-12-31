import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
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
  LpProductMedia,
  LpWaterfallAspectRatio,
  LpWaterfallItem,
  LpWaterfallShowcaseBlock,
} from '../../../../../packages/contracts/src/lp-blocks'
import ViewportProductVideo from '../ViewportProductVideo'

export interface WaterfallShowcaseIslandProps {
  variant: LpWaterfallShowcaseBlock['variant']
  surface: 'white' | 'stone' | 'obsidian'
  columns: 2 | 3 | 4
  items: readonly LpWaterfallItem[]
  filters?: ReadonlyArray<{ id: string; label: string }>
  enableFilters?: boolean
  initialCount: number
  loadMoreStep: number
  loadMoreLabel: string
  enableLightbox: boolean
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

const ASPECT_CLASS_MAP: Record<LpWaterfallAspectRatio, string> = {
  portrait: 'aspect-[3/4]',
  tall: 'aspect-[2/3]',
  square: 'aspect-square',
  landscape: 'aspect-[4/3]',
  auto: '',
}

const ASPECT_WEIGHT_MAP: Record<LpWaterfallAspectRatio, number> = {
  portrait: 1.33,
  tall: 1.5,
  square: 1.0,
  landscape: 0.75,
  auto: 1.15,
}

function getSurfaceTokens(surface: 'white' | 'stone' | 'obsidian') {
  const isObsidian = surface === 'obsidian'
  return {
    isObsidian,
    cardBg: isObsidian
      ? 'bg-[#141414] border-[#262420] hover:border-[#4A4338]'
      : 'bg-[#FFFFFF] border-[#E7E2DA] hover:border-[#C9C4BA]',
    mediaStage: isObsidian ? 'bg-[#1C1B19]' : 'bg-[#F4F2EE]',
    titleText: isObsidian ? 'text-white' : 'text-[#111111]',
    mutedText: isObsidian ? 'text-white/70' : 'text-[#555555]',
    subtleText: isObsidian ? 'text-white/50' : 'text-[#737373]',
    eyebrowText: isObsidian ? 'text-[#C9A96E]' : 'text-[#8A6C34]',
    divider: isObsidian ? 'border-[#262420]' : 'border-[#EFECE6]',
    badgePill: isObsidian
      ? 'bg-[#0B0B0B] text-[#FAF7F0] border-[#C9A96E]/45'
      : 'bg-[#111111] text-white border-white/15',
    tabActive: isObsidian
      ? 'bg-[#FFFFFF] text-[#0B0B0B] border-[#FFFFFF]'
      : 'bg-[#0B0B0B] text-white border-[#0B0B0B]',
    tabInactive: isObsidian
      ? 'bg-[#141414] text-white/75 border-[#2A2824] hover:border-[#C9A96E] hover:text-white'
      : 'bg-[#FFFFFF] text-[#555555] border-[#E7E2DA] hover:border-[#0B0B0B] hover:text-[#0B0B0B]',
    loadMoreBtn: isObsidian
      ? 'border-white/30 bg-[#141414] text-white hover:border-[#C9A96E] hover:bg-[#1E1D1B]'
      : 'border-[#0B0B0B] bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white',
  }
}

function resolveResponsiveColumns(maxColumns: 2 | 3 | 4, viewportWidth: number): number {
  if (viewportWidth < 640) return Math.min(maxColumns, 2)
  if (viewportWidth < 1024) return Math.min(maxColumns, 3)
  return maxColumns
}

/**
 * Sequential greedy balancing by estimated card height.
 * Because items 0..N-1 are placed strictly in order, clicking "Load More"
 * appends items N..M to the shortest columns without shifting any existing card.
 */
function distributeIntoBalancedColumns(
  items: readonly LpWaterfallItem[],
  colCount: number,
  footerWeight: number,
): Array<Array<{ item: LpWaterfallItem; flatIndex: number }>> {
  const safeCols = Math.max(1, colCount)
  const buckets: Array<Array<{ item: LpWaterfallItem; flatIndex: number }>> = Array.from(
    { length: safeCols },
    () => [],
  )
  const heights = new Array<number>(safeCols).fill(0)

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!
    let shortestIdx = 0
    for (let c = 1; c < safeCols; c += 1) {
      if (heights[c]! < heights[shortestIdx]!) {
        shortestIdx = c
      }
    }
    buckets[shortestIdx]!.push({ item, flatIndex: i })
    heights[shortestIdx] = heights[shortestIdx]! + (ASPECT_WEIGHT_MAP[item.aspectRatio] ?? 1.2) + footerWeight
  }

  return buckets
}

function WaterfallLightbox({
  items,
  activeIndex,
  onSelectIndex,
  onClose,
}: {
  items: readonly LpWaterfallItem[]
  activeIndex: number
  onSelectIndex: (nextIndex: number) => void
  onClose: () => void
}) {
  const item = items[activeIndex]
  const [mediaIdx, setMediaIdx] = useState(0)
  const [showingVideo, setShowingVideo] = useState(true)

  const gallery = useMemo<LpProductMedia[]>(() => {
    if (!item) return []
    if (item.gallery && item.gallery.length > 0) {
      const hasCover = item.gallery.some((img) => img.src === item.image.src)
      return hasCover ? item.gallery : [item.image, ...item.gallery]
    }
    return [item.image]
  }, [item])

  useEffect(() => {
    setMediaIdx(0)
    setShowingVideo(item?.mediaType === 'video' && Boolean(item.videoUrl))
  }, [activeIndex, item])

  useEffect(() => {
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowRight' && items.length > 1) {
        event.preventDefault()
        onSelectIndex((activeIndex + 1) % items.length)
      } else if (event.key === 'ArrowLeft' && items.length > 1) {
        event.preventDefault()
        onSelectIndex((activeIndex - 1 + items.length) % items.length)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [activeIndex, items.length, onClose, onSelectIndex])

  if (!item) return null

  const hasVideo = item.mediaType === 'video' && Boolean(item.videoUrl)
  const currentMedia = gallery[mediaIdx] ?? item.image

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      data-waterfall-lightbox="true"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[#0B0B0B]/85 p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-[1040px] max-h-[92vh] rounded-xl border border-[#2B2925] bg-[#111111] text-white overflow-hidden flex flex-col lg:flex-row"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Top bar on mobile + close button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close detail lightbox"
          data-waterfall-lightbox-close="true"
          className="absolute top-3 right-3 z-20 inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/25 bg-[#0B0B0B] text-white hover:border-white cursor-pointer"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>

        {/* Left: Primary photo or video player */}
        <div className="relative lg:w-[60%] bg-[#0B0B0B] flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-[#24221E]">
          <div className="relative flex-1 min-h-[260px] sm:min-h-[380px] max-h-[58vh] lg:max-h-[78vh] flex items-center justify-center overflow-hidden bg-[#0B0B0B]">
            {hasVideo && showingVideo && item.videoUrl ? (
              <video
                key={`${item.id}-${item.videoUrl}`}
                src={item.videoUrl}
                poster={item.image.src}
                controls
                autoPlay
                playsInline
                preload="metadata"
                data-track-id="lp_video_player"
                className="max-h-[58vh] lg:max-h-[78vh] w-full h-full object-contain bg-[#0B0B0B]"
              />
            ) : (
              <img
                src={currentMedia.src}
                alt={currentMedia.alt || item.title}
                className="max-h-[58vh] lg:max-h-[78vh] w-auto max-w-full object-contain block"
              />
            )}

            {/* Prev / Next item navigation arrows */}
            {items.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => onSelectIndex((activeIndex - 1 + items.length) % items.length)}
                  aria-label="Previous showcase item"
                  className="absolute left-3 top-1/2 -translate-y-1/2 inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/25 bg-[#0B0B0B]/85 text-white hover:border-white cursor-pointer"
                >
                  <ChevronLeft className="h-5 w-5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => onSelectIndex((activeIndex + 1) % items.length)}
                  aria-label="Next showcase item"
                  className="absolute right-3 top-1/2 -translate-y-1/2 inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/25 bg-[#0B0B0B]/85 text-white hover:border-white cursor-pointer"
                >
                  <ChevronRight className="h-5 w-5" aria-hidden="true" />
                </button>
              </>
            )}
          </div>

          {/* Multi-media / gallery switcher strip */}
          {(gallery.length > 1 || hasVideo) && (
            <div className="px-4 py-3 border-t border-[#24221E] bg-[#141414] flex items-center gap-2 overflow-x-auto">
              {hasVideo && (
                <button
                  type="button"
                  onClick={() => setShowingVideo(true)}
                  className={`inline-flex items-center gap-1.5 h-12 px-3 rounded-lg border text-[11.5px] font-medium shrink-0 cursor-pointer transition-colors ${
                    showingVideo
                      ? 'border-[#C9A96E] bg-[#1F1D19] text-[#FAF7F0]'
                      : 'border-[#2A2824] bg-[#0B0B0B] text-white/70 hover:text-white'
                  }`}
                >
                  <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  <span>Video{item.videoDuration ? ` (${item.videoDuration})` : ''}</span>
                </button>
              )}

              {gallery.map((media, idx) => {
                const selected = !showingVideo && idx === mediaIdx
                return (
                  <button
                    key={`${media.src}-${idx}`}
                    type="button"
                    onClick={() => {
                      setShowingVideo(false)
                      setMediaIdx(idx)
                    }}
                    aria-label={`View photo ${idx + 1}`}
                    className={`h-12 w-12 shrink-0 rounded-lg overflow-hidden border-2 p-0 cursor-pointer ${
                      selected ? 'border-[#C9A96E]' : 'border-[#2A2824] opacity-70 hover:opacity-100'
                    }`}
                  >
                    <img
                      src={media.src}
                      alt={media.alt || `${item.title} photo ${idx + 1}`}
                      className="w-full h-full object-cover block"
                    />
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Right: Piece details + CTAs */}
        <div className="lg:w-[40%] p-5 sm:p-7 flex flex-col justify-between gap-5 overflow-y-auto">
          <div className="space-y-4 pr-8 lg:pr-10">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#C9A96E]">
              <span>
                {String(activeIndex + 1).padStart(2, '0')} / {String(items.length).padStart(2, '0')}
              </span>
              {item.categoryLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{item.categoryLabel}</span>
                </>
              )}
              {item.badge && (
                <span className="rounded-full border border-[#C9A96E]/45 bg-[#1B1915] px-2.5 py-0.5 text-[10px] tracking-[0.06em] text-[#FAF7F0]">
                  {item.badge}
                </span>
              )}
            </div>

            <h3 className="m-0 text-[22px] sm:text-[26px] font-semibold leading-snug text-white">
              {item.title}
            </h3>

            {item.meta && (
              <p className="m-0 text-[13px] font-medium text-[#C9A96E]">{item.meta}</p>
            )}

            {item.priceLabel && (
              <p className="m-0 text-[20px] font-semibold text-white tabular-nums">
                {item.priceLabel}
              </p>
            )}

            {item.subtitle && (
              <p className="m-0 text-[13.5px] leading-relaxed text-white/75">{item.subtitle}</p>
            )}

            {item.specs && item.specs.length > 0 && (
              <ul className="m-0 p-0 list-none space-y-2 pt-2 border-t border-[#24221E]">
                {item.specs.map((spec) => (
                  <li key={spec} className="flex items-start gap-2 text-[13px] text-white/80">
                    <Check className="h-3.5 w-3.5 text-[#C9A96E] mt-0.5 shrink-0" aria-hidden="true" />
                    <span>{spec}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="pt-4 border-t border-[#24221E] flex flex-col gap-2.5">
            {item.cta && (
              <a
                href={item.cta.href}
                data-d4u-cta={item.cta.ctaId ?? `waterfall_lb_primary_${item.id}`}
                data-d4u-event={item.cta.event ?? 'view_item'}
                data-d4u-placement={item.cta.placement ?? 'lp_waterfall_lightbox'}
                data-d4u-channel={item.cta.channel}
                data-d4u-product-handle={item.cta.productHandle ?? item.productHandle}
                data-track-id={item.cta.trackId ?? 'lp_primary_cta'}
                className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#FFFFFF] px-5 py-3 text-[13.5px] font-semibold text-[#0B0B0B] hover:bg-[#EFECE6] transition-colors no-underline"
              >
                <span>{item.cta.label}</span>
                <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </a>
            )}

            {item.secondaryCta && (
              <a
                href={item.secondaryCta.href}
                data-d4u-cta={item.secondaryCta.ctaId ?? `waterfall_lb_secondary_${item.id}`}
                data-d4u-event={item.secondaryCta.event ?? 'contact'}
                data-d4u-placement={item.secondaryCta.placement ?? 'lp_waterfall_lightbox_contact'}
                data-d4u-channel={item.secondaryCta.channel}
                data-d4u-product-handle={item.secondaryCta.productHandle ?? item.productHandle}
                data-track-id={item.secondaryCta.trackId ?? 'lp_secondary_cta'}
                className="w-full inline-flex items-center justify-center gap-2 rounded-full border border-white/25 bg-[#141414] px-5 py-3 text-[13.5px] font-medium text-white hover:border-white transition-colors no-underline"
              >
                <MessageCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{item.secondaryCta.label}</span>
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export default function WaterfallShowcaseIsland({
  variant,
  surface,
  columns,
  items,
  filters = [],
  enableFilters = false,
  initialCount,
  loadMoreStep,
  loadMoreLabel,
  enableLightbox,
}: WaterfallShowcaseIslandProps) {
  const tokens = getSurfaceTokens(surface)
  const [activeFilter, setActiveFilter] = useState<string>('all')
  const [visibleCount, setVisibleCount] = useState<number>(Math.min(initialCount, items.length))
  const [colCount, setColCount] = useState<number>(columns)
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null)

  useIsomorphicLayoutEffect(() => {
    const syncColumns = () => {
      setColCount(resolveResponsiveColumns(columns, window.innerWidth))
    }
    syncColumns()
    window.addEventListener('resize', syncColumns, { passive: true })
    return () => window.removeEventListener('resize', syncColumns)
  }, [columns])

  const showFilterBar = enableFilters && filters.length > 0
  const filteredItems = useMemo(() => {
    if (!showFilterBar || activeFilter === 'all') return items
    return items.filter((item) => item.category === activeFilter)
  }, [items, showFilterBar, activeFilter])

  const handleSelectFilter = useCallback(
    (filterId: string) => {
      setActiveFilter(filterId)
      setVisibleCount(initialCount)
      setLightboxIdx(null)
    },
    [initialCount],
  )

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleCount),
    [filteredItems, visibleCount],
  )
  const remainingCount = Math.max(0, filteredItems.length - visibleItems.length)
  const isEditorial = variant === 'editorial-mosaic'

  const balancedColumns = useMemo(
    () => distributeIntoBalancedColumns(visibleItems, colCount, isEditorial ? 0.08 : 0.42),
    [visibleItems, colCount, isEditorial],
  )

  const openCard = (flatIndex: number) => {
    if (!enableLightbox) return
    setLightboxIdx(flatIndex)
  }

  return (
    <div className="space-y-6 sm:space-y-8">
      {showFilterBar && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Filter showcase">
            {filters.map((filter) => {
              const active = filter.id === activeFilter
              return (
                <button
                  key={filter.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleSelectFilter(filter.id)}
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
            Showing {visibleItems.length} of {filteredItems.length} pieces
          </p>
        </div>
      )}

      {/* Balanced multi-column waterfall container (zero reflow on Load More) */}
      <div
        data-waterfall-grid={variant}
        data-waterfall-columns={colCount}
        className={`flex items-start ${isEditorial ? 'gap-2.5 sm:gap-3.5' : 'gap-3 sm:gap-5'}`}
      >
        {balancedColumns.map((columnItems, colIdx) => (
          <div
            key={`col-${colIdx}`}
            className={`min-w-0 flex-1 flex flex-col ${isEditorial ? 'gap-2.5 sm:gap-3.5' : 'gap-3 sm:gap-5'}`}
          >
            {columnItems.map(({ item, flatIndex }) => {
              const aspectClass = ASPECT_CLASS_MAP[item.aspectRatio] ?? 'aspect-[3/4]'
              const isVideo = item.mediaType === 'video'

              if (isEditorial) {
                return (
                  <article
                    key={item.id}
                    data-waterfall-card={item.id}
                    data-media-type={item.mediaType}
                    className={`group relative overflow-hidden rounded-[10px] ${tokens.mediaStage}`}
                  >
                    {enableLightbox ? (
                      <button
                        type="button"
                        onClick={() => openCard(flatIndex)}
                        aria-label={`Inspect ${item.title}${isVideo ? ' video' : ''}`}
                        className="relative block w-full border-0 p-0 bg-transparent text-left cursor-pointer"
                      >
                        <div className={`relative w-full overflow-hidden ${aspectClass}`}>
                          {isVideo && item.videoUrl ? (
                            <ViewportProductVideo
                              src={item.videoUrl}
                              poster={item.image.src}
                              alt={item.image.alt || item.title}
                              duration={item.videoDuration}
                              className="w-full h-full object-cover block"
                            />
                          ) : (
                            <img
                              src={item.image.src}
                              alt={item.image.alt || item.title}
                              width={item.image.width ?? 640}
                              height={item.image.height ?? 800}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover block transition-transform duration-500 ease-out md:group-hover:scale-[1.04]"
                            />
                          )}

                          {/* Top badges */}
                          <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 flex items-start justify-between gap-2">
                            {item.badge ? (
                              <span
                                className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-medium leading-none ${tokens.badgePill}`}
                              >
                                {item.badge}
                              </span>
                            ) : (
                              <span />
                            )}

                            {isVideo ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[#0B0B0B]/85 border border-white/20 px-2.5 py-1 text-[10.5px] font-semibold text-white leading-none">
                                <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                                <span>{item.videoDuration ?? 'Video'}</span>
                              </span>
                            ) : (
                              <span className="hidden md:inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#0B0B0B]/80 text-white opacity-0 group-hover:opacity-100 transition-opacity">
                                <Expand className="h-3.5 w-3.5" aria-hidden="true" />
                              </span>
                            )}
                          </div>

                          {/* Crisp solid editorial caption bar */}
                          <div className="absolute inset-x-0 bottom-0 bg-[#0B0B0B]/85 px-3 py-2.5 sm:px-3.5 sm:py-3 transition-opacity duration-200 md:opacity-95 md:group-hover:opacity-100">
                            <p className="m-0 text-[12.5px] sm:text-[13.5px] font-semibold text-white leading-snug line-clamp-1">
                              {item.title}
                            </p>
                            {(item.meta || item.priceLabel) && (
                              <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] sm:text-[11.5px]">
                                <span className="text-white/70 truncate">{item.meta ?? ''}</span>
                                {item.priceLabel && (
                                  <span className="font-semibold text-[#E8C88A] tabular-nums shrink-0">
                                    {item.priceLabel}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </button>
                    ) : (
                      <a
                        href={item.cta?.href ?? '/product-category/high-custom'}
                        data-d4u-cta={item.cta?.ctaId ?? `waterfall_card_${item.id}`}
                        data-d4u-event={item.cta?.event ?? 'view_item'}
                        data-d4u-placement={item.cta?.placement ?? 'lp_waterfall_mosaic'}
                        data-track-id={item.cta?.trackId ?? 'lp_primary_cta'}
                        className="relative block w-full no-underline"
                      >
                        <div className={`relative w-full overflow-hidden ${aspectClass}`}>
                          {isVideo && item.videoUrl ? (
                            <ViewportProductVideo
                              src={item.videoUrl}
                              poster={item.image.src}
                              alt={item.image.alt || item.title}
                              duration={item.videoDuration}
                              className="w-full h-full object-cover block"
                            />
                          ) : (
                            <img
                              src={item.image.src}
                              alt={item.image.alt || item.title}
                              width={item.image.width ?? 640}
                              height={item.image.height ?? 800}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover block"
                            />
                          )}
                          <div className="absolute inset-x-0 bottom-0 bg-[#0B0B0B]/85 px-3 py-2.5">
                            <p className="m-0 text-[12.5px] sm:text-[13.5px] font-semibold text-white leading-snug line-clamp-1">
                              {item.title}
                            </p>
                            {item.priceLabel && (
                              <p className="m-0 mt-0.5 text-[11px] font-semibold text-[#E8C88A] tabular-nums">
                                {item.priceLabel}
                              </p>
                            )}
                          </div>
                        </div>
                      </a>
                    )}
                  </article>
                )
              }

              // Variant: pinterest-masonry (bordered card with crisp footer metadata)
              return (
                <article
                  key={item.id}
                  data-waterfall-card={item.id}
                  data-media-type={item.mediaType}
                  className={`group rounded-xl border overflow-hidden transition-colors duration-200 ${tokens.cardBg}`}
                >
                  {enableLightbox ? (
                    <button
                      type="button"
                      onClick={() => openCard(flatIndex)}
                      aria-label={`Open ${item.title}${isVideo ? ' video' : ''} in lightbox`}
                      className="block w-full border-0 p-0 bg-transparent text-left cursor-pointer"
                    >
                      <div className={`relative w-full overflow-hidden ${aspectClass} ${tokens.mediaStage}`}>
                        {isVideo && item.videoUrl ? (
                          <ViewportProductVideo
                            src={item.videoUrl}
                            poster={item.image.src}
                            alt={item.image.alt || item.title}
                            duration={item.videoDuration}
                            className="w-full h-full object-cover block"
                          />
                        ) : (
                          <img
                            src={item.image.src}
                            alt={item.image.alt || item.title}
                            width={item.image.width ?? 640}
                            height={item.image.height ?? 800}
                            loading="lazy"
                            decoding="async"
                            className="w-full h-full object-cover block transition-transform duration-500 ease-out md:group-hover:scale-[1.04]"
                          />
                        )}

                        {item.badge && (
                          <span
                            className={`pointer-events-none absolute top-2.5 left-2.5 z-10 inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-medium leading-none ${tokens.badgePill}`}
                          >
                            {item.badge}
                          </span>
                        )}

                        {isVideo && (
                          <span className="pointer-events-none absolute bottom-2.5 right-2.5 z-10 inline-flex items-center gap-1 rounded-full bg-[#0B0B0B]/85 border border-white/20 px-2.5 py-1 text-[10.5px] font-semibold text-white leading-none">
                            <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                            <span>{item.videoDuration ?? 'Play'}</span>
                          </span>
                        )}
                      </div>

                      <div className="p-3 sm:p-4 space-y-1.5">
                        {item.meta && (
                          <p className={`m-0 text-[10.5px] sm:text-[11px] font-semibold uppercase tracking-[0.1em] truncate ${tokens.eyebrowText}`}>
                            {item.meta}
                          </p>
                        )}
                        <h3 className={`m-0 text-[13.5px] sm:text-[15px] font-semibold leading-snug line-clamp-2 ${tokens.titleText}`}>
                          {item.title}
                        </h3>
                        {item.priceLabel && (
                          <div className={`pt-2 mt-1.5 border-t ${tokens.divider} flex items-center justify-between gap-2`}>
                            <span className={`text-[13px] sm:text-[14px] font-semibold tabular-nums ${tokens.titleText}`}>
                              {item.priceLabel}
                            </span>
                            <span className={`text-[11px] font-medium inline-flex items-center gap-0.5 ${tokens.subtleText}`}>
                              <span>{isVideo ? 'Watch' : 'View'}</span>
                              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                            </span>
                          </div>
                        )}
                      </div>
                    </button>
                  ) : (
                    <a
                      href={item.cta?.href ?? '/product-category/high-custom'}
                      data-d4u-cta={item.cta?.ctaId ?? `waterfall_card_${item.id}`}
                      data-d4u-event={item.cta?.event ?? 'view_item'}
                      data-d4u-placement={item.cta?.placement ?? 'lp_waterfall_masonry'}
                      data-track-id={item.cta?.trackId ?? 'lp_primary_cta'}
                      className="block w-full no-underline"
                    >
                      <div className={`relative w-full overflow-hidden ${aspectClass} ${tokens.mediaStage}`}>
                        {isVideo && item.videoUrl ? (
                          <ViewportProductVideo
                            src={item.videoUrl}
                            poster={item.image.src}
                            alt={item.image.alt || item.title}
                            duration={item.videoDuration}
                            className="w-full h-full object-cover block"
                          />
                        ) : (
                          <img
                            src={item.image.src}
                            alt={item.image.alt || item.title}
                            width={item.image.width ?? 640}
                            height={item.image.height ?? 800}
                            loading="lazy"
                            decoding="async"
                            className="w-full h-full object-cover block"
                          />
                        )}
                        {item.badge && (
                          <span
                            className={`pointer-events-none absolute top-2.5 left-2.5 z-10 inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-medium leading-none ${tokens.badgePill}`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </div>
                      <div className="p-3 sm:p-4 space-y-1.5">
                        {item.meta && (
                          <p className={`m-0 text-[10.5px] sm:text-[11px] font-semibold uppercase tracking-[0.1em] truncate ${tokens.eyebrowText}`}>
                            {item.meta}
                          </p>
                        )}
                        <h3 className={`m-0 text-[13.5px] sm:text-[15px] font-semibold leading-snug line-clamp-2 ${tokens.titleText}`}>
                          {item.title}
                        </h3>
                        {item.priceLabel && (
                          <p className={`m-0 pt-2 border-t ${tokens.divider} text-[13px] sm:text-[14px] font-semibold tabular-nums ${tokens.titleText}`}>
                            {item.priceLabel}
                          </p>
                        )}
                      </div>
                    </a>
                  )}
                </article>
              )
            })}
          </div>
        ))}
      </div>

      {/* Progressive Load More */}
      {remainingCount > 0 && (
        <div className="pt-2 flex justify-center">
          <button
            type="button"
            data-waterfall-load-more="true"
            onClick={() => setVisibleCount((prev) => Math.min(filteredItems.length, prev + loadMoreStep))}
            className={`inline-flex items-center justify-center gap-2 rounded-full border px-7 py-3 text-[13px] font-semibold transition-colors cursor-pointer ${tokens.loadMoreBtn}`}
          >
            <span>{loadMoreLabel}</span>
            <span className="tabular-nums opacity-75">({remainingCount} more)</span>
          </button>
        </div>
      )}

      {/* Pure solid Lightbox modal */}
      {enableLightbox && lightboxIdx !== null && (
        <WaterfallLightbox
          items={filteredItems}
          activeIndex={lightboxIdx}
          onSelectIndex={setLightboxIdx}
          onClose={() => setLightboxIdx(null)}
        />
      )}
    </div>
  )
}
