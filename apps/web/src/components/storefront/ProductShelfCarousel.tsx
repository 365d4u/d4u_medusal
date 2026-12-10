'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import type { CatalogProductCard } from '@/lib/storefront-api'
import { ProductCard } from './ProductCard'

export interface ShelfTabItem {
  id: string
  key: string
  label: string
  moreHref: string
}

export interface ProductShelfCarouselProps {
  title: string
  defaultMoreHref: string
  initialProducts: CatalogProductCard[]
  tabs?: ShelfTabItem[]
  shelfKind?: 'tag' | 'collection'
  priorityImages?: boolean
}

/**
 * 1:1 faithful replica of the original `.tags` horizontal product shelves:
 * - "Fresh Drops" (no tabs, right-aligned desktop scroll arrows)
 * - "What's Hot" (interactive Hot Tag pills + desktop scroll arrows)
 * - "Collections" (interactive Collection pills + desktop scroll arrows)
 */
export function ProductShelfCarousel({
  title,
  defaultMoreHref,
  initialProducts,
  tabs = [],
  shelfKind,
  priorityImages = false,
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

  const updateArrowStates = () => {
    const el = scrollRef.current
    if (!el) return
    const maxScroll = el.scrollWidth - el.clientWidth
    setCanLeft(el.scrollLeft > 1)
    setCanRight(maxScroll > 1 && el.scrollLeft < maxScroll - 1)
  }

  useEffect(() => {
    updateArrowStates()
    const t = setTimeout(updateArrowStates, 150)
    window.addEventListener('resize', updateArrowStates)
    return () => {
      clearTimeout(t)
      window.removeEventListener('resize', updateArrowStates)
    }
  }, [products])

  const handleSelectTab = async (tab: ShelfTabItem) => {
    if (!shelfKind || tab.key === activeTabKey) return
    setActiveTabKey(tab.key)
    if (scrollRef.current) {
      scrollRef.current.scrollLeft = 0
    }

    const cached = cacheRef.current[tab.key]
    if (cached) {
      setProducts(cached)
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
    const firstCard = el.querySelector<HTMLElement>('a')
    const distance = firstCard ? (firstCard.offsetWidth + 30) * 4 : el.clientWidth
    el.scrollBy({ left: dir * distance, behavior: 'smooth' })
  }

  const activeTab = tabs.find((t) => t.key === activeTabKey) ?? firstTab
  const moreHref = activeTab?.moreHref ?? defaultMoreHref

  if (!loading && products.length === 0 && tabs.length === 0) {
    return null
  }

  return (
    <section
      aria-label={title}
      className="pt-[20px] md:pt-0 pb-0"
    >
      <div className="max-w-[1200px] mx-auto px-[20px]">
        {/* Header Row: Title + Pill View More -> */}
        <div className="mt-[20px] md:mt-[40px] mb-[20px] md:mb-[40px] flex items-center justify-between gap-[20px]">
          <h2 className="m-0 text-[24px] md:text-[32px] font-semibold text-[#333333] leading-[1.2] text-left">
            {title}
          </h2>
          <Link
            href={moreHref}
            prefetch={false}
            className="inline-flex items-center gap-[8px] rounded-[25px] border-2 border-[#333333] bg-white px-[18px] py-[9px] md:px-[24px] md:py-[12px] text-[13px] md:text-[14px] font-medium text-[#333333] no-underline transition-all duration-300 hover:bg-[#333333] hover:text-white hover:-translate-y-[2px] hover:shadow-[0_4px_12px_rgba(0,0,0,0.15)] whitespace-nowrap"
          >
            View More →
          </Link>
        </div>

        {/* Controls Row: Single-Row Tag/Collection Pills aligned with Desktop Scroll Arrows */}
        <div
          className={`flex items-center gap-4 mb-[24px] md:mb-[36px] ${
            tabs.length > 0 ? 'justify-between' : 'justify-end'
          }`}
        >
          {tabs.length > 0 ? (
            <div className="relative flex-1 min-w-0">
              <div
                role="tablist"
                aria-label={`${title} filters`}
                data-shelf-tabs={shelfKind ?? 'default'}
                className="flex flex-nowrap items-center gap-[8px] md:gap-[10px] overflow-x-auto no-scrollbar py-[2px] pr-6 md:pr-4"
              >
                {tabs.map((tab) => {
                  const isActive = tab.key === activeTabKey
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => handleSelectTab(tab)}
                      className={`rounded-full border-0 px-[15px] py-[8px] md:px-[18px] md:py-[9px] text-[13px] md:text-[13.5px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 ${
                        isActive
                          ? 'bg-[#111111] text-white'
                          : 'bg-[#f4f4f5] text-[#333333] hover:bg-[#e8e8eb] hover:text-[#111111]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  )
                })}
              </div>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute right-0 top-0 bottom-0 w-6 bg-gradient-to-l from-white to-transparent"
              />
            </div>
          ) : null}

          <div className="hidden md:flex items-center gap-[10px] shrink-0">
            <button
              type="button"
              onClick={() => handleScroll(-1)}
              disabled={!canLeft}
              aria-label={`Scroll ${title} left`}
              className="w-[44px] h-[44px] rounded-full border-2 border-[#e0e0e0] bg-white text-[#666666] flex items-center justify-center cursor-pointer transition-all duration-300 hover:border-[#333333] hover:text-[#333333] hover:-translate-y-[2px] hover:shadow-[0_4px_12px_rgba(0,0,0,0.1)] disabled:opacity-30 disabled:cursor-not-allowed disabled:transform-none disabled:shadow-none"
            >
              <svg fill="none" height="24" viewBox="0 0 24 24" width="24">
                <path
                  d="M15 18L9 12L15 6"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => handleScroll(1)}
              disabled={!canRight}
              aria-label={`Scroll ${title} right`}
              className="w-[44px] h-[44px] rounded-full border-2 border-[#e0e0e0] bg-white text-[#666666] flex items-center justify-center cursor-pointer transition-all duration-300 hover:border-[#333333] hover:text-[#333333] hover:-translate-y-[2px] hover:shadow-[0_4px_12px_rgba(0,0,0,0.1)] disabled:opacity-30 disabled:cursor-not-allowed disabled:transform-none disabled:shadow-none"
            >
              <svg fill="none" height="24" viewBox="0 0 24 24" width="24">
                <path
                  d="M9 18L15 12L9 6"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {/* Horizontal Product Track (4 crisp cards visible on desktop, swipeable on mobile) */}
      <div className="max-w-[1200px] mx-auto px-[20px]">
        <div
          ref={scrollRef}
          onScroll={updateArrowStates}
          className="overflow-x-auto overflow-y-hidden scroll-smooth no-scrollbar snap-x snap-mandatory md:snap-none"
        >
          {loading ? (
            <div className="w-full py-[60px] text-center text-[16px] text-[#666666]">
              Loading products...
            </div>
          ) : products.length === 0 ? (
            <div className="w-full py-[48px] text-center text-[15px] text-[#666666]">
              No products found.
            </div>
          ) : (
            <div className="flex gap-[15px] md:gap-[30px]">
              {products.map((product, idx) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  priority={priorityImages || idx < 4}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
