'use client'

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import Link from 'next/link'
import type { CatalogProductCard } from '@/lib/storefront-api'
import {
  deriveWhatsHotMicroTag,
  formatWhatsHotTabLabel,
  resolveWhatsHotPriceDisplay,
  resolveWhatsHotViewAllHref,
  type WhatsHotTabItem,
} from '@/lib/whats-hot'
import { SafeMediaImage } from './SafeMediaImage'

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

export interface WhatsHotShowcaseProps {
  tabs: WhatsHotTabItem[]
  initialProducts: CatalogProductCard[]
  defaultMoreHref?: string
}

interface WhatsHotCardProps {
  product: CatalogProductCard
  activeTab: WhatsHotTabItem | null
  priority?: boolean
}

function WhatsHotCard({
  product,
  activeTab,
  priority = false,
}: WhatsHotCardProps) {
  const hoverImgRef = useRef<HTMLImageElement | null>(null)
  const [hoveredProductId, setHoveredProductId] = useState<string | null>(null)
  const [warmedHoverSrc, setWarmedHoverSrc] = useState<string | null>(null)
  const [loadedHoverSrc, setLoadedHoverSrc] = useState<string | null>(null)
  const [failedHoverSrc, setFailedHoverSrc] = useState<string | null>(null)

  const hoverImageUrl =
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

  const activateHover = useCallback(() => {
    setHoveredProductId(product.id)
    if (hoverImageUrl) {
      setWarmedHoverSrc(hoverImageUrl)
    }
  }, [product.id, hoverImageUrl])

  const microTag = deriveWhatsHotMicroTag(product, activeTab)
  const priceDisplay = resolveWhatsHotPriceDisplay(product)

  return (
    <Link
      href={product.href}
      prefetch={false}
      data-whats-hot-card="true"
      data-has-hover-image={hoverImageUrl ? 'true' : undefined}
      onMouseEnter={activateHover}
      onMouseMove={() => {
        if (!isCardHovered) activateHover()
      }}
      onMouseLeave={() => {
        setHoveredProductId((prev) => (prev === product.id ? null : prev))
      }}
      onFocus={() => {
        if (hoverImageUrl) {
          setWarmedHoverSrc(hoverImageUrl)
        }
      }}
      className="group shrink-0 snap-start w-[58vw] min-w-[204px] max-w-[244px] sm:w-[calc(40%-10px)] sm:min-w-0 sm:max-w-none md:w-[calc(33.333%-11px)] lg:w-[calc(25%-15px)] rounded-2xl bg-white border border-[#E5E2DC] overflow-hidden flex flex-col text-inherit no-underline transition-colors duration-200 hover:border-[#C9C4BA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-[#F7F6F3]"
    >
      <div
        data-whats-hot-media="true"
        className="relative w-full aspect-[4/5] overflow-hidden bg-[#111113] isolate"
      >
        <div className="relative w-full h-full transform-gpu backface-hidden transition-transform duration-500 ease-out md:group-hover:scale-[1.03]">
          <SafeMediaImage
            src={product.image}
            alt={product.title}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'auto'}
            className="w-full h-full object-cover block opacity-100 backface-hidden"
          />

          {shouldMountHover && hoverImageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              ref={hoverImgRef}
              src={hoverImageUrl}
              alt=""
              aria-hidden="true"
              loading="eager"
              decoding="async"
              data-hover-image="true"
              onLoad={(event) => {
                markHoverReady(hoverImageUrl, event.currentTarget)
              }}
              onError={() => {
                setFailedHoverSrc(hoverImageUrl)
              }}
              className={`pointer-events-none absolute inset-0 w-full h-full object-cover block backface-hidden transition-opacity duration-300 ease-out ${
                isCardHovered && isHoverImgLoaded ? 'md:opacity-100' : 'opacity-0'
              }`}
            />
          ) : null}
        </div>
      </div>

      <div className="p-4 flex flex-col gap-1.5 bg-white">
        <span
          data-whats-hot-micro-tag={microTag.tone}
          className={`text-[10.5px] font-semibold uppercase tracking-[0.09em] leading-none truncate ${
            microTag.tone === 'flash' ? 'text-[#B42318]' : 'text-[#737373]'
          }`}
        >
          {microTag.label}
        </span>

        <h3 className="m-0 text-[14px] font-semibold text-[#111111] leading-snug line-clamp-1">
          {product.title}
        </h3>

        <div className="flex items-baseline gap-2 text-[13.5px] leading-snug tabular-nums min-h-[20px]">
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

/**
 * Proposal B ("Warm-Stone Flagship Showcase Band") for homepage "What's Hot":
 * - Full-bleed warm-stone band (#F7F6F3) with hairline #ECE9E2 top/bottom rules
 * - Solid surfaces only (zero backdrop-blur / glassmorphism)
 * - Editorial header row with centered solid-white segmented pill switcher,
 *   "View All ->" link, and solid-white circular prev/next scroll controls
 * - Tall 4:5 dark-studio editorial cards on pure white with truthful micro-tags
 *   and Item 156 zero-white-flash readiness-gated hover image swap
 */
export function WhatsHotShowcase({
  tabs,
  initialProducts,
  defaultMoreHref = '/shop',
}: WhatsHotShowcaseProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const cacheRef = useRef<Record<string, CatalogProductCard[]>>({})
  const requestSeqRef = useRef(0)

  const firstTab = tabs[0] ?? null
  const [activeTabKey, setActiveTabKey] = useState<string>(firstTab?.key ?? '')
  const [products, setProducts] = useState<CatalogProductCard[]>(initialProducts)
  const [loading, setLoading] = useState(false)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(initialProducts.length > 4)

  useEffect(() => {
    if (firstTab?.key) {
      cacheRef.current[firstTab.key] = initialProducts
    }
  }, [firstTab?.key, initialProducts])

  const updateArrowStates = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const maxScroll = el.scrollWidth - el.clientWidth
    setCanLeft(el.scrollLeft > 1)
    setCanRight(maxScroll > 1 && el.scrollLeft < maxScroll - 1)
  }, [])

  useEffect(() => {
    updateArrowStates()
    const t = setTimeout(updateArrowStates, 150)
    window.addEventListener('resize', updateArrowStates)
    return () => {
      clearTimeout(t)
      window.removeEventListener('resize', updateArrowStates)
    }
  }, [products, updateArrowStates])

  const handleSelectTab = async (tab: WhatsHotTabItem) => {
    if (tab.key === activeTabKey) return
    setActiveTabKey(tab.key)
    if (scrollRef.current) {
      scrollRef.current.scrollLeft = 0
    }

    const cached = cacheRef.current[tab.key]
    if (cached) {
      setProducts(cached)
      setLoading(false)
      return
    }

    const requestId = ++requestSeqRef.current
    setLoading(true)
    try {
      const res = await fetch(
        `/shop/api/catalog-shelf?kind=tag&key=${encodeURIComponent(tab.key)}`,
        { headers: { Accept: 'application/json' } }
      )
      const data = (await res.json().catch(() => ({}))) as {
        products?: CatalogProductCard[]
      }
      const next = Array.isArray(data.products) ? data.products : []
      cacheRef.current[tab.key] = next
      if (requestSeqRef.current === requestId) {
        setProducts(next)
      }
    } catch {
      if (requestSeqRef.current === requestId) {
        setProducts([])
      }
    } finally {
      if (requestSeqRef.current === requestId) {
        setLoading(false)
      }
    }
  }

  const handleScroll = (dir: -1 | 1) => {
    const el = scrollRef.current
    if (!el) return
    const firstCard = el.querySelector<HTMLElement>('[data-whats-hot-card="true"]')
    const gap = window.innerWidth >= 1024 ? 20 : 16
    const cardsPerStep = window.innerWidth >= 1024 ? 4 : window.innerWidth >= 768 ? 3 : 1
    const distance = firstCard
      ? (firstCard.offsetWidth + gap) * cardsPerStep
      : el.clientWidth
    el.scrollBy({ left: dir * distance, behavior: 'smooth' })
  }

  const activeTab = tabs.find((t) => t.key === activeTabKey) ?? firstTab
  const viewAllHref = resolveWhatsHotViewAllHref(activeTab, defaultMoreHref)

  if (tabs.length === 0 && products.length === 0 && !loading) {
    return null
  }

  return (
    <section
      aria-label="What's Hot"
      data-home-whats-hot="proposal-b"
      className="w-full bg-[#F7F6F3] border-y border-[#ECE9E2] mt-8 md:mt-10 py-12 sm:py-16"
    >
      <div className="max-w-[1200px] mx-auto px-[20px]">
        {/* Editorial Top Header Row */}
        <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4 mb-8">
          {/* Left: Eyebrow + Title */}
          <div className="shrink-0">
            <p className="m-0 mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] leading-none">
              FEATURED SELECTION
            </p>
            <h2 className="m-0 text-[26px] sm:text-[32px] font-semibold tracking-[-0.02em] text-[#111111] leading-[1.12]">
              What&apos;s Hot
            </h2>
          </div>

          {/* Center: Solid White Segmented Pill Tab Switcher */}
          {tabs.length > 0 ? (
            <div className="min-w-0 max-w-full overflow-x-auto no-scrollbar">
              <div
                role="tablist"
                aria-label="What's Hot filters"
                data-whats-hot-tabs="true"
                className="inline-flex items-center rounded-full bg-white border border-[#E5E2DC] p-1 whitespace-nowrap"
              >
                {tabs.map((tab) => {
                  const isActive = tab.key === activeTabKey
                  const displayLabel = formatWhatsHotTabLabel(tab.label)
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      data-whats-hot-tab={tab.key}
                      onClick={() => handleSelectTab(tab)}
                      className={`rounded-full px-4 sm:px-5 py-2 text-[13px] whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-1 ${
                        isActive
                          ? 'bg-[#111111] text-white font-medium'
                          : 'bg-transparent text-[#525252] font-normal hover:text-[#111111]'
                      }`}
                    >
                      {displayLabel}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          {/* Right: View All Link + Circular Prev/Next Controls */}
          <div className="flex items-center justify-between lg:justify-end gap-4 shrink-0">
            <Link
              href={viewAllHref}
              prefetch={false}
              data-whats-hot-view-all="true"
              className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[#111111] no-underline hover:text-[#525252] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-[#F7F6F3] rounded"
            >
              <span>View All</span>
              <span aria-hidden="true">→</span>
            </Link>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleScroll(-1)}
                disabled={!canLeft}
                aria-label="Scroll What's Hot left"
                data-whats-hot-prev="true"
                className="h-9 w-9 rounded-full bg-white border border-[#E5E2DC] text-[#111111] flex items-center justify-center cursor-pointer transition-colors duration-200 hover:border-[#111111] disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:border-[#E5E2DC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-1"
              >
                <svg
                  aria-hidden="true"
                  fill="none"
                  height="16"
                  viewBox="0 0 24 24"
                  width="16"
                >
                  <path
                    d="M15 18L9 12L15 6"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="1.8"
                  />
                </svg>
              </button>
              <button
                type="button"
                onClick={() => handleScroll(1)}
                disabled={!canRight}
                aria-label="Scroll What's Hot right"
                data-whats-hot-next="true"
                className="h-9 w-9 rounded-full bg-white border border-[#E5E2DC] text-[#111111] flex items-center justify-center cursor-pointer transition-colors duration-200 hover:border-[#111111] disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:border-[#E5E2DC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-1"
              >
                <svg
                  aria-hidden="true"
                  fill="none"
                  height="16"
                  viewBox="0 0 24 24"
                  width="16"
                >
                  <path
                    d="M9 18L15 12L9 6"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="1.8"
                  />
                </svg>
              </button>
            </div>
          </div>
        </div>

        {/* Horizontal 4:5 Editorial Card Track */}
        <div
          ref={scrollRef}
          onScroll={updateArrowStates}
          aria-busy={loading}
          data-whats-hot-track="true"
          className="overflow-x-auto overflow-y-hidden scroll-smooth no-scrollbar snap-x snap-mandatory lg:snap-none"
        >
          {loading && products.length === 0 ? (
            <div className="flex gap-4 lg:gap-5">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div
                  key={idx}
                  aria-hidden="true"
                  className="shrink-0 w-[58vw] min-w-[204px] max-w-[244px] sm:w-[calc(40%-10px)] sm:min-w-0 sm:max-w-none md:w-[calc(33.333%-11px)] lg:w-[calc(25%-15px)] rounded-2xl bg-white border border-[#E5E2DC] overflow-hidden flex flex-col"
                >
                  <div className="w-full aspect-[4/5] bg-[#EAE7E1]" />
                  <div className="p-4 flex flex-col gap-2 bg-white">
                    <div className="h-2.5 w-20 rounded bg-[#ECE9E2]" />
                    <div className="h-4 w-4/5 rounded bg-[#ECE9E2]" />
                    <div className="h-4 w-24 rounded bg-[#F2F0EB]" />
                  </div>
                </div>
              ))}
            </div>
          ) : !loading && products.length === 0 ? (
            <div className="w-full rounded-2xl bg-white border border-[#E5E2DC] py-14 text-center text-[14px] text-[#525252]">
              No products found in this selection.
            </div>
          ) : (
            <div
              className={`flex gap-4 lg:gap-5 transition-opacity duration-200 ${
                loading ? 'opacity-55 pointer-events-none' : 'opacity-100'
              }`}
            >
              {products.map((product, idx) => (
                <WhatsHotCard
                  key={product.id}
                  product={product}
                  activeTab={activeTab}
                  priority={idx < 4}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
