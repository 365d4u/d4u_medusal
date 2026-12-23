'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type TouchEvent,
} from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import {
  resolveStorySlideCta,
  type HotStoryCollection,
  type HotStoryVideoItem,
} from '@/content/pages/hot'
import { SITE_BRAND_ASSETS } from '@/lib/site-assets'
import {
  HotChevronLeftIcon,
  HotChevronRightIcon,
  HotCloseIcon,
  HotOutIcon,
  HotPauseIcon,
  HotPlayIcon,
  HotVolumeMutedIcon,
  HotVolumeOnIcon,
} from './HotIcons'

export interface HotStoryPlayerProps {
  stories: readonly HotStoryCollection[]
  byId: Readonly<Record<string, HotStoryVideoItem>>
  storyIndex: number
  slideIndex: number
  onSelect: (storyIndex: number, slideIndex: number) => void
  onClose: () => void
}

const FALLBACK_SLIDE_DURATION_MS = 4700

export function HotStoryPlayer({
  stories,
  byId,
  storyIndex,
  slideIndex,
  onSelect,
  onClose,
}: HotStoryPlayerProps) {
  const story = stories[storyIndex] ?? null
  const currentId = story?.slides[slideIndex] ?? null
  const currentItem = currentId ? byId[currentId] ?? null : null

  const [mounted, setMounted] = useState(false)
  const [paused, setPaused] = useState(false)
  const [muted, setMuted] = useState(true)
  const [progress, setProgress] = useState(0)
  const [videoReady, setVideoReady] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)
  const pausedRef = useRef(false)
  const videoFailedRef = useRef(false)
  const elapsedRef = useRef(0)
  const lastFrameRef = useRef(0)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)

  pausedRef.current = paused
  videoFailedRef.current = videoFailed

  useEffect(() => {
    setMounted(true)
  }, [])

  const advance = useCallback(
    (direction: -1 | 1) => {
      if (!story) {
        onClose()
        return
      }
      const nextSlide = slideIndex + direction
      if (nextSlide >= story.slides.length) {
        if (storyIndex + 1 >= stories.length) {
          onClose()
        } else {
          onSelect(storyIndex + 1, 0)
        }
        return
      }
      if (nextSlide < 0) {
        if (storyIndex === 0) {
          onSelect(0, 0)
        } else {
          const prevStory = stories[storyIndex - 1]
          onSelect(
            storyIndex - 1,
            prevStory ? Math.max(0, prevStory.slides.length - 1) : 0
          )
        }
        return
      }
      onSelect(storyIndex, nextSlide)
    },
    [onClose, onSelect, slideIndex, stories, story, storyIndex]
  )

  const togglePause = useCallback(() => {
    setPaused((prev) => !prev)
  }, [])

  const toggleMute = useCallback(() => {
    setMuted((prev) => !prev)
  }, [])

  useEffect(() => {
    setPaused(false)
    setProgress(0)
    setVideoReady(false)
    setVideoFailed(false)
    elapsedRef.current = 0
    lastFrameRef.current = performance.now()
  }, [storyIndex, slideIndex])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeBtnRef.current?.focus()
    return () => {
      document.body.style.overflow = prevOverflow
    }
  }, [mounted])

  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    el.muted = muted
  }, [muted, storyIndex, slideIndex, mounted])

  useEffect(() => {
    const el = videoRef.current
    if (!el || videoFailed) return
    if (paused) {
      el.pause()
      return
    }
    const playPromise = el.play()
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        if (!pausedRef.current && videoRef.current === el) {
          setPaused(true)
        }
      })
    }
  }, [paused, storyIndex, slideIndex, videoFailed, mounted])

  useEffect(() => {
    let rafId = 0
    lastFrameRef.current = performance.now()

    const tick = (now: number) => {
      if (!pausedRef.current) {
        const el = videoRef.current
        if (el && !videoFailedRef.current) {
          const fraction =
            Number.isFinite(el.duration) && el.duration > 0
              ? el.currentTime / el.duration
              : 0
          setProgress(Math.min(100, Math.max(0, fraction * 100)))
        } else {
          elapsedRef.current += Math.max(0, Math.min(180, now - lastFrameRef.current))
          const fraction = elapsedRef.current / FALLBACK_SLIDE_DURATION_MS
          setProgress(Math.min(100, Math.max(0, fraction * 100)))
          if (fraction >= 1) {
            advance(1)
            return
          }
        }
      }
      lastFrameRef.current = now
      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [advance, storyIndex, slideIndex])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const handleVisibility = () => {
      if (document.hidden) {
        setPaused(true)
        try {
          videoRef.current?.pause()
        } catch {
          // ignore
        }
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        advance(1)
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        advance(-1)
      } else if (event.code === 'Space') {
        event.preventDefault()
        togglePause()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [advance, onClose, togglePause])

  useEffect(() => {
    if (!story || typeof Image === 'undefined') return
    const neighborIds: string[] = []
    if (slideIndex + 1 < story.slides.length) {
      neighborIds.push(story.slides[slideIndex + 1]!)
    } else if (storyIndex + 1 < stories.length) {
      const nextFirst = stories[storyIndex + 1]?.slides[0]
      if (nextFirst) neighborIds.push(nextFirst)
    }
    if (slideIndex - 1 >= 0) {
      neighborIds.push(story.slides[slideIndex - 1]!)
    }
    for (const id of neighborIds) {
      const poster = byId[id]?.posterUrl
      if (poster) {
        const img = new Image()
        img.src = poster
      }
    }
  }, [byId, slideIndex, stories, story, storyIndex])

  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    const t = event.touches[0]
    if (!t) return
    touchStartRef.current = { x: t.clientX, y: t.clientY }
  }

  const handleTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current
    touchStartRef.current = null
    const t = event.changedTouches[0]
    if (!start || !t) return
    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) {
        if (storyIndex + 1 >= stories.length) onClose()
        else onSelect(storyIndex + 1, 0)
      } else {
        onSelect(Math.max(0, storyIndex - 1), 0)
      }
    } else if (dy > 90 && Math.abs(dx) < dy) {
      onClose()
    }
  }

  if (!mounted || !story || !currentItem || typeof document === 'undefined') {
    return null
  }

  const cta = resolveStorySlideCta(story)

  return createPortal(
    <div
      className="hc-overlay-root hc-player"
      role="dialog"
      aria-modal="true"
      aria-label="Story viewer"
      data-testid="hot-story-player"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        className="hc-stage"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        <div className="hc-motion">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className="hc-motion-poster"
            src={currentItem.posterUrl}
            alt={currentItem.name}
          />
          {!videoFailed ? (
            <video
              key={`${story.id}:${currentItem.id}`}
              ref={videoRef}
              className="hc-motion-video"
              src={currentItem.videoUrl}
              poster={currentItem.posterUrl}
              playsInline
              autoPlay
              muted={muted}
              preload="auto"
              style={{ opacity: videoReady ? 1 : 0 }}
              onLoadedData={() => setVideoReady(true)}
              onCanPlay={() => setVideoReady(true)}
              onPlaying={() => setVideoReady(true)}
              onEnded={() => advance(1)}
              onError={() => {
                setVideoFailed(true)
                elapsedRef.current = 0
                setPaused(false)
              }}
            />
          ) : null}
        </div>

        <div className="hc-bars" aria-hidden="true">
          {story.slides.map((id, idx) => {
            const widthPct =
              idx < slideIndex ? 100 : idx === slideIndex ? progress : 0
            return (
              <i key={`${story.id}-${id}-${idx}`}>
                <span style={{ width: `${widthPct}%` }} />
              </i>
            )
          })}
        </div>

        <div className="hc-player-top">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className="hc-player-avatar"
            src={SITE_BRAND_ASSETS.appleTouchIcon}
            alt="365D4U"
          />
          <b>{story.title}</b>
          <div className="hc-player-controls">
            <button
              type="button"
              className="hc-icon"
              aria-label={muted ? 'Unmute video' : 'Mute video'}
              aria-pressed={!muted}
              data-testid="hot-story-mute-toggle"
              onClick={toggleMute}
            >
              {muted ? (
                <HotVolumeMutedIcon className="hc-icon-svg" />
              ) : (
                <HotVolumeOnIcon className="hc-icon-svg" />
              )}
            </button>
            <button
              type="button"
              className="hc-icon"
              aria-label={paused ? 'Play' : 'Pause'}
              data-testid="hot-story-pause-toggle"
              onClick={togglePause}
            >
              {paused ? (
                <HotPlayIcon className="hc-icon-svg" />
              ) : (
                <HotPauseIcon className="hc-icon-svg" />
              )}
            </button>
            <button
              ref={closeBtnRef}
              type="button"
              className="hc-icon"
              aria-label="Close story"
              data-testid="hot-story-close"
              onClick={onClose}
            >
              <HotCloseIcon className="hc-icon-svg" />
            </button>
          </div>
        </div>

        <button
          type="button"
          className="hc-tap hc-tap-prev"
          aria-label="Previous slide"
          onClick={() => advance(-1)}
        />
        <button
          type="button"
          className="hc-tap hc-tap-next"
          aria-label="Next slide"
          onClick={() => advance(1)}
        />

        <div className="hc-player-bottom">
          <span className="hc-story-label">
            365D4U Studio &nbsp;·&nbsp; {currentItem.durationText}
          </span>
          <Link
            href={cta.href}
            prefetch={false}
            className="hc-cta hc-story-cta"
            onClick={onClose}
          >
            {cta.label}
            <HotOutIcon className="hc-icon-svg" />
          </Link>
        </div>
      </div>

      <button
        type="button"
        className="hc-player-arrow hc-circle hc-pa-prev"
        aria-label="Previous story"
        onClick={() =>
          onSelect((storyIndex - 1 + stories.length) % stories.length, 0)
        }
      >
        <HotChevronLeftIcon className="hc-icon-svg" />
      </button>
      <button
        type="button"
        className="hc-player-arrow hc-circle hc-pa-next"
        aria-label="Next story"
        onClick={() => {
          if (storyIndex + 1 >= stories.length) onClose()
          else onSelect(storyIndex + 1, 0)
        }}
      >
        <HotChevronRightIcon className="hc-icon-svg" />
      </button>
    </div>,
    document.body
  )
}
