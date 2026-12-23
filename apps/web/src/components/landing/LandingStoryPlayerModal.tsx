'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type TouchEvent,
} from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import type { CatalogProductSummary } from '../../../../../packages/contracts/src/landing.ts'
import {
  getAdjacentStoryPosterUrls,
  resolveLandingProductPriceView,
  resolveStoryPlayerMedia,
  stepStoryPlayerIndex,
} from '@/lib/landing-preview-client'
import { PLACEHOLDER_JEWELRY_IMAGE, toSafeInternalHref } from '@/lib/media-url'

export interface LandingStoryPlayerModalProps {
  stories: readonly CatalogProductSummary[]
  initialIndex: number
  staleOver60s: boolean
  onClose: () => void
  onBeforeNavigate?: (product: CatalogProductSummary) => void
}

const IMAGE_STORY_DURATION_MS = 6_000
const SWIPE_THRESHOLD_PX = 48

export function LandingStoryPlayerModal({
  stories,
  initialIndex,
  staleOver60s,
  onClose,
  onBeforeNavigate,
}: LandingStoryPlayerModalProps) {
  const safeInitial = Math.max(0, Math.min(stories.length - 1, initialIndex))
  const [activeIndex, setActiveIndex] = useState(safeInitial)
  const [paused, setPaused] = useState(false)
  const [muted, setMuted] = useState(true)
  const [progress, setProgress] = useState(0)
  const [failedVideoKeys, setFailedVideoKeys] = useState<Record<string, true>>({})

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const touchStartXRef = useRef<number | null>(null)
  const touchStartYRef = useRef<number | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)
  const imageElapsedRef = useRef(0)

  const currentStory = stories[activeIndex] ?? null
  const media = currentStory
    ? resolveStoryPlayerMedia(currentStory, failedVideoKeys)
    : null
  const videoUrl = media?.videoUrl ?? null
  const videoKey = media?.videoKey ?? null
  const useVideo = media?.mode === 'video'
  const posterUrl = media?.posterUrl || PLACEHOLDER_JEWELRY_IMAGE

  const goPrev = useCallback(() => {
    setActiveIndex((prev) => stepStoryPlayerIndex(prev, stories.length, 'prev').nextIndex)
    setProgress(0)
    imageElapsedRef.current = 0
  }, [stories.length])

  const goNext = useCallback(() => {
    setActiveIndex((prev) => {
      const step = stepStoryPlayerIndex(prev, stories.length, 'next')
      if (step.shouldClose) {
        onClose()
      }
      return step.nextIndex
    })
    setProgress(0)
    imageElapsedRef.current = 0
  }, [onClose, stories.length])

  const togglePause = useCallback(() => {
    setPaused((prev) => !prev)
  }, [])

  const toggleMute = useCallback(() => {
    setMuted((prev) => !prev)
  }, [])

  // Preserve page scroll position while modal is open and restore cleanly on close
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()
    return () => {
      document.body.style.overflow = prevOverflow
    }
  }, [])

  // Pause automatically when browser tab moves to background
  useEffect(() => {
    if (typeof document === 'undefined') return
    const handleVisibilityChange = () => {
      if (document.hidden) {
        setPaused(true)
        try {
          videoRef.current?.pause()
        } catch {
          // ignore
        }
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [])

  // Keyboard navigation (Escape, ArrowLeft, ArrowRight, Space)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        goPrev()
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        goNext()
      } else if (event.key === ' ') {
        event.preventDefault()
        togglePause()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [goNext, goPrev, onClose, togglePause])

  // Preload adjacent story cover images
  useEffect(() => {
    if (typeof window === 'undefined' || typeof Image === 'undefined') return
    for (const url of getAdjacentStoryPosterUrls(stories, activeIndex)) {
      const img = new Image()
      img.decoding = 'async'
      img.src = url
    }
  }, [activeIndex, stories])

  // Sync HTMLVideoElement play/pause and mute state
  useEffect(() => {
    const video = videoRef.current
    if (!video || !useVideo) return
    video.muted = muted
    if (paused) {
      try {
        video.pause()
      } catch {
        // ignore
      }
    } else {
      const promise = video.play()
      if (promise && typeof promise.catch === 'function') {
        promise.catch(() => {
          // Autoplay restriction: remain on crisp poster or allow tap-to-play
        })
      }
    }
  }, [muted, paused, useVideo, videoKey])

  // Drive timed progress for image-only stories (or when video fell back to image)
  useEffect(() => {
    if (useVideo || paused || !currentStory) return
    let lastTick = Date.now()
    const timer = window.setInterval(() => {
      const now = Date.now()
      imageElapsedRef.current += now - lastTick
      lastTick = now
      const ratio = Math.min(1, imageElapsedRef.current / IMAGE_STORY_DURATION_MS)
      setProgress(ratio)
      if (ratio >= 1) {
        window.clearInterval(timer)
        goNext()
      }
    }, 60)
    return () => {
      window.clearInterval(timer)
    }
  }, [currentStory, goNext, paused, useVideo])

  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0]
    if (!touch) return
    touchStartXRef.current = touch.clientX
    touchStartYRef.current = touch.clientY
  }

  const handleTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const startX = touchStartXRef.current
    const startY = touchStartYRef.current
    touchStartXRef.current = null
    touchStartYRef.current = null
    if (startX === null || startY === null) return
    const touch = event.changedTouches[0]
    if (!touch) return
    const dx = touch.clientX - startX
    const dy = touch.clientY - startY
    if (Math.abs(dx) >= SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) {
        goNext()
      } else {
        goPrev()
      }
    }
  }

  if (!currentStory) return null

  const priceView = resolveLandingProductPriceView(currentStory, {
    staleOver60s,
  })
  const productHref = toSafeInternalHref(
    currentStory.href,
    `/product/${encodeURIComponent(currentStory.handle)}`
  )
  const ctaLabel = currentStory.requires_quote ? '查看定制详情' : '查看商品详情'

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={currentStory.title}
      data-testid="landing-story-modal"
      data-story-index={activeIndex}
      data-story-paused={paused ? 'true' : 'false'}
      data-story-muted={muted ? 'true' : 'false'}
      data-story-media-mode={useVideo ? 'video' : 'image'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B0B0B] text-[#FFFFFF] select-none"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      {/* Desktop previous button */}
      {activeIndex > 0 ? (
        <button
          type="button"
          onClick={goPrev}
          aria-label="上一条"
          data-testid="story-prev-button"
          className="hidden md:inline-flex absolute left-6 top-1/2 -translate-y-1/2 z-30 h-11 w-11 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#161616] text-[#FFFFFF] hover:bg-[#FFFFFF] hover:text-[#0B0B0B] transition-colors cursor-pointer"
        >
          <ChevronLeft className="h-5 w-5" strokeWidth={1.75} />
        </button>
      ) : null}

      {/* Desktop next button */}
      {activeIndex < stories.length - 1 ? (
        <button
          type="button"
          onClick={goNext}
          aria-label="下一条"
          data-testid="story-next-button"
          className="hidden md:inline-flex absolute right-6 top-1/2 -translate-y-1/2 z-30 h-11 w-11 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#161616] text-[#FFFFFF] hover:bg-[#FFFFFF] hover:text-[#0B0B0B] transition-colors cursor-pointer"
        >
          <ChevronRight className="h-5 w-5" strokeWidth={1.75} />
        </button>
      ) : null}

      {/* Centered vertical story frame */}
      <div className="relative flex h-full w-full max-w-[460px] flex-col justify-between bg-[#0B0B0B] md:h-[min(860px,92vh)] md:rounded-xl md:border md:border-[#262626] overflow-hidden">
        {/* Top bar: segmented progress + controls */}
        <div className="relative z-20 px-4 pt-4 pb-3 bg-[#0B0B0B]">
          <div
            data-testid="story-progress-bars"
            className="flex items-center gap-1.5 mb-3"
          >
            {stories.map((story, idx) => {
              const fillPercent =
                idx < activeIndex
                  ? 100
                  : idx === activeIndex
                    ? Math.round(progress * 100)
                    : 0
              return (
                <div
                  key={`${story.id}-${idx}`}
                  className="h-[2.5px] flex-1 overflow-hidden rounded-full bg-[#333333]"
                >
                  <div
                    className="h-full bg-[#FFFFFF] transition-[width] duration-75 ease-linear"
                    style={{ width: `${fillPercent}%` }}
                  />
                </div>
              )
            })}
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="inline-flex items-center rounded-full bg-[#1C1C1C] border border-[#2E2E2E] px-2.5 py-1 text-[11px] font-medium text-[#FFFFFF] tabular-nums shrink-0">
                {activeIndex + 1} / {stories.length}
              </span>
              <span className="truncate text-[13px] font-medium text-[#E5E5E5]">
                {currentStory.title}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={togglePause}
                aria-label={paused ? '继续播放' : '暂停播放'}
                data-testid="story-pause-button"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#161616] text-[#FFFFFF] hover:bg-[#2A2A2A] transition-colors cursor-pointer"
              >
                {paused ? (
                  <Play className="h-4 w-4" strokeWidth={1.75} />
                ) : (
                  <Pause className="h-4 w-4" strokeWidth={1.75} />
                )}
              </button>

              {useVideo ? (
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={muted ? '取消静音' : '静音'}
                  data-testid="story-mute-button"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#161616] text-[#FFFFFF] hover:bg-[#2A2A2A] transition-colors cursor-pointer"
                >
                  {muted ? (
                    <VolumeX className="h-4 w-4" strokeWidth={1.75} />
                  ) : (
                    <Volume2 className="h-4 w-4" strokeWidth={1.75} />
                  )}
                </button>
              ) : null}

              <button
                ref={closeButtonRef}
                type="button"
                onClick={onClose}
                aria-label="关闭播放器"
                data-testid="story-close-button"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#161616] text-[#FFFFFF] hover:bg-[#FFFFFF] hover:text-[#0B0B0B] transition-colors cursor-pointer"
              >
                <X className="h-4 w-4" strokeWidth={1.75} />
              </button>
            </div>
          </div>
        </div>

        {/* Media stage with left / center / right tap zones */}
        <div className="relative flex-1 min-h-0 bg-[#111111] overflow-hidden">
          {useVideo && videoUrl && videoKey ? (
            <video
              key={videoKey}
              ref={videoRef}
              src={videoUrl}
              poster={posterUrl}
              autoPlay
              muted={muted}
              playsInline
              preload="auto"
              data-testid="story-video-element"
              onTimeUpdate={(event) => {
                const el = event.currentTarget
                if (el.duration > 0 && Number.isFinite(el.duration)) {
                  setProgress(Math.min(1, el.currentTime / el.duration))
                }
              }}
              onEnded={goNext}
              onError={() => {
                setFailedVideoKeys((prev) => ({ ...prev, [videoKey]: true }))
                setProgress(0)
                imageElapsedRef.current = 0
              }}
              className="h-full w-full object-cover object-center"
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={`${currentStory.id}:${posterUrl}`}
              src={posterUrl}
              alt={currentStory.title}
              data-testid="story-fallback-image"
              className="h-full w-full object-cover object-center"
            />
          )}

          {/* Tap zones: left 28% prev, center 44% pause/resume, right 28% next */}
          <div className="absolute inset-0 z-10 grid grid-cols-[28%_44%_28%]">
            <button
              type="button"
              onClick={goPrev}
              aria-label="上一条"
              className="h-full w-full bg-transparent border-0 cursor-pointer focus:outline-none"
            />
            <button
              type="button"
              onClick={togglePause}
              aria-label={paused ? '继续播放' : '暂停播放'}
              className="h-full w-full bg-transparent border-0 cursor-pointer focus:outline-none"
            />
            <button
              type="button"
              onClick={goNext}
              aria-label="下一条"
              className="h-full w-full bg-transparent border-0 cursor-pointer focus:outline-none"
            />
          </div>

          {paused ? (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
              <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-[#0B0B0B] border border-[#333333] text-[#FFFFFF]">
                <Play className="h-6 w-6 translate-x-0.5" strokeWidth={1.75} />
              </span>
            </div>
          ) : null}
        </div>

        {/* Bottom linked product card (solid white surface) */}
        <div className="relative z-20 bg-[#0B0B0B] px-4 py-4">
          <div
            data-testid="story-product-card"
            className="flex items-center gap-3.5 rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] p-3 text-[#111111]"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={posterUrl}
              alt={currentStory.title}
              className="h-14 w-14 shrink-0 rounded-lg bg-[#F6F6F6] object-cover object-center"
            />

            <div className="min-w-0 flex-1">
              <p className="m-0 truncate text-[14px] font-semibold text-[#111111]">
                {currentStory.title}
              </p>
              <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-[13px] tabular-nums">
                <span
                  data-testid="story-product-price"
                  className={
                    priceView.kind === 'stale_hidden' ||
                    priceView.kind === 'missing_price'
                      ? 'font-medium text-[#737373]'
                      : 'font-semibold text-[#111111]'
                  }
                >
                  {priceView.primaryLabel}
                </span>
                {priceView.compareAtLabel ? (
                  <span className="text-[12px] line-through text-[#8C8C8C]">
                    {priceView.compareAtLabel}
                  </span>
                ) : null}
              </div>
              {priceView.secondaryLabel ? (
                <p className="m-0 mt-0.5 text-[11px] text-[#595959] tabular-nums">
                  {priceView.secondaryLabel}
                </p>
              ) : null}
            </div>

            {priceView.showCta ? (
              <a
                href={productHref}
                data-testid="story-product-cta"
                onClick={() => onBeforeNavigate?.(currentStory)}
                className="shrink-0 inline-flex items-center justify-center rounded-full bg-[#111111] px-4 py-2 text-[12.5px] font-medium text-[#FFFFFF] no-underline hover:bg-[#2B2B2B] transition-colors"
              >
                {ctaLabel}
              </a>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}
