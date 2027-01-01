'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toDailyStoryPlayerItem } from '@/content/pages/hot'
import { HotStoryPlayer } from '@/components/hot/HotStoryPlayer'
import type { HighCustomPinnedDailyStoryItem } from '@/lib/high-custom-pins-api'
import type { CatalogProductCard } from '@/lib/storefront-api'
import {
  createShelfTabController,
  type ShelfTabController,
} from '@/lib/shelf-tab-controller'
import {
  normalizeWhatsHotShelfResponse,
  resolveWhatsHotViewAllHref,
  wrapProductsAsShelfItems,
  type WhatsHotShelfItem,
  type WhatsHotTabItem,
} from '@/lib/whats-hot'
import { EditorialCarouselEdgeNav } from './EditorialCarouselEdgeNav'
import { EditorialDailyStoryCard } from './EditorialDailyStoryCard'
import { EditorialSectionHeader } from './EditorialSectionHeader'
import { EditorialTabRail } from './EditorialTabRail'
import {
  EDITORIAL_TRACK_GAP_CLASSES,
  EditorialShowcaseCard,
  EditorialShowcaseCardSkeleton,
} from './EditorialShowcaseCard'

export interface WhatsHotShowcaseProps {
  tabs: WhatsHotTabItem[]
  initialProducts: CatalogProductCard[]
  initialItems?: WhatsHotShelfItem[]
  defaultMoreHref?: string
}

/**
 * Unified Pure-White Editorial Showcase for homepage "What's Hot":
 * - Pure white #FFFFFF full-width canvas with #ECE9E2 top hairline
 * - Solid surfaces only (zero backdrop-blur / glassmorphism)
 * - Editorial header row (`FEATURED SELECTION` / `What's Hot` + clean `View All ->`)
 * - Dedicated second-row `EditorialTabRail` (shared with `Collections`, single-row horizontal scroll)
 * - Shared solid-white `EditorialCarouselEdgeNav` flanking the 1:1 EditorialShowcaseCard
 *   + EditorialDailyStoryCard track
 */
export function WhatsHotShowcase({
  tabs,
  initialProducts,
  initialItems,
  defaultMoreHref = '/shop',
}: WhatsHotShowcaseProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const resolvedInitialItems = useMemo<WhatsHotShelfItem[]>(
    () =>
      initialItems !== undefined
        ? initialItems
        : wrapProductsAsShelfItems(initialProducts),
    [initialItems, initialProducts]
  )

  const firstTab = tabs[0] ?? null
  const [activeTabKey, setActiveTabKey] = useState<string>(firstTab?.key ?? '')
  const [items, setItems] = useState<WhatsHotShelfItem[]>(resolvedInitialItems)
  const [loading, setLoading] = useState(false)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(resolvedInitialItems.length > 4)
  const [activeDailyStoryId, setActiveDailyStoryId] = useState<string | null>(
    null
  )

  const firstTabKeyRef = useRef(firstTab?.key ?? '')
  firstTabKeyRef.current = firstTab?.key ?? ''
  const initialItemsRef = useRef(resolvedInitialItems)
  initialItemsRef.current = resolvedInitialItems
  const activeTabKeyRef = useRef(activeTabKey)
  activeTabKeyRef.current = activeTabKey
  const itemsRef = useRef(items)
  itemsRef.current = items

  const controllerRef = useRef<ShelfTabController<WhatsHotShelfItem> | null>(
    null
  )

  // Pair controller creation and disposal inside useEffect so React 19 Strict Mode
  // double-mount (setup -> cleanup -> setup) always leaves a live controller.
  useEffect(() => {
    const controller = createShelfTabController<WhatsHotShelfItem>({
      initialTabKey: activeTabKeyRef.current || firstTabKeyRef.current,
      initialProducts: itemsRef.current,
      fetchTabProducts: async (tabKey, signal) => {
        const res = await fetch(
          `/shop/api/catalog-shelf?kind=tag&key=${encodeURIComponent(tabKey)}`,
          { headers: { Accept: 'application/json' }, signal }
        )
        if (!res.ok) {
          throw new Error(`Shelf fetch failed (${res.status})`)
        }
        const data = (await res.json().catch(() => ({}))) as {
          items?: WhatsHotShelfItem[]
          products?: CatalogProductCard[]
        }
        return normalizeWhatsHotShelfResponse(data)
      },
      onStateChange: (next) => {
        setActiveTabKey(next.activeTabKey)
        setItems(next.products)
        setLoading(next.loading)
      },
    })
    if (firstTabKeyRef.current) {
      controller.seedTab(firstTabKeyRef.current, initialItemsRef.current)
    }
    controllerRef.current = controller
    return () => {
      controller.dispose()
      if (controllerRef.current === controller) {
        controllerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (firstTab?.key) {
      controllerRef.current?.seedTab(firstTab.key, resolvedInitialItems)
    }
  }, [firstTab?.key, resolvedInitialItems])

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
  }, [items, updateArrowStates])

  const dailyStories = useMemo<HighCustomPinnedDailyStoryItem[]>(
    () =>
      items
        .filter(
          (
            entry
          ): entry is Extract<WhatsHotShelfItem, { kind: 'daily_story' }> =>
            entry.kind === 'daily_story'
        )
        .map((entry) => entry.story),
    [items]
  )
  const dailyStoryPlayerItems = useMemo(
    () => dailyStories.map(toDailyStoryPlayerItem),
    [dailyStories]
  )
  const activeDailyStoryIndex = useMemo(() => {
    if (!activeDailyStoryId) return -1
    return dailyStories.findIndex((story) => story.id === activeDailyStoryId)
  }, [activeDailyStoryId, dailyStories])

  const handleOpenDailyStory = useCallback((storyId: string) => {
    setActiveDailyStoryId(storyId)
  }, [])

  const handleSelectDailyStoryIndex = useCallback(
    (index: number) => {
      const target = dailyStories[index]
      setActiveDailyStoryId(target ? target.id : null)
    },
    [dailyStories]
  )

  const handleSelectTab = async (tab: WhatsHotTabItem) => {
    if (tab.key === activeTabKey) return
    setActiveDailyStoryId(null)
    if (scrollRef.current) {
      scrollRef.current.scrollLeft = 0
    }
    await controllerRef.current?.selectTab(tab.key)
  }

  const handleScroll = (dir: -1 | 1) => {
    const el = scrollRef.current
    if (!el) return
    const firstCard = el.querySelector<HTMLElement>(
      '[data-editorial-card="whats-hot"]'
    )
    const gap =
      window.innerWidth >= 1024 ? 18 : window.innerWidth >= 640 ? 16 : 14
    const cardsPerStep =
      window.innerWidth >= 1024 ? 4 : window.innerWidth >= 768 ? 3 : 1
    const distance = firstCard
      ? (firstCard.offsetWidth + gap) * cardsPerStep
      : el.clientWidth
    el.scrollBy({ left: dir * distance, behavior: 'smooth' })
  }

  const activeTab = tabs.find((t) => t.key === activeTabKey) ?? firstTab
  const viewAllHref = resolveWhatsHotViewAllHref(
    activeTab,
    defaultMoreHref,
    'tag'
  )

  if (tabs.length === 0 && items.length === 0 && !loading) {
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
          marginClassName={tabs.length > 0 ? 'mb-5 sm:mb-6' : 'mb-7 sm:mb-8'}
        />

        <EditorialTabRail
          sectionKey="whats-hot"
          ariaLabel="What's Hot filters"
          tabs={tabs}
          activeTabKey={activeTabKey}
          onSelect={handleSelectTab}
          shelfKind="tag"
        />

        {/* Horizontal 1:1 Editorial Card Track + Solid Edge Navigation */}
        <div
          data-editorial-rail="whats-hot"
          className="relative group/rail"
        >
          <EditorialCarouselEdgeNav
            sectionKey="whats-hot"
            onPrev={() => handleScroll(-1)}
            onNext={() => handleScroll(1)}
            canPrev={canLeft}
            canNext={canRight}
            prevAriaLabel="Scroll What's Hot left"
            nextAriaLabel="Scroll What's Hot right"
          />

          <div
            ref={scrollRef}
            onScroll={updateArrowStates}
            aria-busy={loading}
            data-whats-hot-track="true"
            data-editorial-track="whats-hot"
            className="overflow-x-auto overflow-y-hidden scroll-smooth no-scrollbar snap-x snap-mandatory lg:snap-none"
          >
            {loading && items.length === 0 ? (
              <div className={EDITORIAL_TRACK_GAP_CLASSES}>
                {Array.from({ length: 4 }).map((_, idx) => (
                  <EditorialShowcaseCardSkeleton key={idx} />
                ))}
              </div>
            ) : !loading && items.length === 0 ? (
              <div className="w-full rounded-2xl bg-white border border-[#E5E2DC] py-14 text-center text-[14px] text-[#525252]">
                No products found in this selection.
              </div>
            ) : (
              <div
                className={`${EDITORIAL_TRACK_GAP_CLASSES} transition-opacity duration-200 ${
                  loading ? 'opacity-55 pointer-events-none' : 'opacity-100'
                }`}
              >
                {items.map((item, idx) =>
                  item.kind === 'product' ? (
                    <EditorialShowcaseCard
                      key={item.key}
                      product={item.product}
                      activeTab={activeTab}
                      order={idx}
                      sectionKey="whats-hot"
                    />
                  ) : (
                    <EditorialDailyStoryCard
                      key={item.key}
                      story={item.story}
                      order={idx}
                      sectionKey="whats-hot"
                      onOpenStory={handleOpenDailyStory}
                    />
                  )
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {activeDailyStoryIndex >= 0 && dailyStoryPlayerItems.length > 0 ? (
        <HotStoryPlayer
          videos={dailyStoryPlayerItems}
          activeIndex={activeDailyStoryIndex}
          defaultMuted={false}
          onSelect={handleSelectDailyStoryIndex}
          onClose={() => setActiveDailyStoryId(null)}
        />
      ) : null}
    </section>
  )
}
