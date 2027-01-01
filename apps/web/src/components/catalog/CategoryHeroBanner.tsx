'use client'

import { useEffect, useId, useRef, useState } from 'react'
import Link from 'next/link'
import type { CategoryPageConfigV1 } from '@d4u/contracts/category-page'
import { useWaterfallVideoCoordinator } from '@/components/catalog/WaterfallVideoContext'
import {
  LazyAmbientVideo,
  useViewportMediaPreferences,
} from '@/components/storefront/LazyAmbientVideo'
import {
  FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR,
  openFloatingContactWidget,
} from '@/lib/floating-contact-bus'
import { resolveHeroSwipeDirection } from '@/lib/hero-slides'
import { PLACEHOLDER_JEWELRY_IMAGE } from '@/lib/media-url'

type HeroBannerSection = Extract<
  CategoryPageConfigV1['sections'][number],
  { type: 'hero_banner' }
>
type BannerAction = HeroBannerSection['slides'][number]['action']

export interface CategoryHeroBannerProps {
  section: HeroBannerSection
  priority?: boolean
  previewMode?: boolean
}

const DESKTOP_ASPECT_CLASSES: Record<HeroBannerSection['desktop_aspect'], string> = {
  '2000:888': 'md:aspect-[2000/888]',
  '21:9': 'md:aspect-[21/9]',
  '16:6': 'md:aspect-[16/6]',
  '3:1': 'md:aspect-[3/1]',
}

const MOBILE_ASPECT_CLASSES: Record<HeroBannerSection['mobile_aspect'], string> = {
  '1:1': 'aspect-square',
  '4:3': 'aspect-[4/3]',
  '4:5': 'aspect-[4/5]',
}

const FOCAL_POINT_CLASSES: Record<
  HeroBannerSection['slides'][number]['focal_point'],
  string
> = {
  center: 'object-center',
  top: 'object-top',
  bottom: 'object-bottom',
  left: 'object-left',
  right: 'object-right',
}

export function resolveStorefrontActionHref(action: BannerAction): string | null {
  switch (action.type) {
    case 'none':
      return null
    case 'category':
      return `/product-category/${encodeURIComponent(action.handle)}`
    case 'product':
      return `/product/${encodeURIComponent(action.handle)}`
    case 'shop_filter': {
      const qs = new URLSearchParams()
      if (action.tag) qs.set('tag', action.tag)
      if (action.feed) qs.set('feed', action.feed)
      const suffix = qs.toString()
      return suffix ? `/shop?${suffix}` : '/shop'
    }
    case 'contact_drawer':
      return '/contact'
  }
}

export function CategoryHeroBanner({
  section,
  priority = false,
  previewMode = false,
}: CategoryHeroBannerProps) {
  const slides = section.slides
  const slideCount = slides.length
  const [activeIndex, setActiveIndex] = useState(0)
  const [visited, setVisited] = useState<readonly number[]>([0])
  const [isHovered, setIsHovered] = useState(false)
  const [isTouching, setIsTouching] = useState(false)
  const [inViewport, setInViewport] = useState(true)
  const [failedVideos, setFailedVideos] = useState<Record<string, boolean>>({})
  const sectionRef = useRef<HTMLElement | null>(null)
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)
  const mediaPrefs = useViewportMediaPreferences()
  const coordinator = useWaterfallVideoCoordinator()
  const heroInstanceId = useId()

  const safeActiveIndex =
    slideCount > 0 && activeIndex < slideCount ? activeIndex : 0

  useEffect(() => {
    setVisited((prev) =>
      prev.includes(safeActiveIndex) ? prev : [...prev, safeActiveIndex]
    )
  }, [safeActiveIndex])

  useEffect(() => {
    const el = sectionRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setInViewport(entry.isIntersecting)
        }
      },
      { rootMargin: '0px', threshold: 0.1 }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const activeSlide = slides[safeActiveIndex]
  const activeVideoUrl =
    activeSlide && mediaPrefs.isDesktop !== null
      ? mediaPrefs.isDesktop
        ? activeSlide.desktop_video_url ?? null
        : activeSlide.mobile_video_url ?? activeSlide.desktop_video_url ?? null
      : null
  const activeVideoKey = activeSlide
    ? `${activeSlide.id}-${mediaPrefs.isDesktop ? 'pc' : 'mb'}`
    : ''
  const isHeroVideoPlaying = Boolean(
    inViewport &&
      activeVideoUrl &&
      !failedVideos[activeVideoKey] &&
      !mediaPrefs.saveData &&
      !mediaPrefs.prefersReducedMotion &&
      !mediaPrefs.pageHidden
  )

  useEffect(() => {
    const slotId = `category-hero:${heroInstanceId}`
    coordinator?.setHeroVideoActive?.(slotId, isHeroVideoPlaying)
    return () => {
      coordinator?.setHeroVideoActive?.(slotId, false)
    }
  }, [coordinator, heroInstanceId, isHeroVideoPlaying])

  const autoplayPaused =
    section.autoplay_ms <= 0 ||
    slideCount <= 1 ||
    isHovered ||
    isTouching ||
    mediaPrefs.pageHidden ||
    mediaPrefs.prefersReducedMotion

  useEffect(() => {
    if (autoplayPaused) return
    const timer = setTimeout(() => {
      setActiveIndex((prev) => (prev + 1) % slideCount)
    }, section.autoplay_ms)
    return () => clearTimeout(timer)
  }, [autoplayPaused, slideCount, section.autoplay_ms, safeActiveIndex])

  if (slideCount === 0) return null

  const firstDesktop = slides[0].desktop_image_url || PLACEHOLDER_JEWELRY_IMAGE
  const firstMobile = slides[0].mobile_image_url || firstDesktop
  const aspectClasses = `${MOBILE_ASPECT_CLASSES[section.mobile_aspect]} ${DESKTOP_ASPECT_CLASSES[section.desktop_aspect]}`
  const isFullBleed = section.width_mode === 'full_bleed'

  const goPrev = () => setActiveIndex((prev) => (prev - 1 + slideCount) % slideCount)
  const goNext = () => setActiveIndex((prev) => (prev + 1) % slideCount)

  return (
    <section
      ref={sectionRef}
      aria-label="Category Featured Banner"
      data-category-hero-banner={section.id}
      data-width-mode={section.width_mode}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onTouchStart={(e) => {
        setIsTouching(true)
        const touch = e.touches[0]
        if (touch) touchStartRef.current = { x: touch.clientX, y: touch.clientY }
      }}
      onTouchCancel={() => {
        touchStartRef.current = null
        setIsTouching(false)
      }}
      onTouchEnd={(e) => {
        const start = touchStartRef.current
        touchStartRef.current = null
        setIsTouching(false)
        if (!start || slideCount <= 1) return
        const touch = e.changedTouches[0]
        if (!touch) return
        const dir = resolveHeroSwipeDirection(
          touch.clientX - start.x,
          touch.clientY - start.y
        )
        if (dir === 'prev') goPrev()
        else if (dir === 'next') goNext()
      }}
      className={
        isFullBleed
          ? 'group relative w-full overflow-hidden bg-white touch-pan-y'
          : 'group relative w-full overflow-hidden rounded-[14px] border border-[#E5E2DC] bg-white touch-pan-y'
      }
    >
      {priority ? (
        firstMobile === firstDesktop ? (
          <link rel="preload" as="image" href={firstDesktop} fetchPriority={priority ? 'high' : 'auto'} />
        ) : (
          <>
            <link
              rel="preload"
              as="image"
              href={firstMobile}
              media="(max-width: 767px)"
              fetchPriority={priority ? 'high' : 'auto'}
            />
            <link
              rel="preload"
              as="image"
              href={firstDesktop}
              media="(min-width: 768px)"
              fetchPriority={priority ? 'high' : 'auto'}
            />
          </>
        )
      ) : null}

      <div className={`relative w-full ${aspectClasses} overflow-hidden bg-[#F6F5F2]`}>
        <div
          style={{ transform: `translate3d(-${safeActiveIndex * 100}%, 0, 0)` }}
          className={`absolute inset-0 flex w-full h-full will-change-transform ${
            mediaPrefs.prefersReducedMotion
              ? 'transition-none'
              : 'transition-transform duration-500 ease-out motion-reduce:transition-none'
          }`}
        >
          {slides.map((slide, idx) => {
            const isActive = idx === safeActiveIndex
            const desktopPoster = slide.desktop_image_url || PLACEHOLDER_JEWELRY_IMAGE
            const mobilePoster = slide.mobile_image_url || desktopPoster
            const focalClass = FOCAL_POINT_CLASSES[slide.focal_point]
            const slideVideoUrl =
              isActive && mediaPrefs.isDesktop !== null
                ? mediaPrefs.isDesktop
                  ? slide.desktop_video_url ?? null
                  : slide.mobile_video_url ?? slide.desktop_video_url ?? null
                : null
            const slideVideoKey = `${slide.id}-${mediaPrefs.isDesktop ? 'pc' : 'mb'}`
            const shouldMountVideo = Boolean(
              isActive &&
                slideVideoUrl &&
                !failedVideos[slideVideoKey] &&
                !mediaPrefs.saveData &&
                !mediaPrefs.prefersReducedMotion
            )
            const actionHref = resolveStorefrontActionHref(slide.action)
            const isContactAction = slide.action.type === 'contact_drawer'

            const overlayPosClass =
              slide.overlay.position === 'center'
                ? 'items-center justify-center text-center'
                : slide.overlay.position === 'bottom_center'
                  ? 'items-center justify-end text-center pb-6 sm:pb-8'
                  : 'items-start justify-end text-left pb-6 sm:pb-8'

            const content = (
              <div className="relative w-full h-full bg-[#F6F5F2]">
                {isActive || visited.includes(idx) ? (
                  <picture className="block w-full h-full">
                    <source media="(max-width: 767px)" srcSet={mobilePoster} />
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={desktopPoster}
                      alt={slide.alt}
                      fetchPriority={priority && idx === 0 ? 'high' : 'auto'}
                      loading={priority && idx === 0 ? 'eager' : 'lazy'}
                      decoding="async"
                      draggable={false}
                      className={`w-full h-full object-cover ${focalClass} block select-none`}
                    />
                  </picture>
                ) : null}

                {shouldMountVideo && slideVideoUrl ? (
                  <LazyAmbientVideo
                    key={slideVideoKey}
                    src={slideVideoUrl}
                    poster={mediaPrefs.isDesktop ? desktopPoster : mobilePoster}
                    active={isActive}
                    preferences={mediaPrefs}
                    onError={() =>
                      setFailedVideos((prev) => ({ ...prev, [slideVideoKey]: true }))
                    }
                    className={`absolute inset-0 w-full h-full object-cover ${focalClass} block`}
                  />
                ) : null}

                {slide.overlay.enabled &&
                (slide.overlay.headline || slide.overlay.subline || slide.overlay.cta_label) ? (
                  <div
                    className={`pointer-events-none absolute inset-0 z-10 flex flex-col px-5 sm:px-9 ${overlayPosClass} ${
                      slide.overlay.tone === 'light_on_dark'
                        ? 'bg-gradient-to-t from-black/70 via-black/25 to-transparent text-white'
                        : 'bg-gradient-to-t from-white/85 via-white/35 to-transparent text-[#0B0B0B]'
                    }`}
                  >
                    {slide.overlay.headline ? (
                      <h2 className="m-0 max-w-xl text-[22px] sm:text-[32px] font-semibold tracking-[-0.02em] leading-[1.15]">
                        {slide.overlay.headline}
                      </h2>
                    ) : null}
                    {slide.overlay.subline ? (
                      <p
                        className={`m-0 mt-1.5 max-w-lg text-[13px] sm:text-[15px] leading-[1.45] ${
                          slide.overlay.tone === 'light_on_dark'
                            ? 'text-white/90'
                            : 'text-[#333333]'
                        }`}
                      >
                        {slide.overlay.subline}
                      </p>
                    ) : null}
                    {slide.overlay.cta_label ? (
                      <span
                        className={`mt-3 inline-flex items-center rounded-full px-4 py-2 text-[12.5px] font-medium ${
                          slide.overlay.tone === 'light_on_dark'
                            ? 'bg-white text-[#0B0B0B]'
                            : 'bg-[#0B0B0B] text-white'
                        }`}
                      >
                        {slide.overlay.cta_label}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )

            return (
              <div
                key={slide.id}
                aria-hidden={!isActive}
                data-category-hero-slide={slide.id}
                className={`relative w-full h-full shrink-0 basis-full ${
                  isActive ? '' : 'pointer-events-none'
                }`}
              >
                {actionHref && !previewMode ? (
                  <Link
                    href={actionHref}
                    prefetch={false}
                    draggable={false}
                    tabIndex={isActive ? undefined : -1}
                    aria-label={slide.alt}
                    aria-haspopup={isContactAction ? 'dialog' : undefined}
                    {...(isContactAction
                      ? { [FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR]: 'true' }
                      : {})}
                    onClick={(e) => {
                      if (!isContactAction) return
                      if (
                        e.defaultPrevented ||
                        e.button !== 0 ||
                        e.metaKey ||
                        e.ctrlKey ||
                        e.shiftKey ||
                        e.altKey
                      ) {
                        return
                      }
                      if (
                        openFloatingContactWidget({
                          source: 'hero_banner',
                          returnFocusEl: e.currentTarget,
                          ...(e.detail > 0
                            ? { clientX: e.clientX, clientY: e.clientY }
                            : {}),
                        })
                      ) {
                        e.preventDefault()
                      }
                    }}
                    className="block w-full h-full"
                  >
                    {content}
                  </Link>
                ) : (
                  content
                )}
              </div>
            )
          })}
        </div>

        {slideCount > 1 ? (
          <>
            <button
              type="button"
              onClick={goPrev}
              aria-label="Previous slide"
              className="hidden md:flex items-center justify-center absolute left-4 top-1/2 -translate-y-1/2 z-20 h-9 w-9 rounded-full bg-white border border-[#E5E2DC] text-[#0B0B0B] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:border-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white transition-all duration-200 cursor-pointer"
            >
              <svg aria-hidden="true" fill="none" height="16" viewBox="0 0 24 24" width="16">
                <path d="M15 18L9 12L15 6" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" />
              </svg>
            </button>
            <button
              type="button"
              onClick={goNext}
              aria-label="Next slide"
              className="hidden md:flex items-center justify-center absolute right-4 top-1/2 -translate-y-1/2 z-20 h-9 w-9 rounded-full bg-white border border-[#E5E2DC] text-[#0B0B0B] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:border-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white transition-all duration-200 cursor-pointer"
            >
              <svg aria-hidden="true" fill="none" height="16" viewBox="0 0 24 24" width="16">
                <path d="M9 18L15 12L9 6" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" />
              </svg>
            </button>
          </>
        ) : null}
      </div>

      {slideCount > 1 ? (
        <div
          role="tablist"
          aria-label="Banner slides"
          className="flex items-center justify-center gap-1 bg-white py-2 md:py-0 md:bg-transparent md:absolute md:bottom-3 md:left-1/2 md:-translate-x-1/2 z-20"
        >
          {slides.map((slide, idx) => {
            const selected = idx === safeActiveIndex
            return (
              <button
                key={slide.id}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-label={`Slide ${idx + 1}`}
                onClick={() => setActiveIndex(idx)}
                className="inline-flex items-center justify-center min-h-[24px] min-w-[24px] px-1 border-0 bg-transparent rounded-full cursor-pointer"
              >
                <span
                  aria-hidden="true"
                  className={`block h-1.5 rounded-full transition-all duration-200 ${
                    selected ? 'w-5 bg-[#0B0B0B]' : 'w-1.5 bg-[#D4D0C8]'
                  }`}
                />
              </button>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}
