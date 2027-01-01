'use client'

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type TouchEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { ChevronUp } from 'lucide-react'
import type { HotStoryVideoItem } from '@/content/pages/hot'
import { ContactChannelMenuPanel } from '@/components/storefront/ContactChannelMenuPanel'
import {
  notifyContactMenuOpened,
  subscribeContactMenuOpened,
} from '@/lib/floating-contact-bus'
import { SITE_BRAND_ASSETS } from '@/lib/site-assets'
import { trackOpenContactWidget } from '@/lib/tracking'
import {
  HotChevronLeftIcon,
  HotChevronRightIcon,
  HotCloseIcon,
  HotPauseIcon,
  HotPlayIcon,
  HotVolumeMutedIcon,
  HotVolumeOnIcon,
} from './HotIcons'
import './hot-stories.css'

export interface HotStoryPlayerProps {
  videos: readonly HotStoryVideoItem[]
  activeIndex: number
  onSelect: (index: number) => void
  onClose: () => void
  defaultMuted?: boolean
}

const FALLBACK_SLIDE_DURATION_MS = 4700
const STALL_RECOVERY_DELAY_MS = 3500
const MAX_STALL_RECOVERIES_PER_VIDEO = 2
const STORY_CONTACT_MENU_OWNER = 'hot_story_contact' as const

function releaseStoryVideoElement(video: HTMLVideoElement | null): void {
  if (!video) return
  try {
    video.pause()
  } catch {
    // ignore
  }
  if (video.hasAttribute('src')) {
    video.removeAttribute('src')
    try {
      video.load()
    } catch {
      // ignore
    }
  }
}

export function HotStoryPlayer({
  videos,
  activeIndex,
  onSelect,
  onClose,
  defaultMuted = true,
}: HotStoryPlayerProps) {
  const currentItem = videos[activeIndex] ?? null
  const currentVideoUrl = currentItem?.videoUrl.trim() ?? ''
  const currentPosterUrl = currentItem?.posterUrl.trim() ?? ''
  const hasVideo = currentVideoUrl.length > 0
  const hasPoster = currentPosterUrl.length > 0
  const hasMultipleStories = videos.length > 1
  const contactMenuId = useId()

  const [mounted, setMounted] = useState(false)
  const [paused, setPaused] = useState(false)
  const [contactMenuOpen, setContactMenuOpen] = useState(false)
  const [muted, setMuted] = useState(defaultMuted)
  const [videoReady, setVideoReady] = useState(false)
  const [buffering, setBuffering] = useState(hasVideo)
  const [videoFailed, setVideoFailed] = useState(false)

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const activeBarRef = useRef<HTMLSpanElement | null>(null)
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)
  const effectivePausedRef = useRef(false)
  const bufferingRef = useRef(hasVideo)
  const mutedRef = useRef(defaultMuted)
  const hasVideoRef = useRef(hasVideo)
  const hasMultipleStoriesRef = useRef(hasMultipleStories)
  const contactMenuOpenRef = useRef(false)
  const videoFailedRef = useRef(false)
  const elapsedRef = useRef(0)
  const lastFrameRef = useRef(0)
  const stallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stallRecoveryCountRef = useRef(0)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const contactTriggerRef = useRef<HTMLButtonElement | null>(null)
  const contactAnchorRef = useRef<HTMLDivElement | null>(null)

  const effectivePaused = paused || contactMenuOpen
  effectivePausedRef.current = effectivePaused
  bufferingRef.current = buffering
  mutedRef.current = muted
  hasVideoRef.current = hasVideo
  hasMultipleStoriesRef.current = hasMultipleStories
  contactMenuOpenRef.current = contactMenuOpen
  videoFailedRef.current = videoFailed

  useEffect(() => {
    setMounted(true)
  }, [])

  // Pause any ambient background videos outside the fullscreen Story player
  // so Chromium's per-origin media connection pool on img.3654u.top is 100% free.
  useEffect(() => {
    if (!mounted || typeof document === 'undefined') return
    const pausedExternalVideos: HTMLVideoElement[] = []
    const allVideos = Array.from(document.querySelectorAll('video'))
    for (const el of allVideos) {
      if (el.closest('[data-testid="hot-story-player"]')) continue
      if (!el.paused) {
        try {
          el.pause()
          pausedExternalVideos.push(el)
        } catch {
          // ignore
        }
      }
    }
    return () => {
      for (const el of pausedExternalVideos) {
        if (el.isConnected && !document.hidden) {
          el.play().catch(() => {})
        }
      }
    }
  }, [mounted])

  // Always explicitly release the single <video> media pipeline on player unmount
  useEffect(() => {
    return () => {
      releaseStoryVideoElement(videoRef.current)
    }
  }, [])

  const clearStallTimer = useCallback(() => {
    if (stallTimerRef.current !== null) {
      clearTimeout(stallTimerRef.current)
      stallTimerRef.current = null
    }
  }, [])

  const closeContactMenu = useCallback((restoreFocus = false) => {
    setContactMenuOpen(false)
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        contactTriggerRef.current?.focus({ preventScroll: true })
      })
    }
  }, [])

  const restartCurrentVideo = useCallback(() => {
    elapsedRef.current = 0
    lastFrameRef.current = performance.now()
    activeBarRef.current?.style.setProperty('--hc-progress', '0')
    const el = videoRef.current
    if (el && el.hasAttribute('src') && !videoFailedRef.current) {
      try {
        el.currentTime = 0
        if (!effectivePausedRef.current) {
          el.play().catch(() => {})
        }
      } catch {
        // ignore seek errors
      }
    }
  }, [])

  const advance = useCallback(
    (direction: -1 | 1) => {
      if (!currentItem) {
        onClose()
        return
      }
      clearStallTimer()
      setContactMenuOpen(false)
      const nextIndex = activeIndex + direction
      if (nextIndex >= videos.length) {
        releaseStoryVideoElement(videoRef.current)
        onClose()
        return
      }
      if (nextIndex < 0) {
        restartCurrentVideo()
        return
      }
      onSelect(nextIndex)
    },
    [
      activeIndex,
      clearStallTimer,
      currentItem,
      onClose,
      onSelect,
      restartCurrentVideo,
      videos.length,
    ]
  )

  const advanceRef = useRef(advance)
  advanceRef.current = advance

  const togglePause = useCallback(() => {
    setPaused((prev) => !prev)
  }, [])

  const toggleMute = useCallback(() => {
    setMuted((prev) => !prev)
  }, [])

  const handleToggleContactMenu = useCallback(() => {
    setContactMenuOpen((prev) => {
      const next = !prev
      if (next) {
        notifyContactMenuOpened(STORY_CONTACT_MENU_OWNER)
        trackOpenContactWidget('widget_open')
      }
      return next
    })
  }, [])

  useEffect(() => {
    return subscribeContactMenuOpened(STORY_CONTACT_MENU_OWNER, () => {
      setContactMenuOpen(false)
    })
  }, [])

  // Reuse ONE single <video> element across all 39 videos:
  // releasing the old `src` + calling `load()` synchronously aborts the previous HTTP/2
  // range stream and reuses the single hardware decoder slot without leaking Chromium streams.
  useEffect(() => {
    if (!mounted || !currentItem) return
    clearStallTimer()
    stallRecoveryCountRef.current = 0
    setPaused(false)
    setContactMenuOpen(false)
    setVideoReady(false)
    setBuffering(hasVideo)
    setVideoFailed(false)
    elapsedRef.current = 0
    lastFrameRef.current = performance.now()
    if (activeBarRef.current) {
      activeBarRef.current.style.setProperty(
        '--hc-progress',
        !hasVideo && !hasMultipleStories ? '1' : '0'
      )
    }

    const el = videoRef.current
    if (!hasVideo) {
      releaseStoryVideoElement(el)
      return
    }
    if (!el) return
    try {
      releaseStoryVideoElement(el)
      if (hasPoster) {
        el.poster = currentPosterUrl
      } else {
        el.removeAttribute('poster')
      }
      el.src = currentVideoUrl
      el.muted = mutedRef.current
      el.load()
      const playPromise = el.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err: unknown) => {
          const name =
            typeof err === 'object' && err !== null && 'name' in err
              ? String((err as { name?: unknown }).name)
              : ''
          if (
            name === 'NotAllowedError' &&
            !effectivePausedRef.current &&
            videoRef.current === el
          ) {
            if (!el.muted) {
              el.muted = true
              mutedRef.current = true
              setMuted(true)
              const mutedRetry = el.play()
              if (mutedRetry && typeof mutedRetry.catch === 'function') {
                mutedRetry.catch(() => {
                  if (videoRef.current === el) {
                    setPaused(true)
                  }
                })
              }
              return
            }
            setPaused(true)
          }
        })
      }
    } catch {
      // ignore load errors
    }
  }, [
    activeIndex,
    clearStallTimer,
    currentItem,
    currentPosterUrl,
    currentVideoUrl,
    hasMultipleStories,
    hasPoster,
    hasVideo,
    mounted,
  ])

  useEffect(() => {
    return () => clearStallTimer()
  }, [clearStallTimer])

  // Lock page scroll while player is mounted
  useEffect(() => {
    if (typeof document === 'undefined') return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeBtnRef.current?.focus()
    return () => {
      document.body.style.overflow = prevOverflow
    }
  }, [mounted])

  // Sync mute attribute directly without disturbing playback or reloading <video>
  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    el.muted = muted
  }, [muted])

  // Pause/resume sync when user toggles pause or opens/closes Contact menu
  useEffect(() => {
    const el = videoRef.current
    if (!el || videoFailed || !el.hasAttribute('src')) return
    if (effectivePaused) {
      clearStallTimer()
      if (!el.paused) {
        el.pause()
      }
      return
    }
    if (el.paused) {
      const playPromise = el.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err: unknown) => {
          const name =
            typeof err === 'object' && err !== null && 'name' in err
              ? String((err as { name?: unknown }).name)
              : ''
          if (
            name === 'NotAllowedError' &&
            !effectivePausedRef.current &&
            videoRef.current === el
          ) {
            setPaused(true)
          }
        })
      }
    }
  }, [clearStallTimer, effectivePaused, videoFailed])

  const scheduleStallRecovery = useCallback(() => {
    clearStallTimer()
    if (
      !hasVideoRef.current ||
      effectivePausedRef.current ||
      videoFailedRef.current ||
      stallRecoveryCountRef.current >= MAX_STALL_RECOVERIES_PER_VIDEO
    ) {
      return
    }
    stallTimerRef.current = setTimeout(() => {
      stallTimerRef.current = null
      const el = videoRef.current
      if (
        !el ||
        !hasVideoRef.current ||
        effectivePausedRef.current ||
        videoFailedRef.current ||
        !currentItem ||
        !currentVideoUrl
      ) {
        return
      }
      if (el.readyState >= 3 && !el.paused) {
        setBuffering(false)
        return
      }
      stallRecoveryCountRef.current += 1
      const resumeAt = Number.isFinite(el.currentTime) ? el.currentTime : 0
      try {
        releaseStoryVideoElement(el)
        el.src = currentVideoUrl
        el.muted = mutedRef.current
        el.load()
        if (resumeAt > 0.25) {
          el.currentTime = resumeAt
        }
        el.play().catch(() => {})
      } catch {
        // ignore recovery failure
      }
    }, STALL_RECOVERY_DELAY_MS)
  }, [clearStallTimer, currentItem, currentVideoUrl])

  // Zero-re-render GPU progress bar animation via direct ref CSS variable updates
  useEffect(() => {
    let rafId = 0
    lastFrameRef.current = performance.now()

    const tick = (now: number) => {
      if (!effectivePausedRef.current) {
        const el = videoRef.current
        if (hasVideoRef.current && el && !videoFailedRef.current) {
          if (
            !bufferingRef.current &&
            Number.isFinite(el.duration) &&
            el.duration > 0
          ) {
            const fraction = Math.min(1, Math.max(0, el.currentTime / el.duration))
            activeBarRef.current?.style.setProperty(
              '--hc-progress',
              fraction.toFixed(4)
            )
          }
        } else if (!hasVideoRef.current && !hasMultipleStoriesRef.current) {
          activeBarRef.current?.style.setProperty('--hc-progress', '1')
        } else {
          elapsedRef.current += Math.max(
            0,
            Math.min(180, now - lastFrameRef.current)
          )
          const fraction = Math.min(
            1,
            Math.max(0, elapsedRef.current / FALLBACK_SLIDE_DURATION_MS)
          )
          activeBarRef.current?.style.setProperty(
            '--hc-progress',
            fraction.toFixed(4)
          )
          if (fraction >= 1) {
            advanceRef.current(1)
            return
          }
        }
      }
      lastFrameRef.current = now
      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [activeIndex])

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
    return () =>
      document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (contactMenuOpenRef.current) {
          closeContactMenu(true)
        } else {
          clearStallTimer()
          releaseStoryVideoElement(videoRef.current)
          onClose()
        }
        return
      }
      if (contactMenuOpenRef.current) {
        return
      }
      if (event.key === 'ArrowRight') {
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
  }, [advance, clearStallTimer, closeContactMenu, onClose, togglePause])

  // Preload adjacent WebP posters (tiny ~40KB images, zero media stream pool impact)
  useEffect(() => {
    if (!currentItem || typeof Image === 'undefined') return
    const neighbors = [videos[activeIndex + 1], videos[activeIndex - 1]]
    for (const neighbor of neighbors) {
      if (neighbor?.posterUrl) {
        const img = new Image()
        img.src = neighbor.posterUrl
      }
    }
  }, [activeIndex, currentItem, videos])

  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (contactMenuOpenRef.current) return
    const t = event.touches[0]
    if (!t) return
    touchStartRef.current = { x: t.clientX, y: t.clientY }
  }

  const handleTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    if (contactMenuOpenRef.current) {
      touchStartRef.current = null
      return
    }
    const start = touchStartRef.current
    touchStartRef.current = null
    const t = event.changedTouches[0]
    if (!start || !t) return
    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) {
        advance(1)
      } else {
        advance(-1)
      }
    } else if (dy > 90 && Math.abs(dx) < dy) {
      clearStallTimer()
      releaseStoryVideoElement(videoRef.current)
      onClose()
    }
  }

  if (!mounted || !currentItem || typeof document === 'undefined') {
    return null
  }

  return createPortal(
    <div
      className="hc-overlay-root hc-player"
      role="dialog"
      aria-modal="true"
      aria-label="Video player"
      data-testid="hot-story-player"
      data-video-id={currentItem.id}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          if (contactMenuOpen) {
            closeContactMenu(true)
          } else {
            clearStallTimer()
            releaseStoryVideoElement(videoRef.current)
            onClose()
          }
        }
      }}
    >
      <div
        className="hc-stage"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        <div className="hc-motion">
          {hasPoster ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              className="hc-motion-poster"
              src={currentPosterUrl}
              alt={currentItem.name || 'Custom fine jewelry'}
              data-testid="hot-story-poster-img"
            />
          ) : null}
          {hasVideo ? (
            <video
              ref={videoRef}
              className="hc-motion-video"
              playsInline
              muted={muted}
              preload="auto"
              data-testid="hot-story-video"
              style={{ opacity: !videoFailed && videoReady ? 1 : 0 }}
              onLoadedData={() => {
                setVideoReady(true)
              }}
              onCanPlay={() => {
                clearStallTimer()
                setVideoReady(true)
                setBuffering(false)
                const el = videoRef.current
                if (el && el.paused && !effectivePausedRef.current) {
                  el.play().catch(() => {})
                }
              }}
              onPlaying={() => {
                clearStallTimer()
                setVideoReady(true)
                setBuffering(false)
              }}
              onTimeUpdate={() => {
                const el = videoRef.current
                if (el && el.readyState >= 3 && bufferingRef.current) {
                  clearStallTimer()
                  setBuffering(false)
                }
              }}
              onWaiting={() => {
                if (!effectivePausedRef.current) {
                  setBuffering(true)
                  scheduleStallRecovery()
                }
              }}
              onStalled={() => {
                if (!effectivePausedRef.current) {
                  setBuffering(true)
                  scheduleStallRecovery()
                }
              }}
              onEnded={() => {
                clearStallTimer()
                advanceRef.current(1)
              }}
              onError={() => {
                const el = videoRef.current
                if (!el || !el.hasAttribute('src') || el.error === null) return
                clearStallTimer()
                setBuffering(false)
                setVideoFailed(true)
                elapsedRef.current = 0
                setPaused(false)
              }}
            />
          ) : null}

          {hasVideo && buffering && !effectivePaused && !videoFailed ? (
            <div
              className="hc-buffering-indicator"
              role="status"
              aria-label="Loading video"
              data-testid="hot-story-buffering"
            >
              <span className="hc-buffering-spinner" aria-hidden="true" />
            </div>
          ) : null}
        </div>

        <div
          className="hc-bars"
          aria-hidden="true"
          data-testid="hot-story-progress-bars"
        >
          <i>
            <span ref={activeBarRef} />
          </i>
        </div>

        <div className="hc-player-top">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className="hc-player-avatar"
            src={SITE_BRAND_ASSETS.appleTouchIcon}
            alt="365D4U"
          />
          <b data-testid="hot-story-player-title">{currentItem.name}</b>
          <div className="hc-player-controls">
            {hasVideo ? (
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
            ) : null}
            {hasVideo || hasMultipleStories ? (
              <button
                type="button"
                className="hc-icon"
                aria-label={effectivePaused ? 'Play' : 'Pause'}
                data-testid="hot-story-pause-toggle"
                onClick={() => {
                  if (contactMenuOpen) {
                    closeContactMenu(false)
                    setPaused(false)
                  } else {
                    togglePause()
                  }
                }}
              >
                {effectivePaused ? (
                  <HotPlayIcon className="hc-icon-svg" />
                ) : (
                  <HotPauseIcon className="hc-icon-svg" />
                )}
              </button>
            ) : null}
            <button
              ref={closeBtnRef}
              type="button"
              className="hc-icon"
              aria-label="Close video"
              data-testid="hot-story-close"
              onClick={() => {
                clearStallTimer()
                releaseStoryVideoElement(videoRef.current)
                setContactMenuOpen(false)
                onClose()
              }}
            >
              <HotCloseIcon className="hc-icon-svg" />
            </button>
          </div>
        </div>

        {hasMultipleStories ? (
          <>
            <button
              type="button"
              className="hc-tap hc-tap-prev"
              aria-label="Previous video"
              onClick={() => {
                if (contactMenuOpen) closeContactMenu(true)
                else advance(-1)
              }}
            />
            <button
              type="button"
              className="hc-tap hc-tap-next"
              aria-label="Next video"
              onClick={() => {
                if (contactMenuOpen) closeContactMenu(true)
                else advance(1)
              }}
            />
          </>
        ) : null}

        {contactMenuOpen ? (
          <div
            className="hc-story-contact-dismiss"
            aria-hidden="true"
            onClick={(event) => {
              event.stopPropagation()
              closeContactMenu(true)
            }}
          />
        ) : null}

        <div
          ref={contactAnchorRef}
          className="hc-player-bottom"
          onClick={(event) => event.stopPropagation()}
          onTouchStart={(event) => event.stopPropagation()}
          onTouchEnd={(event) => event.stopPropagation()}
        >
          <span className="hc-story-label">Design concept</span>

          <div className="hc-story-contact-anchor">
            {contactMenuOpen ? (
              <div className="hc-story-contact-popover">
                <ContactChannelMenuPanel
                  id={contactMenuId}
                  pageType="high_custom_story_player"
                  trackingPlacement="high_custom_story_player"
                  testIdPrefix="story-contact"
                  placement="top"
                  onChannelSelect={() => closeContactMenu(false)}
                  onMoreOptionsClick={() =>
                    trackOpenContactWidget('more_options')
                  }
                  onNavigateLinkClick={() => {
                    clearStallTimer()
                    releaseStoryVideoElement(videoRef.current)
                    setContactMenuOpen(false)
                    onClose()
                  }}
                  className="hc-story-contact-panel"
                />
              </div>
            ) : null}

            <button
              ref={contactTriggerRef}
              type="button"
              className="hc-cta hc-story-cta"
              aria-expanded={contactMenuOpen}
              aria-haspopup="dialog"
              aria-controls={contactMenuOpen ? contactMenuId : undefined}
              data-testid="hot-story-contact-trigger"
              onClick={handleToggleContactMenu}
            >
              <span>Message Us</span>
              <ChevronUp
                aria-hidden="true"
                className={`h-4 w-4 shrink-0 transition-transform duration-200 ${
                  contactMenuOpen ? 'rotate-180' : 'rotate-0'
                }`}
                strokeWidth={2.2}
              />
            </button>
          </div>
        </div>
      </div>

      {hasMultipleStories ? (
        <>
          <button
            type="button"
            className="hc-player-arrow hc-circle hc-pa-prev"
            aria-label="Previous video"
            data-testid="hot-story-prev-arrow"
            onClick={() => {
              clearStallTimer()
              setContactMenuOpen(false)
              onSelect((activeIndex - 1 + videos.length) % videos.length)
            }}
          >
            <HotChevronLeftIcon className="hc-icon-svg" />
          </button>
          <button
            type="button"
            className="hc-player-arrow hc-circle hc-pa-next"
            aria-label="Next video"
            data-testid="hot-story-next-arrow"
            onClick={() => {
              advance(1)
            }}
          >
            <HotChevronRightIcon className="hc-icon-svg" />
          </button>
        </>
      ) : null}
    </div>,
    document.body
  )
}
