'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

interface NavigatorConnectionLike {
  saveData?: boolean
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
}

export interface ViewportMediaPreferences {
  /** `null` before client hydration so SSR never mounts breakpoint-mismatched `<video>` tags. */
  isDesktop: boolean | null
  prefersReducedMotion: boolean
  saveData: boolean
  pageHidden: boolean
}

function readSaveData(): boolean {
  if (typeof navigator === 'undefined') return false
  const conn = (navigator as Navigator & { connection?: NavigatorConnectionLike })
    .connection
  return conn?.saveData === true
}

/**
 * Shared client-side viewport & data-saver media preference hook for homepage
 * ambient videos:
 * - Tracks Tailwind `md` breakpoint (`min-width: 768px`) with live resize/orientation updates
 * - Respects `prefers-reduced-motion: reduce`
 * - Respects `navigator.connection?.saveData`
 * - Tracks `document.hidden` to pause ambient videos in background tabs
 */
export function useViewportMediaPreferences(): ViewportMediaPreferences {
  const [state, setState] = useState<ViewportMediaPreferences>({
    isDesktop: null,
    prefersReducedMotion: false,
    saveData: false,
    pageHidden: false,
  })

  useEffect(() => {
    if (typeof window === 'undefined') return

    const desktopMql =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(min-width: 768px)')
        : null
    const motionMql =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null
    const conn = (navigator as Navigator & { connection?: NavigatorConnectionLike })
      .connection

    const sync = () => {
      setState({
        isDesktop: desktopMql ? desktopMql.matches : window.innerWidth >= 768,
        prefersReducedMotion: motionMql ? motionMql.matches : false,
        saveData: readSaveData(),
        pageHidden: typeof document !== 'undefined' ? document.hidden : false,
      })
    }

    sync()

    desktopMql?.addEventListener?.('change', sync)
    motionMql?.addEventListener?.('change', sync)
    conn?.addEventListener?.('change', sync)
    document.addEventListener('visibilitychange', sync)

    return () => {
      desktopMql?.removeEventListener?.('change', sync)
      motionMql?.removeEventListener?.('change', sync)
      conn?.removeEventListener?.('change', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])

  return state
}

function hasDecodedVideoFrame(video: HTMLVideoElement | null): boolean {
  return Boolean(
    video &&
      video.hasAttribute('src') &&
      video.readyState >= 2 &&
      video.videoWidth > 0
  )
}

function releaseVideoSrc(video: HTMLVideoElement | null): void {
  if (!video) return
  try {
    video.pause()
  } catch {
    // Ignore pause errors on detached elements
  }
  if (video.hasAttribute('src')) {
    video.removeAttribute('src')
    try {
      video.load()
    } catch {
      // Ignore load errors on detached elements
    }
  }
}

export interface LazyAmbientVideoProps {
  src: string | null
  poster?: string
  /** Optional external gate (e.g. active carousel slide). Defaults to `true`. */
  active?: boolean
  /** IntersectionObserver rootMargin before attaching `src`. Defaults to `250px 0px`. */
  rootMargin?: string
  /** Allows clicking the video to manually toggle play/pause (even under reduced-motion/saveData). */
  allowClickToggle?: boolean
  className?: string
  onError?: () => void
  /** Pre-read preferences from parent to avoid duplicate matchMedia listeners. */
  preferences?: ViewportMediaPreferences
}

/**
 * Off-screen lazy ambient `<video>` player:
 * - Leaves the lazy image underlay in place until the video approaches the viewport
 * - Uses `IntersectionObserver` (`rootMargin: '250px 0px'`) to attach `src` only near viewport
 * - Gates `<video>` opacity strictly behind decoded frame readiness (`readyState >= 2 && videoWidth > 0`)
 *   so underlying `<picture>` / `<SafeMediaImage>` posters stay visible across WebKit/Gecko/Blink
 * - Pauses cleanly when scrolled off-screen or when the browser tab is hidden
 * - Respects `prefers-reduced-motion` and `navigator.connection?.saveData`
 */
export function LazyAmbientVideo({
  src,
  poster,
  active = true,
  rootMargin = '250px 0px',
  allowClickToggle = false,
  className,
  onError,
  preferences,
}: LazyAmbientVideoProps) {
  const ownPrefs = useViewportMediaPreferences()
  const prefs = preferences ?? ownPrefs

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [isNearViewport, setIsNearViewport] = useState(false)
  const [userPaused, setUserPaused] = useState(false)
  const [userRequestedPlay, setUserRequestedPlay] = useState(false)
  const [hasFailed, setHasFailed] = useState(false)
  const [readySrc, setReadySrc] = useState<string | null>(null)

  useEffect(() => {
    setHasFailed(false)
    setReadySrc(null)
  }, [src])

  useEffect(() => {
    const el = videoRef.current
    if (!el) return

    if (typeof IntersectionObserver === 'undefined') {
      setIsNearViewport(true)
      return
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setIsNearViewport(entry.isIntersecting)
        }
      },
      { rootMargin, threshold: 0 }
    )
    observer.observe(el)

    return () => {
      observer.disconnect()
    }
  }, [rootMargin])

  const autoplayAllowed = !prefs.prefersReducedMotion && !prefs.saveData
  const shouldAttachSrc = Boolean(
    src &&
      !hasFailed &&
      active &&
      (userRequestedPlay || (isNearViewport && autoplayAllowed))
  )
  const shouldPlay =
    shouldAttachSrc && !prefs.pageHidden && !userPaused && (isNearViewport || userRequestedPlay)
  const isFrameReady = Boolean(src && active && !hasFailed && readySrc === src)

  const markFrameReadyIfDecoded = useCallback(
    (video: HTMLVideoElement | null) => {
      if (!src || !hasDecodedVideoFrame(video)) return
      setReadySrc((prev) => (prev === src ? prev : src))
    },
    [src]
  )

  const clearFrameReady = useCallback(() => {
    setReadySrc(null)
  }, [])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    if (!shouldAttachSrc || !src) {
      if (!active || hasFailed) {
        setReadySrc(null)
        releaseVideoSrc(video)
      } else {
        try {
          video.pause()
        } catch {
          // Ignore
        }
        if (!hasDecodedVideoFrame(video)) {
          setReadySrc(null)
        }
      }
      return
    }

    video.muted = true
    video.loop = true
    video.playsInline = true

    if (video.getAttribute('src') !== src) {
      setReadySrc(null)
      video.setAttribute('src', src)
    }

    if (shouldPlay) {
      if (hasDecodedVideoFrame(video)) {
        setReadySrc((prev) => (prev === src ? prev : src))
      }
      const playPromise = video.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Autoplay may be blocked; poster remains visible without error
          if (!hasDecodedVideoFrame(videoRef.current)) {
            setReadySrc(null)
          }
        })
      }
    } else {
      try {
        video.pause()
      } catch {
        // Ignore
      }
      if (!hasDecodedVideoFrame(video)) {
        setReadySrc(null)
      }
    }
  }, [shouldAttachSrc, shouldPlay, src, active, hasFailed])

  useEffect(() => {
    return () => {
      releaseVideoSrc(videoRef.current)
    }
  }, [])

  const safeClassName = (className ?? '')
    .replace(/\bbackface-hidden\b/g, '')
    .trim()

  return (
    <video
      ref={videoRef}
      poster={shouldAttachSrc ? poster : undefined}
      muted
      loop
      playsInline
      preload="none"
      data-lazy-ambient-video="true"
      data-lazy-video-active={shouldAttachSrc ? 'true' : 'false'}
      data-lazy-video-ready={isFrameReady ? 'true' : 'false'}
      onLoadedData={(event) => {
        markFrameReadyIfDecoded(event.currentTarget)
      }}
      onPlaying={(event) => {
        markFrameReadyIfDecoded(event.currentTarget)
      }}
      onPause={(event) => {
        if (!hasDecodedVideoFrame(event.currentTarget)) {
          clearFrameReady()
        }
      }}
      onWaiting={(event) => {
        if (!hasDecodedVideoFrame(event.currentTarget)) {
          clearFrameReady()
        }
      }}
      onStalled={(event) => {
        if (!hasDecodedVideoFrame(event.currentTarget)) {
          clearFrameReady()
        }
      }}
      onAbort={() => {
        clearFrameReady()
      }}
      onEmptied={() => {
        clearFrameReady()
      }}
      onClick={
        allowClickToggle
          ? (e) => {
              const vid = e.currentTarget
              if (!src || hasFailed) return
              if (!vid.hasAttribute('src')) {
                setUserRequestedPlay(true)
                setUserPaused(false)
                vid.setAttribute('src', src)
                vid.play().catch(() => {
                  if (!hasDecodedVideoFrame(vid)) {
                    clearFrameReady()
                  }
                })
                return
              }
              if (vid.paused) {
                setUserRequestedPlay(true)
                setUserPaused(false)
                vid.play().catch(() => {
                  if (!hasDecodedVideoFrame(vid)) {
                    clearFrameReady()
                  }
                })
              } else {
                setUserPaused(true)
                vid.pause()
                if (!hasDecodedVideoFrame(vid)) {
                  clearFrameReady()
                }
              }
            }
          : undefined
      }
      onError={(event) => {
        const video = event.currentTarget
        clearFrameReady()
        if (!video.hasAttribute('src') || !video.error) {
          return
        }
        if (video.error.code === 1) {
          return
        }
        setHasFailed(true)
        releaseVideoSrc(video)
        onError?.()
      }}
      className={`z-[1] transition-opacity duration-200 ease-out ${
        isFrameReady ? 'opacity-100' : 'opacity-0'
      }${safeClassName ? ` ${safeClassName}` : ''}`}
    />
  )
}
