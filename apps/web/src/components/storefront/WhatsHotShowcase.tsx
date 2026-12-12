'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { CatalogProductCard } from '@/lib/storefront-api'
import {
  formatWhatsHotTabLabel,
  resolveWhatsHotViewAllHref,
  type WhatsHotTabItem,
} from '@/lib/whats-hot'
import { EditorialSectionHeader } from './EditorialSectionHeader'
import {
  EDITORIAL_TRACK_GAP_CLASSES,
  EditorialShowcaseCard,
  EditorialShowcaseCardSkeleton,
} from './EditorialShowcaseCard'

export interface WhatsHotShowcaseProps {
  tabs: WhatsHotTabItem[]
  initialProducts: CatalogProductCard[]
  defaultMoreHref?: string
}

/**
 * Unified Pure-White Editorial Showcase for homepage "What's Hot":
 * - Pure white #FFFFFF full-width canvas with #ECE9E2 top hairline
 * - Solid surfaces only (zero backdrop-blur / glassmorphism)
 * - Editorial header row with centered solid warm-stone (#F7F6F3) segmented pill switcher,
 *   "View All ->" link, and solid-white circular prev/next scroll controls
 * - Shared tall 4:5 EditorialShowcaseCard with truthful micro-tags and Item 156 hover redline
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
    const firstCard = el.querySelector<HTMLElement>('[data-editorial-card="whats-hot"]')
    const gap = window.innerWidth >= 1024 ? 18 : window.innerWidth >= 640 ? 16 : 14
    const cardsPerStep = window.innerWidth >= 1024 ? 4 : window.innerWidth >= 768 ? 3 : 1
    const distance = firstCard
      ? (firstCard.offsetWidth + gap) * cardsPerStep
      : el.clientWidth
    el.scrollBy({ left: dir * distance, behavior: 'smooth' })
  }

  const activeTab = tabs.find((t) => t.key === activeTabKey) ?? firstTab
  const viewAllHref = resolveWhatsHotViewAllHref(activeTab, defaultMoreHref, 'tag')

  if (tabs.length === 0 && products.length === 0 && !loading) {
    return null
  }

  return (
    <section
      aria-label="What's Hot"
      data-home-unified-section="whats-hot"
      data-home-whats-hot="unified-editorial"
      className="w-full bg-white border-t border-[#ECE9E2] py-10 sm:py-14"
    >
      <div className="max-w-[1200px] mx-auto px-4 sm:px-5">
        <EditorialSectionHeader
          eyebrow="FEATURED SELECTION"
          title="What's Hot"
          sectionKey="whats-hot"
          viewAllHref={viewAllHref}
          onPrev={() => handleScroll(-1)}
          onNext={() => handleScroll(1)}
          canPrev={canLeft}
          canNext={canRight}
          prevAriaLabel="Scroll What's Hot left"
          nextAriaLabel="Scroll What's Hot right"
          centerSlot={
            tabs.length > 0 ? (
              <div className="min-w-0 max-w-full overflow-x-auto no-scrollbar">
                <div
                  role="tablist"
                  aria-label="What's Hot filters"
                  data-whats-hot-tabs="true"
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
            ) : undefined
          }
        />

        {/* Horizontal 4:5 Editorial Card Track */}
        <div
          ref={scrollRef}
          onScroll={updateArrowStates}
          aria-busy={loading}
          data-whats-hot-track="true"
          data-editorial-track="whats-hot"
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
              No products found in this selection.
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
                  priority={idx < 4}
                  sectionKey="whats-hot"
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
