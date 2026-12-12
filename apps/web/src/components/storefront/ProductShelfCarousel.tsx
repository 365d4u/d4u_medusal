'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { CatalogProductCard } from '@/lib/storefront-api'
import {
  formatWhatsHotTabLabel,
  resolveWhatsHotViewAllHref,
} from '@/lib/whats-hot'
import { EditorialSectionHeader } from './EditorialSectionHeader'
import {
  EDITORIAL_TRACK_GAP_CLASSES,
  EditorialShowcaseCard,
  EditorialShowcaseCardSkeleton,
} from './EditorialShowcaseCard'

export interface ShelfTabItem {
  id: string
  key: string
  label: string
  moreHref: string
}

export interface ProductShelfCarouselProps {
  sectionKey: 'fresh-drops' | 'collections'
  eyebrow: string
  title: string
  defaultMoreHref: string
  initialProducts: CatalogProductCard[]
  tabs?: ShelfTabItem[]
  shelfKind?: 'tag' | 'collection'
  fallbackMicroTag?: string | null
  priorityImages?: boolean
  showTopDivider?: boolean
}

/**
 * Unified Pure-White Editorial Product Shelf for homepage `Fresh Drops` and `Collections`:
 * - Pure white #FFFFFF full-width canvas with optional #ECE9E2 top hairline
 * - Shared EditorialSectionHeader (eyebrow, DM Sans title, View All ->, circular < > arrows)
 * - Optional single-row horizontally scrollable pill rail matching What's Hot (#F7F6F3 track,
 *   #E5E2DC hairline, solid #111 active pill)
 * - Shared tall 4:5 EditorialShowcaseCard with Item 156 zero-white-flash hover swap
 */
export function ProductShelfCarousel({
  sectionKey,
  eyebrow,
  title,
  defaultMoreHref,
  initialProducts,
  tabs = [],
  shelfKind,
  fallbackMicroTag = null,
  priorityImages = false,
  showTopDivider = false,
}: ProductShelfCarouselProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const cacheRef = useRef<Record<string, CatalogProductCard[]>>({})
  const requestSeqRef = useRef(0)

  const firstTab = tabs[0] ?? null
  const [activeTabKey, setActiveTabKey] = useState<string>(firstTab?.key ?? '')
  const [products, setProducts] = useState<CatalogProductCard[]>(initialProducts)
  const [loading, setLoading] = useState(false)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(initialProducts.length > 4)

  // Seed cache with SSR initial products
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

  const handleSelectTab = async (tab: ShelfTabItem) => {
    if (!shelfKind || tab.key === activeTabKey) return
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
        `/shop/api/catalog-shelf?kind=${encodeURIComponent(shelfKind)}&key=${encodeURIComponent(tab.key)}`,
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
    const firstCard = el.querySelector<HTMLElement>(
      `[data-editorial-card="${sectionKey}"]`
    )
    const gap = window.innerWidth >= 1024 ? 18 : window.innerWidth >= 640 ? 16 : 14
    const cardsPerStep = window.innerWidth >= 1024 ? 4 : window.innerWidth >= 768 ? 3 : 1
    const distance = firstCard
      ? (firstCard.offsetWidth + gap) * cardsPerStep
      : el.clientWidth
    el.scrollBy({ left: dir * distance, behavior: 'smooth' })
  }

  const activeTab = tabs.find((t) => t.key === activeTabKey) ?? firstTab
  const viewAllHref = resolveWhatsHotViewAllHref(
    activeTab,
    defaultMoreHref,
    shelfKind === 'collection' ? 'collection' : 'tag'
  )

  if (!loading && products.length === 0 && tabs.length === 0) {
    return null
  }

  return (
    <section
      aria-label={title}
      data-home-unified-section={sectionKey}
      className={`w-full bg-white py-10 sm:py-14 ${
        showTopDivider ? 'border-t border-[#ECE9E2]' : ''
      }`}
    >
      <div className="max-w-[1200px] mx-auto px-4 sm:px-5">
        <EditorialSectionHeader
          eyebrow={eyebrow}
          title={title}
          sectionKey={sectionKey}
          viewAllHref={viewAllHref}
          onPrev={() => handleScroll(-1)}
          onNext={() => handleScroll(1)}
          canPrev={canLeft}
          canNext={canRight}
          prevAriaLabel={`Scroll ${title} left`}
          nextAriaLabel={`Scroll ${title} right`}
          marginClassName={tabs.length > 0 ? 'mb-5 sm:mb-6' : 'mb-7 sm:mb-8'}
        />

        {/* Single-Row Horizontally Scrollable Pill Rail (exact What's Hot pill surface) */}
        {tabs.length > 0 ? (
          <div className="mb-6 sm:mb-7 min-w-0 max-w-full overflow-x-auto no-scrollbar">
            <div
              role="tablist"
              aria-label={`${title} filters`}
              data-shelf-tabs={shelfKind ?? 'default'}
              className="inline-flex flex-nowrap items-center rounded-full bg-[#F7F6F3] border border-[#E5E2DC] p-1 whitespace-nowrap"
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
                    data-shelf-tab={tab.key}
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

        {/* Horizontal 4:5 Editorial Product Track */}
        <div
          ref={scrollRef}
          onScroll={updateArrowStates}
          aria-busy={loading}
          data-editorial-track={sectionKey}
          className="overflow-x-auto overflow-y-hidden scroll-smooth no-scrollbar snap-x snap-mandatory lg:snap-none"
        >
          {loading && products.length === 0 ? (
            <div className={EDITORIAL_TRACK_GAP_CLASSES}>
              {Array.from({ length: 4 }).map((_, idx) => (
                <EditorialShowcaseCardSkeleton key={idx} />
              ))}
            </div>
          ) : !loading && products.length === 0 ? (
            <div className="w-full rounded-2xl bg-white border border-[#E5E2DC] py-14 text-center text-[14px] text-[#525252]">
              No products found in this collection.
            </div>
          ) : (
            <div
              className={`${EDITORIAL_TRACK_GAP_CLASSES} transition-opacity duration-200 ${
                loading ? 'opacity-55 pointer-events-none' : 'opacity-100'
              }`}
            >
              {products.map((product, idx) => (
                <EditorialShowcaseCard
                  key={product.id}
                  product={product}
                  activeTab={activeTab}
                  fallbackMicroTag={fallbackMicroTag}
                  priority={priorityImages || idx < 4}
                  sectionKey={sectionKey}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
