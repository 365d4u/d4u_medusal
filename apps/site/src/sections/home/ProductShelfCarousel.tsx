import { useCallback, useEffect, useRef, useState } from 'react'
import { canQuerySameOriginStorefrontApi } from '../../kit/contact-channels'
import type { CatalogProductCard, ShelfTabItem } from '../../kit/homepage-api'
import { EditorialCarouselEdgeNav } from './EditorialCarouselEdgeNav'
import { EditorialSectionHeader } from './EditorialSectionHeader'
import {
  EDITORIAL_TRACK_GAP_CLASSES,
  EditorialShowcaseCard,
  EditorialShowcaseCardSkeleton,
} from './EditorialShowcaseCard'
import { EditorialTabRail } from './EditorialTabRail'

export interface ProductShelfCarouselProps {
  sectionKey: 'fresh-drops' | 'collections'
  eyebrow: string
  title: string
  defaultMoreHref: string
  initialProducts: CatalogProductCard[]
  tabs?: ShelfTabItem[]
  shelfKind?: 'tag' | 'collection'
  showTopDivider?: boolean
}

export default function ProductShelfCarousel({
  sectionKey,
  eyebrow,
  title,
  defaultMoreHref,
  initialProducts,
  tabs = [],
  shelfKind,
  showTopDivider = false,
}: ProductShelfCarouselProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const firstTab = tabs[0] ?? null
  const [activeTabKey, setActiveTabKey] = useState<string>(firstTab?.key ?? '')
  const [products, setProducts] = useState<CatalogProductCard[]>(initialProducts)
  const [loading, setLoading] = useState(false)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(initialProducts.length > 4)
  const cacheRef = useRef<Map<string, CatalogProductCard[]>>(
    new Map(firstTab ? [[firstTab.key, initialProducts]] : []),
  )
  const abortRef = useRef<AbortController | null>(null)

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

  useEffect(() => () => abortRef.current?.abort(), [])

  const handleSelectTab = async (tab: ShelfTabItem) => {
    if (!shelfKind || tab.key === activeTabKey) return
    setActiveTabKey(tab.key)
    if (scrollRef.current) scrollRef.current.scrollLeft = 0

    const cached = cacheRef.current.get(tab.key)
    if (cached) {
      setProducts(cached)
      setLoading(false)
      return
    }

    if (!canQuerySameOriginStorefrontApi()) return

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)

    try {
      const res = await fetch(
        `/shop/api/catalog-shelf?kind=${encodeURIComponent(shelfKind)}&key=${encodeURIComponent(tab.key)}`,
        { headers: { Accept: 'application/json' }, signal: controller.signal },
      )
      if (!res.ok) throw new Error('Shelf fetch failed')
      const data = (await res.json().catch(() => ({}))) as { products?: CatalogProductCard[] }
      const next = Array.isArray(data.products) ? data.products : []
      cacheRef.current.set(tab.key, next)
      setProducts(next)
    } catch {
      // Keep current products on transient error
    } finally {
      if (abortRef.current === controller) setLoading(false)
    }
  }

  const handleScroll = (dir: -1 | 1) => {
    const el = scrollRef.current
    if (!el) return
    const firstCard = el.querySelector<HTMLElement>(`[data-editorial-card="${sectionKey}"]`)
    const gap = window.innerWidth >= 1024 ? 18 : window.innerWidth >= 640 ? 16 : 14
    const cardsPerStep = window.innerWidth >= 1024 ? 4 : window.innerWidth >= 768 ? 3 : 1
    const distance = firstCard ? (firstCard.offsetWidth + gap) * cardsPerStep : el.clientWidth
    el.scrollBy({ left: dir * distance, behavior: 'smooth' })
  }

  const activeTab = tabs.find((t) => t.key === activeTabKey) ?? firstTab
  const viewAllHref = activeTab?.moreHref || defaultMoreHref

  if (!loading && products.length === 0 && tabs.length === 0) return null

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
          marginClassName={tabs.length > 0 ? 'mb-5 sm:mb-6' : 'mb-7 sm:mb-8'}
        />

        <EditorialTabRail
          sectionKey={sectionKey}
          ariaLabel={`${title} filters`}
          tabs={tabs}
          activeTabKey={activeTabKey}
          onSelect={handleSelectTab}
          shelfKind={shelfKind}
        />

        <div data-editorial-rail={sectionKey} className="relative group/rail">
          <EditorialCarouselEdgeNav
            sectionKey={sectionKey}
            onPrev={() => handleScroll(-1)}
            onNext={() => handleScroll(1)}
            canPrev={canLeft}
            canNext={canRight}
            prevAriaLabel={`Scroll ${title} left`}
            nextAriaLabel={`Scroll ${title} right`}
          />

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
                {products.map((product) => (
                  <EditorialShowcaseCard
                    key={product.id}
                    product={product}
                    activeTab={activeTab}
                    sectionKey={sectionKey}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
