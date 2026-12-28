'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import type { CategoryPageConfigV1 } from '@d4u/contracts/category-page'
import { EditorialCarouselEdgeNav } from '@/components/storefront/EditorialCarouselEdgeNav'
import { WaterfallProductCard } from '@/components/catalog/WaterfallProductCard'
import {
  computeWaterfallAspectRatio,
  needsWaterfallAspectProbe,
  resolveProductCardStyle,
  sharedWaterfallAspectCache,
  shouldAcceptRuntimeWaterfallAspectRatio,
  type CardAspectRatioOption,
  type ProductCardStyleInput,
  type WaterfallAspectResolutionOptions,
} from '@/lib/waterfall-layout'
import type { CatalogProductCard } from '@/lib/storefront-api'
import { resolveStorefrontActionHref } from './CategoryHeroBanner'

type FeaturedCarouselSection = Extract<
  CategoryPageConfigV1['sections'][number],
  { type: 'featured_carousel' }
>

export interface CategoryFeaturedCarouselProps {
  section: FeaturedCarouselSection
  products: CatalogProductCard[]
  baseCardStyle?: ProductCardStyleInput
  previewMode?: boolean
}

export function CategoryFeaturedCarousel({
  section,
  products,
  baseCardStyle,
  previewMode = false,
}: CategoryFeaturedCarouselProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(products.length > 4)
  const [measuredRatios, setMeasuredRatios] = useState<ReadonlyMap<string, number>>(
    () => new Map()
  )
  const productsByIdRef = useRef<Map<string, CatalogProductCard>>(new Map())
  productsByIdRef.current = new Map(products.map((p) => [p.id, p]))

  const effectiveAspectRatio: CardAspectRatioOption =
    section.card_style_override?.aspect_ratio ?? section.card_ratio
  const mergedBase = resolveProductCardStyle(baseCardStyle)
  const resolvedStyle = resolveProductCardStyle({
    ...mergedBase,
    ...(section.card_style_override ?? {}),
    aspect_ratio: effectiveAspectRatio,
    media_behavior: {
      ...mergedBase.media_behavior,
      ...(section.card_style_override?.media_behavior ?? {}),
    },
    visibility: {
      ...mergedBase.visibility,
      ...(section.card_style_override?.visibility ?? {}),
    },
  })

  const isPosterOnly = resolvedStyle.media_behavior.cover_video_mode === 'poster_only'
  const ignoreDetailVideo = previewMode && !isPosterOnly
  const aspectOptions = useMemo<WaterfallAspectResolutionOptions | undefined>(() => {
    if (!isPosterOnly && !ignoreDetailVideo) return undefined
    return {
      ...(isPosterOnly ? { posterOnly: true } : {}),
      ...(ignoreDetailVideo ? { ignoreDetailVideo: true } : {}),
    }
  }, [isPosterOnly, ignoreDetailVideo])

  const isNaturalRatio = effectiveAspectRatio === 'natural'

  // Seed cached runtime measurements AFTER hydration so SSR and initial hydration stay identical
  useEffect(() => {
    if (!isNaturalRatio || products.length === 0) return
    const next = new Map<string, number>()
    const seeded = sharedWaterfallAspectCache.seedInto(products, next, aspectOptions)
    if (seeded > 0) {
      setMeasuredRatios((prev) => {
        const merged = new Map(prev)
        let changed = false
        for (const [k, v] of next) {
          if (merged.get(k) !== v) {
            merged.set(k, v)
            changed = true
          }
        }
        return changed ? merged : prev
      })
    }
  }, [isNaturalRatio, products, aspectOptions])

  const handleMediaAspectResolved = useCallback(
    (productId: string, mediaUrl: string, rawRatio: number) => {
      if (!isNaturalRatio) return
      const product = productsByIdRef.current.get(productId)
      if (!product) return
      const accepted = shouldAcceptRuntimeWaterfallAspectRatio(
        product,
        mediaUrl,
        rawRatio,
        aspectOptions
      )
      if (!accepted) return
      const clamped = sharedWaterfallAspectCache.set(
        accepted.aspectKey,
        accepted.clampedRatio
      )
      if (clamped === null) return
      setMeasuredRatios((prev) => {
        const existing = prev.get(accepted.aspectKey)
        if (existing !== undefined && Math.abs(existing - clamped) <= 1e-4) {
          return prev
        }
        const next = new Map(prev)
        next.set(accepted.aspectKey, clamped)
        return next
      })
    },
    [isNaturalRatio, aspectOptions]
  )

  const updateArrows = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const maxScroll = el.scrollWidth - el.clientWidth
    setCanLeft(el.scrollLeft > 1)
    setCanRight(maxScroll > 1 && el.scrollLeft < maxScroll - 1)
  }, [])

  useEffect(() => {
    updateArrows()
    const timer = setTimeout(updateArrows, 150)
    window.addEventListener('resize', updateArrows)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('resize', updateArrows)
    }
  }, [products, updateArrows])

  if (products.length === 0) return null

  const viewAllHref = section.view_all_action
    ? resolveStorefrontActionHref(section.view_all_action)
    : null

  const handleScroll = (dir: -1 | 1) => {
    const el = scrollRef.current
    if (!el) return
    const firstCard = el.querySelector<HTMLElement>(
      `[data-category-carousel-card="${section.id}"]`
    )
    const gap = window.innerWidth >= 1024 ? 18 : window.innerWidth >= 640 ? 16 : 14
    const cardsPerStep = window.innerWidth >= 1024 ? 4 : window.innerWidth >= 768 ? 3 : 2
    const distance = firstCard
      ? (firstCard.offsetWidth + gap) * cardsPerStep
      : el.clientWidth
    el.scrollBy({ left: dir * distance, behavior: 'smooth' })
  }

  return (
    <section
      aria-label={section.title || 'Featured Selection'}
      data-category-featured-carousel={section.id}
      className="w-full bg-white py-2 sm:py-3"
    >
      {section.title || viewAllHref ? (
        <div className="mb-3 sm:mb-4 flex items-baseline justify-between gap-4">
          {section.title ? (
            <h2 className="m-0 text-[18px] sm:text-[22px] font-semibold tracking-[-0.02em] leading-[1.2] text-[#0B0B0B]">
              {section.title}
            </h2>
          ) : (
            <span />
          )}
          {viewAllHref && !previewMode ? (
            <Link
              href={viewAllHref}
              prefetch={false}
              className="inline-flex items-center gap-1 text-[12.5px] sm:text-[13px] font-medium text-[#111111] no-underline hover:underline underline-offset-4 shrink-0"
            >
              <span>View all</span>
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.75} />
            </Link>
          ) : null}
        </div>
      ) : null}

      <div className="relative group/rail">
        <EditorialCarouselEdgeNav
          sectionKey={`category-${section.id}`}
          onPrev={() => handleScroll(-1)}
          onNext={() => handleScroll(1)}
          canPrev={canLeft}
          canNext={canRight}
          prevAriaLabel="Scroll featured selection left"
          nextAriaLabel="Scroll featured selection right"
        />

        <div
          ref={scrollRef}
          onScroll={updateArrows}
          className="overflow-x-auto overflow-y-hidden scroll-smooth no-scrollbar snap-x snap-mandatory lg:snap-none"
        >
          <div className="flex items-start gap-[14px] sm:gap-[16px] lg:gap-[18px]">
            {products.map((product, index) => (
              <div
                key={product.id}
                data-category-carousel-card={section.id}
                className="shrink-0 snap-start w-[56vw] min-w-[184px] max-w-[236px] sm:w-[calc((100%-24px)/2.5)] sm:min-w-0 sm:max-w-none md:w-[calc((100%-32px)/3)] lg:w-[calc((100%-54px)/4)]"
              >
                <WaterfallProductCard
                  product={product}
                  index={index}
                  aspect={computeWaterfallAspectRatio(
                    product,
                    effectiveAspectRatio,
                    isNaturalRatio ? measuredRatios : undefined,
                    aspectOptions
                  )}
                  needsAspectProbe={
                    isNaturalRatio
                      ? needsWaterfallAspectProbe(
                          product,
                          measuredRatios,
                          effectiveAspectRatio,
                          aspectOptions
                        )
                      : false
                  }
                  onMediaAspectResolved={
                    isNaturalRatio ? handleMediaAspectResolved : undefined
                  }
                  cardStyle={resolvedStyle}
                  previewMode={previewMode}
                />
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
