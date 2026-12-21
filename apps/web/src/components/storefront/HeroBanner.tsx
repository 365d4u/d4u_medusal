'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR,
  isOpenFloatingContactHref,
  openFloatingContactWidget,
  resolveFloatingContactTriggerFallbackHref,
} from '@/lib/floating-contact-bus'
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

/**
 * 1:1 faithful replica of the original full-width hero carousel (`.carousel-container`).
 * Desktop aspect ratio: 1200:533 (`44.42%`); Mobile aspect ratio: 1:1 (`100%`).
 * Renders the full-bleed campaign artwork directly with SSR `<picture>` + `fetchPriority="high"`
 * on slide 0, and mounts at most ONE breakpoint-matched `<video>` strictly for the active slide.
 */
export function HeroBanner({ slides }: HeroBannerProps) {
  const [activeIndex, setActiveIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const [failedVideos, setFailedVideos] = useState<Record<string, boolean>>({})
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null)
  const suppressClickUntilRef = useRef(0)
  const mediaPrefs = useViewportMediaPreferences()

  const slideCount = slides.length

  useEffect(() => {
    if (slideCount <= 1 || paused) return
    const timer = setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % slideCount)
    }, 10000)
    return () => clearInterval(timer)
  }, [slideCount, paused])

  useEffect(() => {
    if (slideCount <= 1) return
    const onKeyDown = (e: KeyboardEvent) => {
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

  const goPrev = () => setActiveIndex((prev) => (prev - 1 + slideCount) % slideCount)
  const goNext = () => setActiveIndex((prev) => (prev + 1) % slideCount)

  return (
    <section
      aria-label="Featured Banner"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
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
        const touch = e.touches[0]
        if (touch) {
          touchStartRef.current = { x: touch.clientX, y: touch.clientY }
        }
      }}
      onTouchCancel={() => {
        touchStartRef.current = null
      }}
      onTouchEnd={(e) => {
        const start = touchStartRef.current
        touchStartRef.current = null
        if (!start) return
        const touch = e.changedTouches[0]
        if (!touch) return
        const dx = touch.clientX - start.x
        const dy = touch.clientY - start.y
        if (Math.hypot(dx, dy) > DRAG_SUPPRESS_DISTANCE_PX) {
          suppressClickUntilRef.current = Date.now() + SWIPE_CLICK_SUPPRESS_MS
        }
        if (slideCount > 1 && Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 50) {
          if (dx > 0) goPrev()
          else goNext()
        }
      }}
      className="relative w-full overflow-hidden bg-black"
    >
      {/* Responsive Aspect Ratio Track: 1:1 mobile, 1200:533 (44.42%) desktop */}
      <div className="relative w-full h-0 pb-[100%] md:pb-[44.42%] overflow-hidden">
        {slides.map((slide, idx) => {
          const isActive = idx === activeIndex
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

          const mediaContent = (
            <div className="relative w-full h-full">
              {/* Crisp responsive poster image always rendered underneath */}
              <picture className="block w-full h-full">
                <source media="(max-width: 767px)" srcSet={mobilePoster} />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={desktopPoster}
                  alt={slide.alt ?? `Slide ${idx + 1}`}
                  fetchPriority={idx === 0 ? 'high' : 'auto'}
                  loading={idx === 0 ? 'eager' : 'lazy'}
                  decoding="async"
                  className="w-full h-full object-cover block"
                />
              </picture>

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
              aria-hidden={!isActive}
              className={`absolute inset-0 w-full h-full transition-opacity duration-600 ease-in-out ${
                isActive ? 'opacity-100 z-[2]' : 'opacity-0 z-[1] pointer-events-none'
              }`}
            >
              {slide.href ? (
                <Link
                  href={linkHref}
                  prefetch={false}
                  aria-haspopup={isContactTrigger ? 'dialog' : undefined}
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

      {/* Carousel Arrows & Indicators (hidden when <= 1 slide, matching original) */}
      {slideCount > 1 ? (
        <>
          <button
            type="button"
            onClick={goPrev}
            aria-label="Previous slide"
            className="absolute left-[10px] md:left-[20px] top-1/2 -translate-y-1/2 z-10 w-[40px] h-[40px] md:w-[48px] md:h-[48px] rounded-full bg-white/90 hover:bg-white text-[#333] flex items-center justify-center cursor-pointer transition-all duration-300 hover:scale-110"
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
            onClick={goNext}
            aria-label="Next slide"
            className="absolute right-[10px] md:right-[20px] top-1/2 -translate-y-1/2 z-10 w-[40px] h-[40px] md:w-[48px] md:h-[48px] rounded-full bg-white/90 hover:bg-white text-[#333] flex items-center justify-center cursor-pointer transition-all duration-300 hover:scale-110"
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

          <div
            role="tablist"
            aria-label="Hero slides"
            className="absolute bottom-[15px] md:bottom-[20px] left-1/2 -translate-x-1/2 z-10 flex gap-[8px]"
          >
            {slides.map((slide, idx) => (
              <button
                key={slide.id}
                type="button"
                role="tab"
                aria-selected={idx === activeIndex}
                aria-label={`Slide ${idx + 1}`}
                onClick={() => setActiveIndex(idx)}
                className={`h-[4px] w-[10px] md:h-[6px] md:w-[24px] border-0 cursor-pointer transition-all duration-300 ${
                  idx === activeIndex
                    ? 'bg-white scale-120'
                    : 'bg-white/50 hover:bg-white/80'
                }`}
              />
            ))}
          </div>
        </>
      ) : null}
    </section>
  )
}
