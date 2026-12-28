'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR,
  isOpenFloatingContactHref,
  openFloatingContactWidget,
  resolveFloatingContactTriggerFallbackHref,
} from '@/lib/floating-contact-bus'
import {
  HERO_AUTOPLAY_INTERVAL_MS,
  resolveHeroSwipeDirection,
} from '@/lib/hero-slides'
import { PLACEHOLDER_JEWELRY_IMAGE } from '@/lib/media-url'
import type { HeroSlide } from '@/lib/storefront-api'
import {
  LazyAmbientVideo,
  useViewportMediaPreferences,
} from './LazyAmbientVideo'

const SWIPE_CLICK_SUPPRESS_MS = 400
const DRAG_SUPPRESS_DISTANCE_PX = 12

export interface HeroBannerProps {
  slides: HeroSlide[]
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

/**
 * Full-width monochrome luxury hero rolling carousel.
 * Desktop aspect ratio: 2000:888; Mobile aspect ratio: 1200:1200 (1:1) for 0.00 CLS.
 * Renders full-bleed artwork directly with SSR `<picture>` + `fetchPriority="high"`
 * on slide 0, GPU-accelerated `translate3d` sliding track, 6000ms auto-advance with
 * hover/focus/touch/visibility pausing, and mounts at most ONE breakpoint-matched
 * `<video>` strictly for the active slide.
 */
export function HeroBanner({ slides }: HeroBannerProps) {
  const [activeIndex, setActiveIndex] = useState(0)
  const [visited, setVisited] = useState<readonly number[]>([0])
  const [isHovered, setIsHovered] = useState(false)
  const [isFocusWithin, setIsFocusWithin] = useState(false)
  const [isTouching, setIsTouching] = useState(false)
  const [isPageHidden, setIsPageHidden] = useState(false)
  const [failedVideos, setFailedVideos] = useState<Record<string, boolean>>({})
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null)
  const suppressClickUntilRef = useRef(0)
  const mediaPrefs = useViewportMediaPreferences()

  const slideCount = slides.length
  const safeActiveIndex =
    slideCount > 0 && activeIndex < slideCount ? activeIndex : 0

  // Native lazy loading still fetches adjacent horizontal slides on first paint.
  // Keep visited artwork mounted so the outgoing slide remains visible in motion.
  useEffect(() => {
    setVisited(previous =>
      previous.includes(safeActiveIndex) ? previous : [...previous, safeActiveIndex]
    )
  }, [safeActiveIndex])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const syncVisibility = () => {
      setIsPageHidden(document.hidden === true)
    }
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility)
    }
  }, [])

  const isAutoplayPaused =
    isHovered ||
    isFocusWithin ||
    isTouching ||
    isPageHidden ||
    mediaPrefs.pageHidden ||
    mediaPrefs.prefersReducedMotion

  useEffect(() => {
    if (slideCount <= 1 || isAutoplayPaused) return
    const timer = setTimeout(() => {
      setActiveIndex((prev) => (prev + 1) % slideCount)
    }, HERO_AUTOPLAY_INTERVAL_MS)
    return () => clearTimeout(timer)
  }, [slideCount, isAutoplayPaused, safeActiveIndex])

  useEffect(() => {
    if (slideCount <= 1) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableKeyboardTarget(e.target)) return
      if (e.key === 'ArrowLeft') {
        setActiveIndex((prev) => (prev - 1 + slideCount) % slideCount)
      } else if (e.key === 'ArrowRight') {
        setActiveIndex((prev) => (prev + 1) % slideCount)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [slideCount])

  if (slideCount === 0) return null

  const firstDesktop = slides[0].desktopImage || PLACEHOLDER_JEWELRY_IMAGE
  const firstMobile = slides[0].mobileImage || firstDesktop

  const goPrev = () =>
    setActiveIndex((prev) => (prev - 1 + slideCount) % slideCount)
  const goNext = () => setActiveIndex((prev) => (prev + 1) % slideCount)

  return (
    <section
      aria-label="Featured Banner"
      aria-roledescription={slideCount > 1 ? 'carousel' : undefined}
      data-hero-active-index={safeActiveIndex}
      data-hero-slide-count={slideCount}
      data-hero-autoplay-paused={isAutoplayPaused ? 'true' : 'false'}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onFocus={() => setIsFocusWithin(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsFocusWithin(false)
        }
      }}
      onPointerDown={(e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return
        suppressClickUntilRef.current = 0
        pointerStartRef.current = { x: e.clientX, y: e.clientY }
      }}
      onPointerUp={(e) => {
        const start = pointerStartRef.current
        pointerStartRef.current = null
        if (!start) return
        const dx = e.clientX - start.x
        const dy = e.clientY - start.y
        if (Math.hypot(dx, dy) > DRAG_SUPPRESS_DISTANCE_PX) {
          suppressClickUntilRef.current = Date.now() + SWIPE_CLICK_SUPPRESS_MS
        }
      }}
      onPointerCancel={() => {
        pointerStartRef.current = null
      }}
      onTouchStart={(e) => {
        suppressClickUntilRef.current = 0
        setIsTouching(true)
        const touch = e.touches[0]
        if (touch) {
          touchStartRef.current = { x: touch.clientX, y: touch.clientY }
        }
      }}
      onTouchCancel={() => {
        touchStartRef.current = null
        setIsTouching(false)
      }}
      onTouchEnd={(e) => {
        const start = touchStartRef.current
        touchStartRef.current = null
        setIsTouching(false)
        if (!start) return
        const touch = e.changedTouches[0]
        if (!touch) return
        const dx = touch.clientX - start.x
        const dy = touch.clientY - start.y
        if (Math.hypot(dx, dy) > DRAG_SUPPRESS_DISTANCE_PX) {
          suppressClickUntilRef.current = Date.now() + SWIPE_CLICK_SUPPRESS_MS
        }
        if (slideCount > 1) {
          const direction = resolveHeroSwipeDirection(dx, dy)
          if (direction === 'prev') goPrev()
          else if (direction === 'next') goNext()
        }
      }}
      className="group relative w-full overflow-hidden bg-white touch-pan-y"
    >
      {/* React hoists these links into head. Match the picture exactly, including
          the single-image CMS fallback, so each viewport preloads one file. */}
      {firstMobile === firstDesktop ? (
        <link rel="preload" as="image" href={firstDesktop} fetchPriority="high" />
      ) : (
        <>
          <link rel="preload" as="image" href={firstMobile} media="(max-width: 767px)" fetchPriority="high" />
          <link rel="preload" as="image" href={firstDesktop} media="(min-width: 768px)" fetchPriority="high" />
        </>
      )}
      {/* Responsive Aspect Ratio Viewport: 1200:1200 (1:1) mobile, 2000:888 desktop (0.00 CLS) */}
      <div className="relative w-full aspect-square md:aspect-[2000/888] overflow-hidden bg-white">
        <div
          data-hero-track="true"
          style={{
            transform: `translate3d(-${safeActiveIndex * 100}%, 0, 0)`,
          }}
          className={`absolute inset-0 flex w-full h-full will-change-transform ${
            mediaPrefs.prefersReducedMotion
              ? 'transition-none'
              : 'transition-transform duration-500 ease-out motion-reduce:transition-none'
          }`}
        >
          {slides.map((slide, idx) => {
            const isActive = idx === safeActiveIndex
            const desktopPoster = slide.desktopImage || PLACEHOLDER_JEWELRY_IMAGE
            const mobilePoster = slide.mobileImage || desktopPoster

            const activeVideoUrl =
              isActive && mediaPrefs.isDesktop !== null
                ? mediaPrefs.isDesktop
                  ? slide.desktopVideo
                  : slide.mobileVideo
                : null
            const activeVideoKey =
              mediaPrefs.isDesktop === true ? `${slide.id}-pc` : `${slide.id}-mb`
            const activeVideoPoster =
              mediaPrefs.isDesktop === true ? desktopPoster : mobilePoster
            const shouldMountVideo = Boolean(
              isActive &&
                activeVideoUrl &&
                !failedVideos[activeVideoKey] &&
                !mediaPrefs.saveData &&
                !mediaPrefs.prefersReducedMotion
            )

            const slideLabel = slide.alt ?? slide.title ?? `Slide ${idx + 1}`

            const mediaContent = (
              <div className="relative w-full h-full bg-white">
                {isActive || visited.includes(idx) ? (
                  <picture className="block w-full h-full">
                    <source media="(max-width: 767px)" srcSet={mobilePoster} width={1200} height={1200} />
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={desktopPoster}
                      width={2000}
                      height={888}
                      alt={slide.alt ?? `Slide ${idx + 1}`}
                      fetchPriority={idx === 0 ? 'high' : 'auto'}
                      loading={idx === 0 ? 'eager' : 'lazy'}
                      decoding="async"
                      draggable={false}
                      className="w-full h-full object-cover block select-none"
                    />
                  </picture>
                ) : null}

                {/* Mount at most ONE breakpoint-matched video strictly for the active slide */}
                {shouldMountVideo && activeVideoUrl ? (
                  <LazyAmbientVideo
                    key={activeVideoKey}
                    src={activeVideoUrl}
                    poster={activeVideoPoster}
                    active={isActive}
                    preferences={mediaPrefs}
                    onError={() =>
                      setFailedVideos((prev) => ({
                        ...prev,
                        [activeVideoKey]: true,
                      }))
                    }
                    className="absolute inset-0 w-full h-full object-cover block"
                  />
                ) : null}
              </div>
            )

            const isContactTrigger = isOpenFloatingContactHref(slide.href)
            const linkHref = slide.href
              ? resolveFloatingContactTriggerFallbackHref(slide.href)
              : ''

            return (
              <div
                key={slide.id}
                role={slideCount > 1 ? 'tabpanel' : undefined}
                aria-roledescription={slideCount > 1 ? 'slide' : undefined}
                aria-label={
                  slideCount > 1 ? `${idx + 1} of ${slideCount}` : undefined
                }
                aria-hidden={!isActive}
                data-hero-slide={slide.id}
                data-hero-slide-index={idx}
                data-active={isActive ? 'true' : 'false'}
                className={`relative w-full h-full shrink-0 basis-full bg-white ${
                  isActive ? '' : 'pointer-events-none'
                }`}
              >
                {slide.href ? (
                  <Link
                    href={linkHref}
                    prefetch={false}
                    draggable={false}
                    tabIndex={isActive ? undefined : -1}
                    aria-label={slideLabel}
                    aria-haspopup={isContactTrigger ? 'dialog' : undefined}
                    data-track-id="hero_cta"
                    {...(isContactTrigger
                      ? { [FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR]: 'true' }
                      : {})}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        suppressClickUntilRef.current = 0
                      }
                    }}
                    onClick={(e) => {
                      if (suppressClickUntilRef.current > Date.now()) {
                        e.preventDefault()
                        suppressClickUntilRef.current = 0
                        return
                      }
                      if (!isContactTrigger) return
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
                    {mediaContent}
                  </Link>
                ) : (
                  mediaContent
                )}
              </div>
            )
          })}
        </div>

        {/* Desktop-only solid pure-white prev/next chevrons (shown cleanly on hero hover/focus) */}
        {slideCount > 1 ? (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                goPrev()
              }}
              aria-label="Previous slide"
              data-hero-nav="prev"
              className="hidden md:flex items-center justify-center absolute left-4 lg:left-6 top-1/2 -translate-y-1/2 z-10 h-10 w-10 rounded-full bg-white border border-[#E5E2DC] text-[#0B0B0B] shadow-sm opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 hover:border-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white transition-all duration-200 ease-out cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
            >
              <svg
                aria-hidden="true"
                fill="none"
                height="18"
                viewBox="0 0 24 24"
                width="18"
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
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                goNext()
              }}
              aria-label="Next slide"
              data-hero-nav="next"
              className="hidden md:flex items-center justify-center absolute right-4 lg:right-6 top-1/2 -translate-y-1/2 z-10 h-10 w-10 rounded-full bg-white border border-[#E5E2DC] text-[#0B0B0B] shadow-sm opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 hover:border-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white transition-all duration-200 ease-out cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
            >
              <svg
                aria-hidden="true"
                fill="none"
                height="18"
                viewBox="0 0 24 24"
                width="18"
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
          </>
        ) : null}
      </div>

      {/* Refined 365D4U monochrome pagination dots centered near bottom edge of hero */}
      {slideCount > 1 ? (
        <div
          role="tablist"
          aria-label="Hero slides"
          data-hero-dots="true"
          className="relative z-10 flex items-center justify-center gap-1 bg-white py-0.5 md:py-0 md:bg-transparent md:absolute md:bottom-3.5 md:left-1/2 md:-translate-x-1/2"
        >
          {slides.map((slide, idx) => {
            const isSelected = idx === safeActiveIndex
            return (
              <button
                key={slide.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-label={`Slide ${idx + 1}`}
                data-hero-dot={idx}
                data-active={isSelected ? 'true' : 'false'}
                onClick={() => setActiveIndex(idx)}
                className="inline-flex items-center justify-center min-h-[28px] min-w-[28px] px-1 border-0 bg-transparent rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
              >
                <span
                  aria-hidden="true"
                  className={`block h-1.5 rounded-full transition-all duration-300 ease-out motion-reduce:transition-none ${
                    isSelected
                      ? 'w-5 bg-[#0B0B0B]'
                      : 'w-1.5 bg-[#D4D0C8] hover:bg-[#8A857C]'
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
