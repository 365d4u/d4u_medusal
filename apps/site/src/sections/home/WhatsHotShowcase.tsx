import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { canQuerySameOriginStorefrontApi } from '../../kit/contact-channels'
import type {
  HighCustomPinnedDailyStoryItem,
  HotStoryVideoItem,
  ShelfTabItem,
  WhatsHotShelfItem,
} from '../../kit/homepage-api'
import { EditorialCarouselEdgeNav } from './EditorialCarouselEdgeNav'
import { EditorialDailyStoryCard } from './EditorialDailyStoryCard'
import { EditorialSectionHeader } from './EditorialSectionHeader'
import {
  EDITORIAL_TRACK_GAP_CLASSES,
  EditorialShowcaseCard,
  EditorialShowcaseCardSkeleton,
} from './EditorialShowcaseCard'
import { EditorialTabRail } from './EditorialTabRail'
import { StoryPlayerModal } from './HomepageStoriesSection'

export interface WhatsHotShowcaseProps {
  tabs: ShelfTabItem[]
  initialItems: WhatsHotShelfItem[]
  defaultMoreHref?: string
}

export default function WhatsHotShowcase({
  tabs,
  initialItems,
  defaultMoreHref = '/shop',
}: WhatsHotShowcaseProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const firstTab = tabs[0] ?? null
  const [activeTabKey, setActiveTabKey] = useState<string>(firstTab?.key ?? '')
  const [items, setItems] = useState<WhatsHotShelfItem[]>(initialItems)
  const [loading, setLoading] = useState(false)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(initialItems.length > 4)
  const [activeDailyStoryId, setActiveDailyStoryId] = useState<string | null>(null)
  const cacheRef = useRef<Map<string, WhatsHotShelfItem[]>>(
    new Map(firstTab ? [[firstTab.key, initialItems]] : []),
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
  }, [items, updateArrowStates])

  useEffect(() => () => abortRef.current?.abort(), [])

  const dailyStories = useMemo<HighCustomPinnedDailyStoryItem[]>(
    () =>
      items
        .filter((entry): entry is Extract<WhatsHotShelfItem, { kind: 'daily_story' }> => entry.kind === 'daily_story')
        .map((entry) => entry.story),
    [items],
  )

  const dailyStoryPlayerItems = useMemo<HotStoryVideoItem[]>(
    () =>
      dailyStories.map((story) => ({
        id: story.id,
        name: story.title || 'Custom Jewelry',
        shortTitle: story.title || 'Custom Jewelry',
        category: story.category || 'Custom',
        categoryUrl: '/product-category/high-custom',
        tones: ['Gold'],
        primaryTone: 'Gold',
        videoUrl: story.full_video_url || story.cover_video_url || '',
        posterUrl: story.cover_image_url || '/_site/images/pendant-crest.svg',
        width: 720,
        height: 1280,
        ratio: 0.5625,
        durationSec: 15,
        durationText: '0:15',
      })),
    [dailyStories],
  )

  const activeDailyStoryIndex = activeDailyStoryId
    ? dailyStories.findIndex((s) => s.id === activeDailyStoryId)
    : -1

  const handleSelectTab = async (tab: ShelfTabItem) => {
    if (tab.key === activeTabKey) return
    setActiveDailyStoryId(null)
    setActiveTabKey(tab.key)
    if (scrollRef.current) scrollRef.current.scrollLeft = 0

    const cached = cacheRef.current.get(tab.key)
    if (cached) {
      setItems(cached)
      setLoading(false)
      return
    }

    if (!canQuerySameOriginStorefrontApi()) {
      // Offline preview: keep initial items cleanly without 404 noise
      return
    }

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)

    try {
      const res = await fetch(
        `/shop/api/catalog-shelf?kind=tag&key=${encodeURIComponent(tab.key)}`,
        { headers: { Accept: 'application/json' }, signal: controller.signal },
      )
      if (!res.ok) throw new Error('Shelf fetch failed')
      const data = (await res.json().catch(() => ({}))) as {
        items?: WhatsHotShelfItem[]
        products?: Array<Extract<WhatsHotShelfItem, { kind: 'product' }>['product']>
      }
      const nextItems: WhatsHotShelfItem[] = Array.isArray(data.items)
        ? data.items
        : Array.isArray(data.products)
          ? data.products.map((product) => ({ kind: 'product', key: product.id, product }))
          : []
      cacheRef.current.set(tab.key, nextItems)
      setItems(nextItems)
    } catch {
      // Keep previous view if aborted or offline
    } finally {
      if (abortRef.current === controller) setLoading(false)
    }
  }

  const handleScroll = (dir: -1 | 1) => {
    const el = scrollRef.current
    if (!el) return
    const firstCard = el.querySelector<HTMLElement>('[data-editorial-card="whats-hot"]')
    const gap = window.innerWidth >= 1024 ? 18 : window.innerWidth >= 640 ? 16 : 14
    const cardsPerStep = window.innerWidth >= 1024 ? 4 : window.innerWidth >= 768 ? 3 : 1
    const distance = firstCard ? (firstCard.offsetWidth + gap) * cardsPerStep : el.clientWidth
    el.scrollBy({ left: dir * distance, behavior: 'smooth' })
  }

  const activeTab = tabs.find((t) => t.key === activeTabKey) ?? firstTab
  const viewAllHref = activeTab?.moreHref || defaultMoreHref

  if (tabs.length === 0 && items.length === 0 && !loading) return null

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

        <div data-editorial-rail="whats-hot" className="relative group/rail">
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
                {items.map((item) =>
                  item.kind === 'product' ? (
                    <EditorialShowcaseCard
                      key={item.key}
                      product={item.product}
                      activeTab={activeTab}
                      sectionKey="whats-hot"
                    />
                  ) : (
                    <EditorialDailyStoryCard
                      key={item.key}
                      story={item.story}
                      sectionKey="whats-hot"
                      onOpenStory={setActiveDailyStoryId}
                    />
                  ),
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {activeDailyStoryIndex >= 0 && dailyStoryPlayerItems.length > 0 ? (
        <StoryPlayerModal
          videos={dailyStoryPlayerItems}
          activeIndex={activeDailyStoryIndex}
          onSelect={(idx) => {
            const target = dailyStories[idx]
            setActiveDailyStoryId(target ? target.id : null)
          }}
          onClose={() => setActiveDailyStoryId(null)}
        />
      ) : null}
    </section>
  )
}
