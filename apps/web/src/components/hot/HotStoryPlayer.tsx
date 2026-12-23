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
import type {
  HotStoryCollection,
  HotStoryVideoItem,
} from '@/content/pages/hot'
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

export interface HotStoryPlayerProps {
  stories: readonly HotStoryCollection[]
  byId: Readonly<Record<string, HotStoryVideoItem>>
  storyIndex: number
  slideIndex: number
  onSelect: (storyIndex: number, slideIndex: number) => void
  onClose: () => void
}

const FALLBACK_SLIDE_DURATION_MS = 4700
const STALL_RECOVERY_DELAY_MS = 3500
const MAX_STALL_RECOVERIES_PER_SLIDE = 2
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
  const contactMenuId = useId()

  const [mounted, setMounted] = useState(false)
  const [paused, setPaused] = useState(false)
  const [contactMenuOpen, setContactMenuOpen] = useState(false)
  const [muted, setMuted] = useState(true)
  const [videoReady, setVideoReady] = useState(false)
  const [buffering, setBuffering] = useState(true)
  const [videoFailed, setVideoFailed] = useState(false)

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const activeBarRef = useRef<HTMLSpanElement | null>(null)
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)
  const effectivePausedRef = useRef(false)
  const bufferingRef = useRef(true)
  const mutedRef = useRef(true)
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
  contactMenuOpenRef.current = contactMenuOpen
  videoFailedRef.current = videoFailed

  useEffect(() => {
    setMounted(true)
  }, [])

  // Pause & release any ambient background videos outside the fullscreen Story player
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

  const advance = useCallback(
    (direction: -1 | 1) => {
      if (!story) {
        onClose()
        return
      }
      clearStallTimer()
      setContactMenuOpen(false)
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
    [clearStallTimer, onClose, onSelect, slideIndex, stories, story, storyIndex]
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

  // Reuse ONE single <video> element across all slides and stories:
  // swapping `src` + calling `load()` synchronously aborts the previous HTTP/2 range
  // stream and reuses the single hardware decoder slot without leaking Chromium streams.
  useEffect(() => {
    if (!mounted || !currentItem) return
    clearStallTimer()
    stallRecoveryCountRef.current = 0
    setPaused(false)
    setContactMenuOpen(false)
    setVideoReady(false)
    setBuffering(true)
    setVideoFailed(false)
    elapsedRef.current = 0
    lastFrameRef.current = performance.now()
    if (activeBarRef.current) {
      activeBarRef.current.style.setProperty('--hc-progress', '0')
    }

    const el = videoRef.current
    if (!el) return
    try {
      el.pause()
      el.poster = currentItem.posterUrl
      el.src = currentItem.videoUrl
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
            setPaused(true)
          }
        })
      }
    } catch {
      // ignore load errors
    }
  }, [clearStallTimer, currentItem, mounted, storyIndex, slideIndex])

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
      effectivePausedRef.current ||
      videoFailedRef.current ||
      stallRecoveryCountRef.current >= MAX_STALL_RECOVERIES_PER_SLIDE
    ) {
      return
    }
    stallTimerRef.current = setTimeout(() => {
      stallTimerRef.current = null
      const el = videoRef.current
      if (!el || effectivePausedRef.current || videoFailedRef.current || !currentItem) {
        return
      }
      if (el.readyState >= 3 && !el.paused) {
        setBuffering(false)
        return
      }
      stallRecoveryCountRef.current += 1
      const resumeAt = Number.isFinite(el.currentTime) ? el.currentTime : 0
      try {
        el.pause()
        el.src = currentItem.videoUrl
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
  }, [clearStallTimer, currentItem])

  // Zero-re-render GPU progress bar animation via direct ref CSS variable updates
  useEffect(() => {
    let rafId = 0
    lastFrameRef.current = performance.now()

    const tick = (now: number) => {
      if (!effectivePausedRef.current) {
        const el = videoRef.current
        if (el && !videoFailedRef.current) {
          if (!bufferingRef.current && Number.isFinite(el.duration) && el.duration > 0) {
            const fraction = Math.min(1, Math.max(0, el.currentTime / el.duration))
            activeBarRef.current?.style.setProperty('--hc-progress', fraction.toFixed(4))
          }
        } else {
          elapsedRef.current += Math.max(0, Math.min(180, now - lastFrameRef.current))
          const fraction = Math.min(1, Math.max(0, elapsedRef.current / FALLBACK_SLIDE_DURATION_MS))
          activeBarRef.current?.style.setProperty('--hc-progress', fraction.toFixed(4))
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
  }, [storyIndex, slideIndex])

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
        if (contactMenuOpenRef.current) {
          closeContactMenu(true)
        } else {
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
  }, [advance, closeContactMenu, onClose, togglePause])

  // Preload adjacent slide WebP posters (tiny ~40KB images, zero media stream pool impact)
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

  return createPortal(
    <div
      className="hc-overlay-root hc-player"
      role="dialog"
      aria-modal="true"
      aria-label="Story viewer"
      data-testid="hot-story-player"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          if (contactMenuOpen) {
            closeContactMenu(true)
          } else {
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
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className="hc-motion-poster"
            src={currentItem.posterUrl}
            alt={currentItem.name}
          />
          <video
            ref={videoRef}
            className="hc-motion-video"
            playsInline
            muted={muted}
            preload="auto"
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
              if (!el || !el.hasAttribute('src')) return
              clearStallTimer()
              setBuffering(false)
              setVideoFailed(true)
              elapsedRef.current = 0
              setPaused(false)
            }}
          />

          {buffering && !effectivePaused && !videoFailed ? (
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

        <div className="hc-bars" aria-hidden="true">
          {story.slides.map((id, idx) => {
            const isPast = idx < slideIndex
            const isActive = idx === slideIndex
            return (
              <i key={`${story.id}-${id}-${idx}`}>
                <span
                  ref={isActive ? activeBarRef : undefined}
                  style={
                    isActive
                      ? undefined
                      : { transform: `scaleX(${isPast ? 1 : 0})` }
                  }
                />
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
            <button
              ref={closeBtnRef}
              type="button"
              className="hc-icon"
              aria-label="Close story"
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

        <button
          type="button"
          className="hc-tap hc-tap-prev"
          aria-label="Previous slide"
          onClick={() => {
            if (contactMenuOpen) closeContactMenu(true)
            else advance(-1)
          }}
        />
        <button
          type="button"
          className="hc-tap hc-tap-next"
          aria-label="Next slide"
          onClick={() => {
            if (contactMenuOpen) closeContactMenu(true)
            else advance(1)
          }}
        />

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
              <span>Contact us</span>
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

      <button
        type="button"
        className="hc-player-arrow hc-circle hc-pa-prev"
        aria-label="Previous story"
        onClick={() => {
          clearStallTimer()
          setContactMenuOpen(false)
          onSelect((storyIndex - 1 + stories.length) % stories.length, 0)
        }}
      >
        <HotChevronLeftIcon className="hc-icon-svg" />
      </button>
      <button
        type="button"
        className="hc-player-arrow hc-circle hc-pa-next"
        aria-label="Next story"
        onClick={() => {
          clearStallTimer()
          setContactMenuOpen(false)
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
